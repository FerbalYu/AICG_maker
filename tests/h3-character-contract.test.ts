import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { buildH3ShotPlanMessages } from '../server/h3-shot-plan.js';
import { validateH3Prompt } from '../server/h3-prompt-validator.js';
import {
  buildH3StyleMessages,
  h3CharacterAlias,
  h3CharacterBindingProblems,
  h3CharacterScript,
  resolveH3CharacterAliases,
  type H3CharacterReference,
} from '../server/h3-style-prompt.js';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/h3-character-543.json', import.meta.url), 'utf8')) as {
  source: string; plan: string; rendered: string; characters: H3CharacterReference[];
};
const context = { prompt: h3CharacterScript(fixture.source, fixture.characters), duration: 15, referenceImageUrls: ['action.png', 'emma.png', 'ama.png'] };
const plan = '00:00.000 【固定中景】 [@Emma] 与 [@Ama] 双手角力。\n00:05.000 【横移跟拍】 [@Emma] 绕到 [@Ama] 身后抱腰，再完成德式背摔。';
const corrected = fixture.rendered
  .replaceAll('<Subject Emma>', '<Subject 1>')
  .replaceAll('<Subject Ama>', '<Subject 2>')
  .replace(/detailed_description:[\s\S]*?(?=overall_soundscape:)/, 'detailed_description:\n实拍训练馆，顶光照亮垫面。\n[Shot 1] <Subject 1> 与 <Subject 2> 双手角力，汗珠滑落。\n[Shot 2] At 00:05.000, <Subject 1> 绕到 <Subject 2> 身后抱腰，随后完成德式背摔，<Subject 2> 肩背落垫。\n\n');

test('#543 character appendix is separated from the script, while an unbound script is unchanged', () => {
  const script = h3CharacterScript(fixture.source, fixture.characters);
  assert.ok(script.startsWith('二人在训练场'));
  assert.ok(script.includes('Emma 转到 Ama 身后抱腰'));
  assert.ok(!script.includes('人物原型与本次素材对应关系'));
  for (const character of fixture.characters) assert.ok(!script.includes(character.description));
  assert.equal(h3CharacterScript(fixture.source), fixture.source.trim());
});

test('#543 planner receives character aliases and picture roles without profile biographies', () => {
  const messages = buildH3ShotPlanMessages({ prompt: fixture.source, kind: 'video', mode: 'generate', context, characters: fixture.characters });
  const serialized = JSON.stringify(messages);
  for (const character of fixture.characters) assert.ok(!serialized.includes(character.description));
  assert.ok(messages.system.includes('[@Emma] = Emma；身份参考 <Picture 2>'));
  assert.ok(messages.system.includes('[@Ama] = Ama；身份参考 <Picture 3>'));
  assert.ok(!messages.system.includes('必须原样带进出现该人物的第一镜'));
  assert.ok(JSON.stringify(messages.user).includes('Emma 转到 Ama 身后抱腰'));
});

test('#543 writer receives each full profile once as metadata and compiles plan aliases into Subjects', () => {
  const messages = buildH3StyleMessages({ prompt: fixture.source, kind: 'video', mode: 'generate', context, characters: fixture.characters, shotPlan: plan });
  for (const character of fixture.characters) {
    assert.equal(messages.system.split(character.description).length - 1, 1);
    assert.ok(!JSON.stringify(messages.user).includes(character.description));
  }
  assert.ok(messages.system.includes('[@Emma] = Emma = <Subject 1> (picture <Picture 2>'));
  assert.ok(messages.system.includes('[@Ama] = Ama = <Subject 2> (picture <Picture 3>'));
  assert.ok(JSON.stringify(messages.user).includes('<Subject 1> 与 <Subject 2> 双手角力'));
  assert.ok(!JSON.stringify(messages.user).includes('[@Emma]'));
});

test('alias resolution replaces whole tokens without touching ordinary names, overlapping names or dialogue', () => {
  const characters = [
    { name: 'Emma', description: '短发', imageNumber: 2 },
    { name: 'Emma Corazon', description: '长发', imageNumber: 3 },
    { name: '旁白', description: '低沉的声音', audioNumber: 1 },
  ];
  const prompt = 'Emma 与 Emma Corazon：[@Emma] 跟随 [@Emma Corazon]。[@旁白] (S1)说 <d>[Chinese] 我叫Emma，代号是[@Emma]。</d>';
  assert.equal(resolveH3CharacterAliases(prompt, characters), 'Emma 与 Emma Corazon：<Subject 1> 跟随 <Subject 2>。旁白 (S1)说 <d>[Chinese] 我叫Emma，代号是[@Emma]。</d>');
});

test('same-name prototypes have distinct aliases and independent Subject IDs', () => {
  const characters = [{ name: '岚', description: '红衣', imageNumber: 4 }, { name: '岚', description: '蓝衣', imageNumber: 5 }];
  assert.equal(h3CharacterAlias(characters[0], 0, characters), '[@岚#1]');
  assert.equal(h3CharacterAlias(characters[1], 1, characters), '[@岚#2]');
  assert.equal(resolveH3CharacterAliases('[@岚#1] 推开 [@岚#2]', characters), '<Subject 1> 推开 <Subject 2>');
});

test('#543 named Subject tags no longer escape validation behind a valid Picture definition', () => {
  assert.throws(() => validateH3Prompt(fixture.rendered, context), /Subject 标签必须使用数字编号/);
  assert.ok(h3CharacterBindingProblems(fixture.rendered, fixture.characters).length >= 4);
});

test('pictures present only in definitions do not satisfy character shot-body binding', () => {
  const nameOnly = corrected.replace(/detailed_description:[\s\S]*?(?=overall_soundscape:)/, 'detailed_description:\n实拍训练馆。\n[Shot 1] Emma 与 Ama 双手角力。\n\n');
  const problems = h3CharacterBindingProblems(nameOnly, fixture.characters);
  assert.equal(problems.length, 2);
  assert.ok(problems.every(problem => problem.includes('not referenced')));
});

test('a subject token in the style introduction does not substitute for a shot reference', () => {
  const draft = corrected.replace('[Shot 1] <Subject 1> 与 <Subject 2>', '<Subject 1>、<Subject 2>。\n[Shot 1] Emma 与 Ama')
    .replace('[Shot 2] At 00:05.000, <Subject 1> 绕到 <Subject 2>', '[Shot 2] At 00:05.000, Emma 绕到 Ama')
    .replace('德式背摔，<Subject 2>', '德式背摔，Ama');
  assert.equal(h3CharacterBindingProblems(draft, fixture.characters).filter(problem => problem.includes('not referenced')).length, 2);
});

test('correct definitions preserve complete profiles once while shots reference numeric subjects', () => {
  validateH3Prompt(corrected, context);
  assert.deepEqual(h3CharacterBindingProblems(corrected, fixture.characters), []);
  for (const character of fixture.characters) assert.equal(corrected.split(character.description).length - 1, 1);
  const swapped = corrected.replace('<Subject 1> <Picture 2>', '<Subject 1> <Picture 3>');
  assert.ok(h3CharacterBindingProblems(swapped, fixture.characters).some(problem => problem.includes('must be defined with <Picture 2>')));
});

test('unknown aliases cannot remain in shot prose, while literal dialogue stays unchanged', () => {
  const draft = corrected.replace('汗珠滑落。', '汗珠滑落，[@陌生人] 走近。');
  assert.ok(h3CharacterBindingProblems(draft, fixture.characters).some(problem => problem.includes('Unresolved character aliases')));
  const literalDialogue = corrected.replace('汗珠滑落。', '汗珠滑落，(S1) 说 <d>[Chinese] 纸上写着[@陌生人]。</d>');
  assert.deepEqual(h3CharacterBindingProblems(literalDialogue, fixture.characters), []);
});

test('copying a whole biography into an otherwise referenced shot still requests character repair', () => {
  const draft = corrected.replace('[Shot 1] <Subject 1>', `[Shot 1] ${fixture.characters[0].description.slice(0, -1)}，<Subject 1>`);
  assert.ok(h3CharacterBindingProblems(draft, fixture.characters).some(problem => problem.includes('full profile is duplicated')));
});
