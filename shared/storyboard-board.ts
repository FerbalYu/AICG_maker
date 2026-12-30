import { formatStoryboardReferences, type StoryboardShot } from './storyboard-plan.js';

/**
 * 分镜整板的机位号。它只由镜头计划里已有的「角度 + 运镜」去重得来：同一组角度与运镜
 * 视为同一机位，重切、换景别不换号。计划里没有眼高、朝向与焦段，这里也不补——
 * 机位表是镜头计划的投影，不是新的拍摄决定。
 */
export interface StoryboardCameraSetup {
  id: string;
  angle: string;
  camera: string;
  /** 1-based shot numbers using this setup. */
  shots: number[];
}

/** 分镜整板需要的字段，是 StoryboardAnalysisResponse 的结构子集。 */
export interface StoryboardBoardPlan {
  title: string;
  brief: string;
  duration_seconds: number;
  aspect_ratio: string;
  subject_locks: string[];
  shots: StoryboardShot[];
}

const NO_SETUP = '—';

function cameraKey(shot: Pick<StoryboardShot, 'angle' | 'camera'>): string {
  const angle = shot.angle?.trim() ?? '';
  const camera = shot.camera?.trim() ?? '';
  return angle || camera ? `${angle}\u0000${camera}` : '';
}

/** 按首次出现顺序编号 A1、A2…；没有角度也没有运镜的镜头不占号。 */
export function storyboardCameraSetups(shots: Pick<StoryboardShot, 'angle' | 'camera'>[]): StoryboardCameraSetup[] {
  const setups: StoryboardCameraSetup[] = [];
  const byKey = new Map<string, StoryboardCameraSetup>();
  shots.forEach((shot, index) => {
    const key = cameraKey(shot);
    if (!key) return;
    let setup = byKey.get(key);
    if (!setup) {
      setup = { id: `A${setups.length + 1}`, angle: shot.angle?.trim() ?? '', camera: shot.camera?.trim() ?? '', shots: [] };
      byKey.set(key, setup);
      setups.push(setup);
    }
    setup.shots.push(index + 1);
  });
  return setups;
}

/** 与 shots 等长的机位号；缺角度与运镜时为 `—`，不编一个假机位。 */
export function storyboardCameraLabels(shots: Pick<StoryboardShot, 'angle' | 'camera'>[]): string[] {
  const idByKey = new Map(storyboardCameraSetups(shots).map(setup => [`${setup.angle}\u0000${setup.camera}`, setup.id]));
  return shots.map(shot => {
    const key = cameraKey(shot);
    return key ? idByKey.get(key) || NO_SETUP : NO_SETUP;
  });
}

/** 机位表：图里画什么由这张表决定，不写表外的机位。 */
export function formatStoryboardCameraSheet(setups: StoryboardCameraSetup[]): string {
  if (!setups.length) return '机位：本板镜头计划没有角度与运镜记录，全部格标 `—`，不自行编造机位。';
  return `机位表（取自镜头计划的角度与运镜，不新增眼高、朝向、焦段）：\n${setups
    .map(setup => {
      const parts = [setup.angle, setup.camera].filter(Boolean).join('，');
      return `${setup.id} = ${parts}（格${setup.shots.join('、格')}）`;
    })
    .join('\n')}`;
}

/** 场景模型图在参考索引板上的固定编号：分镜格里的机位号 A1… 要能回指这张图。 */
export const STORYBOARD_SCENE_SHEET_LABEL = 'S1';

/**
 * 分镜整板的可选参考。`hasSceneSheet` 为真时，参考索引板的第一格是场景模型图
 * （标 Reference S1），后面的外观图依次标 Reference 1…N。
 */
export interface StoryboardBoardOptions {
  hasSceneSheet?: boolean;
}

/** One board contains one keyframe per planned shot, ordered left-to-right then down. */
export function storyboardBoardPrompt(plan: StoryboardBoardPlan, referenceCount: number, options: StoryboardBoardOptions = {}): string {
  const count = plan.shots.length;
  const columns = count === 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / columns);
  const setups = storyboardCameraSetups(plan.shots);
  const labels = storyboardCameraLabels(plan.shots);
  const sceneSheet = options.hasSceneSheet === true;
  // 索引板上的编号：场景模型图占 S1，外观图从 1 开始；两种编号混在一张板上，
  // 所以这里必须按实际标签写清楚，不能让模型以为编号是连续的 1..count。
  const sourceCount = Math.max(0, referenceCount - (sceneSheet ? 1 : 0));
  const referenceLine = sceneSheet
    ? sourceCount > 0
      ? `附图是一张参考索引板：标 Reference ${STORYBOARD_SCENE_SHEET_LABEL} 的一格是场景模型图，其余${sourceCount}格标 Reference 1 到 Reference ${sourceCount}。这些是源参考，不是输出分镜；不要沿用参考索引板的排版。`
      : `附图只有一张，是场景模型图，标 Reference ${STORYBOARD_SCENE_SHEET_LABEL}：它是空间参考，不是输出分镜。`
    : referenceCount === 1
      ? '附图是参考图1，按每格声明的用途借用。'
      : `附图是一张参考索引板，含${referenceCount}张源图，标记Reference 1到Reference ${referenceCount}。这些是源参考，不是输出分镜；不要沿用参考索引板的排版。`;
  const sceneLine = sceneSheet
    ? `场景模型图（Reference ${STORYBOARD_SCENE_SHEET_LABEL}）只借空间构造、尺度与机位点：按它平面图上标出的机位点摆位格内构图，机位号与图上点位一一对应；不借它的灰模配色与画风，也不把整张模型图当画面，不用它替换任何一格的内容。`
    : '';
  const frames = plan.shots.map((shot, index) => [
    `格${index + 1}（机位${labels[index]}，编号${String(index + 1).padStart(2, '0')}，${shot.timecode}，${shot.duration_sec}秒）：${shot.shot_size}，${shot.angle}，${shot.camera}。`,
    shot.start_state ? `起始状态：${shot.start_state}。` : '',
    `动作：${shot.action}。`,
    shot.end_state ? `关键状态：${shot.end_state}；选择能表达本镜动作关系的单一关键时刻，不为高速攻防强加收势或定格。` : '选择能明确表达该动作的关键时刻。',
    shot.continuity ? `连续性：${shot.continuity}。` : '',
    shot.references?.length ? `本格参考分工：${formatStoryboardReferences(shot.references)}。` : '',
  ].filter(Boolean).join(' ')).join('\n');
  return [
    `制作一张4K专业视频分镜板（storyboard contact sheet），标题仅作创作参考：${plan.title}。`,
    `整板16:9，${columns}列×${rows}行，严格只有${count}个有效镜头，按从左到右、从上到下顺序排列。每格内画面使用${plan.aspect_ratio}构图，不足的格子留空，不补镜头。每格左上角标该格机位号（如 A2），字号小于格编号，距格内边缘留出边距、不压画面主体，不写机位之外的参数。`,
    '每格是一个明确的关键帧，同一主体外观和视觉语言跨格一致，体现动作、景别和版面变化，不把同一张图重复铺满。格间留清晰边框；格外只放大号阿拉伯数字编号，不增页眉、时间轴、解说或对白字幕。格内保留参考图可确认的Logo和用户指定的准确画面/UI文字，不编造文字。',
    `机位：同一机位号就是同一机位——重切、换景别不换号；不同机位号之间必须能看出机位差异（高度、朝向或距离至少一项）。同一机位号的格共用同一条视线与同一侧空间关系，不许为了好看把机位偷偷挪半米。所有机位落在同一张场景平面图上；${sceneSheet ? '按 Reference ' + STORYBOARD_SCENE_SHEET_LABEL + ' 平面图上标出的机位点位构图，空间尺度与层高以该图为依据' : '没有场景模型图时按下方机位表保持前后一致'}。`,
    formatStoryboardCameraSheet(setups),
    ...(sceneLine ? [sceneLine] : []),
    referenceLine,
    '参考分工仅在绑定的画格生效。只借色彩、材质、构图或运动机制的源图，不复制其中的人物、道具、文字或背景；身份和场景以主体锁定与本镜计划为准。',
    `主体锁定：${plan.subject_locks.join('；')}。`,
    `视觉与创作语境（具体色板、材质等视觉要求以此处编辑后的正文为准；只提取画面，不把整段提示词当作说明印在图上；声音和转场不能代替关键帧）：\n${plan.brief.trim()}`,
    `以下当前镜头计划决定格数与顺序：\n${frames}`,
  ].join('\n\n');
}
