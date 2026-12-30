import assert from 'node:assert/strict';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * vchat 端到端：原始字节上传视频 → 会话里抽帧成图片 + 时间事实交给模型。
 *
 * 这条路径存在的理由就是 chat 那条走不通：turn 是 JSON，附件是 data URI 图片，
 * 视频装不进去、模型也吃不下。所以这里要证明的是：
 * ① 原始字节能落盘成内容寻址 URL；② 非视频会被拒绝且不留垃圾；
 * ③ 帧真的以图片进了请求、时间事实真的进了文本；④ 库里没有 base64。
 */

const execFileAsync = promisify(execFile);

async function ffmpegAvailable(): Promise<boolean> {
  try {
    await execFileAsync(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', ['-version'], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const hasFfmpeg = await ffmpegAvailable();

async function getFreePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to reserve port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function makeClip(target: string) {
  await execFileAsync(
    process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
    [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=3,format=yuv420p',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=3,format=yuv420p',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]',
      '-map', '[v]', '-map', '2:a',
      '-r', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      target,
    ],
    { timeout: 60_000, windowsHide: true },
  );
}

interface ChatHit {
  path: string;
  body: Record<string, unknown>;
}

/**
 * Mock chat 网关：带 tools 的请求走 agent 脚本——先把视频事实里给出的地址
 * 拿去调反推工具，拿到结果后收尾。这样不依赖测试预先知道内容寻址后的 URL。
 */
function startMockChatGateway() {
  const hits: ChatHit[] = [];
  return {
    hits,
    chatCalls: () => hits.filter((hit) => hit.path === '/v1/chat/completions'),
    async handler(request: IncomingMessage, response: ServerResponse) {
      const url = new URL(request.url || '/', 'http://mock');
      const raw = (await readBody(request)).toString('utf8');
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

      const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
      const serialized = JSON.stringify(messages);
      const hasTools = Array.isArray(body.tools) && (body.tools as unknown[]).length > 0;
      const alreadyCalled = serialized.includes('awaiting_confirmation');
      // 原生视频路径：请求里带了 video_url 内容块时直接收尾，便于断言视频真的发出去了。
      const hasVideoPart = serialized.includes('"video_url"');
      const videoMatch = /\/media\/refs\/[a-f0-9]{64}\.\w+/.exec(serialized);
      let text = '';
      let toolCalls: Array<{ id: string; type: string; function: { name: string; arguments: string } }> = [];

      if (!hasTools) {
        // 反推工具内部那次不带 tools 的普通 chat：给第一阶段的复述结果。
        text = JSON.stringify({
          analysis_status: 'COMPLETE',
          expression_type: '艺术/效果展示',
          restatement: '画面先是整片红色，约三秒后变成整片蓝色。',
          narrative: '一次颜色切换的效果展示。',
          retention_targets: ['纯色背景'],
          key_questions: ['切换要保留成硬切吗？'],
          shots: [
            { index: 1, start_seconds: 0, end_seconds: 3, summary: '整片红色', boundary: 'certain' },
            { index: 2, start_seconds: 3, end_seconds: 6, summary: '整片蓝色', boundary: 'certain' },
          ],
          facts: [{ id: 'F1', text: '前半段是红色纯色画面', state: 'observed', channel: 'frame', time_range: [0, 3] }],
          audio_note: '存在音轨但未听取内容。',
          uncertainties: [],
        });
      } else if (alreadyCalled) {
        text = '我已经看过这段视频并完成了复述。';
      } else if (hasVideoPart) {
        // 收到原生视频：不再走工具，直接收尾（本用例只关心视频块是否发出去）。
        text = '我看到了整段视频。';
      } else {
        toolCalls = [
          {
            id: 'call-reverse',
            type: 'function',
            function: {
              name: 'analyze_video_reverse',
              arguments: JSON.stringify({ video_url: videoMatch ? videoMatch[0] : '/media/clip.mp4' }),
            },
          },
        ];
      }

      if (response.destroyed || response.writableEnded) return;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          model: 'mock-chat',
          choices: [
            {
              finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
              message: {
                role: 'assistant',
                content: text,
                ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
              },
            },
          ],
          usage: { prompt_tokens: 42, completion_tokens: 7 },
        }),
      );
    },
  };
}

interface Harness {
  baseUrl: string;
  mediaDir: string;
  chatPort: number;
  chat: ReturnType<typeof startMockChatGateway>;
  cleanup: () => Promise<void>;
}

async function startHarness(extraEnv: Record<string, string> = {}): Promise<Harness> {
  const chat = startMockChatGateway();
  const chatPort = await getFreePort();
  const chatServer = createServer(chat.handler);
  await new Promise<void>((resolve) => chatServer.listen(chatPort, '127.0.0.1', resolve));

  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-vchat-'));
  const mediaDir = path.join(tempDir, 'media');
  await fs.mkdir(mediaDir, { recursive: true });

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
        MEDIA_DIR: mediaDir,
        PUBLIC_BASE_URL: baseUrl,
        XAI_API_BASE_URL: `http://127.0.0.1:${chatPort}`,
        XAI_API_KEY: 'test-chat-key',
        XAI_CHAT_MODEL: 'mock-chat',
        AGENT_MAX_TOOL_CALLS: '4',
        GENERATE_RATE_LIMIT: '60',
        ...extraEnv,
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
    await new Promise<void>((resolve) => chatServer.close(() => resolve()));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await fs.rm(tempDir, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  };

  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Server exited early:\n${logs}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) break;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (attempt === 79) throw new Error(`Server did not start:\n${logs}`);
  }

  return { baseUrl, mediaDir, chat, chatPort, cleanup };
}

test('vchat：视频必须走原始字节上传 + 抽帧进模型', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  const harness = await startHarness();
  t.after(() => harness.cleanup());

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-vchat-clip-'));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const clip = path.join(tempDir, 'clip.mp4');
  await makeClip(clip);
  const bytes = await fs.readFile(clip);

  // -------------------------------------------------------------------
  // 原始字节上传
  // -------------------------------------------------------------------
  const upload = await fetch(`${harness.baseUrl}/api/vchat/uploads`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4' },
    body: bytes,
  });
  assert.equal(upload.status, 201);
  const uploaded = (await upload.json()) as {
    url: string;
    absolute_url: string;
    sha256: string;
    bytes: number;
    probe: { durationSeconds: number; fps: number; hasAudio: boolean; width: number };
    audio: { status: string; codec: string | null };
  };
  assert.match(uploaded.url, /^\/media\/refs\/[a-f0-9]{64}\.mp4$/);
  assert.equal(uploaded.bytes, bytes.length);
  assert.ok(Math.abs(uploaded.probe.durationSeconds - 6) < 0.15);
  assert.equal(uploaded.probe.fps, 10);
  assert.equal(uploaded.probe.width, 320);
  assert.equal(uploaded.probe.hasAudio, true);
  assert.equal(uploaded.audio.status, 'present');
  // 真的有这份字节，且不是 base64 存法。
  const stored = await fs.readFile(path.join(harness.mediaDir, uploaded.url.replace('/media/', '')));
  assert.equal(stored.length, bytes.length);

  // 内容寻址：同一份字节再传一次不会多存一份。
  const again = await fetch(`${harness.baseUrl}/api/vchat/uploads`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4' },
    body: bytes,
  });
  assert.equal(again.status, 201);
  assert.equal(((await again.json()) as { url: string }).url, uploaded.url);

  // 空 body 要明确拒绝。
  const empty = await fetch(`${harness.baseUrl}/api/vchat/uploads`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4' },
    body: '',
  });
  assert.equal(empty.status, 400);

  // 声称是视频但不是视频：必须被探测挡下，并且不留垃圾文件。
  const refsBefore = await fs.readdir(path.join(harness.mediaDir, 'refs'));
  const fake = await fetch(`${harness.baseUrl}/api/vchat/uploads`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4' },
    body: Buffer.from('this is definitely not a video file'),
  });
  assert.equal(fake.status, 400);
  const refsAfter = await fs.readdir(path.join(harness.mediaDir, 'refs'));
  assert.deepEqual(refsAfter.sort(), refsBefore.sort(), '被拒绝的上传不能留下文件');

  // -------------------------------------------------------------------
  // vchat turn：视频 → 抽帧图片 + 时间事实
  // -------------------------------------------------------------------
  const session = (await (
    await fetch(`${harness.baseUrl}/api/agent/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'vchat 测试' }),
    })
  ).json()) as { id: number };

  const turnResponse = await fetch(`${harness.baseUrl}/api/vchat/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '反推一下这段视频', videos: [uploaded.url] }),
  });
  assert.equal(turnResponse.status, 200);
  const turn = (await turnResponse.json()) as {
    status: string;
    steps: Array<{ kind: string; isError?: boolean; result?: unknown; toolCall?: { name?: string } }>;
  };
  assert.equal(turn.status, 'completed', `turn 未完成，步骤：${JSON.stringify(turn.steps)}`);

  const toolNames: string[] = [];
  let pending = '';
  for (const step of turn.steps) {
    if (step.kind === 'tool_call') pending = step.toolCall?.name || '';
    if (step.kind === 'tool_result') toolNames.push(pending);
  }
  // 模型真的拿到了事实块里的地址，并据此发起了反推。
  assert.ok(toolNames.includes('analyze_video_reverse'), `应当调用反推工具，实际：${JSON.stringify(turn.steps)}`);

  const reverseStep = turn.steps.find(
    (step) => step.kind === 'tool_result' && step.isError !== true && JSON.stringify(step.result).includes('awaiting_confirmation'),
  );
  assert.ok(reverseStep, '反推工具应当成功返回等待确认的结果');

  // 上游请求：帧是图片、事实是文本。
  const hit = harness.chat.chatCalls()[0];
  assert.ok(hit, '应当发生一次 chat 调用');
  const userMessage = (hit.body.messages as Array<{ role: string; content: unknown }>).find(
    (message) => message.role === 'user',
  );
  const parts = Array.isArray(userMessage?.content)
    ? (userMessage!.content as Array<{ type: string; text?: string; image_url?: { url: string } }>)
    : [];
  const imageParts = parts.filter((part) => part.type === 'image_url');
  assert.ok(imageParts.length >= 2, '抽出的帧必须以图片形式进入请求');
  assert.ok(imageParts.every((part) => String(part.image_url?.url).startsWith('data:image/jpeg;base64,')));
  const text = parts.filter((part) => part.type === 'text').map((part) => part.text || '').join('\n');
  assert.match(text, /反推一下这段视频/);
  // 时间事实必须进文本，否则模型只能凭帧猜时间。
  assert.match(text, /实测事实：时长/);
  assert.match(text, /帧\d+@/);
  assert.match(text, /离散采样帧/);
  assert.match(text, /存在音轨不等于你听过内容/);
  assert.match(text, new RegExp(uploaded.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  // 抽帧落在 vchat 自己的命名空间，且每个视频一个子目录。
  const framesDir = path.join(harness.mediaDir, 'vchat', String(session.id), 'v1', 'frames');
  const frameFiles = await fs.readdir(framesDir);
  assert.ok(frameFiles.length >= 2);
  assert.ok(frameFiles.every((name) => name.endsWith('.jpg')));

  // 会话详情里存的是 URL 与事实文本，没有 base64。
  const detail = (await (await fetch(`${harness.baseUrl}/api/agent/sessions/${session.id}`)).json()) as {
    messages: Array<{ role: string; content_json: string }>;
  };
  const serializedDetail = JSON.stringify(detail);
  assert.equal(serializedDetail.includes('base64'), false, '库里不得出现 base64');
  assert.match(serializedDetail, /\/media\/vchat\//);

  // -------------------------------------------------------------------
  // 非法输入
  // -------------------------------------------------------------------
  const badVideo = await fetch(`${harness.baseUrl}/api/vchat/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '看看这个', videos: ['/media/nope.mp4'] }),
  });
  assert.equal(badVideo.status, 404);

  const badScheme = await fetch(`${harness.baseUrl}/api/vchat/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '看看这个', videos: ['ftp://example.com/a.mp4'] }),
  });
  assert.equal(badScheme.status, 400);

  // 没有附件的普通 turn 仍然应该照常工作（vchat 不改变文本语义）。
  const plain = await fetch(`${harness.baseUrl}/api/vchat/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '你好' }),
  });
  assert.equal(plain.status, 200);
});

test('vchat：配置了「视频理解」绑定时直传视频本体，不再发采样帧', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  const harness = await startHarness();
  t.after(() => harness.cleanup());

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-vchat-native-'));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const clip = path.join(tempDir, 'clip.mp4');
  await makeClip(clip);
  const bytes = await fs.readFile(clip);

  const upload = await fetch(`${harness.baseUrl}/api/vchat/uploads`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4' },
    body: bytes,
  });
  assert.equal(upload.status, 201);
  const uploaded = (await upload.json()) as { url: string };

  // 建一个指向 mock 的 provider，并把它绑成第四个能力「视频理解」，模型用 MiMo 的 id。
  const providerResponse = await fetch(`${harness.baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'video-understanding-mock',
      base_url: `http://127.0.0.1:${harness.chatPort}`,
      api_key: 'test-video-key',
      chat_endpoint: 'chat_completions',
    }),
  });
  if (providerResponse.status !== 201) {
    throw new Error(`创建 provider 失败：${await providerResponse.text()}`);
  }
  const provider = (await providerResponse.json()) as { id: number };

  const bindingResponse = await fetch(`${harness.baseUrl}/api/settings/bindings/video_understanding`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider_id: provider.id, model_id: 'mimo-v2.6-pro' }),
  });
  if (bindingResponse.status !== 200) {
    throw new Error(`绑定失败：${await bindingResponse.text()}`);
  }
  await bindingResponse.json();

  const before = harness.chat.chatCalls().length;
  const session = (await (
    await fetch(`${harness.baseUrl}/api/agent/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'vchat 原生视频' }),
    })
  ).json()) as { id: number };

  const turnResponse = await fetch(`${harness.baseUrl}/api/vchat/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '这段视频里发生了什么？', videos: [uploaded.url] }),
  });
  assert.equal(turnResponse.status, 200);
  const turn = (await turnResponse.json()) as { status: string; steps: unknown[] };
  assert.equal(turn.status, 'completed', `turn 未完成：${JSON.stringify(turn.steps)}`);

  // 这一次 turn 的请求里必须带 video_url 内容块，且 url 是 base64 data URI。
  const requests = harness.chat.chatCalls().slice(before);
  assert.ok(requests.length >= 1, '应当发生 chat 调用');
  const withVideo = requests.find((hit) => JSON.stringify(hit.body).includes('"video_url"'));
  assert.ok(withVideo, `请求里没有 video_url 内容块：${JSON.stringify(requests[0]?.body).slice(0, 600)}`);

  const messages = (withVideo!.body.messages as Array<{ role: string; content: unknown }>) || [];
  const userMessage = messages.find((message) => message.role === 'user');
  const parts = Array.isArray(userMessage?.content)
    ? (userMessage!.content as Array<Record<string, unknown>>)
    : [];
  const videoParts = parts.filter((part) => part.type === 'video_url');
  assert.equal(videoParts.length, 1, '应当恰好带一个视频块');
  const videoUrl = String((videoParts[0].video_url as { url?: string })?.url || '');
  assert.ok(videoUrl.startsWith('data:video/mp4;base64,'), `视频块应当是 base64 data URI，实际：${videoUrl.slice(0, 60)}`);
  // MiMo 方言的额外字段。
  assert.equal(videoParts[0].fps, 2);
  assert.equal(videoParts[0].media_resolution, 'default');
  // 直传视频时不应该再叠一份采样帧：模型看的是整段视频。
  assert.equal(parts.filter((part) => part.type === 'image_url').length, 0, '原生视频路径不应再发采样帧');

  // 事实块必须换成「视频本体已发」的措辞，不能再说自己在看离散帧。
  const text = parts
    .filter((part) => part.type === 'text')
    .map((part) => String(part.text || ''))
    .join('\n');
  assert.match(text, /这段视频本体已随本条消息一起发给能看懂视频的模型/);
  assert.equal(text.includes('你看到的是**离散采样帧'), false);

  // 库里仍然只有 /media 地址，绝不能落 base64。
  const detail = (await (await fetch(`${harness.baseUrl}/api/agent/sessions/${session.id}`)).json()) as {
    messages: unknown[];
  };
  const serializedDetail = JSON.stringify(detail);
  assert.equal(serializedDetail.includes('base64'), false, '原生视频路径也不得把 base64 落库');
  assert.equal(serializedDetail.includes(uploaded.url), true, '库里应当留着 /media 地址');
});

test('vchat：视频超过直传上限时回退抽帧，并把原因如实告知', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  // 把上限压到 1KB，就不用真造一个 50MB 素材来验证这条分支。
  const harness = await startHarness({ VIDEO_INLINE_MAX_BYTES: '1024' });
  t.after(() => harness.cleanup());

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-vchat-overlimit-'));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const clip = path.join(tempDir, 'clip.mp4');
  await makeClip(clip);

  const upload = await fetch(`${harness.baseUrl}/api/vchat/uploads`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4' },
    body: await fs.readFile(clip),
  });
  const uploaded = (await upload.json()) as { url: string };

  const providerResponse = await fetch(`${harness.baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'video-understanding-mock',
      base_url: `http://127.0.0.1:${harness.chatPort}`,
      api_key: 'test-video-key',
      chat_endpoint: 'chat_completions',
    }),
  });
  const provider = (await providerResponse.json()) as { id: number };
  await fetch(`${harness.baseUrl}/api/settings/bindings/video_understanding`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider_id: provider.id, model_id: 'mimo-v2.6-pro' }),
  });

  const session = (await (
    await fetch(`${harness.baseUrl}/api/agent/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'vchat 超限回退' }),
    })
  ).json()) as { id: number };

  const turnResponse = await fetch(`${harness.baseUrl}/api/vchat/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '这段视频里发生了什么？', videos: [uploaded.url] }),
  });
  assert.equal(turnResponse.status, 200);
  const turn = (await turnResponse.json()) as { status: string; steps: unknown[] };
  assert.equal(turn.status, 'completed', `turn 未完成：${JSON.stringify(turn.steps)}`);

  const messages =
    (harness.chat.chatCalls()[0]?.body.messages as Array<{ role: string; content: unknown }>) || [];
  const userMessage = messages.find((message) => message.role === 'user');
  const parts = Array.isArray(userMessage?.content)
    ? (userMessage!.content as Array<Record<string, unknown>>)
    : [];
  // 超限就不该再发视频块——发了上游也是 400。
  assert.equal(parts.filter((part) => part.type === 'video_url').length, 0, '超限时不得再发视频块');
  assert.ok(parts.filter((part) => part.type === 'image_url').length > 0, '超限应当回退到采样帧');

  const text = parts
    .filter((part) => part.type === 'text')
    .map((part) => String(part.text || ''))
    .join('\n');
  // 用户选择的是「超限就回退并告知」，所以这里必须真的写出来，不能静默降级。
  assert.match(text, /超过视频直传上限/);
  assert.match(text, /改用采样帧/);
  assert.match(text, /你看到的是\*\*离散采样帧/);
});

test('vchat：确认后的第二轮不会把本机帧地址漏给远端', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  // 这条是真实上游抓到的 bug 的回归锁。mock 网关什么都收，所以必须显式断言
  // 「出站请求里不存在本机 /media 地址」这个不变量——否则确认→编译第二轮必然 400
  // "image_url must either be a base64-encoded image or a URL"。
  const harness = await startHarness();
  t.after(() => harness.cleanup());

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-vchat-history-'));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
  const clip = path.join(tempDir, 'clip.mp4');
  await makeClip(clip);

  const upload = await fetch(`${harness.baseUrl}/api/vchat/uploads`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4' },
    body: await fs.readFile(clip),
  });
  const uploaded = (await upload.json()) as { url: string };

  const session = (await (
    await fetch(`${harness.baseUrl}/api/agent/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'vchat 第二轮不变量' }),
    })
  ).json()) as { id: number };

  const first = await fetch(`${harness.baseUrl}/api/vchat/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '先复述你看到的画面。', videos: [uploaded.url] }),
  });
  assert.equal(first.status, 200);
  const firstTurn = (await first.json()) as { status: string };
  assert.equal(firstTurn.status, 'completed');

  const callsAfterFirst = harness.chat.chatCalls().length;
  // 第二轮就是 UI 上「确认无误」发出的那种纯文字 turn——它自己不带任何附件。
  const second = await fetch(`${harness.baseUrl}/api/vchat/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '确认无误，请按这个方法编译提示词。' }),
  });
  assert.equal(second.status, 200);
  const secondTurn = (await second.json()) as { status: string; error_message?: string };
  assert.equal(
    secondTurn.status,
    'completed',
    `第二轮不应失败：${secondTurn.error_message ?? JSON.stringify(secondTurn)}`,
  );

  const imageUrlsIn = (body: unknown) => {
    const found: string[] = [];
    const walk = (value: unknown) => {
      if (Array.isArray(value)) {
        value.forEach(walk);
        return;
      }
      if (!value || typeof value !== 'object') return;
      const record = value as Record<string, unknown>;
      // 内容块里的图片地址：{ type: 'image_url', image_url: { url } }
      const imageUrl = record.image_url as { url?: unknown } | undefined;
      if (record.type === 'image_url' && typeof imageUrl?.url === 'string') found.push(imageUrl.url);
      Object.values(record).forEach(walk);
    };
    walk(body);
    return found;
  };

  // 不变量：任何一次出站请求里都不能出现本机 `/media` 路径。
  for (const call of harness.chat.chatCalls()) {
    const offenders = imageUrlsIn(call.body).filter((url) => url.startsWith('/media/'));
    assert.deepEqual(offenders, [], `出站请求里漏了本机媒体地址：${offenders.join(', ')}`);
  }

  // 而且不是靠「把历史附件丢掉」修好的：第二轮仍应带着这些帧（内联成 base64）。
  const secondRequest = harness.chat.chatCalls().slice(callsAfterFirst)[0];
  assert.ok(secondRequest, '第二轮应当发生 chat 调用');
  const secondFrames = imageUrlsIn(secondRequest.body);
  assert.ok(secondFrames.length > 0, '第二轮应当仍然带着历史里的采样帧');
  assert.ok(
    secondFrames.every((url) => url.startsWith('data:image/')),
    `历史帧必须是内联字节，实际：${secondFrames[0]?.slice(0, 60)}`,
  );

  // 库里依然只有 /media 地址。
  const detail = (await (await fetch(`${harness.baseUrl}/api/agent/sessions/${session.id}`)).json()) as unknown;
  assert.equal(JSON.stringify(detail).includes('base64'), false, '内联字节不得落库');
  assert.equal(JSON.stringify(detail).includes(uploaded.url), true);
});
