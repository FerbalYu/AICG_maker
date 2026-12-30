import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createVideoBackgroundSync,
  videoBackgroundSyncTaskKey,
  type VideoBackgroundSyncTask,
} from '../server/video-background-sync.js';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function task(index: number): VideoBackgroundSyncTask {
  return { generationId: index, assetId: index * 10, requestId: `req-${index}` };
}

test('video background sync polls every pending asset with bounded concurrency', async () => {
  const tasks = [1, 2, 3, 4, 5, 6].map(task);
  let active = 0;
  let maxActive = 0;
  const synced: string[] = [];
  const scheduler = createVideoBackgroundSync({
    listPending: async () => tasks,
    sync: async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(10);
      active -= 1;
      synced.push(item.requestId);
    },
    intervalMs: 20,
    concurrency: 2,
    log: () => {},
  });
  await scheduler.runTick();
  assert.equal(synced.length, tasks.length);
  assert.equal(maxActive, 2);
  assert.deepEqual([...synced].sort(), tasks.map((item) => item.requestId).sort());
});

test('video background sync skips empty request ids and does not overlap ticks', async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const scheduler = createVideoBackgroundSync({
    listPending: async () => [{ ...task(1), requestId: '' }, task(2)],
    sync: async () => {
      calls += 1;
      await gate;
    },
    intervalMs: 20,
    log: () => {},
  });
  const first = scheduler.runTick();
  await delay(5);
  await scheduler.runTick(); // re-entry while the first tick is still running
  assert.equal(calls, 1);
  release?.();
  await first;
});

test('video background sync backs off after a failure and clears the failure after success', async () => {
  let clock = 1_000;
  let attempts = 0;
  const gates: number[] = [];
  const scheduler = createVideoBackgroundSync({
    listPending: async () => [task(1)],
    sync: async () => {
      attempts += 1;
      if (attempts <= 2) throw new Error('upstream temporarily unavailable');
    },
    intervalMs: 100,
    now: () => clock,
    log: () => {},
  });
  await scheduler.runTick();
  assert.equal(attempts, 1);
  assert.equal(scheduler.pendingFailures()[0]?.count, 1);
  gates.push(clock + 100); // first retry is due after intervalMs × 2^0

  await scheduler.runTick(); // still in the backoff window → no immediate retry
  assert.equal(attempts, 1);

  clock = gates[0];
  await scheduler.runTick();
  assert.equal(attempts, 2);
  assert.equal(scheduler.pendingFailures()[0]?.count, 2);

  clock += 200; // second failure backs off intervalMs × 2^1
  await scheduler.runTick();
  assert.equal(attempts, 3);
  assert.deepEqual(scheduler.pendingFailures(), []);
});

test('videoBackgroundSyncTaskKey identifies a task by generation and upstream request', () => {
  assert.equal(videoBackgroundSyncTaskKey(task(3)), '3:req-3');
  // Same request on a different asset must hash to the same key.
  assert.equal(
    videoBackgroundSyncTaskKey({ ...task(3), assetId: 999 }),
    videoBackgroundSyncTaskKey(task(3)),
  );
});
