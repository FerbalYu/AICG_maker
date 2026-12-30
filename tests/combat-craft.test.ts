import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTION_COSTS,
  ACTION_COST_TABLE_TEXT,
  COMBAT_ACTION_DENSITY_POLICY,
  COMBAT_CRAFT_DIRECTIVE,
  COMBAT_CRAFT_DIRECTIVE_ZH,
  COMBAT_CRAFT_RULES,
  isStaticEnding,
} from '../server/combat-craft.js';

test('action cost table is well formed and fully rendered into the prompt text', () => {
  assert.ok(ACTION_COSTS.length >= 12);
  for (const cost of ACTION_COSTS) {
    assert.ok(cost.minSeconds > 0, `${cost.action} should have a positive lower bound`);
    assert.ok(cost.maxSeconds > cost.minSeconds, `${cost.action} should have an upper bound above the lower one`);
  }
  for (const cost of ACTION_COSTS) {
    assert.ok(ACTION_COST_TABLE_TEXT.includes(cost.action), `${cost.action} missing from the rendered table`);
    assert.ok(ACTION_COST_TABLE_TEXT.includes(`${cost.minSeconds}–${cost.maxSeconds}s`));
  }
});

test('combat craft defaults to a 7:3 dense fill with single-heavy anchor beats', () => {
  assert.match(COMBAT_CRAFT_RULES, /dense fill of the active interval mixed about 7:3/);
  assert.match(COMBAT_CRAFT_RULES, /groups of 4–5 distinct brief contacts about 0.2s apart/);
  assert.match(COMBAT_CRAFT_RULES, /0.5–0.7s gear-change breath every 6–8s/);
  assert.match(COMBAT_CRAFT_RULES, /2x-speed action/);
  assert.doesNotMatch(COMBAT_CRAFT_RULES, /Qin-Pengfei/);
  assert.match(COMBAT_CRAFT_DIRECTIVE_ZH, /按 7:3 分配/);
  assert.doesNotMatch(COMBAT_CRAFT_DIRECTIVE_ZH, /秦鹏飞/);
});

test('shared combat density budgets actual actions across the whole active interval with source overrides', () => {
  for (const consumer of [COMBAT_CRAFT_RULES, COMBAT_CRAFT_DIRECTIVE_ZH]) {
    assert.ok(consumer.includes(COMBAT_ACTION_DENSITY_POLICY));
  }
  for (const pattern of [
    /按 7:3 分配/,
    /密集连击（每组 4–5 记独立接触、组内间隔约 0.2 秒）/,
    /单发重击锚点和换挡呼吸/,
    /组与组之间停 0.5–0.7 秒，每 6–8 秒安排一记单发重击当锚点/,
    /两种段都要写出具体次数/,
    /不把整段时间糊成一段没有呼吸的连打/,
    /徒手、兵器或能力交锋/,
    /不为增加数量新增角色、武器、能力、剧情结果或对等反击/,
    /明确次数、单次动作、慢打、停顿、准备和结果镜头优先/,
    /不自行增加次数或重新排镜/,
  ]) assert.match(COMBAT_ACTION_DENSITY_POLICY, pattern);
  assert.doesNotMatch(COMBAT_ACTION_DENSITY_POLICY, /秦鹏飞|#774|Subject [12]|30拳|4肘/);
  assert.match(COMBAT_CRAFT_DIRECTIVE, /dense fill mixed 7:3/);
  assert.match(COMBAT_CRAFT_DIRECTIVE, /single-heavy anchor hits with a 0.5–0.7s breath/);
});

test('action craft rules carry every craft clause the fight work depends on', () => {
  const cases = [
    [/timestamps are an output, not an input/],
    [/Preserve attack counts and rates from the source or shot plan/],
    [/never compress the physical time of a single action/],
    [/Seven-beat action chain/],
    [/current position and support → initiation → attack trajectory and target → opponent response → contact or miss → force result → next usable posture/],
    [/not seven separately timed poses/],
    [/continuous one-sided hits must stay hits/],
    [/without inserted pauses/],
    [/Force feedback/],
    [/bare fists and cloth never spark/],
    [/Force geometry/],
    [/never let the start and the landing coincide/],
    [/Continuity ledger/],
    [/position relative to a named anchor, facing on screen, distance, momentum, damage or faults, and resources and weapon grip/],
    [/One primary camera trajectory per continuous action group/],
    [/Effect order: contact first/],
    [/six steps: charge → channel → travel → meet → respond → dissipate/],
    [/Never write that something fills the entire frame without a duration/],
    [/in three stages/],
    [/Never write the medium as a vortex, an eye, a symmetric double swirl, a portal/],
    [/Anti-template self-check/],
    [/A metaphor is not a scene instruction/],
    [/Ending discipline/],
    [/Do not end on the two standing still and facing each other/],
  ] as const;
  for (const [pattern] of cases) assert.match(COMBAT_CRAFT_RULES, pattern);
});

test('combat craft directive stays compact for the 6000 character directive budget', () => {
  // 真实预算是 6000；这里的代理阈值原来卡在 420，是为了挡住指令膨胀。
  // 7:3 节奏基准（密集段 + 锚点呼吸）本身需要约 30 字符，故把代理阈值上调到 480。
  assert.ok(COMBAT_CRAFT_DIRECTIVE.length < 480, `directive line is ${COMBAT_CRAFT_DIRECTIVE.length} chars`);
  assert.match(COMBAT_CRAFT_DIRECTIVE, /preserve requested tempo and planned contact counts/);
  assert.match(COMBAT_CRAFT_DIRECTIVE, /do not compress one action beyond requested speed/);
  assert.doesNotMatch(COMBAT_CRAFT_RULES, /at most three major actions|at most one major exchange|delete empty swings and repeated exchanges/);
  assert.match(COMBAT_CRAFT_DIRECTIVE, /six-field state the next shot resumes from/);
  assert.match(COMBAT_CRAFT_DIRECTIVE, /rather than freezing into a standoff/);
});

/**
 * 判定用例直接取 #261 版本7 与 #262 版本3 的真实末镜文本：这两条成片末尾都是
 * 站定造型，正是这次要修掉的问题。
 */
test('static ending detection catches the real regressed endings', () => {
  const regression261V7 =
    '横踢落地之后，二人各自后退小半步，在原位对峙停住，这是整段里唯一的一次停手。胸口起伏变慢，眨眼，牙关仍咬着，但脚不再离地，手保持在身侧不抬。风把剩余的发梢和衣角吹平，尘土沉降。镜头几乎不再推进，只留手持造成的不规则微颤，幅度极小、速率忽快忽慢，没有新的摇移。山脊、天空亮度与两人的站位都不再改变。没有人追击，也没有人转身离开。';
  const regression262V3 =
    '连环劈沉下去的空隙里，剑客回以一记袈裟斩，弧度很大，中段最快，到髋线高度骤然停住。两人重新拉开距离并立定，这是整场唯一的收势。镜头改为缓慢、幅度克制的起重机式后拉，叠不规则的极小横向漂移，速率均匀放慢直至近乎静止。斗笠不飞离，纹光不拉成轨迹，烟最后变稀。脚不再移动。';
  assert.equal(isStaticEnding(regression261V7), true);
  assert.equal(isStaticEnding(regression262V3), true);
});

test('static ending detection does not fire on a moving ending or a negated stillness', () => {
  const movingEnding = '两人错身而过，镜头持续侧后横移跟随，衣摆与发梢仍在摆动，尘土沿踢击方向散开未落。';
  const stillPoseWithMovingCamera = '二人对峙而立，镜头缓慢后拉横移未停，衣角随风继续摆动。';
  const negatedStillness = '两人并未停住，追击继续，镜头随步伐前推。';
  assert.equal(isStaticEnding(movingEnding), false);
  assert.equal(isStaticEnding(stillPoseWithMovingCamera), false);
  assert.equal(isStaticEnding(negatedStillness), false);
});

test('negated camera motion no longer reads as continuing movement', () => {
  // 这两句是否定句：镜头其实已经不动了，不能因为出现"推进/摇移"就判成非静态。
  assert.equal(isStaticEnding('两人站定，镜头几乎不再推进。'), true);
  assert.equal(isStaticEnding('两人停住，没有新的摇移。'), true);
  assert.equal(isStaticEnding('两人站定，镜头持续后拉横移。'), false);
});
