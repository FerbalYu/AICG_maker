import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sqlite3 from 'sqlite3';
import {
  parseVideoContinuationMode,
  videoContinuationAnchorNote,
  videoContinuationDirective,
} from '../shared/video-continuation.js';
import {
  extractContinuationContactSheet,
  extractContinuationLastFrame,
  prepareContinuationAsset,
} from '../server/video-continuation.js';
import {
  buildH3SubjectSeed,
  parseH3SubjectExtraction,
  renderH3RetentionAnalysis,
  renderH3SubjectDefinitions,
} from '../server/h3-subject-manifest.js';
import { compileMvProductionBrief, type MvProductionInput, type MvProductionProse } from '../server/mv-production-brief.js';
import {
  createLongVideoService,
  longVideoContinuityDirective,
  longVideoReferenceUrls,
  type LongVideoDependencies,
} from '../server/long-video-jobs.js';
import { storyboardFingerprint } from '../server/long-video-storyboard.js';
import type { LongVideoJob } from '../shared/long-video.js';

const execute = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';

async function imageDims(file: string) {
  const { stdout } = await execute(process.env.FFPROBE_PATH || 'ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file,
  ]);
  const [w, h] = String(stdout).trim().split(',').map(Number);
  return { width: w, height: h };
}

async function makeTestVideo(file: string, duration = 4.5) {
  await execute(ffmpeg, [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=24:duration=${duration}`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=' + duration,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file,
  ]);
  return file;
}

test('三档接帧解析与提示词合同：合图占非首帧位并写明 H3 禁令，人物走 <Subject X>', () => {
  assert.equal(parseVideoContinuationMode(undefined), 'last_frame');
  assert.equal(parseVideoContinuationMode('contact_sheet'), 'contact_sheet');
  assert.equal(parseVideoContinuationMode('none'), 'none');
  assert.throws(() => parseVideoContinuationMode('turn_video'), /接帧方式无效/);
  assert.equal(videoContinuationDirective('none'), '');
  for (const mode of ['last_frame', 'contact_sheet'] as const) {
    for (const lang of ['zh', 'en'] as const) {
      const directive = videoContinuationDirective(mode, { pictureNumber: 2, lang });
      const note = videoContinuationAnchorNote(mode, { lang });
      assert.ok(note.length <= 200, `anchor note too long: ${note.length}`);
      assert.ok(directive.includes('<Subject'));
      assert.doesNotMatch(directive, /TURN_|@Video|videos\[\]/);
    }
  }
  const zhSheet = videoContinuationDirective('contact_sheet', { pictureNumber: 2 });
  assert.match(zhSheet, /<Picture 2>/);
  assert.match(zhSheet, /禁止作为 <Picture 1> 首帧/);
  assert.match(zhSheet, /人眼核对/);
  assert.match(zhSheet, /网格线/);
  assert.match(videoContinuationDirective('last_frame', { pictureNumber: 1 }), /指定为本段 \[Shot 1\] 的首帧/);
});

test('H3 素材清单：anchorPictureNotes 预置锚点不定义 Subject，模型也不能把它 attach 进主体', () => {
  const context = {
    prompt: '接着演',
    referenceImageUrls: ['/media/sheet.jpg', '/media/actor-a.jpg', '/media/prop.jpg'],
    anchorPictureNotes: { 1: videoContinuationAnchorNote('contact_sheet') },
  };
  const characters = [{ name: '小林', description: '黑发青年', imageNumber: 2 }];
  const seed = buildH3SubjectSeed(context, characters);
  assert.deepEqual(seed.unresolvedPictures, ['<Picture 3>']);
  assert.deepEqual(seed.anchors.map(anchor => anchor.tag), ['<Picture 1>']);
  // 模型试图把锚点 1 塞进新主体、attach 到已有主体都会被忽略；未归属的 3 仍可正常 attach。
  const parsed = parseH3SubjectExtraction(JSON.stringify({
    subjects: [{ name: '假主体', kind: 'environment', pictures: [1], identity: '把接触表当场景', retention: 'fully_preserved' }],
    attach: [{ attach_to: '<Subject 1>', pictures: [1, 3] }],
    anchors: [],
  }), seed);
  assert.ok(parsed);
  assert.equal(parsed!.subjects.length, 1);
  assert.deepEqual(parsed!.subjects[0].pictures.sort(), ['<Picture 2>', '<Picture 3>']);
  assert.deepEqual(parsed!.anchors.map(anchor => anchor.tag), ['<Picture 1>']);
  const defs = renderH3SubjectDefinitions(parsed!, 'cjk');
  assert.match(defs, /<Subject 1>.*<Picture 2>/);
  assert.match(defs, /<Picture 1>：.*分镜图/);
  assert.doesNotMatch(defs, /<Subject 2>/);
  const retention = renderH3RetentionAnalysis(parsed!, '[Shot 1] <Subject 1> 继续动作', 'cjk');
  assert.match(retention, /<Picture 1>（作为引用）/);
});

test('末帧与末秒 12 帧接触表本地 ffmpeg 提取（含保留区间末点与缓存）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gm-vc-media-'));
  try {
    const src = await makeTestVideo(path.join(dir, 'source.mp4'), 4.5);

    const lastOut = path.join(dir, 'last.jpg');
    const last = await extractContinuationLastFrame({ sourceFile: src, outputFile: lastOut });
    assert.equal(last.mode, 'last_frame');
    assert.ok((await fs.stat(lastOut)).size > 0);
    assert.deepEqual(await imageDims(lastOut), { width: 640, height: 360 });

    const retainedFrameOut = path.join(dir, 'retained-last.jpg');
    await extractContinuationLastFrame({ sourceFile: src, outputFile: retainedFrameOut, endSeconds: 3.5 });
    assert.deepEqual(await imageDims(retainedFrameOut), { width: 640, height: 360 });

    const sheetOut = path.join(dir, 'sheet12.jpg');
    const sheet = await extractContinuationContactSheet({ sourceFile: src, outputFile: sheetOut });
    assert.equal(sheet.labels.length, 12);
    assert.equal(sheet.stamped, true);
    assert.equal(sheet.width, 2560);
    assert.equal(sheet.height, 1080);
    assert.ok(sheet.labels[0]! >= '3.5' && sheet.labels[11]! <= '4.5');
    assert.deepEqual(await imageDims(sheetOut), { width: 2560, height: 1080 });

    // 带保留末点 trimEnd=3.0 时，12 帧只落在 [2.0, 3.0] 窗口内。
    const trimmedSheetOut = path.join(dir, 'trimmed-sheet.jpg');
    const trimmed = await extractContinuationContactSheet({ sourceFile: src, outputFile: trimmedSheetOut, endSeconds: 3 });
    assert.equal(trimmed.labels[0], '2.04');
    assert.equal(new Set(trimmed.labels).size, 12, `12 格采样标签必须互不相同: ${trimmed.labels.join(',')}`);
    assert.ok(Number(trimmed.labels.at(-1)) >= 2.85 && Number(trimmed.labels.at(-1)) <= 3);
    assert.equal(new Set(sheet.labels).size, 12, `整片末秒 12 格标签必须互不相同: ${sheet.labels.join(',')}`);

    const cachedFirst = await prepareContinuationAsset({ mediaRoot: dir, relativeOutput: 'cache/sheet.jpg', mode: 'contact_sheet', sourceFile: src, endSeconds: 4 });
    const cachedSecond = await prepareContinuationAsset({ mediaRoot: dir, relativeOutput: 'cache/sheet.jpg', mode: 'contact_sheet', sourceFile: src, endSeconds: 4 });
    assert.ok(cachedFirst && cachedSecond);
    assert.deepEqual(cachedSecond!.labels, cachedFirst.labels);
    assert.equal(cachedFirst.relativePath, 'cache/sheet.jpg');
    assert.equal(await prepareContinuationAsset({ mediaRoot: dir, relativeOutput: 'cache/none.jpg', mode: 'none', sourceFile: src }), null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function mvFixtureInput(continuationMode: 'none' | 'last_frame' | 'contact_sheet'): MvProductionInput {
  const usePrev = continuationMode !== 'none';
  return {
    concept: { title: '测试 MV', logline: 'test', visual_world: 'Room', characters: [{ name: '甲', description: '黑发角色' }], style_lead: 'Film', notes: [] },
    beat: { segment_id: 'S02', section_label: 'Verse', visual: '房间里', action: '转身', camera: '中景', lyric_focus: '', continuity: '接续' },
    assignment: { segment_id: 'S02', text: 'Hello', lines: [], section_labels: [] } as MvProductionInput['assignment'],
    durationSeconds: 5,
    aspectRatio: '16:9',
    lyricLanguage: 'English',
    profiles: [{ id: 'p1', name: '小林', description: '黑发青年', imageUrl: '/media/actor-a.jpg', updatedAt: '2026-01-01', archived: false, createdAt: '2026-01-01' }],
    bindings: [{ id: 'p1', name: '小林', imageNumber: continuationMode === 'contact_sheet' ? 1 : 2 }],
    leadSingerIds: ['p1'],
    characterBindings: ['p1'],
    sceneImages: [{ imageNumber: 3 }],
    ...(usePrev ? { previousSegmentId: 'S01' } : {}),
    ...(continuationMode === 'contact_sheet' ? { contactSheetImageNumber: 4 } : {}),
    continuationMode,
  } as unknown as MvProductionInput;
}

const mvProse: MvProductionProse = {
  scene: 'A quiet room.', geography: 'Table at center.', acting: 'Character1 turns toward the table.',
  light: 'Soft daylight.', camera: 'Static medium shot.',
  shots: [{ start: 0, end: 5, description: 'Character1 stands beside the table and turns slightly' }],
};

test('MV 制作稿三种接帧：分镜图占非首帧位且写明 H3 禁令，<Subject> 身份不被顶替', () => {
  const sheet = compileMvProductionBrief(mvFixtureInput('contact_sheet'), mvProse);
  assert.match(sheet, /<Picture 4> is a 4x3 storyboard contact sheet/);
  assert.match(sheet, /forbidden as the <Picture 1> opening frame/);
  assert.match(sheet, /Continuation note \(binding\)/);
  assert.match(sheet, /<Subject 1> is the selected cast identity from <Picture 1>/);
  assert.doesNotMatch(sheet, /actual retained end frame/);
  assert.doesNotMatch(sheet, /@Video|TURN_/);

  const lastFrame = compileMvProductionBrief(mvFixtureInput('last_frame'), mvProse);
  assert.match(lastFrame, /<Picture 1> is the previous segment's actual retained end frame/);

  const none = compileMvProductionBrief(mvFixtureInput('none'), mvProse);
  assert.doesNotMatch(none, /previous segment's actual retained end frame/);
  assert.doesNotMatch(none, /storyboard contact sheet/);
  assert.doesNotMatch(none, /Continuation note \(binding\)/);
  assert.doesNotMatch(none, /Begin at the exact visible state of <Picture 1>/);
  assert.match(none, /<Subject 1> is the selected cast identity from <Picture 2>/);
});

function pureLongJob(cm?: 'none' | 'last_frame' | 'contact_sheet'): LongVideoJob {
  return {
    id: 'job-1', title: '测试', sourcePrompt: '故事', visualAnchor: '人物', targetSeconds: 10,
    resolution: '768p', aspectRatio: '16:9', reviewEachSegment: true, status: 'paused', phase: '暂停',
    pauseRequested: false, binding: { providerId: 1, providerName: 'F', baseUrl: 'https://f.invalid', modelId: 'm', family: 'autodl' },
    createdAt: '2026-01-01', updatedAt: '2026-01-01',
    segments: [
      { index: 1, title: '一', scene: 'room', prompt: '第一段', startState: '站', endState: '坐', durationSeconds: 5, status: 'accepted', attempt: 1, previousGenerationIds: [], referenceUrls: [], frames: [], trimStart: 0, trimEnd: 5, reviewNotes: [], endFrameUrl: '/media/prev-end.jpg', observedEndState: '他坐下' },
      { index: 2, title: '二', scene: 'room', prompt: '第二段', startState: '坐', endState: '起身', durationSeconds: 5, status: 'pending', attempt: 1, previousGenerationIds: [], referenceUrls: [], frames: [], trimStart: 0, trimEnd: 5, reviewNotes: [], ...(cm ? { continuationMode: cm } : {}) },
    ],
  };
}

test('长视频纯函数三档接帧：默认缺省完全走旧末帧合同，改接帧令检查指纹失效', () => {
  const legacy = pureLongJob();
  assert.deepEqual(longVideoReferenceUrls(legacy, 1), ['/media/prev-end.jpg']);
  assert.match(longVideoContinuityDirective(legacy, 1), /从图1实际末帧/);
  const legacyFp = storyboardFingerprint(legacy, 1);

  const none = pureLongJob('none');
  assert.deepEqual(longVideoReferenceUrls(none, 1), []);
  assert.match(longVideoContinuityDirective(none, 1), /未附上一段末帧或分镜图/);
  assert.notEqual(storyboardFingerprint(none, 1), legacyFp);

  const sheet = pureLongJob('contact_sheet');
  // 无场景图时不喂合图；有场景图时分镜图排在场景图之后占 <Picture K>（K≥2）。
  assert.deepEqual(longVideoReferenceUrls(sheet, 1, '/media/sheet12.jpg'), []);
  sheet.scenes = [{ id: 'room', name: '房间', description: '', library: { id: 'lib1', name: '房间', description: '', imageUrl: '/media/scene.jpg' } }] as unknown as LongVideoJob['scenes'];
  assert.deepEqual(longVideoReferenceUrls(sheet, 1, '/media/sheet12.jpg'), ['/media/scene.jpg', '/media/sheet12.jpg']);
  assert.match(longVideoContinuityDirective(sheet, 1), /不作为首帧或开场画面/);
  assert.notEqual(storyboardFingerprint(sheet, 1), legacyFp);

  const sceneChange = pureLongJob('contact_sheet');
  sceneChange.segments[1].transitionMode = 'scene-change';
  assert.throws(() => longVideoReferenceUrls(pureLongJob('contact_sheet'), 1), /末秒分镜图/);
  // scene-change 走旧换场分支，不因 contact_sheet 附旧场景画面
  sceneChange.segments[0].status = 'accepted';
  assert.deepEqual(longVideoReferenceUrls(sceneChange, 1, '/media/sheet12.jpg').includes('/media/sheet12.jpg'), false);
});

async function runLongVideoWithMode(mode: 'default' | 'none' | 'contact_sheet') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gm-vc-lv-'));
  const mediaRoot = path.join(root, 'media');
  await fs.mkdir(mediaRoot, { recursive: true });
  await makeTestVideo(path.join(mediaRoot, 'prev.mp4'), 4.5);
  await fs.writeFile(path.join(mediaRoot, 'prev-end.jpg'), Buffer.from('/9j/4AAQSkZJRg==', 'base64'));

  const db = new sqlite3.Database(':memory:');
  const calls: Parameters<LongVideoDependencies['createGeneration']>[0][] = [];
  const records = new Map<number, { id: number; status: string; assets: Array<{ id: number; generation_id: number; kind: string; status: string; local_path: string }> }>();
  const binding: LongVideoJob['binding'] = { providerId: 1, providerName: 'F', baseUrl: 'https://f.invalid', modelId: 'm', family: 'autodl' };
  const deps: LongVideoDependencies = {
    mediaRoot,
    run: (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params as never[], function done(error) { if (error) reject(error); else resolve({ changes: this.changes }); })),
    get: <T>(sql: string, params: unknown[] = []) => new Promise<T | undefined>((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row as T | undefined))),
    all: <T>(sql: string, params: unknown[] = []) => new Promise<T[]>((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows as T[]))),
    binding: () => binding,
    chat: async (_system, user) => {
      const text = typeof user === 'string' ? user : user.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');
      const range = /保留区间([\d.]+)–([\d.]+)秒/.exec(text);
      const start = range ? Number(range[1]) : 0;
      const end = range ? Number(range[2]) : 4;
      return { model: 'fixture-chat', prompt: JSON.stringify({ verdict: 'pass', summary: '一致', timeline: [{ start, end, description: '动作继续', movement: 'stationary', location: '房间' }], issues: [], endState: '角色继续站着', nextPrompt: '' }) };
    },
    h3Optimize: async input => ({ prompt: input.prompt, provider: 'fixture-opt' }),
    createGeneration: async input => {
      calls.push(input);
      const id = calls.length + 10;
      records.set(id, { id, status: 'completed', assets: [{ id: id * 10, generation_id: id, kind: 'video', status: 'ready', local_path: 'prev.mp4' }] });
      return { id };
    },
    generation: async id => records.get(id),
    asset: async id => [...records.values()].flatMap(r => r.assets).find(a => a.id === id),
    recoverGeneration: async () => undefined,
    respondError: () => {}, idempotencyKey: () => null, pollIntervalMs: 2,
  };
  const service = createLongVideoService(deps);
  try {
    await service.init();
    const plan = {
      title: '测试片', visualAnchor: '同一角色',
      segments: [
        { title: '一', scene: 'room', prompt: '第一段动作', startState: '站', endState: '坐' },
        { title: '二', scene: 'room', prompt: '第二段动作', startState: '坐', endState: '起身' },
      ],
    };
    const job = await service.create({ prompt: '故事', targetSeconds: 8, segmentDurations: [4, 4], reviewEachSegment: true, plan }, `vc-lv-${mode}`);
    const prevEndUrl = '/media/prev-end.jpg';
    job.segments[0] = {
      ...job.segments[0], status: 'accepted', generationId: 1, assetId: 11, sourcePath: 'prev.mp4',
      trimStart: 0, trimEnd: 3.5, endFrameUrl: prevEndUrl, endFrameSeconds: 3.458, observedEndState: '角色已经坐下',
    };
    job.status = 'paused';
    const fp = storyboardFingerprint(job, 0);
    job.segments[0].storyboardReview = {
      version: 1, verdict: 'pass', model: 'fixture', checkedAt: '2026-01-01T00:00:00.000Z', fingerprint: fp,
      summary: '通过', timeline: [{ start: 0, end: 3.5, description: '坐下', movement: 'stationary', location: '房间' }], issues: [],
    };
    await deps.run('UPDATE long_video_jobs SET payload_json=? WHERE id=?', [JSON.stringify(job), job.id]);
    if (mode !== 'default') {
      await deps.run('UPDATE long_video_jobs SET payload_json=json_set(payload_json, ?, ?) WHERE id=?', [
        `$.segments[1].continuationMode`, mode, job.id,
      ]);
    }
    await service.action(job.id, 'resume');
    await service.waitForIdle(job.id);
    const after = await service.getJob(job.id);
    assert.equal(after.status, 'review', `${after.error || after.phase}`);
    return calls[0]!;
  } finally {
    await new Promise<void>(resolve => db.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('长视频 run() 真实提交装配：分镜图不当首帧、写明 H3 禁令，不接入则不传末帧', async () => {
  const sheetCall = await runLongVideoWithMode('contact_sheet');
  assert.deepEqual(sheetCall.reference_image_urls || [], []);
  assert.match(sheetCall.prompt, /续写说明（硬约束）/);
  assert.match(sheetCall.prompt, /禁止作为 <Picture 1> 首帧/);
  assert.match(sheetCall.prompt, /人眼核对/);
  assert.doesNotMatch(sheetCall.prompt, /@Video|TURN_/);

  const noneCall = await runLongVideoWithMode('none');
  assert.deepEqual(noneCall.reference_image_urls || [], []);
  assert.doesNotMatch(noneCall.prompt, /续写说明（硬约束）/);

  const defaultCall = await runLongVideoWithMode('default');
  assert.equal(defaultCall.reference_image_urls?.[0], '/media/prev-end.jpg');
  assert.match(defaultCall.prompt, /图1是上一段实际末帧/);
});
