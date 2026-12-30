import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recordOptimizeChatCall,
  recordOptimizePlanCache,
  withOptimizeMetrics,
  withOptimizeStage,
} from '../server/optimize-metrics.js';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('withOptimizeMetrics measures the total, stages and every chat call', async () => {
  const { result, metrics } = await withOptimizeMetrics(async () => {
    await withOptimizeStage('subject_manifest', async () => {
      const started = Date.now();
      await delay(15);
      recordOptimizeChatCall('H3 素材清单', Date.now() - started, true);
      recordOptimizePlanCache('subject_manifest', true);
    });
    await withOptimizeStage('writer', async () => {
      const started = Date.now();
      await delay(5);
      recordOptimizeChatCall('H3 模仿', Date.now() - started, true);
      recordOptimizeChatCall('H3 格式修复', Date.now() - started, false);
    });
    return 'optimized';
  });
  assert.equal(result, 'optimized');
  assert.ok(metrics.duration_ms >= 15);
  assert.deepEqual(metrics.stages.map((stage) => stage.name), ['subject_manifest', 'writer']);
  assert.ok((metrics.stages[0]?.duration_ms ?? 0) >= 12);
  assert.equal(metrics.chat_calls.length, 3);
  assert.deepEqual(metrics.chat_calls.map((call) => call.ok), [true, true, false]);
  assert.ok(metrics.chat_calls.every((call) => call.duration_ms >= 0));
  assert.deepEqual(metrics.plan_cache, [{ name: 'subject_manifest', hit: true }]);
});

test('stage metrics record the duration even when the stage throws', async () => {
  const { metrics } = await withOptimizeMetrics(async () => {
    await assert.rejects(
      withOptimizeStage('language_guard', async () => {
        await delay(3);
        throw new Error('guard failed');
      }),
      /guard failed/,
    );
    await withOptimizeStage('ok', async () => {});
  });
  assert.deepEqual(metrics.stages.map((stage) => stage.name), ['language_guard', 'ok']);
  assert.ok((metrics.stages[0]?.duration_ms ?? 0) >= 2);
});

test('metrics helpers are no-ops outside an optimization context', async () => {
  recordOptimizeChatCall('outside', 1, true);
  recordOptimizePlanCache('shot_plan', false);
  assert.equal(await withOptimizeStage('outside', async () => 7), 7);
});
