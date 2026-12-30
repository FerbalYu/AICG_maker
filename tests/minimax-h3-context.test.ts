import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import {
  buildMiniMaxH3ContextBody,
  createMiniMaxH3ContextClient,
} from '../server/minimax-h3-context.js';

async function readBody(request: import('node:http').IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

test('H3 Context-IR keeps AutoDL 2:3 independent and sends only text plus image roles', () => {
  const image = 'data:image/png;base64,aW1hZ2U=';
  const body = buildMiniMaxH3ContextBody({
    prompt: '让角色按照参考图中的形象运动',
    duration: 15,
    ratio: '2:3',
    referenceImageUrls: [image],
  });

  assert.equal(body.model, 'MiniMax-H3');
  assert.equal(body.duration, 15);
  assert.equal(body.ratio, 'adaptive');
  assert.deepEqual(body.content, [
    { type: 'text', text: '让角色按照参考图中的形象运动' },
    { type: 'image_url', image_url: { url: image }, role: 'reference_image' },
  ]);
  assert.equal(body.content.every((item) => item.type === 'text' || item.type === 'image_url'), true);
});

test('H3 Context-IR client uses only the configured official create/query contract', async (t) => {
  const requests: Array<{ method: string; path: string; authorization: string; body: unknown }> = [];
  let queryCount = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const bodyText = request.method === 'POST' ? await readBody(request) : '';
    requests.push({
      method: request.method || '',
      path: url.pathname,
      authorization: String(request.headers.authorization || ''),
      body: bodyText ? JSON.parse(bodyText) : null,
    });
    response.setHeader('content-type', 'application/json');
    if (request.method === 'POST' && url.pathname === '/v2/h3_context_ir') {
      response.end(JSON.stringify({ task_id: 'official-task-1' }));
      return;
    }
    if (request.method === 'GET' && url.pathname === '/v2/query/video_generation/official-task-1') {
      queryCount += 1;
      response.end(
        JSON.stringify({
          task: {
            id: 'official-task-1',
            model: 'MiniMax-H3',
            status: queryCount === 1 ? 'running' : 'succeeded',
            content: queryCount === 1 ? {} : { prompt: 'official enhanced prompt' },
            usage: queryCount === 1 ? undefined : { total_tokens: 123 },
          },
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: { message: 'not found' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock server did not bind');
  const origin = `http://127.0.0.1:${address.port}`;

  const client = createMiniMaxH3ContextClient({
    apiKey: 'official-minimax-key',
    createUrl: `${origin}/v2/h3_context_ir`,
    queryUrlTemplate: `${origin}/v2/query/video_generation/{task_id}`,
    pollIntervalMs: 10,
    pollTimeoutMs: 1000,
    requestTimeoutMs: 1000,
  });
  const result = await client.optimize({ prompt: 'original prompt', duration: 6, ratio: '16:9' });

  assert.deepEqual(result, {
    prompt: 'official enhanced prompt',
    taskId: 'official-task-1',
    model: 'MiniMax-H3',
    usage: { total_tokens: 123 },
  });
  assert.deepEqual(
    requests.map((request) => [request.method, request.path]),
    [
      ['POST', '/v2/h3_context_ir'],
      ['GET', '/v2/query/video_generation/official-task-1'],
      ['GET', '/v2/query/video_generation/official-task-1'],
    ],
  );
  assert.ok(requests.every((request) => request.authorization === 'Bearer official-minimax-key'));
});
