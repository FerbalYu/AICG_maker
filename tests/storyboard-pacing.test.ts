import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STORYBOARD_MAX_SHOTS,
  storyboardShotBudget,
  storyboardShotHint,
} from '../shared/storyboard-pacing.js';

test('15 秒不再固定切 9 镜，而是按每镜约 3 秒给 4–7 镜', () => {
  const budget = storyboardShotBudget(15);
  assert.equal(budget.target, 5);
  assert.equal(budget.min, 4);
  assert.equal(budget.max, 7);
  assert.equal(budget.averageSeconds, 3);
  assert.ok(budget.max < 9, '15 秒的硬上限必须低于旧的固定 9 镜');
});

test('镜数随目标时长变化，而不是随请求次数变化', () => {
  assert.deepEqual(
    [1, 3, 5, 8, 12, 15].map((duration) => storyboardShotBudget(duration).target),
    [1, 1, 2, 3, 4, 5],
  );
});

test('短片的镜数不会超过放得下的数量', () => {
  for (const duration of [1, 2, 3, 4]) {
    const budget = storyboardShotBudget(duration);
    assert.ok(budget.max >= 1, `${duration} 秒至少要放 1 镜`);
    assert.ok(budget.max <= Math.max(1, Math.floor(duration / 1.5)), `${duration} 秒的镜数不能超过每镜 1.5 秒能放下的数量`);
    assert.ok(budget.target >= budget.min && budget.target <= budget.max);
  }
  const single = storyboardShotBudget(1);
  assert.equal(single.min, 1);
  assert.equal(single.max, 1);
  assert.equal(storyboardShotHint(single, 1).includes('只放得下 1 镜'), true);
});

test('用户明确指定的镜数优先，但仍限制在 1–12', () => {
  const nine = storyboardShotBudget(15, 9);
  assert.equal(nine.target, 9);
  assert.equal(nine.max, 9);
  assert.equal(nine.averageSeconds, 1.7);

  const clamped = storyboardShotBudget(15, 99);
  assert.equal(clamped.target, STORYBOARD_MAX_SHOTS);
  assert.equal(clamped.max, STORYBOARD_MAX_SHOTS);

  assert.equal(storyboardShotBudget(15, 0).target, 5, '0 不是有效指定，回退自动');
  assert.equal(storyboardShotBudget(15, 2.5).target, 5, '非整数不是有效指定，回退自动');
});

test('界面提示说明镜数按内容定，不写死某一镜数', () => {
  const hint = storyboardShotHint(storyboardShotBudget(15), 15);
  assert.match(hint, /4–7 镜/);
  assert.match(hint, /不套固定镜数/);
  assert.doesNotMatch(hint, /9 镜/);
});
