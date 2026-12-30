import assert from 'node:assert/strict';
import test from 'node:test';
import {
  lostReferenceLabels,
  recoverLostReferenceLabels,
  referenceMediaLabels,
} from '../server/reference-labels.js';

const ORIGINAL = [
  'subject_definitions:',
  '<Subject 1>: the woman beside the window; her voice is bound to <Audio 1> and her face to <Picture 1>.',
  '',
  'summary:',
  '[reference generation] <Subject 1> speaks to the window, citing <Video 1> as motion reference.',
  '',
  'overall_soundscape:',
  'Quiet room ambience.',
].join('\n');

test('referenceMediaLabels 只收集素材标签，忽略写手自己的 <Subject N>', () => {
  assert.deepEqual(referenceMediaLabels(ORIGINAL), ['<Audio 1>', '<Picture 1>', '<Video 1>']);
  // 同一标签出现多次只算一次。
  assert.deepEqual(referenceMediaLabels('<Audio 1> 与 <Audio 1>'), ['<Audio 1>']);
  assert.deepEqual(referenceMediaLabels('没有任何参考标签'), []);
});

test('lostReferenceLabels 按原稿顺序列出被丢掉的标签', () => {
  const dropped = ORIGINAL.replace('<Audio 1>', '').replace('<Picture 1>', '');
  assert.deepEqual(lostReferenceLabels(ORIGINAL, dropped), ['<Audio 1>', '<Picture 1>']);
  assert.deepEqual(lostReferenceLabels(ORIGINAL, ORIGINAL), []);
});

test('补写成功时用补写稿，并把补回这件事写进告警', async () => {
  const repaired = ORIGINAL;
  const result = await recoverLostReferenceLabels({
    original: ORIGINAL,
    missing: ['<Audio 1>'],
    repair: async () => repaired,
    validate: (prompt) => prompt,
  });
  assert.equal(result.prompt, repaired);
  assert.equal(result.reverted, false);
  assert.match(String(result.warning), /已定向补回/);
});

test('补写没有给出稿子时退回原稿，并如实标记 reverted', async () => {
  const result = await recoverLostReferenceLabels({
    original: ORIGINAL,
    missing: ['<Audio 1>'],
    repair: async () => null,
    validate: (prompt) => prompt,
  });
  assert.equal(result.prompt, ORIGINAL);
  assert.equal(result.reverted, true);
  assert.match(String(result.warning), /已退回原稿提交/);
});

test('补写调用抛错也退回原稿，不把异常抛给调用方', async () => {
  const result = await recoverLostReferenceLabels({
    original: ORIGINAL,
    missing: ['<Audio 1>'],
    repair: async () => {
      throw new Error('upstream 502');
    },
    validate: (prompt) => prompt,
  });
  assert.equal(result.prompt, ORIGINAL);
  assert.equal(result.reverted, true);
});

test('补写稿没过校验时继续退回原稿，不会交出半成品', async () => {
  const result = await recoverLostReferenceLabels({
    original: ORIGINAL,
    missing: ['<Audio 1>'],
    repair: async () => '补写稿仍然没有标签',
    validate: (prompt) => {
      if (!prompt.includes('<Audio 1>')) throw new Error('缺少 <Audio 1>');
      return prompt;
    },
  });
  assert.equal(result.prompt, ORIGINAL);
  assert.equal(result.reverted, true);
});

test('原稿自己也不合格时把校验错误抛出去，不掩盖真实问题', async () => {
  await assert.rejects(
    recoverLostReferenceLabels({
      original: '坏原稿',
      missing: ['<Audio 1>'],
      repair: async () => null,
      validate: () => {
        throw new Error('原稿缺章节');
      },
    }),
    /原稿缺章节/,
  );
});
