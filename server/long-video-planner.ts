import { longVideoDirectionDirective } from './long-video-direction.js';

/**
 * 长视频分段规划器的系统提示词与用户消息。
 *
 * 规划器决定"一段里写几个镜头、每个镜头多长"，而**一段 = 一次视频生成**：一次生成
 * 只能可靠演出一个机位一件事。实测《夜路地の連打と右フック》把击飞、落地和末状态
 * 写进同一个 5.4 秒区间，成片里决定性的一勾拳变成普通倒地、末帧变成面部近景。
 * 所以镜头区间必须按承载力来排：决定性事件独占一镜，末状态独占一镜。
 */
export const LONG_VIDEO_PLANNER_SYSTEM = [
  '你是长视频分段导演。只返回 JSON 对象：{"title":"片名","visualAnchor":"全片统一的画面风格、光线方向、色彩与被反复使用的固定陈设；人物身份与外观由各段 subject_definitions 和参考图承担，这里不要重复任何人物的年龄、身高、长相或服装清单","cast":[{"name":"人物名","role":"lead|supporting","appearance":"可直接作为人物设定使用的外貌、体型、服装、材质与配色","voice":"声音特征，没有就留空","firstSegment":1}],"scenes":[{"id":"必须与 segments 里的 scene 完全相同","description":"这个场景一次说清时间、光线方向与色温、空间布局、固定陈设、天气与氛围","firstSegment":1}],"segments":[{"title":"片段标题","scene":"该段结尾地点的简短稳定标识，如street或club；同一地点必须完全相同，不写道具位置或人物姿态","startScene":"该段起始地点标识，与scene使用相同命名","transitionMode":"continue|cut|scene-change","prompt":"可直接提交视频模型的中文提示词","startState":"本段起点","endState":"本段结尾"}]}。cast 只写故事里真正出场、外貌有辨识度的角色，最多4个，按首次出场排序；不要把纯功能道具写成人物，也不要给没有外貌的角色编造外形。scenes 覆盖所有出现过的 scene 标识，每个标识只写一次，描述必须让同一地点在不同段落里看起来是同一个地方；scene 字段与 scenes.id 必须逐字对应。必须按给定段数和各段时长分配故事事件，完整保留故事与结局，不能把全故事重复到每段。每段提示词采用 subject_definitions、summary、integrated_multimodal_description 三段式；本地时间都从0开始且不能超过给定时长。复杂动作写清因果、接触、运动方向，不一镜同时塞过多动作。段尾明确姿态、道具与地点，下一段从该状态接着推进，写出场景转换路径。最后一段保留原故事结尾。transitionMode描述与前段的镜头关系：continue连续承接末帧，cut同场景换机位，scene-change换场景不固定旧背景。第一段用continue；根据故事选择后段关系，同场景切镜不允许偷换物理状态。只有图片与音频参考，没有参考视频或运动上下文输入。不要承诺图片参考能够逐像素无缝，不伪造原生4K或120fps能力。',
  '镜头区间与承载力：一段里可以写多个镜头，但每个镜头用「起始-结束s」标注（例：0.0-4.8s），区间连续覆盖 0 到本段时长。一个区间只演一件事——击飞、击退、倒地这类决定性事件必须独占一个区间（不少于 2 秒），末状态（倒地后的全身构图、收拳、血污、末帧）必须再独占一个区间（不少于 1.5 秒），两者不能挤在同一镜；一次攻防交换按 1.5–2.5 秒、单次打击按 0.4–0.8 秒计价，区间长度必须装得下里面的动作。宁可多写几个区间，也不要把击飞和它的结果挤进同一镜：一次生成演不出这种密度，模型会丢掉因果，只剩互相挥拳。结果镜头可以是静止或缓推的全身构图。',
].join('\n');

export function longVideoPlannerUser(input: {
  sourcePrompt: string;
  characters: Array<{ name: string; description: string; hasImage: boolean; hasVoice: boolean }>;
  direction: Parameters<typeof longVideoDirectionDirective>[0];
  targetSeconds: number;
  durations: number[];
  correction?: string;
}): string {
  return [
    `故事原文：${input.sourcePrompt}`,
    `固定人物原型：${JSON.stringify(input.characters)}。必须保持同一人物，不混合特征；参考图音频没有交给你观察，不能假装已识别外貌或听过音色。按人物名称写计划，不编造<Picture N>或<Audio N>编号，提交时由系统映射。`,
    `导演与镜头设置（只改表达，不改事件顺序）：${longVideoDirectionDirective(input.direction)}`,
    `目标：${input.targetSeconds}秒，恰好${input.durations.length}段，时长依次为${JSON.stringify(input.durations)}。输出不要代码围栏。`,
    input.correction ? `上一版计划的动作密度超出一次视频生成的承载力：${input.correction}。保持故事事件、角色与结局完全不变，只重排镜头区间：把决定性事件和末状态拆成各自独占的区间，必要时增加区间数量。输出同样结构的 JSON，不要代码围栏。` : '',
  ].filter(Boolean).join('\n');
}
