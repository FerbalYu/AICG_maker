import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMBAT_LIVE_ACTION_MODULES,
  COMBAT_MOVE_LIBRARY,
  COMBAT_PLAN_HARD_RULES,
  COMBAT_RHYTHM_KITS,
  COMBAT_SHOT_CATEGORY_LABELS,
  COMBAT_SHOT_ELEMENTS,
  COMBAT_SHOT_TEMPLATES,
  COMBAT_TEMPLATE_POLICY,
  SCENE_FEEDBACK_VOCABULARY,
  buildCombatLiveActionBlock,
  buildCombatMoveLibraryBlock,
  buildCombatTemplateBlock,
  detectSceneFeedbackLayers,
  formatCombatShotTemplate,
  selectBalancedCombatShotTemplates,
  selectCombatShotTemplates,
} from '../server/combat-shot-templates.js';
import { COMBAT_ACTION_DENSITY_POLICY } from '../server/combat-craft.js';

test('template library carries all 50 entries with contiguous ids and full camera language', () => {
  assert.equal(COMBAT_SHOT_TEMPLATES.length, 50);
  const ids = COMBAT_SHOT_TEMPLATES.map((template) => template.id);
  assert.deepEqual(ids, Array.from({ length: 50 }, (_, index) => index + 1));
  for (const template of COMBAT_SHOT_TEMPLATES) {
    assert.ok(template.scale.length, `${template.id} 缺景别`);
    assert.ok(template.angle.length, `${template.id} 缺机位`);
    assert.ok(template.move.length, `${template.id} 缺运镜`);
    assert.ok(template.action.length >= 12, `${template.id} 动作描写过短`);
    assert.ok(COMBAT_SHOT_CATEGORY_LABELS[template.category], `${template.id} 类别无标签`);
  }
});

test('five categories keep the source counts 10/10/10/8/12', () => {
  const count = (category: string) =>
    COMBAT_SHOT_TEMPLATES.filter((template) => template.category === category).length;
  assert.equal(count('melee'), 10);
  assert.equal(count('weapon'), 10);
  assert.equal(count('arcane'), 10);
  assert.equal(count('speed'), 8);
  assert.equal(count('finisher'), 12);
});

test('every template writes at least one scene-feedback layer', () => {
  for (const template of COMBAT_SHOT_TEMPLATES) {
    assert.ok(
      detectSceneFeedbackLayers(template.action).length > 0,
      `#${template.id} 没有任何场景反馈：${template.action}`,
    );
  }
});

test('scene feedback detection separates the three layers', () => {
  assert.deepEqual(detectSceneFeedbackLayers('地砖裂出蛛网，尘土环状炸开，背景石柱削平'), [
    'ground',
    'air',
    'background',
  ]);
  assert.deepEqual(detectSceneFeedbackLayers('他抬眼看了一下'), []);
  assert.equal(Object.keys(SCENE_FEEDBACK_VOCABULARY).length, 3);
});

test('selection is deterministic and honours limit, category and rhythm filters', () => {
  const first = selectCombatShotTemplates({ limit: 4 });
  assert.deepEqual(first.map((template) => template.id), [1, 2, 3, 4]);
  assert.deepEqual(
    selectCombatShotTemplates({ limit: 4 }).map((template) => template.id),
    first.map((template) => template.id),
  );

  const finishers = selectCombatShotTemplates({ categories: ['finisher'], limit: 3 });
  assert.deepEqual(finishers.map((template) => template.id), [39, 40, 41]);

  const combos = selectCombatShotTemplates({ rhythms: ['combo'], limit: 2 });
  assert.deepEqual(combos.map((template) => template.id), [3, 4]);

  const excluded = selectCombatShotTemplates({ limit: 3, excludeIds: [1, 2] });
  assert.deepEqual(excluded.map((template) => template.id), [3, 4, 5]);

  assert.deepEqual(selectCombatShotTemplates({ limit: 0 }), []);
});

test('default sampling spreads across all five categories', () => {
  const balanced = selectBalancedCombatShotTemplates(6);
  assert.deepEqual(balanced.map((template) => template.id), [1, 11, 21, 31, 39, 2]);
  assert.equal(new Set(balanced.map((template) => template.category)).size, 5);
  assert.deepEqual(selectBalancedCombatShotTemplates(0), []);
  assert.equal(selectBalancedCombatShotTemplates(60).length, 50);
});

test('rhythm kits cover the three tempos and name their camera devices', () => {
  assert.deepEqual(
    COMBAT_RHYTHM_KITS.map((kit) => kit.rhythm),
    ['combo', 'heavy', 'finisher'],
  );
  for (const kit of COMBAT_RHYTHM_KITS) assert.ok(kit.kit.length > 8, `${kit.rhythm} 三件套过短`);
  assert.equal(COMBAT_SHOT_ELEMENTS.length, 8);
});

test('template block stays small and carries the policy plus a formatted card', () => {
  const block = buildCombatTemplateBlock();
  assert.ok(block.length < 3000, `模板块 ${block.length} 字符，超出分镜可接受长度`);
  assert.match(block, /不是待完成清单/);
  assert.match(block, /连击 → 降格 \+ 跟拍 \+ 速度线/);
  assert.match(block, /^1\. 近身爆发·重击｜中近景·低角度仰拍·跟拍｜/m);
  assert.equal(buildCombatTemplateBlock({ limit: 0 }), '');
});

test('formatted card exposes category, rhythm, camera language and action', () => {
  const card = formatCombatShotTemplate(COMBAT_SHOT_TEMPLATES[30]);
  assert.match(card, /^31\. 高速瞬移·连击｜中景·平视·降格｜/);
  assert.ok(card.includes('残影留在原地'));
});

test('combat planning defaults to a 7:3 dense fill with anchor breaths', () => {
  assert.match(COMBAT_PLAN_HARD_RULES, /默认 7:3/);
  assert.match(COMBAT_PLAN_HARD_RULES, /密集连击（每组 4–5 记独立接触、组内间隔约 0.2 秒）/);
  assert.match(COMBAT_PLAN_HARD_RULES, /单发重击锚点和换挡呼吸/);
  assert.match(COMBAT_PLAN_HARD_RULES, /组间停 0.5–0.7 秒，每 6–8 秒一记单发重击/);
  assert.doesNotMatch(COMBAT_PLAN_HARD_RULES, /秦鹏飞|夸张数量/);
});

test('moves are described physically and hands alternate instead of repeating one chamber', () => {
  // 招式名与物理写法必须成对：只写名字或只写手臂挥动都不算完成。
  assert.match(COMBAT_PLAN_HARD_RULES, /招式名与物理动作成对写/);
  assert.match(COMBAT_PLAN_HARD_RULES, /抛拳.*挂拳.*插拳/s);
  assert.match(COMBAT_PLAN_HARD_RULES, /日字冲拳：拳头从腰侧直线冲出/);
  assert.match(COMBAT_PLAN_HARD_RULES, /优先取打斗体系的流派表/);
  assert.match(COMBAT_PLAN_HARD_RULES, /手型词（桥手、虎爪、挂手）可以留/);
  // 换手与路线轮换：治同一手蓄力出拳（组内可同手同线，组间必须换）。
  assert.match(COMBAT_PLAN_HARD_RULES, /一组连招内部（4–5 记）可以是同一只手、同一条线的连续短冲拳/);
  assert.match(COMBAT_PLAN_HARD_RULES, /不许回到同一个预备姿势重复同一记/);
  assert.match(COMBAT_PLAN_HARD_RULES, /组与组之间必须换手、换线、换高低/);
  assert.match(COMBAT_PLAN_HARD_RULES, /下一记必须换手换线/);
  assert.match(COMBAT_PLAN_HARD_RULES, /上路打头面、中路打胸腹、下路打腰腿/);
  // 前手后手分工：前手刺击无髋转，后手带髋转。
  assert.match(COMBAT_PLAN_HARD_RULES, /前手拳是刺击与试探/);
  assert.match(COMBAT_PLAN_HARD_RULES, /髋先转、肩再送、脚掌蹬地/);
  // 收拳回不同护位。
  assert.match(COMBAT_PLAN_HARD_RULES, /收拳回到不同护位/);
  // 三条都不能削弱节奏或偏袒一方。
  assert.match(COMBAT_PLAN_HARD_RULES, /双方都可以进攻也可以防守，不偏袒任何一方，节奏密度照旧/);
  // 写手侧必须同步，否则编译时又被压回分类名。
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /换手与前手后手（治机械臂）/);
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /不偏袒任何一方，节奏密度不因这些要求而降低/);
});

test('strike trajectories carry shape and the camera can see the power source', () => {
  // 轨迹形状：只写"撞向胸口"模型会照直画。
  assert.match(COMBAT_PLAN_HARD_RULES, /轨迹必须带形状（治「还是直拳」）/);
  assert.match(COMBAT_PLAN_HARD_RULES, /上挑的弧线、斜向下劈、从外侧绕进来的勾/);
  assert.match(COMBAT_PLAN_HARD_RULES, /接触前最后三分之一处留一个方向转折/);
  assert.match(COMBAT_PLAN_HARD_RULES, /禁止只写方向词加目标/);
  // 机位要拍到发力段。
  assert.match(COMBAT_PLAN_HARD_RULES, /机位要拍得到发力段/);
  assert.match(COMBAT_PLAN_HARD_RULES, /至少有一镜从腰胯高度或更低拍摄/);
  // 换手靠机位切换显出来。
  assert.match(COMBAT_PLAN_HARD_RULES, /换手靠机位切换显出来/);
  assert.match(COMBAT_PLAN_HARD_RULES, /正手位、侧身位、过肩位之间的切换/);
  // 写手侧同步。
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /轨迹形状与机位/);
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /左右两侧的出招不要都在正面同框完成/);
});

test('legs lead the fight and combos are chained, not a boxing match', () => {
  // 腿法为主，拳法为辅：治"像拳击比赛"。
  assert.match(COMBAT_PLAN_HARD_RULES, /腿法为主、拳法为辅（治「像拳击比赛」）/);
  assert.match(COMBAT_PLAN_HARD_RULES, /每一镜至少安排一记腿法，不得连续两镜全是拳/);
  assert.match(COMBAT_PLAN_HARD_RULES, /腿法接触要占到一半左右，拳只占三成左右/);
  assert.match(COMBAT_PLAN_HARD_RULES, /正蹬、侧蹬、后摆、后扫、下劈、点踢、后踹、上撩挑/);
  // 腿法变式轮换。
  assert.match(COMBAT_PLAN_HARD_RULES, /不得连续两记用同一种腿法/);
  assert.match(COMBAT_PLAN_HARD_RULES, /侧蹬是侧身把腿横着踹出去/);
  // 连招链用"接""借"串起来。
  assert.match(COMBAT_PLAN_HARD_RULES, /连招用「接」「借」串成一条链/);
  assert.match(COMBAT_PLAN_HARD_RULES, /借上一脚落地紧接后摆/);
  // 抓失衡窗口出手。
  assert.match(COMBAT_PLAN_HARD_RULES, /抓对方的失衡窗口出手/);
  assert.match(COMBAT_PLAN_HARD_RULES, /在对手下落过程中快速补一脚/);
  // 写手侧同步。
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /腿法为主与连招链/);
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /接对手下落时补一脚/);
});

test('aerial kicks appear and defenders cannot just hold their guard', () => {
  // 跳跃型腿法：观赏性与力量感来源。
  assert.match(COMBAT_PLAN_HARD_RULES, /至少一记跳跃型腿法（治观赏性）/);
  assert.match(COMBAT_PLAN_HARD_RULES, /腾空后旋踢、腾空侧踢、跳膝/);
  assert.match(COMBAT_PLAN_HARD_RULES, /写明起跳、腾空高度、旋转方向和落点/);
  // 防守不能只架手。
  assert.match(COMBAT_PLAN_HARD_RULES, /防守不能只是双手架住（治只招架不还手）/);
  assert.match(COMBAT_PLAN_HARD_RULES, /缩头、侧滑、后仰、转身卸力、屈膝下沉、贴地滚肩/);
  assert.match(COMBAT_PLAN_HARD_RULES, /不许出现「双手举在胸前一动不动」的防守/);
  // 写手侧同步。
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /手架住的同时身体要动/);
});

test('stances, vital targets and moving counters carry the pressure', () => {
  // 架势：力量感的静态前提。
  assert.match(COMBAT_PLAN_HARD_RULES, /每一镜都要写明架势（治没气势）/);
  assert.match(COMBAT_PLAN_HARD_RULES, /双脚成什么步、双手在身前什么高度、膝盖朝哪边夹、重心落在哪条腿/);
  assert.match(COMBAT_PLAN_HARD_RULES, /双脚成二字步、双手钳在身前、双膝内扣/);
  // 目标选要害。
  assert.match(COMBAT_PLAN_HARD_RULES, /打击目标优先选要害（治蛮力感）/);
  assert.match(COMBAT_PLAN_HARD_RULES, /眼睛、太阳穴、喉咙、裆部、肋骨、膝窝、后颈/);
  // 移动中反击、换挡不停手。
  assert.match(COMBAT_PLAN_HARD_RULES, /移动中反击、不靠停顿换挡（治连绵不绝）/);
  assert.match(COMBAT_PLAN_HARD_RULES, /侧闪、转身、换步、下潜的过程中/);
  assert.match(COMBAT_PLAN_HARD_RULES, /击完不停手，直接接下一记/);
  // 写手侧同步。
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /每一镜开头写明两人的架势/);
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /击完不停手/);
});

test('a drawable move library exists and the plan must use it', () => {
  // 词库本身：有控制、有拳、有腿，每条都带物理写法。
  assert.ok(COMBAT_MOVE_LIBRARY.length >= 20, '招式词库条目太少');
  const kinds = new Set(COMBAT_MOVE_LIBRARY.map((m) => m.kind));
  for (const k of ['control', 'punch', 'kick', 'guard', 'stance', 'palm']) {
    assert.ok(kinds.has(k as never), `招式词库缺少 ${k} 类`);
  }
  for (const m of COMBAT_MOVE_LIBRARY) {
    assert.ok(m.physical.length >= 10, `${m.name} 缺少物理写法`);
    assert.ok(m.physical.includes('，') || m.physical.includes('、'), `${m.name} 物理写法太干`);
  }
  // 词库块内容。
  const block = buildCombatMoveLibraryBlock();
  assert.match(block, /日字冲拳/);
  assert.match(block, /腾空后旋踢/);
  assert.match(block, /每组连招从库里挑 2–4 个\*\*不同\*\*招式/);
  assert.match(block, /高低要变招/);
  // 规则强制使用词库。
  assert.match(COMBAT_PLAN_HARD_RULES, /必须用招式词库（治没套路）/);
  assert.match(COMBAT_PLAN_HARD_RULES, /每一镜至少包含 2 个不同招式/);
  assert.match(COMBAT_PLAN_HARD_RULES, /一组连招从同一流派里挑 2–4 个不同招式/);
  assert.match(COMBAT_PLAN_HARD_RULES, /连续两记不许同一高度/);
  // 写手侧同步。
  assert.match(COMBAT_ACTION_DENSITY_POLICY, /每镜至少包含招式词库里的 2 个不同招式/);
});

test('live-action modules override the anime-style samples for real-fight staging', () => {
  const block = buildCombatLiveActionBlock();
  assert.match(block, /实拍动作模块/);
  assert.match(block, /优先于上面的 50 条样本里的招式说法/);
  for (const token of ['抡臂挥击', '格挡缩头', '抓腕控制', '横飞穿越']) {
    assert.ok(block.includes(token), `${token} missing from the live-action block`);
  }
  // 主动方与挨打方都要有身体动作，否则又会退回"平直连拳 + 站着挨打"。
  assert.match(block, /主动方要有抡臂或抓腕控制/);
  assert.match(block, /挨打方要有格挡或横飞/);
  assert.equal(COMBAT_LIVE_ACTION_MODULES.length, 4);
  const ids = COMBAT_LIVE_ACTION_MODULES.map((m) => m.id);
  assert.deepEqual(ids, ['swing', 'block', 'grapple', 'fly']);
  for (const m of COMBAT_LIVE_ACTION_MODULES) {
    assert.ok(m.action.length > 30, `${m.id} action is too thin to copy`);
  }
});

test('policy forbids copying a template wholesale or inventing plot', () => {
  assert.match(COMBAT_TEMPLATE_POLICY, /每个镜头只借 0 或 1 条样本/);
  assert.match(COMBAT_TEMPLATE_POLICY, /不要为了用样本新增对手、场地、招式/);
  assert.match(COMBAT_TEMPLATE_POLICY, /整段最多一两次/);
});
