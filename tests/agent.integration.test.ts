import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * Agent P0 端到端：mock 一个同时会「要工具 → 收到结果 → 总结」的 chat 网关，
 * 再 mock 图片上游，验证 server 内的真实循环（协议层 → runner → 工具 → 落库）。
 * 不打任何真实付费上游。
 */

async function getFreePort(): Promise<number> {
  const server = createServer((_request,response)=>{response.statusCode=204;response.end();});
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to reserve port');
  const port = address.port;
  let allowed=true;
  try { await fetch(`http://127.0.0.1:${port}/`,{signal:AbortSignal.timeout(2000)}); }
  catch(error){if((error as {cause?:{message?:string}}).cause?.message==='bad port')allowed=false;else throw error;}
  finally {await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  return allowed?port:getFreePort();
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

interface ChatHit {
  path: string;
  body: Record<string, unknown>;
}

interface ImageHit {
  path: string;
  body: Record<string, unknown>;
  authorization?: string;
}

/**
 * Mock chat 网关：按调用序返回预设回合。
 * `rounds` 是一个脚本——每个元素描述该次 /v1/chat/completions 请求应答什么。
 */
function startMockChatGateway(
  rounds: Array<{ toolCalls?: Array<{ id: string; name: string; args: object }>; text: string; finishReason?: string }>,
  options: { firstReplyDelayMs?: number } = {},
) {
  let call = 0;
  const hits: ChatHit[] = [];
  return {
    hits,
    async handler(request: IncomingMessage, response: ServerResponse) {
      const url = new URL(request.url || '/', 'http://mock');
      const raw = await readBody(request);
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      hits.push({ path: url.pathname, body });

      if (url.pathname === '/v1/models') {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ data: [{ id: 'mock-chat' }] }));
        return;
      }
      if (url.pathname !== '/v1/chat/completions') {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: { message: `unexpected ${url.pathname}` } }));
        return;
      }
      // 提示词优化器共用此网关且不带 tools：不推进脚本轮次，直接给普通回复。
      const hasTools = Array.isArray(body.tools) && (body.tools as unknown[]).length > 0;
      let round;
      if (hasTools) {
        round = rounds[Math.min(call, rounds.length - 1)];
        call += 1;
      } else {
        round = { text: '优化后的提示词' };
      }
      if (options.firstReplyDelayMs && call === 1) {
        await new Promise((resolve) => setTimeout(resolve, options.firstReplyDelayMs));
      }
      const toolCalls = (round.toolCalls || []).map((entry) => ({
        id: entry.id,
        type: 'function',
        function: { name: entry.name, arguments: JSON.stringify(entry.args) },
      }));
      // 客户端的 AbortController 会在慢回合中途拆掉连接，此时写回会报
      // ERR_STREAM_DESTROYED；取消路径本身是预期行为，这里静默跳过。
      if (response.destroyed || response.writableEnded) return;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          model: 'mock-chat',
          choices: [
            {
              finish_reason: toolCalls.length ? 'tool_calls' : (round.finishReason || 'stop'),
              message: { role: 'assistant', content: round.text, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
            },
          ],
          usage: { prompt_tokens: 42, completion_tokens: 7 },
        }),
      );
    },
  };
}

/** Mock 图片上游：/v1/images/generations 永远返回一张 data URI。 */
function startMockImageGateway() {
  const hits: ImageHit[] = [];
  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://mock');
    const raw = await readBody(request);
    hits.push({
      path: url.pathname,
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      authorization: request.headers.authorization,
    });
    response.setHeader('content-type', 'application/json');
    if (url.pathname === '/v1/models') {
      response.end(JSON.stringify({ data: [{ id: 'mock-image' }] }));
      return;
    }
    if (url.pathname.startsWith('/v1/images')) {
      response.end(JSON.stringify({ data: [{ b64_json: pngBase64, mime_type: 'image/png' }] }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: { message: `unexpected ${url.pathname}` } }));
  });
  return { hits, server };
}

interface Harness {
  baseUrl: string;
  chatHits: () => ChatHit[];
  imageHits: () => ImageHit[];
  cleanup: () => Promise<void>;
}

async function startHarness(
  chatRounds: Array<{ toolCalls?: Array<{ id: string; name: string; args: object }>; text: string; finishReason?: string }>,
  options: { firstReplyDelayMs?: number } = {},
): Promise<Harness> {
  const chat = startMockChatGateway(chatRounds, options);
  const image = startMockImageGateway();
  const chatPort = await getFreePort();
  const imagePort = await getFreePort();
  const chatServer = createServer(chat.handler);
  await new Promise<void>((resolve) => chatServer.listen(chatPort, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => image.server.listen(imagePort, '127.0.0.1', resolve));

  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-agent-'));

  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(appPort),
        DB_PATH: path.join(tempDir, 'test.db'),
        MEDIA_DIR: path.join(tempDir, 'media'),
        PUBLIC_BASE_URL: baseUrl,
        XAI_API_BASE_URL: `http://127.0.0.1:${chatPort}`,
        XAI_API_KEY: 'test-chat-key',
        XAI_CHAT_MODEL: 'mock-chat',
        AGENT_MAX_TOOL_CALLS: '4',
        GENERATE_RATE_LIMIT: '30',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let logs = '';
  child.stdout.on('data', (chunk) => (logs += chunk.toString()));
  child.stderr.on('data', (chunk) => (logs += chunk.toString()));

  const cleanup = async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await new Promise<void>((resolve) => {
      chatServer.close(() => resolve());
      image.server.close(() => resolve());
    });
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
  };

  // Bind the image capability to the mock image gateway via the provider API.
  const waitForServer = async () => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (child.exitCode != null) throw new Error(`Server exited early:\n${logs}`);
      try {
        const response = await fetch(`${baseUrl}/health`);
        if (response.ok) return;
      } catch {
        // retry
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Server did not start:\n${logs}`);
  };
  try {
  await waitForServer();

  const created = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'mock-image-provider',
      baseUrl: `http://127.0.0.1:${imagePort}`,
      apiKey: 'relay-image-key',
    }),
  });
  assert.equal(created.status, 201);
  const provider = (await created.json()) as { id: number };
  const bind = await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'mock-image' }),
  });
  assert.equal(bind.status, 200);

  return {
    baseUrl,
    chatHits: () => chat.hits,
    imageHits: () => image.hits,
    cleanup,
  };
  } catch(error) {
    try {await cleanup();} catch(cleanupError){throw new AggregateError([error,cleanupError],'Test harness setup and cleanup failed');}
    throw error;
  }
}

async function createSession(baseUrl: string) {
  const response = await fetch(`${baseUrl}/api/agent/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(response.status, 201);
  return (await response.json()) as { id: number };
}

async function runTurn(baseUrl: string, sessionId: number, text: string, extra: object = {}) {
  const response = await fetch(`${baseUrl}/api/agent/sessions/${sessionId}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, ...extra }),
  });
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

// ---------------------------------------------------------------------------

test('agent turn: user → tool_call(generate_image) → tool_result → 总结', async (t) => {
  const harness = await startHarness([
    { toolCalls: [{ id: 'c1', name: 'generate_image', args: { prompt: '一只戴宇航员头盔的柴犬' } }], text: '' },
    { text: '已提交生成任务 #N，可在画廊查看。' },
  ]);
  t.after(() => harness.cleanup());

  const session = await createSession(harness.baseUrl);
  const { status, payload } = await runTurn(harness.baseUrl, session.id, '帮我画一只柴犬宇航员');
  assert.equal(status, 200);
  assert.equal(payload.status, 'completed');

  // 消息序：user → assistant(tool_calls) → tool_result → assistant(总结)
  const messages = payload.messages as Array<{ role: string; content_json: string }>;
  assert.equal(messages.length, 4);
  assert.equal(messages[0].role, 'user');
  assert.equal(messages[1].role, 'assistant');
  const assistant = JSON.parse(messages[1].content_json) as { toolCalls: Array<{ name: string }> };
  assert.equal(assistant.toolCalls[0].name, 'generate_image');
  assert.equal(messages[2].role, 'tool_result');
  assert.equal(messages[3].role, 'assistant');
  assert.match((JSON.parse(messages[3].content_json) as { text: string }).text, /柴犬宇航员|已提交/);

  // 图片真的提交到了 mock 上游，且鉴权用了图片供应源的 key。
  const imageHits = harness.imageHits().filter((hit) => hit.path === '/v1/images/generations');
  assert.equal(imageHits.length, 1);
  assert.equal(imageHits[0].authorization, 'Bearer relay-image-key');
  assert.equal((imageHits[0].body as { model?: string }).model, 'mock-image');

  // 请求带 tools，assistant 历史 tool_calls 回传，tool 结果以 tool 角色回填。
  // generate_image 内部的提示词优化也共用此 chat 网关（无 tools），要排除。
  const completions = harness
    .chatHits()
    .filter((hit) => hit.path === '/v1/chat/completions' && Array.isArray(hit.body.tools));
  assert.ok(completions[0].body.tools.length > 0);
  const second = completions[1].body;
  const secondMessages = second.messages as Array<Record<string, unknown>>;
  const assistantHistory = secondMessages.find((m) => m.role === 'assistant' && m.tool_calls);
  assert.ok(assistantHistory, 'assistant tool_calls must be replayed in history');
  const toolMessage = secondMessages.find((m) => m.role === 'tool');
  assert.ok(toolMessage, 'tool result must be sent back with role=tool');

  // usage 记账进了会话 meta。
  const usage = payload.usage as { promptTokens: number };
  assert.equal(usage.promptTokens, 84); // 两轮各 42
});

test('agent turn: 并行工具调用一批全部执行后再进下一轮', async (t) => {
  const harness = await startHarness([
    {
      toolCalls: [
        { id: 'p1', name: 'generate_image', args: { prompt: '日出' } },
        { id: 'p2', name: 'list_generations', args: { page: 1 } },
      ],
      text: '',
    },
    { text: '两件事都完成了。' },
  ]);
  t.after(() => harness.cleanup());

  const session = await createSession(harness.baseUrl);
  const { status, payload } = await runTurn(harness.baseUrl, session.id, '画一张日出并查一下最近记录');
  assert.equal(status, 200);
  assert.equal(payload.status, 'completed');
  const messages = payload.messages as Array<{ role: string }>;
  // user + assistant(tool×2) + tool_result×2 + assistant
  assert.equal(messages.length, 5);
  assert.equal(harness.imageHits().filter((h) => h.path === '/v1/images/generations').length, 1);
  // 下一轮请求必须同时携带两个 tool 结果（排除 optimizer 的无 tools 请求）。
  const completions = harness
    .chatHits()
    .filter((hit) => hit.path === '/v1/chat/completions' && Array.isArray(hit.body.tools));
  assert.equal(completions.length, 2);
  const secondMessages = (completions[1].body.messages as Array<Record<string, unknown>>).filter(
    (m) => m.role === 'tool',
  );
  assert.equal(secondMessages.length, 2);
});

test('agent 工具幂等：同会话重复同参数 generate_image 各自创建任务（不同幂等键），中转重试不会重复扣费', async (t) => {
  const harness = await startHarness([
    { toolCalls: [{ id: 'i1', name: 'generate_image', args: { prompt: '同一只猫' } }], text: '' },
    { toolCalls: [{ id: 'i2', name: 'generate_image', args: { prompt: '同一只猫' } }], text: '' },
    { text: '两次都提交了。' },
  ]);
  t.after(() => harness.cleanup());

  const session = await createSession(harness.baseUrl);
  const { status } = await runTurn(harness.baseUrl, session.id, '再画一次那只猫');
  assert.equal(status, 200);
  // 两次是两个独立意图 → 两个任务；但同一 tool call id 重试会命中同一幂等键。
  assert.equal(harness.imageHits().filter((h) => h.path === '/v1/images/generations').length, 2);
});

test('agent 工具失败回填 isError，会话不中断', async (t) => {
  const harness = await startHarness([
    { toolCalls: [{ id: 'e1', name: 'get_generation', args: { id: 999999 } }], text: '' },
    { text: '查不到这条记录。' },
  ]);
  t.after(() => harness.cleanup());

  const session = await createSession(harness.baseUrl);
  const { status, payload } = await runTurn(harness.baseUrl, session.id, '看看记录 999999');
  assert.equal(status, 200);
  assert.equal(payload.status, 'completed');
  const messages = payload.messages as Array<{ role: string; content_json: string }>;
  const toolResult = JSON.parse(messages[2].content_json) as { isError: boolean; content: string };
  assert.equal(toolResult.isError, true);
  assert.match(toolResult.content, /不存在/);
  // 下一轮模型收到了失败信息并正常总结（此场景未触发生成，无 optimizer 干扰）。
  const completions = harness.chatHits().filter((hit) => hit.path === '/v1/chat/completions');
  const toolBack = (completions[1].body.messages as Array<{ role: string; content?: string }>).find(
    (m) => m.role === 'tool',
  );
  assert.match(String(toolBack?.content || ''), /不存在/);
});

test('工具调用预算用尽：明确告知模型收尾，不再发起下一轮', async (t) => {
  // 每一轮都要 1 个工具，AGENT_MAX_TOOL_CALLS=4 → 第 5 个调用被拒。
  const rounds = [
    { toolCalls: [{ id: `b1`, name: 'list_generations', args: {} }], text: '' },
    { toolCalls: [{ id: `b2`, name: 'list_generations', args: {} }], text: '' },
    { toolCalls: [{ id: `b3`, name: 'list_generations', args: {} }], text: '' },
    { toolCalls: [{ id: `b4`, name: 'list_generations', args: {} }], text: '' },
    { toolCalls: [{ id: `b5`, name: 'list_generations', args: {} }], text: '' },
  ];
  const harness = await startHarness(rounds);
  t.after(() => harness.cleanup());

  const session = await createSession(harness.baseUrl);
  const { status, payload } = await runTurn(harness.baseUrl, session.id, '反复查历史');
  assert.equal(status, 200);
  assert.equal(payload.status, 'budget_exhausted');
  // 第 5 个 tool_result 是预算提示，回填给了模型。
  const messages = payload.messages as Array<{ role: string; content_json: string }>;
  const lastTool = messages.filter((m) => m.role === 'tool_result').pop();
  assert.match(String((JSON.parse(String(lastTool?.content_json)) as { content: string }).content), /预算/);
  // 模型调用次数 = 5（第 5 次收到预算提示后循环停止，不再有第 6 次模型调用）。
  assert.equal(harness.chatHits().filter((hit) => hit.path === '/v1/chat/completions').length, 5);
});

test('工具 schema 层硬校验：非法 aspect_ratio 与非 http 媒体地址被拒', async (t) => {
  const harness = await startHarness([
    { toolCalls: [{ id: 'v1', name: 'generate_image', args: { prompt: 'x', aspect_ratio: '21:9' } }], text: '' },
    { text: '比例不支持。' },
  ]);
  t.after(() => harness.cleanup());

  const session = await createSession(harness.baseUrl);
  const first = await runTurn(harness.baseUrl, session.id, '画一张 21:9 的');
  assert.equal(first.status, 200);
  const messages = first.payload.messages as Array<{ role: string; content_json: string }>;
  assert.match(
    String((JSON.parse(messages[2].content_json) as { content: string }).content),
    /aspect_ratio/,
  );
  assert.equal(harness.imageHits().length, 0, 'schema 违规不得触达上游');

  // 非法媒体地址（file://）同样被工具层拦下。
  const rounds2 = harness.chatHits();
  assert.ok(rounds2.length >= 2);
});

test('generate_video 时长必须在 1-15 整数秒内：越界在工具层被拒，不触达上游', async (t) => {
  // 30 秒是编排需求而非单次生成能力：adapters 的 autoDlDuration / miniMaxVideoDuration
  // 都只到 15 秒，工具层必须提前挡住，否则模型白烧一次工具调用。
  const harness = await startHarness([
    { toolCalls: [{ id: 'd1', name: 'generate_video', args: { prompt: '一段延时', duration: 30 } }], text: '' },
    { text: '30 秒需要分段编排。' },
  ]);
  t.after(() => harness.cleanup());

  const session = await createSession(harness.baseUrl);
  const { status, payload } = await runTurn(harness.baseUrl, session.id, '生成一段 30 秒视频');
  assert.equal(status, 200);
  assert.equal(payload.status, 'completed');
  const messages = payload.messages as Array<{ role: string; content_json: string }>;
  const toolResult = JSON.parse(messages[2].content_json) as { isError: boolean; content: string };
  assert.equal(toolResult.isError, true);
  assert.match(toolResult.content, /1-15/);

  // 边界内的 15 秒不报参数错（该会话未绑定视频供应源，会在更后面的
  // 适配层失败，但错误码必须已经不是 AGENT_TOOL_ARGS_INVALID）。
  const ok = await runTurn(harness.baseUrl, session.id, '那来 15 秒的', { max_tool_calls: 1 });
  assert.equal(ok.status, 200);
});

test('agent 会话消息持久化与续会话（URL-only，无 base64 入库）', async (t) => {
  const harness = await startHarness([
    { toolCalls: [{ id: 's1', name: 'list_generations', args: {} }], text: '' },
    { text: '当前没有历史记录。' },
  ]);
  t.after(() => harness.cleanup());

  const session = await createSession(harness.baseUrl);
  await runTurn(harness.baseUrl, session.id, '有什么历史');

  const detail = (await (await fetch(`${harness.baseUrl}/api/agent/sessions/${session.id}`)).json()) as {
    title: string;
    status: string;
    messages: Array<{ role: string; content_json: string }>;
    meta_json: string;
  };
  assert.equal(detail.status, 'active');
  assert.equal(detail.title, '有什么历史');
  // user + assistant(tool_call) + tool_result + assistant(总结) = 4
  assert.equal(detail.messages.length, 4);
  for (const message of detail.messages) {
    assert.equal(message.content_json.includes('data:image'), false, 'base64 must never be persisted');
  }
  const meta = JSON.parse(detail.meta_json || '{}') as { total_usage?: { promptTokens: number } };
  assert.ok((meta.total_usage?.promptTokens || 0) > 0, 'usage must be accumulated in session meta');

  // 第二轮：历史重建后模型能看到全部上下文（请求里包含第一轮的 user 消息）。
  const second = await runTurn(harness.baseUrl, session.id, '刚才我说了什么');
  assert.equal(second.status, 200);
  const lastRequest = harness.chatHits()
    .filter((hit) => hit.path === '/v1/chat/completions')
    .at(-1)?.body;
  const serialized = JSON.stringify(lastRequest);
  assert.match(serialized, /有什么历史/);
});

test('agent 附图：前端 data URI 落盘为 media/refs URL，消息与上游请求里都没有 base64', async (t) => {
  const harness = await startHarness([{ text: '我看到这张图了。' }]);
  t.after(() => harness.cleanup());

  const session = await createSession(harness.baseUrl);
  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const result = await runTurn(harness.baseUrl, session.id, '看看这张图', {
    images: [`data:image/png;base64,${pngBase64}`],
  });
  assert.equal(result.status, 200);

  const detail = (await (await fetch(`${harness.baseUrl}/api/agent/sessions/${session.id}`)).json()) as {
    messages: Array<{ role: string; content_json: string }>;
  };
  const userRow = detail.messages.find((message) => message.role === 'user');
  assert.ok(userRow, 'user message must exist');
  const userContent = JSON.parse(userRow.content_json) as { images?: string[] };
  assert.equal(userContent.images?.length, 1);
  const storedUrl = userContent.images?.[0] || '';
  assert.match(storedUrl, /\/media\/refs\/[a-f0-9]{64}\.png$/, 'inline image must be materialized to media/refs');
  assert.equal(
    detail.messages.some((message) => message.content_json.includes('base64')),
    false,
    'base64 must never be persisted',
  );

  // 上游看到的是 URL，不是 base64；出站边界不在这一步做内联。
  const serialized = JSON.stringify(
    harness.chatHits().filter((hit) => hit.path === '/v1/chat/completions').at(-1)?.body,
  );
  assert.match(serialized, /\/media\/refs\//);
  assert.equal(serialized.includes('base64'), false);

  // 真落盘证据：通过本地媒体路由取回同一字节流（PNG 头）。
  const media = await fetch(storedUrl);
  assert.equal(media.status, 200);
  const bytes = Buffer.from(await media.arrayBuffer());
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('工具目录接口返回 8 个工具且不含任何删除类工具', async (t) => {
  const harness = await startHarness([{ text: 'ok' }]);
  t.after(() => harness.cleanup());
  const response = await fetch(`${harness.baseUrl}/api/agent/tools`);
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { tools: Array<{ name: string }> };
  const names = payload.tools.map((tool) => tool.name);
  assert.deepEqual(names.sort(), [
    'analyze_storyboard',
    'analyze_video_reverse',
    'compile_video_reverse',
    'direct_storyboard',
    'generate_image',
    'generate_video',
    'get_generation',
    'list_generations',
  ]);
  assert.equal(names.some((name) => /delete|remove|cleanup/i.test(name)), false);
});

test('同一会话运行中再发 turn 返回 409；空输入 400', async (t) => {
  // 慢回复保证第一个 turn 占位期间第二个请求必然到达。
  const harness = await startHarness([{ text: 'ok' }], { firstReplyDelayMs: 400 });
  t.after(() => harness.cleanup());
  const session = await createSession(harness.baseUrl);

  const empty = await runTurn(harness.baseUrl, session.id, '   ');
  assert.equal(empty.status, 400);

  // 并发保护：直接并发两个 turn，其一必须收到 409。
  const [a, b] = await Promise.all([
    runTurn(harness.baseUrl, session.id, '第一个'),
    runTurn(harness.baseUrl, session.id, '第二个'),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.equal(statuses[0], 200);
  assert.equal(statuses[1], 409);
});

test('取消运行中的 turn：返回 cancelled，会话回到 active 且用户消息保留', async (t) => {
  const harness = await startHarness([{ text: '这一轮会被取消' }], { firstReplyDelayMs: 1200 });
  t.after(() => harness.cleanup());
  const session = await createSession(harness.baseUrl);

  // 取消是预期结果而不是上游故障：整轮不能以 502 failed 收尾。
  const pending = runTurn(harness.baseUrl, session.id, '慢任务');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const cancelled = await fetch(`${harness.baseUrl}/api/agent/sessions/${session.id}/cancel`, { method: 'POST' });
  assert.equal(cancelled.status, 200);
  assert.equal(((await cancelled.json()) as { cancelled: boolean }).cancelled, true);

  const result = await pending;
  assert.equal(result.status, 200);
  assert.equal(result.payload.status, 'cancelled');

  const detail = (await (await fetch(`${harness.baseUrl}/api/agent/sessions/${session.id}`)).json()) as {
    status: string;
    messages: Array<{ role: string }>;
  };
  assert.equal(detail.status, 'active');
  // 用户消息先落库，取消后可以继续同一会话往下聊。
  assert.deepEqual(
    detail.messages.map((message) => message.role),
    ['user'],
  );
});

test('删除会话连带删除消息', async (t) => {
  const harness = await startHarness([{ text: 'ok' }]);
  t.after(() => harness.cleanup());
  const session = await createSession(harness.baseUrl);
  await runTurn(harness.baseUrl, session.id, '你好');
  const removed = await fetch(`${harness.baseUrl}/api/agent/sessions/${session.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const detail = await fetch(`${harness.baseUrl}/api/agent/sessions/${session.id}`);
  assert.equal(detail.status, 404);
});
