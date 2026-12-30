import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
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

interface RecordedRequest {
  path: string;
  body: Record<string, unknown>;
}

/** agnes-ai shaped mock: sync images without `n`, async videos with task_id + metadata.url. */
async function startMockAgnes() {
  const port = await getFreePort();
  const imageRequests: RecordedRequest[] = [];
  const videoCreateRequests: RecordedRequest[] = [];
  const videoPollHits: Record<string, number> = {};
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;

    if (url.pathname === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          data: [
            { id: 'agnes-image-2.1-flash', owned_by: 'agnes-ai' },
            { id: 'agnes-video-v2.0', owned_by: 'agnes-ai' },
          ],
        }),
      );
      return;
    }
    if (url.pathname === '/v1/images/generations' || url.pathname === '/v1/images/edits') {
      imageRequests.push({ path: url.pathname, body });
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          created: Date.now(),
          data: [{ url: `http://127.0.0.1:${port}/asset.png` }],
        }),
      );
      return;
    }
    if (url.pathname === '/v1/videos') {
      videoCreateRequests.push({ path: url.pathname, body });
      const taskId = String(body.prompt || '').includes('agnes-i2v') ? 'task-agnes-2' : 'task-agnes-1';
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          id: `video-id-${taskId}`,
          task_id: taskId,
          video_id: `vid-${taskId}`,
          object: 'video',
          model: body.model || 'agnes-video-v2.0',
          status: 'queued',
          progress: 0,
          created_at: new Date().toISOString(),
        }),
      );
      return;
    }
    const pollMatch = url.pathname.match(/^\/v1\/videos\/(task-agnes-\d+)$/);
    if (pollMatch) {
      const taskId = pollMatch[1];
      videoPollHits[taskId] = (videoPollHits[taskId] || 0) + 1;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          id: `video-id-${taskId}`,
          task_id: taskId,
          video_id: `vid-${taskId}`,
          object: 'video',
          model: 'agnes-video-v2.0',
          status: 'completed',
          progress: 100,
          created_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
          seconds: 6,
          size: 4,
          metadata: {
            url: `http://127.0.0.1:${port}/asset.mp4`,
            size_mapping: { '720p': 4 },
          },
        }),
      );
      return;
    }
    if (url.pathname === '/asset.png') {
      const payload = Buffer.from('agnes mock image');
      response.setHeader('content-type', 'image/png');
      response.setHeader('content-length', String(payload.length));
      response.end(payload);
      return;
    }
    if (url.pathname === '/asset.mp4') {
      const payload = Buffer.from('agnes mock video');
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(payload.length));
      response.end(payload);
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    server,
    port,
    get imageRequests() {
      return imageRequests;
    },
    get videoCreateRequests() {
      return videoCreateRequests;
    },
    get videoPollHits() {
      return videoPollHits;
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
  for (let attempt = 0; attempt < 120; attempt += 1) {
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

test('agnes-ai generation flows (image n-loop, video task_id polling)', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-agnes-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  const mock = await startMockAgnes();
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
      XAI_API_KEY: 'agnes-test-key',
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

  // Bind agnes models so the adapter kicks in (family detected via model id).
  const bindImage = await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'agnes-image-2.1-flash' }),
  });
  assert.equal(bindImage.status, 200);
  const bindVideo = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'agnes-video-v2.0' }),
  });
  assert.equal(bindVideo.status, 200);

  let imageAssetUrl = '';
  await t.test('agnes image n=2 issues two sequential requests with agnes body', async () => {
    const response = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'agnes-image-0001' },
      body: JSON.stringify({
        prompt: 'agnes image',
        optimize_prompt: false,
        n: 2,
        aspect_ratio: '16:9',
        resolution: '2k',
      }),
    });
    assert.equal(response.status, 202);
    const id = ((await response.json()) as any).id;
    const completed = await waitForGeneration(baseUrl, id);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.phase, 'done');
    assert.equal(completed.assets.length, 2);
    assert.ok(completed.assets.every((asset: any) => asset.status === 'ready'));
    assert.equal(completed.model, 'agnes-image-2.1-flash');

    const meta = JSON.parse(completed.meta_json) as { upstream_request?: { model?: string; base_url?: string } };
    assert.equal(meta.upstream_request?.model, 'agnes-image-2.1-flash');

    const gens = mock.imageRequests.filter((request) => request.path === '/v1/images/generations');
    assert.equal(gens.length, 2);
    for (const request of gens) {
      assert.equal(request.body.model, 'agnes-image-2.1-flash');
      assert.equal(request.body.prompt, 'agnes image');
      assert.equal(request.body.size, '2K');
      assert.equal(request.body.ratio, '16:9');
      assert.equal(request.body.n, undefined);
      assert.deepEqual((request.body.extra_body as Record<string, unknown>).response_format, 'url');
    }
    imageAssetUrl = completed.assets[0].result_url;
    assert.ok(imageAssetUrl);
    assert.ok(await fs.stat(path.join(mediaDir, completed.assets[0].local_path)));
  });

  await t.test('agnes image edit sends extra_body.image array as data URI', async () => {
    const response = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'agnes-image-edit-0001' },
      body: JSON.stringify({
        prompt: 'agnes edit',
        mode: 'edit',
        image_url: imageAssetUrl,
        optimize_prompt: false,
        n: 1,
      }),
    });
    assert.equal(response.status, 202);
    const completed = await waitForGeneration(baseUrl, ((await response.json()) as any).id);
    assert.equal(completed.status, 'completed');
    const editRequest = mock.imageRequests.find((request) => request.path === '/v1/images/edits');
    assert.ok(editRequest);
    const extraBody = editRequest.body.extra_body as Record<string, unknown>;
    assert.ok(Array.isArray(extraBody.image));
    const imageSource = (extraBody.image as unknown[])[0];
    assert.equal(typeof imageSource, 'string');
    assert.match(String(imageSource), /^data:image\/png;base64,/);
  });

  await t.test('agnes video t2v uses /v1/videos, polls task_id, downloads metadata.url', async () => {
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'agnes-video-0001' },
      body: JSON.stringify({
        prompt: 'agnes video',
        optimize_prompt: false,
        aspect_ratio: '16:9',
        resolution: '720p',
        duration: 6,
      }),
    });
    assert.equal(response.status, 202);
    const completed = await waitForGeneration(baseUrl, ((await response.json()) as any).id);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.phase, 'done');
    const video = completed.assets.find((asset: any) => asset.kind === 'video');
    assert.ok(video);
    assert.equal(video.status, 'ready');
    assert.equal(video.duration_sec, 6);
    assert.equal(video.request_id, 'task-agnes-1');
    assert.equal(completed.request_id, 'task-agnes-1');
    assert.ok(await fs.stat(path.join(mediaDir, video.local_path)));

    const created = mock.videoCreateRequests.find((request) => request.body.prompt === 'agnes video');
    assert.ok(created);
    assert.equal(created.path, '/v1/videos');
    assert.equal(created.body.model, 'agnes-video-v2.0');
    assert.equal(created.body.width, 1080);
    assert.equal(created.body.height, 720);
    const frames = created.body.num_frames as number;
    assert.ok(frames >= 1 && frames <= 441);
    assert.equal((frames - 1) % 8, 0);
    assert.equal(created.body.image, undefined);
    assert.ok(mock.videoPollHits['task-agnes-1'] >= 1);
  });

  await t.test('agnes i2v passes image as a string data URI', async () => {
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'agnes-i2v-0001' },
      body: JSON.stringify({
        prompt: 'agnes-i2v animate',
        optimize_prompt: false,
        image_url: imageAssetUrl,
        duration: 6,
      }),
    });
    assert.equal(response.status, 202);
    const completed = await waitForGeneration(baseUrl, ((await response.json()) as any).id);
    assert.equal(completed.status, 'completed');
    const video = completed.assets.find((asset: any) => asset.kind === 'video');
    assert.equal(video?.request_id, 'task-agnes-2');
    const created = mock.videoCreateRequests.find((request) => String(request.body.prompt).includes('agnes-i2v'));
    assert.ok(created);
    assert.equal(typeof created.body.image, 'string');
    assert.match(String(created.body.image), /^data:image\/png;base64,/);
  });

  await t.test('agnes video edit is rejected before reaching upstream', async () => {
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'agnes-video-edit-0001' },
      body: JSON.stringify({
        prompt: 'agnes edit video',
        mode: 'edit',
        video_url: 'https://cdn.example.com/source.mp4',
        optimize_prompt: false,
      }),
    });
    assert.equal(response.status, 400);
    const payload = (await response.json()) as any;
    assert.equal(payload.error.code, 'PROVIDER_VIDEO_EDIT_UNSUPPORTED');
  });
});
