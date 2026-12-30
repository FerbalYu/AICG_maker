import assert from 'node:assert/strict';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const execFileAsync = promisify(execFile);
const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const CHARACTER_IMAGE_LIMIT = 10 * 1024 * 1024;

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('failed to reserve port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function bodyOf(request: import('node:http').IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function rawBodyOf(request: import('node:http').IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function waitForServer(baseUrl: string, child: ChildProcessWithoutNullStreams) {
  let logs = '';
  child.stdout.on('data', (chunk) => (logs += chunk.toString()));
  child.stderr.on('data', (chunk) => (logs += chunk.toString()));
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`server exited early:\n${logs}`);
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      // wait
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start:\n${logs}`);
}

async function waitForGeneration(baseUrl: string, id: number) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const item = (await (await fetch(`${baseUrl}/api/generations/${id}`)).json()) as any;
    if (item.status === 'completed' || item.status === 'failed') return item;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`generation #${id} did not finish`);
}

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

/**
 * Windows 上 SQLite 的 `-shm`/`-wal` 在进程退出后还会被短暂占用，直接 rm 会 EBUSY。
 * 重试而不是把清理失败当测试失败。
 */
async function removeTempDir(tempDir: string) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw lastError;
}

/**
 * pptoken 上的 `gpt-image-2`：生成只认 `size`（1k/2k/4k → 16 倍数的合法像素），
 * 响应必须是内联 base64（`url` 落在取不回来的 CDN 上），编辑走官方 multipart。
 */
test('storyboard board uses the six-cent GPT engine, stores one image and does not change bindings', async (t) => {
  const upstreamPort = await freePort();
  const calls: Array<{ raw: Buffer; authorization: string }> = [];
  const generatedBytes = Buffer.from('mock storyboard image bytes');
  const referenceBytes = Buffer.from('mock reference sheet bytes');
  const upstream = createServer(async (request, response) => {
    assert.equal(request.url, '/v1/images/edits');
    assert.match(String(request.headers['content-type']), /^multipart\/form-data/);
    const raw = await rawBodyOf(request);
    calls.push({ raw, authorization: String(request.headers.authorization) });
    response.setHeader('content-type', 'application/json');
    if (raw.includes(Buffer.from('FAIL_BOARD'))) {
      response.statusCode = 503;
      response.end(JSON.stringify({ error: { message: 'mock board failure' } }));
    } else {
      response.end(JSON.stringify({ data: [{ b64_json: generatedBytes.toString('base64') }] }));
    }
  });
  await new Promise<void>((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve));
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-storyboard-image-'));
  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(appPort), DB_PATH: path.join(tempDir, 'test.db'), MEDIA_DIR: path.join(tempDir, 'media'), PUBLIC_BASE_URL: baseUrl, XAI_API_BASE_URL: '', XAI_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(upstream);
    await removeTempDir(tempDir);
  });
  await waitForServer(baseUrl, child);
  const input = { prompt: 'nine-frame storyboard, preserve reference identity', image_url: `data:image/png;base64,${referenceBytes.toString('base64')}`, shot_count: 9, reference_count: 2 };
  const submit = (body: unknown, key: string) => fetch(`${baseUrl}/api/storyboard/image`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
  for (const patch of [{ prompt: '' }, { image_url: '' }, { shot_count: 0 }, { shot_count: 13 }, { reference_count: 0 }, { reference_count: 13 }]) {
    assert.equal((await submit({ ...input, ...patch }, 'invalid-board')).status, 400);
  }
  const unavailable = await submit(input, 'unconfigured-board');
  assert.equal(unavailable.status, 400);
  assert.equal(((await unavailable.json()) as any).error.code, 'STORYBOARD_IMAGE_ENGINE_UNAVAILABLE');
  assert.equal(calls.length, 0);
  const providerResponse = await fetch(`${baseUrl}/api/providers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'gpt-image-2【6分/张】', baseUrl: `http://127.0.0.1:${upstreamPort}`, apiKey: 'board-test-key' }) });
  assert.equal(providerResponse.status, 201);
  const provider = (await providerResponse.json()) as any;
  const before = (await (await fetch(`${baseUrl}/api/settings`)).json()) as any;
  const submitted = await submit(input, 'board-success');
  assert.equal(submitted.status, 202);
  const initial = (await submitted.json()) as any;
  const completed = await waitForGeneration(baseUrl, initial.id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.model, 'gpt-image-2.5-flare');
  assert.equal(completed.assets.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].authorization, 'Bearer board-test-key');
  assert.ok(calls[0].raw.includes(referenceBytes));
  for (const value of ['gpt-image-2.5-flare', '3840x2160', 'high']) assert.ok(calls[0].raw.includes(Buffer.from(value)));
  assert.match(calls[0].raw.toString(), /name="n"\r\n\r\n1\r\n/);
  const meta = JSON.parse(completed.meta_json);
  assert.deepEqual(meta.storyboard_image, { shot_count: 9, reference_count: 2 });
  assert.equal(meta.optimize_prompt, false);
  assert.equal(meta.upstream_request.provider_id, provider.id);
  assert.equal(meta.upstream_request.model, 'gpt-image-2.5-flare');
  assert.equal(JSON.stringify(completed).includes('board-test-key'), false);
  assert.deepEqual(Buffer.from(await (await fetch(completed.assets[0].result_url)).arrayBuffer()), generatedBytes);
  const replay = await submit(input, 'board-success');
  assert.equal(((await replay.json()) as any).id, initial.id);
  assert.equal(calls.length, 1);
  const after = (await (await fetch(`${baseUrl}/api/settings`)).json()) as any;
  assert.deepEqual(after.bindings.image, before.bindings.image);
  const failedSubmit = await submit({ ...input, prompt: 'FAIL_BOARD' }, 'board-failed');
  assert.equal(failedSubmit.status, 202);
  const failed = await waitForGeneration(baseUrl, ((await failedSubmit.json()) as any).id);
  assert.equal(failed.status, 'failed');
  assert.equal(calls.length, 2);
  assert.equal(failed.assets[0].status, 'failed');
});

test('gpt-image provider generates 4K via size and edits through multipart', async (t) => {
  const upstreamPort = await freePort();
  const generations: Array<Record<string, unknown>> = [];
  const edits: Array<{ contentType: string; raw: Buffer }> = [];
  const generatedBytes = Buffer.from('generated png bytes for gpt-image');
  const editedBytes = Buffer.from('edited png bytes for gpt-image');

  const upstream = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${upstreamPort}`);
    if (url.pathname === '/v1/images/generations') {
      generations.push(JSON.parse((await bodyOf(request)) || '{}') as Record<string, unknown>);
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          created: 1,
          data: [{ b64_json: generatedBytes.toString('base64') }],
          usage: { total_tokens: 955, output_tokens: 947 },
        }),
      );
      return;
    }
    if (url.pathname === '/v1/images/edits') {
      edits.push({
        contentType: String(request.headers['content-type'] || ''),
        raw: await rawBodyOf(request),
      });
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ created: 2, data: [{ b64_json: editedBytes.toString('base64') }] }));
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve));

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-gpt-image-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(appPort), DB_PATH: dbPath, MEDIA_DIR: mediaDir, PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: '', XAI_API_KEY: '', XAI_CHAT_MODEL: 'mock-chat',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(upstream);
    await removeTempDir(tempDir);
  });

  await waitForServer(baseUrl, child);
  const created = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'gpt-image-2【6分/张】',
      baseUrl: `http://127.0.0.1:${upstreamPort}`,
      apiKey: 'pptoken-test-key',
      healthPath: '/v1/models',
    }),
  });
  assert.equal(created.status, 201);
  const provider = (await created.json()) as any;
  assert.equal(provider.id > 0, true);
  const binding = await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'gpt-image-2' }),
  });
  assert.equal(binding.status, 200);
  const settings = await fetch(`${baseUrl}/api/settings`);
  const settingsBody = (await settings.json()) as any;
  assert.equal(settingsBody.bindings.image.family, 'openai-image');

  const generated = await fetch(`${baseUrl}/api/generate/image`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'gpt-image-generate-1' },
    body: JSON.stringify({
      prompt: 'a red apple on a wooden table',
      optimize_prompt: false,
      n: 1,
      resolution: '4k',
      aspect_ratio: '16:9',
    }),
  });
  assert.equal(generated.status, 202);
  const completed = await waitForGeneration(baseUrl, ((await generated.json()) as any).id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.assets.length, 1);
  assert.deepEqual(generations, [
    {
      prompt: 'a red apple on a wooden table',
      model: 'gpt-image-2',
      n: 1,
      size: '3840x2160',
      quality: 'high',
      output_format: 'png',
    },
  ]);
  const asset = completed.assets[0] as any;
  // base64 输出落盘成 /media 文件，而不是内联进 result_url（那会把画廊读路径撑爆）。
  assert.ok(String(asset.result_url).startsWith(`${baseUrl}/media/`), 'gpt-image output must land in the media store');
  assert.ok(asset.local_path, 'gpt-image output must have a local file');
  const onDisk = await fs.readFile(path.join(mediaDir, asset.local_path));
  assert.equal(onDisk.toString(), generatedBytes.toString());

  // 记账投影：b64 本体绝不进 meta_json，否则每张 4K 图会往库里写十几 MB。
  const metaJson = String(completed.meta_json || '{}');
  assert.ok(
    !metaJson.includes(generatedBytes.toString('base64')),
    'meta_json must not carry the image payload',
  );
  assert.ok(!metaJson.includes('b64_json'), 'meta_json must not keep the upstream data[] items');
  const storedMeta = JSON.parse(metaJson) as Record<string, unknown>;
  assert.equal(storedMeta.image_count, 1);
  assert.ok(storedMeta.usage, 'usage is kept for billing forensics');
  assert.ok(metaJson.length < 4096, `meta_json should stay small, got ${metaJson.length}`);
  assert.equal(
    (storedMeta.upstream_request as { base_url?: string } | undefined)?.base_url,
    `http://127.0.0.1:${upstreamPort}`,
  );

  // 图生图：官方 multipart，参考图字节必须与本地文件逐字节一致。
  const edited = await fetch(`${baseUrl}/api/generate/image`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'gpt-image-edit-1' },
    body: JSON.stringify({
      prompt: 'make the apple green',
      optimize_prompt: false,
      mode: 'edit',
      image_url: asset.result_url,
      n: 1,
      resolution: '1k',
      aspect_ratio: '16:9',
    }),
  });
  assert.equal(edited.status, 202);
  const editedGeneration = await waitForGeneration(baseUrl, ((await edited.json()) as any).id);
  assert.equal(editedGeneration.status, 'completed');
  assert.equal(edits.length, 1);
  assert.match(edits[0].contentType, /^multipart\/form-data; boundary=/);
  const editRaw = edits[0].raw.toString('latin1');
  assert.ok(editRaw.includes('name="size"'), 'edit size field');
  assert.ok(editRaw.includes('1360x768'), 'edit size must follow 16:9 @ 1k');
  assert.ok(editRaw.includes('make the apple green'), 'edit prompt');
  assert.ok(editRaw.includes('filename="input.png"'), 'edit image filename');
  assert.ok(
    edits[0].raw.includes(Buffer.from(generatedBytes.toString(), 'latin1')) ||
      edits[0].raw.includes(generatedBytes),
    'edit must upload the source image bytes',
  );
  const editedAsset = editedGeneration.assets[0] as any;
  assert.equal(
    (await fs.readFile(path.join(mediaDir, editedAsset.local_path))).toString(),
    editedBytes.toString(),
  );
});

test('gpt-image rejects a video-only resolution tier instead of silently dropping it', async (t) => {
  const upstreamPort = await freePort();
  const upstream = createServer((_request, response) => {
    response.statusCode = 500;
    response.end('must not be reached');
  });
  await new Promise<void>((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve));

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-gpt-image-tier-'));
  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(appPort), DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: path.join(tempDir, 'media'), PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: '', XAI_API_KEY: '', XAI_CHAT_MODEL: 'mock-chat',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(upstream);
    await removeTempDir(tempDir);
  });

  await waitForServer(baseUrl, child);
  const created = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'gpt-image-2【6分/张】',
      baseUrl: `http://127.0.0.1:${upstreamPort}`,
      apiKey: 'pptoken-test-key',
      healthPath: '/v1/models',
    }),
  });
  const provider = (await created.json()) as any;
  await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'gpt-image-2' }),
  });

  // 720p 是视频档位：图片请求要么按 1k/2k/4k 给，要么明确报错，不能被上游忽略掉。
  const rejected = await fetch(`${baseUrl}/api/generate/image`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'gpt-image-bad-tier' },
    body: JSON.stringify({ prompt: 'bad tier', optimize_prompt: false, resolution: '720p', aspect_ratio: '16:9' }),
  });
  assert.equal(rejected.status, 202, 'the request record is created before the background job validates the tier');
  const failed = await waitForGeneration(baseUrl, ((await rejected.json()) as any).id);
  assert.equal(failed.status, 'failed');
  assert.match(String(failed.error_message), /1k \/ 2k \/ 4k/);
});

/**
 * 人物原型三视图：一键用原型现有参考图生成设计表，并在完成时自动回填参考图。
 * 关键约定是「看到 completed 时原型必须已经换图」，否则轮询方会读到旧参考图。
 */
test('a character profile turnaround fills the profile reference before the generation reports completed', async (t) => {
  const png = (fill: number, length: number) =>
    Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(length, fill)]);
  const referenceBytes = png(3, 64);
  const turnaroundBytes = png(9, 160);

  const upstreamPort = await freePort();
  const edits: Array<{ contentType: string; raw: Buffer }> = [];
  // 每次编辑按队列返回：先给一张正好能直接回填的小图，再给一张超过参考图上限的大图。
  const editResponses: Buffer[] = [];
  // 删除守卫需要一个「停在生成中」的三视图：把这一次的上游响应扣在闸门后面。
  let holdNextEdit: Promise<void> | null = null;
  let releaseHeldEdit: (() => void) | null = null;
  const holdNextEditResponse = () => { holdNextEdit = new Promise<void>((resolve) => { releaseHeldEdit = resolve; }); };
  const upstream = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${upstreamPort}`);
    if (url.pathname === '/v1/images/edits') {
      edits.push({ contentType: String(request.headers['content-type'] || ''), raw: await rawBodyOf(request) });
      if (holdNextEdit) { const gate = holdNextEdit; holdNextEdit = null; await gate; }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ created: 3, data: [{ b64_json: (editResponses.shift() ?? turnaroundBytes).toString('base64') }] }));
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve));

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-turnaround-'));
  const mediaDir = path.join(tempDir, 'media');
  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(appPort), DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: mediaDir, PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: '', XAI_API_KEY: '', XAI_CHAT_MODEL: 'mock-chat',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(upstream);
    await removeTempDir(tempDir);
  });

  await waitForServer(baseUrl, child);
  const provider = (await (await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'gpt-image-2【6分/张】',
      baseUrl: `http://127.0.0.1:${upstreamPort}`,
      apiKey: 'pptoken-test-key',
      healthPath: '/v1/models',
    }),
  })).json()) as any;
  await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'gpt-image-2' }),
  });

  const created = await fetch(`${baseUrl}/api/character-profiles`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: '三视图原型',
      description: '棕金脏辫女性，沙漏型身材，淡粉色不透明连衣短裙',
      imageUrl: `data:image/png;base64,${referenceBytes.toString('base64')}`,
    }),
  });
  assert.equal(created.status, 200);
  const profile = (await created.json()) as any;
  assert.match(profile.imageUrl, /^\/media\/characters\/[a-f0-9]{64}\.png$/);

  // 前置校验必须在建记录、调上游之前拦下，不能先收费再失败。
  const unknown = await fetch(`${baseUrl}/api/character-profiles/00000000-0000-0000-0000-000000000000/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(unknown.status, 404);
  const bare = (await (await fetch(`${baseUrl}/api/character-profiles`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '没有参考图', description: '只有描述，没有参考图' }),
  })).json()) as any;
  const noReference = await fetch(`${baseUrl}/api/character-profiles/${bare.id}/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'character-turnaround-no-reference' },
    body: '{}',
  });
  assert.equal(noReference.status, 400);
  assert.match(String(((await noReference.json()) as any).error?.message), /参考图/);
  await fetch(`${baseUrl}/api/character-profiles/${bare.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ archived: true }),
  });
  const archived = await fetch(`${baseUrl}/api/character-profiles/${bare.id}/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'character-turnaround-archived' },
    body: '{}',
  });
  assert.equal(archived.status, 409);
  assert.equal(edits.length, 0, '被前置校验拦下的提交不得触达上游');

  const submitted = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'character-turnaround-1' },
    body: JSON.stringify({ engine: 'gpt-image-2.5-flare' }),
  });
  assert.equal(submitted.status, 202);
  const { generationId } = (await submitted.json()) as any;

  const completed = await waitForGeneration(baseUrl, generationId);
  assert.equal(completed.status, 'completed');

  // 上游只该收到一张参考图，且版式来自模板、身份来自原型描述。
  assert.equal(edits.length, 1);
  assert.match(edits[0].contentType, /^multipart\/form-data; boundary=/);
  // 提示词是 UTF-8 字节，按 latin1 读会变成乱码，文本断言要看解码后的内容。
  const editText = edits[0].raw.toString('utf8');
  assert.ok(editText.includes('到肩大头照'), 'the turnaround layout must reach upstream');
  assert.ok(editText.includes('正面、侧面、背面无头三视图'), 'the headless three-view layout must be requested');
  assert.ok(editText.includes('棕金脏辫女性'), 'the profile description carries identity');
  assert.ok(edits[0].raw.includes(referenceBytes), 'the profile reference bytes are the edit source');

  // 完成即代表回填已经落库：这是轮询方判断「回填失败」的唯一依据。
  const listed = (await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any;
  const filled = listed.items.find((item: any) => item.id === profile.id);
  assert.match(filled.imageUrl, /^\/media\/characters\/[a-f0-9]{64}\.png$/);
  assert.notEqual(filled.imageUrl, profile.imageUrl, 'the turnaround must replace the reference image');
  assert.equal(
    (await fs.readFile(path.join(mediaDir, filled.imageUrl.slice('/media/'.length)))).toString('latin1'),
    turnaroundBytes.toString('latin1'),
  );
  assert.equal(filled.name, '三视图原型', 'filling the reference must not drop the rest of the profile');

  const meta = JSON.parse(String(completed.meta_json)) as any;
  assert.equal(meta.character_attach_ok, 1);
  assert.equal(meta.character_attach.profile_id, profile.id);
  assert.equal(meta.character_profile_id, profile.id);
  assert.equal(meta.character_attach.shrunk, undefined, 'an image that already fits must not be re-encoded');
  assert.equal(meta.character_attach_message, null);

  // 真实 4K 三视图 PNG 实测在 4.7–10.2 MB 之间浮动，会压在 10 MB 上限上。
  // 这时必须缩图回填，而不是把「生成成功但回填不了」留给用户。
  const oversizedPath = path.join(tempDir, 'oversized.png');
  await execFileAsync(ffmpegBinary(), [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', "nullsrc=s=3840x2160,geq=r='random(1)*255':g='random(2)*255':b='random(3)*255'",
    '-frames:v', '1', '-y', oversizedPath,
  ]);
  const oversizedBytes = await fs.readFile(oversizedPath);
  assert.ok(oversizedBytes.length > CHARACTER_IMAGE_LIMIT, `fixture must exceed the reference limit, got ${oversizedBytes.length}`);
  editResponses.push(oversizedBytes);

  const second = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'character-turnaround-2' },
    body: JSON.stringify({ engine: 'gpt-image-2.5-flare' }),
  });
  assert.equal(second.status, 202);
  const secondGeneration = await waitForGeneration(baseUrl, ((await second.json()) as any).generationId);
  assert.equal(secondGeneration.status, 'completed');
  const secondMeta = JSON.parse(String(secondGeneration.meta_json)) as any;
  assert.equal(secondMeta.character_attach_ok, 1);
  assert.ok(secondMeta.character_attach.shrunk, 'an oversized result must be shrunk instead of rejected');
  assert.equal(secondMeta.character_attach.shrunk.from_bytes > CHARACTER_IMAGE_LIMIT, true);
  assert.equal(secondMeta.character_attach.shrunk.to_bytes <= CHARACTER_IMAGE_LIMIT, true);
  assert.match(String(secondMeta.character_attach_message), /缩到 2048 像素/);

  const refilled = ((await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any).items.find((item: any) => item.id === profile.id);
  assert.notEqual(refilled.imageUrl, filled.imageUrl, 'the shrunk result must replace the previous reference');
  const shrunkOnDisk = await fs.readFile(path.join(mediaDir, refilled.imageUrl.slice('/media/'.length)));
  assert.ok(shrunkOnDisk.length <= CHARACTER_IMAGE_LIMIT, `stored reference must fit the limit, got ${shrunkOnDisk.length}`);
  assert.ok(shrunkOnDisk.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'shrinking must keep a real image the browser can show');
  assert.equal(refilled.name, '三视图原型');

  // 三视图在途时不能删除原型：删掉记录，回填就没有落脚点，这一张生成费也白花。
  holdNextEditResponse();
  const third = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'character-turnaround-3' },
    body: JSON.stringify({ engine: 'gpt-image-2.5-flare' }),
  });
  assert.equal(third.status, 202);
  const thirdGeneration = ((await third.json()) as any).generationId;
  const refused = await fetch(`${baseUrl}/api/character-profiles/${profile.id}`, { method: 'DELETE' });
  assert.equal(refused.status, 409);
  assert.match(String(((await refused.json()) as any).error?.message), /正在生成/);
  releaseHeldEdit!();
  assert.equal((await waitForGeneration(baseUrl, thirdGeneration)).status, 'completed');
  assert.ok(
    ((await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any).items.some((item: any) => item.id === profile.id),
    '被拒绝的删除不得改动记录',
  );

  const removed = await fetch(`${baseUrl}/api/character-profiles/${profile.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const deletedProfile = (await removed.json()) as any;
  assert.equal(deletedProfile.id, profile.id);
  assert.equal(deletedProfile.name, '三视图原型');
  const afterDelete = ((await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any).items as any[];
  assert.equal(afterDelete.some((item: any) => item.id === profile.id), false);
  // 参考图按内容哈希落盘，可能被其他原型共用、也被历史 generation 快照引用，所以删除记录不删文件。
  const keptFile = await fs.readFile(path.join(mediaDir, refilled.imageUrl.slice('/media/'.length)));
  assert.deepEqual(keptFile, shrunkOnDisk);
  const again = await fetch(`${baseUrl}/api/character-profiles/${profile.id}`, { method: 'DELETE' });
  assert.equal(again.status, 404);
  // 停用只是候选集合的开关，不阻止删除。
  const archivedRemoved = await fetch(`${baseUrl}/api/character-profiles/${bare.id}`, { method: 'DELETE' });
  assert.equal(archivedRemoved.status, 200);
  assert.equal(((await archivedRemoved.json()) as any).archived, true);
});

/**
 * 三视图引擎：选中的引擎用**自己的**端点与凭据出图，当前图片绑定完全不被触碰。
 *
 * 这条用例同时钉住四件事：引擎目录的形状、参考图以 data URI 出站、结果照旧回填
 * 原型参考图、以及固定 GPT 引擎通过自己的账户走 multipart 编辑链路。
 */
test('a turnaround engine posts the reference to its own endpoint and leaves the image binding untouched', async (t) => {
  const png = (fill: number, length: number) =>
    Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(length, fill)]);
  const referenceBytes = png(4, 96);
  const engineBytes = png(6, 240);
  const bindingBytes = png(8, 320);

  const enginePort = await freePort();
  const gptPort = await freePort();
  const bindingPort = await freePort();
  const engineCalls: Array<Record<string, unknown>> = [];
  const gptCalls: Array<{ path: string; contentType: string; authorization: string; raw: Buffer }> = [];
  const bindingCalls: Array<{ path: string; contentType: string; raw: Buffer }> = [];
  let engineHost = '';
  const geminiCalls: Array<{ path: string; authorization: string; body: any }> = [];
  let geminiFailure = false;

  const engineServer = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${enginePort}`);
    if (url.pathname === '/v1/images/generations') {
      engineCalls.push(JSON.parse((await bodyOf(request)) || '{}') as Record<string, unknown>);
      response.setHeader('content-type', 'application/json');
      // 真实上游给的是短期 https 地址（不是 b64），所以结果必须走下载落盘这条路。
      response.end(JSON.stringify({
        created: 21,
        data: [{ url: `${engineHost}/files/turnaround.jpg`, size: '2048x2048', output_format: 'jpeg' }],
        usage: { input_images: 1, generated_images: 1, output_tokens: 4102, total_tokens: 4102 },
      }));
      return;
    }
    if (url.pathname.startsWith('/v1beta/models/')) {
      geminiCalls.push({ path: url.pathname, authorization: String(request.headers.authorization), body: JSON.parse(await bodyOf(request)) });
      response.setHeader('content-type', 'application/json');
      if (geminiFailure) {
        response.statusCode = 503;
        response.end(JSON.stringify({ error: { message: 'Gemini unavailable' } }));
        return;
      }
      response.end(JSON.stringify({ candidates: [{ content: { parts: [
        { text: '三视图' },
        { thought: true, inlineData: { mimeType: 'image/png', data: referenceBytes.toString('base64') } },
        { inlineData: { mimeType: 'image/png', data: engineBytes.toString('base64') } },
      ] } }] }));
      return;
    }
    if (url.pathname === '/files/turnaround.jpg') {
      response.setHeader('content-type', 'image/jpeg');
      response.end(engineBytes);
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => engineServer.listen(enginePort, '127.0.0.1', resolve));
  engineHost = `http://127.0.0.1:${enginePort}`;

  // GPT 使用自己的 multipart 编辑端点和账户 Key。
  const gptServer = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${gptPort}`);
    if (url.pathname === '/v1/images/edits') {
      gptCalls.push({ path: url.pathname, contentType: String(request.headers['content-type'] || ''), authorization: String(request.headers.authorization || ''), raw: await rawBodyOf(request) });
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ created: 22, data: [{ b64_json: bindingBytes.toString('base64') }] }));
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => gptServer.listen(gptPort, '127.0.0.1', resolve));

  // 图片绑定落在第三个端口上：任何一次误触都能被单独看到。
  const bindingServer = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${bindingPort}`);
    bindingCalls.push({
      path: url.pathname,
      contentType: String(request.headers['content-type'] || ''),
      raw: await rawBodyOf(request),
    });
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ created: 23, data: [{ b64_json: bindingBytes.toString('base64') }] }));
  });
  await new Promise<void>((resolve) => bindingServer.listen(bindingPort, '127.0.0.1', resolve));

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-turnaround-engine-'));
  const mediaDir = path.join(tempDir, 'media');
  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(appPort), DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: mediaDir, PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: '', XAI_API_KEY: '', XAI_CHAT_MODEL: 'mock-chat',
      TURNAROUND_SEEDREAM_BASE_URL: engineHost,
      TURNAROUND_SEEDREAM_API_KEY: 'seedream-test-key',
      TURNAROUND_SEEDREAM_MODEL: 'dola-seedream-5-0-pro-260628',
      TURNAROUND_SEEDREAM_SIZE: '1565x671',
      TURNAROUND_GEMINI_BASE_URL: engineHost,
      TURNAROUND_GEMINI_API_KEY: 'gemini-test-key',
      TURNAROUND_ENGINES: JSON.stringify([
        { id: 'my-relay', label: '我的中转', baseUrl: `http://127.0.0.1:${gptPort}`, apiKey: 'custom-test-key', model: 'custom-image-model', cost: '按上游计费' },
      ]),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(engineServer);
    await closeServer(gptServer);
    await closeServer(bindingServer);
    await removeTempDir(tempDir);
  });

  await waitForServer(baseUrl, child);

  // 固定四个图片选项并追加两版视频三视图；此时缺少指定 GPT 账户，Seedream 已配置，旧自定义配置不会加入目录。
  const catalogue = (await (await fetch(`${baseUrl}/api/character-profiles/turnaround-engines`)).json()) as any;
  assert.equal(catalogue.default, 'h3-video-turnaround');
  assert.deepEqual(catalogue.engines.map((engine: any) => engine.id), ['gpt-image-2.5-flare', 'seedream-5-pro', 'gemini-3-pro-image', 'gemini-3.1-flash-image', 'h3-video-turnaround', 'h3-video-turnaround-v2']);
  assert.equal(catalogue.engines[0].available, false);
  assert.match(String(catalogue.engines[0].unavailable_reason), /gpt-image-2【6分\/张】/);
  assert.equal(catalogue.engines[1].available, true);
  assert.equal(catalogue.engines[1].model, 'dola-seedream-5-0-pro-260628');
  // 目录接口不能被 `/:id` 路由吃掉。
  assert.equal(catalogue.engines.length > 0, true);

  const profile = (await (await fetch(`${baseUrl}/api/character-profiles`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: '引擎原型',
      description: '棕金脏辫女性，沙漏型身材，白色细吊带短裙',
      imageUrl: `data:image/png;base64,${referenceBytes.toString('base64')}`,
    }),
  })).json()) as any;

  // 未知引擎必须在建记录、调上游之前拦下。
  const unknownEngine = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'turnaround-engine-unknown' },
    body: JSON.stringify({ engine: 'nope' }),
  });
  assert.equal(unknownEngine.status, 400);
  assert.equal(((await unknownEngine.json()) as any).error?.code, 'CHARACTER_TURNAROUND_ENGINE_UNKNOWN');
  assert.equal(engineCalls.length + gptCalls.length + bindingCalls.length, 0, '被拦下的提交不得触达任何上游');

  // 第一条：内置 Seedream 引擎。此时**没有**任何图片绑定，证明这条链路独立。
  const submitted = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'turnaround-engine-seedream' },
    body: JSON.stringify({ engine: 'seedream-5-pro' }),
  });
  assert.equal(submitted.status, 202);
  const completed = await waitForGeneration(baseUrl, ((await submitted.json()) as any).generationId);
  assert.equal(completed.status, 'completed');
  assert.equal(engineCalls.length, 1);
  assert.equal(bindingCalls.length, 0, '引擎出图不得触碰图片绑定');
  const call = engineCalls[0];
  assert.equal(call.model, 'dola-seedream-5-0-pro-260628');
  assert.equal(call.size, '1565x671');
  assert.equal(call.n, 1);
  assert.equal(call.watermark, false, '角色设定表要能直接当素材用，角标必须关掉');
  // 身份来自原型描述、版式来自模板，两者都要落进出站提示词。
  assert.match(String(call.prompt), /到肩大头照/);
  assert.match(String(call.prompt), /正面、侧面、背面无头三视图/);
  assert.match(String(call.prompt), /棕金脏辫女性/);
  // 参考图是 data URI 数组（上游拿不到 localhost），且就是原型现有素材的字节。
  assert.ok(Array.isArray(call.image) && (call.image as string[]).length === 1);
  assert.match(String((call.image as string[])[0]), /^data:image\/png;base64,/);
  assert.ok(
    (call.image as string[])[0].includes(referenceBytes.toString('base64')),
    '引擎必须拿到原型参考图的真实字节',
  );

  // 记账：引擎自己的 base_url / model，且没有 provider id（它不是一个供应源）。
  const meta = JSON.parse(String(completed.meta_json)) as any;
  assert.equal(meta.turnaround_engine, 'seedream-5-pro');
  assert.equal(meta.upstream_request.base_url, engineHost);
  assert.equal(meta.upstream_request.model, 'dola-seedream-5-0-pro-260628');
  assert.equal(meta.upstream_request.provider_id, null);
  assert.equal(meta.character_attach_ok, 1);
  assert.ok(!String(completed.meta_json).includes(engineBytes.toString('base64')), '结果字节不得进 meta_json');

  // 结果照旧回填成原型参考图（引擎不同，回填合同不变）。
  const filled = ((await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any).items.find((item: any) => item.id === profile.id);
  assert.notEqual(filled.imageUrl, profile.imageUrl);
  assert.deepEqual(await fs.readFile(path.join(mediaDir, filled.imageUrl.slice('/media/'.length))), engineBytes);

  // 两个 Gemini 都用独立 Key、原生接口与固定参数，结果落盘并回填原型。
  for (const model of ['gemini-3-pro-image', 'gemini-3.1-flash-image']) {
    const submitted = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': `gemini-${model}` },
      body: JSON.stringify({ engine: model, aspect_ratio: '1:1', resolution: '4k' }),
    });
    assert.equal(submitted.status, 202);
    const completed = await waitForGeneration(baseUrl, ((await submitted.json()) as any).generationId);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.aspect_ratio, '21:9');
    assert.equal(completed.resolution, '2k');
    const call = geminiCalls.at(-1)!;
    assert.equal(call.path, `/v1beta/models/${model}:generateContent`);
    assert.equal(call.authorization, 'Bearer gemini-test-key');
    assert.deepEqual(call.body.generationConfig, { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '21:9', imageSize: '2K' } });
    assert.equal(call.body.contents[0].parts[1].inlineData.data, engineBytes.toString('base64'));
    assert.match(call.body.contents[0].parts[1].inlineData.mimeType, /^image\//);
    assert.match(call.body.contents[0].parts[0].text, /棕金脏辫女性/);
    const meta = JSON.parse(completed.meta_json);
    assert.equal(meta.turnaround_engine, model);
    assert.equal(meta.upstream_request.model, model);
    assert.equal(meta.upstream_request.base_url, engineHost);
    assert.equal(meta.character_attach_ok, 1);
    assert.ok(!completed.meta_json.includes('gemini-test-key'));
    const profileAfter = ((await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any).items.find((item: any) => item.id === profile.id);
    assert.deepEqual(await fs.readFile(path.join(mediaDir, profileAfter.imageUrl.slice('/media/'.length))), engineBytes);
  }
  assert.equal(geminiCalls.length, 2);
  assert.equal(bindingCalls.length, 0);
  geminiFailure = true;
  const failedSubmission = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'gemini-failure' },
    body: JSON.stringify({ engine: 'gemini-3-pro-image' }),
  });
  assert.equal(failedSubmission.status, 202);
  const failed = await waitForGeneration(baseUrl, ((await failedSubmission.json()) as any).generationId);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error_code, 'TURNAROUND_ENGINE_UPSTREAM_FAILED');
  assert.equal(geminiCalls.length, 3, 'Gemini 失败不能自动重试');
  assert.equal(JSON.parse(failed.meta_json).turnaround_billing, undefined);
  assert.ok(!failed.error_message.includes('中继日志'));
  const unchanged = ((await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any).items.find((item: any) => item.id === profile.id);
  assert.deepEqual(await fs.readFile(path.join(mediaDir, unchanged.imageUrl.slice('/media/'.length))), engineBytes);

  // 默认视频生成素材在视频绑定不可用时先报配置错误，不建生成记录或调用上游。
  const unavailable = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(unavailable.status, 400);
  assert.equal(((await unavailable.json()) as any).error.code, 'CHARACTER_VIDEO_ENGINE_UNAVAILABLE');
  assert.equal(gptCalls.length + bindingCalls.length, 0);

  const createProvider = async (name: string, url: string, key: string) => (await (await fetch(`${baseUrl}/api/providers`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, baseUrl: url, apiKey: key }),
  })).json()) as any;
  const provider = await createProvider('gpt-image-2【6分/张】', `http://127.0.0.1:${gptPort}`, 'gpt-test-key');
  const normalProvider = await createProvider('普通图片 mock', `http://127.0.0.1:${bindingPort}`, 'ordinary-test-key');
  await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: normalProvider.id, modelId: 'gpt-image-2' }),
  });
  const fixed = (await (await fetch(`${baseUrl}/api/character-profiles/turnaround-engines`)).json()) as any;
  assert.equal(fixed.engines[0].available, true);
  assert.equal(fixed.engines[0].label, 'gpt-image-2【6分/张】');
  assert.equal(fixed.engines[0].model, 'gpt-image-2.5-flare');
  assert.equal(fixed.engines.length, 6);
  assert.ok(!JSON.stringify(fixed).includes('test-key'));

  const defaultEngine = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'turnaround-engine-explicit-gpt' }, body: JSON.stringify({ engine: 'gpt-image-2.5-flare' }),
  });
  assert.equal(defaultEngine.status, 202);
  const defaultGeneration = await waitForGeneration(baseUrl, ((await defaultEngine.json()) as any).generationId);
  assert.equal(defaultGeneration.status, 'completed');
  assert.equal(gptCalls.length, 1);
  assert.equal(gptCalls[0].path, '/v1/images/edits');
  assert.equal(gptCalls[0].authorization, 'Bearer gpt-test-key');
  assert.match(gptCalls[0].contentType, /^multipart\/form-data; boundary=/);
  assert.match(gptCalls[0].raw.toString('utf8'), /gpt-image-2\.5-flare/);
  assert.ok(gptCalls[0].raw.includes(engineBytes));
  const gptMeta = JSON.parse(String(defaultGeneration.meta_json));
  assert.equal(gptMeta.turnaround_engine, 'gpt-image-2.5-flare');
  assert.equal(gptMeta.upstream_request.provider_id, provider.id);
  assert.equal(gptMeta.upstream_request.base_url, `http://127.0.0.1:${gptPort}`);
  assert.equal(gptMeta.upstream_request.model, 'gpt-image-2.5-flare');
  assert.equal(gptMeta.character_attach_ok, 1);
  assert.equal(bindingCalls.length, 0, '固定 GPT 不得调用普通图片绑定');

  // 复现截图条件：普通图片改绑免 Key 的本机 Qwen，两个选项和两条调用路径仍有效。
  const qwen = await createProvider('本机 Qwen mock', 'local://qwen-image-2.1', '');
  const bound = await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: qwen.id, modelId: 'qwen-image-2.1-local' }),
  });
  assert.equal(bound.status, 200);
  const rebound = (await (await fetch(`${baseUrl}/api/character-profiles/turnaround-engines`)).json()) as any;
  assert.deepEqual(rebound, fixed);
  for (const engine of ['gpt-image-2.5-flare', 'seedream-5-pro']) {
    const response = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': `qwen-bound-${engine}` },
      body: JSON.stringify({ engine }),
    });
    assert.equal(response.status, 202);
    assert.equal((await waitForGeneration(baseUrl, ((await response.json()) as any).generationId)).status, 'completed');
  }
  assert.equal(gptCalls.length, 2);
  assert.equal(engineCalls.length, 2);
  assert.equal(bindingCalls.length, 0);
  for (const engine of ['binding', 'my-relay']) {
    const rejected = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ engine }),
    });
    assert.equal(rejected.status, 400);
  }
  assert.equal(gptCalls.length + engineCalls.length, 4, '拒绝未知选项时不得产生额外上游调用');
});
