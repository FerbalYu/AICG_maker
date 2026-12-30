import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// 1x1 PNG — a valid image the fake runner copies to every requested output.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function getFreePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to reserve port');
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function buildFakeWaterFish(root: string): Promise<void> {
  const comfy = path.join(root, 'ComfyUI');
  const ggufDir = path.join(comfy, 'custom_nodes', 'ComfyUI-GGUF');
  const models = path.join(comfy, 'models');
  await fs.mkdir(ggufDir, { recursive: true });
  await fs.mkdir(path.join(models, 'unet'), { recursive: true });
  await fs.mkdir(path.join(models, 'text_encoders'), { recursive: true });
  await fs.mkdir(path.join(models, 'vae'), { recursive: true });
  await fs.writeFile(path.join(comfy, 'nodes.py'), '');
  await fs.writeFile(path.join(models, 'unet', 'z_image_turbo-Q8_0.gguf'), '');
  await fs.writeFile(path.join(models, 'text_encoders', 'Qwen3-4B-Q8_0.gguf'), '');
  await fs.writeFile(path.join(models, 'vae', 'ae.safetensors'), '');
  await fs.writeFile(path.join(ggufDir, '__init__.py'), '');
  // The fake runner below is a Node script spawned as `<pythonPath> <runner>`,
  // so "python" is just this Node binary; the probe only checks that it exists.
  // It emits WaterFish-style WATERFISH_EVENT progress lines, then writes the PNG.
  const runner = [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    'let output = null;',
    'for (let i = 0; i < args.length - 1; i += 1) {',
    "  if (args[i] === '--output') output = args[i + 1];",
    '}',
    "console.log('WATERFISH_EVENT ' + JSON.stringify({ event: 'runtime', stage: 'loading', message: '正在加载模型' }));",
    "for (const step of [1, 2, 3]) {",
    "  console.log('WATERFISH_EVENT ' + JSON.stringify({ event: 'progress', stage: 'sampling', value: step, total: 3, percent: Math.round(step / 3 * 100) }));",
    '}',
    `fs.writeFileSync(output, Buffer.from(${JSON.stringify(TINY_PNG.toString('base64'))}, 'base64'));`,
  ].join('\n');
  await fs.writeFile(path.join(root, 'zimage_runner.py'), runner);
}

async function waitForServer(baseUrl: string, child: ChildProcessWithoutNullStreams) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode != null) {
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      throw new Error(`Server exited early with code ${child.exitCode}:\n${stderr}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Server did not become healthy');
}

async function waitForGeneration(baseUrl: string, id: number) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const item = (await fetch(`${baseUrl}/api/generations/${id}`).then((response) => response.json())) as any;
    if (['completed', 'failed'].includes(item.status)) return item;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Generation #${id} did not settle`);
}

test('local z-image provider generates images through the WaterFish worker', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-zimage-test-'));
  const fakeRoot = path.join(tempDir, 'waterfish');
  await fs.mkdir(fakeRoot, { recursive: true });
  await buildFakeWaterFish(fakeRoot);
  const fakeComfyRoot = path.join(fakeRoot, 'ComfyUI');
  const fakeRunner = path.join(fakeRoot, 'zimage_runner.py');
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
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
      WATERFISH_COMFY_ROOT: fakeComfyRoot,
      WATERFISH_PYTHON_PATH: process.execPath,
      WATERFISH_ZIMAGE_RUNNER: fakeRunner,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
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

  await t.test('probe reports z-image available through provider test', async () => {
    const response = await fetch(`${baseUrl}/api/providers/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'local://z-image' }),
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as any;
    assert.equal(payload.probe.status, 'available');
    assert.match(payload.diagnostics.recommendedImageModel, /z-image-local/);
  });

  await t.test('z-image provider can be created without an API key', async () => {
    const created = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '本机 z-image', baseUrl: 'local://z-image', healthPath: '/local/health' }),
    });
    assert.equal(created.status, 201);
    const provider = (await created.json()) as any;
    assert.equal(provider.baseUrl, 'local://z-image');
    assert.equal(provider.hasApiKey, false);
  });

  await t.test('binding z-image to image generation produces distinct local assets', async () => {
    const providers = (await (await fetch(`${baseUrl}/api/settings`)).json()) as any;
    const zImageProvider = providers.providers.find((provider: any) => provider.baseUrl === 'local://z-image');
    assert.ok(zImageProvider, 'z-image provider created by earlier subtest');
    const bind = await fetch(`${baseUrl}/api/settings/bindings/image`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providerId: zImageProvider.id, modelId: 'z-image-local' }),
    });
    assert.equal(bind.status, 200);
    const payload = (await bind.json()) as any;
    assert.equal(payload.binding.modelId, 'z-image-local');
    assert.equal(payload.binding.configured, true);

    const response = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'a red fish', optimize_prompt: false, n: 2 }),
    });
    assert.equal(response.status, 202);
    const id = ((await response.json()) as any).id;
    // Sampling progress events must flow into the DB (mapped into 5..90).
    let sawProgressBeyondStart = false;
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const item = (await fetch(`${baseUrl}/api/generations/${id}`).then((r) => r.json())) as any;
      if ((item.progress ?? 0) > 5) sawProgressBeyondStart = true;
      if (['completed', 'failed'].includes(item.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const completed = await waitForGeneration(baseUrl, id);
    assert.ok(sawProgressBeyondStart, 'generation progress must advance past 5% while sampling');
    assert.equal(completed.status, 'completed');
    assert.equal(completed.assets.length, 2);
    assert.ok(completed.assets.every((asset: any) => asset.status === 'ready'));
    // Local worker output arrives as base64 and must be written to the media store:
    // keeping the data URI in `result_url` put multi-megabyte payloads into the
    // gallery's read path, which is what exhausted the server heap.
    assert.ok(
      completed.assets.every(
        (asset: any) =>
          typeof asset.result_url === 'string' &&
          asset.result_url.startsWith(`${baseUrl}/media/`) &&
          !asset.result_url.startsWith('data:'),
      ),
      'provider output must be stored as a local media URL, not inline base64',
    );
    for (const asset of completed.assets as any[]) {
      assert.ok(asset.local_path, 'the extracted image must have a local file');
      // The stored bytes must be exactly what the worker produced — no re-encoding.
      assert.deepEqual(await fs.readFile(path.join(mediaDir, asset.local_path)), TINY_PNG);
    }
    assert.equal(completed.model, 'z-image-local');
    const meta =
      typeof completed.meta_json === 'string' && completed.meta_json
        ? (JSON.parse(completed.meta_json) as { upstream_request?: { base_url?: string; model?: string } })
        : {};
    assert.equal(meta.upstream_request?.base_url, 'local://z-image');
    assert.equal(meta.upstream_request?.model, 'z-image-local');
  });

  await t.test('image edit mode is rejected with a clear error', async () => {
    const response = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: 'edit this',
        optimize_prompt: false,
        image_url: 'data:image/png;base64,AAAA',
      }),
    });
    // The edit guard fires inside the async job (after the 202 is returned).
    assert.equal(response.status, 202);
    const id = ((await response.json()) as any).id;
    const failed = await waitForGeneration(baseUrl, id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error_code, 'LOCAL_Z_IMAGE_EDIT_UNSUPPORTED');
  });
});

// Track fake runner invocations by wrapping the runner script: it appends its
// argv (including --seed) to a sidecar file the test can inspect.
test('local z-image worker receives a distinct seed per image', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-zimage-seed-'));
  const fakeRoot = path.join(tempDir, 'waterfish');
  await fs.mkdir(fakeRoot, { recursive: true });
  const comfy = path.join(fakeRoot, 'ComfyUI');
  const ggufDir = path.join(comfy, 'custom_nodes', 'ComfyUI-GGUF');
  const models = path.join(comfy, 'models');
  await fs.mkdir(path.join(models, 'unet'), { recursive: true });
  await fs.mkdir(path.join(models, 'text_encoders'), { recursive: true });
  await fs.mkdir(path.join(models, 'vae'), { recursive: true });
  await fs.mkdir(ggufDir, { recursive: true });
  await fs.writeFile(path.join(comfy, 'nodes.py'), '');
  await fs.writeFile(path.join(models, 'unet', 'z_image_turbo-Q8_0.gguf'), '');
  await fs.writeFile(path.join(models, 'text_encoders', 'Qwen3-4B-Q8_0.gguf'), '');
  await fs.writeFile(path.join(models, 'vae', 'ae.safetensors'), '');
  await fs.writeFile(path.join(ggufDir, '__init__.py'), '');
  const argvLog = path.join(tempDir, 'argv.log');
  const runner = [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    'let output = null;',
    'for (let i = 0; i < args.length - 1; i += 1) {',
    "  if (args[i] === '--output') output = args[i + 1];",
    '}',
    `fs.appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(args) + '\\n');`,
    `fs.writeFileSync(output, Buffer.from(${JSON.stringify(TINY_PNG.toString('base64'))}, 'base64'));`,
  ].join('\n');
  await fs.writeFile(path.join(fakeRoot, 'zimage_runner.py'), runner);

  const appPort = await getFreePort();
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
      WATERFISH_COMFY_ROOT: comfy,
      WATERFISH_PYTHON_PATH: process.execPath,
      WATERFISH_ZIMAGE_RUNNER: path.join(fakeRoot, 'zimage_runner.py'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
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
  const created = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '本机 z-image', baseUrl: 'local://z-image', healthPath: '/local/health' }),
  });
  const zImageProvider = (await created.json()) as any;
  await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: zImageProvider.id, modelId: 'z-image-local' }),
  });
  const loraInputs = [
    { path: 'E:\\ComfyUI_windows_portable\\loras\\70sHorrorZBase.safetensors', strength: 0.65 },
    { path: 'E:\\ComfyUI_windows_portable\\loras\\90sIndieZBase.safetensors', strength: 0.35 },
  ];
  const submittedLoras = loraInputs.map((item, index) => index === 0 ? { ...item, path: `"${item.path}"` } : item);
  const response = await fetch(`${baseUrl}/api/generate/image`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'seed check', optimize_prompt: false, n: 3, loras: submittedLoras }),
  });
  assert.equal(response.status, 202);
  const id = ((await response.json()) as any).id;
  const completed = await waitForGeneration(baseUrl, id);
  assert.equal(completed.status, 'completed');
  const meta = JSON.parse(completed.meta_json || '{}') as { loras?: Array<{ path: string; strength: number }> };
  assert.deepEqual(meta.loras, loraInputs);

  const logged = fs.readFile(argvLog, 'utf8').then((text) =>
    text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as string[]),
  );
  const argvs = await logged;
  assert.equal(argvs.length, 3);
  assert.ok(argvs.every((args) => {
    const first = args.indexOf('--lora');
    const second = args.indexOf('--lora', first + 1);
    return first >= 0 && args[first + 1] === loraInputs[0].path && args[first + 2] === String(loraInputs[0].strength)
      && second >= 0 && args[second + 1] === loraInputs[1].path && args[second + 2] === String(loraInputs[1].strength);
  }), 'every call passes each --lora path and strength');
  const seeds = argvs.map((args) => {
    const index = args.indexOf('--seed');
    return index >= 0 ? args[index + 1] : null;
  });
  assert.ok(seeds.every((seed) => seed != null && Number(seed) >= 1), `every call passes --seed: ${seeds}`);
  assert.equal(new Set(seeds).size, 3, `seeds must be distinct across images: ${seeds}`);

  const invalid = await fetch(`${baseUrl}/api/generate/image`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      prompt: 'invalid lora check',
      optimize_prompt: false,
      loras: [{ path: 'E:\\ComfyUI_windows_portable\\loras\\bad.txt', strength: 101 }],
    }),
  });
  assert.equal(invalid.status, 400);
  const invalidPayload = (await invalid.json()) as any;
  assert.equal(invalidPayload.error.code, 'LOCAL_Z_IMAGE_LORA_INVALID');
  assert.match(String(invalidPayload.error.message), /LoRA #1/);
});
