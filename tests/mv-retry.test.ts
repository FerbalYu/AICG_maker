import test from 'node:test';
import assert from 'node:assert/strict';
import sqlite3 from 'sqlite3';
import { claimMvRegeneration } from '../server/mv-retry.js';

async function fixture(attempt = 1) {
  const db = new sqlite3.Database(':memory:');
  const run = (sql: string, params: unknown[] = []) => new Promise<{ changes: number }>((resolve, reject) => {
    db.run(sql, params, function (error) { error ? reject(error) : resolve({ changes: this.changes }); });
  });
  await run('CREATE TABLE mv_segments (job_id INTEGER, segment_id TEXT, generation_id INTEGER, attempt INTEGER, asr_check_json TEXT)');
  const checkJson = JSON.stringify({ verdict: 'fail', generation_id: 10, attempt, reasons: ['开口提前'] });
  await run('INSERT INTO mv_segments VALUES (?, ?, ?, ?, ?)', [1, 'S01', 10, attempt, checkJson]);
  return { db, run, input: { jobId: 1, segmentId: 'S01', generationId: 10, attempt,
    maxAttempts: 3, checkJson, run } };
}

test('并发验收只领取一次重生成，并保留失败结论', async () => {
  const { db, input } = await fixture();
  try {
    const results = await Promise.all([claimMvRegeneration(input), claimMvRegeneration(input)]);
    assert.equal(results.filter(Boolean).length, 1);
    const row = await new Promise<{ asr_check_json: string }>((resolve, reject) => {
      db.get('SELECT asr_check_json FROM mv_segments', (error, value) => error ? reject(error) : resolve(value as never));
    });
    const check = JSON.parse(row.asr_check_json);
    assert.equal(check.verdict, 'fail');
    assert.equal(check.generation_id, 10);
    assert.equal(check.regeneration_requested, true);
    assert.deepEqual(check.reasons, ['开口提前']);
    // 提交失败或进程重启后，旧快照也不能再次领取。
    assert.equal(await claimMvRegeneration(input), false);
  } finally { db.close(); }
});

test('第三次失败即停止，配置更大的上限也不越过硬上限', async () => {
  const { db, input } = await fixture(3);
  try {
    assert.equal(await claimMvRegeneration(input), false);
    assert.equal(await claimMvRegeneration({ ...input, maxAttempts: 100 }), false);
  } finally { db.close(); }
});

test('零次的历史任务按第一次处理，最多再生成两次', async () => {
  const { db, input } = await fixture(0);
  try { assert.equal(await claimMvRegeneration(input), true); } finally { db.close(); }
});

test('新任务替换旧任务后，旧验收不能发起重生成', async () => {
  const { db, input, run } = await fixture();
  try {
    await run('UPDATE mv_segments SET generation_id = 11');
    assert.equal(await claimMvRegeneration(input), false);
    assert.equal(await claimMvRegeneration({ ...input, generationId: 11 }), false);
  } finally { db.close(); }
});

test('验收通过以及已经申请重生成的任务不提交', async () => {
  const { db, input } = await fixture();
  try {
    assert.equal(await claimMvRegeneration({ ...input, checkJson: JSON.stringify({ verdict: 'pass', generation_id: 10 }) }), false);
    assert.equal(await claimMvRegeneration({ ...input, checkJson: JSON.stringify({ verdict: 'fail', generation_id: 10, regeneration_requested: true }) }), false);
  } finally { db.close(); }
});
