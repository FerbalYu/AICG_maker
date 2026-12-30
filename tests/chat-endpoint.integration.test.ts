import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CHAT_MAX_TOKENS } from '../server/chat-budget.js';

async function getFreePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to reserve port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function readBody(request: import('node:http').IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function waitForServer(baseUrl: string, child: ChildProcessWithoutNullStreams) {
  let logs = '';
  child.stdout.on('data', (chunk) => (logs += chunk.toString()));
  child.stderr.on('data', (chunk) => (logs += chunk.toString()));
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Server exited early:\n${logs}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // wait for the child server
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start:\n${logs}`);
}

interface Hit {
  path: string;
  authorization?: string;
  apiKeyHeader?: string;
  anthropicVersion?: string;
  body: Record<string, unknown>;
}

/**
 * One mock gateway that answers all three chat protocols, each tagging its reply
 * so a caller can tell which wire format actually carried the request.
 */
async function startMockGateway() {
  const port = await getFreePort();
  const hits: Hit[] = [];
  const marker = 'CHAT-ENDPOINT-MARKER';
  // "force truncation" replies: the first call for each protocol imitates a
  // reasoning model that spent the whole max_tokens budget on hidden reasoning,
  // which arrives as an empty message; later calls answer normally.
  const truncationCalls: Record<string, number> = {};

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    response.setHeader('content-type', 'application/json');

    if (url.pathname === '/v1/models') {
      response.end(
        JSON.stringify({
          data: [
            { id: 'mock-chat', owned_by: 'mock' },
            { id: 'mock-chat-b', owned_by: 'mock' },
            { id: 'mock-chat-c', owned_by: 'mock' },
          ],
        }),
      );
      return;
    }

    const raw = await readBody(request);
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

    if (!['/v1/chat/completions', '/v1/messages', '/v1/responses'].includes(url.pathname)) {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: { message: `unexpected path ${url.pathname}` } }));
      return;
    }

    hits.push({
      path: url.pathname,
      authorization: request.headers.authorization,
      apiKeyHeader: request.headers['x-api-key'] as string | undefined,
      anthropicVersion: request.headers['anthropic-version'] as string | undefined,
      body,
    });

    const serialized = JSON.stringify(body);
    const truncatedOnce = () => {
      const seen = (truncationCalls[url.pathname] || 0) + 1;
      truncationCalls[url.pathname] = seen;
      return seen === 1;
    };
    const forcedFilter = serialized.includes('force content filter');

    if (url.pathname === '/v1/messages') {
      if (forcedFilter) {
        response.end(JSON.stringify({ model: body.model, stop_reason: 'refusal', content: [] }));
        return;
      }
      if (serialized.includes('force truncation') && truncatedOnce()) {
        response.end(JSON.stringify({ model: body.model, stop_reason: 'max_tokens', content: [] }));
        return;
      }
      response.end(
        JSON.stringify({ model: body.model, content: [{ type: 'text', text: `${marker}-messages` }] }),
      );
      return;
    }
    if (url.pathname === '/v1/responses') {
      if (serialized.includes('force truncation') && truncatedOnce()) {
        response.end(
          JSON.stringify({
            model: body.model,
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            // Reasoning items sit in `output` next to messages; their text must
            // never be handed back as if the model had answered.
            output: [
              { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'SECRET-REASONING-TEXT' }] },
            ],
          }),
        );
        return;
      }
      response.end(
        JSON.stringify({
          model: body.model,
          output: [{ type: 'message', content: [{ type: 'output_text', text: `${marker}-responses` }] }],
        }),
      );
      return;
    }
    if (forcedFilter) {
      response.end(
        JSON.stringify({
          model: body.model,
          choices: [{ finish_reason: 'content_filter', message: { content: '' } }],
        }),
      );
      return;
    }
    if (serialized.includes('force truncation') && truncatedOnce()) {
      response.end(
        JSON.stringify({
          model: body.model,
          choices: [
            { finish_reason: 'length', message: { content: '', reasoning_content: 'SECRET-REASONING-TEXT' } },
          ],
        }),
      );
      return;
    }
    response.end(
      JSON.stringify({
        model: body.model,
        choices: [{ finish_reason: 'stop', message: { content: `${marker}-chat-completions` } }],
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    port,
    hits,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

test('the chat endpoint format decides path, auth style and body shape', async (t) => {
  const mock = await startMockGateway();
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-chat-endpoint-'));
  const dbPath = path.join(tempDir, 'test.db');
  const mediaDir = path.join(tempDir, 'media');

  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      DB_PATH: dbPath,
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'test-key',
      XAI_CHAT_MODEL: 'mock-chat',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await mock.close();
    // Windows may keep the SQLite handle briefly after process exit.
    let lastError: unknown;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await fs.rm(tempDir, { recursive: true, force: true });
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    if (lastError) throw lastError;
  });

  await waitForServer(baseUrl, child);

  const created = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'mock gateway',
      baseUrl: `http://127.0.0.1:${mock.port}`,
      apiKey: 'relay-key',
      chatEndpoint: 'anthropic_messages',
    }),
  });
  assert.equal(created.status, 201);
  const provider = (await created.json()) as { id: number; chatEndpoint: string };
  assert.equal(provider.chatEndpoint, 'anthropic_messages');

  const bind = await fetch(`${baseUrl}/api/settings/bindings/chat`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'mock-chat' }),
  });
  assert.equal(bind.status, 200);
  const bound = (await bind.json()) as { binding: { chatEndpoint: string } };
  assert.equal(bound.binding.chatEndpoint, 'anthropic_messages');

  // A bogus protocol is refused rather than silently stored.
  const invalid = await fetch(`${baseUrl}/api/providers/${provider.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chatEndpoint: 'grpc' }),
  });
  assert.equal(invalid.status, 400);

  // Anthropic Messages: /v1/messages, x-api-key auth, top-level `system`.
  const messagesUse = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: '一只猫在窗台上晒太阳', kind: 'image' }),
  });
  assert.equal(messagesUse.status, 200);
  // Anthropic returns content blocks; the text must survive that shape.
  const messagesPayload = (await messagesUse.json()) as { optimized?: string };
  assert.match(String(messagesPayload.optimized || ''), /CHAT-ENDPOINT-MARKER-messages/);
  const anthropicHit = mock.hits.find((hit) => hit.path === '/v1/messages');
  assert.ok(anthropicHit, 'expected a request on /v1/messages');
  assert.equal(anthropicHit.apiKeyHeader, 'relay-key');
  assert.equal(anthropicHit.anthropicVersion, '2023-06-01');
  assert.equal(anthropicHit.authorization, undefined);
  assert.equal(anthropicHit.body.model, 'mock-chat');
  assert.equal(typeof anthropicHit.body.system, 'string');
  assert.equal(anthropicHit.body.max_tokens > 0, true);
  assert.equal(Array.isArray(anthropicHit.body.messages), true);

  // Anthropic signals a spent budget with stop_reason=max_tokens; the optimizer
  // must retry instead of blaming content moderation. 预算已在上限，重试不会再抬高
  // 额度，而是同额度重发一次（思考长度逐次抖动）。
  const anthropicTruncation = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'force truncation 一只猫在窗台上晒太阳', kind: 'image' }),
  });
  assert.equal(anthropicTruncation.status, 200);
  assert.match(String(((await anthropicTruncation.json()) as { optimized?: string }).optimized || ''), /CHAT-ENDPOINT-MARKER-messages/);
  const anthropicTruncationHits = mock.hits.filter(
    (hit) => hit.path === '/v1/messages' && JSON.stringify(hit.body).includes('force truncation'),
  );
  assert.equal(anthropicTruncationHits.length, 2, 'a truncated Anthropic reply must be retried once');
  assert.equal(Number(anthropicTruncationHits[0].body.max_tokens), CHAT_MAX_TOKENS);
  assert.equal(Number(anthropicTruncationHits[1].body.max_tokens), CHAT_MAX_TOKENS);

  // Responses: /v1/responses with `input` + `max_output_tokens`.
  const switchToResponses = await fetch(`${baseUrl}/api/providers/${provider.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chatEndpoint: 'responses' }),
  });
  assert.equal(switchToResponses.status, 200);
  const responsesUse = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: '一只猫在窗台上晒太阳', kind: 'image' }),
  });
  assert.equal(responsesUse.status, 200);
  // Responses returns output[].content[] blocks; that text must survive too.
  const responsesPayload = (await responsesUse.json()) as { optimized?: string };
  assert.match(String(responsesPayload.optimized || ''), /CHAT-ENDPOINT-MARKER-responses/);
  const responsesHit = mock.hits.filter((hit) => hit.path === '/v1/responses').at(-1);
  assert.ok(responsesHit, 'expected a request on /v1/responses');
  assert.equal(responsesHit.authorization, 'Bearer relay-key');
  assert.equal(Array.isArray(responsesHit.body.input), true);
  assert.equal(responsesHit.body.max_output_tokens > 0, true);
  assert.equal('messages' in responsesHit.body, false);

  // Responses reports the same condition as status=incomplete. Its `output` also
  // carries reasoning items, whose private text must never be returned as the
  // optimized prompt once the retry succeeds.
  const responsesTruncation = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'force truncation 一只猫在窗台上晒太阳', kind: 'image' }),
  });
  assert.equal(responsesTruncation.status, 200);
  const responsesTruncationPayload = (await responsesTruncation.json()) as { optimized?: string };
  assert.match(String(responsesTruncationPayload.optimized || ''), /CHAT-ENDPOINT-MARKER-responses/);
  assert.doesNotMatch(String(responsesTruncationPayload.optimized || ''), /SECRET-REASONING-TEXT/);
  const responsesTruncationHits = mock.hits.filter(
    (hit) => hit.path === '/v1/responses' && JSON.stringify(hit.body).includes('force truncation'),
  );
  assert.equal(responsesTruncationHits.length, 2, 'a truncated Responses reply must be retried once');
  assert.equal(Number(responsesTruncationHits[0].body.max_output_tokens), CHAT_MAX_TOKENS);
  assert.equal(Number(responsesTruncationHits[1].body.max_output_tokens), CHAT_MAX_TOKENS);

  // Chat Completions stays the untouched default shape.
  const switchToChat = await fetch(`${baseUrl}/api/providers/${provider.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chatEndpoint: 'chat_completions' }),
  });
  assert.equal(switchToChat.status, 200);
  const chatUse = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: '一只猫在窗台上晒太阳', kind: 'image' }),
  });
  assert.equal(chatUse.status, 200);
  const chatHit = mock.hits.filter((hit) => hit.path === '/v1/chat/completions').at(-1);
  assert.ok(chatHit, 'expected a request on /v1/chat/completions');
  assert.equal(chatHit.authorization, 'Bearer relay-key');
  assert.equal(Array.isArray(chatHit.body.messages), true);
  assert.equal(chatHit.body.max_tokens > 0, true);

  // The reply text is parsed out of each protocol's own response shape: whatever
  // the optimizer ends up storing, the gateway marker must have reached it.
  const chatPayload = (await chatUse.json()) as { optimized?: string };
  assert.match(String(chatPayload.optimized || ''), /CHAT-ENDPOINT-MARKER-chat-completions/);

  // This is the real-world regression: a reasoning Chat model (deepseek-flash) bills
  // its thinking to the same max_tokens budget, so a heavy rewrite returns
  // finish_reason=length with empty content. Retry once at the ceiling rather than
  // telling the user the prompt probably failed content review.
  const truncationUse = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'force truncation 一只猫在窗台上晒太阳', kind: 'image' }),
  });
  assert.equal(truncationUse.status, 200);
  const truncationPayload = (await truncationUse.json()) as { optimized?: string };
  assert.match(String(truncationPayload.optimized || ''), /CHAT-ENDPOINT-MARKER-chat-completions/);
  assert.doesNotMatch(String(truncationPayload.optimized || ''), /SECRET-REASONING-TEXT/);
  const truncationHits = mock.hits.filter(
    (hit) => hit.path === '/v1/chat/completions' && JSON.stringify(hit.body).includes('force truncation'),
  );
  assert.equal(truncationHits.length, 2, 'a truncated reply must be retried exactly once');
  assert.equal(Number(truncationHits[0].body.max_tokens), CHAT_MAX_TOKENS, '预算必须一开口就是上限');
  assert.equal(
    Number(truncationHits[1].body.max_tokens),
    CHAT_MAX_TOKENS,
    '重试不再抬高额度，只是同额度再发一次',
  );

  // An explicit content filter is still reported as a review failure, and is not
  // retried: a bigger budget cannot fix it.
  const filterUse = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'force content filter 一只猫在窗台上晒太阳', kind: 'image' }),
  });
  assert.equal(filterUse.status, 502);
  const filterPayload = (await filterUse.json()) as { error?: { code?: string; message?: string } };
  assert.equal(filterPayload.error?.code, 'CHAT_OPTIMIZE_FAILED');
  assert.match(String(filterPayload.error?.message || ''), /内容审核/);
  assert.match(String(filterPayload.error?.message || ''), /未返回优化提示词/);
  assert.equal(
    mock.hits.filter(
      (hit) => hit.path === '/v1/chat/completions' && JSON.stringify(hit.body).includes('force content filter'),
    ).length,
    1,
    'a content filter must not be retried',
  );

  // 测试连通 fans out across the catalog; 测试当前模型 must return exactly one row.
  const fanOut = await fetch(`${baseUrl}/api/settings/bindings/chat/test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'mock-chat' }),
  });
  const fanOutIds = ((await fanOut.json()) as any).diagnostics.modelTests.map((item: any) => item.id);
  assert.ok(fanOutIds.length > 1, `expected a catalog-wide fan-out, got ${JSON.stringify(fanOutIds)}`);

  const focused = await fetch(`${baseUrl}/api/settings/bindings/chat/test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'mock-chat-b', onlyModel: true }),
  });
  const focusedPayload = (await focused.json()) as any;
  assert.deepEqual(
    focusedPayload.diagnostics.modelTests.map((item: any) => item.id),
    ['mock-chat-b'],
  );
  assert.equal(focusedPayload.diagnostics.modelTests[0].status, 'available');
  assert.match(String(focusedPayload.probe.message), /当前模型 mock-chat-b 可连通/);

  // A Base URL that already carries /v1 (how relays are documented, and how other
  // clients are configured) must not become /v1/v1/... .
  const withVersion = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'v1-suffixed gateway',
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      apiKey: 'relay-key',
      chatEndpoint: 'chat_completions',
    }),
  });
  const versionProvider = (await withVersion.json()) as { id: number };
  const versioned = await fetch(`${baseUrl}/api/settings/bindings/chat/test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: versionProvider.id, modelId: 'mock-chat', onlyModel: true }),
  });
  const versionedPayload = (await versioned.json()) as any;
  assert.equal(versionedPayload.diagnostics.modelTests[0].status, 'available');
  assert.equal(
    versionedPayload.diagnostics.models.length > 0,
    true,
    'the model list must resolve without a doubled /v1',
  );
  assert.equal(
    mock.hits.some((hit) => hit.path.includes('/v1/v1/')),
    false,
    `doubled version segment leaked: ${JSON.stringify(mock.hits.map((h) => h.path))}`,
  );

  // Testing one model must not depend on the catalog being readable: a gateway
  // whose model list 404s still gets a straight answer for the model in hand.
  const brokenList = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'gateway without a model list',
      baseUrl: `http://127.0.0.1:${mock.port}`,
      apiKey: 'relay-key',
      healthPath: '/v1/no-such-model-list',
    }),
  });
  const brokenProvider = (await brokenList.json()) as { id: number };
  const brokenFocused = await fetch(`${baseUrl}/api/settings/bindings/chat/test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: brokenProvider.id, modelId: 'mock-chat', onlyModel: true }),
  });
  const brokenPayload = (await brokenFocused.json()) as any;
  assert.equal(brokenPayload.diagnostics.modelTests.length, 1);
  assert.equal(brokenPayload.diagnostics.modelTests[0].id, 'mock-chat');
  assert.equal(brokenPayload.diagnostics.modelTests[0].status, 'available');
  assert.match(String(brokenPayload.probe.message), /当前模型 mock-chat 可连通/);
});
