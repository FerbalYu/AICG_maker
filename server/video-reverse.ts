/**
 * 视频反推：两阶段协议（先复述理解 → 用户确认 → 才编译提示词）。
 *
 * 设计原则直接来自 MiniMax H3 反推方法的证据纪律，本文件只做「组装提示词 +
 * 解析模型输出」，不碰数据库与文件系统，因此可以独立测试：
 *
 * - 第一阶段**永不交付**可复制的生成提示词，只交付中文内容复述、叙事理解、
 *   目标保留项与最关键的 1–2 个待确认点。模型若提前输出 H3 提示词，解析层会把
 *   它剥掉并标记泄露，而不是把它当成结果交给用户。
 * - 事实状态（observed / uncertain / user_requested）与证据通道（frame / audio）
 *   分开记录。没听过的声音不能写成歌词或音色；看不到的中间态不能补成完整结局。
 * - 确认门是有牙齿的：没有用户确认（或明确跳过）就编译，直接拒绝。
 * - 第二阶段产出仍要经过确定性校验（见 index.ts 调 validateH3Prompt），
 *   模型说「已完成」不算通过。
 */
import { AppError } from './errors.js';

export type VideoReverseMode = 'AUTO' | 'T2VA' | 'I2V' | 'DUAL';
export type VideoReverseAnalysisStatus = 'COMPLETE' | 'PARTIAL' | 'BLOCKED';
export type VideoFactState = 'observed' | 'uncertain' | 'user_requested';
export type VideoEvidenceChannel = 'frame' | 'audio';

export const VIDEO_REVERSE_MODES: VideoReverseMode[] = ['AUTO', 'T2VA', 'I2V', 'DUAL'];

/** 反推输出的生成时长上限：官方单次最长 15 秒，30 秒属于编排而非单次能力。 */
export const VIDEO_REVERSE_MAX_DURATION = 15;
export const VIDEO_REVERSE_MIN_DURATION = 4;

export function isVideoReverseMode(value: unknown): value is VideoReverseMode {
  return typeof value === 'string' && (VIDEO_REVERSE_MODES as string[]).includes(value);
}

export interface VideoReverseFact {
  id: string;
  text: string;
  state: VideoFactState;
  channel: VideoEvidenceChannel;
  timeRange?: [number, number];
}

export interface VideoReverseShot {
  index: number;
  startSeconds: number;
  endSeconds: number;
  summary: string;
  /** 该边界是人眼可在帧上确认的，还是不确定的（避免伪造帧级确定性）。 */
  boundary: 'certain' | 'uncertain';
}

export interface VideoReverseUnderstanding {
  analysisStatus: VideoReverseAnalysisStatus;
  /** 独立于 analysisStatus：素材可访问也可以是在等待用户确认。 */
  interactionStatus: 'WAITING_FOR_CONFIRMATION';
  expressionType: string;
  /** 我看见了什么（中文复述）。 */
  restatement: string;
  /** 我怎样理解它（叙事因果 / 视觉表达）。 */
  narrative: string;
  /** 目标要保留什么。 */
  retentionTargets: string[];
  /** 集中问最关键的 1–2 点，不让用户填表。 */
  keyQuestions: string[];
  shots: VideoReverseShot[];
  facts: VideoReverseFact[];
  audioNote: string;
  uncertainties: string[];
  missingCapability?: string;
  /** 模型在确认前就输出了可复制提示词时置位；此时 deliverable 已被剥离。 */
  leakedDeliverable: boolean;
}

export interface VideoReverseConfirmation {
  confirmedAt: string;
  /** 用户对理解的纠正；会覆盖第一阶段相应结论。 */
  corrections?: string;
  /** 用户明确说“不用确认，直接写”时置位，并如实记录为跳过。 */
  skipped?: boolean;
}

export interface VideoReverseDeliverableShot {
  index: number;
  referenceFramePrompt: string;
  motionPrompt: string;
  constraints: string;
}

export interface VideoReverseDeliverable {
  mode: Exclude<VideoReverseMode, 'AUTO'>;
  durationSeconds: number;
  /** T2VA / DUAL 的 H3 三字段块。 */
  t2va: string | null;
  /** I2V / DUAL 的逐镜生产包。 */
  i2v: {
    sharedVisualAnchor: string;
    shots: VideoReverseDeliverableShot[];
    assemblyNotes: string[];
  } | null;
  /** 与源片的事实差异，必须显式列出。 */
  intentionalDeviations: string[];
  /** 原声交接：原样复用 / 提交音频参考 / 按核实事实重建 / 仅视觉。 */
  audioHandoff: string;
  /** 确定性校验结果（由调用方用 validateH3Prompt 填）。 */
  validation: { ok: boolean; message?: string };
}

/** 帧证据：交给模型看的采样点（时间事实，不是“已经看懂”的结论）。 */
export interface VideoReverseFrameEvidence {
  index: number;
  ptsSeconds: number;
  ptsExact: boolean;
  url: string;
}

export interface VideoReverseEvidence {
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
  frames: VideoReverseFrameEvidence[];
  sceneCuts: number[];
  sceneCutSource: 'ffmpeg-scene-detector' | 'unavailable';
  audio: { status: 'present' | 'absent'; codec: string | null; channels: number | null };
  notes: string[];
}

export interface VideoReverseRequest {
  mode: VideoReverseMode;
  theme?: string;
  instruction?: string;
  /** 目标生成时长（秒）；不传则按源片时长裁到 [4,15]。 */
  durationSeconds?: number;
}

/** 目标时长：源片超过 15 秒时按上限截断，并在交付时说明需要分段。 */
export function resolveTargetDuration(evidence: VideoReverseEvidence, requested?: number) {
  const raw = Number(requested ?? evidence.durationSeconds);
  if (!Number.isFinite(raw) || raw <= 0) return 6;
  return Math.max(VIDEO_REVERSE_MIN_DURATION, Math.min(VIDEO_REVERSE_MAX_DURATION, Math.round(raw)));
}

function evidenceBlock(evidence: VideoReverseEvidence, request: VideoReverseRequest) {
  const lines = [
    `源素材时间事实（由 ffprobe/ffmpeg 实测，不是推断）：`,
    `- 容器时长：${evidence.durationSeconds} 秒；分辨率 ${evidence.width}×${evidence.height}；帧率 ${evidence.fps || '未知'}`,
    `- 音轨：${evidence.audio.status === 'present' ? `存在（${evidence.audio.codec}，${evidence.audio.channels ?? '未知'} 声道）` : '不存在'}`,
    evidence.audio.status === 'present'
      ? '- 注意：存在音轨不等于已经听清内容。你没有听到任何声音，因此不得写出歌词、对白、音色或曲风。'
      : '- 注意：该素材没有音轨，两个声音字段按规则填 N/A，并在块外说明 no_track。',
    `- 候选剪辑边界（ffmpeg scene 检测器输出，${evidence.sceneCutSource === 'unavailable' ? '本次不可用' : '属于启发式候选，可能晚报 1–2 帧，也可能把快速连续动作误报为切镜，也可能漏掉叠化/闪白切镜'}）：${
      evidence.sceneCuts.length ? evidence.sceneCuts.map((cut) => `${cut}s`).join('、') : '无'
    }`,
    `- 已抽取 ${evidence.frames.length} 帧，按时间顺序附在下面，每帧标注其源时间轴 PTS：`,
    ...evidence.frames.map(
      (frame) => `  · 帧 ${frame.index}：PTS ${frame.ptsSeconds}s${frame.ptsExact ? '' : '（未读到精确 pts，为请求采样时刻）'}`,
    ),
  ];
  if (evidence.notes.length) {
    lines.push(`- 证据缺口：${evidence.notes.join(' ')}`);
  }
  const goal: string[] = [];
  if (request.theme) goal.push(`用户指定主题：${request.theme}`);
  if (request.instruction) goal.push(`用户补充要求：${request.instruction}`);
  if (goal.length) lines.push(`用户目标：${goal.join('；')}`);
  lines.push(`请求交付模式：${request.mode}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 第一阶段：复述内容与叙事，等待确认
// ---------------------------------------------------------------------------

export function buildUnderstandingMessages(input: {
  evidence: VideoReverseEvidence;
  request: VideoReverseRequest;
}) {
  const system = [
    '你是视频反推分析师。你的任务不是猜出一个提示词，而是先如实说明「这段视频在表达什么」，让用户确认或纠正之后，再进入提示词编译。',
    '',
    '第一阶段只允许交付下面四件事，任何可复制进生成平台的提示词都不许出现：',
    '1. 中文内容复述：我看见了什么（事件、动作、主体、空间、光线、可见文字）。',
    '2. 叙事或视觉表达：我怎样理解它（事件为什么相连、信息如何揭示、效果从何而来）。',
    '3. 目标保留项：如果要把这段拍成新视频，哪些是必须保留的。',
    '4. 关键待确认点：集中问最关键的 1–2 个歧义，不要让用户填表或先答技术参数。',
    '',
    '证据纪律（违反即视为失败）：',
    '- 你看到的是一组**离散采样帧**，不是连续视频。单帧不能证明速度、接触顺序或因果；帧与帧之间的中间过程你没有看到。',
    '- 连续推近、拉远、摇镜、环绕、变形以及 HUD 显隐都不自动构成切镜。只有确实看到构图断裂才登记为镜头边界，不确定就标 uncertain。',
    '- 被遮挡不等于消失，出画不等于落地，粉尘出现不自动证明它来自某个物体。',
    '- 动作只在确实观察到的阶段登记：准备 → 接近 → 接触 → 撤回/释放 → 第二次动作 → 反应 → 截止状态。不要凭两端帧补齐中间过程，也不要把没发生的到达、落地、爆炸或结局补上。',
    '- 未完成的动作按 cutoff 处理，不要补成完整结局。',
    '- 文字只抄可辨认的内容，其余标为不可辨，不要依常识补全。',
    '- 每条事实必须标注状态：observed（帧上确实看到）/ uncertain（可能但不确定）/ user_requested（用户指定的表达，不是观察结果）；并标注通道 frame 或 audio。',
    '',
    '禁止的分析报告腔：不要逐帧罗列，不要写“画面显示”“根据帧推断”。用自然语言给出可被纠正的理解。',
    '',
    '只输出一个 JSON 对象，不要 Markdown、不要代码块、不要 JSON 之外的任何文字。结构：',
    '{"analysis_status":"COMPLETE|PARTIAL|BLOCKED","expression_type":"剧情/反转|动作/舞蹈|艺术/效果展示|产品/操作演示|混合","restatement":"中文内容复述","narrative":"叙事逻辑或视觉表达的理解","retention_targets":["..."],"key_questions":["最关键的一两点"],"shots":[{"index":1,"start_seconds":0,"end_seconds":1.2,"summary":"","boundary":"certain|uncertain"}],"facts":[{"id":"F1","text":"","state":"observed|uncertain|user_requested","channel":"frame|audio","time_range":[0,1.2]}],"audio_note":"","uncertainties":[""],"missing_capability":""}',
    '',
    '字段规则：',
    '- analysis_status：画面与时间线足以支撑理解时用 COMPLETE；画面可用但关键通道缺失（例如有音轨却听不到内容）用 PARTIAL；无法访问完整画面时用 BLOCKED。',
    '- shots 必须是真实剪辑边界划分的镜头；边界不确定的填 uncertain，不要伪造帧级确定性。',
    '- facts 至少要覆盖：主体身份与终态、每个关键动作的可见阶段、运动来源（摄影机/主体/环境）、可见文字、声音的存在性。',
    '- key_questions 只能问会改变结果的问题，最多两条。',
    '- audio_note 说明音轨是否存在、你是否听到内容、以及默认的交接路线（保真任务默认保留原始音轨）。',
  ].join('\n');

  const user = [
    evidenceBlock(input.evidence, input.request),
    '',
    '请先完成内容与叙事层面的复述，等我确认或纠正。现在不要写任何可用于生成视频的提示词。',
  ].join('\n');

  return { system, user, imageUrls: input.evidence.frames.map((frame) => frame.url) };
}

/** H3 交付物的特征字段：出现即说明第一阶段越界了。 */
const DELIVERABLE_MARKERS = [
  'integrated_multimodal_description',
  'overall_soundscape',
  'non_diegetic_music',
  'detailed_description',
  'subject_definitions',
  'retention_analysis',
];

/** 判断一段文本是否包含可复制的 H3 交付块（用于第一阶段越界检测）。 */
export function containsDeliverableBlocks(text: string) {
  const lower = String(text || '').toLowerCase();
  return DELIVERABLE_MARKERS.some((marker) => lower.includes(marker));
}

/** 从模型输出里抠出 JSON（容忍代码块围栏与前后寒暄）。 */
export function extractJsonObject(text: string): Record<string, unknown> {
  const trimmed = String(text || '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1] : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new AppError({
      code: 'VIDEO_REVERSE_OUTPUT_INVALID',
      message: '模型没有返回可解析的 JSON 结果',
      status: 502,
      retryable: true,
    });
  }
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new AppError({
      code: 'VIDEO_REVERSE_OUTPUT_INVALID',
      message: '模型返回的 JSON 无法解析',
      status: 502,
      retryable: true,
    });
  }
}

function text(value: unknown, limit = 4000) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function stringList(value: unknown, limit: number, itemLimit = 500) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => text(entry, itemLimit))
    .filter(Boolean)
    .slice(0, limit);
}

function numberOr(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const FACT_STATES: VideoFactState[] = ['observed', 'uncertain', 'user_requested'];
const EVIDENCE_CHANNELS: VideoEvidenceChannel[] = ['frame', 'audio'];

/**
 * 解析第一阶段输出。关键行为：一旦发现 H3 交付块，就把它从正文里剥掉并置
 * leakedDeliverable=true——用户在确认前不应该拿到可以直接复制的提示词。
 */
export function parseUnderstanding(raw: string, evidence: VideoReverseEvidence): VideoReverseUnderstanding {
  const parsed = extractJsonObject(raw);

  const analysisStatusRaw = text(parsed.analysis_status, 20).toUpperCase();
  const analysisStatus: VideoReverseAnalysisStatus =
    analysisStatusRaw === 'COMPLETE' || analysisStatusRaw === 'PARTIAL' || analysisStatusRaw === 'BLOCKED'
      ? (analysisStatusRaw as VideoReverseAnalysisStatus)
      : 'PARTIAL';

  let restatement = text(parsed.restatement, 6000);
  let narrative = text(parsed.narrative, 6000);
  const leaked = containsDeliverableBlocks(restatement) || containsDeliverableBlocks(narrative);
  if (leaked) {
    const strip = (value: string) => {
      let next = value;
      for (const marker of DELIVERABLE_MARKERS) {
        const index = next.toLowerCase().indexOf(marker);
        if (index >= 0) next = next.slice(0, index);
      }
      return next.trim();
    };
    restatement = strip(restatement);
    narrative = strip(narrative);
  }

  const shotsRaw = Array.isArray(parsed.shots) ? parsed.shots : [];
  const shots: VideoReverseShot[] = shotsRaw
    .map((entry, index) => {
      const record = (entry || {}) as Record<string, unknown>;
      return {
        index: numberOr(record.index, index + 1),
        startSeconds: Math.max(0, numberOr(record.start_seconds, 0)),
        endSeconds: Math.max(0, numberOr(record.end_seconds, evidence.durationSeconds)),
        summary: text(record.summary, 800),
        boundary: text(record.boundary, 20) === 'certain' ? ('certain' as const) : ('uncertain' as const),
      };
    })
    .filter((shot) => shot.summary)
    .slice(0, 40);

  const factsRaw = Array.isArray(parsed.facts) ? parsed.facts : [];
  const facts: VideoReverseFact[] = factsRaw
    .map((entry, index) => {
      const record = (entry || {}) as Record<string, unknown>;
      const stateRaw = text(record.state, 20) as VideoFactState;
      const channelRaw = text(record.channel, 20) as VideoEvidenceChannel;
      const range = Array.isArray(record.time_range) ? record.time_range : null;
      return {
        id: text(record.id, 40) || `F${index + 1}`,
        text: text(record.text, 800),
        // 状态与通道都必须落在允许集合里，避免模型自造分级。
        state: FACT_STATES.includes(stateRaw) ? stateRaw : 'uncertain',
        channel: EVIDENCE_CHANNELS.includes(channelRaw) ? channelRaw : 'frame',
        ...(range && range.length === 2
          ? { timeRange: [numberOr(range[0], 0), numberOr(range[1], evidence.durationSeconds)] as [number, number] }
          : {}),
      };
    })
    .filter((fact) => fact.text)
    .slice(0, 80);

  const audioNote = text(parsed.audio_note, 1000) || (
    evidence.audio.status === 'present'
      ? '素材存在音轨，但本次分析没有听取内容；保真反推默认保留原始音轨作为独立素材交接。'
      : '素材没有音轨；两个声音字段按规则填 N/A，并在块外写明 no_track。'
  );

  return {
    analysisStatus,
    // 无论模型说什么，这一阶段永远是等待确认态。
    interactionStatus: 'WAITING_FOR_CONFIRMATION',
    expressionType: text(parsed.expression_type, 60) || '未判定',
    restatement,
    narrative,
    retentionTargets: stringList(parsed.retention_targets, 12),
    keyQuestions: stringList(parsed.key_questions, 2),
    shots,
    facts,
    audioNote,
    uncertainties: stringList(parsed.uncertainties, 16, 400),
    ...(text(parsed.missing_capability, 400) ? { missingCapability: text(parsed.missing_capability, 400) } : {}),
    leakedDeliverable: leaked,
  };
}

// ---------------------------------------------------------------------------
// 确认门
// ---------------------------------------------------------------------------

/**
 * 确认门。没有真实确认、也没有用户明确跳过时，拒绝进入编译阶段。
 * 这条规则不能靠提示词约束模型，必须由代码兜底。
 */
export function assertConfirmed(confirmation: VideoReverseConfirmation | null | undefined): VideoReverseConfirmation {
  if (!confirmation || (!confirmation.confirmedAt && !confirmation.skipped)) {
    throw new AppError({
      code: 'VIDEO_REVERSE_CONFIRMATION_REQUIRED',
      message: '请先确认或纠正对视频内容的理解，再编译提示词（用户明确说不用确认时传 skipped）',
      status: 409,
    });
  }
  return confirmation;
}

// ---------------------------------------------------------------------------
// 第二阶段：编译交付物
// ---------------------------------------------------------------------------

export function buildCompileMessages(input: {
  evidence: VideoReverseEvidence;
  request: VideoReverseRequest;
  understanding: VideoReverseUnderstanding;
  confirmation: VideoReverseConfirmation;
}) {
  const { evidence, request, understanding, confirmation } = input;
  const duration = resolveTargetDuration(evidence, request.durationSeconds);

  const system = [
    '你是 MiniMax H3 提示词编译师。用户的确认已经完成，现在把已经确认的理解编译成可直接提交的 H3 提示词。',
    '',
    '通用规则：',
    '- 只写确认过的内容。用户纠正过的理解以纠正为准，不得在编译时把已被否定的解释重新写回来。',
    '- 只写观察得到的事实；不确定的内容要么省略，要么在块外显式列出，绝不能写进可复制提示词里。',
    '- 先拆镜，再选模式：真实剪辑边界定义镜头；连续推近、拉远、摇镜、环绕、变形不新增镜头。',
    '- 每个独立生成任务的镜头编号从 1 重新开始，`[Shot 1]` 不追加切镜时刻；后续镜头写 `[Shot N] At MM:SS.mmm, ...`，时刻递增且小于时长。',
    '- 时间格式补零只是序列化，不代表更高的观察精度。',
    '',
    '模式与格式：',
    '- T2VA：输出三字段，顺序固定为 integrated_multimodal_description、overall_soundscape、non_diegetic_music。',
    '- I2VA（单首帧）：第一行必须原样是：For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced. 然后空一行，再写三字段。',
    '- FL2VA（首尾帧）：第一行写 How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot N) aligns with the S.SS-second mark of the target video. 其中 N 是实际最终镜头号、S.SS 保留两位小数且等于目标时长。',
    '- 不要发明 negative_prompt 之类的第四个字段；必要的稳定性要求用自然句合入主描述。',
    '',
    '声音：三字段只有文本，无法传递真实波形。',
    '- 没有核实到声音时，overall_soundscape 与 non_diegetic_music 填 N/A，并在块外说明交接方式。',
    '- N/A 只是本交付的省略标记，不承诺平台一定生成静音；用户要求绝对静音必须在平台或后期核实。',
    '- 原声原样复用要作为独立素材交接（最终装配只铺回一次），不要用「保持原声」几个字代替。',
    '- 说唱、对白、舞蹈等强同步内容必须提示音画节拍风险。',
    '',
    `目标时长 ${duration} 秒。官方单次生成上限 15 秒：源片超过 15 秒时必须拆成多个实际任务并给出源时间到目标时间的映射，不能假装一次生成。`,
    '',
    '只输出一个 JSON 对象，不要 Markdown 代码块之外的文字。结构：',
    '{"mode":"T2VA|I2V|DUAL","duration_seconds":6,"t2va":"三字段提示词或空字符串","i2v":{"shared_visual_anchor":"","shots":[{"index":1,"reference_frame_prompt":"","motion_prompt":"","constraints":""}],"assembly_notes":[""]},"intentional_deviations":[""],"audio_handoff":""}',
    '',
    '字段规则：',
    '- mode 由你按信息结构判断，除非用户已指定：首帧能锁定身份且后续连续变化优先 I2V；叙事与跨时间变化主导优先 T2VA；两者互补且单一路径会丢失关键内容才用 DUAL。',
    '- T2VA 模式下 t2va 必填、i2v 可为 null；I2V 模式下 i2v 必填、t2va 为 null；DUAL 两者都要填，并且必须共享同一份事实，镜头顺序、事件与终态一致。',
    '- reference_frame_prompt 只描述所选时刻的状态（媒介、构图、主体、姿态、比例、空间层次、光色、必要文字），必须独立可用，不写“同上”，不提前泄露后续动作结果。',
    '- motion_prompt 从参考图状态出发，写应保持项、连续动作、可观察运镜、环境变化和真实终态；稳定约束必须允许原片真实发生的变化。',
    '- constraints 只针对实际风险；没有明显风险填 N/A，不要全片复制“无运动、无变形、无文字”。',
    '- intentional_deviations 列出与源片事实的每一处有意差异；严格保真时为空数组。',
    '- audio_handoff 说明原声或声音方案怎么交接。',
  ].join('\n');

  const confirmedUnderstanding = [
    '已确认的理解：',
    `- 表达类型：${understanding.expressionType}`,
    `- 内容复述：${understanding.restatement}`,
    `- 叙事理解：${understanding.narrative}`,
    `- 目标保留项：${understanding.retentionTargets.join('；') || '（未特别指定）'}`,
    `- 镜头划分：${understanding.shots.map((shot) => `#${shot.index} ${shot.startSeconds}–${shot.endSeconds}s ${shot.summary}（边界${shot.boundary === 'certain' ? '确定' : '不确定'}）`).join(' | ') || '（模型未给出，请按帧证据自行拆镜）'}`,
    `- 已登记事实：${understanding.facts.map((fact) => `[${fact.state}/${fact.channel}] ${fact.text}`).join(' | ') || '（无）'}`,
    `- 声音说明：${understanding.audioNote}`,
    `- 遗留不确定：${understanding.uncertainties.join('；') || '（无）'}`,
    confirmation.skipped
      ? '- 用户明确跳过确认，未对上述理解做纠正；如实在交付里标注“用户免确认”。'
      : `- 用户已在 ${confirmation.confirmedAt} 确认。`,
    confirmation.corrections ? `- 用户纠正（以此为准，覆盖上面的相应结论）：${confirmation.corrections}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    system,
    user: [evidenceBlock(evidence, request), '', confirmedUnderstanding, '', '请编译最终提示词。'].join('\n'),
    imageUrls: evidence.frames.map((frame) => frame.url),
  };
}

export function parseDeliverable(raw: string, fallbackDuration: number): VideoReverseDeliverable {
  const parsed = extractJsonObject(raw);
  const modeRaw = text(parsed.mode, 10).toUpperCase();
  const mode: Exclude<VideoReverseMode, 'AUTO'> =
    modeRaw === 'T2VA' || modeRaw === 'I2V' || modeRaw === 'DUAL' ? (modeRaw as Exclude<VideoReverseMode, 'AUTO'>) : 'T2VA';

  const durationSeconds = Math.max(
    VIDEO_REVERSE_MIN_DURATION,
    Math.min(VIDEO_REVERSE_MAX_DURATION, Math.round(numberOr(parsed.duration_seconds, fallbackDuration))),
  );

  const t2vaRaw = text(parsed.t2va, 20000);
  const i2vRaw = parsed.i2v && typeof parsed.i2v === 'object' ? (parsed.i2v as Record<string, unknown>) : null;
  const i2vShotsRaw = i2vRaw && Array.isArray(i2vRaw.shots) ? (i2vRaw.shots as unknown[]) : [];
  const i2vShots: VideoReverseDeliverableShot[] = i2vShotsRaw
    .map((entry, index) => {
      const record = (entry || {}) as Record<string, unknown>;
      return {
        index: numberOr(record.index, index + 1),
        referenceFramePrompt: text(record.reference_frame_prompt, 4000),
        motionPrompt: text(record.motion_prompt, 8000),
        constraints: text(record.constraints, 1500) || 'N/A',
      };
    })
    .filter((shot) => shot.motionPrompt || shot.referenceFramePrompt)
    .slice(0, 40);

  // 模式与内容必须自洽：模型声称 T2VA 却只给了 i2v（或反之）时以实际内容为准。
  const hasT2va = Boolean(t2vaRaw);
  const hasI2v = Boolean(i2vRaw && i2vShots.length);
  let resolvedMode = mode;
  if (mode === 'T2VA' && !hasT2va && hasI2v) resolvedMode = 'I2V';
  if (mode === 'I2V' && !hasI2v && hasT2va) resolvedMode = 'T2VA';

  if (!hasT2va && !hasI2v) {
    throw new AppError({
      code: 'VIDEO_REVERSE_DELIVERABLE_EMPTY',
      message: '模型没有产出任何可用的提示词内容',
      status: 502,
      retryable: true,
    });
  }

  return {
    mode: resolvedMode,
    durationSeconds,
    t2va: hasT2va ? t2vaRaw : null,
    i2v: hasI2v
      ? {
          sharedVisualAnchor: text(i2vRaw?.shared_visual_anchor, 4000),
          shots: i2vShots,
          assemblyNotes: stringList(i2vRaw?.assembly_notes, 12),
        }
      : null,
    intentionalDeviations: stringList(parsed.intentional_deviations, 16),
    audioHandoff: text(parsed.audio_handoff, 1500),
    // 调用方负责用 validateH3Prompt 填真正的结果；默认未通过，避免“看起来已校验”。
    validation: { ok: false, message: '尚未执行确定性校验' },
  };
}
