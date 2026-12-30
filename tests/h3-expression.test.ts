import assert from 'node:assert/strict';
import test from 'node:test';
import { buildH3StyleMessages, buildH3CharacterRepairMessages, buildH3LanguageRepairMessages } from '../server/h3-style-prompt.js';
import { buildH3ShotPlanMessages } from '../server/h3-shot-plan.js';
import {
  H3_EMOTION_FORMULA,
  H3_EXPRESSION_FORMULA,
  H3_EXPRESSION_PLAN_NOTE_EN,
  H3_EXPRESSION_REPAIR_NOTE_EN,
} from '../server/h3-expression.js';

/**
 * 表情公式：面部情绪 = 嘴部状态 + 眼部状态 + 面部状态。
 *
 * 这组断言守的是「规则真的进了提示词」：分镜是写手的唯一底稿，而写手被禁止自己
 * 加反应，所以公式必须同时出现在分镜师与写手两处；修复类提示词也不能把已经写好
 * 的表情塌回成一个情绪词。
 */

const PROMPT = '女子在雨里回头，看了一眼门口的人，神情复杂。';

function planSystem(prompt = PROMPT): string {
  return buildH3ShotPlanMessages({
    prompt,
    kind: 'video',
    mode: 'generate',
    context: { prompt, duration: 6, ratio: '16:9' },
  }).system;
}

function writerSystem(shotPlan?: string): string {
  return buildH3StyleMessages({
    prompt: PROMPT,
    kind: 'video',
    mode: 'generate',
    context: { prompt: PROMPT, duration: 6, ratio: '16:9' },
    ...(shotPlan ? { shotPlan } : {}),
  }).system;
}

test('the formula itself is the mouth, the eyes and the face', () => {
  assert.equal(H3_EXPRESSION_FORMULA, '面部情绪 = 嘴部状态 + 眼部状态 + 面部状态');
});

test('the emotion formula adds the second channel: the voice', () => {
  assert.equal(H3_EMOTION_FORMULA, '情绪 = 表情动作 + 说话语气');
});

test('the shot planner is told to decompose an expression into three observable parts', () => {
  const system = planSystem();
  assert.match(system, /表情公式：面部情绪 = 嘴部状态 \+ 眼部状态 \+ 面部状态/);
  assert.match(system, /嘴部状态/);
  assert.match(system, /眼部状态/);
  assert.match(system, /面部状态/);
  // 笼统情绪词本身被点名禁止：只写「生气」「难过」不算写完表情。
  assert.match(system, /不要只写「生气」「难过」「紧张」「开心」「惊讶」这类笼统情绪词/);
});

test('the expression rule keeps its two boundaries in the planner prompt', () => {
  const system = planSystem();
  // ① 面部看不见时不硬塞表情。
  assert.match(system, /面部被遮挡、背对镜头、景别太远/);
  // ② 只展开剧本已有的情绪，不新增剧情或情绪转折。
  assert.match(system, /不得新增剧情事件或新的情绪转折/);
});

test('the H3 writer carries the same formula in English', () => {
  const system = writerSystem();
  assert.match(system, /8c\) Expression formula/);
  assert.match(system, /facial emotion = mouth state \+ eye state \+ face state/);
  assert.match(system, /mouth state/);
  assert.match(system, /eye state/);
  assert.match(system, /face state/);
  assert.match(system, /bare emotion label such as "angry", "sad", "nervous"/);
  assert.match(system, /never add a new story event or a new emotional turn/);
});

test('with an approved shot plan the writer may only complete the expression, never overrule it', () => {
  const withPlan = writerSystem('00:00.000 【固定机位中景】 女子在雨里回头，嘴角下垂、眼皮微垂、法令纹加深。');
  assert.match(withPlan, new RegExp(H3_EXPRESSION_PLAN_NOTE_EN.slice(0, 40)));
  assert.match(withPlan, /the plan outranks your own staging/);

  const withoutPlan = writerSystem();
  assert.ok(
    !withoutPlan.includes(H3_EXPRESSION_PLAN_NOTE_EN),
    '没有分镜底稿时不要提「分镜优先」——写手自己就是底稿',
  );
});

test('repairs may not collapse an expression back into a bare label', () => {
  const language = buildH3LanguageRepairMessages({
    prompt: PROMPT,
    kind: 'video',
    mode: 'generate',
    context: { prompt: PROMPT, duration: 6, ratio: '16:9' },
    target: 'cjk',
  });
  assert.ok(language.system.includes(H3_EXPRESSION_REPAIR_NOTE_EN), '语言修复要保住嘴/眼/面三处状态');

  const character = buildH3CharacterRepairMessages({
    prompt: PROMPT,
    kind: 'video',
    mode: 'generate',
    context: { prompt: PROMPT, duration: 6, ratio: '16:9' },
    characters: [{ name: '女子', description: '青年女性，长直发', imageNumber: 1 }],
    missingLabels: ['<Picture 1>'],
  });
  assert.ok(character.system.includes(H3_EXPRESSION_REPAIR_NOTE_EN), '身份绑定修复也不能改写表情');
});

test('the expression rule never asks the model to invent a story beat', () => {
  const system = writerSystem();
  assert.ok(!/invent a new (scene|event|dialogue)/i.test(system.split('8c) Expression formula')[1] || ''));
});

test('the face is written as an action, not as a label', () => {
  const system = planSystem();
  assert.match(system, /表情要写成动作，不是标签/);
  assert.match(system, /嘴角抽了一下/);

  const writer = writerSystem();
  assert.match(writer, /8d\) Expression is an action, not a label/);
  assert.match(writer, /not what the character feels/);
});

test('a speaking shot also carries the delivery, written next to the line', () => {
  const system = planSystem();
  assert.match(system, /人物开口的那一镜，同时给说话语气/);
  assert.match(system, /气息、力度、音量、语速、停顿、尾音/);
  assert.match(system, /不能与剧本写明的说话方式冲突/);
  assert.match(system, /不开口的人物不硬塞语气/);

  const writer = writerSystem();
  assert.match(writer, /8e\) Emotion = expression action \+ speaking tone/);
  assert.match(writer, /put them in the shot prose right next to the line, never inside the <d> block/);
  assert.match(writer, /never contradicts a delivery the script states/);
  assert.match(writer, /A silent character gets no invented tone/);
});

test('a master-song clip hands the delivery to the audio instead of the model', () => {
  const songPrompt = '把母带歌曲切片原样复用，配画面。';
  const plan = buildH3ShotPlanMessages({
    prompt: songPrompt,
    kind: 'video',
    mode: 'generate',
    context: { prompt: songPrompt, duration: 6, ratio: '16:9', referenceAudioUrls: ['https://example.invalid/song.mp3'] },
  }).system;
  assert.match(plan, /本片带母带歌/);
  assert.ok(!plan.includes('人物开口的那一镜，同时给说话语气'), '母带歌不再要求另给语气');

  const writer = buildH3StyleMessages({
    prompt: songPrompt,
    kind: 'video',
    mode: 'generate',
    context: { prompt: songPrompt, duration: 6, ratio: '16:9', referenceAudioUrls: ['https://example.invalid/song.mp3'] },
  }).system;
  assert.match(writer, /8e\) This clip carries an existing master song/);
  assert.ok(!writer.includes('Emotion = expression action + speaking tone'), '母带歌的演唱语气由音频决定');
});

test('repairs keep the delivery attached to the line', () => {
  assert.match(H3_EXPRESSION_REPAIR_NOTE_EN, /The speaking delivery attached to a line \(tone, breath, pace\) is content too/);
  assert.match(H3_EXPRESSION_REPAIR_NOTE_EN, /never move or add spoken words inside the <d> block/);
});
