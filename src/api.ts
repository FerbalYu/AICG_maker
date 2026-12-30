import type {
  DirectingMethodPreset,
  DirectingMethodStrength,
} from '../shared/directing-method-catalog';
import type { H3PromptLanguage } from '../shared/h3-prompt-language';
export type { H3PromptLanguage } from '../shared/h3-prompt-language';

import type { CharacterProfile, CharacterProfileInput } from '../shared/character-profiles';
export type { CharacterProfile, CharacterProfileInput, CharacterSnapshot } from '../shared/character-profiles';
import type { TurnaroundEngineOption } from '../shared/turnaround-engines';
import type { CharacterVideoTask, CharacterVideoTaskList } from '../shared/character-video-tasks';
export type { CharacterVideoTask, CharacterVideoTaskList } from '../shared/character-video-tasks';
import type { VideoTask, VideoTaskList } from '../shared/video-tasks';
export type { VideoTask, VideoTaskList } from '../shared/video-tasks';
import type { VideoContinuationMode } from '../shared/video-continuation';
export type { VideoContinuationMode } from '../shared/video-continuation';
import type { SceneProfile, SceneProfileInput } from '../shared/scene-profiles';
export type { SceneProfile, SceneProfileInput } from '../shared/scene-profiles';

import type { LongVideoCreateInput, LongVideoJob, LongVideoSummary, LongVideoSegmentUpdate, LongVideoSeamPreview, LongVideoSettingsUpdate, LongVideoDurationEstimate } from '../shared/long-video';
export type { LongVideoJob, LongVideoSegment, LongVideoCreateInput, LongVideoSegmentUpdate, LongVideoSeamPreview, LongVideoSettingsUpdate, LongVideoDurationEstimate } from '../shared/long-video';

export const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

/**
 * Gallery poster for a video asset. The server extracts one frame on first request and
 * caches it, so cards stay plain `<img>` instead of holding a media element each.
 */
export const assetPosterUrl = (assetId: number) => `${API_BASE_URL}/api/assets/${assetId}/poster`;

/** 上游 Chat 观察窗的 SSE 地址；浮窗用它接住每一次提示词优化调用。 */
export const chatMonitorStreamUrl = () => `${API_BASE_URL}/api/chat-monitor/stream`;

/** 已滚出 SSE 初始快照的历史正文按需读取，避免每次推送都带整篇提示词。 */
export async function getChatMonitorContent(id: string): Promise<string> {
  const response = await fetch(`${API_BASE_URL}/api/chat-monitor/calls/${encodeURIComponent(id)}/content`);
  if (!response.ok) throw new Error('该次调用的正文已滚出缓冲');
  const payload = (await response.json()) as { content?: unknown };
  return typeof payload.content === 'string' ? payload.content : '';
}

export type { DirectingMethodPreset, DirectingMethodStrength };

export type GenerationType = 'image' | 'video';
export type GenerationMode = 'generate' | 'edit' | 'regenerate';
export type GenerationStatus = 'processing' | 'completed' | 'failed';
export type AssetStatus = 'pending' | 'ready' | 'failed';
export type GenerationPhase =
  | 'queued'
  | 'optimizing'
  | 'submitting'
  | 'generating'
  | 'downloading'
  /** 本地 ffmpeg 成片后处理（电影质感 / 插帧）；插帧可能要跑几分钟。 */
  | 'post-processing'
  | 'character-waiting'
  | 'character-generating'
  | 'character-downloading'
  | 'character-extracting'
  | 'character-selecting'
  | 'character-composing'
  | 'character-audio'
  | 'character-saving'
  | 'done'
  | 'failed';

export type Capability = 'chat' | 'image' | 'video' | 'video_understanding';
export type ProbeStatus = 'available' | 'unavailable' | 'unconfigured';
export type ModelKind = 'chat' | 'image' | 'video' | 'unknown';
export type ProviderFamily = 'grok' | 'agnes' | 'autodl' | 'minimax' | 'openrouter' | 'local-z-image' | 'local-qwen-image' | 'generic';
export type PromptOptimizeMode = 'h3_context_ir' | 'h3_style' | 'legacy';
export type { StoryboardShot, StoryboardReferenceUse } from '../shared/storyboard-plan';
import type { StoryboardShot } from '../shared/storyboard-plan';
import type { StoryboardVideoInput, StoryboardVideoAnalysis } from '../shared/storyboard-video';
export type { StoryboardVideoInput, StoryboardVideoAnalysis } from '../shared/storyboard-video';

export interface StoryboardFact {
  text: string;
  confidence: 'high' | 'medium' | 'low';
}

export interface StoryboardAnalysisResponse {
  title: string;
  logline: string;
  /** Visual overview without the timed shot list; prompt is compiled from both. */
  brief: string;
  prompt: string;
  duration_seconds: number;
  aspect_ratio: string;
  subject_locks: string[];
  observed_facts: StoryboardFact[];
  shots: StoryboardShot[];
  continuity_notes: string[];
  uncertainties: string[];
}

export interface StoryboardAnalysisInput {
  image_urls: string[];
  /** Reconcile an edited prompt into a shot plan without inventing new events. */
  source_prompt?: string;
  /** Optional creative direction, such as product ad, character PV, or UI animation. */
  theme?: string;
  instruction?: string;
  duration_seconds?: number;
  aspect_ratio?: string;
  /** 省略时按目标时长和动作内容自动定镜数；传 1–12 才是用户明确指定的镜数。 */
  shot_count?: number;
}

export interface StoryboardDirectResult {
  title: string;
  logline: string;
  script: string;
  shots: StoryboardShot[];
  changes: string[];
  continuity_repairs: string[];
  uncertainties: string[];
  directing: {
    preset: DirectingMethodPreset;
    strength: DirectingMethodStrength;
    shot_reconstruction: boolean;
    narrative_reconstruction: boolean;
    ir: Record<string, unknown>;
  };
}

export interface StoryboardDirectInput {
  script: string;
  title?: string;
  logline?: string;
  theme?: string;
  image_urls?: string[];
  shot_count?: number;
  directing_method_preset: DirectingMethodPreset;
  directing_method_strength: DirectingMethodStrength;
  directing_method_shot_reconstruction?: boolean;
  directing_method_narrative_reconstruction?: boolean;
}

export interface MediaAsset {
  long_video_job_id?: string | null;
  long_video_role?: 'segment' | 'final' | null;
  long_video_segment?: number | null;
  long_video_attempt?: number | null;
  long_video_selected?: number | boolean;
  source_generation_id?: number | null;
  id: number;
  generation_id: number;
  kind: GenerationType;
  /** Prompt used to create this specific asset. */
  prompt?: string | null;
  mode?: GenerationMode | string | null;
  request_id?: string | null;
  remote_url?: string | null;
  local_path?: string | null;
  result_url?: string | null;
  mime_type?: string | null;
  duration_sec?: number | null;
  sort_order: number;
  status?: AssetStatus | string | null;
  /** Per-version progress when the upstream reports it for this slot. */
  progress?: number | null;
  /** Per-version stage: queued | generating | downloading | done | failed. */
  phase?: string | null;
  error_message?: string | null;
  original_prompt?: string | null;
  optimize_mode?: PromptOptimizeMode | string | null;
  optimize_provider?: string | null;
  input_json?: string | null;
  created_at: string;
}

export interface GenerationResponse {
  long_video?: {id:string;title:string;status:string;phase:string;seconds:number};
  id: number;
  type: GenerationType;
  mode: GenerationMode;
  prompt: string;
  status: GenerationStatus | string;
  request_id?: string | null;
  progress?: number | null;
  model?: string | null;
  aspect_ratio?: string | null;
  resolution?: string | null;
  duration?: number | null;
  n?: number | null;
  error_message?: string | null;
  error_code?: string | null;
  error_retryable?: boolean;
  phase?: GenerationPhase | string | null;
  meta_json?: string | null;
  archived_at?: string | null;
  created_at: string;
  updated_at?: string;
  assets: MediaAsset[];
  cover_url?: string | null;
  asset_count?: number;
  /**
   * Which payload the server sent: `slim` for list/poll responses (no inline
   * reference media), `full` for a hydrated record. Lets callers avoid mistaking one
   * for the other.
   */
  payload?: 'full' | 'slim';
}

export interface ImageGenerateInput {
  prompt: string;
  mode?: GenerationMode;
  model?: string;
  aspect_ratio?: string;
  resolution?: string;
  n?: number;
  image_url?: string;
  /** Model-only LoRAs for the local z-image provider. */
  loras?: Array<{ path: string; strength: number }>;
  /** Append result assets into this existing generation (detail page). */
  generation_id?: number;
  /** Rewrite Chinese / filter-prone prompts via chat before generate. Default true. */
  optimize_prompt?: boolean;
  idempotencyKey?: string;
}

export interface VideoGenerateInput {
  prompt: string;
  mode?: GenerationMode;
  model?: string;
  aspect_ratio?: string;
  duration?: number;
  resolution?: string;
  image_url?: string;
  last_frame_url?: string;
  reference_image_urls?: string[];
  reference_audio_urls?: string[];
  style_background_reference_index?: number;
  character_ids?: string[];
  seed?: number;
  video_url?: string;
  /** TiTiM 的追踪对象：引导视频里要检测 / 替换的主体类型（英文），默认 person。 */
  video_subject_to_replace?: string;
  /** Append result assets into this existing generation (detail page). */
  generation_id?: number;
  /** Rewrite Chinese / filter-prone prompts via chat before generate. Default true. */
  optimize_prompt?: boolean;
  /** AutoDL video prompt optimization strategy. */
  optimize_mode?: PromptOptimizeMode;
  /**
   * 最终提示词散文语言：`auto` 跟随源提示（默认），`en` / `zh` 显式覆盖。
   * 只改散文，机器可读标签永远英文；见 shared/h3-prompt-language.ts。
   */
  prompt_language?: H3PromptLanguage;
  /** Explicitly append a rerun based on an existing video asset. */
  regenerate_from_asset_id?: number;
  /** 镜头质感预设 id（shared/style-presets.ts）。 */
  style_preset?: string;
  /**
   * 成片后处理（本地 ffmpeg，下载落盘时就地应用）：不重新生成、不产生上游费用。
   * 与上面的「镜头质感」是两件事，见 shared/video-post-process.ts。
   */
  post_process_cinema_grade?: boolean;
  post_process_output_fps?: 24 | 48;
  /** Optional narrative/camera method layer compiled by the server for H3. */
  directing_method_preset?: DirectingMethodPreset;
  directing_method_strength?: DirectingMethodStrength;
  /** 续写标记：补充图片里末秒 12 帧分镜图的 URL，提示词内写明续写文字合同（不占 <Picture 1> 首帧）。 */
  continuation_review_sheet_url?: string;
  /** Rebuild or re-cut shots from supplied facts; defaults to true with a method. */
  directing_method_shot_reconstruction?: boolean;
  /** Reorder supplied events and information release; defaults to false. */
  directing_method_narrative_reconstruction?: boolean;
  /**
   * `minimax_h3_803` 的高速 / 高质开关；其它工作流忽略。不传按上游默认（高质）。
   * 顶部的 `model` 用来临时指定另一条 AutoDL 工作流，不传就跟随设置页绑定。
   */
  speed_mode?: 'fast' | 'quality';
  idempotencyKey?: string;
}

/** 生成栏「模型」下拉的数据源：真实 AutoDL 工作流目录 + 当前绑定。 */
export interface AutoDlWorkflowChoice {
  id: string;
  label: string;
  detail: string;
  supportsSeed: boolean;
  supportsSpeedMode: boolean;
  supportsSquare: boolean;
  resolutionTiers: string[];
  /** 该工作流需要一段引导视频（TiTi / TiTiM），提交走视频编辑。 */
  requiresGuideVideo?: boolean;
  /** 引导视频里能替换的角色数上限：TiTi 1 张、TiTiM 最多 9 张角色图。 */
  maxCharacterImages?: number;
}

export interface AutoDlVideoWorkflowResponse {
  family: string;
  bound: {
    providerId: number | null;
    providerName: string | null;
    modelId: string;
    inCatalog: boolean;
  };
  items: AutoDlWorkflowChoice[];
}

export async function getAutoDlVideoWorkflows(): Promise<AutoDlVideoWorkflowResponse> {
  const response = await fetch(`${API_BASE_URL}/api/autodl/video-workflows`);
  return parseJson(response);
}

export interface GenerationListInput {
  page?: number;
  pageSize?: number;
  type?: GenerationType | 'all';
  status?: GenerationStatus | 'all';
  query?: string;
  archived?: boolean;
}

export interface GenerationListResponse {
  items: GenerationResponse[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
}

export interface UpstreamProbe {
  status: ProbeStatus;
  checkedAt: string;
  message: string;
  latencyMs?: number;
}

export interface CapabilityBinding {
  capability: Capability;
  providerId: number | null;
  providerName: string;
  baseUrl: string;
  hasApiKey: boolean;
  modelId: string;
  /** Wire format used for chat requests; lets a relay speak Messages or Responses. */
  chatEndpoint: ChatEndpoint;
  family: ProviderFamily;
  source: 'binding' | 'env';
  configured: boolean;
}

export type ChatEndpoint = 'chat_completions' | 'anthropic_messages' | 'responses';

/** Label + path shown in the 端点格式 selector. */
export const CHAT_ENDPOINT_OPTIONS: Array<{ value: ChatEndpoint; label: string }> = [
  { value: 'anthropic_messages', label: 'Anthropic Messages (/messages)' },
  { value: 'chat_completions', label: 'Chat Completions (/chat/completions)' },
  { value: 'responses', label: 'Responses (/responses)' },
];

export interface ProviderModelInfo {
  id: string;
  kind: ModelKind;
  ownedBy?: string | null;
}

export interface ProviderModelTest {
  id: string;
  kind: ModelKind;
  status: 'available' | 'unavailable' | 'skipped';
  message: string;
  latencyMs?: number;
}

export interface ProviderDiagnostics extends UpstreamProbe {
  models: ProviderModelInfo[];
  modelTests: ProviderModelTest[];
  recommendedChatModel?: string | null;
  recommendedImageModel?: string | null;
  recommendedVideoModel?: string | null;
}

export interface ApiProvider {
  id: number;
  name: string;
  baseUrl: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  healthPath: string;
  chatEndpoint: ChatEndpoint;
  lastProbeStatus: ProbeStatus | string | null;
  lastProbeMessage: string | null;
  lastProbeLatencyMs: number | null;
  lastProbedAt: string | null;
  lastModels?: ProviderModelInfo[];
  lastModelTests?: ProviderModelTest[];
  recommendedChatModel?: string | null;
  recommendedImageModel?: string | null;
  recommendedVideoModel?: string | null;
  usedBy?: Capability[];
  createdAt: string;
  updatedAt: string;
}

export interface ApiProviderInput {
  name: string;
  baseUrl: string;
  apiKey?: string;
  healthPath?: string;
  chatEndpoint?: ChatEndpoint;
}

export interface SettingsResponse {
  providers: ApiProvider[];
  bindings: Record<Capability, CapabilityBinding>;
  defaults: Record<Capability, string>;
}

export interface HealthResponse {
  status: string;
  timestamp: string;
  local: { status: 'available'; message: string };
  upstream: UpstreamProbe;
  bindings?: Record<Capability, CapabilityBinding>;
  bindingsConfigured?: number;
  storage: {
    status: 'available' | 'warning';
    message: string;
    mediaBytes: number;
    mediaFiles: number;
    databaseBytes: number;
    orphanCount: number;
  };
}

export interface StorageStats {
  mediaBytes: number;
  mediaFiles: number;
  databaseBytes: number;
  orphanFiles: string[];
  orphanCount: number;
}

async function parseJson<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok && response.status !== 202) {
    const structured = data?.error && typeof data.error === 'object' ? data.error : null;
    const message =
      structured?.message ||
      (data && (data.error_message || (typeof data.error === 'string' ? data.error : '') || data.message)) ||
      `Request failed (${response.status})`;
    const error = new Error(typeof message === 'string' ? message : JSON.stringify(message)) as Error & {
      code?: string;
      retryable?: boolean;
    };
    error.code = structured?.code || data?.error_code;
    error.retryable = Boolean(structured?.retryable ?? data?.retryable);
    throw error;
  }
  return data as T;
}

export async function getGenerations(input: GenerationListInput = {}): Promise<GenerationListResponse> {
  const params = new URLSearchParams();
  params.set('page', String(input.page || 1));
  params.set('page_size', String(input.pageSize || 20));
  if (input.type && input.type !== 'all') params.set('type', input.type);
  if (input.status && input.status !== 'all') params.set('status', input.status);
  if (input.query?.trim()) params.set('query', input.query.trim());
  if (input.archived) params.set('archived', 'true');
  const response = await fetch(`${API_BASE_URL}/api/generations?${params.toString()}`);
  return parseJson(response);
}

export async function getGeneration(
  id: number,
  options: { includeInline?: boolean } = {},
): Promise<GenerationResponse> {
  // Opening a record needs its inline reference media for replay, so this defaults to
  // the full payload; pollers pass `includeInline: false` for the slim projection.
  const query = options.includeInline === false ? '?include_inline=0' : '';
  const response = await fetch(`${API_BASE_URL}/api/generations/${id}${query}`);
  return parseJson(response);
}

export async function refreshGeneration(
  id: number,
  waitUntilDone = false,
  options: { assetId?: number; includeInline?: boolean } = {},
): Promise<GenerationResponse & {
  download_retry?: { recovered: number; attempted: number; errors: string[] };
  recovery?: 'request_id' | 'remote_url';
}> {
  // The gallery polls this every three seconds, so it stays slim unless the caller
  // needs a hydrated record back (the detail view's own refresh does).
  const response = await fetch(`${API_BASE_URL}/api/generations/${id}/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      waitUntilDone,
      ...(options.assetId != null ? { assetId: options.assetId } : {}),
      ...(options.includeInline === true ? { include_inline: true } : {}),
    }),
  });
  return parseJson(response);
}

export async function generateScenePrompt(name: string, description: string): Promise<string> {
  const result = await parseJson<{ optimized: string }>(await fetch(`${API_BASE_URL}/api/optimize-prompt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'image', mode: 'generate', prompt: [
      '生成一张用于 MV 拍摄的固定场景参考图，单幅完整环境画面，保留以下地点的空间布局、材质、光线和关键陈设。',
      '空场景，无人物，无字幕、标题、水印或分格，不添加人物动作。',
      `场景名称：${name.trim()}`, `场景描述：${description.trim()}`,
    ].join('\n') }),
  }));
  return result.optimized;
}

export async function generateImage(input: ImageGenerateInput): Promise<GenerationResponse> {
  const { idempotencyKey, ...payload } = input;
  const response = await fetch(`${API_BASE_URL}/api/generate/image`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: JSON.stringify(payload),
  });
  return parseJson(response);
}

export async function generateVideo(input: VideoGenerateInput): Promise<GenerationResponse> {
  const { idempotencyKey, ...payload } = input;
  const response = await fetch(`${API_BASE_URL}/api/generate/video`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: JSON.stringify(payload),
  });
  return parseJson(response);
}

export interface ContinuationPreviewResponse {
  mode: VideoContinuationMode;
  url: string | null;
  width: number;
  height: number;
  stamped: boolean;
  labels: string[];
}

/** 本地抽帧预览（不调用模型、不产生费用）。 */
export async function previewVideoContinuation(input: {
  asset_id: number;
  continuation_mode: VideoContinuationMode;
}): Promise<ContinuationPreviewResponse> {
  const response = await fetch(`${API_BASE_URL}/api/video-continuation/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson(response);
}

export interface VideoRegenerationInput {
  generationId: number;
  assetId: number;
  /** 仅当源视频太大（>40MB）需要走公网时才传；不传则内联本机已下载的视频。 */
  baseVideoUrl?: string;
}

export interface VideoRegenerationResponse extends GenerationResponse {
  regeneration?: { mode: 'base_video'; source_asset_id: number; task_id: string; base_video: string };
}

/**
 * MiniMax 官方 H3 的 768P → 2K 提升：把这条视频连同当时送入模型的提示词和素材原样
 * 重发给官方再生成接口，在同一个 generation 下追加一条新视频资源，旧视频保持不变。
 */
export async function regenerateVideo(
  input: VideoRegenerationInput,
): Promise<VideoRegenerationResponse> {
  const response = await fetch(
    `${API_BASE_URL}/api/generations/${input.generationId}/video-regeneration`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        asset_id: input.assetId,
        ...(input.baseVideoUrl ? { base_video_url: input.baseVideoUrl } : {}),
      }),
    },
  );
  return parseJson(response);
}

export async function analyzeStoryboard(input: StoryboardAnalysisInput): Promise<StoryboardAnalysisResponse> {
  const response = await fetch(`${API_BASE_URL}/api/storyboard/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson(response);
}

export interface StoryboardVideoPlanResponse {
  plan: StoryboardAnalysisResponse;
  reference_images: string[];
  reference_labels: string[];
}

export async function analyzeStoryboardVideo(input: StoryboardVideoInput): Promise<StoryboardVideoAnalysis> {
  return parseJson(await fetch(`${API_BASE_URL}/api/storyboard/video/analyze`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }));
}

export async function compileStoryboardVideo(id: number, input: { confirmed?: boolean; corrections?: string; source_prompt?: string }): Promise<StoryboardVideoPlanResponse> {
  return parseJson(await fetch(`${API_BASE_URL}/api/storyboard/video/${id}/plan`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }));
}

export interface StoryboardImageInput {
  prompt: string;
  image_url: string;
  shot_count: number;
  reference_count: number;
  idempotencyKey: string;
}

export async function generateStoryboardImage(input: StoryboardImageInput): Promise<GenerationResponse> {
  const { idempotencyKey, ...payload } = input;
  const response = await fetch(`${API_BASE_URL}/api/storyboard/image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(payload),
  });
  return parseJson(response);
}

export async function directStoryboard(input: StoryboardDirectInput): Promise<StoryboardDirectResult> {
  const response = await fetch(`${API_BASE_URL}/api/storyboard/direct`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson(response);
}

export async function waitForGeneration(
  id: number,
  options: { intervalMs?: number; timeoutMs?: number; onUpdate?: (item: GenerationResponse) => void } = {},
): Promise<GenerationResponse> {
  const intervalMs = options.intervalMs ?? 3000;
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
  const started = Date.now();

  while (Date.now() - started < timeoutMs) {
    let item: GenerationResponse;
    try {
      // Slim reads: this loop polls for minutes, and the full record carries the
      // inline reference media (tens of megabytes per record).
      item = await getGeneration(id, { includeInline: false });
      if (item.status === 'processing') {
        try {
          item = await refreshGeneration(id, false);
        } catch {
          // keep GET result
        }
      }
    } catch {
      item = await getGeneration(id, { includeInline: false });
    }
    options.onUpdate?.(item);
    if (item.status === 'completed' || item.status === 'failed') return item;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error('Timed out waiting for generation to finish');
}

export async function checkHealth(force = false): Promise<HealthResponse> {
  const response = await fetch(`${API_BASE_URL}/health${force ? '?probe=1' : ''}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  });
  return parseJson(response);
}

export async function setGenerationArchived(id: number, archived: boolean) {
  const response = await fetch(`${API_BASE_URL}/api/generations/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived }),
  });
  return parseJson<GenerationResponse>(response);
}

export async function deleteGeneration(id: number, deleteMedia = true) {
  const response = await fetch(
    `${API_BASE_URL}/api/generations/${id}?delete_media=${deleteMedia ? 'true' : 'false'}`,
    { method: 'DELETE' },
  );
  return parseJson<{ deleted: boolean; generationId: number; deletedFiles: number }>(response);
}

/** Delete one media asset. If it was the last asset, the generation is removed too. */
export async function deleteAsset(generationId: number, assetId: number, deleteMedia = true) {
  const response = await fetch(
    `${API_BASE_URL}/api/generations/${generationId}/assets/${assetId}?delete_media=${deleteMedia ? 'true' : 'false'}`,
    { method: 'DELETE' },
  );
  return parseJson<{
    deleted: boolean;
    assetId: number;
    generationId: number;
    generationDeleted: boolean;
    deletedFiles: number;
    generation?: GenerationResponse | null;
  }>(response);
}

export async function getStorageStats() {
  const response = await fetch(`${API_BASE_URL}/api/storage`);
  return parseJson<StorageStats>(response);
}

export async function cleanupStorage(confirm = false) {
  const response = await fetch(`${API_BASE_URL}/api/storage/cleanup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm }),
  });
  return parseJson<{
    dryRun: boolean;
    orphanFiles?: string[];
    orphanCount?: number;
    deleted?: string[];
    deletedCount?: number;
  }>(response);
}

export async function getSettings() {
  const response = await fetch(`${API_BASE_URL}/api/settings`);
  return parseJson<SettingsResponse>(response);
}

export async function createProvider(input: ApiProviderInput) {
  const response = await fetch(`${API_BASE_URL}/api/providers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson<ApiProvider>(response);
}

export async function updateProvider(id: number, input: Partial<ApiProviderInput>) {
  const response = await fetch(`${API_BASE_URL}/api/providers/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson<ApiProvider>(response);
}

export async function deleteProvider(id: number) {
  const response = await fetch(`${API_BASE_URL}/api/providers/${id}`, {
    method: 'DELETE',
  });
  return parseJson<{
    deleted: boolean;
    providerId: number;
    bindings: Record<Capability, CapabilityBinding>;
  }>(response);
}

export async function saveCapabilityBinding(
  capability: Capability,
  input: { providerId: number | null; modelId: string },
) {
  const response = await fetch(`${API_BASE_URL}/api/settings/bindings/${capability}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson<{
    binding: CapabilityBinding;
    bindings: Record<Capability, CapabilityBinding>;
  }>(response);
}

export async function testCapabilityBinding(
  capability: Capability,
  input: {
    providerId?: number | null;
    modelId?: string;
    baseUrl?: string;
    apiKey?: string;
    healthPath?: string;
    /** Test only `modelId` instead of every catalog chat model. */
    onlyModel?: boolean;
  } = {},
) {
  const response = await fetch(`${API_BASE_URL}/api/settings/bindings/${capability}/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson<{
    capability: Capability;
    probe: UpstreamProbe;
    diagnostics: ProviderDiagnostics;
    binding: CapabilityBinding;
    provider: ApiProvider | null;
  }>(response);
}

export async function testProviderDraft(input: {
  baseUrl: string;
  apiKey?: string;
  healthPath?: string;
  providerId?: number;
  capability?: Capability;
  modelId?: string;
}) {
  const response = await fetch(`${API_BASE_URL}/api/providers/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson<{
    provider: ApiProvider | null;
    probe: UpstreamProbe;
    diagnostics: ProviderDiagnostics;
  }>(response);
}

// ---------------------------------------------------------------------------
// Agent 会话（P0 后端 / P1 面板共用契约）
//
// 消息在库里是 `content_json` 字符串（URL only，永不存 base64），这里统一解析成
// 渲染形态：user / assistant / tool_result 三种 role，tool_result 通过 toolCallId
// 归并到对应的工具卡片上，不单独占用一条消息位置。
// ---------------------------------------------------------------------------

export type AgentSessionStatus = 'active' | 'running' | 'failed' | 'interrupted';
export type AgentTurnStatus = 'completed' | 'budget_exhausted' | 'cancelled' | 'failed';

export interface AgentToolCallView {
  id: string;
  name: string;
  /** 模型原始参数，字符串化的 JSON。 */
  arguments: string;
}

export type AgentMessageView =
  | { role: 'user'; text: string; images?: string[] }
  | { role: 'assistant'; text: string; toolCalls: AgentToolCallView[] }
  | { role: 'tool_result'; toolCallId: string; name: string; content: string; isError?: boolean };

export interface AgentSessionSummary {
  id: number;
  title: string | null;
  status: AgentSessionStatus | string;
  model: string | null;
  meta_json?: string | null;
  created_at: string;
  updated_at: string;
}

/** 库里的一行消息；`content_json` 需经 `parseAgentMessageRow` 解析。 */
export interface AgentMessageRow {
  id: number;
  session_id: number;
  role: string;
  content_json: string;
  meta_json: string | null;
  created_at: string;
}

export interface AgentSessionDetail extends AgentSessionSummary {
  messages: AgentMessageRow[];
}

export interface AgentToolDirectoryEntry {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AgentStepRecord {
  kind: 'assistant' | 'tool_call' | 'tool_result';
  text?: string;
  toolCall?: AgentToolCallView;
  result?: unknown;
  isError?: boolean;
  errorMessage?: string;
  usage?: { promptTokens?: number; completionTokens?: number; reasoningTokens?: number };
  model?: string;
  durationMs?: number;
}

export interface AgentTurnInput {
  text: string;
  /** 本机 /media/ URL、http(s) URL，或本地文件选择的 data URI（服务端落盘为 media/refs）。 */
  images?: string[];
  maxRounds?: number;
  maxToolCalls?: number;
}

export interface AgentTurnResponse {
  session_id: number;
  status: AgentTurnStatus;
  error_message?: string;
  messages: AgentMessageRow[];
  steps: AgentStepRecord[];
  usage: { promptTokens: number; completionTokens: number; reasoningTokens: number };
}

/** 解析一行消息；形态不符时返回 null，由调用方跳过。 */
export function parseAgentMessageRow(row: AgentMessageRow): AgentMessageView | null {
  let content: unknown;
  try {
    content = JSON.parse(row.content_json);
  } catch {
    return null;
  }
  if (!content || typeof content !== 'object' || Array.isArray(content)) return null;
  const record = content as Record<string, unknown>;

  if (row.role === 'user') {
    const images = Array.isArray(record.images)
      ? record.images.filter((item): item is string => typeof item === 'string')
      : [];
    return {
      role: 'user',
      text: typeof record.text === 'string' ? record.text : '',
      ...(images.length ? { images } : {}),
    };
  }
  if (row.role === 'assistant') {
    const rawCalls = Array.isArray(record.toolCalls) ? record.toolCalls : [];
    const toolCalls = rawCalls
      .map((call) => {
        const item = call as { id?: unknown; name?: unknown; arguments?: unknown };
        if (typeof item.id !== 'string' || typeof item.name !== 'string') return null;
        return {
          id: item.id,
          name: item.name,
          arguments:
            typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
        } satisfies AgentToolCallView;
      })
      .filter((call): call is AgentToolCallView => call !== null);
    return { role: 'assistant', text: typeof record.text === 'string' ? record.text : '', toolCalls };
  }
  if (row.role === 'tool_result') {
    if (typeof record.toolCallId !== 'string' || typeof record.name !== 'string') return null;
    return {
      role: 'tool_result',
      toolCallId: record.toolCallId,
      name: record.name,
      content: typeof record.content === 'string' ? record.content : '',
      ...(record.isError === true ? { isError: true } : {}),
    };
  }
  return null;
}

/** 解析会话详情里的全部消息，跳过无法识别的行。 */
export function parseAgentMessages(rows: AgentMessageRow[] | undefined): AgentMessageView[] {
  if (!Array.isArray(rows)) return [];
  const messages: AgentMessageView[] = [];
  for (const row of rows) {
    const message = parseAgentMessageRow(row);
    if (message) messages.push(message);
  }
  return messages;
}

export async function listAgentTools(): Promise<AgentToolDirectoryEntry[]> {
  const response = await fetch(`${API_BASE_URL}/api/agent/tools`);
  const data = await parseJson<{ tools?: AgentToolDirectoryEntry[] }>(response);
  return Array.isArray(data.tools) ? data.tools : [];
}

export async function listAgentSessions(limit = 50): Promise<AgentSessionSummary[]> {
  const response = await fetch(`${API_BASE_URL}/api/agent/sessions?limit=${limit}`);
  const data = await parseJson<{ items?: AgentSessionSummary[] }>(response);
  return Array.isArray(data.items) ? data.items : [];
}

export async function createAgentSession(title?: string): Promise<AgentSessionSummary> {
  const response = await fetch(`${API_BASE_URL}/api/agent/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(title ? { title } : {}),
  });
  return parseJson(response);
}

export async function getAgentSession(id: number): Promise<AgentSessionDetail> {
  const response = await fetch(`${API_BASE_URL}/api/agent/sessions/${id}`);
  return parseJson(response);
}

export async function runAgentTurn(sessionId: number, input: AgentTurnInput): Promise<AgentTurnResponse> {
  const response = await fetch(`${API_BASE_URL}/api/agent/sessions/${sessionId}/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: input.text,
      ...(input.images?.length ? { images: input.images } : {}),
      ...(input.maxRounds ? { max_rounds: input.maxRounds } : {}),
      ...(input.maxToolCalls ? { max_tool_calls: input.maxToolCalls } : {}),
    }),
  });
  return parseJson(response);
}

/** 中止运行中的 turn；已提交到上游的生成任务不撤回（对齐 P0 语义）。 */
export async function cancelAgentTurn(sessionId: number) {
  const response = await fetch(`${API_BASE_URL}/api/agent/sessions/${sessionId}/cancel`, {
    method: 'POST',
  });
  return parseJson<{ cancelled: boolean; running: boolean }>(response);
}

export async function deleteAgentSession(sessionId: number) {
  const response = await fetch(`${API_BASE_URL}/api/agent/sessions/${sessionId}`, {
    method: 'DELETE',
  });
  return parseJson<{ deleted: boolean; id: number }>(response);
}

// ---------------------------------------------------------------------------
// vchat：带视频的 Agent 会话
//
// 现有 chat 走 JSON，附件是 data URI 图片——视频既装不进这个通道（base64 膨胀 +
// body 上限），模型也吃不下视频本体。vchat 因此拆成两步：先用**原始字节**把视频
// 落到本机 media，再把上传返回的 `url`（/media/...）作为 `videos` 随消息发出，
// 由服务端抽帧成图片 + 实测时间事实交给模型。
// 会话存储、工具循环与 /api/agent/sessions 完全共用，所以新建/列出/读取/删除
// 继续用上面那几个 agent 会话函数。
// ---------------------------------------------------------------------------

/** ffprobe 实测的容器事实；服务端读不到就不给值，前端不补。 */
export interface VchatVideoProbe {
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string | null;
  /** 少数服务端版本会带上；缺失时按「有视频流」处理。 */
  hasVideo?: boolean;
  hasAudio: boolean;
  audioCodec: string | null;
  audioChannels: number | null;
}

/** 音轨事实：存在音轨不等于模型听过内容，前端只如实展示。 */
export interface VchatAudioTrack {
  status: 'present' | 'absent';
  codec: string | null;
  channels: number | null;
}

export interface VchatUploadResult {
  /** 本机地址 `/media/refs/<sha256>.<ext>`；后续 turn 的 `videos` 就用它。 */
  url: string;
  /** 绝对地址，直接喂给 `<video src>`。 */
  absolute_url: string;
  sha256: string;
  bytes: number;
  probe: VchatVideoProbe;
  audio: VchatAudioTrack;
}

export interface VchatTurnInput {
  text: string;
  /**
   * 上传返回的 `url`，最多 3 个。服务端每一轮都会对随消息发来的视频重新抽帧，
   * 所以调用方应只在首次把视频交给模型时附带，避免重复的抽帧与 token 开销。
   */
  videos?: string[];
}

/**
 * 上传一段视频：请求体是**原始字节**（不是 JSON、不是 multipart），
 * `Content-Type` 用文件自身的类型。服务端落成内容寻址的 `media/refs/<sha256>` 文件，
 * 并用 ffprobe 实测校验；不是真视频会在这一步被挡下，且不留垃圾文件。
 *
 * 失败时抛出的 Error 已带服务端错误码与原文消息（`VCHAT_UPLOAD_EMPTY`、
 * `VIDEO_UNREADABLE`、`VCHAT_VIDEO_TOO_LARGE` 等），调用方原样展示即可；
 * 前端不设自己的体积上限，由服务端说了算。
 */
export async function uploadVchatVideo(file: File): Promise<VchatUploadResult> {
  // 浏览器给不出 type（例如从磁盘拖入的 .mkv）时退到 octet-stream：服务端两种都收，
  // 并会按字节嗅探容器来定扩展名。
  const contentType = file.type.startsWith('video/') ? file.type : 'application/octet-stream';
  const response = await fetch(`${API_BASE_URL}/api/vchat/uploads`, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: file,
  });
  return parseJson<VchatUploadResult>(response);
}

/**
 * 跑一轮 vchat：与 agent turn 是同一条工具循环，区别只是附件准备（视频落盘 + 抽帧）。
 * 返回体与 `runAgentTurn` 一致；`steps` 里的 `tool_result` **不带工具名**，需要按
 * `tool_call → tool_result` 的先后顺序配对才能知道结果属于哪个工具。
 */
export async function runVchatTurn(
  sessionId: number,
  input: VchatTurnInput,
): Promise<AgentTurnResponse> {
  const response = await fetch(`${API_BASE_URL}/api/vchat/sessions/${sessionId}/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: input.text,
      ...(input.videos?.length ? { videos: input.videos } : {}),
    }),
  });
  return parseJson(response);
}

/** 中止运行中的 vchat turn；已提交到上游的生成任务不撤回（对齐 agent 语义）。 */
export async function cancelVchatTurn(sessionId: number) {
  const response = await fetch(`${API_BASE_URL}/api/vchat/sessions/${sessionId}/cancel`, {
    method: 'POST',
  });
  return parseJson<{ cancelled: boolean; running: boolean }>(response);
}

/** 人物库一页：items 是本页条目，total 是符合条件的总数（含未加载的部分）。 */
export interface CharacterProfilePage { items: CharacterProfile[]; total: number; limit: number; offset: number }
export interface CharacterProfileQuery { includeArchived?: boolean; query?: string; ids?: string[]; limit?: number; offset?: number }
/**
 * 人物库列表：服务端分页 + 服务端搜索。
 * `total` 必须显示出来——早先接口固定只回 100 条，界面上第 101 个人物等于不存在。
 * 旧调用方式（传布尔值表示包含停用原型）继续有效。
 */
export async function listCharacterProfiles(options: boolean | CharacterProfileQuery = {}) {
  const input: CharacterProfileQuery = typeof options === 'boolean' ? { includeArchived: options } : options;
  const params = new URLSearchParams();
  if (input.includeArchived) params.set('archived', 'true');
  const query = input.query?.trim();
  if (query) params.set('q', query);
  if (input.ids?.length) params.set('ids', input.ids.join(','));
  if (input.limit != null) params.set('limit', String(input.limit));
  if (input.offset) params.set('offset', String(input.offset));
  const suffix = params.toString();
  return parseJson<CharacterProfilePage>(await fetch(`${API_BASE_URL}/api/character-profiles${suffix ? `?${suffix}` : ''}`));
}
export async function saveCharacterProfile(input: Partial<CharacterProfileInput>, id?: string) {
  return parseJson<CharacterProfile>(await fetch(`${API_BASE_URL}/api/character-profiles${id ? `/${encodeURIComponent(id)}` : ''}`, { method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }));
}
/** 人物库里全部已用名字（含停用），供「随机姓名」避开重名。 */
export async function listCharacterProfileNames() {
  return parseJson<{ names: string[] }>(await fetch(`${API_BASE_URL}/api/character-profiles/names`));
}
/**
 * 三视图由图片引擎和视频生成素材引擎组成，视频生成素材是默认项；均不依赖普通图片绑定。
 * 不可用项带原因，界面直接禁用。
 */
export async function listTurnaroundEngines() {
  return parseJson<{ default: string; engines: TurnaroundEngineOption[] }>(await fetch(`${API_BASE_URL}/api/character-profiles/turnaround-engines`));
}
export async function deleteCharacterProfile(id: string) {
  return parseJson<CharacterProfile>(await fetch(`${API_BASE_URL}/api/character-profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}
/**
 * 用原型现有参考图生成三视图。返回的是已提交的图片 generation；
 * 生成完成后服务端会把结果回填成该原型的参考图。
 *
 * `engine` 省略时使用视频生成素材三视图；图片引擎需显式传入。
 */
export async function generateCharacterTurnaround(id: string, idempotencyKey: string, engine?: string) {
  return parseJson<{ generationId: number; profileId: string; name: string }>(await fetch(`${API_BASE_URL}/api/character-profiles/${encodeURIComponent(id)}/turnaround`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(engine ? { engine } : {}) }));
}
/** 失败任务原地重新生成视频：同一个任务号、沿用原引擎，提交新的上游视频并替换旧结果。 */
export async function regenerateCharacterTurnaround(id: string, generationId: number, idempotencyKey = crypto.randomUUID()) {
  return parseJson<{ generationId: number; profileId: string; name: string }>(await fetch(`${API_BASE_URL}/api/character-profiles/${encodeURIComponent(id)}/turnaround/${generationId}/regenerate`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }, body: '{}' }));
}

export async function getCharacterTurnaround(id: string) {
  return parseJson<{ generation: GenerationResponse | null }>(await fetch(`${API_BASE_URL}/api/character-profiles/${encodeURIComponent(id)}/turnaround`));
}
export async function continueCharacterTurnaround(id: string, generationId: number) {
  return parseJson<{ generationId: number; profileId: string; name: string }>(await fetch(`${API_BASE_URL}/api/character-profiles/${encodeURIComponent(id)}/turnaround/${generationId}/process`, { method: 'POST' }));
}
/** 视频三视图已完成但选帧不对时重跑后处理：同一段视频，不再提交视频生成。 */
export async function getCharacterVideoTasks(input: { page?: number; status?: string; query?: string } = {}) {
  const params = new URLSearchParams({ page: String(input.page || 1) });
  if (input.status && input.status !== 'all') params.set('status', input.status);
  if (input.query) params.set('q', input.query);
  return parseJson<CharacterVideoTaskList>(await fetch(`${API_BASE_URL}/api/character-video-tasks?${params}`));
}
export async function getCharacterVideoTask(id: number) {
  return parseJson<CharacterVideoTask>(await fetch(`${API_BASE_URL}/api/character-video-tasks/${id}`));
}

/** 任务进度页「普通视频」：普通视频生成/编辑的轻量投影，不含三视图与长视频分镜。 */
export async function getVideoTasks(input: { page?: number; status?: string; query?: string } = {}) {
  const params = new URLSearchParams({ page: String(input.page || 1) });
  if (input.status && input.status !== 'all') params.set('status', input.status);
  if (input.query) params.set('q', input.query);
  return parseJson<VideoTaskList>(await fetch(`${API_BASE_URL}/api/video-tasks?${params}`));
}
export async function getVideoTask(id: number) {
  return parseJson<VideoTask>(await fetch(`${API_BASE_URL}/api/video-tasks/${id}`));
}

/**
 * 按指定失败版本保存的原稿与参数原地重跑：复位那个版本，不新增版本号。
 */
export async function retryVideoTask(id: number, assetId: number, idempotencyKey = crypto.randomUUID()) {
  return parseJson<GenerationResponse & { retried?: true; message?: string }>(await fetch(`${API_BASE_URL}/api/video-tasks/${id}/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ assetId }),
  }));
}

/** 断网打断轮询后复查上游：只拿已保存的任务号问一次状态，不提交新任务、不重复计费。 */
export async function recheckCharacterTurnaround(id: string, generationId: number) {
  return parseJson<{ generationId: number; profileId: string; name: string; state: 'pending' | 'completed-upstream' | 'confirmed-failed' | 'downloaded'; message: string }>(await fetch(`${API_BASE_URL}/api/character-profiles/${encodeURIComponent(id)}/turnaround/${generationId}/recheck`, { method: 'POST' }));
}

export async function reselectCharacterTurnaround(id: string, generationId: number) {
  return parseJson<{ generationId: number; profileId: string; name: string }>(await fetch(`${API_BASE_URL}/api/character-profiles/${encodeURIComponent(id)}/turnaround/${generationId}/reselect`, { method: 'POST' }));
}

export async function analyzeCharacterProfileImage(imageUrl: string) {
  return parseJson<{ name: string; description: string; notes: string }>(await fetch(`${API_BASE_URL}/api/character-profiles/analyze-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_url: imageUrl }),
  }));
}

export interface CharacterFromImageResult {
  profile: CharacterProfile;
  notes: string;
  /** 本次一起分析的图片张数；大于 1 时参考图是服务端拼好的多视角图。 */
  imageCount?: number;
  generationId: number | null;
  turnaround_error: { code: string; message: string } | null;
}
export async function createCharacterProfileFromImage(
  input: { imageUrls: string[]; name?: string; customDescription?: string; generateTurnaround?: boolean; engine?: string },
  idempotencyKey: string,
) {
  return parseJson<CharacterFromImageResult>(await fetch(`${API_BASE_URL}/api/character-profiles/from-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ image_urls: input.imageUrls, name: input.name, ...(input.customDescription?.trim() ? { custom_description: input.customDescription.trim() } : {}), generate_turnaround: input.generateTurnaround === true, ...(input.engine ? { engine: input.engine } : {}) }),
  }));
}

export interface CharacterFromVideoResult {
  profile: CharacterProfile;
  source: { video_url: string; kind: 'media' | 'url' | 'inline'; duration_seconds: number; width: number; height: number };
  frames: number;
  kept: number[];
  language: string;
  notes: string;
  sheet: { columns: number; rows: number; width: number; height: number };
  turnaround_sheet: { crop: { x: number; y: number; w: number; h: number }; columns: number; rows: number; width: number; height: number } | null;
  observation_notes: string[];
  generationId: number | null;
  turnaround_error: { code: string; message: string } | null;
}

export interface CharacterVideoFrameCandidate {
  index: number;
  ptsSeconds: number;
  ptsExact: boolean;
  dataUrl: string;
}

export interface CharacterVideoFrames {
  frames: CharacterVideoFrameCandidate[];
  durationSeconds: number;
  width: number;
  height: number;
  notes: string[];
}

/**
 * 只抽候选帧，不认人、不建档、不调用模型。用户先看到画面并自己勾选，
 * 再把帧号交给 `createCharacterProfileFromVideo`；确认时会按同样的抽帧数重新抽帧。
 */
export async function extractCharacterVideoFrames(
  input: { videoUrl: string; frameLimit?: number },
  idempotencyKey: string,
) {
  return parseJson<CharacterVideoFrames>(await fetch(`${API_BASE_URL}/api/character-profiles/from-video/frames`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({
      video_url: input.videoUrl,
      ...(input.frameLimit != null ? { frame_limit: input.frameLimit } : {}),
    }),
  }));
}

/**
 * 从一段视频建立人物原型：服务端抽帧 → 认出人物（名称、语言、描述、选帧）
 * → 把选中的帧拼成参考图 → 建档。`generate_turnaround` 默认 true，会顺手把
 * 三视图也提交掉（要花钱），关掉就只建档。
 *
 * 视频必须先走 `uploadVchatVideo` 落盘，这里只收它的 `url`：服务端不接受
 * 前端直接把几十 MB 的视频塞进 JSON。
 */
export async function createCharacterProfileFromVideo(
  input: { videoUrl: string; frameLimit?: number; frames?: number[]; frameTimes?: number[]; name?: string; customDescription?: string; generateTurnaround?: boolean; engine?: string },
  idempotencyKey: string,
) {
  return parseJson<CharacterFromVideoResult>(await fetch(`${API_BASE_URL}/api/character-profiles/from-video`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({
      video_url: input.videoUrl,
      ...(input.frameLimit != null ? { frame_limit: input.frameLimit } : {}),
      ...(input.frames !== undefined ? { frames: input.frames } : {}),
      ...(input.frameTimes !== undefined ? { frame_times: input.frameTimes } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.customDescription?.trim() ? { custom_description: input.customDescription.trim() } : {}),
      ...(input.generateTurnaround === false ? { generate_turnaround: false } : {}),
      ...(input.engine ? { engine: input.engine } : {}),
    }),
  }));
}

export async function listSceneProfiles() {
  return parseJson<{ items: SceneProfile[] }>(await fetch(`${API_BASE_URL}/api/scene-profiles`));
}
export async function saveSceneProfile(input: SceneProfileInput, id?: string) {
  return parseJson<SceneProfile>(await fetch(`${API_BASE_URL}/api/scene-profiles${id ? `/${encodeURIComponent(id)}` : ''}`, {
    method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }));
}
export async function deleteSceneProfile(id: string) {
  return parseJson<{ id: string }>(await fetch(`${API_BASE_URL}/api/scene-profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}
/**
 * 生成五区场景模型图。返回的是已提交的图片 generation；
 * 生成完成后服务端把结果回填成该场景的 `modelImageUrl`（不替换氛围图）。
 * 同一场景已有在跑的生成时，服务端直接复用那条任务并标 `reused`。
 */
export async function generateSceneModel(id: string, idempotencyKey: string) {
  return parseJson<{ generationId: number; sceneId: string; name: string; reused: boolean }>(await fetch(`${API_BASE_URL}/api/scene-profiles/${encodeURIComponent(id)}/model`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }, body: '{}',
  }));
}
export async function getSceneModel(id: string) {
  return parseJson<{ generation: GenerationResponse | null }>(await fetch(`${API_BASE_URL}/api/scene-profiles/${encodeURIComponent(id)}/model`));
}
export async function bindLongVideoScene(id: string, sceneId: string, profileId: string) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}/scenes`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sceneId, profileId }),
  }));
}

export async function listLongVideoJobs() {
  return parseJson<{ items: LongVideoSummary[] }>(await fetch(`${API_BASE_URL}/api/long-video/jobs`));
}
export async function getLongVideoJob(id: string) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}`));
}
export async function createLongVideoJob(input: LongVideoCreateInput, idempotencyKey: string) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input),
  }));
}
export async function updateLongVideoSettings(id: string, input: LongVideoSettingsUpdate, idempotencyKey?: string) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}/settings`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) }, body: JSON.stringify(input),
  }));
}
export async function estimateLongVideoDuration(prompt: string, jobId?: string) {
  return parseJson<LongVideoDurationEstimate>(await fetch(`${API_BASE_URL}/api/long-video/estimate-duration`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, jobId }),
  }));
}
export async function renameLongVideoJob(id: string, title: string) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }),
  }));
}
export async function deleteLongVideoJob(id: string) {
  return parseJson<{ id: string; title: string }>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}
export async function redoLongVideoJob(id: string, idempotencyKey: string) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}/redo`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }, body: '{}',
  }));
}
export async function branchLongVideoJob(id: string, index: number, idempotencyKey: string) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}/branch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ index }),
  }));
}
export async function previewLongVideoSeam(id: string, index: number) {
  return parseJson<LongVideoSeamPreview>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}/seam-preview`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ index }),
  }));
}
export async function updateLongVideoSegment(id: string, index: number, input: LongVideoSegmentUpdate) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}/segments/${index}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }));
}
export async function bindLongVideoCharacter(id: string, characterId: string) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}/characters`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ characterId }),
  }));
}
export async function actOnLongVideoJob(id: string, action: 'resume' | 'pause' | 'accept' | 'retry' | 'retry-plan' | 'assemble' | 'attach' | 'check-storyboard', input: { index?: number; assetId?: number; manualReviewReason?: string; expectedAttempt?: number } = {}) {
  return parseJson<LongVideoJob>(await fetch(`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(id)}/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }));
}

// ---------------------------------------------------------------------------
// Music video workspace
// ---------------------------------------------------------------------------

export interface MvJobSummary {
  id: number;
  title: string | null;
  status: string;
  source_filename: string | null;
  source_duration_seconds: number;
  production_timeline_seconds: number;
  discarded_tail_seconds: number;
  segment_count: number;
  master_url: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
}

export interface MvLyricLineView {
  index: number;
  text: string;
  translation: string;
}

export interface MvRecurringGroupView {
  id: string;
  label: string;
  length: number;
  occurrences: number;
  ranges: { start: number; end: number }[];
}

export interface MvSongSectionView {
  id: string;
  label: string;
  kind: 'verse' | 'chorus';
  occurrence: number;
  lineStart: number;
  lineEnd: number;
  lineCount: number;
}

export interface MvConceptView {
  title: string;
  logline: string;
  visual_world: string;
  characters: { name: string; description: string }[];
  style_lead: string;
  notes: string[];
}

export interface MvSegmentBeatView {
  segment_id: string;
  section_label: string;
  visual: string;
  action: string;
  camera: string;
  lyric_focus: string;
  continuity: string;
}

export interface MvAsrCheckView {
  verdict: 'pass' | 'fail';
  reasons: string[];
  offset_seconds: number | null;
  expected_onset: number | null;
  actual_onset: number | null;
  keyword_coverage: number | null;
  text_similarity: number | null;
  attempt: number;
  generation_id: number | null;
  heard_text: string;
  checked_at: string;
}

export interface MvSegmentCuesView {
  first_vocal_seconds: number | null;
  vocal_windows: { start: number; end: number }[];
  silence_windows: { start: number; end: number }[];
  expected_text: string;
  asr_text: string;
  asr_provider?: string | null;
  asr_warning?: string | null;
  lines: {
    text: string;
    asr_text: string;
    start: number;
    end: number;
    straddles: boolean;
    original_text?: string;
    continues_from_previous?: boolean;
    continues_to_next?: boolean;
    words?: { text: string; start: number; end: number; matched: boolean; estimated: boolean }[];
  }[];
}

export interface MvSegmentView {
  segment_id: string;
  position: number;
  start_seconds: number;
  end_seconds: number;
  duration_seconds: number;
  local_range: string | null;
  audio_url: string | null;
  predicted_frame_count: number;
  predicted_output_seconds: number;
  status: string;
  generation_id: number | null;
  video_url: string | null;
  video_status: string | null;
  generation: {
    id: number;
    status: string;
    phase: string | null;
    error_message: string | null;
  } | null;
  beat: MvSegmentBeatView | null;
  submitted_prompt: string | null;
  asr_check: MvAsrCheckView | null;
  cues: MvSegmentCuesView | null;
  lyrics: {
    text: string;
    translation: string;
    section_labels: string[];
    section_id: string | null;
    line_count: number;
  } | null;
}

export interface MvJob {
  manual_boundaries?: number[] | null;
  id: number;
  title: string | null;
  status: string;
  source: { filename: string | null; duration_seconds: number };
  master: { path: string; url: string | null; sample_rate: number; channels: number };
  timeline: {
    production_timeline_seconds: number;
    discarded_tail_seconds: number;
    tail_discard_authorized: boolean;
    segment_count: number;
  };
  aspect_ratio: string | null;
  resolution: string | null;
  concept: MvConceptView | null;
  character_ids: string[];
  character_bindings: (string | null)[];
  lead_singer_ids: string[];
  scenes: { id: string; name: string; description: string; imageUrl?: string }[];
  intro_offset_seconds: number;
  outro_offset_seconds: number;
  continuation_mode: VideoContinuationMode;
  assembly: {
    path: string;
    url: string;
    segment_count: number;
    duration_seconds: number;
    created_at: string;
  } | null;
  auto_verify: boolean;
  max_verify_attempts: number;
  asr: {
    duration: number;
    model: string;
    created_at: string;
    line_count: number;
    lines: { text: string; start: number; end: number }[];
  } | null;
  lyrics: {
    raw: string;
    primary: 'latin' | 'cjk';
    line_count: number;
    warnings: string[];
    lines: MvLyricLineView[];
    groups: MvRecurringGroupView[];
    sections: MvSongSectionView[];
  };
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string | null;
  segments: MvSegmentView[];
}

export async function listMvJobs(): Promise<MvJobSummary[]> {
  const payload = await parseJson<{ jobs: MvJobSummary[] }>(
    await fetch(`${API_BASE_URL}/api/mv/jobs`),
  );
  return payload.jobs || [];
}

export async function getMvJob(id: number): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs/${id}`));
}

export async function createMvJob(input: {
  title?: string;
  audio_url: string;
  lyrics?: string;
  aspect_ratio?: string;
  resolution?: string;
  character_ids?: string[];
  lead_singer_ids?: string[];
  intro_offset_seconds?: number;
}): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
}

export async function updateMvJobLyrics(
  id: number,
  input: {
    lyrics?: string;
    character_ids?: string[];
    character_bindings?: (string | null)[];
    lead_singer_ids?: string[];
    scene_ids?: string[];
    intro_offset_seconds?: number;
    outro_offset_seconds?: number;
  },
): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/lyrics`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
}

export type MvConceptDraft = Pick<MvConceptView, 'title' | 'logline' | 'visual_world' | 'style_lead'>;

export async function updateMvContinuationMode(id: number, mode: VideoContinuationMode): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/continuation-mode`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ continuation_mode: mode }),
  }));
}

export async function updateMvConcept(id: number, input: MvConceptDraft): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/concept`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
}

export async function createMvConcept(id: number): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/concept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }));
}

export type MvSegmentBeatDraft = Pick<MvSegmentBeatView, 'visual' | 'action' | 'camera' | 'lyric_focus' | 'continuity'>;

export async function updateMvSegmentBeat(id: number, segmentId: string, input: MvSegmentBeatDraft): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/segments/${encodeURIComponent(segmentId)}/plan`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
}

export async function planMvSegment(id: number, segmentId: string): Promise<MvJob> {
  return parseJson<MvJob>(
    await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/segments/${encodeURIComponent(segmentId)}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  );
}

export interface MvBatchFailure {
  segment_id: string;
  message: string;
}

export async function planAllMvSegments(
  id: number,
): Promise<MvJob & { batch?: { planned: number; failed: MvBatchFailure[] } }> {
  return parseJson<MvJob & { batch?: { planned: number; failed: MvBatchFailure[] } }>(
    await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/segments/plan-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  );
}

export async function submitAllMvSegments(
  id: number,
): Promise<MvJob & { batch?: { submitted: number; failed: MvBatchFailure[]; waiting: MvBatchFailure[] } }> {
  return parseJson<MvJob & { batch?: { submitted: number; failed: MvBatchFailure[]; waiting: MvBatchFailure[] } }>(
    await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/segments/submit-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    }),
  );
}

export async function submitMvSegment(id: number, segmentId: string, attempt = 0): Promise<MvJob> {
  return parseJson<MvJob>(
    await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/segments/${encodeURIComponent(segmentId)}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attempt }),
    }),
  );
}

export async function assembleMvJob(id: number): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/assemble`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }));
}

export async function splitMvJob(id: number, cuts: number[]): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/split`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cuts, discard_previous: true }),
  }));
}

/** Let the machine listen to the master once and keep the timeline. */
export async function transcribeMvMaster(
  id: number,
  options: { replan?: boolean } = {},
): Promise<MvJob & { batch?: { transcribed: boolean; replanned: number } }> {
  return parseJson<MvJob & { batch?: { transcribed: boolean; replanned: number } }>(
    await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/asr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ replan: options.replan === true }),
    }),
  );
}

export async function transcribeMvSegment(id: number, segmentId: string): Promise<MvJob> {
  return parseJson<MvJob>(await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/segments/${encodeURIComponent(segmentId)}/asr`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }));
}

/** Verify the clips against the master's timeline; rejected clips are re-generated. */
export async function verifyMvJob(
  id: number,
  options: { regenerate?: boolean } = {},
): Promise<MvJob & { batch?: { verified: number; failed: MvBatchFailure[] } }> {
  return parseJson<MvJob & { batch?: { verified: number; failed: MvBatchFailure[] } }>(
    await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regenerate: options.regenerate !== false }),
    }),
  );
}

export async function verifyMvSegment(
  id: number,
  segmentId: string,
  options: { regenerate?: boolean } = {},
): Promise<MvJob & { verification?: MvAsrCheckView }> {
  return parseJson<MvJob & { verification?: MvAsrCheckView }>(
    await fetch(`${API_BASE_URL}/api/mv/jobs/${id}/segments/${encodeURIComponent(segmentId)}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regenerate: options.regenerate !== false }),
    }),
  );
}

export async function deleteMvJob(id: number): Promise<{ deleted: boolean; id: number }> {
  return parseJson<{ deleted: boolean; id: number }>(
    await fetch(`${API_BASE_URL}/api/mv/jobs/${id}`, { method: 'DELETE' }),
  );
}
