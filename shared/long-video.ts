import { distributeSegmentDurations } from './mv-timeline.js';
import type { CharacterSnapshot, CharacterBinding } from './character-profiles.js';
import type { SceneSnapshot } from './scene-profiles.js';
import type { DirectingMethodPreset, DirectingMethodStrength } from './directing-method-catalog.js';
import { resolveVideoPostProcess, type VideoPostProcess } from './video-post-process.js';
import type { VideoContinuationMode } from './video-continuation.js';

export interface LongVideoDirection {
  preset: DirectingMethodPreset;
  strength: DirectingMethodStrength;
  shotReconstruction: boolean;
  stylePreset: string;
}
/** 成片后处理合同与滤镜串定义在 shared/video-post-process.ts，与普通视频共用同一份。 */
export type LongVideoPostProcess = VideoPostProcess;
export function resolveLongVideoPostProcess(job: Pick<LongVideoJob, 'postProcess'>): VideoPostProcess {
  return resolveVideoPostProcess(job.postProcess);
}
export interface StoryboardReview {
  version: 1;
  verdict: 'pass' | 'blocked' | 'uncertain';
  model: string;
  observationModel?: string;
  checkedAt: string;
  fingerprint: string;
  stale?: boolean;
  summary: string;
  timeline: Array<{ start: number; end: number; description: string; movement: 'enter' | 'exit' | 'approach' | 'stationary' | 'other' | 'unknown'; location: string }>;
  issues: Array<{ severity: 'blocking' | 'warning'; message: string; evidenceSeconds: number[] }>;
  manualOverride?: { reason: string; at: string };
}

export type LongVideoStatus = 'planning' | 'draft' | 'running' | 'review' | 'paused' | 'assembling' | 'completed' | 'failed';
export type LongVideoSegmentStatus = 'pending' | 'generating' | 'inspecting' | 'review' | 'accepted' | 'failed';
export type LongVideoTransitionMode = 'continue' | 'cut' | 'scene-change';
/**
 * 拆分阶段从故事推导出来的人物草稿。它只是文字：既不建档也不生成参考图，
 * 建档与三视图都要用户明确点。名字与任务快照 characters 匹配才算已绑定。
 */
export interface LongVideoCastMember {
  name: string;
  role: 'lead' | 'supporting';
  appearance: string;
  voice?: string;
  firstSegment?: number;
}
/**
 * 场景固化：拆分时为每个 scene 标识写一次的空间设定，之后所有同场景段落
 * 共用同一份文字（`id` 对应 `segment.scene` / `startScene`）。从场景库选用时
 * 保存不可变快照；之后编辑或删除库中的场景不会改变此任务。
 */
export interface LongVideoScene {
  id: string;
  description: string;
  firstSegment?: number;
  library?: SceneSnapshot;
}
/** 本段用到的场景设定正文；没有推导结果或标识对不上时返回空串，不影响旧任务。 */
export function longVideoSceneSetting(job: Pick<LongVideoJob, 'scenes'>, scene: string): string {
  const found = (job.scenes || []).find(item => item.id === scene);
  return found?.description.trim() ? found.description.trim() : '';
}
/** Old tasks retain the original end-frame continuation contract. */
export function longVideoTransitionMode(segment: Pick<LongVideoPlanSegment, 'transitionMode'>): LongVideoTransitionMode {
  return segment.transitionMode || 'continue';
}
/** 缺省沿用全部人物素材；空数组明确不使用该类素材。身份始终按任务快照 ID 选择。 */
export interface LongVideoCharacterSelection {
  characterImageIds?: string[];
  characterAudioIds?: string[];
}
export function longVideoCharacters(job: Pick<LongVideoJob, 'characters'>, segment: LongVideoCharacterSelection): CharacterSnapshot[] {
  return (job.characters || []).map(character => {
    const useImage = segment.characterImageIds === undefined || segment.characterImageIds.includes(character.id);
    const imageUrl = useImage ? character.imageUrl : undefined;
    // 多图档案：取消图片时整组参考图一起取消，不能只去掉主视角还留着其它张。
    const imageUrls = useImage ? character.imageUrls : undefined;
    const audioUrl = segment.characterAudioIds === undefined || segment.characterAudioIds.includes(character.id) ? character.audioUrl : undefined;
    // 逐段选择只控制媒体参考；人物文字身份仍保留，避免“取消图片”被误解为角色退场。
    const { imageUrls: _dropped, ...rest } = character;
    return { ...rest, imageUrl, ...(imageUrls ? { imageUrls } : {}), audioUrl };
  });
}
export interface LongVideoPlanSegment extends LongVideoCharacterSelection {
  title: string;
  scene: string;
  startScene?: string;
  transitionMode?: LongVideoTransitionMode;
  /** 上一段画面接入方式：缺省 last_frame（沿用末帧承接）；none 不接入；contact_sheet 末秒 12 帧接触表。 */
  continuationMode?: VideoContinuationMode;
  prompt: string;
  startState: string;
  endState: string;
}
export interface LongVideoSegment extends LongVideoPlanSegment {
  index: number;
  durationSeconds: number;
  status: LongVideoSegmentStatus;
  attempt: number;
  generationId?: number;
  assetId?: number;
  previousGenerationIds: number[];
  previousAssetIds?: number[];
  submittedPrompt?: string;
  referenceUrls: string[];
  referenceAudioUrls?: string[];
  characterBindings?: CharacterBinding[];
  sourcePath?: string;
  videoUrl?: string;
  firstFrameUrl?: string;
  endFrameUrl?: string;
  frames: Array<{ url: string; seconds: number }>;
  sourceSeconds?: number;
  trimStart: number;
  trimEnd: number;
  observedEndState?: string;
  reviewNotes: string[];
  storyboardReview?: StoryboardReview;
  storyboardFrames?: Array<{ url: string; seconds: number }>;
  directedPrompt?: string;
  /** 本段提交前的 H3 三步优化结果（素材清单 → 分镜计划 → 模仿）留档。 */
  optimizeProvider?: string;
  optimizeWarning?: string;
  shotPlan?: string;
  /** H3 优化耗时（各阶段 + 每次 Chat 调用），随分段 payload 留档，便于判断先优化哪一步。 */
  optimizeMetrics?: {
    duration_ms: number;
    stages: Array<{ name: string; duration_ms: number }>;
    chat_calls: Array<{ label: string; duration_ms: number; ok: boolean }>;
    plan_cache?: Array<{ name: string; hit: boolean }>;
  };
  suggestedNextPrompt?: string;
  suggestedTrimEnd?: number;
  error?: string;
}
export interface LongVideoDurationEstimate {
  minSeconds: number;
  maxSeconds: number;
  recommendedSeconds: number;
  summary: string;
  beats: Array<{ label: string; minSeconds: number; maxSeconds: number }>;
  model: string;
  estimatedAt: string;
}
export interface LongVideoSettingsUpdate {
  sourcePrompt?: string;
  targetSeconds?: number;
  /** 「剧情时长预计」或手工分段给出的逐段整数秒；总和必须等于 targetSeconds。 */
  segmentDurations?: number[];
  resolution?: string;
  aspectRatio?: string;
  visualAnchor?: string;
  direction?: Partial<LongVideoDirection>;
  reviewEachSegment?: boolean;
  postProcess?: Partial<LongVideoPostProcess>;
  /** 改用当前全局视频绑定（供应源 + 模型）。 */
  refreshBinding?: boolean;
  /** 显式改用指定供应源的视频模型；服务端负责解析名称、地址与家族。 */
  binding?: { providerId: number | null; modelId: string };
  /** 已制作任务修改生成设置时另建版本，保留原任务与尝试账本。 */
  newVersion?: boolean;
  /** 改故事或总时长必须明确重拆；保存设置本身不会提交视频。 */
  replan?: boolean;
}
/** 父 item 的预留 ID 不代表已经付费提交过分段。历史尝试与导入素材均算已开始制作。 */
export function longVideoHasProduction(job: Pick<LongVideoJob, 'segments' | 'output'>): boolean {
  return Boolean(job.output || job.segments.some(s => s.generationId || s.assetId || s.sourcePath || s.previousGenerationIds.length || s.previousAssetIds?.length));
}
export interface LongVideoJob {
  id: string;
  /** A full redo owns a new task/item and keeps the source task intact. */
  redoOfJobId?: string;
  /** A branch reuses the accepted prefix and starts new production at this segment. */
  branchOfJobId?: string;
  branchFromSegment?: number;
  /** One gallery item owns all segment attempts and assembled outputs. */
  generationId?: number;
  title: string;
  sourcePrompt: string;
  visualAnchor: string;
  targetSeconds: number;
  /** 本次计划使用的逐段时长；重试拆分时沿用，避免又回到均分而悄悄换段数。 */
  plannedDurations?: number[];
  resolution: string;
  aspectRatio: string;
  reviewEachSegment: boolean;
  direction?: LongVideoDirection;
  /** 缺省（旧任务）视为全部关闭，由 resolveLongVideoPostProcess 兜底。 */
  postProcess?: LongVideoPostProcess;
  status: LongVideoStatus;
  phase: string;
  error?: string;
  pauseRequested: boolean;
  binding: { providerId: number | null; providerName: string; baseUrl: string; modelId: string; family: string };
  segments: LongVideoSegment[];
  plannerModel?: string;
  /** 计划的动作密度超出一次生成的承载力时的提示（已自动重排过一次）。 */
  planWarning?: string;
  durationEstimate?: LongVideoDurationEstimate;
  characters?: CharacterSnapshot[];
  /** 拆分阶段推导的人物草稿与场景固化；旧任务没有这两个字段，按缺省读取。 */
  cast?: LongVideoCastMember[];
  scenes?: LongVideoScene[];
  output?: { assetId?: number; url: string; path: string; seconds: number; frames: number; width: number; height: number; hasAudio: boolean; fps?: number };
  createdAt: string;
  updatedAt: string;
}
export interface LongVideoSummary {
  id: string;
  title: string;
  status: LongVideoStatus;
  phase: string;
  targetSeconds: number;
  segmentCount: number;
  acceptedCount: number;
  createdAt: string;
  updatedAt: string;
  pauseRequested: boolean;
}
export interface LongVideoCreateInput {
  prompt: string;
  targetSeconds: number;
  /** 显式逐段时长（例如按「剧情时长预计」的剧情阶段拆分）；不传时按目标时长均分。 */
  segmentDurations?: number[];
  resolution?: string;
  aspectRatio?: string;
  reviewEachSegment?: boolean;
  characterIds?: string[];
  direction?: Partial<LongVideoDirection>;
  /** 本地合成后处理；缺省即关闭，不影响上游提交与费用。 */
  postProcess?: Partial<LongVideoPostProcess>;
  /** A reviewed manual plan can be supplied without another language-model call. */
  plan?: { title: string; visualAnchor: string; segments: LongVideoPlanSegment[]; cast?: LongVideoCastMember[]; scenes?: LongVideoScene[] };
}
export interface LongVideoSeamPreview {
  url: string;
  seconds: number;
  joinSeconds: number;
  frames: number;
  hasAudio: boolean;
  fingerprint: string;
  segmentIndex: number;
}
export interface LongVideoSegmentUpdate extends LongVideoCharacterSelection {
  prompt?: string;
  scene?: string;
  startScene?: string;
  transitionMode?: LongVideoTransitionMode;
  continuationMode?: VideoContinuationMode;
  trimStart?: number;
  trimEnd?: number;
  observedEndState?: string;
}
export const LONG_VIDEO_MAX_SECONDS = 300;
export const LONG_VIDEO_MAX_SEGMENTS = 30;
/** 每段上限沿用 H3 的 15 秒；下限随当前视频源的真实能力变化。 */
export const LONG_VIDEO_MAX_SEGMENT_SECONDS = 15;
export interface LongVideoDurationLimits {
  minSegmentSeconds: number;
  maxSegmentSeconds: number;
}
/**
 * 单段时长区间必须和实际提交的视频源一致，否则计划能通过、提交时才被上游拒绝：
 * AutoDL 接受 1–15 秒，MiniMax H3 接受 4–15 秒，H3-Max 接受 5–15 秒。
 * 长视频下限取 2 秒（AutoDL 的 1 秒没有实际意义，留 1 秒余量给整数秒取整）。
 */
export function longVideoDurationLimits(binding?: { family?: string; modelId?: string } | null): LongVideoDurationLimits {
  const minSegmentSeconds = binding?.family === 'minimax'
    ? (/h3-?max/i.test((binding.modelId || '').trim()) ? 5 : 4)
    : 2;
  return { minSegmentSeconds, maxSegmentSeconds: LONG_VIDEO_MAX_SEGMENT_SECONDS };
}
/** 显式分段时长：每段整数且落在当前视频源区间内，总和必须与目标总时长一致。 */
export function validateLongVideoDurations(durations: number[], totalSeconds: number, limits: LongVideoDurationLimits = longVideoDurationLimits()): number[] {
  const range = `每段时长须为 ${limits.minSegmentSeconds}–${limits.maxSegmentSeconds} 秒的整数`;
  if (!Array.isArray(durations) || !durations.length) throw new Error('分段时长不能为空');
  if (durations.length > LONG_VIDEO_MAX_SEGMENTS) throw new Error(`分段最多 ${LONG_VIDEO_MAX_SEGMENTS} 段`);
  if (!durations.every(value => Number.isInteger(value) && value >= limits.minSegmentSeconds && value <= limits.maxSegmentSeconds)) throw new Error(range);
  if (durations.reduce((total, value) => total + value, 0) !== totalSeconds) throw new Error('分段时长之和必须等于目标总时长');
  return [...durations];
}
/**
 * 手工调整某一段的时长：返回新的逐段秒数与新的总时长。越界（不在视频源区间内）、
 * 段数超限或总长超过单任务上限时返回 null，界面据此保留原值并说明原因。
 */
export function longVideoAdjustedDuration(durations: number[], index: number, seconds: number, limits: LongVideoDurationLimits = longVideoDurationLimits()): { durations: number[]; totalSeconds: number } | null {
  if (!Array.isArray(durations) || !Number.isInteger(index) || index < 0 || index >= durations.length) return null;
  if (!Number.isInteger(seconds) || seconds < limits.minSegmentSeconds || seconds > limits.maxSegmentSeconds) return null;
  const next = durations.map((value, position) => position === index ? seconds : value);
  const totalSeconds = next.reduce((total, value) => total + value, 0);
  if (next.length > LONG_VIDEO_MAX_SEGMENTS || totalSeconds > LONG_VIDEO_MAX_SECONDS) return null;
  return { durations: next, totalSeconds };
}
export function longVideoDurations(seconds: number, segmentCount?: number, limits: LongVideoDurationLimits = longVideoDurationLimits()): number[] {
  const min = limits.minSegmentSeconds, max = limits.maxSegmentSeconds;
  if (!Number.isInteger(seconds) || seconds < min || seconds > LONG_VIDEO_MAX_SECONDS) throw new Error(`总时长须为 ${min}–${LONG_VIDEO_MAX_SECONDS} 秒的整数`);
  if (segmentCount !== undefined) {
    if (!Number.isInteger(segmentCount) || segmentCount < Math.ceil(seconds / max) || segmentCount > Math.floor(seconds / min)) throw new Error(`指定段数必须使每段为 ${min}–${max} 秒的整数`);
    if (segmentCount > LONG_VIDEO_MAX_SEGMENTS) throw new Error(`分段最多 ${LONG_VIDEO_MAX_SEGMENTS} 段`);
    const base = Math.floor(seconds / segmentCount), remainder = seconds % segmentCount;
    return Array.from({ length: segmentCount }, (_, index) => base + (index < remainder ? 1 : 0));
  }
  const durations = distributeSegmentDurations(seconds, min, max);
  if (!durations) throw new Error(`无法按 ${min}–${max} 秒拆分这个时长`);
  return durations;
}
/**
 * 「剧情时长预计」直接决定视频段数：每个剧情阶段拍一段，短于视频源下限的阶段
 * 并入相邻阶段，长于上限的阶段按整数秒拆成多段。返回 null 表示这份估算没法
 * 变成合法计划（阶段过多或总长超过单任务上限），由界面提示改用均分或拆任务。
 * 总时长取各段之和，保证计划、目标时长与逐段时长三者严格一致。
 */
export function longVideoDurationsFromBeats(beats: ReadonlyArray<{ label?: string; minSeconds: number; maxSeconds: number }>, limits: LongVideoDurationLimits = longVideoDurationLimits()): { durations: number[]; totalSeconds: number; labels: string[] } | null {
  const { minSegmentSeconds: min, maxSegmentSeconds: max } = limits;
  if (!beats.length) return null;
  // 阶段长度取区间的整数中点；阶段本身是估算，不需要再引入随机或四舍五入误差。
  const merged: { seconds: number; label: string }[] = [];
  for (const beat of beats) {
    const seconds = Math.max(1, Math.round((beat.minSeconds + beat.maxSeconds) / 2));
    const label = (beat.label || '').trim();
    if (merged.length && merged[merged.length - 1].seconds < min) {
      merged[merged.length - 1].seconds += seconds;
      if (label) merged[merged.length - 1].label = merged[merged.length - 1].label ? `${merged[merged.length - 1].label} + ${label}` : label;
    } else merged.push({ seconds, label });
  }
  if (merged.length > 1 && merged[merged.length - 1].seconds < min) {
    const last = merged.pop()!;
    merged[merged.length - 1].seconds += last.seconds;
    if (last.label) merged[merged.length - 1].label = merged[merged.length - 1].label ? `${merged[merged.length - 1].label} + ${last.label}` : last.label;
  }
  const durations: number[] = [];
  const labels: string[] = [];
  for (const stage of merged) {
    // 整份估算只有一个阶段且短于下限时，补到下限；多阶段的情况已经在上面并进相邻阶段。
    const parts = distributeSegmentDurations(Math.max(min, stage.seconds), min, max);
    if (!parts) return null;
    durations.push(...parts);
    for (const _part of parts) labels.push(stage.label);
  }
  const totalSeconds = durations.reduce((total, value) => total + value, 0);
  if (durations.length > LONG_VIDEO_MAX_SEGMENTS || totalSeconds > LONG_VIDEO_MAX_SECONDS) return null;
  return { durations, totalSeconds, labels };
}
export function longVideoKeptSeconds(job: Pick<LongVideoJob, 'segments'>): number {
  return job.segments.reduce((total, segment) => total + Math.max(0, segment.trimEnd - segment.trimStart), 0);
}
export function longVideoSegmentRedoReason(job: Pick<LongVideoJob, 'status' | 'output' | 'segments'>, index: number): string {
  const segment = job.segments[index];
  if (!segment) return '片段不存在';
  if (['planning', 'running', 'assembling'].includes(job.status)) return '当前任务正在处理，请先暂停后续并等当前操作完成。';
  if (job.status === 'completed' || job.output) return '已有整条成片，请从本段创建重做分支或重做整条长视频，保留原成片。';
  if (job.segments.slice(index + 1).some(item => item.generationId || item.assetId || item.sourcePath)) return '后续片段已有结果，请从本段创建重做分支或重做整条长视频。';
  if (['review', 'failed', 'accepted'].includes(segment.status)) return '';
  if (['inspecting', 'generating'].includes(segment.status) && segment.sourcePath) return '';
  if (segment.status === 'pending') return '本段尚未生成，请先开始分段生产。';
  return '本段生成结果尚未确认，请先继续查询已有任务。';
}
export function longVideoBranchReason(job: Pick<LongVideoJob, 'status' | 'segments'>, index: number): string {
  if (!Number.isInteger(index) || !job.segments[index]) return '片段不存在';
  if (['planning', 'running', 'assembling'].includes(job.status)) return '当前任务正在处理，请先暂停后续并等当前操作完成。';
  if (job.segments.slice(0, index).some(segment => segment.status !== 'accepted' || !segment.sourcePath)) return '请先接受准备复用的所有前段。';
  return '';
}
export function longVideoCanAssemble(job: Pick<LongVideoJob, 'segments'>): boolean {
  return job.segments.length > 0 && job.segments.every(segment => segment.status === 'accepted' && Boolean(segment.sourcePath));
}
