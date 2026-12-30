import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLocalQwenWorkflow, generateLocalQwenImage } from '../server/local-qwen-image.js';
import { detectProviderFamily } from '../server/adapters.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('Qwen workflow preserves the supplied graph and stays scoped to its provider', () => {
  const graph = buildLocalQwenWorkflow('a red fish', '3:2');
  assert.equal(graph['5'].inputs.prompt, 'a red fish');
  assert.deepEqual(graph['7'].inputs.model, ['11', 0]);
  assert.equal(graph['7'].inputs.steps, 8);
  assert.equal(graph['7'].inputs.cfg, 1);
  assert.equal(graph['7'].inputs.sampler_name, 'euler');
  assert.equal(graph['12'].inputs.strength_model, 0.05);
  assert.equal(graph['6'].inputs.width, 1248);
  assert.equal(graph['6'].inputs.height, 832);
  assert.equal(detectProviderFamily('local://qwen-image-2.1', 'qwen-image-2.1-local'), 'local-qwen-image');
  assert.equal(detectProviderFamily('https://relay.example', 'qwen-image-2.1-local'), 'generic');
});

test('Qwen provider probe, binding, queue, errors and local media storage', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-qwen-test-'));
  const requests: any[] = [];
  let missing = false;
  const mock = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/object_info') {
      const info: Record<string, any> = {};
      for (const node of Object.values(buildLocalQwenWorkflow(''))) {
        info[node.class_type] ||= { input: { required: {} } };
        for (const key of ['unet_name', 'clip_name', 'vae_name', 'lora_name']) {
          if (node.inputs[key]) (info[node.class_type].input.required[key] ||= [[]])[0].push(node.inputs[key]);
        }
      }
      if (missing) delete info.TESpeedQwenImage21;
      res.end(JSON.stringify(info));
    } else if (url.pathname === '/prompt') {
      let body = '';
      for await (const chunk of req) body += chunk;
      requests.push(JSON.parse(body));
      res.end(JSON.stringify({ prompt_id: String(requests.length), node_errors: {} }));
    } else if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/').pop()!;
      const prompt = requests[Number(id) - 1].prompt['5'].inputs.prompt;
      const status = prompt === 'fail' ? { completed: false, status_str: 'error', messages: [['execution_error', { exception_message: 'CUDA out of memory' }]] } : { completed: true, status_str: 'success' };
      res.end(JSON.stringify({ [id]: { status, outputs: { '9': { images: [{ filename: `${id}.png`, subfolder: 'grokmaker', type: 'output' }] } } } }));
    } else if (url.pathname === '/view') {
      res.setHeader('content-type', 'image/png');
      res.end(png);
    } else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const mockPort = (mock.address() as { port: number }).port;
  const reserve = createServer();
  await new Promise<void>((resolve) => reserve.listen(0, '127.0.0.1', resolve));
  const port = (reserve.address() as { port: number }).port;
  await new Promise<void>((resolve) => reserve.close(() => resolve()));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DB_PATH: path.join(root, 'test.db'), MEDIA_DIR: path.join(root, 'media'), PUBLIC_BASE_URL: base, QWEN_IMAGE_COMFY_URL: `http://127.0.0.1:${mockPort}`, XAI_API_BASE_URL: '', XAI_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk; });
  child.stdout.resume();
  t.after(async () => {
    child.kill();
    if (child.exitCode == null) await once(child, 'exit');
    await new Promise<void>((resolve) => mock.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  for (let n = 0; n < 100; n++) {
    if (child.exitCode != null) throw new Error(errors);
    if (await fetch(`${base}/health`).then((r) => r.ok).catch(() => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  async function call(route: string, body?: unknown, method = 'POST') {
    const res = await fetch(`${base}${route}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() as any };
  }
  async function settled(id: number) {
    for (let n = 0; n < 150; n++) {
      const item = await fetch(`${base}/api/generations/${id}`).then((r) => r.json()) as any;
      if (['completed', 'failed'].includes(item.status)) return item;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Qwen generation did not settle');
  }
  const config = { name: '本机 Qwen Image 2.1', baseUrl: 'local://qwen-image-2.1', healthPath: '/local/health' };
  const probe = await call('/api/providers/test', config);
  assert.equal(probe.status, 200);
  assert.equal(probe.data.probe.status, 'available');
  assert.equal(probe.data.diagnostics.recommendedImageModel, 'qwen-image-2.1-local');
  missing = true;
  const unavailable = await call('/api/providers/test', config);
  assert.equal(unavailable.data.probe.status, 'unavailable');
  assert.match(unavailable.data.probe.message, /TESpeedQwenImage21/);
  missing = false;
  const provider = await call('/api/providers', config);
  assert.equal(provider.status, 201);
  assert.equal(provider.data.hasApiKey, false);
  const binding = { providerId: provider.data.id, modelId: 'qwen-image-2.1-local' };
  assert.equal((await call('/api/settings/bindings/chat', binding, 'PUT')).status, 400);
  assert.equal((await call('/api/settings/bindings/image', { ...binding, modelId: 'grok-imagine-image' }, 'PUT')).status, 400);
  const online = await call('/api/providers', { name: 'online', baseUrl: 'https://relay.example', apiKey: 'test' });
  assert.equal((await call('/api/settings/bindings/image', { ...binding, providerId: online.data.id }, 'PUT')).status, 400);
  const bound = await call('/api/settings/bindings/image', binding, 'PUT');
  assert.equal(bound.status, 200);
  assert.equal(bound.data.binding.configured, true);
  assert.equal(bound.data.binding.family, 'local-qwen-image');
  const mismatch = await call('/api/generate/image', { prompt: 'a red fish', optimize_prompt: false, model: 'gpt-image-2' });
  assert.equal(mismatch.status, 400);
  const generated = await call('/api/generate/image', { prompt: 'a red fish', optimize_prompt: false, n: 2, aspect_ratio: '3:2' });
  assert.equal(generated.status, 202);
  const result = await settled(generated.data.id);
  assert.equal(result.status, 'completed', result.error_message);
  assert.equal(result.assets.length, 2);
  for (const asset of result.assets) {
    assert.ok(asset.result_url.startsWith(`${base}/media/`));
    assert.deepEqual(await fs.readFile(path.join(root, 'media', asset.local_path)), png);
  }
  assert.equal(JSON.parse(result.meta_json).upstream_request.base_url, config.baseUrl);
  assert.notEqual(requests[0].prompt['7'].inputs.seed, requests[1].prompt['7'].inputs.seed);
  const edit = await call('/api/generate/image', { prompt: 'edit', optimize_prompt: false, image_url: 'data:image/png;base64,AAAA' });
  assert.equal((await settled(edit.data.id)).error_code, 'LOCAL_QWEN_IMAGE_EDIT_UNSUPPORTED');
  const failed = await call('/api/generate/image', { prompt: 'fail', optimize_prompt: false });
  assert.equal((await settled(failed.data.id)).error_code, 'LOCAL_QWEN_GENERATION_FAILED');
  assert.equal(requests.length, 3, 'edit must not submit a ComfyUI prompt');
});

test('Qwen timeout identifies the existing ComfyUI job without resubmitting', async (t) => {
  const info: Record<string, any> = {};
  for (const node of Object.values(buildLocalQwenWorkflow(''))) {
    info[node.class_type] ||= { input: { required: {} } };
    for (const key of ['unet_name', 'clip_name', 'vae_name', 'lora_name']) {
      if (node.inputs[key]) (info[node.class_type].input.required[key] ||= [[]])[0].push(node.inputs[key]);
    }
  }
  let submitted = 0;
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => timeout(ms === 40 * 60 * 1000 ? 30 : ms));
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/object_info') return Response.json(info);
    if (pathname === '/prompt') {
      submitted += 1;
      return Response.json({ prompt_id: 'timeout-test-prompt', node_errors: {} });
    }
    assert.equal(pathname, '/history/timeout-test-prompt');
    return Response.json({});
  });
  await assert.rejects(generateLocalQwenImage({ prompt: 'a red fish', count: 1 }), (error: any) => {
    assert.equal(error.code, 'LOCAL_QWEN_GENERATION_TIMEOUT');
    assert.equal(error.status, 504);
    assert.equal(error.retryable, false);
    assert.match(error.message, /40 分钟/);
    assert.match(error.message, /timeout-test-prompt/);
    assert.match(error.message, /避免重复提交/);
    return true;
  });
  assert.equal(submitted, 1);
});
