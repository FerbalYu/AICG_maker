/**
 * 跨视频“接帧 / 续写”方式（普通视频续写、长视频分段、MV 分段共用）：
 * 1. none          不接入上一段画面
 * 2. last_frame    上一段末帧指明为开场首帧（单帧，合法首帧参考）
 * 3. contact_sheet 上一段末秒 12 帧分镜图：进补充图片占 <Picture K>（K≥2，不当 <Picture 1>），
 *                  按 H3 规范禁止当首帧喂入，仅供人眼核对运动再把运动写成文字。
 *
 * 锁人物外观在 H3 路径上始终靠 <Subject X> + 人物参考图（<Picture N>），不使用 Seedance 的 TURN 视频做法。
 */
export type VideoContinuationMode = 'none' | 'last_frame' | 'contact_sheet';

export const VIDEO_CONTINUATION_OPTIONS: ReadonlyArray<{
  value: VideoContinuationMode;
  label: string;
  hint: string;
}> = [
  { value: 'none', label: '不接入', hint: '不附上一段画面，只按本段提示词与人物参考生成' },
  { value: 'last_frame', label: '末帧指明为首帧', hint: '上一段末帧作为本段开场首帧继续' },
  { value: 'contact_sheet', label: '末秒 12 帧分镜图', hint: '进补充图片占非首帧位，仅供人眼核对运动并写成文字' },
];

const MODES = new Set<string>(VIDEO_CONTINUATION_OPTIONS.map(option => option.value));

/** null/undefined/空串走 fallback；非空非法值抛错，绝不静默换方法。 */
export function parseVideoContinuationMode(value: unknown, fallback: VideoContinuationMode = 'last_frame'): VideoContinuationMode {
  if (value == null || value === '') return fallback;
  if (typeof value === 'string' && MODES.has(value)) return value as VideoContinuationMode;
  throw new Error(`接帧方式无效：${String(value)}（须为 none、last_frame 或 contact_sheet）`);
}

/** 长视频分段缺省沿用原来的末帧承接，保证历史 payload 行为不变。 */
export function longVideoContinuationMode(segment: { continuationMode?: VideoContinuationMode }): VideoContinuationMode {
  return segment.continuationMode || 'last_frame';
}

/** 给 H3 素材清单 anchors 的短说明（≤200 字符），仅用于单帧 last_frame 锚点。 */
export function videoContinuationAnchorNote(
  mode: VideoContinuationMode,
  options: { lang?: 'zh' | 'en' } = {},
): string {
  const lang = options.lang || 'zh';
  if (mode === 'last_frame') {
    return lang === 'en'
      ? 'Exact final frame of the previous clip, designated as the opening frame of Shot 1'
      : '上一段成片的实际末帧，指定为本段 [Shot 1] 开场首帧，开场构图与人物站位以它为准';
  }
  if (mode === 'contact_sheet') {
    return lang === 'en'
      ? 'Previous clip last-second 4x3 storyboard contact sheet; not the opening frame under H3, motion reference only, not a Subject source'
      : '上一段末秒 12 帧分镜图（4×3），按 H3 规范不当首帧，仅供人眼核对运动并转成文字；不定义 Subject';
  }
  return '';
}

/**
 * 在 H3 模型改写之后确定性追加的续写文字合同。
 *
 * - contact_sheet：合图作为补充图片占 <Picture K>（K≥2，不当 <Picture 1> 首帧），
 *   提示词内说明它按 H3 规范禁止当首帧喂入、仅供人眼核对运动、运动接续以文字为准。
 * - last_frame：单帧仍是 <Picture 1> 首帧锚点。
 */
export function videoContinuationDirective(
  mode: VideoContinuationMode,
  options: { pictureNumber?: number; stamped?: boolean; lang?: 'zh' | 'en' } = {},
): string {
  if (mode === 'none') return '';
  const lang = options.lang || 'zh';
  if (mode === 'last_frame') {
    const tag = `<Picture ${options.pictureNumber || 1}>`;
    return lang === 'en'
      ? `Continuation contract (binding): ${tag} is the exact final frame of the previous clip and is explicitly designated as the first frame of [Shot 1]. Frame 0 of this segment must match ${tag} in composition, character positions, pose, eyeline, held props, wardrobe and lighting — open on ${tag} and continue without a cut, black frame or fade, then move only forward into this segment's new events without replaying finished actions from the previous clip. Character identity and appearance belong to the defined <Subject N> entries and their character reference <Picture> images, never to ${tag} alone.`
      : `接帧硬约束：${tag} 是上一段成片的实际末帧，明确指定为本段 [Shot 1] 的首帧。本段第 0 帧的构图、人物位置、姿态、视线、持物状态、服装与光线必须与 ${tag} 一致：开场即 ${tag} 的画面并无剪切、无黑场、无淡入地继续，随后只向前推进本段尚未发生的新事件，不重演上一段已经完成的动作。人物身份与外观由各个人物参考图定义的 <Subject N> 保持，不为这张首帧锚图单独定义 <Subject>，也不允许场景或身份参考图覆盖它的首帧地位。`;
  }
  const tag = `<Picture ${options.pictureNumber || 2}>`;
  return lang === 'en'
    ? `Continuation note (binding): This segment continues the previous clip's action and end state. ${tag} is a 4x3 contact sheet of the last 1 second of the previous clip (twelve frames read left to right, top to bottom); under the H3 specification a contact sheet is forbidden as the <Picture 1> opening frame, so ${tag} is NOT the opening frame and is included only for human inspection of motion direction, speed, pose and phase. Motion continuity must be written into the prose above: continue forward from the observed final motion phase without resetting to an earlier pose or replaying the twelve cells as a sequence, and never render a grid, white lines, split-screen collage or timestamps. Character identity and appearance come only from <Subject N> defined by their character reference <Picture> images.`
    : `续写说明（硬约束）：本段承接上一段视频的动作与结束状态，从上一镜头的末态继续向前，不重演已完成的动作、不退回更早的姿势。补充说明 ${tag} 是上一段末秒 12 帧分镜接触表（4×3，从左到右、从上到下为时间顺序）；按 H3 规范，合图禁止作为 <Picture 1> 首帧或开场画面喂入，它仅用于人眼核对上一段末尾的运动方向、速度、姿态与相位，本段运动接续完全由本提示词中的文字描述承担。不得把 12 格当成分镜依次重演，不得在画面里画出网格线、白线、分格拼贴或时间码。人物身份与外观只由各人物参考图定义的 <Subject N> 保持。`;
}
