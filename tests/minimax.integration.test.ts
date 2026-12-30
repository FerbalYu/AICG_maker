import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sqlite3 from 'sqlite3';

async function getFreePort(): Promise<number> {
  const server = createServer((_request, response) => { response.statusCode = 204; response.end(); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to reserve port');
  const port = address.port;
  let allowed = true;
  try {
    // Windows can allocate a port such as 3659 that fetch rejects even though
    // the server is listening. Probe our reserved socket before using the port.
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) });
  } catch (error) {
    if ((error as { cause?: { message?: string } }).cause?.message === 'bad port') allowed = false;
    else throw error;
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
  return allowed ? port : getFreePort();
}

async function readBody(request: import('node:http').IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

type RecordedRequest = {
  path: string;
  authorization: string;
  body: Record<string, unknown>;
};

/**
 * 官方 MiniMax 平台的最小替身：创建任务返回 task_id，第一次查询仍在排队，
 * 之后返回产物地址；/files/* 提供可下载的 mp4。
 */
async function startMockMiniMax() {
  const port = await getFreePort();
  const creates: RecordedRequest[] = [];
  const regenerations: RecordedRequest[] = [];
  const polls: string[] = [];
  let sequence = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const authorization = String(request.headers.authorization || '');
    const json = (payload: unknown, status = 200) => {
      response.statusCode = status;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(payload));
    };

    if (request.method === 'POST' && url.pathname === '/v2/video_generation') {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      creates.push({ path: url.pathname, authorization, body });
      sequence += 1;
      json({ task_id: `mm-gen-${sequence}` });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/v2/video_regeneration') {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      regenerations.push({ path: url.pathname, authorization, body });
      sequence += 1;
      json({ task_id: `mm-regen-${sequence}` });
      return;
    }

    const query = /^\/v2\/query\/video_generation\/(.+)$/.exec(url.pathname);
    if (request.method === 'GET' && query) {
      const taskId = decodeURIComponent(query[1]);
      polls.push(taskId);
      const seen = polls.filter((id) => id === taskId).length;
      if (seen === 1) {
        json({ task: { id: taskId, model: 'MiniMax-H3', status: 'queued', task_type: 'generation' } });
        return;
      }
      const regeneration = taskId.startsWith('mm-regen');
      json({
        task: {
          id: taskId,
          model: 'MiniMax-H3',
          status: 'succeeded',
          created_at: 1785125529,
          updated_at: 1785125946,
          content: { url: `http://127.0.0.1:${port}/files/${taskId}.mp4` },
          resolution: regeneration ? '2K' : '768P',
          duration: 6,
          ratio: '16:9',
          task_type: regeneration ? 'regeneration' : 'generation',
          modality: 'video',
        },
      });
      return;
    }

    if (request.method === 'GET' && url.pathname.startsWith('/files/')) {
      response.setHeader('content-type', 'video/mp4');
      response.end(Buffer.from(`mock-mp4:${url.pathname}`));
      return;
    }

    // xAI 形状的视频链路，用来验证「非 H3 系列产物不允许提升」。
    if (request.method === 'POST' && url.pathname === '/v1/videos/generations') {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      creates.push({ path: url.pathname, authorization, body });
      json({ request_id: 'xai-video-1' });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/v1/videos/xai-video-1') {
      json({
        status: 'done',
        progress: 100,
        model: 'grok-imagine-video-1.5',
        video: { url: `http://127.0.0.1:${port}/files/xai-video-1.mp4`, duration: 6 },
      });
      return;
    }

    response.statusCode = 404;
    json({ error: { message: 'not found' } });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { server, port, creates, regenerations, polls };
}

/** AutoDL.Art 的最小替身：H3 工作流创建任务 + ComfyUI result 轮询 + 产物下载。 */
async function startMockAutoDl() {
  const port = await getFreePort();
  const creates: RecordedRequest[] = [];
  const polls: string[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const json = (payload: unknown, status = 200) => {
      response.statusCode = status;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(payload));
    };
    if (url.pathname === '/docs/comfyui_api/') {
      response.setHeader('content-type', 'text/html');
      response.end('<html>AutoDL ComfyUI API</html>');
      return;
    }
    const create = /^\/api\/v1\/comfyui\/comfyui_workflow\/(minimax_h3_.+)$/.exec(url.pathname);
    if (request.method === 'POST' && create) {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      creates.push({
        path: url.pathname,
        authorization: String(request.headers.authorization || ''),
        body,
      });
      json({ code: 'Success', data: { task_id: `autodl-${creates.length}`, status: 'QUEUED' }, msg: '' });
      return;
    }
    const poll = /^\/api\/v1\/comfyui\/comfyui_workflow\/result\/(autodl-.+)$/.exec(url.pathname);
    if (request.method === 'GET' && poll) {
      const taskId = poll[1];
      polls.push(taskId);
      json({
        code: 'Success',
        data: {
          task_id: taskId,
          status: 'SUCCESS',
          results: [
            { url: `http://127.0.0.1:${port}/outputs/${taskId}.mp4`, type: 'video', file_type: 'mp4' },
          ],
        },
        msg: '',
      });
      return;
    }
    if (request.method === 'GET' && url.pathname.startsWith('/outputs/')) {
      response.setHeader('content-type', 'video/mp4');
      response.end(autoDlVideoBytes(url.pathname));
      return;
    }
    json({ error: { message: 'not found' } }, 404);
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { server, port, creates, polls };
}

/** AutoDL 产物的确定字节：再生成内联的 base64 必须与它逐字节一致。 */
function autoDlVideoBytes(pathname: string) {
  return Buffer.from(`mock-autodl-768p:${pathname}`);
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
      // wait for startup
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start:\n${logs}`);
}

async function waitForGeneration(baseUrl: string, id: number) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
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

test('MiniMax official H3 accepts multimodal content and stores its task id', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-minimax-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  await fs.mkdir(mediaDir, { recursive: true });
  await fs.writeFile(path.join(mediaDir, 'first.png'), Buffer.from('local-first-frame'));
  await fs.writeFile(path.join(mediaDir, 'ref.png'), Buffer.from('local-reference-frame'));
  const mock = await startMockMiniMax();
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const mockBaseUrl = `http://127.0.0.1:${mock.port}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      DB_PATH: dbPath,
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      GENERATE_RATE_LIMIT: '100',
      XAI_API_BASE_URL: mockBaseUrl,
      XAI_API_KEY: 'minimax-official-token',
      XAI_HEALTH_PATH: '/v2/query/video_generation',
      XAI_CHAT_MODEL: 'mock-chat',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(mock.server);
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  await waitForServer(baseUrl, child);
  const bind = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'MiniMax-H3' }),
  });
  assert.equal(bind.status, 200);
  assert.equal(((await bind.json()) as any).binding.family, 'minimax');

  const post = async (key: string, body: Record<string, unknown>) => {
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ optimize_prompt: false, ...body }),
    });
    return { status: response.status, payload: (await response.json()) as any };
  };
  const completed = async (key: string, body: Record<string, unknown>) => {
    const created = await post(key, body);
    assert.equal(created.status, 202, JSON.stringify(created.payload));
    const generation = await waitForGeneration(baseUrl, created.payload.id);
    assert.equal(generation.status, 'completed', JSON.stringify(generation.error_message));
    return generation;
  };

  // 文生视频：content 只有 text，比例必须显式给出且不能是 adaptive。
  const textOnly = await completed('minimax-text-0001', {
    prompt: 'a paper boat drifts across a rain-soaked windowsill',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 6,
  });
  assert.equal(textOnly.assets[0].request_id, 'mm-gen-1');
  assert.ok(await fs.stat(path.join(mediaDir, textOnly.assets[0].local_path)));
  const textCreate = mock.creates[0];
  assert.equal(textCreate.path, '/v2/video_generation');
  assert.equal(textCreate.authorization, 'Bearer minimax-official-token');
  const submittedText = String((textCreate.body as any).content[0].text);
  assert.equal(submittedText, 'a paper boat drifts across a rain-soaked windowsill');
  assert.doesNotMatch(submittedText, /对白硬性规则|逐字台词校验清单|Dialogue: none/);
  assert.deepEqual({ ...textCreate.body, content: [{ type: 'text', text: 'a paper boat drifts across a rain-soaked windowsill' }] }, {
    model: 'MiniMax-H3',
    content: [{ type: 'text', text: 'a paper boat drifts across a rain-soaked windowsill' }],
    resolution: '768P',
    duration: 6,
    ratio: '16:9',
  });

  // 首尾帧：本地素材必须还原成 data URI，远端 URL 原样透传。
  const frames = await completed('minimax-frames-0001', {
    prompt: 'the door swings open and light floods the hallway',
    aspect_ratio: '9:16',
    resolution: '2k',
    duration: 8,
    image_url: '/media/first.png',
    last_frame_url: 'https://cdn.example.com/last.png',
  });
  assert.equal(frames.assets[0].request_id, 'mm-gen-2');
  const framesCreate = mock.creates[1].body as any;
  assert.equal(framesCreate.resolution, '2K');
  assert.equal(framesCreate.ratio, 'adaptive');
  assert.equal(framesCreate.content[1].role, 'first_frame');
  assert.match(String(framesCreate.content[1].image_url.url), /^data:image\/png;base64,/);
  assert.deepEqual(framesCreate.content[2], {
    type: 'image_url',
    image_url: { url: 'https://cdn.example.com/last.png' },
    role: 'last_frame',
  });

  // 多模态参考：参考图 + 参考音频，互斥于首尾帧。
  const references = await completed('minimax-references-0001', {
    prompt: 'the same woman speaks the cloned line',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 10,
    reference_image_urls: ['/media/ref.png', 'data:image/png;base64,aW1hZ2U='],
    reference_audio_urls: ['data:audio/mpeg;base64,YXVkaW8='],
  });
  assert.equal(references.assets[0].request_id, 'mm-gen-3');
  const referenceCreate = mock.creates[2].body as any;
  assert.equal(referenceCreate.ratio, '16:9');
  assert.deepEqual(
    referenceCreate.content.map((item: any) => item.role ?? item.type),
    ['text', 'reference_image', 'reference_image', 'reference_audio'],
  );
  assert.match(String(referenceCreate.content[1].image_url.url), /^data:image\/png;base64,/);
  assert.equal(referenceCreate.content[2].image_url.url, 'data:image/png;base64,aW1hZ2U=');
  assert.deepEqual(referenceCreate.content[3].audio_url, { url: 'data:audio/mpeg;base64,YXVkaW8=' });

  // 首尾帧与多模态参考不能混用。
  const conflict = await post('minimax-conflict-0001', {
    prompt: 'mixed inputs',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 6,
    image_url: '/media/first.png',
    reference_image_urls: ['/media/ref.png'],
  });
  assert.equal(conflict.status, 400);
  assert.equal(conflict.payload.error.code, 'MINIMAX_VIDEO_INPUT_CONFLICT');

  // H3-Max 没有 2K。
  const fastMax = await post('minimax-fast-2k-0001', {
    prompt: 'too high for the fast model',
    model: 'MiniMax-H3-Max',
    aspect_ratio: '16:9',
    resolution: '2k',
    duration: 6,
  });
  assert.equal(fastMax.status, 400);
  assert.equal(fastMax.payload.error.code, 'MINIMAX_RESOLUTION_UNSUPPORTED');

  // 首尾帧只给尾帧会被拦下。
  const loneFrame = await post('minimax-lone-frame-0001', {
    prompt: 'last frame only',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 6,
    last_frame_url: 'https://cdn.example.com/last.png',
  });
  assert.equal(loneFrame.status, 400);
  assert.equal(loneFrame.payload.error.code, 'MINIMAX_FIRST_FRAME_REQUIRED');

  // 视频编辑没有官方接口。
  const edit = await post('minimax-edit-0001', {
    prompt: 'edit an existing video',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 6,
    video_url: 'https://cdn.example.com/source.mp4',
  });
  assert.equal(edit.status, 400);
  assert.equal(edit.payload.error.code, 'PROVIDER_VIDEO_EDIT_UNSUPPORTED');

  assert.equal(mock.creates.length, 3);
});

test('official 2K boost resends an AutoDL 768P video with its prompt and materials', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-minimax-boost-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  await fs.mkdir(mediaDir, { recursive: true });
  const referenceBytes = Buffer.from('local-reference-frame');
  await fs.writeFile(path.join(mediaDir, 'ref.png'), referenceBytes);
  const official = await startMockMiniMax();
  const autodl = await startMockAutoDl();
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      DB_PATH: dbPath,
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      GENERATE_RATE_LIMIT: '100',
      // 生成走 AutoDL（视频能力绑定），2K 提升走官方账号。
      XAI_API_BASE_URL: `http://127.0.0.1:${autodl.port}`,
      XAI_API_KEY: 'autodl-raw-token',
      XAI_HEALTH_PATH: '/docs/comfyui_api/',
      XAI_CHAT_MODEL: 'mock-chat',
      MINIMAX_H3_CONTEXT_API_KEY: 'official-minimax-token',
      MINIMAX_H3_CONTEXT_CREATE_URL: `http://127.0.0.1:${official.port}/v2/h3_context_ir`,
      MINIMAX_H3_CONTEXT_QUERY_URL: `http://127.0.0.1:${official.port}/v2/query/video_generation/{task_id}`,
      MINIMAX_H3_REGENERATION_URL: `http://127.0.0.1:${official.port}/v2/video_regeneration`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(official.server);
    await closeServer(autodl.server);
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  await waitForServer(baseUrl, child);
  const bind = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_zm_u24' }),
  });
  assert.equal(((await bind.json()) as any).binding.family, 'autodl');

  const submit = async (key: string, body: Record<string, unknown>) => {
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ optimize_prompt: false, ...body }),
    });
    const text = await response.text();
    assert.equal(response.status, 202, text);
    const created = JSON.parse(text) as any;
    const generation = await waitForGeneration(baseUrl, created.id);
    assert.equal(generation.status, 'completed', JSON.stringify(generation.error_message));
    return generation;
  };

  const boost = async (generationId: number, body: Record<string, unknown>) => {
    const response = await fetch(`${baseUrl}/api/generations/${generationId}/video-regeneration`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, payload: (await response.json()) as any };
  };

  // 源视频：AutoDL 的 768P 产物，带 1 张参考图 + 1 段参考音频（多图音频素材）。
  const source = await submit('minimax-boost-source-0001', {
    prompt: 'a lighthouse keeper watches the storm roll in',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 10,
    reference_image_urls: ['/media/ref.png'],
    reference_audio_urls: ['data:audio/mpeg;base64,YXVkaW8='],
  });
  const sourceAsset = source.assets[0];
  assert.equal(sourceAsset.request_id, 'autodl-1');
  const sourceBytes = await fs.readFile(path.join(mediaDir, sourceAsset.local_path));
  assert.deepEqual(sourceBytes, autoDlVideoBytes('/outputs/autodl-1.mp4'));

  // 公网地址填成本机地址会被提前拦下（官方服务器拉不到 localhost）。
  const localOverride = await boost(source.id, {
    asset_id: sourceAsset.id,
    base_video_url: 'http://localhost:3001/media/source.mp4',
  });
  assert.equal(localOverride.status, 400);
  assert.equal(localOverride.payload.error.code, 'MINIMAX_BASE_VIDEO_NOT_PUBLIC');

  // 默认：把本机已下载的 768P 视频内联成 base64，连同当时的提示词和素材一起重发。
  const created = await boost(source.id, { asset_id: sourceAsset.id });
  assert.equal(created.status, 202, JSON.stringify(created.payload));
  assert.equal(created.payload.regeneration.mode, 'base_video');
  assert.equal(created.payload.regeneration.source_asset_id, sourceAsset.id);
  assert.equal(created.payload.regeneration.base_video, 'inline:base64');

  // 账单取证：记的是官方端点，不是当前绑定的 AutoDL。
  const createdMeta = JSON.parse(String(created.payload.meta_json)) as any;
  assert.equal(createdMeta.regeneration_task_id, created.payload.regeneration.task_id);
  assert.equal(createdMeta.regeneration_source_asset_id, sourceAsset.id);
  assert.equal(createdMeta.regeneration_base_video, 'inline:base64');
  assert.equal(createdMeta.upstream_request.model, 'MiniMax-H3');
  assert.equal(createdMeta.upstream_request.capability, 'video');
  assert.equal(createdMeta.upstream_request.source, 'official_regeneration');
  assert.match(
    String(createdMeta.upstream_request.base_url),
    /\/v2\/video_regeneration$/,
  );

  assert.equal(official.regenerations.length, 1);
  const sent = official.regenerations[0];
  assert.equal(sent.path, '/v2/video_regeneration');
  assert.equal(sent.authorization, 'Bearer official-minimax-token');
  const sentBody = sent.body as any;
  assert.equal(sentBody.model, 'MiniMax-H3');
  assert.equal(sentBody.resolution, '2K');
  assert.deepEqual(
    sentBody.content.map((item: any) => item.role ?? item.type),
    ['text', 'reference_image', 'reference_audio', 'base_video'],
    JSON.stringify(sentBody.content.map((item: any) => item.role ?? item.type)),
  );
  assert.equal(sentBody.content[0].text, 'a lighthouse keeper watches the storm roll in');
  assert.doesNotMatch(String(sentBody.content[0].text), /对白硬性规则|逐字台词校验清单|Dialogue: none/);
  const referenceDataUri = String(sentBody.content[1].image_url.url);
  assert.match(referenceDataUri, /^data:image\/png;base64,/);
  assert.deepEqual(Buffer.from(referenceDataUri.split(',')[1], 'base64'), referenceBytes);
  assert.deepEqual(sentBody.content[2].audio_url, { url: 'data:audio/mpeg;base64,YXVkaW8=' });
  const inlineVideo = String(sentBody.content[3].video_url.url);
  assert.match(inlineVideo, /^data:video\/mp4;base64,/);
  assert.deepEqual(
    Buffer.from(inlineVideo.split(',')[1], 'base64'),
    autoDlVideoBytes('/outputs/autodl-1.mp4'),
    '内联的必须是本机已下载的那份 768P 产物，逐字节一致',
  );

  // 后台轮询必须去官方平台，而不是当前绑定的 AutoDL。
  const boosted = await waitForGeneration(baseUrl, source.id);
  assert.equal(boosted.status, 'completed', JSON.stringify(boosted.error_message));
  const boostAsset = boosted.assets.find((asset: any) => asset.mode === 'regenerate');
  assert.ok(boostAsset, JSON.stringify(boosted.assets));
  assert.equal(boostAsset.request_id, 'mm-regen-1');
  assert.ok(await fs.stat(path.join(mediaDir, boostAsset.local_path)));
  assert.deepEqual(await fs.readFile(path.join(mediaDir, boostAsset.local_path)), Buffer.from('mock-mp4:/files/mm-regen-1.mp4'));
  assert.ok(official.polls.includes('mm-regen-1'), JSON.stringify(official.polls));
  assert.ok(
    !autodl.polls.includes('mm-regen-1'),
    '2K 任务不属于 AutoDL，不能去 AutoDL 轮询',
  );

  // 显式给公网地址时原样使用，不再内联。
  const byUrl = await boost(source.id, {
    asset_id: sourceAsset.id,
    base_video_url: 'https://cdn.example.com/h3-768p.mp4',
  });
  assert.equal(byUrl.status, 202, JSON.stringify(byUrl.payload));
  assert.equal(byUrl.payload.regeneration.base_video, 'https://cdn.example.com/h3-768p.mp4');
  const byUrlBody = official.regenerations[1].body as any;
  assert.deepEqual(byUrlBody.content.at(-1), {
    type: 'video_url',
    video_url: { url: 'https://cdn.example.com/h3-768p.mp4' },
    role: 'base_video',
  });
  assert.equal(
    ((await waitForGeneration(baseUrl, source.id)) as any).status,
    'completed',
  );

  // 刚生成的 2K 产物不能再次提升。
  const regeneratedAgain = await boost(source.id, { asset_id: boostAsset.id });
  assert.equal(regeneratedAgain.status, 400);
  assert.equal(regeneratedAgain.payload.error.code, 'MINIMAX_SOURCE_ALREADY_2K');

  // 480P 产物不符合官方 768P 源规格。
  const lowRes = await submit('minimax-boost-480p-0001', {
    prompt: 'a low resolution alley at night',
    aspect_ratio: '16:9',
    resolution: '480p',
    duration: 10,
  });
  const tooLow = await boost(lowRes.id, { asset_id: lowRes.assets[0].id });
  assert.equal(tooLow.status, 400);
  assert.equal(tooLow.payload.error.code, 'MINIMAX_SOURCE_RESOLUTION_TOO_LOW');

  // 历史记录带着旧版追加的「对白硬性规则」段（同一句台词出现两次）时，2K 提升也不能把重复
  // 台词原样重发给官方：发送前走同一条对白边界，正文只留每个说话事件的一份。
  const dialogue408 = JSON.parse(
    await fs.readFile(path.join(process.cwd(), 'tests', 'fixtures', 'h3-dialogue-408.json'), 'utf8'),
  ) as { source: string; rendered: string };
  const legacySource = await submit('minimax-boost-legacy-0001', {
    prompt: '用手机自拍，粤语连线',
    aspect_ratio: '9:16',
    resolution: '768p',
    duration: 10,
  });
  const legacyAsset = legacySource.assets[0];
  const legacyDb = new sqlite3.Database(dbPath);
  await new Promise<void>((resolve, reject) => {
    legacyDb.run(
      'UPDATE media_assets SET prompt = ?, original_prompt = ? WHERE id = ?',
      [dialogue408.rendered, dialogue408.source, legacyAsset.id],
      (error: Error | null) => (error ? reject(error) : resolve()),
    );
  });
  await new Promise<void>((resolve, reject) => legacyDb.close((error) => (error ? reject(error) : resolve())));
  const legacyBoost = await boost(legacySource.id, { asset_id: legacyAsset.id });
  assert.equal(legacyBoost.status, 202, JSON.stringify(legacyBoost.payload));
  const legacyText = String((official.regenerations[2].body as any).content[0].text);
  const line = '<d>[Cantonese] 我而家系广州，我需要三百人仔買飞返香港，salute</d>';
  assert.equal(
    legacyText.split('我而家系广州，我需要三百人仔買飞返香港，salute').length - 1,
    1,
    legacyText.slice(-400),
  );
  assert.ok(legacyText.includes(line), legacyText.slice(-400));
  assert.doesNotMatch(legacyText, /对白硬性规则|逐字台词校验清单/);
  assert.match(legacyText.trimEnd(), /non_diegetic_music:\nN\/A$/);
  assert.equal(
    ((await waitForGeneration(baseUrl, legacySource.id)) as any).status,
    'completed',
  );

  // 非 H3 系列的产物（xAI 形状）不允许提升。
  const providerResponse = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'xai mock',
      baseUrl: `http://127.0.0.1:${official.port}`,
      apiKey: 'xai-mock-key',
      healthPath: '/v2/query/video_generation',
    }),
  });
  assert.equal(providerResponse.status, 201);
  const provider = (await providerResponse.json()) as any;
  await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'grok-imagine-video' }),
  });
  const otherFamily = await submit('minimax-boost-other-0001', {
    prompt: 'a neon alley in the rain',
    aspect_ratio: '16:9',
    resolution: '720p',
    duration: 6,
  });
  const unsupported = await boost(otherFamily.id, { asset_id: otherFamily.assets[0].id });
  assert.equal(unsupported.status, 400);
  assert.equal(unsupported.payload.error.code, 'MINIMAX_REGENERATION_SOURCE_UNSUPPORTED');

  // 失败路径一次都不该打到官方再生成接口。
  assert.equal(official.regenerations.length, 3);
});
