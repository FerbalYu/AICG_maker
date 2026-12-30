import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const TURNAROUND_PROVIDER = 'gpt-image-2【6分/张】';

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
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const item = (await (await fetch(`${baseUrl}/api/generations/${id}`)).json()) as any;
    if (item.status === 'completed' || item.status === 'failed') return item;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`generation #${id} did not finish`);
}

async function removeTempDir(tempDir: string) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/**
 * 场景模型图的完整接点：提交 → 上游真的收到五区提示词 → 回填 `modelImageUrl`
 * → 不进画廊 → 在飞时不许删。
 *
 * 上游是本地 mock，零付费；断言的是「提示词有没有把版式交出去」与「回填落没落地」，
 * 不是出图好不好看——画面质量在 docs/production-sheets.md 第 4 节记的是真实出图。
 */
test('scene model sheet submits the five-zone prompt, backfills modelImageUrl and stays out of the gallery', async (t) => {
  const upstreamPort = await freePort();
  const generations: Array<Record<string, unknown>> = [];
  const upstream = createServer(async (request, response) => {
    assert.equal(request.url, '/v1/images/generations');
    generations.push(JSON.parse((await bodyOf(request)) || '{}') as Record<string, unknown>);
    await new Promise((resolve) => setTimeout(resolve, 250));
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }));
  });
  await new Promise<void>((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve));
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-scene-model-'));
  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: path.join(tempDir, 'media'),
      PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: '',
      XAI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await new Promise<void>((resolve, reject) => upstream.close((error) => (error ? reject(error) : resolve())));
    await removeTempDir(tempDir);
  });
  await waitForServer(baseUrl, child);

  const description = '两层废土维修站：上下两层由一部外挂升降梯连着，正面卷帘门，右侧一条排水沟。';
  const created = await fetch(`${baseUrl}/api/scene-profiles`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '废土维修站', description }),
  });
  assert.equal(created.status, 200);
  const scene = (await created.json()) as any;
  assert.equal(scene.modelImageUrl, undefined);
  const submit = (body: unknown = {}) => fetch(`${baseUrl}/api/scene-profiles/${scene.id}/model`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': `scene-model-${Date.now()}` }, body: JSON.stringify(body),
  });

  // 没配「6分」供应商时引擎不可用，且一次上游都不该打。
  const unconfigured = await submit();
  assert.equal(unconfigured.status, 400);
  assert.equal(((await unconfigured.json()) as any).error.code, 'SCENE_MODEL_ENGINE_UNAVAILABLE');
  assert.equal(generations.length, 0);

  // 视频引擎产出的是视频，回填不出模型图。
  const providerResponse = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: TURNAROUND_PROVIDER, baseUrl: `http://127.0.0.1:${upstreamPort}`, apiKey: 'scene-test-key' }),
  });
  assert.equal(providerResponse.status, 201);
  const videoEngine = await submit({ engine: 'h3-video-turnaround' });
  assert.equal(videoEngine.status, 400);
  assert.equal(((await videoEngine.json()) as any).error.code, 'SCENE_MODEL_VIDEO_ENGINE');
  const unknownEngine = await submit({ engine: 'no-such-engine' });
  assert.equal(unknownEngine.status, 400);
  assert.equal(((await unknownEngine.json()) as any).error.code, 'SCENE_MODEL_ENGINE_UNKNOWN');
  assert.equal(generations.length, 0);

  const submitted = await submit();
  assert.equal(submitted.status, 202);
  const started = (await submitted.json()) as any;
  assert.equal(started.sceneId, scene.id);
  assert.equal(started.reused, false);
  assert.equal(typeof started.generationId, 'number');

  // 同一场景在飞时再点一次：复用同一条任务，不再花第二次生图的钱。
  const duplicate = await submit();
  assert.equal(duplicate.status, 202);
  assert.deepEqual((await duplicate.json()) as any, { generationId: started.generationId, sceneId: scene.id, name: scene.name, reused: true });
  assert.equal(generations.length, 1);

  // 在飞时不许删场景：删了回填无处落地，还白花一次生图。
  const blocked = await fetch(`${baseUrl}/api/scene-profiles/${scene.id}`, { method: 'DELETE' });
  assert.equal(blocked.status, 409);
  assert.equal(((await blocked.json()) as any).error.code, 'SCENE_MODEL_IN_FLIGHT');

  const completed = await waitForGeneration(baseUrl, started.generationId);
  assert.equal(completed.status, 'completed');
  const request = generations[0];
  assert.equal(request.model, 'gpt-image-2.5-flare');
  assert.equal(request.n, 1);
  assert.equal(request.watermark, false);
  assert.equal('image' in request, false, '模型图刻意不给参考图，否则氛围图会把 greybox 拉回成品画面');
  const prompt = String(request.prompt);
  for (const marker of ['未上色的场景模型图', '五区', '机位 A1–A4', '1 米网格', '可动件表', '1.7 米人形剪影', '正交分格排版']) {
    assert.ok(prompt.includes(marker), `模型图提示词缺少「${marker}」`);
  }
  assert.ok(prompt.trimEnd().endsWith(`场景（只描述构造，不描述气氛）：${description}`));
  assert.equal(JSON.parse(completed.meta_json).scene_profile_id, scene.id);
  assert.equal(JSON.parse(completed.meta_json).scene_attach_ok, 1);

  // 回填：列表里带上 modelImageUrl，且氛围图 imageUrl 没有被替换掉。
  const listed = ((await (await fetch(`${baseUrl}/api/scene-profiles`)).json()) as any).items.find((item: any) => item.id === scene.id);
  assert.ok(listed.modelImageUrl, '模型图应该回填到场景档案');
  assert.equal(listed.imageUrl, undefined);
  const sheet = await fetch(`${baseUrl}${listed.modelImageUrl}`);
  assert.equal(sheet.status, 200);
  assert.deepEqual(Buffer.from(await sheet.arrayBuffer()), PNG);

  // 最近一条任务可以在刷新后恢复进度。
  const latest = await (await fetch(`${baseUrl}/api/scene-profiles/${scene.id}/model`)).json() as any;
  assert.equal(latest.generation.id, started.generationId);
  assert.equal(latest.generation.status, 'completed');

  // 模型图是设计参考，不进画廊。
  const gallery = (await (await fetch(`${baseUrl}/api/generations?limit=50`)).json()) as any;
  assert.equal(gallery.items.some((item: any) => item.id === started.generationId), false);

  // 完成之后场景可以删，生成记录不跟着消失。
  const removed = await fetch(`${baseUrl}/api/scene-profiles/${scene.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(((await (await fetch(`${baseUrl}/api/generations/${started.generationId}`)).json()) as any).status, 'completed');
});
