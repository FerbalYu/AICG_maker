/**
 * 三视图失败后的中继对账：日志接口合同、匹配规则、认领去重、以及「该不该去对数」的门槛。
 * 全部零费用：要么打本机 mock，要么用注入的 fetchImpl。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { AppError } from '../server/errors.js';
import {
  fetchTurnaroundBillingLog,
  matchTurnaroundBillingRecord,
  NEW_API_QUOTA_PER_UNIT,
  reconcileTurnaroundBilling,
  requestTurnaroundEngineImage,
  resetTurnaroundBillingClaims,
  resolveTurnaroundEngine,
  turnaroundBillingLookupPlan,
  turnaroundBillingSentence,
  type TurnaroundBillingRecord,
} from '../server/turnaround-engines.js';

const MODEL = 'dola-seedream-5-0-pro-260628';

function seedreamEngine(baseUrl: string) {
  const engine = resolveTurnaroundEngine('seedream-5-pro', {
    TURNAROUND_SEEDREAM_BASE_URL: baseUrl,
    TURNAROUND_SEEDREAM_API_KEY: 'sk-test-seedream',
    TURNAROUND_SEEDREAM_MODEL: MODEL,
  });
  assert.ok(engine);
  return engine;
}

function record(overrides: Partial<TurnaroundBillingRecord> = {}): TurnaroundBillingRecord {
  return {
    requestId: '202610131332293138394378268d9d6t9o6FRXf',
    model: `${MODEL}-2k`,
    quota: 375_000,
    useTimeSeconds: 133,
    // created_at - use_time ≈ 本机发起时刻，这才是「这一次」的样子。
    loggedAt: 1_791_898_137,
    summary: '大小 2268x972, 品质 standard, 生成数量 1',
    ...overrides,
  };
}

test('log fetch sends both the query key and the bearer header, and parses rows', async () => {
  const seen: { url?: string; authorization?: string } = {};
  const server = http.createServer((req, res) => {
    seen.url = req.url;
    seen.authorization = req.headers.authorization;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      data: [
        { request_id: 'r1', model_name: `${MODEL}-2k`, quota: 375000, use_time: 133, created_at: 1791898482, content: 'c1' },
        { request_id: '', model_name: MODEL, quota: 1, created_at: 2, content: 'ignored: no request id' },
        { request_id: 'r3', model_name: MODEL, quota: 1, created_at: 'not-a-number', content: 'ignored: bad time' },
      ],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const rows = await fetchTurnaroundBillingLog(seedreamEngine(baseUrl));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].requestId, 'r1');
    assert.equal(rows[0].quota, 375000);
    assert.equal(rows[0].loggedAt, 1791898482);
    // New API 只给其中一个凭据会 401 "Token not provided"，所以两者都必须带上。
    assert.match(String(seen.url), /^\/api\/log\/token\?key=sk-test-seedream$/);
    assert.equal(seen.authorization, 'Bearer sk-test-seedream');
  } finally {
    server.close();
  }
});

test('log fetch is best-effort: refused, error and non-array answers all return no rows', async () => {
  const cases: Array<{ status: number; body: string }> = [
    { status: 401, body: '{"message":"Token not provided","success":false}' },
    { status: 404, body: '{"error":{"message":"Invalid URL"}}' },
    { status: 200, body: '{"data":{"nope":true}}' },
    { status: 200, body: 'not json at all' },
  ];
  for (const item of cases) {
    const server = http.createServer((_req, res) => {
      res.writeHead(item.status, { 'content-type': 'application/json' });
      res.end(item.body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      assert.deepEqual(await fetchTurnaroundBillingLog(seedreamEngine(baseUrl)), [], `status ${item.status}`);
    } finally {
      server.close();
    }
  }
  // 连不上（端口没人听）也不能抛出去盖掉原始失败。
  assert.deepEqual(await fetchTurnaroundBillingLog(seedreamEngine('http://127.0.0.1:1')), []);
});

test('the GPT engine never asks a relay for image-generation logs', async () => {
  const engine = resolveTurnaroundEngine('gpt-image-2.5-flare', {}, { id: 20, baseUrl: 'https://gpt-relay.example', apiKey: 'sk-gpt' });
  assert.ok(engine);
  let called = 0;
  const rows = await fetchTurnaroundBillingLog(engine, {
    fetchImpl: (async () => {
      called += 1;
      throw new Error('must not be called');
    }) as unknown as typeof fetch,
  });
  assert.deepEqual(rows, []);
  assert.equal(called, 0);
});

test('matching attributes each attempt its own row by the implied upstream start', () => {
  // 本机发起时刻（毫秒）；中继的 created_at - use_time 应该贴着它。
  const startedAt = 1_791_898_000_000;
  const own = record({ requestId: 'this-run', loggedAt: 1_791_898_104, useTimeSeconds: 100 });
  // 下一次尝试的日志（晚 90 秒才开始调上游）：不能算到这一次头上。
  const laterRun = record({ requestId: 'later-run', loggedAt: 1_791_898_190, useTimeSeconds: 100 });
  // 上一次尝试的日志：完成时刻早于本次发起。
  const earlierRun = record({ requestId: 'earlier-run', loggedAt: 1_791_897_900, useTimeSeconds: 100 });
  // 中继把尺寸映射成基础档位名，仍然算同一次请求。
  const tierRow = record({ requestId: 'tier-1k', model: MODEL, loggedAt: 1_791_898_204, useTimeSeconds: 195 });
  const otherModel = record({ requestId: 'other-model', model: 'grok-imagine-image', loggedAt: 1_791_898_104 });
  // `use_time` 缺失的行只能弱匹配，但强候选在场时不会抢走结论。
  const noDuration = record({ requestId: 'no-duration', loggedAt: 1_791_898_150, useTimeSeconds: 0 });

  const rows = [noDuration, tierRow, laterRun, own, earlierRun, otherModel];
  assert.equal(matchTurnaroundBillingRecord(rows, { model: MODEL, startedAt })?.requestId, 'this-run');
  // 自己那条不在时，下一次尝试的日志不会被认领（差 90 秒 > 45 秒容差）。
  assert.equal(matchTurnaroundBillingRecord([laterRun], { model: MODEL, startedAt }), null);
  assert.equal(matchTurnaroundBillingRecord([earlierRun], { model: MODEL, startedAt }), null);
  assert.equal(matchTurnaroundBillingRecord([otherModel], { model: MODEL, startedAt }), null);
  // 档位名不同（-2k / 基础档）都算，别的模型不算。
  assert.equal(matchTurnaroundBillingRecord([{ ...own, model: `${MODEL}-2k` }], { model: MODEL, startedAt })?.requestId, 'this-run');
  assert.equal(matchTurnaroundBillingRecord([{ ...own, model: 'dola-seedream-4-0' }], { model: MODEL, startedAt }), null);
  // 已经认领过的不会再被算第二遍。
  assert.equal(matchTurnaroundBillingRecord([own], { model: MODEL, startedAt, claimed: new Set(['this-run']) }), null);
  // 日志不完整（use_time 为 0）时，仍能给出结论——但要落在本轮等待窗口内。
  assert.equal(matchTurnaroundBillingRecord([noDuration], { model: MODEL, startedAt })?.requestId, 'no-duration');
  assert.equal(matchTurnaroundBillingRecord([{ ...noDuration, loggedAt: 1_791_898_900 }], { model: MODEL, startedAt }), null);
  assert.equal(matchTurnaroundBillingRecord([{ ...noDuration, loggedAt: 1_791_897_990 }], { model: MODEL, startedAt }), null);
});

test('reconcile polls until the log appears, then claims the row exactly once', async () => {
  resetTurnaroundBillingClaims();
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    const payload = calls < 3 ? { data: [] } : { data: [{ request_id: 'row-1', model_name: `${MODEL}-2k`, quota: 375000, use_time: 133, created_at: 1_791_898_137, content: '大小 2268x972' }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const engine = seedreamEngine('https://relay.example');
  const verdict = await reconcileTurnaroundBilling(engine, {
    model: MODEL,
    startedAt: 1_791_898_000_000,
    fetchImpl,
    sleep: async () => {},
  });
  assert.equal(calls, 3);
  assert.deepEqual(
    { matched: verdict.matched, request_id: verdict.request_id, billed_units: verdict.billed_units, use_time_seconds: verdict.use_time_seconds },
    { matched: true, request_id: 'row-1', billed_units: 0.75, use_time_seconds: 133 },
  );
  assert.equal(verdict.quota, NEW_API_QUOTA_PER_UNIT * 0.75);

  // 同一条日志不会被算到第二次失败头上。
  const again = await reconcileTurnaroundBilling(engine, { model: MODEL, startedAt: 1_791_898_000_000, fetchImpl, sleep: async () => {}, attempts: 1 });
  assert.equal(again.matched, false);

  // 试满也没有就是「没有计费记录」。
  const empty = await reconcileTurnaroundBilling(engine, {
    model: MODEL,
    startedAt: 1_791_898_000_000,
    attempts: 2,
    intervalMs: 0,
    fetchImpl: (async () => new Response('{"data":[]}', { status: 200 })) as unknown as typeof fetch,
    sleep: async () => {},
  });
  assert.deepEqual(empty, { matched: false });
  resetTurnaroundBillingClaims();
});

test('gateway give-ups poll for a late log, but only if the request had time to be billed', () => {
  const network = new AppError({ code: 'XAI_NETWORK_ERROR', message: 'ECONNRESET', status: 502, retryable: true });
  // 524/504 走 grok.ts 的 XAI_UNAVAILABLE（status 已映射成 502），真实状态码在 details 里。
  const gateway = new AppError({
    code: 'XAI_UNAVAILABLE',
    message: '上游服务暂时不可用（524），请稍后重试',
    status: 502,
    retryable: true,
    details: { upstream_status: 524 },
  });
  const timeout = new AppError({
    code: 'XAI_UNAVAILABLE',
    message: '上游服务暂时不可用（504），请稍后重试',
    status: 502,
    retryable: true,
    details: { upstream_status: 504 },
  });
  // 网关在 100–130 秒上放弃等待时上游还在跑，中继的计费记录会晚十几秒才出现（实测 +5 秒与 +15 秒）。
  for (const error of [network, gateway, timeout]) {
    const plan = turnaroundBillingLookupPlan(error, 126_000);
    assert.ok(plan && plan.attempts > 1, `${error.message} should wait for a late log`);
    assert.ok((plan?.deadlineMs ?? 0) >= 20_000, 'the wait must cover a late log');
  }
  // 524/504 本身就是「网关等了很久」，不需要时间门槛（#496 就是这个形态，钱扣了、图没回）。
  assert.ok((turnaroundBillingLookupPlan(gateway, 0)?.attempts ?? 0) > 1);
  assert.ok((turnaroundBillingLookupPlan(timeout, 0)?.attempts ?? 0) > 1);
  // 但几秒内就失败的请求不可能已经计费（DNS、拒绝连接、立刻 502）：只查一次，不干等 30 秒。
  assert.equal(turnaroundBillingLookupPlan(network, 300)?.attempts, 1);
  const badGateway = new AppError({ code: 'XAI_UNAVAILABLE', message: '上游服务暂时不可用（502）', status: 502, retryable: true, details: { upstream_status: 502 } });
  assert.equal(turnaroundBillingLookupPlan(badGateway, 300)?.attempts, 1);
  assert.ok((turnaroundBillingLookupPlan(badGateway, 60_000)?.attempts ?? 0) > 1);
  // 其他 5xx 查一次，好把「扣没扣费」写清楚。
  const internal = new AppError({ code: 'XAI_UNAVAILABLE', message: '上游服务暂时不可用（500）', status: 502, retryable: true, details: { upstream_status: 500 } });
  assert.equal(turnaroundBillingLookupPlan(internal, 200_000)?.attempts, 1);
  // 拒稿（400/403 等）不会产生计费记录，不去打搅中继。
  const rejected = new AppError({ code: 'XAI_REQUEST_FAILED', message: '上游请求失败（400）', status: 502, retryable: false });
  assert.equal(turnaroundBillingLookupPlan(rejected, 200_000), null);
});

test('a log that lands after our failure is still attributed to this attempt', async () => {
  // 2026-10-13 #496 的真实序列：我们 22:49:25 记失败（524，用时 126 秒），中继 22:49:40 才落库
  // （用时 139 秒、quota 375000）。只查一次就会写下「查不到」，而钱其实扣了。
  resetTurnaroundBillingClaims();
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    const payload = calls <= 3
      ? { data: [] }
      : { data: [{ request_id: 'late-row', model_name: `${MODEL}-2k`, quota: 375_000, use_time: 139, created_at: 1_791_898_300, content: '大小 2268x972' }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const engine = seedreamEngine('https://relay.example');
  const verdict = await reconcileTurnaroundBilling(engine, {
    model: MODEL,
    startedAt: 1_791_898_155_000,
    fetchImpl,
    sleep: async () => {},
  });
  assert.equal(calls, 4);
  assert.equal(verdict.matched, true);
  assert.equal(verdict.request_id, 'late-row');
  assert.equal(verdict.use_time_seconds, 139);
  resetTurnaroundBillingClaims();
});

test('the billing sentence states plainly whether this attempt was charged', () => {
  assert.equal(turnaroundBillingSentence(null), '');
  assert.match(turnaroundBillingSentence({ matched: false }), /查不到这一次的计费记录/);
  const sentence = turnaroundBillingSentence({ matched: true, request_id: 'abc', billed_units: 0.75, use_time_seconds: 133 });
  assert.match(sentence, /已在上游出图并计费 0\.75/);
  assert.match(sentence, /request id abc/);
  assert.match(sentence, /上游用时 133 秒/);
  assert.match(sentence, /图片没有送达本机，重跑会再扣一次/);
});

/** 2026-10-13 的真实失败：本机 ECONNRESET，中继那边其实已经出图并扣费。 */
test('a severed connection is reconciled against the relay log and reported honestly', async () => {
  resetTurnaroundBillingClaims();
  const seen: { body?: string; authorization?: string; contentType?: string } = {};
  // 测试把那次 130 秒的上游等待压缩掉了：日志行的时间戳写在「真实世界里这次请求已经等了
  // 130 秒」的时刻，这样 created_at - use_time 才贴着本机的发起时刻，和线上对数一致。
  const nowSeconds = Math.floor(Date.now() / 1000);
  const logRow = {
    request_id: 'relay-row-1',
    model_name: `${MODEL}-2k`,
    quota: 375_000,
    use_time: 133,
    created_at: nowSeconds + 129,
    content: '大小 2268x972, 品质 standard, 生成数量 1',
  };
  const server = http.createServer((req, res) => {
    if (String(req.url).startsWith('/api/log/token')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [logRow] }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      seen.body = Buffer.concat(chunks).toString('utf8');
      seen.authorization = req.headers.authorization;
      seen.contentType = req.headers['content-type'];
      // 上游已经收到请求，但回程被切断——正是花了钱又拿不到图的那种失败。
      req.socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    await assert.rejects(
      () => requestTurnaroundEngineImage(seedreamEngine(baseUrl), { prompt: '三视图', imageUrl: 'data:image/png;base64,AAAA' }),
      (error: AppError) => {
        assert.equal(error.code, 'TURNAROUND_ENGINE_UPSTREAM_FAILED');
        assert.equal(error.status, 502);
        assert.match(error.message, /无法连接上游服务/);
        assert.match(error.message, /已在上游出图并计费 0\.75/);
        assert.match(error.message, /relay-row-1/);
        assert.equal((error.details?.turnaround_billing as { matched?: boolean })?.matched, true);
        return true;
      },
    );
    // 换传输层（undici Agent）之后请求体一个字都不能变。
    assert.equal(seen.authorization, 'Bearer sk-test-seedream');
    assert.equal(seen.contentType, 'application/json');
    assert.deepEqual(JSON.parse(String(seen.body)), {
      model: MODEL,
      prompt: '三视图',
      size: '2268x972',
      n: 1,
      image: ['data:image/png;base64,AAAA'],
      watermark: false,
    });
  } finally {
    server.closeAllConnections();
    server.close();
    resetTurnaroundBillingClaims();
  }
});

test('a hung upstream is cut by our own timeout, and that is reconciled too', async () => {
  resetTurnaroundBillingClaims();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const logRow = {
    request_id: 'relay-row-2',
    model_name: MODEL,
    quota: 375_000,
    use_time: 133,
    created_at: nowSeconds + 129,
    content: '大小 2268x972, 品质 standard, 生成数量 1',
  };
  const server = http.createServer((req, res) => {
    if (String(req.url).startsWith('/api/log/token')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [logRow] }));
      return;
    }
    // 生成请求：永远不回，用来验证「本机自己掐断」也会去对数。
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const engine = { ...seedreamEngine(baseUrl), timeoutMs: 1500 };
  const startedAt = Date.now();
  try {
    await assert.rejects(
      () => requestTurnaroundEngineImage(engine, { prompt: '三视图', imageUrl: 'data:image/png;base64,AAAA' }),
      (error: AppError) => {
        assert.match(error.message, /请求超时或已取消/);
        assert.match(error.message, /已在上游出图并计费 0\.75/);
        return true;
      },
    );
    // 1.5 秒的超时确实生效了（而不是拖满默认的 10 分钟）。
    assert.ok(Date.now() - startedAt < 20_000, 'timeout should cut the wait');
  } finally {
    server.closeAllConnections();
    server.close();
    resetTurnaroundBillingClaims();
  }
});
