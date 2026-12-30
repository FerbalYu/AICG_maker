import assert from 'node:assert/strict';
import test from 'node:test';
import { sceneModelPrompt } from '../shared/scene-model.js';

test('场景模型图把「未上色」写在第一行，压过后面的场景描述', () => {
  const prompt = sceneModelPrompt('暗绿色蒸汽朋克客厅，暖色台灯，烟雾缭绕');
  const lines = prompt.split('\n');
  // 实测：模型态那句写在第八行时，会被场景描述里的「暗绿色、烟雾」压成成品配色，
  // 出成一张打光完好的气氛图。它必须在第一行并声明高于后面所有描述。
  assert.match(lines[0], /未上色的场景模型图/);
  assert.match(lines[0], /高于后面所有描述/);
  assert.equal(prompt.match(/未上色的场景模型图/g)?.length, 1);
});

test('场景模型图交出五区、机位点、网格、可动件表与比例尺', () => {
  const prompt = sceneModelPrompt('两层维修站');
  for (const marker of ['五区', '3/4 等距全景', '正上方平面图', '机位 A1–A4', '1 米网格', '主立面图', '两个关键局部剖面', '可动件表', '1.7 米人形剪影']) {
    assert.ok(prompt.includes(marker), `缺少「${marker}」`);
  }
  // 可动件表说清每行写什么，模型才会填行程而不是只填名字。
  assert.match(prompt, /编号 \/ 材质 \/ 尺寸 \/ 行程或开启方式/);
});

test('场景描述只放进构造句，不冒充气氛稿', () => {
  const prompt = sceneModelPrompt('  两层维修站，外挂升降梯  ');
  const [last] = prompt.trimEnd().split('\n').slice(-1);
  assert.equal(last, '场景（只描述构造，不描述气氛）：两层维修站，外挂升降梯');
  // 气氛词只允许出现在禁止句里；描述行本身不带「电影质感 / 概念图」这类出图指令。
  assert.doesNotMatch(last, /电影质感|概念图|concept art|剧照/i);
  assert.match(prompt, /不用烟雾、景深、镜头光晕/);
});

test('空描述不产生半句提示词', () => {
  const prompt = sceneModelPrompt('   ');
  assert.ok(prompt.endsWith('场景（只描述构造，不描述气氛）：'));
});
