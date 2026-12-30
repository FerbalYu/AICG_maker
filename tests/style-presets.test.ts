import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STYLE_PRESETS,
  ensureStyleLead,
  isStylePresetId,
  resolveStylePresetSentence,
} from '../shared/style-presets.js';

const SENTENCE = resolveStylePresetSentence('hk_film_1980s');

test('style presets resolve by id and reject unknown ids', () => {
  assert.ok(STYLE_PRESETS.length >= 1);
  assert.equal(isStylePresetId('hk_film_1980s'), true);
  assert.equal(isStylePresetId('nope'), false);
  assert.equal(isStylePresetId(null), false);
  assert.match(SENTENCE, /heavy film grain/);
  assert.equal(resolveStylePresetSentence('nope'), '');
});

test('标清电视剧自适应预设保留场景并进入 H3 正文', () => {
  const sentence = resolveStylePresetSentence('cn_tv_sd_auto', '雨夜里有人走进客栈');
  assert.equal(isStylePresetId('cn_tv_sd_auto'), true);
  assert.match(sentence, /scene described and any background reference image/);
  assert.match(sentence, /without inventing scenery or weather/);
  assert.doesNotMatch(sentence, /falling snow|filtering through leaves|paper lanterns/);
  assert.match(ensureStyleLead('integrated_multimodal_description:\n[Shot 1] 雨夜里有人走进客栈。', sentence), /adapt the lighting and palette/);
  assert.match(resolveStylePresetSentence('cn_tv_sd_auto', '水墨风格，山间'), /水墨风格/);
});

test('标清电视剧三条预设各自可用，并按自己的年代短语让位给用户风格', () => {
  for (const id of ['cn_tv_sd_interior', 'cn_tv_sd_exterior', 'cn_tv_sd_night']) {
    assert.equal(isStylePresetId(id), true);
    const sentence = resolveStylePresetSentence(id);
    assert.match(sentence, /1990s Chinese television drama screen capture/);
    assert.match(sentence, /no over-smoothing/);
  }
  // 夜景：钨丝暖调与冷蓝灰主调都要在句子里。
  assert.match(resolveStylePresetSentence('cn_tv_sd_night'), /cool blue-grey/);
  assert.match(resolveStylePresetSentence('cn_tv_sd_night'), /warm amber/);
  // 外景：逆光与散景是外景骨架的识别点。
  assert.match(resolveStylePresetSentence('cn_tv_sd_exterior'), /bokeh/);
  assert.match(resolveStylePresetSentence('cn_tv_sd_exterior'), /backlit/);
  // 用户自带风格时只换掉年代/片种，质感描述必须留下。
  const overridden = resolveStylePresetSentence('cn_tv_sd_interior', '赛博朋克霓虹风格，一间酒吧');
  assert.match(overridden, /赛博朋克霓虹风格/);
  assert.doesNotMatch(overridden, /1990s Chinese television drama/);
  assert.match(overridden, /compression noise/);
  // 用户没写风格时整句原样使用。
  assert.equal(resolveStylePresetSentence('cn_tv_sd_interior', '两名女子在书房对视'), resolveStylePresetSentence('cn_tv_sd_interior'));
});

test('explicit user visual style outranks the preset era and genre (generation 427)', () => {
  const source = '邵氏兄弟1960-70年代古装武侠片风格，两个年轻女子对决';
  const sentence = resolveStylePresetSentence('hk_film_1980s', source);
  assert.match(sentence, /邵氏兄弟1960-70年代古装武侠片风格/);
  assert.match(sentence, /heavy film grain/);
  assert.doesNotMatch(sentence, /1980s|period drama|handheld instability throughout/);
  const styled = ensureStyleLead('integrated_multimodal_description:\nLive-action 1980s Hong Kong period drama.\n[Shot 1] 两名女子对决。\noverall_soundscape:\n风声。\nnon_diegetic_music:\nN/A', sentence);
  assert.doesNotMatch(styled, /1980s/);
  assert.match(styled, /1960-70年代/);
  assert.match(styled, /两名女子对决/);
  assert.equal(ensureStyleLead(styled, sentence), styled);
  assert.equal(resolveStylePresetSentence('hk_film_1980s', '两名女子在竹林对决'), SENTENCE);
  assert.match(resolveStylePresetSentence('hk_film_1980s', '1970s Shaw Brothers wuxia style, two women fight'), /1970s Shaw Brothers wuxia style/);
});

test('ensureStyleLead replaces the writer style sentence in a reference prompt', () => {
  const prompt = [
    'subject_definitions:',
    '<Subject 1> the woman in <Picture 1>.',
    '',
    'summary:',
    '[reference generation] A quiet room.',
    '',
    'retention_analysis:',
    '<Subject 1> fully_preserved in [Shot 1].',
    '',
    'detailed_description:',
    'Live-action cinematic footage with soft light and consistent color.',
    '[Shot 1] She waits by the window.',
    '',
    'overall_soundscape:',
    'Room tone.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const styled = ensureStyleLead(prompt, SENTENCE);
  const body = styled.slice(styled.indexOf('detailed_description:'));
  assert.match(body, new RegExp(`^detailed_description:\\s*${SENTENCE.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.doesNotMatch(styled, /Live-action cinematic footage with soft light/);
  assert.match(styled, /\[Shot 1\] She waits by the window\./);
  assert.match(styled, /<Subject 1> the woman in <Picture 1>\./);
  // 幂等：再注入一次不变。
  assert.equal(ensureStyleLead(styled, SENTENCE), styled);
});

test('ensureStyleLead prepends when the body starts with a shot marker', () => {
  const prompt = [
    'subject_definitions:',
    '<Subject 1> the man in <Picture 1>.',
    '',
    'summary:',
    '[reference generation] A street at night.',
    '',
    'retention_analysis:',
    '<Subject 1> fully_preserved in [Shot 1].',
    '',
    'detailed_description:',
    '[Shot 1] He walks past the stalls.',
    '',
    'overall_soundscape:',
    'Street tone.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const styled = ensureStyleLead(prompt, SENTENCE);
  assert.match(styled, /detailed_description:\s*\n?Live-action 1980s Hong Kong period drama/);
  assert.match(styled, /\[Shot 1\] He walks past the stalls\./);
});

test('ensureStyleLead keeps the keyframe alignment line untouched', () => {
  const alignment = 'How the reference pictures align with the target video — <Picture 1> (from [Shot 2]) aligns with the 6.00-second mark of the target video.';
  const prompt = [
    alignment,
    '',
    'integrated_multimodal_description:',
    'Live-action footage of a glass on a table.',
    '[Shot 1] The glass rests near the edge.',
    '[Shot 2] At 00:03.000, it falls.',
    '',
    'overall_soundscape:',
    'Room tone.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const styled = ensureStyleLead(prompt, SENTENCE);
  assert.equal(styled.split('\n')[0], alignment);
  assert.equal(styled.split('\n')[1], '');
  assert.match(styled, /integrated_multimodal_description:\s*\n?Live-action 1980s Hong Kong period drama/);
});

test('ensureStyleLead handles an inline body and Chinese style sentences', () => {
  const inline = 'integrated_multimodal_description: 实拍真人电影质感，暖黄灯光，肤质有毛孔与细纹。\n[Shot 1] 她坐在窗边。\n\noverall_soundscape:\n室内环境声。\n\nnon_diegetic_music:\nN/A';
  const styled = ensureStyleLead(inline, SENTENCE);
  assert.match(styled, /integrated_multimodal_description: Live-action 1980s Hong Kong period drama/);
  assert.doesNotMatch(styled, /实拍真人电影质感/);
  assert.match(styled, /\[Shot 1\] 她坐在窗边。/);
  assert.match(styled, /overall_soundscape:\n室内环境声。/);
});
