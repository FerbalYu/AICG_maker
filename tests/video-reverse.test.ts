import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_REVERSE_MAX_DURATION,
  assertConfirmed,
  buildCompileMessages,
  buildUnderstandingMessages,
  containsDeliverableBlocks,
  parseDeliverable,
  parseUnderstanding,
  resolveTargetDuration,
  type VideoReverseEvidence,
} from '../server/video-reverse.js';

function evidence(overrides: Partial<VideoReverseEvidence> = {}): VideoReverseEvidence {
  return {
    durationSeconds: 6,
    width: 1280,
    height: 720,
    fps: 24,
    frames: [
      { index: 1, ptsSeconds: 0, ptsExact: true, url: '/media/video-reverse/1/frames/f001_0-000.jpg' },
      { index: 2, ptsSeconds: 3, ptsExact: true, url: '/media/video-reverse/1/frames/f002_3-000.jpg' },
      { index: 3, ptsSeconds: 5.9, ptsExact: false, url: '/media/video-reverse/1/frames/f003_5-900.jpg' },
    ],
    sceneCuts: [3],
    sceneCutSource: 'ffmpeg-scene-detector',
    audio: { status: 'present', codec: 'aac', channels: 2 },
    notes: [],
    ...overrides,
  };
}

const request = { mode: 'AUTO' as const };

// ---------------------------------------------------------------------------
// 第一阶段：确认前不得交付提示词
// ---------------------------------------------------------------------------

test('第一阶段：模型提前输出 H3 交付块时被剥离并标记泄露', () => {
  // 这是本协议最重要的一条：确认之前用户不应该拿到可复制的提示词。
  const raw = JSON.stringify({
    analysis_status: 'COMPLETE',
    expression_type: '动作/舞蹈',
    restatement: '一名舞者从画面左侧进入，在中景里完成一次转身。integrated_multimodal_description: [Shot 1] A dancer turns.',
    narrative: '叙事上是一次由走到停的过渡。overall_soundscape: N/A',
    retention_targets: ['舞者身份'],
    key_questions: ['第二拍是否真的接触地面？', '光位是否变化？', '多余问题？'],
    shots: [{ index: 1, start_seconds: 0, end_seconds: 6, summary: '连续转身', boundary: 'certain' }],
    facts: [],
    audio_note: '',
    uncertainties: [],
  });
  const understanding = parseUnderstanding(raw, evidence());

  assert.equal(understanding.leakedDeliverable, true, '必须识别出越界交付');
  assert.equal(
    containsDeliverableBlocks(understanding.restatement),
    false,
    '泄露的字段必须被从复述里剥掉',
  );
  assert.equal(containsDeliverableBlocks(understanding.narrative), false);
  assert.match(understanding.restatement, /舞者/);
  // 剥掉之后不该留下提示词正文。
  assert.equal(understanding.restatement.includes('A dancer turns'), false);
  // 待确认点最多两个，不让用户填表。
  assert.equal(understanding.keyQuestions.length, 2);
});

test('第一阶段：interaction_status 永远是等待确认，不采信模型自报', () => {
  const raw = JSON.stringify({
    analysis_status: 'COMPLETE',
    interaction_status: 'READY_TO_DELIVER',
    restatement: '内容。',
    narrative: '理解。',
    facts: [],
  });
  const understanding = parseUnderstanding(raw, evidence());
  assert.equal(understanding.interactionStatus, 'WAITING_FOR_CONFIRMATION');
});

test('第一阶段：状态与证据通道只接受允许集合，越界降级为 uncertain/frame', () => {
  const raw = JSON.stringify({
    analysis_status: 'complete',
    expression_type: '剧情',
    restatement: '内容复述。',
    narrative: '叙事理解。',
    shots: [
      { index: 1, start_seconds: 0, end_seconds: 2, summary: '镜头一' },
      { index: 2, start_seconds: 2, end_seconds: 6, summary: '镜头二', boundary: 'certain' },
    ],
    facts: [
      { id: 'F1', text: '主体是中景舞者', state: 'observed', channel: 'frame', time_range: [0, 2] },
      { id: 'F2', text: '疑似听到鼓点', state: 'heard_it', channel: 'audio' },
      { id: 'F3', text: '通道非法', state: 'observed', channel: 'telepathy' },
      { id: 'F4', text: '用户要求保留红裙', state: 'user_requested', channel: 'frame' },
    ],
    uncertainties: ['中间过程不可见'],
  });
  const understanding = parseUnderstanding(raw, evidence());

  assert.equal(understanding.analysisStatus, 'COMPLETE');
  // 大小写归一化。
  assert.equal(understanding.facts[0].state, 'observed');
  assert.equal(understanding.facts[0].channel, 'frame');
  assert.deepEqual(understanding.facts[0].timeRange, [0, 2]);
  // 自造分级被降级，而不是原样透传给用户。
  assert.equal(understanding.facts[1].state, 'uncertain');
  assert.equal(understanding.facts[2].channel, 'frame');
  assert.equal(understanding.facts[3].state, 'user_requested');
  // 没有声明 boundary 的镜头必须默认不确定，不能默认确定。
  assert.equal(understanding.shots[0].boundary, 'uncertain');
  assert.equal(understanding.shots[1].boundary, 'certain');
});

test('第一阶段：未知 analysis_status 降级为 PARTIAL，非法 JSON 明确报错', () => {
  const partial = parseUnderstanding(
    JSON.stringify({ analysis_status: 'TOTALLY_FINE', restatement: 'x', narrative: 'y', facts: [] }),
    evidence(),
  );
  assert.equal(partial.analysisStatus, 'PARTIAL');

  assert.throws(
    () => parseUnderstanding('这不是 JSON', evidence()),
    /没有返回可解析的 JSON/,
  );
});

test('第一阶段：容忍代码块围栏，并在无声轨时给出 no_track 说明', () => {
  const fenced = ['```json', JSON.stringify({
    analysis_status: 'PARTIAL',
    restatement: '内容。',
    narrative: '理解。',
    facts: [],
  }), '```'].join('\n');
  const understanding = parseUnderstanding(fenced, evidence({ audio: { status: 'absent', codec: null, channels: null } }));
  assert.equal(understanding.analysisStatus, 'PARTIAL');
  assert.match(understanding.audioNote, /没有音轨|no_track/);
});

test('第一阶段提示词：明确禁止确认前交付提示词，并如实标注证据局限', () => {
  const messages = buildUnderstandingMessages({ evidence: evidence(), request });
  assert.match(messages.system, /任何可复制进生成平台的提示词都不许出现/);
  assert.match(messages.system, /离散采样帧/);
  // 用户侧还要再收口一次，确保这一轮不产出提示词。
  assert.match(messages.user, /现在不要写任何可用于生成视频的提示词/);
  // 候选切镜必须被说明成启发式，而不是事实。
  assert.match(messages.user, /启发式候选/);
  assert.match(messages.user, /没有听/);
  assert.deepEqual(
    messages.imageUrls,
    evidence().frames.map((frame) => frame.url),
  );

  // 无声轨时不能再让模型去“听”。
  const silent = buildUnderstandingMessages({
    evidence: evidence({ audio: { status: 'absent', codec: null, channels: null } }),
    request,
  });
  assert.match(silent.user, /没有音轨/);
});

// ---------------------------------------------------------------------------
// 确认门
// ---------------------------------------------------------------------------

test('确认门：没有确认也没有明确跳过时拒绝编译', () => {
  assert.throws(() => assertConfirmed(null), /请先确认或纠正/);
  assert.throws(() => assertConfirmed(undefined), /请先确认或纠正/);
  assert.throws(() => assertConfirmed({ confirmedAt: '' }), /请先确认或纠正/);
  assert.throws(() => assertConfirmed({ confirmedAt: '', skipped: false }), /请先确认或纠正/);

  const confirmed = assertConfirmed({ confirmedAt: '2026-09-23T10:00:00.000Z' });
  assert.equal(confirmed.confirmedAt, '2026-09-23T10:00:00.000Z');
  // 用户明确说不用确认时走 skipped，仍然留痕。
  assert.equal(assertConfirmed({ confirmedAt: '', skipped: true }).skipped, true);
});

// ---------------------------------------------------------------------------
// 目标时长
// ---------------------------------------------------------------------------

test('目标时长：源片超长按 15 秒上限截断，不足按 4 秒下限抬升', () => {
  assert.equal(resolveTargetDuration(evidence({ durationSeconds: 30 })), VIDEO_REVERSE_MAX_DURATION);
  assert.equal(resolveTargetDuration(evidence({ durationSeconds: 6 }), 3), 4);
  assert.equal(resolveTargetDuration(evidence({ durationSeconds: 6 }), 6), 6);
  assert.equal(resolveTargetDuration(evidence({ durationSeconds: 6 }), 99), 15);
  // 非法输入回落到默认 6 秒，而不是 NaN。
  assert.equal(resolveTargetDuration(evidence({ durationSeconds: 6 }), Number.NaN), 6);
});

// ---------------------------------------------------------------------------
// 第二阶段：编译
// ---------------------------------------------------------------------------

test('第二阶段：用户纠正覆盖第一阶段结论，并声明长素材需要分段', () => {
  const understanding = parseUnderstanding(
    JSON.stringify({
      analysis_status: 'COMPLETE',
      expression_type: '动作/舞蹈',
      restatement: '舞者从左侧进入。',
      narrative: '一次由走到停的过渡。',
      retention_targets: ['舞者身份', '服饰'],
      key_questions: ['第二拍是否接触地面？'],
      shots: [{ index: 1, start_seconds: 0, end_seconds: 6, summary: '连续转身', boundary: 'uncertain' }],
      facts: [{ id: 'F1', text: '主体是中景舞者', state: 'observed', channel: 'frame' }],
      audio_note: '存在音轨但未听。',
      uncertainties: ['中间过程不可见'],
    }),
    evidence({ durationSeconds: 30 }),
  );

  const messages = buildCompileMessages({
    evidence: evidence({ durationSeconds: 30 }),
    request,
    understanding,
    confirmation: { confirmedAt: '2026-09-23T10:00:00.000Z', corrections: '其实是两个人，不是一个人。' },
  });

  assert.match(messages.system, /integrated_multimodal_description、overall_soundscape、non_diegetic_music/);
  assert.match(messages.system, /<Picture 1> \(from \[Shot 1\]\) is fully referenced/);
  assert.match(messages.system, /不要发明 negative_prompt/);
  assert.match(messages.system, /必须拆成多个实际任务/);
  assert.match(messages.user, /其实是两个人，不是一个人/);
  assert.match(messages.user, /用户已在/);
  // 未核实的理解必须带上不确定标记，不能被当成事实编译。
  assert.match(messages.user, /中间过程不可见/);

  // 免确认路径同样要留痕，不伪装成已确认。
  const skipped = buildCompileMessages({
    evidence: evidence(),
    request,
    understanding,
    confirmation: { confirmedAt: '', skipped: true },
  });
  assert.match(skipped.user, /用户明确跳过确认/);
  assert.equal(skipped.user.includes('用户已在'), false);
});

test('第二阶段：模式与内容自洽性以实际内容为准，空交付直接报错', () => {
  // 声称 T2VA 却只给了 i2v：以内容为准，避免交付一个空的三字段块。
  const onlyI2v = parseDeliverable(
    JSON.stringify({
      mode: 'T2VA',
      duration_seconds: 6,
      t2va: '',
      i2v: { shared_visual_anchor: '锚点', shots: [{ index: 1, reference_frame_prompt: '首帧', motion_prompt: '运动' }] },
      intentional_deviations: [],
      audio_handoff: '复用原声',
    }),
    6,
  );
  assert.equal(onlyI2v.mode, 'I2V');
  assert.equal(onlyI2v.t2va, null);
  assert.equal(onlyI2v.i2v?.shots.length, 1);
  assert.equal(onlyI2v.i2v?.shots[0].constraints, 'N/A');

  // 反之亦然。
  const onlyT2va = parseDeliverable(
    JSON.stringify({ mode: 'I2V', duration_seconds: 6, t2va: 'integrated_multimodal_description: x', i2v: null }),
    6,
  );
  assert.equal(onlyT2va.mode, 'T2VA');
  assert.equal(onlyT2va.i2v, null);

  // 两边都空必须失败，而不是交付一个空壳。
  assert.throws(
    () => parseDeliverable(JSON.stringify({ mode: 'T2VA', t2va: '', i2v: null }), 6),
    /没有产出任何可用的提示词/,
  );
});

test('第二阶段：时长被钳制，且未经校验时绝不声称已通过', () => {
  const deliverable = parseDeliverable(
    JSON.stringify({
      mode: 'T2VA',
      duration_seconds: 99,
      t2va: 'integrated_multimodal_description: 内容',
      intentional_deviations: ['把雨改成了雪', ''],
      audio_handoff: '原声另存为独立素材，最终装配铺回一次',
    }),
    6,
  );
  assert.equal(deliverable.durationSeconds, 15);
  assert.deepEqual(deliverable.intentionalDeviations, ['把雨改成了雪']);
  // 默认未校验：真正的结果由 index.ts 调 validateH3Prompt 填。
  assert.equal(deliverable.validation.ok, false);
  assert.match(String(deliverable.validation.message), /尚未执行确定性校验/);
  // 提示词正文原样透传，解析层不做静默改写。
  assert.equal(deliverable.t2va, 'integrated_multimodal_description: 内容');
});
