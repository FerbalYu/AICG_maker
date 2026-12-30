import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { looksLikeLostUnicode, withH3DialoguePolicy, withH3DialoguePolicyReport, repairH3DialoguePolicy, appendMissingScriptDialogue, localizeCantoneseDialogue, canonicalizeH3DialogueSource, dialogueSourceFromPlan } from '../server/h3-dialogue-policy.js';

const count = (text: string, line: string) => text.split(line).length - 1;
const noAppendix = (text: string) => assert.doesNotMatch(text, /对白硬性规则|逐字台词校验清单|Dialogue: none/);

test('a rebuilt structure gets the script line back inside the last shot, never after the sound fields', () => {
  const source = '一位女子从雾气中走出。\n\n她只说一句话：\n\n“我来收债了。”';
  const rebuilt = [
    'integrated_multimodal_description:',
    'Live-action scene with a woman walking out of the mist.',
    '[Shot 1] She walks toward the camera.',
    '',
    '[Shot 2] At 00:03.000, She stops and looks ahead.',
    '',
    'overall_soundscape:',
    'Wind and footsteps.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const result = appendMissingScriptDialogue(source, rebuilt);
  assert.equal(result.appended, 1);
  assert.match(result.prompt, /\[Shot 2\] At 00:00:03\.000|Shot 2\] At 00:03\.000, She stops and looks ahead\. <d>\[Chinese\] 我来收债了。<\/d>/);
  assert.equal(count(result.prompt, '<d>[Chinese] 我来收债了。</d>'), 1);
  // 台词必须留在时间线里，不能掉到声音/音乐字段之后。
  assert.ok(result.prompt.indexOf('<d>[Chinese]') < result.prompt.indexOf('overall_soundscape:'));
  assert.ok(result.prompt.trimEnd().endsWith('N/A'));
});

test('dialogue that already survived the rebuild is not written twice', () => {
  const source = '她只说一句话：\n\n“我来收债了。”';
  const rebuilt = [
    'integrated_multimodal_description:',
    'A lone figure in the mist.',
    '[Shot 1] She says <d>[Chinese] 我来收债了。</d> and walks on.',
    '',
    'overall_soundscape:',
    'Wind.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const result = appendMissingScriptDialogue(source, rebuilt);
  assert.equal(result.appended, 0);
  assert.equal(result.prompt, rebuilt);
});

type DialogueFailure = {
  code?: string;
  message?: string;
  details?: { dialogue_mismatch?: Record<string, unknown> };
};
const failureOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as DialogueFailure;
  }
  throw new Error('expected the dialogue guard to refuse this prompt');
};

test('no speech instructions are appended and unscripted optimized speech is removed, never spoken', () => {
  const source = '两名宇航员探索洞穴，只有脚步和呼吸。';
  assert.equal(withH3DialoguePolicy(source, '[Shot 1] 两人行走。'), '[Shot 1] 两人行走。');
  const invented = withH3DialoguePolicy(source, '[Shot 1] 两人行走。<d>[English] What is this?</d>');
  assert.equal(invented, '[Shot 1] 两人行走。');
  noAppendix(invented);
});
test('#891 选角主唱与主演姓名不是需要念出的对白', () => {
  const lyric = '<d>[English] Babe, you came out of nowhere</d>';
  const source = `${lyric}\n选角：\n主唱：Matt Wertz\n主演：艾拉`;
  const draft = `[Shot 1] <Subject 1> 演唱 ${lyric}，<Subject 2> 行走。`;
  assert.equal(withH3DialoguePolicy(source, draft), draft);
});

test('explicit dialogue stays exactly once in its existing shot and missing dialogue prevents submission', () => {
  const line = '<d>[Chinese] 我们进去，别碰座椅。</d>';
  const source = `陈屿 (S1) ${line}`;
  const value = withH3DialoguePolicy(source, `[Shot 1] ${source} 人物在洞室门前停住。`);
  assert.ok(value.includes(line)); noAppendix(value);
  assert.equal(count(value, '我们进去，别碰座椅。'), 1);
  assert.throws(() => withH3DialoguePolicy(source, '人物在洞室门前停住。'), /对白遗漏/);
});
test('quoted signs and names stay visible text; actual quoted speech becomes an inline dialogue block', () => {
  const signs = '人物“陈屿”看见标牌“HELLO”。';
  assert.equal(withH3DialoguePolicy(signs, signs), signs);
  assert.equal(withH3DialoguePolicy('陈屿说：“我们进去。”', '陈屿说：“我们进去。”'), '陈屿说：<d>[Chinese] 我们进去。</d>');
});
test('template boxes are not speech and original standalone script lines are retained once', () => {
  const first = '生命体征稳定，大气成分氮氧比例完美，重力0.98G。长官，我们找到了一个完美的伊甸园。';
  const second = '全员保持警戒，别被美丽的风景冲昏了头脑。';
  const source = `按 <d>[Language] 原文</d> 表达：\n"${first}"\n"${second}"`;
  const value = withH3DialoguePolicy(source, source);
  assert.doesNotMatch(value, /\[Language\]|<d>[^<]*原文/); noAppendix(value);
  assert.ok(value.includes(`<d>[Chinese] ${first}</d>`)); assert.equal(count(value, first), 1);
  assert.ok(value.includes(`<d>[Chinese] ${second}</d>`)); assert.equal(count(value, second), 1);
  assert.equal(withH3DialoguePolicy('<d>[Language] 原文</d>', '<d>[Language] 原文</d>'), '');
});
test('consecutive quotes and tagged speech retain source order without copying script context', () => {
  const source = '陈屿 (S1) 说：“我们进去。”\n“别碰座椅。”\n许澈 (S2) <d>[English] Wait.</d>';
  const value = withH3DialoguePolicy(source, source);
  assert.match(value, /陈屿 \(S1\) 说：<d>\[Chinese\] 我们进去。<\/d>/);
  assert.match(value, /<d>\[Chinese\] 别碰座椅。<\/d>/);
  assert.match(value, /许澈 \(S2\) <d>\[English\] Wait\.<\/d>/);
  assert.equal(count(value, 'Wait.'), 1); noAppendix(value);
});
test('same-line speakers do not copy previous dialogue into another speaking turn', () => {
  const source = '按 <d>[Language] 原文</d> 表达：陈屿 (S1) <d>[Chinese] 进去。</d> 许澈 (S2) <d>[English] Wait.</d>';
  const value = withH3DialoguePolicy(source, source);
  assert.doesNotMatch(value, /\[Language\]/);
  assert.equal(count(value, '进去。'), 1); assert.equal(count(value, 'Wait.'), 1);
  const mixed = '陈屿 (S1)说：“进去。” 许澈 (S2) <d>[English] Wait.</d>';
  assert.equal(count(withH3DialoguePolicy(mixed, mixed), '进去。'), 1);
});
test('normalization is idempotent, strips legacy rules, and preserves later material references', () => {
  const source = '陈屿 (S1) <d>[Language] 我们进去。</d>';
  const once = withH3DialoguePolicy(source, source);
  assert.doesNotMatch(once, /\[Language\]/); noAppendix(once);
  assert.equal(withH3DialoguePolicy(source, once), once);
  assert.equal(withH3DialoguePolicy(once, once), once);
  const references = '\n\n人物原型：陈屿使用 <Audio 1> 的声音。';
  const legacy = once + '\n\n对白硬性规则：以下为逐字台词校验清单\n陈屿 (S1) <d>[Chinese] 我们进去。</d>' + references;
  const reapplied = withH3DialoguePolicy(legacy, legacy);
  assert.ok(reapplied.includes(references)); assert.equal(count(reapplied, '我们进去。'), 1); noAppendix(reapplied);
  assert.throws(() => withH3DialoguePolicy('陈屿说：“我们进去。”', '<d>[Language] 我们进去。</d><d>[Language] 新台词</d>'), /未提供的对白/);
});
test('Cantonese follows the speaker profile while identical words by another speaker and explicit English stay distinct', () => {
  const characters = [{ name: '陈屿', description: '粤港澳地区宇航员' }, { name: '许澈', description: '四川宇航员' }];
  const line = '全员保持警戒，别被美丽的风景冲昏了头脑。';
  const source = `陈屿 (S1) <d>[Chinese] ${line}</d>\n许澈 (S2) <d>[Chinese] ${line}</d>\n陈屿 (S1) <d>[English] Wait.</d>\n[Shot 2] (S1) <d>[Chinese] 我们进去。</d>`;
  const value = withH3DialoguePolicy(source, source, characters);
  assert.ok(value.includes(`陈屿 (S1) <d>[Cantonese] ${line}</d>`));
  assert.ok(value.includes(`许澈 (S2) <d>[Chinese] ${line}</d>`));
  assert.equal(count(value, line), 2);
  assert.ok(value.includes('陈屿 (S1) <d>[English] Wait.</d>'));
  assert.ok(value.includes('[Shot 2] (S1) <d>[Cantonese] 我们进去。</d>')); noAppendix(value);
  const inline = '来自香港的陈屿 (S1)说：“我们进去。”';
  assert.match(withH3DialoguePolicy(inline, inline), /<d>\[Cantonese\] 我们进去。<\/d>/);
});

test('explicit Cantonese cue keeps Cantonese tag even for Latin words and emotional voiceover cues', () => {
  const source = 'POV手机拍摄，镜头跟随步伐震动，美女目光从手机望向你。画外音男声慌张的不流利的广东话说“how,...how,...how muchhh?”，美女打量镜头有些嫌弃的表情，然后望着手机用非常流利广东话说“500一飞”并竖起无手机的那只手张开5只手指。画外音男声惊愕“哈....？”';
  const canonical = canonicalizeH3DialogueSource(source);
  assert.ok(canonical.includes('<d>[Cantonese] how,...how,...how muchhh?</d>'));
  assert.ok(canonical.includes('<d>[Cantonese] 500一飞</d>'));
  assert.ok(canonical.includes('<d>[Cantonese] 哈....？</d>'));
  assert.ok(!canonical.includes('[English]'));

  const rendered = `[Shot 1] The off-screen adult male voice (S1) says in an off-screen voiceover: <d>[Cantonese] how,...how,...how muchhh?</d> while the woman's lips remain completely closed. <Subject 1> (S2) says <d>[Cantonese] 500一飞</d> The off-screen male voice (S1) says in an off-screen voiceover: <d>[Cantonese] 哈....？</d> while her lips remain completely closed.`;
  const checked = withH3DialoguePolicy(source, rendered);
  assert.ok(!checked.includes('[English]'));
  assert.equal(count(checked, '<d>[Cantonese]'), 3);
  assert.ok(checked.includes('(S1) says in an off-screen voiceover'));

  const plan = '00:00.000 画外音男声，对白[Cantonese]「how,...how,...how muchhh?」。对白[Cantonese]「500一飞」。画外音男声惊愕，对白[Cantonese]「哈....？」。';
  const fromPlan = dialogueSourceFromPlan(source, plan);
  assert.ok(!/[“”]\s*<d>|<\/d>\s*[“”]/.test(fromPlan));
});
test('sound design passes through without extra rules, even when no speech intent is supplied', () => {
  for (const script of ['无对话，无旁白，无音乐。人物在房间里走动，镜头跟拍。', 'No dialogue, no voiceover. A woman walks across the room.', '两人步行，只听到脚步声。']) {
    assert.equal(withH3DialoguePolicy(script, script), script); noAppendix(script);
  }
});
test('repeated or reordered optimized dialogue fails before billing; intentional repetitions in the source survive', () => {
  const first = '<d>[Chinese] 走吧。</d>', second = '<d>[Chinese] 等等。</d>';
  assert.throws(() => withH3DialoguePolicy(first, `${first} ${first}`), /重复/);
  assert.throws(() => withH3DialoguePolicy(first, `${first} 他说：“走吧。”`), /重复/);
  assert.throws(() => withH3DialoguePolicy(`${first} ${second}`, `${second} ${first}`), /错序/);
  const repeated = `(S1) ${first}\n[Shot 2] (S1) ${first}`;
  assert.equal(count(withH3DialoguePolicy(repeated, repeated), '走吧。'), 2);
  assert.throws(() => withH3DialoguePolicy(`(S1) ${first}`, `(S2) ${first}`), /角色不符|未提供的对白/);
});
test('dialogue stays only in the native timeline, not summary, soundscape or music', () => {
  const line = '<d>[Cantonese] 我返香港。</d>';
  const source = `(S1) ${line}`;
  const rendered = `subject_definitions:\n人物 (S1) 用 <Audio 1> 的音色。\nsummary:\n人物说：${line}\nretention_analysis:\n人物保留。\ndetailed_description:\n[Shot 1] (S1) 说：${line}\noverall_soundscape:\n风声。${line}\nnon_diegetic_music:\nN/A`;
  const value = withH3DialoguePolicy(source, rendered);
  assert.equal(count(value, '我返香港。'), 1);
  assert.match(value, /detailed_description:\n\[Shot 1\] \(S1\) 说：<d>\[Cantonese\]/);
  assert.ok(value.endsWith('non_diegetic_music:\nN/A')); noAppendix(value);
  assert.throws(() => withH3DialoguePolicy(source, rendered.replace(`[Shot 1] (S1) 说：${line}`, '[Shot 1] 人物看向镜头。')), /对白遗漏/);
});
test('task 408 version 2 replay keeps exactly one canonical Cantonese line and no appendix', async () => {
  const fixture = JSON.parse(await fs.readFile(new URL('./fixtures/h3-dialogue-408.json', import.meta.url), 'utf8'));
  const line = '我而家系广州，我需要三百人仔買飞返香港，salute';
  assert.equal(count(fixture.rendered, line), 2);
  assert.ok(fixture.rendered.includes('<d [Cantonese]>'));
  const value = withH3DialoguePolicy(fixture.source, fixture.rendered, fixture.characters);
  assert.equal(count(value, line), 1);
  assert.ok(value.includes(`<d>[Cantonese] ${line}</d>`));
  assert.doesNotMatch(value, /<d \[/); noAppendix(value);
  assert.ok(value.trimEnd().endsWith('non_diegetic_music:\nN/A'));
  assert.equal(withH3DialoguePolicy(fixture.source, value, fixture.characters), value);
  // The failed retry did not persist its rejected draft, so its exact difference is unknown.
  // Exercise punctuation variants of the saved draft as regressions; duplicate detection
  // remains an internal verifier for the automatic repair path.
  const box = `<d [Cantonese]>${line}</d>`;
  for (const written of [`${line}。`, line.replace('，', ',')]) {
    const repaired = withH3DialoguePolicyReport(
      fixture.source,
      fixture.rendered.replace(box, `<d [Cantonese]>${written}</d>`),
      fixture.characters,
    );
    assert.equal(repaired.normalizedPunctuation, 1);
    assert.equal(count(repaired.prompt, line), 1);
    assert.ok(repaired.prompt.includes(`<d>[Cantonese] ${line}</d>`));
  }
  const doubled = failureOf(() => withH3DialoguePolicy(
    fixture.source,
    fixture.rendered.replace(box, `${box} 又说 ${box}`),
    fixture.characters,
  ));
  assert.match(doubled.message || '', /重复/);
  assert.ok((doubled.message || '').includes(line));
  assert.equal(doubled.details?.dialogue_mismatch?.reason, 'duplicate');
});
test('paired native scene transitions continue one line across cuts without a repeated script appendix', () => {
  const source = '(S1) <d>[Cantonese] 我哋出发，返香港。</d>';
  const rendered = '[Shot 1] (S1) 用 <Audio 2> 的音色说 <d>[Cantonese] 我哋出发，<scenetrans></d>\n[Shot 2] At 00:03.000, (S1) 用 <Audio 2> 的音色继续 <d>[Cantonese] <scenetrans>返香港。</d>';
  const value = withH3DialoguePolicy(source, rendered);
  assert.equal(value, rendered); noAppendix(value);
  assert.equal(count(value, '<scenetrans>'), 2);
  assert.throws(() => withH3DialoguePolicy(source, rendered.replace('[Shot 2] At 00:03.000, (S1)', '[Shot 2] At 00:03.000, (S2)')), /未提供的对白/);
  const english = '(S1) <d>[English] Hold on.</d>';
  assert.doesNotThrow(() => withH3DialoguePolicy(english, '(S1) <d>[English] Hold<scenetrans></d>\n[Shot 2] (S1) <d>[English] <scenetrans>on.</d>'));
  const simultaneous = '(S1,S2) <d>[Chinese] 出发！</d>';
  assert.equal(withH3DialoguePolicy(simultaneous, simultaneous), simultaneous);
});
test('a re-sent prompt is converged instead of refused, and never gains words it never had', () => {
  const script = '陈屿 (S1) 说：“我们进去。”';
  const duplicated = '[Shot 1] 陈屿 (S1) 说：<d>[Chinese] 我们进去。</d>\n[Shot 2] 背影。陈屿 (S1) 又说：<d>[Chinese] 我们进去。</d>';
  assert.throws(() => withH3DialoguePolicy(script, duplicated), /重复/);
  const converged = withH3DialoguePolicy(script, duplicated, [], { strict: false });
  assert.equal(count(converged, '我们进去。'), 1); noAppendix(converged);
  assert.equal(withH3DialoguePolicy(script, converged, [], { strict: false }), converged);
  // A video that already exists is not given a line it was never generated with.
  const silent = '[Shot 1] 陈屿站在雨里，嘴一直闭着。';
  assert.equal(withH3DialoguePolicy(script, silent, [], { strict: false }), silent);
  // The legacy appendix is still removed here, which is the whole point of the 2K boost path.
  const legacy = `${silent}\n\n对白硬性规则：只允许原剧本明确提供的逐字台词。\n<d>[Chinese] 我们进去。</d>`;
  const stripped = withH3DialoguePolicy(script, legacy, [], { strict: false });
  assert.equal(stripped.trimEnd(), silent); noAppendix(stripped);
});
test('punctuation and whitespace never decide submission: the script owns them, and it is reported', () => {
  const line = '我而家系广州，我需要三百人仔買飞返香港，salute';
  const source = `(S1) 说：“${line}”`;
  const relaxed = [`${line}。`, line.replace('，', ','), line.replace('salute', 'salute！')];
  for (const written of relaxed) {
    const report = withH3DialoguePolicyReport(source, `[Shot 1] (S1) 说 <d>[Chinese] ${written}</d>`);
    assert.equal(report.normalizedPunctuation, 1);
    assert.ok(report.prompt.includes(`<d>[Chinese] ${line}</d>`), report.prompt);
    assert.equal(count(report.prompt, line), 1);
    // Converging is idempotent: the script's punctuation is now the only copy left.
    assert.equal(withH3DialoguePolicyReport(source, report.prompt).normalizedPunctuation, 0);
  }
  // Whitespace was already ignored, so it is not a repair and must not be reported as one.
  const spaced = withH3DialoguePolicyReport(source, `[Shot 1] (S1) 说 <d>[Chinese] ${line.replace('，', '， ')}</d>`);
  assert.equal(spaced.normalizedPunctuation, 0);
  assert.ok(spaced.prompt.includes(`<d>[Chinese] ${line}</d>`));
});
test('a real rewrite still blocks submission, and the failure names the line instead of guessing', () => {
  const line = '我们进去，别碰座椅。';
  const source = `(S1) 说：“${line}”`;
  const invented = failureOf(() => withH3DialoguePolicy(source, '[Shot 1] (S1) 说 <d>[Chinese] 我们进去。</d>'));
  assert.equal(invented.code, 'H3_DIALOGUE_MISMATCH');
  assert.match(invented.message || '', /未提供的对白/);
  assert.ok((invented.message || '').includes('我们进去。'));
  assert.ok((invented.message || '').includes(line));
  assert.equal(invented.details?.dialogue_mismatch?.reason, 'invented');
  assert.equal(invented.details?.dialogue_mismatch?.optimized_line, '我们进去。');
  assert.deepEqual(invented.details?.dialogue_mismatch?.script_lines, [line]);

  const script = '(S1) <d>[Chinese] 走吧。</d>';
  const duplicated = failureOf(() => withH3DialoguePolicy(script, `${script} (S1) 又说：<d>[Chinese] 走吧。</d>`));
  assert.match(duplicated.message || '', /重复/);
  assert.ok((duplicated.message || '').includes('走吧。'));
  assert.equal(duplicated.details?.dialogue_mismatch?.reason, 'duplicate');

  const missing = failureOf(() => withH3DialoguePolicy(script, '[Shot 1] (S1) 看向镜头，嘴闭着。'));
  assert.match(missing.message || '', /对白遗漏/);
  assert.ok((missing.message || '').includes('走吧。'));
  assert.equal(missing.details?.dialogue_mismatch?.reason, 'missing');
  assert.equal(missing.details?.dialogue_mismatch?.index, 1);
});
test('generation automatically fixes rewritten and duplicated dialogue without discarding the shot', async () => {
  const source = '(S1) <d>[Cantonese] 我返香港。</d>';
  for (const written of ['我去北京。', '我返香港。</d> (S1) 又说 <d>[Cantonese] 我返香港。']) {
    let calls = 0;
    const result = await repairH3DialoguePolicy(source,
      `detailed_description:\n[Shot 1] 自拍镜头摇晃，(S1) 说 <d>[Cantonese] ${written}</d>\noverall_soundscape:\n风声。`, [],
      async () => { calls++; throw new Error('no upstream call needed'); });
    assert.equal(calls, 0);
    assert.equal(result.method, 'inline');
    assert.match(result.prompt, /自拍镜头摇晃/);
    assert.equal(count(result.prompt, '我返香港。'), 1);
    assert.doesNotMatch(result.prompt, /我去北京/);
    assert.doesNotThrow(() => withH3DialoguePolicy(source, result.prompt));
  }
});
test('missing, reordered and wrong-speaker lines are repaired as a timeline, then generation continues', async () => {
  const source = '(S1) <d>[Chinese] 走吧。</d>\n(S2) <d>[Chinese] 等等。</d>';
  const corrected = `detailed_description:\n[Shot 1] 跟拍，两人依次说话。${source}\noverall_soundscape:\n风声。`;
  const drafts = [
    '[Shot 1] 人物走动，无台词。',
    '(S2) <d>[Chinese] 等等。</d>\n(S1) <d>[Chinese] 走吧。</d>',
    '(S2) <d>[Chinese] 走吧。</d>\n(S1) <d>[Chinese] 等等。</d>',
  ];
  for (const draft of drafts) {
    let calls = 0;
    const result = await repairH3DialoguePolicy(source, draft, [], async messages => {
      calls++; assert.ok(messages.user.includes(source)); return corrected;
    });
    assert.equal(calls, 1);
    assert.equal(result.method, 'chat');
    assert.match(result.prompt, /跟拍/);
    assert.equal(count(result.prompt, '走吧。'), 1);
    assert.equal(count(result.prompt, '等等。'), 1);
    assert.doesNotThrow(() => withH3DialoguePolicy(source, result.prompt));
  }
});
test('unavailable or faulty repair still submits the original words and reference bindings', async () => {
  const source = '(S1) 用 <Audio 1> 说 <d>[Chinese] 重力0.98G，开始。</d> <Picture 2> 提供身份。';
  for (const repair of [async () => { throw new Error('502'); }, async () => '<d>[Chinese] 新台词。</d>']) {
    const result = await repairH3DialoguePolicy(source, '[Shot 1] 人物站着。', [], repair);
    assert.equal(result.method, 'source');
    assert.match(result.prompt, /重力0\.98G，开始。/);
    assert.match(result.prompt, /<Audio 1>/);
    assert.match(result.prompt, /<Picture 2>/);
    assert.doesNotMatch(result.prompt, /新台词/);
  }
  assert.throws(() => withH3DialoguePolicy(source, source.replace('0.98', '098')), /未提供的对白/);
  // 剧本没有这句台词：删除时连前面的说话人标签一起删，不留"他说："这种空标签。
  assert.equal((await repairH3DialoguePolicy('只有脚步声。', '他说：“自创台词。”')).prompt, '');
});

test('unquoted "speaker: words" script lines are speech, not inventions', async () => {
  // gen 421 的剧本写法：女鬼（内心台词）：谁把乐高扔地上的啊！！！／年轻人：姐，你鬼设崩了。
  const source = [
    '4-8秒\t高能转折： 女鬼往前踏了一步，光脚踩在乐高积木上。',
    '女鬼（内心台词）： 谁把乐高扔地上的啊！！！',
    '女鬼（破防）： 我不干了！这届人类太难吓了！',
    '12-15秒\t反转结局： 客厅灯突然亮了。\t年轻人： 姐，你鬼设崩了。',
    '音效： 布料撕裂声 + 哐当倒地声',
  ].join('\n');
  const rendered = [
    '[Shot 1] 女鬼踩到乐高。女鬼内心台词：<d>[Chinese] 谁把乐高扔地上的啊！！！</d>',
    '[Shot 2] 她摔了个四脚朝天。女鬼破防：<d>[Chinese] 我不干了！这届人类太难吓了！</d>',
    '[Shot 3] 客厅灯亮了。年轻人：<d>[Chinese] 姐，你鬼设崩了。</d>',
  ].join('\n');
  const report = withH3DialoguePolicyReport(source, rendered);
  assert.equal(count(report.prompt, '谁把乐高扔地上的啊！！！'), 1);
  assert.equal(count(report.prompt, '姐，你鬼设崩了。'), 1);
  // 优化稿漏掉的剧本台词必须报出来，而不是被当成"自创台词"删掉。
  assert.throws(
    () => withH3DialoguePolicy(source, '[Shot 1] 女鬼踩到乐高。<d>[Chinese] 谁把乐高扔地上的啊！！！</d>'),
    /对白遗漏/,
  );
  // 制作说明与分段说明不是台词：音效/字幕/场景分段里的文字不得被塞进 <d>。
  const descriptors = [
    '0-4秒\t恐怖氛围： 昏暗客厅，电视雪花闪烁。',
    '8-12秒\t狼狈场面： 她单脚跳着，摔了个四脚朝天。',
    '音效： 布料撕裂声 + 哐当倒地声',
    '字幕： 鬼生艰难，不如当个宅女。',
  ].join('\n');
  assert.equal(withH3DialoguePolicy(descriptors, descriptors), descriptors);
});

test('storyboard field labels never become dialogue, while nested 台词 fields keep only the spoken words', () => {
  const source = '场次：S01  时长：5s  景别：中景  机位：客厅平视  运镜：缓慢拉远  画面：女子抱着一袋零食坐上沙发。  声音：零食袋窸窣声。  台词：女子：一个人住，终于什么都能自己决定了。  衔接：切至餐桌。';
  const canonical = canonicalizeH3DialogueSource(source);
  assert.doesNotMatch(canonical, /<d>\[Chinese\] S01/);
  assert.match(canonical, /台词：女子：<d>\[Chinese\] 一个人住，终于什么都能自己决定了。<\/d>/);
  assert.doesNotMatch(canonical, /<d>[^<]*衔接/);
});

test('storyboard dialogue accepts line breaks, quoted words and ordinary speech cues', () => {
  for (const separator of ['\n', '  ']) {
    const source = [
      '场次：S01 时长：5s 景别：中景 机位：平视',
      '画面：女子放下猫碗。',
      '台词：女子（无奈）： “好的，房东，您先吃。”',
      '衔接：切黑。',
    ].join(separator);
    const canonical = canonicalizeH3DialogueSource(source);
    assert.deepEqual([...canonical.matchAll(/<d>\[[^\]]+\]([\s\S]*?)<\/d>/g)].map(match => match[1].trim()), ['好的，房东，您先吃。']);
  }
  assert.equal(canonicalizeH3DialogueSource('台词：我们走吧。'), '台词：<d>[Chinese] 我们走吧。</d>');
  const metadata = '场次：S01\n景别：中景\n机位：平视\n衔接：切至餐桌。';
  assert.equal(canonicalizeH3DialogueSource(metadata), metadata);
});

test('the one-line storyboard keeps every field apart and subtitles stay visible text', () => {
  const gap = '\u3000';
  const line = (...fields: string[]) => fields.join(gap);
  const s01 = line(
    '场次：S01', '时长：2.2s（0.0–2.2）', '景别：中景', '机位：床面高度，向下俯 15°，贴左后墙角',
    '运镜：极缓横移 20cm + 手持微浮 [补]', '画面：城中村一楼隔间，街灯从布帘缝里斜切进来。',
    '特效层：光带内粉尘随气流上浮，不遮挡墙面与床。', '声音：底噪 -38dB；空调压缩机约 120Hz 嗡鸣。',
    '台词：无对白。字幕（白字黑边，居中方）原文：「我住的环境大概像这样」',
    '衔接：同一空间，光位不变，下一镜从右后方切入。',
  );
  const s02 = line(
    '场次：S02', '时长：2.4s（2.2–4.6）', '景别：中近景→近景', '机位：平视略低 5°',
    '画面：女生侧坐床垫边，低头看手机。',
    '台词：字幕｜楼主帖文（逐字）：「帮女粉发个帖子吧 坐标广州 04年 164 128」',
    '衔接：手机屏在画面下方形成主光。',
  );
  const s03 = line(
    '场次：S03', '时长：2.4s（4.6–7.0）', '画面：地砖缝、墙脚、出风口三个落点串在一镜内。',
    '台词：字幕｜房间照压字（逐字）：「有老鼠也有蟑螂，而且特别不隔音，很潮湿。」',
    '衔接：粉尘的沉降方向指向床侧手机屏。',
  );
  const s04 = line(
    '场次：S04', '时长：3.0s（7.0–10.0）', '画面：拇指上滑私信截图，焦点拉到窗外。',
    '台词：字幕｜私信截图（逐字）：「我希望大哥一个月可以给我7k的生活费。」',
    '衔接：定格窗外灯，手机屏暗下去收尾。',
  );
  const source = [s01, s02, s03, s04].join('\n\n');
  // 这四场没有人说话：字幕、压字、截图都是画面上的字，不进 <d>，也不吞掉后面的衔接。
  assert.equal(canonicalizeH3DialogueSource(source), source);
  // 同一套单行分镜里，真正的对白仍然只包住台词本身。
  const spoken = line('场次：S05', '景别：中景', '画面：她放下猫碗。', '台词：女子：好的，房东，您先吃。', '衔接：切黑。');
  assert.match(canonicalizeH3DialogueSource(spoken), /台词：女子：<d>\[Chinese\] 好的，房东，您先吃。<\/d>\u3000衔接：切黑。$/);
});

test('an english empty shot stays prose: ratio, lens and "no captions" are not speech', () => {
  const shot = 'Vertical 9:16, 2.2s, handheld documentary, dim light. EMPTY SHOT — absolutely no people, '
    + 'no human figure, no hands in frame. Cramped ground-floor room in a Guangzhou urban village: peeling '
    + 'white walls, barred window behind a thin curtain. Slow 20cm lateral drift with slight handheld float, '
    + '24mm f/2.0. Fine dust drifting upward only inside the light band. No music, distant traffic, '
    + 'AC compressor drone. No text, no captions.';
  assert.equal(canonicalizeH3DialogueSource(shot), shot);
});

test('english production fields and subtitles are never spoken', () => {
  for (const field of [
    'Aspect: 9:16',
    'Duration: 2.2s',
    'Lens: 24mm f/2.0',
    'Camera: slow lateral drift',
    'Sound: AC compressor drone',
    'Lighting: 3000K streetlight',
    'Subtitle: "I live like this."',
    'Caption: no people in frame',
  ]) {
    assert.equal(canonicalizeH3DialogueSource(field), field, field);
  }
});

test('english speech needs a cue, quotes or a speaker id', () => {
  assert.match(canonicalizeH3DialogueSource('Dialogue: "I rented a room in Guangzhou."'), /<d>\[English\] I rented a room in Guangzhou\.<\/d>/);
  assert.match(canonicalizeH3DialogueSource('Voiceover: "I rented a room in Guangzhou."'), /<d>\[English\] I rented a room in Guangzhou\.<\/d>/);
  assert.match(canonicalizeH3DialogueSource('Woman: "I\'m home."'), /<d>\[English\] I\'m home\.<\/d>/);
  assert.match(canonicalizeH3DialogueSource('S1: "I live like this."'), /<d>\[English\] I live like this\.<\/d>/);
  // 句中 "Atmosphere: hazy" 与 "Woman: hi" 词形相同，不能靠词形猜成台词。
  const midSentence = 'The room is dark. Atmosphere: hazy.';
  assert.equal(canonicalizeH3DialogueSource(midSentence), midSentence);
});

test('dialogue repair keeps scripted lines instead of whole storyboard paragraphs', async () => {
  const lines = ['一个人住，终于什么都能自己决定了。', '我就回一封邮件。', '好的，房东，您先吃。'];
  const source = lines.map((line, index) =>
    '场次：S0' + (index + 1) + ' 时长：5s 景别：中景 画面：女子看猫。 台词：女子：' + line + ' 衔接：下一镜。',
  ).join('\n\n');
  const rendered = 'detailed_description:\n' + lines.map((line, index) =>
    '[Shot ' + (index + 1) + '] 女子 (S1) 说 <d>[Chinese] ' + line + '</d>',
  ).join('\n');
  const repaired = await repairH3DialoguePolicy(source, rendered, [], async () => {
    assert.fail('correct dialogue must not trigger a model repair');
  });
  assert.equal(repaired.method, 'none');
  assert.equal(repaired.prompt, rendered);
});

test('deleting a line removes its speaker label instead of leaving an empty cue', async () => {
  const rendered = '[Shot 1] 她站住了。女鬼内心台词：“谁把乐高扔地上的啊！！！” 音效：咔哒一声。';
  const value = withH3DialoguePolicy('只有脚步声。', rendered);
  assert.equal(value, '[Shot 1] 她站住了。 音效：咔哒一声。');
  const bare = await repairH3DialoguePolicy(
    '只有脚步声。',
    '[Shot 1] 客厅灯亮了。年轻人：<d>[English] 姐，你踩着我拼了两天的霍格沃茨城堡了。</d>',
  );
  assert.equal(bare.prompt, '[Shot 1] 客厅灯亮了。');
});
// 分段导演把整段写成一行、用全角冒号、"说到/讲/说完"引台词——这是线上真实形状（长视频 2be57daf 第 1 段）。
// 旧实现只认行首半角冒号和"说道"，于是这段被当成无台词散文原样提交，同一句被念了两遍。
test('one-line planner output with full-width colons keeps each line exactly once', () => {
  const rendered = 'subject_definitions：老华，18岁年轻亚洲男性。summary：老华开场讲“全网都在说不烧心”，再解释是夸饭馆“贵是贵了点，但吃了不烧心”。integrated_multimodal_description：0-3秒对着镜头开口；3-7秒说到“胃食管反流”时手掌按上腹；11-15秒说完“贵是贵了点，但吃了不烧心”，保持停顿。';
  const value = withH3DialoguePolicy(rendered, rendered);
  assert.doesNotMatch(value, /全网都在说不烧心/);
  assert.equal(count(value, '贵是贵了点，但吃了不烧心'), 1);
  assert.equal(count(value, '胃食管反流'), 1);
  assert.match(value, /说到<d>\[Chinese\] 胃食管反流<\/d>/);
  assert.match(value, /说完<d>\[Chinese\] 贵是贵了点，但吃了不烧心<\/d>/);
  noAppendix(value);
});
test('a Cantonese box is rewritten into Cantonese speech while Chinese boxes stay put', async () => {
  const prompt = 'integrated_multimodal_description：他说<d>[Cantonese] 后来才知道，是夸饭馆的</d>，又说<d>[Chinese] 我不饿</d>。';
  const sent: string[][] = [];
  const result = await localizeCantoneseDialogue(prompt, async messages => {
    sent.push(JSON.parse(messages.user).lines);
    return JSON.stringify({ lines: ['後嚟先知道，係讚間舖嘅'] });
  });
  assert.equal(result.converted, 1);
  assert.deepEqual(sent, [['后来才知道，是夸饭馆的']]);
  assert.match(result.prompt, /<d>\[Cantonese\] 後嚟先知道，係讚間舖嘅<\/d>/);
  assert.match(result.prompt, /<d>\[Chinese\] 我不饿<\/d>/);
});

test('an unusable Cantonese rewrite is ignored instead of replacing the scripted line', async () => {
  const prompt = '说到<d>[Cantonese] 贵是贵了点，但吃了不烧心</d>时他抬手。';
  for (const answer of ['not json', '{"lines":[]}', '{"lines":["一句","两句"]}']) {
    const result = await localizeCantoneseDialogue(prompt, async () => answer);
    assert.equal(result.converted, 0);
    assert.equal(result.prompt, prompt);
  }
  const thrown = await localizeCantoneseDialogue(prompt, async () => { throw new Error('upstream down'); });
  assert.equal(thrown.converted, 0);
  assert.equal(thrown.prompt, prompt);
});
test('lost Unicode is rejected while readable Chinese and normal questions survive', () => {
  assert.equal(looksLikeLostUnicode('15?,?????????????????????0-2????????????????'), true);
  assert.equal(looksLikeLostUnicode('15秒，两名宇航员陈屿与许澈转身进入洞穴，发现空驾驶座。'), false);
  assert.equal(looksLikeLostUnicode('What happened? Why did it move?'), false);
  const text = '陈屿说：“我们进去。”\n肋骨通道→巨型空座';
  assert.equal(JSON.parse(Buffer.from(JSON.stringify({ prompt: text }), 'utf8').toString('utf8')).prompt, text);
});

// 提示词语言可以选英文/中文，但 <d> 里的台词是“原文照念”，从来不属于可以翻译的部分。
// 这一组用例钉住确定性层：正文换语言不影响台词，台词被译或被打上别的 [Language] 时按剧本恢复。
test('switching the prompt language never rewrites a <d> line or its [Language] tag', () => {
  const line = '<d>[Chinese] 我就回一封邮件。</d>';
  const source = `女子 (S1) ${line}`;
  // 英文正文 + 中文台词：合法，台词原样保留一次。
  const kept = withH3DialoguePolicy(source, `[Shot 1] The woman looks up from the laptop and says ${line} while the kettle ticks.`);
  assert.equal(count(kept, line), 1);

  // 台词被译成英文：不静默放行，按剧本拒收（错的是优化稿，不是剧本）。
  const translated = '[Shot 1] The woman says <d>[English] I am just answering one email.</d> while the kettle ticks.';
  const failure = failureOf(() => withH3DialoguePolicy(source, translated));
  assert.equal(failure.code, 'H3_DIALOGUE_MISMATCH');
  assert.match(String(failure.message), /我就回一封邮件/);

  // 字没动、只把语言标签换成 [English]：按剧本把标签和文字一起恢复。
  const retagged = '[Shot 1] The woman says <d>[English] 我就回一封邮件。</d> while the kettle ticks.';
  assert.match(withH3DialoguePolicy(source, retagged), /<d>\[Chinese\] 我就回一封邮件。<\/d>/);
});
