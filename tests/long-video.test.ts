import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sqlite3 from 'sqlite3';
import { createLongVideoService, longVideoReferenceUrls, validateLongVideoPlan, type LongVideoDependencies } from '../server/long-video-jobs.js';
import { assembleLongVideo, inspectLongVideoSegment, quantizeLongVideoTrim, resolveLongVideoMedia } from '../server/long-video-media.js';
import { longVideoAdjustedDuration, longVideoDurations, longVideoDurationsFromBeats, validateLongVideoDurations, type LongVideoJob } from '../shared/long-video.js';
import { storyboardFingerprint } from '../server/long-video-storyboard.js';
import { assembleLongVideoSubjectAnchor, h3SectionText } from '../server/long-video-subject-anchor.js';
import { checkLongVideoShotBudget, parseLongVideoShotRanges } from '../server/long-video-shot-budget.js';

const execute = promisify(execFile);
const plan = { title: '连续故事', visualAnchor: '黄衣英雄与红袍英雄，霓虹雨夜', segments: [
  { title: '街头', scene: 'street', prompt: '街头战斗后走向夜店入口', startState: '街头相遇', endState: '站在入口' },
  { title: '进入夜店', scene: 'club', prompt: '推开门进入舞池', startState: '门外', endState: '夜店舞池中' },
  { title: '夜店结尾', scene: 'club', prompt: '在舞池击退僵尸并背靠背站定', startState: '舞池中', endState: '背靠背站定' },
] };
const binding: LongVideoJob['binding'] = { providerId: 12, providerName: 'Fixture', baseUrl: 'https://fixture.invalid', modelId: 'fixture-h3', family: 'autodl' };
function mockReview(end=15,start=0) { return { prompt: JSON.stringify({ verdict:'pass',summary:'有序事件与原故事一致',timeline:[{start,end,description:'实际事件继续且无回退',movement:'stationary',location:'原场景'}],endState: '两人在舞池中站定', issues: [], nextPrompt: '' }), model: 'fixture-chat' }; }
function makeFixture(mediaRoot: string) {
  const db = new sqlite3.Database(':memory:');
  const calls: Parameters<LongVideoDependencies['createGeneration']>[0][] = [];
  const records = new Map<number, { id: number; status: string; assets: Array<{ id: number; generation_id: number; kind: string; status: string; local_path: string }> }>();
  const keys = new Map<string, number>();
  const deps: LongVideoDependencies = {
    mediaRoot,
    run: (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function done(error) { if (error) reject(error); else resolve({ changes: this.changes }); })),
    get: <T>(sql: string, params: unknown[] = []) => new Promise<T | undefined>((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row as T | undefined))),
    all: <T>(sql: string, params: unknown[] = []) => new Promise<T[]>((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows as T[]))),
    binding: () => binding,
    resolveVideoBinding: async ({ providerId, modelId }) => {
      if (providerId == null || providerId === 99) return null;
      return { providerId, providerName: providerId === 1 ? 'AutoDL 主号' : 'MiniMax 主号', baseUrl: 'https://fixture.invalid', modelId, family: providerId === 2 ? 'minimax' : 'autodl' };
    },
    chat: async (_system,user) => {
      const text=typeof user==='string'?user:user.filter(c=>c.type==='text').map(c=>(c as {text:string}).text).join('\n');
      const range=/保留区间([\d.]+)–([\d.]+)秒/.exec(text);
      return mockReview(range?Number(range[2]):15,range?Number(range[1]):0);
    },
    createGeneration: async input => {
      const old = keys.get(input.idempotencyKey);
      if (old) return { id: old };
      calls.push(input);
      const id = calls.length;
      keys.set(input.idempotencyKey, id);
      records.set(id, { id, status: 'completed', assets: [{ id: id * 10, generation_id: id, kind: 'video', status: 'ready', local_path: 'source.mp4' }] });
      return { id };
    },
    generation: async id => records.get(id),
    asset: async id => [...records.values()].flatMap(record => record.assets).find(asset => asset.id === id),
    recoverGeneration: async key => keys.get(key),
    respondError: () => {}, idempotencyKey: () => null, pollIntervalMs: 2,
  };
  const service = createLongVideoService(deps);
  return { deps, service, calls, records, keys, close: () => new Promise<void>((resolve, reject) => db.close(error => error ? reject(error) : resolve())) };
}

test('global settings save before production, replan only explicitly, and never submit video', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    const job = await fixture.service.create({ prompt: '雨夜相遇后走入夜店，最后背靠背站定。', targetSeconds: 45, plan }, 'settings-save');
    job.generationId = 763; // Reserved parent item is not a segment submission.
    await fixture.deps.run('UPDATE long_video_jobs SET payload_json=? WHERE id=?', [JSON.stringify(job), job.id]);
    const changed = await fixture.service.updateSettings(job.id, { resolution: '768p', aspectRatio: '9:16', visualAnchor: '同一雨夜蓝光', reviewEachSegment: false, postProcess: { cinemaGrade: true, outputFps: 24 }, direction: { preset: 'none', stylePreset: '' } });
    assert.equal(changed.aspectRatio, '9:16'); assert.equal(changed.resolution, '768p');
    assert.equal(changed.generationId, 763); assert.equal(changed.visualAnchor, '同一雨夜蓝光');
    assert.equal(changed.segments.length, 3); assert.equal(changed.reviewEachSegment, false);
    assert.deepEqual(changed.postProcess, { cinemaGrade: true, outputFps: 24 });
     const partial = await fixture.service.updateSettings(job.id, { postProcess: { cinemaGrade: false }, direction: { stylePreset: 'hk_film_1980s' } });
     assert.deepEqual(partial.postProcess, { cinemaGrade: false, outputFps: 24 });
     assert.equal(partial.direction?.preset, 'none'); assert.equal(partial.direction?.stylePreset, 'hk_film_1980s');
    await assert.rejects(() => fixture.service.updateSettings(job.id, { targetSeconds: 60 }), /重新拆分/);
    assert.equal((await fixture.service.getJob(job.id)).targetSeconds, 45);
    let plans = 0;
    fixture.deps.chat = async () => { plans++; return { prompt: JSON.stringify({ ...plan, segments: [...plan.segments, plan.segments[2]] }), model: 'planner' }; };
    await fixture.service.updateSettings(job.id, { targetSeconds: 60, sourcePrompt: '更新的雨夜故事，完整结局保留。', replan: true });
    await fixture.service.waitForIdle(job.id);
    const replanned = await fixture.service.getJob(job.id);
    assert.equal(replanned.status, 'draft'); assert.equal(replanned.targetSeconds, 60);
    assert.equal(replanned.segments.length, 4);
    assert.equal(replanned.segments.reduce((total, s) => total + s.durationSeconds, 0), 60);
    await fixture.service.updateSettings(job.id, { targetSeconds: 60, sourcePrompt: replanned.sourcePrompt, replan: true });
    assert.equal(plans, 1, 'a repeated save must not replan again');
    assert.equal(fixture.calls.length, 0);
  } finally { await fixture.close(); }
});

test('video binding can be synced to global or switched per job without touching global settings', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    const job = await fixture.service.create({ prompt: '换绑测试：先在街头相遇，再一起走进夜店。', targetSeconds: 30, plan }, 'binding-switch');
    const custom = await fixture.service.updateSettings(job.id, { binding: { providerId: 1, modelId: 'minimax_h3_zm_u24' } });
    assert.equal(custom.binding.providerName, 'AutoDL 主号');
    assert.equal(custom.binding.modelId, 'minimax_h3_zm_u24');
    assert.equal(custom.binding.family, 'autodl');
    // 显式换绑只写这条任务，全局绑定保持不变。
    assert.equal(fixture.deps.binding().providerName, 'Fixture');
    await assert.rejects(() => fixture.service.updateSettings(job.id, { binding: { providerId: 99, modelId: 'minimax_h3_zm_u24' } }), /找不到这个视频供应源/);
    await assert.rejects(() => fixture.service.updateSettings(job.id, { binding: { providerId: 1, modelId: '   ' } }), /模型名称/);
    // 家族由模型推出：MiniMax 必须 768p。
    await assert.rejects(() => fixture.service.updateSettings(job.id, { binding: { providerId: 2, modelId: 'minimax-h3-max' } }), /768p/);
    const minimax = await fixture.service.updateSettings(job.id, { binding: { providerId: 2, modelId: 'minimax-h3-max' }, resolution: '768p' });
    assert.equal(minimax.binding.family, 'minimax');
    // 同步全局：取当时的全局视频绑定，而不是上一次的显式结果。
    fixture.deps.binding = () => ({ providerId: null, providerName: 'Env AutoDL', baseUrl: 'https://fixture.invalid', modelId: 'env-h3', family: 'autodl' });
    const synced = await fixture.service.updateSettings(job.id, { refreshBinding: true });
    assert.equal(synced.binding.providerName, 'Env AutoDL');
    assert.equal(synced.binding.modelId, 'env-h3');
    assert.equal(fixture.calls.length, 0);
  } finally { await fixture.close(); }
});

test('produced settings stay locked while review and local output settings remain editable', async () => {  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    const job = await fixture.service.create({ prompt: '已有视频的故事', targetSeconds: 45, plan }, 'settings-lock');
    job.segments[0].previousGenerationIds = [123];
    await fixture.deps.run('UPDATE long_video_jobs SET payload_json=? WHERE id=?', [JSON.stringify(job), job.id]);
    await assert.rejects(() => fixture.service.updateSettings(job.id, { aspectRatio: '9:16' }), /已有视频或历史尝试/);
    await assert.rejects(() => fixture.service.updateSettings(job.id, { targetSeconds: 60, replan: true }), /已有视频或历史尝试/);
    const changed = await fixture.service.updateSettings(job.id, { reviewEachSegment: false, postProcess: { cinemaGrade: true, outputFps: 48 } });
    assert.equal(changed.aspectRatio, job.aspectRatio); assert.equal(changed.reviewEachSegment, false);
    assert.deepEqual(changed.segments[0].previousGenerationIds, [123]);
    const version = await fixture.service.updateSettings(job.id, { aspectRatio: '9:16', newVersion: true }, 'settings-version-1');
    assert.notEqual(version.id, job.id); assert.equal(version.redoOfJobId, job.id);
    assert.equal(version.aspectRatio, '9:16'); assert.equal(version.status, 'draft');
    assert.deepEqual(version.segments[0].previousGenerationIds, []);
    assert.equal(version.segments[0].generationId, undefined); assert.equal(version.output, undefined);
    assert.equal((await fixture.service.getJob(job.id)).aspectRatio, job.aspectRatio);
    const repeated = await fixture.service.updateSettings(job.id, { aspectRatio: '9:16', newVersion: true }, 'settings-version-1');
    assert.equal(repeated.id, version.id);
    assert.equal((await fixture.service.list()).length, 2);
    await assert.rejects(() => fixture.service.updateSettings(job.id, { resolution: '4k' }), /分辨率/);
    assert.equal(fixture.calls.length, 0);
  } finally { await fixture.close(); }
});

test('plot duration sums sequential beats, persists only for matching story and rejects invalid estimates', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    const job = await fixture.service.create({ prompt: '先相遇并交谈，然后推门离开。', targetSeconds: 45, plan }, 'duration-estimate');
    fixture.deps.chat = async (system, user) => {
      assert.match(system, /不要按总字数/); assert.match(String(user), /先相遇/);
      return { prompt: JSON.stringify({ summary: '交谈与动作顺序分别计时', beats: [{ label: '交谈', minSeconds: 30, maxSeconds: 45 }, { label: '推门离开', minSeconds: 5, maxSeconds: 10 }] }), model: 'timing-model' };
    };
    const estimate = await fixture.service.estimateDuration({ prompt: job.sourcePrompt, jobId: job.id });
    assert.deepEqual([estimate.minSeconds, estimate.maxSeconds, estimate.recommendedSeconds], [35, 55, 45]);
    assert.deepEqual((await fixture.service.getJob(job.id)).durationEstimate, estimate);
    await fixture.service.estimateDuration({ prompt: job.sourcePrompt + ' 新的结局。', jobId: job.id });
    assert.deepEqual((await fixture.service.getJob(job.id)).durationEstimate, estimate, 'unsaved story must not overwrite the saved estimate');
    fixture.deps.chat = async () => ({ prompt: '{"summary":"无效","beats":[{"label":"反向区间","minSeconds":10,"maxSeconds":3}]}', model: 'invalid' });
    await assert.rejects(() => fixture.service.estimateDuration({ prompt: job.sourcePrompt }), /区间无效/);
    assert.equal(fixture.calls.length, 0);
  } finally { await fixture.close(); }
});

// Pure timeline tests do not depend on external generation or ffmpeg.
test('long video partitions exact integer targets without padding and rejects invalid sizes', () => {
  for (let seconds = 2; seconds <= 300; seconds++) {
    const segments = longVideoDurations(seconds);
    assert.equal(segments.reduce((sum, item) => sum + item, 0), seconds);
    assert.ok(segments.every(item => Number.isInteger(item) && item >= 2 && item <= 15));
  }
  assert.deepEqual(longVideoDurations(2), [2]);
  assert.deepEqual(longVideoDurations(20), [10, 10]);
  assert.deepEqual(longVideoDurations(30, 3), [10, 10, 10]);
  assert.deepEqual(longVideoDurations(31, 3), [11, 10, 10]);
  assert.deepEqual(longVideoDurations(30), [15, 15], 'automatic plans keep the existing default');
  assert.deepEqual(longVideoDurations(4, undefined, { minSegmentSeconds: 4, maxSegmentSeconds: 15 }), [4]);
  assert.throws(() => longVideoDurations(3, undefined, { minSegmentSeconds: 4, maxSegmentSeconds: 15 }), /4–300/);
  for (const count of [0, 1, 16, 2.5, NaN, Infinity]) assert.throws(() => longVideoDurations(30, count), /指定段数/);
  for (const invalid of [1, 301, 45.1, NaN, Infinity]) assert.throws(() => longVideoDurations(invalid));
  assert.throws(() => validateLongVideoPlan(plan, [15, 15]), /恰好包含 2 段/);
  assert.throws(() => quantizeLongVideoTrim(3, 3));
  assert.throws(() => quantizeLongVideoTrim(-1, 10));
  assert.deepEqual(quantizeLongVideoTrim(0, 10.916667), { start: 0, end: 262 / 24, frames: 262 });
  assert.throws(() => resolveLongVideoMedia('E:/test-media', '../outside.mp4'));
});

test('story beats decide the segment count, merging shorts and splitting longs', () => {
  assert.deepEqual(longVideoDurationsFromBeats([
    { label: '等车', minSeconds: 8, maxSeconds: 12 }, { label: '递伞', minSeconds: 5, maxSeconds: 8 }, { label: '离开', minSeconds: 4, maxSeconds: 6 },
  ]), { durations: [10, 7, 5], totalSeconds: 22, labels: ['等车', '递伞', '离开'] });
  assert.deepEqual(longVideoDurationsFromBeats([{ minSeconds: 1, maxSeconds: 1 }, { minSeconds: 6, maxSeconds: 6 }]), { durations: [7], totalSeconds: 7, labels: [''] }, 'a one-second beat merges into its neighbour');
  assert.deepEqual(longVideoDurationsFromBeats([{ label: '追逐', minSeconds: 20, maxSeconds: 20 }]), { durations: [10, 10], totalSeconds: 20, labels: ['追逐', '追逐'] }, 'a long beat splits across videos');
  assert.deepEqual(longVideoDurationsFromBeats([{ minSeconds: 1, maxSeconds: 1 }]), { durations: [2], totalSeconds: 2, labels: [''] }, 'a single short beat is lifted to the floor');
  assert.deepEqual(longVideoDurationsFromBeats([
    { label: '短拍', minSeconds: 1, maxSeconds: 1 }, { label: '长拍', minSeconds: 6, maxSeconds: 6 },
  ]), { durations: [7], totalSeconds: 7, labels: ['短拍 + 长拍'] }, 'merged beats keep both stage names');
  assert.equal(longVideoDurationsFromBeats(Array.from({ length: 40 }, () => ({ minSeconds: 20, maxSeconds: 20 }))), null, 'more than the job can hold is refused instead of silently truncated');
  // Explicit durations must be integers inside the provider range and add up to the target.
  assert.deepEqual(validateLongVideoDurations([10, 7, 5], 22), [10, 7, 5]);
  assert.throws(() => validateLongVideoDurations([10, 7], 22), /之和必须等于/);
  assert.throws(() => validateLongVideoDurations([10, 3], 13, { minSegmentSeconds: 5, maxSegmentSeconds: 15 }), /5–15/);
  assert.throws(() => validateLongVideoDurations([1, 9], 10), /2–15/);
  assert.throws(() => validateLongVideoDurations([], 0), /不能为空/);
  // 手工调整某一段：总时长随之变化，越界则拒绝。
  assert.deepEqual(longVideoAdjustedDuration([10, 7, 5], 1, 9), { durations: [10, 9, 5], totalSeconds: 24 });
  assert.equal(longVideoAdjustedDuration([10, 7, 5], 1, 1), null);
  assert.equal(longVideoAdjustedDuration([10, 7, 5], 1, 16), null);
  assert.equal(longVideoAdjustedDuration([10, 7, 5], 5, 8), null);
  assert.equal(longVideoAdjustedDuration([10, 7, 5], 0, 4, { minSegmentSeconds: 5, maxSegmentSeconds: 15 }), null);
});

test('without reference pictures the outgoing prompt keeps a structured subject block', () => {
  // 计划稿用全角冒号连排三段式，写手稿用半角冒号换行——两种都要认。
  const planPrompt = 'subject_definitions：挑战者，短ラン学生服；女子，金发特攻服。summary：一句话。integrated_multimodal_description：0.0-3.0s 交锋。';
  const writerPrompt = 'integrated_multimodal_description:\nLive action, alley.\n\n[Shot 1] 女子挥拳。\n\noverall_soundscape:\n拳声。\n\nnon_diegetic_music:\nN/A';
  assert.equal(h3SectionText(planPrompt, 'subject_definitions'), '挑战者，短ラン学生服；女子，金发特攻服。');
  assert.equal(h3SectionText(planPrompt, 'summary'), '一句话。');
  const anchored = assembleLongVideoSubjectAnchor({ planPrompt, optimizedPrompt: writerPrompt });
  assert.equal(anchored.source, 'plan');
  assert.match(anchored.prompt, /^subject_definitions:\n挑战者/);
  assert.ok(anchored.prompt.includes('[Shot 1] 女子挥拳。'), '镜头正文保持原样');
  assert.match(anchored.warning || '', /没有参考图/);
  // 写手稿本来就有（清单编译出来的）人物段时不动它。
  const withManifest = 'subject_definitions:\n<Subject 1> 金发特攻服\n\nintegrated_multimodal_description:\nbody';
  const kept = assembleLongVideoSubjectAnchor({ planPrompt, optimizedPrompt: withManifest });
  assert.equal(kept.source, 'existing');
  assert.equal(kept.prompt, withManifest);
  // 计划稿没有人物段时用角色设计表兜底。
  const castOnly = assembleLongVideoSubjectAnchor({ planPrompt: '一段没有人物段的计划', optimizedPrompt: writerPrompt, cast: [{ name: '女子', appearance: '金发特攻服' }] });
  assert.equal(castOnly.source, 'cast');
  assert.match(castOnly.prompt, /^subject_definitions:\n女子：金发特攻服/);
  // 两处都没有就不硬造人物。
  const nothing = assembleLongVideoSubjectAnchor({ planPrompt: '一段没有人物段的计划', optimizedPrompt: writerPrompt });
  assert.equal(nothing.source, 'none');
  assert.equal(nothing.prompt, writerPrompt);
});

test('an over-dense plan is re-laid out once and the remaining overflow is surfaced', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    // 实测失败稿：第三区间把击飞、落地和末状态挤在 5.4 秒里。
    const densePrompt = 'subject_definitions：挑战者，短ラン学生服；女子，金发特攻服。summary：女子压制挑战者。integrated_multimodal_description：0.0-4.8s 第一交锋，女子右直拳朝挑战者鼻梁发起，挑战者左前臂抬起挡下。4.8-9.6s 第二交锋，女子左刺拳命中挑战者右眼。9.6-15.0s 第三交锋，女子右勾拳命中下颌，挑战者向后飞约1.5米仰面倒地，最后给出挑战者全身，女子收拳站着。';
    const fixedPrompt = 'subject_definitions：挑战者，短ラン学生服；女子，金发特攻服。summary：女子压制挑战者。integrated_multimodal_description：0.0-4.0s 第一交锋，女子右直拳朝挑战者鼻梁发起。4.0-8.0s 第二交锋，女子左刺拳命中挑战者右眼。8.0-11.0s 女子右勾拳命中下颌，挑战者向后飞出。11.0-15.0s 挑战者仰面倒地，镜头给出挑战者全身。';
    const planFor = (prompt: string) => ({ title: '夜路喧哗', visualAnchor: '夜路霓虹', segments: [
      { title: '交锋', scene: 'alley', prompt, startState: '对峙', endState: '挑战者倒地' },
    ] });
    let plannerCalls = 0;
    fixture.deps.chat = async (system) => {
      if (String(system).includes('长视频分段导演')) {
        plannerCalls += 1;
        return { prompt: JSON.stringify(planFor(plannerCalls === 1 ? densePrompt : fixedPrompt)), model: 'fixture-planner' };
      }
      return mockReview();
    };
    const job = await fixture.service.create({ prompt: '原始故事', targetSeconds: 15 }, 'dense-plan');
    await fixture.service.waitForIdle(job.id);
    const planned = await fixture.service.getJob(job.id);
    assert.equal(plannerCalls, 2, '超限的计划必须自动重排一次');
    assert.match(planned.segments[0].prompt, /11\.0-15\.0s/, '重排后的区间被采用');
    assert.equal(planned.planWarning, undefined);
    // 重排仍然超限时，把提示留给用户（不静默放行）。
    fixture.deps.chat = async (system) => {
      if (String(system).includes('长视频分段导演')) { plannerCalls += 1; return { prompt: JSON.stringify(planFor(densePrompt)), model: 'fixture-planner' }; }
      return mockReview();
    };
    const again = await fixture.service.create({ prompt: '原始故事二', targetSeconds: 15 }, 'dense-plan-2');
    await fixture.service.waitForIdle(again.id);
    const stillDense = await fixture.service.getJob(again.id);
    assert.match(stillDense.planWarning || '', /一次视频生成的承载力/);
  } finally { await fixture.close(); }
});

test('a segment submitted without reference pictures still ships the plan character block', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    const castPlan = { title: '夜路喧哗', visualAnchor: '1980 夜路霓虹', segments: [
      { title: '交锋', scene: 'alley', prompt: 'subject_definitions：挑战者，短ラン学生服；女子，金发特攻服。summary：女子压制挑战者。integrated_multimodal_description：0.0-15.0s 连续交锋。', startState: '对峙', endState: '挑战者倒地' },
    ] };
    // 写手稿没有人物段（无参考图时 H3 不会产出这一段）。
    fixture.deps.h3Optimize = async () => ({ prompt: 'integrated_multimodal_description:\nLive action, alley.\n\n[Shot 1] 女子挥拳命中鼻梁。\n\noverall_soundscape:\n拳声。\n\nnon_diegetic_music:\nN/A', provider: 'fixture-h3' });
    const job = await fixture.service.create({ prompt: '原始故事：金发女子与学生服挑战者在夜路打斗。', targetSeconds: 15, plan: castPlan }, 'subject-anchor');
    await fixture.service.action(job.id, 'resume');
    await fixture.service.waitForIdle(job.id);
    assert.equal(fixture.calls.length, 1);
    const outgoing = fixture.calls[0].prompt;
    assert.match(outgoing, /^subject_definitions:\n挑战者，短ラン学生服；女子，金发特攻服。/, '出站稿必须带上结构化人物段');
    assert.ok(outgoing.includes('[Shot 1] 女子挥拳命中鼻梁。'), '镜头正文保持原样');
    const stored = await fixture.service.getJob(job.id);
    assert.match(stored.segments[0].optimizeWarning || '', /没有参考图/);
  } finally { await fixture.close(); }
});

test('the shot budget checker flags a decisive event sharing a range with the end state', () => {
  // 实测《夜路地の連打と右フック》的第三区间：击飞、落地与末状态挤在 5.4 秒里。
  const dense = 'subject_definitions：挑战者。summary：一句话。integrated_multimodal_description：0.0-4.8s 第一交锋，女子右直拳朝鼻梁发起，挑战者左前臂抬起挡下。4.8-9.6s 第二交锋，女子左刺拳命中右眼。9.6-15.0s 第三交锋，女子左摆拳被挡，右拳短促虚晃未接触，女子右勾拳命中下颌，挑战者向后飞约1.5米仰面倒地，镜头立刻低机位沿地面向右轻移，最后给出挑战者全身，女子收拳站着。拳击声、肘击闷响、落地声同步。';
  const ranges = parseLongVideoShotRanges(dense);
  assert.equal(ranges.length, 3);
  assert.equal(ranges[2].start, 9.6);
  assert.equal(ranges[2].seconds, 5.4);
  const issues = checkLongVideoShotBudget(dense);
  assert.ok(issues.some(issue => issue.code === 'DECISIVE_WITH_RESULT'), '末状态必须独占一镜');
  assert.ok(issues.some(issue => issue.code === 'DECISIVE_WITH_OTHER_ACTIONS'), '决定性事件不能和别的打击同镜');
  assert.ok(issues.every(issue => issue.range === 3), '只有第三区间有问题');
  // 拆开之后就干净了：决定性事件与末状态各自独占一镜。
  const split = 'subject_definitions：挑战者。summary：一句话。integrated_multimodal_description：0.0-4.0s 第一交锋，女子右直拳朝鼻梁发起，挑战者左前臂抬起挡下。4.0-8.0s 第二交锋，女子左刺拳命中挑战者右眼。8.0-11.0s 女子右勾拳命中下颌，挑战者向后飞出。11.0-15.0s 挑战者仰面倒地，镜头给出挑战者全身。';
  assert.deepEqual(checkLongVideoShotBudget(split), []);
  // 拟声词不算动作：声音描述再多也不该报密度。
  const sounds = 'subject_definitions：挑战者。summary：一句话。integrated_multimodal_description：0.0-15.0s 女子连续进攻，拳击声与闷响不断。';
  assert.deepEqual(checkLongVideoShotBudget(sounds), []);
});

test('a manual thirty-second plan with three shots stores three ten-second segments without any upstream call', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    fixture.deps.chat = async () => { throw new Error('Manual plan must not invoke Chat'); };
    const job = await fixture.service.create({ prompt: '阿肥的三镜头故事', targetSeconds: 30, plan }, 'manual-three-ten');
    assert.equal(job.status, 'draft');
    assert.deepEqual(job.segments.map(s => s.durationSeconds), [10, 10, 10]);
    assert.deepEqual(job.segments.map(s => s.trimEnd), [10, 10, 10]);
    assert.equal(fixture.calls.length, 0);
  } finally { await fixture.close(); }
});

test('estimate-driven segment seconds survive create and an explicit replan', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    const job = await fixture.service.create({ prompt: '三阶段故事', targetSeconds: 22, segmentDurations: [10, 7, 5], plan }, 'estimate-plan');
    assert.deepEqual(job.segments.map(s => s.durationSeconds), [10, 7, 5]);
    assert.deepEqual(job.plannedDurations, [10, 7, 5], 'retry must reuse the estimate plan instead of falling back to an even split');
    assert.equal(job.targetSeconds, 22);
    await assert.rejects(() => fixture.service.create({ prompt: '三阶段故事', targetSeconds: 22, segmentDurations: [10, 7, 4], plan }, 'estimate-plan-bad'), /之和必须等于/);
    let plans = 0;
    fixture.deps.chat = async () => { plans++; return { prompt: JSON.stringify({ ...plan, segments: plan.segments.slice(0, 2) }), model: 'planner' }; };
    await fixture.service.updateSettings(job.id, { targetSeconds: 20, segmentDurations: [12, 8], replan: true });
    await fixture.service.waitForIdle(job.id);
    const replanned = await fixture.service.getJob(job.id);
    assert.equal(plans, 1);
    assert.equal(replanned.targetSeconds, 20);
    assert.deepEqual(replanned.segments.map(s => s.durationSeconds), [12, 8]);
    await assert.rejects(() => fixture.service.updateSettings(job.id, { targetSeconds: 20, segmentDurations: [12, 9], replan: true }), /之和必须等于/);
    assert.equal(fixture.calls.length, 0);
  } finally { await fixture.close(); }
});

test('manual release is available for reviewed and accepted videos with any report state', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    fixture.deps.chat = async () => { throw new Error('Manual release must not call Chat'); };
    for (const status of ['review', 'accepted'] as const) for (const state of ['pass', 'blocked', 'uncertain', 'stale', 'missing'] as const) {
      const job = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan }, `manual-${status}-${state}`);
      const segment = job.segments[0];
      Object.assign(segment, { status, sourcePath: 'source.mp4', observedEndState: '人物站在门外，手持道具', endFrameUrl: '/media/end.jpg' });
      if (state !== 'missing') segment.storyboardReview = { version: 1, verdict: state === 'stale' ? 'pass' : state, model: 'fixture', checkedAt: job.createdAt, fingerprint: state === 'stale' ? 'old-input' : storyboardFingerprint(job, 0), summary: '原检查结论', timeline: [], issues: [] };
      await fixture.deps.run('UPDATE long_video_jobs SET payload_json=? WHERE id=?', [JSON.stringify(job), job.id]);
      await assert.rejects(() => fixture.service.action(job.id, 'accept', { index: 1, manualReviewReason: '太短' }), /至少12字/);
      const saved = await fixture.service.action(job.id, 'accept', { index: 1, manualReviewReason: '已播放完整视频并确认末帧和剧情可以继续使用' });
      assert.equal(saved.segments[0].status, 'accepted');
      assert.equal(saved.segments[0].sourcePath, 'source.mp4');
      assert.equal(saved.segments[0].storyboardReview?.fingerprint, storyboardFingerprint(saved, 0));
      assert.match(saved.segments[0].storyboardReview!.manualOverride!.reason, /已播放完整视频/);
      assert.ok(saved.segments[0].storyboardReview!.manualOverride!.at);
      assert.equal((await fixture.service.getJob(job.id)).segments[0].storyboardReview?.stale, false);
      if (state === 'stale' || state === 'missing') {
        assert.equal(saved.segments[0].storyboardReview?.verdict, 'uncertain');
        assert.equal(saved.segments[0].storyboardReview?.model, '');
      } else assert.equal(saved.segments[0].storyboardReview?.verdict, state);
    }
    assert.equal(fixture.calls.length, 0, 'release never submits generation');
  } finally { await fixture.close(); }
});

test('scene changes exclude an old background and same-scene references come from accepted end frames', () => {
  const job = { segments: validateLongVideoPlan(plan, [15, 15, 15]).segments } as LongVideoJob;
  job.segments[0].status = 'accepted'; job.segments[0].endFrameUrl = '/media/street-end.jpg'; job.segments[0].firstFrameUrl = '/media/street-first.jpg';
  assert.deepEqual(longVideoReferenceUrls(job, 1), ['/media/street-end.jpg']);
  job.segments[1].status = 'accepted'; job.segments[1].endFrameUrl = '/media/club-end.jpg'; job.segments[1].firstFrameUrl = '/media/street-door.jpg';
  assert.deepEqual(longVideoReferenceUrls(job, 2), ['/media/club-end.jpg']);
  job.segments[1].status = 'review';
  assert.throws(() => longVideoReferenceUrls(job, 2), /接受上一段/);
});

test('failed planning retries in the same item, preserves snapshots and never submits video', async () => {
  const fixture = makeFixture(os.tmpdir());
  let release!: () => void;
  try {
    await fixture.service.init();
    const characters = [{ id: 'person-1', name: '固定人物', description: '宇航员', imageUrl: '/media/portrait.jpg', updatedAt: '2026-10-04' }];
    fixture.deps.characters = async () => characters;
    fixture.deps.syncItem = async job => { job.generationId = 399; };
    let attempts = 0;
    fixture.deps.chat = async (_system, user) => {
      attempts++;
      assert.match(String(user), /固定人物/);
      assert.match(String(user), /故事原文：完整故事/);
      if (attempts === 1) throw new Error('上游服务暂时不可用（502）');
      await new Promise<void>(resolve => { release = resolve; });
      if (attempts === 2) throw new Error('再次返回502');
      return { prompt: JSON.stringify(plan), model: 'fixture-planner' };
    };
    const created = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, characterIds: ['person-1'], resolution: '768p', direction: { preset: 'ridley_scott', strength: 'strong', shotReconstruction: true, stylePreset: 'hk_film_1980s' } }, 'failed-plan');
    await fixture.service.waitForIdle(created.id);
    let job = await fixture.service.getJob(created.id);
    assert.equal(job.status, 'failed'); assert.equal(job.segments.length, 0);
    assert.match(job.phase, /分段计划生成失败/);
    const snapshot = JSON.stringify([job.id, job.generationId, job.sourcePrompt, job.characters, job.direction, job.binding, job.resolution, job.createdAt]);
    characters[0].name = '后续修改的人物';
    const planning = await fixture.service.action(job.id, 'retry-plan');
    assert.equal(planning.status, 'planning'); assert.equal(planning.error, undefined);
    await assert.rejects(() => fixture.service.action(job.id, 'retry-plan'), /正在处理/);
    release(); await fixture.service.waitForIdle(job.id);
    job = await fixture.service.getJob(job.id);
    assert.equal(job.status, 'failed'); assert.match(job.error!, /再次返回502/);
    await fixture.service.action(job.id, 'retry-plan');
    release(); await fixture.service.waitForIdle(job.id);
    job = await fixture.service.getJob(job.id);
    assert.equal(job.status, 'draft'); assert.equal(job.segments.length, 3);
    assert.equal(job.plannerModel, 'fixture-planner');
    assert.equal(JSON.stringify([job.id, job.generationId, job.sourcePrompt, job.characters, job.direction, job.binding, job.resolution, job.createdAt]), snapshot);
    assert.equal((await fixture.service.list()).length, 1); assert.equal(fixture.calls.length, 0);
    await assert.rejects(() => fixture.service.action(job.id, 'retry-plan'), /只能重试/);
    assert.equal(attempts, 3);
  } finally { release?.(); await fixture.close(); }
});

test('full redo copies the reviewed plan and frozen settings into an idempotent new draft without billing', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    fixture.deps.characters = async () => [{ id: 'person-1', name: '固定人物', description: '广东宇航员', imageUrl: '/media/portrait.jpg', audioUrl: '/media/voice.wav', updatedAt: '2026-10-04' }];
    const source = await fixture.service.create({ prompt: '完整故事与逐字对白', targetSeconds: 45, resolution: '768p', aspectRatio: '16:9', reviewEachSegment: false, characterIds: ['person-1'], direction: { preset: 'ridley_scott', strength: 'strong', shotReconstruction: true, stylePreset: 'hk_film_1980s' }, plan }, 'redo-source');
    source.status = 'completed';
    source.segments.forEach((segment, index) => { segment.status = 'accepted'; segment.generationId = 10 + index; segment.sourcePath = `old-${index}.mp4`; segment.videoUrl = `/media/old-${index}.mp4`; });
    source.output = { path: 'old-final.mp4', url: '/media/old-final.mp4', seconds: 45, frames: 1080, width: 160, height: 90, hasAudio: true };
    await fixture.deps.run('UPDATE long_video_jobs SET status=?,payload_json=? WHERE id=?', ['completed', JSON.stringify(source), source.id]);
    const before = JSON.stringify(await fixture.service.getJob(source.id));
    fixture.deps.characters = async () => { throw new Error('must not refresh frozen profiles'); };
    fixture.deps.chat = async () => { throw new Error('must not replan or inspect on draft creation'); };
    const redo = await fixture.service.redo(source.id, 'redo-click');
    const duplicate = await fixture.service.redo(source.id, 'redo-click');
    assert.equal(redo.id, duplicate.id);
    assert.notEqual(redo.id, source.id);
    assert.equal(redo.redoOfJobId, source.id);
    assert.equal(redo.status, 'draft');
    assert.equal(redo.generationId, undefined);
    assert.equal(redo.output, undefined);
    assert.deepEqual(redo.characters, source.characters);
    assert.deepEqual(redo.direction, source.direction);
    assert.deepEqual(redo.binding, source.binding);
    assert.equal(redo.sourcePrompt, source.sourcePrompt);
    assert.equal(redo.reviewEachSegment, false);
    assert.deepEqual(redo.segments.map(segment => segment.prompt), source.segments.map(segment => segment.prompt));
    assert.ok(redo.segments.every(segment => segment.status === 'pending' && segment.attempt === 1 && !segment.sourcePath && !segment.generationId && !segment.videoUrl));
    assert.equal(JSON.stringify(await fixture.service.getJob(source.id)), before);
    assert.equal((await fixture.service.list()).length, 2);
    assert.equal(fixture.calls.length, 0);
    await assert.rejects(() => fixture.service.redo(source.id, null), /请求标识/);
  } finally { await fixture.close(); }
});

test('post-processing is validated at creation, defaults to 48fps, and survives a whole redo', async () => {
  const fixture = makeFixture(os.tmpdir());
  try {
    await fixture.service.init();
    const defaults = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan }, 'post-default');
    assert.deepEqual(defaults.postProcess, { cinemaGrade: false, outputFps: 48 });
    const partial = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan, postProcess: { cinemaGrade: true } as never }, 'post-partial');
    assert.deepEqual(partial.postProcess, { cinemaGrade: true, outputFps: 48 });
    const off = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan, postProcess: { cinemaGrade: false, outputFps: 24 } }, 'post-off');
    assert.deepEqual(off.postProcess, { cinemaGrade: false, outputFps: 24 });
    const on = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan, postProcess: { cinemaGrade: true, outputFps: 48 } }, 'post-on');
    assert.deepEqual(on.postProcess, { cinemaGrade: true, outputFps: 48 });
    const redone = await fixture.service.redo(on.id, 'post-redo');
    assert.deepEqual(redone.postProcess, on.postProcess);
    // 60 不是 24 的整数倍，会产生半帧并破坏精确时长，必须拒绝而不是悄悄降级。
    await assert.rejects(() => fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan, postProcess: { outputFps: 60 } as never }, 'post-fps'), (error: { code?: string }) => error.code === 'LONG_VIDEO_POSTPROCESS_INVALID');
    // "false" 这类真值字符串过去会被静默当成开启；新选项按类型拒绝。
    await assert.rejects(() => fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan, postProcess: { cinemaGrade: 'yes' } as never }, 'post-bool'), (error: { code?: string }) => error.code === 'LONG_VIDEO_POSTPROCESS_INVALID');
    assert.equal(fixture.calls.length, 0);
  } finally { await fixture.close(); }
});

let hasFfmpeg = true;
try { await execute(process.env.FFMPEG_PATH || 'ffmpeg', ['-version']); } catch { hasFfmpeg = false; }

test('durable long-video production and media verification', { skip: hasFfmpeg ? false : 'ffmpeg unavailable' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-long-video-'));
  const source = path.join(root, 'source.mp4');
  await execute(process.env.FFMPEG_PATH || 'ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=15.083333', '-frames:v', '362', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', source], { timeout: 30_000 });
  try {
    await t.test('duplicate creation is idempotent; accepts are required; trimming changes the actual reference frame', async () => {
      const fixture = makeFixture(root);
      try {
        await fixture.service.init();
        const [first, duplicate] = await Promise.all([
          fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan }, 'duplicate-create-key'),
          fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan }, 'duplicate-create-key'),
        ]);
        assert.equal(first.id, duplicate.id);
        assert.equal((await fixture.service.list()).length, 1);
        assert.equal(fixture.calls.length, 0);
        await fixture.service.action(first.id, 'resume');
        await fixture.service.waitForIdle(first.id);
        let job = await fixture.service.getJob(first.id);
        assert.equal(job.status, 'review');
        assert.equal(fixture.calls.length, 1);
        const originalEnd = job.segments[0].endFrameUrl;
        await fixture.service.updateSegment(job, 0, { observedEndState: '' });
        assert.equal((await fixture.service.getJob(first.id)).segments[0].observedEndState, undefined);
        await assert.rejects(() => fixture.service.action(first.id, 'accept', { index: 1 }), /填写实际结束状态/);
        await assert.rejects(() => fixture.service.action(first.id, 'resume'), /检查并接受/);
        await fixture.service.updateSegment(job, 0, { trimEnd: 14 });
        job = await fixture.service.getJob(first.id);
        assert.notEqual(job.segments[0].endFrameUrl, originalEnd);
        await assert.rejects(() => fixture.service.action(first.id, 'accept', { index: 1 }), /填写实际结束状态/);
        await fixture.service.updateSegment(job, 0, { observedEndState: '两人站在夜店门外' });
        await assert.rejects(()=>fixture.service.action(first.id,'accept',{index:1}),/报告缺失或已过期/);
        await fixture.service.action(first.id,'check-storyboard',{index:1});
        await fixture.service.action(first.id, 'accept', { index: 1 });
        await fixture.service.action(first.id, 'resume');
        await fixture.service.waitForIdle(first.id);
        job = await fixture.service.getJob(first.id);
        assert.equal(fixture.calls.length, 2);
        assert.deepEqual(fixture.calls[1].reference_image_urls, [job.segments[0].endFrameUrl]);
        assert.match(fixture.calls[1].prompt, /承接起点[\s\S]*两人站在夜店门外/, '裁剪后经确认的实际状态必须进入下段请求');
        assert.match(fixture.calls[1].prompt, /不是待重演动作/);
        assert.match(fixture.calls[1].prompt, /图1是上一段实际末帧/);
        await fixture.service.action(first.id, 'accept', { index: 2 });
        const originalBinding = fixture.deps.binding;
        fixture.deps.binding = () => ({ ...binding, modelId: 'changed-model' });
        await fixture.service.action(first.id, 'resume'); await fixture.service.waitForIdle(first.id);
        assert.equal((await fixture.service.getJob(first.id)).status, 'failed');
        assert.equal(fixture.calls.length, 2, 'binding drift must not spend on another provider');
        fixture.deps.binding = originalBinding;
        await fixture.service.action(first.id, 'resume'); await fixture.service.waitForIdle(first.id);
        await fixture.service.action(first.id, 'accept', { index: 3 });
        await fixture.service.action(first.id, 'assemble'); await fixture.service.waitForIdle(first.id);
        job = await fixture.service.getJob(first.id);
        assert.equal(job.status, 'completed');
        // 后处理默认就是 48fps（见上面 "defaults to 48fps" 那个用例），所以 44 秒成片
        // 是 44*48 帧：这里必须同时钉住 fps，否则帧数写错一倍也看不出来。
        assert.equal(job.output?.fps, 48);
        assert.equal(job.output?.frames, 44 * 48);
        assert.equal(job.output?.seconds, 44);
        assert.equal(job.output?.hasAudio, true);
        assert.equal((await fixture.service.list())[0].acceptedCount, 3);
        await assert.rejects(() => fixture.service.updateSegment(job, 0, { trimEnd: 13 }), /只能修改/);
      } finally { await fixture.close(); }
    });
    await t.test('branch reuses the accepted prefix, submits only the suffix and preserves the original completed task', async () => {
      const fixture = makeFixture(root);
      try {
        await fixture.service.init();
        const created = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan, reviewEachSegment: false }, 'branch-source');
        await fixture.service.action(created.id, 'resume'); await fixture.service.waitForIdle(created.id);
        const original = await fixture.service.getJob(created.id);
        assert.equal(original.status, 'completed');
        const before = JSON.stringify(original);
        const originalBytes = await fs.readFile(resolveLongVideoMedia(root, original.output!.path));
        const branched = await fixture.service.branch(original.id, 2, 'branch-click');
        assert.equal((await fixture.service.branch(original.id, 2, 'branch-click')).id, branched.id);
        assert.equal(branched.branchOfJobId, original.id); assert.equal(branched.branchFromSegment, 2);
        assert.equal(branched.status, 'draft'); assert.equal(branched.output, undefined);
        assert.deepEqual(branched.segments[0], original.segments[0]);
        assert.ok(branched.segments.slice(1).every(s => s.status === 'pending' && !s.assetId && !s.sourcePath && !s.storyboardReview));
        assert.equal(fixture.calls.length, 3, 'creating a branch must not call upstream');
        await fixture.service.action(branched.id, 'resume'); await fixture.service.waitForIdle(branched.id);
        const completed = await fixture.service.getJob(branched.id);
        assert.equal(completed.status, 'completed'); assert.equal(fixture.calls.length, 5);
        assert.deepEqual(fixture.calls.slice(3).map(call => call.longVideoSegment), [2, 3]);
        assert.equal(fixture.calls[3].reference_image_urls[0], original.segments[0].endFrameUrl);
        assert.equal(JSON.stringify(await fixture.service.getJob(original.id)), before);
        assert.deepEqual(await fs.readFile(resolveLongVideoMedia(root, original.output!.path)), originalBytes);
        await assert.rejects(() => fixture.service.branch(original.id, 0, 'invalid'), /片段不存在/);
        await assert.rejects(() => fixture.service.branch(original.id, '2', 'invalid-type'), /整数/);
        await assert.rejects(() => fixture.service.branch(original.id, 2, null), /请求标识/);
        const draft = await fixture.service.create({ prompt: '故事', targetSeconds: 45, plan }, 'branch-draft');
        await assert.rejects(() => fixture.service.branch(draft.id, 2, 'missing-prefix'), /先接受/);
      } finally { await fixture.close(); }
    });
    await t.test('seam preview uses the exact kept tail and head, caches media and never changes task or billing', async () => {
      const fixture = makeFixture(root);
      try {
        await fixture.service.init();
        const created = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan, reviewEachSegment: false }, 'seam-source');
        await fixture.service.action(created.id, 'resume'); await fixture.service.waitForIdle(created.id);
        const before = JSON.stringify(await fixture.service.getJob(created.id));
        const preview = await fixture.service.seam(created.id, 2);
        assert.equal(preview.frames, 48); assert.equal(preview.joinSeconds, 1); assert.equal(preview.seconds, 2); assert.equal(preview.hasAudio, true);
        assert.deepEqual(await fixture.service.seam(created.id, 2), preview);
        assert.equal(fixture.calls.length, 3);
        assert.equal(JSON.stringify(await fixture.service.getJob(created.id)), before);
        await assert.rejects(() => fixture.service.seam(created.id, 1), /接缝预览需要/);
        await assert.rejects(() => fixture.service.seam(created.id, 2.5), /整数/);
        const changed = await fixture.service.getJob(created.id);
        changed.segments[0].trimEnd = 14; changed.segments[1].trimStart = 1; changed.segments[1].trimEnd = 1 + 1 / 24;
        await fixture.deps.run('UPDATE long_video_jobs SET payload_json=? WHERE id=?', [JSON.stringify(changed), created.id]);
        const short = await fixture.service.seam(created.id, 2);
        assert.notEqual(short.fingerprint, preview.fingerprint); assert.equal(short.frames, 25); assert.equal(short.joinSeconds, 1);
      } finally { await fixture.close(); }
    });
    await t.test('continuation sends only the true end frame plus identity images and never a multi-frame motion sheet', async () => {
      const fixture = makeFixture(root);
      try {
        await fixture.service.init();
        const portrait = path.join(root, 'continuation-person-0.jpg');
        await execute('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-frames:v', '1', portrait]);
        for (let i = 1; i < 7; i++) await fs.copyFile(portrait, path.join(root, `continuation-person-${i}.jpg`));
        fixture.deps.characters = async () => Array.from({ length: 7 }, (_, i) => ({ id: `continuation-${i}`, name: `人物${i}`, description: '固定身份', imageUrl: `/media/continuation-person-${i}.jpg`, updatedAt: 'fixture' }));
        const created = await fixture.service.create({ prompt: '完整故事', targetSeconds: 30, plan, reviewEachSegment: false, characterIds: ['selected'] }, 'continuation-source');
        await fixture.service.action(created.id, 'resume'); await fixture.service.waitForIdle(created.id);
        const saved = await fixture.service.getJob(created.id);
        assert.equal(saved.status, 'completed', saved.error);
        assert.equal(fixture.calls.length, 3);
        assert.equal(fixture.calls[1].reference_image_urls.length, 8);
        assert.equal(fixture.calls[1].reference_image_urls[0], saved.segments[0].endFrameUrl);
        assert.deepEqual(fixture.calls[1].character_context!.bindings.map(b => b.imageNumber), [2, 3, 4, 5, 6, 7, 8]);
        assert.doesNotMatch(fixture.calls[1].prompt, /从上到下排列|时序参考/);
        assert.match(fixture.calls[1].prompt, /承接起点[\s\S]*两人在舞池中站定/);
        assert.doesNotMatch(fixture.calls[1].prompt, /前段已完成事件|实际结束状态优先/);
        assert.ok(!('reference_video_urls' in fixture.calls[1]));
      } finally { await fixture.close(); }
    });
    await t.test('shot relations reach the actual AutoDL request without introducing video-reference inputs', async () => {
      for (const mode of ['cut', 'scene-change'] as const) {
        const fixture = makeFixture(root);
        try {
          await fixture.service.init();
          const shotPlan = { ...plan, segments: plan.segments.map((s, i) => ({ ...s, startScene: i === 1 ? 'street' : s.scene, transitionMode: i === 1 ? mode : 'continue' as const })) };
          const created = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan: shotPlan, reviewEachSegment: false }, `shot-${mode}`);
          await fixture.service.action(created.id, 'resume'); await fixture.service.waitForIdle(created.id);
          assert.equal(fixture.calls.length, 3);
          assert.equal((await fixture.service.getJob(created.id)).status, 'completed');
          assert.equal(fixture.calls[1].reference_image_urls.length, mode === 'cut' ? 1 : 0);
          assert.doesNotMatch(fixture.calls[1].prompt, /图1是上一段实际末帧，必须从它继续/);
          assert.match(fixture.calls[1].prompt, mode === 'cut' ? /同场景切镜/ : /换场景/);
          assert.ok(!('reference_video_urls' in fixture.calls[1]));
        } finally { await fixture.close(); }
      }
    });
    await t.test('restart releases completed inspection for single-segment redo and duplicate clicks do not rebill', async () => {
      const fixture = makeFixture(root);
      try {
        await fixture.service.init();
        const created = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan }, 'restart-redo');
        await fixture.service.action(created.id, 'resume'); await fixture.service.waitForIdle(created.id);
        const interrupted = await fixture.service.getJob(created.id);
        const oldPath = interrupted.segments[0].sourcePath;
        const oldGeneration = interrupted.segments[0].generationId;
        interrupted.status = 'paused'; interrupted.segments[0].status = 'inspecting';
        await fixture.deps.run('UPDATE long_video_jobs SET status=?,payload_json=? WHERE id=?', ['paused', JSON.stringify(interrupted), created.id]);
        await fixture.service.init();
        let job = await fixture.service.getJob(created.id);
        assert.equal(job.segments[0].status, 'review');
        assert.equal(job.segments[0].sourcePath, oldPath);
        assert.match(job.phase, /检查中断/);
        await fixture.service.updateSegment(job, 0, { prompt: '更新后的第 1 段动作，逐字台词不变' });
        await fixture.service.action(created.id, 'retry', { index: 1, expectedAttempt: 1 });
        await fixture.service.waitForIdle(created.id);
        job = await fixture.service.getJob(created.id);
        assert.equal(fixture.calls.length, 2);
        assert.equal(job.segments[0].attempt, 2);
        assert.deepEqual(job.segments[0].previousGenerationIds, [oldGeneration]);
        assert.match(fixture.calls[1].prompt, /更新后的第 1 段动作/);
        assert.ok(await fs.stat(path.join(root, oldPath!)));
        assert.ok(job.segments.slice(1).every(segment => segment.status === 'pending' && !segment.generationId));
        await fixture.service.action(created.id, 'retry', { index: 1, expectedAttempt: 1 });
        assert.equal(fixture.calls.length, 2);
        job.segments[1].generationId = 999;
        await fixture.deps.run('UPDATE long_video_jobs SET payload_json=? WHERE id=?', [JSON.stringify(job), job.id]);
        await assert.rejects(() => fixture.service.action(job.id, 'retry', { index: 1, expectedAttempt: 2 }), /后续片段.*重做整条/);
        assert.equal(fixture.calls.length, 2);
      } finally { await fixture.close(); }
    });
    await t.test('pause stops the next submission and restart queries the stored generation rather than submitting again', async () => {
      const fixture = makeFixture(root);
      try {
        await fixture.service.init();
        let releaseReview!: () => void;
        let enteredReview!: () => void;
        const gate = new Promise<void>(resolve => { releaseReview = resolve; });
        const entered = new Promise<void>(resolve => { enteredReview = resolve; });
        fixture.deps.chat = async () => { enteredReview(); await gate; return mockReview(); };
        const job = await fixture.service.create({ prompt: '故事', targetSeconds: 45, plan, reviewEachSegment: false }, 'pause-recovery-key');
        await fixture.service.action(job.id, 'resume');
        await entered;
        await fixture.service.pause(job.id);
        releaseReview(); await fixture.service.waitForIdle(job.id);
        assert.equal(fixture.calls.length, 1);
        let saved = await fixture.service.getJob(job.id);
        assert.equal(saved.pauseRequested, true);
        // Model a process dying after the generation ID was durably stored.
        saved.status = 'running'; saved.segments[0].status = 'generating'; saved.reviewEachSegment = true;
        saved.segments[0].sourcePath = undefined;
        await fixture.deps.run('UPDATE long_video_jobs SET status=?,payload_json=?,pause_requested=0 WHERE id=?', ['running', JSON.stringify(saved), saved.id]);
        const restarted = createLongVideoService(fixture.deps);
        await restarted.init();
        saved = await restarted.getJob(job.id);
        assert.equal(saved.status, 'paused');
        await restarted.action(saved.id, 'resume'); await restarted.waitForIdle(saved.id);
        saved = await restarted.getJob(saved.id);
        assert.equal(saved.status, 'review');
        assert.equal(saved.segments[0].generationId, 1);
        assert.equal(fixture.calls.length, 1, 'restart must reuse the exact already-submitted generation');
      } finally { await fixture.close(); }
    });
    await t.test('an unconfirmed submission is never automatically billed again after restart', async () => {
      const fixture = makeFixture(root);
      try {
        await fixture.service.init();
        const job = await fixture.service.create({ prompt: '故事', targetSeconds: 45, plan }, 'unknown-submission-key');
        job.status = 'running'; job.segments[0].status = 'generating';
        await fixture.deps.run('UPDATE long_video_jobs SET status=?,payload_json=? WHERE id=?', ['running', JSON.stringify(job), job.id]);
        const restarted = createLongVideoService(fixture.deps);
        await restarted.init();
        assert.equal((await restarted.getJob(job.id)).segments[0].status, 'failed');
        await assert.rejects(() => restarted.action(job.id, 'resume'), /核对历史/);
        assert.equal(fixture.calls.length, 0);
        await restarted.action(job.id, 'retry', { index: 1 }); await restarted.waitForIdle(job.id);
        assert.equal(fixture.calls.length, 1);
        assert.equal((await restarted.getJob(job.id)).segments[0].attempt, 2);
      } finally { await fixture.close(); }
    });
    await t.test('storyboard direction reversal blocks acceptance and billing; manual override is explicit and auditable',async()=>{
      const fixture=makeFixture(root);
      try {
        await fixture.service.init();
        fixture.deps.chat=async()=>({prompt:JSON.stringify({verdict:'pass',summary:'先出洞又入洞，原故事此时尚未入洞',timeline:[{start:0,end:7,description:'登陆并下舱',movement:'other',location:'星球'},{start:7,end:15,description:'从洞内朝外走来',movement:'exit',location:'洞口'}],issues:[{severity:'blocking',message:'7–15秒出洞与尚未入洞的剧情矛盾，下一段再次入洞形成折返',evidenceSeconds:[7,14.958333333333334]}],endState:'洞外面对镜头',nextPrompt:'不得采用此建议掩盖错误'}),model:'fixture-checker'});
        const job=await fixture.service.create({prompt:'登陆，发现洞口，进入洞穴',targetSeconds:45,plan,reviewEachSegment:false},'direction-block');
        await fixture.service.action(job.id,'resume');await fixture.service.waitForIdle(job.id);
        let saved=await fixture.service.getJob(job.id);
        assert.equal(saved.segments[0].storyboardReview?.verdict,'blocked');assert.equal(saved.segments[1].prompt,plan.segments[1].prompt,'blocked inspection must not rewrite next scene');
        await assert.rejects(()=>fixture.service.action(job.id,'accept',{index:1}),/分镜存在错误/);assert.equal(fixture.calls.length,1,'no second billed segment');
        await fixture.service.action(job.id,'accept',{index:1,manualReviewReason:'已经播放整段并确认是镜头推近导致的检查误判'});
        saved=await fixture.service.getJob(job.id);assert.match(saved.segments[0].storyboardReview!.manualOverride!.reason,/已经播放/);
        const before=JSON.stringify(saved.segments.map(s=>[s.status,s.generationId,s.sourcePath,s.trimStart,s.trimEnd,s.observedEndState]));
        await fixture.service.action(job.id,'check-storyboard',{index:1});saved=await fixture.service.getJob(job.id);
        assert.equal(JSON.stringify(saved.segments.map(s=>[s.status,s.generationId,s.sourcePath,s.trimStart,s.trimEnd,s.observedEndState])),before,'audit must preserve accepted media and state');
        await assert.rejects(()=>fixture.service.action(job.id,'resume'),/分镜检查缺失、阻断或过期/);assert.equal(fixture.calls.length,1);
      }finally{await fixture.close();}
    });
    await t.test('an accepted segment can be manually released after a failed re-check or an expired report',async()=>{
      const fixture=makeFixture(root);
      try{
        await fixture.service.init();
        fixture.deps.chat=async()=>({prompt:JSON.stringify({verdict:'pass',summary:'方向看不清',timeline:[{start:0,end:15,description:'可见动作',movement:'unknown',location:'原场景'}],endState:'末帧',issues:[],nextPrompt:''}),model:'fixture-checker'});
        const job=await fixture.service.create({prompt:'完整故事',targetSeconds:45,plan,reviewEachSegment:false},'stuck-recovery');
        await fixture.service.action(job.id,'resume');await fixture.service.waitForIdle(job.id);
        let saved=await fixture.service.getJob(job.id);
        assert.equal(saved.segments[0].storyboardReview?.verdict,'uncertain','unknown motion cannot pass');
        await fixture.service.action(job.id,'accept',{index:1,manualReviewReason:'已播放整段并确认方向无法判定，末帧姿态清晰可用'});
        saved=await fixture.service.getJob(job.id);
        assert.equal(saved.segments[0].status,'accepted');
        // The checker itself now fails (rate limit / upstream 502): the report stays
        // current but cannot be produced as a pass.
        fixture.deps.chat=async()=>{throw new Error('上游请求过于频繁，请稍后重试');};
        await fixture.service.action(job.id,'check-storyboard',{index:1});
        saved=await fixture.service.getJob(job.id);
        assert.equal(saved.segments[0].status,'accepted','re-checking must never unaccept or rebill media');
        assert.equal(saved.segments[0].storyboardReview?.fingerprint,storyboardFingerprint(saved,0));
        await assert.rejects(()=>fixture.service.action(job.id,'resume'),/分镜检查缺失、阻断或过期/);
        assert.equal(fixture.calls.length,1,'blocked task must not bill the next segment');
        // A plan change invalidates prior review, but the user can review the current
        // version manually without waiting for the checker to recover.
        saved=await fixture.service.updateSegment(saved,0,{prompt:'改写后的第一段剧本'});
        assert.equal(saved.segments[0].storyboardReview,undefined,'a plan change must expire the old report');
        await assert.rejects(()=>fixture.service.action(job.id,'accept',{index:1}),/缺失或已过期/);
        saved=await fixture.service.action(job.id,'accept',{index:1,manualReviewReason:'已按改写后的剧本完整复核当前视频，确认能够继续'});
        assert.equal(saved.segments[0].storyboardReview?.fingerprint,storyboardFingerprint(saved,0));
        await fixture.service.action(job.id,'check-storyboard',{index:1});
        saved=await fixture.service.action(job.id,'accept',{index:1,manualReviewReason:'检查服务持续限流，已按0.5秒有序抽帧逐帧复核，动作与末帧可用'});
        assert.match(saved.segments[0].storyboardReview!.manualOverride!.reason,/逐帧复核/);
        await fixture.service.action(job.id,'resume');
        await fixture.service.waitForIdle(job.id);
        assert.equal(fixture.calls.length,2,'released prefix allows the next segment to submit');
      }finally{await fixture.close();}
    });
    await t.test('one item tracks each returned asset and ignores an older failed or ready version',async()=>{
      const fixture=makeFixture(root);const assets=[{id:99,generation_id:500,kind:'video',status:'failed',local_path:'obsolete.mp4'}];
      try{
        await fixture.service.init();fixture.deps.syncItem=async job=>{job.generationId=500;};
        fixture.deps.createGeneration=async input=>{
          fixture.calls.push(input);const assetId=100+fixture.calls.length;const file=`source-${fixture.calls.length}.mp4`;await fs.copyFile(source,path.join(root,file));
          assets.push({id:assetId,generation_id:500,kind:'video',status:'ready',local_path:file});fixture.records.set(500,{id:500,status:'failed',assets});return {id:500,assetId};
        };
        const job=await fixture.service.create({prompt:'三段连续故事',targetSeconds:45,plan,reviewEachSegment:false},'same-item-assets');
        await fixture.service.action(job.id,'resume');await fixture.service.waitForIdle(job.id);
        const saved=await fixture.service.getJob(job.id);assert.equal(saved.status,'completed');assert.equal(fixture.calls.length,3);
        assert.deepEqual(saved.segments.map(s=>s.generationId),[500,500,500]);assert.deepEqual(saved.segments.map(s=>s.assetId),[101,102,103]);assert.deepEqual(saved.segments.map(s=>s.sourcePath),['source-1.mp4','source-2.mp4','source-3.mp4']);
        assert.ok(fixture.calls.every(c=>c.generation_id===500&&c.longVideoJobId===job.id));
        saved.status='failed';saved.segments[2].status='failed';assets.find(a=>a.id===103)!.status='pending';
        await fixture.deps.run('UPDATE long_video_jobs SET status=?,payload_json=? WHERE id=?',['failed',JSON.stringify(saved),job.id]);
        await assert.rejects(()=>fixture.service.action(job.id,'retry',{index:3}),/原任务仍在生成/);assert.equal(fixture.calls.length,3);
      }finally{await fixture.close();}
    });
    await t.test('blind observation excludes screenplay and the judge cannot replace its actual timeline',async()=>{
      const fixture=makeFixture(root);const seen:string[]=[];
      try{
        await fixture.service.init();
        fixture.deps.chat=async(system,user)=>{
          const text=typeof user==='string'?user:user.filter(c=>c.type==='text').map(c=>(c as {text:string}).text).join('\n');
          seen.push(system);
          if(system.includes('盲看片观察员')){
            assert.doesNotMatch(text,/街头战斗后走向夜店入口|原故事|计划结尾/);
            return {prompt:JSON.stringify({timeline:[{start:0,end:15,description:'实际可见：人物站在门外，方向不明',movement:'unknown',location:'门外'}],endState:'门外'}),model:'fixture-observer'};
          }
          return {prompt:JSON.stringify({...JSON.parse(mockReview().prompt),timeline:[{start:0,end:15,description:'错误地照抄计划已经进夜店',movement:'enter',location:'夜店'}]}),model:'fixture-judge'};
        };
        const job=await fixture.service.create({prompt:'街头战斗后走向夜店入口',targetSeconds:45,plan,reviewEachSegment:false},'blind-judge');
        await fixture.service.action(job.id,'resume');await fixture.service.waitForIdle(job.id);
        const saved=await fixture.service.getJob(job.id);
        assert.equal(saved.segments[0].storyboardReview?.verdict,'uncertain');assert.equal(saved.segments[0].storyboardReview?.observationModel,'fixture-observer');
        assert.match(saved.segments[0].storyboardReview!.timeline[0].description,/实际可见/);assert.equal(fixture.calls.length,1);assert.equal(seen.length,2);
      }finally{await fixture.close();}
    });
    await t.test('legacy task 408 dialogue is sanitized and missing director speech is automatically repaired before a new attempt', async () => {
      const regression = JSON.parse(await fs.readFile(new URL('./fixtures/h3-dialogue-408.json', import.meta.url), 'utf8'));
      const line = '我而家系广州，我需要三百人仔買飞返香港，salute';
      const spokenPlan = { ...plan, segments: plan.segments.map((segment, index) => index === 0 ? { ...segment, prompt: regression.rendered } : segment) };
      for (const missing of [false, true]) {
        const fixture = makeFixture(root);
        try {
          await fixture.service.init();
          const review = fixture.deps.chat;
          fixture.deps.chat = async (system, user, tokens) => system.includes('长视频分镜导演') ? { prompt: JSON.stringify({ prompt: missing ? regression.rendered.replace(/<d \[Cantonese\]>[\s\S]*?<\/d>/, '') : regression.rendered }), model: 'fixture-director' } : review(system, user, tokens);
          const job = await fixture.service.create({ prompt: '粤语自拍连线', targetSeconds: 45, plan: spokenPlan, direction: { preset: 'ridley_scott', strength: 'strong', shotReconstruction: true } }, `dialogue-408-${missing}`);
          await fixture.service.action(job.id, 'resume'); await fixture.service.waitForIdle(job.id);
          const saved = await fixture.service.getJob(job.id);
          assert.notEqual(saved.status, 'failed', saved.error || '');
          assert.equal(fixture.calls.length, 1, 'corrected dialogue submits exactly one new attempt');
          const submitted = fixture.calls[0].prompt;
          assert.equal(submitted.split(line).length - 1, 1);
          assert.ok(/<d>\[Cantonese\]\s*我而家系广州，我需要三百人仔買飞返香港，salute<\/d>/.test(submitted));
          assert.doesNotMatch(submitted, /对白硬性规则|逐字台词校验清单|<d \[/);
          if (missing) assert.match(submitted, /全片身份与风格约束/);
          else assert.ok(submitted.trimEnd().endsWith('non_diegetic_music:\nN/A'));
        } finally { await fixture.close(); }
      }
    });
    await t.test('director and texture survive manual-plan storage and reach generation body',async()=>{
      const fixture=makeFixture(root);
      try{
        await fixture.service.init();const review=fixture.deps.chat;
        fixture.deps.chat=async(system,user,tokens)=>system.includes('长视频分镜导演')?{prompt:JSON.stringify({prompt:'detailed_description: [Shot 1] 0–15秒，用宏大工业空间远景展示下舱和走向夜店入口，机位在门外一侧，侧跟仅由人物行走触发。无对白。'}),model:'fixture-director'}:review(system,user,tokens);
        const job=await fixture.service.create({prompt:'街头后入夜店',targetSeconds:45,plan,direction:{preset:'ridley_scott',strength:'strong',shotReconstruction:true,stylePreset:'hk_film_1980s'}},'direction-body');
        await fixture.service.action(job.id,'resume');await fixture.service.waitForIdle(job.id);
        const saved=await fixture.service.getJob(job.id);assert.equal(saved.direction?.preset,'ridley_scott');assert.equal(saved.direction?.shotReconstruction,true);
        assert.match(fixture.calls[0].prompt,/Live-action 1980s Hong Kong period drama/);assert.match(fixture.calls[0].prompt,/侧跟仅由人物行走触发/);assert.doesNotMatch(fixture.calls[0].prompt,/对白硬性规则|逐字台词校验清单|Dialogue: none/);assert.ok(saved.segments[0].directedPrompt);
      }finally{await fixture.close();}
    });
    await t.test('the H3 chain (manifest → shot plan → style) runs per segment and its output is submitted', async () => {
      const fixture = makeFixture(root);
      const seen: Array<Parameters<NonNullable<LongVideoDependencies['h3Optimize']>>[0]> = [];
      try {
        await fixture.service.init();
        fixture.deps.h3Optimize = async input => {
          seen.push(input);
          return {
            prompt: `summary: 第${seen.length}段的 H3 简述\nnon_diegetic_music:\nN/A`,
            warning: '正文没有引用 <Subject 1>',
            provider: 'chat_h3_style',
            model: 'fixture-h3',
            shotPlan: '00:00.000 【固定镜头】 人物在街头',
          };
        };
        const job = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan, reviewEachSegment: false }, 'h3-chain');
        await fixture.service.action(job.id, 'resume'); await fixture.service.waitForIdle(job.id);
        const saved = await fixture.service.getJob(job.id);
        assert.equal(saved.status, 'completed', saved.error);
        assert.equal(seen.length, 3, 'every segment must run the chain, not only the first');
        assert.deepEqual(seen.map(input => input.durationSeconds), [15, 15, 15]);
        assert.ok(seen.every(input => input.aspectRatio));
        assert.match(seen[0].prompt, /街头战斗后走向夜店入口/);
        assert.match(seen[0].prompt, /全片身份与风格约束/);
        assert.equal(fixture.calls.length, 3);
        assert.ok(fixture.calls[0].prompt.startsWith('summary: 第1段的 H3 简述'), 'the optimized prompt must replace the plan prompt');
        assert.ok(fixture.calls[0].prompt.includes('承接起点') === false, 'first segment has no predecessor state');
        assert.equal(seen[1].referenceImageUrls[0], saved.segments[0].endFrameUrl, 'the chain receives the real continuity frame');
        assert.equal(saved.segments[0].optimizeProvider, 'chat_h3_style');
        assert.equal(saved.segments[0].optimizeWarning, '正文没有引用 <Subject 1>');
        assert.equal(saved.segments[0].shotPlan, '00:00.000 【固定镜头】 人物在街头');
      } finally { await fixture.close(); }
    });
    await t.test('a reverted H3 optimization stops before any video submission', async () => {
      const fixture = makeFixture(root);
      try {
        await fixture.service.init();
        fixture.deps.h3Optimize = async () => ({ prompt: 'raw plan prompt', reverted: true, warning: '优化结果丢失参考标签：<Picture 1>' });
        const job = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan }, 'h3-reverted');
        await fixture.service.action(job.id, 'resume'); await fixture.service.waitForIdle(job.id);
        const saved = await fixture.service.getJob(job.id);
        assert.equal(saved.status, 'failed');
        assert.match(saved.error!, /H3 优化退回了原稿/);
        assert.match(saved.error!, /Picture 1/);
        assert.equal(saved.segments[0].status, 'failed');
        assert.match(saved.segments[0].error!, /H3 优化退回了原稿/);
        assert.equal(fixture.calls.length, 0, 'a reverted optimization must never reach the paid video call');
      } finally { await fixture.close(); }
    });
    await t.test('continuous mode pauses on uncertain inspection; failed attempts retry only through an explicit new generation', async () => {
      const fixture = makeFixture(root);
      try {
        await fixture.service.init();
        fixture.deps.chat = async () => ({ prompt: JSON.stringify({ endState: '回到了街头', issues: ['计划夜店结尾，末帧却在街头'], nextPrompt: '' }), model: 'fixture-chat' });
        const job = await fixture.service.create({ prompt: '故事', targetSeconds: 45, plan, reviewEachSegment: false }, 'uncertainty-retry-key');
        await fixture.service.action(job.id, 'resume'); await fixture.service.waitForIdle(job.id);
        assert.equal((await fixture.service.getJob(job.id)).status, 'review');
        assert.equal(fixture.calls.length, 1);
        await fixture.service.action(job.id, 'retry', { index: 1 }); await fixture.service.waitForIdle(job.id);
        const retried = await fixture.service.getJob(job.id);
        assert.equal(fixture.calls.length, 2);
        assert.equal(retried.segments[0].attempt, 2);
        assert.deepEqual(retried.segments[0].previousGenerationIds, [1]);
        assert.notEqual(fixture.calls[0].idempotencyKey, fixture.calls[1].idempotencyKey);
      } finally { await fixture.close(); }
    });
    await t.test('the inspected end frame matches assembly when video PTS begins after the audio timeline', async () => {
      const offset = path.join(root, 'offset.mp4');
      await execute(process.env.FFMPEG_PATH || 'ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=24:d=2', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-vf', "drawbox=color=blue:t=fill:enable='gte(n,47)',setpts=PTS+2/TB", '-fps_mode', 'passthrough', '-frames:v', '48', '-t', '4', '-c:v', 'libx264', '-c:a', 'aac', offset]);
      const segment = validateLongVideoPlan(plan, [15, 15, 15]).segments[0];
      segment.sourcePath = 'offset.mp4'; segment.trimEnd = 2; segment.status = 'accepted';
      const evidence = await inspectLongVideoSegment(root, 'pts-case', segment);
      const rgb = await execute(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-i', resolveLongVideoMedia(root, evidence.endFrameUrl.slice('/media/'.length)), '-vf', 'scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer' });
      assert.ok(rgb.stdout[2] > 180 && rgb.stdout[0] < 60, 'the inspected end must be the single blue final frame, not an earlier red frame');
      const output = await assembleLongVideo(root, { id: 'pts-render', segments: [segment] } as LongVideoJob);
      const renderedRgb = await execute(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-ss', String(output.seconds - 1 / 24), '-i', resolveLongVideoMedia(root, output.path), '-vf', 'scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer' });
      assert.equal(output.frames, 48);
      assert.ok(renderedRgb.stdout[2] > 180 && renderedRgb.stdout[0] < 60, 'the assembled end must preserve the same blue final frame');
    });
    await t.test('assembly keeps exactly inspected frames, including a subsecond cut, and refuses unreadable sources', async () => {
      const segments = validateLongVideoPlan(plan, [15, 15, 15]).segments;
      for (const segment of segments) { segment.sourcePath = 'source.mp4'; segment.status = 'accepted'; }
      segments[2].trimEnd = 262 / 24;
      const output = await assembleLongVideo(root, { id: 'exact-edit', segments } as LongVideoJob);
      assert.equal(output.frames, 982);
      assert.ok(Math.abs(output.seconds - 982 / 24) < 0.00001);
      segments[0].sourcePath = '../outside.mp4';
      await assert.rejects(() => assembleLongVideo(root, { id: 'invalid-edit', segments } as LongVideoJob), /路径无效/);
    });
    await t.test('post-processing keeps the exact timeline: grade preserves frames, 24→48 doubles them exactly', async () => {
      const segments = validateLongVideoPlan(plan, [15, 15, 15]).segments;
      for (const segment of segments) { segment.sourcePath = 'source.mp4'; segment.status = 'accepted'; }
      segments[2].trimEnd = 262 / 24;
      const graded = await assembleLongVideo(root, { id: 'graded', segments, postProcess: { cinemaGrade: true, outputFps: 24 } } as LongVideoJob);
      assert.equal(graded.frames, 982, '暗角与胶片颗粒不改帧数');
      assert.equal(graded.fps, 24);
      assert.ok(Math.abs(graded.seconds - 982 / 24) < 0.00001);
      // minterpolate 自己会丢尾部若干帧；丢帧会让成片比音轨短并触发精确帧数校验，必须先被修掉。
      const interpolated = await assembleLongVideo(root, { id: 'interpolated', segments, postProcess: { cinemaGrade: true, outputFps: 48 } } as LongVideoJob);
      assert.equal(interpolated.frames, 1964, '24→48 必须精确翻倍');
      assert.equal(interpolated.fps, 48);
      assert.ok(Math.abs(interpolated.seconds - 1964 / 48) < 0.00001);
    });
  } finally {
    // `root` is the verified, uniquely-created test directory, never the project media folder.
    assert.ok(path.isAbsolute(root) && path.basename(root).startsWith('grokmaker-long-video-'));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('task rename keeps one record per task and deletion only drops the task record', async () => {
  const fixture = makeFixture(os.tmpdir());
  const removed: string[] = [];
  try {
    fixture.deps.removeItems = async jobId => { removed.push(jobId); };
    await fixture.service.init();
    const created = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45, plan }, 'crud-key');
    const renamed = await fixture.service.rename(created.id, { title: '改过的片名' });
    assert.equal(renamed.title, '改过的片名');
    assert.equal((await fixture.service.list())[0].title, '改过的片名');
    await assert.rejects(() => fixture.service.rename(created.id, { title: '   ' }), /任务名称/);
    await assert.rejects(() => fixture.service.rename(created.id, { title: 'x'.repeat(121) }), /任务名称/);
    assert.equal((await fixture.service.getJob(created.id)).title, '改过的片名');
    // 重启后残留的处理中状态同样拒绝删除，避免删掉仍在写入的任务。
    const stranded = await fixture.service.getJob(created.id);
    stranded.status = 'running';
    await fixture.deps.run('UPDATE long_video_jobs SET status=?, payload_json=? WHERE id=?', ['running', JSON.stringify(stranded), created.id]);
    await assert.rejects(() => fixture.service.remove(created.id), /仍在处理中/);
    assert.equal((await fixture.service.list()).length, 1);
    await fixture.deps.run('UPDATE long_video_jobs SET status=?, payload_json=? WHERE id=?', ['paused', JSON.stringify({ ...stranded, status: 'paused' }), created.id]);
    assert.deepEqual(await fixture.service.remove(created.id), { id: created.id, title: '改过的片名' });
    assert.deepEqual(removed, [created.id]);
    assert.equal((await fixture.service.list()).length, 0);
    await assert.rejects(() => fixture.service.getJob(created.id), /长视频任务不存在/);
  } finally { await fixture.close(); }
});

test('a running task refuses rename and deletion until the worker settles', async () => {
  const fixture = makeFixture(os.tmpdir());
  let release!: () => void;
  try {
    await fixture.service.init();
    fixture.deps.chat = async () => { await new Promise<void>(resolve => { release = resolve; }); return { prompt: JSON.stringify(plan), model: 'fixture-planner' }; };
    const created = await fixture.service.create({ prompt: '完整故事', targetSeconds: 45 }, 'busy-key');
    while (!release) await new Promise(resolve => setTimeout(resolve, 1));
    await assert.rejects(() => fixture.service.rename(created.id, { title: '处理中改名' }), /正在处理/);
    await assert.rejects(() => fixture.service.remove(created.id), /正在处理/);
    release();
    await fixture.service.waitForIdle(created.id);
    const renamed = await fixture.service.rename(created.id, { title: '处理结束再改名' });
    assert.equal(renamed.title, '处理结束再改名');
    assert.equal(renamed.segments.length, 3);
  } finally { release?.(); await fixture.close(); }
});

test('long video freezes prototypes, preserves voice slots as continuity pictures shift, and requires listening', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-character-long-'));
  const fixture = makeFixture(root);
  try {
    await execute('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=gray:s=64x64:r=24:d=15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(root, 'source.mp4')]);
    await execute('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', path.join(root, 'source.mp4'), '-frames:v', '1', path.join(root, 'portrait.jpg')]);
    const characters = Array.from({ length: 3 }, (_, index) => ({ id: `person-${index}`, name: `固定人物${index}`, description: `各自身份${index}${index === 0 ? '，广东人' : '，四川人'}`,  imageUrl: `/media/portrait-${index}.jpg`, audioUrl: `/media/voice-${index}.wav`, updatedAt: '2026-10-02' }));
    for (let index = 0; index < 3; index++) await fs.copyFile(path.join(root, 'portrait.jpg'), path.join(root, `portrait-${index}.jpg`));
    fixture.deps.characters = async () => characters;
    await fixture.service.init();
    const dialoguePlan = { ...plan, segments: plan.segments.slice(0, 2).map(segment => ({ ...segment, prompt: `${segment.prompt}\n固定人物0 (S1)说：“保持警戒。”\n固定人物1 (S2)说：“我们继续。”` })) };
    const created = await fixture.service.create({ prompt: '三位人物进入洞穴', targetSeconds: 30, resolution: '768p', reviewEachSegment: false, characterIds: characters.map(character => character.id), plan: dialoguePlan }, 'character-long-key');
    characters[0].name = '后续改变';
    await fixture.service.action(created.id, 'resume');
    await fixture.service.waitForIdle(created.id);
    let job = await fixture.service.getJob(created.id);
    assert.equal(job.status, 'review');
    assert.equal(job.characters?.[0].name, '固定人物0');
    assert.match(job.segments[0].reviewNotes.join('\n'), /没有听音/);
    assert.deepEqual(fixture.calls[0].character_context?.bindings.map(binding => [binding.imageNumber, binding.audioNumber]), [[1, 1], [2, 2], [3, 3]]);
    assert.equal(fixture.calls[0].resolution, '768p');
    assert.equal(fixture.calls[0].prompt.includes('图1是上一段实际末帧'), false);
    await fixture.service.action(created.id, 'accept', { index: 1 });
    await fixture.service.action(created.id, 'resume');
    await fixture.service.waitForIdle(created.id);
    job = await fixture.service.getJob(created.id);
    assert.equal(fixture.calls[1].reference_image_urls[0], job.segments[0].endFrameUrl);
    assert.deepEqual(fixture.calls[1].character_context?.bindings.map(binding => [binding.imageNumber, binding.audioNumber]), [[2, 1], [3, 2], [4, 3]]);
    assert.deepEqual(fixture.calls[1].reference_audio_urls, fixture.calls[0].reference_audio_urls);
    assert.match(fixture.calls[1].prompt, /人物“固定人物0”.*<Picture 2>.*<Audio 1>/);
    for (const call of fixture.calls) {
      assert.ok(call.prompt.includes('固定人物0 (S1)说：<d>[Cantonese] 保持警戒。</d>'));
      assert.ok(call.prompt.includes('固定人物1 (S2)说：<d>[Chinese] 我们继续。</d>'));
    }
  } finally {
    await fixture.close();
    assert.ok(path.isAbsolute(root) && path.basename(root).startsWith('grokmaker-character-long-'));
    await fs.rm(root, { recursive: true, force: true });
  }
});
