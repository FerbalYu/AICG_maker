import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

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
  for (let attempt = 0; attempt < 100; attempt += 1) {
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

function sseFrame(payload: unknown) {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

/**
 * A gateway that answers exactly like the user's local llama.cpp / Bonsai box:
 *
 * - real SSE frames, with the role chunk carrying `content: null`,
 * - the reply's thinking arriving as `delta.reasoning_content` (which is billed to
 *   the same `max_tokens` budget, so this is how a "successful" HTTP 200 turns into
 *   an empty rewrite with `finish_reason=length`),
 * - `usage` only in the final chunk, and `[DONE]`,
 * - and, for the second prompt, a plain JSON body even though `stream: true` was
 *   requested — a gateway that ignores the flag must not cost a second request.
 *
 * A third prompt is rejected outright with the real 400 the user hit, because the
 * monitor has to show the upstream's own words, not a status code.
 */
async function startMockGateway() {
  const port = await getFreePort();
  const hits: Array<{ stream: unknown; includeUsage: unknown; prompt: string }> = [];

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const raw = await readBody(request);
    if (request.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      response.statusCode = 404;
      response.end('not found');
      return;
    }
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const serialized = JSON.stringify(body);
    const messages = Array.isArray(body.messages) ? (body.messages as Array<{ content?: string }>) : [];
    hits.push({
      stream: body.stream,
      includeUsage: (body.stream_options as { include_usage?: unknown } | undefined)?.include_usage,
      prompt: messages.map((message) => String(message.content || '')).join('\n'),
    });

    if (serialized.includes('oversized-context')) {
      response.statusCode = 400;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          error: {
            message: 'request (9913 tokens) exceeds the available context size (8192 tokens), try increasing it',
            type: 'exceed_context_size_error',
          },
        }),
      );
      return;
    }

    if (serialized.includes('ignore the stream flag')) {
      // 200 + JSON even though streaming was requested.
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          model: 'mock-buffered',
          choices: [{ finish_reason: 'stop', message: { content: 'BUFFERED-REWRITE' } }],
          usage: { prompt_tokens: 40, completion_tokens: 7 },
        }),
      );
      return;
    }

    if (serialized.includes('broken stream')) {
      if (body.stream === true) {
        // Claims SSE and then sends nothing — a protocol failure the funnel has to
        // retry buffered, exactly once, without charging the user twice.
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        response.end();
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          model: 'mock-buffered',
          choices: [{ finish_reason: 'stop', message: { content: 'FALLBACK-REWRITE' } }],
          usage: { prompt_tokens: 11, completion_tokens: 5 },
        }),
      );
      return;
    }

    if (body.stream !== true) {      // A real upstream answers the buffered request with one JSON body. The monitor
      // still has to record its text and token counts — streaming being off is not a
      // reason to go blind.
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          model: 'mock-buffered',
          choices: [
            {
              finish_reason: 'stop',
              message: { content: 'STREAMED-REWRITE-正文', reasoning_content: '思考'.repeat(6) },
            },
          ],
          usage: { prompt_tokens: 1234, completion_tokens: 56 },
        }),
      );
      return;
    }

    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    response.write(
      sseFrame({
        model: 'E:\\models\\Ternary-Bonsai-2-27B.gguf',
        choices: [{ index: 0, finish_reason: null, delta: { role: 'assistant', content: null } }],
      }),
    );
    // The reason the rewrite comes back empty: all the budget went to thinking.
    response.write(sseFrame({ choices: [{ index: 0, finish_reason: null, delta: { reasoning_content: '思考'.repeat(6) } }] }));
    for (const piece of ['STREAMED-', 'REWRITE-', '正文']) {
      response.write(sseFrame({ choices: [{ index: 0, finish_reason: null, delta: { content: piece } }] }));
    }
    response.write(sseFrame({ choices: [{ index: 0, finish_reason: 'length', delta: {} }] }));
    response.write(sseFrame({ choices: [], usage: { prompt_tokens: 1234, completion_tokens: 56 } }));
    response.write('data: [DONE]\n\n');
    response.end();
  });

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    port,
    hits,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

/**
 * Subscribe to the monitor SSE and start pumping frames.
 *
 * `ready` resolves on the first frame (the server's snapshot), which the test awaits
 * before triggering an optimize request: otherwise the request can start before the
 * subscription is registered and the delta frames would be missed — a flake that
 * would look like a streaming bug.
 */
async function openMonitorStream(url: string, stopWhen: (frames: Array<{ event: string; data: any }>) => boolean, signal: AbortSignal) {
  const response = await fetch(url, { signal, headers: { accept: 'text/event-stream' } });
  assert.equal(response.status, 200);
  const frames: Array<{ event: string; data: any }> = [];
  let markReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const pump = (async () => {
    try {
      while (!stopWhen(frames)) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';
        for (const part of parts) {
          const event = /^event:\s*(.+)$/m.exec(part)?.[1]?.trim();
          const dataLine = part
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.replace(/^data:\s?/, ''))
            .join('');
          if (!event || !dataLine) continue;
          frames.push({ event, data: JSON.parse(dataLine) });
          if (frames.length === 1) markReady();
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  })();
  await ready;
  return { frames, pump };
}

/** Boot the app server against the mock gateway and clean it up with the test. */
async function startApp(
  t: { after(fn: () => Promise<void> | void): void },
  mockPort: number,
  extraEnv: Record<string, string> = {},
) {
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-chat-monitor-'));
  const mediaDir = path.join(tempDir, 'media');
  await fs.mkdir(mediaDir, { recursive: true });

  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: `http://127.0.0.1:${mockPort}`,
      XAI_API_KEY: 'test-key',
      XAI_CHAT_MODEL: 'Ternary-Bonsai-2-27B',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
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
  return { baseUrl };
}

test('the chat monitor streams the upstream reply, its tokens/s and its failures', async (t) => {
  const mock = await startMockGateway();
  t.after(() => mock.close());
  const { baseUrl } = await startApp(t, mock.port);

  const controller = new AbortController();
  t.after(() => controller.abort());

  // Subscribe first, exactly like the floating window does: connect, wait for the
  // server's snapshot frame, and only then trigger the optimize request.
  const sse = await openMonitorStream(
    `${baseUrl}/api/chat-monitor/stream`,
    (frames) => frames.some((frame) => frame.event === 'content'),
    controller.signal,
  );
  const optimizeResponse = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: '一只猫在窗台上晒太阳', kind: 'image' }),
  });
  const result = (await optimizeResponse.json()) as any;
  assert.match(String(result.optimized || ''), /STREAMED-REWRITE-正文/);
  await sse.pump;
  const frames = sse.frames;

  assert.ok(frames.some((frame) => frame.event === 'init'), 'a subscriber must get the current state first');

  // Streaming really happened: the reply arrived as deltas, not as one block.
  const deltas = frames.filter((frame) => frame.event === 'delta').map((frame) => frame.data.text);
  assert.deepEqual(deltas, ['STREAMED-', 'REWRITE-', '正文']);

  const done = frames.filter((frame) => frame.event === 'call').at(-1)!.data;
  assert.equal(done.status, 'done');
  assert.equal(done.streamed, true, 'the upstream answered in SSE frames');
  // 「流式」必须在生成期间就已经上报：只在 finish 时才置位的话，浮窗整段生成都显示「整包」。
  const runningCall = frames.find(
    (frame) => frame.event === 'call' && frame.data.status === 'running' && frame.data.streamed === true,
  );
  assert.ok(runningCall, 'the streaming flag has to arrive while the call is still running');
  assert.equal(done.model, 'Ternary-Bonsai-2-27B', 'the panel names the model the binding asked for');
  assert.equal(done.label, '旧版优化');
  assert.equal(done.contentChars, 'STREAMED-REWRITE-正文'.length);
  assert.equal(done.deltaCount, 3);
  assert.equal(done.finishReason, 'length');
  // Reasoning is billed to the same budget, so the monitor has to expose it: it is
  // the difference between "the model refused" and "the budget went to thinking".
  assert.equal(done.reasoningChars, 12);
  assert.equal(done.usage.promptTokens, 1234);
  assert.equal(done.usage.completionTokens, 56);
  assert.ok(done.firstDeltaAt >= done.startedAt);
  assert.ok(done.lastDeltaAt >= done.firstDeltaAt);
  assert.ok(done.estimatedTokens > 0);

  const content = frames.find((frame) => frame.event === 'content' && frame.data.id === done.id);
  assert.equal(content?.data.text, 'STREAMED-REWRITE-正文');

  // The request shape is what the panel shows to explain a context overflow.
  assert.ok(done.systemChars > 0);
  assert.ok(done.userChars > 0);
  assert.match(done.userPreview, /窗台/);
  assert.match(done.systemPreview, /Grok Imagine/);

  // The stream flag and its usage option really went out.
  assert.equal(mock.hits[0].stream, true);
  assert.equal(mock.hits[0].includeUsage, true, 'without include_usage a streamed call has no exact tokens/s');

  // The ring buffer is readable without SSE, and the full text is fetchable on demand.
  const listed = (await (await fetch(`${baseUrl}/api/chat-monitor/calls`)).json()) as any;
  assert.equal(listed.streamingEnabled, true);
  assert.equal(listed.calls[0].id, done.id);
  const full = (await (await fetch(`${baseUrl}/api/chat-monitor/calls/${done.id}/content`)).json()) as any;
  assert.equal(full.content, 'STREAMED-REWRITE-正文');

  // A gateway that ignores `stream: true` answers in one JSON body and must not be
  // retried: one hit, text parsed, marked as not streamed.
  const before = mock.hits.length;
  const buffered = (await (
    await fetch(`${baseUrl}/api/optimize-prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'ignore the stream flag 一只猫', kind: 'image' }),
    })
  ).json()) as any;
  assert.match(String(buffered.optimized || ''), /BUFFERED-REWRITE/);
  assert.equal(mock.hits.length, before + 1, 'a non-SSE answer must not cost a second request');
  const bufferedCall = ((await (await fetch(`${baseUrl}/api/chat-monitor/calls`)).json()) as any).calls[0];
  assert.equal(bufferedCall.streamed, false);
  assert.equal(bufferedCall.status, 'done');
  assert.equal(bufferedCall.usage.promptTokens, 40);

  // A gateway that claims SSE and then sends no frame at all is a genuine protocol
  // failure: the turn is retried buffered once, and the panel still records one call
  // with the eventual text and token counts.
  const beforeBroken = mock.hits.length;
  const fallenBack = (await (
    await fetch(`${baseUrl}/api/optimize-prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'broken stream 一只猫', kind: 'image' }),
    })
  ).json()) as any;
  assert.match(String(fallenBack.optimized || ''), /FALLBACK-REWRITE/);
  assert.equal(
    mock.hits.length,
    beforeBroken + 2,
    'a broken stream costs exactly one extra buffered request',
  );
  const fallbackCall = ((await (await fetch(`${baseUrl}/api/chat-monitor/calls`)).json()) as any).calls[0];
  assert.equal(fallbackCall.status, 'done');
  assert.equal(fallbackCall.streamed, false);
  assert.equal(fallbackCall.contentChars, 'FALLBACK-REWRITE'.length);
  assert.equal(fallbackCall.usage.completionTokens, 5);

  // The upstream's own 400 is what the panel shows, verbatim and readable.
  const rejected = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'oversized-context 一只猫', kind: 'image' }),
  });
  assert.equal(rejected.status, 502);
  const rejectedPayload = (await rejected.json()) as any;
  assert.match(String(rejectedPayload.error?.message || ''), /8192/);
  const failedCall = ((await (await fetch(`${baseUrl}/api/chat-monitor/calls`)).json()) as any).calls[0];
  assert.equal(failedCall.status, 'error');
  assert.equal(failedCall.errorCode, 'XAI_REQUEST_FAILED');
  assert.match(String(failedCall.errorMessage), /9913 tokens/);
  assert.match(String(failedCall.errorMessage), /8192 tokens/);
  assert.equal(failedCall.endedAt != null, true);
});

/**
 * `CHAT_MONITOR_STREAM=0` is the escape hatch for a gateway whose streaming support
 * is broken, and it is also the path taken when a streaming attempt has to fall back
 * mid-flight. Either way the monitor must still record the reply and its token
 * counts: "streaming is off" is not a reason for the popup to show an empty body.
 */
test('the monitor still records a buffered reply when streaming is switched off', async (t) => {
  const mock = await startMockGateway();
  t.after(() => mock.close());
  const { baseUrl } = await startApp(t, mock.port, { CHAT_MONITOR_STREAM: '0' });

  const response = await fetch(`${baseUrl}/api/optimize-prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: '一只猫在窗台上晒太阳', kind: 'image' }),
  });
  const payload = (await response.json()) as any;
  assert.match(String(payload.optimized || ''), /STREAMED-REWRITE-正文/);

  const listed = (await (await fetch(`${baseUrl}/api/chat-monitor/calls`)).json()) as any;
  assert.equal(listed.streamingEnabled, false);
  const call = listed.calls[0];
  assert.equal(call.status, 'done');
  assert.equal(call.streamed, false);
  assert.equal(call.contentChars, 'STREAMED-REWRITE-正文'.length, 'a buffered reply must still land in the monitor');
  assert.equal(call.usage.promptTokens, 1234);
  assert.equal(call.usage.completionTokens, 56);
  assert.equal(call.reasoningChars, 12);
  // The escape hatch really stops asking for a stream: the key is absent, not false.
  assert.equal(mock.hits[0].stream, undefined);

  const full = (await (await fetch(`${baseUrl}/api/chat-monitor/calls/${call.id}/content`)).json()) as any;
  assert.equal(full.content, 'STREAMED-REWRITE-正文');
});
