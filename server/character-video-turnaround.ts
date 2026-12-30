import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CharacterProfile } from '../shared/character-profiles.js';
import { AppError, normalizeError } from './errors.js';
import { composeContactSheet } from './character-video.js';
import { CHARACTER_IMAGE_MAX_BYTES, shrinkImageForProfile } from './character-profiles.js';
import { observeVideo, probeVideo } from './video-observation.js';
import { findSeam, headBandTop, rowSpread } from './turnaround-panel.js';
import { CHAT_MAX_TOKENS } from './chat-budget.js';

const exec = promisify(execFile);
const ffmpeg = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
import { VIDEO_TURNAROUND_ENGINE, VIDEO_TURNAROUND_ENGINE_V2, VIDEO_TURNAROUND_ENGINES } from '../shared/turnaround-engines.js';
export { VIDEO_TURNAROUND_ENGINE, VIDEO_TURNAROUND_ENGINE_V2, VIDEO_TURNAROUND_ENGINES };
export const VIDEO_TURNAROUND_LABEL = '视频生成素材三视图';
export const VIDEO_TURNAROUND_V2_LABEL = '视频三视图第二版';
export type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export type TurnaroundChat = (system: string, user: ChatPart[], maxTokens: number) => Promise<Record<string, unknown>>;

/** 提示词与抽帧计划共用目标切点；实际视角仍由图片判定。 */
export const FOUR_SHOT_CUTS = [0, 2, 4, 6] as const;
export const FOUR_SHOT_DURATION = 8;
const LEGACY_FOUR_SHOT_TIMING = { duration: 15, cuts: [0, 4, 8, 11.5] } as const;
/** 第二版三镜：每个镜头内上约 55% 全身、下约 45% 头到肩近景，上下朝向一致。 */
export const COMPOSITE_SHOT_CUTS = [0, 5, 10] as const;
export const COMPOSITE_SHOT_DURATION = 15;
/** 与提示词里的 Shot 1..4 一一对应，顺序即视频时间顺序。 */
export const FOUR_VIEWS = ['closeup', 'front', 'side', 'back'] as const;
export type FourView = (typeof FOUR_VIEWS)[number];
/** 第二版三个镜头各含上下两段，视角只按人物朝向区分。 */
export const COMPOSITE_VIEWS = ['front', 'side', 'back'] as const;
export type CompositeView = (typeof COMPOSITE_VIEWS)[number];
export type TurnaroundView = FourView | CompositeView;
/** 纯黑画面判定：ffmpeg signalstats 的平均亮度（0–255），纯黑为 0，给编码噪声留一点余量。 */
const BLACK_FRAME_MEAN_LUMA_MAX = 4;

async function frameMeanLuma(file: string): Promise<number> {
  const { stderr } = await exec(ffmpeg(), [
    '-nostdin', '-hide_banner', '-nostats', '-i', file,
    '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG',
    '-frames:v', '1', '-f', 'null', '-',
  ], { windowsHide: true, timeout: 120_000 });
  const match = /lavfi\.signalstats\.YAVG=([0-9.]+)/.exec(String(stderr));
  return match ? Number(match[1]) : Number.NaN;
}

/** 候选帧全部纯黑时视频不可用；探测失败不冒充黑视频，交回原有选帧流程如实报错。 */
async function allFramesBlack(files: string[]): Promise<boolean> {
  if (!files.length) return false;
  for (const file of files) {
    let luma: number;
    try { luma = await frameMeanLuma(file); } catch { return false; }
    if (!Number.isFinite(luma) || luma > BLACK_FRAME_MEAN_LUMA_MAX) return false;
  }
  return true;
}
/** 每个视角窗口内抽几帧。3 帧足以判断整段，同时把请求体压到 12/18 张图。 */
const FOUR_VIEW_SAMPLES_PER_VIEW = 3;
/** 组内采样点取窗口的 20%/50%/80%：离两端各留两成，避开转场帧。 */
const SAMPLE_FRACTIONS: Record<number, number[]> = { 1: [0.5], 2: [0.35, 0.65], 3: [0.2, 0.5, 0.8] };

function round3(value: number) {
  return Math.round(value * 1000) / 1000;
}

export interface VideoTurnaroundPlan {
  engine: string;
  label: string;
  /** 提示词与错误文案里的镜头数写法。 */
  shots: string;
  duration: number;
  cuts: readonly number[];
  views: readonly TurnaroundView[];
  /** 拼图列数：四镜一行四列；第二版三列（每个镜头自带上下两段）。 */
  columns: number;
  viewLabels: Record<string, string>;
  /** Chat 选帧 user 消息里逐条给出的视角判据。 */
  viewHints: string[];
  /** Chat 选帧 user 消息里逐条给出的可用性判据：同一视角里挑哪一帧当参考图。 */
  qualityHints: string[];
  /** Chat 选帧 system 消息；第二版的背面镜头看不到眼睛，睁眼要求按版本区分。 */
  selectionSystem: string;
  aliases: Record<string, TurnaroundView | 'other'>;
  /** 身份参考图取法：四镜直接用近景帧；第二版从正面镜头下段裁出头到肩。 */
  headReference: 'closeup_frame' | 'bottom_third';
  /** 可选的版式参考图（作为第二张参考图提交）；第二版用它约束上下比例。 */
  layoutReference?: string;
  /**
   * 提交前是否让 Chat 看参考图写服装清单。
   * 第一版不写：清单是 Chat 看图得出的文字描写，看错一次（上装写成“无”、把剑写进静止镜头）
   * 就会变成生成指令；服装与外观一律从 <Picture 1> 读。第二版暂保留。
   */
  costumePlan: boolean;
  /** 该版式的视频提示词。第一个参数是用户补写的描述（没有就传空串）；分析模型写的描述不进视频提示词。referenceCount 为人物参考图张数（默认 1）。 */
  buildPrompt(customNotes: string, language: string, dialogue: string, hasAudio: boolean, costume?: TurnaroundCostume, referenceCount?: number): string;
}

const FOUR_ALIASES: Record<string, TurnaroundView | 'other'> = {
  c: 'closeup', closeup: 'closeup', 近景: 'closeup', 头肩: 'closeup',
  f: 'front', front: 'front', 正面: 'front', 全身正面: 'front',
  s: 'side', side: 'side', 侧面: 'side', 侧影: 'side', 正侧面: 'side',
  b: 'back', back: 'back', 背面: 'back', 全身背面: 'back',
  x: 'other', other: 'other', unclear: 'other', unknown: 'other', null: 'other',
};

/** 第二版每帧自带上下两段，视角只按人物朝向判定，所以别名与四镜的全身视角一致。 */
const COMPOSITE_ALIASES: Record<string, TurnaroundView | 'other'> = {
  f: 'front', front: 'front', 正面: 'front', 全身正面: 'front',
  s: 'side', side: 'side', 侧面: 'side', 正侧面: 'side', 全身正侧面: 'side',
  b: 'back', back: 'back', 背面: 'back', 全身背面: 'back',
  x: 'other', other: 'other', unclear: 'other', unknown: 'other', null: 'other',
};

const FOUR_SHOT_PLAN: VideoTurnaroundPlan = {
  engine: VIDEO_TURNAROUND_ENGINE,
  label: VIDEO_TURNAROUND_LABEL,
  shots: '四镜',
  duration: FOUR_SHOT_DURATION,
  cuts: FOUR_SHOT_CUTS,
  views: FOUR_VIEWS,
  columns: 4,
  viewLabels: { closeup: '头肩近景', front: '全身正面', side: '全身正侧面', back: '全身背面' },
  viewHints: [
    '- closeup＝合格的身份参考近景：头肩完整、正脸清晰、双眼自然睁开、表情自然。允许自然张嘴说话、微笑或露齿，不要求闭嘴；不能仅因张嘴或露齿标 other。闭眼、半闭眼、眨眼、明显模糊或面部有文字遮挡的近景必须标 other，不可当作 closeup',
    '- front＝全身正面，脸、肩、骨盆正对镜头，头顶到鞋底完整',
    '- side＝全身正侧面，鼻尖、下巴、后脑成清晰侧影，不回头',
    '- back＝全身背面，完全背对镜头，看不到正面五官',
    '- other＝转场、裁切不全、看不清，或不满足睁眼要求的近景',
  ],
  qualityHints: [
    '- best＝这一帧在同视角的几帧里最适合作参考图：面部清晰锐利、双眼自然睁开、表情自然、没有运动模糊或遮挡；全身镜头还要头顶到鞋底完整、双脚清楚',
    '- good＝合格但不是最好：能用，但有轻微运动模糊、说话中的表情或构图略偏',
    '- bad＝明显更差：模糊失焦、面部被遮挡、动作拖影、构图不全',
  ],
  selectionSystem: '你是人物参考图选帧员。逐张判断候选帧属于哪个视角，**不要输出帧号**。仅根据实际图片判定景别、朝向、完整性和同一性。近景必须双眼自然睁开、正脸清晰；允许自然张嘴、微笑和露齿，不要求闭嘴。闭眼、半闭眼或眨眼的近景标 other，不得仅因张嘴或露齿排除。宁可标 other 或如实报告缺视角，也不要把侧背当背面、把裁切的半身当全身。identity_consistent 只比较候选帧彼此：外形与服装在帧与帧之间是否一致；不要拿文字描述逐条比对，描述里的颜色、款式与视频里的实际穿着有出入不算身份不一致。还要为每一帧给出作为参考图的可用性（best/good/bad）：同一视角的候选里只有一帧标 best，其余标 good 或 bad；张嘴或说话只影响排序，不改变视角判定。只输出 JSON。',
  aliases: FOUR_ALIASES,
  headReference: 'closeup_frame',
  // 第一版：取消「Chat 看参考图写服装描写」这一层，提示词只认第 1 格。
  costumePlan: false,
  buildPrompt: characterFourShotPrompt,
};

const COMPOSITE_SHOT_PLAN: VideoTurnaroundPlan = {
  engine: VIDEO_TURNAROUND_ENGINE_V2,
  label: VIDEO_TURNAROUND_V2_LABEL,
  shots: '三镜',
  duration: COMPOSITE_SHOT_DURATION,
  cuts: COMPOSITE_SHOT_CUTS,
  views: COMPOSITE_VIEWS,
  columns: 3,
  viewLabels: {
    front: '正面（上段全身 + 下段头到肩）',
    side: '正侧面（上段全身 + 下段头到肩）',
    back: '背面（上段全身 + 下段头到肩）',
  },
  viewHints: [
    '- front＝同一帧内上段全身正面（脸、肩、骨盆正对镜头，头顶到鞋底完整），下段头到肩正面近景（正脸清晰、双眼自然睁开）；上下朝向一致',
    '- side＝上段全身正侧面（面朝画面右侧，鼻尖、下巴和后脑成清晰侧影），下段头到肩正侧面同朝向，头不回看镜头',
    '- back＝上段全身背面，下段后脑与双肩背面，完全背对镜头、不出现正面五官；下段看不到眼睛属正常，不因看不到眼睛标 other',
    '- other＝转场、只有全身或只有头、上下方向不一致、拼版不全或看不清',
  ],
  qualityHints: [
    '- best＝这一帧在同朝向的几帧里最适合作参考图：上段全身与下段头肩都清晰锐利、正脸（背面则是后脑）完整、上下段没有错位',
    '- good＝合格但不是最好：能用，但有轻微运动模糊或说话中的表情',
    '- bad＝明显更差：糊、遮挡、上下段不一致、拼版缺失',
  ],
  selectionSystem: '你是人物参考图选帧员。逐张判断候选帧属于哪个视角，**不要输出帧号**。每个候选帧都是同一角色的上下两段拼版：上段全身、下段头到肩近景，两段朝向一致。只按人物朝向判定 front（正对镜头）、side（正侧面朝画面右侧）、back（完全背对镜头），不要因为一帧里同时有全身和近景就标 other。正面镜头要求下段正脸清晰、双眼自然睁开，允许自然张嘴、微笑和露齿。背面镜头看不到眼睛属正常。只有转场、拼版缺失（只有全身或只有头）、上下朝向不一致或画面裁切不全才标 other。宁可标 other 或如实报告缺视角。identity_consistent 只比较候选帧彼此：外形与服装在帧与帧之间是否一致；不要拿文字描述逐条比对，描述里的颜色、款式与视频里的实际穿着有出入不算身份不一致。还要为每一帧给出作为参考图的可用性（best/good/bad）：同一朝向的候选里只有一帧标 best，其余标 good 或 bad；只按清晰度与完整度排序，不改变朝向判定。只输出 JSON。',
  aliases: COMPOSITE_ALIASES,
  headReference: 'bottom_third',
  // 用户给的例图：三列、上段全身、下段头到肩，只约束版式比例，不取里面的人物。
  layoutReference: '/media/refs/turnaround-layout-example.png',
  costumePlan: true,
  buildPrompt: characterTurnaroundV2Prompt,
};

/** 视频三视图的两套版式。未知或图片引擎返回 null。 */
export function videoTurnaroundPlan(value: unknown): VideoTurnaroundPlan | null {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return [FOUR_SHOT_PLAN, COMPOSITE_SHOT_PLAN].find(plan => plan.engine === id) || null;
}

function fourShotPlanForDuration(durationSeconds: number): VideoTurnaroundPlan {
  return durationSeconds > FOUR_SHOT_DURATION + 1
    ? { ...FOUR_SHOT_PLAN, ...LEGACY_FOUR_SHOT_TIMING }
    : FOUR_SHOT_PLAN;
}

/** 按各视角时间窗分散采样，近景允许自然说话或微笑；视角与睁眼状态以画面为准。 */
export function planViewSamplePoints(
  plan: VideoTurnaroundPlan,
  durationSeconds: number,
  perView = FOUR_VIEW_SAMPLES_PER_VIEW,
): { view: TurnaroundView; seconds: number }[] {
  // 8 秒样片的候选集中在各镜头中间的半秒。
  const fractions = plan.engine === VIDEO_TURNAROUND_ENGINE && plan.duration === FOUR_SHOT_DURATION && perView === FOUR_VIEW_SAMPLES_PER_VIEW
    ? [0.375, 0.5, 0.625]
    : SAMPLE_FRACTIONS[perView] || SAMPLE_FRACTIONS[FOUR_VIEW_SAMPLES_PER_VIEW];
  const ends = [...plan.cuts.slice(1), plan.duration];
  const points: { view: TurnaroundView; seconds: number }[] = [];
  plan.views.forEach((view, index) => {
    const start = plan.cuts[index];
    const end = Math.min(ends[index], durationSeconds);
    if (end <= start) return;
    for (const fraction of fractions) points.push({ view, seconds: round3(start + (end - start) * fraction) });
  });
  return points;
}

export function planFourViewSamplePoints(
  durationSeconds: number,
  perView = FOUR_VIEW_SAMPLES_PER_VIEW,
): { view: FourView; seconds: number }[] {
  return planViewSamplePoints(fourShotPlanForDuration(durationSeconds), durationSeconds, perView) as { view: FourView; seconds: number }[];
}

/**
 * 上游「无字幕」专用工作流的触发符，必须放在正向提示词第一行。
 * 出处：资源仓《无字幕-API-提示词模版》方案A——9:16 竖屏 + 真人对白会命中 H3
 * "人声→画面字幕"的训练先验，`<d>[Chinese]…</d>` 就是触发器；该 token 用来消除
 * 上游自动追加、提示词里删不掉的那段前置内容。只在带该插件/LoRA 的工作流里生效，
 * 换别家 H3 工作流没有这个效果。#566 / #570 的问候被渲染成字幕就出在这里。
 */
const SUBTITLE_SUPPRESS_TOKEN = '@@@@@';

/**
 * 第二版（三镜拼版）的服装锁定。`primary` 是第 1 格（左上角第一张，主视角）里那套衣服的文字描述，
 * `others` 是其它格子里明显不同的整套服装名称；两者都由 Chat 看参考图得出。
 *
 * 参考图常常是同一角色的多张照片拼图（多图建档的 2×2 / 3×3 网格），格与格之间可能换了衣服。
 * 不把「只穿第 1 格」写成最高优先级，视频模型会拿近景格的上装、全身格的下装，拼出一套不存在的衣服；
 * #987 就是这么被判「服装不连续」的。第一版已不再使用这份文字清单。
 */
export interface TurnaroundCostume {
  primary?: string;
  others?: string[];
}

function validateDialogue(language: string, dialogue: string) {
  if (!/^[A-Za-z][A-Za-z -]{0,40}$/.test(language) || !dialogue.trim() || dialogue.length > 120 || /[<>]/.test(dialogue)) {
    throw new AppError({ code: 'CHARACTER_VIDEO_DIALOGUE_INVALID', message: 'Chat 返回的语言或简短台词无效，请重试提交', status: 502 });
  }
}

function pictureTags(count: number) {
  const total = Math.max(1, Math.floor(count));
  return Array.from({ length: total }, (_, index) => `<Picture ${index + 1}>`).join('、');
}

function costumeLockText(costume: TurnaroundCostume, shots: string, referenceCount = 1) {
  const primary = typeof costume.primary === 'string' ? costume.primary.trim().slice(0, 500) : '';
  const others = (Array.isArray(costume.others) ? costume.others : [])
    .map((item) => (typeof item === 'string' ? item.trim().slice(0, 120) : ''))
    .filter(Boolean)
    .slice(0, 4);
  const multi = referenceCount > 1;
  const primarySource = multi
    ? '<Picture 1>（主视角；若 <Picture 1> 本身是拼图则取第 1 格）'
    : '参考图第 1 格（左上角第一张，即主视角；参考图只有一张时就是整张图）';
  const otherSource = multi ? '其余参考图（<Picture 2> 等）或其它格子' : '参考图其它格子';
  return `服装锁定（最高优先级）：${shots}的整套服装、鞋、腰带与配饰只取${primarySource}的穿着${primary ? `：${primary}` : '，具体以画面为准'}。${others.length ? `${otherSource}里明显不同的整套服装（${others.join('；')}）以及描述里按图片列出的这些服装都只是素材说明，不是换装指令，${shots}里禁止出现；但主视角这套里的每一层（包括与其它图相似的白色衬衫等）照常保留，不因名称相近被删掉。` : `${otherSource}只用于确认同一角色的面部、发型与体型，不得把其它图或其它格子的衬衫、外套、制服、鞋或配饰带进成片。`}${shots}之间不得换装、混搭、改色或增减配饰；主视角看不到下装或鞋时，按这套上装的同色系与同材质自然延伸（长裤、裙装或套装下装均可，鞋同色系），但必须属于这套衣服，不得改穿其它图或其它格子的下装或鞋。`;
}

/** 三视图统一的中性灰无缝背景：参考图是灰色摄影棚，不是纯白底。 */
const STUDIO_BACKDROP = '中性灰无缝摄影棚（中灰背景纸，地面与背景同色、无接缝）';

/**
 * 外观锁定：灰棚只换背景与光线条件，人的外观仍按参考图第 1 格。
 *
 * #1019 的走样不是随机变脸：人物描述里的通用脸型词（椭圆脸、厚唇、上扬眉）被当成身份权威，
 * 描述还把肩头四角星线稿写成“蝴蝶或蛾形”，H3 就按文字重画了一个同类型美女、两只蝴蝶。
 * 服装锁定管的是穿什么，这里管的是“这张脸是谁”，优先级更高。
 */
function appearanceLockText(shots: string, hasCustomNotes: boolean, referenceCount = 1) {
  const tags = pictureTags(referenceCount);
  const primary = referenceCount > 1 ? '<Picture 1>（主视角）' : '<Picture 1> 第 1 格（左上角第一张，即主视角）';
  return `外观锁定（优先级高于服装锁定）：${shots}是同一个角色、同一种头部与身体结构。头部与面部结构全部按 ${primary} 原样还原${referenceCount > 1 ? `（${tags} 为同一角色的多张参考图，共同确认五官、发型与体型）` : ''}，只换背景、镜头与取景：有脸时，脸型与下颌、眉形与眉峰、眼型与眼皮厚度、眼线与眼影的画法与上扬角度、鼻梁高度与鼻头宽度、唇形与唇厚、五官间距、发际线与碎发、肤色深浅与冷暖、性别与年龄感、全身每一处纹身的位置与图形都照图还原；面部被金属、机械、面具或义体覆盖、或者整张脸缺失时，覆盖层或缺口的形状、开口、栅格、刻纹、材质、接缝与反光都照图还原，不得补出一张人脸、眼睛、嘴唇、皮肤或妆容，也不得把非人的头部结构画成“戴着面具的人”。脸上的血迹、血痕、伤口、淤青、脏污、汗水、泪痕与涂抹痕迹都按主视角原样保留，不得擦掉、淡化、清理或换成干净妆面。禁止美颜式的重画：不得放大眼睛、抬高或加粗眉毛、缩窄鼻子、加深唇釉、收尖下颌、拉长中庭、把皮肤调白调亮或换一种妆容，也不得把血迹与伤口修掉、把脏污与汗水擦干净。${hasCustomNotes ? `用户补写的说明只用来补参考图拍不到的部位；说明里的脸型、五官、妆容和纹身写法与 ${tags} 冲突时，一律以参考图为准。` : ''}同一角色的头部结构在各镜头、各视角之间不得变形，也不得因为表情变化换成另一个人。`;
}

/**
 * 三视图不再注入分析模型写的 `description`。
 *
 * 那段文字是 Chat 看图写的：脸只写成“椭圆脸、厚唇、上扬眉、深色眼影”这类通用配方，
 * 还把 #1019 参考图肩头的四角星写成“蝴蝶或蛾形”。H3 对文字权重大，于是照着文字重画了
 * 一个同类型美女、两只蝴蝶——不是随机变脸，是提示词让它按文字重建人。
 * 现在外观一律从 <Picture 1> 读；只有用户自己补写的描述才进提示词，用来补参考图拍不到的部位。
 */
function subjectText(customNotes: string, referenceCount = 1) {
  const text = customNotes.trim().replace(/[。；;，,]+$/u, '').slice(0, 800);
  const tags = pictureTags(referenceCount);
  return text
    ? `用户补写的说明（参考图拍不到的部位以此为准，外观仍以 ${tags} 为准）：${text}`
    : `不提供文字版人物描述：长相、妆容、肤色、发型与纹身一律从 ${tags} 读，不要按文字重建；参考图看不到的部位按同一套服装与身形自然补全，补出来的部位不得改变脸、发型、肤色与纹身`;
}

/** 灰棚是唯一例外：除背景外的肤色、冷暖、对比与颗粒仍跟随参考图。 */
const REFERENCE_GRADE_SENTENCE = `除背景之外，人物的肤色深浅、冷暖、对比与颗粒感仍按 <Picture 1> 第 1 格的观感，不因为换成棚拍就把人调白、调亮、磨皮或重新上妆`;

export function characterFourShotPrompt(customNotes: string, language: string, dialogue: string, hasAudio: boolean, _costume?: TurnaroundCostume, referenceCount = 1) {
  validateDialogue(language, dialogue);
  const notes = customNotes.trim().replace(/[。；;，,]+$/u, '').slice(0, 800);
  const stamp = (seconds: number) => `00:${String(seconds).padStart(2, '0')}.000`;
  const tags = pictureTags(referenceCount);
  return `@@@@@

subject_definitions:
<Subject 1>: ${tags} 中的角色。${referenceCount > 1 ? '这几张参考图是同一角色。' : '各格是同一角色。'}脸、妆容、头发、身形和可见服装均照图保留。保留图中已可见的，只补画面外的部分。${notes ? `画面外的部位可参考用户补充（${notes}）。` : ''}

summary:
同一角色在中性灰棚，依次拍头肩近景、正面全身、侧面全身和背面全身。

retention_analysis:
<Subject 1>: fully_preserved. 四镜保持同一张脸、发型、身形、衣着。

detailed_description:
固定机位，均匀柔光。后三镜构图一致，人物从头顶到鞋底约占画面高度的 90%，头顶、双脚和脚下地面完整入画。全片无字幕。
[Shot 1] At ${stamp(FOUR_SHOT_CUTS[0])}, <Subject 1> 正对镜头，头顶和双肩完整入画。(S1) 说 <d>[${language}] ${dialogue}</d>，随后安静平视。
[Shot 2] At ${stamp(FOUR_SHOT_CUTS[1])}, <Subject 1> 正面全身，双臂自然下垂，站稳。
[Shot 3] At ${stamp(FOUR_SHOT_CUTS[2])}, <Subject 1> 朝画面右侧，正侧面全身，头和身体都朝侧面。
[Shot 4] At ${stamp(FOUR_SHOT_CUTS[3])}, <Subject 1> 背面全身，静止到结束。

overall_soundscape:
一句问候与轻微室内底噪。${hasAudio ? '问候音色参考 <Audio 1>。' : ''}

non_diegetic_music:
N/A`;
}

/**
 * 第二版：三个固定镜头（正面 / 正侧面 / 背面）。每个镜头画面自成一张参考图：
 * 上方约 55% 是全身、下方约 45% 是同一个人的头到肩近景，上下朝向一致，比例照用户给的例图。
 * 拼图后就是「上全身、下头颈」的三列设计参考图；服装锁定与四镜版共用同一段文字。
 */
export function characterTurnaroundV2Prompt(customNotes: string, language: string, dialogue: string, hasAudio: boolean, costume: TurnaroundCostume = {}, referenceCount = 1) {
  validateDialogue(language, dialogue);
  const count = Math.max(1, Math.floor(referenceCount));
  const tags = pictureTags(count);
  const layoutTag = `<Picture ${count + 1}>`;
  const costumeLock = costumeLockText(costume, '三镜', count);
  const appearanceLock = appearanceLockText('三镜', !!customNotes.trim(), count);
  const subject = subjectText(customNotes, count);
  const stamp = (seconds: number) => `00:${seconds.toFixed(3).padStart(6, '0')}`;
  return `${SUBTITLE_SUPPRESS_TOKEN}

subject_definitions:
<Subject 1>: ${tags} 中的同一位角色。视频里只有 <Subject 1> 一个人；${layoutTag} 只作版式示例，里面的人物、发型、服装、配饰和背景一律不得出现在视频里。三镜只穿${count > 1 ? '<Picture 1>（主视角）' : '参考图第 1 格（左上角第一张，即主视角）'}那一套服装，不换装、不混搭。${subject}。${appearanceLock}${costumeLock}参考图提供身份、头部与面部结构（含覆盖物或整张脸缺失）、发型、肤色或材质、体型与纹身，服装只以主视角为准；${count > 1 ? '这几张参考图是同一个角色。' : '参考图里的所有画格是同一个角色。'}保持原有身形、身体宽度、胖瘦和比例，不擅自瘦身或美化。服装自然穿着，姿态中性，不继承原图动作、排版和背景。说话人 (S1)${hasAudio ? '，音色和说话方式参考 <Audio 1>' : ''}。

summary:
[reference generation] 同一角色在${STUDIO_BACKDROP}前依次完成正面、正侧面、背面三个固定镜头；每个镜头画面内上段约 55% 是人物全身，下段约 45% 是同一个人的头到肩近景，上下朝向一致，比例照 ${layoutTag}。三镜始终穿主视角那一套服装，正面镜头下段的近景说一句简短问候后闭嘴，其余静止无对白。

retention_analysis:
<Subject 1>: fully_preserved. 三镜保持相同的脸、发型、肤色、身形和整套服装（只穿主视角那一套），不擅自变瘦、不换装、不混搭，不继承参考图的动作和背景。

detailed_description:
自然摄影，背景为${STUDIO_BACKDROP}，均匀柔光；${REFERENCE_GRADE_SENTENCE}，肤色与衣料细节自然。全片三镜禁止添加任何语言的字幕、对白转写、翻译字幕、人物姓名标签、标题、角标、Logo、水印、分割线或其他叠加文字。对白标记中的台词只供发声和口型同步，绝不作为画面文字渲染；参考图中的文字和水印不继承到视频。No subtitles, no captions, no on-screen dialogue text, no text overlays, no watermarks.

每个镜头都是同一种固定的上下拼版构图，比例照 ${layoutTag} 每一列：画面上方约 55% 高度是人物全身，头顶到完整双脚入画，人物居中，双臂自然下垂；画面下方约 45% 高度是同一个人的头到肩近景，头部高度约占下段高度的 80%，头顶留一点灰色余量、面部清晰，构图下缘落在肩线稍下方，不出现胸口和手臂；上下两段不要画成一半一半、也不要上小下大，上下朝向完全一致，两段之间是同一块灰色背景自然留白，没有边框、色块或分割线。三个镜头之间只改变人物朝向，上下两段的取景大小、位置、镜头距离、焦段和曝光保持一致，人物大小不变；禁止推近、变焦、裁掉头顶或双脚，禁止一个镜头只画全身或只画近景。参考图只拍到腰以上、或把双腿双脚裁掉时，按描述里的整套服装补出下半身与鞋袜，上段仍然要从头顶画到完整双脚——不要把参考图的裁切范围当成构图。Full-body figure above (about 55%) and a matching head-and-shoulders close-up below (about 45%), same direction, gray seamless studio background.

[Shot 1] <Subject 1> 正面镜头：上段是全身正面站立，脸、肩、骨盆正对镜头，头顶到鞋底完整，双臂自然下垂、双脚并拢；下段是同一人的头到肩正面近景，正脸清晰、双眼自然睁开、表情自然，画面下缘落在肩线稍下方。开场一秒下段双眼直视镜头，随后 (S1) 自然说 <d>[${language}] ${dialogue}</d>，台词只在音轨中说出，口型以下段近景为准，不显示原文、翻译、姓名或任何字幕；说完闭嘴并放松嘴唇。上段全身保持自然站姿，整套服装与镜头 2、3 完全一致。${hasAudio ? '声音只参考 <Audio 1> 的音色，不复述音频样本内容。' : ''}

[Shot 2] At ${stamp(COMPOSITE_SHOT_CUTS[1])}, 切为同一上下拼版的正面侧面镜头：上段全身正侧面，面向画面右侧，鼻尖、下巴和后脑形成清晰侧面轮廓，肩和骨盆都转到侧面，头不回看镜头；下段头到肩正侧面，与上段同朝向，侧脸轮廓清晰，画面下缘落在肩线稍下方。头顶、双脚完整入画，人物大小、整套服装和上下两段取景与镜头 1 相同，闭嘴静止。

[Shot 3] At ${stamp(COMPOSITE_SHOT_CUTS[2])}, 切为同一上下拼版的背面镜头：上段全身背面，完全背对镜头，不回头，不出现正面五官；下段是同一人的后脑到肩部近景，与上段同朝向，画面下缘落在肩线稍下方。头顶、后背、双膝、小腿、完整双脚及脚下地面必须同时入画，不得切成腰部或大腿处截止的背面中近景；双脚下保留灰色背景。整套服装与镜头 1 相同，双臂下垂，上下两段取景与镜头 1、2 相同，静止到结束。Rear view, full body on top and back-of-head-to-neck close-up below, head to toes, no face, no zoom-in.

overall_soundscape:
只有轻微摄影棚底噪。

non_diegetic_music:
N/A`;
}

/** Chat 逐帧回答的视角标签 → 规范视角名。'other' 表示转场/看不清，不参与选帧。 */
function normalizeLabel(raw: unknown, aliases: Record<string, TurnaroundView | 'other'>): TurnaroundView | 'other' {
  if (typeof raw !== 'string') return 'other';
  return aliases[raw.trim().toLowerCase()] || aliases[raw.trim()] || 'other';
}

/** 逐帧可用性：同一视角的候选里挑哪一帧当参考图。数值越大越适用。 */
const QUALITY_RANKS: Record<string, number> = {
  best: 3, 最好: 3, 最佳: 3, 优: 3, excellent: 3,
  good: 2, 可用: 2, 良好: 2, 合格: 2, ok: 2,
  bad: 1, 差: 1, 不可用: 1, 不合格: 1, poor: 1,
};

/**
 * 解析模型给的逐帧可用性。数量对不上或一个都认不出就当没给：
 * 视角标签才是硬契约，可用性只是排序建议，缺了不该让整条任务失败。
 */
export function parseFrameQuality(value: unknown, frameCount: number): number[] | null {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string' ? value.trim().split(/[\s,、|]+/).filter(Boolean)
    : [];
  if (raw.length !== frameCount) return null;
  const ranks = raw.map(item => {
    const text = typeof item === 'string' ? item.trim().toLowerCase() : '';
    return QUALITY_RANKS[text] ?? QUALITY_RANKS[String(item).trim()] ?? 0;
  });
  return ranks.some(rank => rank > 0) ? ranks : null;
}

/**
 * 同一视角的候选里取最好的一帧；同一档位仍取中间，保留「离切点远」的旧偏好。
 * 模型没给可用性判断时退回段内中间帧（旧行为）。
 */
function pickBestFrame(frames: { index: number }[], ranks: Map<number, number>): number {
  const middle = frames[Math.floor((frames.length - 1) / 2)];
  const judged = frames.map(frame => ({ frame, rank: ranks.get(frame.index) ?? 0 })).filter(item => item.rank > 0);
  if (!judged.length) return middle.index;
  const best = Math.max(...judged.map(item => item.rank));
  const top = judged.filter(item => item.rank === best).map(item => item.frame);
  return top[Math.floor((top.length - 1) / 2)].index;
}

/** 逐帧标签必须与候选一一对应，且包含顺序完整的全部视角；段内取质量最好的一帧。 */
export function parseViewFrameLabels(
  value: Record<string, unknown>,
  frames: { index: number; ptsSeconds: number }[],
  plan: VideoTurnaroundPlan,
): { view: TurnaroundView; index: number }[] {
  if (value.identity_consistent !== true) throw new AppError({ code: 'CHARACTER_VIDEO_IDENTITY_MISMATCH', message: `Chat 判断${plan.shots}人物不一致，视频已保留，可继续选帧或调整参考图`, status: 422 });
  const raw = value.frames ?? value.labels ?? value;
  const tokens = Array.isArray(raw)
    ? raw.map((item: unknown) => (typeof item === 'string' ? item : (item as Record<string, unknown>)?.view))
    : typeof raw === 'string'
      // 允许 "c c c f f f" 这类带空格的紧凑写法。
      ? (/^[cfsbx\s,、|_-]+$/i.test(raw)
        ? raw.replace(/[\s,、|_-]/g, '').split('')
        : raw.trim().split(/[\s,、|]+/))
      : [];
  if (tokens.length !== frames.length) {
    throw new AppError({
      code: 'CHARACTER_VIDEO_OUTPUT_INVALID',
      message: `Chat 只回答了 ${tokens.length} 帧的视角，实际候选 ${frames.length} 帧；视频已保留，可继续选帧`,
      status: 502,
    });
  }
  // 跳过转场/看不清的帧，把连续同视角的帧并成一段。
  const runs: { view: TurnaroundView; frames: { index: number }[] }[] = [];
  tokens.forEach((token, position) => {
    const view = normalizeLabel(token, plan.aliases);
    if (view === 'other') return;
    const last = runs[runs.length - 1];
    if (last && last.view === view) last.frames.push(frames[position]);
    else runs.push({ view, frames: [frames[position]] });
  });
  const actual = runs.map((run) => run.view);
  const valid = actual.length === plan.views.length && actual.every((view, index) => view === plan.views[index]);
  if (!valid) {
    const seen = actual.map((view) => plan.viewLabels[view] || view).join('→') || '空';
    const detail = typeof value.notes === 'string' ? value.notes.trim().slice(0, 400) : '';
    throw new AppError({
      code: 'CHARACTER_VIDEO_VIEWS_MISSING',
      message: `Chat 没有给出齐全且不折返的${plan.views.length}段视角（实际：${seen}）。${detail ? `Chat 判定：${detail}。` : ''}视频已保留；若原视频缺少完整视角，需重新生成视频，继续选帧不能补画缺失内容`,
      status: 422,
    });
  }
  // 段内取质量最好的一帧：位置居中不等于画面最好，#1125 就选到了正在说话的那张。
  const ranks = new Map<number, number>();
  const quality = parseFrameQuality(value.quality, frames.length);
  if (quality) frames.forEach((frame, position) => ranks.set(frame.index, quality[position]));
  return runs.map((run) => ({ view: run.view, index: pickBestFrame(run.frames, ranks) }));
}

export function parseFourViewFrameLabels(
  value: Record<string, unknown>,
  frames: { index: number; ptsSeconds: number }[],
): { view: FourView; index: number }[] {
  return parseViewFrameLabels(value, frames, FOUR_SHOT_PLAN) as { view: FourView; index: number }[];
}

type Row = { id: number; status: string; meta_json: string | null; duration?: number | null; error_message?: string | null };
type Asset = { id: number; status: string; local_path: string | null; request_id?: string | null; error_message?: string | null; phase?: string | null; remote_url?: string | null };
interface Dependencies {
  mediaRoot: string;
  run(sql: string, params?: unknown[]): Promise<unknown>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  patch(id: number, patch: { status?: 'processing' | 'completed' | 'failed'; phase?: string; progress?: number; error_message?: string | null; error_code?: string | null; error_retryable?: boolean; pending_prompt?: null; pending_mode?: null; meta?: Record<string, unknown> }): Promise<unknown>;
  patchAsset(id: number, patch: { status?: 'pending' | 'ready' | 'failed'; phase?: string | null; progress?: number | null; error_message?: string | null }): Promise<unknown>;
  sync(id: number, assetId: number, requestId: string): Promise<unknown>;
  /** 只读地问一次上游任务状态；不发新任务、不落盘，也不改数据库。 */
  /** 只读回源：`code` 是归一化后的失败原因（例如 `AUTODL_TASK_CANCELLED`），要原样落库。 */
  probe(id: number, assetId: number, requestId: string): Promise<{ state: string; message?: string; code?: string }>;
  chat: TurnaroundChat;
  profile(id: string): Promise<CharacterProfile>;
  save(input: Partial<CharacterProfile>, id: string, expectedUpdatedAt: string): Promise<CharacterProfile>;
}

/** Only observes already-submitted jobs: recovery never submits another paid video. */
export function createCharacterVideoTurnaround(deps: Dependencies) {
  const active = new Set<number>();
  const state = (id: number, stage: string, extra: Record<string, unknown> = {}) => deps.patch(id, {
    status: stage === 'completed' ? 'completed' : stage === 'failed' ? 'failed' : 'processing',
    phase: stage === 'completed' ? 'done' : stage === 'failed' ? 'failed' : `character-${stage}`,
    progress: ({ extracting: 95, selecting: 96, composing: 97, audio: 98, saving: 99, completed: 100 } as Record<string, number>)[stage] || 0,
    error_message: null, error_code: null, error_retryable: false,
    ...(stage === 'completed' ? { pending_prompt: null, pending_mode: null } : {}),
    meta: { character_video_stage: stage, character_video_stage_started_at: new Date().toISOString(), character_video_error: null, ...extra },
  });
  const asset = async (id: number, file: string, kind: 'image' | 'audio', role: string, sourceId: number, duration?: number) => {
    const relative = path.relative(deps.mediaRoot, file).split(path.sep).join('/');
    const existing = await deps.get<{ id: number }>('SELECT id FROM media_assets WHERE generation_id=? AND local_path=?', [id, relative]);
    if (existing) return existing.id;
    const next = await deps.get<{ n: number }>('SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM media_assets WHERE generation_id=?', [id]);
    const mime = kind === 'audio' ? 'audio/mp4' : file.endsWith('.png') ? 'image/png' : 'image/jpeg';
    await deps.run("INSERT INTO media_assets(generation_id,kind,prompt,mode,local_path,result_url,mime_type,duration_sec,sort_order,status,progress,phase,input_json) VALUES(?,?,?,'generate',?,?,?,?,?,'ready',100,'done',?)", [id, kind, role, relative, `/media/${relative}`, mime, duration ?? null, next!.n, JSON.stringify({ role, source_video_asset_id: sourceId, method: 'local_ffmpeg' })]);
    return (await deps.get<{ id: number }>('SELECT id FROM media_assets WHERE generation_id=? AND local_path=?', [id, relative]))!.id;
  };
  const process = async (id: number, options: { reselect?: boolean } = {}) => {
    if (active.has(id)) return;
    active.add(id);
    let currentStage = 'waiting';
    const setStage = async (stage: string, extra: Record<string, unknown> = {}) => {
      currentStage = stage;
      await state(id, stage, extra);
    };
    try {
      let row = await deps.get<Row>('SELECT id,status,meta_json,error_message,duration FROM generations WHERE id=?', [id]);
      let meta = JSON.parse(row?.meta_json || '{}') as Record<string, any>;
      // 两版视频三视图（四镜 / 第二版三镜拼版）共用同一条后处理链，版式由引擎 id 决定。
      const plan = videoTurnaroundPlan(meta.character_turnaround_engine);
      if (!plan) return;
      // 已完成的任务默认不再进入；只有用户明确点了「重新选帧拼图」才复跑后处理。
      if (meta.character_video_stage === 'completed' && !options.reselect) return;
      const snapshot = meta.character_video_profile_snapshot as CharacterProfile;
      if (!snapshot?.id || snapshot.id !== meta.character_profile_id) throw new Error('人物快照与任务不一致');
      let video: Asset | undefined;
      const deadline = Date.now() + 45 * 60 * 1000;
      while (Date.now() < deadline) {
        video = await deps.get<Asset>("SELECT id,status,local_path,request_id,error_message,phase,remote_url FROM media_assets WHERE generation_id=? AND kind='video' ORDER BY id LIMIT 1", [id]);
        if (video?.status === 'ready' && video.local_path) break;
        if ((video?.status === 'failed' && !video.remote_url) || row?.status === 'failed') {
          currentStage = video?.phase === 'downloading' || video?.remote_url ? 'downloading' : 'generating';
          throw new AppError({ code: 'CHARACTER_VIDEO_GENERATION_FAILED', message: video?.error_message || row?.error_message || `${plan.shots}视频生成失败，原人物资料和参考图已保留`, status: 502 });
        }
        // Submission is asynchronous: do not poll before the upstream request ID exists.
        // Share the asset-scoped lock with the normal video worker to avoid duplicate downloads.
        const videoStage = video?.phase === 'downloading' || video?.remote_url ? 'downloading' : 'generating';
        if (currentStage !== videoStage) await setStage(videoStage);
        if (video?.request_id) await deps.sync(id, video.id, video.request_id);
        video = await deps.get<Asset>("SELECT id,status,local_path FROM media_assets WHERE generation_id=? AND kind='video' ORDER BY id LIMIT 1", [id]);
        if (video?.status === 'ready' && video.local_path) break;
        await new Promise(resolve => setTimeout(resolve, 10_000));
        row = await deps.get<Row>('SELECT id,status,meta_json,error_message,duration FROM generations WHERE id=?', [id]);
      }
      if (!video?.local_path || video.status !== 'ready') throw new AppError({ code: 'CHARACTER_VIDEO_STILL_PENDING', message: `${plan.shots}视频仍在上游处理，可继续查询原任务，不必重新生成`, status: 504 });
      const directory = path.join(deps.mediaRoot, 'character-turnaround', String(id));
      await fs.mkdir(directory, { recursive: true });
      await setStage('extracting');
      // 以目标时间窗规划候选，Chat 按实际画面逐帧标记视角。
      const sourceFile = path.join(deps.mediaRoot, video.local_path);
      const probe = await probeVideo(sourceFile);
      const samplingPlan = plan.engine === VIDEO_TURNAROUND_ENGINE
        ? fourShotPlanForDuration(row?.duration ?? probe.durationSeconds)
        : plan;
      const points = planViewSamplePoints(samplingPlan, probe.durationSeconds);
      // 采样点数由版式决定（四镜 12、第二版 9），必须把上限对齐，否则 observeVideo 会补均匀点凑默认 12 帧。
      const observation = await observeVideo({ file: sourceFile, mediaRoot: deps.mediaRoot, runId: id, frameLimit: points.length, sampleAt: points.map(point => point.seconds), subdir: 'character-turnaround' });
      const user: ChatPart[] = [{ type: 'text', text: `以下是同一段新生成的${plan.shots}视频。目标人物：${snapshot.description}。
下面 ${observation.frames.length} 张图是同一段视频按时间先后抽出的候选帧。**逐张判断画面内容，不要数序号、不要按时间猜**，为每一帧回答一个视角：
${plan.viewHints.join('\n')}
按图片出现的先后顺序，在 labels 数组中为每张图片返回一个标签，共 ${observation.frames.length} 项；每项只能是 ${plan.views.join('、')}、other。不要返回帧号，不要合并相邻图片。视频预期是 ${plan.views.join('→')}；缺失、错序或折返时如实标记，并在 notes 中说明，不能为了符合预期修改标签。
${plan.views.length} 个视角必须是同一个人，外形与服装一致。
identity_consistent 只判断这批候选帧彼此是不是同一个人、同一套服装；不要拿文字描述逐条比对——描述里的衣服颜色、款式等细节可能与视频里的实际穿着有出入，这不算身份不一致。只有帧与帧之间明显换了人才判 false。
再按同样的顺序给出 quality 数组，共 ${observation.frames.length} 项，每项只能是 best、good、bad：
${plan.qualityHints.join('\n')}
quality 只用来决定同一视角里选哪一帧，不改变视角判定：张嘴或说话、轻微表情动作仍是合格候选，只是在同一视角里排在后面。
只返回 JSON 对象，包含 identity_consistent（布尔值）、labels（上述标签数组）、quality（上述质量数组）、notes（判断依据）。` }];
      for (const frame of observation.frames) {
        await asset(id, path.join(deps.mediaRoot, frame.relativePath), 'image', `candidate_frame_${frame.index}`, video.id);
        user.push({ type: 'text', text: `帧 ${frame.index}，${frame.ptsSeconds} 秒` }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${(await fs.readFile(path.join(deps.mediaRoot, frame.relativePath))).toString('base64')}` } });
      }
      await setStage('selecting', { character_video_candidate_count: observation.frames.length, character_video_has_audio: observation.probe.hasAudio });
      // 全黑画面在调用 Chat 前就能确认不可用：选帧只会再花一次分析费用，结果仍然不可能拼出三视图。
      if (await allFramesBlack(observation.frames.map(frame => path.join(deps.mediaRoot, frame.relativePath)))) {
        await deps.patch(id, { meta: { character_video_black: true } });
        throw new AppError({ code: 'CHARACTER_VIDEO_BLACK', message: `候选帧全部为纯黑画面，视频无法用于${plan.shots}三视图；请重新生成视频。旧任务和原视频已保留`, status: 422 });
      }
      const answer = await deps.chat(plan.selectionSystem, user, CHAT_MAX_TOKENS);
      await deps.patch(id, { meta: { character_video_selection_answer: answer, character_video_observation: observation } });
      const selection = parseViewFrameLabels(answer, observation.frames.map(frame => ({ index: frame.index, ptsSeconds: frame.ptsSeconds })), plan);
      await setStage('composing', { character_video_selection: selection.map(item => ({ ...item, seconds: observation.frames[item.index - 1].ptsSeconds })) });
      const files: string[] = [];
      for (const selected of selection) {
        const frame = observation.frames[selected.index - 1];
        const file = path.join(directory, `${selected.view}.png`);
        await exec(ffmpeg(), ['-nostdin', '-hide_banner', '-loglevel', 'error', '-ss', String(frame.ptsSeconds), '-i', path.join(deps.mediaRoot, video.local_path), '-frames:v', '1', '-update', '1', '-y', file], { windowsHide: true, timeout: 120_000 });
        await asset(id, file, 'image', `${selected.view}_frame`, video.id);
        files.push(file);
      }
      const sheet = path.join(directory, 'sheet.png');
      // 四镜一行四列；第二版三列，每个镜头本身已经自带「上全身、下头颈」两段。
      // 版式由提示词与参考图约束，这里只按原样拼，不做放大缩小。
      const dimensions = await composeContactSheet({ files, outputFile: sheet, columns: plan.columns });
      const sheetId = await asset(id, sheet, 'image', 'four_view_sheet', video.id);
      // 第二版的身份参考只取正面镜头下段（头到肩），不能拿整帧拼版当参考图。
      let headFile = files[0];
      if (plan.headReference === 'bottom_third') {
        headFile = path.join(directory, 'head.png');
        // 分界由实测灰缝定位；找不到就退回底部 45%。只裁不缩放。
        const spread = await rowSpread(files[0], probe.height, { ffmpeg: ffmpeg(), workdir: directory });
        const bandTop = headBandTop(probe.height, findSeam(spread));
        const bandHeight = Math.max(2, probe.height - bandTop);
        await exec(ffmpeg(), ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', files[0], '-vf', `crop=${probe.width}:${bandHeight}:0:${bandTop}`, '-frames:v', '1', '-update', '1', '-y', headFile], { windowsHide: true, timeout: 120_000 });
        await asset(id, headFile, 'image', 'head_frame', video.id);
      }
      await setStage('audio');
      let audioData: string | undefined;
      const audioIds: number[] = [];
      if (observation.probe.hasAudio) {
        const dialogueDuration = plan.engine === VIDEO_TURNAROUND_ENGINE ? samplingPlan.cuts[1] : 4;
        for (const [name, seconds] of [['audio-full.mp4', observation.probe.durationSeconds], ['audio-dialogue.mp4', Math.min(dialogueDuration, observation.probe.durationSeconds)]] as const) {
          const file = path.join(directory, name);
          await exec(ffmpeg(), ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', path.join(deps.mediaRoot, video.local_path), '-t', String(seconds), '-map', '0:a:0', '-vn', '-c:a', observation.probe.audioCodec === 'aac' ? 'copy' : 'aac', '-movflags', '+faststart', '-y', file], { windowsHide: true, timeout: 120_000 });
          audioIds.push(await asset(id, file, 'audio', name === 'audio-full.mp4' ? 'full_audio' : 'dialogue_audio', video.id, seconds));
          if (name === 'audio-dialogue.mp4') audioData = `data:audio/mp4;base64,${(await fs.readFile(file)).toString('base64')}`;
        }
      }
      await setStage('saving');
      // 同一人物可以有多条视频三视图任务并存，回填只认「任务号最大」的那条：
      // 后建的运行代表用户最新一次意图，先跑完的旧任务不抢人物资料。
      const engineSlots = VIDEO_TURNAROUND_ENGINES.map(() => '?').join(',');
      const newer = await deps.get<{ id: number }>(`SELECT id FROM generations WHERE json_valid(meta_json) AND json_extract(meta_json,'$.character_profile_id')=? AND json_extract(meta_json,'$.character_turnaround_engine') IN (${engineSlots}) AND id>? ORDER BY id DESC LIMIT 1`, [snapshot.id, ...VIDEO_TURNAROUND_ENGINES, id]);
      // 有兄弟任务说明这条人物资料可能被另一次运行改过；只有这种改动允许覆盖，
      // 用户手工改过的资料仍然拒绝（见下面 CHARACTER_CHANGED 分支）。
      const sibling = await deps.get<{ id: number }>(`SELECT id FROM generations WHERE json_valid(meta_json) AND json_extract(meta_json,'$.character_profile_id')=? AND json_extract(meta_json,'$.character_turnaround_engine') IN (${engineSlots}) AND id<>? ORDER BY id DESC LIMIT 1`, [snapshot.id, ...VIDEO_TURNAROUND_ENGINES, id]);
      let attach: 'applied' | 'superseded' | 'edited' = 'applied';
      let supersededBy = 0;
      // 「重新选帧」是用户明确指认这一条，优先级高于任务号：否则旧任务永远无法采用。
      if (newer && !options.reselect) {
        attach = 'superseded';
        supersededBy = newer.id;
      } else {
        const current = await deps.profile(snapshot.id);
        // 回填基线：资料没动过就用提交时的版本；动过但确实有兄弟任务在跑，说明是本引擎自己
        // 另一次运行写的，允许用当前版本覆盖（最后跑完的那条生效）；否则视为用户手改，不覆盖。
        const targets = current.archived
          ? []
          : current.updatedAt === snapshot.updatedAt ? [snapshot.updatedAt] : sibling ? [current.updatedAt] : [];
        if (!targets.length) attach = 'edited';
        else {
          const profileImage = async (file: string) => {
            const bytes = await fs.readFile(file);
            return bytes.length > CHARACTER_IMAGE_MAX_BYTES ? (await shrinkImageForProfile(file)).dataUri : `data:image/png;base64,${bytes.toString('base64')}`;
          };
          const payload = { imageUrls: [await profileImage(sheet)], turnaroundImageUrl: await profileImage(headFile), ...(audioData ? { audioUrl: audioData } : {}) };
          for (const updatedAt of targets) {
            try {
              await deps.save(payload, snapshot.id, updatedAt);
              attach = 'applied';
              break;
            } catch (error) {
              if (!(error instanceof AppError && error.code === 'CHARACTER_CHANGED')) throw error;
              attach = 'edited';
            }
          }
        }
      }
      const attachMessage = attach === 'applied'
        ? observation.probe.hasAudio ? `${plan.shots}拼图、近景和声音已保存` : '拼图已保存；视频没有音轨，保留原声音'
        : attach === 'superseded'
          ? `已有一条更新的视频三视图任务 #${supersededBy}，本条结果已保留；需要它生效可在任务进度里重新选帧`
          : '人物资料在处理期间已修改，结果已保留但未覆盖，请检查生成记录';
      await setStage('completed', { character_attach_ok: attach === 'applied' ? 1 : 0, character_attach_message: attachMessage, character_video_sheet_asset_id: sheetId, character_video_sheet_size: [dimensions.width, dimensions.height], character_video_audio_asset_ids: audioIds, character_video_notes: typeof answer.notes === 'string' ? answer.notes : '' });
    } catch (error) {
      const failure = normalizeError(error, { code: 'CHARACTER_VIDEO_PROCESSING_FAILED', message: '视频三视图后处理失败，已有视频和人物资料已保留，可继续选帧拼图', status: 500 });
      await deps.patch(id, { status: 'failed', phase: 'failed', error_message: failure.message, error_code: failure.code, error_retryable: true, meta: { character_video_stage: 'failed', character_video_failed_stage: currentStage, character_video_error: failure.message, character_video_last_error: failure.message, character_video_last_error_at: new Date().toISOString() } });
    } finally { active.delete(id); }
  };
  return {
    process,
    isActive: (id: number) => active.has(id),
    async resume() {
      const engineSlots = VIDEO_TURNAROUND_ENGINES.map(() => '?').join(',');
      const rows = await deps.all<{ id: number }>(`SELECT id FROM generations WHERE json_valid(meta_json) AND json_extract(meta_json,'$.character_turnaround_engine') IN (${engineSlots}) AND json_extract(meta_json,'$.character_video_stage') NOT IN ('completed','failed')`, [...VIDEO_TURNAROUND_ENGINES]);
      for (const row of rows) void process(row.id);
    },
    async retry(id: number, profileId: string) {
      const row = await deps.get<Row>('SELECT id,status,meta_json,error_message,duration FROM generations WHERE id=?', [id]);
      const meta = JSON.parse(row?.meta_json || '{}');
      if (meta.character_profile_id !== profileId || !videoTurnaroundPlan(meta.character_turnaround_engine)) throw new AppError({ code: 'CHARACTER_VIDEO_TASK_MISMATCH', message: '该任务不属于这个人物的视频三视图', status: 404 });
      if (meta.character_video_stage !== 'completed' && !active.has(id)) {
        await state(id, 'waiting');
        void process(id);
      }
    },
    /**
     * 复查上游任务：断网也会让本地的轮询把视频标成 failed，但上游那条任务通常还在跑。
     * 这里只拿着已保存的任务号问一次状态，绝不提交新的付费生成：
     * - 上游仍在跑/已完成 → 把本地失败标记退回 pending，重新挂上 process() 继续等或下载；
     * - 上游确认失败 → 保留失败，换成上游给的失败原因；
     * - 仍然连不上 → 什么都不改，任务号留给用户下次再试。
     */
    async recheck(id: number, profileId: string) {
      const row = await deps.get<Row>('SELECT id,status,meta_json,error_message,duration FROM generations WHERE id=?', [id]);
      if (!row) throw new AppError({ code: 'CHARACTER_VIDEO_TASK_NOT_FOUND', message: '没有这条视频三视图任务', status: 404 });
      const meta = JSON.parse(row.meta_json || '{}');
      if (meta.character_profile_id !== profileId || !videoTurnaroundPlan(meta.character_turnaround_engine)) throw new AppError({ code: 'CHARACTER_VIDEO_TASK_MISMATCH', message: '该任务不属于这个人物的视频三视图', status: 404 });
      if (active.has(id)) throw new AppError({ code: 'CHARACTER_VIDEO_RECHECK_BUSY', message: '这条任务正在后台处理，进度会自动更新', status: 409 });
      if (row.status === 'completed' || meta.character_video_stage === 'completed') throw new AppError({ code: 'CHARACTER_VIDEO_ALREADY_DONE', message: '这条任务已经完成，无需复查', status: 409 });
      const video = await deps.get<Asset>("SELECT id,status,local_path,request_id,error_message,phase,remote_url FROM media_assets WHERE generation_id=? AND kind='video' ORDER BY id LIMIT 1", [id]);
      if (!video) throw new AppError({ code: 'CHARACTER_VIDEO_ASSET_MISSING', message: '这条任务还没有视频记录，只能重新生成', status: 409 });
      // 视频已经落盘、失败在后处理：没必要再问上游，直接续跑。
      if (video.status === 'ready' && video.local_path) {
        await state(id, 'waiting');
        void process(id);
        return { state: 'downloaded' as const, message: `#${id} 的视频已下载，已跳过复查直接继续选帧拼图。` };
      }
      if (!video.request_id) throw new AppError({ code: 'CHARACTER_VIDEO_REQUEST_ID_MISSING', message: '这条任务没有保存上游任务号，无法复查；只能重新生成视频', status: 409 });
      let probed: { state: string; message?: string; code?: string };
      try {
        probed = await deps.probe(id, video.id, video.request_id);
      } catch (error) {
        const failure = normalizeError(error, { code: 'CHARACTER_VIDEO_RECHECK_FAILED', message: '复查上游任务失败', status: 502, retryable: true });
        throw new AppError({
          code: failure.code,
          message: `${failure.message}（任务号 ${video.request_id} 已保留，网络恢复后再点一次复查即可）`,
          status: failure.status,
          retryable: true,
        });
      }
      if (probed.state === 'failed') {
        const message = normalizeError(new Error(probed.message || ''), { code: 'CHARACTER_VIDEO_GENERATION_FAILED', message: '上游确认这条视频任务失败' }).message;
        await deps.patchAsset(video.id, { status: 'failed', phase: 'failed', error_message: message });
        await deps.patch(id, {
          status: 'failed', phase: 'failed', error_message: message, error_code: probed.code || 'VIDEO_GENERATION_FAILED', error_retryable: false,
          meta: { character_video_stage: 'failed', character_video_failed_stage: 'generating', character_video_error: message, character_video_last_error: message, character_video_last_error_at: new Date().toISOString() },
        });
        return { state: 'confirmed-failed' as const, message: `上游确认这条视频任务已失败：${message}。任务号已核对，只能重新生成。` };
      }
      // 上游仍在跑或已完成：退回 pending，让 process() 走它本来那条同步/下载/选帧的路径。
      await deps.patchAsset(video.id, { status: 'pending', phase: 'generating', progress: 0, error_message: null });
      await deps.patch(id, {
        status: 'processing', phase: 'character-generating', error_message: null, error_code: null, error_retryable: false,
        meta: { character_video_stage: 'generating', character_video_stage_started_at: new Date().toISOString(), character_video_error: null },
      });
      void process(id);
      return probed.state === 'done'
        ? { state: 'completed-upstream' as const, message: '上游显示这条视频已经生成，已接回本地任务，正在下载并继续选帧（不会重复生成或计费）。' }
        : { state: 'pending' as const, message: '上游仍在生成这条视频，已接回本地任务继续等待（不会重复生成或计费）。' };
    },
    /** 复用已下载视频重选；以当前人物版本为回填基线，仍保护后续并发编辑。 */
    async reselect(id: number, profileId: string) {
      const row = await deps.get<Row>('SELECT id,status,meta_json,error_message,duration FROM generations WHERE id=?', [id]);
      const meta = JSON.parse(row?.meta_json || '{}');
      if (meta.character_profile_id !== profileId || !videoTurnaroundPlan(meta.character_turnaround_engine)) throw new AppError({ code: 'CHARACTER_VIDEO_TASK_MISMATCH', message: '该任务不属于这个人物的视频三视图', status: 404 });
      if (active.has(id)) throw new AppError({ code: 'CHARACTER_VIDEO_RESELECT_BUSY', message: '这条任务正在处理中，请等它结束再重新选帧', status: 409 });
      const video = await deps.get<Asset>("SELECT id,status,local_path,request_id,error_message,phase,remote_url FROM media_assets WHERE generation_id=? AND kind='video' ORDER BY id LIMIT 1", [id]);
      if (video?.status !== 'ready' || !video.local_path) throw new AppError({ code: 'CHARACTER_VIDEO_STILL_PENDING', message: '视频还没落盘，无法重新选帧；请等视频完成或重新生成三视图', status: 409 });
      await deps.patch(id, { meta: { character_video_profile_snapshot: await deps.profile(profileId) } });
      await state(id, 'waiting');
      void process(id, { reselect: true });
    },
  };
}
