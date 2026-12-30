/**
 * Seedream 三视图失败对账的端到端验收：mock 中继 + 真子进程 server + 真 SQLite，零付费。
 *
 * 这条用例复刻 2026-10-13 用户报的那次失败：本机在 100–200 秒上被网关切断（ECONNRESET），
 * 但中继那边其实已经出图并扣费。它验的是「失败记录能不能自证扣没扣费」以及结论有没有真的
 * 落进 generation 的 meta，而不只是引擎层抛出的那句话。
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const MODEL = 'dola-seedream-5-0-pro-260628';

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('failed to reserve port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function bodyOf(request: IncomingMessage) {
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
  // 对账最多会盯 30 秒才写失败记录（日志迟到时），所以这里的预算要盖住它。
  for (let attempt = 0; attempt < 450; attempt += 1) {
    const item = (await (await fetch(`${baseUrl}/api/generations/${id}`)).json()) as any;
    if (item.status === 'completed' || item.status === 'failed') return item;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`generation #${id} did not finish`);
}

async function closeServer(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

/** Windows 上 SQLite 的 `-shm`/`-wal` 在进程退出后还会被短暂占用，直接 rm 会 EBUSY。 */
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

test('a severed Seedream turnaround records the relay billing verdict on the generation', async (t) => {
  const relayPort = await freePort();
  const seen: { generate?: string; logUrl?: string; logAuthorization?: string } = {};
  // 中继日志只有元数据、没有图片地址；时间戳按「真实世界里这次请求已经等了 130 秒」写，
  // 这样 created_at - use_time 才贴着本机发起时刻，与线上对数一致。
  const nowSeconds = Math.floor(Date.now() / 1000);
  const requestId = '202610131332293138394378268d9d6t9o6FRXf';
  const relay = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${relayPort}`);
    if (url.pathname === '/api/log/token') {
      seen.logUrl = `${url.pathname}${url.search}`;
      seen.logAuthorization = String(request.headers.authorization || '');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        data: [{ request_id: requestId, model_name: `${MODEL}-2k`, quota: 375_000, use_time: 133, created_at: nowSeconds + 129, content: '大小 2268x972, 品质 standard, 生成数量 1' }],
      }));
      return;
    }
    if (url.pathname === '/v1/images/generations') {
      seen.generate = await bodyOf(request);
      // 上游收到了请求，但回程被切断：图出了、钱扣了，本机什么都拿不到。
      request.socket.destroy();
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => relay.listen(relayPort, '127.0.0.1', resolve));

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-seedream-billing-'));
  const mediaDir = path.join(tempDir, 'media');
  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(appPort), DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: mediaDir, PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: '', XAI_API_KEY: '',
      TURNAROUND_SEEDREAM_BASE_URL: `http://127.0.0.1:${relayPort}`,
      TURNAROUND_SEEDREAM_API_KEY: 'sk-seedream-test',
      TURNAROUND_SEEDREAM_MODEL: MODEL,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(relay);
    await removeTempDir(tempDir);
  });
  await waitForServer(baseUrl, child);

  // 目录必须报出按日志核对过的 2K 档价格，而不是早先那个偏低的区间。
  const engines = (await (await fetch(`${baseUrl}/api/character-profiles/turnaround-engines`)).json()) as any;
  const seedream = engines.engines.find((engine: any) => engine.id === 'seedream-5-pro');
  assert.equal(seedream.available, true);
  assert.match(seedream.cost, /0\.75/);
  assert.ok(!/0\.4–0\.5/.test(seedream.cost));

  const referenceBytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(64, 3)]);
  const created = await fetch(`${baseUrl}/api/character-profiles`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Sol Loca',
      description: '黑发女性，红色连衣裙，正面与侧面轮廓清晰',
      imageUrl: `data:image/png;base64,${referenceBytes.toString('base64')}`,
    }),
  });
  assert.equal(created.status, 200);
  const profile = (await created.json()) as any;

  const submitted = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ engine: 'seedream-5-pro' }),
  });
  assert.equal(submitted.status, 202);
  const { generationId } = (await submitted.json()) as any;

  const item = await waitForGeneration(baseUrl, generationId);
  assert.equal(item.status, 'failed');
  assert.equal(item.error_code, 'TURNAROUND_ENGINE_UPSTREAM_FAILED');
  // 出图链路发给中继的就是这条同步请求：模型、尺寸、一张 data URI 参考图、不带水印，
  // prompt 用的是三视图版式模板。
  const generateBody = JSON.parse(String(seen.generate));
  assert.equal(generateBody.model, MODEL);
  assert.equal(generateBody.size, '2268x972');
  assert.equal(generateBody.n, 1);
  assert.equal(generateBody.watermark, false);
  assert.equal(generateBody.image.length, 1);
  assert.match(generateBody.image[0], /^data:image\/png;base64,/);
  assert.match(generateBody.prompt, /到肩大头照/);
  assert.match(generateBody.prompt, /背面无头三视图/);
  // 日志查询必须同时带 ?key= 与 Bearer：New API 只给其中一个会 401 Token not provided。
  assert.match(String(seen.logUrl), /^\/api\/log\/token\?key=sk-seedream-test$/);
  assert.equal(seen.logAuthorization, 'Bearer sk-seedream-test');

  // 失败文案要自己说清楚「钱扣了但图没回来」，而不是含糊地说「无法连接」。
  assert.match(item.error_message, /已在上游出图并计费 0\.75/);
  assert.match(item.error_message, new RegExp(requestId));
  assert.match(item.error_message, /上游用时 133 秒/);
  assert.match(item.error_message, /图片没有送达本机，重跑会再扣一次/);

  const meta = JSON.parse(String(item.meta_json || '{}'));
  assert.deepEqual(meta.turnaround_billing, {
    matched: true,
    request_id: requestId,
    model: `${MODEL}-2k`,
    quota: 375_000,
    billed_units: 0.75,
    use_time_seconds: 133,
    logged_at: nowSeconds + 129,
    summary: '大小 2268x972, 品质 standard, 生成数量 1',
  });
  assert.equal(meta.turnaround_engine, 'seedream-5-pro');
  assert.equal(meta.upstream_request.provider_name, 'Seedream 5.0 pro');
  assert.equal(meta.upstream_request.model, MODEL);

  // 失败只留一条没有媒体的失败占位 asset（详情页要显示这次失败），并且它自己也要带上
  // 对账结论——用户在详情里看到的就是这一句。原型的参考图不能被改动。
  assert.equal(item.assets.length, 1);
  assert.equal(item.assets[0].status, 'failed');
  assert.equal(item.assets[0].local_path, null);
  assert.equal(item.assets[0].result_url, null);
  assert.match(item.assets[0].error_message, /已在上游出图并计费 0\.75/);
  const after = (await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any;
  const stored = after.items.find((entry: any) => entry.id === profile.id);
  assert.equal(stored.imageUrl, profile.imageUrl);
  // 失败没有留下生成产物：media/ 根目录只有参考图子目录（原型素材），没有落盘的图。
  assert.deepEqual((await fs.readdir(mediaDir)).filter((entry) => entry !== 'characters'), []);
});

/**
 * 2026-10-13 #496 的真实形态：中继的网关回了 **524**（源站没在时限内回话），而日志比我们晚
 * 十几秒才落库。第一版对账只查一次，于是写下「查不到」，可钱其实扣了 0.75——这条用例就是
 * 那个漏洞的回归：524 必须继续盯，直到迟到的那条日志出现。
 */
test('a 524 whose relay log lands later is still reported as billed', async (t) => {
  const relayPort = await freePort();
  let logLookups = 0;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const requestId = '202610131447215792248068268d9d6Du3gCtxQ';
  const relay = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${relayPort}`);
    if (url.pathname === '/api/log/token') {
      logLookups += 1;
      response.setHeader('content-type', 'application/json');
      // 前两次查询时中继还没写出这条计费记录（真实延迟 +5 秒与 +15 秒）。
      response.end(JSON.stringify(logLookups <= 2
        ? { data: [] }
        : { data: [{ request_id: requestId, model_name: `${MODEL}-2k`, quota: 375_000, use_time: 139, created_at: nowSeconds + 139, content: '大小 2268x972, 品质 standard, 生成数量 1' }] }));
      return;
    }
    if (url.pathname === '/v1/images/generations') {
      await bodyOf(request);
      // Cloudflare 的 524：网关放弃等待源站，但源站那边的上游还在跑。
      response.writeHead(524, { 'content-type': 'text/html' });
      response.end('<html><head><title>524: A timeout occurred</title></head><body>error code: 524</body></html>');
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => relay.listen(relayPort, '127.0.0.1', resolve));

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-seedream-524-'));
  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(appPort), DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: path.join(tempDir, 'media'), PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: '', XAI_API_KEY: '',
      TURNAROUND_SEEDREAM_BASE_URL: `http://127.0.0.1:${relayPort}`,
      TURNAROUND_SEEDREAM_API_KEY: 'sk-seedream-test',
      TURNAROUND_SEEDREAM_MODEL: MODEL,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(relay);
    await removeTempDir(tempDir);
  });
  await waitForServer(baseUrl, child);

  const referenceBytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(64, 5)]);
  const profile = (await (await fetch(`${baseUrl}/api/character-profiles`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Sol Loca', description: '黑发女性，红色连衣裙', imageUrl: `data:image/png;base64,${referenceBytes.toString('base64')}` }),
  })).json()) as any;
  const submitted = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ engine: 'seedream-5-pro' }),
  });
  assert.equal(submitted.status, 202);
  const { generationId } = (await submitted.json()) as any;

  const item = await waitForGeneration(baseUrl, generationId);
  assert.equal(item.status, 'failed');
  // 网关的 524 必须如实保留，不能被对账改写。
  assert.match(item.error_message, /524/);
  // 迟到的那条日志必须被认领，而不是写成「查不到」。
  assert.match(item.error_message, /已在上游出图并计费 0\.75/);
  assert.match(item.error_message, new RegExp(requestId));
  assert.match(item.error_message, /上游用时 139 秒/);
  assert.ok(!/查不到|没等到/.test(item.error_message), 'a late log must not be reported as missing');
  assert.ok(logLookups >= 3, `should keep polling, saw ${logLookups} lookups`);
  const meta = JSON.parse(String(item.meta_json || '{}'));
  assert.equal(meta.turnaround_billing.matched, true);
  assert.equal(meta.turnaround_billing.request_id, requestId);
  assert.equal(meta.turnaround_billing.billed_units, 0.75);
});
