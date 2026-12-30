import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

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

test('OpenRouter image provider uses /v1/images and stores b64_json locally', async (t) => {
  const upstreamPort = await freePort();
  const upstreamRequests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const upstream = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${upstreamPort}`);
    const raw = await bodyOf(request);
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    if (url.pathname === '/openrouter/v1/images/models') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'custom/image-model', architecture: { output_modalities: ['image'] } }] }));
      return;
    }
    if (url.pathname === '/openrouter/v1/images') {
      upstreamRequests.push({ path: url.pathname, body });
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [
        { b64_json: 'aGVsbG8=', media_type: 'image/webp' },
        { b64_json: 'd29ybGQ=', media_type: 'image/png' },
      ] }));
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve));

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-openrouter-'));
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
    let lastError: unknown;
    for (let attempt = 0; attempt < 30; attempt += 1) {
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
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'OpenRouter mock',
      baseUrl: `http://127.0.0.1:${upstreamPort}/openrouter`,
      apiKey: 'or-test-key', healthPath: '/v1/images/models',
    }),
  });
  assert.equal(created.status, 201);
  const provider = (await created.json()) as any;
  const binding = await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'custom/image-model' }),
  });
  assert.equal(binding.status, 200);
  const diagnosticsResponse = await fetch(`${baseUrl}/api/settings/bindings/image/test`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'custom/image-model' }),
  });
  assert.equal(diagnosticsResponse.status, 200);
  const diagnostics = (await diagnosticsResponse.json()) as any;
  assert.equal(diagnostics.diagnostics.models[0].kind, 'image');

  const generated = await fetch(`${baseUrl}/api/generate/image`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'openrouter-image-1' },
    body: JSON.stringify({ prompt: 'two test images', optimize_prompt: false, n: 2, resolution: '2k', aspect_ratio: '16:9' }),
  });
  assert.equal(generated.status, 202);
  const completed = await waitForGeneration(baseUrl, ((await generated.json()) as any).id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.assets.length, 2);
  assert.deepEqual(completed.assets.map((asset: any) => asset.mime_type), ['image/webp', 'image/png']);
  // `b64_json` output is materialized into the media store rather than kept inline:
  // a data URI in `result_url` put megabytes of base64 into every gallery read.
  assert.ok(
    completed.assets.every(
      (asset: any) =>
        typeof asset.result_url === 'string' &&
        asset.result_url.startsWith(`${baseUrl}/media/`) &&
        asset.local_path,
    ),
    'b64_json output must be stored as a local media URL with a local file',
  );
  const expectedPayloads = ['aGVsbG8=', 'd29ybGQ='];
  for (const [index, asset] of (completed.assets as any[]).entries()) {
    assert.ok(asset.local_path, 'each b64_json image must land in the media store');
    const onDisk = await fs.readFile(path.join(mediaDir, asset.local_path));
    // Byte-for-byte: the provider's base64 is written out unchanged.
    assert.equal(onDisk.toString('base64'), expectedPayloads[index]);
  }
  assert.equal(upstreamRequests.length, 1);
  assert.deepEqual(upstreamRequests[0].body, {
    prompt: 'two test images', model: 'custom/image-model', n: 2, resolution: '2K', aspect_ratio: '16:9',
  });
});
