import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * 动作优化版（minimax_h3_adl_int8_action）端到端：真实子进程 server + 零费用 mock 上游。
 *
 * 它是标准多图多音频契约：九图三音、1–15 秒、支持 1:1、可锁种子；区别在于
 * prompt 上限 15000（其余 H3 工作流 20000）以及必填的 ref_image_0。这里验证
 * 绑定/显式选择都能选中新路径、方形与参考素材正确落成字段、无参考图用 blank 图占位、
 * 超长提示词与越界入参在触达上游之前返回 400，不产生计费。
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

async function startMockAutoDlAction() {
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
    if (
      request.method === 'POST' &&
      url.pathname === '/api/v1/comfyui/comfyui_workflow/minimax_h3_adl_int8_action'
    ) {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      creates.push({ path: url.pathname, body });
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: { task_id: 'autodl-action', status: 'QUEUED' },
          msg: '',
          request_id: 'request-action',
        }),
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/comfyui/comfyui_workflow/result/autodl-action') {
      polls.push({ path: url.pathname, body: {} });
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: {
            task_id: 'autodl-action',
            status: 'SUCCESS',
            results: [
              {
                url: `http://127.0.0.1:${port}/outputs/action.mp4`,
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
      const payload = Buffer.from(`mock action video ${url.pathname}`);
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

test('动作优化版 INT8：新工作流可绑定、方形与多图多音正确提交、15000 上限在上游前拦下', async (t) => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-autodl-action-'));
  const media = path.join(temporary, 'media');
  await fs.mkdir(media, { recursive: true });
  const mock = await startMockAutoDlAction();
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
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_adl_int8_action' }),
  });
  assert.equal(bind.status, 200);
  assert.equal(((await bind.json()) as any).binding.family, 'autodl');

  const catalog = (await (await fetch(`${base}/api/autodl/video-workflows`)).json()) as any;
  const item = catalog.items.find((entry: any) => entry.id === 'minimax_h3_adl_int8_action');
  assert.ok(item, 'composer catalog must expose the new workflow');
  assert.equal(item.supportsSquare, true);
  assert.equal(item.supportsSeed, true);
  assert.deepEqual(item.resolutionTiers, ['480p', '768p']);

  const image = (name: string) => `data:image/png;base64,${Buffer.from(name).toString('base64')}`;
  const first = image('action-hero');
  const second = image('action-rival');
  const audio = 'data:audio/mpeg;base64,AAAA';
  const post = async (key: string, body: Record<string, unknown>) => {
    const response = await fetch(`${base}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(body),
    });
    return { status: response.status, payload: (await response.json()) as any };
  };

  // 方形 + 2 图 + 1 音 + 7 秒：命中新工作流路径，参数原样落成字段。
  const square = await post('action-square', {
    prompt: '动作戏：0–2 秒跃起劈下，2–4 秒旋身扫腿',
    model: 'minimax_h3_adl_int8_action',
    aspect_ratio: '1:1',
    resolution: '480p',
    duration: 7,
    reference_image_urls: [first, second],
    reference_audio_urls: [audio],
    optimize_prompt: false,
  });
  assert.equal(square.status, 202, JSON.stringify(square.payload));
  const finished = await waitForGeneration(base, square.payload.id);
  assert.equal(finished.status, 'completed', finished.error_message);
  assert.equal(mock.creates.length, 1);
  const recorded = mock.creates[0];
  assert.equal(recorded.path, '/api/v1/comfyui/comfyui_workflow/minimax_h3_adl_int8_action');
  assert.equal(recorded.body.prompt, '动作戏：0–2 秒跃起劈下，2–4 秒旋身扫腿');
  assert.equal(recorded.body.resolution, '480p(1:1)');
  assert.equal(recorded.body.duration, 7);
  assert.equal(recorded.body.ref_image_0, first);
  assert.equal(recorded.body.ref_image_1, second);
  assert.equal(recorded.body.ref_audio_0, audio);
  assert.equal(Number.isInteger(recorded.body.seed), true);
  assert.ok(Number(recorded.body.seed) >= 1 && Number(recorded.body.seed) < 1_000_000_000_000_000);
  const stored = JSON.parse(finished.assets[0].input_json);
  assert.equal(stored.workflow_id, 'minimax_h3_adl_int8_action');
  assert.equal(stored.resolution, '480p');
  assert.equal(stored.aspect_ratio, '1:1');

  // 无参考图的纯文本仍走新工作流，ref_image_0 用官方 blank 图占位；横屏 768p。
  const textOnly = await post('action-text-only', {
    prompt: '奔跑穿过街道',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 5,
    optimize_prompt: false,
  });
  assert.equal(textOnly.status, 202, JSON.stringify(textOnly.payload));
  const textDone = await waitForGeneration(base, textOnly.payload.id);
  assert.equal(textDone.status, 'completed', textDone.error_message);
  const latest = mock.creates.at(-1)!;
  assert.equal(latest.path, '/api/v1/comfyui/comfyui_workflow/minimax_h3_adl_int8_action');
  assert.equal(latest.body.resolution, '768p横');
  assert.equal(latest.body.ref_image_0, 'https://codewithgpu.ks3-cn-beijing.ksyuncs.com/comfyui_api/blank/blank.png');
  assert.equal(latest.body.ref_image_1, undefined);
  assert.equal(latest.body.ref_audio_0, undefined);

  const countBeforeRejects = mock.creates.length;

  const tooLong = await post('action-too-long', {
    prompt: 'x'.repeat(15001),
    aspect_ratio: '16:9',
    duration: 5,
    optimize_prompt: false,
  });
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.payload.error.code, 'AUTODL_PROMPT_TOO_LONG');
  assert.match(tooLong.payload.error.message, /15000/);
  assert.match(tooLong.payload.error.message, /15001/);

  const tooLongDuration = await post('action-duration', {
    prompt: '奔跑',
    aspect_ratio: '16:9',
    duration: 16,
    optimize_prompt: false,
  });
  assert.equal(tooLongDuration.status, 400);
  assert.equal(tooLongDuration.payload.error.code, 'AUTODL_DURATION_INVALID');

  const tooManyImages = await post('action-images', {
    prompt: '奔跑',
    reference_image_urls: Array.from({ length: 10 }, (_, index) => image(`extra-${index}`)),
    optimize_prompt: false,
  });
  assert.equal(tooManyImages.status, 400);
  assert.equal(tooManyImages.payload.error.code, 'AUTODL_REFERENCE_IMAGE_LIMIT');

  const tooManyAudios = await post('action-audios', {
    prompt: '奔跑',
    reference_audio_urls: [audio, audio, audio, audio],
    optimize_prompt: false,
  });
  assert.equal(tooManyAudios.status, 400);
  assert.equal(tooManyAudios.payload.error.code, 'AUTODL_REFERENCE_AUDIO_LIMIT');

  assert.equal(mock.creates.length, countBeforeRejects, 'invalid inputs must not reach the billed endpoint');
});
