import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * TiTi 角色替换（minimax_h3_zm_titi）端到端：真实子进程 server + 零费用 mock 上游。
 *
 * 这条工作流不是「生成」而是「替换」：一张角色图 + 一段引导视频，提示词选填。
 * 这里验证 ① 提交落在 camel-case 的 `minimax_h3_zm_TiTi` 路径、请求体只有文档里的
 * 五个字段；② 空提示词不被 PROMPT_REQUIRED 拦下；③ 缺图 / 缺视频 / 方形 / 越界时长
 * 都在触达上游之前返回 400，不产生计费。
 */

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

type RecordedRequest = { path: string; body: Record<string, unknown> };

async function startMockAutoDlTiti() {
  const port = await getFreePort();
  const creates: RecordedRequest[] = [];
  const polls: RecordedRequest[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/docs/comfyui_api/') {
      response.setHeader('content-type', 'text/html');
      response.end('<html>AutoDL ComfyUI API</html>');
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_TiTi') {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      creates.push({ path: url.pathname, body });
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: { task_id: 'autodl-titi', status: 'QUEUED' },
          msg: '',
          request_id: 'request-titi',
        }),
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/comfyui/comfyui_workflow/result/autodl-titi') {
      polls.push({ path: url.pathname, body: {} });
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: {
            task_id: 'autodl-titi',
            status: 'SUCCESS',
            results: [
              {
                url: `http://127.0.0.1:${port}/outputs/titi.mp4`,
                type: 'video',
                file_type: 'mp4',
                output_type: 'output',
              },
            ],
          },
          msg: '',
        }),
      );
      return;
    }
    if (url.pathname.startsWith('/outputs/')) {
      const payload = Buffer.from(`mock titi video ${url.pathname}`);
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(payload.length));
      response.end(payload);
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { server, port, creates, polls };
}

async function waitForServer(baseUrl: string, child: ChildProcessWithoutNullStreams) {
  let logs = '';
  child.stdout.on('data', (chunk) => (logs += chunk.toString()));
  child.stderr.on('data', (chunk) => (logs += chunk.toString()));
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Server exited early:\n${logs}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // wait for startup
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start:\n${logs}`);
}

async function waitForGeneration(baseUrl: string, id: number) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/generations/${id}`);
    const item = (await response.json()) as any;
    if (item.status === 'completed' || item.status === 'failed') return item;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Generation #${id} did not finish`);
}

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

test('TiTi 角色替换走编辑提交：角色图 + 引导视频，空提示词放行，缺参在上游前拦下', async (t) => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-autodl-titi-'));
  const media = path.join(temporary, 'media');
  await fs.mkdir(media, { recursive: true });
  const mock = await startMockAutoDlTiti();
  const appPort = await getFreePort();
  const base = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      DB_PATH: path.join(temporary, 'test.db'),
      MEDIA_DIR: media,
      PUBLIC_BASE_URL: base,
      GENERATE_RATE_LIMIT: '100',
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'mock-only',
      XAI_HEALTH_PATH: '/docs/comfyui_api/',
      XAI_CHAT_MODEL: 'mock-chat',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    child.kill();
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(mock.server);
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await waitForServer(base, child);

  const bind = await fetch(`${base}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_zm_titi' }),
  });
  assert.equal(bind.status, 200);
  assert.equal(((await bind.json()) as any).binding.family, 'autodl');

  const character = `data:image/png;base64,${Buffer.from('titi-character').toString('base64')}`;
  const guide = 'https://cdn.example.com/guide.mp4';
  const post = async (key: string, body: Record<string, unknown>) => {
    const response = await fetch(`${base}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(body),
    });
    return { status: response.status, payload: (await response.json()) as any };
  };

  // 空提示词：官方说选填，界面也不该被迫写一句。
  const emptyPrompt = await post('titi-empty-prompt', {
    prompt: '',
    model: 'minimax_h3_zm_titi',
    mode: 'edit',
    video_url: guide,
    image_url: character,
    duration: 12,
    aspect_ratio: '9:16',
    resolution: '768p',
  });
  assert.equal(emptyPrompt.status, 202);
  const finished = await waitForGeneration(base, emptyPrompt.payload.id);
  assert.equal(finished.status, 'completed', finished.error_message);
  assert.equal(mock.creates.length, 1);
  const first = mock.creates[0];
  assert.equal(first.path, '/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_TiTi');
  assert.deepEqual(first.body, {
    duration: 12,
    ref_image: character,
    ref_video: guide,
    resolution: '768p竖',
  });
  assert.equal(first.body.prompt, undefined, 'empty prompt must not be sent as a field');
  // 记录里保留原始引导视频地址，重提时还能重新发布。
  const stored = JSON.parse(finished.assets[0].input_json);
  assert.equal(stored.video_url, guide);
  assert.equal(stored.mode, 'edit');

  // 有提示词：只发一段简单说明，且按横向比例换成 768p横。
  const withPrompt = await post('titi-with-prompt', {
    prompt: '保留手里的话筒',
    model: 'minimax_h3_zm_titi',
    mode: 'edit',
    video_url: guide,
    image_url: character,
    duration: 5,
    aspect_ratio: '16:9',
    optimize_prompt: true,
  });
  assert.equal(withPrompt.status, 202);
  const secondDone = await waitForGeneration(base, withPrompt.payload.id);
  assert.equal(secondDone.status, 'completed', secondDone.error_message);
  const second = mock.creates.at(-1)!;
  assert.equal(second.body.prompt, '保留手里的话筒');
  assert.equal(second.body.resolution, '768p横');
  assert.equal(second.body.duration, 5);
  // TiTi 不走 H3 改写：上游收到的就是用户原话。
  assert.equal(secondDone.assets[0].prompt, '保留手里的话筒');

  const countBeforeRejects = mock.creates.length;
  const missingVideo = await post('titi-missing-video', {
    prompt: '', model: 'minimax_h3_zm_titi', mode: 'edit', image_url: character,
  });
  assert.equal(missingVideo.status, 400);
  assert.equal(missingVideo.payload.error.code, 'AUTODL_TITI_VIDEO_REQUIRED');

  const missingImage = await post('titi-missing-image', {
    prompt: '', model: 'minimax_h3_zm_titi', mode: 'edit', video_url: guide,
  });
  assert.equal(missingImage.status, 400);
  assert.equal(missingImage.payload.error.code, 'AUTODL_TITI_IMAGE_REQUIRED');

  const square = await post('titi-square', {
    prompt: '', model: 'minimax_h3_zm_titi', mode: 'edit', video_url: guide, image_url: character, aspect_ratio: '1:1',
  });
  assert.equal(square.status, 400);
  assert.equal(square.payload.error.code, 'AUTODL_RATIO_UNSUPPORTED');

  const tooLong = await post('titi-too-long', {
    prompt: '', model: 'minimax_h3_zm_titi', mode: 'edit', video_url: guide, image_url: character, duration: 40,
  });
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.payload.error.code, 'AUTODL_TITI_DURATION_INVALID');

  // 本地 / 内网地址上游拉不到：提交前就拒绝，而不是等任务失败。
  const privateVideo = await post('titi-private-video', {
    prompt: '', model: 'minimax_h3_zm_titi', mode: 'edit', video_url: 'http://192.168.1.9/guide.mp4', image_url: character,
  });
  assert.equal(privateVideo.status, 400);
  assert.equal(privateVideo.payload.error.code, 'AUTODL_TITI_VIDEO_NOT_PUBLIC');

  assert.equal(mock.creates.length, countBeforeRejects, 'invalid inputs must not reach the billed endpoint');
});
