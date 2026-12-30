import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * apiaw / Wan3 (`w3.0-video`) end-to-end contract against a local mock gateway.
 * Nothing here reaches a paid upstream: the mock is the provider.
 *
 * The contract under test (verified against the live relay on 2026-10-06):
 *   POST /v1/videos                     { model, prompt, seconds, duration,
 *                                        aspect_ratio, resolution, images,
 *                                        videos, audios, metadata.mode }
 *   GET  /v1/videos/{task_id}           status/progress/metadata.url
 *   GET  /v1/videos/{task_id}/content   authenticated bytes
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

interface RecordedRequest {
  path: string;
  body: Record<string, unknown>;
}

const VIDEO_BYTES = Buffer.from('mock wan3 video bytes');

/** A minimal valid 1x1 PNG so the server's mime/format gates are satisfied. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/QAAAABJRU5ErkJggg==',
  'base64',
);

async function startMockWan3() {
  const port = await getFreePort();
  const createRequests: RecordedRequest[] = [];
  const contentRequests: { path: string; authorization: string | null }[] = [];
  const pollHits: Record<string, number> = {};
  /** task_id -> prompt, so the poll branch can behave per submitted job. */
  const prompts = new Map<string, string>();
  let counter = 0;

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const raw = await readBody(request);
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

    if (url.pathname === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'w3.0-video', owned_by: 'mulerouter' }] }));
      return;
    }

    if (url.pathname === '/v1/videos' && request.method === 'POST') {
      createRequests.push({ path: url.pathname, body });
      counter += 1;
      const taskId = `task-wan3-${counter}`;
      prompts.set(taskId, String(body.prompt || ''));
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          id: taskId,
          task_id: taskId,
          object: 'video',
          model: body.model || 'w3.0-video',
          status: 'queued',
          progress: 0,
          created_at: new Date().toISOString(),
        }),
      );
      return;
    }

    const contentMatch = url.pathname.match(/^\/v1\/videos\/([^/]+)\/content$/);
    if (contentMatch) {
      contentRequests.push({ path: url.pathname, authorization: request.headers.authorization || null });
      // 真实中转站要求 Bearer；没有它就拿不到字节，这正是 providerMediaFallback 的职责。
      if (request.headers.authorization !== 'Bearer apiaw-test-key') {
        response.statusCode = 401;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: 'unauthorized' } }));
        return;
      }
      response.setHeader('content-type', 'video/mp4');
      response.end(VIDEO_BYTES);
      return;
    }

    const pollMatch = url.pathname.match(/^\/v1\/videos\/([^/]+)$/);
    if (pollMatch) {
      const taskId = pollMatch[1];
      pollHits[taskId] = (pollHits[taskId] || 0) + 1;
      const prompt = prompts.get(taskId) || '';
      response.setHeader('content-type', 'application/json');
      if (prompt.includes('UPSTREAM_FAIL')) {
        response.end(JSON.stringify({ id: taskId, task_id: taskId, status: 'failed', error: { message: '内容审核未通过' } }));
        return;
      }
      if (pollHits[taskId] < 2) {
        response.end(JSON.stringify({ id: taskId, task_id: taskId, status: 'in_progress', progress: 30 }));
        return;
      }
      // 完成的响应只给相对下载地址，并且可能不带时长（实测如此）。
      const metadata: Record<string, unknown> = { url: `/v1/videos/${taskId}/content` };
      if (prompt.includes('WITH_DURATION')) metadata.duration = 5.04;
      response.end(
        JSON.stringify({
          id: taskId,
          task_id: taskId,
          object: 'video',
          model: 'w3.0-video',
          status: 'completed',
          progress: 100,
          metadata,
        }),
      );
      return;
    }

    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    server,
    port,
    get createRequests() {
      return createRequests;
    },
    get contentRequests() {
      return contentRequests;
    },
    get pollHits() {
      return pollHits;
    },
  };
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

async function waitForGeneration(baseUrl: string, id: number) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/generations/${id}`);
    const item = (await response.json()) as { status: string };
    if (item.status === 'completed' || item.status === 'failed') return item as any;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Generation #${id} did not finish`);
}

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

test('Wan3 (w3.0-video) video generation flows (mode derivation, inlining, authenticated download)', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-apiaw-'));
  const mediaDir = path.join(tempDir, 'media');
  await fs.mkdir(mediaDir, { recursive: true });
  const dbPath = path.join(tempDir, 'test.db');
  const mock = await startMockWan3();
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
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'apiaw-test-key',
      XAI_CHAT_MODEL: 'mock-chat',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(mock.server);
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

  // 本机素材：Wan3 拿不到 localhost，服务器必须先还原成 data URI 再出站。
  await fs.writeFile(path.join(mediaDir, 'reference.png'), PNG_1X1);
  await fs.writeFile(path.join(mediaDir, 'first.png'), PNG_1X1);
  await fs.writeFile(path.join(mediaDir, 'last.png'), PNG_1X1);
  await fs.writeFile(path.join(mediaDir, 'voice.mp3'), Buffer.from('fake-mp3-bytes'));
  await fs.writeFile(path.join(mediaDir, 'voice.flac'), Buffer.from('fake-flac-bytes'));
  const media = (name: string) => `${baseUrl}/media/${name}`;

  const bindVideo = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'w3.0-video' }),
  });
  assert.equal(bindVideo.status, 200);
  const bindingPayload = (await bindVideo.json()) as {
    binding?: { family?: string };
    bindings?: { video?: { family?: string } };
  };
  // 家族由服务器判定，前端不需要自己识别。
  assert.equal(bindingPayload.binding?.family ?? bindingPayload.bindings?.video?.family, 'apiaw');

  const submit = (key: string, payload: Record<string, unknown>) =>
    fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ optimize_prompt: false, ...payload }),
    });

  await t.test('reference mode inlines images/audio as data URIs and downloads with Bearer', async () => {
    const before = mock.createRequests.length;
    const response = await submit('apiaw-reference-0001', {
      prompt: '图片1里的人物按音频1的音色微笑，WITH_DURATION',
      duration: 10,
      aspect_ratio: '16:9',
      resolution: '720p',
      reference_image_urls: [media('reference.png')],
      reference_audio_urls: [media('voice.mp3')],
    });
    assert.equal(response.status, 202);
    const completed = await waitForGeneration(baseUrl, ((await response.json()) as any).id);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.phase, 'done');
    assert.equal(completed.model, 'w3.0-video');
    const video = completed.assets.find((asset: any) => asset.kind === 'video');
    assert.ok(video);
    assert.equal(video.status, 'ready');
    assert.equal(video.request_id, completed.request_id);
    assert.match(String(video.request_id), /^task-wan3-\d+$/);
    // 本地落盘：结果 URL 是本站 /media/，不是上游地址。
    assert.ok(String(video.result_url).startsWith(`${baseUrl}/media/`));
    assert.deepEqual(await fs.readFile(path.join(mediaDir, video.local_path)), VIDEO_BYTES);
    // 上游给了 metadata.duration 就照抄。
    assert.equal(video.duration_sec, 5.04);

    const meta = JSON.parse(completed.meta_json) as { upstream_request?: { model?: string; base_url?: string } };
    assert.equal(meta.upstream_request?.model, 'w3.0-video');
    assert.match(String(meta.upstream_request?.base_url), /^http:\/\/127\.0\.0\.1:/);

    const created = mock.createRequests[before];
    assert.ok(created);
    const body = created.body;
    assert.equal(body.model, 'w3.0-video');
    assert.equal(body.prompt, '图片1里的人物按音频1的音色微笑，WITH_DURATION');
    assert.equal(body.seconds, '10');
    assert.equal(body.duration, 10);
    assert.equal(body.aspect_ratio, '16:9');
    assert.equal(body.resolution, '720p');
    assert.deepEqual(body.videos, []);
    assert.deepEqual(body.metadata, { mode: 'reference' });
    assert.match(String((body.images as string[])[0]), /^data:image\/png;base64,/);
    assert.equal((body.images as string[]).length, 1);
    assert.match(String((body.audios as string[])[0]), /^data:audio\/mpeg;base64,/);
    // 本地地址绝不能出站；base64 就是替代品。
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes('127.0.0.1'), false);
    assert.equal(serialized.includes('/media/'), false);

    // 相对 content 地址由 providerMediaFallback 补上 base URL 与鉴权。
    const contentHit = mock.contentRequests.find((hit) => hit.path.endsWith('/content'));
    assert.ok(contentHit);
    assert.equal(contentHit?.authorization, 'Bearer apiaw-test-key');
  });

  await t.test('keyframe mode sends first and last frame and keeps the requested duration', async () => {
    const before = mock.createRequests.length;
    const response = await submit('apiaw-keyframe-0001', {
      prompt: '从首帧过渡到尾帧',
      duration: 5,
      aspect_ratio: '9:16',
      resolution: '1080p',
      image_url: media('first.png'),
      last_frame_url: media('last.png'),
    });
    assert.equal(response.status, 202);
    const completed = await waitForGeneration(baseUrl, ((await response.json()) as any).id);
    assert.equal(completed.status, 'completed');
    const video = completed.assets.find((asset: any) => asset.kind === 'video');
    assert.ok(video);
    assert.equal(video.status, 'ready');
    // 实测完成的响应不带时长。上游/探测给不出真值时保留请求时长（reference 用例证明了
    // 真值会覆盖它），不编造一个测量值。
    assert.equal(video.duration_sec, 5);

    const body = mock.createRequests[before].body;
    assert.deepEqual(body.metadata, { mode: 'keyframe' });
    assert.equal((body.images as string[]).length, 2);
    assert.match(String((body.images as string[])[0]), /^data:image\/png;base64,/);
    assert.match(String((body.images as string[])[1]), /^data:image\/png;base64,/);
    assert.deepEqual(body.audios, []);
    assert.equal(body.resolution, '1080p');
    assert.equal(body.aspect_ratio, '9:16');
  });

  await t.test('text mode sends no media and falls back to documented defaults', async () => {
    const before = mock.createRequests.length;
    const response = await submit('apiaw-text-0001', { prompt: '一只猫在窗台上打哈欠' });
    assert.equal(response.status, 202);
    const completed = await waitForGeneration(baseUrl, ((await response.json()) as any).id);
    assert.equal(completed.status, 'completed');
    const body = mock.createRequests[before].body;
    assert.deepEqual(body.metadata, { mode: 'text' });
    assert.deepEqual(body.images, []);
    assert.deepEqual(body.audios, []);
    assert.deepEqual(body.videos, []);
    assert.equal(body.seconds, '5');
    assert.equal(body.duration, 5);
    assert.equal(body.aspect_ratio, '16:9');
    assert.equal(body.resolution, '720p');
    // 本机没有音轨开关，文档默认 true，所以不传，避免记录与事实不符。
    assert.equal('generate_audio' in body, false);
  });

  await t.test('Wan3 input violations are rejected before anything is billed', async () => {
    const before = mock.createRequests.length;
    const cases: [string, Record<string, unknown>, string][] = [
      [
        'apiaw-conflict-0001',
        { prompt: 'frames plus references', image_url: media('first.png'), reference_image_urls: [media('reference.png')] },
        'APIAW_VIDEO_INPUT_CONFLICT',
      ],
      [
        'apiaw-too-many-images',
        { prompt: 'eleven stills', reference_image_urls: Array.from({ length: 11 }, () => media('reference.png')) },
        'APIAW_REFERENCE_IMAGE_LIMIT',
      ],
      [
        'apiaw-too-many-audios',
        { prompt: 'six voices', reference_audio_urls: Array.from({ length: 6 }, () => media('voice.mp3')) },
        'APIAW_REFERENCE_AUDIO_LIMIT',
      ],
      ['apiaw-duration-0001', { prompt: 'too long', duration: 31 }, 'APIAW_DURATION_INVALID'],
      ['apiaw-ratio-0001', { prompt: 'bad ratio', aspect_ratio: '2:3' }, 'APIAW_RATIO_UNSUPPORTED'],
      ['apiaw-resolution-0001', { prompt: 'bad tier', resolution: '768p' }, 'APIAW_RESOLUTION_UNSUPPORTED'],
      [
        'apiaw-edit-0001',
        { prompt: 'edit the source', mode: 'edit', video_url: 'https://cdn.example.com/source.mp4' },
        'PROVIDER_VIDEO_EDIT_UNSUPPORTED',
      ],
    ];
    for (const [key, payload, code] of cases) {
      const response = await submit(key, payload);
      assert.equal(response.status, 400, `${code} should be a 400`);
      const error = ((await response.json()) as any).error;
      assert.equal(error?.code, code);
    }
    assert.equal(mock.createRequests.length, before, 'no rejected request may reach the provider');
  });

  await t.test('a reference format Wan3 cannot accept fails the job without a provider call', async () => {
    // 素材是在任务里才还原成 data URI 的，所以这类错误以「任务失败」呈现，
    // 而不是同步 400；关键仍然是它发生在出站之前。
    const before = mock.createRequests.length;
    const response = await submit('apiaw-audio-format-0001', {
      prompt: 'flac voice',
      reference_audio_urls: [media('voice.flac')],
    });
    assert.equal(response.status, 202);
    const failed = await waitForGeneration(baseUrl, ((await response.json()) as any).id);
    assert.equal(failed.status, 'failed');
    assert.match(String(failed.error_message), /Wan3 参考音频仅支持 MP3 或 WAV/);
    assert.equal(mock.createRequests.length, before, 'a rejected local asset must not reach the provider');
  });

  await t.test('an upstream task failure surfaces the provider reason', async () => {
    const response = await submit('apiaw-upstream-fail-0001', { prompt: 'UPSTREAM_FAIL 一只猫' });
    assert.equal(response.status, 202);
    const completed = await waitForGeneration(baseUrl, ((await response.json()) as any).id);
    assert.equal(completed.status, 'failed');
    assert.match(String(completed.error_message), /内容审核未通过/);
  });
});
