import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createSceneProfileService } from '../server/scene-profiles.js';
import { createCharacterProfileService } from '../server/character-profiles.js';
import { compileCharacterReferences } from '../shared/character-profiles.js';
import test from 'node:test';
import sqlite3 from 'sqlite3';
import { createLongVideoService, validateLongVideoPlan, longVideoReferenceUrls, longVideoContinuityDirective, type LongVideoDependencies } from '../server/long-video-jobs.js';
import { storyboardFingerprint } from '../server/long-video-storyboard.js';
import { longVideoCharacters, longVideoSceneSetting, type LongVideoJob } from '../shared/long-video.js';

// 计划阶段的推导产物（人物设定、场景固化）都是可选的：旧任务没有它们，
// 模型没返回时也不阻断计划，但一旦存在就必须真正进入提交的提示词。
const basePlan = { title: '空座', visualAnchor: '两位宇航员', segments: [
  { title: '接近', scene: 'cave', startScene: 'cave', prompt: '在洞外发现入口', startState: '洞外', endState: '入口前' },
  { title: '进入', scene: 'cave', startScene: 'cave', prompt: '进入洞内发现空座', startState: '入口前', endState: '洞内' },
] };
const castPlan = { ...basePlan, cast: [
  { name: '领航员', role: 'lead' as const, appearance: '短发，米白宇航服，肩章深蓝', voice: '女声，偏慢', firstSegment: 1 },
  { name: '工程师', role: 'supporting' as const, appearance: '络腮胡，橙色连体工装' },
], scenes: [
  { id: 'cave', description: '洞外黄昏，橙色天光从左侧洞口斜射，沙地有细碎石块', firstSegment: 1 },
] };
function makeFixture() {
  const db = new sqlite3.Database(':memory:');
  const calls: Parameters<LongVideoDependencies['createGeneration']>[0][] = [];
  const keys = new Map<string, number>();
  const records = new Map<number, { id: number; status: string; assets: Array<{ id: number; generation_id: number; kind: string; status: string; local_path: string }> }>();
  const deps: LongVideoDependencies = {
    mediaRoot: os.tmpdir(),
    run: (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function done(error) { if (error) reject(error); else resolve({ changes: this.changes }); })),
    get: <T>(sql: string, params: unknown[] = []) => new Promise<T | undefined>((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row as T | undefined))),
    all: <T>(sql: string, params: unknown[] = []) => new Promise<T[]>((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows as T[]))),
    binding: () => ({ providerId: 12, providerName: 'Fixture', baseUrl: 'https://fixture.invalid', modelId: 'fixture-h3', family: 'autodl' }),
    chat: async () => { throw new Error('手工计划不得调用 Chat'); },
    createGeneration: async input => {
      const old = keys.get(input.idempotencyKey);
      if (old) return { id: old };
      const id = calls.length + 1;
      calls.push(input); keys.set(input.idempotencyKey, id);
      records.set(id, { id, status: 'completed', assets: [{ id: id * 10, generation_id: id, kind: 'video', status: 'ready', local_path: 'source.mp4' }] });
      return { id };
    },
    generation: async id => records.get(id),
    asset: async id => [...records.values()].flatMap(record => record.assets).find(asset => asset.id === id),
    recoverGeneration: async key => keys.get(key),
    respondError: () => {}, idempotencyKey: () => null, pollIntervalMs: 2,
  };
  const service = createLongVideoService(deps);
  return { deps, service, calls, close: () => new Promise<void>((resolve, reject) => db.close(error => error ? reject(error) : resolve())) };
}
const profiles = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `00000000-0000-4000-8000-00000000000${index}`, name: `人物${index}`, description: '设定', imageUrl: '/media/characters/x.jpg', updatedAt: '2026-10-08' }));

test('planner output keeps cast and scenes, and tolerates a model that returns neither', () => {
  const derived = validateLongVideoPlan(castPlan, [15, 15]);
  assert.deepEqual(derived.cast?.map(member => member.name), ['领航员', '工程师']);
  assert.equal(derived.cast?.[0].role, 'lead');
  assert.equal(derived.cast?.[0].voice, '女声，偏慢');
  assert.equal(derived.cast?.[1].role, 'supporting');
  assert.deepEqual(derived.scenes?.map(scene => scene.id), ['cave']);
  const forged = validateLongVideoPlan({ ...castPlan, scenes: [{ ...castPlan.scenes[0], library: { imageUrl: 'https://untrusted.invalid/scene.png' } }] }, [15, 15]);
  assert.equal(forged.scenes?.[0].library, undefined, '模型和手工计划不能绕过场景库解析注入图片快照');
  const plain = validateLongVideoPlan(basePlan, [15, 15]);
  assert.equal(plain.cast, undefined);
  assert.equal(plain.scenes, undefined);
  // 单条写法坏了不能连带废掉整份计划，其余条目照常保留。
  const partial = validateLongVideoPlan({ ...castPlan, cast: [{ name: '没有外貌' }, { name: '留影者', appearance: '黑衣' }], scenes: [{ id: 'cave', description: '' }, { id: 'lab', description: '白色实验室' }] }, [15, 15]);
  assert.deepEqual(partial.cast?.map(member => member.name), ['留影者']);
  assert.deepEqual(partial.scenes?.map(scene => scene.id), ['lab']);
  assert.throws(() => validateLongVideoPlan({ ...castPlan, cast: {} }, [15, 15]), /人物列表必须是数组/);
  assert.throws(() => validateLongVideoPlan({ ...castPlan, scenes: 'cave' }, [15, 15]), /场景列表必须是数组/);
});

test('scene settings are task-scoped and only resolve an exact scene identifier', () => {
  const job = { scenes: [{ id: 'cave', description: '洞外黄昏橙光' }] } as unknown as LongVideoJob;
  assert.equal(longVideoSceneSetting(job, 'cave'), '洞外黄昏橙光');
  assert.equal(longVideoSceneSetting(job, 'Cave'), '', '标识必须逐字相同，不做大小写或模糊匹配');
  assert.equal(longVideoSceneSetting(job, 'street'), '');
  assert.equal(longVideoSceneSetting({} as LongVideoJob, 'cave'), '', '旧任务没有场景固化，按缺省读取');
});

test('a frozen scene setting reaches the submitted segment prompt, and a job without scenes keeps the old body', async () => {
  const fixture = makeFixture();
  try {
    await fixture.service.init();
    const job = await fixture.service.create({ prompt: '进入洞穴', targetSeconds: 30, plan: castPlan }, 'cast-scenes');
    assert.equal(job.status, 'draft');
    await fixture.service.action(job.id, 'resume');
    await fixture.service.waitForIdle(job.id);
    assert.equal(fixture.calls.length, 1, '第一段只提交一次');
    assert.match(fixture.calls[0].prompt, /领航员：短发，米白宇航服，肩章深蓝；声音：女声，偏慢/, '人物文字设定不需要先建档即可进入实际请求');
    assert.match(fixture.calls[0].prompt, /本段场景设定（与其它同场景段落共用，不得改写）：洞外黄昏，橙色天光从左侧洞口斜射/);
    assert.match(fixture.calls[0].prompt, /全片身份与风格约束/, '场景固化追加在身份约束之后，不替换原有正文');
    const plain = await fixture.service.create({ prompt: '没有推导结果的故事', targetSeconds: 30, plan: basePlan }, 'no-scenes');
    await fixture.service.action(plain.id, 'resume');
    await fixture.service.waitForIdle(plain.id);
    assert.equal(fixture.calls.length, 2);
    assert.doesNotMatch(fixture.calls[1].prompt, /本段场景设定|固定人物设定/, '旧计划不会凭空多出人物或场景定义');
    fixture.deps.characters = async () => [{ id: 'bound-person', name: '领航员', description: '长发，深蓝宇航服', updatedAt: '2026-10-10' }];
    const bound = await fixture.service.create({ prompt: '走进洞穴', targetSeconds: 30, characterIds: ['bound-person'], plan: { ...castPlan, scenes: [...castPlan.scenes, { id: 'outside', description: '红色沙漠' }], segments: [{ ...basePlan.segments[0], startScene: 'outside' }, basePlan.segments[1]] } }, 'bound-settings');
    await fixture.service.action(bound.id, 'resume');
    await fixture.service.waitForIdle(bound.id);
    assert.equal(fixture.calls.length, 3);
    assert.match(fixture.calls[2].prompt, /领航员.*长发，深蓝宇航服/s, '同名人物以用户选定的原型为准');
    assert.doesNotMatch(fixture.calls[2].prompt, /短发，米白宇航服/, '推导草稿不得与人物原型冲突');
    assert.match(fixture.calls[2].prompt, /起始场景设定：红色沙漠/, '跨场景片段同时保留起点和终点的固定描述');
  } finally { await fixture.close(); }
});

test('a derived character becomes a task snapshot only before the first segment is submitted', async () => {
  const fixture = makeFixture();
  try {
    await fixture.service.init();
    // 真实的人物服务按 id 解析快照，未被选中原型不会进入任务。
    fixture.deps.characters = async ids => profiles(9).filter(profile => Array.isArray(ids) && ids.includes(profile.id));
    const job = await fixture.service.create({ prompt: '进入洞穴', targetSeconds: 30, plan: castPlan }, 'bind-character');
    assert.deepEqual(job.characters, [], '创建时没有选原型，人物快照是空的');
    const bound = await fixture.service.bindCharacter(job.id, profiles(9)[0].id);
    assert.equal(bound.characters?.length, 1);
    assert.equal(bound.characters?.[0].name, '人物0');
    // 重复绑定同一个原型是幂等的，不会在人物快照里出现两份。
    assert.equal((await fixture.service.bindCharacter(job.id, profiles(9)[0].id)).characters?.length, 1);
    for (let index = 1; index < 6; index++) await fixture.service.bindCharacter(job.id, profiles(9)[index].id);
    assert.equal((await fixture.service.bindCharacter(job.id, profiles(9)[6].id)).characters?.length, 7);
    await assert.rejects(() => fixture.service.bindCharacter(job.id, profiles(9)[7].id), /最多绑定 7 个人物原型/);
    await assert.rejects(() => fixture.service.bindCharacter(job.id, 'not-an-id'), /人物原型不存在/, '解析不到原型时不能把 undefined 写进人物快照');
    await assert.rejects(() => fixture.service.bindCharacter(job.id, ''), /请选择要绑定的人物原型/);
    await fixture.service.action(job.id, 'resume');
    await fixture.service.waitForIdle(job.id);
    assert.equal(fixture.calls.length, 1);
    await assert.rejects(() => fixture.service.bindCharacter(job.id, profiles(9)[0].id), /人物快照不能再改/);
  } finally { await fixture.close(); }
});

test('per-segment image and audio selections reach both arrays and character context, and survive branching', async () => {
  const fixture = makeFixture();
  const characters = [
    { id: 'a', name: '阿岚', description: '蓝色工装', imageUrl: '/media/a.png', audioUrl: '/media/a.wav', updatedAt: 'today' },
    { id: 'b', name: '阿森', description: '橙色工装', imageUrl: '/media/b.png', audioUrl: '/media/b.wav', updatedAt: 'today' },
  ];
  fixture.deps.characters = async () => characters;
  try {
    await fixture.service.init();
    const job = await fixture.service.create({ prompt: '两人探索洞穴', targetSeconds: 30, characterIds: ['a', 'b'], plan: basePlan }, 'selection');
    assert.deepEqual(longVideoCharacters(job, job.segments[0]), characters, '旧任务默认沿用全部素材');
    await assert.rejects(() => fixture.service.updateSegment(structuredClone(job), 0, { characterImageIds: ['unknown'] }), /任务快照/);
    await assert.rejects(() => fixture.service.updateSegment(structuredClone(job), 0, { characterAudioIds: ['a', 'a'] }), /不重复/);
    await assert.rejects(() => fixture.service.updateSegment(structuredClone(job), 0, { characterImageIds: null } as never), /ID 数组/);
    const unconfirmed = structuredClone(job); unconfirmed.segments[0].status = 'failed';
    await assert.rejects(() => fixture.service.updateSegment(unconfirmed, 0, { characterImageIds: [] }), /已经提交/, '没有返回 generation ID 的未知提交同样锁定素材');
    const selected = await fixture.service.updateSegment(await fixture.service.getJob(job.id), 0, { characterImageIds: ['b'], characterAudioIds: ['a'] });
    const redo = await fixture.service.redo(job.id, 'selected-redo');
    const branch = await fixture.service.branch(job.id, 1, 'selected-branch');
    assert.deepEqual(redo.segments[0].characterImageIds, ['b']);
    assert.deepEqual(branch.segments[0].characterAudioIds, ['a']);
    assert.deepEqual((await fixture.service.getJob(job.id)).characters, characters, '按段选择不能改写任务快照');
    await fixture.service.action(job.id, 'resume'); await fixture.service.waitForIdle(job.id);
    const input = fixture.calls[0];
    assert.deepEqual(input.reference_image_urls, ['/media/b.png']);
    assert.deepEqual(input.reference_audio_urls, ['/media/a.wav']);
    assert.deepEqual(input.character_context?.bindings, [{ id: 'a', name: '阿岚', audioNumber: 1 }, { id: 'b', name: '阿森', imageNumber: 1 }]);
    assert.equal(input.character_context?.profiles[0].imageUrl, undefined, '关闭的图片不能经人物上下文重新进入优化器');
    assert.equal(input.character_context?.profiles[1].audioUrl, undefined);
    assert.match(input.prompt, /人物“阿岚”.*<Audio 1>/);
    assert.match(input.prompt, /人物“阿森”.*<Picture 1>/);
    await assert.rejects(async () => fixture.service.updateSegment(await fixture.service.getJob(job.id), 0, { characterImageIds: [] }), /已经提交/);
    const empty = await fixture.service.updateSegment(await fixture.service.getJob(branch.id), 0, { characterImageIds: [], characterAudioIds: [] });
    assert.deepEqual(longVideoCharacters(empty, empty.segments[0]).map(character => [character.id, character.imageUrl, character.audioUrl]), [['a', undefined, undefined], ['b', undefined, undefined]]);
    await fixture.service.action(empty.id, 'resume'); await fixture.service.waitForIdle(empty.id);
    assert.deepEqual(fixture.calls[1].reference_image_urls, []);
    assert.deepEqual(fixture.calls[1].reference_audio_urls, []);
    assert.deepEqual(fixture.calls[1].character_context?.profiles.map(profile => [profile.id, profile.imageUrl, profile.audioUrl]), [['a', undefined, undefined], ['b', undefined, undefined]]);
    assert.deepEqual(longVideoCharacters(selected, selected.segments[1]), characters, '本段选择不影响下一段的默认值');
  } finally { await fixture.close(); }
});
test('accepted end state reaches the final request after director rewriting without replaying the whole timeline', async () => {
  const fixture = makeFixture();
  try {
    await fixture.service.init();
    const job = await fixture.service.create({ prompt: '进入洞穴', targetSeconds: 30, plan: basePlan, direction: { preset: 'ridley_scott', strength: 'medium', shotReconstruction: false, stylePreset: '' } }, 'actual-continuation');
    const first = job.segments[0];
    first.status = 'accepted'; first.endFrameUrl = '/media/accepted-tail.png';
    first.observedEndState = '头已经伸入洞口，右手撑住岩壁，身体仍在洞外';
    first.storyboardReview = { version: 1, verdict: 'pass', model: 'fixture', checkedAt: 'today', fingerprint: storyboardFingerprint(job, 0), summary: '通过', timeline: [{ start: 0, end: 15, movement: 'approach', location: '洞口', description: '走到洞口，完成接近过程' }], issues: [] };
    job.status = 'paused';
    await fixture.deps.run('UPDATE long_video_jobs SET status=?,payload_json=? WHERE id=?', [job.status, JSON.stringify(job), job.id]);
    let directorInput = '';
    fixture.deps.chat = async (_system, user) => { directorInput = String(user); return { prompt: JSON.stringify({ prompt: '固定镜头，人物继续进入洞内发现空座。' }), model: 'fixture-director' }; };
    await fixture.service.action(job.id, 'resume'); await fixture.service.waitForIdle(job.id);
    assert.equal(fixture.calls.length, 1, '已接受前段不重新提交');
    assert.deepEqual(fixture.calls[0].reference_image_urls, ['/media/accepted-tail.png']);
    assert.match(directorInput, /头已经伸入洞口/);
    assert.match(fixture.calls[0].prompt, /固定镜头/);
    assert.match(fixture.calls[0].prompt, /头已经伸入洞口，右手撑住岩壁/);
    assert.match(fixture.calls[0].prompt, /不重演前段已经完成的动作/);
    assert.doesNotMatch(fixture.calls[0].prompt, /走到洞口，完成接近过程/, '不复制前段整条事件时间线');
    job.segments[1].transitionMode = 'cut';
    assert.match(longVideoContinuityDirective(job, 1), /允许同场景换机位/);
    job.segments[1].transitionMode = 'scene-change';
    assert.equal(longVideoContinuityDirective(job, 1), '', '换场景不把旧姿态和背景强加到新场景');
    job.segments[1].transitionMode = 'continue'; first.status = 'review';
    assert.equal(longVideoContinuityDirective(job, 1), '', '尚未接受的观察不能进入下段');
  } finally { await fixture.close(); }
});

const sceneImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=';
test('scene library persists edits, validates references, and preserves files on deletion', async () => {
  const fixture = makeFixture();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-scenes-'));
  fixture.deps.mediaRoot = root;
  const characters = createCharacterProfileService(fixture.deps);
  const scenes = createSceneProfileService({ ...fixture.deps, storeImage: characters.storeImage });
  try {
    await scenes.init();
    assert.deepEqual((await scenes.list()).items, []);
    await assert.rejects(() => scenes.save({ name: ' ', description: '客厅' }), /场景名称/);
    await assert.rejects(() => scenes.save({ name: '客厅', description: ' ' }), /场景描述/);
    await assert.rejects(() => scenes.save({ name: '客厅', description: '木地板', imageUrl: 'https://example.com/x.png' }), /不接受外部地址/);
    const profile = await scenes.save({ name: ' 黄昏客厅 ', description: '沙发在左，窗在右，暖色木地板', imageUrl: sceneImage });
    assert.match(profile.imageUrl!, /^\/media\/characters\/[a-f0-9]{64}\.png$/);
    const frozen = await scenes.snapshot(profile.id);
    const edited = await scenes.save({ description: '夜晚客厅，只有台灯' }, profile.id);
    assert.equal(edited.name, '黄昏客厅');
    assert.equal(edited.imageUrl, frozen.imageUrl);
    assert.equal(frozen.description, '沙发在左，窗在右，暖色木地板');
    const reloaded = createSceneProfileService({ ...fixture.deps, storeImage: characters.storeImage });
    assert.equal((await reloaded.list()).items[0].description, edited.description, '重新创建服务后仍从数据库读回设定');
    await scenes.remove(profile.id);
    await assert.rejects(() => scenes.get(profile.id), /场景不存在/);
    await fs.access(path.join(root, frozen.imageUrl!.slice('/media/'.length)));
  } finally { await fixture.close(); assert.equal(path.dirname(root), os.tmpdir()); await fs.rm(root, { recursive: true, force: true }); }
});

test('scene snapshots are reused across jobs, survive library edits/deletion and reach the real submission contract', async () => {
  const fixture = makeFixture();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-scenes-'));
  fixture.deps.mediaRoot = root;
  const characters = createCharacterProfileService(fixture.deps);
  const scenes = createSceneProfileService({ ...fixture.deps, storeImage: characters.storeImage });
  fixture.deps.scene = scenes.snapshot;
  try {
    await scenes.init(); await fixture.service.init();
    const profile = await scenes.save({ name: '洞穴空座', description: '琥珀色洞穴，空座固定在右侧石壁', imageUrl: sceneImage });
    const first = await fixture.service.create({ prompt: '进入洞穴', targetSeconds: 30, plan: castPlan }, 'scene-first');
    const second = await fixture.service.create({ prompt: '重访洞穴', targetSeconds: 30, plan: castPlan }, 'scene-second');
    await assert.rejects(() => fixture.service.bindScene(first.id, 'not-used', profile.id), /没有用于任何片段/);
    await fixture.service.bindScene(first.id, 'cave', profile.id);
    await fixture.service.bindScene(second.id, 'cave', profile.id);
    const repeated = await fixture.service.bindScene(first.id, 'cave', profile.id);
    assert.equal(repeated.scenes?.length, 1, '重复选用不产生重复场景');
    await scenes.save({ description: '蓝光洞穴，空座移到左侧' }, profile.id);
    assert.equal((await fixture.service.getJob(first.id)).scenes?.[0].description, profile.description);
    await fixture.service.bindScene(second.id, 'cave', profile.id);
    assert.match((await fixture.service.getJob(second.id)).scenes![0].description, /蓝光/);
    await scenes.remove(profile.id);
    const redo = await fixture.service.redo(first.id, 'scene-redo');
    const branch = await fixture.service.branch(first.id, 1, 'scene-branch');
    assert.deepEqual(redo.scenes?.[0].library, repeated.scenes?.[0].library);
    assert.deepEqual(branch.scenes?.[0].library, repeated.scenes?.[0].library);
    await fixture.service.action(first.id, 'resume'); await fixture.service.waitForIdle(first.id);
    assert.equal(fixture.calls.length, 1);
    assert.deepEqual(fixture.calls[0].reference_image_urls, [profile.imageUrl]);
    assert.match(fixture.calls[0].prompt, /<Picture 1> 是场景“cave”的环境参考/);
    assert.match(fixture.calls[0].prompt, /琥珀色洞穴，空座固定在右侧石壁/);
    assert.doesNotMatch(fixture.calls[0].prompt, /蓝光洞穴/);
    await assert.rejects(() => fixture.service.bindScene(first.id, 'cave', profile.id), /场景设定已固定/);
  } finally { await fixture.close(); assert.equal(path.dirname(root), os.tmpdir()); await fs.rm(root, { recursive: true, force: true }); }
});

test('scene pictures keep the true continuation frame, do not carry old backgrounds across a cut, and leave seven character slots', () => {
  const job = { scenes: [{ id: 'cave', description: '洞穴', library: { id: 'profile', name: '洞穴', description: '洞穴', imageUrl: '/media/cave.png', updatedAt: 'now' } }], segments: [
    { scene: 'cave', status: 'accepted', endFrameUrl: '/media/end.jpg' },
    { scene: 'cave', startScene: 'cave', transitionMode: 'continue' },
  ] } as LongVideoJob;
  assert.deepEqual(longVideoReferenceUrls(job, 0), ['/media/cave.png']);
  assert.deepEqual(longVideoReferenceUrls(job, 1), ['/media/end.jpg', '/media/cave.png']);
  const compiled = compileCharacterReferences(profiles(7).map((profile, index) => ({ ...profile, imageUrl: `/media/person-${index}.png` })), longVideoReferenceUrls(job, 1));
  assert.equal(compiled.imageUrls.length, 9);
  assert.equal(compiled.bindings[0].imageNumber, 3);
  job.segments[1].transitionMode = 'cut';
  assert.deepEqual(longVideoReferenceUrls(job, 1), ['/media/cave.png']);
  job.segments[1].transitionMode = 'scene-change';
  assert.deepEqual(longVideoReferenceUrls(job, 1), ['/media/cave.png']);
});
