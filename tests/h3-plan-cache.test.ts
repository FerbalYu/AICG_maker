import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createH3PlanCache,
  h3PlanCacheKey,
} from '../server/h3-plan-cache.js';

test('h3PlanCacheKey is stable across object key order and differs for any input or scope', () => {
  const base = {
    prompt: '雨夜街头',
    context: { duration: 6, referenceImageUrls: ['a', 'b'] },
    talking: undefined,
  };
  const reordered = {
    context: { referenceImageUrls: ['a', 'b'], duration: 6 },
    prompt: '雨夜街头',
  };
  assert.equal(h3PlanCacheKey('shot_plan', base), h3PlanCacheKey('shot_plan', reordered));
  assert.notEqual(h3PlanCacheKey('shot_plan', base), h3PlanCacheKey('subject_manifest', base));
  assert.notEqual(
    h3PlanCacheKey('shot_plan', base),
    h3PlanCacheKey('shot_plan', { ...base, prompt: '雨夜街头，一个人奔跑' }),
  );
  assert.notEqual(
    h3PlanCacheKey('shot_plan', base),
    h3PlanCacheKey('shot_plan', { ...base, context: { ...base.context, duration: 10 } }),
  );
});

test('cached plans are cloned on store and get so callers cannot mutate cache state', () => {
  const cache = createH3PlanCache();
  const plan = { plan: '00:00.000 【跟拍】一个人走过街头', warning: null as string | null, raw: null as string | null };
  cache.set('shot_plan', 'same-key', plan);
  plan.plan = 'mutated after store';
  const first = cache.get<typeof plan>('shot_plan', 'same-key');
  assert.equal(first?.plan, '00:00.000 【跟拍】一个人走过街头');
  if (first) first.plan = 'mutated after get';
  assert.equal(cache.get<typeof plan>('shot_plan', 'same-key')?.plan, '00:00.000 【跟拍】一个人走过街头');
  assert.equal(cache.stats().hits, 2);
});

test('LRU evicts the least recently used entry and TTL expiry is counted as a miss', () => {
  let clock = 1000;
  const cache = createH3PlanCache({ maxEntries: 2, ttlMs: 100, now: () => clock });
  cache.set('shot_plan', 'a', { n: 1 });
  cache.set('shot_plan', 'b', { n: 2 });
  assert.deepEqual(cache.get<{ n: number }>('shot_plan', 'a'), { n: 1 }); // a becomes newest
  cache.set('shot_plan', 'c', { n: 3 }); // b is evicted
  assert.equal(cache.get('shot_plan', 'b'), undefined);
  assert.deepEqual(cache.get<{ n: number }>('shot_plan', 'a'), { n: 1 });
  assert.deepEqual(cache.get<{ n: number }>('shot_plan', 'c'), { n: 3 });
  let stats = cache.stats();
  assert.equal(stats.evictions, 1);
  assert.equal(stats.entries, 2);
  assert.equal(stats.expired, 0);

  clock += 101;
  assert.equal(cache.get('shot_plan', 'a'), undefined);
  stats = cache.stats();
  assert.equal(stats.expired, 1);
  assert.equal(stats.misses, 2);
});

test('disabled reuse performs no stores or hits', () => {
  const cache = createH3PlanCache({ enabled: false });
  cache.set('shot_plan', 'k', { plan: 'x' });
  assert.equal(cache.get('shot_plan', 'k'), undefined);
  const stats = cache.stats();
  assert.equal(stats.enabled, false);
  assert.equal(stats.stores, 0);
  assert.equal(stats.hits, 0);
  assert.equal(stats.entries, 0);
});

test('clear removes entries but keeps lifetime counters', () => {
  const cache = createH3PlanCache();
  cache.set('subject_manifest', 'k', { manifest: { subjects: [] } });
  assert.ok(cache.get('subject_manifest', 'k'));
  cache.clear();
  assert.equal(cache.stats().entries, 0);
  assert.equal(cache.get('subject_manifest', 'k'), undefined);
  assert.equal(cache.stats().hits, 1);
  assert.equal(cache.stats().misses, 1);
});
