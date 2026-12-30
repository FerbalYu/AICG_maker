import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TURNAROUND_ENGINE, GPT_TURNAROUND_ENGINE, VIDEO_TURNAROUND_ENGINE, isTurnaroundEngineId, normalizeTurnaroundEngineId } from '../shared/turnaround-engines.js';
import { listTurnaroundEngineOptions, normalizeSeedreamSize, normalizeTurnaroundAttempts, normalizeTurnaroundTimeout, resolveTurnaroundEngine, turnaroundEngineRuntimes, TURNAROUND_GPT_PROVIDER_NAME } from '../server/turnaround-engines.js';

const gptProvider = { id: 20, baseUrl: 'https://gpt-relay.example', apiKey: 'sk-test-gpt' };
const seedreamEnv = {
  TURNAROUND_SEEDREAM_BASE_URL: 'https://seedream-relay.example',
  TURNAROUND_SEEDREAM_API_KEY: 'sk-test-seedream',
  TURNAROUND_SEEDREAM_MODEL: 'dola-seedream-5-0-pro-260628',
};

test('turnaround defaults to video while keeping four fixed image engines', () => {
  const options = listTurnaroundEngineOptions(seedreamEnv, gptProvider);
  assert.equal(DEFAULT_TURNAROUND_ENGINE, VIDEO_TURNAROUND_ENGINE);
  assert.deepEqual(options.map(option => option.id), ['gpt-image-2.5-flare', 'seedream-5-pro', 'gemini-3-pro-image', 'gemini-3.1-flash-image']);
  assert.equal(options[0].label, TURNAROUND_GPT_PROVIDER_NAME);
  assert.equal(options[0].driver, 'openai-image');
  assert.equal(options[0].model, 'gpt-image-2.5-flare');
  assert.equal(options[0].cost, '¥0.18/张');
  assert.equal(options[0].available, true);
  assert.equal(options[1].model, 'dola-seedream-5-0-pro-260628');
  // 2026-10-13 的中继令牌日志实测：2268x972 走 2K 档，每次 0.75（quota 375000），
  // 早先写的「约 ¥0.4–0.5/次」是更小的 1K 档价格。
  assert.match(options[1].cost, /0\.75/);
  assert.ok(!/0\.4–0\.5/.test(options[1].cost));
  assert.equal(options[1].available, true);
  assert.match(options[1].detail, /输出 2268x972/);
  assert.ok(!JSON.stringify(options).includes('sk-test'));
  assert.ok(options.every(option => !option.label.includes('当前图片绑定')));
});

test('missing GPT account and Seedream credentials have independent unavailable reasons', () => {
  const options = listTurnaroundEngineOptions({}, gptProvider);
  assert.equal(options[0].available, true);
  assert.equal(options[1].available, false);
  assert.match(String(options[1].unavailable_reason), /TURNAROUND_SEEDREAM_BASE_URL/);
  const half = listTurnaroundEngineOptions({ TURNAROUND_SEEDREAM_BASE_URL: 'https://relay.example' }, gptProvider);
  assert.match(String(half[1].unavailable_reason), /TURNAROUND_SEEDREAM_API_KEY/);
  const missingGpt = listTurnaroundEngineOptions(seedreamEnv);
  assert.equal(missingGpt[0].available, false);
  assert.match(String(missingGpt[0].unavailable_reason), /gpt-image-2【6分\/张】/);
  assert.equal(missingGpt[1].available, true);
});

test('both engine ids resolve to their own endpoint, model and credential', () => {
  const gpt = resolveTurnaroundEngine(GPT_TURNAROUND_ENGINE.toUpperCase(), seedreamEnv, gptProvider);
  assert.equal(gpt?.model, 'gpt-image-2.5-flare');
  assert.equal(gpt?.baseUrl, gptProvider.baseUrl);
  assert.equal(gpt?.apiKey, gptProvider.apiKey);
  assert.equal(gpt?.providerId, gptProvider.id);
  const seedream = resolveTurnaroundEngine('seedream-5-pro', seedreamEnv, gptProvider);
  assert.equal(seedream?.baseUrl, seedreamEnv.TURNAROUND_SEEDREAM_BASE_URL);
  assert.equal(seedream?.apiKey, seedreamEnv.TURNAROUND_SEEDREAM_API_KEY);
  assert.equal(seedream?.size, '2268x972');
  assert.equal(resolveTurnaroundEngine('binding', seedreamEnv, gptProvider), null);
  assert.equal(resolveTurnaroundEngine('', seedreamEnv, gptProvider), null);
  assert.equal(resolveTurnaroundEngine('not-configured', seedreamEnv, gptProvider), null);
});

test('legacy custom configuration cannot add arbitrary turnaround choices', () => {
  const env = { ...seedreamEnv, TURNAROUND_ENGINES: JSON.stringify([{ id: 'my-relay', baseUrl: 'https://relay.example', apiKey: 'sk-x', model: 'm' }]) };
  assert.deepEqual(listTurnaroundEngineOptions(env, gptProvider).map(option => option.id), ['gpt-image-2.5-flare', 'seedream-5-pro', 'gemini-3-pro-image', 'gemini-3.1-flash-image']);
  assert.equal(resolveTurnaroundEngine('my-relay', env, gptProvider), null);
});

test('Gemini engines share isolated credentials and fixed 21:9 2K settings', () => {
  const env = { ...seedreamEnv, TURNAROUND_GEMINI_BASE_URL: 'https://gemini-relay.example/', TURNAROUND_GEMINI_API_KEY: 'sk-gemini-only' };
  const options = listTurnaroundEngineOptions(env, gptProvider);
  for (const model of ['gemini-3-pro-image', 'gemini-3.1-flash-image']) {
    const engine = resolveTurnaroundEngine(model, env, gptProvider)!;
    assert.equal(engine.driver, 'gemini');
    assert.equal(engine.model, model);
    assert.equal(engine.baseUrl, 'https://gemini-relay.example');
    assert.equal(engine.apiKey, 'sk-gemini-only');
    assert.equal(engine.size, '21:9');
    assert.equal(engine.attempts, 1);
    assert.equal(options.find(option => option.id === model)?.available, true);
    assert.match(options.find(option => option.id === model)!.detail, /21:9 \/ 2K/);
  }
  assert.ok(!JSON.stringify(options).includes('sk-gemini-only'));
  const missing = listTurnaroundEngineOptions({}, gptProvider)[2];
  assert.equal(missing.available, false);
  assert.match(missing.unavailable_reason!, /TURNAROUND_GEMINI_BASE_URL/);
  assert.match(listTurnaroundEngineOptions({ TURNAROUND_GEMINI_BASE_URL: 'https://relay.example' })[2].unavailable_reason!, /TURNAROUND_GEMINI_API_KEY/);
});

test('seedream sizes are validated against the verified envelope', () => {
  assert.equal(normalizeSeedreamSize('2048x2048'), '2048x2048');
  assert.equal(normalizeSeedreamSize(' 1565X671 '), '1565x671');
  assert.equal(normalizeSeedreamSize('4096x1024'), '4096x1024');
  assert.equal(normalizeSeedreamSize('3130x1342'), '3130x1342');
  assert.equal(normalizeSeedreamSize('3840x2160'), '3840x2160');
  for (const value of ['4096x4096', '3840x2161', '128x128', '2048', '2048x2048x2', undefined]) {
    assert.equal(normalizeSeedreamSize(value), null);
  }
  const options = listTurnaroundEngineOptions({ ...seedreamEnv, TURNAROUND_SEEDREAM_SIZE: '99999x99999' }, gptProvider);
  assert.equal(options[1].available, true);
});

test('retry attempts default to a single paid call and are clamped', () => {
  for (const value of [undefined, '', 'abc', 0, '-3']) assert.equal(normalizeTurnaroundAttempts(value), 1);
  assert.equal(normalizeTurnaroundAttempts('2'), 2);
  assert.equal(normalizeTurnaroundAttempts(9), 3);
  const runtimes = turnaroundEngineRuntimes({ ...seedreamEnv, TURNAROUND_SEEDREAM_ATTEMPTS: '2' }, gptProvider);
  assert.equal(runtimes[0].attempts, 1);
  assert.equal(runtimes[1].attempts, 2);
});

test('the Seedream engine waits ten minutes by default and the wait is configurable', () => {
  const runtimes = turnaroundEngineRuntimes(seedreamEnv, gptProvider);
  // 这个模型正常就要 100–140 秒，慢的时候更久：默认给足等待时间。
  assert.equal(runtimes[1].timeoutMs, 600_000);
  // GPT 走 multipart 编辑，历史行为正常，不额外设限（0 = 沿用运行时默认）。
  assert.equal(runtimes[0].timeoutMs, 0);

  assert.equal(normalizeTurnaroundTimeout('900000'), 900_000);
  // 非正数与写错的值退回默认，避免把等待时间调成 0 秒。
  for (const value of [undefined, '', 'abc', 0, '-5']) assert.equal(normalizeTurnaroundTimeout(value), 600_000);
  // 下限 10 秒、上限 60 分钟。
  assert.equal(normalizeTurnaroundTimeout('500'), 10_000);
  assert.equal(normalizeTurnaroundTimeout(99_999_999), 3_600_000);

  const overridden = turnaroundEngineRuntimes({ ...seedreamEnv, TURNAROUND_SEEDREAM_TIMEOUT_MS: '120000' }, gptProvider);
  assert.equal(overridden[1].timeoutMs, 120_000);
});

test('engine ids are constrained before use in generation meta and the UI', () => {
  assert.equal(normalizeTurnaroundEngineId('  Seedream-5-Pro '), 'seedream-5-pro');
  assert.equal(isTurnaroundEngineId('seedream-5-pro'), true);
  assert.equal(isTurnaroundEngineId('gpt-image-2.5-flare'), true);
  for (const value of ['', '-leading', 'has space', '中文引擎', 'x'.repeat(65)]) {
    assert.equal(isTurnaroundEngineId(value), false);
  }
});
