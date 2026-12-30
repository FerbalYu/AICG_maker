import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMBAT_BEAT_SKELETONS,
  COMBAT_CARRIER_LABELS,
  COMBAT_PHYSICS_STAGES,
  COMBAT_SCHOOLS,
  COMBAT_SCHOOL_BLOCK_TARGET,
  COMBAT_SCHOOL_POLICY,
  buildCombatSchoolBlock,
  formatCombatSchool,
  selectCombatSchools,
} from '../server/combat-schools.js';
import { buildH3ShotPlanMessages } from '../server/h3-shot-plan.js';
import { COMBAT_SCHOOL_SIGNAL_PATTERN } from '../server/combat-schools.js';
import { combatSignalCount } from '../server/h3-combat-timeline.js';

test('school names count as combat signals so a script without hit verbs still reaches the planner', () => {
  // #797 v3 的真实脚本：全文没有「打/踢/击中/格挡」，只有「洪拳」「蔡李佛」两个流派名。
  const script = '1980年代VHS双倍速录像，图1大街上，Sena以洪拳逼步，槿以蔡李佛应对，招式幅度大，出招速度快，出招时候有“呵、哈”叫声。多角度镜头。';
  assert.ok(combatSignalCount(script) >= 2, `流派脚本信号数只有 ${combatSignalCount(script)}，打斗门控不会成立`);
  assert.ok(COMBAT_SCHOOL_SIGNAL_PATTERN.test('蔡李佛'));
  assert.ok(COMBAT_SCHOOL_SIGNAL_PATTERN.test('转马挂拳'));
  assert.ok(COMBAT_SCHOOL_SIGNAL_PATTERN.test('虎尾脚'));
  assert.equal(combatSignalCount('女子站在窗边，风吹动窗帘，她慢慢低下头。'), 0);
  const plan = buildH3ShotPlanMessages({
    prompt: script, kind: 'video', mode: 'generate',
    context: { prompt: script, duration: 10 },
  });
  assert.match(plan.system, /流派表（名称｜载体｜招式｜发力｜接触｜定位）/);
});

test('school table covers every carrier with usable move vocabulary', () => {
  assert.equal(COMBAT_SCHOOLS.length, 20);
  assert.equal(new Set(COMBAT_SCHOOLS.map((school) => school.id)).size, COMBAT_SCHOOLS.length);
  for (const school of COMBAT_SCHOOLS) {
    assert.ok(school.name.length >= 2, `${school.id} 缺名称`);
    assert.ok(COMBAT_CARRIER_LABELS[school.carrier], `${school.id} 载体无标签`);
    assert.ok(school.moves.length >= 5, `${school.id} 词汇不足五个`);
    assert.ok(school.power.length >= 8, `${school.id} 缺发力链`);
    assert.ok(school.contact.length >= 8, `${school.id} 缺接触反馈`);
    assert.ok(school.use.length >= 8, `${school.id} 缺 15 秒定位`);
  }
  const carriers = new Set(COMBAT_SCHOOLS.map((school) => school.carrier));
  for (const carrier of Object.keys(COMBAT_CARRIER_LABELS)) {
    assert.ok(carriers.has(carrier as keyof typeof COMBAT_CARRIER_LABELS), `载体 ${carrier} 没有对应流派`);
  }
});

test('weapon schools name the safe contact point that unarmed counterplay may use', () => {
  for (const school of COMBAT_SCHOOLS.filter((item) => item.carrier !== 'unarmed' && item.carrier !== 'power')) {
    assert.ok(school.safeContact, `${school.id} 缺可反制部位`);
    assert.ok(formatCombatSchool(school).includes(`可反制部位：${school.safeContact}`));
  }
  const wingChun = COMBAT_SCHOOLS.find((school) => school.id === 'wing-chun');
  assert.ok(wingChun);
  assert.ok(!formatCombatSchool(wingChun).includes('可反制部位'));
});

test('five stages and five beat skeletons stay complete', () => {
  assert.deepEqual(COMBAT_PHYSICS_STAGES.map((stage) => stage.stage), ['起始', '发力', '接触', '受力', '结束']);
  for (const stage of COMBAT_PHYSICS_STAGES) {
    assert.ok(stage.writes.length >= 8, `${stage.stage} 缺必写内容`);
    assert.ok(stage.fails.length > 0, `${stage.stage} 缺反例`);
  }
  assert.equal(COMBAT_BEAT_SKELETONS.length, 5);
  for (const skeleton of COMBAT_BEAT_SKELETONS) {
    assert.equal(skeleton.beats.length, 5, `${skeleton.id} 必须正好五个区间`);
    assert.ok(skeleton.carriers.length, `${skeleton.id} 没绑载体`);
    for (const beat of skeleton.beats) assert.ok(beat.length >= 12, `${skeleton.id} 区间过短：${beat}`);
  }
});

test('school block stays inside the planner budget and carries every layer once', () => {
  const block = buildCombatSchoolBlock();
  assert.ok(block.length <= COMBAT_SCHOOL_BLOCK_TARGET, `流派块 ${block.length} 字符，超出预算`);
  assert.equal(block.match(/打斗体系（优先于下面的候选样本与旧规则）/g)?.length, 1);
  for (const school of COMBAT_SCHOOLS) assert.ok(block.includes(school.name), `缺流派 ${school.name}`);
  for (const stage of COMBAT_PHYSICS_STAGES) assert.ok(block.includes(stage.stage), `缺阶段 ${stage.stage}`);
  for (const skeleton of COMBAT_BEAT_SKELETONS) assert.ok(block.includes(skeleton.name), `缺骨架 ${skeleton.name}`);
  assert.match(block, /五阶段/);
  assert.match(block, /五区间骨架/);
  assert.match(block, /填不满五格的动作只是姿态/);
  assert.match(block, /不作开场或结尾静止帧/);
  assert.match(block, /双腿配额|腿法配额/);
});

test('school selection is deterministic and honours carrier, limit and exclusions', () => {
  const all = selectCombatSchools();
  assert.deepEqual(all.map((school) => school.id), COMBAT_SCHOOLS.map((school) => school.id));
  assert.deepEqual(selectCombatSchools().map((school) => school.id), all.map((school) => school.id));

  const blades = selectCombatSchools({ carriers: ['blade'] });
  assert.deepEqual(blades.map((school) => school.id), ['dao', 'miaodao']);

  const limited = selectCombatSchools({ limit: 3 });
  assert.deepEqual(limited.map((school) => school.id), ['wing-chun', 'baji', 'taiji']);

  const excluded = selectCombatSchools({ limit: 3, excludeIds: ['wing-chun'] });
  assert.deepEqual(excluded.map((school) => school.id), ['baji', 'taiji', 'xingyi']);

  assert.deepEqual(selectCombatSchools({ limit: 0 }), []);
  assert.equal(buildCombatSchoolBlock({ limit: 0 }), '');
});

test('planner offers the school layer first for fight scripts and never for quiet ones', () => {
  const fight = '黑发男子握剑冲上去，一剑劈下，对方横刀格挡，两人缠斗到走廊尽头。';
  const quiet = '女子站在窗边，风吹动窗帘，她慢慢低下头。';
  const fightPlan = buildH3ShotPlanMessages({
    prompt: fight, kind: 'video', mode: 'generate',
    context: { prompt: fight, duration: 8 },
  });
  assert.ok(fightPlan.system.includes(COMBAT_SCHOOL_POLICY));
  assert.match(fightPlan.system, /流派表（名称｜载体｜招式｜发力｜接触｜定位）/);
  const policyIndex = fightPlan.system.indexOf(COMBAT_SCHOOL_POLICY);
  const sampleIndex = fightPlan.system.indexOf('武打候选样本');
  assert.ok(policyIndex >= 0 && sampleIndex > policyIndex, '流派块必须排在候选样本之前');

  const quietPlan = buildH3ShotPlanMessages({
    prompt: quiet, kind: 'video', mode: 'generate',
    context: { prompt: quiet, duration: 8 },
  });
  assert.ok(!quietPlan.system.includes(COMBAT_SCHOOL_POLICY));
  assert.doesNotMatch(quietPlan.system, /流派表/);

  const endpoints = buildH3ShotPlanMessages({
    prompt: fight, kind: 'video', mode: 'generate',
    context: { prompt: fight, duration: 8, imageUrl: 'first.png', lastFrameUrl: 'last.png' },
  });
  assert.doesNotMatch(endpoints.system, /流派表/, '首尾帧单镜任务不给切镜导向的流派块');
});
