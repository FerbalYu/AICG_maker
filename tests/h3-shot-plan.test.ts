import assert from 'node:assert/strict';
import test from 'node:test';
import { H3_CINEMATIC_PLANNING_POLICY } from '../server/h3-cinematic-techniques.js';
import { COMBAT_ACTION_DENSITY_POLICY } from '../server/combat-craft.js';
import { buildH3StyleMessages } from '../server/h3-style-prompt.js';
import { compileDirectingMethod } from '../server/directing-method.js';
import { assertPromptPreservesShotTimeline, normalizeH3SourceShotTimeline } from '../server/h3-shot-timeline.js';
import { normalizeH3ShotTimestamps } from '../server/h3-prompt-validator.js';
import {
  buildH3ShotPlanMessages,
  collectH3ShotPlanLossWarnings,
  formatH3ShotPlan,
  formatH3ShotPlanTime,
  h3ShotPlanCutTimes,
  parseH3ShotPlan,
  stripH3SubjectDefinitions,
} from '../server/h3-shot-plan.js';

test('an unnumbered opening gets its own shot without moving explicit cut times', () => {
  const source = '人物保持当前画面，面部近景。[Shot 1] At 00:01.000往后一步。[Shot 2] At 00:03.000, 全身正面旋转一圈。';
  const normalized = normalizeH3SourceShotTimeline(source);
  assert.equal(normalized, '[Shot 1] 人物保持当前画面，面部近景。[Shot 2] At 00:01.000往后一步。[Shot 3] At 00:03.000, 全身正面旋转一圈。');
  assert.equal(normalizeH3SourceShotTimeline(normalized), normalized);
  assert.equal(assertPromptPreservesShotTimeline(normalized, normalized), normalized);
  assert.throws(() => assertPromptPreservesShotTimeline(normalized, normalized.replace('00:03.000', '00:04.000')), /应为 00:03.000，实际 00:04.000/);
  assert.throws(() => assertPromptPreservesShotTimeline(normalized, normalized.replace('00:01.000', '00:02.000')), /应为 00:01.000，实际 00:02.000/);
  assert.throws(() => assertPromptPreservesShotTimeline(normalized, normalized.replace('[Shot 3]', '[Shot 4]')), /丢失镜头标记/);
});

test('canonical, unnumbered and structured H3 prompts retain their existing numbering', () => {
  const sources = [
    '人物后退一步并旋转一圈。',
    '[Shot 1] 面部近景。[Shot 2] At 00:03.000, 旋转。',
    '[Shot 1] At 00:00.000, 面部近景。[Shot 2] At 00:03.000, 旋转。',
    '写实风格。[Shot 1] 面部近景。[Shot 2] At 00:03.000, 旋转。',
    'summary:\n出现于 [Shot 1]、[Shot 2]。\ndetailed_description:\n[Shot 1] 面部近景。\n[Shot 2] At 00:03.000, 旋转。',
  ];
  for (const source of sources) assert.equal(normalizeH3SourceShotTimeline(source), source);
  assert.throws(() => assertPromptPreservesShotTimeline(sources[1], '[Shot 1] 近景。[Shot 2] At 00:04.000, 旋转。'), /改写了/);
});

test('timestamp protection does not depend on a comma or a regex wildcard', () => {
  const source = '[Shot 1] 近景。[Shot 2] At 00:03.000转身。';
  assert.equal(assertPromptPreservesShotTimeline(source, source), source);
  assert.throws(() => assertPromptPreservesShotTimeline(source, source.replace('00:03.000', '00:04.000')), /改写了/);
  assert.throws(() => assertPromptPreservesShotTimeline(source, source.replace('00:03.000', '00:03x000')), /实际 缺失/);
});

test('the stripped [Shot 1] start timestamp is not a rewritten cut time', () => {
  // #1160 的真实形态：用户给的是一份已经写成 H3 六段式的稿子，第一镜带 At 00:00.000。
  const source = 'summary:\n同一角色依次拍正面、侧面。\ndetailed_description:\n固定机位。\n[Shot 1] At 00:00.000, 人物正面全身，站稳。\n[Shot 2] At 00:03.000, 人物朝画面右侧，正侧面全身。';
  const normalized = normalizeH3ShotTimestamps(source, 6);
  assert.ok(!/\[Shot 1\] At/.test(normalized), '[Shot 1] 的起始时间戳必须被剥掉');
  // 剥掉之后仍然是同一条时间线，不能判成“优化器改写了 [Shot 1] 的时间点”。
  assert.equal(assertPromptPreservesShotTimeline(source, normalized), normalized);
  // 反向同样成立：源稿不写、优化稿写了 00:00.000 也不算改写。
  assert.equal(assertPromptPreservesShotTimeline(normalized, source), source);
  // 但 [Shot 1] 被挪到非 0 时刻依然是改写。
  assert.throws(
    () => assertPromptPreservesShotTimeline(source, source.replace('[Shot 1] At 00:00.000', '[Shot 1] At 00:01.000')),
    /应为 00:00.000，实际 00:01.000/,
  );
  // #1160 的 2 秒请求：0.5/1.0/1.5 的切点是作者写的，校验器不得重排（也不得把 2 秒当成 4 秒）。
  const written = 'detailed_description:\n固定机位。\n[Shot 1] At 00:00.000, 正面全身。\n[Shot 2] At 00:00.500, 正侧面。\n[Shot 3] At 00:01.000, 背面。\n[Shot 4] At 00:01.500, 头肩近景。';
  const normalizedWritten = normalizeH3ShotTimestamps(written, 2);
  assert.ok(normalizedWritten.includes('[Shot 2] At 00:00.500'), '合法切点必须原样保留');
  assert.equal(assertPromptPreservesShotTimeline(written, normalizedWritten, 2), normalizedWritten);
  // 源稿自己的切点合法时，仍按原文比对（重排后不等于原文就会被判改写）。
  const even = 'detailed_description:\n固定机位。\n[Shot 1] 正面全身。\n[Shot 2] At 00:02.000, 正侧面。\n[Shot 3] At 00:04.000, 背面。';
  assert.equal(assertPromptPreservesShotTimeline(even, even, 6), even);
  assert.throws(
    () => assertPromptPreservesShotTimeline(even, even.replace('00:02.000', '00:03.000'), 6),
    /应为 00:02.000，实际 00:03.000/,
  );
});

test('shot plan lines parse into start time, camera language and content', () => {
  const shots = parseH3ShotPlan(
    [
      '00:00.000 【低机位缓慢推近】 古墓墓门在黑雾中若隐若现，女子从雾里走出。',
      '00:03.400 【横移跟拍】 女子穿过废墟村庄，腰间紫水晶微光。',
      '00:06.600 【缓慢推近到面部特写】 女子停下开口。',
    ].join('\n'),
    10,
  );
  assert.deepEqual(shots?.map((shot) => shot.start), [0, 3.4, 6.6]);
  assert.equal(shots?.[1].camera, '横移跟拍');
  assert.match(shots?.[2].content || '', /女子停下开口/);
});

test('shot plan accepts 镜头 numbering, seconds unit and bare seconds', () => {
  const shots = parseH3ShotPlan(
    [
      '镜头1 0.00 【固定机位仰拍】 开场全景。',
      '[Shot 2] 4.5秒 【环绕后侧跟】 两人错身换位。',
    ].join('\n'),
    10,
  );
  assert.deepEqual(shots?.map((shot) => shot.start), [0, 4.5]);
});

test('wrapped prose stays attached to the previous shot', () => {
  const shots = parseH3ShotPlan(
    ['00:00.000 【缓慢推近】 女子走出墓门，', '雾气贴着地面散开，风吹动斗篷下摆。'].join('\n'),
    6,
  );
  assert.equal(shots?.length, 1);
  assert.match(shots?.[0].content || '', /风吹动斗篷下摆/);
});

test('a plan whose first shot is not zero is rejected instead of half-applied', () => {
  assert.equal(parseH3ShotPlan('00:02.000 【推近】 直接从中段开始。', 10), null);
});

test('non-increasing and out-of-range cut times are rejected', () => {
  assert.equal(
    parseH3ShotPlan('00:00.000 【推近】 一。\n00:03.000 【横移】 二。\n00:03.000 【拉远】 三。', 10),
    null,
  );
  assert.equal(parseH3ShotPlan('00:00.000 【推近】 一。\n00:10.000 【横移】 二。', 10), null);
});

test('empty or heading-only plans return null so the writer keeps the source', () => {
  assert.equal(parseH3ShotPlan('', 10), null);
  assert.equal(parseH3ShotPlan('分镜表\n\nintegrated_multimodal_description:', 10), null);
});

test('canonical plan text uses MM:SS.mmm and strips nested brackets', () => {
  const shots = parseH3ShotPlan('00:00.000 【【推近】】 开场。', 6);
  assert.equal(formatH3ShotPlan(shots || []), '00:00.000 【推近】 开场。');
  assert.equal(formatH3ShotPlanTime(75.25), '01:15.250');
  assert.deepEqual(h3ShotPlanCutTimes(shots || []), []);
});

test('plan cut times exclude the opening shot', () => {
  const shots = parseH3ShotPlan('00:00.000 【推近】 一。\n00:04.000 【横移】 二。\n00:07.000 【仰拍】 三。', 10);
  assert.deepEqual(h3ShotPlanCutTimes(shots || []), [4, 7]);
});

test('a plan that keeps costume but drops body proportions is reported, not silently accepted', () => {
  const source =
    '竖屏手持自拍，一位深色长卷发的俄罗斯女子身穿半透明白色荷叶边领连衣裙（透视出胸部），身材为40DD 28 37（沙漏身材），肩胸处系着粉色丝带。';
  const plan = '00:00.000 【竖屏手持自拍略仰近景】 晴天草地前，一位深色长卷发的俄罗斯女子身穿半透明白色荷叶边领连衣裙，肩胸处系着粉色丝带，站在树林和蓝天前。';
  const warnings = collectH3ShotPlanLossWarnings(source, plan);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /人物外观描述/);
  assert.match(warnings[0], /胸部/);
  assert.match(warnings[0], /沙漏/);
  // 服装词还在，不能把它们误报成丢失。
  assert.doesNotMatch(warnings[0], /半透明|荷叶边|粉色丝带/);
  assert.deepEqual(collectH3ShotPlanLossWarnings(source, source), []);
});

test('the appearance block never reaches the planner, so a plan cannot restate character profiles', () => {
  const block = 'subject_definitions：Lyra，青年女性，深色长直发中分，编织皮革头带，深小麦色油亮皮肤，两件式毛皮镶边三角胸衣与毛皮皮革短裙。';
  const body = 'summary：演武场近身战，Lyra以桥手逼步，凯拉以转马应对。\nLyra从场地左侧绕步，凯拉从右侧逼近，两人抬臂对峙。';
  const script = `${block}\n${body}`;

  const stripped = stripH3SubjectDefinitions(script);
  assert.equal(stripped.stripped, true);
  assert.ok(!stripped.text.includes('三角胸衣'), '外观段不能留在分镜输入里');
  assert.ok(!stripped.text.includes('编织皮革头带'));
  assert.match(stripped.text, /Lyra从场地左侧绕步/, '剧情正文必须完整保留');
  // 没有这段时原样返回，不能把普通脚本切坏。
  assert.deepEqual(stripH3SubjectDefinitions('一位女子从雾中走出。'), { text: '一位女子从雾中走出。', stripped: false });

  const messages = buildH3ShotPlanMessages({
    prompt: script,
    kind: 'video',
    mode: 'generate',
    context: { prompt: script, duration: 10, ratio: '16:9', referenceImageUrls: ['https://example.invalid/ref-1.png'] },
    characters: [
      { name: 'Lyra', description: '青年女性，深色长直发中分，编织皮革头带', imageNumber: 1 },
      { name: '凯拉', description: '深棕色皮肤，长细深棕辫', imageNumber: 2 },
    ],
  });
  const user = JSON.stringify(messages.user);
  assert.ok(!user.includes('三角胸衣'), '分镜输入不能再带外观清单');
  assert.match(user, /Lyra从场地左侧绕步/);
  assert.match(messages.system, /人物设定段（subject_definitions）已单独保留/);
  assert.match(messages.system, /不要凭印象复述外貌、服装、肤色、发型或身材清单/);

  // 既没有参考图、也没有人物代号或清单时，正文是外观的唯一载体：这一段必须留下。
  const bare = buildH3ShotPlanMessages({
    prompt: script,
    kind: 'video',
    mode: 'generate',
    context: { prompt: script, duration: 10, ratio: '16:9' },
  });
  assert.match(JSON.stringify(bare.user), /三角胸衣/, '没有其他身份来源时不能把外观摘掉');
  assert.match(bare.system, /在人物首次出现的镜头建立外观/);
});

test('without reference images the planner is told to reference characters, not to write their looks', () => {
  const prompt = 'Lyra 走进演武场，抬臂站稳。';
  const messages = buildH3ShotPlanMessages({
    prompt,
    kind: 'video',
    mode: 'generate',
    context: { prompt, duration: 6, ratio: '16:9' },
    characters: [{ name: 'Lyra', description: '青年女性，深色长直发中分，编织皮革头带' }],
  });
  assert.match(messages.system, /分镜用人物名或代号指代人物，不要展开人物简介/);
  assert.doesNotMatch(messages.system, /在人物首次出现的镜头建立外观/);
  assert.doesNotMatch(messages.system, /完整人物外观由后续 subject_definitions 保存/);
});

test('plan messages attach every reference image and forbid the locked schema', () => {
  const messages = buildH3ShotPlanMessages({
    prompt: '一位女子从雾中走出。',
    kind: 'video',
    mode: 'generate',
    context: {
      prompt: '一位女子从雾中走出。',
      duration: 10,
      ratio: '16:9',
      imageUrl: null,
      lastFrameUrl: null,
      referenceImageUrls: ['https://example.invalid/ref-1.png'],
    },
  });
  assert.ok(Array.isArray(messages.user));
  const kinds = (messages.user as Array<{ type: string; image_url?: { url: string } }>).map(
    (part) => part.type,
  );
  assert.deepEqual(kinds, ['text', 'text', 'image_url']);
  assert.match(messages.system, /MM:SS\.mmm 【运镜语言】 内容/);
  assert.match(messages.system, /不要写章节标题/);
  assert.match(messages.system, /完整人物外观由后续 subject_definitions 保存/);
  assert.doesNotMatch(messages.system, /必须原样带进出现该人物的第一镜/);
  assert.match(messages.system, /禁止把总时长按事件数机械均分/);
  assert.match(messages.system, /10 秒的非打斗叙事通常先考虑 2–4 镜/);
  assert.match(messages.system, /有先后依赖的动作耗时相加/);
  assert.match(messages.system, /身份图固定人物面部、发型、服装与体型/);
  assert.match(messages.system, /色彩\/材质、构图或运动机制参考不授权复制其中的人物、道具或剧情/);
  assert.match(messages.system, /静态图不能证明速度、接触先后或声音/);
  assert.match(messages.system, /不因相邻自动继承/);
  assert.match(messages.system, /道具要交代归属与落点/);
  assert.match(messages.system, /哪只手握着/);
  assert.match(messages.system, /脱手后的去向/);
});

test('cinematic guidance belongs to planning, while explicit camera and dialogue stay authoritative', () => {
  const prompt = '6秒固定机位中景，女子望向窗外说：今天你会回来吗？不切镜，不改运镜。';
  const input = {
    prompt, kind: 'video', mode: 'generate',
    context: { prompt, duration: 6, ratio: '16:9' },
    directingMethod: compileDirectingMethod('alfred_hitchcock', 'strong'),
  };
  const plan = buildH3ShotPlanMessages(input);
  assert.ok(plan.system.includes(H3_CINEMATIC_PLANNING_POLICY));
  assert.ok(JSON.stringify(plan.user).includes(prompt), '用户指定摄影与对白必须原样进入规划输入');
  assert.match(plan.system, /没有明确收益就不用特殊技巧/);
  assert.match(plan.system, /整张表必须只有 00:00.000 一行/);
  assert.match(plan.system, /不删用户明确要求的动作、台词或摄影设计/);
  assert.match(plan.system, /导演方法在这些边界内指导选择/);
  assert.match(plan.system, /不要输出技巧卡、卡片编号、选择理由/);
  const writer = buildH3StyleMessages({ ...input, shotPlan: '00:00.000 【固定机位中景】 女子望向窗外说：今天你会回来吗？' });
  assert.ok(!writer.system.includes(H3_CINEMATIC_PLANNING_POLICY), '编译时不重复注入技巧库');
  assert.match(writer.system, /Compile it; do not re-plan it/);
});

test('first-and-last-frame planning preserves endpoints even with shot reconstruction enabled', () => {
  const prompt = '从女子站在门口发展到她走到窗边，不添加事件。';
  const plan = buildH3ShotPlanMessages({
    prompt, kind: 'video', mode: 'generate',
    context: { prompt, duration: 8, imageUrl: 'first.png', lastFrameUrl: 'last.png' },
    directingMethod: compileDirectingMethod('alfred_hitchcock', 'strong', { shot_reconstruction: true }),
  });
  assert.match(plan.system, /默认一个连续镜头/);
  assert.match(plan.system, /只有原脚本明确要求切镜才可切/);
  assert.match(plan.system, /技巧不得改变两端的构图/);
  const images = (plan.user as Array<{ type: string; image_url?: { url: string } }>).filter(p => p.type === 'image_url');
  assert.deepEqual(images.map(p => p.image_url?.url), ['first.png', 'last.png']);
});

/**
 * 武打样本只在分镜这一次调用里出现，而且必须按门控给：
 * 首尾帧单镜任务不给（会把一镜到底往切镜拽），安静脚本不给（噪音），打斗脚本要给。
 */
test('combat template samples are offered only for real fight scripts, never for first/last-frame single shots', () => {
  const fight = '黑发男子握剑冲上去，一剑劈下，对方横刀格挡，两人缠斗到走廊尽头。';
  const quiet = '女子站在窗边，风吹动窗帘，她慢慢低下头。';

  const fightPlan = buildH3ShotPlanMessages({
    prompt: fight, kind: 'video', mode: 'generate',
    context: { prompt: fight, duration: 8 },
  });
  assert.match(fightPlan.system, /武打候选样本/);
  assert.match(fightPlan.system, /节奏三件套/);
  assert.match(fightPlan.system, /11\. 兵器交锋/, '均衡抽样必须覆盖兵器类');
  assert.match(fightPlan.system, /默认 7:3/);
  assert.doesNotMatch(fightPlan.system, /每秒主要动作≤3|每5秒主要交换≤1/);

  const quietPlan = buildH3ShotPlanMessages({
    prompt: quiet, kind: 'video', mode: 'generate',
    context: { prompt: quiet, duration: 8 },
  });
  assert.doesNotMatch(quietPlan.system, /武打候选样本/);
  assert.doesNotMatch(quietPlan.system, /节奏三件套/);

  const endpoints = buildH3ShotPlanMessages({
    prompt: fight, kind: 'video', mode: 'generate',
    context: { prompt: fight, duration: 8, imageUrl: 'first.png', lastFrameUrl: 'last.png' },
  });
  assert.doesNotMatch(endpoints.system, /武打候选样本/, '首尾帧任务默认一镜到底，不给切镜样本');
});

test('generic action density reaches planning without a director, combat keywords, or template samples', () => {
  for (const prompt of [
    'He presses forward while his opponent deflects and retreats throughout the exchange.',
    '一镜到底，二人持剑连续交锋，从近身发展到错身分开。',
    '她只打两拳，随后停手；最后给出倒地全身。',
    '两人先静静对峙，随后连续交锋，最后停手。',
    '女子持剑站在窗边，不发生打斗。',
  ]) {
    const plan = buildH3ShotPlanMessages({
      prompt, kind: 'video', mode: 'generate',
      context: { prompt, duration: 10, imageUrl: 'first.png', lastFrameUrl: 'last.png' },
    });
    assert.ok(plan.system.includes(COMBAT_ACTION_DENSITY_POLICY));
    assert.ok(JSON.stringify(plan.user).includes(prompt));
    assert.doesNotMatch(plan.system, /武打候选样本/);
    assert.match(plan.system, /本规则只作用于实际持续打斗/);
    assert.match(plan.system, /明确次数、单次动作、慢打、停顿、准备和结果镜头优先/);
    assert.match(plan.system, /默认一个连续镜头/);
    assert.match(plan.system, /非打斗时，小于 1.5 秒的镜头只容纳一个即时动作/);
    assert.match(plan.system, /持续打斗的短镜按连续动作组估时/);
  }
});

test('combat template block never leaks into the writer prompt', () => {
  const fight = '黑发男子握剑冲上去，一剑劈下，对方横刀格挡，两人缠斗到走廊尽头。';
  const writer = buildH3StyleMessages({
    prompt: fight, kind: 'video', mode: 'generate',
    context: { prompt: fight, duration: 8 },
    shotPlan: '00:00.000 【低角度仰拍跟拍】 男子沉腰出拳，地面砖石翻起。',
  });
  assert.doesNotMatch(writer.system, /武打候选样本/);
});
