import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { retimeH3CutTimes, validateH3Prompt } from '../server/h3-prompt-validator.js';
import {
  collectH3ActionTimelineWarnings,
  collectH3CombatWarnings,
  collectH3HumanImitationWarnings,
  collectH3ShotDurationWarnings,
  collectH3ScreenTimeWarnings,
  combatSignalCount,
  parseH3ShotIntervals,
} from '../server/h3-combat-timeline.js';

/** 造一份结构合法的 full-reference 正文，供时间轴解析使用。 */
function h3Prompt(body: string) {
  return [
    'subject_definitions:',
    '<Subject 1>: a grey-robed old fighter, short grey hair combed back',
    'summary:',
    '[reference generation] two fighters trade blows and hold the exchange',
    'retention_analysis:',
    '<Subject 1>: fully_preserved across the shots',
    'detailed_description:',
    body,
    'overall_soundscape:',
    'wind and footfalls',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
}

function context(prompt: string, duration = 15) {
  return { prompt, duration, ratio: '16:9', referenceImageUrls: ['data:image/png;base64,AAAA'] };
}

test('shot intervals are parsed from real cut times and tile the target duration', () => {
  const prompt = h3Prompt(
    [
      '[Shot 1] 两人对峙，老人前踢试探。',
      '[Shot 2] At 00:04.600, 黑衣人一记短拳打在衣料上。',
      '[Shot 3] At 00:09.000, 老人横踢反击，对方马步下沉。',
      '[Shot 4] At 00:12.400, 两人错身，镜头持续侧后横移跟随。',
    ].join('\n'),
  );
  const intervals = parseH3ShotIntervals(prompt, 15);
  assert.equal(intervals.length, 4);
  assert.deepEqual(
    intervals.map((shot) => [shot.number, shot.start, shot.end]),
    [
      [1, 0, 4.6],
      [2, 4.6, 9],
      [3, 9, 12.4],
      [4, 12.4, 15],
    ],
  );
  assert.ok(intervals[0].text.includes('前踢试探'));
  assert.ok(intervals[3].text.includes('横移跟随'));
});

test('a real combat prompt is recognized as combat while a quiet prompt is not', () => {
  // 只看正文：夹具的 summary 里有 "fighters"，那是结构样板，不代表打斗信号。
  const fightBody = '[Shot 1] 老人一记横踢，黑衣人抬臂格挡后反击。';
  const quietBody = '[Shot 1] 两人坐在茶馆里喝茶，窗外的雨落在瓦上。';
  assert.ok(combatSignalCount(fightBody) >= 2);
  assert.equal(combatSignalCount(quietBody), 0);
  const quiet = h3Prompt(quietBody);
  assert.deepEqual(collectH3ActionTimelineWarnings(quiet, 10), []);
});

test('expensive maneuvers crammed into one short shot are reported against the cost table', () => {
  const prompt = h3Prompt(
    [
      '[Shot 1] 双方对峙，目光锁定。',
      '[Shot 2] At 00:03.000, 机甲腾空下劈、俯冲穿障、落地重战并直接决胜，一气呵成。',
      '[Shot 3] At 00:06.000, 冲击波把地面犁开。',
    ].join('\n'),
  );
  const warnings = collectH3ActionTimelineWarnings(prompt, 9);
  assert.ok(
    warnings.some((item) => item.includes('[Shot 2]') && item.includes('耗时成本表')),
    `expected a cost-table warning, got ${JSON.stringify(warnings)}`,
  );
});

test('describing contact and recoil does not turn two punches into an action-density rewrite', () => {
  const prompt = h3Prompt(
    [
      '[Shot 1] 两人贴身交手。',
      '[Shot 2] At 00:04.000, 左拳命中左颧，拳面接触后收拳；右拳立即命中右颧，拳面短促接触后收拳。两次受击中头部随拳路摆动，出拳与回收连续衔接。',
    ].join('\n'),
  );
  assert.deepEqual(collectH3ActionTimelineWarnings(prompt, 5), []);
});

test('generation 427 is not judged overloaded from action-word counts after retiming', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/h3-combat-427.json', import.meta.url), 'utf8'));
  const input = { prompt: fixture.original, duration: 10 };
  const repaired = retimeH3CutTimes(fixture.prompt, input).prompt;
  assert.doesNotThrow(() => validateH3Prompt(repaired, input));
  assert.deepEqual(collectH3ActionTimelineWarnings(repaired, 10), []);
});

test('ambiguous human imitation is repaired even when its action density is low', () => {
  const input = context('两名女子对决，其中一名模仿猛兽风格', 10);
  const ambiguous = h3Prompt('[Shot 1] 女子甩尾扫击，再以重爪砸地。');
  assert.deepEqual(collectH3ActionTimelineWarnings(ambiguous, 10), []);
  const warnings = collectH3HumanImitationWarnings(ambiguous, input);
  assert.equal(warnings.length, 2);
  assert.ok(warnings.every(warning => warning.includes('[Shot 1]')));
  const compiled = h3Prompt('[Shot 1] 女子转身以扫腿代替甩尾扫击，再以手掌砸地表达重爪落点。');
  assert.deepEqual(collectH3HumanImitationWarnings(compiled, input), []);
  assert.deepEqual(collectH3HumanImitationWarnings(ambiguous, context('两名女子面对一头有尾巴和利爪的真实巨兽', 10)), []);
});

test('English human imitation uses the same body-mechanics check', () => {
  const input = context('Two women fight; one imitates a beast.', 10);
  const ambiguous = h3Prompt('[Shot 1] She performs a tail sweep and a claw strike.');
  assert.equal(collectH3HumanImitationWarnings(ambiguous, input).length, 2);
  assert.deepEqual(collectH3HumanImitationWarnings(h3Prompt('[Shot 1] Her leg sweep follows a torso turn and her palm strikes the ground.'), input), []);
});

test('short combat shots retain duration warnings without inventing a strike-rate ceiling', () => {
  const prompt = h3Prompt('[Shot 1] 左拳短促命中，拳面接触后收回；右拳连续命中，接触后立即收拳。\n[Shot 2] At 00:00.600, 两人继续交手，镜头跟拍。');
  assert.deepEqual(collectH3ActionTimelineWarnings(prompt, 4), []);
  assert.ok(collectH3ShotDurationWarnings(prompt, 4).some(warning => warning.includes('[Shot 1]') && warning.includes('0.60 秒')));
});

test('a final shot too short to read the result is reported', () => {
  // H3 时长被夹在 4–15 秒，所以用 6 秒片长 + 5.4 秒的末段切点来构造 0.6 秒末镜。
  const prompt = h3Prompt(
    [
      '[Shot 1] 两人交手，刀剑相向。',
      '[Shot 2] At 00:05.400, 最后一击命中，镜头继续横移跟随。',
    ].join('\n'),
  );
  // 这条检查已经脱离打斗门控：它是时长算术，安静片同样要报。
  const warnings = collectH3ShotDurationWarnings(prompt, 6);
  assert.ok(warnings.some((item) => item.includes('末镜')), JSON.stringify(warnings));
  assert.ok(warnings.some((item) => item.includes('0.60 秒')), JSON.stringify(warnings));
  assert.ok(collectH3CombatWarnings(prompt, context(prompt, 6)).some((item) => item.includes('末镜')));
});

test('a quiet comedy squeezed into the tail is reported even without combat signals', () => {
  // gen 421：15 秒喜剧，Shot 2/3/4 写在 00:14.400/00:14.600/00:14.800，每镜 0.2 秒。
  // 全文只有一个"摔"字，打斗门控不成立，旧实现因此一条告警都没有。
  const body = [
    '[Shot 1] 昏暗客厅，镜头从光脚缓缓上移，她向前挪动。',
    '[Shot 2] At 00:14.400, 她踩在乐高积木上。',
    '[Shot 3] At 00:14.600, 她单脚跳着，摔了个四脚朝天。',
    '[Shot 4] At 00:14.800, 客厅灯亮了，年轻人看着她。',
  ].join('\n');
  const prompt = h3Prompt(body);
  assert.ok(combatSignalCount(body) < 2, `fixture must stay non-combat: ${combatSignalCount(body)}`);
  // 打斗门控下的动作预算检查确实不吭声——这正是旧实现漏报的原因。
  assert.deepEqual(collectH3ActionTimelineWarnings(prompt, 15), []);
  const warnings = collectH3ShotDurationWarnings(prompt, 15);
  assert.ok(warnings.some((item) => item.includes('[Shot 2]') && item.includes('0.20 秒')), JSON.stringify(warnings));
  assert.ok(warnings.some((item) => item.includes('末镜')), JSON.stringify(warnings));
  assert.ok(
    collectH3CombatWarnings(prompt, context(prompt, 15)).some((item) => item.includes('0.20 秒')),
    'the merged entry point must surface the duration warning too',
  );
});

test('1.25-second non-combat shots can be overloaded despite legal cut times', () => {
  const prompt = h3Prompt([
    '[Shot 1] 镜头沿石地前推。',
    '[Shot 2] At 00:01.250, jun把紫水晶重新挂回腰间，手指拨正扣件；水晶随即轻晃。内部灵魂面孔短暂安静，随后扭曲显现。端详动作结束后，手掌离开扣件。',
    '[Shot 3] At 00:02.500, 她抬手按上石壁，符文从掌下逐一亮起，以缓慢节奏明灭。',
    '[Shot 4] At 00:03.750, 她开口后闭合嘴唇等待，让无人回应的停顿清晰成立。',
    '[Shot 5] At 00:05.000, 镜头绕至后侧再跟随她转向门外；她抽手，符文逐枚黯淡，随后迈出第一步，环绕结束时背对门框。',
    '[Shot 6] At 00:06.250, 镜头跟随她的脚步。',
    '[Shot 7] At 00:07.500, 拉远，雾气将入口逐渐吞没。',
    '[Shot 8] At 00:08.750, 贴地镜头沿脚印前移。',
  ].join('\n'));
  assert.deepEqual(collectH3ShotDurationWarnings(prompt, 10), []);
  assert.deepEqual(collectH3ActionTimelineWarnings(prompt, 10), []);
  const warnings = collectH3ScreenTimeWarnings(prompt, 10);
  for (const number of [2, 3, 4, 5, 7]) {
    assert.ok(warnings.some(warning => warning.includes(`[Shot ${number}]`) && warning.includes('1.25 秒')), JSON.stringify(warnings));
  }
  assert.ok(collectH3CombatWarnings(prompt, context(prompt, 10)).some(warning => warning.includes('先后阶段')));
});

test('screen-time checks count spoken words and ignore appearance or concurrent ambience', () => {
  const spoken = h3Prompt('[Shot 1] 她低沉地说 (S1) <d>[Chinese] 黑暗会记住每一个曾经走过这里的人。</d>\n[Shot 2] At 00:01.250, 她继续向门外走。');
  assert.ok(collectH3ScreenTimeWarnings(spoken, 10).some(warning => warning.includes('原句对白')));
  const english = h3Prompt('[Shot 1] He says (S1) <d>[English] We will remember everyone who walked through this doorway.</d>\n[Shot 2] At 00:01.250, He walks.');
  assert.ok(collectH3ScreenTimeWarnings(english, 10).some(warning => warning.includes('原句对白')));
  const detailed = h3Prompt('[Shot 1] 她穿深灰外套、紫色紧身上衣、黑色短裤、黑色长靴，紫色双发髻，多个耳环。镜头观察腰侧水晶，风声、铁链声、钟声同时存在。\n[Shot 2] At 00:01.250, 镜头继续跟随她行走。');
  assert.deepEqual(collectH3ScreenTimeWarnings(detailed, 10), []);
  const roomy = h3Prompt('[Shot 1] 挂回水晶，随即拨正扣件，随后收手。\n[Shot 2] At 00:03.000, 她按上石壁，符文逐一亮起。\n[Shot 3] At 00:06.000, 她转身离开，钟声随脚步延续。');
  assert.deepEqual(collectH3ScreenTimeWarnings(roomy, 10), []);
});

test('a quiet clip is not nagged about action budgets', () => {
  const prompt = h3Prompt(
    [
      '[Shot 1] 老人坐在门槛上，指尖的烟慢慢烧着。',
      '[Shot 2] At 00:05.000, 他抬眼看向巷口，风把门帘吹起。',
    ].join('\n'),
  );
  assert.deepEqual(collectH3ActionTimelineWarnings(prompt, 10), []);
});

test('the regressed static ending is reported and the fixed ending is not', () => {
  const regressed = h3Prompt(
    [
      '[Shot 1] 两人交手。',
      '[Shot 2] At 00:09.000, 横踢落地之后，二人各自后退小半步，在原位对峙停住。镜头几乎不再推进，只留不规则微颤，没有新的摇移。',
    ].join('\n'),
  );
  const fixed = h3Prompt(
    [
      '[Shot 1] 两人交手。',
      '[Shot 2] At 00:09.000, 最后一击之后两人错身，镜头持续侧后横移跟随，衣摆与发梢仍在摆动，尘土未落。',
    ].join('\n'),
  );
  const regressedWarnings = collectH3CombatWarnings(regressed, context(regressed));
  assert.ok(
    regressedWarnings.some((item) => item.includes('以静止收尾')),
    JSON.stringify(regressedWarnings),
  );
  assert.deepEqual(collectH3CombatWarnings(fixed, context(fixed)), []);
});

test('a quiet film is allowed to end still without a warning', () => {
  const prompt = h3Prompt(
    [
      '[Shot 1] 老人坐在门槛上。',
      '[Shot 2] At 00:06.000, 他慢慢合上眼，画面静止在屋檐滴水。',
    ].join('\n'),
  );
  assert.deepEqual(collectH3CombatWarnings(prompt, context(prompt, 10)), []);
});

test('full-frame occlusion without a stated duration is reported, with one it is not', () => {
  const withoutDuration = h3Prompt('[Shot 1] 水花铺满整个画面，随后切入新机位。');
  const withDuration = h3Prompt('[Shot 1] 水花铺满整个画面 0.5 秒后散开，露出新机位。');
  assert.ok(
    collectH3CombatWarnings(withoutDuration, context(withoutDuration)).some((item) =>
      item.includes('铺满/遮满画面'),
    ),
  );
  assert.deepEqual(collectH3CombatWarnings(withDuration, context(withDuration)), []);
});

test('medium vortex wording is reported because it renders as a portal', () => {
  const prompt = h3Prompt('[Shot 1] 人物穿过云层，云被撕开成一个环形空洞，抵达云海之上。');
  assert.ok(
    collectH3CombatWarnings(prompt, context(prompt)).some((item) => item.includes('三段式')),
  );
});

test('slow motion quota and slow motion over displacement are both reported', () => {
  const overQuota = h3Prompt(
    '[Shot 1] 升格命中。慢动作收招。冲击帧闪白。镜头继续横移。',
  );
  const overDisplacement = h3Prompt(
    '[Shot 1] 升格慢动作里，黑衣人被打得倒飞出去，撞穿两根钢梁。',
  );
  assert.ok(
    collectH3CombatWarnings(overQuota, context(overQuota)).some((item) => item.includes('超过配额')),
  );
  assert.ok(
    collectH3CombatWarnings(overDisplacement, context(overDisplacement)).some((item) =>
      item.includes('升格覆盖了位移'),
    ),
  );
});

test('user negations that the optimizer reintroduced are reported', () => {
  const noSlowMotion = h3Prompt('[Shot 1] 两人高速交锋，决胜一击用升格慢动作呈现。');
  const noDialogue = h3Prompt('[Shot 1] 老人开口，<d>[Chinese] 来吧。</d> 黑衣人点头。');
  const slowWarnings = collectH3CombatWarnings(
    noSlowMotion,
    context('30秒女刀客对男枪客，全程高速均势，不要蓄力和慢动作'),
  );
  const dialogueWarnings = collectH3CombatWarnings(
    noDialogue,
    context('两人在雨里对战，无对白，不说话，只输出画面'),
  );
  assert.ok(slowWarnings.some((item) => item.includes('不要慢动作')), JSON.stringify(slowWarnings));
  assert.ok(dialogueWarnings.some((item) => item.includes('无对白')), JSON.stringify(dialogueWarnings));
});

test('a chosen order that respects the user negations produces no warning', () => {
  const prompt = h3Prompt(
    '[Shot 1] 两人高速交锋，格挡后立刻反击，镜头侧跟。\n[Shot 2] At 00:06.000, 长枪脱手落下，镜头继续前推跟随。',
  );
  const warnings = collectH3CombatWarnings(prompt, context('全程高速，不要蓄力和慢动作，长枪脱手'));
  assert.deepEqual(warnings, []);
});

test('a Japanese fight script counts as combat so the shot planner gets samples', () => {
  // #762 第三版是全日文脚本：パンチ / 肘打ち / 殴る音 / 右フック / 吹っ飛ぶ。
  // 只认中文和英文时信号数是 1，低于 2，武打样本从来没进过分镜师——出片就是"打半天没碰到人"。
  const script = '1980年代。実写のストリート喧嘩映像、2倍速。ヤンキー喧嘩。パンチと肘打ちで顔をめった打ちにされている。最後に強烈な右フックを受けて後ろに吹っ飛び、地面に倒れる。殴る音が凄まじい。';
  assert.ok(combatSignalCount(script) >= 2, String(combatSignalCount(script)));
  assert.equal(combatSignalCount('夜の路地裏に立っている。静かに雨が降る。'), 0);
});
