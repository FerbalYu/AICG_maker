import assert from 'node:assert/strict';
import test from 'node:test';
import {
  enforceShotStateCarryOver,
  findStoryContinuityIssues,
  repairStoryContinuity,
} from '../server/storyboard-continuity.js';

test('a cut may not change posture without a visible transition', () => {
  const issues = findStoryContinuityIssues([
    '[中景] 她跪在地上，抬头看向门口。',
    '[特写] 她站在窗前，推开窗子。',
  ]);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].shot, 2);
  assert.equal(issues[0].from, 'kneel');
  assert.equal(issues[0].to, 'stand');
  assert.match(issues[0].detail, /跪姿/);
  assert.match(issues[0].detail, /站姿/);
});

test('an explicit transition action makes the same change legal', () => {
  const issues = findStoryContinuityIssues([
    '[中景] 她跪在地上，抬头看向门口。',
    '[特写] 她撑着地面缓缓起身，站在窗前推开窗子。',
  ]);
  assert.deepEqual(issues, []);
});

test('the previous beat may carry out the transition', () => {
  const issues = findStoryContinuityIssues([
    '[中景] 她跪在地上，随后起身走到窗边。',
    '[特写] 她站在窗前，手指扣住窗框。',
  ]);
  assert.deepEqual(issues, []);
});

test('unchanged posture and posture-free beats are never flagged', () => {
  assert.deepEqual(
    findStoryContinuityIssues(['[中景] 她跪在地上摸索钥匙。', '[特写] 她跪着挪向门缝。']),
    [],
  );
  assert.deepEqual(
    findStoryContinuityIssues(['[全景] 他在车站等车。', '[近景] 她坐下翻看手机。']),
    [],
  );
  assert.deepEqual(findStoryContinuityIssues(['只有一段']), []);
});

test('repair inserts a transition clause after the shot label', () => {
  const result = repairStoryContinuity(
    '[中景] 她跪在地上，抬头看向门口。\n[特写] 她站在窗前，推开窗子。',
  );
  assert.equal(result.repairs.length, 1);
  assert.match(result.script, /\[特写\]\s*她撑着地面缓缓起身，她站在窗前/);
  assert.match(result.repairs[0], /第 2 段/);
});

test('repair is idempotent and keeps clean scripts untouched', () => {
  const first = repairStoryContinuity(
    '[中景] 她坐在长椅上发呆。\n[特写] 她猛地站起，冲向走廊尽头。',
  );
  assert.equal(first.repairs.length, 0);
  assert.equal(first.script, '[中景] 她坐在长椅上发呆。\n[特写] 她猛地站起，冲向走廊尽头。');

  const repaired = repairStoryContinuity(
    '[中景] 她跪在地上，抬头看向门口。\n[特写] 她站在窗前，推开窗子。',
  );
  const second = repairStoryContinuity(repaired.script);
  assert.deepEqual(second.repairs, []);
  assert.equal(second.script, repaired.script);
});

test('repair handles sitting down, kneeling and lying down', () => {
  assert.match(
    repairStoryContinuity('[中景] 他站在门口张望。\n[近景] 他坐在台阶上喘气。').script,
    /先坐下/,
  );
  assert.match(
    repairStoryContinuity('[中景] 他站在门口张望。\n[近景] 他跪在地上捡碎片。').script,
    /屈膝跪下/,
  );
  assert.match(
    repairStoryContinuity('[中景] 他站在门口张望。\n[近景] 他趴在地上查看床底。').script,
    /趴下/,
  );
});

test('the transition is attributed to the character who was in the previous state', () => {
  const result = repairStoryContinuity(
    '[中景] 他站着看她跪在地上捡碎片。\n[特写] 她站在门口回头。',
  );
  assert.match(result.script, /\[特写\]\s*她撑着地面缓缓起身，她站在门口/);
});

test('repair gives up instead of writing a clause for the wrong character', () => {
  const result = repairStoryContinuity(
    '[中景] 他站着看她，然后跪在地上。\n[特写] 他站在门口回头。',
  );
  assert.equal(result.repairs.length, 1);
  assert.match(result.repairs[0], /未自动补写/);
  assert.equal(result.script, '[中景] 他站着看她，然后跪在地上。\n[特写] 他站在门口回头。');
});

test('shot ledger carries the previous end state into the next start state', () => {
  const shots = enforceShotStateCarryOver([
    { end_state: '她跪在地上' },
    { start_state: '' },
  ]);
  assert.equal(shots[1].start_state, '她跪在地上');
});

test('a start state that drops the carry-over keeps its own wording but is prefixed', () => {
  const shots = enforceShotStateCarryOver([
    { end_state: '她跪在地上' },
    { start_state: '男人站在门口' },
  ]);
  assert.equal(shots[1].start_state, '她跪在地上；男人站在门口');
});

test('a start state that already contains the carry-over is left alone', () => {
  const shots = enforceShotStateCarryOver([
    { end_state: '两人在同一空间' },
    { start_state: '两人在同一空间，男人走近' },
  ]);
  assert.equal(shots[1].start_state, '两人在同一空间，男人走近');
});

test('an empty end state is backfilled from the next start state', () => {
  const shots = enforceShotStateCarryOver([
    { end_state: '' },
    { start_state: '她跪在地上' },
  ]);
  assert.equal(shots[0].end_state, '她跪在地上');
});
