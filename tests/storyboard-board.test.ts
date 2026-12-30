import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatStoryboardCameraSheet,
  storyboardBoardPrompt,
  storyboardCameraLabels,
  storyboardCameraSetups,
  type StoryboardBoardPlan,
} from '../shared/storyboard-board.js';
import type { StoryboardShot } from '../shared/storyboard-plan.js';

function shot(index: number, angle: string, camera: string, extra: Partial<StoryboardShot> = {}): StoryboardShot {
  return {
    index,
    timecode: `00:0${index}.000`,
    duration_sec: 2,
    shot_size: '中景',
    angle,
    camera,
    start_state: '',
    action: `动作${index}`,
    end_state: '',
    continuity: '',
    sound: '',
    transition: '',
    ...extra,
  };
}

function plan(shots: StoryboardShot[]): StoryboardBoardPlan {
  return {
    title: '测试分镜',
    brief: '地下调度室，铁皮与水泥拼接。',
    duration_seconds: shots.length * 2,
    aspect_ratio: '16:9',
    subject_locks: ['主角服装一致'],
    shots,
  };
}

test('同一个角度与运镜只占一个机位号，按首次出现顺序编号', () => {
  const setups = storyboardCameraSetups([
    shot(1, '平视', '固定'),
    shot(2, '俯拍', '缓推'),
    shot(3, '平视', '固定'),
  ]);
  assert.deepEqual(setups.map(setup => setup.id), ['A1', 'A2']);
  assert.deepEqual(setups[0].shots, [1, 3]);
  assert.deepEqual(setups[1].shots, [2]);
});

test('换景别不换机位，换运镜才算换机位', () => {
  const labels = storyboardCameraLabels([
    shot(1, '平视', '固定', { shot_size: '中景' }),
    shot(2, '平视', '固定', { shot_size: '特写' }),
    shot(3, '平视', '缓推', { shot_size: '特写' }),
  ]);
  assert.deepEqual(labels, ['A1', 'A1', 'A2']);
});

test('没有角度也没有运镜的镜头不占号，标 —', () => {
  const labels = storyboardCameraLabels([shot(1, '', ''), shot(2, '平视', '固定')]);
  assert.deepEqual(labels, ['—', 'A1']);
});

test('空白差异不产生新机位', () => {
  const setups = storyboardCameraSetups([shot(1, ' 平视 ', '固定  '), shot(2, '平视', ' 固定')]);
  assert.equal(setups.length, 1);
  assert.equal(setups[0].angle, '平视');
});

test('机位表只写计划里有的角度与运镜，列出自用格', () => {
  const sheet = formatStoryboardCameraSheet(storyboardCameraSetups([
    shot(1, '平视', '固定'),
    shot(2, '平视', '固定'),
    shot(3, '俯拍', '缓推'),
  ]));
  assert.match(sheet, /A1 = 平视，固定（格1、格2）/);
  assert.match(sheet, /A2 = 俯拍，缓推（格3）/);
});

test('整板每格带机位号，并给出机位表与同一平面图约束', () => {
  const prompt = storyboardBoardPrompt(plan([
    shot(1, '平视', '固定'),
    shot(2, '俯拍', '缓推'),
    shot(3, '平视', '固定'),
  ]), 2);
  assert.match(prompt, /格1（机位A1，编号01，00:01\.000，2秒）/);
  assert.match(prompt, /格2（机位A2，编号02/);
  assert.match(prompt, /格3（机位A1，编号03/);
  assert.match(prompt, /每格左上角标该格机位号/);
  assert.match(prompt, /不压画面主体/);
  assert.match(prompt, /所有机位落在同一张场景平面图上/);
  assert.match(prompt, /A2 = 俯拍，缓推（格2）/);
});

test('机位号不从计划外发明眼高、朝向或焦段', () => {
  const prompt = storyboardBoardPrompt(plan([shot(1, '平视', '固定')]), 1);
  // 唯一一次出现是那句禁止约定本身，没有任何具体数值。
  assert.equal(prompt.match(/眼高/g)?.length, 1);
  assert.match(prompt, /不新增眼高、朝向、焦段/);
  assert.doesNotMatch(prompt, /\d+\s*(?:mm|度|°)/);
});

test('全部镜头都没有机位信息时退化为 —，不编造机位表', () => {
  const prompt = storyboardBoardPrompt(plan([shot(1, '', '')]), 1);
  assert.match(prompt, /格1（机位—，编号01/);
  assert.match(prompt, /不自行编造机位/);
  assert.doesNotMatch(prompt, /A1 =/);
});

test('有场景模型图时它占 Reference S1，外观图从 Reference 1 开始', () => {
  const prompt = storyboardBoardPrompt(plan([shot(1, '平视', '固定'), shot(2, '俯拍', '缓推')]), 3, { hasSceneSheet: true });
  assert.match(prompt, /标 Reference S1 的一格是场景模型图/);
  assert.match(prompt, /其余2格标 Reference 1 到 Reference 2/);
  assert.match(prompt, /场景模型图（Reference S1）只借空间构造、尺度与机位点/);
  assert.match(prompt, /按 Reference S1 平面图上标出的机位点位构图/);
  // 不许把 S1 当成第 1 张外观图：编号是 S1 + 1..N，不是连续的 1..N。
  assert.doesNotMatch(prompt, /标记Reference 1到Reference 3/);
  assert.doesNotMatch(prompt, /含3张源图/);
});

test('没有场景模型图时提示词不出现 S1', () => {
  const prompt = storyboardBoardPrompt(plan([shot(1, '平视', '固定')]), 2);
  assert.doesNotMatch(prompt, /Reference S1/);
  assert.match(prompt, /含2张源图，标记Reference 1到Reference 2/);
  assert.match(prompt, /没有场景模型图时按下方机位表保持前后一致/);
});

test('只有场景模型图一张参考时，仍按 S1 编号写', () => {
  const prompt = storyboardBoardPrompt(plan([shot(1, '平视', '固定')]), 1, { hasSceneSheet: true });
  assert.match(prompt, /附图只有一张，是场景模型图，标 Reference S1/);
  assert.doesNotMatch(prompt, /附图是参考图1/);
  assert.doesNotMatch(prompt, /Reference 1 到/);
});
