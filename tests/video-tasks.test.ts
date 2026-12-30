import assert from 'node:assert/strict';
import test from 'node:test';
import sqlite3 from 'sqlite3';
import { listVideoTasks } from '../server/video-tasks.js';
import { videoTaskFailureStageLabel, videoTaskStageLabel } from '../shared/video-tasks.js';

/**
 * 任务进度页「普通视频」的分拣规则全在这条 SQL 里：三视图、长视频分镜、人物库条目、
 * 已归档记录都不该出现在这一栏。用真实 SQLite 建一份最小库来验证投影，不 mock SQL。
 */
async function createDb() {
  const db = new sqlite3.Database(':memory:');
  const run = (sql: string, params: unknown[] = []) =>
    new Promise<void>((resolve, reject) => db.run(sql, params, (error) => (error ? reject(error) : resolve())));
  const all = <T>(sql: string, params: unknown[] = []) =>
    new Promise<T[]>((resolve, reject) => db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows as T[]))));
  await run(`CREATE TABLE generations (
    id INTEGER PRIMARY KEY, type TEXT, mode TEXT, prompt TEXT, status TEXT, error_message TEXT, error_code TEXT,
    error_retryable INTEGER, meta_json TEXT, created_at TEXT, updated_at TEXT, phase TEXT,
    aspect_ratio TEXT, resolution TEXT, duration INTEGER, archived_at TEXT)`);
  await run(`CREATE TABLE media_assets (
    id INTEGER PRIMARY KEY, generation_id INTEGER, kind TEXT, status TEXT, phase TEXT, local_path TEXT,
    remote_url TEXT, request_id TEXT, input_json TEXT, sort_order INTEGER,
    created_at TEXT, error_message TEXT, error_code TEXT)`);
  await run('CREATE INDEX idx_assets_generation ON media_assets(generation_id)');
  return {
    db,
    run,
    all: (sql: string, params?: unknown[]) => all<Record<string, unknown>>(sql, params),
    close: () => new Promise<void>((resolve) => db.close(() => resolve())),
  };
}

const iso = (offsetMs: number) => new Date(Date.now() - offsetMs).toISOString().replace('T', ' ').slice(0, 19);

test('普通视频任务只收视频生成/编辑，三视图、长视频、人物库、归档都不进这一栏', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(
    `INSERT INTO generations (id,type,mode,prompt,status,meta_json,created_at,updated_at,archived_at) VALUES
      (101,'video','generate','地铁里挤进车厢','failed','{"content_prompt":"地铁里挤进车厢"}','2026-10-18 15:29:59','2026-10-18 15:36:45',NULL),
      (102,'video','generate','人物三视图','failed','{"character_turnaround_engine":"h3-video-turnaround","character_profile_id":"p1"}','2026-10-18 10:00:00','2026-10-18 10:10:00',NULL),
      (103,'video','generate','长视频分镜 1','processing','{"long_video_job_id":"job-1"}','2026-10-18 09:00:00','2026-10-18 09:10:00',NULL),
      (104,'video','generate','人物库里被隐藏的条目','completed','{"character_profile_id":"p2"}','2026-10-18 08:00:00','2026-10-18 08:10:00',NULL),
      (105,'video','generate','已归档的旧记录','failed','{"content_prompt":"归档"}','2026-10-01 08:00:00','2026-10-01 08:10:00','2026-10-02 00:00:00'),
      (106,'image','generate','一张图','failed','{"content_prompt":"一张图"}','2026-10-18 07:00:00','2026-10-18 07:10:00',NULL),
      (107,'video','edit','把这段视频改成夜景','completed','{"content_prompt":"把这段视频改成夜景"}','2026-10-18 06:00:00','2026-10-18 06:10:00',NULL)`,
  );
  const list = await listVideoTasks({ all: db.all, isActive: () => false });
  assert.deepEqual(list.items.map(item => item.id).sort(), [101, 107]);
  assert.equal(list.summary.total, 2);
  assert.equal(list.summary.failed, 1);
  assert.equal(list.summary.completed, 1);
  assert.equal(list.items.find(item => item.id === 107)?.mode, 'edit');
});

test('失败任务带上原因、错误码与「能不能只问一次上游」', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(
    `INSERT INTO generations (id,type,mode,prompt,status,error_message,error_code,error_retryable,meta_json,created_at,updated_at,duration,resolution,aspect_ratio)
      VALUES (201,'video','generate','测试用的普通视频提示词','failed','Chat H3 模仿未通过：优化结果丢失参考标签：<Audio 1>','ASSET_PROCESSING_FAILED',1,
      '{"upstream_request":{"provider_name":"AutoDL.Art","model":"minimax_h3_zm_u24","base_url":"https://autodl.art"}}','2026-10-18 15:29:59','2026-10-18 15:36:45',15,'768p','9:16')`,
  );
  await db.run(`INSERT INTO media_assets (id,generation_id,kind,status,phase,local_path,remote_url,request_id,input_json,sort_order) VALUES
    (301,201,'video','failed','failed',NULL,NULL,'req-201',NULL,0),
    (302,201,'video','ready','done','videos/v-201.mp4','https://upstream/v.mp4','req-200',NULL,1)`);
  const list = await listVideoTasks({ all: db.all, isActive: () => false });
  const task = list.items[0];
  assert.equal(task.status, 'failed');
  assert.match(String(task.error), /<Audio 1>/);
  assert.equal(task.errorCode, 'ASSET_PROCESSING_FAILED');
  assert.equal(task.errorRetryable, true);
  assert.equal(task.canRecheck, true, '失败素材还带着任务号就能只问一次上游');
  assert.equal(task.canRetry, false, '上游任务号还在时不许原样重提，先复查避免重复计费');
  assert.equal(task.duration, 15);
  assert.equal(task.resolution, '768p');
  assert.equal(task.aspectRatio, '9:16');
  assert.deepEqual(task.upstream, { provider: 'AutoDL.Art', model: 'minimax_h3_zm_u24', baseUrl: 'https://autodl.art' });
  assert.equal(task.videoCount, 1);
  assert.equal(task.failedCount, 1);
  assert.equal(task.assets.find(asset => asset.id === 302)?.url, '/media/videos/v-201.mp4');
  assert.equal(task.assets.find(asset => asset.id === 301)?.url, null, '失败素材不给地址');
  assert.equal(task.failureStage, 'upstream', '这一次拿到了任务号，失败发生在上游执行阶段');
  assert.equal(task.attemptCount, 2);
  assert.deepEqual(task.attempts.map(attempt => attempt.status), ['failed', 'ready']);
  assert.equal(task.repeatFailureCount, 0, '末尾是成功的那次，不算连续失败');
});

test('尝试历史说清每一次死在哪一步，连续同一原因会被识别出来', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(`INSERT INTO generations (id,type,mode,prompt,status,error_message,error_code,meta_json,created_at,updated_at) VALUES
    (211,'video','generate','一段街头追逐','failed','Chat H3 模仿未通过：优化结果改写了 [Shot 2] 的时间点','CHAT_H3_STYLE_OPTIMIZE_FAILED','{}','2026-10-18 20:00:00','2026-10-18 20:12:00')`);
  await db.run(`INSERT INTO media_assets (id,generation_id,kind,status,phase,local_path,request_id,sort_order,created_at,error_message) VALUES
    (411,211,'video','ready','done','videos/v-211.mp4','req-211',0,'2026-10-18 20:00:30',NULL),
    (412,211,'video','failed','failed',NULL,NULL,1,'2026-10-18 20:05:00','Chat H3 模仿未通过：优化结果改写了 [Shot 2] 的时间点'),
    (413,211,'video','failed','failed',NULL,NULL,2,'2026-10-18 20:12:00','Chat H3 模仿未通过：优化结果改写了 [Shot 2] 的时间点')`);
  const task = (await listVideoTasks({ all: db.all, isActive: () => false })).items[0];
  assert.equal(task.attemptCount, 3);
  assert.equal(task.attempts.length, 3);
  assert.deepEqual(task.attempts.map(attempt => attempt.id), [411, 412, 413]);
  assert.equal(task.attempts[0].requestId, 'req-211');
  assert.equal(task.attempts[0].error, null, '成功的那次没有失败原因');
  assert.equal(task.attempts[0].createdAt, '2026-10-18 20:00:30');
  assert.equal(task.attempts[0].canRetry, false);
  assert.equal(task.attempts[1].canRetry, true, '旧的失败版本也能独立重试');
  assert.equal(task.attempts[2].canRetry, true);
  assert.equal(task.attempts[2].stage, 'before_submit', '没有任务号就说明上游没受理');
  assert.match(String(task.attempts[2].error), /\[Shot 2\]/);
  assert.equal(task.failureStage, 'before_submit');
  assert.equal(task.repeatFailureCount, 2, '末尾两次失败原因完全一致');
  assert.equal(task.canRetry, true);
  assert.match(task.retryReason, /连续 2 次死在同一个原因上/);
  assert.match(task.retryReason, /改提示词/);
});

test('超过六个版本仍完整返回，重试资格按版本判定', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(`INSERT INTO generations (id,type,mode,prompt,status,error_code,meta_json,created_at,updated_at) VALUES
    (213,'video','generate','多版本任务','completed',NULL,'{}','2026-10-18 20:00:00','2026-10-18 21:00:00')`);
  for (let index = 0; index < 8; index += 1) {
    await db.run(`INSERT INTO media_assets (id,generation_id,kind,status,request_id,error_code,sort_order) VALUES (?,213,'video',?,?,?,?)`,
      [420 + index, index === 7 ? 'ready' : 'failed', index === 1 ? 'req-421' : null,
        index === 2 ? 'VIDEO_SUBMIT_STATE_AMBIGUOUS' : null, index]);
  }
  const task = (await listVideoTasks({ all: db.all, isActive: () => false })).items[0];
  assert.equal(task.attemptCount, 8);
  assert.deepEqual(task.attempts.map(attempt => attempt.id), [420, 421, 422, 423, 424, 425, 426, 427]);
  assert.deepEqual(task.attempts.map(attempt => attempt.canRetry), [true, false, false, true, true, true, true, false]);
  const active = (await listVideoTasks({ all: db.all, isActive: () => true })).items[0];
  assert.ok(active.attempts.every(attempt => !attempt.canRetry), '本机正在处理时禁止重复提交');
});

test('下载阶段失败算「视频可能已经生成」，只标位置不催着重提', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(`INSERT INTO generations (id,type,mode,prompt,status,error_message,meta_json,created_at,updated_at) VALUES
    (212,'video','generate','一段夜景','failed','download failed: fetch failed','{}','2026-10-18 21:00:00','2026-10-18 21:05:00')`);
  await db.run(`INSERT INTO media_assets (id,generation_id,kind,status,phase,local_path,request_id,sort_order,created_at,error_message) VALUES
    (414,212,'video','failed','downloading',NULL,'req-212',0,'2026-10-18 21:05:00','download failed: fetch failed')`);
  const task = (await listVideoTasks({ all: db.all, isActive: () => false })).items[0];
  assert.equal(task.failureStage, 'download');
  assert.equal(task.canRecheck, true, '任务号还在，先复查能直接重下');
  assert.equal(task.canRetry, false);
});

test('阶段文案跟着 phase 走，失败位置单独说清', () => {
  const stage = (phase: string | null, extra: Partial<{ active: boolean; stalled: boolean; status: 'processing' | 'failed' | 'completed'; videoCount: number }> = {}) =>
    videoTaskStageLabel({ status: 'processing', active: false, stalled: false, videoCount: 0, phase, ...extra });
  assert.equal(stage('queued'), '已排队');
  assert.equal(stage('optimizing'), '正在优化提示词');
  assert.equal(stage('submitting'), '正在提交上游');
  assert.equal(stage('generating'), '上游正在生成');
  assert.equal(stage('downloading'), '正在下载保存');
  assert.equal(stage(null, { active: true }), '正在生成视频');
  assert.equal(stage(null), '等待处理');
  assert.equal(stage('optimizing', { stalled: true }), '可能已中断（本机没有在轮询）', '掉了轮询时先说中断，不假装还在优化');
  assert.equal(videoTaskStageLabel({ status: 'failed', active: false, stalled: false, videoCount: 3, phase: 'failed' }), '已有视频，这次提交失败');
  assert.equal(videoTaskStageLabel({ status: 'completed', active: false, stalled: false, videoCount: 1, phase: 'done' }), '视频已保存');
  assert.match(videoTaskFailureStageLabel('before_submit'), /不会计费/);
  assert.match(videoTaskFailureStageLabel('submitting'), /不确定/);
  assert.match(videoTaskFailureStageLabel('upstream'), /任务号/);
  assert.match(videoTaskFailureStageLabel('download'), /供应商/);
  assert.equal(videoTaskFailureStageLabel(null), '失败阶段不明');
});

test('#702 那种「成品已好、后一次提交在上游之前就失败」不给复查按钮，改为原地重提', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(`INSERT INTO generations (id,type,mode,prompt,status,error_message,meta_json,created_at,updated_at) VALUES
    (205,'video','generate','测试用的普通视频提示词','failed','Chat H3 模仿未通过：优化结果丢失参考标签：<Audio 1>','{}','2026-10-18 15:29:59','2026-10-18 15:36:45')`);
  await db.run(`INSERT INTO media_assets (id,generation_id,kind,status,local_path,request_id,sort_order) VALUES
    (304,205,'video','ready','videos/v-205.mp4','req-205',0),
    (305,205,'video','failed',NULL,NULL,1)`);
  const task = (await listVideoTasks({ all: db.all, isActive: () => false })).items[0];
  assert.equal(task.canRecheck, false, '失败那条没有任务号，成品那条的任务号没有可问的东西');
  assert.match(task.recheckReason, /上游提交之前/);
  assert.equal(task.canRetry, true, '提交之前就失败的记录可以原样重提');
  assert.match(task.retryReason, /不会重复计费/);
  assert.equal(task.videoCount, 1);
});

test('没有任务号时说清楚可以原地重提，而不是回画廊重填', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(`INSERT INTO generations (id,type,mode,prompt,status,meta_json,created_at,updated_at) VALUES (202,'video','generate','测试用的普通视频提示词','failed','{}','2026-10-18 15:00:00','2026-10-18 15:00:30')`);
  await db.run(`INSERT INTO media_assets (id,generation_id,kind,status,local_path,request_id,sort_order) VALUES (303,202,'video','failed',NULL,NULL,0)`);
  const task = (await listVideoTasks({ all: db.all, isActive: () => false })).items[0];
  assert.equal(task.canRecheck, false);
  assert.match(task.recheckReason, /没有保存上游任务号/);
  assert.equal(task.canRetry, true);
});

test('进行中和已完成的任务都不给重提', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(`INSERT INTO generations (id,type,mode,prompt,status,meta_json,created_at,updated_at) VALUES
    (206,'video','generate','还在跑的任务','processing','{}','${iso(30_000)}','${iso(5_000)}'),
    (207,'video','generate','已经完成的任务','completed','{}','2026-10-18 05:00:00','2026-10-18 05:10:00')`);
  const list = await listVideoTasks({ all: db.all, isActive: () => false });
  assert.equal(list.items.find(item => item.id === 206)?.canRetry, false);
  assert.equal(list.items.find(item => item.id === 207)?.canRetry, false);
});

test('提交途中重启、连上游是否受理都不知道的任务不给重提', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(`INSERT INTO generations (id,type,mode,prompt,status,error_code,error_message,meta_json,created_at,updated_at) VALUES
    (208,'video','generate','提交到一半重启的任务','failed','VIDEO_SUBMIT_STATE_AMBIGUOUS','服务重启时视频任务仍在提交且未保存任务 ID','{}','2026-10-18 16:00:00','2026-10-18 16:00:10')`);
  await db.run(`INSERT INTO media_assets (id,generation_id,kind,status,local_path,request_id,sort_order) VALUES (308,208,'video','failed',NULL,NULL,0)`);
  const task = (await listVideoTasks({ all: db.all, isActive: () => false })).items[0];
  assert.equal(task.canRetry, false, '不知道上游有没有受理，就不能再提交一次');
  assert.match(task.retryReason, /核对任务记录/);
});

test('停更三分钟以上且本机没轮询的进行中任务标成可能中断', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  await db.run(`INSERT INTO generations (id,type,mode,prompt,status,meta_json,created_at,updated_at) VALUES
    (203,'video','generate','测试用的普通视频提示词','processing','{}','${iso(30 * 60_000)}','${iso(12 * 60_000)}'),
    (204,'video','generate','测试用的普通视频提示词','processing','{}','${iso(30_000)}','${iso(5_000)}')`);
  const list = await listVideoTasks({ all: db.all, isActive: id => id === 203 });
  const watched = list.items.find(item => item.id === 203)!;
  const fresh = list.items.find(item => item.id === 204)!;
  assert.equal(watched.active, true);
  assert.equal(fresh.active, false, 'isActive 按记录返回');
  const list2 = await listVideoTasks({ all: db.all, isActive: () => false });
  assert.equal(list2.items.find(item => item.id === 203)?.stalled, true, '停更 12 分钟且没人轮询');
  assert.equal(list2.items.find(item => item.id === 204)?.stalled, false, '刚更新过的不算中断');
  const list3 = await listVideoTasks({ all: db.all, isActive: () => true });
  assert.equal(list3.items.find(item => item.id === 203)?.stalled, false, '本机还在轮询只是慢，不当作中断');
});

test('状态筛选、按编号与提示词搜索、分页都只在这一栏里生效', async (t) => {
  const db = await createDb();
  t.after(() => db.close());
  for (let index = 0; index < 25; index += 1) {
    await db.run(
      `INSERT INTO generations (id,type,mode,prompt,status,meta_json,created_at,updated_at) VALUES (?, 'video','generate',?,?,?,?,?)`,
      [300 + index, `第 ${index} 条普通视频`, index % 2 ? 'completed' : 'failed',
        JSON.stringify({ content_prompt: `第 ${index} 条普通视频` }), iso(60_000 * index), iso(60_000 * index)],
    );
  }
  const failed = await listVideoTasks({ all: db.all, isActive: () => false }, { status: 'failed' });
  assert.equal(failed.items.length, 13);
  assert.ok(failed.items.every(item => item.status === 'failed'));
  const byId = await listVideoTasks({ all: db.all, isActive: () => false }, { query: '#312' });
  assert.deepEqual(byId.items.map(item => item.id), [312]);
  const byWord = await listVideoTasks({ all: db.all, isActive: () => false }, { query: '第 7 条' });
  assert.deepEqual(byWord.items.map(item => item.id), [307]);
  const page1 = await listVideoTasks({ all: db.all, isActive: () => false }, { page: 1 });
  assert.equal(page1.items.length, 20);
  assert.equal(page1.pagination.total, 25);
  assert.equal(page1.pagination.hasMore, true);
  const page2 = await listVideoTasks({ all: db.all, isActive: () => false }, { page: 2 });
  assert.equal(page2.items.length, 5);
  assert.equal(page2.pagination.hasMore, false);
});
