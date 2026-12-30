import assert from 'node:assert/strict';
import test from 'node:test';
import { isOrdinaryVideoTask, replayVideoSubmitInput, type ReplayableGenerationRow } from '../server/video-task-replay.js';

/**
 * 「重新提交这次任务」把记录还原成入参，是唯一一条会再次花钱的入口，
 * 所以这里逐条钉住：只读用户侧的原稿与参数，优化稿、上游任务号、素材都不参与。
 */
const row = (overrides: Partial<ReplayableGenerationRow> = {}): ReplayableGenerationRow => ({
  id: 7711,
  type: 'video',
  mode: 'generate',
  prompt: '优化稿：Shot 1 00:01.000 …（这是上一轮的产物）',
  aspect_ratio: '9:16',
  resolution: '768p',
  duration: 10,
  pending_prompt: null,
  meta_json: null,
  archived_at: null,
  ...overrides,
});

test('重提用原稿与当时的参数，不用上一轮的优化稿', () => {
  const replay = replayVideoSubmitInput(row({
    meta_json: JSON.stringify({
      content_prompt: '人物保持当前画面状态，镜头聚焦面部。',
      optimized_prompt: '优化稿：Shot 1 00:01.000 …',
      action: 'generate',
      seed: 12345,
      aspect_ratio: '9:16',
      resolution: '768p',
      duration: 10,
      style_preset: 'hongkong-80s',
      post_process_cinema_grade: true,
      post_process_output_fps: 24,
      directing_method_preset: 'spielberg',
      directing_method_strength: 'strong',
      directing_method_shot_reconstruction: false,
      optimize_prompt: true,
      optimize_mode: 'h3_style',
    }),
  }));
  assert.equal(replay.prompt, '人物保持当前画面状态，镜头聚焦面部。');
  assert.equal(replay.generation_id, 7711);
  assert.equal(replay.mode, 'generate');
  assert.equal(replay.seed, 12345);
  assert.equal(replay.style_preset, 'hongkong-80s');
  assert.equal(replay.post_process_cinema_grade, true);
  assert.equal(replay.post_process_output_fps, 24);
  assert.equal(replay.directing_method_preset, 'spielberg');
  assert.equal(replay.directing_method_shot_reconstruction, false);
  assert.equal(replay.optimize_prompt, true);
  assert.equal(replay.optimize_mode, 'h3_style');
  assert.equal(replay.duration, 10, '记录上的时长优先于 meta');
  assert.equal(replay.aspect_ratio, '9:16');
});

test('指定版本使用自身保存的提示词、参考素材和生成参数', () => {
  const replay = replayVideoSubmitInput(row({
    mode: 'edit',
    meta_json: JSON.stringify({ content_prompt: '最新版本', model: 'new-model', seed: 1,
      aspect_ratio: '9:16', resolution: '768p', duration: 10, image_url: 'new.png',
      reference_image_urls: ['new-ref.png'], requested_optimize_prompt: false }),
    attempt_input_json: JSON.stringify({ content_prompt: '选中的旧版本', mode: 'generate', model: 'old-model', seed: 99,
      aspect_ratio: '1:1', resolution: '1080p', duration: 6, image_url: 'old.png',
      reference_image_urls: ['old-ref.png'], reference_audio_urls: ['old.mp3'],
      requested_optimize_prompt: true, requested_optimize_mode: 'h3_style' }),
  }));
  assert.equal(replay.prompt, '选中的旧版本');
  assert.equal(replay.mode, 'generate');
  assert.equal(replay.model, 'old-model');
  assert.equal(replay.seed, 99);
  assert.equal(replay.aspect_ratio, '1:1');
  assert.equal(replay.resolution, '1080p');
  assert.equal(replay.duration, 6);
  assert.equal(replay.image_url, 'old.png');
  assert.deepEqual(replay.reference_image_urls, ['old-ref.png']);
  assert.deepEqual(replay.reference_audio_urls, ['old.mp3']);
  assert.equal(replay.optimize_prompt, true);
  assert.equal(replay.optimize_mode, 'h3_style');
});

test('镜头质感重提使用原背景图与原人物参考图', () => {
  const replay = replayVideoSubmitInput(row({
    meta_json: JSON.stringify({
      content_prompt: '一段剧本',
      reference_image_urls: ['styled.png', 'person.png'],
      style_background_input_reference_image_urls: ['background.png', 'person.png'],
      style_background_reference_index: 0,
    }),
  }));
  assert.deepEqual(replay.reference_image_urls, ['background.png', 'person.png']);
  assert.equal(replay.style_background_reference_index, 0);
});

test('多角色替换重提带回归属角色图、引导视频与追踪对象', () => {
  const replay = replayVideoSubmitInput(row({
    meta_json: JSON.stringify({
      content_prompt: '',
      mode: 'edit',
      model: 'minimax_h3_zm_titim',
      image_url: 'hero.png',
      reference_image_urls: ['rival.png', 'dog.png'],
      video_url: 'group-guide.mp4',
      video_subject_to_replace: 'dog, cat',
      aspect_ratio: '9:16',
      duration: 8,
    }),
  }));
  assert.equal(replay.mode, 'edit');
  assert.equal(replay.model, 'minimax_h3_zm_titim');
  assert.deepEqual(replay.reference_image_urls, ['rival.png', 'dog.png']);
  assert.equal(replay.video_url, 'group-guide.mp4');
  assert.equal(replay.video_subject_to_replace, 'dog, cat');
  assert.equal(replay.duration, 8);
});

test('优化稿被回退时仍按「当时要求优化」重提，不悄悄降级成不优化', () => {
  const replay = replayVideoSubmitInput(row({
    meta_json: JSON.stringify({
      content_prompt: '一段剧本',
      // 上一轮优化被回退后，这两项会被改写成「没优化」。
      optimize_prompt: false,
      optimize_mode: null,
      requested_optimize_prompt: true,
      requested_optimize_mode: 'h3_style',
    }),
  }));
  assert.equal(replay.optimize_prompt, true);
  assert.equal(replay.optimize_mode, 'h3_style');
});

test('当时就是关着优化的任务，重提也不打开', () => {
  const replay = replayVideoSubmitInput(row({
    meta_json: JSON.stringify({ content_prompt: '一段剧本', optimize_prompt: false, optimize_mode: null }),
  }));
  assert.equal(replay.optimize_prompt, false);
  assert.equal(replay.optimize_mode, undefined);
});

test('人物原型沿用时冻结的快照，坏数据不进上下文', () => {
  const replay = replayVideoSubmitInput(row({
    meta_json: JSON.stringify({
      content_prompt: '人物“小满”在雨里跑。',
      reference_image_urls: ['media/refs/a.png', ''],
      reference_audio_urls: ['media/refs/a.mp3'],
      character_profiles: [
        { id: 'p1', name: '小满', description: '短发，粤语', imageUrl: 'media/refs/a.png', audioUrl: 'media/refs/a.mp3', updatedAt: '2026-10-01T00:00:00.000Z' },
        { id: '', name: '缺少 id 的垃圾数据' },
      ],
      character_bindings: [
        { id: 'p1', name: '小满', imageNumber: 1, audioNumber: 1 },
        { nope: true },
      ],
    }),
  }));
  assert.deepEqual(replay.reference_image_urls, ['media/refs/a.png']);
  assert.deepEqual(replay.reference_audio_urls, ['media/refs/a.mp3']);
  assert.equal(replay.character_context?.profiles.length, 1);
  assert.equal(replay.character_context?.profiles[0]?.name, '小满');
  assert.equal(replay.character_context?.profiles[0]?.audioUrl, 'media/refs/a.mp3');
  assert.deepEqual(replay.character_context?.bindings, [{ id: 'p1', name: '小满', imageNumber: 1, audioNumber: 1 }]);
});

test('视频编辑没有源视频地址时不重提，直接说清楚回画廊', () => {
  assert.throws(
    () => replayVideoSubmitInput(row({ mode: 'edit', meta_json: JSON.stringify({ content_prompt: '把这段改成夜景' }) })),
    (error: Error & { code?: string }) => error.code === 'VIDEO_TASK_RETRY_SOURCE_MISSING',
  );
  const replay = replayVideoSubmitInput(row({
    mode: 'edit',
    meta_json: JSON.stringify({ content_prompt: '把这段改成夜景', action: 'edit', video_url: 'media/videos/source.mp4' }),
  }));
  assert.equal(replay.mode, 'edit');
  assert.equal(replay.video_url, 'media/videos/source.mp4');
});

test('元数据损坏时退回记录上的提示词，不抛异常', () => {
  const replay = replayVideoSubmitInput(row({ meta_json: '{not json' }));
  assert.equal(replay.prompt, '优化稿：Shot 1 00:01.000 …（这是上一轮的产物）');
  assert.equal(replay.optimize_prompt, true);
});

test('「普通视频」的范围与任务栏一致：三视图、长视频、人物库、归档、图片都不收', () => {
  assert.equal(isOrdinaryVideoTask({ type: 'video', archived_at: null, meta_json: '{"content_prompt":"一段视频"}' }), true);
  assert.equal(isOrdinaryVideoTask({ type: 'video', archived_at: null, meta_json: '{"character_turnaround_engine":"h3-video-turnaround"}' }), false);
  assert.equal(isOrdinaryVideoTask({ type: 'video', archived_at: null, meta_json: '{"character_turnaround_engine":"h3-video-turnaround-v2"}' }), false);
  assert.equal(isOrdinaryVideoTask({ type: 'video', archived_at: null, meta_json: '{"long_video_job_id":"job-1"}' }), false);
  assert.equal(isOrdinaryVideoTask({ type: 'video', archived_at: null, meta_json: '{"character_profile_id":"p1"}' }), false);
  assert.equal(isOrdinaryVideoTask({ type: 'video', archived_at: '2026-10-01 00:00:00', meta_json: '{}' }), false);
  assert.equal(isOrdinaryVideoTask({ type: 'image', archived_at: null, meta_json: '{}' }), false);
  assert.equal(isOrdinaryVideoTask({ type: 'video', archived_at: null, meta_json: 'broken' }), true);
});
