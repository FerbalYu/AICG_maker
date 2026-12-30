/**
 * The creative layer of the MV pipeline: concept, per-segment beat, and the
 * prompt that finally goes to the video model.
 *
 * These functions are pure so the contract can be tested without a model: the
 * model is allowed to write freely, but what it writes is checked here before
 * it can become a prompt.
 */
import type { MvSegmentLyricAssignment } from '../shared/mv-lyrics.js';
import type { MvSegmentCues } from '../shared/mv-cues.js';
import type { VideoContinuationMode } from '../shared/video-continuation.js';

/** The whole film's visual identity — the thing that must not drift per segment. */
export interface MvConcept {
  title: string;
  logline: string;
  /** People, places, time of day, light, colour: one paragraph the whole film obeys. */
  visual_world: string;
  /** Characters that must stay recognizable across every segment. */
  characters: { name: string; description: string }[];
  /** Short label of the film look, used as the style lead. */
  style_lead: string;
  notes: string[];
}

/** What happens inside one production segment. */
export interface MvSegmentBeat {
  segment_id: string;
  section_label: string;
  /** What is on screen. */
  visual: string;
  /** The action inside the segment. */
  action: string;
  /** Camera language: shot size, angle, movement. */
  camera: string;
  /** The lyric line this segment lands on. */
  lyric_focus: string;
  /** How this segment continues from the previous one. */
  continuity: string;
}

export const MV_CONCEPT_SYSTEM = [
  '你是音乐片导演，为一首已经存在的歌设计整支 MV 的视觉世界。',
  '输入是歌曲标题与歌词。歌词是唯一的歌曲事实：段落结构、重复的副歌、情绪转折都已经写在歌词里，不要另编故事线，也不要改动歌词。',
  '你要给出的是"这套 MV 长什么样"，不是分镜：人物是谁、在哪里、什么年代、什么光线、什么色调、镜头整体感觉。',
  '主角与副歌的画面强度要匹配歌词：副歌重复出现时，画面也必须能反复成立——同一个世界、同一个人，不要每次换一套设定。',
  '不要写具体镜号、时间码或逐镜描述，那些属于分镜阶段。',
  '只返回 JSON，不要输出 Markdown 或 JSON 之外的文字。',
  'JSON 结构：{"title":"MV 标题","logline":"一句话说明这支 MV 讲什么","visual_world":"人物、地点、年代、光线、色调、情绪的具体描述，两到四句","characters":[{"name":"人物代号","description":"外貌、气质、服装、年龄段，一句话"}],"style_lead":"一句话的影像质感（介质、颗粒、调色、布光、相机），不写人物与情节","notes":["可选的注意事项"]}',
].join('\n');

export const MV_SEGMENT_SYSTEM = [
  '你是音乐片分镜导演，为一支 MV 的某一段写这段里发生什么。',
  '这一段有确定的时长和确定的歌词。只写这一段：画面里有什么、动作是什么、摄影怎么拍。',
  '歌词是唯一事实：这一段的歌词决定了情绪与信息，不要另编事件，也不要改写歌词。',
  '这是跟随母带的 MV：只设计可见的表情、身体动作与演唱口型，不添加对白、旁白、独白或额外唱词。visual、action、camera、continuity 都是视觉说明，不写人物说出或念出的话，不使用 <d> 标签；只有 lyric_focus 逐字引用本段歌词。',
  '人物介绍不进入分镜正文：只用人物代号指代角色，不复述年龄、长相、身材、气质、服装介绍或人物原型资料。人物外观由绑定参考资料固定；即使视觉世界或上一段包含人物介绍，也不要带入 visual、action、camera、continuity。只写本段发生的动作、表情、空间与摄影。',
  '摄影语言要具体：景别、机位高度、角度、运镜、焦点。运镜必须有动机——被动作、注意力变化、空间信息或情绪压力触发；没有动机就固定机位。',
  '与上一段衔接：人物状态、服装、时间、光线必须连续；这一段怎么接上一段的结尾要写清楚。',
  '不要写镜号或时间码，只写内容。',
  '只返回 JSON，不要输出 Markdown 或 JSON 之外的文字。',
  'JSON 结构：{"segment_id":"必须与输入一致","section_label":"这一段所属的段落名","visual":"画面里有什么，两三句","action":"这一段里发生的动作与情绪推进，两三句","camera":"景别、角度、机位高度、运镜与动机，一到两句","lyric_focus":"这一段最关键的一句歌词（逐字引用）；这一段没有歌词时留空字符串","continuity":"与上一段的衔接与人物状态延续，一句"}',
].join('\n');

function fail(message: string): never {
  throw new Error(message);
}

function text(value: unknown, label: string, max = 4000): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${label}缺失或格式无效`);
  return value.trim().slice(0, max);
}

export function parseMvConcept(value: unknown): MvConcept {
  const data = value as Record<string, unknown> | null;
  if (!data || typeof data !== 'object') fail('概念输出不是 JSON 对象');
  const rawCharacters = Array.isArray(data.characters) ? data.characters : [];
  // A character row is auxiliary: a malformed one is dropped, not fatal. The
  // title, logline and visual world are what every segment depends on.
  const characters = rawCharacters
    .slice(0, 8)
    .map((entry) => {
      const record = entry as Record<string, unknown> | null;
      const name = typeof record?.name === 'string' ? record.name.trim().slice(0, 80) : '';
      const description = typeof record?.description === 'string' ? record.description.trim().slice(0, 600) : '';
      return { name, description };
    })
    .filter((entry) => entry.name.length > 0 && entry.description.length > 0);
  const notes = Array.isArray(data.notes)
    ? data.notes.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).slice(0, 10).map((entry) => entry.trim().slice(0, 400))
    : [];
  return {
    title: text(data.title, 'MV 标题', 200),
    logline: text(data.logline, '一句话概述', 600),
    visual_world: text(data.visual_world, '视觉世界', 4000),
    characters,
    style_lead: text(data.style_lead, '影像质感', 600),
    notes,
  };
}

/**
 * Read one beat.
 *
 * `lyric_focus` is optional: a segment without lyrics (an instrumental intro)
 * has no line to point at. When the model leaves it empty but the segment does
 * have lyrics, the segment's first line is used instead of failing the beat.
 */
export function parseMvSegmentBeat(
  value: unknown,
  segmentId: string,
  lyricFallback = '',
): MvSegmentBeat {
  const data = value as Record<string, unknown> | null;
  if (!data || typeof data !== 'object') fail('分镜输出不是 JSON 对象');
  const returned = typeof data.segment_id === 'string' ? data.segment_id.trim() : '';
  if (returned && returned !== segmentId) {
    fail(`分镜返回的段号是 ${returned}，与请求的 ${segmentId} 不一致`);
  }
  const focus = typeof data.lyric_focus === 'string' ? data.lyric_focus.trim().slice(0, 400) : '';
  return {
    segment_id: segmentId,
    section_label: text(data.section_label, '段落名', 80),
    visual: text(data.visual, '画面描述', 2000),
    action: text(data.action, '动作描述', 2000),
    camera: text(data.camera, '摄影描述', 1000),
    lyric_focus: focus || lyricFallback,
    continuity: text(data.continuity, '衔接说明', 1000),
  };
}

export interface MvSegmentPromptInput {
  concept: MvConcept;
  beat: MvSegmentBeat;
  assignment: MvSegmentLyricAssignment;
  durationSeconds: number;
  aspectRatio: string;
  /** The language tag used for the sung words, e.g. `English`. */
  lyricLanguage: string;
  /**
   * When the master has been transcribed, this is the second-by-second truth
   * of what is sung in this segment.
   */
  cues?: MvSegmentCues | null;
  /** When present (and continuationMode !== 'none'), the previous segment's anchor is attached. */
  previousSegmentId?: string;
  /** 末秒 12 帧分镜图在补充图片中的编号（≥2，不当 Image1 首帧）。 */
  contactSheetImageNumber?: number;
  continuationMode?: VideoContinuationMode;
  continuesSinging?: boolean;
}

export function compileMvAudioTiming(cues?: MvSegmentCues | null): string {
  return [
    'Audio performance: <Audio 1> (ref_audio_0) is the only audio reference: the exact master-song slice for this segment. The visible singer performs to its existing vocals; preserve source timing, phrasing, sustained notes and pauses. Do not restart, repeat or invent lyrics. Character references provide visual identity only.',
    'All [Shot N] timestamps and singing actions use segment-local seconds starting at 0. Only selected lead singers may lip-sync to <Audio 1>; mouth movement follows the actual vocal timing in that audio. A lead actor who is not a selected singer performs story actions without singing or lyric lip-sync. When the singer is offscreen, keep the vocals offscreen; never transfer lip-sync to the actor. A person who is both actor and singer uses one shared Subject.',
    cues ? `Segment-local vocal timing (seconds):\n${formatCueTimeline(cues).join('\n')}\nDuring instrumental windows, no singing mouth movement.` : '',
  ].filter(Boolean).join('\n');
}

export function compileMvContinuity(input: Pick<MvSegmentPromptInput, 'previousSegmentId' | 'continuesSinging' | 'cues'>): string {
  return [
    input.previousSegmentId
      ? `强制首帧承接。<Picture 1> 是上一段 ${input.previousSegmentId} 在成片保留区间的实际最后一帧。本段第 0 帧必须从该画面接续，保留人物位置、姿态、视线、表情、服装、场景、光线与机位，沿正在进行的动作继续；禁止另起开场、重摆姿势、时间跳跃、黑场、淡入或以场景参考图替换首帧。其他参考图仅约束人物身份与场景，不能覆盖这个起始状态。`
      : '',
    input.continuesSinging
      ? '跨段续唱是强制连续镜头。上一段标注“下段续唱”，或本段标注“接上段续唱”。必须接住末帧中的同一演唱者、口型、呼吸与动作相位，在母带指定时间继续尚未唱完的词句；禁止换人、切镜、重新起唱、重复上一段歌词或提前唱完下一段歌词。'
      : '',
    input.cues?.lines.some((line) => line.continues_to_next)
      ? '本段标注“下段续唱”。末帧必须保留演唱进行中的口型、呼吸、姿态与动作，不得提前收口、收动作、转场或做结束姿势；下一段将强制使用这个实际末帧继续同一句演唱。'
      : '',
  ].filter(Boolean).join('\n');
}

/** The cue sheet as the prompt sees it: one row per moment of the segment. */
function formatCueTimeline(cues: MvSegmentCues): string[] {
  const rows = cues.silence_windows.map((window) => ({ start: window.start,
    text: `${window.start.toFixed(2)}–${window.end.toFixed(2)} 器乐，无人声` }));
  for (const line of cues.lines) {
    rows.push({ start: line.start, text: `${line.start.toFixed(2)}–${line.end.toFixed(2)} ${line.continues_from_previous ? '接上段续唱' : '唱'} ${line.text}${line.continues_to_next ? '（在下一段继续，不要提前唱完）' : ''}` });
    if (line.words?.length) rows.push({ start: line.start, text: '逐词：' + line.words.map((word) =>
      `${word.start.toFixed(2)}–${word.end.toFixed(2)} ${word.text}${word.estimated ? '（估计）' : ''}`).join('；') });
  }
  return rows.sort((left, right) => left.start - right.start).map((row) => row.text);
}

/**
 * Build the prompt for one production segment.
 *
 * The sung words travel as `<d>` boxes: the H3 writer keeps the words of a
 * `<d>` block verbatim, which is what makes the lip-sync target exact. The
 * song slice itself is sent separately as reference audio.
 */
export function compileMvSegmentPrompt(input: MvSegmentPromptInput): string {
  const { concept, beat, assignment, durationSeconds, aspectRatio, lyricLanguage, cues } = input;
  const sungLines = cues
    ? cues.lines.map((line) => line.text).filter(Boolean)
    : assignment.lines.map((line) => line.text);
  const lyricLines = sungLines.map((text) => `<d>[${lyricLanguage}] ${text}</d>`);
  const cast = concept.characters.length
    ? `本片人物：${concept.characters.map((entry) => entry.name).join('；')}。`
    : '';

  const parts = [
    concept.style_lead,
    `这支 MV 的视觉世界：${concept.visual_world}`,
    cast,
    `本段时长 ${durationSeconds} 秒，画幅 ${aspectRatio}。`,
    compileMvContinuity(input),
    compileMvAudioTiming(cues),
    `段落：${beat.section_label}。`,
    `画面：${beat.visual}`,
    `动作：${beat.action}`,
    `摄影：${beat.camera}`,
    beat.continuity ? `衔接：${beat.continuity}` : '',
    beat.lyric_focus ? `关键句：${beat.lyric_focus}` : '',
    lyricLines.length
      ? `演唱歌词（逐字演唱，不得改写、不得重复、不得翻译）：\n${lyricLines.join('\n')}`
      : '这一段没有歌词，画面独立成立。',
  ];

  if (cues) {
    const timeline = formatCueTimeline(cues);
    if (timeline.length) {
      parts.push(
        `本段时间轴（秒，从本段开头算，按母带 ASR 对齐；标注“估计”的词需核对）：\n${timeline.join('\n')}`,
      );
      if (cues.first_vocal_seconds != null) {
        parts.push(
          `开口时间：第 ${cues.first_vocal_seconds.toFixed(2)} 秒才张嘴，在此之前不许出现任何唱歌口型。` +
            '每一句都要在表里对应的时间点开始，不要提前也不要拖后；唱完这一句后剩下的时间用画面叙事，不要唱词表以外的词。',
        );
      } else {
        parts.push('这一段母带是器乐，全程不要唱任何词，也不要让任何人在画面里张嘴。');
      }
    }
  }

  parts.push(
    '成片是这支歌的音乐视频，人声只演唱上面列出的母带歌词；画面、动作、摄影、衔接、关键句和时间说明都不是对白或旁白，不得朗读。不要新增对白、旁白、独白或唱词，不要出现字幕、标题、水印与文字板。',
  );
  return parts.filter((part) => part && part.trim()).join('\n');
}
