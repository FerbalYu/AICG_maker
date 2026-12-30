import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkH3ProseLanguage,
  collectH3PromptWarnings,
  deriveScriptCutTimes,
  detectH3ProseLanguage,
  inspectH3ProseLanguage,
  retimeH3CutTimes,
  validateH3Prompt,
} from '../server/h3-prompt-validator.js';
import { collectH3ShotDurationWarnings, parseH3ShotIntervals } from '../server/h3-combat-timeline.js';

test('H3 validator accepts a compliant text-to-video prompt', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot 1] Live-action, a medium shot shows a cyclist waiting beneath a streetlamp. [Shot 2] At 00:03.000, the camera pushes in as she opens her umbrella.',
    '',
    'overall_soundscape: Light rain taps on the pavement. The umbrella canopy snaps open.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');

  assert.equal(validateH3Prompt(prompt, { prompt: 'ignored', duration: 6, ratio: '16:9' }), prompt);
});

test('H3 validator canonicalizes common Chat timestamp drift', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot 1] Live-action, a medium shot shows a cyclist waiting beneath a streetlamp. [Shot 2]\n at 0:03.00 she opens her umbrella.',
    '',
    'overall_soundscape: Light rain taps on the pavement.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const expected = [
    'integrated_multimodal_description: [Shot 1] Live-action, a medium shot shows a cyclist waiting beneath a streetlamp. [Shot 2] At 00:03.000, she opens her umbrella.',
    '',
    'overall_soundscape: Light rain taps on the pavement.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');

  assert.equal(validateH3Prompt(prompt, { prompt: 'ignored', duration: 6, ratio: '16:9' }), expected);
});

test('H3 validator strips a timestamp from Shot 1 while keeping later cut times', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot 1] at 0:00.00, Live-action, a medium shot shows a cyclist waiting beneath a streetlamp. [Shot 2] At 00:03.000, the camera pushes in as she opens her umbrella.',
    '',
    'overall_soundscape: Light rain taps on the pavement. The umbrella canopy snaps open.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const expected = [
    'integrated_multimodal_description: [Shot 1] Live-action, a medium shot shows a cyclist waiting beneath a streetlamp. [Shot 2] At 00:03.000, the camera pushes in as she opens her umbrella.',
    '',
    'overall_soundscape: Light rain taps on the pavement. The umbrella canopy snaps open.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');

  assert.equal(validateH3Prompt(prompt, { prompt: 'ignored', duration: 6, ratio: '16:9' }), expected);
});

test('H3 validator strips CJK-spaced Shot 1 timestamps', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot\u30001] 在 00：00.00，Live-action, a medium shot shows a cyclist waiting beneath a streetlamp. [Shot 2] At 00:03.000, the camera pushes in as she opens her umbrella.',
    '',
    'overall_soundscape: Light rain taps on the pavement. The umbrella canopy snaps open.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const expected = [
    'integrated_multimodal_description: [Shot 1] Live-action, a medium shot shows a cyclist waiting beneath a streetlamp. [Shot 2] At 00:03.000, the camera pushes in as she opens her umbrella.',
    '',
    'overall_soundscape: Light rain taps on the pavement. The umbrella canopy snaps open.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');

  assert.equal(validateH3Prompt(prompt, { prompt: 'ignored', duration: 6, ratio: '16:9' }), expected);
});

test('H3 validator still rejects a later shot with no timestamp', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot 1] A cyclist waits. [Shot 2] She rides away.',
    '',
    'overall_soundscape: Rain falls.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const repaired = validateH3Prompt(prompt, { prompt: 'ignored', duration: 6, ratio: '16:9' });
  assert.match(repaired, /\[Shot 1\] A cyclist waits\. \[Shot 2\] At 00:0[0-5]\.\d{3}, She rides away\./);
});

test('H3 validator requires FL2VA and L2VA to name the actual final shot', () => {
  const fl2va = [
    'How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 2) aligns with the 8.00-second mark of the target video.',
    '',
    'integrated_multimodal_description: [Shot 1] A closed umbrella rests beside a bicycle. [Shot 2] At 00:04.000, the cyclist opens it and settles into the final composition from Picture 2.',
    '',
    'overall_soundscape: Rain falls steadily. The umbrella runner clicks upward.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.equal(
    validateH3Prompt(fl2va, {
      prompt: 'ignored',
      duration: 8,
      imageUrl: 'data:image/png;base64,Zmlyc3Q=',
      lastFrameUrl: 'data:image/png;base64,bGFzdA==',
    }),
    fl2va,
  );

  const l2va = [
    'How the reference pictures align with the target video — <Picture 1> (from [Shot 2]) aligns with the 6.00-second mark of the target video.',
    '',
    'integrated_multimodal_description: [Shot 1] An intact glass rests near a table edge. [Shot 2] At 00:03.000, it falls and settles into the exact final arrangement from <Picture 1>.',
    '',
    'overall_soundscape: The glass scrapes across wood. Fragments stop sliding on the floor.',
    '',
    'non_diegetic_music: A low electronic pulse ends after the impact.',
  ].join('\n');
  assert.equal(
    validateH3Prompt(l2va, { prompt: 'ignored', duration: 6, lastFrameUrl: 'data:image/png;base64,bGFzdA==' }),
    l2va,
  );
});

test('H3 validator rejects a keyframe alignment that points to the wrong final shot', () => {
  const prompt = [
    'How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the 8.00-second mark of the target video.',
    '',
    'integrated_multimodal_description: [Shot 1] The cyclist holds a closed umbrella. [Shot 2] At 00:04.000, she opens it into Picture 2.',
    '',
    'overall_soundscape: Rain falls steadily.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.throws(
    () => validateH3Prompt(prompt, {
      prompt: 'ignored',
      duration: 8,
      imageUrl: 'data:image/png;base64,Zmlyc3Q=',
      lastFrameUrl: 'data:image/png;base64,bGFzdA==',
    }),
    { code: 'H3_PROMPT_FORMAT_INVALID' },
  );
});

test('H3 validator enforces reference labels, retention, and Ref2VA section order', () => {
  const prompt = [
    'subject_definitions:',
    '<Subject 1> is the woman in <Picture 1>, wearing a red raincoat.',
    '',
    'summary:',
    '[reference generation] The target video follows <Subject 1> through a rain-soaked street.',
    '',
    'retention_analysis:',
    '<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - retain her identity and red raincoat.',
    '',
    'detailed_description:',
    'The target video uses a live-action cinematic style with cool rain reflections.',
    '[Shot 1] <Subject 1> waits beneath a streetlamp while rain gathers on her coat. [Shot 2] At 00:03.000, the camera tracks with <Subject 1> as she walks away.',
    '',
    'overall_soundscape:',
    'Rain strikes the pavement. Her footsteps splash through shallow water.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  assert.equal(
    validateH3Prompt(prompt, {
      prompt: 'ignored',
      duration: 6,
      referenceImageUrls: ['data:image/png;base64,cmVmZXJlbmNl'],
    }),
    prompt,
  );
});

test('H3 validator inserts a Ref2VA style lead when detailed_description starts at Shot 1', () => {
  const prompt = [
    'subject_definitions:',
    '<Subject 1> is the woman in <Picture 1>, wearing a red raincoat.',
    '',
    'summary:',
    '[reference generation] The target video follows <Subject 1> through a rain-soaked street.',
    '',
    'retention_analysis:',
    '<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - retain her identity and red raincoat.',
    '',
    'detailed_description:',
    '[Shot 1] <Subject 1> waits beneath a streetlamp while rain gathers on her coat. [Shot 2] At 00:03.000, the camera tracks with <Subject 1> as she walks away.',
    '',
    'overall_soundscape:',
    'Rain strikes the pavement. Her footsteps splash through shallow water.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const expected = [
    'subject_definitions:',
    '<Subject 1> is the woman in <Picture 1>, wearing a red raincoat.',
    '',
    'summary:',
    '[reference generation] The target video follows <Subject 1> through a rain-soaked street.',
    '',
    'retention_analysis:',
    '<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - retain her identity and red raincoat.',
    '',
    'detailed_description:',
    'Cinematic live-action coverage with consistent lighting, color, and identity continuity. [Shot 1] <Subject 1> waits beneath a streetlamp while rain gathers on her coat. [Shot 2] At 00:03.000, the camera tracks with <Subject 1> as she walks away.',
    '',
    'overall_soundscape:',
    'Rain strikes the pavement. Her footsteps splash through shallow water.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  assert.equal(
    validateH3Prompt(prompt, {
      prompt: 'ignored',
      duration: 6,
      referenceImageUrls: ['data:image/png;base64,cmVmZXJlbmNl'],
    }),
    expected,
  );
});

test('H3 validator clamps end-of-duration cut times inside the target length', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot 1] A cyclist waits. [Shot 2] At 00:06.000, she rides away. [Shot 3] At 00:06.000, rain thickens.',
    '',
    'overall_soundscape: Rain falls.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const repaired = validateH3Prompt(prompt, { prompt: 'ignored', duration: 6 });
  assert.match(repaired, /\[Shot 2\] At 00:0[0-5]\.\d{3}, she rides away\./);
  assert.match(repaired, /\[Shot 3\] At 00:0[0-5]\.\d{3}, rain thickens\./);
  const times = [...repaired.matchAll(/\[Shot (\d+)\] At (\d{2}):(\d{2}\.\d{3}),/g)].map((match) => ({
    shot: Number(match[1]),
    time: Number(match[2]) * 60 + Number(match[3]),
  }));
  assert.equal(times.length, 2);
  assert.equal(times[0].shot, 2);
  assert.equal(times[1].shot, 3);
  assert.ok(times[0].time > 0);
  assert.ok(times[1].time > times[0].time);
  assert.ok(times[1].time < 6);
});

test('H3 validator rejects malformed sections, cut timing, and soundscape length', () => {
  const invalidOrder = [
    'overall_soundscape: Rain falls.',
    '',
    'integrated_multimodal_description: [Shot 1] A cyclist waits.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.throws(() => validateH3Prompt(invalidOrder, { prompt: 'ignored', duration: 6 }), {
    code: 'H3_PROMPT_FORMAT_INVALID',
  });

  const invalidTiming = [
    'integrated_multimodal_description: [Shot 1] A cyclist waits. [Shot 2] At 00:06.000, she rides away.',
    '',
    'overall_soundscape: Rain falls.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const repairedTiming = validateH3Prompt(invalidTiming, { prompt: 'ignored', duration: 6 });
  assert.match(repairedTiming, /\[Shot 2\] At 00:0[0-5]\.\d{3}, she rides away\./);
  assert.doesNotMatch(repairedTiming, /\[Shot 2\] At 00:06\.000,/);

  const invalidSoundscape = [
    'integrated_multimodal_description: [Shot 1] A cyclist waits.',
    '',
    'overall_soundscape: Rain falls. Tires hiss. A bell rings. A door closes. Thunder rolls.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.throws(() => validateH3Prompt(invalidSoundscape, { prompt: 'ignored', duration: 6 }), {
    code: 'H3_PROMPT_FORMAT_INVALID',
  });
});

test('H3 validator accepts a Chinese soundscape within the sentence limit', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot 1] 实拍、电影感，竖屏 9:16 自拍视角构图。',
    '',
    'overall_soundscape: 户外自然环境音贯穿全片：微风轻拂树叶，发出柔和的沙沙声；远处偶尔传来稀疏的鸟鸣；微弱的白噪音均匀铺陈。动作音随镜头同步出现。风渐平息时，环境音缓缓归于宁静。',
    '',
    'non_diegetic_music: 无音乐，仅环境音与动作音。',
  ].join('\n');
  assert.equal(
    validateH3Prompt(prompt, { prompt: 'ignored', duration: 6, ratio: '9:16' }),
    prompt,
  );
});

test('H3 validator counts Chinese sentence terminators instead of ignoring them', () => {
  // 5 个中文句，超过 overall_soundscape 的 4 句上限。修复前中文句读不被计数，
  // 恒返回 1，这条限制对中文完全失效。
  const tooManyChineseSentences = [
    'integrated_multimodal_description: [Shot 1] 实拍、电影感。',
    '',
    'overall_soundscape: 风声。雨声。鸟鸣。车流。人声。',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.throws(
    () => validateH3Prompt(tooManyChineseSentences, { prompt: 'ignored', duration: 6, ratio: '9:16' }),
    { code: 'H3_PROMPT_FORMAT_INVALID' },
  );
});

test('H3 validator does not count decimal points as sentence terminators', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot 1] A cyclist waits at 0.00 seconds beside a 9.16 sign.',
    '',
    'overall_soundscape: Rain falls steadily.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.equal(validateH3Prompt(prompt, { prompt: 'ignored', duration: 6, ratio: '16:9' }), prompt);
});

test('H3 validator accepts <scenetrans> paired across a cut', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot 1] Live-action, a medium shot shows a woman about to speak. (S1) <d>[English] "Wait—" </d> <scenetrans> [Shot 2] At 00:03.000, (S1) <scenetrans> <d>[English] "listen to me." </d> The camera holds as her breath settles.',
    '',
    'overall_soundscape: A faint room tone hums beneath her voice.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.equal(validateH3Prompt(prompt, { prompt: 'ignored', duration: 6, ratio: '16:9' }), prompt);
});

test('H3 validator rejects an unpaired <scenetrans> marker', () => {
  // Chat 常在跨切对白里只写一次 <scenetrans>，此时必须报错并走格式修复，
  // 而不是把单边标记直接交给上游。
  const loneMarker = [
    'integrated_multimodal_description: [Shot 1] Live-action, a medium shot shows a woman about to speak. (S1) <d>[English] "Wait—" </d> <scenetrans> [Shot 2] At 00:03.000, (S1) <d>[English] "listen to me." </d> The camera holds as her breath settles.',
    '',
    'overall_soundscape: A faint room tone hums beneath her voice.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.throws(
    () => validateH3Prompt(loneMarker, { prompt: 'ignored', duration: 6, ratio: '16:9' }),
    {
      code: 'H3_PROMPT_FORMAT_INVALID',
      message: /<scenetrans> 必须出现在跨切对白的连接两端/,
    },
  );
});

test('H3 validator requires a labeled voiceover speaker and lips-closed note after the box', () => {
  const wrap = (line: string) => [
    `integrated_multimodal_description: [Shot 1] Live-action handheld POV in an alley, a young woman leans against a brick wall. ${line}`,
    '',
    'overall_soundscape: Distant footsteps and a light breeze in the alley.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const good = wrap(`The off-screen adult male voice with a low pitch (S1) says in an off-screen voiceover: <d>[Cantonese] how,...how,...how muchhh?</d> while the on-screen woman's lips remain completely closed. She looks up, and the young woman with a clear female voice (S2) says, <d>[Cantonese] 500一飞</d>`);
  assert.doesNotThrow(() => validateH3Prompt(good, { prompt: 'POV 画外音男声', duration: 6, ratio: '9:16' }));

  const badFrom1308 = wrap(`She lifts her eyes, lips closed. (S1) says in an off-screen voiceover，<Subject 1> lips remain completely closed，气息发紧，<d>[Cantonese] how,...how,...how muchhh?</d>。随后 (S2)<d>[Cantonese] 500一飞</d>。`);
  assert.throws(() => validateH3Prompt(badFrom1308, { prompt: 'POV 画外音男声', duration: 6, ratio: '9:16' }), {
    code: 'H3_PROMPT_FORMAT_INVALID',
    message: /说话人身份或音色性别描述/,
  });

  const lipsBeforeBox = wrap(`The off-screen male voice (S1) says in an off-screen voiceover，<Subject 1> lips remain completely closed，<d>[Cantonese] 哈....？</d>。`);
  assert.throws(() => validateH3Prompt(lipsBeforeBox, { prompt: 'POV 画外音男声', duration: 6, ratio: '9:16' }), {
    code: 'H3_PROMPT_FORMAT_INVALID',
    message: /voiceover 的 <\/d> 后必须声明 lips remain completely closed/,
  });
});

test('H3 normalizer drops retention lines for labels that were never defined', () => {
  const prompt = [
    'subject_definitions:',
    '<Subject 1> the woman in <Picture 1>.',
    '',
    'summary:',
    '[reference generation] A woman waits in a doorway.',
    '',
    'retention_analysis:',
    '<Subject 1> fully_preserved in [Shot 1].',
    '<Picture 1> fully_preserved in [Shot 1] as her source image.',
    '<Picture 2> fully_preserved in [Shot 1] as the doorway source.',
    '',
    'detailed_description:',
    'Live-action footage with soft light.',
    '[Shot 1] <Subject 1> waits in the doorway.',
    '',
    'overall_soundscape:',
    'Room tone.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const normalized = validateH3Prompt(prompt, {
    prompt: 'ignored',
    duration: 6,
    referenceImageUrls: ['data:image/png;base64,cmVm'],
  });
  assert.match(normalized, /<Subject 1> fully_preserved in \[Shot 1\]\./);
  assert.doesNotMatch(normalized, /<Picture 1> fully_preserved/);
  assert.doesNotMatch(normalized, /<Picture 2> fully_preserved/);
});

test('H3 warnings flag defined subjects that the body never references', () => {
  const prompt = [
    'subject_definitions:',
    '<Subject 1> the woman in <Picture 1>.',
    '<Subject 2> the man in <Picture 2>.',
    '<Subject 3> bicycle rear rack and side-sitting position',
    '',
    'summary:',
    '[reference generation] Two people on a street.',
    '',
    'retention_analysis:',
    '<Subject 1> fully_preserved in [Shot 1].',
    '<Subject 2> fully_preserved in [Shot 1].',
    '<Subject 3> fully_preserved in [Shot 1].',
    '',
    'detailed_description:',
    'Live-action night footage with warm lamps.',
    '[Shot 1] <Subject 1> rides past while <Subject 2> watches from the curb.',
    '',
    'overall_soundscape:',
    'Street tone.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const context = {
    prompt: 'ignored',
    duration: 6,
    referenceImageUrls: ['data:image/png;base64,cmVm'],
  };
  const warnings = collectH3PromptWarnings(validateH3Prompt(prompt, context), context);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /<Subject 3>/);
  assert.doesNotMatch(warnings[0], /<Subject 1>/);
});

test('H3 prose language follows the side that carries the action description', () => {
  assert.equal(detectH3ProseLanguage('她一边惨叫一边翻白眼，身体剧烈抽搐。'), 'cjk');
  assert.equal(
    detectH3ProseLanguage('A woman walks through the rain-soaked street while the camera pushes in.'),
    'latin',
  );
  // 混排时不能被零散媒介词带走，但也不做无根据的猜测。
  assert.equal(detectH3ProseLanguage('雨夜里她回头看了一眼，35mm 胶片质感。'), 'cjk');
  assert.equal(detectH3ProseLanguage('雨夜。'), 'mixed');
  assert.equal(detectH3ProseLanguage('She turns. 镜头'), 'mixed');
});

test('H3 prose language counts prose only, not contract tokens', () => {
  const prompt = [
    'subject_definitions:',
    '<Subject 1>: 来自 <Picture 1> 的年轻女性，白色宽松 T 恤与黑色项圈。',
    '',
    'summary:',
    '[reference generation] 她坐在游戏椅上自拍。',
    '',
    'retention_analysis:',
    '<Subject 1>: fully_preserved in [Shot 1].',
    '',
    'detailed_description:',
    'Live-action 1980s Hong Kong period drama with warm nostalgic color grading and heavy film grain.',
    '[Shot 1] 她缓缓抬起手机对准镜子，呼吸带动肩线轻微起伏，发梢随动作摆动。',
    '[Shot 2] At 00:03.000, 她压低手腕，镜头随之缓慢横移，画面里她开口说 <d>[Chinese] 好了</d>，屏幕角落写着 "OK"。',
    '',
    'overall_soundscape:',
    '房间里有细微的电流底噪与布料摩擦声。',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const sections = inspectH3ProseLanguage(prompt, {
    styleSentence:
      'Live-action 1980s Hong Kong period drama with warm nostalgic color grading and heavy film grain.',
  });
  const body = sections.find((section) => section.name === 'detailed_description');
  assert.ok(body, 'expected the body section to be inspected');
  assert.ok(body.cjk > 40, `unexpected CJK count ${body.cjk}`);
  assert.ok(body.latin < 20, `contract tokens leaked into the Latin count: ${body.latin}`);
});

test('H3 language guard is per-section, so a Chinese header cannot cover an English body', () => {
  const source = '[中景·跟拍] 她身体开始颤抖，奶水开始从乳头喷出，周围的液体飞溅。';
  // gen 362/368/370 的形状：subject_definitions 与声音节是中文，正文整段英文。
  const prompt = [
    'subject_definitions:',
    '<Subject 1>: 来自 <Picture 1> 的年轻女性，黑粉分染长发带粉色蝴蝶发夹。',
    '',
    'summary:',
    '[reference generation] 游戏椅上的分染发女性从中景颤抖喷液到特写极乐喷射，以喘息收束。',
    '',
    'retention_analysis:',
    '<Subject 1>: fully_preserved across all shots as the sole on-screen person.',
    '',
    'detailed_description:',
    'Live-action handheld phone footage in a dim bedroom lit by pink-purple LED strips.',
    '[Shot 1] Mid shot following <Subject 1> seated with knees apart on the white gaming chair; she begins to tremble, breathing visibly, and the camera holds a slow even push of tiny amplitude.',
    '[Shot 2] At 00:03.000, the camera pushes closer as she opens her mouth and cries out, the motion resolving into stillness.',
    '',
    'overall_soundscape:',
    '房间里键盘灯微响与椅子皮革轻响铺底，她的喊声随动作收束而落下。',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const warning = checkH3ProseLanguage({ sourcePrompt: source, prompt });
  assert.ok(warning, 'expected the English body to be flagged');
  assert.match(warning, /detailed_description 几乎全是英文/);
  assert.doesNotMatch(warning, /overall_soundscape/);
});

test('H3 language guard flags a Chinese source written out in English', () => {
  const source = '[中景·跟拍] 她身体开始颤抖，奶水开始从乳头喷出，周围的液体飞溅。她张开嘴巴大叫。';
  const english = [
    'integrated_multimodal_description: [Shot 1] Live-action, a medium tracking shot shows her body beginning to tremble. [Shot 2] At 00:03.000, the camera pushes in as she opens her mouth and cries out.',
    '',
    'overall_soundscape: A low room tone hums beneath the motion. Her cry rises and settles.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const warning = checkH3ProseLanguage({ sourcePrompt: source, prompt: english });
  assert.ok(warning, 'expected a language mismatch warning');
  assert.match(warning as string, /正文语言与源提示不一致/);
});

test('H3 language guard passes a Chinese body and the English fixed style sentence', () => {
  const source = '[中景·跟拍] 她身体开始颤抖，奶水开始从乳头喷出，周围的液体飞溅。';
  const styleSentence =
    'Live-action 1980s Hong Kong period drama with warm nostalgic color grading, heavy film grain.';
  const chinese = [
    'integrated_multimodal_description: [Shot 1]',
    styleSentence,
    '她身体猛地一颤，呼吸变得急促，肩线随动作起伏，镜头缓慢推近。',
    '[Shot 2] At 00:03.000, 镜头继续推近，她张嘴大叫，画面在动作收束处停住。',
    '',
    'overall_soundscape: 室内有细微的电流底噪，她的喊声随动作收束而落下。',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.equal(checkH3ProseLanguage({ sourcePrompt: source, prompt: chinese, styleSentence }), null);
});

test('H3 language guard leaves an English source and mixed sources alone', () => {
  const latin = [
    'integrated_multimodal_description: [Shot 1] Live-action, a cyclist waits beneath a streetlamp. [Shot 2] At 00:03.000, she opens her umbrella.',
    '',
    'overall_soundscape: Light rain taps on the pavement.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  assert.equal(
    checkH3ProseLanguage({
      sourcePrompt: 'A cyclist waits in the rain, then opens an umbrella and rides away.',
      prompt: latin,
    }),
    null,
  );
  const chineseSource = [
    'integrated_multimodal_description: [Shot 1] 她在雨里等车，随后撑开伞骑走了。镜头缓缓推近。',
    '',
    'overall_soundscape: 雨声细密地落在路面上。',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  // 源提示判为 mixed 时不启用守卫，避免误判后把中文稿反向改写成英文。
  assert.equal(checkH3ProseLanguage({ sourcePrompt: '雨夜。', prompt: chineseSource }), null);
});

/** gen 421 的剧本与优化稿：剧本自己写了 0-4/4-8/8-12/12-15 秒，模型把切点写成片尾斜坡。 */
const GHOST_SCRIPT = [
  '0-4秒\t恐怖氛围：昏暗客厅，女鬼极缓慢地向前挪动。\t音效：电流滋滋声',
  '4-8秒\t高能转折：女鬼踩在乐高积木上，画面瞬间静止。',
  '8-12秒\t狼狈场面：她单脚跳着，摔了个四脚朝天，又绊倒一次。',
  '12-15秒\t反转结局：客厅灯亮了，睡衣年轻人开口说话。',
].join('\n');

const GHOST_PROMPT = [
  'subject_definitions:',
  '<Picture 1>: young woman with long black hair in a torn white dress',
  'summary:',
  '[reference generation]. A 15-second horror comedy about a ghost girl who steps on Legos.',
  'retention_analysis:',
  '<Picture 1> fully_preserved: character appearance',
  'detailed_description:',
  '这是一个15秒的恐怖喜剧视频，采用真实摄影风格。',
  '[Shot 1] 昏暗客厅，镜头从光脚缓缓上移，女鬼向前挪动。',
  '[Shot 2] At 00:14.400, 她踩在乐高积木上，画面瞬间静止。',
  '[Shot 3] At 00:14.600, 她单脚跳着，摔了个四脚朝天。',
  '[Shot 4] At 00:14.800, 客厅灯亮了，年轻人看着她。',
  '',
  'overall_soundscape:',
  '昏暗客厅的电流滋滋声与滑稽乌鸦叫声。',
  '',
  'non_diegetic_music:',
  '轻松搞笑的BGM',
].join('\n');

test('script time ranges override cut times the model clustered near the end', () => {
  const context = {
    prompt: GHOST_SCRIPT,
    duration: 15,
    ratio: '16:9',
    referenceImageUrls: ['data:image/png;base64,cmVmZXJlbmNl'],
  };
  assert.deepEqual(deriveScriptCutTimes(GHOST_SCRIPT, 15), [4, 8, 12]);
  const retimed = retimeH3CutTimes(GHOST_PROMPT, context);
  assert.match(retimed.prompt, /\[Shot 2\] At 00:04\.000, 她踩在乐高积木上/);
  assert.match(retimed.prompt, /\[Shot 3\] At 00:08\.000, 她单脚跳着/);
  assert.match(retimed.prompt, /\[Shot 4\] At 00:12\.000, 客厅灯亮了/);
  assert.doesNotMatch(retimed.prompt, /00:14\.\d{3}/);
  assert.match(String(retimed.warning), /已按剧本区间改写为 00:04\.000、00:08\.000、00:12\.000/);
  // 重排后的稿子必须仍然能过校验，并且时长算术上放得下内容。
  assert.equal(validateH3Prompt(retimed.prompt, context), retimed.prompt);
  const intervals = parseH3ShotIntervals(retimed.prompt, 15);
  assert.deepEqual(intervals.map((shot) => shot.seconds), [4, 4, 4, 3]);
  assert.deepEqual(collectH3ShotDurationWarnings(retimed.prompt, 15), []);
});

test('a written tail-crammed timeline is kept as written and reported, never re-timed', () => {
  // 时间戳都"合法"（递增、在时长内），但每镜 0.2 秒。旧实现会按镜头数均匀重排；现在只保留原样
  // 并把过短如实报告——切点是作者写的，程序不再替他改。
  const prompt = [
    'integrated_multimodal_description: [Shot 1] A cyclist waits. [Shot 2] At 00:14.400, she rides away. [Shot 3] At 00:14.600, rain thickens. [Shot 4] At 00:14.800, the street empties.',
    '',
    'overall_soundscape: Rain falls.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const retimed = retimeH3CutTimes(prompt, { prompt: 'ignored', duration: 15 });
  assert.equal(retimed.prompt, prompt);
  assert.deepEqual(
    [...retimed.prompt.matchAll(/\[Shot \d+\] At (\d{2}:\d{2}\.\d{3})/g)].map((match) => match[1]),
    ['00:14.400', '00:14.600', '00:14.800'],
  );
  assert.equal(retimed.warning, null);
  assert.equal(validateH3Prompt(retimed.prompt, { prompt: 'ignored', duration: 15 }), retimed.prompt);
  assert.match(
    collectH3ShotDurationWarnings(retimed.prompt, 15).join(' '),
    /\[Shot 2\] 只有 0\.20 秒/,
    '过短不再静默，必须逐镜告警',
  );
});

test('a script structure that does not match the shot count is reported instead of retimed', () => {
  const prompt = [
    'integrated_multimodal_description: [Shot 1] A cyclist waits. [Shot 2] At 00:03.000, she rides away.',
    '',
    'overall_soundscape: Rain falls.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const retimed = retimeH3CutTimes(prompt, { prompt: GHOST_SCRIPT, duration: 15 });
  assert.match(String(retimed.warning), /剧本写了 4 个时间区间，优化稿有 2 个镜头/);
  assert.match(retimed.prompt, /\[Shot 2\] At 00:03\.000, she rides away\./);
});

test('script ranges are used even when a beat is shorter than the floor', () => {
  // 剧本把四个镜头挤在最后 0.6 秒：作者写的时间就是时间，不再因为短于下限整条丢掉。
  const script = '0-14.4秒 铺垫\n14.4-14.6秒 踩乐高\n14.6-14.8秒 摔倒\n14.8-15秒 反转';
  assert.deepEqual(deriveScriptCutTimes(script, 15), [14.4, 14.6, 14.8]);
});
