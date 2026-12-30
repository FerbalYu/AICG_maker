import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * TiTiM 多角色动迁替换（minimax_h3_zm_titim）端到端：真实子进程 server + 零费用 mock 上游。
 *
 * 这条工作流把 TiTi 的单张 `ref_image` 换成 `ref_image_0..8`（最多 9 张角色图，按顺序
 * 对应引导视频里的角色），另加一个可选英文 `video_subject_to_replace`（默认 person）。
 * 这里验证 ① 多张图按顺序落成 ref_image_0/1/2，追踪对象原样发给上游；② 空提示词放行；
 * ③ 超过 9 张、中文追踪对象、参考音频、方形 / 越界时长都在触达上游之前返回 400，不产生计费。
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

async function startMockAutoDlTitim() {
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
    if (request.method === 'POST' && url.pathname === '/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_titim') {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      creates.push({ path: url.pathname, body });
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: { task_id: 'autodl-titim', status: 'QUEUED' },
          msg: '',
          request_id: 'request-titim',
        }),
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/comfyui/comfyui_workflow/result/autodl-titim') {
      polls.push({ path: url.pathname, body: {} });
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: {
            task_id: 'autodl-titim',
            status: 'SUCCESS',
            results: [
              {
                url: `http://127.0.0.1:${port}/outputs/titim.mp4`,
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
      const payload = Buffer.from(`mock titim video ${url.pathname}`);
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

test('TiTiM 多角色替换：多张角色图按序编号、追踪对象原样透传，越界入参在上游前拦下', async (t) => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-autodl-titim-'));
  const media = path.join(temporary, 'media');
  await fs.mkdir(media, { recursive: true });
  const mock = await startMockAutoDlTitim();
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
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_zm_titim' }),
  });
  assert.equal(bind.status, 200);
  assert.equal(((await bind.json()) as any).binding.family, 'autodl');

  const character = (name: string) => `data:image/png;base64,${Buffer.from(name).toString('base64')}`;
  const first = character('titim-hero');
  const second = character('titim-rival');
  const third = character('titim-dog');
  const guide = 'https://cdn.example.com/group-guide.mp4';
  const post = async (key: string, body: Record<string, unknown>) => {
    const response = await fetch(`${base}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(body),
    });
    return { status: response.status, payload: (await response.json()) as any };
  };

  // 空提示词 + 3 张角色图 + 英文追踪对象：工作流自带替换指令，提示词是可选的。
  const threeCharacters = await post('titim-three-characters', {
    prompt: '',
    model: 'minimax_h3_zm_titim',
    mode: 'edit',
    video_url: guide,
    image_url: first,
    reference_image_urls: [second, third],
    video_subject_to_replace: ' dog,  cat ',
    duration: 8,
    aspect_ratio: '9:16',
    resolution: '768p',
  });
  assert.equal(threeCharacters.status, 202, JSON.stringify(threeCharacters.payload));
  const finished = await waitForGeneration(base, threeCharacters.payload.id);
  assert.equal(finished.status, 'completed', finished.error_message);
  assert.equal(mock.creates.length, 1);
  const recorded = mock.creates[0];
  assert.equal(recorded.path, '/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_titim');
  assert.deepEqual(recorded.body, {
    duration: 8,
    ref_video: guide,
    resolution: '768p竖',
    ref_image_0: first,
    ref_image_1: second,
    ref_image_2: third,
    // 首尾空白压缩成单个空格，大小写与逗号原样保留。
    video_subject_to_replace: 'dog, cat',
  });
  assert.equal(recorded.body.prompt, undefined, 'empty prompt must not be sent as a field');
  const stored = JSON.parse(finished.assets[0].input_json);
  assert.equal(stored.video_url, guide);
  assert.equal(stored.mode, 'edit');
  assert.equal(stored.video_subject_to_replace, 'dog, cat');
  // 补充角色图落库前会从 data URI 物化成 media/refs 下的本地文件，顺序保持不变。
  assert.equal(stored.reference_image_urls.length, 2);
  for (const url of stored.reference_image_urls) {
    assert.match(String(url), /\/media\/refs\/.+\.png$/);
  }

  // 有提示词：横向比例换成 768p横，且 TiTiM 同样不做 H3 改写。
  const withPrompt = await post('titim-with-prompt', {
    prompt: '让主角把话筒递给旁边的人',
    model: 'minimax_h3_zm_titim',
    mode: 'edit',
    video_url: guide,
    image_url: first,
    duration: 5,
    aspect_ratio: '16:9',
    optimize_prompt: true,
  });
  assert.equal(withPrompt.status, 202, JSON.stringify(withPrompt.payload));
  const secondDone = await waitForGeneration(base, withPrompt.payload.id);
  assert.equal(secondDone.status, 'completed', secondDone.error_message);
  const latest = mock.creates.at(-1)!;
  assert.equal(latest.body.prompt, '让主角把话筒递给旁边的人');
  assert.equal(latest.body.resolution, '768p横');
  assert.equal(latest.body.duration, 5);
  assert.equal(latest.body.ref_image_1, undefined, 'a single image must not invent index 1');
  assert.equal(latest.body.video_subject_to_replace, undefined, 'no subject means the upstream default');
  assert.equal(secondDone.assets[0].prompt, '让主角把话筒递给旁边的人');

  const countBeforeRejects = mock.creates.length;

  const tooMany = await post('titim-too-many', {
    prompt: '',
    model: 'minimax_h3_zm_titim',
    mode: 'edit',
    video_url: guide,
    image_url: first,
    reference_image_urls: Array.from({ length: 9 }, (_, index) => character(`extra-${index}`)),
  });
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.payload.error.code, 'AUTODL_TITIM_IMAGE_LIMIT');

  const chineseSubject = await post('titim-chinese-subject', {
    prompt: '',
    model: 'minimax_h3_zm_titim',
    mode: 'edit',
    video_url: guide,
    image_url: first,
    video_subject_to_replace: '小狗',
  });
  assert.equal(chineseSubject.status, 400);
  assert.equal(chineseSubject.payload.error.code, 'AUTODL_TITIM_SUBJECT_INVALID');

  const audioConflict = await post('titim-audio', {
    prompt: '',
    model: 'minimax_h3_zm_titim',
    mode: 'edit',
    video_url: guide,
    image_url: first,
    reference_audio_urls: ['https://cdn.example.com/voice.mp3'],
  });
  assert.equal(audioConflict.status, 400);
  assert.equal(audioConflict.payload.error.code, 'AUTODL_TITIM_INPUT_CONFLICT');

  const missingVideo = await post('titim-missing-video', {
    prompt: '', model: 'minimax_h3_zm_titim', mode: 'edit', image_url: first,
  });
  assert.equal(missingVideo.status, 400);
  assert.equal(missingVideo.payload.error.code, 'AUTODL_TITI_VIDEO_REQUIRED');

  const missingImage = await post('titim-missing-image', {
    prompt: '', model: 'minimax_h3_zm_titim', mode: 'edit', video_url: guide,
  });
  assert.equal(missingImage.status, 400);
  assert.equal(missingImage.payload.error.code, 'AUTODL_TITIM_IMAGE_REQUIRED');

  const square = await post('titim-square', {
    prompt: '', model: 'minimax_h3_zm_titim', mode: 'edit', video_url: guide, image_url: first, aspect_ratio: '1:1',
  });
  assert.equal(square.status, 400);
  assert.equal(square.payload.error.code, 'AUTODL_RATIO_UNSUPPORTED');

  const tooLong = await post('titim-too-long', {
    prompt: '', model: 'minimax_h3_zm_titim', mode: 'edit', video_url: guide, image_url: first, duration: 26,
  });
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.payload.error.code, 'AUTODL_TITI_DURATION_INVALID');

  assert.equal(mock.creates.length, countBeforeRejects, 'invalid inputs must not reach the billed endpoint');
});
