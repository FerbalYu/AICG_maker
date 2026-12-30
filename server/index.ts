import 'dotenv/config';
import { publishGoAnyAiVideo, removeGoAnyAiVideo } from './goanyai-qiniu.js';
import { removeGoAnyAiVideo as removeLegacySftpVideo } from './goanyai-sftp.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import sqlite3 from 'sqlite3';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWriteStream } from 'node:fs';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { AppError, errorPayload, normalizeError, safeStoredMessage, type PublicError } from './errors.js';
import { createVideoBackgroundSync } from './video-background-sync.js';
import { createStorageService } from './storage-service.js';
import {
  createGenerationIdempotencyStore,
  generationRequestFingerprint,
  readIdempotencyKey,
} from './idempotency.js';
import { getCachedH3Plan, h3PlanCacheKey, storeH3Plan } from './h3-plan-cache.js';
import {
  createH3PromptOptimizer,
  PROMPT_OPTIMIZE_MODES,
  type ChatUserContent,
  type PromptOptimizeMode,
} from './h3-prompt-optimizer.js';
import { ensureVideoPoster, resolvePosterPath } from './posters.js';
import { processedVariantPath, replaceFileWithRetry } from './file-replace.js';
import { referenceAudioDataUri } from './reference-audio.js';
import { createLongVideoItemStore } from './long-video-items.js';
import { createLongVideoService } from './long-video-jobs.js';
import { createNarrativeService } from './narrative-video.js';
import { prepareContinuationAsset } from './video-continuation.js';
import {
  parseVideoContinuationMode,
  videoContinuationDirective,
  type VideoContinuationMode,
} from '../shared/video-continuation.js';
import { createSceneProfileService } from './scene-profiles.js';
import { registerVideoTaskRoutes } from './video-task-routes.js';
import { registerProviderSettingsRoutes } from './provider-settings-routes.js';
import { sceneModelPrompt } from '../shared/scene-model.js';
import { CHARACTER_IMAGE_MAX_BYTES, createCharacterProfileService, shrinkImageForProfile } from './character-profiles.js';
import { createCharacterVideoTurnaround, videoTurnaroundPlan, VIDEO_TURNAROUND_ENGINE, VIDEO_TURNAROUND_ENGINE_V2, VIDEO_TURNAROUND_LABEL, VIDEO_TURNAROUND_V2_LABEL } from './character-video-turnaround.js';
import { characterTurnaroundPrompt, characterVideoDraftPrompt, characterImageDraftPrompt, randomCharacterName, dominantCharacterNameStyle, compileCharacterReferences, characterImageUrls, parseHeadShoulderCrop, type CharacterSnapshot, type CharacterBinding } from '../shared/character-profiles.js';
import { enforceShotStateCarryOver, repairStoryContinuity } from './storyboard-continuity.js';
import { compileStoryboardPrompt } from '../shared/storyboard-plan.js';
import { STORYBOARD_MAX_SHOTS, STORYBOARD_MIN_SHOT_SECONDS, storyboardShotBudget } from '../shared/storyboard-pacing.js';
import { normalizeStoryboardReferences, STORYBOARD_CONTENT_POLICY, STORYBOARD_REFERENCE_POLICY } from './storyboard-references.js';
import type { AgentMessage, AgentToolCall } from './agent-chat.js';
import { VIDEO_INLINE_MAX_BYTES, resolveVideoDialect } from './agent-chat.js';
import type { VideoPartDialect } from './agent-chat.js';
import {
  AGENT_SYSTEM_PROMPT,
  createAgentTools,
  resolveAgentLimits,
  runAgentTurn,
  type AgentRuntimeContext,
} from './agent-runner.js';
import {
  composeUpstreamUrl,
  createGrokClient,
  normalizeChatEndpoint,
  type ChatEndpoint,
  type GrokDiagnostics,
  type GrokProbeResult,
} from './grok.js';
import { chatStreamEnabled, createChatMonitor } from './chat-monitor.js';
import { CHAT_MAX_TOKENS } from './chat-budget.js';
import {
  createMiniMaxH3ContextClient,
  type MiniMaxH3ContextInput,
} from './minimax-h3-context.js';

import { h3StyleMaxTokens, h3CharacterScript, type H3CharacterReference } from './h3-style-prompt.js';
import {
  applyH3SubjectManifest,
  serializeH3SubjectManifest,
} from './h3-subject-manifest.js';
import { dialogueSourceFromPlan, looksLikeLostUnicode, withH3DialoguePolicy, repairH3DialoguePolicy } from './h3-dialogue-policy.js';
import {
  VIDEO_OBSERVE_DEFAULT_FRAMES,
  observeVideo,
  probeVideo,
  resolveVideoObservationPaths,
  type VideoObservation,
} from './video-observation.js';
import { composeContactSheet, type ContactSheetResult } from './character-video.js';
import { normalizeCharacterImageCell } from './character-image-sheet.js';
import {
  GOANYAI_VIDEO_REFERENCE_LIMITS,
  assertGoAnyAiVideoReference,
} from './goanyai-video.js';
import {
  VIDEO_REVERSE_MODES,
  assertConfirmed,
  buildCompileMessages,
  buildUnderstandingMessages,
  extractJsonObject,
  isVideoReverseMode,
  parseDeliverable,
  parseUnderstanding,
  resolveTargetDuration,
  type VideoReverseConfirmation,
  type VideoReverseEvidence,
  type VideoReverseMode,
  type VideoReverseRequest,
  type VideoReverseUnderstanding,
} from './video-reverse.js';
import { ensureStyleLead, isStylePresetId, resolveStylePresetSentence } from '../shared/style-presets.js';
import { STORYBOARD_VIDEO_TARGETS, type StoryboardVideoInput, type StoryboardVideoAnalysis } from '../shared/storyboard-video.js';
import { assertStoryboardVideoTimeline, parseStoryboardVideoInput, storyboardVideoCompileSystem, storyboardVideoDurations, storyboardVideoMaterials, storyboardVideoRole } from './storyboard-video.js';
import {
  isAutoDlCharacterReplaceWorkflow,
} from '../shared/autodl-workflows.js';
import { resolveVideoJobTarget } from './video-job-target.js';
import { videoTaskRetryBlocked } from '../shared/video-tasks.js';
import { isOrdinaryVideoTask, replayVideoSubmitInput } from './video-task-replay.js';
import { postProcessVideo } from './video-post-process.js';
import {
  VIDEO_POST_PROCESS_OFF,
  resolveVideoPostProcess,
  validateVideoPostProcess,
  videoPostProcessEnabled,
  type VideoPostProcess,
} from '../shared/video-post-process.js';
import {
  validateH3Prompt,
} from './h3-prompt-validator.js';
import {
  isH3PromptLanguage,
  type H3PromptLanguage,
} from '../shared/h3-prompt-language.js';
import {
  compileDirectingMethod,
  isDirectingMethodPreset,
  isDirectingMethodStrength,
  type CompiledDirectingMethod,
  type DirectingMethodCameraGrammar,
  type DirectingMethodStrength,
} from './directing-method.js';
import {
  adaptImageBody,
  adaptImageEditSource,
  adaptVideoPollPath,
  adaptVideoRegeneration,
  adaptVideoStart,
  assertGoAnyAiPublicReference,
  assertVideoEditSupported,
  buildOpenAiImageEditForm,
  detectProviderFamily,
  extractVideoStartId,
  MINIMAX_INLINE_VIDEO_MAX_BYTES,
  MINIMAX_REGENERATION_RESOLUTION,
  MINIMAX_VIDEO_MODEL,
  miniMaxBaseVideoUrlIsPublic,
  normalizeVideoResult,
  requestImageItems,
  type ProviderFamily,
} from './adapters.js';
import {
  generateLocalZImage,
  LOCAL_Z_IMAGE_BASE_URL,
  LOCAL_Z_IMAGE_MODEL,
  normalizeLocalZImageLoras,
  type LocalZImageLora,
} from './local-z-image.js';
import { generateLocalQwenImage, LOCAL_QWEN_IMAGE_BASE_URL, LOCAL_QWEN_IMAGE_MODEL } from './local-qwen-image.js';
import {
  decodeMasterToPcmWav,
  materializeSegments,
  probeAudio,
  resolveMvAudioPaths,
  verifySegmentsReassembleMaster,
} from './mv-audio.js';
import {
  MV_MASTER_CHANNELS,
  MV_MASTER_SAMPLE_RATE,
  planProductionTimeline,
  manualProductionSegments,
  predictH3FrameCount,
  predictH3OutputSeconds,
} from '../shared/mv-timeline.js';
import {
  allocateLyricsToSegments,
  parseLyrics,
  type MvSegmentLyricAssignment,
} from '../shared/mv-lyrics.js';
import {
  alignLyricsToTimeline,
  reconcileCutLyrics,
  buildSegmentCues,
  buildDirectSegmentCues,
  sliceTranscriptToWindows,
  type MvAsrLine,
  type MvAsrWord,
  type MvSegmentCues,
} from '../shared/mv-cues.js';
import { transcribeMedia, currentAsrKeyHint, currentAsrModelLabel, resolveAsrProvider, chooseSegmentAsr, minimaxAsrConfig, type MvAsrProvider } from './mv-asr.js';
import { alignMvLyrics, type MvForcedAlignment } from './mv-alignment.js';
import { claimMvRegeneration, MV_VERIFY_MAX_ATTEMPTS } from './mv-retry.js';
import { clipWorkDir, hearClip, judgeClip, type MvAsrCheck as MvAsrCheckRecord } from './mv-verify.js';
import {
  MV_CONCEPT_SYSTEM,
  MV_SEGMENT_SYSTEM,
  parseMvConcept,
  parseMvSegmentBeat,
  type MvConcept,
  type MvSegmentBeat,
} from './mv-project.js';
import { MV_PRODUCTION_FORMAT, mvProductionMessages, mvProductionUserContent, parseMvProductionProse, compileMvProductionBrief, type MvProductionInput } from './mv-production-brief.js';
import { MvAssemblyError, assembleMvVideo, extractMvEndFrame, type MvAssemblySegment } from './mv-assemble.js';
import { DEFAULT_TURNAROUND_ENGINE, GPT_TURNAROUND_ENGINE, isTurnaroundEngineId, normalizeTurnaroundEngineId } from '../shared/turnaround-engines.js';
import {
  listTurnaroundEngineOptions,
  requestTurnaroundEngineImage,
  resolveTurnaroundEngine,
  TURNAROUND_GPT_PROVIDER_NAME,
  type TurnaroundEngineRuntime,
} from './turnaround-engines.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '127.0.0.1';
const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'generations.db');
const mediaDir = process.env.MEDIA_DIR || path.join(__dirname, '..', 'media');
const db = new sqlite3.Database(dbPath);

const ENV_XAI_API_BASE_URL = (process.env.XAI_API_BASE_URL || '').replace(/\/$/, '');
const ENV_XAI_API_KEY = process.env.XAI_API_KEY || '';
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
// Use a chat model available on this gateway (not image/video models).
const ENV_XAI_CHAT_MODEL = process.env.XAI_CHAT_MODEL || 'grok-4.3';
const ENV_XAI_HEALTH_PATH = process.env.XAI_HEALTH_PATH || '/v1/models';
/**
 * 「视频理解」绑定的 env 兜底。这不是第三条供应源链路，只是让本机开通付费验证
 * 不必手工配provider 再进设置页绑定：填了就自动建库并绑定，没填则完全不存在这个能力，
 * 带视频的 turn 一律回退确定性抽帧。
 *
 * 几个名字都认，方便直接抄各家文档的变量名。
 * 通用 `VIDEO_UNDERSTANDING_*`，或 `MIMO_*` / `MINIMAX_*`。
 */
const ENV_VIDEO_UNDERSTANDING_BASE_URL = (
  process.env.VIDEO_UNDERSTANDING_BASE_URL ||
  process.env.MIMO_API_BASE_URL ||
  process.env.MINIMAX_API_BASE_URL ||
  ''
).replace(/\/$/, '');
const ENV_VIDEO_UNDERSTANDING_API_KEY =
  process.env.VIDEO_UNDERSTANDING_API_KEY || process.env.MIMO_API_KEY || process.env.MINIMAX_API_KEY || '';
const ENV_VIDEO_UNDERSTANDING_MODEL = (
  process.env.VIDEO_UNDERSTANDING_MODEL ||
  process.env.MIMO_MODEL ||
  process.env.MINIMAX_MODEL ||
  ''
).trim();
/**
 * 视频供应源里接受“结构化输入”（首尾帧/ 多图多音频参考）的家族。三家的合同都不同
 * localhost，本地素材必须先还原成base64 data URI 再出站。
 */
const STRUCTURED_VIDEO_FAMILIES = new Set<ProviderFamily>(['autodl', 'minimax', 'apiaw', 'goanyai']);
const minimaxH3ContextClient = createMiniMaxH3ContextClient({
  apiKey: process.env.MINIMAX_H3_CONTEXT_API_KEY,
  createUrl: process.env.MINIMAX_H3_CONTEXT_CREATE_URL,
  queryUrlTemplate: process.env.MINIMAX_H3_CONTEXT_QUERY_URL,
  regenerationUrl: process.env.MINIMAX_H3_REGENERATION_URL,
  pollIntervalMs: Number(process.env.MINIMAX_H3_CONTEXT_POLL_INTERVAL_MS || 1500),
  pollTimeoutMs: Number(process.env.MINIMAX_H3_CONTEXT_POLL_TIMEOUT_MS || 180_000),
  requestTimeoutMs: Number(process.env.MINIMAX_H3_CONTEXT_REQUEST_TIMEOUT_MS || 30_000),
});
const MAX_PAGE_SIZE = Math.max(10, Number(process.env.MAX_PAGE_SIZE || 50));
const GENERATE_RATE_LIMIT = Math.max(1, Number(process.env.GENERATE_RATE_LIMIT || 12));
const RATE_LIMIT_WINDOW_MS = 60_000;
const AUTODL_RANDOM_SEED_MAX_EXCLUSIVE = 281_474_976_710_656;
const MAX_UPLOAD_BYTES = Math.max(1, Number(process.env.MAX_UPLOAD_BYTES || 25 * 1024 ** 2));
const MAX_JSON_BODY_BYTES = Math.max(MAX_UPLOAD_BYTES, Number(process.env.MAX_JSON_BODY_BYTES || 450 * 1024 ** 2));
const MAX_MEDIA_BYTES = Math.max(1, Number(process.env.MAX_MEDIA_BYTES || 512 * 1024 ** 2));
function positiveEnvNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
// Poll cadence of the in-server resume worker for ordinary video generations.
// The two VIDEO_SYNC_* knobs also bound a single caller's wait loop (the
// defaults are unchanged: 90 × 3s); short values keep tests fast.
const VIDEO_SYNC_INTERVAL_MS = Math.max(10, positiveEnvNumber('VIDEO_SYNC_INTERVAL_MS', 3000));
const VIDEO_SYNC_MAX_ATTEMPTS = Math.max(1, Math.floor(positiveEnvNumber('VIDEO_SYNC_MAX_ATTEMPTS', 90)));
const VIDEO_BACKGROUND_SYNC_INTERVAL_MS = Math.max(100, positiveEnvNumber('VIDEO_BACKGROUND_SYNC_INTERVAL_MS', 15_000));
const VIDEO_BACKGROUND_SYNC_CONCURRENCY = Math.max(1, Math.min(8, Math.floor(positiveEnvNumber('VIDEO_BACKGROUND_SYNC_CONCURRENCY', 2))));

type Capability = 'chat' | 'image' | 'video' | 'video_understanding';
const CAPABILITIES: Capability[] = ['chat', 'image', 'video', 'video_understanding'];
const DEFAULT_MODELS: Record<Capability, string> = {
  chat: ENV_XAI_CHAT_MODEL,
  image: 'grok-imagine-image',
  video: 'grok-imagine-video-1.5',
  // 只有带视频的 vchat turn 会用到；没配就回退到确定性抽帧，不会静默把视频丢掉。
  video_understanding: 'mimo-v2.6-pro',
};

interface ApiProviderRow {
  id: number;
  name: string;
  base_url: string;
  api_key: string;
  health_path: string;
  chat_model: string;
  chat_endpoint: string | null;
  is_active: number;
  last_probe_status: string | null;
  last_probe_message: string | null;
  last_probe_latency_ms: number | null;
  last_probed_at: string | null;
  last_models_json: string | null;
  created_at: string;
  updated_at: string;
}

interface CapabilityBindingRow {
  capability: Capability;
  provider_id: number | null;
  model_id: string;
  updated_at: string;
}

interface CapabilityRuntime {
  capability: Capability;
  providerId: number | null;
  providerName: string;
  baseUrl: string;
  apiKey: string;
  healthPath: string;
  modelId: string;
  /** Wire format for chat requests; only meaningful for the chat capability. */
  chatEndpoint: ChatEndpoint;
  source: 'binding' | 'env';
}

function emptyCapabilityRuntime(capability: Capability): CapabilityRuntime {
  // 「视频理解」是 opt-in 的可选能力，**绝不继承 chat 的环境变量兜底*：继承的话
  // /api/settings 会显示「已配置（环境变量）+ mimo-v2.6-pro」，可那个网关既不认视频。
  // 也不提供这个模型——用户以为配好了，实际每次带视频的turn 都静默回退抽帧。
  // 它只认显式的 VIDEO_UNDERSTANDING_* / MIMO_* / MINIMAX_* 配置。
  if (capability === 'video_understanding') {
    return {
      capability,
      providerId: null,
      providerName: '环境变量',
      baseUrl: ENV_VIDEO_UNDERSTANDING_BASE_URL,
      apiKey: ENV_VIDEO_UNDERSTANDING_API_KEY,
      healthPath: ENV_XAI_HEALTH_PATH,
      modelId: ENV_VIDEO_UNDERSTANDING_MODEL || DEFAULT_MODELS.video_understanding,
      chatEndpoint: 'chat_completions',
      source: 'env',
    };
  }
  return {
    capability,
    providerId: null,
    providerName: '环境变量',
    baseUrl: ENV_XAI_API_BASE_URL,
    apiKey: ENV_XAI_API_KEY,
    healthPath: ENV_XAI_HEALTH_PATH,
    modelId: DEFAULT_MODELS[capability],
    chatEndpoint: 'chat_completions',
    source: 'env',
  };
}

const capabilityRuntime: Record<Capability, CapabilityRuntime> = {
  chat: emptyCapabilityRuntime('chat'),
  image: emptyCapabilityRuntime('image'),
  video: emptyCapabilityRuntime('video'),
  video_understanding: emptyCapabilityRuntime('video_understanding'),
};

const capabilityClients: Record<Capability, ReturnType<typeof createGrokClient>> = {
  chat: createGrokClient({
    baseUrl: capabilityRuntime.chat.baseUrl,
    apiKey: capabilityRuntime.chat.apiKey,
    healthPath: capabilityRuntime.chat.healthPath,
  }),
  image: createGrokClient({
    baseUrl: capabilityRuntime.image.baseUrl,
    apiKey: capabilityRuntime.image.apiKey,
    healthPath: capabilityRuntime.image.healthPath,
  }),
  video: createGrokClient({
    baseUrl: capabilityRuntime.video.baseUrl,
    apiKey: capabilityRuntime.video.apiKey,
    healthPath: capabilityRuntime.video.healthPath,
  }),
  video_understanding: createGrokClient({
    baseUrl: capabilityRuntime.video_understanding.baseUrl,
    apiKey: capabilityRuntime.video_understanding.apiKey,
    healthPath: capabilityRuntime.video_understanding.healthPath,
  }),
};

const inFlightJobs = new Set<string>();
/** 任务页用：这条记录上还有没有本机的视频轮询/ 下载在跑（键是`${generationId}:${assetId|requestId}`）。*/
const isVideoJobActive = (id: number) => {
  const prefix = `${id}:`;
  for (const key of inFlightJobs) if (key.startsWith(prefix)) return true;
  return false;
};
/**
 * 上游 Chat 观察窗：提示词优化链路的每一次上游调用都在这里留痕，供UI 浮窗
 * 实时显示模型、tok/s 和正文。纯观测，任何异常都不许影响生成。
 */
const chatMonitor = createChatMonitor();
const requestTimestamps = new Map<string, number[]>();
let healthCache: GrokProbeResult | null = null;
let healthProbePromise: Promise<GrokProbeResult> | null = null;
const storageService = createStorageService({ mediaDir, dbPath, all: allAsync });
const safeMediaPath = storageService.safeMediaPath;

const allowedOrigins = new Set(
  (process.env.CORS_ORIGINS ||
    'http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) callback(null, true);
      else callback(new Error('Origin is not allowed'));
    },
  }),
);
// AutoDL multi-image/audio requests may contain up to twelve base64 data URIs.
app.use(express.json({ limit: MAX_JSON_BODY_BYTES }));
app.use('/media', express.static(mediaDir));

type GenerationType = 'image' | 'video';
/**
 * `generate` / `edit` 是生成入口的模式；`regenerate` 走MiniMax 官方 768P /2K 再生。
 * 产物的标记，同时被后台轮询用来判断该去官方平台而不是当前视频绑定取结果。
 */
type GenerationMode = 'generate' | 'edit' | 'regenerate';
type GenerationStatus = 'processing' | 'completed' | 'failed';

interface GenerationRow {
  id: number;
  type: GenerationType;
  mode: GenerationMode;
  prompt: string;
  status: GenerationStatus;
  request_id: string | null;
  progress: number | null;
  model: string | null;
  aspect_ratio: string | null;
  resolution: string | null;
  duration: number | null;
  n: number | null;
  error_message: string | null;
  error_code: string | null;
  error_retryable: number | null;
  phase: string | null;
  meta_json: string | null;
  pending_prompt: string | null;
  pending_mode: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

type AssetStatus = 'pending' | 'ready' | 'failed';

interface AssetRow {
  long_video_job_id?: string | null;
  long_video_role?: string | null;
  long_video_segment?: number | null;
  long_video_attempt?: number | null;
  source_generation_id?: number | null;
  id: number;
  generation_id: number;
  kind: GenerationType;
  prompt: string | null;
  mode: GenerationMode | null;
  request_id: string | null;
  remote_url: string | null;
  local_path: string | null;
  result_url: string | null;
  mime_type: string | null;
  duration_sec: number | null;
  sort_order: number;
  status: AssetStatus;
  progress: number | null;
  phase: string | null;
  error_message: string | null;
  original_prompt: string | null;
  optimize_mode: string | null;
  optimize_provider: string | null;
  input_json: string | null;
  error_code?: string | null;
  created_at: string;
}

interface VideoPollResult {
  status?: string;
  progress?: number | null;
  model?: string | null;
  video?: {
    url?: string | null;
    duration?: number;
  };
  error?: { code?: string; message?: string };
}

function isCapability(value: unknown): value is Capability {
  // 由CAPABILITIES 推导，避免新增能力时这里漏改（漏改的表现是接口莫名400）。
  return typeof value === 'string' && (CAPABILITIES as string[]).includes(value);
}

function xaiFetch(capability: Capability, pathname: string, init: RequestInit = {}) {
  return capabilityClients[capability].request(pathname, init);
}

function getBoundModel(capability: Capability) {
  return capabilityRuntime[capability].modelId || DEFAULT_MODELS[capability];
}

function resolveMediaModel(capability: 'image' | 'video', requested: unknown) {
  const fromRequest = typeof requested === 'string' && requested.trim() ? requested.trim() : '';
  const model = fromRequest || getBoundModel(capability);
  if (capabilityRuntime[capability].baseUrl.toLowerCase() === LOCAL_QWEN_IMAGE_BASE_URL && model !== LOCAL_QWEN_IMAGE_MODEL) {
    throw new AppError({ code: 'MODEL_PROVIDER_MISMATCH', message: `本机 Qwen Image 2.1 只支持模型${LOCAL_QWEN_IMAGE_MODEL}`, status: 400 });
  }
  if (!model?.trim()) {
    throw new AppError({
      code: 'MODEL_REQUIRED',
      message: capability === 'image' ? '未配置图片模型' : '未配置视频模型',
      status: 400,
      retryable: false,
    });
  }
  return model.trim();
}

function upstreamRequestMeta(capability: Capability, model: string) {
  const runtime = capabilityRuntime[capability];
  return {
    provider_id: runtime.providerId,
    provider_name: runtime.providerName,
    base_url: runtime.baseUrl || null,
    model,
    capability,
    source: runtime.source,
  };
}

function parseMetaObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed historical meta
  }
  return {};
}

function maskApiKey(apiKey: string) {
  const key = (apiKey || '').trim();
  if (!key) return '';
  if (key.length <= 8) return '•••';
  return `${key.slice(0, 3)}•••${key.slice(-4)}`;
}

function normalizeBaseUrl(value: string) {
  return value.trim().replace(/\/$/, '');
}

function isLocalImageBaseUrl(value: string) {
  return [LOCAL_Z_IMAGE_BASE_URL, LOCAL_QWEN_IMAGE_BASE_URL].includes(value.trim().toLowerCase());
}

function applyCapabilityRuntime(runtime: CapabilityRuntime) {
  capabilityRuntime[runtime.capability] = runtime;
  capabilityClients[runtime.capability] = createGrokClient({
    baseUrl: runtime.baseUrl,
    apiKey: runtime.apiKey,
    healthPath: runtime.healthPath || ENV_XAI_HEALTH_PATH,
    family: detectProviderFamily(runtime.baseUrl, runtime.modelId),
    chatEndpoint: normalizeChatEndpoint(runtime.chatEndpoint),
  });
  healthCache = null;
  healthProbePromise = null;
}

function parseModelsJson(raw: string | null | undefined) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as {
      models?: unknown[];
      modelTests?: unknown[];
      recommendedChatModel?: string | null;
      recommendedImageModel?: string | null;
      recommendedVideoModel?: string | null;
    };
  } catch {
    return null;
  }
}

function toPublicProvider(row: ApiProviderRow) {
  const diagnostics = parseModelsJson(row.last_models_json);
  const usedBy = CAPABILITIES.filter((capability) => capabilityRuntime[capability].providerId === row.id);
  return {
    id: row.id,
    name: row.name,
    baseUrl: normalizeBaseUrl(row.base_url || ''),
    apiKeyMasked: maskApiKey(row.api_key || ''),
    hasApiKey: Boolean((row.api_key || '').trim()),
    healthPath: row.health_path || ENV_XAI_HEALTH_PATH,
    chatEndpoint: normalizeChatEndpoint(row.chat_endpoint),
    lastProbeStatus: row.last_probe_status,
    lastProbeMessage: row.last_probe_message,
    lastProbeLatencyMs: row.last_probe_latency_ms,
    lastProbedAt: row.last_probed_at,
    lastModels: diagnostics?.models || [],
    lastModelTests: diagnostics?.modelTests || [],
    recommendedChatModel: diagnostics?.recommendedChatModel || null,
    recommendedImageModel: diagnostics?.recommendedImageModel || null,
    recommendedVideoModel: diagnostics?.recommendedVideoModel || null,
    usedBy,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toPublicBinding(runtime: CapabilityRuntime) {
  const localImage = isLocalImageBaseUrl(runtime.baseUrl);
  const family = detectProviderFamily(runtime.baseUrl, runtime.modelId);
  return {
    capability: runtime.capability,
    providerId: runtime.providerId,
    providerName: runtime.providerName,
    baseUrl: runtime.baseUrl,
    hasApiKey: Boolean(runtime.apiKey),
    modelId: runtime.modelId,
    chatEndpoint: normalizeChatEndpoint(runtime.chatEndpoint),
    family,
    source: runtime.source,
    configured: Boolean(
      runtime.baseUrl &&
        runtime.modelId &&
        (runtime.apiKey || localImage || family === 'grok-subscription'),
    ),
  };
}

function publicBindings() {
  return {
    chat: toPublicBinding(capabilityRuntime.chat),
    image: toPublicBinding(capabilityRuntime.image),
    video: toPublicBinding(capabilityRuntime.video),
    video_understanding: toPublicBinding(capabilityRuntime.video_understanding),
  };
}

function clientKey(req: Request) {
  return req.ip || req.socket.remoteAddress || 'local';
}

function enforceGenerateRateLimit(req: Request) {
  enforceGenerateRateLimitForKey(clientKey(req));
}

/** Rate limit by an explicit key: HTTP 路由用客户端 IP，agent 工具用会话id。*/
function enforceGenerateRateLimitForKey(key: string) {
  const now = Date.now();
  const recent = (requestTimestamps.get(key) || []).filter(
    (timestamp) => now - timestamp < RATE_LIMIT_WINDOW_MS,
  );
  if (recent.length >= GENERATE_RATE_LIMIT) {
    throw new AppError({
      code: 'GENERATE_RATE_LIMITED',
      message: '生成请求过于频繁，请稍后再试',
      status: 429,
      retryable: true,
    });
  }
  recent.push(now);
  requestTimestamps.set(key, recent);
}

function respondError(
  res: Response,
  error: unknown,
  fallback: { code: string; message: string; status?: number; retryable?: boolean },
) {
  const normalized = normalizeError(error, fallback);
  res.status(normalized.status).json(errorPayload(normalized));
  return normalized;
}

function generationFailure(
  error: unknown,
  fallback: { code: string; message: string; retryable?: boolean },
) {
  const normalized = normalizeError(error, { ...fallback, status: 500 });
  return {
    status: 'failed' as const,
    phase: 'failed',
    error_message: normalized.message,
    error_code: normalized.code,
    error_retryable: normalized.retryable,
  };
}

async function getUpstreamHealth(force = false) {
  const cacheAge = healthCache ? Date.now() - Date.parse(healthCache.checkedAt) : Infinity;
  if (!force && healthCache && cacheAge < 60_000) return healthCache;
  if (!healthProbePromise) {
    // Lightweight availability uses the chat binding (or env fallback).
    healthProbePromise = capabilityClients.chat.probe().then((result) => {
      healthCache = result;
      healthProbePromise = null;
      return result;
    });
  }
  return healthProbePromise;
}

const h3Optimizer = createH3PromptOptimizer({
  capabilityRuntime,
  capabilityClients,
  chatMonitor,
  getBoundModel,
  getCachedH3Plan,
  h3PlanCacheKey,
  storeH3Plan,
  minimaxH3ContextClient,
});
const {
  cleanOptimizedPrompt,
  requestChatOptimizedPrompt,
  repairH3StructureAfterDialogueFallback,
  ensureH3CharacterBindings,
  optimizePromptForMedia,
} = h3Optimizer;

function parseStoryboardJson(raw: string): Record<string, unknown> {
  let text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) text = text.slice(firstBrace, lastBrace + 1);
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new AppError({
      code: 'STORYBOARD_ANALYSIS_INVALID_JSON',
      message: '分镜分析结果格式无效，请重试',
      status: 502,
      retryable: true,
    });
  }
}

function storyboardText(value: unknown, fallback: string, maxLength: number) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  return value.trim().slice(0, maxLength);
}

function normalizeStoryboardScript(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return '';
  return value
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 5000);
}

function formatStoryboardTimecode(totalSeconds: number) {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, totalSeconds) : 0;
  const totalTenths = Math.round(safe * 10);
  const minutes = Math.floor(totalTenths / 600);
  const seconds = Math.floor(totalTenths / 10) % 60;
  const tenths = totalTenths % 10;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

function normalizeStoryboardShots(rawShots: unknown[], minShots: number, maxShots: number, carryOverState = true, referenceCount = 0) {
  if (rawShots.length < minShots || rawShots.length > maxShots) {
    throw new AppError({
      code: 'STORYBOARD_ANALYSIS_SHOTS_INVALID',
      message: `镜头数量超出本片节奏：应返回 ${minShots}–${maxShots} 个连续镜头`,
      status: 502,
      retryable: true,
    });
  }
  // Timecodes are recomputed from the durations instead of trusting the model,
  // so the visible timeline can never drift away from the shot list.
  let elapsed = 0;
  const normalized = rawShots.map((item, position) => {
    const value = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const index = Number(value.index);
    if (index !== position + 1) {
      throw new AppError({
        code: 'STORYBOARD_ANALYSIS_SHOT_ORDER_INVALID',
        message: '分镜镜号必须从1 连续排列',
        status: 502,
        retryable: true,
      });
    }
    const duration = Number(value.duration_sec);
    if (!Number.isFinite(duration) || duration <= 0 || duration > 30) {
      throw new AppError({
        code: 'STORYBOARD_ANALYSIS_DURATION_INVALID',
        message: '分镜时长格式无效，请重试',
        status: 502,
        retryable: true,
      });
    }
    const durationSec = Math.round(duration * 10) / 10;
    const timecode = formatStoryboardTimecode(elapsed);
    elapsed += durationSec;
    return {
      index,
      timecode,
      duration_sec: durationSec,
      shot_size: storyboardText(value.shot_size, '中景', 80),
      angle: storyboardText(value.angle, '平视', 100),
      camera: storyboardText(value.camera, '固定机位', 180),
      start_state: storyboardText(value.start_state, '', 260),
      action: storyboardText(value.action, '保持动作连续', 400),
      end_state: storyboardText(value.end_state, '', 260),
      continuity: storyboardText(value.continuity, '保持视线与空间方向连续', 300),
      sound: storyboardText(value.sound, '保留现场环境声', 220),
      transition: storyboardText(value.transition, '自然切换', 120),
      references: normalizeStoryboardReferences(value.references, referenceCount),
    };
  });
  // The state a shot ends in is the state the next shot starts in; the model
  // routinely drops it, which is exactly how a kneeling cut turns into standing.
  return carryOverState ? enforceShotStateCarryOver(normalized) : normalized;
}

function sanitizeStoryboardResult(raw: Record<string, unknown>, options: {
  durationSeconds: number;
  aspectRatio: string;
  referenceCount: number;
  /** 用户明确指定的镜数；不传表示按目标时长自动定。 */
  requestedShots?: number;
  /** 同步已有正文：切点由正文决定，不再按节奏预算收窄。 */
  sync?: boolean;
}) {
  const { durationSeconds, aspectRatio, referenceCount, sync = false } = options;
  const brief = normalizeStoryboardScript(raw.prompt);
  if (!brief) {
    throw new AppError({ code: 'STORYBOARD_PROMPT_REQUIRED', message: '未返回视频提示词，请重试', status: 502, retryable: true });
  }
  // Prompt timelines may explicitly change scenes; keep the model's state plan
  // instead of carrying a previous scene into the next one.
  const maxShots = sync ? STORYBOARD_MAX_SHOTS : storyboardShotBudget(durationSeconds, options.requestedShots).max;
  const shots = normalizeStoryboardShots(Array.isArray(raw.shots) ? raw.shots : [], 1, maxShots, false, referenceCount);
  const totalTenths = shots.reduce((sum, shot) => sum + Math.round(shot.duration_sec * 10), 0);
  if (shots.some((shot) => shot.duration_sec <= 0) || totalTenths !== durationSeconds * 10) {
    throw new AppError({ code: 'STORYBOARD_TIMELINE_INVALID', message: `镜头总时长必须为 ${durationSeconds} 秒，请重试`, status: 502, retryable: true });
  }
  const prompt = compileStoryboardPrompt({ brief, shots, duration_seconds: durationSeconds, aspect_ratio: aspectRatio });
  const list = (value: unknown, maxItems: number, maxLength: number) =>
    (Array.isArray(value) ? value : []).map((item) => storyboardText(item, '', maxLength)).filter(Boolean).slice(0, maxItems);
  const facts = (Array.isArray(raw.observed_facts) ? raw.observed_facts : []).map((item) => {
    const value = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const confidence = value.confidence === 'high' || value.confidence === 'low' ? value.confidence : 'medium';
    return { text: storyboardText(value.text, '', 300), confidence };
  }).filter((item) => item.text);
  return {
    title: storyboardText(raw.title, '图推提示词', 120),
    logline: storyboardText(raw.logline, '', 300),
    brief,
    prompt,
    duration_seconds: durationSeconds,
    aspect_ratio: aspectRatio,
    subject_locks: list(raw.subject_locks, 12, 300),
    observed_facts: facts.slice(0, 12),
    shots,
    continuity_notes: list(raw.continuity_notes, 12, 300),
    uncertainties: list(raw.uncertainties, 12, 240),
  };
}

async function analyzeStoryboardFromImages(input: { imageUrls: string[]; theme?: string; instruction?: string; sourcePrompt?: string; shotCount?: number; durationSeconds?: number; aspectRatio?: string }) {
  const durationSeconds = input.durationSeconds ?? 15;
  const aspectRatio = input.aspectRatio ?? '16:9';
  if (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 15) {
    throw new AppError({ code: 'STORYBOARD_DURATION_INVALID', message: '视频时长必须为1–15 秒的整数', status: 400 });
  }
  if (!['16:9', '9:16', '1:1', '2:3', '3:2', '4:3', '3:4'].includes(aspectRatio)) {
    throw new AppError({ code: 'STORYBOARD_ASPECT_RATIO_INVALID', message: '请选择有效的视频画幅', status: 400 });
  }
  // 镜数由时长和动作信息量决定，不是固定常数：15 秒按 9 刀切，每镜只有 1.7 秒，
  // 动作走不完、状态也接不上，而且不管素材是什么出来的节奏都一样。
  const budget = storyboardShotBudget(durationSeconds, input.shotCount);
  const autoRange = budget.min === budget.max
    ? `（${durationSeconds}秒只放得下这个镜数）`
    : `左右，允许${budget.min}–${budget.max}个`;
  const shotCountRule = input.sourcePrompt
    ? `本次只同步，镜头数由编辑正文里的明确切点决定（最多${STORYBOARD_MAX_SHOTS}个）：不新增切镜，也不合并已有切点。`
    : input.shotCount
      ? `shots共${budget.target}个，这是用户指定镜数；平均每镜约${budget.averageSeconds}秒，不得为凑数重复同一动作、空切或拆出没有新信息的镜头。`
      : `shots共${budget.target}个${autoRange}，平均每镜约${budget.averageSeconds}秒；镜数按动作信息量定，不凑满上限，也不把好几个事件压进一镜。单镜少于${STORYBOARD_MIN_SHOT_SECONDS}秒就读不出动作与机位变化，不要那样切。`;
  const resolvedImages = await Promise.all(input.imageUrls.map(async (url) => (await resolveImageInputForXai(url)).url));
  const system = [
    '你是图生视频创意导演和提示词设计师，负责“图推提示词”：从参考图提炼一份可直接交给视频模型的中文提示词。只输出一个完整方案，不生成多种剧情故事或分析报告。',
    STORYBOARD_CONTENT_POLICY,
    '先在内部识别图片主体和参考用途：人物、产品、场景、色调、材质、构图或UI。多图按图、图2编号说明各图作用，不擅自认定不同人物是同一人；用户声明的主体关系优先。图片决定其被指定用途内的真实外观，用户要求决定创作方向。',
    STORYBOARD_REFERENCE_POLICY,
    ...(input.sourcePrompt ? ['本次只同步编辑后的提示词与镜头计划。编辑正文是唯一创作依据，保留全部事件、次序、摄影、声音、逐字台词、参考分工与禁止项，不重新创作，不按默认包装风格加动作或改媒介。将编辑正文中的视觉总述提取到prompt，逐时段内容提取到 shots；无明确切点时不新增切镜。无法在给定时长或镜头上限内保留全部内容则报错，不以省略内容伪装同步成功。'] : []),
    '先确定画面媒介和核心视觉机制，再组织目标、主体、视觉、时间轴、声音和禁止项。prompt第一句明确写2D拼贴2.5D图层MG3D材质/流体、程序化线框或实拍与手绘合成等适合本任务的媒介及核心技法，随后写目标时长画幅。通常500–200字，以可执行信息为准，不为凑字数扩写。不要输出解释、建议、自我评价或软件能力免责声明。',
    '主体锁定只锁真正需要保留的属性：人物身份与五官、产品真实结构Logo、UI的物体锚点；不要把构图、轮廓、颜色、排版和所有图层一律锁死。参考图作为抽象母形时允许用户要求的连续形变；作为原画时允许平面切片/遮罩/版面重组，完整身份图层保留，不能写成真人身体或真实产品被切碎。显式区分不变量与允许变化。看不清的品牌、姓名、文字和功能不可编造，疑问放入uncertainties。',
    '按图片与用户要求选择广告、PV/MV、片头、UI、生活创意或自然动作。用户未给方向时，从主体的形态线条/材质找一个有辨识度的视觉机制：几何图适合图层MG或程序线网，人物原画适合切片拼贴，透明物体适合流体/膜面，实景可做手绘叠加；选择要服务于素材，不能每次都套同一风格。默认主动设计视觉包装，不把各题材都写成慢推、扫光、旋转、定版。用户明确要自然实拍、产品不变形或禁止特效时优先服从。不要强加事故、冲突或前史。',
    '保留用户指定的zine、halftone、VHS、Motion Design、AE包装、C4D流体、TouchDesigner等有意义的原始术语，可辅以英文标准技法名；不要洗成泛泛的高级、动感或科技感。软件名只作视觉线索，不声称已执行软件。每个核心术语都必须在某一时间段落实为可见机制：作用对应图层→起始形态→方向、路径与触发→结束形态→材质或合成关系。只贴关键词清单、只靠换景别和运镜均不合格。',
    '技法参考，只选与当前主视觉相容的机制，不全部堆入：zine/cutout collage是摄影或原画轮廓裁成白色撕边纸片、粗糙复印纸纹、错位叠贴；halftone是阴影密集亮部疏点的印刷点阵，不是四处漂浮粒子；print misregistration是指定色版横向错开、黑白主版清晰、拍点回套，不是随机彩虹故障。',
    'AE/Motion Graphics的落点是图层动画、遮罩揭示与版面构成：斜切色块扫过擦出主体，前景/主体/背景错速移动形成.5D视差，原画纸片沿路径滑开再扣合；kinetic typography是用户提供的准确文字拆字、沿路径错峰进入、遮罩擦出再扣齐，无字要求下改用几何形，不偷加字。硬切、跳切、单帧插入要落在明确节拍/事件。',
    'VHS可写水平扫描线、底部短暂磁带撕裂、色度溢出；FUI/AR追踪写卡片锁物体角点，随透视缩放并被真实物体遮挡；C4D/liquid morph写液滴拉成长带、有表面张力和曲面高光、连续收拢成下一形态，不能只硬切替换；产品拆解仅在符合真实结构且用户允许时进行。',
    'TouchDesigner/audio-reactive motion写固定镜头、镜像线网随低频开始扭转/聚拢，圆润四向椭圆连续挤压为尖锐X形放射棱线再恢复；线网几何形变才是主事件，不用摄影机绕静态图形代替。若未提供音频，只设计节奏关系，不声称分析过音乐。实拍手绘写线条逐笔生长、蜡笔笔触逐帧微抖、与实物正确遮挡，同时保留真实摄影底层，不把整间房变成统一CG。',
    '同一片段用一套协调的色板、材质与合成逻辑，围绕一个主视觉机制组合必要的辅助层。高密度Motion Design可以是同一事件中遮罩、切片、反相、套色同步运动，并不等于十次物理变形。禁止项不能反过来禁掉用户要求的技法，如要求切片就不能禁止所有图层分离，要求光效就不能泛禁所有发光。',
    '时间轴从0秒覆盖目标时长，无重叠空档，镜头上限不必凑满。每段围绕一个主要视觉事件展开，可有多个明确图层同步运动，主要运镜至多一种；纯动态图形可固定镜头，把运动预算给图形本身。写出变化幅度、触发与结果；纸张色版/遮罩变化不能只在总风格句出现而镜头全是慢推。控制复杂实体动作与换场数量，不用删掉视觉层次来换稳定性。定版须有层级元素聚拢后的构图结果；循环的结尾形态、位置和相位回到开场态',
    '输出分工：prompt写视觉总述、参考角色不变量、整体声音和针对性禁止项，不重复时间轴；所有逐时段可执行内容完整写入shots，服务端会把shots编入最终可复制prompt。action是具体画面，不是“应用某特效”的操作说明。每段写start_state、action、end_state；同场景承接状态，同一动作不换机位重演。shots可以是同一连续镜头的时间段，连续变形时transition写“连续演进，不切镜”；有意切版/换场才明确写切点。',
    '执行细度示例（学机制，不照搬主体）：“halftone+套色”写为“阴影铺密集黑点、亮部点距拉大；紫色印刷轮廓横向错开几像素，黑白主版不动，鼓点落下时色版扣齐”。“原画切片”写为“背景裁成四块白色撕边纸片，错峰滑开露出黑纸底，前景纸带擦过形成下一版面遮罩”，不是只写“切片重组”。',
    '无方向的几何图构思示例：选择2.5D MG图形包装，让外轮廓抽出多根平行线带、沿对角展开成层叠构图，线带扫过作为反相遮罩露出下一版，最后沿路径聚拢重建原轮廓。这是明显的图形主事件，不用“轻微旋转、浮动、辉光变亮”充当整片创意。人物产品/实景应从自身特征选不同机制，不能机械套几何例子。',
    '声音区分音乐节奏、环境声、动作音和对白；不擅自添加人物台词、歌词或旁白。用户给出的精确文字与对白原样保留，区分场景内品牌字、叠加标题与口播。无字要求优先，禁止伪文字；未指定文字时不新造品牌与标题。只把用户明确要求的fps写为目标，不承诺模型支持。',
    '禁止项针对主体和主技法，不照搬别的题材黑名单或弱化用户约束。observed_facts只能写实际图片中看见的内容，用户要求的黑白、镜像、分形等生成目标不是已观察事实；创意延展写为将要发生的动作。title/logline/prompt均不能声称真正执行了AE/C4D/TouchDesigner等软件，只能描述对应视觉风格。',
    `输出中文JSON，无Markdown。${shotCountRule}duration_sec精确到0.1秒且总和为${durationSeconds}。结构：{"title":"简短用途标题","logline":"一句创意概要","prompt":"只写媒介/技法、参考角色与不变量、整体声音和禁止项的视觉总述；动作完整放入shots由服务端合入正文","subject_locks":["锁：具体不变量"],"observed_facts":[{"text":"","confidence":"high|medium|low"}],"shots":[{"index":1,"timecode":"00:00.0","duration_sec":3,"shot_size":"","angle":"","camera":"","start_state":"","action":"","end_state":"","continuity":"","sound":"","transition":"","references":[{"image":1,"role":"palette","use":"具体借用内容","avoid":"不继承的内容"}]}],"continuity_notes":[""],"uncertainties":[""]}`,
  ].join('\n');
  const user: ChatUserContent = [
    { type: 'text', text: [
      `综合以下${input.imageUrls.length}张参考图，生成一份图推视频提示词。目标：${durationSeconds}秒，${aspectRatio}。该时长与画幅优先于创作要求中的冲突参数。`,
      input.theme?.trim() ? `用户创作方向：${input.theme.trim().slice(0, 500)}` : '未指定方向：按主体选择合适的展示方式。',
      input.instruction?.trim() ? `用户创作要求：${input.instruction.trim().slice(0, 2000)}` : '',
      input.sourcePrompt
        ? `请仅同步以下编辑正文（优先于先前创作方向和默认技法，不得增删事件）：\n${input.sourcePrompt}`
        : '先判断参考图角色并区分不变量/可变图层，设计一个能看出画面机制的主视觉方案。prompt写视觉总述与全片声音禁止项；shots写完整动作、材质图层变化、阶段终态及衔接，最终会合为一份提示词。保留用户的关键技法词并用动作展开；删掉技法名称后仍应看得出该画面，不能只剩缓慢推近、轻微浮动与扫光。不把创意当原图事实。镜头数按上一条规则来：按动作节奏自然分段，不要默认切成 1–2 秒一刀的密集蒙太奇。',
    ].filter(Boolean).join('\n') },
    ...resolvedImages.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
  ];
  const result = await requestChatOptimizedPrompt({ system, user, maxTokens: CHAT_MAX_TOKENS, temperature: 0.35, label: '图推提示词' });
  return sanitizeStoryboardResult(parseStoryboardJson(result.prompt), {
    durationSeconds,
    aspectRatio,
    referenceCount: input.imageUrls.length,
    requestedShots: input.shotCount,
    sync: Boolean(input.sourcePrompt),
  });
}

// ---------------------------------------------------------------------------
// 视频反推（MiniMax H3 反推方法的两阶段协议）
//
// 与「图推分镜」的区别在于证据形态：分镜的输入是策划，反推的输入是*已经拍成
// 的事实*，所以整条链路的重点不是生成力，而是不把没看见的东西写成看见的。
// 观察层（video-observation.ts）只产出时间与素材事实，理解层（video-reverse.ts）
// 先复述等用户确认，确认后才编译提示词。
// ---------------------------------------------------------------------------

/**
 * 源视频体量上限：默认 0 = 不限制。运维显式配置正数时才启用该可选上限，
 * 上传、外部下载与本地复用共用同一口径。
 */
const configuredVideoReverseMaxBytes = Number(process.env.VIDEO_REVERSE_MAX_SOURCE_BYTES || 0);
const VIDEO_REVERSE_MAX_SOURCE_BYTES =
  Number.isFinite(configuredVideoReverseMaxBytes) && configuredVideoReverseMaxBytes > 0
    ? Math.floor(configuredVideoReverseMaxBytes)
    : 0;
function videoSourceTooLarge(bytes: number) {
  return VIDEO_REVERSE_MAX_SOURCE_BYTES > 0 && bytes > VIDEO_REVERSE_MAX_SOURCE_BYTES;
}
function videoSourceTooLargeError(code: 'VCHAT_VIDEO_TOO_LARGE' | 'VIDEO_SOURCE_TOO_LARGE') {
  return new AppError({
    code,
    message: `视频超过 ${Math.round(VIDEO_REVERSE_MAX_SOURCE_BYTES / 1024 ** 2)}MB 上限`,
    status: 413,
  });
}
const VIDEO_REVERSE_DOWNLOAD_TIMEOUT_MS = Math.max(
  10_000,
  Number(process.env.VIDEO_REVERSE_DOWNLOAD_TIMEOUT_MS || 2 * 60 * 1000),
);
const VIDEO_SOURCE_EXTENSIONS = ['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi'];

const VIDEO_SOURCE_MIME_EXTENSIONS: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
  'video/x-m4v': '.m4v',
  'video/x-msvideo': '.avi',
};

interface VideoReverseRunRow {
  id: number;
  source_url: string;
  source_kind: string;
  local_path: string | null;
  mode: string;
  status: string;
  probe_json: string | null;
  frames_json: string | null;
  understanding_json: string | null;
  confirmation_json: string | null;
  deliverable_json: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function parseJsonColumn<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function videoSourceExtension(url: string, contentType: string | null) {
  const mime = (contentType || '').split(';')[0].trim().toLowerCase();
  if (VIDEO_SOURCE_MIME_EXTENSIONS[mime]) return VIDEO_SOURCE_MIME_EXTENSIONS[mime];
  try {
    const extension = path.extname(new URL(url).pathname).toLowerCase();
    if (VIDEO_SOURCE_EXTENSIONS.includes(extension)) return extension;
  } catch {
    // 相对地址或非流URL：交给调用方法video/* 处理。
  }
  return '.mp4';
}

/**
 * 把外部视频落成本地文件。
 * 边下边计数，超限立刻中断——不能先下完再检查大小，那等于把上限作废。
 */
async function downloadVideoSource(url: string, targetFile: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VIDEO_REVERSE_DOWNLOAD_TIMEOUT_MS);
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) {
      throw new AppError({
        code: 'VIDEO_SOURCE_FETCH_FAILED',
        message: `下载视频失败：上游返回${response.status}`,
        status: 502,
        retryable: true,
      });
    }
    const declared = Number(response.headers.get('content-length') || 0);
    if (videoSourceTooLarge(declared)) throw videoSourceTooLargeError('VIDEO_SOURCE_TOO_LARGE');
    if (!response.body) {
      throw new AppError({ code: 'VIDEO_SOURCE_FETCH_FAILED', message: '上游没有返回视频内容', status: 502 });
    }
    handle = await fs.open(targetFile, 'w');
    let total = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.length;
      if (videoSourceTooLarge(total)) throw videoSourceTooLargeError('VIDEO_SOURCE_TOO_LARGE');
      await handle.write(chunk);
    }
    if (total === 0) {
      throw new AppError({ code: 'VIDEO_SOURCE_FETCH_FAILED', message: '下载到的视频为空', status: 502 });
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    const aborted = (error as { name?: string }).name === 'AbortError';
    throw new AppError({
      code: 'VIDEO_SOURCE_FETCH_FAILED',
      message: aborted ? '下载视频超时' : '下载视频失败，请检查地址是否可访问',
      status: 502,
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
    await handle?.close().catch(() => undefined);
  }
}

/**
 * 把入参的视频地址解析成本地文件。
 * 三种来源：本机/media 路径、公网http(s)（下载到该run 的目录）、内联data URI
 * （交给既有的 refs/ 内容寻址落盘逻辑，与生成路由同一条纪律）。
 */
async function resolveVideoReverseSource(input: { videoUrl: string; runId: number | string }): Promise<{
  localFile: string;
  relativePath: string;
  kind: 'media' | 'url' | 'inline';
}> {
  const trimmed = String(input.videoUrl || '').trim();
  if (!trimmed) {
    throw new AppError({ code: 'VIDEO_REVERSE_SOURCE_REQUIRED', message: '请提供要反推的视频', status: 400 });
  }

  if (trimmed.startsWith('data:')) {
    const materialized = await materializeInlineMediaValue(trimmed);
    if (!materialized.startsWith('/media/')) {
      throw new AppError({ code: 'VIDEO_REVERSE_SOURCE_INVALID', message: '内联视频无法解析', status: 400 });
    }
    const filename = localMediaFilename(materialized);
    if (!filename) {
      throw new AppError({ code: 'VIDEO_REVERSE_SOURCE_INVALID', message: '内联视频无法解析', status: 400 });
    }
    const localFile = safeMediaPath(filename);
    const stat = await fs.stat(localFile).catch(() => null);
    if (!stat?.size) {
      throw new AppError({ code: 'VIDEO_REVERSE_SOURCE_INVALID', message: '内联视频内容为空', status: 400 });
    }
    if (videoSourceTooLarge(stat.size)) throw videoSourceTooLargeError('VIDEO_SOURCE_TOO_LARGE');
    return { localFile, relativePath: filename, kind: 'inline' };
  }

  if (isLocalMediaUrl(trimmed) || trimmed.startsWith('/media/')) {
    const filename = localMediaFilename(trimmed);
    if (!filename) {
      throw new AppError({ code: 'VIDEO_REVERSE_SOURCE_INVALID', message: '本机媒体地址无效', status: 400 });
    }
    const localFile = safeMediaPath(filename);
    const stat = await fs.stat(localFile).catch(() => null);
    if (!stat?.isFile()) {
      throw new AppError({ code: 'VIDEO_REVERSE_SOURCE_NOT_FOUND', message: '找不到该本机视频文件', status: 404 });
    }
    if (videoSourceTooLarge(stat.size)) throw videoSourceTooLargeError('VIDEO_SOURCE_TOO_LARGE');
    return { localFile, relativePath: filename, kind: 'media' };
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    throw new AppError({
      code: 'VIDEO_REVERSE_SOURCE_INVALID',
      message: '视频只接受本机/media 地址、http(s) 地址或内联data URI',
      status: 400,
    });
  }

  const paths = resolveVideoObservationPaths(mediaDir, input.runId);
  await fs.mkdir(paths.root, { recursive: true });
  const head = await fetch(trimmed, { method: 'HEAD' }).catch(() => null);
  const extension = videoSourceExtension(trimmed, head?.headers.get('content-type') || null);
  const targetFile = path.join(paths.root, `source${extension}`);
  await downloadVideoSource(trimmed, targetFile);
  const relativePath = `${paths.relativeRoot}/source${extension}`;
  return { localFile: targetFile, relativePath, kind: 'url' };
}

/** 把观察层的结果转成理解层需要的证据（只带证据，不带任何结论）。*/
function evidenceFromObservation(observation: VideoObservation, notes: string[]): VideoReverseEvidence {
  return {
    durationSeconds: observation.probe.durationSeconds,
    width: observation.probe.width,
    height: observation.probe.height,
    fps: observation.probe.fps,
    frames: observation.frames.map((frame) => ({
      index: frame.index,
      ptsSeconds: frame.ptsSeconds,
      ptsExact: frame.ptsExact,
      url: frame.url,
    })),
    sceneCuts: observation.sceneCuts,
    sceneCutSource: observation.sceneCutSource,
    audio: observation.audio,
    notes: [...observation.notes, ...notes],
  };
}

async function getVideoReverseRun(id: number): Promise<VideoReverseRunRow> {
  const row = await getAsync<VideoReverseRunRow>('SELECT * FROM video_reverse_runs WHERE id = ?', [id]);
  if (!row) {
    throw new AppError({ code: 'VIDEO_REVERSE_RUN_NOT_FOUND', message: `反推记录 #${id} 不存在`, status: 404 });
  }
  return row;
}

/** 对外投影：证据与结论分开给，并且明确标出当前处于哪一阶段。*/
function withVideoReverseRun(row: VideoReverseRunRow) {
  const understanding = parseJsonColumn<VideoReverseUnderstanding>(row.understanding_json);
  return {
    id: row.id,
    source_url: row.source_url,
    source_kind: row.source_kind,
    mode: row.mode,
    status: row.status,
    probe: parseJsonColumn<VideoObservation['probe']>(row.probe_json),
    frames: parseJsonColumn<VideoObservation['frames']>(row.frames_json) || [],
    understanding,
    confirmation: parseJsonColumn<VideoReverseConfirmation>(row.confirmation_json),
    deliverable: parseJsonColumn<Record<string, unknown>>(row.deliverable_json),
    error: row.error,
    // 证据（帧、PTS）与理解分开存放，前端不必从正文里反推结论来源。
    evidence_status: understanding ? 'delivered' : 'pending',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** 第一阶段：观察修复述，落库后停在 awaiting_confirmation。*/
async function runVideoReverseAnalysis(runId: number, request: VideoReverseRequest, options: {
  frameLimit?: number;
  sampleAt?: number[];
  range?: { start: number; end: number };
} = {}) {
  const row = await getVideoReverseRun(runId);
  try {
    const source = await resolveVideoReverseSource({ videoUrl: row.source_url, runId });
    const observation = await observeVideo({
      file: source.localFile,
      mediaRoot: mediaDir,
      runId,
      frameLimit: options.frameLimit ?? VIDEO_OBSERVE_DEFAULT_FRAMES,
      sampleAt: options.sampleAt,
      range: options.range,
    });
    const evidence = evidenceFromObservation(observation, []);

    const messages = buildUnderstandingMessages({ evidence, request });
    // 本地帧要转成上游能接受的形态；这里复用图片输入的既有纪律（本地 联data URI）。
    const resolvedFrames = await Promise.all(
      messages.imageUrls.map(async (url) => (await resolveImageInputForXai(url)).url),
    );
    const user: ChatUserContent = [
      { type: 'text', text: messages.user },
      ...resolvedFrames.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
    ];
    const result = await requestChatOptimizedPrompt({
      system: messages.system,
      user,
      maxTokens: CHAT_MAX_TOKENS,
      temperature: 0.3,
      label: '反推理解',
    });
    const understanding = parseUnderstanding(result.prompt, evidence);

    await runAsync(
      `UPDATE video_reverse_runs
       SET local_path = ?, status = ?, probe_json = ?, frames_json = ?, understanding_json = ?, error = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        source.relativePath,
        'awaiting_confirmation',
        JSON.stringify(observation.probe),
        JSON.stringify(observation.frames),
        JSON.stringify(understanding),
        runId,
      ],
    );
    return withVideoReverseRun(await getVideoReverseRun(runId));
  } catch (error) {
    const normalized = normalizeError(error, {
      code: 'VIDEO_REVERSE_ANALYZE_FAILED',
      message: '视频反推失败',
      status: 502,
      retryable: true,
    });
    await runAsync(
      `UPDATE video_reverse_runs SET status = 'failed', error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [safeStoredMessage(normalized.message), runId],
    ).catch(() => undefined);
    throw error;
  }
}

/** 记录确认。区分「用户在界面上确认」与「会话里的agent 转述确认」，不混为一谈。*/
async function confirmVideoReverseRun(runId: number, input: {
  corrections?: string;
  skipped?: boolean;
  source: 'user-api' | 'agent-relayed';
}) {
  const row = await getVideoReverseRun(runId);
  if (!row.understanding_json) {
    throw new AppError({
      code: 'VIDEO_REVERSE_NOT_ANALYZED',
      message: '该反推还没有完成理解阶段，无法确认',
      status: 409,
    });
  }
  const confirmation: VideoReverseConfirmation = {
    confirmedAt: new Date().toISOString(),
    ...(input.corrections?.trim() ? { corrections: input.corrections.trim().slice(0, 2000) } : {}),
    ...(input.skipped ? { skipped: true } : {}),
  };
  await runAsync(
    `UPDATE video_reverse_runs SET confirmation_json = ?, status = 'confirmed', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [JSON.stringify({ ...confirmation, source: input.source }), runId],
  );
  return withVideoReverseRun(await getVideoReverseRun(runId));
}

/** 第二阶段：编译交付物，并用确定性校验器判定 T2VA 格式，而不是相信模型自称完成。*/
async function compileVideoReverseRun(runId: number, options: {
  mode?: VideoReverseMode;
  durationSeconds?: number;
} = {}) {
  const row = await getVideoReverseRun(runId);
  const understanding = parseJsonColumn<VideoReverseUnderstanding>(row.understanding_json);
  if (!understanding) {
    throw new AppError({
      code: 'VIDEO_REVERSE_NOT_ANALYZED',
      message: '该反推还没有完成理解阶段，无法编译',
      status: 409,
    });
  }
  // 确认门在代码里兜底：提示词约束模型不算数。
  const storedConfirmation = parseJsonColumn<VideoReverseConfirmation>(row.confirmation_json);
  const confirmation = assertConfirmed(storedConfirmation);

  const probe = parseJsonColumn<VideoObservation['probe']>(row.probe_json);
  const frames = parseJsonColumn<VideoObservation['frames']>(row.frames_json) || [];
  const evidence: VideoReverseEvidence = {
    durationSeconds: probe?.durationSeconds ?? resolveTargetDuration({
      durationSeconds: 0,
      width: 0,
      height: 0,
      fps: 0,
      frames: [],
      sceneCuts: [],
      sceneCutSource: 'unavailable',
      audio: { status: 'absent', codec: null, channels: null },
      notes: [],
    }, options.durationSeconds),
    width: probe?.width ?? 0,
    height: probe?.height ?? 0,
    fps: probe?.fps ?? 0,
    frames: frames.map((frame) => ({
      index: frame.index,
      ptsSeconds: frame.ptsSeconds,
      ptsExact: frame.ptsExact,
      url: frame.url,
    })),
    sceneCuts: [],
    sceneCutSource: 'unavailable',
    audio: {
      status: probe?.hasAudio ? 'present' : 'absent',
      codec: probe?.audioCodec ?? null,
      channels: probe?.audioChannels ?? null,
    },
    notes: [],
  };

  const request: VideoReverseRequest = {
    mode: options.mode && isVideoReverseMode(options.mode) ? options.mode : (row.mode as VideoReverseMode),
    ...(options.durationSeconds ? { durationSeconds: options.durationSeconds } : {}),
  };

  const messages = buildCompileMessages({ evidence, request, understanding, confirmation });
  const resolvedFrames = await Promise.all(
    messages.imageUrls.map(async (url) => (await resolveImageInputForXai(url)).url),
  );
  const user: ChatUserContent = [
    { type: 'text', text: messages.user },
    ...resolvedFrames.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
  ];
  const result = await requestChatOptimizedPrompt({
    system: messages.system,
    user,
    maxTokens: CHAT_MAX_TOKENS,
    temperature: 0.35,
    label: '反推编译',
  });
  const deliverable = parseDeliverable(result.prompt, resolveTargetDuration(evidence, options.durationSeconds));

  // T2VA 块走既有的H3 校验器：通过才算通过，失败如实记录原因，不冒充已校验。
  if (deliverable.t2va) {
    const context: MiniMaxH3ContextInput = { prompt: deliverable.t2va, duration: deliverable.durationSeconds };
    try {
      deliverable.t2va = validateH3Prompt(deliverable.t2va, context);
      deliverable.validation = { ok: true };
    } catch (error) {
      deliverable.validation = {
        ok: false,
        message: normalizeError(error, {
          code: 'H3_PROMPT_VALIDATION_FAILED',
          message: 'H3 提示词格式校验未通过',
        }).message,
      };
    }
  } else {
    // I2V 逐镜生产包不是H3 六段式，标记为「不适用」而不是「通过」。
    deliverable.validation = { ok: true, message: 'I2V 逐镜生产包不适用 H3 单块校验' };
  }

  await runAsync(
    `UPDATE video_reverse_runs SET deliverable_json = ?, status = 'compiled', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [JSON.stringify(deliverable), runId],
  );
  return withVideoReverseRun(await getVideoReverseRun(runId));
}

async function getStoryboardVideoAnalysis(runId: number): Promise<StoryboardVideoAnalysis> {
  const context = await getAsync<{ input_json: string }>('SELECT input_json FROM storyboard_video_runs WHERE run_id = ?', [runId]);
  if (!context) throw new AppError({ code: 'STORYBOARD_VIDEO_NOT_FOUND', message: '未找到该复刻分析，请重新分析视频。', status: 404 });
  const row = await getVideoReverseRun(runId);
  const understanding = parseJsonColumn<VideoReverseUnderstanding>(row.understanding_json);
  if (!understanding) throw new AppError({ code: 'STORYBOARD_VIDEO_NOT_READY', message: '视频理解未完成，请重新分析。', status: 409 });
  return {
    id: runId,
    input: JSON.parse(context.input_json) as StoryboardVideoInput,
    understanding,
    frames: (parseJsonColumn<VideoObservation['frames']>(row.frames_json) || []).map(frame => ({ index: frame.index, ptsSeconds: frame.ptsSeconds, url: frame.url })),
  };
}

async function compileStoryboardVideoPlan(runId: number, sourcePrompt?: string) {
  const analysis = await getStoryboardVideoAnalysis(runId);
  const row = await getVideoReverseRun(runId);
  const confirmation = assertConfirmed(parseJsonColumn<VideoReverseConfirmation>(row.confirmation_json));
  assertStoryboardVideoTimeline(analysis.input, analysis.understanding);
  const durations = storyboardVideoDurations(analysis.input, analysis.understanding.shots);
  const materials = storyboardVideoMaterials(analysis);
  const images = await Promise.all(materials.images.map(async url => (await resolveImageInputForXai(url)).url));
  const schedule = analysis.understanding.shots.map((shot, index) => ({ ...shot, duration_sec: durations[index] }));
  const imageRoles = [
    ...materials.frames.map((frame, index) => `图${analysis.input.image_urls.length + index + 1}：原片PTS ${frame.ptsSeconds} 秒，只借用动作姿态和构图，不把已替换的外观带回来。`),
    ...materials.bindings.map(binding => `图${binding.image}：仅替换${STORYBOARD_VIDEO_TARGETS[binding.target]}，用途必须为${storyboardVideoRole(binding.target)}，不改变动作与切镜。`),
  ];
  const response = await requestChatOptimizedPrompt({
    system: storyboardVideoCompileSystem(),
    user: [
      { type: 'text', text: [
        `目标 ${analysis.input.duration_seconds} 秒，${analysis.input.aspect_ratio}。原片区间${analysis.input.start_seconds}–${analysis.input.end_seconds} 秒；输出时间轴从 0 开始。`,
        `已确认理解：${JSON.stringify(analysis.understanding)}`,
        `用户纠正：${confirmation.corrections || '无'}`,
        `用户要求：${analysis.input.instruction || '尽量保留原片动作、摄影节奏及未替换的外观'}`,
        `逐镜编译日程（必须逐项对应）：${JSON.stringify(schedule)}`,
        `图片分工：\n${imageRoles.join('\n')}`,
        sourcePrompt ? `仅同步当前正文，不重新创作：\n${sourcePrompt}` : '',
      ].filter(Boolean).join('\n\n') },
      ...images.map(url => ({ type: 'image_url' as const, image_url: { url } })),
    ],
    maxTokens: CHAT_MAX_TOKENS,
    temperature: 0.2,
    label: '视频复刻镜头计划',
  });
  const raw = parseStoryboardJson(response.prompt);
  const rawShots = Array.isArray(raw.shots) ? raw.shots as Record<string, unknown>[] : [];
  if (raw.error || rawShots.length !== schedule.length || rawShots.some(shot => !storyboardText(shot.action, '', 400))) throw new AppError({ code: 'STORYBOARD_VIDEO_PLAN_INVALID', message: '编译未保留已确认的全部镜头，请重试；正文与理解仍保留', status: 502, retryable: true });
  const usedBindings = new Set<number>();
  const shots = rawShots.map((shot, index) => {
    const references = normalizeStoryboardReferences(shot.references, materials.images.length);
    const selected = references.filter(reference => reference.image <= analysis.input.image_urls.length).map(reference => {
      const binding = materials.bindings.find(item => item.image === reference.image)!;
      if (reference.role !== storyboardVideoRole(binding.target)) throw new AppError({ code: 'STORYBOARD_VIDEO_REFERENCE_INVALID', message: '模型改变了图片分工，请重试', status: 502, retryable: true });
      usedBindings.add(reference.image);
      return { ...reference, use: `${STORYBOARD_VIDEO_TARGETS[binding.target]}）${reference.use}` };
    });
    const source = schedule[index];
    const nearest = materials.frames.reduce((best, frame, i) => Math.abs(frame.ptsSeconds - source.startSeconds) < Math.abs(materials.frames[best].ptsSeconds - source.startSeconds) ? i : best, 0);
    return { ...shot, duration_sec: sourcePrompt ? shot.duration_sec : durations[index], references: [{ image: analysis.input.image_urls.length + nearest + 1, role: 'motion', use: '借用此镜构图与可见姿态；动作先后以已确认时间计划为准', avoid: '不继承已替换的身份和场景；静帧不证明速度或接触顺序' }, ...selected] };
  });
  if (materials.bindings.some(binding => !usedBindings.has(binding.image))) throw new AppError({ code: 'STORYBOARD_VIDEO_REFERENCE_UNUSED', message: '有外观参考未分配到任何镜头，请确认角色是否出现后重试', status: 502, retryable: true });
  const plan = sanitizeStoryboardResult({ ...raw, shots }, {
    durationSeconds: analysis.input.duration_seconds,
    aspectRatio: analysis.input.aspect_ratio,
    referenceCount: materials.images.length,
    // 复刻的切点来自原片，不按目标时长的节奏预算收窄。
    sync: true,
  });
  const result = {
    ...plan,
    shots: plan.shots.map((shot, index) => ({ ...shot, source: {
      run_id: runId, start_seconds: schedule[index].startSeconds, end_seconds: schedule[index].endSeconds,
      boundary: schedule[index].boundary,
      frame_indices: analysis.frames.filter(frame => frame.ptsSeconds >= schedule[index].startSeconds && frame.ptsSeconds < schedule[index].endSeconds).map(frame => frame.index),
    } })),
    uncertainties: [...new Set([...plan.uncertainties, ...analysis.understanding.uncertainties])],
  };
  await runAsync('UPDATE storyboard_video_runs SET plan_json = ? WHERE run_id = ?', [JSON.stringify(result), runId]);
  return { plan: result, reference_images: materials.images, reference_labels: [...materials.bindings.map(binding => STORYBOARD_VIDEO_TARGETS[binding.target]), ...materials.frames.map(frame => `原片 ${frame.ptsSeconds}s`)] };
}

const STORYBOARD_CAMERA_FIELDS_BY_STRENGTH: Record<
  DirectingMethodStrength,
  Array<keyof DirectingMethodCameraGrammar>
> = {
  light: ['shot_selection', 'movement_triggers'],
  medium: ['shot_selection', 'movement_triggers', 'movement_patterns', 'axis_and_geography', 'cut_triggers'],
  strong: [
    'shot_selection',
    'movement_triggers',
    'movement_patterns',
    'axis_and_geography',
    'lens_distance',
    'reveal_strategy',
    'cut_triggers',
    'reaction_strategy',
    'anti_patterns',
  ],
};

const STORYBOARD_STRENGTH_RULES: Record<DirectingMethodStrength, string> = {
  light: '只把该方法的少数高辨识度镜头与节奏特征当作轻微口音，原故事仍占主导。',
  medium: '作为清晰的第二创作层，明显改变镜头组织与节奏，但不改变任何事件、人物或结局。',
  strong: '让所有兼容的方法特征贯穿全部分镜，同时仍然不得覆盖原故事事实。',
};

function compileStoryboardDirectingBlock(method: CompiledDirectingMethod) {
  const { ir, reconstruction, strength } = method;
  const grammar = ir.camera_grammar;
  const lines = [
    'Directing-method layer (anonymous: never write the director name, the school, or the preset id into the output):',
    `Strength — ${STORYBOARD_STRENGTH_RULES[strength]}`,
    `Narrative structure: ${ir.narrative_structure.join(' ')}`,
    `Temporal rhythm: ${ir.temporal_rhythm.join(' ')}`,
    `Staging: ${ir.staging.join(' ')}`,
    `Camera language: ${ir.camera_language.join(' ')}`,
    `Transitions: ${ir.transitions.join(' ')}`,
    `Sound strategy: ${ir.sound_strategy.join(' ')}`,
  ];
  if (ir.action_dynamics) {
    lines.push(
      `Action dynamics: amplitude 图${ir.action_dynamics.amplitude} speed 过${ir.action_dynamics.speed} effects 过${ir.action_dynamics.effects}`,
    );
  }
  if (grammar) {
    STORYBOARD_CAMERA_FIELDS_BY_STRENGTH[strength].forEach((field) => {
      const values = grammar[field];
      if (values?.length) lines.push(`Camera grammar / ${field.replaceAll('_', ' ')}: ${values.join(' ')}`);
    });
  }
  lines.push(
    reconstruction.shot_reconstruction
      ? 'Shot reconstruction: re-cut coverage. You may merge, split, reorder, retime, or re-cover the existing beats, and change shot size, angle, camera position, movement, and cut points. Every beat of the original story must still be present.'
      : 'Shot reconstruction: keep the existing paragraph and beat division. Change only shot size, angle, camera movement, and emphasis.',
    reconstruction.narrative_reconstruction
      ? 'Narrative reconstruction: you may reorder, interleave, delay, or compress only events and information that already exist in the source story.'
      : 'Narrative reconstruction: keep the source order of events and information release. Do not restructure the story.',
    'Camera-movement discipline: every move must be motivated by an existing action, a change of attention, spatial information, emotional pressure, power, or a physical obstacle already present in the source story. Never add a generic push-in, orbit, drone view, handheld shake, whip pan, or slow motion only because it sounds cinematic.',
  );
  return lines.join('\n');
}

function sanitizeStoryboardDirectResult(
  raw: Record<string, unknown>,
  shotCount: number,
  method: CompiledDirectingMethod,
  fallback: { title?: string; logline?: string },
  referenceCount: number,
) {
  const shots = Array.isArray(raw.shots) ? raw.shots : [];
  const normalizedShots = normalizeStoryboardShots(shots, 3, shotCount, true, referenceCount);
  const repaired = repairStoryContinuity(normalizeStoryboardScript(raw.script));
  const script = repaired.script;
  if (!script) {
    throw new AppError({
      code: 'STORYBOARD_DIRECT_SCRIPT_INVALID',
      message: '导演改写没有返回可读的分镜正文，请重试',
      status: 502,
      retryable: true,
    });
  }
  const list = (value: unknown, maxItems: number, maxLength: number) =>
    (Array.isArray(value) ? value : [])
      .map((item) => storyboardText(item, '', maxLength))
      .filter(Boolean)
      .slice(0, maxItems);
  return {
    title: storyboardText(raw.title, fallback.title || '导演改写分镜', 120),
    logline: storyboardText(raw.logline, fallback.logline || '', 300),
    script,
    shots: normalizedShots,
    changes: list(raw.changes, 6, 240),
    continuity_repairs: repaired.repairs,
    uncertainties: list(raw.uncertainties, 6, 240),
    directing: {
      preset: method.preset,
      strength: method.strength,
      shot_reconstruction: method.reconstruction.shot_reconstruction,
      narrative_reconstruction: method.reconstruction.narrative_reconstruction,
      ir: method.ir,
    },
  };
}

async function directStoryboardWithMethod(input: {
  script: string;
  title?: string;
  logline?: string;
  theme?: string;
  imageUrls: string[];
  shotCount: number;
  method: CompiledDirectingMethod;
}) {
  const resolvedImages = input.imageUrls.length
    ? await Promise.all(input.imageUrls.map(async (url) => (await resolveImageInputForXai(url)).url))
    : [];
  const system = [
    '你是分镜导演，负责把一段已经写好的故事正文改写成“同一故事的导演分镜版”。',
    '只改变“怎么讲”：景别、角度、机位、运镜、镜头顺序、段落覆盖、节奏、剪辑触发、反应镜头、声音重点和信息释放时机。不改变“讲什么”。',
    '硬边界：不得新增或删除人物、身份、关系、对白、道具、地点、结局和关键动作；不得补写原故事没有的前史、动机、超自然现象、招式、伤害或事件。原故事没有的信息，不能因为导演风格而补出来。',
    '原故事是唯一事实来源。改写后仍必须能一眼看出是同一个故事：同样的人物做同样的事，因果顺序和结果不变。',
    STORYBOARD_REFERENCE_POLICY,
    '重切是“换讲法”不是“再演一遍”：每个招式、每次攻击、每次停顿收势在成片里只发生一次、只占一个镜头；换机位补拍同一拍不得写成动作第二次发生。镜头必须递进——新招式、新目标、新距离或姿态变化；已拆解过的攻击不得再打一遍，已经收势的故事不得再出现停止攻击、',
    '每个运镜必须由原故事里已有的动作、注意力变化、空间信息、情绪压力、权力变化或物理障碍触发；运镜要说明类型和幅度，不要写泛泛的“电影感”。',
    '切点不得制造人物物理状态跳跃：姿态、位置和持物只能由段落里明确写出的动作改变。原故事里没有写出的起身、坐下、转身或位移，不能因为换了一个镜头就凭空出现或消失；上一镜结束时的姿态就是下一镜开头的姿态、',
    '正文每段对应一个镜头，段首用“[景别·角度]”或“[景别·角度·运镜]”标签；段数必须等于 shots 数量，且不少于 3 段；第 N 段就是第 N 个镜头，顺序完全一致。',
    '正文继续写动作、视线、反应和因果，禁止写“画面显示”“根据图片”“推断”“依据”等分析报告语言，也禁止输出导演姓名、流派名或方法编号。',
    `输出中文 JSON，不要输出 Markdown 或 JSON 之外的文字。shots 返回 3–${input.shotCount} 个连续镜头，每个镜头写清 start_state、action、end_state，且第 N+1 个镜头的 start_state 必须原样承接第 N 个镜头的 end_state。JSON 结构：{"title":"","logline":"","script":"","shots":[{"index":1,"timecode":"00:00.0","duration_sec":1.8,"shot_size":"","angle":"","camera":"","start_state":"","action":"","end_state":"","continuity":"","sound":"","transition":"","references":[{"image":1,"role":"palette","use":"具体借用内容","avoid":"不继承的内容"}]}],"changes":[""],"uncertainties":[""]}`,
    compileStoryboardDirectingBlock(input.method),
  ].join('\n');
  const theme = input.theme?.trim();
  const user: ChatUserContent = [
    {
      type: 'text',
      text: [
        '待改写的故事正文（唯一事实来源，不得增删事件），',
        input.title ? `标题：${input.title.slice(0, 120)}` : '',
        input.logline ? `概述，${input.logline.slice(0, 300)}` : '',
        input.script,
        '',
        `请改写成 3–${input.shotCount} 个镜头、正文段落与镜头一一对应的导演分镜版；人物、事件、因果和结局必须保持完全一致。`,
        theme ? `用户指定主题：${theme.slice(0, 500)}。改写必须继续围绕该主题。` : '',
        resolvedImages.length
          ? `随后附上 ${resolvedImages.length} 张原始参考图，只能用来核对人物、空间与动作依据，不得新增图片不支持的关键事实。`
          : '',
        'changes 只写 3–5 条本次改写实际做了什么（镜头、节奏、信息释放层面），不要复述故事情节。',
      ].filter(Boolean).join('\n'),
    },
    ...resolvedImages.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
  ];
  const result = await requestChatOptimizedPrompt({ system, user, maxTokens: CHAT_MAX_TOKENS, temperature: 0.3, label: '导演分镜' });
  return sanitizeStoryboardDirectResult(parseStoryboardJson(result.prompt), input.shotCount, input.method, {
    title: input.title,
    logline: input.logline,
  }, input.imageUrls.length);
}

function runAsync(sql: string, params: unknown[] = []): Promise<{ lastID: number; changes: number }> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function getAsync<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row as T | undefined);
    });
  });
}

function allAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve((rows as T[]) || []);
    });
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureMediaDir() {
  await fs.mkdir(mediaDir, { recursive: true });
}

async function ensureSchema() {
  await runAsync('PRAGMA foreign_keys = ON');
  await runAsync('PRAGMA journal_mode = WAL');
  await runAsync('PRAGMA busy_timeout = 5000');
  await runAsync(`
    CREATE TABLE IF NOT EXISTS generations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'generate',
      prompt TEXT NOT NULL,
      status TEXT NOT NULL,
      request_id TEXT,
      progress INTEGER DEFAULT 0,
      model TEXT,
      aspect_ratio TEXT,
      resolution TEXT,
      duration INTEGER,
      n INTEGER DEFAULT 1,
      error_message TEXT,
      meta_json TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await runAsync(`
    CREATE TABLE IF NOT EXISTS media_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      generation_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      prompt TEXT,
      mode TEXT,
      request_id TEXT,
      remote_url TEXT,
      local_path TEXT,
      result_url TEXT,
      mime_type TEXT,
      duration_sec INTEGER,
      sort_order INTEGER DEFAULT 0,
      status TEXT DEFAULT 'ready',
      progress INTEGER DEFAULT 0,
      phase TEXT,
      error_message TEXT,
      original_prompt TEXT,
      optimize_mode TEXT,
      optimize_provider TEXT,
      input_json TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(generation_id) REFERENCES generations(id)
    )
  `);

  // Lightweight migration for older single-file schema.
  const genCols = await allAsync<{ name: string }>('PRAGMA table_info(generations)');
  const names = new Set(genCols.map((c) => c.name));
  const add = async (name: string, ddl: string) => {
    if (!names.has(name)) await runAsync(`ALTER TABLE generations ADD COLUMN ${ddl}`);
  };
  await add('mode', "mode TEXT NOT NULL DEFAULT 'generate'");
  await add('request_id', 'request_id TEXT');
  await add('progress', 'progress INTEGER DEFAULT 0');
  await add('model', 'model TEXT');
  await add('aspect_ratio', 'aspect_ratio TEXT');
  await add('resolution', 'resolution TEXT');
  await add('duration', 'duration INTEGER');
  await add('n', 'n INTEGER DEFAULT 1');
  await add('error_message', 'error_message TEXT');
  await add('meta_json', 'meta_json TEXT');
  await add('updated_at', 'updated_at DATETIME');
  await add('pending_prompt', 'pending_prompt TEXT');
  await add('pending_mode', 'pending_mode TEXT');
  await add('phase', 'phase TEXT');
  await add('error_code', 'error_code TEXT');
  await add('error_retryable', 'error_retryable INTEGER DEFAULT 0');
  await add('archived_at', 'archived_at DATETIME');

  const assetCols = await allAsync<{ name: string }>('PRAGMA table_info(media_assets)');
  const assetNames = new Set(assetCols.map((c) => c.name));
  if (!assetNames.has('prompt')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN prompt TEXT');
  }
  if (!assetNames.has('mode')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN mode TEXT');
  }
  if (!assetNames.has('status')) {
    await runAsync("ALTER TABLE media_assets ADD COLUMN status TEXT DEFAULT 'ready'");
  }
  if (!assetNames.has('progress')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN progress INTEGER DEFAULT 0');
  }
  if (!assetNames.has('phase')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN phase TEXT');
  }
  if (!assetNames.has('error_message')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN error_message TEXT');
  }
  if (!assetNames.has('error_code')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN error_code TEXT');
  }
  if (!assetNames.has('request_id')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN request_id TEXT');
  }
  if (!assetNames.has('original_prompt')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN original_prompt TEXT');
  }
  if (!assetNames.has('optimize_mode')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN optimize_mode TEXT');
  }
  if (!assetNames.has('optimize_provider')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN optimize_provider TEXT');
  }
  if (!assetNames.has('input_json')) {
    await runAsync('ALTER TABLE media_assets ADD COLUMN input_json TEXT');
  }

  await runAsync(`
    CREATE TABLE IF NOT EXISTS generation_requests (
      idempotency_key TEXT PRIMARY KEY,
      generation_id INTEGER NOT NULL,
      request_hash TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(generation_id) REFERENCES generations(id) ON DELETE CASCADE
    )
  `);
  const generationRequestCols = await allAsync<{ name: string }>('PRAGMA table_info(generation_requests)');
  if (!generationRequestCols.some((column) => column.name === 'request_hash')) {
    await runAsync('ALTER TABLE generation_requests ADD COLUMN request_hash TEXT');
  }
  await runAsync(
    'CREATE INDEX IF NOT EXISTS idx_generations_created_at ON generations(created_at DESC, id DESC)',
  );
  await runAsync(
    'CREATE INDEX IF NOT EXISTS idx_generations_status ON generations(status, archived_at)',
  );
  await runAsync(
    'CREATE INDEX IF NOT EXISTS idx_assets_generation ON media_assets(generation_id, sort_order, id)',
  );

  // MV jobs: one song, a chain of integer-second segments cut from one master
  // decode. The master is the only clock; segment durations are recorded here
  // once and copied downstream, never recalculated per stage.
  await runAsync(`
    CREATE TABLE IF NOT EXISTS mv_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT,
      status TEXT NOT NULL DEFAULT 'segmenting',
      source_filename TEXT,
      source_duration_seconds REAL NOT NULL DEFAULT 0,
      production_timeline_seconds INTEGER NOT NULL DEFAULT 0,
      discarded_tail_seconds REAL NOT NULL DEFAULT 0,
      tail_discard_authorized INTEGER NOT NULL DEFAULT 0,
      master_path TEXT NOT NULL DEFAULT '',
      aspect_ratio TEXT,
      resolution TEXT,
      error_code TEXT,
      error_message TEXT,
      meta_json TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await runAsync(`
    CREATE TABLE IF NOT EXISTS mv_segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL,
      segment_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      start_seconds INTEGER NOT NULL,
      end_seconds INTEGER NOT NULL,
      duration_seconds INTEGER NOT NULL,
      local_range TEXT,
      audio_path TEXT NOT NULL DEFAULT '',
      predicted_frame_count INTEGER NOT NULL DEFAULT 0,
      predicted_output_seconds REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      generation_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(job_id, segment_id),
      FOREIGN KEY(job_id) REFERENCES mv_jobs(id) ON DELETE CASCADE
    )
  `);
  await runAsync('CREATE INDEX IF NOT EXISTS idx_mv_segments_job ON mv_segments(job_id, position)');
  await runAsync('CREATE INDEX IF NOT EXISTS idx_mv_jobs_created_at ON mv_jobs(created_at DESC, id DESC)');
  // Production layer columns: the beat written for a segment and the prompt that
  // actually went upstream, so a segment can be audited and replayed.
  const mvSegmentCols = await allAsync<{ name: string }>('PRAGMA table_info(mv_segments)');
  const mvSegmentNames = new Set(mvSegmentCols.map((c) => c.name));
  if (!mvSegmentNames.has('plan_json')) {
    await runAsync('ALTER TABLE mv_segments ADD COLUMN plan_json TEXT');
  }
  if (!mvSegmentNames.has('submitted_prompt')) {
    await runAsync('ALTER TABLE mv_segments ADD COLUMN submitted_prompt TEXT');
  }
  // The acceptance result of the generated clip: what the machine heard in the
  // clip, what it should have heard, and why it was accepted or rejected.
  if (!mvSegmentNames.has('asr_check_json')) {
    await runAsync('ALTER TABLE mv_segments ADD COLUMN asr_check_json TEXT');
  }
  // How many times this segment has been generated. The acceptance loop counts
  // on it to stop after a bounded number of billable retries.
  if (!mvSegmentNames.has('attempt')) {
    await runAsync('ALTER TABLE mv_segments ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0');
  }

  // Agent sessions: one row per conversation, messages in their own table so a
  // long session never grows a single meta blob (the lesson of the 1.1 GB
  // inline-payload era). Media never enters content_json as base64 声images
  // are stored as URLs, same discipline as media_assets.
  await runAsync(`
    CREATE TABLE IF NOT EXISTS agent_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      model TEXT,
      meta_json TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await runAsync(`
    CREATE TABLE IF NOT EXISTS agent_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      content_json TEXT NOT NULL,
      meta_json TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
    )
  `);
  await runAsync('CREATE INDEX IF NOT EXISTS idx_agent_messages_session ON agent_messages(session_id, id)');
  await runAsync('CREATE INDEX IF NOT EXISTS idx_agent_sessions_updated ON agent_sessions(updated_at DESC, id DESC)');
  // 上次进程里仍在跑的会话标记为 interrupted：不自动续跑（对齐视频任务
  // 「提交阶段中断不自动重提」的保守原则），用户可以手动继续。
  await runAsync(
    "UPDATE agent_sessions SET status = 'interrupted' WHERE status = 'running'",
  );

  // 视频反推：一次「看视频 修复述待确认的编译提示词」的完整留痕。
  // 证据（时间事实、采样点、理解、交付物）全部落库，因为「当时看到的是哪几帧。
  // 用户确认了什么」是之后复查结论是否可信的唯一依据，不能只留在内存里。
  await runAsync(`
    CREATE TABLE IF NOT EXISTS video_reverse_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_url TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      local_path TEXT,
      mode TEXT NOT NULL DEFAULT 'AUTO',
      status TEXT NOT NULL,
      probe_json TEXT,
      frames_json TEXT,
      understanding_json TEXT,
      confirmation_json TEXT,
      deliverable_json TEXT,
      error TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await runAsync('CREATE INDEX IF NOT EXISTS idx_video_reverse_runs_created ON video_reverse_runs(created_at DESC, id DESC)');
  await runAsync(`CREATE TABLE IF NOT EXISTS storyboard_video_runs (
    run_id INTEGER PRIMARY KEY REFERENCES video_reverse_runs(id) ON DELETE CASCADE,
    input_json TEXT NOT NULL,
    plan_json TEXT
  )`);
  // 上一次进程里仍在观察的运行不可能还在跑（观察是同步的），标为失败而不假装成功。
  await runAsync(
    "UPDATE video_reverse_runs SET status = 'failed', error = '服务重启中断' WHERE status = 'observing'",
  );

  // Existing rows with media are ready; empty rows stay pending/failed if already set.
  await runAsync(`
    UPDATE media_assets
    SET status = CASE
      WHEN result_url IS NOT NULL AND result_url != '' THEN 'ready'
      WHEN remote_url IS NOT NULL AND remote_url != '' AND (result_url IS NULL OR result_url = '') THEN 'failed'
      ELSE COALESCE(NULLIF(status, ''), 'ready')
    END
    WHERE status IS NULL OR status = ''
  `);

  // Backfill asset prompts from parent generation when missing.
  await runAsync(`
    UPDATE media_assets
    SET prompt = (
      SELECT g.prompt FROM generations g WHERE g.id = media_assets.generation_id
    )
    WHERE prompt IS NULL OR prompt = ''
  `);

  // Migrate legacy single result columns into media_assets if present.
  //
  // This block previously ran `SELECT * FROM generations` and then one
  // `SELECT * FROM media_assets WHERE generation_id = ?` per generation, purely to
  // discover that every generation already owned assets and `continue`. Both tables
  // store their inline base64 reference frames in `meta_json`/`input_json`, so on a
  // mature database that no-op migration pulled the entire blob payload (gigabytes)
  // into the V8 heap on every single boot. It now reads only the legacy scalar
  // columns, and only the rows that can still need the backfill.
  if (names.has('result_url') || names.has('local_path') || names.has('remote_url')) {
    const legacyColumn = (name: string) => (names.has(name) ? `g.${name}` : 'NULL');
    const legacyColumns = {
      result_url: legacyColumn('result_url'),
      local_path: legacyColumn('local_path'),
      remote_url: legacyColumn('remote_url'),
    };
    const legacy = await allAsync<{
      id: number;
      type: GenerationType;
      prompt: string | null;
      mode: GenerationMode | null;
      result_url: string | null;
      local_path: string | null;
      remote_url: string | null;
    }>(
      `SELECT g.id, g.type, g.prompt, g.mode,
              ${legacyColumns.result_url} AS result_url,
              ${legacyColumns.local_path} AS local_path,
              ${legacyColumns.remote_url} AS remote_url
         FROM generations g
        WHERE NOT EXISTS (SELECT 1 FROM media_assets a WHERE a.generation_id = g.id)
          AND (${Object.values(legacyColumns).map((column) => `${column} IS NOT NULL`).join(' OR ')})`,
    );

    for (const row of legacy) {
      const resultUrl = row.result_url;
      const localPath = row.local_path;
      const remoteUrl = row.remote_url;
      if (!resultUrl && !localPath && !remoteUrl) continue;
      await runAsync(
        `INSERT INTO media_assets
          (generation_id, kind, prompt, mode, remote_url, local_path, result_url, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
        [
          row.id,
          row.type,
          row.prompt ?? null,
          row.mode ?? 'generate',
          remoteUrl ?? null,
          localPath ?? null,
          resultUrl ?? null,
        ],
      );
    }
  }

  await runAsync(`
    CREATE TABLE IF NOT EXISTS api_providers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      api_key TEXT NOT NULL DEFAULT '',
      health_path TEXT NOT NULL DEFAULT '/v1/models',
      chat_model TEXT NOT NULL DEFAULT 'grok-4.3',
      chat_endpoint TEXT NOT NULL DEFAULT 'chat_completions',
      is_active INTEGER NOT NULL DEFAULT 0,
      last_probe_status TEXT,
      last_probe_message TEXT,
      last_probe_latency_ms INTEGER,
      last_probed_at DATETIME,
      last_models_json TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const providerCols = await allAsync<{ name: string }>('PRAGMA table_info(api_providers)');
  const providerNames = new Set(providerCols.map((column) => column.name));
  if (!providerNames.has('last_models_json')) {
    await runAsync('ALTER TABLE api_providers ADD COLUMN last_models_json TEXT');
  }
  if (!providerNames.has('chat_endpoint')) {
    await runAsync("ALTER TABLE api_providers ADD COLUMN chat_endpoint TEXT NOT NULL DEFAULT 'chat_completions'");
  }

  await runAsync(`
    CREATE TABLE IF NOT EXISTS api_capability_bindings (
      capability TEXT PRIMARY KEY,
      provider_id INTEGER,
      model_id TEXT NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(provider_id) REFERENCES api_providers(id) ON DELETE SET NULL
    )
  `);

  const providerCount = await getAsync<{ count: number }>('SELECT COUNT(*) as count FROM api_providers');
  if ((providerCount?.count || 0) === 0 && (ENV_XAI_API_BASE_URL || ENV_XAI_API_KEY)) {
    await runAsync(
      `INSERT INTO api_providers
        (name, base_url, api_key, health_path, chat_model, is_active, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP)`,
      [
        '默认环境变量',
        ENV_XAI_API_BASE_URL,
        ENV_XAI_API_KEY,
        ENV_XAI_HEALTH_PATH,
        ENV_XAI_CHAT_MODEL,
      ],
    );
  }

  // Migrate legacy single-active provider into per-capability bindings once.
  const bindingCount = await getAsync<{ count: number }>(
    'SELECT COUNT(*) as count FROM api_capability_bindings',
  );
  if ((bindingCount?.count || 0) === 0) {
    const legacyActive = await getAsync<ApiProviderRow>(
      'SELECT * FROM api_providers WHERE is_active = 1 ORDER BY id DESC LIMIT 1',
    );
    const fallbackProvider =
      legacyActive ||
      (await getAsync<ApiProviderRow>('SELECT * FROM api_providers ORDER BY id ASC LIMIT 1'));
    // 只迁移最初的三个能力。「视频理解」是后加的可选能力，绝不能被顺手绑上，
    // 一旦绑上，带视频的 turn 就会被路由到这个供应源+ DEFAULT_MODELS 里的 MiMo 模型 id，
    // 而那个供应源很可能根本不认视频块——等于默认把功能弄坏。
    for (const capability of ['chat', 'image', 'video'] as const) {
      const modelId =
        capability === 'chat'
          ? fallbackProvider?.chat_model || DEFAULT_MODELS.chat
          : DEFAULT_MODELS[capability];
      await runAsync(
        `INSERT INTO api_capability_bindings (capability, provider_id, model_id, updated_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
        [capability, fallbackProvider?.id ?? null, modelId],
      );
    }
  }

  await loadCapabilityBindingsFromDb();
  await ensureEnvVideoUnderstandingBinding();
}

/**
 * env 里给了视频理解的地址+密钥时，自动建一条provider 并绑定`video_understanding`。
 *
 * 只在「这个能力还没有任何绑定」时动手：一旦用户在设置页显式绑过，就以设置页为准，
 * 后续启动不会被.env 覆盖。没有env 时这个函数什么都不做——*默认必须是关系*：
 * 否则每个库都会把带视频的 turn 路由到一个不支持视频的模型上。
 */
async function ensureEnvVideoUnderstandingBinding() {
  if (!ENV_VIDEO_UNDERSTANDING_BASE_URL || !ENV_VIDEO_UNDERSTANDING_API_KEY) return;
  const existing = await getBindingRow('video_understanding');
  if (existing?.provider_id) return;

  const model = ENV_VIDEO_UNDERSTANDING_MODEL || DEFAULT_MODELS.video_understanding;
  // 认不出来就说明这个模型不支持视频块，绑上去只会让用户白花钱。
  if (resolveVideoDialect(model, ENV_VIDEO_UNDERSTANDING_BASE_URL) === 'none') {
    console.warn(
      `[video_understanding] 忽略 .env 配置：模型${model} 不在已知支持视频的名单里（mimo-* / MiniMax-M3*）。`,
    );
    return;
  }

  const inserted = await runAsync(
    `INSERT INTO api_providers
      (name, base_url, api_key, health_path, chat_model, chat_endpoint, is_active, updated_at)
     VALUES (?, ?, ?, ?, ?, 'chat_completions', 0, CURRENT_TIMESTAMP)`,
    [
      'env 视频理解',
      ENV_VIDEO_UNDERSTANDING_BASE_URL,
      ENV_VIDEO_UNDERSTANDING_API_KEY,
      ENV_XAI_HEALTH_PATH,
      model,
    ],
  );
  await runAsync(
    `INSERT INTO api_capability_bindings (capability, provider_id, model_id, updated_at)
     VALUES ('video_understanding', ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(capability) DO UPDATE SET
       provider_id = excluded.provider_id,
       model_id = excluded.model_id,
       updated_at = excluded.updated_at`,
    [inserted.lastID, model],
  );
  console.log(`[video_understanding] 已按 .env 绑定 ${ENV_VIDEO_UNDERSTANDING_BASE_URL} / ${model}`);
  await loadCapabilityBindingsFromDb();
}

async function listProviderRows() {
  return allAsync<ApiProviderRow>('SELECT * FROM api_providers ORDER BY updated_at DESC, id DESC');
}

async function getProviderRow(id: number) {
  return getAsync<ApiProviderRow>('SELECT * FROM api_providers WHERE id = ?', [id]);
}

async function getBindingRow(capability: Capability) {
  return getAsync<CapabilityBindingRow>(
    'SELECT * FROM api_capability_bindings WHERE capability = ?',
    [capability],
  );
}

async function loadCapabilityBindingsFromDb() {
  for (const capability of CAPABILITIES) {
    const binding = await getBindingRow(capability);
    if (!binding) {
      applyCapabilityRuntime(emptyCapabilityRuntime(capability));
      continue;
    }
    const provider = binding.provider_id ? await getProviderRow(binding.provider_id) : null;
    if (provider) {
      applyCapabilityRuntime({
        capability,
        providerId: provider.id,
        providerName: provider.name,
        baseUrl: normalizeBaseUrl(provider.base_url || ''),
        apiKey: provider.api_key || '',
        healthPath: provider.health_path || ENV_XAI_HEALTH_PATH,
        modelId: binding.model_id || DEFAULT_MODELS[capability],
        chatEndpoint: normalizeChatEndpoint(provider.chat_endpoint),
        source: 'binding',
      });
    } else {
      applyCapabilityRuntime({
        ...emptyCapabilityRuntime(capability),
        modelId: binding.model_id || DEFAULT_MODELS[capability],
      });
    }
  }
}

async function upsertCapabilityBinding(input: {
  capability: Capability;
  providerId: number | null;
  modelId: string;
}) {
  const modelId = input.modelId.trim() || DEFAULT_MODELS[input.capability];
  if (!modelId) {
    throw new AppError({
      code: 'MODEL_REQUIRED',
      message: '请填写模型ID',
      status: 400,
      retryable: false,
    });
  }
  if (input.providerId != null) {
    const provider = await getProviderRow(input.providerId);
    if (!provider) {
      throw new AppError({ code: 'PROVIDER_NOT_FOUND', message: '供应源不存在', status: 404 });
    }
    // 本机 z-image 的模型id 会参与家族判定，绑错供应源就会静默把线上源接回本地
    // 推理（反之亦然）。这里直接拒绝，给出可执行的修复说法而不是留下矛盾状态。
    // 判定口径与请求路由保持一致：整条链路最终会被判成哪个家族，决定这次绑定合不合法。
    const providerIsLocalZImage =
      detectProviderFamily(normalizeBaseUrl(provider.base_url || ''), LOCAL_Z_IMAGE_MODEL) === 'local-z-image';
    const modelIsLocalZImage = modelId === LOCAL_Z_IMAGE_MODEL || modelId.startsWith('z-image-local');
    if (modelIsLocalZImage && !providerIsLocalZImage) {
      throw new AppError({
        code: 'MODEL_PROVIDER_MISMATCH',
        message: `模型 ${LOCAL_Z_IMAGE_MODEL} 属于本机 z-image 供应源；请为「{provider.name}」填写它自己的模型ID`,
        status: 400,
      });
    }
    const providerIsLocalQwen = normalizeBaseUrl(provider.base_url || '').toLowerCase() === LOCAL_QWEN_IMAGE_BASE_URL;
    const modelIsLocalQwen = modelId === LOCAL_QWEN_IMAGE_MODEL;
    if (modelIsLocalQwen !== providerIsLocalQwen) {
      throw new AppError({ code: 'MODEL_PROVIDER_MISMATCH', message: `模型 ${LOCAL_QWEN_IMAGE_MODEL} 只属于本机Qwen Image 2.1 供应源，该供应源也仅支持此模型`, status: 400 });
    }
    if (providerIsLocalQwen && input.capability !== 'image') {
      throw new AppError({ code: 'LOCAL_QWEN_IMAGE_ONLY', message: '本机 Qwen Image 2.1 仅支持图片能力', status: 400 });
    }
    if (providerIsLocalZImage && !modelIsLocalZImage) {
      throw new AppError({
        code: 'MODEL_PROVIDER_MISMATCH',
        message: `本机 z-image 供应源只支持模型 ${LOCAL_Z_IMAGE_MODEL}`,
        status: 400,
      });
    }
  }
  await runAsync(
    `INSERT INTO api_capability_bindings (capability, provider_id, model_id, updated_at)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(capability) DO UPDATE SET
       provider_id = excluded.provider_id,
       model_id = excluded.model_id,
       updated_at = CURRENT_TIMESTAMP`,
    [input.capability, input.providerId, modelId],
  );
  await loadCapabilityBindingsFromDb();
  return toPublicBinding(capabilityRuntime[input.capability]);
}

async function saveProviderProbe(id: number, probe: GrokProbeResult | GrokDiagnostics) {
  const diagnostics =
    'models' in probe
      ? JSON.stringify({
          models: probe.models,
          modelTests: probe.modelTests,
          recommendedChatModel: probe.recommendedChatModel ?? null,
          recommendedImageModel: probe.recommendedImageModel ?? null,
          recommendedVideoModel: probe.recommendedVideoModel ?? null,
        })
      : null;
  await runAsync(
    `UPDATE api_providers
     SET last_probe_status = ?, last_probe_message = ?, last_probe_latency_ms = ?,
         last_probed_at = ?, last_models_json = COALESCE(?, last_models_json), updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [probe.status, probe.message, probe.latencyMs ?? null, probe.checkedAt, diagnostics, id],
  );
}

/**
 * Inline reference media is the multi-megabyte part of a record, so a single-record
 * read includes it only when asked. When `include_inline` is absent the caller's
 * default applies: full for the detail endpoint (opening a record needs its replay
 * data), slim for the refresh poller (it only needs status and progress).
 */
function wantsInlinePayload(raw: unknown, fallback: boolean) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = String(raw).trim().toLowerCase();
  if (value === '0' || value === 'false' || value === 'no' || value === 'off' || value === 'slim') {
    return false;
  }
  if (value === '1' || value === 'true' || value === 'yes' || value === 'on' || value === 'full') {
    return true;
  }
  return fallback;
}

function publicMediaUrl(relativePath: string) {
  return `${PUBLIC_BASE_URL}/media/${relativePath.replace(/\\/g, '/')}`;
}

function mimeFromExt(ext: string) {
  const e = ext.replace('.', '').toLowerCase();
  if (e === 'png') return 'image/png';
  if (e === 'jpg' || e === 'jpeg') return 'image/jpeg';
  if (e === 'webp') return 'image/webp';
  if (e === 'gif') return 'image/gif';
  if (e === 'mp4') return 'video/mp4';
  if (e === 'webm') return 'video/webm';
  if (e === 'mp3') return 'audio/mpeg';
  if (e === 'wav') return 'audio/wav';
  if (e === 'flac') return 'audio/flac';
  return 'application/octet-stream';
}

/** True when URL points at our local /media store (not reachable by xAI). */
function isLocalMediaUrl(url: string) {
  if (!url || url.startsWith('data:')) return false;
  try {
    const u = new URL(url, PUBLIC_BASE_URL);
    if (u.pathname.startsWith('/media/')) {
      if (
        u.hostname === 'localhost' ||
        u.hostname === '127.0.0.1' ||
        (PUBLIC_BASE_URL && url.startsWith(`${PUBLIC_BASE_URL}/media/`))
      ) {
        return true;
      }
      // Relative-style absolute on same public host.
      if (PUBLIC_BASE_URL) {
        try {
          const pub = new URL(PUBLIC_BASE_URL);
          if (u.host === pub.host) return true;
        } catch {
          // ignore
        }
      }
    }
  } catch {
    if (url.startsWith('/media/')) return true;
  }
  return false;
}

function localMediaFilename(url: string) {
  try {
    const u = new URL(url, PUBLIC_BASE_URL);
    const parts = u.pathname.split('/').filter(Boolean);
    const idx = parts.indexOf('media');
    if (idx >= 0 && parts[idx + 1]) return decodeURIComponent(parts.slice(idx + 1).join('/'));
  } catch {
    // ignore
  }
  if (url.startsWith('/media/')) return decodeURIComponent(url.slice('/media/'.length));
  return null;
}

/**
 * xAI image edit accepts:
 * - public URL
 * - base64 data URI (data:image/jpeg;base64,...)
 * Localhost /media URLs are not public 是convert file to data URI.
 */
async function resolveImageInputForXai(imageUrl: string): Promise<{
  url: string;
  source: 'data-uri' | 'public-url' | 'local-file';
}> {
  if (!imageUrl || typeof imageUrl !== 'string') {
    throw new Error('image_url is required');
  }
  const trimmed = imageUrl.trim();
  if (trimmed.startsWith('data:image/')) {
    const comma = trimmed.indexOf(',');
    const estimatedBytes = comma >= 0 ? Math.ceil((trimmed.length - comma - 1) * 0.75) : 0;
    if (estimatedBytes > MAX_UPLOAD_BYTES) {
      throw new AppError({
        code: 'IMAGE_TOO_LARGE',
        message: `参考图不能超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 ** 2)}MB`,
        status: 413,
      });
    }
    return { url: trimmed, source: 'data-uri' };
  }
  if (trimmed.startsWith('data:')) {
    throw new Error('Only image data URIs are supported for edit source');
  }

  if (isLocalMediaUrl(trimmed)) {
    const filename = localMediaFilename(trimmed);
    if (!filename) throw new Error('Invalid local media URL');
    const absolutePath = safeMediaPath(filename);
    const buf = await fs.readFile(absolutePath);
    const ext = path.extname(filename) || '.jpg';
    const mime = mimeFromExt(ext);
    if (!mime.startsWith('image/')) {
      throw new Error('Local media is not an image file');
    }
    return {
      url: `data:${mime};base64,${buf.toString('base64')}`,
      source: 'local-file',
    };
  }

  // Already a public remote URL (e.g. imgen.x.ai) 地pass through.
  try {
    const remote = new URL(trimmed);
    if (remote.protocol !== 'https:' && remote.protocol !== 'http:') throw new Error('protocol');
  } catch {
    throw new AppError({
      code: 'INVALID_IMAGE_URL',
      message: '参考图地址必须是HTTP(S) URL 或图片文件',
      status: 400,
    });
  }
  return { url: trimmed, source: 'public-url' };
}

/**
 * gpt-image 的图片编辑按官方合同一multipart，参考图必须以文件字节上传。
 * `resolveImageInputForXai` 已经把本机素材还原成 data URI（常见路径），
 * 只有用户给的是公网地址时才真的去取一次。
 */
async function resolveImageBytesForOpenAiEdit(source: {
  url: string;
  source: 'data-uri' | 'public-url' | 'local-file';
}): Promise<{ filename: string; mimeType: string; bytes: Buffer }> {
  const assertSize = (bytes: Buffer, mimeType: string) => {
    if (bytes.length === 0) {
      throw new AppError({
        code: 'IMAGE_EDIT_SOURCE_EMPTY',
        message: '参考图内容为空，无法提交图片编辑',
        status: 400,
        retryable: false,
      });
    }
    if (bytes.length > MAX_UPLOAD_BYTES) {
      throw new AppError({
        code: 'IMAGE_TOO_LARGE',
        message: `参考图不能超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 ** 2)}MB`,
        status: 413,
        retryable: false,
      });
    }
    return { filename: `input.${extensionForMimeType(mimeType, 'png')}`, mimeType, bytes };
  };

  if (source.url.startsWith('data:')) {
    const comma = source.url.indexOf(',');
    const header = comma >= 0 ? source.url.slice(5, comma) : '';
    const mimeType = header.split(';')[0] || 'image/png';
    const bytes = Buffer.from(comma >= 0 ? source.url.slice(comma + 1) : '', 'base64');
    return assertSize(bytes, mimeType);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetchMediaResponse(source.url, 'image', controller.signal);
    if (!response.ok) {
      throw new AppError({
        code: 'IMAGE_EDIT_SOURCE_FETCH_FAILED',
        message: `参考图下载失败，${response.status}），请改用本机素材或重新上传`,
        status: 502,
        retryable: false,
      });
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim() || 'image/png';
    return assertSize(bytes, mimeType);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 图片上游调用只此一处：普通出图、背景图、以后新增的调用方都走它，避免各家方言
 * （openai 的 multipart、agnes 的 extra_body、openrouter 的 input_references）
 * 在第二条手写路径里漂移。返回上游原始 `data` 数组，落盘与记账由调用方决定。
 */
async function requestImageFromUpstream(input: {
  prompt: string;
  mode: GenerationMode | string;
  imageUrl?: string | null;
  family: ProviderFamily;
  model: string;
  count: number;
  responseFormat?: string;
  aspectRatio?: string | null;
  resolution?: string | null;
}): Promise<{ data?: Array<{ url?: string | null; b64_json?: string | null; mime_type?: string | null; media_type?: string | null }> }> {
  const body = adaptImageBody(input.family, {
    prompt: input.prompt,
    model: input.model,
    count: input.count,
    response_format: input.responseFormat,
    aspect_ratio: input.aspectRatio || null,
    resolution: input.resolution || null,
  });
  if (input.mode === 'edit') {
    if (!input.imageUrl) {
      throw new AppError({ code: 'IMAGE_EDIT_SOURCE_REQUIRED', message: '图片编辑缺少参考图，请重新选择或上传', status: 400 });
    }
    const resolvedImage = await resolveImageInputForXai(String(input.imageUrl));
    if (input.family === 'openai-image') {
      const form = buildOpenAiImageEditForm({
        prompt: input.prompt,
        model: input.model,
        count: input.count,
        aspectRatio: input.aspectRatio || null,
        resolution: input.resolution || null,
        image: await resolveImageBytesForOpenAiEdit(resolvedImage),
      });
      return requestImageItems(
        input.family,
        (payload) => xaiFetch('image', '/v1/images/edits', { method: 'POST', body: payload as FormData }) as Promise<never>,
        form,
        input.count,
      ) as Promise<{ data?: Array<{ url?: string | null; b64_json?: string | null; mime_type?: string | null; media_type?: string | null }> }>;
    }
    adaptImageEditSource(input.family, body, resolvedImage.url);
    return requestImageItems(
      input.family,
      (payload) => xaiFetch('image', input.family === 'openrouter' ? '/v1/images' : '/v1/images/edits', { method: 'POST', body: JSON.stringify(payload) }) as Promise<never>,
      body,
      input.count,
    ) as Promise<{ data?: Array<{ url?: string | null; b64_json?: string | null; mime_type?: string | null; media_type?: string | null }> }>;
  }
  return requestImageItems(
    input.family,
    (payload) => xaiFetch('image', input.family === 'openrouter' ? '/v1/images' : '/v1/images/generations', { method: 'POST', body: JSON.stringify(payload) }) as Promise<never>,
    body,
    input.count,
  ) as Promise<{ data?: Array<{ url?: string | null; b64_json?: string | null; mime_type?: string | null; media_type?: string | null }> }>;
}

function decodeAutoDlDataUri(
  value: string,
  pattern: RegExp,
  unsupportedCode: string,
  unsupportedMessage: string,
  tooLargeCode: string,
  tooLargeMessage: string,
) {
  const match = value.match(pattern);
  if (!match) {
    throw new AppError({ code: unsupportedCode, message: unsupportedMessage, status: 400 });
  }
  const buffer = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
  if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) {
    throw new AppError({ code: tooLargeCode, message: tooLargeMessage, status: 413 });
  }
  return { mime: match[1].toLowerCase(), buffer };
}

/**
 * 出站参考素材的提供方标签。默认`autodl` 保持历史行为不变（MiniMax 官方走的也是这条
 * 路径，报错文案沿用AutoDL 措辞）；Wan3 显式无`apiaw`，错误码与文案才不会张冠李戴。
 */
type ReferenceMediaProvider = 'autodl' | 'apiaw' | 'goanyai';
const REFERENCE_MEDIA_PROVIDER_LABELS: Record<ReferenceMediaProvider, { label: string; prefix: string }> = {
  autodl: { label: 'AutoDL', prefix: 'AUTODL' },
  apiaw: { label: 'Wan3', prefix: 'APIAW' },
  goanyai: { label: 'GoAnyAI', prefix: 'GOANYAI' },
};

async function resolveReferenceImageInput(
  imageUrl: string,
  provider: ReferenceMediaProvider = 'autodl',
): Promise<string> {
  const { label, prefix } = REFERENCE_MEDIA_PROVIDER_LABELS[provider];
  const trimmed = String(imageUrl || '').trim();
  if (!trimmed) {
    throw new AppError({ code: `${prefix}_IMAGE_REQUIRED`, message: `缺少 ${label} 参考图片`, status: 400 });
  }

  if (provider === 'goanyai') {
    // GoAnyAI 渠道只收公网地址：本机素材改写成 PUBLIC_BASE_URL 下的公网链接，
    // 没有公网入口就当场报错，不做内联（上游会拒 data URI）。
    if (isLocalMediaUrl(trimmed)) {
      const filename = localMediaFilename(trimmed);
      if (!filename) {
        throw new AppError({ code: 'INVALID_IMAGE_URL', message: '本地参考图地址无效', status: 400 });
      }
      return goanyaiPublicMediaUrl(filename, '参考图');
    }
    return assertGoAnyAiPublicReference(trimmed, '参考图');
  }

  if (trimmed.startsWith('data:')) {
    decodeAutoDlDataUri(
      trimmed,
      /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i,
      `${prefix}_IMAGE_FORMAT_UNSUPPORTED`,
      `${label} 参考图仅支持JPG、PNG 或WebP`,
      'IMAGE_TOO_LARGE',
      `参考图不能为空且不能超过${Math.round(MAX_UPLOAD_BYTES / 1024 ** 2)}MB`,
    );
    return trimmed;
  }

  if (isLocalMediaUrl(trimmed)) {
    const filename = localMediaFilename(trimmed);
    if (!filename) {
      throw new AppError({ code: 'INVALID_IMAGE_URL', message: '本地参考图地址无效', status: 400 });
    }
    const mime = mimeFromExt(path.extname(filename));
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
      throw new AppError({
        code: `${prefix}_IMAGE_FORMAT_UNSUPPORTED`,
        message: `${label} 参考图仅支持JPG、PNG 或WebP`,
        status: 400,
      });
    }
    const buffer = await fs.readFile(safeMediaPath(filename));
    if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) {
      throw new AppError({
        code: 'IMAGE_TOO_LARGE',
        message: `参考图不能为空且不能超过${Math.round(MAX_UPLOAD_BYTES / 1024 ** 2)}MB`,
        status: 413,
      });
    }
    return `data:${mime};base64,${buffer.toString('base64')}`;
  }

  try {
    const remote = new URL(trimmed);
    if (remote.protocol !== 'https:' && remote.protocol !== 'http:') throw new Error('protocol');
  } catch {
    throw new AppError({
      code: 'INVALID_IMAGE_URL',
      message: `${label} 参考图必须是HTTP(S) URL、base64 或图片文件`,
      status: 400,
    });
  }
  return trimmed;
}

/** 兼容旧调用点：默认仍在AutoDL 语义。*/
function resolveImageInputForAutoDl(imageUrl: string): Promise<string> {
  return resolveReferenceImageInput(imageUrl, 'autodl');
}

async function resolveReferenceAudioInput(
  audioUrl: string,
  provider: ReferenceMediaProvider = 'autodl',
): Promise<string> {
  const { label, prefix } = REFERENCE_MEDIA_PROVIDER_LABELS[provider];
  const trimmed = String(audioUrl || '').trim();
  if (!trimmed) {
    throw new AppError({ code: `${prefix}_AUDIO_REQUIRED`, message: '参考音频地址为空', status: 400 });
  }
  if (provider === 'goanyai') {
    // 同参考图：只收公网地址，本机素材靠 PUBLIC_BASE_URL 改写，没有公网入口就报错。
    if (isLocalMediaUrl(trimmed)) {
      const filename = localMediaFilename(trimmed);
      if (!filename) {
        throw new AppError({ code: 'INVALID_AUDIO_URL', message: '本地参考音频地址无效', status: 400 });
      }
      return goanyaiPublicMediaUrl(filename, '参考音频');
    }
    return assertGoAnyAiPublicReference(trimmed, '参考音频');
  }
  // 本机中转述MP4/FLAC 只有 AutoDL 收；Wan3 文档只收 mp3、wav。
  const dataUriPattern =
    provider === 'apiaw'
      ? /^data:(audio\/(?:mpeg|wav|x-wav)|video\/mp4);base64,([A-Za-z0-9+/=\s]+)$/i
      : /^data:(audio\/(?:mpeg|wav|x-wav|flac|mp4)|video\/mp4);base64,([A-Za-z0-9+/=\s]+)$/i;
  const acceptedMessage =
    provider === 'apiaw'
      ? 'Wan3 参考音频仅支持 MP3 或 WAV（MP4 会先抽出音轨）'
      : 'AutoDL 参考音频仅支持 MP3、WAV、MP4 或 FLAC';
  const localExtensions = provider === 'apiaw' ? ['.mp3', '.wav', '.mp4'] : ['.mp3', '.wav', '.mp4', '.flac'];

  if (trimmed.startsWith('data:')) {
    const decoded = decodeAutoDlDataUri(
      trimmed,
      dataUriPattern,
      `${prefix}_AUDIO_FORMAT_UNSUPPORTED`,
      acceptedMessage,
      'AUDIO_TOO_LARGE',
      `参考音频不能为空且不能超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 ** 2)}MB`,
    );
    return referenceAudioDataUri(decoded.buffer, decoded.mime, MAX_UPLOAD_BYTES);
  }

  if (isLocalMediaUrl(trimmed)) {
    const filename = localMediaFilename(trimmed);
    if (!filename || !localExtensions.includes(path.extname(filename).toLowerCase())) {
      throw new AppError({
        code: `${prefix}_AUDIO_FORMAT_UNSUPPORTED`,
        message: acceptedMessage,
        status: 400,
      });
    }
    const mime = mimeFromExt(path.extname(filename));
    const buffer = await fs.readFile(safeMediaPath(filename));
    if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) {
      throw new AppError({
        code: 'AUDIO_TOO_LARGE',
        message: `参考音频不能为空且不能超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 ** 2)}MB`,
        status: 413,
      });
    }
    return referenceAudioDataUri(buffer, mime, MAX_UPLOAD_BYTES);
  }

  let remote: URL;
  try {
    remote = new URL(trimmed);
    if (remote.protocol !== 'https:' && remote.protocol !== 'http:') throw new Error('protocol');
  } catch {
    throw new AppError({
      code: 'INVALID_AUDIO_URL',
      message: `${label} 参考音频必须是 HTTP(S) URL、base64 或音频文件`,
      status: 400,
    });
  }

  // MP4 声音样本必须先本地抽音轨：两家的 ref_audio 都只接受音频容器，408）。
  // 下载失败如实报网络原因，不要误报成「地址格式不对」。
  if (remote.pathname.toLowerCase().endsWith('.mp4')) {
    let response: Awaited<ReturnType<typeof fetchMediaResponse>>;
    try {
      response = await fetchMediaResponse(trimmed, 'video', AbortSignal.timeout(60_000));
    } catch (cause) {
      throw new AppError({
        code: 'REFERENCE_AUDIO_FETCH_FAILED',
        message: `MP4 声音样本下载失败，${cause instanceof Error ? cause.message : '网络错误'}），请重新上传本地样本`,
        status: 502,
        retryable: true,
      });
    }
    if (!response.ok) {
      throw new AppError({
        code: 'REFERENCE_AUDIO_FETCH_FAILED',
        message: `MP4 声音样本下载失败，${response.status}），请重新上传本地样本`,
        status: 502,
        retryable: response.status >= 500,
      });
    }
    if (!response.body) {
      throw new AppError({ code: 'REFERENCE_AUDIO_FETCH_FAILED', message: 'MP4 声音样本没有返回内容，请重新上传本地样本', status: 502 });
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)) {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        throw new AppError({
          code: 'AUDIO_TOO_LARGE',
          message: `参考音频不能超过${Math.round(MAX_UPLOAD_BYTES / 1024 ** 2)}MB`,
          status: 413,
        });
      }
      chunks.push(Buffer.from(chunk));
    }
    return referenceAudioDataUri(Buffer.concat(chunks), 'video/mp4', MAX_UPLOAD_BYTES);
  }
  // 远端地址由上游自己取；Wan3 只认 mp3/wav，别把一个注定被拒的格式发出去。
  if (provider === 'apiaw' && !/\.(?:mp3|wav)$/i.test(remote.pathname)) {
    throw new AppError({
      code: 'APIAW_AUDIO_FORMAT_UNSUPPORTED',
      message: 'Wan3 参考音频仅支持 MP3 或 WAV（MP4 会先抽出音轨）',
      status: 400,
    });
  }
  return trimmed;
}

/** 兼容旧调用点：默认仍在AutoDL 语义。*/
function resolveAudioInputForAutoDl(audioUrl: string): Promise<string> {
  return resolveReferenceAudioInput(audioUrl, 'autodl');
}

/**
 * GoAnyAI 的参考素材必须是公网 http(s) 地址：上游渠道不收内联字节，也不接上传文件
 * （实测回包：`reference must be a public http(s) URL`）。
 *
 * 本机的 `/media/*` 只有在 `PUBLIC_BASE_URL` 指向公网地址时才对上游可见——
 * 那时把本机路径改写成公网 URL 发出去；否则提交前就报错，别让用户白等一次任务。
 */
function goanyaiPublicMediaUrl(filename: string, label: string): string {
  const base = String(PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
  if (!base || !miniMaxBaseVideoUrlIsPublic(base)) {
    throw new AppError({
      code: 'GOANYAI_REFERENCE_NOT_PUBLIC',
      message:
        `GoAnyAI ${label}只接受公网可访问的地址；本机媒体没有公网入口` +
        `（PUBLIC_BASE_URL=${PUBLIC_BASE_URL || '未设置'}）。` +
        '请把 PUBLIC_BASE_URL 指向公网地址，或直接提供素材的公网直链。',
      status: 400,
      retryable: false,
    });
  }
  return `${base}/media/${filename.split('/').map(encodeURIComponent).join('/')}`;
}

/** 本地参考视频临时托管到七牛，远端标识持久化以便重启后继续清理（GoAnyAI 与角色替换 TiTi / TiTiM 共用）。 */
async function cleanupTempReferenceVideo(generationId: number): Promise<void> {
  const stored = await getAsync<{ goanyai_path: string | null; autodl_path: string | null }>(
    "SELECT json_extract(meta_json, '$.goanyai_temp_video') AS goanyai_path, json_extract(meta_json, '$.autodl_temp_video') AS autodl_path FROM generations WHERE id = ?",
    [generationId],
  );
  const targets: Array<{ key: 'goanyai_temp_video' | 'autodl_temp_video'; remotePath: string }> = [];
  if (stored?.goanyai_path) targets.push({ key: 'goanyai_temp_video', remotePath: stored.goanyai_path });
  if (stored?.autodl_path) targets.push({ key: 'autodl_temp_video', remotePath: stored.autodl_path });
  if (!targets.length) return;
  let failed = false;
  for (const target of targets) {
    try {
      if (target.remotePath.startsWith('qiniu:')) await removeGoAnyAiVideo(target.remotePath);
      else await removeLegacySftpVideo(target.remotePath);
      await patchGeneration(generationId, { meta: { [target.key]: null, temp_reference_cleanup_error: null } });
    } catch {
      failed = true;
    }
  }
  if (failed) {
    await patchGeneration(generationId, { meta: { temp_reference_cleanup_error: '临时参考视频删除失败，远端文件仍保留' } });
    console.warn(`Video job #${generationId}: 临时参考视频删除失败`);
  }
}

async function resolveGoAnyAiVideoInput(videoUrl: string, generationId: number): Promise<string> {
  const trimmed = String(videoUrl || '').trim();
  if (!trimmed) {
    throw new AppError({ code: 'VIDEO_URL_REQUIRED', message: '缺少参考视频', status: 400 });
  }

  if (isLocalMediaUrl(trimmed)) {
    const filename = localMediaFilename(trimmed);
    if (!filename) {
      throw new AppError({ code: 'INVALID_VIDEO_URL', message: '本地参考视频地址无效', status: 400 });
    }
    const absolute = safeMediaPath(filename);
    const stat = await fs.stat(absolute).catch(() => null);
    if (!stat?.isFile()) {
      throw new AppError({ code: 'VIDEO_FILE_MISSING', message: '找不到该参考视频文件', status: 404 });
    }
    if (stat.size > GOANYAI_VIDEO_REFERENCE_LIMITS.maxBytes) {
      throw new AppError({
        code: 'GOANYAI_VIDEO_TOO_LARGE',
        message: `GoAnyAI 参考视频单文件不能超过 ${Math.round(
          GOANYAI_VIDEO_REFERENCE_LIMITS.maxBytes / 1024 ** 2,
        )}MB，当前是 ${Math.round(stat.size / 1024 ** 2)}MB`,
        status: 413,
      });
    }
    // 容器、编码、时长、宽高、宽高比、帧率都按上游的表格先挡一次。
    const probe = await probeVideo(absolute);
    assertGoAnyAiVideoReference(probe);
    const published = await publishGoAnyAiVideo(absolute);
    try {
      await patchGeneration(generationId, { meta: { goanyai_temp_video: published.remotePath } });
    } catch (error) {
      await removeGoAnyAiVideo(published.remotePath);
      throw error;
    }
    return published.url;
  }

  try {
    const remote = new URL(trimmed);
    if (remote.protocol !== 'https:' && remote.protocol !== 'http:') throw new Error('protocol');
  } catch {
    throw new AppError({
      code: 'INVALID_VIDEO_URL',
      message: '参考视频必须是 HTTP(S) 地址或本机已下载的视频文件',
      status: 400,
    });
  }
  // 公网地址：GoAnyAI 自己去拉；内网 / localhost 地址它必然拉不到。
  if (!miniMaxBaseVideoUrlIsPublic(trimmed)) {
    throw new AppError({
      code: 'GOANYAI_REFERENCE_NOT_PUBLIC',
      message: 'GoAnyAI 参考视频只接受公网可访问的 http(s) 地址',
      status: 400,
      retryable: false,
    });
  }
  return trimmed;
}

/**
 * AutoDL 角色替换（TiTi / TiTiM）的引导视频。文档只写了「MP4 / WebM、最长 25 秒」，
 * 其余是本机保守预检：超大文件、非视频容器在提交前挡下。
 *
 * 本机 `media/` 文件上游拉不到，和 GoAnyAI 一样临时托管到七牛（一天过期），
 * 任务结束后由 cleanupTempReferenceVideo 删除；本地记录保留原 `/media/...` 地址，
 * 重提时会重新发布一次。
 */
const AUTODL_TITI_VIDEO_MAX_BYTES = 64 * 1024 ** 2;
const AUTODL_TITI_VIDEO_MAX_SECONDS = 25;

async function resolveAutoDlTitiVideoInput(videoUrl: string, generationId: number): Promise<string> {
  const trimmed = String(videoUrl || '').trim();
  if (!trimmed) {
    throw new AppError({ code: 'AUTODL_TITI_VIDEO_REQUIRED', message: '角色替换需要一段引导视频（MP4 / WebM）', status: 400 });
  }

  if (trimmed.startsWith('data:')) {
    if (!/^data:video\/(mp4|webm|quicktime);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
      throw new AppError({
        code: 'AUTODL_TITI_VIDEO_FORMAT_UNSUPPORTED',
        message: '引导视频只支持 MP4 或 WebM',
        status: 400,
        retryable: false,
      });
    }
    if (Buffer.byteLength(trimmed, 'utf8') > AUTODL_TITI_VIDEO_MAX_BYTES) {
      throw new AppError({
        code: 'AUTODL_TITI_VIDEO_TOO_LARGE',
        message: `引导视频不能超过 ${Math.round(AUTODL_TITI_VIDEO_MAX_BYTES / 1024 ** 2)}MB，请先裁短或压缩`,
        status: 413,
      });
    }
    return trimmed;
  }

  if (isLocalMediaUrl(trimmed)) {
    const filename = localMediaFilename(trimmed);
    if (!filename) {
      throw new AppError({ code: 'INVALID_VIDEO_URL', message: '本地引导视频地址无效', status: 400 });
    }
    const absolute = safeMediaPath(filename);
    const stat = await fs.stat(absolute).catch(() => null);
    if (!stat?.isFile()) {
      throw new AppError({ code: 'VIDEO_FILE_MISSING', message: '找不到该引导视频文件', status: 404 });
    }
    if (stat.size > AUTODL_TITI_VIDEO_MAX_BYTES) {
      throw new AppError({
        code: 'AUTODL_TITI_VIDEO_TOO_LARGE',
        message: `引导视频单文件不能超过 ${Math.round(AUTODL_TITI_VIDEO_MAX_BYTES / 1024 ** 2)}MB，当前是 ${Math.round(stat.size / 1024 ** 2)}MB`,
        status: 413,
      });
    }
    const probe = await probeVideo(absolute);
    const container = (probe.container || '').toLowerCase();
    if (!['mp4', 'webm', 'mov', 'qt', 'm4v'].some((name) => container.includes(name))) {
      throw new AppError({
        code: 'AUTODL_TITI_VIDEO_CONTAINER_UNSUPPORTED',
        message: `引导视频只支持 MP4 或 WebM，当前文件是 ${probe.container || '未知容器'}`,
        status: 400,
        retryable: false,
      });
    }
    if (!(probe.durationSeconds > 0.4)) {
      throw new AppError({ code: 'AUTODL_TITI_VIDEO_UNREADABLE', message: '引导视频读不到有效时长，请换一个文件', status: 400 });
    }
    if (probe.durationSeconds > AUTODL_TITI_VIDEO_MAX_SECONDS + 0.5) {
      throw new AppError({
        code: 'AUTODL_TITI_VIDEO_TOO_LONG',
        message: `引导视频最长 ${AUTODL_TITI_VIDEO_MAX_SECONDS} 秒，当前是 ${probe.durationSeconds.toFixed(1)} 秒，请先裁短`,
        status: 400,
        retryable: false,
      });
    }
    const published = await publishGoAnyAiVideo(absolute);
    try {
      await patchGeneration(generationId, { meta: { autodl_temp_video: published.remotePath } });
    } catch (error) {
      await removeGoAnyAiVideo(published.remotePath);
      throw error;
    }
    return published.url;
  }

  try {
    const remote = new URL(trimmed);
    if (remote.protocol !== 'https:' && remote.protocol !== 'http:') throw new Error('protocol');
  } catch {
    throw new AppError({
      code: 'INVALID_VIDEO_URL',
      message: '引导视频必须是 HTTP(S) 地址，或本机已上传的视频文件',
      status: 400,
    });
  }
  if (!miniMaxBaseVideoUrlIsPublic(trimmed)) {
    throw new AppError({
      code: 'AUTODL_TITI_VIDEO_NOT_PUBLIC',
      message: 'AutoDL 拉不到本机 / 内网地址，请改用公网直链或「选择本地视频」上传',
      status: 400,
      retryable: false,
    });
  }
  return trimmed;
}

function extensionFromUrlOrType(url: string, contentType?: string | null, fallback = 'bin') {
  try {
    const pathname = new URL(url).pathname;
    const ext = path.extname(pathname);
    if (ext) return ext.replace('.', '').toLowerCase();
  } catch {
    // ignore
  }
  if (contentType?.includes('mp4')) return 'mp4';
  if (contentType?.includes('webm')) return 'webm';
  if (contentType?.includes('png')) return 'png';
  if (contentType?.includes('jpeg') || contentType?.includes('jpg')) return 'jpg';
  if (contentType?.includes('webp')) return 'webp';
  return fallback;
}

function providerMediaFallback(remoteUrl: string, kind: GenerationType) {
  const runtime = capabilityRuntime[kind];
  if (!runtime.baseUrl || !runtime.apiKey) return null;

  const parsed = new URL(remoteUrl, `${runtime.baseUrl.replace(/\/$/, '')}/`);
  // Only re-route known upstream media endpoints. The API key is sent exclusively
  // to the configured provider base URL, never to an arbitrary returned CDN host.
  if (!/^\/(?:v1\/(?:videos|media|images)|api\/v1\/comfyui)\//i.test(parsed.pathname)) return null;

  const family = detectProviderFamily(runtime.baseUrl, runtime.modelId);

  return {
    url: composeUpstreamUrl(runtime.baseUrl.replace(/\/$/, ''), `${parsed.pathname}${parsed.search}`),
    headers: { Authorization: family === 'autodl' ? runtime.apiKey : `Bearer ${runtime.apiKey}` },
  };
}

async function fetchMediaResponse(remoteUrl: string, kind: GenerationType, signal: AbortSignal) {
  try {
    const parsed = new URL(remoteUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('protocol');
  } catch {
    const fallback = providerMediaFallback(remoteUrl, kind);
    if (!fallback) throw new Error('Invalid URL');
    return fetch(fallback.url, { signal, headers: fallback.headers });
  }

  const direct = await fetch(remoteUrl, { signal });
  if (direct.status !== 401 && direct.status !== 403) return direct;

  const fallback = providerMediaFallback(remoteUrl, kind);
  if (!fallback) return direct;

  await direct.body?.cancel();
  return fetch(fallback.url, { signal, headers: fallback.headers });
}

async function downloadToMedia(
  remoteUrl: string,
  kind: GenerationType,
  generationId: number,
  index: number,
  options: { retries?: number } = {},
) {
  await ensureMediaDir();
  const retries = options.retries ?? 4;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    try {
      const response = await fetchMediaResponse(remoteUrl, kind, controller.signal);
      if (!response.ok || !response.body) {
        const error = new Error(`Failed to download media (${response.status})`) as Error & {
          retryable?: boolean;
        };
        error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        await response.body?.cancel();
        throw error;
      }
      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > MAX_MEDIA_BYTES) {
        throw new Error('Media file is too large to store locally');
      }
      const ext = extensionFromUrlOrType(
        remoteUrl,
        response.headers.get('content-type'),
        kind === 'video' ? 'mp4' : 'jpg',
      );
      const filename = `${kind}-${generationId}-${index}-${Date.now()}.${ext}`;
      const absolutePath = path.join(mediaDir, filename);
      const nodeStream = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
      await pipeline(nodeStream, createWriteStream(absolutePath));
      return {
        relativePath: filename,
        publicUrl: publicMediaUrl(filename),
        mimeType: response.headers.get('content-type'),
      };
    } catch (err) {
      lastError = err;
      const retryable = (err as Error & { retryable?: boolean })?.retryable;
      if (attempt >= retries || retryable === false) break;
      // Network blips / temporary CDN failures are common for large video files.
      await sleep(1000 * (attempt + 1));
    } finally {
      clearTimeout(timeout);
    }
  }

  const message = lastError instanceof Error ? lastError.message : 'Failed to download media';
  throw new Error(message.includes('fetch failed') ? `download failed: ${message}` : message);
}

/**
 * Splits inline provider output into bytes and MIME type.
 *
 * Some providers answer with the image itself instead of a URL (`local-z-image`,
 * OpenRouter `b64_json`). Storing that `data:` URI as `result_url` put multi-megabyte
 * base64 straight into the gallery's read path; sixteen such rows held 21.5 MB, and a
 * page of them would have re-created the heap problem the slim projections fixed.
 * Returns null for any inline form we cannot decode, so the caller can fall back.
 */
function decodeInlineMedia(dataUri: string) {
  const match = /^data:([^;,]+)(?:;[a-z0-9=._-]+)*;base64,([A-Za-z0-9+/=]+)$/i.exec(dataUri.trim());
  if (!match) return null;
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > MAX_MEDIA_BYTES) return null;
  return { buffer, mimeType: match[1].toLowerCase() };
}

/** Picks a file extension whose MIME round-trips through `mimeFromExt`. */
function extensionForMimeType(mimeType: string | null, fallback: string) {
  const subtype = (mimeType || '').split('/')[1]?.split(';')[0]?.trim().toLowerCase();
  if (!subtype) return fallback;
  if (subtype === 'jpeg' || subtype === 'jpg') return 'jpg';
  if (subtype === 'mpeg' || subtype === 'mp3') return 'mp3';
  if (subtype === 'x-wav' || subtype === 'wav' || subtype === 'wave') return 'wav';
  if (subtype === 'x-flac' || subtype === 'flac') return 'flac';
  if (subtype === 'quicktime') return 'mov';
  return /^[a-z0-9]{2,5}$/.test(subtype) ? subtype : fallback;
}

/** Writes already-decoded media into the local store, mirroring `downloadToMedia`. */
async function saveBufferToMedia(
  buffer: Buffer,
  mimeType: string | null,
  kind: GenerationType,
  generationId: number,
  index: number,
) {
  await ensureMediaDir();
  const ext = extensionForMimeType(mimeType, kind === 'video' ? 'mp4' : 'jpg');
  const filename = `${kind}-${generationId}-${index}-${Date.now()}.${ext}`;
  await fs.writeFile(path.join(mediaDir, filename), buffer);
  return {
    relativePath: filename,
    publicUrl: publicMediaUrl(filename),
    mimeType: mimeType || mimeFromExt(`.${ext}`),
  };
}

/**
 * Reference media can also arrive *inbound* as a `data:` URI: the composer holds one in
 * memory for a pasted image, and a detail view hydrated before the storage migration
 * could still resend the old base64. Persisting that verbatim re-created the 17 MB rows
 * the migration had just removed, so inbound inline media is materialized the same way
 * provider output is: content-addressed file under `media/refs/`, URL in the database.
 * The upstream boundary turns it back into a data URI on the way out.
 */
const INLINE_MEDIA_FIELDS = ['image_url', 'last_frame_url', 'video_url'];
const INLINE_MEDIA_ARRAY_FIELDS = ['reference_image_urls', 'reference_audio_urls'];

/** Rewrites one inbound value: data URI 是content-addressed `media/refs/` URL. */
async function materializeInlineMediaValue(value: string) {
  if (!value.startsWith('data:')) return value;
  const inline = decodeInlineMedia(value);
  if (!inline) return value;
  const digest = createHash('sha256').update(inline.buffer).digest('hex');
  const relativePath = `refs/${digest}.${extensionForMimeType(inline.mimeType, 'jpg')}`;
  const absolutePath = safeMediaPath(relativePath);
  await ensureMediaDir();
  try {
    // Content-addressed: an existing file already holds exactly these bytes, and the
    // migration tool used the same digest+extension, so its files are reused here.
    await fs.access(absolutePath);
  } catch {
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    const tempPath = `${absolutePath}.${process.pid}.tmp`;
    await fs.writeFile(tempPath, inline.buffer);
    await fs.rename(tempPath, absolutePath);
  }
  return publicMediaUrl(relativePath);
}

/**
 * Replaces every inline field on the request body *before* the route destructures it,
 * so validation, the upstream payload, `meta_json` and `input_json` all see URLs.
 */
async function materializeInlineMediaFields(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const record = body as Record<string, unknown>;
  for (const field of INLINE_MEDIA_FIELDS) {
    if (typeof record[field] === 'string') {
      record[field] = await materializeInlineMediaValue(record[field] as string);
    }
  }
  for (const field of INLINE_MEDIA_ARRAY_FIELDS) {
    const value = record[field];
    if (!Array.isArray(value)) continue;
    record[field] = await Promise.all(
      value.map(async (entry) => (typeof entry === 'string' ? materializeInlineMediaValue(entry) : entry)),
    );
  }
}

/**
 * Every `generations` column except `meta_json`, which is where the inline base64
 * reference frames live (single rows reach 20 MB in the current database).
 *
 * Read paths that only need status/progress/cover information must name their
 * columns explicitly. `SELECT *` here was the crash: one default gallery page (the
 * 20 newest rows) pulled 168 MB of `meta_json` into V8 to emit a 0.7 MB response,
 * and the gallery polls every three seconds, so a few overlapping requests
 * exhausted the default ~4.3 GB old-space limit. Add new `generations` columns here
 * as well as to the schema.
 *
 * The legacy generation-level `result_url` / `remote_url` / `local_path` columns are
 * deliberately absent: they exist only in pre-migration databases, no client code
 * reads them, and naming them would break a freshly created schema.
 */
const GENERATION_COLUMNS_WITHOUT_META =
  'id, type, mode, prompt, status, error_message, request_id, model, ' +
  'created_at, updated_at, progress, aspect_ratio, resolution, ' +
  'duration, n, pending_prompt, pending_mode, phase, error_code, error_retryable, archived_at';

/**
 * `meta_json` keys that a list response 的or the detail view's pre-hydration
 * fallback 的actually reads. Everything else (notably the inline reference frames)
 * is dropped from slim payloads.
 */
const SLIM_META_SCALAR_KEYS = [
  'phase',
  'mode',
  'action',
  'seed',
  'aspect_ratio',
  'resolution',
  'duration',
  'style_preset',
  'directing_method_preset',
  'directing_method_strength',
  'directing_method_shot_reconstruction',
  'directing_method_narrative_reconstruction',
  'optimize_warning',
  'optimize_error_code',
  'optimize_error_message',
  'primary_optimize_error_code',
  'primary_optimize_error_message',
  'primary_optimize_upstream_error_code',
  'original_prompt',
  'image_url',
  'last_frame_url',
  'video_url',
  // 成片后处理（普通单条视频）：两个扁平标量，好让 buildMetaMergeAssignment 工json_set
  // 原地合并；嵌套对象会退化成读出整个 meta_json 再重写。
  'post_process_cinema_grade',
  'post_process_output_fps',
  // 后处理失败不影响视频可用，原因单独留一个标量给前端提示。
  'post_process_error',
  // 人物原型三视图的回填结果，供轮询直接判断「生成成功但回填失败」。
  'character_attach_ok',
  'character_attach_message',
  // 场景模型图的回填结果：与人物三视图同构，轮询里要能看出「生成成功但回填失败」。
  'scene_attach_ok',
  'scene_attach_message',
  'character_turnaround_engine',
  'character_video_stage',
  'character_video_error',
  // 三视图固定引擎id，来自独立引擎目录。
  // 放在精简投影里是为了刷新后仍能看出这张设计表是谁出的，不必读完整 meta。
  'turnaround_engine',
];
const SLIM_META_ARRAY_KEYS = ['reference_image_urls', 'reference_audio_urls'];

const sqlString = (value: string) => `'${value.replace(/'/g, "''")}'`;

/**
 * SQL expression that rebuilds a small `meta_json` in place of the stored blob: the
 * whitelisted keys are kept, inline `data:` payloads are dropped, and reference
 * arrays keep only their non-inline entries.
 *
 * The important property is that the blob is parsed by SQLite's JSON1 functions and
 * never enters the V8 heap. Doing this in JavaScript via `JSON.parse`/`JSON.stringify`
 * cost roughly 1.75x the blob size in heap for every row, which is what made a
 * twenty-row gallery page fatal.
 *
 * `json_each` walks the document once, and JSON booleans are re-emitted as booleans
 * (`json_extract` would flatten them to 1/0, which breaks the replay panel's
 * `=== true` / `!== false` checks).
 */
function slimMetaJsonSql(column: string) {
  const scalarKeys = SLIM_META_SCALAR_KEYS.map(sqlString).join(', ');
  const arrayKeys = SLIM_META_ARRAY_KEYS.map(sqlString).join(', ');
  return `CASE WHEN json_valid(${column}) THEN
      CASE WHEN json_type(${column}) = 'object' THEN COALESCE((
        SELECT json_group_object(entry.key,
          CASE
            WHEN entry.type = 'true' THEN json('true')
            WHEN entry.type = 'false' THEN json('false')
            WHEN entry.key IN (${arrayKeys}) AND entry.type = 'array' THEN COALESCE((
              SELECT json_group_array(item.value)
                FROM json_each(${column}, '$.' || entry.key) AS item
               WHERE item.value NOT LIKE 'data:%'
            ), json('[]'))
            WHEN entry.type IN ('object', 'array') THEN json(entry.value)
            ELSE entry.value
          END)
          FROM json_each(${column}) AS entry
         WHERE entry.key IN (${scalarKeys}, ${arrayKeys})
           AND NOT (entry.type = 'text' AND entry.value LIKE 'data:%')
      ), json('{}')) ELSE NULL END
    ELSE NULL END`;
}

const SLIM_GENERATION_COLUMNS = `${GENERATION_COLUMNS_WITHOUT_META}, ${slimMetaJsonSql('meta_json')} AS meta_json`;

/**
 * A correct slim `meta_json` is about a kilobyte. This bound is a cheap safety net
 * so a caller that forgets the slim projection still cannot ship a multi-megabyte
 * blob in a list or poll response 频it never triggers on the slim column list.
 */
const SLIM_META_MAX_CHARS = 32 * 1024;

async function getGeneration(id: number | string, options: { slim?: boolean } = {}) {
  const columns = options.slim === true ? SLIM_GENERATION_COLUMNS : '*';
  return getAsync<GenerationRow>(`SELECT ${columns} FROM generations WHERE id = ?`, [id]);
}

/**
 * Every media_assets column except `input_json`, for responses that must not ship it.
 * Kept as an explicit projection so the server never materializes the inline base64
 * payload at all 的add new media_assets columns here as well as to the schema.
 */
const ASSET_COLUMNS_WITHOUT_INPUT =
  'id, generation_id, kind, prompt, mode, request_id, remote_url, local_path, result_url, ' +
  'mime_type, duration_sec, sort_order, status, progress, phase, error_message, error_code, original_prompt, ' +
  'optimize_mode, optimize_provider, created_at';

async function getAssets(generationId: number, options: { slim?: boolean } = {}) {
  const columns = options.slim ? ASSET_COLUMNS_WITHOUT_INPUT : '*';
  return allAsync<AssetRow>(
    `SELECT ${options.slim?columns.split(', ').map(c=>`a.${c}`).join(', '):'a.*'},l.job_id AS long_video_job_id,l.role AS long_video_role,l.segment_index AS long_video_segment,l.attempt AS long_video_attempt,l.source_generation_id,
     EXISTS(SELECT 1 FROM long_video_jobs j,json_each(j.payload_json,'$.segments') s WHERE j.id=l.job_id AND (json_extract(s.value,'$.assetId')=a.id OR json_extract(j.payload_json,'$.output.assetId')=a.id)) AS long_video_selected
     FROM media_assets a LEFT JOIN long_video_asset_links l ON l.asset_id=a.id WHERE a.generation_id=?
     ORDER BY CASE WHEN l.role='final' THEN 0 ELSE 1 END,CASE WHEN l.role='final' THEN -a.id ELSE a.sort_order END,a.id`, 
    [generationId],
  );
}

/**
 * Reference frames are persisted inline as base64 data URIs, which pushes a single
 * generation's `meta_json` into the tens of megabytes. Slim payloads used to compute
 * this by `JSON.parse`-ing the whole blob, deep-cloning it and re-stringifying, which
 * cost roughly 1.75x the blob size in V8 heap per row and made a twenty-row gallery
 * page fatal. The work now happens inside SQLite (see `slimMetaJsonSql`), so slim rows
 * arrive already stripped and no blob ever reaches the heap.
 */
function phaseFromRow(row: GenerationRow) {
  if (row.phase) return row.phase;
  try {
    const meta = row.meta_json ? (JSON.parse(row.meta_json) as { phase?: string }) : null;
    if (meta?.phase) return meta.phase;
  } catch {
    // Legacy meta may be malformed; status still provides a safe fallback.
  }
  if (row.status === 'completed') return 'done';
  if (row.status === 'failed') return 'failed';
  return row.request_id ? 'generating' : 'queued';
}

function pickCoverAsset<
  T extends {
    id: number;
    kind: string;
    status?: string | null;
    result_url?: string | null;
    sort_order?: number | null;
    long_video_role?: string | null;
    created_at?: string | null;
  },
>(assets: T[]) {
  const recency = (asset: T) => {
    const created = asset.created_at ? Date.parse(asset.created_at) : NaN;
    const createdScore = Number.isFinite(created) ? created : 0;
    return asset.id * 1e13 + (asset.sort_order ?? 0) * 1e10 + createdScore;
  };
  const pickNewest = (kind: 'video' | 'image') => {
    const candidates = assets.filter((asset) => asset.kind === kind && asset.result_url);
    if (!candidates.length) return null;
    const ready = candidates.filter((asset) => asset.status === 'ready' || !asset.status);
    const pool = ready.length ? ready : candidates;
    return pool.reduce((best, asset) => (recency(asset) >= recency(best) ? asset : best));
  };

  // Gallery/list cover: image > video; newest of that kind wins.
  const final=assets.filter(a=>a.long_video_role==='final'&&a.result_url&&a.status==='ready').sort((a,b)=>recency(b)-recency(a))[0];
  return final || pickNewest('image') || pickNewest('video') || null;
}

/**
 * `slim` means "no inline reference media": assets drop `input_json` and the
 * generation row must already have been read through `SLIM_GENERATION_COLUMNS`.
 * List and poll responses are slim; a record is hydrated with the full payload only
 * when the user actually opens it. `payload` tells the client which one it holds, so
 * a slim poll can never silently strip the media an open record was hydrated with.
 */
async function withAssets(row: GenerationRow, options: { slim?: boolean } = {}) {
  const slim = options.slim === true;
  const source=await getAsync<{parent_id:number}>('SELECT parent_id FROM long_video_item_sources WHERE generation_id=? AND generation_id<>parent_id',[row.id]);
  if(source){const parent=await getGeneration(source.parent_id,{slim});if(parent)row=parent;}
  const longVideo=await getAsync<{id:string;title:string;status:string;phase:string;seconds:number}>('SELECT j.id,json_extract(j.payload_json,\'$.title\') AS title,j.status,json_extract(j.payload_json,\'$.phase\') AS phase,json_extract(j.payload_json,\'$.targetSeconds\') AS seconds FROM long_video_items i JOIN long_video_jobs j ON j.id=i.job_id WHERE i.generation_id=?',[row.id]);
  const assets = (await getAssets(row.id, { slim })).map((asset) => ({
    ...asset,
    ...(slim ? { input_json: null } : {}),
    error_message: asset.error_message
      ? safeStoredMessage(asset.error_message, '资源处理失败，请重试')
      : null,
  }));
  const coverAsset = pickCoverAsset(assets);
  const cover = coverAsset?.result_url || null;
  // Safety net: a slim caller that forgot the slim projection would otherwise ship a
  // multi-megabyte blob. Correct slim meta is ~1 KB, so this never triggers in practice.
  const oversizedMeta =
    slim && typeof row.meta_json === 'string' && row.meta_json.length > SLIM_META_MAX_CHARS;
  return {
    ...row,
    ...(oversizedMeta ? { meta_json: null } : {}),
    payload: slim ? 'slim' : 'full',
    phase: phaseFromRow(row),
    error_message: row.error_message
      ? safeStoredMessage(row.error_message, '任务失败，请稍后重试')
      : null,
    error_code: row.error_code || (row.status === 'failed' ? 'GENERATION_FAILED' : null),
    error_retryable: Boolean(row.error_retryable),
    assets,
    cover_url: cover,
    asset_count: assets.length,
    ...(longVideo?{long_video:longVideo,status:longVideo.status==='completed'?'completed':longVideo.status==='failed'?'failed':'processing',phase:longVideo.phase,duration:longVideo.seconds}:{}),
  };
}

async function createGeneration(input: {
  type: GenerationType;
  mode: GenerationMode;
  prompt: string;
  model?: string | null;
  aspect_ratio?: string | null;
  resolution?: string | null;
  duration?: number | null;
  n?: number | null;
  meta?: unknown;
  phase?: string | null;
}) {
  const result = await runAsync(
    `INSERT INTO generations
      (type, mode, prompt, status, progress, model, aspect_ratio, resolution, duration, n, meta_json, phase)
     VALUES (?, ?, ?, 'processing', 0, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.type,
      input.mode,
      input.prompt,
      input.model ?? null,
      input.aspect_ratio ?? null,
      input.resolution ?? null,
      input.duration ?? null,
      input.n ?? 1,
      input.meta ? JSON.stringify(input.meta) : null,
      input.phase ?? 'queued',
    ],
  );
  return result.lastID;
}

const idempotencyStore = createGenerationIdempotencyStore({
  get: getAsync,
  run: runAsync,
  getGeneration,
  withAssets,
});
const { findIdempotentGeneration, saveIdempotencyKey } = idempotencyStore;

/** Keys that address a JSON path without quoting: the shape every meta key has. */
const SAFE_JSON_PATH_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Builds the `meta_json` assignment for a patch.
 *
 * The old code always read the stored blob into V8, `JSON.parse`d it, spread the
 * patch over it and re-serialized. In-flight video jobs patch meta on every 3 s poll
 * tick, so that meant a 20 MB read plus a parse and a stringify per tick. When every
 * patch key is a plain identifier the merge is expressed as a `json_set` instead,
 * which is the same shallow "replace these top-level keys" semantics but keeps the
 * blob inside SQLite. Exotic keys fall back to the in-heap merge.
 */
function buildMetaMergeAssignment(rawMeta: unknown) {
  const object =
    rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta)
      ? (rawMeta as Record<string, unknown>)
      : { value: rawMeta };
  const keys = Object.keys(object).filter((key) => object[key] !== undefined);
  if (!keys.length) return { sql: null as string | null, params: [] as unknown[] };
  if (!keys.every((key) => SAFE_JSON_PATH_KEY.test(key))) {
    return { sql: null as string | null, params: [] as unknown[], object };
  }
  const paths: string[] = [];
  const params: unknown[] = [];
  for (const key of keys) {
    paths.push(sqlString(`$.${key}`), 'json(?)');
    params.push(JSON.stringify(object[key] ?? null));
  }
  return {
    sql:
      'meta_json = json_set(CASE WHEN json_valid(meta_json) THEN ' +
      "CASE WHEN json_type(meta_json) = 'object' THEN meta_json ELSE json('{}') END " +
      "ELSE json('{}') END, " +
      `${paths.join(', ')})`,
    params,
  };
}

/**
 * `slimReturn` lets polling internals take the row back without `meta_json`: their
 * results are never rendered, and re-reading the blob would undo the point of
 * patching it in SQL.
 */
async function patchGeneration(
  id: number,
  patch: Partial<{
    prompt: string;
    status: GenerationStatus;
    request_id: string | null;
    progress: number | null;
    model: string | null;
    error_message: string | null;
    error_code: string | null;
    error_retryable: boolean | number | null;
    phase: string | null;
    meta: unknown;
    pending_prompt: string | null;
    pending_mode: string | null;
  }>,
  options: { slimReturn?: boolean } = {},
) {
  const metaMerge = patch.meta !== undefined ? buildMetaMergeAssignment(patch.meta) : null;
  // Only the in-heap fallback needs the stored blob; every other patch is scalar-only.
  const needsStoredMeta = metaMerge !== null && metaMerge.sql === null && metaMerge.object !== undefined;
  const existing = await getGeneration(id, { slim: !needsStoredMeta });
  if (!existing) return undefined;

  const setClauses: string[] = [];
  const params: unknown[] = [];
  const set = (column: string, value: unknown) => {
    setClauses.push(`${column} = ?`);
    params.push(value);
  };

  set('prompt', patch.prompt !== undefined ? patch.prompt : existing.prompt);
  set('status', patch.status ?? existing.status);
  set('request_id', patch.request_id !== undefined ? patch.request_id : existing.request_id);
  set('progress', patch.progress !== undefined ? patch.progress : existing.progress);
  set('model', patch.model !== undefined ? patch.model : existing.model);
  set('error_message', patch.error_message !== undefined ? patch.error_message : existing.error_message);
  set('error_code', patch.error_code !== undefined ? patch.error_code : existing.error_code);
  set(
    'error_retryable',
    patch.error_retryable !== undefined
      ? Number(Boolean(patch.error_retryable))
      : existing.error_retryable,
  );
  set('phase', patch.phase !== undefined ? patch.phase : existing.phase);

  if (metaMerge) {
    if (metaMerge.sql) {
      setClauses.push(metaMerge.sql);
      params.push(...metaMerge.params);
    } else if (needsStoredMeta) {
      // Exotic key names: keep the original shallow-merge semantics exactly.
      set('meta_json', JSON.stringify({ ...parseMetaObject(existing.meta_json), ...metaMerge.object }));
    }
  }

  set('pending_prompt', patch.pending_prompt !== undefined ? patch.pending_prompt : existing.pending_prompt);
  set('pending_mode', patch.pending_mode !== undefined ? patch.pending_mode : existing.pending_mode);

  await runAsync(
    `UPDATE generations SET ${setClauses.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [...params, id],
  );
  return getGeneration(id, { slim: options.slimReturn === true && !needsStoredMeta });
}

async function addAsset(input: {
  generation_id: number;
  kind: GenerationType;
  prompt?: string | null;
  mode?: GenerationMode | string | null;
  request_id?: string | null;
  remote_url?: string | null;
  local_path?: string | null;
  result_url?: string | null;
  mime_type?: string | null;
  duration_sec?: number | null;
  sort_order?: number;
  status?: AssetStatus;
  progress?: number | null;
  phase?: string | null;
  error_message?: string | null;
}) {
  const result = await runAsync(
    `INSERT INTO media_assets
      (generation_id, kind, prompt, mode, request_id, remote_url, local_path, result_url, mime_type, duration_sec, sort_order, status, progress, phase, error_message)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.generation_id,
      input.kind,
      input.prompt ?? null,
      input.mode ?? null,
      input.request_id ?? null,
      input.remote_url ?? null,
      input.local_path ?? null,
      input.result_url ?? null,
      input.mime_type ?? null,
      input.duration_sec ?? null,
      input.sort_order ?? 0,
      input.status ?? (input.result_url ? 'ready' : 'pending'),
      input.progress ?? (input.result_url ? 100 : 0),
      input.phase ?? (input.result_url ? 'done' : null),
      input.error_message ?? null,
    ],
  );
  return result.lastID;
}

async function createPendingAssets(input: {
  generation_id: number;
  kind: GenerationType;
  count: number;
  prompt?: string | null;
  mode?: GenerationMode | string | null;
  duration_sec?: number | null;
  /**
   * 原地重试：把这个已有的失败素材复位成排队状态，而不是新开一个版本。
   * 版本号就是`sort_order`/`id`，重试不该让同一次提交变成两个版本；
   * 复位同时清掉上一次的失败原因、任务号与产物路径，避免下次上报的进度被旧值污染。
   */
  reuse_asset_id?: number | null;
  /** 三视图原地重新生成：复用素材即使上次已成功下载（例如画面全黑或后处理失败）也要复位重来。 */
  allow_non_failed_reuse?: boolean;
}) {
  const count = Math.max(1, input.count);
  const reused: number[] = [];
  if (input.reuse_asset_id != null) {
    const reset = await runAsync(
      `UPDATE media_assets SET status = 'pending', progress = 0, phase = 'queued',
        error_message = NULL, error_code = NULL, request_id = NULL, remote_url = NULL,
        local_path = NULL, result_url = NULL, mime_type = NULL,
        prompt = COALESCE(?, prompt), mode = COALESCE(?, mode), duration_sec = ?
       WHERE id = ? AND generation_id = ? AND kind = ?${input.allow_non_failed_reuse ? '' : " AND status = 'failed'"}`,
      [
        input.prompt ?? null, input.mode ?? null, input.duration_sec ?? null,
        input.reuse_asset_id, input.generation_id, input.kind,
      ],
    );
    if (!reset.changes) {
      throw new AppError({ code: 'VIDEO_TASK_RETRY_NOT_FAILED', message: '这个版本不是失败状态，无法原地重试', status: 409 });
    }
    // 版本号不变但视频会换：旧封面是从上一次的文件抽的，删掉让它按新文件重抽。
    await fs.rm(resolvePosterPath(mediaDir, input.reuse_asset_id), { force: true }).catch(() => undefined);
    reused.push(input.reuse_asset_id);
  }
  const previousPending = await allAsync<{ id: number }>(
    "SELECT id FROM media_assets WHERE generation_id = ? AND status = 'pending'", [input.generation_id],
  );
  const baseOrder = await nextSortOrder(input.generation_id);
  const ids: number[] = [...reused];
  for (let i = reused.length; i < count; i += 1) {
    const id = await addAsset({
      generation_id: input.generation_id,
      kind: input.kind,
      prompt: input.prompt ?? null,
      mode: input.mode ?? null,
      sort_order: baseOrder + i,
      duration_sec: input.duration_sec ?? null,
      status: 'pending',
      progress: 0,
      phase: 'queued',
      error_message: null,
    });
    ids.push(id);
  }
  // Record this attempt and overlapping pending attempts atomically. Historical failures
  // remain on their assets, but cannot turn a later successful retry into a failed task.
  await runAsync(`UPDATE generations SET meta_json = json_set(COALESCE(meta_json, '{}'),
    '$.active_asset_ids', json((SELECT json_group_array(id) FROM media_assets
      WHERE generation_id = ? AND (status = 'pending' OR id IN (SELECT value FROM json_each(?))))))
    WHERE id = ?`, [input.generation_id, JSON.stringify([...new Set([...previousPending.map(asset => asset.id), ...ids])]), input.generation_id]);
  return ids;
}

async function patchAsset(
  id: number,
  patch: Partial<{
    remote_url: string | null;
    request_id: string | null;
    local_path: string | null;
    result_url: string | null;
    mime_type: string | null;
    duration_sec: number | null;
    status: AssetStatus;
    progress: number | null;
    phase: string | null;
    error_message: string | null;
    prompt: string | null;
    mode: GenerationMode | string | null;
    original_prompt: string | null;
    optimize_mode: string | null;
    optimize_provider: string | null;
    input_json: string | null;
  }>,
) {
  // `input_json` carries the inline reference payload and reaches 41 MB on the
  // current database. Polling patches status/progress/phase hundreds of times per
  // job, so the column is only read and written when the patch actually sets it.
  const writesInputJson = patch.input_json !== undefined;
  const existing = await getAsync<AssetRow>(
    writesInputJson
      ? 'SELECT * FROM media_assets WHERE id = ?'
      : `SELECT ${ASSET_COLUMNS_WITHOUT_INPUT} FROM media_assets WHERE id = ?`,
    [id],
  );
  if (!existing) return undefined;

  const setClauses: string[] = [];
  const params: unknown[] = [];
  const set = (column: string, value: unknown) => {
    setClauses.push(`${column} = ?`);
    params.push(value);
  };

  set('request_id', patch.request_id !== undefined ? patch.request_id : existing.request_id);
  set('remote_url', patch.remote_url !== undefined ? patch.remote_url : existing.remote_url);
  set('local_path', patch.local_path !== undefined ? patch.local_path : existing.local_path);
  set('result_url', patch.result_url !== undefined ? patch.result_url : existing.result_url);
  set('mime_type', patch.mime_type !== undefined ? patch.mime_type : existing.mime_type);
  set('duration_sec', patch.duration_sec !== undefined ? patch.duration_sec : existing.duration_sec);
  set('status', patch.status ?? existing.status ?? 'ready');
  set('progress', patch.progress !== undefined ? patch.progress : existing.progress ?? 0);
  set('phase', patch.phase !== undefined ? patch.phase : existing.phase);
  set('error_message', patch.error_message !== undefined ? patch.error_message : existing.error_message);
  set('prompt', patch.prompt !== undefined ? patch.prompt : existing.prompt);
  set('mode', patch.mode !== undefined ? patch.mode : existing.mode);
  set('original_prompt', patch.original_prompt !== undefined ? patch.original_prompt : existing.original_prompt);
  set('optimize_mode', patch.optimize_mode !== undefined ? patch.optimize_mode : existing.optimize_mode);
  set('optimize_provider', patch.optimize_provider !== undefined ? patch.optimize_provider : existing.optimize_provider);
  if (writesInputJson) set('input_json', patch.input_json);

  await runAsync(`UPDATE media_assets SET ${setClauses.join(', ')} WHERE id = ?`, [...params, id]);
  return getAsync<AssetRow>(
    writesInputJson
      ? 'SELECT * FROM media_assets WHERE id = ?'
      : `SELECT ${ASSET_COLUMNS_WITHOUT_INPUT} FROM media_assets WHERE id = ?`,
    [id],
  );
}

async function failAssets(ids: number[], message: string) {
  const safeMessage = safeStoredMessage(message, '资源处理失败，请重试');
  for (const id of ids) {
    await patchAsset(id, {
      status: 'failed',
      phase: 'failed',
      error_message: safeMessage,
    });
  }
}

/**
 * 某个 generation 的成片后处理设置。
 *
 * 视slim 投影读：这两个键定SLIM_META_SCALAR_KEYS 白名单里，所以不必把整包 meta_json
 * （可能含内联参考帧、上千行）读出来，才能安全地在每次下载落盘时调用。
 */
async function videoPostProcessOfGeneration(generationId: number): Promise<VideoPostProcess> {
  const row = await getGeneration(generationId, { slim: true });
  if (!row) return { ...VIDEO_POST_PROCESS_OFF };
  const meta = parseMetaObject(row.meta_json);
  return resolveVideoPostProcess({
    cinemaGrade: meta.post_process_cinema_grade,
    outputFps: meta.post_process_output_fps,
  });
}

/**
 * 就地把成片后处理应用到刚下载完的视频上：写临时文件适合成 擎覆盖原文件。
 *
 * 必须早于 `ensureVideoPoster`：封面是从这个文件里抽的，而`/api/assets/:id/poster`
 * 视immutable 缓存，先出封面再换文件就会永久留下一张对不上的封靃6。9。?
 *
 * 后处理失败不回滚下载。上游那条视频是花了真钱生成的，宁可发布未处理的版本、把原因
 * 写进 meta 限`post_process_error`，也不能因为它把整条视频判成失败。
 *
 * 覆盖这一步在 Windows 上会被临时占用顶回来（EPERM，见 `file-replace.ts`）：先按退回
 * 重试，仍被占住就把处理好的文件按新名字发布并返回新路径，让用户真的拿到后处理版本，
 * 而不是一条「未生效」的提示。
 */
async function applyVideoPostProcess(
  assetId: number,
  generationId: number,
  relativePath: string,
): Promise<{ relativePath: string; error: string | null }> {
  const postProcess = await videoPostProcessOfGeneration(generationId);
  if (!videoPostProcessEnabled(postProcess)) return { relativePath, error: null };
  const sourcePath = safeMediaPath(relativePath);
  const tempPath = `${sourcePath}.post.mp4`;
  // 让轮询看到「在跑ffmpeg」而不是停在「保存到本地」：插帧可能要跑几分钟。
  await patchAsset(assetId, { phase: 'post-processing' });
  try {
    await postProcessVideo(sourcePath, tempPath, postProcess);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    const message = error instanceof Error ? error.message : '成片后处理失败';
    console.warn(`Video post-processing failed for asset ${assetId}: ${message}`);
    return { relativePath, error: message };
  }
  try {
    const { attempts } = await replaceFileWithRetry(tempPath, sourcePath);
    if (attempts > 1) console.warn(`Video post-processing for asset ${assetId} replaced the file on attempt ${attempts}`);
    return { relativePath, error: null };
  } catch (error) {
    // 覆盖被永久占住（杀毒常驻扫描、索引器、别的进程还开着这条视频）：换一个新名字发布。
    const lockMessage = error instanceof Error ? error.message : String(error);
    const variantPath = processedVariantPath(relativePath);
    try {
      await fs.rename(tempPath, safeMediaPath(variantPath));
      // 原来的未处理文件已经没有记录指向它，删掉；删不掉也只是占一块磁盘。
      await fs.rm(sourcePath, { force: true }).catch(() => {});
      console.warn(`Video post-processing for asset ${assetId} could not overwrite ${relativePath} (${lockMessage}); published as ${variantPath}`);
      return { relativePath: variantPath, error: null };
    } catch (fallbackError) {
      await fs.rm(tempPath, { force: true }).catch(() => {});
      const message = fallbackError instanceof Error ? fallbackError.message : '成片后处理无法写回原文件';
      console.warn(`Video post-processing failed for asset ${assetId}: ${message}`);
      return { relativePath, error: message };
    }
  }
}

async function fulfillAssetFromRemote(
  assetId: number,
  remoteUrl: string,
  options: { durationSec?: number | null } = {},
) {
  const asset = await getAsync<AssetRow>(
    `SELECT ${ASSET_COLUMNS_WITHOUT_INPUT} FROM media_assets WHERE id = ?`,
    [assetId],
  );
  if (!asset) throw new Error(`Asset #${assetId} not found`);

  // Inline provider output is written to the local store like any other completed
  // media, so `result_url` is always a URL and never carries megabytes of base64.
  const inline = remoteUrl.startsWith('data:') ? decodeInlineMedia(remoteUrl) : null;
  if (remoteUrl.startsWith('data:') && !inline) {
    const mimeType = remoteUrl.match(/^data:([^;,]+)/i)?.[1] || 'image/*';
    await patchAsset(assetId, {
      remote_url: null,
      result_url: remoteUrl,
      local_path: null,
      mime_type: mimeType,
      duration_sec: options.durationSec ?? asset.duration_sec,
      status: 'ready',
      progress: 100,
      phase: 'done',
      error_message: null,
    });
    return;
  }

  try {
    const saved = inline
      ? await saveBufferToMedia(
          inline.buffer,
          inline.mimeType,
          asset.kind,
          asset.generation_id,
          asset.sort_order,
        )
      : await downloadToMedia(remoteUrl, asset.kind, asset.generation_id, asset.sort_order);
    // 后处理必须赶的patchAsset(ready) 地ensureVideoPoster 之前，否则前端会先拿到未处理的文件。
    // 覆盖被占用时后处理会改用一个新文件名，所以这里一律以后处理返回的路径为准。
    const postProcessed =
      asset.kind === 'video' && !inline
        ? await applyVideoPostProcess(assetId, asset.generation_id, saved.relativePath)
        : null;
    const storedPath = postProcessed?.relativePath ?? saved.relativePath;
    await patchAsset(assetId, {
      remote_url: inline ? null : remoteUrl,
      local_path: storedPath,
      result_url: storedPath === saved.relativePath ? saved.publicUrl : publicMediaUrl(storedPath),
      mime_type: saved.mimeType,
      duration_sec: options.durationSec ?? asset.duration_sec,
      status: 'ready',
      progress: 100,
      phase: 'done',
      error_message: null,
    });
    if (postProcessed?.error) {
      // 视频本身可用，只是没带上后处理；把原因留给前端说清楚，别让用户以为勾选生效了。
      await patchGeneration(asset.generation_id, {
        meta: { post_process_error: postProcessed.error },
      }).catch(() => {});
    } else if (postProcessed) {
      // 这一次真的处理好了：把上一次失败留下的提示清掉。它是记录级的状态，
      // 不清就会一直挂在详情页上，让用户以为新出来的成片也没处理。
      await patchGeneration(asset.generation_id, {
        meta: { post_process_error: null },
      }).catch(() => {});
    }
    if (asset.kind === 'video') {
      // Build the poster now so the first gallery view is a plain image, not a decoder.
      // Derived artifact: a failure here must not fail the download.
      void ensureVideoPoster({
        mediaRoot: mediaDir,
        assetId,
        sourcePath: safeMediaPath(storedPath),
      }).catch((error) => console.warn(`Poster generation failed for asset ${assetId}:`, error));
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to download media';
    await patchAsset(assetId, {
      remote_url: remoteUrl,
      status: 'failed',
      phase: 'failed',
      error_message: message.includes('fetch failed') ? 'download failed: fetch failed' : message,
      duration_sec: options.durationSec ?? asset.duration_sec,
    });
    throw err;
  }
}

async function saveRemoteAsset(
  generationId: number,
  kind: GenerationType,
  remoteUrl: string,
  sortOrder: number,
  options: {
    durationSec?: number | null;
    prompt?: string | null;
    mode?: GenerationMode | string | null;
    assetId?: number;
  } = {},
) {
  if (options.assetId) {
    await fulfillAssetFromRemote(options.assetId, remoteUrl, {
      durationSec: options.durationSec,
    });
    if (options.prompt != null || options.mode != null) {
      await patchAsset(options.assetId, {
        prompt: options.prompt ?? undefined,
        mode: options.mode ?? undefined,
      });
    }
    return options.assetId;
  }

  const inline = remoteUrl.startsWith('data:') ? decodeInlineMedia(remoteUrl) : null;
  if (inline) {
    const saved = await saveBufferToMedia(inline.buffer, inline.mimeType, kind, generationId, sortOrder);
    return addAsset({
      generation_id: generationId,
      kind,
      prompt: options.prompt ?? null,
      mode: options.mode ?? null,
      remote_url: null,
      local_path: saved.relativePath,
      result_url: saved.publicUrl,
      mime_type: saved.mimeType,
      sort_order: sortOrder,
      duration_sec: options.durationSec ?? null,
      status: 'ready',
    });
  }

  if (remoteUrl.startsWith('data:')) {
    const mimeType = remoteUrl.match(/^data:([^;,]+)/i)?.[1] || 'image/*';
    return addAsset({
      generation_id: generationId,
      kind,
      prompt: options.prompt ?? null,
      mode: options.mode ?? null,
      remote_url: null,
      result_url: remoteUrl,
      mime_type: mimeType,
      sort_order: sortOrder,
      duration_sec: options.durationSec ?? null,
      status: 'ready',
    });
  }

  const pendingId = await addAsset({
    generation_id: generationId,
    kind,
    prompt: options.prompt ?? null,
    mode: options.mode ?? null,
    remote_url: remoteUrl,
    sort_order: sortOrder,
    duration_sec: options.durationSec ?? null,
    status: 'pending',
  });
  await fulfillAssetFromRemote(pendingId, remoteUrl, {
    durationSec: options.durationSec,
  });
  return pendingId;
}

function isRecoverableDownloadFailure(asset: AssetRow) {
  if (!asset.remote_url || asset.remote_url.startsWith('data:')) return false;
  if (asset.result_url && asset.status === 'ready') return false;
  if (asset.status === 'pending' && asset.remote_url && !asset.result_url) return true;
  if (asset.status !== 'failed') return false;
  const message = asset.error_message || '';
  return (
    /fetch failed|download failed|Failed to download|Media file is too large|aborted|ECONN|ETIMEDOUT|ENOTFOUND|socket|network/i.test(
      message,
    ) ||
    /下载到本地失败|下载失败|保存到本地失败|无法下载|本地下载/.test(message) ||
    // Any failed asset that still has a remote URL is worth another local pull.
    Boolean(asset.remote_url)
  );
}

async function retryFailedAssetDownloads(
  generationId: number,
  options: { assetId?: number } = {},
) {
  const assets = await getAssets(generationId, { slim: true });
  const failed = assets.filter((asset) => {
    if (options.assetId != null && asset.id !== options.assetId) return false;
    return isRecoverableDownloadFailure(asset);
  });
  let recovered = 0;
  const errors: string[] = [];
  for (const asset of failed) {
    try {
      await patchAsset(asset.id, {
        status: 'pending',
        error_message: null,
      });
      await fulfillAssetFromRemote(asset.id, asset.remote_url as string, {
        durationSec: asset.duration_sec,
      });
      recovered += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'download failed';
      errors.push(`#${asset.id}: ${safeStoredMessage(message, '下载失败')}`);
    }
  }
  return { recovered, attempted: failed.length, errors };
}

async function fetchVideoResult(
  requestId: string,
  officialMiniMax = false,
): Promise<VideoPollResult> {
  // 官方 2K 再生成任务只存在这MiniMax 官方平台，与当前视频能力绑定无关。
  if (officialMiniMax) {
    const payload = await minimaxH3ContextClient.queryTask(requestId);
    return normalizeVideoResult('minimax', (payload || {}) as Record<string, unknown>);
  }
  const family = detectProviderFamily(capabilityRuntime.video.baseUrl, capabilityRuntime.video.modelId);
  const payload = (await xaiFetch('video', adaptVideoPollPath(family, requestId), {
    method: 'GET',
  })) as Record<string, unknown>;
  return normalizeVideoResult(family, payload);
}

/**
 * asset 限`mode` 就是再生成的路由标记：它跟着数据库走，所以进程重启后的自动恢复
 * 也会继续去官方平台轮询，而不是跑回当前绑定的 AutoDL。
 */
async function isOfficialMiniMaxRegeneration(
  generationId: number,
  asset: AssetRow | undefined,
  requestId: string,
) {
  if (asset) return asset.mode === 'regenerate';
  const assets = await getAssets(generationId, { slim: true });
  return assets.some(
    (item) =>
      item.kind === 'video' && item.request_id === requestId && item.mode === 'regenerate',
  );
}

async function nextSortOrder(generationId: number) {
  const assets = await getAssets(generationId, { slim: true });
  if (assets.length === 0) return 0;
  return Math.max(...assets.map((a) => a.sort_order ?? 0)) + 1;
}

async function videoAssetsNeedLocalRecovery(generationId: number) {
  const assets = await getAssets(generationId, { slim: true });
  const videos = assets.filter((asset) => asset.kind === 'video');
  if (videos.length === 0) return true;
  return videos.some(
    (asset) =>
      asset.status === 'pending' ||
      asset.status === 'failed' ||
      !asset.result_url ||
      asset.result_url === '',
  );
}

async function reconcileGenerationFromAssets(
  id: number,
  patch: Parameters<typeof patchGeneration>[1] = {},
  preferredRequestId?: string,
) {
  // Runs on every refresh poll and every in-flight audio/video tick: scalar reads
  // only, and a slim return, because no caller renders this result directly.
  const current = await getGeneration(id, { slim: true });
  if (!current) return undefined;
  const long=await getAsync<{status:string;phase:string;error:string|null;progress:number}>(`SELECT j.status,json_extract(j.payload_json,'$.phase') AS phase,json_extract(j.payload_json,'$.error') AS error,
    COALESCE(95.0*(SELECT COUNT(*) FROM json_each(j.payload_json,'$.segments') s WHERE json_extract(s.value,'$.status')='accepted')/NULLIF(json_array_length(j.payload_json,'$.segments'),0),0) AS progress
    FROM long_video_items i JOIN long_video_jobs j ON j.id=i.job_id WHERE i.generation_id=?`,[id]);
  if(long)return patchGeneration(id,{...patch,status:long.status==='completed'?'completed':long.status==='failed'?'failed':'processing',phase:long.phase,progress:long.status==='completed'?100:Math.min(99,Math.round(long.progress)),error_message:long.error||null,error_code:long.status==='failed'?(patch.error_code||current.error_code):null,error_retryable:long.status==='failed'}, {slimReturn:true});
  const assets = await getAssets(id, { slim: true });
  const pending = assets.filter((asset) => asset.status === 'pending');
  const scope = await getAsync<{ ids: string | null }>(
    "SELECT json_extract(meta_json, '$.active_asset_ids') AS ids FROM generations WHERE id = ?", [id],
  );
  const storedIds = parseJsonColumn<unknown>(scope?.ids || null);
  const activeIds = new Set(Array.isArray(storedIds) ? storedIds.filter(id => typeof id === 'number') : []);
  const scopedAssets = assets.filter(asset => activeIds.has(asset.id));
  const currentAssets = scopedAssets.length ? scopedAssets : assets;

  if (pending.length > 0) {
    const preferred =
      pending.find((asset) => asset.request_id === preferredRequestId) ||
      [...pending].reverse().find((asset) => Boolean(asset.request_id)) ||
      pending[pending.length - 1];
    const terminalPhase = patch.phase === 'done' || patch.phase === 'failed';
    return patchGeneration(id, {
      ...patch,
      status: 'processing',
      request_id: preferred.request_id || current.request_id,
      progress:
        preferredRequestId && preferred.request_id === preferredRequestId
          ? patch.progress
          : current.progress,
      phase: terminalPhase ? 'generating' : patch.phase ?? current.phase ?? 'generating',
      ...(!activeIds.size ? { meta: {
        ...(patch.meta && typeof patch.meta === 'object' && !Array.isArray(patch.meta) ? patch.meta : {}),
        active_asset_ids: pending.map(asset => asset.id),
      } } : {}),
      error_message: null,
      error_code: null,
      error_retryable: false,
    }, { slimReturn: true });
  }

  const failed = currentAssets.filter((asset) => asset.status === 'failed');
  if (failed.length > 0) {
    const lastFailure = failed[failed.length - 1];
    // A caller that declares the failure (patch.status === 'failed') owns the
    // diagnosis. Otherwise this is a derived reconciliation 的the refresh
    // endpoint passes an empty patch 的and a generation already in a terminal
    // failed state keeps its recorded error_code/error_retryable rather than
    // being flattened to the generic ASSET_PROCESSING_FAILED.
    const explicitFailure = patch.status === 'failed';
    const keepRecorded =
      !explicitFailure && current.status === 'failed' && Boolean(current.error_code);
    return patchGeneration(id, {
      ...patch,
      status: 'failed',
      phase: 'failed',
      progress: patch.progress ?? current.progress,
      error_message: lastFailure.error_message || patch.error_message || '部分资源处理失败，请重试',
      error_code: explicitFailure
        ? patch.error_code
        : keepRecorded
          ? current.error_code
          : 'ASSET_PROCESSING_FAILED',
      error_retryable: explicitFailure
        ? patch.error_retryable
        : keepRecorded
          ? current.error_retryable
          : true,
      pending_prompt: null,
      pending_mode: null,
    }, { slimReturn: true });
  }

  const allReady = currentAssets.length > 0 && currentAssets.every((asset) => asset.status === 'ready');
  if (allReady) {
    const characterVideo = parseMetaObject(current.meta_json);
    if (videoTurnaroundPlan(characterVideo.character_turnaround_engine) && characterVideo.character_video_stage !== 'completed') {
      const failed = characterVideo.character_video_stage === 'failed';
      return patchGeneration(id, { ...patch, status: failed ? 'failed' : 'processing', phase: failed ? 'failed' : `character-${characterVideo.character_video_stage || 'waiting'}`, progress: failed ? current.progress : 95, error_message: failed ? String(characterVideo.character_video_error || current.error_message || '选帧拼图失败，已有视频已保留') : null, error_code: failed ? current.error_code : null, error_retryable: failed }, { slimReturn: true });
    }
    return patchGeneration(id, {
      ...patch,
      status: 'completed',
      phase: 'done',
      progress: 100,
      error_message: null,
      error_code: null,
      error_retryable: false,
      pending_prompt: null,
      pending_mode: null,
    }, { slimReturn: true });
  }

  return patchGeneration(id, patch, { slimReturn: true });
}

async function syncVideoJob(
  id: number,
  options: {
    waitUntilDone?: boolean;
    forceRedownload?: boolean;
    assetId?: number;
    requestId?: string;
  } = {},
) {
  const initialRow = await getGeneration(id, { slim: true });
  if (!initialRow) throw new Error('Generation not found');
  const initialAsset = options.assetId
    ? await getAsync<AssetRow>(
        `SELECT ${ASSET_COLUMNS_WITHOUT_INPUT} FROM media_assets WHERE id = ? AND generation_id = ?`,
        [options.assetId, id],
      )
    : undefined;
  if (options.assetId && (!initialAsset || initialAsset.kind !== 'video')) {
    throw new AppError({ code: 'ASSET_NOT_FOUND', message: '视频资源不存在', status: 404 });
  }
  // The request id of the live take lives on the newest video asset; the
  // generation row only carries it after the upstream accepted the task. A
  // take that is still being submitted legitimately has no id yet, and that
  // must not be reported as a broken job.
  const target = resolveVideoJobTarget({
    explicitRequestId: options.requestId,
    targetedAssetId: options.assetId,
    targetedAssetRequestId: initialAsset?.request_id,
    rowRequestId: initialRow.request_id,
    generationStatus: initialRow.status,
    videoAssets:
      options.requestId || options.assetId != null
        ? []
        : (await getAssets(id, { slim: true })).filter((asset) => asset.kind === 'video'),
  });
  if (target.kind === 'wait') {
    // Nothing was accepted upstream yet: there is no task to poll.
    return withAssets(initialRow, { slim: true });
  }
  if (target.kind === 'missing') {
    throw new AppError({
      code: 'VIDEO_REQUEST_ID_MISSING',
      message: '这个视频任务没有上游任务号，无法同步状态',
      status: 409,
      retryable: true,
    });
  }
  const requestId = target.requestId;
  // One upstream request = one in-flight lock, regardless of which entry point
  // (background scheduler, startup recovery, refresh with/without assetId,
  // character turnaround) started the poll. Keying by assetId let the same
  // request be polled and downloaded twice under different option shapes.
  const jobKey = `${id}:${requestId}`;
  // Nothing consumes this function's return value; keep every exit slim so a poll
  // never materializes the inline payload.
  if (inFlightJobs.has(jobKey)) return withAssets(initialRow, { slim: true });

  inFlightJobs.add(jobKey);
  try {
    const row = initialRow;

    const patchActiveGeneration = (patch: Parameters<typeof patchGeneration>[1]) =>
      reconcileGenerationFromAssets(id, patch, requestId);

    // The generation row carries one aggregate progress; the owning asset carries
    // the progress of its own request so the UI can show versions independently.
    let targetAssetId: number | undefined = initialAsset?.id;
    const patchTargetAsset = async (patch: Parameters<typeof patchAsset>[1]) => {
      if (targetAssetId == null) {
        const assets = await getAssets(id, { slim: true });
        targetAssetId = assets.find(
          (asset) => asset.kind === 'video' && asset.request_id === requestId,
        )?.id;
      }
      if (targetAssetId != null) await patchAsset(targetAssetId, patch);
    };

    const needsRecovery =
      options.forceRedownload ||
      row.status === 'processing' ||
      row.status === 'failed' ||
      (await videoAssetsNeedLocalRecovery(id));

    // Already finished and local media is healthy 直nothing to do.
    if (row.status === 'completed' && !options.waitUntilDone && !needsRecovery) {
      return withAssets(row, { slim: true });
    }

    const maxAttempts = options.waitUntilDone ? VIDEO_SYNC_MAX_ATTEMPTS : 1;
    const intervalMs = VIDEO_SYNC_INTERVAL_MS;
    const officialRegeneration = await isOfficialMiniMaxRegeneration(
      id,
      initialAsset,
      requestId,
    );

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      // Always re-query upstream by request_id so expired CDN URLs can be refreshed.
      const result = await fetchVideoResult(requestId, officialRegeneration);
      // Prefer latest DB progress so values stay monotonic across polls.
      const latest = (await getGeneration(id, { slim: true })) ?? row;
      // xAI may return fraction (0-1) or percent (0-100).
      // IMPORTANT: integer 1 means 1%, not 100% 。only scale true fractions (< 1).
      const rawProgress =
        typeof result.progress === 'number'
          ? result.progress
          : result.status === 'done'
            ? 100
            : latest.progress ?? 0;
      const normalized =
        result.status === 'done'
          ? 100
          : Math.max(
              0,
              Math.min(
                100,
                Math.round(rawProgress > 0 && rawProgress < 1 ? rawProgress * 100 : rawProgress),
              ),
            );
      // Never jump backwards while the same job is still processing.
      const progress =
        result.status === 'done'
          ? 100
          : Math.max(latest.progress ?? 0, normalized);

      if (result.status === 'done' || result.status === 'failed') {
        // 上游已结束，不再需要参考视频；下载、插帧都只使用生成结果。
        await cleanupTempReferenceVideo(id);
      }
      if (result.status === 'failed') {
        const failureMessage = safeStoredMessage(
          result.error?.message,
          '视频生成失败，请调整提示词或参数后重试',
        );
        const existing = await getAssets(id, { slim: true });
        const targetedVideo = options.assetId
          ? existing.find((a) => a.id === options.assetId && a.kind === 'video')
          : undefined;
        const pendingVideo = options.assetId
          ? targetedVideo
          : existing.find(
              (a) =>
                a.kind === 'video' &&
                a.request_id === requestId &&
                a.status === 'pending',
            );
        if (pendingVideo) {
          await patchAsset(pendingVideo.id, {
            status: 'failed',
            phase: 'failed',
            error_message: failureMessage,
          });
        }
        const updated = await patchActiveGeneration({
          status: 'failed',
          phase: 'failed',
          progress,
          error_message: failureMessage,
          error_code: result.error?.code || 'VIDEO_GENERATION_FAILED',
          error_retryable: false,
          model: result.model ?? row.model,
          meta: result,
        });
        return updated ? withAssets(updated, { slim: true }) : undefined;
      }

      if (result.status === 'done') {
        const remoteUrl = result.video?.url;
        if (!remoteUrl) {
          const existing = await getAssets(id, { slim: true });
          const targetedVideo = options.assetId
            ? existing.find((a) => a.id === options.assetId && a.kind === 'video')
            : undefined;
          const pendingVideo = options.assetId
            ? targetedVideo
            : existing.find(
                (a) =>
                  a.kind === 'video' &&
                  a.request_id === requestId &&
                  a.status !== 'ready',
              );
          if (pendingVideo) {
            await patchAsset(pendingVideo.id, {
              status: 'failed',
              phase: 'failed',
              error_message: '视频已完成，但未返回可下载地址',
            });
          }
          const updated = await patchActiveGeneration({
            status: 'failed',
            phase: 'failed',
            progress: 100,
            error_message: '视频已完成，但未返回可下载地址',
            error_code: 'VIDEO_URL_MISSING',
            error_retryable: true,
            model: result.model ?? row.model,
            meta: result,
          });
          return updated ? withAssets(updated, { slim: true }) : undefined;
        }

        // Prefer pending/failed placeholder asset; otherwise append if remote URL is new.
        const existing = await getAssets(id, { slim: true });
        await patchTargetAsset({ status: 'pending', phase: 'downloading', progress: 96, error_message: null });
        await patchActiveGeneration({
          status: 'processing',
          phase: 'downloading',
          progress: 96,
          error_message: null,
          error_code: null,
          error_retryable: false,
        });
        const alreadyReady =
          !options.forceRedownload &&
          options.assetId == null &&
          existing.some((a) => {
            if (a.kind !== 'video' || a.status !== 'ready' || !a.result_url) return false;
            if (options.assetId != null) return a.id === options.assetId && a.remote_url === remoteUrl;
            return a.request_id === requestId && a.remote_url === remoteUrl;
          });
        if (!alreadyReady) {
          const targetedVideo = options.assetId
            ? existing.find((a) => a.id === options.assetId && a.kind === 'video')
            : undefined;
          const pendingVideo = options.assetId
            ? targetedVideo
            : existing.find(
                (a) =>
                  a.kind === 'video' &&
                  a.request_id === requestId &&
                  a.status !== 'ready',
              );
          if (!pendingVideo) {
            throw new AppError({
              code: 'VIDEO_ASSET_NOT_FOUND',
              message: '未找到与当前视频任务匹配的资源占用',
              status: 409,
            });
          }
          try {
            await patchAsset(pendingVideo.id, {
              request_id: requestId,
              remote_url: remoteUrl,
              status: 'pending',
              phase: 'downloading',
              progress: 96,
              error_message: null,
            });
            await saveRemoteAsset(id, 'video', remoteUrl, pendingVideo.sort_order, {
              durationSec: result.video?.duration ?? null,
              prompt: pendingVideo.prompt || row.pending_prompt || row.prompt,
              mode: pendingVideo.mode || row.pending_mode || row.mode,
              assetId: pendingVideo.id,
            });
          } catch (err) {
            const failure = generationFailure(err, {
              code: 'MEDIA_DOWNLOAD_FAILED',
              message: '视频已生成，但下载到本地失败，请点“重新下载”（会用 request_id 回源，',
              retryable: true,
            });
            // Keep request_id + meta so refresh can retry via request_id later.
            const updated = await patchActiveGeneration({
              ...failure,
              progress: 100,
              model: result.model ?? row.model,
              meta: result,
            });
            return updated ? withAssets(updated, { slim: true }) : undefined;
          }
        }

        const updated = await patchActiveGeneration({
          status: 'completed',
          phase: 'done',
          progress: 100,
          model: result.model ?? row.model,
          meta: result,
          error_message: null,
          error_code: null,
          error_retryable: false,
          pending_prompt: null,
          pending_mode: null,
        });
        return updated ? withAssets(updated, { slim: true }) : undefined;
      }

      // A successful recheck can revive a version previously marked failed by a
      // transport error. Reconcile from its new state so polling can continue.
      await patchTargetAsset({ status: 'pending', phase: 'generating', progress, error_message: null });
      await patchActiveGeneration({
        status: 'processing',
        phase: 'generating',
        progress,
        model: result.model ?? row.model,
        meta: result,
        error_message: null,
        error_code: null,
        error_retryable: false,
      });

      if (!options.waitUntilDone) {
        const current = await getGeneration(id, { slim: true });
        return current ? withAssets(current, { slim: true }) : undefined;
      }
      await sleep(intervalMs);
    }

    const current = await getGeneration(id, { slim: true });
    return current ? withAssets(current, { slim: true }) : undefined;
  } finally {
    inFlightJobs.delete(jobKey);
  }
}

async function resumePendingVideos() {
  const pending = await allAsync<AssetRow>(
    `SELECT ${ASSET_COLUMNS_WITHOUT_INPUT} FROM media_assets
     WHERE kind = 'video'
       AND status = 'pending'
       AND request_id IS NOT NULL
     ORDER BY generation_id ASC, id ASC`,
  );
  const generationIds = new Set(pending.map((asset) => asset.generation_id));
  for (const generationId of generationIds) {
    await reconcileGenerationFromAssets(generationId);
  }
  for (const asset of pending) {
    void syncVideoJob(asset.generation_id, {
      waitUntilDone: true,
      assetId: asset.id,
      requestId: asset.request_id as string,
    }).catch((err) => {
      console.error(`Failed to resume video asset #${asset.id}:`, err);
    });
  }
}

async function listPendingVideoSyncTasks() {
  const rows = await allAsync<{
    generation_id: number;
    id: number;
    request_id: string;
  }>(
    `SELECT a.generation_id, a.id, a.request_id
     FROM media_assets a
     JOIN generations g ON g.id = a.generation_id
     WHERE a.kind = 'video'
       AND a.status = 'pending'
       AND a.request_id IS NOT NULL
       AND a.request_id != ''
       AND g.status = 'processing'
       -- Long-video attempts, MV segments and character video turnarounds have
       -- their own durable drivers; polling them here would only duplicate work.
       AND NOT EXISTS (SELECT 1 FROM long_video_items li WHERE li.generation_id = g.id)
       AND NOT EXISTS (SELECT 1 FROM mv_segments ms WHERE ms.generation_id = g.id)
       AND COALESCE(CASE WHEN json_valid(g.meta_json) THEN json_extract(g.meta_json, '$.character_turnaround_engine') END, '') = ''
       AND COALESCE(CASE WHEN json_valid(g.meta_json) THEN json_extract(g.meta_json, '$.long_video_job_id') END, '') = ''
       AND COALESCE(CASE WHEN json_valid(g.meta_json) THEN json_extract(g.meta_json, '$.mv_project_id') END, '') = ''
     ORDER BY a.generation_id ASC, a.id ASC
     LIMIT 500`,
  );
  return rows.map((row) => ({
    generationId: row.generation_id,
    assetId: row.id,
    requestId: row.request_id,
  }));
}

const videoBackgroundSync = createVideoBackgroundSync({
  listPending: listPendingVideoSyncTasks,
  sync: (task) =>
    syncVideoJob(task.generationId, {
      waitUntilDone: false,
      assetId: task.assetId,
      requestId: task.requestId,
    }).then(() => undefined),
  intervalMs: VIDEO_BACKGROUND_SYNC_INTERVAL_MS,
  concurrency: VIDEO_BACKGROUND_SYNC_CONCURRENCY,
});

async function failInterruptedPreSubmitVideos() {
  const interrupted = await allAsync<AssetRow>(
    `SELECT ${ASSET_COLUMNS_WITHOUT_INPUT} FROM media_assets
     WHERE kind = 'video'
       AND status = 'pending'
       AND request_id IS NULL
     ORDER BY generation_id ASC, id ASC`,
  );
  const interruptedGenerations = new Map<
    number,
    { errorCode: string; message: string }
  >();
  for (const asset of interrupted) {
    const row = await getGeneration(asset.generation_id, { slim: true });
    if (!row) continue;
    const phase = asset.phase || phaseFromRow(row);
    const submissionWasInFlight = phase === 'submitting';
    const message = submissionWasInFlight
      ? '服务重启时视频任务仍在提交且未保存任务ID，无法确认上游是否已受理。为避免重复扣费，未自动重试；请先检查供应商任务记录，再决定是否重新生成。'
      : '服务重启中断了提示词优化，视频尚未提交。可以直接重新提交这次任务，不会重复计费';
    const errorCode = submissionWasInFlight
      ? 'VIDEO_SUBMIT_STATE_AMBIGUOUS'
      : 'VIDEO_OPTIMIZE_INTERRUPTED';
    await patchAsset(asset.id, {
      status: 'failed',
      phase: 'failed',
      error_message: message,
    });
    interruptedGenerations.set(asset.generation_id, { errorCode, message });
    console.warn(`Recovered interrupted pre-submit video asset #${asset.id} [${errorCode}]`);
  }
  for (const [generationId, failure] of interruptedGenerations) {
    await reconcileGenerationFromAssets(generationId, {
      status: 'failed',
      phase: 'failed',
      progress: 0,
      error_code: failure.errorCode,
      error_message: failure.message,
      error_retryable: false,
    });
  }
}

/**
 * 图片生成是内存中的异步闭包（远程调用或本地z-image worker），服务重启即丢失。
 * 启动时把仍处理pending 的图片资产标记为可重试失败，避免 UI 永远停在 generating。
 * 与视频链路不同：图片任务没有已受理的上游 request_id，重试不会重复扣费。
 */
async function failInterruptedImageJobs() {
  const interrupted = await allAsync<AssetRow>(
    `SELECT ${ASSET_COLUMNS_WITHOUT_INPUT} FROM media_assets
     WHERE kind = 'image'
       AND status = 'pending'
     ORDER BY generation_id ASC, id ASC`,
  );
  const interruptedGenerations = new Set(interrupted.map((asset) => asset.generation_id));
  for (const asset of interrupted) {
    const message = '服务重启中断了图片生成，未产生费用；请在下方重新生成';
    await patchAsset(asset.id, {
      status: 'failed',
      phase: 'failed',
      error_message: message,
    });
    console.warn(`Recovered interrupted image asset #${asset.id} [IMAGE_INTERRUPTED_BY_RESTART]`);
  }
  for (const generationId of interruptedGenerations) {
    await reconcileGenerationFromAssets(generationId, {
      status: 'failed',
      phase: 'failed',
      progress: 0,
      error_code: 'IMAGE_INTERRUPTED_BY_RESTART',
      error_message: '服务重启中断了图片生成，未产生费用；请在下方重新生成」',
      error_retryable: true,
    });
  }
}

/**
 * 归档记录上的「继续生成」：把记录放回画廊可见状态，让这次生成落在一条正常记录上。
 *
 * 恢复是记录级的一步操作（画廊、详情页都能做），这里只是让它在用户直接提交时自动发生，
 * 免去「先归档视图 条打开记录 动恢复 返回到画廊 后再找到它 请重新提交」这一串绕路。
 * 只做恢复，不额外改状态：后面的patchGeneration 本来就会把这条记录置为处理中。
 */
async function restoreArchivedGeneration(existing: GenerationRow) {
  if (!existing.archived_at) return;
  await runAsync(
    'UPDATE generations SET archived_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [existing.id],
  );
  console.info(`Auto-restored archived generation #${existing.id} to continue generating`);
}

async function resolveGenerationId(input: {
  generation_id?: number | string | null;
  type: GenerationType;
  mode: GenerationMode;
  prompt: string;
  model?: string | null;
  aspect_ratio?: string | null;
  resolution?: string | null;
  duration?: number | null;
  n?: number | null;
  meta?: unknown;
}) {
  const raw = input.generation_id;
  if (raw != null && raw !== '') {
    const id = Number(raw);
    const existing = await getGeneration(id);
    if (!existing) {
      throw new AppError({ code: 'GENERATION_NOT_FOUND', message: `记录 #${id} 不存在`, status: 404 });
    }
    // 带着 generation_id 的生成请求就是「在这条记录上继续生成」：归档只决定它是否出现有
    // 画廊里，从来不是编辑锁。这里自动恢复，用户不必先找到归档视图、点恢复、再重新提交
    // （以前的 409「请先恢复后再继续生成」把这条链路断在了半路）。
    await restoreArchivedGeneration(existing);
    if (existing.status === 'processing' && input.type !== 'video') {
      throw new AppError({
        code: 'GENERATION_BUSY',
        message: '该记录仍有任务正在处理，请完成后再继续',
        status: 409,
        retryable: true,
      });
    }
    // Keep root prompt stable; store this action prompt as pending for new assets.
    const alreadyProcessing = existing.status === 'processing';
    await patchGeneration(id, {
      status: 'processing',
      // Keep an already-running video request visible while the new asset is still
      // optimizing/submitting. Each asset receives its own request_id afterwards.
      request_id: alreadyProcessing ? existing.request_id : null,
      progress: alreadyProcessing ? existing.progress : 0,
      error_message: null,
      error_code: null,
      error_retryable: false,
      phase: alreadyProcessing ? existing.phase : 'queued',
      model: input.model ?? existing.model,
      pending_prompt: input.prompt,
      pending_mode: input.mode,
      meta: {
        ...(input.meta && typeof input.meta === 'object' ? input.meta : {}),
        last_action: input.mode,
        last_prompt: input.prompt,
      },
    });
    return { id, appended: true as const, actionPrompt: input.prompt, actionMode: input.mode };
  }

  const id = await createGeneration({
    type: input.type,
    mode: input.mode,
    prompt: input.prompt,
    model: input.model,
    aspect_ratio: input.aspect_ratio,
    resolution: input.resolution,
    duration: input.duration,
    n: input.n,
    meta: input.meta,
    phase: 'queued',
  });
  // For brand-new generation, first assets use the same root prompt.
  await patchGeneration(id, {
    pending_prompt: input.prompt,
    pending_mode: input.mode,
  });
  return { id, appended: false as const, actionPrompt: input.prompt, actionMode: input.mode };
}

async function healthHandler(req: Request, res: Response) {
  try {
    const [upstream, storage] = await Promise.all([
      getUpstreamHealth(req.query.probe === '1'),
      storageService.getStorageStats(),
    ]);
    const storageWarningBytes = Number(process.env.STORAGE_WARNING_BYTES || 5 * 1024 ** 3);
    const bindings = publicBindings();
    const configuredCount = CAPABILITIES.filter((capability) => bindings[capability].configured).length;
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      local: { status: 'available', message: '本地服务正常' },
      upstream,
      bindings,
      storage: {
        status: storage.mediaBytes >= storageWarningBytes ? 'warning' : 'available',
        message:
          storage.mediaBytes >= storageWarningBytes ? '媒体目录占用较高' : '本地存储正常',
        mediaBytes: storage.mediaBytes,
        mediaFiles: storage.mediaFiles,
        databaseBytes: storage.databaseBytes,
        orphanCount: storage.orphanCount,
      },
      xaiConfigured: configuredCount > 0,
      baseUrlSet: CAPABILITIES.some((capability) => Boolean(bindings[capability].baseUrl)),
      bindingsConfigured: configuredCount,
    });
  } catch (error) {
    respondError(res, error, {
      code: 'HEALTH_CHECK_FAILED',
      message: '健康检查失败',
      status: 500,
    });
  }
}

app.get('/health', healthHandler);
app.get('/api/health', healthHandler);

// ---------------------------------------------------------------------------
// 上游 Chat 观察窗
//
// 提示词优化是唯一一条「先把用户提示词交给模型改写、再花真钱生成」的链路，所以它
// 的每一次上游调用都在前端浮窗里可见：模型、线上协议、实时tok/s、正文增量，以及
// 失败时的上游原始错误。两个纯读接受+ 一条SSE 推送；没有鉴权是因为服务默认只
// 监听 127.0.0.1（见 HOST），但它确实会吐出提示词原文，改 HOST 暴露到局域网前要
// 自己想清楚。
// ---------------------------------------------------------------------------

app.get('/api/chat-monitor/calls', (_req: Request, res: Response) => {
  res.json({ calls: chatMonitor.snapshot(), streamingEnabled: chatStreamEnabled() });
});

app.get('/api/chat-monitor/calls/:id/content', (req: Request, res: Response) => {
  const text = chatMonitor.content(String(req.params.id));
  if (text === null) {
    respondError(res, new AppError({ code: 'CHAT_MONITOR_CALL_UNKNOWN', message: '该次调用已滚出观察窗缓冲', status: 404 }), {
      code: 'CHAT_MONITOR_CALL_UNKNOWN',
      message: '该次调用已滚出观察窗缓冲',
      status: 404,
    });
    return;
  }
  res.json({ id: String(req.params.id), content: text });
});

app.get('/api/chat-monitor/stream', (req: Request, res: Response) => {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    // 反向代理（Vite/nginx）默认会话SSE 加缓冲，加上这一条才会边写边到。
    'x-accel-buffering': 'no',
  });
  res.write(': connected\n\n');
  const unsubscribe = chatMonitor.subscribe({ write: (chunk) => res.write(chunk) });
  // 先补一次现状：浮窗刷新/重连之后历史记录不会七6。9。?
  res.write(
    `event: init\ndata: ${JSON.stringify({
      calls: chatMonitor.snapshot(),
      streamingEnabled: chatStreamEnabled(),
      at: Date.now(),
    })}\n\n`,
  );
  const cleanup = () => unsubscribe();
  req.on('close', cleanup);
  res.on('close', cleanup);
});

registerProviderSettingsRoutes(app, {
  defaultModels: DEFAULT_MODELS,
  envChatModel: ENV_XAI_CHAT_MODEL,
  envHealthPath: ENV_XAI_HEALTH_PATH,
  capabilityRuntime,
  runAsync,
  listProviderRows,
  getProviderRow,
  toPublicProvider,
  toPublicBinding,
  publicBindings,
  respondError,
  normalizeBaseUrl,
  isLocalImageBaseUrl,
  isCapability,
  loadCapabilityBindingsFromDb,
  upsertCapabilityBinding,
  saveProviderProbe,
  setHealthCache: (probe) => { healthCache = probe; },
});

app.get('/api/assets/:assetId/poster', async (req: Request, res: Response) => {
  try {
    const assetId = Number(req.params.assetId);
    if (!Number.isInteger(assetId) || assetId <= 0) {
      throw new AppError({ code: 'INVALID_ID', message: '无效的资源ID', status: 400 });
    }

    const asset = await getAsync<AssetRow>(
      `SELECT ${ASSET_COLUMNS_WITHOUT_INPUT} FROM media_assets WHERE id = ?`,
      [assetId],
    );
    if (!asset) {
      throw new AppError({ code: 'ASSET_NOT_FOUND', message: '资源不存在', status: 404 });
    }
    if (asset.kind !== 'video' || !asset.local_path) {
      throw new AppError({
        code: 'POSTER_UNAVAILABLE',
        message: '该资源没有可用的本地视频文件',
        status: 404,
      });
    }
    const sourcePath = safeMediaPath(asset.local_path);
    const sourceStat = await fs.stat(sourcePath).catch(() => null);
    if (!sourceStat?.isFile()) {
      throw new AppError({
        code: 'POSTER_UNAVAILABLE',
        message: '该资源没有可用的本地视频文件',
        status: 404,
      });
    }

    const posterPath = await ensureVideoPoster({ mediaRoot: mediaDir, assetId, sourcePath });
    // Posters are immutable per asset id; regenerating only happens after a delete.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.type('image/jpeg');
    // MEDIA_DIR may be relative (./media), which sendFile rejects.
    res.sendFile(path.resolve(posterPath));
  } catch (error) {
    respondError(res, error, {
      code: 'POSTER_FAILED',
      message: '视频预览图不可用',
      status: 404,
    });
  }
});

/**
 * 人物库与场景库的生成只是原型的中间产物：记录和素材都保留（按 id 仍可取、仍会被历史快照引用），
 * 但不属于画廊内容，所以列表一律把它们过滤掉。场景模型图同理——它是场景库里的设计图，
 * 不是一次创作产物。
 */
const LIBRARY_HIDDEN_SQL =
  "(CASE WHEN json_valid(g.meta_json) THEN json_extract(g.meta_json,'$.character_profile_id') END IS NULL"
  + " AND CASE WHEN json_valid(g.meta_json) THEN json_extract(g.meta_json,'$.scene_profile_id') END IS NULL"
  + " AND NOT EXISTS (SELECT 1 FROM generation_requests mr WHERE mr.generation_id=g.id AND mr.idempotency_key LIKE 'mv:%'))";

app.get('/api/generations', async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Number(req.query.page_size) || 20));
    const type = req.query.type === 'image' || req.query.type === 'video' ? req.query.type : null;
    const status =
      req.query.status === 'processing' ||
      req.query.status === 'completed' ||
      req.query.status === 'failed'
        ? req.query.status
        : null;
    const query = typeof req.query.query === 'string' ? req.query.query.trim().slice(0, 120) : '';
    const archived = req.query.archived === 'true';
    const where: string[] = [archived ? 'g.archived_at IS NOT NULL' : 'g.archived_at IS NULL', LIBRARY_HIDDEN_SQL,'NOT EXISTS (SELECT 1 FROM long_video_item_sources s WHERE s.generation_id=g.id AND s.parent_id<>s.generation_id)'];
    const params: unknown[] = [];

    if (type) {
      where.push(
        `(g.type = ? OR EXISTS (
          SELECT 1 FROM media_assets typed_asset
          WHERE typed_asset.generation_id = g.id AND typed_asset.kind = ?
        ))`,
      );
      params.push(type, type);
    }
    if (status) {
      where.push('g.status = ?');
      params.push(status);
    }
    if (query) {
      where.push(
        `(g.prompt LIKE ? OR EXISTS (
          SELECT 1 FROM media_assets searched_asset
          WHERE searched_asset.generation_id = g.id AND searched_asset.prompt LIKE ?
        ))`,
      );
      params.push(`%${query}%`, `%${query}%`);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const totalRow = await getAsync<{ total: number }>(
      `SELECT COUNT(*) AS total FROM generations g ${whereSql}`,
      params,
    );
    const rows = await allAsync<GenerationRow>(
      `SELECT ${SLIM_GENERATION_COLUMNS}
       FROM generations g
       ${whereSql}
       ORDER BY ${archived ? 'datetime(g.archived_at) DESC, g.id DESC' : 'datetime(g.created_at) DESC, g.id DESC'}
       LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize],
    );
    const items = await Promise.all(rows.map((row) => withAssets(row, { slim: true })));
    const total = totalRow?.total || 0;
    res.json({
      items,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        hasMore: page * pageSize < total,
      },
    });
  } catch (err) {
    respondError(res, err, {
      code: 'LIST_GENERATIONS_FAILED',
      message: '加载历史记录失败',
      status: 500,
      retryable: true,
    });
  }
});

app.get('/api/generations/:id', async (req: Request, res: Response) => {
  try {
    // Opening a record needs its inline reference media for replay, so this defaults
    // to full; polling callers pass `include_inline=0` for the slim projection.
    const slim = !wantsInlinePayload(req.query.include_inline, true);
    const row = await getGeneration(String(req.params.id), { slim });
    if (!row) {
      respondError(res, new AppError({ code: 'GENERATION_NOT_FOUND', message: '记录不存在', status: 404 }), {
        code: 'GENERATION_NOT_FOUND',
        message: '记录不存在',
        status: 404,
      });
      return;
    }
    res.json(await withAssets(row, { slim }));
  } catch (err) {
    respondError(res, err, {
      code: 'GET_GENERATION_FAILED',
      message: '加载详情失败',
      status: 500,
      retryable: true,
    });
  }
});

app.patch('/api/generations/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const row = await getGeneration(id);
    if (!row) {
      throw new AppError({ code: 'GENERATION_NOT_FOUND', message: '记录不存在', status: 404 });
    }
    if (typeof req.body?.archived !== 'boolean') {
      throw new AppError({
        code: 'INVALID_ARCHIVE_STATE',
        message: 'archived 必须是布尔值',
        status: 400,
      });
    }
    await runAsync(
      `UPDATE generations SET archived_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [req.body.archived ? new Date().toISOString() : null, id],
    );
    const updated = await getGeneration(id);
    res.json(updated ? await withAssets(updated) : await withAssets(row));
  } catch (error) {
    respondError(res, error, {
      code: 'UPDATE_GENERATION_FAILED',
      message: '更新记录失败',
      status: 500,
    });
  }
});

async function unlinkMediaFile(localPath: string | null | undefined, assetId?: number) {
  let deleted = 0;
  const shared=localPath?await getAsync('SELECT id FROM media_assets WHERE local_path=? LIMIT 1',[localPath]):undefined;
  if (localPath && !shared) {
    try {
      await fs.unlink(safeMediaPath(localPath));
      deleted += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`Failed to delete media file ${localPath}:`, error);
      }
    }
  }
  // Posters are derived from the media file, so they go with it.
  if (assetId != null) {
    try {
      await fs.unlink(resolvePosterPath(mediaDir, assetId));
      deleted += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`Failed to delete poster for asset ${assetId}:`, error);
      }
    }
  }
  return deleted;
}

async function deleteGenerationCascade(id: number, assets: AssetRow[], deleteMedia: boolean) {
  const item=await getAsync<{job_id:string;status:string}>('SELECT i.job_id,j.status FROM long_video_items i JOIN long_video_jobs j ON j.id=i.job_id WHERE i.generation_id=?',[id]);
  if(item&&(['planning','running','assembling'].includes(item.status)||assets.some(a=>a.status==='pending')))throw new AppError({code:'GENERATION_BUSY',message:'长视频仍在处理中，暂时不能删除',status:409});
  await runAsync('BEGIN IMMEDIATE');
  try {
    await runAsync('DELETE FROM generation_requests WHERE generation_id = ?', [id]);
    await runAsync('DELETE FROM media_assets WHERE generation_id = ?', [id]);
    await runAsync('DELETE FROM generations WHERE id = ?', [id]);
    if(item){
      await runAsync('DELETE FROM long_video_asset_links WHERE job_id=?',[item.job_id]);
      await runAsync('DELETE FROM long_video_attempts WHERE job_id=?',[item.job_id]);
      await runAsync('DELETE FROM long_video_items WHERE job_id=?',[item.job_id]);
      await runAsync('DELETE FROM long_video_jobs WHERE id=?',[item.job_id]);
    }
    await runAsync('COMMIT');
  } catch (error) {
    await runAsync('ROLLBACK');
    throw error;
  }

  let deletedFiles = 0;
  if (deleteMedia) {
    for (const asset of assets) {
      deletedFiles += await unlinkMediaFile(asset.local_path, asset.id);
    }
  }
  storageService.invalidateStorageCache();
  return deletedFiles;
}

app.delete('/api/generations/:id/assets/:assetId', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const assetId = Number(req.params.assetId);
    if (!Number.isFinite(id) || !Number.isFinite(assetId)) {
      throw new AppError({ code: 'INVALID_ID', message: '无效的资源ID', status: 400 });
    }

    const row = await getGeneration(id);
    if (!row) {
      throw new AppError({ code: 'GENERATION_NOT_FOUND', message: '记录不存在', status: 404 });
    }

    const asset = await getAsync<AssetRow>(
      'SELECT * FROM media_assets WHERE id = ? AND generation_id = ?',
      [assetId, id],
    );
    if (!asset) {
      throw new AppError({ code: 'ASSET_NOT_FOUND', message: '资源不存在', status: 404 });
    }

    const used=await getAsync("SELECT 1 FROM long_video_asset_links l JOIN long_video_jobs j ON j.id=l.job_id WHERE l.asset_id=? AND (json_extract(j.payload_json,'$.output.assetId')=? OR EXISTS(SELECT 1 FROM json_each(j.payload_json,'$.segments') s WHERE json_extract(s.value,'$.assetId')=?))",[assetId,assetId,assetId]);
    if(used)throw new AppError({code:'LONG_VIDEO_ASSET_IN_USE',message:'该素材正在用于长视频，请在分段工作区处理；也可删除整个视频item',status:409});
    // Don't remove the slot that is still actively generating.
    if (asset.status === 'pending' || (row.status === 'processing' && !asset.result_url && !asset.remote_url)) {
      throw new AppError({
        code: 'ASSET_BUSY',
        message: '该资源仍在处理中，暂时不能删除',
        status: 409,
        retryable: true,
      });
    }

    const deleteMedia = req.query.delete_media !== 'false';
    const remainingBefore = await getAssets(id);
    const willEmpty = remainingBefore.length <= 1;

    if (willEmpty) {
      // Last asset gone 联drop the whole generation automatically.
      const deletedFiles = await deleteGenerationCascade(id, remainingBefore, deleteMedia);
      res.json({
        deleted: true,
        assetId,
        generationId: id,
        generationDeleted: true,
        deletedFiles,
      });
      return;
    }

    await runAsync('BEGIN IMMEDIATE');
    try {
      await runAsync('DELETE FROM media_assets WHERE id = ? AND generation_id = ?', [assetId, id]);
      // Touch generation mtime only. Cover is derived from assets in withAssets().
      await runAsync(
        `UPDATE generations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [id],
      );
      await runAsync('COMMIT');
    } catch (error) {
      await runAsync('ROLLBACK');
      throw error;
    }

    let deletedFiles = 0;
    if (deleteMedia) {
      deletedFiles += await unlinkMediaFile(asset.local_path, assetId);
    }
    storageService.invalidateStorageCache();

    const updated = await getGeneration(id);
    res.json({
      deleted: true,
      assetId,
      generationId: id,
      generationDeleted: false,
      deletedFiles,
      generation: updated ? await withAssets(updated) : null,
    });
  } catch (error) {
    respondError(res, error, {
      code: 'DELETE_ASSET_FAILED',
      message: '删除资源失败',
      status: 500,
    });
  }
});

app.delete('/api/generations/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const row = await getGeneration(id);
    if (!row) {
      throw new AppError({ code: 'GENERATION_NOT_FOUND', message: '记录不存在', status: 404 });
    }
    if (row.status === 'processing') {
      throw new AppError({
        code: 'GENERATION_BUSY',
        message: '任务仍在处理中，暂时不能删除',
        status: 409,
        retryable: true,
      });
    }
    const assets = await getAssets(id);
    const deletedFiles = await deleteGenerationCascade(id, assets, req.query.delete_media === 'true');
    res.json({ deleted: true, generationId: id, deletedFiles });
  } catch (error) {
    respondError(res, error, {
      code: 'DELETE_GENERATION_FAILED',
      message: '删除记录失败',
      status: 500,
    });
  }
});

app.get('/api/storage', async (_req: Request, res: Response) => {
  try {
    res.json(await storageService.getStorageStats(true));
  } catch (error) {
    respondError(res, error, {
      code: 'STORAGE_STATS_FAILED',
      message: '读取存储统计失败',
      status: 500,
    });
  }
});

app.post('/api/storage/cleanup', async (req: Request, res: Response) => {
  try {
    res.json(await storageService.cleanupOrphans(req.body?.confirm === true));
  } catch (error) {
    respondError(res, error, {
      code: 'STORAGE_CLEANUP_FAILED',
      message: '清理孤立文件失败',
      status: 500,
    });
  }
});

app.post('/api/generations/:id/refresh', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const waitUntilDone = Boolean(req.body?.waitUntilDone);
    // The gallery polls this every three seconds, so it must not drag the inline
    // reference media along unless the caller explicitly asks for a hydrated record.
    const includeInline = wantsInlinePayload(
      req.body?.include_inline ?? req.query.include_inline,
      false,
    );
    const slim = !includeInline;
    const assetIdRaw = req.body?.assetId ?? req.body?.asset_id;
    const assetId =
      assetIdRaw == null || assetIdRaw === ''
        ? undefined
        : Number(assetIdRaw);
    if (assetId != null && (!Number.isFinite(assetId) || assetId <= 0)) {
      throw new AppError({ code: 'ASSET_NOT_FOUND', message: '资源不存在', status: 404 });
    }

    let row = await getGeneration(id, { slim: true });
    if (!row) {
      respondError(res, new AppError({ code: 'GENERATION_NOT_FOUND', message: '记录不存在', status: 404 }), {
        code: 'GENERATION_NOT_FOUND',
        message: '记录不存在',
        status: 404,
      });
      return;
    }

    let downloadRetry = { recovered: 0, attempted: 0, errors: [] as string[] };
    let recovery: 'request_id' | 'remote_url' | undefined;
    const targetedAsset =
      assetId != null ? (await getAssets(id, { slim: true })).find((asset) => asset.id === assetId) : undefined;
    if (assetId != null && !targetedAsset) {
      throw new AppError({ code: 'ASSET_NOT_FOUND', message: '资源不存在', status: 404 });
    }

    if (targetedAsset) {
      if (targetedAsset.kind === 'video' && targetedAsset.request_id) {
        await syncVideoJob(id, {
          waitUntilDone,
          forceRedownload: true,
          assetId: targetedAsset.id,
          requestId: targetedAsset.request_id,
        });
        recovery = 'request_id';
      } else {
        downloadRetry = await retryFailedAssetDownloads(id, { assetId: targetedAsset.id });
        recovery = 'remote_url';
      }
      row = (await getGeneration(id, { slim: true })) || row;
    } else if (row.status === 'processing') {
      const assets = await getAssets(id, { slim: true });
      const pendingAssets = assets.filter(
        (asset) =>
          asset.kind === 'video' &&
          asset.status === 'pending' &&
          Boolean(asset.request_id),
      );
      if (pendingAssets.length > 0) {
        await Promise.all(
          pendingAssets.map((asset) =>
            syncVideoJob(id, {
              waitUntilDone,
              assetId: asset.id,
              requestId: asset.request_id as string,
            }),
          ),
        );
        row = (await getGeneration(id, { slim: true })) || row;
      }
    }

    await reconcileGenerationFromAssets(id);

    const latest = (await getGeneration(id, { slim })) || row;
    const payload = await withAssets(latest, { slim });
    res.json({
      ...payload,
      download_retry: downloadRetry,
      ...(recovery ? { recovery } : {}),
    });
  } catch (err) {
    respondError(res, err, {
      code: 'REFRESH_GENERATION_FAILED',
      message: '刷新任务状态失败',
      status: 500,
      retryable: true,
    });
  }
});

/**
 * 视频再生成（MiniMax 官方 H3）：把768P 产物再生成成 2K。
 *
 * 两种输入二选一次
 * - `task`：复用该视频自己的MiniMax `task_id`（账号需开通白名单的 天内）。
 * - `base_video`：把生成 768P 时的原始输入原样重发，并记MiniMax 去拉公网源视频；
 *   本机 localhost 地址拿不到，只有公网 URL 才有意义。
 */
/**
 * 再生成的源视频。官方既接受内联 base64（视频随请求体上传，实测官方直接对内联字节跑
 * ffprobe），也接受公网地址（官方服务器亲自拉）。本机`/media/*` 是localhost，官方拿不到，
 * 所以必须内联成 data URI；超过请求体预算时只能请用户给一个公网地址。
 */
async function resolveRegenerationBaseVideo(
  asset: AssetRow,
  override: unknown,
): Promise<{ url: string; inline: boolean }> {
  const requested = String(override || '').trim();
  if (requested) {
    if (!miniMaxBaseVideoUrlIsPublic(requested)) {
      throw new AppError({
        code: 'MINIMAX_BASE_VIDEO_NOT_PUBLIC',
        message: '公网源视频地址必须是http(s) 且能被MiniMax 服务器访问（localhost / 内网地址无效，',
        status: 400,
        retryable: false,
      });
    }
    return { url: requested, inline: false };
  }

  const localPath = String(asset.local_path || '').trim();
  if (localPath) {
    const buffer = await fs.readFile(safeMediaPath(localPath));
    if (!buffer.length) {
      throw new AppError({
        code: 'MINIMAX_BASE_VIDEO_EMPTY',
        message: '本地视频文件为空，无法提升到 2K',
        status: 400,
        retryable: false,
      });
    }
    if (buffer.length > MINIMAX_INLINE_VIDEO_MAX_BYTES) {
      throw new AppError({
        code: 'MINIMAX_BASE_VIDEO_TOO_LARGE',
        message: `本地视频 ${(buffer.length / 1024 ** 2).toFixed(1)}MB 超过内联上限 ${Math.round(
          MINIMAX_INLINE_VIDEO_MAX_BYTES / 1024 ** 2,
        )}MB（官方请求体上限 64MB），请把视频放到公网后填写公网地址`,
        status: 413,
        retryable: false,
      });
    }
    const mime = mimeFromExt(path.extname(localPath));
    if (!mime.startsWith('video/')) {
      throw new AppError({
        code: 'MINIMAX_BASE_VIDEO_FORMAT_UNSUPPORTED',
        message: '本地视频格式不是 MP4 / WebM，无法内联提交，请填入公网可下载的源视频地址',
        status: 400,
        retryable: false,
      });
    }
    return { url: `data:${mime};base64,${buffer.toString('base64')}`, inline: true };
  }

  const remote = String(asset.remote_url || '').trim();
  if (miniMaxBaseVideoUrlIsPublic(remote)) return { url: remote, inline: false };
  throw new AppError({
    code: 'MINIMAX_BASE_VIDEO_MISSING',
    message: '找不到这条视频的本地文件，请填入公网可下载的源视频地址',
    status: 400,
    retryable: false,
  });
}

app.post('/api/generations/:id/video-regeneration', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError({ code: 'GENERATION_NOT_FOUND', message: '记录不存在', status: 404 });
    }
    const generation = await getGeneration(id, { slim: true });
    if (!generation) {
      throw new AppError({ code: 'GENERATION_NOT_FOUND', message: '记录不存在', status: 404 });
    }
    // 官方 2K 提升固定性MiniMax 官方账号（与 h3_context_ir 同一次Key 和域名），
    // 与当前视频能力绑定无关：源视频本来就是别的供应源（AutoDL）生成的。
    if (!minimaxH3ContextClient.isConfigured()) {
      throw new AppError({
        code: 'MINIMAX_H3_API_KEY_MISSING',
        message:
          '尚未配置 MiniMax 官方 H3 专用 API Key（MINIMAX_H3_CONTEXT_API_KEY），无法把视频提升到 2K',
        status: 503,
        retryable: false,
      });
    }

    const assetId = Number(req.body?.asset_id ?? req.body?.assetId);
    if (!Number.isInteger(assetId) || assetId <= 0) {
      throw new AppError({
        code: 'VIDEO_REGENERATE_SOURCE_INVALID',
        message: '再生成来源无效，请刷新详情页后重试',
        status: 400,
      });
    }
    const asset = await getAsync<AssetRow>(
      'SELECT * FROM media_assets WHERE id = ? AND generation_id = ? AND kind = ?',
      [assetId, id, 'video'],
    );
    if (!asset) {
      throw new AppError({
        code: 'VIDEO_REGENERATE_SOURCE_NOT_FOUND',
        message: '找不到要再生成的视频，请刷新详情页后重试',
        status: 404,
      });
    }
    if (asset.status !== 'ready') {
      throw new AppError({
        code: 'VIDEO_REGENERATE_SOURCE_NOT_READY',
        message: '只有已下载完成的视频才能提升到2K',
        status: 409,
      });
    }

    // 官方只接受符合MiniMax-H3 768P 输出规格的源视频：AutoDL 视minimax_h3_* 工作流
    // （实测输出1344×768 / 24fps / 带音轨）符合规）的K 产物已经超过规」的
    const sourceModel = String(generation.model || '').trim();
    if (!/^minimax[-_]h3/i.test(sourceModel)) {
      throw new AppError({
        code: 'MINIMAX_REGENERATION_SOURCE_UNSUPPORTED',
        message:
          '只有 MiniMax H3 系列的 768P 产物能提升到 2K（素材来自 MiniMax-H3 或 AutoDL 的 minimax_h3_* 工作流）',
        status: 400,
        retryable: false,
      });
    }
    const sourceInput = parseMetaObject(asset.input_json);
    const sourceResolution = String(
      sourceInput.resolution || generation.resolution || '',
    )
      .trim()
      .toLowerCase();
    if (sourceResolution === '2k') {
      throw new AppError({
        code: 'MINIMAX_SOURCE_ALREADY_2K',
        message: '这条视频已是 2K 产物，无法再次提交',
        status: 400,
        retryable: false,
      });
    }
    if (sourceResolution === '480p') {
      throw new AppError({
        code: 'MINIMAX_SOURCE_RESOLUTION_TOO_LOW',
        message: '480P 产物不符合 768P 源规格，请先用 768P 生成后再提升到 2K',
        status: 400,
        retryable: false,
      });
    }

    const storedPrompt = String(asset.prompt || generation.prompt || '').trim();
    if (!storedPrompt) {
      throw new AppError({
        code: 'PROMPT_REQUIRED',
        message: '这条视频没有保存当时送入模型的提示词，无法原样只跑',
        status: 400,
        retryable: false,
      });
    }
    // 历史记录可能带着旧版追加的「对白硬性规则」段（同一句台词在正文和清单里各出现一次）的
    // 2K 提升是原样重发这条提示词，所以发送前先过同一道对白边界：删除尾部规则段、丢掉时间线
    // 外的 <d> 盒、每个说话事件只留一份。视频已经生成过，这里只做收敛，不因对不上而失」的
    // 剧本优先，但剧本本身没有台词标记时以实际提交稿为准，避免把有对白的视频改成无」的
    const sourceScript = String(asset.original_prompt || '').trim();
    const prompt = withH3DialoguePolicy(
      sourceScript && /<d>\[|[的「『]/.test(sourceScript) ? sourceScript : storedPrompt,
      storedPrompt,
      (sourceInput.character_profiles as Pick<CharacterSnapshot, 'name' | 'description'>[] | undefined) || [],
      { strict: false },
    );

    // 「原样附上生成该 768P 视频时的其余输入」：最终提示词 + 当时的素材（多图 / 音频 /
    // 首尾帧）。素材以当时实际送入模型的内容为准，本机素材由后端还原成 data UR」的
    const content: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }];
    const pushImage = async (value: unknown, role: string) => {
      const raw = String(value || '').trim();
      if (!raw) return;
      content.push({
        type: 'image_url',
        image_url: { url: await resolveImageInputForAutoDl(raw) },
        role,
      });
    };
    await pushImage(sourceInput.image_url, 'first_frame');
    await pushImage(sourceInput.last_frame_url, 'last_frame');
    for (const value of Array.isArray(sourceInput.reference_image_urls)
      ? sourceInput.reference_image_urls
      : []) {
      await pushImage(value, 'reference_image');
    }
    for (const value of Array.isArray(sourceInput.reference_audio_urls)
      ? sourceInput.reference_audio_urls
      : []) {
      const raw = String(value || '').trim();
      if (!raw) continue;
      content.push({
        type: 'audio_url',
        audio_url: { url: await resolveAudioInputForAutoDl(raw) },
        role: 'reference_audio',
      });
    }

    const baseVideo = await resolveRegenerationBaseVideo(asset, req.body?.base_video_url);

    enforceGenerateRateLimit(req);
    const adapted = adaptVideoRegeneration('minimax', {
      model: MINIMAX_VIDEO_MODEL,
      baseVideo: baseVideo.url,
      content,
      resolution: MINIMAX_REGENERATION_RESOLUTION,
    });
    const taskId = await minimaxH3ContextClient.regenerate(adapted.body);

    const pending = await createPendingAssets({
      generation_id: id,
      kind: 'video',
      count: 1,
      prompt: asset.prompt || generation.prompt || null,
      mode: 'regenerate',
      duration_sec: asset.duration_sec,
    });
    const newAssetId = pending[0];
    await patchAsset(newAssetId, {
      request_id: taskId,
      phase: 'generating',
      input_json: JSON.stringify({
        mode: 'regenerate',
        model: MINIMAX_VIDEO_MODEL,
        resolution: MINIMAX_REGENERATION_RESOLUTION,
        regeneration: {
          source_asset_id: asset.id,
          source_model: sourceModel,
          source_resolution: sourceResolution || null,
          // 内联源视频的 base64 不写库（见MB 会污染精简读路径），只留标记录
          base_video: baseVideo.inline ? 'inline:base64' : baseVideo.url,
          base_video_inline: baseVideo.inline,
          material_count: content.length - 1,
        },
      }),
    });
    const updated = await patchGeneration(id, {
      status: 'processing',
      phase: 'generating',
      progress: 1,
      request_id: taskId,
      model: MINIMAX_VIDEO_MODEL,
      error_message: null,
      error_code: null,
      error_retryable: false,
      meta: {
        regeneration_source_asset_id: asset.id,
        regeneration_mode: 'base_video',
        regeneration_task_id: taskId,
        regeneration_resolution: MINIMAX_REGENERATION_RESOLUTION,
        regeneration_base_video: baseVideo.inline ? 'inline:base64' : baseVideo.url,
        // 这条请求不经过当前视频绑定（源视频本来就是别的供应源生成的）的
        // 所以账单取证显式记官方端点，而不是用户upstreamRequestMeta(」的
        upstream_request: {
          provider_id: null,
          provider_name: 'MiniMax 官方 H3（H3 Context 凭证）',
          base_url: minimaxH3ContextClient.endpoints().regenerationUrl,
          model: MINIMAX_VIDEO_MODEL,
          capability: 'video',
          source: 'official_regeneration',
        },
        phase: 'generating',
      },
    });
    res.status(202).json(
      updated
        ? {
            ...(await withAssets(updated)),
            regeneration: {
              mode: 'base_video',
              source_asset_id: asset.id,
              task_id: taskId,
              base_video: baseVideo.inline ? 'inline:base64' : baseVideo.url,
            },
          }
        : { id, status: 'processing' },
    );

    void syncVideoJob(id, {
      waitUntilDone: true,
      assetId: newAssetId,
      requestId: taskId,
    }).catch(async (err) => {
      const failure = generationFailure(err, {
        code: 'VIDEO_POLLING_FAILED',
        message: '再生成状态同步失败，请稍后重试',
        retryable: true,
      });
      await failAssets([newAssetId], failure.error_message);
      await reconcileGenerationFromAssets(id, failure, taskId);
      console.error(`Video regeneration #${id} failed [${failure.error_code}]:`, failure.error_message);
    });
  } catch (err) {
    respondError(res, err, {
      code: 'VIDEO_REGENERATION_FAILED',
      message: '视频再生成失败，请稍后重试',
      status: 500,
      retryable: true,
    });
  }
});

app.post('/api/optimize-prompt', async (req: Request, res: Response) => {
  try {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : '';
    if (!prompt.trim()) {
      respondError(res, new AppError({ code: 'PROMPT_REQUIRED', message: '请输入提示词', status: 400 }), {
        code: 'PROMPT_REQUIRED',
        message: '请输入提示词',
        status: 400,
      });
      return;
    }
    const kind: GenerationType = req.body?.kind === 'video' ? 'video' : 'image';
    const mode: GenerationMode = req.body?.mode === 'edit' ? 'edit' : 'generate';
    const result = await optimizePromptForMedia({ prompt, kind, mode, enabled: true });
    res.json(result);
  } catch (err) {
    respondError(res, err, {
      code: 'OPTIMIZE_PROMPT_FAILED',
      message: '提示词优化失败',
      status: 500,
      retryable: true,
    });
  }
});

// ---------------------------------------------------------------------------
// 视频反推路由
// 契约：analyze 只交付「视频+ 疑问」并停在 awaiting_confirmation；confirm 记录
// 用户确认（含纠正）；compile 才产出提示词。三者分开是为了让确认这一步无法被跳」的
// ---------------------------------------------------------------------------

app.get('/api/video-reverse/modes', (_req: Request, res: Response) => {
  res.json({
    modes: VIDEO_REVERSE_MODES,
    min_duration_seconds: 4,
    max_duration_seconds: 15,
    note: '反推输出为单次生成可提交的提示词；源片超过 15 秒会拆成多个任务。',
  });
});

app.get('/api/video-reverse/runs', async (req: Request, res: Response) => {
  try {
    const limit = Math.max(1, Math.min(50, Number(req.query.limit ?? 20) || 20));
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    const rows = await allAsync<VideoReverseRunRow>(
      'SELECT * FROM video_reverse_runs ORDER BY id DESC LIMIT ? OFFSET ?',
      [limit, offset],
    );
    const total = await getAsync<{ count: number }>('SELECT COUNT(*) as count FROM video_reverse_runs', []);
    res.json({ runs: rows.map(withVideoReverseRun), total: total?.count || 0, limit, offset });
  } catch (error) {
    respondError(res, error, { code: 'VIDEO_REVERSE_LIST_FAILED', message: '反推列表读取失败', status: 500 });
  }
});

app.get('/api/video-reverse/runs/:id', async (req: Request, res: Response) => {
  try {
    const row = await getVideoReverseRun(Number(req.params.id));
    res.json(withVideoReverseRun(row));
  } catch (error) {
    respondError(res, error, { code: 'VIDEO_REVERSE_RUN_FAILED', message: '反推记录读取失败', status: 404 });
  }
});

app.post('/api/video-reverse/analyze', async (req: Request, res: Response) => {
  try {
    enforceGenerateRateLimit(req);
    const videoUrl =
      typeof req.body?.video_url === 'string'
        ? req.body.video_url
        : typeof req.body?.source_url === 'string'
          ? req.body.source_url
          : '';
    if (!videoUrl.trim()) {
      throw new AppError({ code: 'VIDEO_REVERSE_SOURCE_REQUIRED', message: '请提供要反推的视频', status: 400 });
    }
    const modeRaw = req.body?.mode ?? 'AUTO';
    if (!isVideoReverseMode(modeRaw)) {
      throw new AppError({
        code: 'VIDEO_REVERSE_MODE_INVALID',
        message: `交付模式必须是 ${VIDEO_REVERSE_MODES.join(' / ')} 之一`,
        status: 400,
      });
    }
    const durationRaw = req.body?.duration_seconds;
    const durationSeconds = durationRaw == null ? undefined : Number(durationRaw);
    if (durationSeconds != null && (!Number.isFinite(durationSeconds) || durationSeconds < 4 || durationSeconds > 15)) {
      throw new AppError({
        code: 'VIDEO_REVERSE_DURATION_INVALID',
        message: '目标时长必须是 4-15 之间的整数',
        status: 400,
      });
    }
    const frameLimitRaw = req.body?.frame_limit;
    const frameLimit = frameLimitRaw == null ? undefined : Number(frameLimitRaw);
    if (frameLimit != null && (!Number.isInteger(frameLimit) || frameLimit < 2 || frameLimit > 24)) {
      throw new AppError({
        code: 'VIDEO_REVERSE_FRAME_LIMIT_INVALID',
        message: '抽样帧数必须是 2-24 之间的整数',
        status: 400,
      });
    }
    const sampleAt = Array.isArray(req.body?.sample_at)
      ? (req.body.sample_at as unknown[])
          .map((value) => Number(value))
          .filter((value) => Number.isFinite(value) && value >= 0)
          .slice(0, 24)
      : undefined;

    const created = await runAsync(
      `INSERT INTO video_reverse_runs (source_url, source_kind, mode, status) VALUES (?, ?, ?, 'observing')`,
      [
        videoUrl.trim(),
        videoUrl.trim().startsWith('data:') ? 'inline' : /^https?:\/\//i.test(videoUrl.trim()) ? 'url' : 'media',
        modeRaw,
      ],
    );
    const runId = Number(created.lastID);
    const payload = await runVideoReverseAnalysis(
      runId,
      {
        mode: modeRaw,
        theme: typeof req.body?.theme === 'string' ? req.body.theme : undefined,
        instruction: typeof req.body?.instruction === 'string' ? req.body.instruction : undefined,
        ...(durationSeconds != null ? { durationSeconds } : {}),
      },
      { frameLimit, sampleAt },
    );
    res.status(201).json(payload);
  } catch (error) {
    respondError(res, error, {
      code: 'VIDEO_REVERSE_ANALYZE_FAILED',
      message: '视频反推失败，请重试',
      status: 502,
      retryable: true,
    });
  }
});

app.post('/api/video-reverse/runs/:id/confirm', async (req: Request, res: Response) => {
  try {
    const skipped = req.body?.skipped === true;
    const confirmed = req.body?.confirmed === true;
    if (!confirmed && !skipped) {
      throw new AppError({
        code: 'VIDEO_REVERSE_CONFIRMATION_REQUIRED',
        message: '请确认理解无误（confirmed=true），或明确表示不用确认（skipped=true）',
        status: 400,
      });
    }
    const payload = await confirmVideoReverseRun(Number(req.params.id), {
      corrections: typeof req.body?.corrections === 'string' ? req.body.corrections : undefined,
      skipped,
      source: 'user-api',
    });
    res.json(payload);
  } catch (error) {
    respondError(res, error, { code: 'VIDEO_REVERSE_CONFIRM_FAILED', message: '确认失败', status: 409 });
  }
});

app.post('/api/video-reverse/runs/:id/compile', async (req: Request, res: Response) => {
  try {
    enforceGenerateRateLimit(req);
    const modeRaw = req.body?.mode;
    if (modeRaw != null && !isVideoReverseMode(modeRaw)) {
      throw new AppError({
        code: 'VIDEO_REVERSE_MODE_INVALID',
        message: `交付模式必须是 ${VIDEO_REVERSE_MODES.join(' / ')} 之一`,
        status: 400,
      });
    }
    const durationRaw = req.body?.duration_seconds;
    const payload = await compileVideoReverseRun(Number(req.params.id), {
      ...(modeRaw != null ? { mode: modeRaw } : {}),
      ...(durationRaw != null ? { durationSeconds: Number(durationRaw) } : {}),
    });
    res.json(payload);
  } catch (error) {
    respondError(res, error, {
      code: 'VIDEO_REVERSE_COMPILE_FAILED',
      message: '提示词编译失败，请重试',
      status: 502,
      retryable: true,
    });
  }
});

app.delete('/api/video-reverse/runs/:id', async (req: Request, res: Response) => {
  try {
    const runId = Number(req.params.id);
    const row = await getVideoReverseRun(runId);
    await runAsync('DELETE FROM video_reverse_runs WHERE id = ?', [runId]);
    // 抽帧与源片都在该 run 的子目录里，整目录删除即可；媒体目录只保留顶层文件纪」的
    const directory = resolveVideoObservationPaths(mediaDir, row.id).root;
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    res.json({ deleted: runId });
  } catch (error) {
    respondError(res, error, { code: 'VIDEO_REVERSE_DELETE_FAILED', message: '删除失败', status: 404 });
  }
});

app.post('/api/storyboard/video/analyze', async (req: Request, res: Response) => {
  try {
    enforceGenerateRateLimit(req);
    const input = parseStoryboardVideoInput(req.body || {});
    const created = await runAsync("INSERT INTO video_reverse_runs (source_url, source_kind, mode, status) VALUES (?, 'media', 'AUTO', 'observing')", [input.video_url]);
    const runId = Number(created.lastID);
    await runAsync('INSERT INTO storyboard_video_runs (run_id, input_json) VALUES (?, ?)', [runId, JSON.stringify(input)]);
    await runVideoReverseAnalysis(runId, {
      mode: 'AUTO', durationSeconds: input.duration_seconds,
      instruction: [
        `本次只分析原片绝对时间 ${input.start_seconds}–${input.end_seconds} 秒。shots 的 start_seconds/end_seconds 使用原片绝对秒数，从区间起点连续覆盖到终点；最多 12 镜，不得输出区间外的镜头。`,
        '角色 A/B 用首次可辨认的稳定特征定义（例如左侧持刀者），后续不可互换。只报告可见动作，接触顺序看不清就问用户；不要强迫每招停止。',
        `用户外观替换分工：${input.bindings.map(binding => `用图${binding.image}替换${STORYBOARD_VIDEO_TARGETS[binding.target]}`).join('、') || '不替换，尽量保留原片外观'}。本阶段只观察原片，未向你提供这些外观图片，不得描述其内容。`,
        input.instruction || '',
      ].join('\n'),
    }, { frameLimit: 24, range: { start: input.start_seconds, end: input.end_seconds } });
    const analysis = await getStoryboardVideoAnalysis(runId);
    assertStoryboardVideoTimeline(input, analysis.understanding);
    res.status(201).json(analysis);
  } catch (error) {
    respondError(res, error, { code: 'STORYBOARD_VIDEO_ANALYZE_FAILED', message: '视频复刻分析失败，素材已保留，请重试', status: 502, retryable: true });
  }
});

app.get('/api/storyboard/video/:id', async (req: Request, res: Response) => {
  try { res.json(await getStoryboardVideoAnalysis(Number(req.params.id))); }
  catch (error) { respondError(res, error, { code: 'STORYBOARD_VIDEO_READ_FAILED', message: '无法读取复刻分析', status: 404 }); }
});

const storyboardVideoCompiling = new Set<number>();
app.post('/api/storyboard/video/:id/plan', async (req: Request, res: Response) => {
  const runId = Number(req.params.id);
  if (storyboardVideoCompiling.has(runId)) {
    respondError(res, new AppError({ code: 'STORYBOARD_VIDEO_BUSY', message: '这份复刻计划正在编译，请等待当前请求完成', status: 409 }), { code: 'STORYBOARD_VIDEO_BUSY', message: '这份复刻计划正在编译，请等待当前请求完成', status: 409 });
    return;
  }
  storyboardVideoCompiling.add(runId);
  try {
    enforceGenerateRateLimit(req);
    const sourcePrompt = req.body?.source_prompt;
    const corrections = req.body?.corrections;
    if (sourcePrompt != null && (typeof sourcePrompt !== 'string' || !sourcePrompt.trim() || sourcePrompt.length > 12000)) throw new AppError({ code: 'STORYBOARD_SOURCE_PROMPT_INVALID', message: '待同步正文不能超过 12000 字', status: 400 });
    if (corrections != null && (typeof corrections !== 'string' || corrections.length > 2000)) throw new AppError({ code: 'STORYBOARD_VIDEO_CORRECTION_INVALID', message: '纠正内容不能超过 2000 字', status: 400 });
    await getStoryboardVideoAnalysis(runId);
    if (req.body?.confirmed === true) await confirmVideoReverseRun(runId, { corrections, source: 'user-api' });
    const result = await compileStoryboardVideoPlan(runId, sourcePrompt);
    res.json(result);
  } catch (error) {
    respondError(res, error, { code: 'STORYBOARD_VIDEO_COMPILE_FAILED', message: '复刻计划编译失败，理解与正文已保留，请重试', status: 502, retryable: true });
  } finally { storyboardVideoCompiling.delete(runId); }
});

app.post('/api/storyboard/analyze', async (req: Request, res: Response) => {
  try {
    const imageUrls = Array.isArray(req.body?.image_urls)
      ? req.body.image_urls
          .map((value: unknown) => (typeof value === 'string' ? value.trim() : ''))
          .filter(Boolean)
      : [];
    if (!imageUrls.length) {
      throw new AppError({ code: 'STORYBOARD_IMAGE_REQUIRED', message: '请至少添加一张物料', status: 400 });
    }
    if (imageUrls.length > 12) {
      throw new AppError({ code: 'STORYBOARD_IMAGES_LIMIT_EXCEEDED', message: '最多分配 12 张物料', status: 400 });
    }
    // 不传 shot_count 就按目标时长自动定镜数；传了就是用户明确指定。
    const requestedShotCount = req.body?.shot_count == null ? undefined : Number(req.body.shot_count);
    if (requestedShotCount != null && (!Number.isInteger(requestedShotCount) || requestedShotCount < 1 || requestedShotCount > STORYBOARD_MAX_SHOTS)) {
      throw new AppError({ code: 'STORYBOARD_SHOT_COUNT_INVALID', message: '镜头数必须在 1 到 12 之间，或留空自动', status: 400 });
    }
    const sourcePrompt = req.body?.source_prompt;
    if (sourcePrompt != null && (typeof sourcePrompt !== 'string' || !sourcePrompt.trim() || sourcePrompt.length > 12000)) {
      throw new AppError({ code: 'STORYBOARD_SOURCE_PROMPT_INVALID', message: '待同步提示词须为 1–2000 字的文本', status: 400 });
    }
    const result = await analyzeStoryboardFromImages({
      imageUrls,
      sourcePrompt: typeof sourcePrompt === 'string' ? sourcePrompt.trim() : undefined,
      theme: typeof req.body?.theme === 'string' ? req.body.theme : undefined,
      instruction: typeof req.body?.instruction === 'string' ? req.body.instruction : undefined,
      shotCount: requestedShotCount,
      durationSeconds: req.body?.duration_seconds == null ? undefined : Number(req.body.duration_seconds),
      aspectRatio: req.body?.aspect_ratio ?? undefined,
    });
    res.json(result);
  } catch (error) {
    respondError(res, error, {
      code: 'STORYBOARD_ANALYSIS_FAILED',
      message: '图推提示词生成失败，请重试',
      status: 502,
      retryable: true,
    });
  }
});

app.post('/api/storyboard/direct', async (req: Request, res: Response) => {
  try {
    const script = typeof req.body?.script === 'string' ? normalizeStoryboardScript(req.body.script) : '';
    if (!script) {
      throw new AppError({
        code: 'STORYBOARD_DIRECT_SCRIPT_REQUIRED',
        message: '请先选择一段要改写的故事素材',
        status: 400,
      });
    }
    const preset = req.body?.directing_method_preset;
    if (!isDirectingMethodPreset(preset) || preset === 'none') {
      throw new AppError({ code: 'DIRECTING_METHOD_INVALID', message: '请先选择导演方法', status: 400 });
    }
    const strength = req.body?.directing_method_strength ?? 'medium';
    if (!isDirectingMethodStrength(strength)) {
      throw new AppError({ code: 'DIRECTING_METHOD_STRENGTH_INVALID', message: '导演方法力度无效，请重新选择', status: 400 });
    }
    const shotReconstruction = req.body?.directing_method_shot_reconstruction ?? true;
    if (typeof shotReconstruction !== 'boolean') {
      throw new AppError({
        code: 'DIRECTING_METHOD_SHOT_RECONSTRUCTION_INVALID',
        message: '分镜重构开关格式不正确',
        status: 400,
      });
    }
    const narrativeReconstruction = req.body?.directing_method_narrative_reconstruction ?? false;
    if (typeof narrativeReconstruction !== 'boolean') {
      throw new AppError({
        code: 'DIRECTING_METHOD_NARRATIVE_RECONSTRUCTION_INVALID',
        message: '叙事重构开关格式不正确',
        status: 400,
      });
    }
    const requestedShotCount = Number(req.body?.shot_count ?? 9);
    if (!Number.isInteger(requestedShotCount) || requestedShotCount < 3 || requestedShotCount > 12) {
      throw new AppError({ code: 'STORYBOARD_SHOT_COUNT_INVALID', message: '分镜数量上限必须在 3 到 12 之间', status: 400 });
    }
    const imageUrls = Array.isArray(req.body?.image_urls)
      ? req.body.image_urls
          .map((value: unknown) => (typeof value === 'string' ? value.trim() : ''))
          .filter(Boolean)
      : [];
    if (imageUrls.length > 12) {
      throw new AppError({ code: 'STORYBOARD_IMAGES_LIMIT_EXCEEDED', message: '最多参考 12 张物料', status: 400 });
    }
    const method = compileDirectingMethod(preset, strength, {
      shot_reconstruction: shotReconstruction,
      narrative_reconstruction: narrativeReconstruction,
    });
    if (!method) {
      throw new AppError({ code: 'DIRECTING_METHOD_INVALID', message: '请先选择导演方法', status: 400 });
    }
    const result = await directStoryboardWithMethod({
      script,
      title: typeof req.body?.title === 'string' ? req.body.title : undefined,
      logline: typeof req.body?.logline === 'string' ? req.body.logline : undefined,
      theme: typeof req.body?.theme === 'string' ? req.body.theme : undefined,
      imageUrls,
      shotCount: requestedShotCount,
      method,
    });
    res.json(result);
  } catch (error) {
    respondError(res, error, {
      code: 'STORYBOARD_DIRECT_FAILED',
      message: '导演改写分镜失败，请重试',
      status: 502,
      retryable: true,
    });
  }
});

// ---------------------------------------------------------------------------
// MV jobs
//
// One song, one canonical master decode, a chain of integer-second segments cut
// from it. Creating a job is deliberately a single deterministic step: probe the
// source, plan the timeline, cut sample-exact slices, and prove the slices
// rebuild the master. Nothing here generates anything or costs money.
// ---------------------------------------------------------------------------

const MV_MAX_SOURCE_BYTES = Math.max(MAX_UPLOAD_BYTES, Number(process.env.MV_MAX_SOURCE_BYTES || 200 * 1024 ** 2));

const MV_MIME_EXTENSIONS: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/webm': '.webm',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
};

const MV_ALLOWED_EXTENSIONS = new Set([
  '.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.wma',
  '.mp4', '.mov', '.mkv', '.webm',
]);

interface MvJobRow {
  id: number;
  title: string | null;
  status: string;
  source_filename: string | null;
  source_duration_seconds: number;
  production_timeline_seconds: number;
  discarded_tail_seconds: number;
  tail_discard_authorized: number;
  master_path: string;
  aspect_ratio: string | null;
  resolution: string | null;
  error_code: string | null;
  error_message: string | null;
  meta_json: string | null;
  created_at: string;
  updated_at: string | null;
}

interface MvSegmentRow {
  id: number;
  job_id: number;
  segment_id: string;
  position: number;
  start_seconds: number;
  end_seconds: number;
  duration_seconds: number;
  local_range: string | null;
  audio_path: string;
  predicted_frame_count: number;
  predicted_output_seconds: number;
  status: string;
  generation_id: number | null;
  plan_json: string | null;
  submitted_prompt: string | null;
  asr_check_json: string | null;
  attempt: number;
}

function mvExtensionFromMime(mime: string | null | undefined): string | null {
  const key = String(mime || '').split(';')[0].trim().toLowerCase();
  return MV_MIME_EXTENSIONS[key] || null;
}

function mvExtensionFromName(name: string): string | null {
  const ext = path.extname(name).toLowerCase();
  return MV_ALLOWED_EXTENSIONS.has(ext) ? ext : null;
}

async function materializeMvSource(input: {
  url: string;
  jobId: number;
}): Promise<{ file: string; filename: string; bytes: number }> {
  const paths = resolveMvAudioPaths(mediaDir, input.jobId);
  await fs.mkdir(paths.root, { recursive: true });
  const raw = String(input.url || '').trim();
  if (!raw) {
    throw new AppError({ code: 'MV_AUDIO_REQUIRED', message: '请先选择歌曲音频', status: 400 });
  }

  const dataMatch = raw.match(/^data:((?:audio|video)\/[-+.a-z0-9]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataMatch) {
    const ext = mvExtensionFromMime(dataMatch[1]);
    if (!ext) {
      throw new AppError({
        code: 'MV_AUDIO_FORMAT_UNSUPPORTED',
        message: '音频格式不支持，请用 MP3、WAV、M4A、FLAC、AAC、OGG 或带音轨的视频',
        status: 400,
      });
    }
    const buffer = Buffer.from(dataMatch[2].replace(/\s/g, ''), 'base64');
    if (!buffer.length) {
      throw new AppError({ code: 'MV_AUDIO_REQUIRED', message: '音频内容为空', status: 400 });
    }
    if (buffer.length > MV_MAX_SOURCE_BYTES) {
      throw new AppError({
        code: 'MV_AUDIO_TOO_LARGE',
        message: `音频不能超过 ${Math.round(MV_MAX_SOURCE_BYTES / 1024 ** 2)}MB`,
        status: 413,
      });
    }
    const file = path.join(paths.root, `source${ext}`);
    await fs.writeFile(file, buffer);
    return { file, filename: `source${ext}`, bytes: buffer.length };
  }

  if (isLocalMediaUrl(raw)) {
    const filename = localMediaFilename(raw);
    if (!filename) {
      throw new AppError({ code: 'MV_AUDIO_REQUIRED', message: '本地音频地址无效', status: 400 });
    }
    const ext = mvExtensionFromName(filename);
    if (!ext) {
      throw new AppError({
        code: 'MV_AUDIO_FORMAT_UNSUPPORTED',
        message: '音频格式不支持，请用 MP3、WAV、M4A、FLAC、AAC、OGG 或带音轨的视频',
        status: 400,
      });
    }
    const absolute = safeMediaPath(filename);
    const stat = await fs.stat(absolute).catch(() => null);
    if (!stat?.isFile()) {
      throw new AppError({ code: 'MV_AUDIO_REQUIRED', message: '找不到所选音频任务', status: 404 });
    }
    if (stat.size > MV_MAX_SOURCE_BYTES) {
      throw new AppError({
        code: 'MV_AUDIO_TOO_LARGE',
        message: `音频不能超过 ${Math.round(MV_MAX_SOURCE_BYTES / 1024 ** 2)}MB`,
        status: 413,
      });
    }
    // Snapshot the source so the job stays reproducible even if the gallery
    // entry it came from is later deleted.
    const file = path.join(paths.root, `source${ext}`);
    await fs.copyFile(absolute, file);
    return { file, filename: `source${ext}`, bytes: stat.size };
  }

  let remote: URL;
  try {
    remote = new URL(raw);
    if (remote.protocol !== 'https:' && remote.protocol !== 'http:') throw new Error('protocol');
  } catch {
    throw new AppError({ code: 'MV_AUDIO_REQUIRED', message: '音频必须是文件、本地地址或 HTTP(S) 地址', status: 400 });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await fetch(remote, { signal: controller.signal });
    if (!response.ok || !response.body) {
      throw new AppError({
        code: 'MV_AUDIO_DOWNLOAD_FAILED',
        message: `下载音频失败（${response.status}）`,
        status: 502,
        retryable: true,
      });
    }
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > MV_MAX_SOURCE_BYTES) {
      throw new AppError({
        code: 'MV_AUDIO_TOO_LARGE',
        message: `音频不能超过 ${Math.round(MV_MAX_SOURCE_BYTES / 1024 ** 2)}MB`,
        status: 413,
      });
    }
    const ext =
      mvExtensionFromMime(response.headers.get('content-type')) ||
      mvExtensionFromName(remote.pathname) ||
      '.mp3';
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MV_MAX_SOURCE_BYTES) {
      throw new AppError({
        code: 'MV_AUDIO_TOO_LARGE',
        message: `音频不能超过 ${Math.round(MV_MAX_SOURCE_BYTES / 1024 ** 2)}MB`,
        status: 413,
      });
    }
    const file = path.join(paths.root, `source${ext}`);
    await fs.writeFile(file, buffer);
    return { file, filename: `source${ext}`, bytes: buffer.length };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Everything the production layer writes about one job.
 *
 * The parsed lyrics are not stored: they are re-derived from `lyrics_raw` on
 * every read, so the parser stays the single source of truth and a change to it
 * immediately applies to every existing job.
 */
interface MvJobMeta {
  manual_boundaries?: number[];
  lyrics_raw?: string;
  concept?: MvConcept;
  character_ids?: string[];
  character_bindings?: (string | null)[];
  lead_singer_ids?: string[];
  scenes?: { id: string; name: string; description: string; imageUrl?: string }[];
  intro_offset_seconds?: number;
  outro_offset_seconds?: number;
  /** What the machine heard in the master, with word-level timings. */
  asr?: MvAsrStored;
  /** Re-generate a segment automatically when the acceptance check fails. */
  auto_verify?: boolean;
  /** 分段接帧方式：默认 last_frame（旧行为强制末帧），可选 none / contact_sheet。 */
  continuation_mode?: VideoContinuationMode;
  /** How many times a segment may be re-generated by the acceptance loop. */
  max_verify_attempts?: number;
  assembly?: {
    path: string;
    url: string;
    segment_count: number;
    duration_seconds: number;
    created_at: string;
  };
}

/** The transcribed master, kept so the timeline can be replayed without the model. */
interface MvAsrStored {
  duration: number;
  lines: MvAsrLine[];
  words: MvAsrWord[];
  model: string;
  /** Which key paid for this transcript: a fingerprint, never the key itself. */
  key_hint?: string;
  /** How much of the confirmed sheet the transcript carries (0..1). */
  sheet_coverage?: number;
  created_at: string;
  /** Results heard from the exact audio files played by each segment. */
  clips?: Record<string, { audio_path: string; lines: MvAsrLine[]; words: MvAsrWord[]; direct?: boolean; provider?: MvAsrProvider; minimax_error?: string;
    candidates?: { provider: MvAsrProvider; result: { duration: number; lines: MvAsrLine[]; words: MvAsrWord[] } }[];
    selection_scores?: ReturnType<typeof chooseSegmentAsr>['scores'];
    alignment?: MvForcedAlignment;
    confirmed_lyrics?: string[];
  }>;
}

/** The acceptance result of one generated clip. */
type MvAsrCheck = MvAsrCheckRecord;

/** The generation behind one segment: its state, so the UI can show progress. */
interface MvSegmentGenerationView {
  id: number;
  status: string;
  phase: string | null;
  error_message: string | null;
}

function readMvMeta(job: Pick<MvJobRow, 'meta_json'>): MvJobMeta {
  try {
    const parsed = job.meta_json ? (JSON.parse(job.meta_json) as unknown) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as MvJobMeta)
      : {};
  } catch {
    return {};
  }
}

async function patchMvMeta(id: number, patch: Partial<MvJobMeta>): Promise<MvJobMeta> {
  const row = await getAsync<MvJobRow>('SELECT meta_json FROM mv_jobs WHERE id = ?', [id]);
  if (!row) {
    throw new AppError({ code: 'MV_JOB_NOT_FOUND', message: 'MV 任务不存在', status: 404 });
  }
  const merged: MvJobMeta = { ...readMvMeta(row), ...patch };
  await runAsync('UPDATE mv_jobs SET meta_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?', [
    JSON.stringify(merged),
    id,
  ]);
  return merged;
}

/** Parse the stored lyric sheet and spread it over the production segments. */
function mvJobLyrics(meta: MvJobMeta, segments: MvSegmentRow[]) {
  const lyrics = parseLyrics(meta.lyrics_raw || '');
  const assignments = allocateLyricsToSegments(
    lyrics,
    segments.map((segment) => ({
      id: segment.segment_id,
      start_seconds: segment.start_seconds,
      end_seconds: segment.end_seconds,
    })),
    {
      intro_offset_seconds: meta.intro_offset_seconds || 0,
      outro_offset_seconds: meta.outro_offset_seconds || 0,
    },
  );
  const cues = mvJobCues(meta, segments, lyrics);
  if (meta.manual_boundaries) {
    for (const assignment of assignments) {
      assignment.lines = []; assignment.text = ''; assignment.translation = '';
      assignment.section_labels = []; assignment.section_id = null;
    }
  }
  if (cues) {
    // With a transcribed master the timeline wins: a segment sings the lines
    // that are really sung during it, not the lines a proportional split
    // guessed for it. The section label comes from the sheet position of those
    // lines, so "Chorus A" means the chorus that is actually playing.
    for (const assignment of assignments) {
      const cue = cues.get(assignment.segment_id);
      if (!cue) continue;
      const labels: string[] = [];
      let sectionId: string | null = null;
      for (const line of cue.lines) {
        const section = lyrics.sections.find(
          (entry) => line.sheet_index >= entry.lineStart && line.sheet_index <= entry.lineEnd,
        );
        if (!section) continue;
        if (!labels.includes(section.label)) labels.push(section.label);
        if (!sectionId) sectionId = section.id;
      }
      const lines = cue.lines
        .filter((line) => line.text)
        .map((line, position) => ({ index: position + 1, text: line.text, translation: '' }));
      assignment.lines = lines;
      assignment.text = lines.map((line) => line.text).join('\n');
      assignment.translation = '';
      assignment.section_labels = labels;
      assignment.section_id = sectionId;
    }
  }
  return { lyrics, assignments, cues };
}

/**
 * The second-by-second truth of this job, when the master has been transcribed.
 *
 * The lyric sheet is the authority for the words, the ASR is the authority for
 * the time. With both, every segment knows which lines it sings and when.
 */
function mvJobCues(
  meta: MvJobMeta,
  segments: MvSegmentRow[],
  lyrics = parseLyrics(meta.lyrics_raw || ''),
): Map<string, MvSegmentCues> | null {
  const asr = meta.asr;
  if (!asr) return null;
  const windows = segments.map((segment) => ({
    segment_id: segment.segment_id,
    start_seconds: segment.start_seconds,
    end_seconds: segment.end_seconds,
  }));
  const { timed } = alignLyricsToTimeline({
    lines: lyrics.lines,
    asrLines: asr.lines,
    asrWords: asr.words,
    segments: windows,
  });
  if (!meta.manual_boundaries) {
    // 人声窗口取自"歌词表对齐后"的实测时间；歌词表没对上时才退回 ASR 自己的整句，
    // 因为 ASR 的一句话常常把中间的空拍也盖进去（那会让视频模型在没人唱的时候张嘴）。
    const fromSheet = timed
      .filter(line => line.matched && line.end > line.start)
      .map(line => ({ text: line.text, start: line.start, end: line.end }));
    return buildSegmentCues({ asrLines: fromSheet.length ? fromSheet : asr.lines, timed, segments: windows });
  }
  const available = segments.filter(segment => asr.clips?.[segment.segment_id]?.audio_path === segment.audio_path);
  const clipLines = available.flatMap(segment => asr.clips![segment.segment_id].lines
    .filter(line => /[\p{L}\p{N}]/u.test(line.text))
    .map(line => ({ ...line, start: line.start + segment.start_seconds, end: line.end + segment.start_seconds })));
  const clipWords = available.flatMap(segment => asr.clips![segment.segment_id].words
    .map(word => ({ ...word, start: word.start + segment.start_seconds, end: word.end + segment.start_seconds })));
  const reconciled = reconcileCutLyrics({ lines: lyrics.lines, reference: timed, asrLines: clipLines, asrWords: clipWords, segments: windows });
  const cues = buildSegmentCues({ asrLines: reconciled.filter(line => line.end > line.start).map(line => ({ text: line.text, start: line.start, end: line.end })), timed: reconciled, segments: windows });
  for (const segment of segments) {
    if (!available.some(entry => entry.segment_id === segment.segment_id)) {
      cues.delete(segment.segment_id);
      continue;
    }
    const clip = asr.clips?.[segment.segment_id];
    if (clip?.direct) {
      const window = windows.find(window => window.segment_id === segment.segment_id)!;
      const alignedLines = clip.alignment?.lines.map((line, index) => {
        const start = window.start_seconds + line.start;
        const end = window.start_seconds + line.end;
        return { text: line.text, asr_text: '', sheet_index: timed.find(entry => entry.text === line.text && entry.end > window.start_seconds - 10 && entry.start < window.end_seconds + 10)?.sheet_index ?? index + 1,
          start, end, segment_id: segment.segment_id, confidence: 1, matched: true,
          words: [{ text: line.text, start, end, matched: true, estimated: !!clip.confirmed_lyrics?.includes(line.text) || !!clip.alignment?.unaligned_words?.some(word => word.line === line.text) }] };
      });
      const directCue = alignedLines
        ? buildSegmentCues({ segments: [window], asrLines: alignedLines, timed: alignedLines, includeSingleWords: true }).get(segment.segment_id)!
        : buildDirectSegmentCues({ segment: window, lines: clip.lines, words: clip.words, reference: timed });
      if (alignedLines) directCue.asr_warning = clip.alignment?.unaligned_words?.length
        ? `已按原歌词强制对齐；${clip.alignment.unaligned_words.length} 个词未获得独立时间，句子边界取其余有效词，需试听核验。`
        : '已按原歌词强制对齐；时间仍需试听核验。';
      if (clip.confirmed_lyrics) directCue.asr_warning = '已按人工确认的原歌词补全并对齐；含噪声或漏识别句，时间仅作粗略参考，请试听核对。';
      directCue.asr_text = clip.lines.map(line => line.text).join(' ');
      directCue.asr_provider = clip.alignment?.model || clip.provider;
      directCue.asr_warning = [directCue.asr_warning, clip.minimax_error
        ? `MiniMax 识别失败，已保留本地 ASR 结果：${clip.minimax_error}`
        : ''].filter(Boolean).join('；') || undefined;
      cues.set(segment.segment_id, directCue);
    }
  }
  return cues;
}

function serializeMvSegment(
  row: MvSegmentRow,
  assignment?: MvSegmentLyricAssignment,
  video?: { url: string | null; status: string | null; generation: MvSegmentGenerationView | null },
  cues?: MvSegmentCues | null,
) {
  let beat: MvSegmentBeat | null = null;
  try {
    beat = row.plan_json ? (JSON.parse(row.plan_json) as MvSegmentBeat) : null;
  } catch {
    beat = null;
  }
  let asrCheck: MvAsrCheck | null = null;
  try {
    asrCheck = row.asr_check_json ? (JSON.parse(row.asr_check_json) as MvAsrCheck) : null;
  } catch {
    asrCheck = null;
  }
  return {
    segment_id: row.segment_id,
    position: row.position,
    start_seconds: row.start_seconds,
    end_seconds: row.end_seconds,
    duration_seconds: row.duration_seconds,
    local_range: row.local_range,
    audio_path: row.audio_path,
    audio_url: row.audio_path ? publicMediaUrl(row.audio_path) : null,
    // The requested integer stays the edit authority; this is what the model
    // actually returns before trimming.
    predicted_frame_count: row.predicted_frame_count,
    predicted_output_seconds: Number(row.predicted_output_seconds.toFixed(4)),
    status: row.status,
    generation_id: row.generation_id,
    attempt: row.attempt || (row.generation_id ? 1 : 0),
    video_url: video?.url || null,
    video_status: video?.status || null,
    generation: video?.generation || null,
    beat,
    submitted_prompt: row.submitted_prompt,
    asr_check: asrCheck,
    cues: cues
      ? {
          first_vocal_seconds: cues.first_vocal_seconds,
          vocal_windows: cues.vocal_windows,
          silence_windows: cues.silence_windows,
          expected_text: cues.expected_text,
          asr_text: cues.asr_text,
          asr_provider: cues.asr_provider || null,
          asr_warning: cues.asr_warning || null,
          lines: cues.lines.map((line) => ({
            text: line.text,
            asr_text: line.asr_text,
            start: Number(line.start.toFixed(3)),
            end: Number(line.end.toFixed(3)),
            straddles: line.straddles,
            original_text: line.original_text,
            continues_from_previous: line.continues_from_previous,
            continues_to_next: line.continues_to_next,
            words: line.words,
          })),
        }
      : null,
    lyrics: assignment
      ? {
          text: assignment.text,
          translation: assignment.translation,
          section_labels: assignment.section_labels,
          section_id: assignment.section_id,
          line_count: assignment.lines.length,
        }
      : null,
  };
}

async function loadMvJob(id: number) {
  const job = await getAsync<MvJobRow>('SELECT * FROM mv_jobs WHERE id = ?', [id]);
  if (!job) return null;
  const segments = await allAsync<MvSegmentRow>(
    'SELECT * FROM mv_segments WHERE job_id = ? ORDER BY position ASC',
    [id],
  );
  let meta: Record<string, unknown> | null = null;
  try {
    meta = job.meta_json ? JSON.parse(job.meta_json) : null;
  } catch {
    meta = null;
  }
  const jobMeta = readMvMeta(job);
  const { lyrics, assignments, cues } = mvJobLyrics(jobMeta, segments);
  const assignmentById = new Map(assignments.map((entry) => [entry.segment_id, entry]));
  // The generated clip of each segment: the newest video asset of its job.
  const generationIds = [...new Set(segments.map((segment) => segment.generation_id).filter((value): value is number => Boolean(value)))];
  const videoAssets = generationIds.length
    ? await allAsync<{ generation_id: number; local_path: string | null; result_url: string | null; status: string | null }>(
      `SELECT generation_id, local_path, result_url, status FROM media_assets
        WHERE kind = 'video' AND generation_id IN (${generationIds.map(() => '?').join(',')})
        ORDER BY id ASC`,
      generationIds,
    )
    : [];
  const generationRows = generationIds.length
    ? await allAsync<{ id: number; status: string; phase: string | null; error_message: string | null }>(
      `SELECT id, status, phase, error_message FROM generations WHERE id IN (${generationIds.map(() => '?').join(',')})`,
      generationIds,
    )
    : [];
  const generationById = new Map(generationRows.map((row) => [row.id, row]));
  const videoByGeneration = new Map<number, { url: string | null; status: string | null; generation: MvSegmentGenerationView | null }>();
  for (const asset of videoAssets) {
    const generation = generationById.get(asset.generation_id);
    videoByGeneration.set(asset.generation_id, {
      url: asset.local_path ? publicMediaUrl(asset.local_path) : asset.result_url,
      status: asset.status,
      generation: generation
        ? {
            id: generation.id,
            status: generation.status,
            phase: generation.phase,
            error_message: generation.error_message,
          }
        : null,
    });
  }
  return {
    id: job.id,
    title: job.title,
    status: job.status,
    source: {
      filename: job.source_filename,
      duration_seconds: job.source_duration_seconds,
      ...(meta?.source_probe as Record<string, unknown> | undefined || {}),
    },
    master: {
      path: job.master_path,
      url: job.master_path ? publicMediaUrl(job.master_path) : null,
      sample_rate: MV_MASTER_SAMPLE_RATE,
      channels: MV_MASTER_CHANNELS,
    },
    timeline: {
      production_timeline_seconds: job.production_timeline_seconds,
      discarded_tail_seconds: job.discarded_tail_seconds,
      tail_discard_authorized: Boolean(job.tail_discard_authorized),
      segment_count: segments.length,
    },
    manual_boundaries: jobMeta.manual_boundaries || null,
    reassembly: (meta?.reassembly as Record<string, unknown> | undefined) || null,
    aspect_ratio: job.aspect_ratio,
    resolution: job.resolution,
    concept: jobMeta.concept || null,
    character_ids: jobMeta.character_ids || [],
    character_bindings: (jobMeta.concept?.characters || []).map((_, index) => jobMeta.character_bindings?.[index] || null),
    lead_singer_ids: jobMeta.lead_singer_ids || [],
    scenes: jobMeta.scenes || [],
    intro_offset_seconds: jobMeta.intro_offset_seconds || 0,
    outro_offset_seconds: jobMeta.outro_offset_seconds || 0,
    continuation_mode: jobMeta.continuation_mode || 'last_frame',
    assembly: jobMeta.assembly || null,
    auto_verify: jobMeta.auto_verify !== false,
    max_verify_attempts: jobMeta.max_verify_attempts ?? MV_VERIFY_MAX_ATTEMPTS,
    asr: jobMeta.asr
      ? {
          duration: jobMeta.asr.duration,
          model: jobMeta.asr.model,
          created_at: jobMeta.asr.created_at,
          line_count: jobMeta.asr.lines.length,
          lines: jobMeta.asr.lines,
        }
      : null,
    lyrics: {
      raw: jobMeta.lyrics_raw || '',
      primary: lyrics.primary,
      line_count: lyrics.lines.length,
      warnings: lyrics.warnings,
      lines: lyrics.lines,
      groups: lyrics.groups,
      sections: lyrics.sections,
    },
    error_code: job.error_code,
    error_message: job.error_message,
    created_at: job.created_at,
    updated_at: job.updated_at,
    segments: segments.map((segment) =>
      serializeMvSegment(
        segment,
        assignmentById.get(segment.segment_id),
        segment.generation_id ? videoByGeneration.get(segment.generation_id) : undefined,
        cues?.get(segment.segment_id) || null,
      ),
    ),
  };
}

app.post('/api/mv/jobs', async (req: Request, res: Response) => {
  let jobId: number | null = null;
  try {
    const audioUrl = typeof req.body?.audio_url === 'string' ? req.body.audio_url.trim() : '';
    if (!audioUrl) {
      throw new AppError({ code: 'MV_AUDIO_REQUIRED', message: '请先选择歌曲音频', status: 400 });
    }
    // Dropping the sub-second tail of a song is the normal delivery choice, so
    // it is on by default 工but it is recorded and reported rather than silent.
    const authorizeTailDiscard = req.body?.authorize_tail_discard !== false;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 200) : '';
    const aspectRatio = typeof req.body?.aspect_ratio === 'string' ? req.body.aspect_ratio.trim() : '';
    const resolution = typeof req.body?.resolution === 'string' ? req.body.resolution.trim() : '';
    const lyricsRaw = typeof req.body?.lyrics === 'string' ? req.body.lyrics.slice(0, 200_000) : '';
    const characterIds = Array.isArray(req.body?.character_ids)
      ? req.body.character_ids.filter((value: unknown): value is string => typeof value === 'string' && value.trim().length > 0).slice(0, 8)
      : [];
    if (req.body?.lead_singer_ids !== undefined && (!Array.isArray(req.body.lead_singer_ids) || req.body.lead_singer_ids.length > 8 || req.body.lead_singer_ids.some((value: unknown) => typeof value !== 'string' || !value.trim()))) {
      throw new AppError({ code: 'MV_CAST_INVALID', message: '主唱须为最多 8 位人物', status: 400 });
    }
    const leadSingerIds = [...new Set<string>(req.body?.lead_singer_ids || [])];
    await characterProfileService.snapshots([...new Set([...leadSingerIds, ...characterIds])]);
    const introOffsetSeconds = Number.isFinite(Number(req.body?.intro_offset_seconds))
      ? Math.max(0, Math.min(600, Number(req.body.intro_offset_seconds)))
      : 0;

    const created = await runAsync(
      `INSERT INTO mv_jobs (title, status, aspect_ratio, resolution, tail_discard_authorized)
       VALUES (?, 'segmenting', ?, ?, ?)`,
      [title || null, aspectRatio || null, resolution || null, authorizeTailDiscard ? 1 : 0],
    );
    jobId = created.lastID;

    const source = await materializeMvSource({ url: audioUrl, jobId });
    const probe = await probeAudio(source.file);

    const plan = planProductionTimeline(probe.durationSeconds, { authorizeTailDiscard });
    if (!plan.ok) {
      const failure = plan.failure;
      const detail =
        failure.reason === 'tail-discard-not-authorized'
          ? `音频有效时长不足 ${failure.usableSeconds} 秒，末尾还有 ${failure.tailSeconds.toFixed(3)} 秒不足整秒；请确认是否舍弃`
          : failure.reason === 'source-too-short'
            ? `音频时长 ${probe.durationSeconds.toFixed(2)} 秒，短于单段最小时长`
            : `音频有效时长 ${failure.usableSeconds} 秒，无法切成 10–15 秒的整数段，请先剪辑音频`;
      await runAsync(
        `UPDATE mv_jobs SET status='failed', error_code=?, error_message=?, source_filename=?,
           source_duration_seconds=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
        [
          failure.reason === 'tail-discard-not-authorized'
            ? 'MV_TAIL_DISCARD_UNAUTHORIZED'
            : failure.reason === 'source-too-short'
              ? 'MV_SOURCE_TOO_SHORT'
              : 'MV_TIMELINE_UNPARTITIONABLE',
          detail,
          source.filename,
          probe.durationSeconds,
          jobId,
        ],
      );
      throw new AppError({
        code:
          failure.reason === 'tail-discard-not-authorized'
            ? 'MV_TAIL_DISCARD_UNAUTHORIZED'
            : failure.reason === 'source-too-short'
              ? 'MV_SOURCE_TOO_SHORT'
              : 'MV_TIMELINE_UNPARTITIONABLE',
        message: detail,
        status: 400,
      });
    }

    const paths = resolveMvAudioPaths(mediaDir, jobId);
    const master = await decodeMasterToPcmWav(source.file, paths.masterFile);
    const materialized = await materializeSegments({
      masterFile: paths.masterFile,
      segments: plan.timeline.segments,
      segmentsDir: paths.segmentsDir,
    });
    const report = await verifySegmentsReassembleMaster({
      masterFile: paths.masterFile,
      segments: materialized,
    });
    if (!report.matches) {
      const detail = `切片无法还原母带（首个不一致位置 ${report.firstMismatchSeconds?.toFixed(3) ?? '未知'} 秒）`;
      await runAsync(
        `UPDATE mv_jobs SET status='failed', error_code='MV_REASSEMBLY_MISMATCH', error_message=?,
           updated_at=CURRENT_TIMESTAMP WHERE id=?`,
        [detail, jobId],
      );
      throw new AppError({ code: 'MV_REASSEMBLY_MISMATCH', message: detail, status: 500 });
    }

    const meta = {
      source_probe: {
        sample_rate: probe.sampleRate,
        channels: probe.channels,
        codec: probe.codecName,
        container: probe.container,
        bytes: source.bytes,
      },
      reassembly: {
        matches: report.matches,
        compared_samples: report.comparedSamples,
        coverage_seconds: report.coverageSeconds,
      },
      master_duration_seconds: master.durationSeconds,
      lyrics_raw: lyricsRaw,
      character_ids: characterIds,
      lead_singer_ids: leadSingerIds,
      intro_offset_seconds: introOffsetSeconds,
    };

    await runAsync(
      `UPDATE mv_jobs SET status='segmented', source_filename=?, source_duration_seconds=?,
         production_timeline_seconds=?, discarded_tail_seconds=?, master_path=?, meta_json=?,
         error_code=NULL, error_message=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
      [
        source.filename,
        probe.durationSeconds,
        plan.timeline.productionTimelineSeconds,
        plan.timeline.discardedTailSeconds,
        paths.masterRelative,
        JSON.stringify(meta),
        jobId,
      ],
    );

    for (const entry of materialized) {
      await runAsync(
        `INSERT INTO mv_segments (job_id, segment_id, position, start_seconds, end_seconds,
           duration_seconds, local_range, audio_path, predicted_frame_count, predicted_output_seconds, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [
          jobId,
          entry.segment.id,
          entry.segment.index,
          entry.segment.startSeconds,
          entry.segment.endSeconds,
          entry.segment.durationSeconds,
          entry.segment.localRange,
          paths.segmentRelative(entry.segment.id),
          predictH3FrameCount(entry.segment.durationSeconds),
          Number(predictH3OutputSeconds(entry.segment.durationSeconds).toFixed(4)),
        ],
      );
    }

    const payload = await loadMvJob(jobId);
    res.status(201).json(payload);
  } catch (error) {
    respondError(res, error, {
      code: 'MV_JOB_CREATE_FAILED',
      message: '创建 MV 任务失败，请重试',
      status: 500,
    });
  }
});

app.get('/api/mv/jobs', async (_req: Request, res: Response) => {
  try {
    const rows = await allAsync<MvJobRow & { segment_count: number }>(
      `SELECT j.*, (SELECT COUNT(*) FROM mv_segments s WHERE s.job_id = j.id) AS segment_count
         FROM mv_jobs j ORDER BY j.created_at DESC, j.id DESC LIMIT 100`,
    );
    res.json({
      jobs: rows.map((row) => ({
        id: row.id,
        title: row.title,
        status: row.status,
        source_filename: row.source_filename,
        source_duration_seconds: row.source_duration_seconds,
        production_timeline_seconds: row.production_timeline_seconds,
        discarded_tail_seconds: row.discarded_tail_seconds,
        segment_count: row.segment_count,
        master_url: row.master_path ? publicMediaUrl(row.master_path) : null,
        error_code: row.error_code,
        error_message: row.error_message,
        created_at: row.created_at,
      })),
    });
  } catch (error) {
    respondError(res, error, {
      code: 'MV_JOB_LIST_FAILED',
      message: '读取 MV 任务失败',
      status: 500,
    });
  }
});

app.get('/api/mv/jobs/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError({ code: 'MV_JOB_NOT_FOUND', message: 'MV 任务不存在', status: 404 });
    }
    const job = await loadMvJob(id);
    if (!job) {
      throw new AppError({ code: 'MV_JOB_NOT_FOUND', message: 'MV 任务不存在', status: 404 });
    }
    res.json(job);
  } catch (error) {
    respondError(res, error, {
      code: 'MV_JOB_READ_FAILED',
      message: '读取 MV 任务失败',
      status: 500,
    });
  }
});

app.delete('/api/mv/jobs/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError({ code: 'MV_JOB_NOT_FOUND', message: 'MV 任务不存在', status: 404 });
    }
    const job = await getAsync<MvJobRow>('SELECT id FROM mv_jobs WHERE id = ?', [id]);
    if (!job) {
      throw new AppError({ code: 'MV_JOB_NOT_FOUND', message: 'MV 任务不存在', status: 404 });
    }
    await runAsync('DELETE FROM mv_segments WHERE job_id = ?', [id]);
    await runAsync('DELETE FROM mv_jobs WHERE id = ?', [id]);
    // Derived audio only: masters and slices live under media/mv/<id>.
    await fs.rm(resolveMvAudioPaths(mediaDir, id).root, { recursive: true, force: true });
    res.json({ deleted: true, id });
  } catch (error) {
    respondError(res, error, {
      code: 'MV_JOB_DELETE_FAILED',
      message: '删除 MV 任务失败',
      status: 500,
    });
  }
});

// ---------------------------------------------------------------------------
// MV production layer
//
// The audio side above stops at "the song is cut into integer segments". This
// layer is the video side of the same job: the lyric sheet becomes a song
// structure, the structure becomes one beat per segment, and every segment
// becomes one submitted video generation whose reference audio is that
// segment's slice of the song.
// ---------------------------------------------------------------------------

const MV_LYRIC_LANGUAGE: Record<'latin' | 'cjk', string> = { latin: 'English', cjk: 'Chinese' };
/** How many times one segment may be generated before the loop gives up on it. */


function mvJobOr404(id: number) {
  return getAsync<MvJobRow>('SELECT * FROM mv_jobs WHERE id = ?', [id]).then((job) => {
    if (!job) {
      throw new AppError({ code: 'MV_JOB_NOT_FOUND', message: 'MV 任务不存在', status: 404 });
    }
    return job;
  });
}

function mvSegmentsOf(jobId: number) {
  return allAsync<MvSegmentRow>(
    'SELECT * FROM mv_segments WHERE job_id = ? ORDER BY position ASC',
    [jobId],
  );
}

/**
 * The MV pipeline tick.
 *
 * The browser is not part of the pipeline: a job keeps moving while nobody
 * looks at it. Every tick advances the pending generations of every MV job,
 * verifies the clips that finished, and re-generates the rejected ones.
 */
let mvTickRunning = false;

function readAsrCheck(segment: MvSegmentRow): MvAsrCheck | null {
  try {
    return segment.asr_check_json ? (JSON.parse(segment.asr_check_json) as MvAsrCheck) : null;
  } catch {
    return null;
  }
}

async function tickMvPipeline() {
  if (mvTickRunning) return;
  mvTickRunning = true;
  try {
    const jobs = await allAsync<MvJobRow>('SELECT * FROM mv_jobs ORDER BY id ASC');
    for (const job of jobs) {
      const meta = readMvMeta(job);
      const segments = await mvSegmentsOf(job.id);
      const autoVerify = meta.auto_verify !== false;
      for (const segment of segments) {
        if (!segment.generation_id) continue;
        const generation = await getAsync<{ status: string; error_code: string | null }>(
          'SELECT status, error_code FROM generations WHERE id = ?',
          [segment.generation_id],
        );
        if (!generation) continue;
        if (generation.status === 'processing') {
          // One poll per tick: the upstream needs minutes, the browser is not
          // required to be open for the job to finish.
          try {
            await syncVideoJob(segment.generation_id, { waitUntilDone: false });
          } catch (error) {
            // One segment must never take the whole pipeline down: the other
            // segments and the other jobs keep waiting for this tick.
            console.error(`[mv] segment poll failed for ${job.id}/${segment.segment_id}:`, error);
          }
          continue;
        }
        const check = readAsrCheck(segment);
        if (generation.status === 'failed') {
          // The prompt optimisation was interrupted by a restart: the upstream
          // never saw this take, so sending it again costs nothing. The take
          // does not count against the retry budget.
          const interrupted = generation.error_code === 'VIDEO_OPTIMIZE_INTERRUPTED';
          if (interrupted && autoVerify && !(check as { interrupted_retry?: boolean })?.interrupted_retry) {
            await runAsync('UPDATE mv_segments SET asr_check_json = ? WHERE job_id = ? AND segment_id = ?', [
              JSON.stringify({ ...(check || {}), interrupted_retry: true }),
              job.id,
              segment.segment_id,
            ]);
            try {
              await submitMvSegmentVideo(job, meta, segments, segment, `mv-verify:${job.id}`, {
                attempt: segment.attempt || 1,
                keySuffix: `-r${segment.generation_id}`,
              });
            } catch (error) {
              console.error(`[mv] interrupted resubmit failed for ${job.id}/${segment.segment_id}:`, error);
            }
          }
          continue;
        }
        if (generation.status !== 'completed') continue;
        if (!meta.asr?.lines?.length) continue;
        if (check && check.generation_id === segment.generation_id) {
          // Already judged this exact take. A rejected one gets another shot
          // while the budget lasts.
          if (check.verdict === 'fail' && autoVerify && !(check as { regeneration_requested?: boolean }).regeneration_requested) {
            try {
              await regenerateMvSegment(job, meta, segments, segment);
            } catch (error) {
              console.error(`[mv] regeneration failed for ${job.id}/${segment.segment_id}:`, error);
            }
          }
          continue;
        }
        try {
          await verifyMvSegment(job, meta, segments, segment, { regenerate: autoVerify });
        } catch (error) {
          console.error(`[mv] verification failed for ${job.id}/${segment.segment_id}:`, error);
        }
      }
    }
  } catch (error) {
    console.error('[mv] pipeline tick failed:', error);
  } finally {
    mvTickRunning = false;
  }
}

app.patch('/api/mv/jobs/:id/continuation-mode', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    await mvJobOr404(id);
    if (mvTimelineBusy.has(id)) throw new AppError({ code: 'MV_TIMELINE_BUSY', message: '正在提交视频或更新时间轴，请完成后再改接帧方式', status: 409 });
    const mode = parseContinuationModeOrThrow(req.body?.continuation_mode, 'last_frame');
    await patchMvMeta(id, { continuation_mode: mode });
    res.json(await loadMvJob(id));
  } catch (error) {
    respondError(res, error, { code: 'MV_CONTINUATION_MODE_FAILED', message: '保存接帧方式失败', status: 500 });
  }
});

app.post('/api/mv/jobs/:id/lyrics', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    await mvJobOr404(id);
    const patch: Partial<MvJobMeta> = {};
    if (typeof req.body?.auto_verify === 'boolean') patch.auto_verify = req.body.auto_verify;
    if (typeof req.body?.lyrics === 'string') patch.lyrics_raw = req.body.lyrics.slice(0, 200_000);
    if (req.body?.character_ids !== undefined) {
      patch.character_ids = Array.isArray(req.body.character_ids)
        ? req.body.character_ids
            .filter((value: unknown): value is string => typeof value === 'string' && value.trim().length > 0)
            .slice(0, 8)
        : [];
    }
    if (req.body?.lead_singer_ids !== undefined) {
      if (!Array.isArray(req.body.lead_singer_ids) || req.body.lead_singer_ids.some((value: unknown) => typeof value !== 'string' || !value.trim()) || req.body.lead_singer_ids.length > 8) {
        throw new AppError({ code: 'MV_CAST_INVALID', message: '主唱须为最多 8 位人物', status: 400 });
      }
      patch.lead_singer_ids = [...new Set<string>(req.body.lead_singer_ids)];
    }
    const currentCast = readMvMeta(await mvJobOr404(id));
    if (req.body?.character_bindings !== undefined) {
      const bindings: unknown = req.body.character_bindings;
      const count = currentCast.concept?.characters.length || 0;
      if (!Array.isArray(bindings) || bindings.length !== count || bindings.some(value => typeof value !== 'string' || !value.trim())) {
        throw new AppError({ code: 'MV_CAST_INVALID', message: `须按概念中的 ${count} 个角色逐一绑定，每个角色只选一人`, status: 400 });
      }
      const ids = bindings.filter((value): value is string => typeof value === 'string');
      if (new Set(ids).size !== ids.length) throw new AppError({ code: 'MV_CAST_INVALID', message: '不同角色须绑定不同人物原型', status: 400 });
      patch.character_bindings = bindings;
      patch.character_ids = ids;
    } else if (req.body?.character_ids !== undefined && currentCast.concept) {
      throw new AppError({ code: 'MV_CAST_INVALID', message: '请按概念角色修改选角绑定', status: 400 });
    }
    if (req.body?.scene_ids !== undefined) {
      if (!Array.isArray(req.body.scene_ids) || req.body.scene_ids.length > 8 || req.body.scene_ids.some((value: unknown) => typeof value !== 'string' || !value.trim())) {
        throw new AppError({ code: 'MV_SCENES_INVALID', message: '场景须为最多 8 个场景库条目', status: 400 });
      }
      const previous = readMvMeta(await mvJobOr404(id)).scenes || [];
      patch.scenes = await Promise.all([...new Set<string>(req.body.scene_ids)].map(sceneId =>
        previous.find(scene => scene.id === sceneId) || sceneProfileService.snapshot(sceneId)));
    }
    if (req.body?.intro_offset_seconds !== undefined) {
      const value = Number(req.body.intro_offset_seconds);
      patch.intro_offset_seconds = Number.isFinite(value) ? Math.max(0, Math.min(600, value)) : 0;
    }
    if (req.body?.outro_offset_seconds !== undefined) {
      const value = Number(req.body.outro_offset_seconds);
      patch.outro_offset_seconds = Number.isFinite(value) ? Math.max(0, Math.min(600, value)) : 0;
    }
    if (patch.character_ids || patch.lead_singer_ids) {
      const current = readMvMeta(await mvJobOr404(id));
      await characterProfileService.snapshots([...new Set([...(patch.character_ids ?? current.character_ids ?? []), ...(patch.lead_singer_ids ?? current.lead_singer_ids ?? [])])]);
    }
    await patchMvMeta(id, patch);
    res.json(await loadMvJob(id));
  } catch (error) {
    respondError(res, error, {
      code: 'MV_LYRICS_UPDATE_FAILED',
      message: '更新歌词失败',
      status: 500,
    });
  }
});

async function mvProductionContext(meta: MvJobMeta, requireBindings = false): Promise<string> {
  const roles = meta.concept?.characters || [];
  if (requireBindings && roles.some((_, index) => !meta.character_bindings?.[index])) {
    throw new AppError({ code: 'MV_CAST_REQUIRED', message: '请先为每个概念角色各选一位人物原型并保存设定', status: 400 });
  }
  const singers = new Set(meta.lead_singer_ids || []);
  const cast = await characterProfileService.snapshots([...new Set([...(meta.lead_singer_ids || []), ...(meta.character_ids || [])])]);
  return [
    roles.length && meta.character_bindings?.some(Boolean) ? `固定角色绑定（严格一一对应，不新增角色、不互换身份）：\n${roles.map((role, index) => {
      const person = cast.find(person => person.id === meta.character_bindings?.[index]);
      return person ? `概念角色「${role.name}」由人物原型「${person.name}」饰演；外观使用该原型，${singers.has(person.id) ? '同时为主唱；主演与主唱是同一人，共用一个 Subject，演唱与口型只跟随本段母带切片' : '只表演画面动作，不演唱、不对歌词口型；即使是主演也不承担主唱口型'}。` : '';
    }).filter(Boolean).join('\n')}` : '',
    cast.length ? `选角：\n${cast.map(person => `${singers.has(person.id) ? '主唱' : '出镜人物'}「${person.name}」`).join('\n')}` : '',
    singers.size ? '仅已选主唱表演演唱和对口型；主唱与主演不同时，主演只表演剧情动作，不演唱、不对歌词口型。主唱未出镜时歌曲作为画外演唱，不把口型转移给主演或其他人物。主唱兼任主演时共用一个 Subject。多人主唱可按分镜轮流或共同出镜，严格跟随母带已有声部，不新增人声或歌词。' : '',
    meta.scenes?.length ? `固定场景：\n${meta.scenes.map(scene => `「${scene.name}」：${scene.description}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

app.put('/api/mv/jobs/:id/concept', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const meta = readMvMeta(await mvJobOr404(id));
    if (!meta.concept) throw new AppError({ code: 'MV_CONCEPT_REQUIRED', message: '先生成 MV 概念，再编辑', status: 400 });
    let concept: MvConcept;
    try {
      concept = parseMvConcept({
        ...meta.concept,
        title: req.body?.title,
        logline: req.body?.logline,
        visual_world: req.body?.visual_world,
        style_lead: req.body?.style_lead,
      });
    } catch (error) {
      throw new AppError({ code: 'MV_CONCEPT_INVALID', message: (error as Error).message, status: 400 });
    }
    await patchMvMeta(id, { concept });
    res.json(await loadMvJob(id));
  } catch (error) {
    respondError(res, error, { code: 'MV_CONCEPT_UPDATE_FAILED', message: '保存 MV 概念失败', status: 500 });
  }
});

app.post('/api/mv/jobs/:id/concept', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const job = await mvJobOr404(id);
    const meta = readMvMeta(job);
    const segments = await mvSegmentsOf(id);
    const { lyrics } = mvJobLyrics(meta, segments);
    if (!lyrics.lines.length) {
      throw new AppError({ code: 'MV_LYRICS_REQUIRED', message: '先填入歌词，再生成 MV 概念', status: 400 });
    }
    const sheet = lyrics.sections
      .map((section) => {
        const lines = lyrics.lines.filter(
          (line) => line.index >= section.lineStart && line.index <= section.lineEnd,
        );
        return `[${section.label}]\n${lines.map((line) => line.text).join('\n')}`;
      })
      .join('\n\n');
    const result = await requestChatOptimizedPrompt({
      system: MV_CONCEPT_SYSTEM,
      user: [
        `歌曲标题：${job.title || '未命名'}`,
        await mvProductionContext(meta),
        `段落结构（由歌词重复自动识别，供参考）：\n${sheet}`,
        '请给出这支 MV 的视觉世界。',
      ].join('\n'),
      maxTokens: CHAT_MAX_TOKENS,
      temperature: 0.4,
      label: 'MV 概念',
    });
    let concept: MvConcept;
    try {
      concept = parseMvConcept(parseStoryboardJson(result.prompt));
    } catch (error) {
      throw new AppError({
        code: 'MV_CONCEPT_INVALID',
        message: (error as Error).message,
        status: 502,
        retryable: true,
      });
    }
    await patchMvMeta(id, { concept, character_bindings: [], character_ids: [] });
    res.json(await loadMvJob(id));
  } catch (error) {
    respondError(res, error, {
      code: 'MV_CONCEPT_FAILED',
      message: '生成 MV 概念失败，请重试',
      status: 500,
    });
  }
});

/** One segment's beat, written from the concept, its lyrics and the previous beat. */
async function buildMvSegmentBeat(
  job: MvJobRow,
  meta: MvJobMeta,
  segments: MvSegmentRow[],
  segment: MvSegmentRow,
): Promise<MvSegmentBeat> {
  const concept = meta.concept;
  if (!concept) {
    throw new AppError({ code: 'MV_CONCEPT_REQUIRED', message: '先定下 MV 概念，再写分镜', status: 400 });
  }
  const { assignments, cues } = mvJobLyrics(meta, segments);
  const assignment = assignments.find((entry) => entry.segment_id === segment.segment_id);
  const previous = segments.filter((entry) => entry.position < segment.position).pop();
  const planContinuationMode = parseVideoContinuationMode(meta.continuation_mode, 'last_frame');
  let previousBeat: MvSegmentBeat | null = null;
  try {
    previousBeat = previous?.plan_json ? (JSON.parse(previous.plan_json) as MvSegmentBeat) : null;
  } catch {
    previousBeat = null;
  }
  const result = await requestChatOptimizedPrompt({
    system: MV_SEGMENT_SYSTEM,
    user: [
      `MV 标题：${concept.title}`,
      `一句话概述：${concept.logline}`,
      `视觉世界：${concept.visual_world}`,
      `影像质感：${concept.style_lead}`,
      await mvProductionContext(meta, true),
      concept.characters.length
        ? `人物代号：${concept.characters.map((entry) => entry.name).join('；')}`
        : '',
      `本段：${segment.segment_id}，全片第 ${segment.position + 1} 段，共 ${segments.length} 段，${segment.start_seconds}–${segment.end_seconds} 秒，共 ${segment.duration_seconds} 秒，属于段落 ${assignment?.section_labels.join('、') || '无'}。`,
      assignment?.text
        ? `本段歌词（逐字保留，不得改写）：\n${assignment.text}`
        : '本段没有歌词，画面独立成立。',
      previous && planContinuationMode !== 'none'
        ? planContinuationMode === 'contact_sheet'
          ? `接帧方式：本段将附带上一 ${previous.segment_id} 保留区间末秒的 12 帧分镜图作为补充图片（按 H3 规范不作为首帧喂入，仅供人眼核对运动方向与相位，不定义 Subject），运动接续以文字描述为准，不得依次重演 12 格。${cues?.get(previous.segment_id)?.lines.some((line) => line.continues_to_next) ? '上一段标注“下段续唱”，本段必须保持同一演唱者、连续镜头和口型，不得切镜、重新起唱或重复唱词。' : ''}`
          : `硬性承接：本段生成时将强制使用上一段 ${previous.segment_id} 的成片实际末帧作为 <Picture 1>，分镜必须从该末帧的姿态、位置、机位与动作相位继续，不得另起开场。${cues?.get(previous.segment_id)?.lines.some((line) => line.continues_to_next) ? '上一段标注“下段续唱”，本段必须保持同一演唱者、连续镜头和口型，不得切镜、重新起唱或重复唱词。' : ''}`
        : '',
      previousBeat
        ? `上一段 ${previous?.segment_id} 的结尾：${previousBeat.visual} / ${previousBeat.action}。这一段必须从这个状态接上，人物状态、服装、时间与光线保持连续。`
        : `上一段（${previous?.segment_id || '无'}）还没有分镜。请按本段在时间轴上的位置自行确立开头状态，并让后面的段落能接上。`,
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: CHAT_MAX_TOKENS,
    temperature: 0.4,
    label: 'MV 分镜',
  });
  try {
    return parseMvSegmentBeat(
      parseStoryboardJson(result.prompt),
      segment.segment_id,
      assignment?.lines[0]?.text || '',
    );
  } catch (error) {
    throw new AppError({
      code: 'MV_SEGMENT_PLAN_INVALID',
      message: (error as Error).message,
      status: 502,
      retryable: true,
    });
  }
}

const mvTimelineBusy = new Set<number>();

/** Submit one segment as a video generation; returns the generation id. */
async function submitMvSegmentVideo(
  job: MvJobRow,
  meta: MvJobMeta,
  segments: MvSegmentRow[],
  segment: MvSegmentRow,
  rateLimitKey: string,
  options: { attempt?: number; keySuffix?: string } = {},
): Promise<number> {
  if (mvTimelineBusy.has(job.id)) throw new AppError({ code: 'MV_TIMELINE_BUSY', message: '正在更新本任务的时间轴或提交视频，请完成后再试', status: 409 });
  mvTimelineBusy.add(job.id);
  try {
  const concept = meta.concept;
  if (!concept) {
    throw new AppError({ code: 'MV_CONCEPT_REQUIRED', message: '先定下 MV 概念，再生成视频', status: 400 });
  }
  let beat: MvSegmentBeat | null = null;
  try {
    beat = segment.plan_json ? (JSON.parse(segment.plan_json) as MvSegmentBeat) : null;
  } catch {
    beat = null;
  }
  if (!beat) {
    throw new AppError({
      code: 'MV_SEGMENT_PLAN_REQUIRED',
      message: '这一段还没有分镜，先生成分镜',
      status: 400,
    });
  }
  const { lyrics, assignments, cues } = mvJobLyrics(meta, segments);
  const assignment = assignments.find((entry) => entry.segment_id === segment.segment_id);
  if (!assignment) {
    throw new AppError({ code: 'MV_SEGMENT_NOT_FOUND', message: '这一段不存在', status: 404 });
  }
  const previous = segments.filter((entry) => entry.position < segment.position).at(-1);
  const continuesSinging = Boolean(
    previous && (cues?.get(previous.segment_id)?.lines.some((line) => line.continues_to_next) ||
      cues?.get(segment.segment_id)?.lines.some((line) => line.continues_from_previous)),
  );
  const continuationMode = parseVideoContinuationMode(meta.continuation_mode, 'last_frame');
  const needsPreviousAnchor = Boolean(previous && continuationMode !== 'none');
  let continuityFrameUrl: string | null = null;
  if (previous && needsPreviousAnchor) {
    const asset = previous.generation_id ? await getAsync<{ id: number; local_path: string | null; status: string | null; generation_status: string }>(
      `SELECT a.id, a.local_path, a.status, g.status AS generation_status
       FROM media_assets a JOIN generations g ON g.id = a.generation_id
       WHERE a.generation_id = ? AND a.kind = 'video' ORDER BY a.id DESC LIMIT 1`,
      [previous.generation_id],
    ) : null;
    if (!asset?.local_path || asset.status !== 'ready' || asset.generation_status !== 'completed') {
      throw new AppError({
        code: 'MV_PREVIOUS_FRAME_REQUIRED',
        message: `${segment.segment_id} 接帧方式为「${continuationMode === 'contact_sheet' ? '末秒 12 帧接触表' : '末帧指明为首帧'}」，需要 ${previous.segment_id} 的成片${continuesSinging ? '（跨段续唱，禁止断开）' : ''}。请先完成并下载 ${previous.segment_id} 的视频，再生成或改选「不接入」。`,
        status: 409,
      });
    }
    if (continuationMode === 'contact_sheet') {
      const relativeSheet = `mv/${job.id}/continuity/${previous.segment_id}-${previous.generation_id}-${asset.id}-sheet12.jpg`;
      const prepared = await prepareContinuationAsset({
        mediaRoot: mediaDir,
        relativeOutput: relativeSheet,
        mode: 'contact_sheet',
        sourceFile: safeMediaPath(asset.local_path),
        endSeconds: previous.duration_seconds,
      });
      if (prepared) continuityFrameUrl = publicMediaUrl(prepared.relativePath);
    } else {
      const relativeFrame = `mv/${job.id}/continuity/${previous.segment_id}-${previous.generation_id}-${asset.id}.png`;
      await extractMvEndFrame({
        file: safeMediaPath(asset.local_path),
        durationSeconds: previous.duration_seconds,
        outputFile: safeMediaPath(relativeFrame),
      });
      continuityFrameUrl = publicMediaUrl(relativeFrame);
    }
  }
  if (!meta.manual_boundaries) throw new AppError({ code: 'MV_MANUAL_SPLIT_REQUIRED', message: '先试听母带并确认人工切点，再生成视频', status: 400 });
  const aspectRatio = job.aspect_ratio || '16:9';
  const resolution = job.resolution || '768p';
  const attempt = options.attempt ?? (segment.attempt || (segment.generation_id ? 1 : 0)) + 1;
  await mvProductionContext(meta, true); // Validate role bindings before translating or submitting.
  const castIds = [...new Set([...(meta.lead_singer_ids || []), ...(meta.character_ids || [])])];
  const profiles = await characterProfileService.snapshots(castIds);
  const sceneUrls = meta.scenes?.flatMap(scene => scene.imageUrl ? [scene.imageUrl] : []) || [];
  // 分镜图按 H3 规范不能当 <Picture 1> 首帧，因此排在场景与人物参考之后占非首帧位；
  // last_frame 的单帧仍保持首位首帧合同。
  const extraReferences = continuationMode === 'contact_sheet'
    ? [...sceneUrls, ...profiles.flatMap(characterImageUrls), ...(continuityFrameUrl ? [continuityFrameUrl] : [])]
    : [...(continuityFrameUrl ? [continuityFrameUrl] : []), ...sceneUrls];
  const references = compileCharacterReferences(profiles,
    extraReferences,
    [publicMediaUrl(segment.audio_path)], { includeAudio: false });
  const contactSheetImageNumber = continuationMode === 'contact_sheet' && continuityFrameUrl
    ? references.imageUrls.indexOf(continuityFrameUrl) + 1
    : undefined;
  const productionInput: MvProductionInput = {
    concept, beat, assignment, durationSeconds: segment.duration_seconds, aspectRatio,
    lyricLanguage: MV_LYRIC_LANGUAGE[lyrics.primary],
    cues: cues?.get(segment.segment_id) || null,
    previousSegmentId: previous && needsPreviousAnchor ? previous.segment_id : undefined,
    continuationMode,
    contactSheetImageNumber,
    continuesSinging,
    profiles, bindings: references.bindings, leadSingerIds: meta.lead_singer_ids || [],
    characterBindings: meta.character_bindings || [],
    sceneImages: [...new Set(sceneUrls)].map(url => ({ imageNumber: references.imageUrls.indexOf(url) + 1 })),
  };
  const productionMessages = mvProductionMessages(productionInput);
  const productionUser = mvProductionUserContent(productionMessages.user,
    continuityFrameUrl ? (await resolveImageInputForXai(continuityFrameUrl)).url : null);
  const translated = await requestChatOptimizedPrompt({
    ...productionMessages, user: productionUser, maxTokens: CHAT_MAX_TOKENS, temperature: 0.2, label: 'MV 英文制作稿',
  });
  const prose = parseMvProductionProse(parseStoryboardJson(translated.prompt), productionInput);
  const submittedPrompt = compileMvProductionBrief(productionInput, prose);
  const submitted = await createVideoGeneration({
    prompt: submittedPrompt,
    mv_prompt_format: MV_PRODUCTION_FORMAT,
    reference_image_urls: references.imageUrls,
    duration: segment.duration_seconds,
    aspect_ratio: aspectRatio,
    resolution,
    // The song slice of this segment is the audio the model has to sing and
    // move to; it is cut from the master, so it lines up with the final cut.
    reference_audio_urls: references.audioUrls,
    include_character_audio: false,
    character_context: { profiles, bindings: references.bindings },
    optimize_prompt: false,
    prompt_language: 'en',
    idempotencyKey: `mv:${job.id}:${segment.segment_id}:${attempt}${options.keySuffix || ''}`,
    rateLimitKey,
  });
  if ('__error' in submitted && submitted.__error) {
    throw new AppError(submitted.__error);
  }
  const generationId = 'id' in submitted ? submitted.id : undefined;
  if (!generationId) {
    throw new AppError({
      code: 'MV_SUBMIT_FAILED',
      message: '视频提交没有返回任务号，请重试',
      status: 500,
      retryable: true,
    });
  }
  await runAsync(
    'UPDATE mv_segments SET status = ?, generation_id = ?, submitted_prompt = ?, attempt = ? WHERE job_id = ? AND segment_id = ?',
    ['submitted', generationId, submittedPrompt, attempt, job.id, segment.segment_id],
  );
  segment.attempt = attempt;
  segment.generation_id = generationId;
  return generationId;
  } finally {
    mvTimelineBusy.delete(job.id);
  }
}

/** How many times the master may be transcribed again when the sheet does not line up. */
const MV_ASR_MAX_ATTEMPTS = 3;
/** Below this share of confirmed sheet lines, the transcript is not trusted. */
const MV_ASR_MIN_COVERAGE = 0.9;

/**
 * How much of the confirmed sheet the transcript actually carries.
 *
 * The official ASR drops whole stretches of a song now and then: the same
 * master came back once with 333 words and once with 179, the first verse
 * simply gone. The sheet is the text authority, so it is also the check: a
 * transcript that cannot be lined up with the sheet is not a timeline.
 */
function mvSheetCoverage(
  asr: { lines: readonly MvAsrLine[]; words: readonly MvAsrWord[] },
  lyrics: readonly { index: number; text: string }[],
): number {
  if (!lyrics.length) return 1;
  const { timed } = alignLyricsToTimeline({
    lines: lyrics as never,
    asrLines: asr.lines,
    asrWords: asr.words,
    segments: [],
  });
  const heard = timed.filter(line => line.matched && line.confidence >= 0.5).length;
  return heard / lyrics.length;
}

/** Recognize each saved cut; master reference supports recovery of omitted confirmed lyrics. */
async function transcribeMvCuts(job: MvJobRow): Promise<MvAsrStored> {
  if (!job.master_path) {
    throw new AppError({ code: 'MV_MASTER_MISSING', message: '这一段还没有母带', status: 400 });
  }
  const root = resolveMvAudioPaths(mediaDir, job.id).root;
  const lyrics = parseLyrics(readMvMeta(job).lyrics_raw || '');
  const language = lyrics.primary === 'cjk' ? 'zh' : 'en';
  let reference = await transcribeMedia(path.join(mediaDir, job.master_path), path.join(root, 'asr'), {
    name: 'master', language, sheet: lyrics.lines, durationSeconds: job.source_duration_seconds || 0,
  });
  let coverage = mvSheetCoverage(reference, lyrics.lines);
  if (resolveAsrProvider() === 'minimax') {
    // 对账不通过就重跑：官方 ASR 会漏掉整段，留最好的那一次。
    for (let attempt = 1; attempt < MV_ASR_MAX_ATTEMPTS && coverage < MV_ASR_MIN_COVERAGE; attempt += 1) {
      const retry = await transcribeMedia(path.join(mediaDir, job.master_path), path.join(root, 'asr'), {
        name: 'master', language, sheet: lyrics.lines, durationSeconds: job.source_duration_seconds || 0,
      });
      const retryCoverage = mvSheetCoverage(retry, lyrics.lines);
      if (retryCoverage > coverage) { reference = retry; coverage = retryCoverage; }
    }
  }
  const clips: NonNullable<MvAsrStored['clips']> = {};
  const segments = await mvSegmentsOf(job.id);
  if (resolveAsrProvider() === 'minimax') {
    // 官方 ASR 不接短切片（"No clear speaker was detected"），本地模型在切片上又会
    // 幻觉。所以母带只解一次，切片从这份结果里按时间切出来。
    const slices = sliceTranscriptToWindows(
      { lines: reference.lines, words: reference.words },
      segments.map(segment => ({
        segment_id: segment.segment_id,
        start_seconds: segment.start_seconds,
        end_seconds: segment.end_seconds,
      })),
    );
    for (const segment of segments) {
      const slice = slices.get(segment.segment_id);
      clips[segment.segment_id] = {
        audio_path: segment.audio_path,
        lines: slice?.lines || [],
        words: slice?.words || [],
      };
    }
  } else {
    for (const segment of segments) {
      const clip = await transcribeMedia(path.join(mediaDir, segment.audio_path), path.join(root, 'asr'), {
        name: segment.segment_id,
        language,
      });
      clips[segment.segment_id] = { audio_path: segment.audio_path, lines: clip.lines, words: clip.words };
    }
  }
  const stored: MvAsrStored = {
    clips,
    duration: reference.duration,
    lines: reference.lines,
    words: reference.words,
    model: currentAsrModelLabel(),
    key_hint: currentAsrKeyHint(),
    sheet_coverage: Number(coverage.toFixed(3)),
    created_at: new Date().toISOString(),
  };
  await patchMvMeta(job.id, { asr: stored });
  return stored;
}

/** The local clip file of a segment, once the generation finished downloading. */
async function mvSegmentClipFile(segment: MvSegmentRow): Promise<string | null> {
  if (!segment.generation_id) return null;
  const asset = await getAsync<{ local_path: string | null }>(
    'SELECT local_path FROM media_assets WHERE generation_id = ? AND kind = ? ORDER BY id DESC LIMIT 1',
    [segment.generation_id, 'video'],
  );
  if (!asset?.local_path) return null;
  return path.join(mediaDir, asset.local_path);
}

/**
 * Take another shot at a segment the acceptance check rejected.
 *
 * The flag is written before the submit: a failed submit must not become a
 * retry loop that bills the same segment every tick.
 */
async function regenerateMvSegment(
  job: MvJobRow,
  meta: MvJobMeta,
  segments: MvSegmentRow[],
  segment: MvSegmentRow,
): Promise<boolean> {
  const claimed = await claimMvRegeneration({
    jobId: job.id, segmentId: segment.segment_id, generationId: segment.generation_id,
    attempt: segment.attempt || 0, maxAttempts: meta.max_verify_attempts ?? MV_VERIFY_MAX_ATTEMPTS,
    checkJson: segment.asr_check_json, run: runAsync,
  });
  if (!claimed) return false;
  await submitMvSegmentVideo(job, meta, segments, segment, `mv-verify:${job.id}`);
  return true;
}

/**
 * Verify one segment against the master's cue sheet.
 *
 * A rejected clip is re-generated when the job allows it: the prompt carries
 * the same timeline, and a second take is often enough to put the mouth on the
 * right second.
 */
const mvVerifications = new Set<string>();

async function verifyMvSegment(
  job: MvJobRow, meta: MvJobMeta, segments: MvSegmentRow[], segment: MvSegmentRow,
  options: { regenerate: boolean },
): Promise<MvAsrCheck> {
  const key = `${job.id}:${segment.segment_id}`;
  if (mvVerifications.has(key)) throw new AppError({ code: 'MV_VERIFY_BUSY', message: '这一段正在验收，请等待结果', status: 409 });
  mvVerifications.add(key);
  try {
    const fresh = await getAsync<MvSegmentRow>('SELECT * FROM mv_segments WHERE job_id = ? AND segment_id = ?', [job.id, segment.segment_id]);
    if (!fresh) throw new AppError({ code: 'MV_SEGMENT_NOT_FOUND', message: '这一段不存在', status: 404 });
    const generation = await getAsync<{ status: string }>('SELECT status FROM generations WHERE id = ?', [fresh.generation_id]);
    if (generation?.status !== 'completed') throw new AppError({ code: 'MV_SEGMENT_VIDEO_NOT_READY', message: '视频尚未生成完成，暂不能验收', status: 409 });
    const previous = readAsrCheck(fresh);
    if (previous?.generation_id === fresh.generation_id) {
      if (previous.verdict === 'fail' && options.regenerate) await regenerateMvSegment(job, meta, segments, fresh);
      return previous;
    }
    return await verifyMvSegmentTake(job, meta, segments, fresh, options);
  } finally { mvVerifications.delete(key); }
}

async function verifyMvSegmentTake(
  job: MvJobRow,
  meta: MvJobMeta,
  segments: MvSegmentRow[],
  segment: MvSegmentRow,
  options: { regenerate: boolean },
): Promise<MvAsrCheck> {
  const cues = mvJobCues(meta, segments);
  const cue = cues?.get(segment.segment_id);
  if (!cue) {
    throw new AppError({
      code: 'MV_ASR_REQUIRED',
      message: '先让机器听一遍母带，再做验收',
      status: 400,
    });
  }
  const clipFile = await mvSegmentClipFile(segment);
  if (!clipFile) {
    throw new AppError({
      code: 'MV_SEGMENT_VIDEO_NOT_READY',
      message: `${segment.segment_id} 的视频还没下载完成`,
      status: 400,
    });
  }
  const root = resolveMvAudioPaths(mediaDir, job.id).root;
  const hearing = await hearClip(clipFile, clipWorkDir(root, segment.segment_id), segment.segment_id);
  const check = judgeClip({
    cues: cue,
    hearing,
    attempt: segment.attempt || 1,
    generationId: segment.generation_id,
  });
  const checkJson = JSON.stringify(check);
  const saved = await runAsync('UPDATE mv_segments SET asr_check_json = ? WHERE job_id = ? AND segment_id = ? AND generation_id = ?', [
    checkJson, job.id, segment.segment_id, segment.generation_id,
  ]);
  if (!saved.changes) throw new AppError({ code: 'MV_SEGMENT_CHANGED', message: '视频已更新，本次旧片段验收已丢弃', status: 409 });
  segment.asr_check_json = checkJson;

  if (check.verdict === 'fail' && options.regenerate) {
    await regenerateMvSegment(job, meta, segments, segment);
  }
  return check;
}

app.post('/api/mv/jobs/:id/discard-videos', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    await mvJobOr404(id);
    if (mvTimelineBusy.has(id)) throw new AppError({ code: 'MV_TIMELINE_BUSY', message: '本任务正在处理，请稍后重试', status: 409 });
    if (req.body?.confirm !== true) throw new AppError({ code: 'MV_CONFIRM_REQUIRED', message: '请确认弃用本 MV 的视频绑定', status: 400 });
    await runAsync("UPDATE mv_segments SET generation_id=NULL, submitted_prompt=NULL, asr_check_json=NULL, attempt=0, status='pending' WHERE job_id=?", [id]);
    await patchMvMeta(id, { auto_verify: false });
    res.json(await loadMvJob(id));
  } catch (error) { respondError(res, error, { code: 'MV_DISCARD_FAILED', message: '弃用视频失败', status: 500 }); }
});

app.post('/api/mv/jobs/:id/split', async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  let locked = false;
  try {
    if (mvTimelineBusy.has(id)) throw new AppError({ code: 'MV_TIMELINE_BUSY', message: '本任务正在处理，请稍后重试', status: 409 });
    mvTimelineBusy.add(id); locked = true;
    const job = await mvJobOr404(id);
    const cuts: unknown = req.body?.cuts;
    if (!Array.isArray(cuts) || !cuts.every(value => typeof value === 'number') || req.body?.discard_previous !== true) throw new AppError({ code: 'MV_MANUAL_CUTS_INVALID', message: '请提交整秒切点，并确认弃用旧分段结果', status: 400 });
    let segments;
    try { segments = manualProductionSegments(job.production_timeline_seconds, cuts); }
    catch (error) { throw new AppError({ code: 'MV_MANUAL_CUTS_INVALID', message: (error as Error).message, status: 400 }); }
    const paths = resolveMvAudioPaths(mediaDir, id);
    const staged = await materializeSegments({ masterFile: path.join(mediaDir, job.master_path), segments, segmentsDir: path.join(paths.root, `manual-segments-${randomUUID()}`) });
    const report = await verifySegmentsReassembleMaster({ masterFile: path.join(mediaDir, job.master_path), segments: staged });
    if (!report.matches) throw new AppError({ code: 'MV_REASSEMBLY_MISMATCH', message: '新切片未能还原母带，原分段保持不变', status: 500 });
    const meta = readMvMeta(job);
    delete meta.assembly;
    delete meta.asr;
    meta.manual_boundaries = cuts; meta.auto_verify = false;
    // A single SQLite exec queues the complete transaction together. Old files/history remain recoverable.
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const statements = staged.map(({ segment: s, file }) => `INSERT INTO mv_segments(job_id,segment_id,position,start_seconds,end_seconds,duration_seconds,local_range,audio_path,predicted_frame_count,predicted_output_seconds,status) VALUES(${id},${quote(s.id)},${s.index},${s.startSeconds},${s.endSeconds},${s.durationSeconds},${quote(s.localRange)},${quote(path.relative(mediaDir,file).replaceAll('\\','/'))},${predictH3FrameCount(s.durationSeconds)},${predictH3OutputSeconds(s.durationSeconds)},'pending');`);
    await new Promise<void>((resolve, reject) => db.exec(`BEGIN IMMEDIATE; DELETE FROM mv_segments WHERE job_id=${id}; ${statements.join('\n')} UPDATE mv_jobs SET status='segmented',meta_json=${quote(JSON.stringify(meta))},error_code=NULL,error_message=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=${id}; COMMIT;`, error => {
      if (!error) resolve(); else db.exec('ROLLBACK', () => reject(error));
    }));
    res.json(await loadMvJob(id));
  } catch (error) { respondError(res, error, { code: 'MV_MANUAL_SPLIT_FAILED', message: '人工分段失败，保留切点后重试', status: 500 }); }
  finally { if (locked) mvTimelineBusy.delete(id); }
});

app.post('/api/mv/jobs/:id/asr', async (req: Request, res: Response) => {
  let lockedJobId: number | undefined;
  try {
    const id = Number(req.params.id);
    if (mvTimelineBusy.has(id)) throw new AppError({ code: 'MV_TIMELINE_BUSY', message: '正在更新本任务的时间轴或提交视频，请完成后再试', status: 409 });
    mvTimelineBusy.add(id);
    lockedJobId = id;
    const job = await mvJobOr404(id);
    await transcribeMvCuts(job);
    // The beats were written against a guessed timeline. Once the master has
    // been transcribed, the beats that mention the wrong lines are stale.
    const replan = req.body?.replan === true;
    let replanned = 0;
    if (replan && !readMvMeta(await mvJobOr404(id)).manual_boundaries) {
      throw new AppError({ code: 'MV_MANUAL_SPLIT_REQUIRED', message: '请先在人工分割界面确认切点，ASR 不再自动分段', status: 409 });
    }
    if (replan) {
      const segments = await mvSegmentsOf(id);
      const fresh = readMvMeta(await mvJobOr404(id));
      for (const segment of segments) {
        try {
          const beat = await buildMvSegmentBeat(job, fresh, segments, segment);
          await runAsync('UPDATE mv_segments SET plan_json = ? WHERE job_id = ? AND segment_id = ?', [
            JSON.stringify(beat),
            id,
            segment.segment_id,
          ]);
          segment.plan_json = JSON.stringify(beat);
          replanned += 1;
        } catch (error) {
          console.error(`[mv] replan failed for ${id}/${segment.segment_id}:`, error);
        }
      }
    }
    res.json({ ...(await loadMvJob(id)), batch: { transcribed: true, replanned } });
  } catch (error) {
    respondError(res, error, {
      code: 'MV_ASR_FAILED',
      message: '识别当前音频切片失败，请确认 ASR 引擎可用（MiniMax 官方 ASR 需要 MINIMAX_ASR_API_KEY，本地引擎需要 python 与 faster-whisper）',
      status: 500,
    });
  } finally {
    if (lockedJobId !== undefined) mvTimelineBusy.delete(lockedJobId);
  }
});

app.post('/api/mv/jobs/:id/segments/:segmentId/asr', async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  let locked = false;
  try {
    if (mvTimelineBusy.has(id)) throw new AppError({ code: 'MV_TIMELINE_BUSY', message: '正在更新本任务的时间轴或提交视频，请完成后再试', status: 409 });
    mvTimelineBusy.add(id);
    locked = true;
    const job = await mvJobOr404(id);
    const meta = readMvMeta(job);
    if (!meta.manual_boundaries || !meta.asr || !job.master_path) {
      throw new AppError({ code: 'MV_ASR_REQUIRED', message: '请先确认人工切点并识别全部切片，再重新识别单段', status: 409 });
    }
    const segments = await mvSegmentsOf(id);
    const segment = segments.find(entry => entry.segment_id === String(req.params.segmentId || ''));
    if (!segment || !segment.audio_path) throw new AppError({ code: 'MV_SEGMENT_NOT_FOUND', message: '片段或音频切片不存在', status: 404 });
    const root = resolveMvAudioPaths(mediaDir, id).root;
    const lyrics = parseLyrics(meta.lyrics_raw || '');
    const language = lyrics.primary === 'cjk' ? 'zh' : 'en';
    const reference = alignLyricsToTimeline({ lines: lyrics.lines, asrLines: meta.asr.lines, asrWords: meta.asr.words, segments }).timed;
    const confirmedLyrics = req.body?.confirmed_lyrics ?? meta.asr.clips?.[segment.segment_id]?.confirmed_lyrics;
    if (confirmedLyrics !== undefined && (!Array.isArray(confirmedLyrics) || !confirmedLyrics.length || confirmedLyrics.some((text: unknown) => typeof text !== 'string' || !lyrics.lines.some(line => line.text === text)))) {
      throw new AppError({ code: 'MV_ALIGNMENT_INVALID_LYRICS', message: '确认歌词必须是原歌词中的非空句子列表', status: 400 });
    }
    const alignClip = async (clip: { lines: MvAsrLine[]; words: MvAsrWord[] }) => {
      const cue = buildDirectSegmentCues({ segment, lines: clip.lines, words: clip.words, reference });
      return alignMvLyrics(path.join(mediaDir, segment.audio_path!), confirmedLyrics ?? cue.lines.map(line => line.original_text || line.text), language);
    };
    if (req.body?.realign_only === true) {
      const previous = meta.asr.clips?.[segment.segment_id];
      if (!previous?.direct) throw new AppError({ code: 'MV_ASR_REQUIRED', message: '请先识别本段，再对齐歌词时间', status: 409 });
      const alignment = await alignClip(previous);
      await patchMvMeta(id, { asr: { ...meta.asr, clips: { ...meta.asr.clips, [segment.segment_id]: { ...previous, alignment, ...(confirmedLyrics ? { confirmed_lyrics: confirmedLyrics } : {}) } } } });
      await runAsync('UPDATE mv_segments SET asr_check_json = NULL WHERE job_id = ? AND segment_id = ?', [id, segment.segment_id]);
      res.json(await loadMvJob(id));
      return;
    }
    if (!minimaxAsrConfig()) throw new AppError({ code: 'MV_ASR_UNAVAILABLE', message: '双引擎识别需要配置 MINIMAX_ASR_API_KEY', status: 503 });
    const options = { name: segment.segment_id, language, durationSeconds: segment.end_seconds - segment.start_seconds };
    const input = path.join(mediaDir, segment.audio_path);
    const [local, minimax] = await Promise.allSettled([
      transcribeMedia(input, path.join(root, 'asr', 'local'), { ...options, provider: 'local' }),
      transcribeMedia(input, path.join(root, 'asr', 'minimax'), { ...options, provider: 'minimax' }),
    ]);
    const candidates = [
      ...(local.status === 'fulfilled' ? [{ provider: 'local' as const, result: local.value }] : []),
      ...(minimax.status === 'fulfilled' ? [{ provider: 'minimax' as const, result: minimax.value }] : []),
    ];
    if (!candidates.length) throw local.status === 'rejected' ? local.reason : new Error('双引擎均未返回识别结果');
    const minimaxError = minimax.status === 'rejected'
      ? minimax.reason instanceof Error ? minimax.reason.message : String(minimax.reason)
      : undefined;
    const selected = chooseSegmentAsr(candidates, meta.lyrics_raw || '', { segment, reference });
    const clip = selected.result;
    const alignment = await alignClip(clip);
    await patchMvMeta(id, { asr: { ...meta.asr, clips: { ...meta.asr.clips, [segment.segment_id]: { audio_path: segment.audio_path, lines: clip.lines, words: clip.words, direct: true, provider: selected.provider, alignment, ...(confirmedLyrics ? { confirmed_lyrics: confirmedLyrics } : {}), candidates, selection_scores: selected.scores, ...(minimaxError ? { minimax_error: minimaxError } : {}) } } } });
    await runAsync('UPDATE mv_segments SET asr_check_json = NULL WHERE job_id = ? AND segment_id = ?', [id, segment.segment_id]);
    res.json(await loadMvJob(id));
  } catch (error) {
    respondError(res, error, { code: 'MV_ASR_FAILED', message: '重新识别本段失败，请确认 ASR 引擎可用', status: 500 });
  } finally {
    if (locked) mvTimelineBusy.delete(id);
  }
});

app.post('/api/mv/jobs/:id/segments/:segmentId/verify', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const segmentId = String(req.params.segmentId || '');
    const job = await mvJobOr404(id);
    const meta = readMvMeta(job);
    const segments = await mvSegmentsOf(id);
    const segment = segments.find((entry) => entry.segment_id === segmentId);
    if (!segment) {
      throw new AppError({ code: 'MV_SEGMENT_NOT_FOUND', message: '这一段不存在', status: 404 });
    }
    const regenerate = req.body?.regenerate !== false;
    const check = await verifyMvSegment(job, meta, segments, segment, { regenerate });
    res.json({ ...(await loadMvJob(id)), verification: check });
  } catch (error) {
    respondError(res, error, {
      code: 'MV_VERIFY_FAILED',
      message: '验收这一段失败',
      status: 500,
    });
  }
});

/**
 * Verify every segment that has a video, and re-generate the rejected ones.
 */
app.post('/api/mv/jobs/:id/verify', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const job = await mvJobOr404(id);
    const meta = readMvMeta(job);
    const segments = await mvSegmentsOf(id);
    const regenerate = req.body?.regenerate !== false;
    const failed: { segment_id: string; message: string }[] = [];
    let verified = 0;
    for (const segment of segments) {
      if (!segment.generation_id) continue;
      try {
        await verifyMvSegment(job, meta, segments, segment, { regenerate });
        verified += 1;
      } catch (error) {
        failed.push({
          segment_id: segment.segment_id,
          message: error instanceof Error ? error.message : '未知错误',
        });
      }
    }
    const payload = await loadMvJob(id);
    res.json({ ...payload, batch: { verified, failed } });
  } catch (error) {
    respondError(res, error, {
      code: 'MV_VERIFY_FAILED',
      message: '批量验收失败',
      status: 500,
    });
  }
});

app.put('/api/mv/jobs/:id/segments/:segmentId/plan', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const segmentId = String(req.params.segmentId || '');
    await mvJobOr404(id);
    const segment = (await mvSegmentsOf(id)).find(entry => entry.segment_id === segmentId);
    if (!segment) throw new AppError({ code: 'MV_SEGMENT_NOT_FOUND', message: '这一段不存在', status: 404 });
    if (!segment.plan_json) throw new AppError({ code: 'MV_SEGMENT_PLAN_REQUIRED', message: '先写分镜，再编辑', status: 400 });
    const previous = JSON.parse(segment.plan_json) as MvSegmentBeat;
    let beat: MvSegmentBeat;
    try {
      beat = parseMvSegmentBeat({
        segment_id: segmentId,
        section_label: previous.section_label,
        visual: req.body?.visual,
        action: req.body?.action,
        camera: req.body?.camera,
        lyric_focus: req.body?.lyric_focus,
        continuity: req.body?.continuity,
      }, segmentId);
    } catch (error) {
      throw new AppError({ code: 'MV_SEGMENT_PLAN_INVALID', message: (error as Error).message, status: 400 });
    }
    await runAsync('UPDATE mv_segments SET plan_json = ? WHERE job_id = ? AND segment_id = ?', [JSON.stringify(beat), id, segmentId]);
    res.json(await loadMvJob(id));
  } catch (error) {
    respondError(res, error, { code: 'MV_SEGMENT_PLAN_UPDATE_FAILED', message: '保存分镜失败', status: 500 });
  }
});

app.post('/api/mv/jobs/:id/segments/:segmentId/plan', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const segmentId = String(req.params.segmentId || '');
    const job = await mvJobOr404(id);
    const meta = readMvMeta(job);
    const segments = await mvSegmentsOf(id);
    const segment = segments.find((entry) => entry.segment_id === segmentId);
    if (!segment) {
      throw new AppError({ code: 'MV_SEGMENT_NOT_FOUND', message: '这一段不存在', status: 404 });
    }
    const beat = await buildMvSegmentBeat(job, meta, segments, segment);
    await runAsync('UPDATE mv_segments SET plan_json = ? WHERE job_id = ? AND segment_id = ?', [
      JSON.stringify(beat),
      id,
      segmentId,
    ]);
    res.json(await loadMvJob(id));
  } catch (error) {
    respondError(res, error, {
      code: 'MV_SEGMENT_PLAN_FAILED',
      message: '生成分镜失败，请重试',
      status: 500,
    });
  }
});

/**
 * Write the beats of every segment that still has none, in order.
 *
 * Sequential on purpose: each beat is written against the previous one's
 * ending, so writing them in parallel would produce disconnected segments.
 */
app.post('/api/mv/jobs/:id/segments/plan-all', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const job = await mvJobOr404(id);
    const meta = readMvMeta(job);
    if (!meta.concept) {
      throw new AppError({ code: 'MV_CONCEPT_REQUIRED', message: '先定下 MV 概念，再写分镜', status: 400 });
    }
    let segments = await mvSegmentsOf(id);
    const pending = segments.filter((segment) => !segment.plan_json);
    const failed: { segment_id: string; message: string }[] = [];
    for (const segment of pending) {
      try {
        const beat = await buildMvSegmentBeat(job, meta, segments, segment);
        await runAsync('UPDATE mv_segments SET plan_json = ? WHERE job_id = ? AND segment_id = ?', [
          JSON.stringify(beat),
          id,
          segment.segment_id,
        ]);
        // The next beat must see this one as its continuity anchor.
        segment.plan_json = JSON.stringify(beat);
      } catch (error) {
        failed.push({
          segment_id: segment.segment_id,
          message: error instanceof Error ? error.message : '未知错误',
        });
      }
    }
    segments = await mvSegmentsOf(id);
    const payload = await loadMvJob(id);
    res.json({
      ...payload,
      batch: { planned: pending.length - failed.length, failed },
    });
  } catch (error) {
    respondError(res, error, {
      code: 'MV_SEGMENT_PLAN_FAILED',
      message: '批量生成分镜失败，请重试',
      status: 500,
    });
  }
});

app.post('/api/mv/jobs/:id/segments/:segmentId/submit', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const segmentId = String(req.params.segmentId || '');
    const job = await mvJobOr404(id);
    const meta = readMvMeta(job);
    const segments = await mvSegmentsOf(id);
    const segment = segments.find((entry) => entry.segment_id === segmentId);
    if (!segment) {
      throw new AppError({ code: 'MV_SEGMENT_NOT_FOUND', message: '这一段不存在', status: 404 });
    }
    await submitMvSegmentVideo(job, meta, segments, segment, clientKey(req));
    res.json(await loadMvJob(id));
  } catch (error) {
    respondError(res, error, {
      code: 'MV_SUBMIT_FAILED',
      message: '提交这一段视频失败',
      status: 500,
    });
  }
});

/**
 * Submit every planned segment as a video generation.
 *
 * Each submission is a billable upstream call, so the caller has to send
 * `confirm: true` — the UI asks first and names the count.
 */
app.post('/api/mv/jobs/:id/segments/submit-all', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const job = await mvJobOr404(id);
    const meta = readMvMeta(job);
    if (!meta.concept) {
      throw new AppError({ code: 'MV_CONCEPT_REQUIRED', message: '先定下 MV 概念，再生成视频', status: 400 });
    }
    if (req.body?.confirm !== true) {
      const segments = await mvSegmentsOf(id);
      const planned = segments.filter((segment) => segment.plan_json).length;
      throw new AppError({
        code: 'MV_SUBMIT_ALL_CONFIRM_REQUIRED',
        message: `提交 ${planned} 段会各自产生一次视频生成费用，确认后再发`,
        status: 400,
      });
    }
    const segments = await mvSegmentsOf(id);
    const pending = segments.filter((segment) => segment.plan_json && !segment.generation_id);
    const failed: { segment_id: string; message: string }[] = [];
    const waiting: { segment_id: string; message: string }[] = [];
    for (const segment of pending) {
      try {
        await submitMvSegmentVideo(job, meta, segments, segment, clientKey(req));
      } catch (error) {
        if (error instanceof AppError && error.code === 'MV_PREVIOUS_FRAME_REQUIRED') {
          waiting.push({ segment_id: segment.segment_id, message: error.message });
          continue;
        }
        failed.push({
          segment_id: segment.segment_id,
          message: error instanceof Error ? error.message : '未知错误',
        });
      }
    }
    const payload = await loadMvJob(id);
    res.json({
      ...payload,
      batch: { submitted: pending.length - failed.length - waiting.length, failed, waiting },
    });
  } catch (error) {
    respondError(res, error, {
      code: 'MV_SUBMIT_FAILED',
      message: '批量提交视频失败',
      status: 500,
    });
  }
});

app.post('/api/mv/jobs/:id/assemble', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const job = await mvJobOr404(id);
    const segments = await mvSegmentsOf(id);
    const inputs: MvAssemblySegment[] = [];
    for (const segment of segments) {
      if (!segment.generation_id) {
        throw new AppError({
          code: 'MV_SEGMENT_VIDEO_MISSING',
          message: `${segment.segment_id} 还没有生成视频`,
          status: 400,
        });
      }
      const asset = await getAsync<{ local_path: string | null; status: string | null }>(
        'SELECT local_path, status FROM media_assets WHERE generation_id = ? AND kind = ? ORDER BY id DESC LIMIT 1',
        [segment.generation_id, 'video'],
      );
      if (!asset?.local_path) {
        throw new AppError({
          code: 'MV_SEGMENT_VIDEO_NOT_READY',
          message: `${segment.segment_id} 的视频还没下载完成`,
          status: 400,
        });
      }
      inputs.push({
        segmentId: segment.segment_id,
        file: path.join(mediaDir, asset.local_path),
        durationSeconds: segment.duration_seconds,
      });
    }
    const paths = resolveMvAudioPaths(mediaDir, id);
    const outputFile = path.join(paths.root, `final-${randomUUID()}.mp4`);
    const result = await assembleMvVideo({
      masterFile: paths.masterFile,
      segments: inputs,
      outputFile,
      workDir: path.join(paths.root, 'assembly'),
    });
    const relative = path.relative(mediaDir, outputFile).split(path.sep).join('/');
    // One project in the gallery; each assembled cut is a preserved video version.
    await runAsync(
      `INSERT INTO generations (type, mode, prompt, status, progress, aspect_ratio, resolution, duration, n, meta_json, phase)
       SELECT 'video', 'generate', ?, 'completed', 100, ?, ?, ?, 1, ?, 'done'
       WHERE NOT EXISTS (SELECT 1 FROM generations WHERE json_valid(meta_json) AND json_extract(meta_json, '$.mv_project_id') = ?)`,
      [job.title || `MV ${id}`, job.aspect_ratio, job.resolution, result.durationSeconds, JSON.stringify({ mv_project_id: id }), id],
    );
    const parent = await getAsync<{ id: number }>(
      "SELECT id FROM generations WHERE json_valid(meta_json) AND json_extract(meta_json, '$.mv_project_id') = ? ORDER BY id LIMIT 1", [id],
    );
    await runAsync(
      `INSERT INTO media_assets (generation_id, kind, prompt, mode, local_path, result_url, mime_type, duration_sec, status, progress, phase, input_json)
       VALUES (?, 'video', ?, 'generate', ?, ?, 'video/mp4', ?, 'ready', 100, 'done', ?)`,
      [parent!.id, job.title || `MV ${id}`, relative, publicMediaUrl(relative), result.durationSeconds,
        JSON.stringify({ mv_project_id: id, assembled_locally: true, source_generations: segments.map((segment) => segment.generation_id) })],
    );
    await runAsync("UPDATE generations SET status='completed', progress=100, phase='done', updated_at=CURRENT_TIMESTAMP WHERE id=?", [parent!.id]);
    await patchMvMeta(id, {
      assembly: {
        path: relative,
        url: publicMediaUrl(relative),
        segment_count: result.segmentCount,
        duration_seconds: result.durationSeconds,
        created_at: new Date().toISOString(),
      },
    });
    res.json(await loadMvJob(id));
  } catch (error) {
    respondError(res, error, {
      code: error instanceof MvAssemblyError ? error.code : 'MV_ASSEMBLE_FAILED',
      message: error instanceof MvAssemblyError ? error.message : '合成成片失败',
      status: 500,
    });
  }
});

// ---------------------------------------------------------------------------
// Agent sessions
//
// P0 形态：POST /turn 同步等待整个循环结束，一次性返回本次产生的全部消」的
// 流式（SSE）留给后续阶段；先把循环语义做」的
// ---------------------------------------------------------------------------

interface AgentSessionRow {
  id: number;
  title: string | null;
  status: string;
  model: string | null;
  meta_json: string | null;
  created_at: string;
  updated_at: string;
}

interface AgentMessageRow {
  id: number;
  session_id: number;
  role: string;
  content_json: string;
  meta_json: string | null;
  created_at: string;
}

/** running 会话的取消句柄：sessionId 写AbortControlle、图*/
const runningAgentTurns = new Map<number, AbortController>();

const AGENT_MAX_USER_TEXT_CHARS = 16 * 1024;
const AGENT_MAX_MESSAGES_PER_SESSION = 2000;

function agentListRows(limit = 50): Promise<AgentSessionRow[]> {
  return allAsync<AgentSessionRow>(
    'SELECT * FROM agent_sessions ORDER BY datetime(updated_at) DESC, id DESC LIMIT ?',
    [Math.max(1, Math.min(100, limit))],
  );
}

async function agentGetSession(id: number): Promise<AgentSessionRow | undefined> {
  return getAsync<AgentSessionRow>('SELECT * FROM agent_sessions WHERE id = ?', [id]);
}

async function agentListMessages(sessionId: number, afterId = 0): Promise<AgentMessageRow[]> {
  return allAsync<AgentMessageRow>(
    'SELECT * FROM agent_messages WHERE session_id = ? AND id > ? ORDER BY id ASC',
    [sessionId, afterId],
  );
}

function parseAgentMessageRow(row: AgentMessageRow): AgentMessage | null {
  let content: unknown;
  try {
    content = JSON.parse(row.content_json);
  } catch {
    return null;
  }
  if (!content || typeof content !== 'object') return null;
  const record = content as Record<string, unknown>;
  if (row.role === 'user') {
    const images = Array.isArray(record.images)
      ? record.images.filter((item): item is string => typeof item === 'string')
      : undefined;
    return {
      role: 'user',
      text: typeof record.text === 'string' ? record.text : '',
      ...(images?.length ? { images } : {}),
    };
  }
  if (row.role === 'assistant') {
    const rawCalls = Array.isArray(record.toolCalls) ? record.toolCalls : [];
    const toolCalls = rawCalls
      .map((call) => {
        const item = call as { id?: unknown; name?: unknown; arguments?: unknown };
        return typeof item.id === 'string' && typeof item.name === 'string'
          ? { id: item.id, name: item.name, arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}) }
          : null;
      })
      .filter((call): call is AgentToolCall => call !== null);
    return {
      role: 'assistant',
      text: typeof record.text === 'string' ? record.text : '',
      toolCalls,
    };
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

async function agentInsertMessage(
  sessionId: number,
  message: AgentMessage,
  meta?: Record<string, unknown>,
) {
  const content =
    message.role === 'user'
      ? { text: message.text, ...(message.images?.length ? { images: message.images } : {}) }
      : message.role === 'assistant'
        ? { text: message.text, toolCalls: message.toolCalls }
        : { toolCallId: message.toolCallId, name: message.name, content: message.content, isError: message.isError === true };
  const result = await runAsync(
    'INSERT INTO agent_messages (session_id, role, content_json, meta_json) VALUES (?, ?, ?, ?)',
    [sessionId, message.role, JSON.stringify(content), meta ? JSON.stringify(meta) : null],
  );
  return result.lastID;
}

async function agentTouchSession(sessionId: number, patch: { status?: string; meta?: Record<string, unknown> }) {
  const existing = await agentGetSession(sessionId);
  let metaJson: string | null = existing?.meta_json ?? null;
  if (patch.meta) {
    let base: Record<string, unknown> = {};
    try {
      base = existing?.meta_json ? (JSON.parse(existing.meta_json) as Record<string, unknown>) : {};
    } catch {
      base = {};
    }
    metaJson = JSON.stringify({ ...base, ...patch.meta });
  }
  await runAsync('UPDATE agent_sessions SET updated_at = CURRENT_TIMESTAMP, status = ?, meta_json = ? WHERE id = ?', [
    patch.status ?? existing?.status ?? 'active',
    metaJson,
    sessionId,
  ]);
}

/** Agent 工具注入的运行时上下文：全部走内部函数一次HTTP 客户端同护」的*/
function createAgentRuntimeContext(): AgentRuntimeContext {
  return {
    async listGenerations(args) {
      const page = Math.max(1, Number(args.page) || 1);
      const pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Number(args.pageSize) || 10));
      const where: string[] = ['g.archived_at IS NULL', LIBRARY_HIDDEN_SQL];
      const params: unknown[] = [];
      if (args.type) {
        where.push(
          `(g.type = ? OR EXISTS (SELECT 1 FROM media_assets typed_asset WHERE typed_asset.generation_id = g.id AND typed_asset.kind = ?))`,
        );
        params.push(args.type, args.type);
      }
      if (args.status) {
        where.push('g.status = ?');
        params.push(args.status);
      }
      if (args.query) {
        where.push(
          `(g.prompt LIKE ? OR EXISTS (SELECT 1 FROM media_assets searched_asset WHERE searched_asset.generation_id = g.id AND searched_asset.prompt LIKE ?))`,
        );
        params.push(`%${args.query}%`, `%${args.query}%`);
      }
      const whereSql = `WHERE ${where.join(' AND ')}`;
      const totalRow = await getAsync<{ total: number }>(
        `SELECT COUNT(*) AS total FROM generations g ${whereSql}`,
        params,
      );
      const rows = await allAsync<GenerationRow>(
        `SELECT ${SLIM_GENERATION_COLUMNS} FROM generations g ${whereSql}
         ORDER BY datetime(g.created_at) DESC, g.id DESC LIMIT ? OFFSET ?`,
        [...params, pageSize, (page - 1) * pageSize],
      );
      const items = await Promise.all(rows.map((row) => withAssets(row, { slim: true })));
      return {
        items,
        pagination: {
          page,
          pageSize,
          total: totalRow?.total || 0,
          totalPages: Math.max(1, Math.ceil((totalRow?.total || 0) / pageSize)),
        },
      };
    },
    async getGeneration(id) {
      const row = await getGeneration(id, { slim: true });
      if (!row) {
        throw new AppError({ code: 'GENERATION_NOT_FOUND', message: `记录 #${id} 不存在`, status: 404 });
      }
      return withAssets(row, { slim: true });
    },
    async generateImage(args) {
      const result = await createImageGeneration({
        prompt: args.prompt,
        n: args.n,
        aspect_ratio: args.aspect_ratio,
        resolution: args.resolution,
        image_url: args.image_url,
        idempotencyKey: args.idempotencyKey,
        rateLimitKey: 'agent-image',
      });
      if ('__error' in result) {
        throw new AppError(result.__error as PublicError);
      }
      return result;
    },
    async generateVideo(args) {
      const result = await createVideoGeneration({
        prompt: args.prompt,
        duration: args.duration,
        aspect_ratio: args.aspect_ratio,
        image_url: args.image_url,
        idempotencyKey: args.idempotencyKey,
        rateLimitKey: 'agent-video',
      });
      if ('__error' in result) {
        throw new AppError(result.__error as PublicError);
      }
      return result;
    },
    async analyzeStoryboard(args) {
      return analyzeStoryboardFromImages(args);
    },
    async directStoryboard(args) {
      const preset = args.preset;
      if (!isDirectingMethodPreset(preset) || preset === 'none') {
        throw new AppError({ code: 'DIRECTING_METHOD_INVALID', message: '导演方法无效，请重新选择', status: 400 });
      }
      if (!isDirectingMethodStrength(args.strength)) {
        throw new AppError({ code: 'DIRECTING_METHOD_STRENGTH_INVALID', message: '导演方法力度无效，请重新选择', status: 400 });
      }
      const method = compileDirectingMethod(preset, args.strength, {
        shot_reconstruction: true,
        narrative_reconstruction: false,
      });
      if (!method) {
        throw new AppError({ code: 'DIRECTING_METHOD_INVALID', message: '导演方法无效，请重新选择', status: 400 });
      }
      return directStoryboardWithMethod({
        script: args.script,
        imageUrls: args.imageUrls || [],
        shotCount: args.shotCount || 9,
        method,
      });
    },
    async analyzeVideoReverse(args) {
      const sourceKind = args.videoUrl.startsWith('data:')
        ? 'inline'
        : /^https?:\/\//i.test(args.videoUrl)
          ? 'url'
          : 'media';
      const created = await runAsync(
        `INSERT INTO video_reverse_runs (source_url, source_kind, mode, status) VALUES (?, ?, ?, 'observing')`,
        [args.videoUrl, sourceKind, args.mode && isVideoReverseMode(args.mode) ? args.mode : 'AUTO'],
      );
      const runId = Number(created.lastID);
      return runVideoReverseAnalysis(
        runId,
        {
          mode: args.mode && isVideoReverseMode(args.mode) ? args.mode : 'AUTO',
          theme: args.theme,
          instruction: args.instruction,
          ...(args.durationSeconds != null ? { durationSeconds: args.durationSeconds } : {}),
        },
        args.frameLimit != null ? { frameLimit: args.frameLimit } : {},
      );
    },
    async compileVideoReverse(args) {
      const existing = await getVideoReverseRun(args.runId);
      // 用户已在界面上确认过就不要用 agent 转述覆盖：确认来源必须保留最强的那」的
      const storedConfirmation = parseJsonColumn<VideoReverseConfirmation>(existing.confirmation_json);
      const storedSource = storedConfirmation
        ? (storedConfirmation as VideoReverseConfirmation & { source?: string }).source
        : undefined;
      if (!storedConfirmation || storedSource !== 'user-api') {
        await confirmVideoReverseRun(args.runId, {
          corrections: args.corrections,
          skipped: args.skipConfirmation,
          source: 'agent-relayed',
        });
      }
      return compileVideoReverseRun(args.runId, {
        ...(args.mode && isVideoReverseMode(args.mode) ? { mode: args.mode } : {}),
        ...(args.durationSeconds != null ? { durationSeconds: args.durationSeconds } : {}),
      });
    },
  };
}

function agentToolsDirectory() {
  return createAgentTools(createAgentRuntimeContext()).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}

/** 会话不usage 累计：读旧值（若有）加本轮，供成本审计；失败按 0 处」的*/
async function accumulateAgentUsage(
  sessionId: number,
  turnUsage: { promptTokens: number; completionTokens: number; reasoningTokens: number },
) {
  const session = await agentGetSession(sessionId);
  let previous: { promptTokens?: number; completionTokens?: number; reasoningTokens?: number } = {};
  try {
    const meta = session?.meta_json ? (JSON.parse(session.meta_json) as { total_usage?: typeof previous }) : {};
    previous = meta.total_usage || {};
  } catch {
    previous = {};
  }
  return {
    promptTokens: (previous.promptTokens || 0) + turnUsage.promptTokens,
    completionTokens: (previous.completionTokens || 0) + turnUsage.completionTokens,
    reasoningTokens: (previous.reasoningTokens || 0) + turnUsage.reasoningTokens,
  };
}

app.get('/api/agent/tools', (_req: Request, res: Response) => {
  res.json({ tools: agentToolsDirectory() });
});

app.get('/api/agent/sessions', async (req: Request, res: Response) => {
  try {
    const rows = await agentListRows(Number(req.query.limit) || 50);
    res.json({ items: rows });
  } catch (err) {
    respondError(res, err, { code: 'AGENT_SESSIONS_LIST_FAILED', message: '加载 Agent 会话失败', status: 500, retryable: true });
  }
});

app.post('/api/agent/sessions', async (req: Request, res: Response) => {
  try {
    const title = typeof req.body?.title === 'string' && req.body.title.trim()
      ? req.body.title.trim().slice(0, 120)
      : null;
    const result = await runAsync(
      'INSERT INTO agent_sessions (title, status, model, meta_json) VALUES (?, ?, ?, ?)',
      [title, 'active', getBoundModel('chat'), JSON.stringify({ provider: capabilityRuntime.chat.providerName, chatEndpoint: capabilityRuntime.chat.chatEndpoint })],
    );
    const session = await agentGetSession(result.lastID);
    res.status(201).json(session);
  } catch (err) {
    respondError(res, err, { code: 'AGENT_SESSION_CREATE_FAILED', message: '创建 Agent 会话失败', status: 500, retryable: true });
  }
});

app.get('/api/agent/sessions/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const session = await agentGetSession(id);
    if (!session) {
      respondError(res, new AppError({ code: 'AGENT_SESSION_NOT_FOUND', message: '会话不存在', status: 404 }), {
        code: 'AGENT_SESSION_NOT_FOUND',
        message: '会话不存在',
        status: 404,
      });
      return;
    }
    const messages = await agentListMessages(id);
    res.json({ ...session, messages });
  } catch (err) {
    respondError(res, err, { code: 'AGENT_SESSION_LOAD_FAILED', message: '加载会话失败', status: 500, retryable: true });
  }
});

app.delete('/api/agent/sessions/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const controller = runningAgentTurns.get(id);
    if (controller) controller.abort();
    const result = await runAsync('DELETE FROM agent_sessions WHERE id = ?', [id]);
    if (!result.changes) {
      respondError(res, new AppError({ code: 'AGENT_SESSION_NOT_FOUND', message: '会话不存在', status: 404 }), {
        code: 'AGENT_SESSION_NOT_FOUND',
        message: '会话不存在',
        status: 404,
      });
      return;
    }
    res.json({ deleted: true, id });
  } catch (err) {
    respondError(res, err, { code: 'AGENT_SESSION_DELETE_FAILED', message: '删除会话失败', status: 500, retryable: true });
  }
});

app.post('/api/agent/sessions/:id/cancel', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const controller = runningAgentTurns.get(id);
    if (!controller) {
      res.json({ cancelled: false, running: false });
      return;
    }
    controller.abort();
    res.json({ cancelled: true, running: true });
  } catch (err) {
    respondError(res, err, { code: 'AGENT_CANCEL_FAILED', message: '取消任务失败', status: 500, retryable: true });
  }
});

/**
 * Agent turn 的公共实现。vchat 复用同一条循环，只是附件准备方式不）的
 * 视频不可能走 chat 持JSON data URI 图片通道（体积+ 模型也吃不下视频），
 * 所以调用方可以在附件阶段先把视频落盘、抽帧，再把帧当图片挂上」的
 */
async function handleAgentTurn(
  req: Request,
  res: Response,
  prepareAttachments?: (sessionId: number) => Promise<{
    images: string[];
    textSuffix?: string;
    /**一次images 一一对应；本机帧在这里换成模型真能读到的内联字节奏*/
    upstreamImages?: string[];
    /** 原生视频：落库形态`/media` 地址 + 发出去的 base64 + 视频块方」的*/
    videos?: string[];
    upstreamVideos?: string[];
    videoDialect?: VideoPartDialect;
  }>,
) {
  const sessionId = Number(req.params.id);
  let controller: AbortController | undefined;
  try {
    const session = await agentGetSession(sessionId);
    if (!session) {
      respondError(res, new AppError({ code: 'AGENT_SESSION_NOT_FOUND', message: '会话不存在', status: 404 }), {
        code: 'AGENT_SESSION_NOT_FOUND',
        message: '会话不存在',
        status: 404,
      });
      return;
    }
    if (runningAgentTurns.has(sessionId)) {
      respondError(res, new AppError({ code: 'AGENT_SESSION_BUSY', message: '该会话仍有任务在执行，请等待完成或取消', status: 409, retryable: true }), {
        code: 'AGENT_SESSION_BUSY',
        message: '该会话仍有任务在执行，请等待完成或取消',
        status: 409,
      });
      return;
    }
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text) {
      respondError(res, new AppError({ code: 'AGENT_INPUT_REQUIRED', message: '请输入定义', status: 400 }), {
        code: 'AGENT_INPUT_REQUIRED',
        message: '请输入定义',
        status: 400,
      });
      return;
    }
    if (text.length > AGENT_MAX_USER_TEXT_CHARS) {
      respondError(res, new AppError({ code: 'AGENT_INPUT_TOO_LONG', message: '输入内容过长', status: 400 }), {
        code: 'AGENT_INPUT_TOO_LONG',
        message: '输入内容过长',
        status: 400,
      });
      return;
    }
    // 附图既可能是本机 /media/ 只http(s) 地址，也可能是前端败新选的视data UR」的
    // 与生成路由同一条纪律：先落盘成 media/refs/<sha256>，会话消息里只留 UR」的
    // vchat 工prepareAttachments：视频先落盘抽帧，帧以同样纪律作为图片挂上」的
    let images: string[] = [];
    let textSuffix = '';
    let userVideos: string[] | undefined;
    let upstreamVideos: string[] | undefined;
    let videoDialect: VideoPartDialect | undefined;
    if (prepareAttachments) {
      const prepared = await prepareAttachments(sessionId);
      images = prepared.images;
      textSuffix = prepared.textSuffix ? `\n\n${prepared.textSuffix}` : '';
      // 图片不再在这里预内联：出站历史统一次resolveImagesForUpstream 处）的
      // 否则历史里旧消息的帧地址会漏给远端视频agent-runner 频inlineLocalAttachmentsForUpstream」的
      userVideos = prepared.videos;
      upstreamVideos = prepared.upstreamVideos;
      videoDialect = prepared.videoDialect;
    } else {
      const rawImages = Array.isArray(req.body?.images) ? req.body.images : [];
      for (const value of rawImages.slice(0, 12)) {
        if (typeof value !== 'string') continue;
        const trimmed = value.trim();
        if (!trimmed) continue;
        images.push(trimmed.startsWith('data:') ? await materializeInlineMediaValue(trimmed) : trimmed);
      }
    }
    for (const image of images) {
      if (!(image.startsWith('/media/') || /^https?:\/\//i.test(image))) {
        throw new AppError({
          code: 'AGENT_IMAGE_URL_INVALID',
          message: '附图只接受本地 /media/ 地址或 http(s) URL',
          status: 400,
        });
      }
    }
    // 视频附带的时间事实要进用户消息，否则模型只能凭帧猜时」的
    const userText = textSuffix ? `${text}${textSuffix}` : text;
    // 只有真的把视频发出去了才切到「视频理解」绑定；否则这次 turn 与普通chat 完全一」的
    const videoRoute =
      videoDialect && videoDialect !== 'none' && upstreamVideos?.length ? resolveVideoUnderstandingRoute() : null;

    const existingCount = await getAsync<{ count: number }>(
      'SELECT COUNT(*) as count FROM agent_messages WHERE session_id = ?',
      [sessionId],
    );
    if ((existingCount?.count || 0) >= AGENT_MAX_MESSAGES_PER_SESSION) {
      throw new AppError({
        code: 'AGENT_SESSION_FULL',
        message: '会话消息已达上限，请新建会话',
        status: 409,
      });
    }

    // Rebuild history from persisted messages (URLs only; base64 never stored).
    const historyRows = await agentListMessages(sessionId);
    const history: AgentMessage[] = [];
    for (const row of historyRows) {
      const message = parseAgentMessageRow(row);
      if (message) history.push(message);
    }

    // Busy 检查与占位必须在同一个同步段完成：两个并发请求会话await 之间交）的
    // 谁先 set 谁执行，另一个在同步段内看到占位即」的
    if (runningAgentTurns.has(sessionId)) {
      throw new AppError({
        code: 'AGENT_SESSION_BUSY',
        message: '该会话仍有任务在执行，请等待完成或取消',
        status: 409,
        retryable: true,
      });
    }
    controller = new AbortController();
    runningAgentTurns.set(sessionId, controller);
    await agentTouchSession(sessionId, { status: 'running' });

    if (!session.title) {
      await runAsync('UPDATE agent_sessions SET title = ? WHERE id = ?', [text.slice(0, 60), sessionId]);
    }

    const limits = resolveAgentLimits({
      maxRounds: Number(req.body?.max_rounds) || undefined,
      maxToolCalls: Number(req.body?.max_tool_calls) || undefined,
    });

    const result = await runAgentTurn({
      sessionId,
      history,
      userText,
      userImages: images,
      // 历史与当前的视/media 附件统一在这里内联；resolver 或URL 列表工）的
      // 所以「确认理解」之后那些只带文字的老会话也不会把本机帧地址漏给远」的
      resolveImagesForUpstream: (urls) => inlineImagesForUpstream(urls),
      userVideos,
      resolveVideosForUpstream: (urls) => inlineVideosForUpstream(urls),
      videoDialect: videoDialect && videoDialect !== 'none' ? videoDialect : undefined,
      tools: createAgentTools(createAgentRuntimeContext()),
      limits,
      system: AGENT_SYSTEM_PROMPT,
      // 带原生视频的 turn 走「视频理解」绑定，纯文件turn 仍用 chat 绑」的
      model: videoRoute?.model ?? getBoundModel('chat'),
      maxTokens: Number(process.env.AGENT_MAX_TOKENS || CHAT_MAX_TOKENS),
      temperature: 0.3,
      chat: videoRoute ? (payload) => videoRoute!.client.agentChat(payload) : (payload) => capabilityClients.chat.agentChat(payload),
      signal: controller.signal,
    });

    // Persist every message this turn produced (user + assistant + tool traffic).
    // The runner appends into `history` in order; `historyRows.length` is the
    // count BEFORE this turn started. Steps and messages do not index-align
    // (steps contain tool_call/tool_result pairs), so usage meta follows the
    // assistant steps in sequence instead.
    const newMessages = history.slice(historyRows.length);
    const assistantSteps = result.steps.filter((step) => step.kind === 'assistant');
    let assistantStepIndex = 0;
    const persisted: AgentMessageRow[] = [];
    for (let i = 0; i < newMessages.length; i += 1) {
      const message = newMessages[i];
      let meta: Record<string, unknown> | undefined;
      if (message.role === 'assistant') {
        const step = assistantSteps[assistantStepIndex];
        assistantStepIndex += 1;
        if (step && (step.usage || step.model)) {
          meta = {
            ...(step.usage ? { usage: step.usage } : {}),
            ...(step.model ? { model: step.model } : {}),
          };
        }
      }
      const id = await agentInsertMessage(sessionId, message, meta);
      persisted.push({
        id,
        session_id: sessionId,
        role: message.role,
        content_json: JSON.stringify(message),
        meta_json: meta ? JSON.stringify(meta) : null,
        created_at: new Date().toISOString(),
      });
    }

    await agentTouchSession(sessionId, {
      status: result.status === 'failed' ? 'failed' : 'active',
      meta: {
        last_turn: {
          status: result.status,
          at: new Date().toISOString(),
          promptTokens: result.totalUsage.promptTokens,
          completionTokens: result.totalUsage.completionTokens,
          reasoningTokens: result.totalUsage.reasoningTokens,
        },
        total_usage: await accumulateAgentUsage(sessionId, result.totalUsage),
      },
    });

    res.json({
      session_id: sessionId,
      status: result.status,
      ...(result.errorMessage ? { error_message: result.errorMessage } : {}),
      messages: persisted,
      steps: result.steps,
      usage: result.totalUsage,
    });
  } catch (err) {
    // 循环中途失败也要把会话状态写回，避免永久卡在 running。
    await agentTouchSession(sessionId, { status: 'failed' }).catch(() => undefined);
    respondError(res, err, {
      code: 'AGENT_TURN_FAILED',
      message: 'Agent 任务执行失败，请重试',
      status: 502,
      retryable: true,
    });
  } finally {
    if (controller) runningAgentTurns.delete(sessionId);
  }
}

app.post('/api/agent/sessions/:id/turn', (req: Request, res: Response) => handleAgentTurn(req, res));
// vchat：同一个会话存储与同一条工具循环，区别只在附件准备（视频盖源+ 抽帧、图
app.post('/api/vchat/sessions/:id/turn', (req: Request, res: Response) =>
  handleAgentTurn(req, res, (sessionId) => prepareVchatAttachments(sessionId, req)),
);
app.post('/api/vchat/sessions/:id/cancel', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const controller = runningAgentTurns.get(id);
    if (!controller) {
      res.json({ cancelled: false, running: false });
      return;
    }
    controller.abort();
    res.json({ cancelled: true, running: true });
  } catch (err) {
    respondError(res, err, { code: 'VCHAT_CANCEL_FAILED', message: '取消任务失败', status: 500, retryable: true });
  }
});
// ---------------------------------------------------------------------------
// vchat：带视频任Agent 会话
//
// 为什么不能直接用 chat：本机turn 的JSON，附件是 data URI 图片——视频既装不能
// 这个通道（base64 膨胀 + body 上限），模型也吃不下视频本体。所以vchat 工
// **原始字节上传**落盘，再在附件阶段把视频变成「抽帧物原+ 实测时间事实」交给模」的
// 模型看到的是离散采样帧，这一点在提示里写死，避免它把没看见的中间过程写成看见」的
// ---------------------------------------------------------------------------

const VCHAT_MAX_VIDEOS = 3;
/** vchat 抽帧数：比专门反推少一些，够建立时间感即」的*/
const VCHAT_FRAME_LIMIT = 8;

/** 视频 data URI的视MIME 前缀：base64 直传时上游按它判断容」的*/
function videoMimeFromExtension(extension: string) {
  const e = extension.replace('.', '').toLowerCase();
  if (e === 'webm') return 'video/webm';
  if (e === 'mov') return 'video/quicktime';
  if (e === 'avi') return 'video/x-msvideo';
  if (e === 'mkv') return 'video/x-matroska';
  return 'video/mp4';
}

/** 从字节里嗅探容器，人物content-type一次octet-stream 的原始上」的*/
function sniffVideoExtension(buffer: Buffer) {  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return '.mp4';
  if (buffer.length >= 4 && buffer.readUInt32BE(0) === 0x1a45dfa3) return '.webm';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'AVI ') {
    return '.avi';
  }
  return null;
}

/**
 * 原始字节上传：落成内容寻址限`media/refs/<sha256>.<ext>」的
 * 与生成路由的内联落盘同一条纪律（同一份字节只存一份），区别是不走 data UR）的
 * 避免为了落盘先把上百 MB 上base64 在内存里转一」的
 */
/**
 * 原始字节上传：边收边写临时文件、同时算 sha256，不在内存里攒整段视频。
 * 收完后再按内容寻址改名为 `media/refs/<sha256>.<ext>`；同一份字节只留一份。
 * 默认不限体积；仅当运维配置了正的 VIDEO_REVERSE_MAX_SOURCE_BYTES 才会中途拒绝。
 */
async function persistVchatUploadStream(req: Request, contentType: string) {
  const mime = (contentType || '').split(';')[0].trim().toLowerCase();
  if (!mime.startsWith('video/') && mime !== 'application/octet-stream') {
    throw new AppError({ code: 'VCHAT_UPLOAD_EMPTY', message: '没有收到视频内容', status: 400 });
  }
  const declaredLength = Number(req.headers['content-length']);
  if (VIDEO_REVERSE_MAX_SOURCE_BYTES > 0 && Number.isFinite(declaredLength) && declaredLength > VIDEO_REVERSE_MAX_SOURCE_BYTES) {
    throw videoSourceTooLargeError('VCHAT_VIDEO_TOO_LARGE');
  }
  await ensureMediaDir();
  const refsDir = path.dirname(safeMediaPath('refs/video.mp4'));
  await fs.mkdir(refsDir, { recursive: true });
  const tempPath = path.join(refsDir, `.incoming-${process.pid}-${randomUUID()}.part`);
  const hash = createHash('sha256');
  let total = 0;
  let head = Buffer.alloc(0);
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += bytes.length;
      if (videoSourceTooLarge(total)) {
        callback(videoSourceTooLargeError('VCHAT_VIDEO_TOO_LARGE'));
        return;
      }
      hash.update(bytes);
      if (head.length < 64) head = Buffer.concat([head, bytes.subarray(0, 64 - head.length)]);
      callback(null, bytes);
    },
  });
  try {
    try {
      await pipeline(req, tap, createWriteStream(tempPath, { flags: 'wx' }));
    } catch (error) {
      if (error instanceof AppError) throw error;
      const code = (error as { code?: string }).code;
      if (req.aborted || code === 'ECONNRESET' || code === 'ERR_STREAM_PREMATURE_CLOSE') {
        throw new AppError({ code: 'VCHAT_UPLOAD_INTERRUPTED', message: '视频上传中断，请重试', status: 400 });
      }
      throw error;
    }
    if (total === 0) {
      throw new AppError({ code: 'VCHAT_UPLOAD_EMPTY', message: '没有收到视频内容', status: 400 });
    }
    const extension = sniffVideoExtension(head) || videoSourceExtension('', mime);
    const digest = hash.digest('hex');
    const relativePath = `refs/${digest}${extension}`;
    const absolutePath = safeMediaPath(relativePath);
    try {
      await fs.access(absolutePath);
      await fs.rm(tempPath, { force: true });
    } catch {
      await fs.rename(tempPath, absolutePath);
    }
    return { relativePath, absolutePath, digest, bytes: total };
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

async function getVchatVideoFile(video: string, sessionId: number, slot: number) {
  let publicUrl = video;
  if (video.startsWith('data:')) {
    publicUrl = await materializeInlineMediaValue(video);
  }
  if (publicUrl.startsWith('/media/') || isLocalMediaUrl(publicUrl)) {
    const filename = localMediaFilename(publicUrl);
    if (!filename) {
      throw new AppError({ code: 'VCHAT_VIDEO_URL_INVALID', message: '本机视频地址无效', status: 400 });
    }
    const localFile = safeMediaPath(filename);
    const stat = await fs.stat(localFile).catch(() => null);
    if (!stat?.isFile()) {
      throw new AppError({ code: 'VCHAT_VIDEO_NOT_FOUND', message: '找不到该本机视频文件', status: 404 });
    }
    if (videoSourceTooLarge(stat.size)) throw videoSourceTooLargeError('VCHAT_VIDEO_TOO_LARGE');
    return { localFile, publicUrl: `/media/${filename}` };
  }
  if (!/^https?:\/\//i.test(publicUrl)) {
    throw new AppError({
      code: 'VCHAT_VIDEO_URL_INVALID',
      message: '视频只接受本地 /media 地址、http(s) 地址或内联 data URI',
      status: 400,
    });
  }
  const paths = resolveVideoObservationPaths(mediaDir, sessionId, 'vchat');
  await fs.mkdir(paths.root, { recursive: true });
  const extension = videoSourceExtension(publicUrl, null);
  const localFile = path.join(paths.root, `source-v${slot}${extension}`);
  await downloadVideoSource(publicUrl, localFile);
  return { localFile, publicUrl: `${paths.relativeRoot}/source-v${slot}${extension}` };
}

/** 把一次观察写成给模型看的事实块：时间、音轨、候选切镜、以及证据边」的*/
function formatVchatEvidence(input: {
  publicUrl: string;
  observation: VideoObservation;
  videoIndex: number;
  /**
   * native：模型真的收到了视频本体，它对中间过程的判断可以当」的
   * frames：只给了采样帧，必须把「你没看到中间过程」写死，否则模型会把补出来的结局
   * 讲得跟看见了一」的
   */
  mode: 'native' | 'frames';
  /** 有原生能力但这段视频用不了时的原因，如实告诉模型和用户，不静默降」的*/
  fallbackReason?: string;
}) {
  const { observation } = input;
  const frames = observation.frames;
  const playable = input.publicUrl.startsWith('/media/') ? input.publicUrl : `/media/${input.publicUrl.replace(/^\/?media\//, '')}`;
  const facts = [
    `【用户上传的视频 ${input.videoIndex}】${playable}`,
    `- 实测事实：时长 ${observation.probe.durationSeconds} 秒；分辨率 ${observation.probe.width}×${observation.probe.height}；帧率 ${observation.probe.fps || '未知'}；视频编码 ${observation.probe.videoCodec}。`,
    observation.audio.status === 'present'
      ? `- 音轨：存在（${observation.audio.codec ?? '未知'}，${observation.audio.channels ?? '未知'} 声道）。注意：存在音轨不等于你听过内容，不要写出歌词、对白、音色或曲风。`
      : '- 音轨：不存在。声音相关字段按规则填 N/A，并说明 no_track',
  ];
  if (input.mode === 'native') {
    facts.push('- 这段视频本体已随本条消息一起发给能看懂视频的模型，你看到的是连续视频本身。');
    if (input.fallbackReason) facts.push(`- 说明：${input.fallbackReason}`);
  } else {
    facts.push(
      `- 已按时间顺序抽出 ${frames.length} 帧作为图片附在本条消息里，每帧对应源时间轴：${frames
        .map((frame) => `帧${frame.index}@${frame.ptsSeconds}s`)
        .join('、')}。`,
      '- 你看到的是**离散采样帧，不是连续视频**：单帧不能证明速度、接触顺序或因果，帧与帧之间的中间过程你没有看到，不要把它补成完整结局。',
    );
    if (input.fallbackReason) facts.push(`- 说明：${input.fallbackReason}`);
  }
  facts.push(
    observation.sceneCuts.length
      ? `- 候选剪辑边界（ffmpeg scene 检测器，启发式，可能晚 1-2 帧或误报）：${observation.sceneCuts.map((cut) => `${cut}s`).join('、')}。连续推近拉远/环绕不构成切镜。`
      : '- 本次没有检测到候选剪辑边界；不要因此断言这是一镜到底。',
    `- 需要反推时调用 analyze_video_reverse，video_url 用 ${playable}。`,
  );
  return facts.join('\n');
}

/**
 * 视频理解路由：只为「带视频的turn」服务，走第四个绑定性
 * 绝不劫持用户要chat 绑定（那个可能是根本不收视频块的 xAI 模型）的
 */
function resolveVideoUnderstandingRoute() {
  const runtime = capabilityRuntime.video_understanding;
  const model = (runtime.modelId || '').trim();
  if (!runtime.providerId || !model) return null;
  const dialect = resolveVideoDialect(model, runtime.baseUrl);
  if (dialect === 'none') return null;
  return { model, dialect, client: capabilityClients.video_understanding };
}

/** vchat turn 的附件准备：每个视频独立一个子目录，避免多视频抽帧互相覆盖被*/
async function prepareVchatAttachments(sessionId: number, req: Request) {
  const raw = Array.isArray(req.body?.videos) ? req.body.videos : [];
  const requested: string[] = [];
  for (const value of raw.slice(0, VCHAT_MAX_VIDEOS)) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) requested.push(trimmed);
  }
  if (!requested.length) return { images: [] as string[], textSuffix: '', videos: [] as string[] };

  const route = resolveVideoUnderstandingRoute();
  const images: string[] = [];
  const upstreamImages: string[] = [];
  const storageVideos: string[] = [];
  const upstreamVideos: string[] = [];
  const blocks: string[] = [];
  let sawNativeFallback = false;

  for (let index = 0; index < requested.length; index += 1) {
    const video = requested[index];
    const source = await getVchatVideoFile(video, sessionId, index + 1);
    const observation = await observeVideo({
      file: source.localFile,
      mediaRoot: mediaDir,
      // 每个视频一个独立目录：media/vchat/<sessionId>/v<N>/frames/
      runId: `v${index + 1}`,
      subdir: `vchat/${sessionId}`,
      frameLimit: VCHAT_FRAME_LIMIT,
    });
    const playable = source.publicUrl.startsWith('/media/') ? source.publicUrl : `/media/${source.publicUrl}`;

    // 原生视频优先：模型看到的是整段连续视频，连音轨、起付
    const bytes = (await fs.stat(source.localFile)).size;
    let mode: 'native' | 'frames' = 'frames';
    let fallbackReason: string | undefined;
    if (route) {
      if (bytes <= VIDEO_INLINE_MAX_BYTES) {
        mode = 'native';
      } else {
        // 超出上限就如实回退，并把原因同时告诉模型和用户要
        sawNativeFallback = true;
        fallbackReason = `这段视频 ${Math.round(bytes / 1024 ** 2)}MB，超过视频直传上限 ${Math.round(VIDEO_INLINE_MAX_BYTES / 1024 ** 2)}MB（绑定模型：${route.model}），因此改用采样帧。`;
      }
    }

    if (mode === 'native') {
      const dataUri = `data:${videoMimeFromExtension(path.extname(source.localFile))};base64,${(await fs.readFile(source.localFile)).toString('base64')}`;
      storageVideos.push(playable);
      upstreamVideos.push(dataUri);
    } else {
      const frameUrls = observation.frames.map((frame) => frame.url);
      images.push(...frameUrls);
      // 帧落有本机media 下，远端模型取不到这个相对路径，所以发出去的那一份必须是「节奏
      const inlined = await Promise.all(frameUrls.map(async (url) => (await resolveImageInputForXai(url)).url));
      upstreamImages.push(...inlined);
    }

    blocks.push(
      formatVchatEvidence({
        publicUrl: playable,
        observation,
        videoIndex: index + 1,
        mode,
        fallbackReason,
      }),
    );
  }
  return {
    images,
    textSuffix: blocks.join('\n\n'),
    upstreamImages,
    videos: storageVideos,
    upstreamVideos,
    // 只有真的把视频发出去了才声明方言，否则模型会以为自己在看视频任
    videoDialect: upstreamVideos.length && route ? route.dialect : undefined,
    nativeFallback: sawNativeFallback,
  };
}

/**
 * 出站历史上任何本机图片都换成内联字节——远端模型取不到 `/media/xxx` 这个相对路径的
 * 公网 UR为 联data URI 原样透传；读不出来就返回空串（由调用方剔除）的
 * 绝不把本机路径发给上游换一个必然的 400字
 */
async function inlineImagesForUpstream(urls: string[]): Promise<string[]> {
  return Promise.all(
    urls.map(async (url) => {
      if (!isLocalMediaUrl(url)) return url;
      try {
        return (await resolveImageInputForXai(url)).url;
      } catch {
        return '';
      }
    }),
  );
}

/**
 * 视频同策中，请*和当前这一轮用同一套判定*：没绑定视频理解、或超过直传上限必
 * 就返回空串把它剔掉（那一轮的采样帧与说明仍留在历史里，不会变成一句空口承诺）的
 */
async function inlineVideosForUpstream(urls: string[]): Promise<string[]> {
  const route = resolveVideoUnderstandingRoute();
  if (!route) return urls.map(() => '');
  return Promise.all(
    urls.map(async (url) => {
      if (!isLocalMediaUrl(url)) return url;
      const filename = localMediaFilename(url);
      if (!filename) return '';
      try {
        const file = safeMediaPath(filename);
        const bytes = (await fs.stat(file)).size;
        if (bytes > VIDEO_INLINE_MAX_BYTES) return '';
        const dataUri = `data:${videoMimeFromExtension(path.extname(file))};base64,${(await fs.readFile(file)).toString('base64')}`;
        return dataUri;
      } catch {
        return '';
      }
    }),
  );
}

app.post('/api/vchat/uploads', async (req: Request, res: Response) => {
    try {
      enforceGenerateRateLimit(req);
      const stored = await persistVchatUploadStream(req, String(req.headers['content-type'] || ''));
      // 探测同时充当校验：不是真视频（没有视频流/读不出时长）在这里就被挡掉，
      // 不会留下一个后续才炸的坏文件准
      let probe;
      try {
        probe = await probeVideo(stored.absolutePath);
      } catch (error) {
        await fs.rm(stored.absolutePath, { force: true }).catch(() => undefined);
        throw error;
      }
      const audio = {
        status: probe.hasAudio ? ('present' as const) : ('absent' as const),
        codec: probe.audioCodec,
        channels: probe.audioChannels,
      };
      res.status(201).json({
        url: `/media/${stored.relativePath}`,
        absolute_url: publicMediaUrl(stored.relativePath),
        sha256: stored.digest,
        bytes: stored.bytes,
        probe,
        audio,
      });
    } catch (error) {
      const tooLarge = (error as { type?: string; status?: number }).type === 'entity.too.large' || (error as { status?: number }).status === 413;
      if (tooLarge) {
        respondError(
          res,
          new AppError({
            code: 'VCHAT_VIDEO_TOO_LARGE',
            message:
              VIDEO_REVERSE_MAX_SOURCE_BYTES > 0
                ? `视频超过 ${Math.round(VIDEO_REVERSE_MAX_SOURCE_BYTES / 1024 ** 2)}MB 上限`
                : '视频过大',
            status: 413,
          }),
          { code: 'VCHAT_VIDEO_TOO_LARGE', message: '视频过大', status: 413 },
        );
        // 浏览器 fetch 在上传未结束时若遇到服务端提前断开，只会得到
        // “Failed to fetch”。响应写出后把剩余请求体读掉丢弃，保持连接让
        // 浏览器能正常读到 413；前端随即展示「本地选帧」入口。
        req.resume();
        return;
      }
      respondError(res, error, {
        code: 'VCHAT_UPLOAD_FAILED',
        message: '视频上传失败，请重试',
        status: 502,
        retryable: true,
      });
    }
  }
);


// ---------------------------------------------------------------------------
// 图片/视频生成的内部入提
//
// HTTP 路由的agent 工具共用同一条链路：幂等、限流、错误结构化失
// meta.upstream_request 落库与后台执行完全一致。agent 传入自己的幂等键
// （agent-{sessionId}-...）与 rateLimitKey，HTTP 路由传请求头/客户帧、P用
// ---------------------------------------------------------------------------

/**
 * 上游图片响应的记账投影：只保留`created` / `usage` / 张数这类体积可控的「段落
 *
 * `data[]` 里装的是图片本体（`url`，或换M的 限`b64_json`），一远不能`meta_jso。`参
 * 产物已经成盘限`media/` 文件，meta 只需要服务账单核对；把整个响应铺进meta 地
 * 让每个4K 图往库里出十层MB base64，正文2026-09-22 清掉上那条1.1GB 库里
 */
function imageResponseMeta(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const source = payload as Record<string, unknown>;
  const meta: Record<string, unknown> = {};
  if (typeof source.created === 'number') meta.created = source.created;
  if (source.usage && typeof source.usage === 'object' && !Array.isArray(source.usage)) {
    meta.usage = source.usage;
  }
  if (Array.isArray(source.data)) meta.image_count = source.data.length;
  return meta;
}

interface CreateImageGenerationInput {
  prompt: string;
  model?: string;
  n?: unknown;
  aspect_ratio?: string;
  resolution?: string;
  response_format?: string;
  image_url?: string;
  mode?: string;
  generation_id?: number | string | null;
  optimize_prompt?: unknown;
  loras?: unknown;
  idempotencyKey?: string | null;
  /** Optional pre-computed request fingerprint (used by flows that dedupe before building the full input). */
  idempotencyFingerprint?: string;
  rateLimitKey: string;
  wait_for_completion?: boolean;
  /** 人物原型三视图：生成完成后把第一张可用图片写回该原型的*/
  character_profile_id?: string;
  /** 记账用：这张参考图取自原型的展示图还是收窄过的三视图专、图片*/
  character_reference?: 'image' | 'turnaround_image';
  /** 场景模型图：生成完成后把第一张可用图片写回该场景的 modelImageUrl。 */
  scene_profile_id?: string;
  /**
   * 三视图引擎覆盖：设置时这条生成完全走该引擎自己的 baseUrl / apiKey / mod，l。
   * 不碰当前图片绑定（见 shared/turnaround-engines.ts 里「不是供应源」的说明）的
   */
  turnaround_engine?: TurnaroundEngineRuntime;
  /** 分镜板的格数和参考来源数量；完整画面计划保存在prompt写*/
  storyboard_image?: { shot_count: number; reference_count: number };
}

/**
 * 人物原型三视图的收尾：把这次生成的第一张可用图片写回原型参、图片
 * 超过参考图上限的生成图先缩图再回——先K 回视频PNG 常在 10 MB 上下；动作
 * 不缩就会出现「生成成功但回填不了」。回填失败只记进 meta，不把已经成功的
 * 生成翻成失败：图仍在画廊里，可以手动、理解
 */
async function attachImageToCharacterProfile(generationId: number, assetIds: number[], profileId: string) {
  try {
    const assets = await getAssets(generationId);
    const ready = assets
      .filter((asset) => assetIds.includes(asset.id) && asset.status === 'ready' && asset.result_url)
      .sort((left, right) => left.sort_order - right.sort_order)[0];
    if (!ready?.result_url) throw new Error('本次生成没有可用图片，未回填原型');
    const resolved = await resolveImageInputForXai(ready.result_url);
    if (!resolved.url.startsWith('data:image/')) throw new Error('生成结果不是本机图片，无法回填原图');
    const originalBytes = Math.floor(((resolved.url.length - resolved.url.indexOf(',')) * 3) / 4);
    let imageUrl = resolved.url;
    let shrink: { from_bytes: number; to_bytes: number; edge: number; format: string } | null = null;
    if (originalBytes > CHARACTER_IMAGE_MAX_BYTES) {
      if (!ready.local_path) throw new Error(`生成图约 ${Math.round(originalBytes / 1024 / 1024)} MB 超过参考图上限，且没有本机文件可缩图`);
      const shrunk = await shrinkImageForProfile(safeMediaPath(ready.local_path));
      imageUrl = shrunk.dataUri;
      shrink = { from_bytes: originalBytes, to_bytes: shrunk.bytes, edge: shrunk.edge, format: shrunk.format };
      console.log(`Character profile ${profileId}: image #${generationId} shrunk from ${originalBytes} to ${shrunk.bytes} bytes at ${shrunk.edge}px ${shrunk.format}`);
    }
    await characterProfileService.save({ imageUrls: [imageUrl] }, profileId);
    await patchGeneration(generationId, {
      meta: {
        character_attach: { profile_id: profileId, ok: true, message: null, asset_id: ready.id, ...(shrink ? { shrunk: shrink } : {}) },
        character_attach_ok: 1,
        character_attach_message: shrink
          ? `生成图约 ${Math.round(shrink.from_bytes / 1024 / 1024)} MB 超过参考图上限，已缩到 ${shrink.edge} 像素后回填`
          : null,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '回填人物原型失败';
    console.error(`Character profile ${profileId} was not filled from image #${generationId}:`, message);
    await patchGeneration(generationId, {
      meta: {
        character_attach: { profile_id: profileId, ok: false, message },
        character_attach_ok: 0,
        character_attach_message: message,
      },
    }).catch(() => undefined);
  }
}

/**
 * 场景模型图的收尾：把这次生成的第一张可用图片写回场景档案的 `modelImageUrl`。
 * 模型图只作设计参考（量尺寸、看机位点与可动件），不替换用户上传的氛围图，
 * 也不进视频首帧——`SceneSnapshot` 里没有这个字段。回填失败只记进 meta，
 * 不把已经成功的生成翻成失败：图仍在画廊里，可以手动挑。
 */
async function attachImageToSceneProfile(generationId: number, assetIds: number[], sceneId: string) {
  try {
    const assets = await getAssets(generationId);
    const ready = assets
      .filter((asset) => assetIds.includes(asset.id) && asset.status === 'ready' && asset.result_url)
      .sort((left, right) => left.sort_order - right.sort_order)[0];
    if (!ready?.result_url) throw new Error('本次生成没有可用图片，未回填模型图');
    const resolved = await resolveImageInputForXai(ready.result_url);
    if (!resolved.url.startsWith('data:image/')) throw new Error('生成结果不是本机图片，无法回填模型图');
    await sceneProfileService.save({ modelImageUrl: resolved.url }, sceneId);
    await patchGeneration(generationId, {
      meta: {
        scene_attach: { scene_id: sceneId, ok: true, message: null, asset_id: ready.id },
        scene_attach_ok: 1,
        scene_attach_message: null,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '回填场景模型图失败';
    console.error(`Scene profile ${sceneId} was not filled from image #${generationId}:`, message);
    await patchGeneration(generationId, {
      meta: {
        scene_attach: { scene_id: sceneId, ok: false, message },
        scene_attach_ok: 0,
        scene_attach_message: message,
      },
    }).catch(() => undefined);
  }
}

/** 图片生成核心链路。抛 AppError；成功返回已；动作02 语义）的 generation是*/
async function createImageGeneration(input: CreateImageGenerationInput) {
  const prompt = input.prompt;
  const idempotencyRequestHash = input.idempotencyKey
    ? (input.idempotencyFingerprint ?? generationRequestFingerprint(input))
    : null;
  const engine = input.turnaround_engine ?? (input.character_profile_id || input.scene_profile_id ? await requireCharacterTurnaroundEngine() : null);
  // 引擎覆盖时模型、上游记账和后续出站分支都走引擎配置：这条链路不该被当前
  // 图片绑定影响，否则「换引擎」会变成「换掉普通图片生成的供应源」的
  const model = engine ? engine.model : resolveMediaModel('image', input.model);
  const upstream = engine
    ? {
        provider_id: engine.providerId ?? null,
        provider_name: engine.label,
        base_url: engine.baseUrl,
        model: engine.model,
        capability: 'image' as Capability,
        source: 'turnaround_engine' as const,
        engine: engine.id,
      }
    : upstreamRequestMeta('image', model);
  const imageFamily = engine ? (engine.driver === 'openai-image' ? 'openai-image' : 'generic') : detectProviderFamily(capabilityRuntime.image.baseUrl, model);
  if (input.loras != null && !Array.isArray(input.loras)) {
    throw new AppError({ code: 'LOCAL_Z_IMAGE_LORA_INVALID', message: 'LoRA 参数必须是数组', status: 400 });
  }
  if (Array.isArray(input.loras) && input.loras.length > 0 && imageFamily !== 'local-z-image') {
    throw new AppError({
      code: 'LOCAL_Z_IMAGE_LORA_ONLY',
      message: 'LoRA 参数仅支持本机 z-image 图片生成',
      status: 400,
    });
  }
  let normalizedLoras: LocalZImageLora[] = [];
  if (imageFamily === 'local-z-image' && input.loras != null) {
    try {
      normalizedLoras = normalizeLocalZImageLoras(input.loras);
    } catch (err) {
      throw new AppError({
        code: 'LOCAL_Z_IMAGE_LORA_INVALID',
        message: err instanceof Error ? err.message : 'LoRA 参数无效',
        status: 400,
      });
    }
  }
  const requestLoras = normalizedLoras.length ? normalizedLoras : undefined;
  const count = Math.max(1, Math.min(Number(input.n) || 1, 8));
  const responseFormat = input.response_format || 'url';
  const resolvedMode: GenerationMode = input.mode === 'edit' || input.image_url ? 'edit' : 'generate';
  const shouldOptimize = input.optimize_prompt !== false && input.optimize_prompt !== 'false';
  const { image_url, generation_id } = input;
  const aspect_ratio = engine?.driver === 'gemini' ? '21:9' : input.aspect_ratio;
  const resolution = engine?.driver === 'gemini' ? '2k' : input.resolution;

  let id = 0;
  let pendingAssetIds: number[] = [];
  try {
    const idempotencyKey = input.idempotencyKey ?? null;
    const duplicate = await findIdempotentGeneration(idempotencyKey, idempotencyRequestHash);
    if (duplicate) return duplicate;
    enforceGenerateRateLimitForKey(input.rateLimitKey);
    const resolved = await resolveGenerationId({
      generation_id,
      type: 'image',
      mode: resolvedMode,
      prompt,
      model,
      aspect_ratio,
      resolution,
      n: count,
      meta: {
        image_url,
        action: resolvedMode,
        optimize_prompt: shouldOptimize,
        loras: requestLoras,
        upstream_request: upstream,
        ...(engine ? { turnaround_engine: engine.id } : {}),
        ...(input.storyboard_image ? { storyboard_image: input.storyboard_image } : {}),
      },
    });
    id = resolved.id;
    await saveIdempotencyKey(idempotencyKey, id, idempotencyRequestHash);

    pendingAssetIds = await createPendingAssets({
      generation_id: id,
      kind: 'image',
      count,
      prompt: resolved.actionPrompt || prompt,
      mode: resolved.actionMode || resolvedMode,
    });

    const started = await patchGeneration(id, {
      status: 'processing',
      phase: shouldOptimize ? 'optimizing' : 'queued',
      progress: 0,
      model,
      error_message: null,
      error_code: null,
      error_retryable: false,
      pending_prompt: resolved.actionPrompt || prompt,
      pending_mode: resolved.actionMode || resolvedMode,
      meta: {
        image_url,
        action: resolvedMode,
        phase: shouldOptimize ? 'optimizing' : 'queued',
        original_prompt: resolved.actionPrompt || prompt,
        optimize_prompt: shouldOptimize,
        loras: requestLoras,
        upstream_request: upstream,
        ...(engine ? { turnaround_engine: engine.id } : {}),
        ...(input.storyboard_image ? { storyboard_image: input.storyboard_image } : {}),
        ...(input.character_profile_id ? { character_profile_id: input.character_profile_id } : {}),
        ...(input.character_reference ? { character_reference: input.character_reference } : {}),
        ...(input.scene_profile_id ? { scene_profile_id: input.scene_profile_id } : {}),
      },
    });

    const actionPrompt = resolved.actionPrompt || prompt;
    const actionMode = resolved.actionMode || resolvedMode;
    const jobId = id;
    const jobAssetIds = [...pendingAssetIds];

    const imageJob = (async () => {
      try {
        const optimized = await optimizePromptForMedia({
          prompt: actionPrompt,
          kind: 'image',
          mode: resolvedMode,
          enabled: shouldOptimize,
        });

        const generatingProgress = Math.max(1, shouldOptimize ? 5 : 0);
        for (const assetId of jobAssetIds) {
          await patchAsset(assetId, {
            prompt: optimized.optimized,
            phase: 'generating',
            ...(count === 1 ? { progress: generatingProgress } : {}),
          });
        }
        await patchGeneration(jobId, {
          pending_prompt: optimized.optimized,
          phase: 'generating',
          progress: generatingProgress,
          meta: {
            image_url,
            action: resolvedMode,
            phase: 'generating',
            original_prompt: optimized.original,
            optimized_prompt: optimized.optimized,
            optimize_changed: optimized.changed,
            optimize_model: optimized.model,
            optimize_prompt: shouldOptimize,
            optimize_warning: optimized.warning || null,
            optimize_reverted: Boolean(optimized.reverted),
            optimize_metrics: optimized.metrics,
            loras: requestLoras,
          },
        });

        let data: {
          data?: Array<{
            url?: string | null;
            b64_json?: string | null;
            mime_type?: string | null;
            media_type?: string | null;
          }>;
        };
        if (engine && !image_url) {
          // 场景模型图是文生图：没有参考图时只有出图片的 GPT 引擎能走，它直接打
          // generations 端点。Seedream / Gemini 没有参考图做不了，照旧拦在入口。
          if (engine.driver !== 'openai-image') {
            throw new AppError({
              code: 'TURNAROUND_ENGINE_REFERENCE_REQUIRED',
              message: `${engine.label} 需要一张参考图才能出图`,
              status: 400,
              retryable: false,
            });
          }
          data = await requestTurnaroundEngineImage(engine, { prompt: optimized.optimized, size: engine.size });
        } else if (engine) {
          // 三视图独立出站：GP用 。multipart，Seedream / Gemini 发送参考图、节奏
          const resolvedImage = await resolveImageInputForXai(String(image_url));
          if (engine.driver === 'openai-image') {
            const form = buildOpenAiImageEditForm({
              prompt: optimized.optimized, model: engine.model, count: 1,
              aspectRatio: aspect_ratio || null, resolution: resolution || null,
              image: await resolveImageBytesForOpenAiEdit(resolvedImage),
            });
            const client = createGrokClient({ baseUrl: engine.baseUrl, apiKey: engine.apiKey, family: 'openai-image' });
            data = await requestImageItems('openai-image', (payload) => client.request('/v1/images/edits', {
              method: 'POST', body: payload as FormData,
            }) as Promise<typeof data>, form, 1);
          } else {
            data = await requestTurnaroundEngineImage(engine, {
              prompt: optimized.optimized,
              imageUrl: resolvedImage.url,
              size: engine.size,
            });
          }
        } else if (imageFamily === 'local-z-image' || imageFamily === 'local-qwen-image') {
          const qwen = imageFamily === 'local-qwen-image';
          if (resolvedMode === 'edit') {
            throw new AppError({
              code: qwen ? 'LOCAL_QWEN_IMAGE_EDIT_UNSUPPORTED' : 'LOCAL_Z_IMAGE_EDIT_UNSUPPORTED',
              message: `${qwen ? '本机 Qwen Image 2.1' : '本机 z-image'} 当前只支持文生图，请切换到支持图片编辑的供应源`,
              status: 400,
              retryable: false,
            });
          }
          const localImages = await (qwen ? generateLocalQwenImage : generateLocalZImage)({
            prompt: optimized.optimized,
            count,
            aspectRatio: aspect_ratio || null,
            loras: requestLoras,
            onProgress: (info) => {
              const mapped = info.stage === 'loading'
                ? 5
                : info.stage === 'sampling'
                  ? Math.round(5 + (info.percent / 100) * 85)
                  : info.stage === 'decoding'
                    ? 92
                    : 98;
              const percent = Math.max(5, Math.min(98, mapped));
              void patchGeneration(jobId, {
                status: 'processing',
                phase: 'generating',
                progress: percent,
                error_message: null,
                error_code: null,
              }).catch(() => undefined);
              const slotId = jobAssetIds[info.index as number] as number | undefined;
              if (slotId) {
                void patchAsset(slotId, { phase: 'generating', progress: percent }).catch(() => undefined);
              }
            },
          });
          data = { data: localImages.map((url) => ({ url, mime_type: 'image/png' })) };
        } else {
          data = await requestImageFromUpstream({
            prompt: optimized.optimized,
            mode: resolvedMode,
            imageUrl: image_url ? String(image_url) : null,
            family: imageFamily,
            model,
            count,
            responseFormat: responseFormat || undefined,
            aspectRatio: aspect_ratio || null,
            resolution: resolution || null,
          });
        }

        const items = data?.data || [];
        if (items.length === 0) throw new Error('xAI image response contained no assets');

        await patchGeneration(jobId, {
          status: 'processing',
          phase: 'downloading',
          progress: 90,
          error_message: null,
          error_code: null,
          error_retryable: false,
        });
        for (const assetId of jobAssetIds) {
          await patchAsset(assetId, {
            phase: 'downloading',
            ...(count === 1 ? { progress: 90 } : {}),
          });
        }

        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          let remoteUrl = item.url || '';
          if (!remoteUrl && item.b64_json) {
            const mime = item.mime_type || item.media_type || 'image/png';
            remoteUrl = `data:${mime};base64,${item.b64_json}`;
          }
          if (!remoteUrl) {
            if (jobAssetIds[i]) {
              await patchAsset(jobAssetIds[i], {
                status: 'failed',
                phase: 'failed',
                error_message: 'Image completed without a URL',
              });
            }
            continue;
          }
          const assetId = jobAssetIds[i];
          if (assetId) {
            await saveRemoteAsset(jobId, 'image', remoteUrl, i, {
              prompt: actionPrompt,
              mode: actionMode,
              assetId,
            });
          } else {
            const order = await nextSortOrder(jobId);
            await saveRemoteAsset(jobId, 'image', remoteUrl, order, {
              prompt: actionPrompt,
              mode: actionMode,
            });
          }
        }

        for (let i = items.length; i < jobAssetIds.length; i += 1) {
          await patchAsset(jobAssetIds[i], {
            status: 'failed',
            phase: 'failed',
            error_message: 'No image returned for this slot',
          });
        }

        const assets = await getAssets(jobId);
        const anyFailed = assets.some((a) => jobAssetIds.includes(a.id) && a.status === 'failed');
        const allReady = jobAssetIds.every((aid) =>
          assets.some((a) => a.id === aid && a.status === 'ready'),
        );

        // 回填放在标记完成之前：轮询方一看到 completed，原型就必须已经是新的参、图片
        if (allReady && input.character_profile_id) {
          await attachImageToCharacterProfile(jobId, jobAssetIds, input.character_profile_id);
        }
        if (allReady && input.scene_profile_id) {
          await attachImageToSceneProfile(jobId, jobAssetIds, input.scene_profile_id);
        }

        await patchGeneration(jobId, {
          status: allReady ? 'completed' : anyFailed ? 'failed' : 'processing',
          phase: allReady ? 'done' : anyFailed ? 'failed' : 'downloading',
          progress: allReady ? 100 : anyFailed ? 0 : 50,
          model,
          // 只留体积可控的记账字段。以前这里把整个上游响应铺进 meta，`url` 形态时
          // 只是一条地址或换一b64 形态（gpt-image / OpenRouter）就是每张图片M的 。
          // base64 落进 `meta_json`——正文2026-09-22 花一整轮清掉上那条1.1GB 库里
          meta: {
            ...(imageResponseMeta(data) as Record<string, unknown>),
            original_prompt: optimized.original,
            optimized_prompt: optimized.optimized,
            optimize_changed: optimized.changed,
            optimize_model: optimized.model,
            optimize_reverted: Boolean(optimized.reverted),
            optimize_metrics: optimized.metrics,
            phase: allReady ? 'done' : anyFailed ? 'failed' : 'downloading',
          },
          error_message: allReady
            ? null
            : anyFailed
              ? assets.find((a) => jobAssetIds.includes(a.id) && a.status === 'failed')
                  ?.error_message || 'Image download failed'
              : null,
          error_code: allReady ? null : anyFailed ? 'IMAGE_ASSET_FAILED' : null,
          error_retryable: anyFailed,
          pending_prompt: null,
          pending_mode: null,
        });
      } catch (err) {
        const failure = generationFailure(err, {
          code: 'IMAGE_GENERATION_FAILED',
          message: '图片生成失败，请稍后重试',
          retryable: true,
        });
        // 三视图对账结论（中继日志里这次有没有计费）随失败记录一起落库：
        // 错误文案已经写明结论，meta 里留结构化字段供以后核对与售后取证据
        const billing = err instanceof AppError ? err.details?.turnaround_billing : undefined;
        if (jobAssetIds.length) await failAssets(jobAssetIds, failure.error_message);
        await patchGeneration(jobId, {
          ...failure,
          ...(billing ? { meta: { turnaround_billing: billing } } : {}),
          model,
          progress: 0,
          pending_prompt: null,
          pending_mode: null,
        });
        console.error(`Image job #${jobId} failed [${failure.error_code}]:`, failure.error_message);
      }
    })();

    if (input.wait_for_completion) {
      await imageJob;
      const finished = await getGeneration(id);
      return finished ? await withAssets(finished) : { id, status: 'failed' as const };
    }
    return started ? await withAssets(started) : { id, status: 'processing' as const };
  } catch (err) {
    const normalized = normalizeError(err, {
      code: 'IMAGE_GENERATION_FAILED',
      message: '图片生成失败，请稍后重试',
      status: 500,
      retryable: true,
    });
    if (pendingAssetIds.length) {
      await failAssets(pendingAssetIds, normalized.message);
    }
    if (id) {
      const updated = await patchGeneration(id, {
        status: 'failed',
        phase: 'failed',
        error_message: normalized.message,
        error_code: normalized.code,
        error_retryable: normalized.retryable,
        model,
        progress: 0,
        pending_prompt: null,
        pending_mode: null,
      });
      return {
        __error: normalized as PublicError,
        generation: updated ? await withAssets(updated) : null,
      };
    }
    throw new AppError(normalized);
  }
}


app.post('/api/storyboard/image', async (req: Request, res: Response) => {
  try {
    const { prompt, image_url, shot_count, reference_count } = req.body ?? {};
    if (typeof prompt !== 'string' || !prompt.trim() || typeof image_url !== 'string' || !image_url.trim()) {
      throw new AppError({ code: 'STORYBOARD_IMAGE_INPUT_REQUIRED', message: '分镜图需要提示词和参考图，请先生成图推提示词', status: 400 });
    }
    if (!Number.isInteger(shot_count) || shot_count < 1 || shot_count > 12 || !Number.isInteger(reference_count) || reference_count < 1 || reference_count > 12) {
      throw new AppError({ code: 'STORYBOARD_IMAGE_COUNT_INVALID', message: '分镜图支持 1–2 个镜头和 1–2 张参考图', status: 400 });
    }
    const engine = resolveTurnaroundEngine('gpt-image-2.5-flare', process.env, await getTurnaroundGptProvider())!;
    if (!engine.baseUrl || !engine.apiKey) {
      throw new AppError({ code: 'STORYBOARD_IMAGE_ENGINE_UNAVAILABLE', message: `供应源「${TURNAROUND_GPT_PROVIDER_NAME}”未配置地址或Key，请在设置中补齐`, status: 400 });
    }
    await materializeInlineMediaFields(req.body);
    const result = await createImageGeneration({
      prompt: prompt.trim(), image_url: req.body.image_url, mode: 'edit',
      n: 1, aspect_ratio: '16:9', resolution: '4k', optimize_prompt: false,
      turnaround_engine: engine,
      storyboard_image: { shot_count, reference_count },
      idempotencyKey: readIdempotencyKey(req), rateLimitKey: clientKey(req),
    });
    if ('__error' in result) {
      const normalized = result.__error as PublicError;
      res.status(normalized.status).json({ ...errorPayload(normalized), generation: result.generation });
      return;
    }
    res.status(202).json(result);
  } catch (error) {
    respondError(res, error, { code: 'STORYBOARD_IMAGE_FAILED', message: '分镜图提交失败，请稍后重试', status: 500 });
  }
});

app.post('/api/generate/image', async (req: Request, res: Response) => {
  await materializeInlineMediaFields(req.body);
  const {
    prompt,
    model,
    n,
    aspect_ratio,
    resolution,
    response_format,
    image_url,
    mode,
    generation_id,
    optimize_prompt,
    loras,
  } = req.body ?? {};

  if (!prompt || typeof prompt !== 'string') {
    respondError(res, new AppError({ code: 'PROMPT_REQUIRED', message: '请输入提示词', status: 400 }), {
      code: 'PROMPT_REQUIRED',
      message: '请输入提示词',
      status: 400,
    });
    return;
  }

  try {
    const result = await createImageGeneration({
      prompt,
      model,
      n,
      aspect_ratio: typeof aspect_ratio === 'string' ? aspect_ratio : undefined,
      resolution: typeof resolution === 'string' ? resolution : undefined,
      response_format: typeof response_format === 'string' ? response_format : undefined,
      image_url: typeof image_url === 'string' ? image_url : undefined,
      mode,
      generation_id,
      optimize_prompt,
      loras,
      idempotencyKey: readIdempotencyKey(req),
      rateLimitKey: clientKey(req),
    });
    if ('__error' in result) {
      const normalized = result.__error as PublicError;
      res
        .status(normalized.status)
        .json({ ...errorPayload(normalized), generation: result.generation });
      return;
    }
    res.status(202).json(result);
  } catch (err) {
    respondError(res, err, {
      code: 'IMAGE_GENERATION_FAILED',
      message: '图片生成失败，请稍后重试',
      status: 500,
      retryable: true,
    });
  }
});

/**
 * 视频生成核心链路（HTTP 路由的agent 工具共用）的
 * 校验 的幂等 段落库 贴202 语义返回已启动任务稍后台优化/提交/轮询链
 * 写AppError 表示未创建任何记录；成功返回 generation（含 pending 资源占位）的
 */
/**
 * 803 的「高质/ 高质」开关只有两档。认 `fast`/`hi_speed`/`高速为 限`quality`/`高：`参
 * 其它值一律当没选——不要因为拼错就把用户的高质请求悄悄降级成
 */
function normalizeSpeedMode(value: unknown): 'fast' | 'quality' | null {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'fast' || raw === 'hi_speed' || raw === 'high_speed' || raw === '高速') return 'fast';
  if (raw === 'quality' || raw === 'high_quality' || raw === '高质') return 'quality';
  return null;
}

async function createVideoGeneration(input: {
  prompt: string;
  model?: string;
  aspect_ratio?: string;
  duration?: unknown;
  seed?: unknown;
  resolution?: string;
  image_url?: string;
  last_frame_url?: string;
  reference_image_urls?: unknown;
  reference_audio_urls?: unknown;
  style_background_reference_index?: unknown;
  character_ids?: unknown;
  longVideoJobId?: string;
  longVideoSegment?: number;
  longVideoAttempt?: number;
  /** Internal character-sheet pipeline snapshot; never accepted from public video input. */
  character_turnaround?: { profile: Awaited<ReturnType<typeof characterProfileService.get>>; language: string; dialogue: string; engine?: string };
  /** Internal MV production brief; bypasses generic H3 rewriting and dialogue repair. */
  mv_prompt_format?: typeof MV_PRODUCTION_FORMAT;
  /** MV constraints restored after model rewriting; never accepted from HTTP input. */
  mv_continuity_instruction?: string;
  /** 内部“续写视频”合同：合图作为补充图片占 <Picture K>（非首帧），文字说明在改写后确定性注入。 */
  continuation?: {
    mode: VideoContinuationMode;
    directive: string;
  };
  /** MV uses only its master slice; character cards contribute identity images. */
  include_character_audio?: boolean;
  /** Frozen evidence from internal long-video jobs; never forwarded from HTTP input. */
  character_context?: { profiles: CharacterSnapshot[]; bindings: CharacterBinding[] };
  video_url?: string;
  /** TiTiM 的 `video_subject_to_replace`：引导视频里要检测 / 替换的主体（英文），默认 person。 */
  video_subject_to_replace?: string;
  mode?: string;
  generation_id?: number | string | null;
  optimize_prompt?: unknown;
  optimize_mode?: string;
  /** 最终提示词散文语言：`auto`（跟随原文）/ `en` / `z。`参*/
  prompt_language?: string;
  regenerate_from_asset_id?: number | string | null;
  style_preset?: string;
  /**
   * 成片后处理（本地 ffmpeg，见 shared/video-post-process.ts）：不重新生成、不产生上游」用户
   * 拆成两个扁平标量而不是一个嵌套对象，是为了让 meta_json 的合并继续走 json_set 原地、新选
   */
  post_process_cinema_grade?: unknown;
  post_process_output_fps?: unknown;
  directing_method_preset?: string;
  directing_method_strength?: string;
  directing_method_shot_reconstruction?: boolean;
  directing_method_narrative_reconstruction?: boolean;
  /** 803 的「高质/ 高质」开关；其它工作流忽略。`fast` 会更快但人脸与细节更糙是*/
  speed_mode?: string;
  idempotencyKey?: string | null;
  /** Optional pre-computed request fingerprint (character turnaround dedupes before building its input). */
  idempotencyFingerprint?: string;
  rateLimitKey: string;
  /**
   * 仅内部「重新提交这次任务」使用：允许在已有记录上重跑一次文生视频任
   * 「基于现有记录继续生成」要求先选源图，是因为那条链路本来就从一张已生成的图，发出
   * 重提不是新动作，它重放的就是当初那次提交，所以不受这条检查约束模
   * 永远不从 HTTP 输入转发这个字段落
   */
  internal_retry?: boolean;
  /**
   * 原地重试的目标版本（`media_assets.id`）。给了就复位这个失败素材并重跑，
   * 不新增版本——重试是同一次提交的重跑，不是又一次提交。只在`/retry` 内部「置页
   */
  retry_asset_id?: number | null;
  /** 仅内部三视图原地重新生成使用：允许复位已下载或排队中的旧视频素材，而非只限 failed。 */
  retry_asset_any_status?: boolean;
}) {
  const idempotencyRequestHash = input.idempotencyKey
    ? (input.idempotencyFingerprint ?? generationRequestFingerprint(input))
    : null;
  if(input.longVideoJobId && !await getAsync('SELECT generation_id FROM long_video_items WHERE job_id=? AND generation_id=?',[input.longVideoJobId,Number(input.generation_id)]))throw new AppError({code:'LONG_VIDEO_ITEM_MISMATCH',message:'长视频 item 归属不匹配',status:409});
  if (input.idempotencyKey) {
    const existing = await findIdempotentGeneration(input.idempotencyKey, idempotencyRequestHash);
    if (existing) return existing;
  }
  let prompt = input.prompt;
  const {
    aspect_ratio,
    duration,
    seed,
    resolution,
    image_url,
    last_frame_url,
    video_url,
    mode,
    generation_id,
    regenerate_from_asset_id,
    style_preset,
  } = input;

  const resolvedModel = resolveMediaModel('video', input.model);
  const upstream = upstreamRequestMeta('video', resolvedModel);

  const resolvedMode: GenerationMode = mode === 'edit' || video_url ? 'edit' : 'generate';
  const videoFamily = detectProviderFamily(capabilityRuntime.video.baseUrl, resolvedModel);
  /**
   * TiTi 角色替换自带替换指令，官方明说按 H3 格式改写反而会伤害效果；
   * 它的提示词是「保留手里的话筒」这类短句，所以这条工作流不走 H3 优化。
   */
  const characterReplace = videoFamily === 'autodl' && isAutoDlCharacterReplaceWorkflow(resolvedModel);
  if (looksLikeLostUnicode(prompt)) throw new AppError({ code: 'PROMPT_ENCODING_INVALID', message: '提示词疑似编码损坏：正文含大量连续问号或替换字符。请恢复 UTF-8 原文后提交，未调用视频。', status: 400 });
  if (videoFamily === 'local-z-image') {
    throw new AppError({
      code: 'LOCAL_Z_IMAGE_VIDEO_UNSUPPORTED',
      message: '本机 z-image 仅提供图片能力，请为视频绑定其他供应源',
      status: 400,
    });
  }
  let referenceImageUrls = Array.isArray(input.reference_image_urls)
    ? input.reference_image_urls.map((value) => String(value || '').trim()).filter(Boolean)
    : [];
  let referenceAudioUrls = Array.isArray(input.reference_audio_urls)
    ? input.reference_audio_urls.map((value) => String(value || '').trim()).filter(Boolean)
    : [];
  const subjectReplace =
    typeof input.video_subject_to_replace === 'string'
      ? input.video_subject_to_replace.trim().replace(/\s+/g, ' ')
      : '';
  let characterContext = input.character_context;
  if (input.character_ids != null) {
    const profiles = await characterProfileService.snapshots(input.character_ids);
    if (profiles.length && (!['autodl', 'minimax'].includes(videoFamily) || image_url || last_frame_url || video_url)) throw new AppError({ code: 'CHARACTER_MODE_UNSUPPORTED', message: '人物原型需要 AutoDL 或 MiniMax H3 的多图音频生成模式，不能与首尾帧或视频编辑混用', status: 400 });
    try {
      const compiled = compileCharacterReferences(profiles, referenceImageUrls, referenceAudioUrls, { includeAudio: input.include_character_audio });
      referenceImageUrls = compiled.imageUrls; referenceAudioUrls = compiled.audioUrls;
      prompt += compiled.directive;
      if (profiles.length) characterContext = { profiles, bindings: compiled.bindings };
    } catch (error) { throw new AppError({ code: 'CHARACTER_REFERENCE_LIMIT', message: (error as Error).message, status: 400 }); }
  }
  if (!characterContext && input.character_ids == null && input.regenerate_from_asset_id != null && input.generation_id != null) {
    const source = await getAsync<{ input_json: string | null }>('SELECT input_json FROM media_assets WHERE id=? AND generation_id=? AND kind=?', [Number(input.regenerate_from_asset_id), Number(input.generation_id), 'video']);
    const sourceInput = parseMetaObject(source?.input_json);
    if (Array.isArray(sourceInput.character_profiles) && sourceInput.character_profiles.length && JSON.stringify(sourceInput.reference_image_urls || []) === JSON.stringify(referenceImageUrls) && JSON.stringify(sourceInput.reference_audio_urls || []) === JSON.stringify(referenceAudioUrls)) {
      const profiles = sourceInput.character_profiles as CharacterSnapshot[];
      const compiled = compileCharacterReferences(profiles, referenceImageUrls, referenceAudioUrls, { includeAudio: input.include_character_audio });
      characterContext = { profiles, bindings: compiled.bindings };
      if (!prompt.includes(compiled.directive.trim())) prompt += compiled.directive;
    }
  }
  const turnaroundEngine = input.character_turnaround?.engine || VIDEO_TURNAROUND_ENGINE;
  const characterMeta = { character_profiles: characterContext?.profiles || [], character_bindings: characterContext?.bindings || [], ...(input.mv_prompt_format ? { mv_prompt_format: input.mv_prompt_format } : {}), ...(input.continuation ? { continuation_mode: input.continuation.mode } : {}), ...(input.character_turnaround ? {
    character_profile_id: input.character_turnaround.profile.id,
    character_turnaround_engine: turnaroundEngine,
    turnaround_engine: turnaroundEngine,
    character_reference: 'image',
    character_video_stage: 'waiting',
    character_video_profile_snapshot: input.character_turnaround.profile,
    character_video_language: input.character_turnaround.language,
    character_video_dialogue: input.character_turnaround.dialogue,
  } : {}) };
  const originalReferenceImageUrls = [...referenceImageUrls];
  const stylePresetId = typeof style_preset === 'string' ? style_preset.trim() : '';
  const styleEnabled = Boolean(stylePresetId);
  let styleSentence = resolveStylePresetSentence(stylePresetId, String(prompt || ''));
  const backgroundIndex = input.style_background_reference_index == null ? null : Number(input.style_background_reference_index);
  if (styleEnabled && (image_url || last_frame_url)) {
    throw new AppError({ code: 'STYLE_BACKGROUND_FRAMES_UNSUPPORTED', message: '镜头质感需要生成背景参考图，不能与首尾帧模式混用', status: 400 });
  }
  if (styleEnabled && backgroundIndex !== null && (!Number.isInteger(backgroundIndex) || backgroundIndex < 0 || backgroundIndex >= (Array.isArray(input.reference_image_urls) ? input.reference_image_urls.length : 0))) {
    throw new AppError({ code: 'STYLE_BACKGROUND_REFERENCE_INVALID', message: '请选择有效的背景参考图', status: 400 });
  }
  if (styleEnabled && backgroundIndex === null && referenceImageUrls.length >= 9) {
    throw new AppError({ code: 'STYLE_BACKGROUND_REFERENCE_LIMIT', message: '镜头质感需要一张背景参考图，请为其保留一个参考图位置', status: 400 });
  }
  const directingMethodPreset =
    input.directing_method_preset == null || input.directing_method_preset === ''
      ? 'none'
      : String(input.directing_method_preset).trim();
  const directingMethodStrength =
    input.directing_method_strength == null || input.directing_method_strength === ''
      ? 'medium'
      : String(input.directing_method_strength).trim();
  const directingMethodShotReconstruction =
    input.directing_method_shot_reconstruction == null ? true : input.directing_method_shot_reconstruction;
  const directingMethodNarrativeReconstruction =
    input.directing_method_narrative_reconstruction == null ? false : input.directing_method_narrative_reconstruction;
  if (typeof directingMethodShotReconstruction !== 'boolean') {
    throw new AppError({ code: 'DIRECTING_METHOD_SHOT_RECONSTRUCTION_INVALID', message: '分镜重构开关格式无效', status: 400 });
  }
  if (typeof directingMethodNarrativeReconstruction !== 'boolean') {
    throw new AppError({ code: 'DIRECTING_METHOD_NARRATIVE_RECONSTRUCTION_INVALID', message: '叙事重构开关格式无效', status: 400 });
  }
  if (!isDirectingMethodPreset(directingMethodPreset)) {
    throw new AppError({ code: 'DIRECTING_METHOD_INVALID', message: '导演方法无效，请重新选择', status: 400 });
  }
  if (!isDirectingMethodStrength(directingMethodStrength)) {
    throw new AppError({ code: 'DIRECTING_METHOD_STRENGTH_INVALID', message: '导演方法力度无效，请重新选择', status: 400 });
  }
  const directingMethod = compileDirectingMethod(directingMethodPreset, directingMethodStrength, {
    shot_reconstruction: directingMethodShotReconstruction,
    narrative_reconstruction: directingMethodNarrativeReconstruction,
  });
  if (style_preset != null && typeof style_preset !== 'string') {
    throw new AppError({ code: 'STYLE_PRESET_INVALID', message: '镜头质感选项格式无效', status: 400 });
  }
  if (stylePresetId && stylePresetId !== 'auto' && !isStylePresetId(stylePresetId)) {
    throw new AppError({ code: 'STYLE_PRESET_UNKNOWN', message: '镜头质感选项不存在，请重新选择', status: 400 });
  }
  if (styleEnabled && (videoFamily !== 'autodl' || resolvedMode !== 'generate')) {
    throw new AppError({ code: 'STYLE_PRESET_UNSUPPORTED', message: '镜头质感目前只支持 AutoDL H3 视频生成', status: 400 });
  }
  // 成片后处理：缺省开关48fps 插帧。字段存在但类型不对时直接拒绝，不静默降级成，闭包
  // 否则用户勾了「插帧」却拿到一条没插帧的视频，且没有任何提示词
  let postProcess: VideoPostProcess;
  try {
    postProcess = validateVideoPostProcess({
      cinemaGrade: input.post_process_cinema_grade ?? false,
      outputFps: input.post_process_output_fps ?? undefined,
    });
  } catch (error) {
    throw new AppError({ code: 'VIDEO_POST_PROCESS_INVALID', message: (error as Error).message, status: 400 });
  }
  const requestedSeed = Number(seed);
  const reusableSeed =
    Number.isSafeInteger(requestedSeed) &&
    requestedSeed >= 1 &&
    requestedSeed < AUTODL_RANDOM_SEED_MAX_EXCLUSIVE
      ? requestedSeed
      : null;
  const autoDlSeed =
    videoFamily === 'autodl' &&
    resolvedMode === 'generate' &&
    (referenceImageUrls.length > 0 || referenceAudioUrls.length > 0 || styleEnabled)
      ? reusableSeed ?? randomInt(1, AUTODL_RANDOM_SEED_MAX_EXCLUSIVE)
      : null;
  const requestedOptimizeMode = String(
    input.optimize_mode || (videoFamily === 'autodl' && resolvedMode === 'generate' ? 'h3_style' : 'legacy'),
  ).trim() as PromptOptimizeMode;
  // 最终提示词语言：`auto` 跟随源提示（旧行为），`en` / `zh` 是用户的显式、盖被
  // 它只改散文语言，机器可读标签永远英文；分镜计划、写手、语言守卫三处共用这个值得
  const promptLanguageRaw =
    input.prompt_language == null || input.prompt_language === ''
      ? 'auto'
      : String(input.prompt_language).trim().toLowerCase();
  if (!isH3PromptLanguage(promptLanguageRaw)) {
    throw new AppError({
      code: 'PROMPT_LANGUAGE_INVALID',
      message: '提示词语言无效，请选择「跟随原文」「英文」或「中文」',
      status: 400,
    });
  }
  const promptLanguageChoice: H3PromptLanguage = promptLanguageRaw;
  // 人物原型的谁在第几张图、第几条声音"是已经固定的绑定未只是H3 结构改写能同一
  // 保留绑定和把剧本变成 H3；旧版优化会把中文绑定段落当普通散文改写掉，因此人物
  // 请求只在 AutoDL 的成的H3 策略下开启优化，其余组合沿用确定性的原剧本路径的
  const characterReferences: H3CharacterReference[] = (characterContext?.profiles || []).map((profile) => {
    const binding = characterContext?.bindings?.find((item) => item.id === profile.id);
    return {
      name: profile.name,
      description: profile.description,
      ...(binding?.imageNumber ? { imageNumber: binding.imageNumber } : {}),
      ...(binding?.imageNumbers?.length ? { imageNumbers: binding.imageNumbers } : {}),
      ...(binding?.audioNumber ? { audioNumber: binding.audioNumber } : {}),
    };
  });
  const optimizeRequested = !input.mv_prompt_format && input.optimize_prompt !== false && input.optimize_prompt !== 'false';
  const characterOptimizeSupported =
    !characterReferences.length ||
    (videoFamily === 'autodl' && resolvedMode === 'generate' && !characterReplace);
  if (characterReferences.length && optimizeRequested && characterOptimizeSupported && requestedOptimizeMode === 'legacy') {
    throw new AppError({
      code: 'CHARACTER_OPTIMIZE_MODE_UNSUPPORTED',
      message: '人物原型需要把身份绑定编进 H3 结构，旧版优化会改写掉人物对应关系，请选择模仿 H3',
      status: 400,
    });
  }
  const shouldOptimize = characterOptimizeSupported && optimizeRequested && !characterReplace;
  const characterOptimizeNotice =
    characterReferences.length && optimizeRequested && !characterOptimizeSupported
      ? '人物原型需要 H3 结构优化；当前视频模式按原剧本提交，人物身份绑定不经写改写'
      : null;
  if (shouldOptimize && !PROMPT_OPTIMIZE_MODES.has(requestedOptimizeMode)) {
    throw new AppError({
      code: 'PROMPT_OPTIMIZE_MODE_INVALID',
      message: '提示词优化方式无效，请选择模仿 H3 或旧版优化',
      status: 400,
    });
  }
  if (styleEnabled && (!shouldOptimize || requestedOptimizeMode !== 'h3_style')) {
    throw new AppError({
      code: 'STYLE_PRESET_UNSUPPORTED',
      message: '镜头质感需要开启优化并选择模仿 H3',
      status: 400,
    });
  }
  if (
    shouldOptimize &&
    requestedOptimizeMode !== 'legacy' &&
    (videoFamily !== 'autodl' || resolvedMode !== 'generate')
  ) {
    throw new AppError({
      code: 'PROMPT_OPTIMIZE_MODE_UNSUPPORTED',
      message: '官方 H3 付费模型 H3 仅用于 AutoDL 视频生成，请选择旧版优化',
      status: 400,
    });
  }
  // 语言选择只对 H3 结构改写有意义：旧版优化与其他视频源没有写手可约束，
  // 静默忽略会让用户以为自己选了英文却拿到中文件靃6示0里
  if (
    !input.mv_prompt_format &&
    promptLanguageChoice !== 'auto' &&
    (!shouldOptimize ||
      requestedOptimizeMode === 'legacy' ||
      videoFamily !== 'autodl' ||
      resolvedMode !== 'generate')
  ) {
    throw new AppError({
      code: 'PROMPT_LANGUAGE_UNSUPPORTED',
      message: '提示词语言只在 AutoDL 付费模型「H3」优化中可用，请开启优化并选择模仿 H3',
      status: 400,
    });
  }
  if (
    directingMethod &&
    (!shouldOptimize ||
      requestedOptimizeMode === 'legacy' ||
      videoFamily !== 'autodl' ||
      resolvedMode !== 'generate')
  ) {
    throw new AppError({
      code: 'DIRECTING_METHOD_UNSUPPORTED',
      message: '导演方法只在 AutoDL H3 提示词优化中可用，请开启优化并选择模仿 H3',
      status: 400,
    });
  }
  let regenerationAsset: AssetRow | null = null;
  if (regenerate_from_asset_id != null && regenerate_from_asset_id !== '') {
    const regenerationAssetId = Number(regenerate_from_asset_id);
    const genId = Number(generation_id);
    if (!Number.isInteger(regenerationAssetId) || !Number.isInteger(genId)) {
      throw new AppError({
        code: 'VIDEO_REGENERATE_SOURCE_INVALID',
        message: '重新生成来源无效，请刷新详情页后重试',
        status: 400,
      });
    }
    regenerationAsset =
      (await getAsync<AssetRow>(
        'SELECT * FROM media_assets WHERE id = ? AND generation_id = ? AND kind = ?',
        [regenerationAssetId, genId, 'video'],
      )) || null;
    if (!regenerationAsset) {
      throw new AppError({
        code: 'VIDEO_REGENERATE_SOURCE_NOT_FOUND',
        message: '找不到要重新生成的视频，请刷新详情页后重试',
        status: 404,
      });
    }
  }

  if (
    generation_id != null &&
    generation_id !== '' &&
    resolvedMode === 'generate' &&
    !image_url &&
    !(STRUCTURED_VIDEO_FAMILIES.has(videoFamily) && referenceImageUrls.length > 0) &&
    !regenerationAsset && !input.longVideoJobId && !input.internal_retry
  ) {
    throw new AppError({
      code: 'VIDEO_SOURCE_IMAGE_REQUIRED',
      message: '基于现有记录生成视频时，请先选择一张已生成成功的物品图',
      status: 400,
    });
  }

  if (input.reference_image_urls != null && !Array.isArray(input.reference_image_urls)) {
    throw new AppError({ code: 'REFERENCE_IMAGES_INVALID', message: '多图参考必须使用图片 URL 数组', status: 400 });
  }
  if (input.reference_audio_urls != null && !Array.isArray(input.reference_audio_urls)) {
    throw new AppError({ code: 'REFERENCE_AUDIO_INVALID', message: '参考音频必须使用 URL 数组', status: 400 });
  }
  if (
    !STRUCTURED_VIDEO_FAMILIES.has(videoFamily) &&
    (last_frame_url || referenceImageUrls.length > 0 || referenceAudioUrls.length > 0)
  ) {
    throw new AppError({
      code: 'PROVIDER_VIDEO_INPUT_UNSUPPORTED',
      message: '当前视频供应源不支持首尾帧或多图参考，请切换到 AutoDL.Art 或 MiniMax 官方 H3',
      status: 400,
    });
  }

  let preflightWorkflowId: string | undefined;
  if (videoFamily === 'autodl' && isAutoDlCharacterReplaceWorkflow(resolvedModel)) {
    // 角色替换是编辑型工作流：参数（角色图 1–9 张 / 引导视频 / 5–25 秒 / 横竖 / 追踪对象）
    // 在落库前先验一遍。公网地址也在这里挡：本机与内网地址上游拉不到，没必要先建任务再失败。
    const rawVideoUrl = video_url ? String(video_url) : '';
    if (
      /^https?:\/\//i.test(rawVideoUrl) &&
      !isLocalMediaUrl(rawVideoUrl) &&
      !miniMaxBaseVideoUrlIsPublic(rawVideoUrl)
    ) {
      throw new AppError({
        code: 'AUTODL_TITI_VIDEO_NOT_PUBLIC',
        message: 'AutoDL 拉不到本机 / 内网地址，请改用公网直链或「选择本地视频」上传',
        status: 400,
        retryable: false,
      });
    }
    const preflight = adaptVideoStart('autodl', {
      prompt,
      model: resolvedModel,
      mode: 'edit',
      aspect_ratio: aspect_ratio || null,
      resolution: resolution || null,
      duration: duration != null ? Number(duration) : null,
      imageUrl: image_url ? String(image_url) : null,
      videoUrl: video_url ? String(video_url) : null,
      lastFrameUrl: last_frame_url ? String(last_frame_url) : null,
      referenceImageUrls,
      referenceAudioUrls,
      subjectReplace: subjectReplace || null,
    });
    preflightWorkflowId = preflight.workflowId;
  }
  if (videoFamily === 'autodl' && resolvedMode === 'generate') {
    // Preflight only validates the inputs; keep the resolved workflow id, not
    // the whole adapted request (whose body carries base64 reference media).
    adaptVideoStart(videoFamily, {
      prompt,
      model: resolvedModel,
      mode: 'generate',
      aspect_ratio: aspect_ratio || null,
      resolution: resolution || null,
      duration: duration != null ? Number(duration) : null,
      imageUrl: image_url ? String(image_url) : null,
      lastFrameUrl: last_frame_url ? String(last_frame_url) : null,
      referenceImageUrls: styleEnabled && !referenceImageUrls.length ? ['style-background-placeholder'] : referenceImageUrls,
      referenceAudioUrls,
      seed: autoDlSeed,
    });
    preflightWorkflowId = undefined; // set below via second call
  }
  if (videoFamily === 'autodl' && resolvedMode === 'generate') {
    const preflight = adaptVideoStart(videoFamily, {
      prompt,
      model: resolvedModel,
      mode: 'generate',
      aspect_ratio: aspect_ratio || null,
      resolution: resolution || null,
      duration: duration != null ? Number(duration) : null,
      imageUrl: image_url ? String(image_url) : null,
      lastFrameUrl: last_frame_url ? String(last_frame_url) : null,
      referenceImageUrls: styleEnabled && !referenceImageUrls.length ? ['style-background-placeholder'] : referenceImageUrls,
      referenceAudioUrls,
      seed: autoDlSeed,
    });
    preflightWorkflowId = preflight.workflowId;
  } else if (
    (videoFamily === 'minimax' || videoFamily === 'apiaw' || videoFamily === 'goanyai') &&
    resolvedMode === 'generate'
  ) {
    // MiniMax 官方与 Wan3、GoAnyAI 同样在后台任务里才落库，入参必须先在这里挡住的
    adaptVideoStart(videoFamily, {
      prompt,
      model: resolvedModel,
      mode: 'generate',
      aspect_ratio: aspect_ratio || null,
      resolution: resolution || null,
      duration: duration != null ? Number(duration) : null,
      imageUrl: image_url ? String(image_url) : null,
      lastFrameUrl: last_frame_url ? String(last_frame_url) : null,
      referenceImageUrls,
      referenceAudioUrls,
    });
  }

  assertVideoEditSupported(
    videoFamily,
    resolvedMode,
    video_url ? String(video_url) : undefined,
    resolvedModel,
  );

  let id = 0;
  let pendingAssetIds: number[] = [];
  try {
    const idempotencyKey = input.idempotencyKey ?? null;
    const duplicate = await findIdempotentGeneration(idempotencyKey, idempotencyRequestHash);
    if (duplicate) return duplicate;
    enforceGenerateRateLimitForKey(input.rateLimitKey);
    const resolved = await resolveGenerationId({
      generation_id,
      type: 'video',
      mode: resolvedMode,
      prompt,
      model: resolvedModel,
      aspect_ratio,
      resolution,
      duration: duration != null ? Number(duration) : null,
      n: 1,
      meta: {
        image_url,
        last_frame_url,
        reference_image_urls: referenceImageUrls,
        reference_audio_urls: referenceAudioUrls,
        ...characterMeta,
        seed: autoDlSeed,
        video_url,
        video_subject_to_replace: subjectReplace || null,
        action: resolvedMode,
        optimize_prompt: shouldOptimize,
        optimize_mode: shouldOptimize ? requestedOptimizeMode : null,
        // 「重新提交这次任务」要认的是当时要的优化方式，不是这一轮优化是否成功：
        // optimize_mode 在优化失靃6示0被回退时会被改写成 null，只看它会把重提降级成不优化失
        requested_optimize_prompt: shouldOptimize,
        requested_optimize_mode: shouldOptimize ? requestedOptimizeMode : null,
        content_prompt: prompt,
        style_preset: stylePresetId || null,
        ...(styleEnabled ? { style_background_input_reference_image_urls: originalReferenceImageUrls, style_background_reference_index: backgroundIndex } : {}),
        prompt_language: promptLanguageChoice,
        style_prompt: styleSentence || null,
        post_process_cinema_grade: postProcess.cinemaGrade,
        post_process_output_fps: postProcess.outputFps,
        video_speed_mode: normalizeSpeedMode(input.speed_mode),
        directing_method_preset: directingMethod?.preset || null,
        directing_method_strength: directingMethod?.strength || null,
        directing_method_shot_reconstruction: directingMethod?.reconstruction.shot_reconstruction ?? null,
        directing_method_narrative_reconstruction: directingMethod?.reconstruction.narrative_reconstruction ?? null,
        directing_method_ir: directingMethod?.ir || null,
        directing_method_directive: directingMethod?.directive || null,
        regenerate_from_asset_id: regenerationAsset?.id || null,
        phase: shouldOptimize ? 'optimizing' : 'queued',
        upstream_request: upstream,
      },
    });
    id = resolved.id;
    await saveIdempotencyKey(idempotencyKey, id, idempotencyRequestHash);

    pendingAssetIds = await createPendingAssets({
      generation_id: id,
      kind: 'video',
      count: 1,
      prompt: resolved.actionPrompt || prompt,
      mode: resolved.actionMode || resolvedMode,
      duration_sec: duration != null ? Number(duration) : null,
      reuse_asset_id: input.retry_asset_id ?? null,
      allow_non_failed_reuse: input.retry_asset_any_status === true,
    });

    for(const assetId of pendingAssetIds)await patchAsset(assetId,{phase:shouldOptimize?'optimizing':'submitting',progress:0});
    if(input.longVideoJobId&&input.idempotencyKey){
      const assetId=pendingAssetIds[0];
      await runAsync('INSERT OR IGNORE INTO long_video_attempts VALUES (?,?,?,?,?,?)',[input.idempotencyKey,input.longVideoJobId,id,assetId,input.longVideoSegment,input.longVideoAttempt]);
      await runAsync("INSERT OR IGNORE INTO long_video_asset_links(asset_id,job_id,role,segment_index,attempt,source_generation_id) VALUES (?,?,'segment',?,?,?)",[assetId,input.longVideoJobId,input.longVideoSegment,input.longVideoAttempt,id]);
    }
    const early = await patchGeneration(id, {
      status: 'processing',
      phase: shouldOptimize ? 'optimizing' : 'submitting',
      progress: 0,
      model: resolvedModel,
      error_message: null,
      error_code: null,
      error_retryable: false,
      pending_prompt: resolved.actionPrompt || prompt,
      pending_mode: resolved.actionMode || resolvedMode,
      meta: {
        image_url,
        last_frame_url,
        reference_image_urls: referenceImageUrls,
        reference_audio_urls: referenceAudioUrls,
        ...characterMeta,
        seed: autoDlSeed,
        video_url,
        video_subject_to_replace: subjectReplace || null,
        action: resolvedMode,
        phase: shouldOptimize ? 'optimizing' : 'submitting',
        original_prompt: resolved.actionPrompt || prompt,
        optimize_prompt: shouldOptimize,
        optimize_mode: shouldOptimize ? requestedOptimizeMode : null,
        requested_optimize_prompt: shouldOptimize,
        requested_optimize_mode: shouldOptimize ? requestedOptimizeMode : null,
        content_prompt: resolved.actionPrompt || prompt,
        style_preset: stylePresetId || null,
        ...(styleEnabled ? { style_background_input_reference_image_urls: originalReferenceImageUrls, style_background_reference_index: backgroundIndex } : {}),
        prompt_language: promptLanguageChoice,
        style_prompt: styleSentence || null,
        post_process_cinema_grade: postProcess.cinemaGrade,
        post_process_output_fps: postProcess.outputFps,
        video_speed_mode: normalizeSpeedMode(input.speed_mode),
        directing_method_preset: directingMethod?.preset || null,
        directing_method_strength: directingMethod?.strength || null,
        directing_method_shot_reconstruction: directingMethod?.reconstruction.shot_reconstruction ?? null,
        directing_method_narrative_reconstruction: directingMethod?.reconstruction.narrative_reconstruction ?? null,
        directing_method_ir: directingMethod?.ir || null,
        directing_method_directive: directingMethod?.directive || null,
        regenerate_from_asset_id: regenerationAsset?.id || null,
        upstream_request: upstream,
      },
    });

    const contentPrompt = resolved.actionPrompt || prompt;
    const actionPrompt = contentPrompt;
    const actionMode = resolved.actionMode || resolvedMode;
    const jobId = id;
    const jobAssetIds = [...pendingAssetIds];

    void (async () => {
      try {
        if (styleEnabled) {
          const sourceBackground = backgroundIndex === null ? undefined : referenceImageUrls[backgroundIndex];
          let sceneDescription = String(input.prompt || '');
          if (stylePresetId === 'auto') {
            const analysis = await requestChatOptimizedPrompt({
              system: [
                'You translate a user request into an image-generation prompt for the environment of a video scene. Return only JSON: {"style":"...","scene":"..."}, with nonempty English strings.',
                'First resolve the MAIN KEY: the requested imaging tradition, medium, production era, region, genre, named work, camera or film stock. Combine compatible keys and give explicit user visual details priority. The story period is separate: a 1970s Hong Kong Republican-era kung fu film has 1970s Hong Kong cinematography and Republican-era scenery. A palace or historical costume alone does not imply a vintage film.',
                'Write style as a ready-to-use visual direction, roughly 60–120 words when a key is provided. Start with a frame from the requested kind of film, television programme or home recording, preserving the key. Then describe a coherent, recognizable image: how much spatial detail survives and how edges resolve, color reproduction, tonal range including shadow density and highlight roll-off, lighting practice, and grain or electronic texture. State the strength of each effect concretely, for example "fine detail is lost and edges bloom slightly", "blacks are lifted and milky", "highlights gently blown", "visible grain across the frame". Do not soften every attribute with visible, subtle, mild, restrained, gentle or modest: the image model reads those as instructions to change nothing. Choose only characteristics relevant to this key. End with a short Avoid clause targeting the main competing aesthetic. Do not merely repeat the key or use vague words like cinematic, nostalgic, high quality or retro as the explanation.',
                'Compose like a frame grabbed from the finished film, not a postcard or a travel photograph: ordinary, slightly off-centre framing, a believable working set, and no symmetrical showcase view, no wide-angle hero establishing shot, and no glossy architectural beauty shot unless the source explicitly asks for one.',
                'Use these distinctions, not a universal aged-film filter: 1960s–1970s color narrative film typically has lost fine detail with slight edge bloom, faded and uneven photochemical color, low contrast with lifted milky blacks and gently blown highlights, direct set or daylight exposure, visible fine grain and mild print texture. 1970s Hong Kong kung fu cinema can have practical sets, broad readable staging, direct studio or daylight illumination and photochemical color, without modern fantasy lighting. 1990s television drama should read as a broadcast drama frame, with restrained spatial detail, video color and straightforward studio/location lighting where appropriate. A 2000s home VHS recording should read as consumer camcorder footage, with limited chroma detail, slight color bleed, video noise and ordinary available light, rather than film grain. A named film stock controls color, tonal response and grain; it does not automatically imply old scenery, damaged prints or VHS. Do not invent technical specifications for an unfamiliar stock name; preserve the name and rely on supported visual instructions.',
                'Keep the scene lighting physically consistent with the requested time, place and weather. A style key does not force every scene to be brown, dark, desaturated or softly lit. Do not add scratches, timestamps, borders, heavy damage or extreme blur unless requested. If no style key is supported, use a natural scene-appropriate photographic look.',
                'Write scene as the actual environment needed for the script: location, story period if specified, time, weather, relevant props and spatial relationships. Retain environmental evidence of actions, such as a slightly open door, but omit all people and their actions. Do not invent a new location to illustrate the genre. Do not turn an ordinary room into a grand set. Do not change the time of day, weather or season the script states; when it states neither, use plain neutral daylight or the practical light the location implies, never rain, overcast, fog or dusk added as decoration, and never add props that imply a different place or era. A reference image may be passed separately to the image generator; you have not seen it.',
              ].join('\n'),
              user: String(input.prompt || ''),
              temperature: 0.2,
              label: '镜头质感·场景分析',
            });
            let parsed: Record<string, unknown>;
            try { parsed = extractJsonObject(analysis.prompt); }
            catch { throw new AppError({ code: 'STYLE_BACKGROUND_ANALYSIS_INVALID', message: '镜头质感场景分析结果无效，未提交视频', status: 502, retryable: true }); }
            styleSentence = typeof parsed.style === 'string' ? parsed.style.trim() : '';
            sceneDescription = typeof parsed.scene === 'string' ? parsed.scene.trim() : '';
            if (!styleSentence || !sceneDescription) throw new AppError({ code: 'STYLE_BACKGROUND_ANALYSIS_INVALID', message: '镜头质感场景分析缺少风格或场景，未提交视频', status: 502, retryable: true });
            await patchGeneration(jobId, { meta: { style_prompt: styleSentence, style_background_scene: sceneDescription } });
          }
          const backgroundPrompt = `Visual direction: ${styleSentence}\n\nScene environment: ${sceneDescription}\n\nCreate one background-only frame that looks captured in the visual medium described above. Apply that look throughout the image, including detail, color, lighting and surface rendering. Leave the environment empty of people, with usable space for the scripted action. No text, subtitles or watermarks. If a reference image is provided, preserve its environment layout and camera composition while applying the requested visual direction.`;
          const imageModel = resolveMediaModel('image', undefined);
          const imageFamily = detectProviderFamily(capabilityRuntime.image.baseUrl, imageModel);
          const requestBackground = (mode: 'generate' | 'edit') =>
            requestImageFromUpstream({
              prompt: backgroundPrompt,
              mode,
              imageUrl: sourceBackground,
              family: imageFamily,
              model: imageModel,
              count: 1,
              responseFormat: 'url',
              aspectRatio: aspect_ratio || '16:9',
              resolution: null,
            });
          let imageData: { data?: Array<{ url?: string | null; b64_json?: string | null; mime_type?: string | null; media_type?: string | null }> };
          let usedFallback = false;
          if (sourceBackground) {
            try {
              imageData = await requestBackground('edit');
              if (!imageData.data?.length) throw new Error('图片编辑未返回任何图片');
            } catch (editError) {
              // 中转站不保证每种模型都开了编辑口。重绘只是增强，不该让整条视频失败：
              // 记下原因，退回按场景描述重新生成一张背景。
              usedFallback = true;
              console.warn('[style-background] 参考图重绘失败，改为重新生成:', editError instanceof Error ? editError.message : editError);
              await patchGeneration(jobId, { meta: { style_background_edit_error: editError instanceof Error ? editError.message : String(editError) } });
              imageData = await requestBackground('generate');
            }
          } else {
            imageData = await requestBackground('generate');
          }
          const imageItem = imageData.data?.[0];
          const remoteImage = imageItem?.url || (imageItem?.b64_json ? `data:${imageItem.mime_type || imageItem.media_type || 'image/png'};base64,${imageItem.b64_json}` : '');
          if (!remoteImage) throw new AppError({ code: 'STYLE_BACKGROUND_GENERATION_FAILED', message: '镜头质感背景图生成失败，未提交视频', status: 502, retryable: true });
          const backgroundAssetId = await saveRemoteAsset(jobId, 'image', remoteImage, await nextSortOrder(jobId), { prompt: backgroundPrompt, mode: 'style-background' });
          const backgroundAsset = (await getAssets(jobId)).find((asset) => asset.id === backgroundAssetId);
          if (!backgroundAsset?.local_path || backgroundAsset.status !== 'ready') throw new AppError({ code: 'STYLE_BACKGROUND_GENERATION_FAILED', message: '镜头质感背景图生成失败，未提交视频', status: 502, retryable: true });
          const generatedBackground = `/media/${backgroundAsset.local_path}`;
          if (backgroundIndex === null) referenceImageUrls.push(generatedBackground);
          else referenceImageUrls[backgroundIndex] = generatedBackground;
          await patchGeneration(jobId, { meta: { reference_image_urls: referenceImageUrls, style_background_asset_id: backgroundAssetId, style_background_source: sourceBackground || null, style_background_reference_index: backgroundIndex, style_background_edit_fallback: usedFallback } });
        }
        let resolvedAutoDlImageUrl: string | undefined;
        let resolvedAutoDlLastFrameUrl: string | undefined;
        let resolvedAutoDlReferenceImageUrls: string[] = [];
        let resolvedAutoDlReferenceAudioUrls: string[] = [];
        if (
          STRUCTURED_VIDEO_FAMILIES.has(videoFamily) &&
          (resolvedMode === 'generate' ||
            videoFamily === 'goanyai' ||
            (videoFamily === 'autodl' && isAutoDlCharacterReplaceWorkflow(resolvedModel)))
        ) {
          const referenceProvider =
            videoFamily === 'apiaw' ? 'apiaw' : videoFamily === 'goanyai' ? 'goanyai' : 'autodl';
          if (image_url) resolvedAutoDlImageUrl = await resolveReferenceImageInput(String(image_url), referenceProvider);
          if (last_frame_url) {
            resolvedAutoDlLastFrameUrl = await resolveReferenceImageInput(String(last_frame_url), referenceProvider);
          }
          resolvedAutoDlReferenceImageUrls = await Promise.all(
            referenceImageUrls.map((value) => resolveReferenceImageInput(value, referenceProvider)),
          );
          resolvedAutoDlReferenceAudioUrls = await Promise.all(
            referenceAudioUrls.map((value) => resolveReferenceAudioInput(value, referenceProvider)),
          );
        }

        // 人物档案与剧情分开：确定性回退保留附录，H3 编译只读纯剧本与结构化人物、料。
        const scriptPrompt = h3CharacterScript(actionPrompt, characterReferences) + (styleSentence
          ? `\n\nUse <Picture ${backgroundIndex === null ? referenceImageUrls.length : backgroundIndex + 1}> as the scene and visual-style reference, not as a character.`
          : '');
        const h3Context: MiniMaxH3ContextInput = {
          prompt: scriptPrompt,
          duration: duration != null ? Number(duration) : null,
          ratio: aspect_ratio || null,
          imageUrl: resolvedAutoDlImageUrl || null,
          lastFrameUrl: resolvedAutoDlLastFrameUrl || null,
          referenceImageUrls: resolvedAutoDlReferenceImageUrls,
          referenceAudioUrls: resolvedAutoDlReferenceAudioUrls,
          ...(styleSentence ? { sceneReferenceIndex: backgroundIndex ?? referenceImageUrls.length - 1 } : {}),
        };
        const optimized = await optimizePromptForMedia({
          prompt: shouldOptimize ? scriptPrompt : actionPrompt,
          kind: 'video',
          mode: resolvedMode,
          enabled: shouldOptimize,
          strategy: requestedOptimizeMode,
          directingMethod,
          styleSentence: styleSentence || null,
          minimaxH3Context:
            videoFamily === 'autodl' && resolvedMode === 'generate'
              ? h3Context
              : undefined,
          characters: characterReferences,
          promptLanguage: promptLanguageChoice,
        });
        const deterministicPrompt = ensureStyleLead(contentPrompt, styleSentence);
        /**
         * Subject 主表一旦冻结，任何一次模型改写之后都要重新装配：模型可以改正文
         * 与镜头，但不再改写`<Subject N>` / `<Picture N>` / `<Audio N>` 的定义与保留
         * 关系。这样“人物绑定丢掉向补写 向补不回来退回原始剧本”的死循环就不会再出现有
         */
        const subjectManifest = optimized.subjectManifest || null;
        const bindingCharacters = subjectManifest
          ? characterReferences.filter((character) => character.imageNumber)
          : characterReferences;
        let optimizeApplied = shouldOptimize && !optimized.reverted;
        let optimizeWarning = optimized.warning || characterOptimizeNotice || null;
        const withSubjects = (value: string) => {
          if (!subjectManifest) return value;
          const applied = applyH3SubjectManifest({
            prompt: value,
            manifest: subjectManifest,
            sourcePrompt: contentPrompt,
            proseLanguage: promptLanguageChoice,
            masterSong: Boolean(input.mv_continuity_instruction),
          });
          if (applied.warning) {
            optimizeWarning = [optimizeWarning, applied.warning].filter(Boolean).join('、') || null;
          }
          return applied.prompt;
        };
        let styledPrompt = withSubjects(ensureStyleLead(optimized.optimized, styleSentence));
        // 主表模式下绑定由装配器保证（定义与保留分析每次重写都重新渲染），旧的
        // “漏标签 绑定向补写 向补不回来退回确定性剧本”这条链不再参与，避免白花一次
        // 调用、也避免把已经合格的装配稿判成绑定」败时
        if (shouldOptimize && bindingCharacters.length && !subjectManifest) {
          const guarded = await ensureH3CharacterBindings({
            prompt: styledPrompt,
            fallbackPrompt: subjectManifest ? styledPrompt : deterministicPrompt,
            characters: bindingCharacters,
            kind: 'video',
            mode: resolvedMode,
            context: h3Context,
            styleSentence: styleSentence || null,
          });
          styledPrompt = subjectManifest ? withSubjects(guarded.prompt) : guarded.prompt;
          if (guarded.reverted) optimizeApplied = false;
          optimizeWarning = [optimizeWarning, guarded.warning].filter(Boolean).join('、') || null;
        }
        let finalPrompt = styledPrompt;
        let dialogueRepairMeta: Record<string, unknown> | null = null;
        const dialogueSource = dialogueSourceFromPlan(contentPrompt, optimized.shotPlan);
        if (!input.mv_prompt_format && ['autodl', 'minimax'].includes(videoFamily)) {
          const dialogue = await repairH3DialoguePolicy(dialogueSource, styledPrompt, characterContext?.profiles || [], async messages => {
            const result = await requestChatOptimizedPrompt({
              ...messages, maxTokens: h3StyleMaxTokens(styledPrompt), temperature: 0.1, label: 'H3 对白修复',
            });
            return cleanOptimizedPrompt(result.prompt, contentPrompt);
          }, optimized.shotPlan);
          if (dialogue.warning) optimizeWarning = [optimizeWarning, dialogue.warning].filter(Boolean).join('、');
          finalPrompt = withSubjects(ensureStyleLead(dialogue.prompt, styleSentence));
          if (dialogue.method === 'source') {
            // 对白修复回退到原剧本时带回的是用户故事，不是 H3 结构化432 实测）的
            // 先按原有格式修复合同把它拉回章节结构；实在拉不回就保留仍带结构的
            // 优化稿并记警告，绝不把没有章分镜头/切点的正文交给上游调
            optimizeApplied = false;
            const structured = await repairH3StructureAfterDialogueFallback({
              source: contentPrompt,
              prompt: dialogue.prompt,
              structuredFallback: styledPrompt,
              kind: 'video',
              mode: resolvedMode,
              context: h3Context,
              characters: characterReferences,
              styleSentence: styleSentence || null,
            });
            finalPrompt = withSubjects(structured.prompt);
            optimizeWarning = [optimizeWarning, structured.warning].filter(Boolean).join('、') || null;
          }
          if (dialogue.method !== 'none' || dialogue.warning) {
            dialogueRepairMeta = { method: dialogue.method, diagnosis: dialogue.diagnosis, warning: dialogue.warning };
          }
        }
        if (shouldOptimize && bindingCharacters.length && !subjectManifest && finalPrompt !== styledPrompt) {
          const guarded = await ensureH3CharacterBindings({
            prompt: finalPrompt,
            fallbackPrompt: styledPrompt,
            characters: bindingCharacters,
            kind: 'video',
            mode: resolvedMode,
            context: h3Context,
            styleSentence: styleSentence || null,
          });
          try {
            // 最后的人物补写同样不能撤销已经修好的对白；这里只做确定性检查，不再请求模型的
            finalPrompt = withSubjects(withH3DialoguePolicy(dialogueSource, guarded.prompt, characterReferences));
            optimizeWarning = [optimizeWarning, guarded.warning].filter(Boolean).join('、') || null;
          } catch {
            optimizeWarning = [optimizeWarning, guarded.warning, '对白修复后的人物补写改变了原对白，已保留对白修复稿'].filter(Boolean).join('、');
          }
        }
        // The writer may omit prose constraints; restore the MV boundary contract
        // after all model-based rewrites, before persisting and submitting it.
        if (input.mv_continuity_instruction) {
          finalPrompt += `\n\n${input.mv_continuity_instruction}`;
        }
        if (input.continuation?.directive) {
          finalPrompt += `\n\n${input.continuation.directive}`;
        }
        const dialogueMeta = {
          dialogue_repair: dialogueRepairMeta,
          optimize_rejected_prompt: dialogueRepairMeta ? styledPrompt : null,
          dialogue_mismatch: null,
        };

        for (const assetId of jobAssetIds) {
          await patchAsset(assetId, {
            prompt: finalPrompt,
            original_prompt: contentPrompt,
            phase: 'submitting',
            optimize_mode: optimizeApplied ? requestedOptimizeMode : null,
            optimize_provider: optimized.provider,
            input_json: JSON.stringify({
              mode: resolvedMode,
              model: resolvedModel,
              workflow_id: preflightWorkflowId ?? null,
              ...dialogueMeta,
              upstream_request: upstream,
              ...(input.longVideoJobId?{long_video_job_id:input.longVideoJobId,long_video_segment:input.longVideoSegment,long_video_attempt:input.longVideoAttempt}:{}),
              aspect_ratio: aspect_ratio || null,
              resolution: resolution || null,
              duration: duration != null ? Number(duration) : null,
              image_url: image_url || null,
              last_frame_url: last_frame_url || null,
              reference_image_urls: referenceImageUrls,
              reference_audio_urls: referenceAudioUrls,
        ...characterMeta,
              content_prompt: contentPrompt,
              style_preset: stylePresetId || null,
        ...(styleEnabled ? { style_background_input_reference_image_urls: originalReferenceImageUrls, style_background_reference_index: backgroundIndex } : {}),
              prompt_language: promptLanguageChoice,
              style_prompt: styleSentence || null,
              post_process_cinema_grade: postProcess.cinemaGrade,
              post_process_output_fps: postProcess.outputFps,
              video_speed_mode: normalizeSpeedMode(input.speed_mode),
              directing_method_preset: directingMethod?.preset || null,
              directing_method_strength: directingMethod?.strength || null,
              directing_method_shot_reconstruction: directingMethod?.reconstruction.shot_reconstruction ?? null,
              directing_method_narrative_reconstruction: directingMethod?.reconstruction.narrative_reconstruction ?? null,
              directing_method_ir: directingMethod?.ir || null,
              directing_method_directive: directingMethod?.directive || null,
              seed: autoDlSeed,
              video_url: video_url || null,
              video_subject_to_replace: subjectReplace || null,
              requested_optimize_prompt: shouldOptimize,
              requested_optimize_mode: shouldOptimize ? requestedOptimizeMode : null,
              optimize_warning: optimizeWarning,
              shot_plan: optimized.shotPlan || null,
              subject_manifest: optimized.subjectManifest ? serializeH3SubjectManifest(optimized.subjectManifest) : null,
              subject_manifest_source: optimized.subjectManifest?.source || null,
              optimize_error_code: optimized.errorCode,
              optimize_error_message: optimized.errorMessage,
              primary_optimize_provider: optimized.primaryProvider || null,
              primary_optimize_error_code: optimized.primaryErrorCode || null,
              primary_optimize_error_message: optimized.primaryErrorMessage || null,
              primary_optimize_upstream_error_code: optimized.primaryUpstreamErrorCode || null,
            }),
          });
        }

        await patchGeneration(jobId, {
          prompt: input.longVideoJobId ? undefined : finalPrompt,
          status: 'processing',
          phase: 'submitting',
          progress: Math.max(1, optimizeApplied ? 5 : 0),
          error_message: null,
          error_code: null,
          error_retryable: false,
          pending_prompt: finalPrompt,
          meta: {
            ...dialogueMeta,
            original_prompt: contentPrompt,
            optimization_input_prompt: styleSentence || directingMethod ? optimized.original : null,
            optimized_prompt: finalPrompt,
            optimize_changed: optimized.changed,
            optimize_model: optimized.model,
            optimize_provider: optimized.provider,
            optimize_task_id: optimized.taskId,
            optimize_usage: optimized.usage,
            optimize_error_code: optimized.errorCode,
            optimize_error_message: optimized.errorMessage,
            optimize_warning: optimizeWarning,
            optimize_mode: optimizeApplied ? requestedOptimizeMode : null,
            optimize_reverted: Boolean(optimized.reverted),
            optimize_metrics: optimized.metrics,
            shot_plan: optimized.shotPlan || null,
            subject_manifest: optimized.subjectManifest ? serializeH3SubjectManifest(optimized.subjectManifest) : null,
            subject_manifest_source: optimized.subjectManifest?.source || null,
            content_prompt: contentPrompt,
            style_preset: stylePresetId || null,
        ...(styleEnabled ? { style_background_input_reference_image_urls: originalReferenceImageUrls, style_background_reference_index: backgroundIndex } : {}),
            prompt_language: promptLanguageChoice,
            style_prompt: styleSentence || null,
            post_process_cinema_grade: postProcess.cinemaGrade,
            post_process_output_fps: postProcess.outputFps,
            video_speed_mode: normalizeSpeedMode(input.speed_mode),
            directing_method_preset: directingMethod?.preset || null,
            directing_method_strength: directingMethod?.strength || null,
            directing_method_shot_reconstruction: directingMethod?.reconstruction.shot_reconstruction ?? null,
            directing_method_narrative_reconstruction: directingMethod?.reconstruction.narrative_reconstruction ?? null,
            directing_method_ir: directingMethod?.ir || null,
            directing_method_directive: directingMethod?.directive || null,
            regenerate_from_asset_id: regenerationAsset?.id || null,
            primary_optimize_provider: optimized.primaryProvider || null,
            primary_optimize_model: optimized.primaryModel || null,
            primary_optimize_task_id: optimized.primaryTaskId || null,
            primary_optimize_error_code: optimized.primaryErrorCode || null,
            primary_optimize_error_message: optimized.primaryErrorMessage || null,
            primary_optimize_upstream_error_code: optimized.primaryUpstreamErrorCode || null,
          },
        });

        let start: Record<string, unknown>;
        let workflowId: string | undefined;
        if (resolvedMode === 'edit' || video_url) {
          if (!video_url) throw new Error('video_url is required for video edit');
          const characterReplaceEdit = videoFamily === 'autodl' && isAutoDlCharacterReplaceWorkflow(resolvedModel);
          // GoAnyAI 与角色替换都只收公网直链；本地参考视频临时上传到七牛。
          const resolvedVideoUrl =
            videoFamily === 'goanyai'
              ? await resolveGoAnyAiVideoInput(String(video_url), jobId)
              : characterReplaceEdit
                ? await resolveAutoDlTitiVideoInput(String(video_url), jobId)
                : String(video_url);
          const adapted = adaptVideoStart(videoFamily, {
            prompt: finalPrompt,
            model: resolvedModel,
            mode: 'edit',
            aspect_ratio: aspect_ratio || null,
            resolution: resolution || null,
            duration: duration != null ? Number(duration) : null,
            videoUrl: resolvedVideoUrl,
            ...(videoFamily === 'goanyai' || characterReplaceEdit ? {
              imageUrl: resolvedAutoDlImageUrl,
            } : {}),
            ...(characterReplaceEdit ? {
              referenceImageUrls: resolvedAutoDlReferenceImageUrls,
              referenceAudioUrls: resolvedAutoDlReferenceAudioUrls,
              lastFrameUrl: resolvedAutoDlLastFrameUrl,
              subjectReplace: subjectReplace || null,
            } : {}),
            ...(videoFamily === 'goanyai' ? {
              lastFrameUrl: resolvedAutoDlLastFrameUrl,
              referenceImageUrls: resolvedAutoDlReferenceImageUrls,
              referenceAudioUrls: resolvedAutoDlReferenceAudioUrls,
            } : {}),
          });
          workflowId = adapted.workflowId;
          start = (await xaiFetch('video', adapted.pathname, {
            method: 'POST',
            body: JSON.stringify(adapted.body),
          })) as Record<string, unknown>;
        } else {
          let imageUrl = resolvedAutoDlImageUrl;
          if (!STRUCTURED_VIDEO_FAMILIES.has(videoFamily) && image_url) {
            const resolvedImage = await resolveImageInputForXai(String(image_url));
            imageUrl = resolvedImage.url;
          }
          const adapted = adaptVideoStart(videoFamily, {
            prompt: finalPrompt,
            model: resolvedModel,
            mode: 'generate',
            aspect_ratio: aspect_ratio || null,
            resolution: resolution || null,
            duration: duration != null ? Number(duration) : null,
            imageUrl: imageUrl || null,
            lastFrameUrl: resolvedAutoDlLastFrameUrl || null,
            referenceImageUrls: resolvedAutoDlReferenceImageUrls,
            referenceAudioUrls: resolvedAutoDlReferenceAudioUrls,
            seed: autoDlSeed,
            speed_mode: normalizeSpeedMode(input.speed_mode),
          });
          workflowId = adapted.workflowId;
          start = (await xaiFetch('video', adapted.pathname, {
            method: 'POST',
            body: JSON.stringify(adapted.body),
          })) as Record<string, unknown>;
        }

        if (videoFamily === 'autodl' && start.code !== 'Success') {
          const data = start.data && typeof start.data === 'object'
            ? (start.data as Record<string, unknown>)
            : {};
          const detail =
            (typeof start.msg === 'string' && start.msg.trim()) ||
            (typeof data.message === 'string' && data.message.trim()) ||
            'AutoDL 视频任务提交失败，请检查工作流参数后重试';
          throw new AppError({
            code: 'AUTODL_TASK_SUBMIT_FAILED',
            message: safeStoredMessage(detail, 'AutoDL 视频任务提交失败，请检查工作流参数后重试'),
            status: 502,
            retryable: true,
          });
        }
        const requestId = extractVideoStartId(videoFamily, start);
        if (!requestId) throw new Error('上游未返回视频任务 ID');

        for (const assetId of jobAssetIds) {
          await patchAsset(assetId, { request_id: requestId, phase: 'generating' });
        }

        await patchGeneration(jobId, {
          status: 'processing',
          phase: 'generating',
          request_id: requestId,
          progress: Math.max(1, optimizeApplied ? 5 : 0),
          model: resolvedModel,
          error_message: null,
          error_code: null,
          error_retryable: false,
          pending_prompt: finalPrompt,
          pending_mode: actionMode,
          meta: {
            ...dialogueMeta,
            image_url,
            last_frame_url,
            reference_image_urls: referenceImageUrls,
            reference_audio_urls: referenceAudioUrls,
        ...characterMeta,
            content_prompt: contentPrompt,
            style_preset: stylePresetId || null,
        ...(styleEnabled ? { style_background_input_reference_image_urls: originalReferenceImageUrls, style_background_reference_index: backgroundIndex } : {}),
            prompt_language: promptLanguageChoice,
            style_prompt: styleSentence || null,
            post_process_cinema_grade: postProcess.cinemaGrade,
            post_process_output_fps: postProcess.outputFps,
            video_speed_mode: normalizeSpeedMode(input.speed_mode),
            directing_method_preset: directingMethod?.preset || null,
            directing_method_strength: directingMethod?.strength || null,
            directing_method_shot_reconstruction: directingMethod?.reconstruction.shot_reconstruction ?? null,
            directing_method_narrative_reconstruction: directingMethod?.reconstruction.narrative_reconstruction ?? null,
            directing_method_ir: directingMethod?.ir || null,
            directing_method_directive: directingMethod?.directive || null,
            seed: autoDlSeed,
            video_url,
            action: resolvedMode,
            phase: 'generating',
            original_prompt: contentPrompt,
            optimization_input_prompt: styleSentence || directingMethod ? optimized.original : null,
            optimized_prompt: finalPrompt,
            optimize_changed: optimized.changed,
            optimize_model: optimized.model,
            optimize_provider: optimized.provider,
            optimize_task_id: optimized.taskId,
            optimize_usage: optimized.usage,
            optimize_error_code: optimized.errorCode,
            optimize_error_message: optimized.errorMessage,
            optimize_mode: optimizeApplied ? requestedOptimizeMode : null,
            optimize_reverted: Boolean(optimized.reverted),
            optimize_metrics: optimized.metrics,
            regenerate_from_asset_id: regenerationAsset?.id || null,
            primary_optimize_provider: optimized.primaryProvider || null,
            primary_optimize_model: optimized.primaryModel || null,
            primary_optimize_task_id: optimized.primaryTaskId || null,
            primary_optimize_error_code: optimized.primaryErrorCode || null,
            primary_optimize_error_message: optimized.primaryErrorMessage || null,
            primary_optimize_upstream_error_code: optimized.primaryUpstreamErrorCode || null,
            optimize_prompt: optimizeApplied,
            request_id: requestId,
            upstream_request: {
              ...upstream,
              ...(workflowId ? { workflow_id: workflowId } : {}),
            },
          },
        });

        void syncVideoJob(jobId, {
          waitUntilDone: true,
          assetId: jobAssetIds[0],
          requestId,
        }).catch(async (err) => {
          const failure = generationFailure(err, {
            code: 'VIDEO_POLLING_FAILED',
            message: '视频状态同步失败，请稍后刷新',
            retryable: true,
          });
          if (jobAssetIds.length) await failAssets(jobAssetIds, failure.error_message);
          await reconcileGenerationFromAssets(jobId, failure, requestId);
          console.error(`Video job #${jobId} failed [${failure.error_code}]:`, failure.error_message);
        });
      } catch (err) {
        await cleanupTempReferenceVideo(jobId);
        const failure = generationFailure(err, {
          code: 'VIDEO_GENERATION_FAILED',
          message: '视频任务提交失败，请稍后重试',
          retryable: true,
        });
        if (jobAssetIds.length) await failAssets(jobAssetIds, failure.error_message);
        await reconcileGenerationFromAssets(jobId, {
          ...failure,
          model: resolvedModel,
          progress: 0,
        });
        console.error(`Video job #${jobId} failed [${failure.error_code}]:`, failure.error_message);
      }
    })();

    return early ? await withAssets(early) : { id, status: 'processing' as const };
  } catch (err) {
    const normalized = normalizeError(err, {
      code: 'VIDEO_GENERATION_FAILED',
      message: '视频生成失败，请稍后重试',
      status: 500,
      retryable: true,
    });
    if (pendingAssetIds.length) await failAssets(pendingAssetIds, normalized.message);
    if (id) {
      const updated = await patchGeneration(id, {
        status: 'failed',
        phase: 'failed',
        error_message: normalized.message,
        error_code: normalized.code,
        error_retryable: normalized.retryable,
        model: resolvedModel,
        progress: 0,
      });
      return {
        __error: normalized as PublicError,
        generation: updated ? await withAssets(updated) : null,
      };
    }
    throw new AppError(normalized);
  }
}

app.post('/api/generate/video', async (req: Request, res: Response) => {
  await materializeInlineMediaFields(req.body);
  const body = req.body ?? {};
  // TiTi 角色替换自带替换指令，官方说提示词是「选填」；其余视频入口仍然必须写提示词。
  const characterReplacePromptOptional = isAutoDlCharacterReplaceWorkflow(typeof body.model === 'string' ? body.model : '');
  if ((!body.prompt || typeof body.prompt !== 'string') && !characterReplacePromptOptional) {
    respondError(res, new AppError({ code: 'PROMPT_REQUIRED', message: '请输入提示词', status: 400 }), {
      code: 'PROMPT_REQUIRED',
      message: '请输入提示词',
      status: 400,
    });
    return;
  }
  try {
    const sheetUrl = typeof body.continuation_review_sheet_url === 'string' ? body.continuation_review_sheet_url.trim() : '';
    const refs = Array.isArray(body.reference_image_urls) ? (body.reference_image_urls as unknown[]).map((value: unknown) => String(value || '').trim()) : [];
    const normalizeRef = (value: string) => value.replace(/^https?:\/\/[^/]+/, '');
    const sheetIndex = sheetUrl ? refs.findIndex(value => normalizeRef(value) === normalizeRef(sheetUrl)) : -1;
    const continuation = sheetUrl && sheetIndex >= 0
      ? {
          mode: 'contact_sheet' as const,
          directive: videoContinuationDirective('contact_sheet', {
            pictureNumber: sheetIndex + 1,
            lang: /[\u3400-\u9fff]/.test(String(body.prompt || '')) ? 'zh' as const : 'en' as const,
          }),
        }
      : undefined;
    const result = await createVideoGeneration({
      prompt: typeof body.prompt === 'string' ? body.prompt : '',
      model: body.model,
      aspect_ratio: typeof body.aspect_ratio === 'string' ? body.aspect_ratio : undefined,
      duration: body.duration,
      seed: body.seed,
      resolution: typeof body.resolution === 'string' ? body.resolution : undefined,
      image_url: typeof body.image_url === 'string' ? body.image_url : undefined,
      last_frame_url: typeof body.last_frame_url === 'string' ? body.last_frame_url : undefined,
      reference_image_urls: body.reference_image_urls,
      reference_audio_urls: body.reference_audio_urls,
      style_background_reference_index: body.style_background_reference_index,
      character_ids: body.character_ids,
      video_url: typeof body.video_url === 'string' ? body.video_url : undefined,
      video_subject_to_replace: typeof body.video_subject_to_replace === 'string' ? body.video_subject_to_replace : undefined,
      mode: body.mode,
      generation_id: body.generation_id,
      optimize_prompt: body.optimize_prompt,
      optimize_mode: body.optimize_mode,
      prompt_language: body.prompt_language,
      regenerate_from_asset_id: body.regenerate_from_asset_id,
      style_preset: body.style_preset,
      post_process_cinema_grade: body.post_process_cinema_grade,
      post_process_output_fps: body.post_process_output_fps,
      directing_method_preset: body.directing_method_preset,
      directing_method_strength: body.directing_method_strength,
      directing_method_shot_reconstruction: body.directing_method_shot_reconstruction,
      directing_method_narrative_reconstruction: body.directing_method_narrative_reconstruction,
      speed_mode: body.speed_mode,
      continuation,
      idempotencyKey: readIdempotencyKey(req),
      rateLimitKey: clientKey(req),
    });
    if ('__error' in result) {
      const normalized = result.__error as PublicError;
      res
        .status(normalized.status)
        .json({ ...errorPayload(normalized), generation: result.generation });
      return;
    }
    res.status(202).json(result);
  } catch (err) {
    respondError(res, err, {
      code: 'VIDEO_GENERATION_FAILED',
      message: '视频生成失败，请稍后重试',
      status: 500,
      retryable: true,
    });
  }
});

function parseContinuationModeOrThrow(value: unknown, fallback: VideoContinuationMode = 'contact_sheet'): VideoContinuationMode {
  try {
    return parseVideoContinuationMode(value, fallback);
  } catch (error) {
    throw new AppError({ code: 'CONTINUATION_MODE_INVALID', message: (error as Error).message, status: 400 });
  }
}

// 预览续写锚图（本地 ffmpeg，不提交模型、不扣费）：返回可直接给 <img> 使用的 /media 相对 URL。
app.post('/api/video-continuation/preview', async (req: Request, res: Response) => {
  try {
    const mode = parseContinuationModeOrThrow(req.body?.continuation_mode, 'contact_sheet');
    if (mode === 'none') {
      res.json({ mode, url: null, width: 0, height: 0, stamped: false, labels: [] });
      return;
    }
    const assetId = Number(req.body?.asset_id);
    if (!Number.isInteger(assetId) || assetId <= 0) throw new AppError({ code: 'CONTINUATION_ASSET_INVALID', message: '缺少有效的源视频 asset_id', status: 400 });
    const sourceRow = await getAsync<{ id: number; generation_id: number; kind: string; local_path: string | null; status: string | null }>(
      'SELECT id, generation_id, kind, local_path, status FROM media_assets WHERE id=?',
      [assetId],
    );
    if (!sourceRow || sourceRow.kind !== 'video' || !sourceRow.local_path) {
      throw new AppError({ code: 'CONTINUATION_SOURCE_NOT_LOCAL', message: '该视频还没有下载到本地，无法抽取末帧或末秒接触表', status: 409 });
    }
    const prepared = await prepareContinuationAsset({
      mediaRoot: mediaDir,
      relativeOutput: `continuations/asset-${sourceRow.id}-${mode}.jpg`,
      mode,
      sourceFile: safeMediaPath(sourceRow.local_path),
    });
    res.json({
      mode,
      url: prepared ? `/media/${prepared.relativePath}` : null,
      width: prepared?.width || 0,
      height: prepared?.height || 0,
      stamped: Boolean(prepared?.stamped),
      labels: prepared?.labels || [],
    });
  } catch (err) {
    respondError(res, err, { code: 'CONTINUATION_PREVIEW_FAILED', message: '生成续写预览图失败', status: 500 });
  }
});

const characterProfileService = createCharacterProfileService({ mediaRoot: mediaDir, run: runAsync, get: getAsync, all: allAsync, respondError });
const sceneProfileService = createSceneProfileService({
  run: runAsync, get: getAsync, all: allAsync, storeImage: characterProfileService.storeImage, respondError,
  // 在途判定只看 processing：这条生成一旦失败或完成，回填已经落地或已经放弃，删除不再有意义地拦
  hasInFlightModel: async (id) => Boolean(await getAsync<{ id: number }>(
    "SELECT id FROM generations WHERE status='processing' AND CASE WHEN json_valid(meta_json) THEN json_extract(meta_json,'$.scene_profile_id') END=? LIMIT 1",
    [id],
  )),
});
sceneProfileService.register(app);
/**
 * 场景模型图只接受出图片的引擎。`h3-video-turnaround` 也在这张引擎表里，
 * 但它产出的是视频，回填不出模型图，必须在路由层挡掉。
 */
async function requireSceneModelEngine(value?: unknown): Promise<TurnaroundEngineRuntime> {
  const provider = await getTurnaroundGptProvider();
  const imageEngines = listTurnaroundEngineOptions(process.env, provider).filter(option => option.driver !== 'video');
  const requested = value == null ? '' : normalizeTurnaroundEngineId(value);
  const id = requested || (imageEngines.some(option => option.id === GPT_TURNAROUND_ENGINE) ? GPT_TURNAROUND_ENGINE : imageEngines[0]?.id || '');
  if (!isTurnaroundEngineId(id)) {
    throw new AppError({ code: 'SCENE_MODEL_ENGINE_INVALID', message: '场景模型图引擎名称不合法', status: 400 });
  }
  if (videoTurnaroundPlan(id)) {
    throw new AppError({ code: 'SCENE_MODEL_VIDEO_ENGINE', message: '场景模型图要的是图片引擎，视频引擎产出的是视频', status: 400 });
  }
  const option = imageEngines.find(engine => engine.id === id);
  if (!option) {
    throw new AppError({ code: 'SCENE_MODEL_ENGINE_UNKNOWN', message: `没有名为「${id}」的图片引擎，请重新选择`, status: 400 });
  }
  if (!option.available) {
    throw new AppError({ code: 'SCENE_MODEL_ENGINE_UNAVAILABLE', message: option.unavailable_reason || `引擎「${option.label}」当前不可用`, status: 400, retryable: false });
  }
  return resolveTurnaroundEngine(id, process.env, provider)!;
}

// 模型图只用文字描述，不拿氛围图当参考：参考图会把成品配色与打光一起带回来，
// 实测那样出的是又一张气氛图，量不了尺寸（见 docs/production-sheets.md 第 4 节）。
app.post('/api/scene-profiles/:id/model', async (req: Request, res: Response) => {
  try {
    const profile = await sceneProfileService.get(String(req.params.id));
    // 同一场景只跑一条：重复点击不该再花一次生图的钱
    const inFlight = await getAsync<{ id: number }>(
      "SELECT id FROM generations WHERE status='processing' AND CASE WHEN json_valid(meta_json) THEN json_extract(meta_json,'$.scene_profile_id') END=? ORDER BY id DESC LIMIT 1",
      [profile.id],
    );
    if (inFlight) {
      res.status(202).json({ generationId: inFlight.id, sceneId: profile.id, name: profile.name, reused: true });
      return;
    }
    const engine = await requireSceneModelEngine(req.body?.engine);
    const result = await createImageGeneration({
      prompt: sceneModelPrompt(profile.description),
      mode: 'generate',
      aspect_ratio: '16:9',
      resolution: '4k',
      n: 1,
      optimize_prompt: false,
      scene_profile_id: profile.id,
      turnaround_engine: engine,
      idempotencyKey: readIdempotencyKey(req),
      rateLimitKey: clientKey(req),
    });
    if ('__error' in result) {
      const normalized = result.__error as PublicError;
      res.status(normalized.status).json({ error: normalized });
      return;
    }
    res.status(202).json({ generationId: result.id, sceneId: profile.id, name: profile.name, reused: false });
  } catch (error) {
    respondError(res, error, { code: 'SCENE_MODEL_SUBMIT_FAILED', message: '场景模型图提交失败，请稍后重试', status: 500 });
  }
});
app.get('/api/scene-profiles/:id/model', async (req: Request, res: Response) => {
  try {
    await sceneProfileService.get(String(req.params.id));
    const row = await getAsync<GenerationRow>(`SELECT ${SLIM_GENERATION_COLUMNS} FROM generations g WHERE json_valid(g.meta_json) AND json_extract(g.meta_json,'$.scene_profile_id')=? ORDER BY g.id DESC LIMIT 1`, [String(req.params.id)]);
    res.json({ generation: row ? await withAssets(row, { slim: true }) : null });
  } catch (error) {
    respondError(res, error, { code: 'SCENE_MODEL_STATUS_FAILED', message: '读取场景模型图任务失败', status: 500 });
  }
});
// 必须在人物库路由之前注册：`turnaround-engines为 限`:id` 同形，注册顺序反过来
// 就会被当成一个原型id 吃掉上
async function getTurnaroundGptProvider() {
  const provider = await getAsync<ApiProviderRow>(
    'SELECT * FROM api_providers WHERE name = ? ORDER BY updated_at DESC, id DESC LIMIT 1',
    [TURNAROUND_GPT_PROVIDER_NAME],
  );
  return provider ? { id: provider.id, baseUrl: provider.base_url, apiKey: provider.api_key } : null;
}

async function requireCharacterTurnaroundEngine(value?: unknown): Promise<TurnaroundEngineRuntime> {
  const id = value == null ? DEFAULT_TURNAROUND_ENGINE : normalizeTurnaroundEngineId(value);
  if (!isTurnaroundEngineId(id)) {
    throw new AppError({ code: 'CHARACTER_TURNAROUND_ENGINE_INVALID', message: '三视图引擎名称不合法', status: 400 });
  }
  const provider = await getTurnaroundGptProvider();
  const option = listTurnaroundEngineOptions(process.env, provider).find(engine => engine.id === id);
  if (!option) {
    throw new AppError({ code: 'CHARACTER_TURNAROUND_ENGINE_UNKNOWN', message: `没有名为「${id}」的三视图引擎，请重新选择`, status: 400 });
  }
  if (!option.available) {
    throw new AppError({ code: 'CHARACTER_TURNAROUND_ENGINE_UNAVAILABLE', message: option.unavailable_reason || `三视图引擎「${option.label}」当前不可用`, status: 400, retryable: false });
  }
  return resolveTurnaroundEngine(id, process.env, provider)!;
}

function videoTurnaroundOptions() {
  const video = capabilityRuntime.video;
  const family = detectProviderFamily(video.baseUrl, video.modelId);
  const reason = !['autodl', 'minimax'].includes(family) || !/h3/i.test(video.modelId)
    ? '请在设置中将视频绑定到 AutoDL 或 MiniMax H3'
    : !toPublicBinding(video).configured || !toPublicBinding(capabilityRuntime.chat).configured
      ? '请先配置视频与 Chat 供应商'
      : null;
  return [
    { id: VIDEO_TURNAROUND_ENGINE, label: VIDEO_TURNAROUND_LABEL, detail: '参考图生成 15 秒四镜视频（灰色无缝棚拍），Chat 选帧后直接紧贴拼图并提取声音；中间素材仅入库、不进画面' },
    { id: VIDEO_TURNAROUND_ENGINE_V2, label: VIDEO_TURNAROUND_V2_LABEL, detail: '参考图生成 15 秒三镜视频（灰色无缝棚拍）：每个镜头内上 2/3 全身、下 1/3 头到颈，正面/侧面/背面各一镜；选帧后拼成三列参考图并提取声音' },
  ].map(option => ({ ...option, driver: 'video' as const, model: video.modelId, cost: '按视频绑定计费', available: !reason, unavailable_reason: reason }));
}

const characterVideoTurnaround = createCharacterVideoTurnaround({
  mediaRoot: mediaDir, run: runAsync, get: getAsync, all: allAsync,
  patch: (id, patch) => patchGeneration(id, patch, { slimReturn: true }),
  patchAsset: (id, patch) => patchAsset(id, patch),
  sync: (id, assetId, requestId) => syncVideoJob(id, { assetId, requestId }),
  // 只读探针：复用轮询那条回源路径，但不下载、不改库，用来确认上游到底还在不在跑一
  probe: async (id, assetId, requestId) => {
    const asset = await getAsync<AssetRow>(`SELECT ${ASSET_COLUMNS_WITHOUT_INPUT} FROM media_assets WHERE id=? AND generation_id=?`, [assetId, id]);
    const result = await fetchVideoResult(requestId, await isOfficialMiniMaxRegeneration(id, asset, requestId));
    return { state: result.status || 'unknown', message: result.error?.message, code: result.error?.code };
  },
  chat: async (system, user, maxTokens) => extractJsonObject((await requestChatOptimizedPrompt({ system, user, maxTokens, temperature: 0.2, label: '视频素材三视图·选帧' })).prompt),
  profile: id => characterProfileService.get(id),
  save: (input, id, expectedUpdatedAt) => characterProfileService.save(input, id, expectedUpdatedAt),
});
const characterVideoSubmissions = new Map<string, Promise<Awaited<ReturnType<typeof createVideoGeneration>>>>();
/** 三视图「重新生成视频」从校验到落库之间的在途集合：任务页据此显示进行中并挡住重复点击。 */
const characterVideoRegenerations = new Set<number>();

registerVideoTaskRoutes(app, {
  all: allAsync,
  isVideoJobActive,
  characterVideoTurnaround: { isActive: (id: number) => characterVideoTurnaround.isActive(id) || characterVideoRegenerations.has(id) },
  respondError,
});

/**
 * 「按版本重试」：拿选中失败版本保存的原稿与参数，在**这个不本机*重跑一次提
 *
 * 这类失败付模型H3 的优化没通过、提交请求被上游拒掉、拿到任务号之前掉线）没有任务号
 * 可复查，「重新检查上游」问不出东西，用户只能回画廊从头填一遍参数。重提只重放当时
 * 真的提交过的入参（见 `replayVideoSubmitInput`），并把该素材复位成排队（清掉上次的
 * 失败原因、任务号与产物路径）后重跑优化新提交 台轮询链路径
 *
 * 复位而不是新开版本：重试是同一次提交的重跑，不是又一次提交。新开版本会让版本机
 * 一直涨、每次失败都在列表里留一条永不消失的错误。录不
 *
 * 三条硬门槛，任何一条不满足都不提交，避免把「再来一次」变成重复扣费：
 * 1. 选中的视频版本必须已经失败；
 * 2. 本机不能还有这一条的轮询/下载在跑一
 * 3. 选中版本不能带着上游任务号——那说明上游可能已经在跑一
 *    必须先「重新检查上游」的
 *
 * 另有一条数据层面的例外：`VIDEO_SUBMIT_STATE_AMBIGUOUS`（提交途中重启、任务号没存，来的
 * 连上游有没有受理都无法确认，实测重提可能为同一条视频付两次钱，所以只给说明不给按钮。
 */
app.post('/api/video-tasks/:id/retry', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new AppError({ code: 'VIDEO_TASK_QUERY_INVALID', message: '任务编号必须为正整数', status: 400 });
    }
    const row = await getGeneration(id);
    if (!row || !isOrdinaryVideoTask(row)) {
      throw new AppError({ code: 'VIDEO_TASK_NOT_FOUND', message: '没有这条视频任务', status: 404 });
    }
    const assetId = req.body?.assetId == null ? null : Number(req.body.assetId);
    if (assetId !== null && (!Number.isSafeInteger(assetId) || assetId < 1)) {
      throw new AppError({ code: 'VIDEO_TASK_QUERY_INVALID', message: '版本编号必须为正整数', status: 400 });
    }
    const assets = await getAssets(id);
    const videos = assets.filter((asset) => asset.kind === 'video').sort((a, b) => a.id - b.id);
    const latestFailed = videos.filter((asset) => asset.status === 'failed').at(-1);
    const attempt = assetId === null ? latestFailed : videos.find((asset) => asset.id === assetId);
    if (!attempt || attempt.status !== 'failed') {
      throw new AppError({ code: 'VIDEO_TASK_RETRY_NOT_FAILED', message: '请选择一个失败的视频版本重试', status: 409 });
    }
    if (isVideoJobActive(id)) {
      throw new AppError({
        code: 'VIDEO_TASK_RETRY_BUSY',
        message: '本机还在处理这条任务，等它结束后再重试',
        status: 409,
        retryable: true,
      });
    }
    if (attempt.request_id) {
      throw new AppError({
        code: 'VIDEO_TASK_RETRY_NEEDS_RECHECK',
        message: '上游任务号还在：先点「重新检查上游」问一次，确认它没有在跑再考虑重提，避免同一条视频被计费两次',
        status: 409,
      });
    }
    const errorCode = attempt.error_code || (attempt.id === latestFailed?.id ? row.error_code : null);
    if (videoTaskRetryBlocked({ errorCode })) {
      throw new AppError({
        code: 'VIDEO_TASK_RETRY_STATE_AMBIGUOUS',
        message: '本机在提交途中重启，无法确认上游是否已经受理；先到供应商后台核对任务记录，再决定要不要重提',
        status: 409,
      });
    }
    const replay = replayVideoSubmitInput({ ...row, attempt_input_json: attempt.input_json });
    const result = await createVideoGeneration({
      ...replay,
      internal_retry: true,
      retry_asset_id: attempt.id,
      idempotencyKey: readIdempotencyKey(req),
      rateLimitKey: clientKey(req),
    });
    if ('__error' in result) {
      const normalized = result.__error as PublicError;
      res.status(normalized.status).json({ ...errorPayload(normalized), generation: result.generation });
      return;
    }
    res.status(202).json({
      ...result,
      retried: true,
      message: `参${videos.findIndex((asset) => asset.id === attempt.id) + 1} 个版本已按它保存的提示词和参数重新提交，失败记录被这次重试替捃6'9。限`,
    });
  } catch (error) {
    respondError(res, error, { code: 'VIDEO_TASK_RETRY_FAILED', message: '重新提交失败，请稍后再试', status: 500, retryable: true });
  }
});

type CharacterVideoPlan = NonNullable<ReturnType<typeof videoTurnaroundPlan>>;

/** 视频三视图每次提交前的规划：参考图、台词/服装与最终提示词。只调用 Chat，不提交视频。 */
async function buildVideoTurnaroundInput(profile: Awaited<ReturnType<typeof characterProfileService.get>>, videoPlan: CharacterVideoPlan) {
  // 第一版取消「Chat 看参考图写服装描写」这一层：服装与外观只从 <Picture 1> 读，
  // 避免看图误差（上装写成“无”、把剑写进静止镜头）变成生成指令。
  // 第二版（三镜拼版）暂时保留：参考图常是 2×2 拼图，只有模型看过图才能把
  // 「第 1 格那一套」写成具体服装，并把其它格子的衣服列为禁止项（见 #987）。
  const profileImages = characterImageUrls(profile);
  const planReferences = videoPlan.costumePlan && profileImages.length
    ? await Promise.all(profileImages.map(url => resolveImageInputForXai(url)))
    : [];
  const planUser: ChatUserContent = [
    { type: 'text', text: `人物名称：${profile.name}\n人物描述：${profile.description}${planReferences.length ? `\n参考图共 ${planReferences.length} 张，第 1 张为主视角。` : ''}` },
    ...planReferences.map(item => ({ type: 'image_url' as const, image_url: { url: item.url } })),
  ];
  const plan = extractJsonObject((await requestChatOptimizedPrompt({
    system: videoPlan.costumePlan
      ? '你是人物三视图的服装与台词规划员。参考图可能是同一角色的多张照片（第 1 张为主视角），也可能是多张照片拼成的拼图。1) outfit 只写第 1 张（若第 1 张是拼图则取左上角第 1 格，即主视角）里人物从外到内、从上到下的整套服装、鞋、腰带与配饰，颜色与材质写到能照着穿；看不清的部位写“看不清”，不要编造。2) other_outfits 只列其它参考图或其它格子里与主视角明显不同的整套外层服装名称（如“赭色西装”），最多 4 条，不写细节；主视角已经有的单品（如白衬衫）不要列入，无法确定是否不同就不要列，不要把其它图或其它格子的衣服并进 outfit。3) 根据人物描述里明确写出的语言信息，写一句两秒内说完的自然问候；未知语言用 English，不从外表猜国籍。只输出 JSON：{"language":"English","dialogue":"Hello.","outfit":"主视角的整套服装","other_outfits":["其它图或其它格子的服装名称"]}'
      : '你是人物三视图的台词规划员。只根据人物描述里明确写出的语言信息，写一句两秒内说完的自然问候；未知语言用 English，不从外表猜国籍。不要描述外貌、服装、发型、配饰或画面内容，也不要要求看图。只输出 JSON：{"language":"English","dialogue":"Hello."}',
    user: planUser,
    maxTokens: CHAT_MAX_TOKENS,
    temperature: 0.2,
    label: videoPlan.costumePlan ? '视频素材三视图·服装与台词' : '视频素材三视图·台词',
  })).prompt);
  const language = typeof plan.language === 'string' ? plan.language.trim() : '';
  const dialogue = typeof plan.dialogue === 'string' ? plan.dialogue.trim() : '';
  // 只有第二版还把 Chat 写的服装清单交给提示词；第一版传 undefined，整段清单不会出现。
  const costume = videoPlan.costumePlan
    ? {
        primary: typeof plan.outfit === 'string' ? plan.outfit.trim() : '',
        others: Array.isArray(plan.other_outfits)
          ? plan.other_outfits.filter((entry): entry is string => typeof entry === 'string' && !!entry.trim())
          : [],
      }
    : undefined;
  // 第二版把用户给的版式例图作为最后一张参考图一起提交：只约束上下比例，不取里面的人物。
  const layoutReference = videoPlan.layoutReference || null;
  const referenceImages = [...profileImages, ...(layoutReference ? [layoutReference] : [])];
  return {
    prompt: videoPlan.buildPrompt(profile.customDescription || '', language, dialogue, !!profile.audioUrl, costume, profileImages.length),
    duration: videoPlan.duration,
    reference_image_urls: referenceImages,
    reference_audio_urls: profile.audioUrl ? [profile.audioUrl] : [],
    character_turnaround: { profile, language, dialogue, engine: videoPlan.engine },
  };
}

async function submitCharacterTurnaround(profile: Awaited<ReturnType<typeof characterProfileService.get>>, req: Request, independentDefault = false) {
  const requestedEngine = req.body?.engine == null ? DEFAULT_TURNAROUND_ENGINE : normalizeTurnaroundEngineId(req.body.engine);
  const videoPlan = videoTurnaroundPlan(requestedEngine);
  if (videoPlan) {
    const key = readIdempotencyKey(req);
    // The video turnaround path dedupes before it asks Chat for the costume plan
    // and builds the final generation input, so its fingerprint is computed from
    // the stable submission identity instead of the dynamically-written prompt.
    const characterRequestHash = generationRequestFingerprint({
      profile_id: profile.id,
      turnaround_engine: videoPlan.engine,
    });
    // 同一人物的视频三视图允许并存（AutoDL 能同时跑多条），所以这里不再复用「该人物最新的
    // 未完成任务」：换个画面重跑时不必等旧任务终结。真正要合并的只有「同一瞬间的重复点击」，
    // 而且判定必须是同步的——先登记录await，否则两次请求会各自越过判重各建一条视
    // 两版版式各自合并：用户先点四镜、又点第二版时不该被吞成四镜那一条。
    const submissionKey = `${profile.id}:${videoPlan.engine}`;
    const inFlight = characterVideoSubmissions.get(submissionKey);
    if (inFlight) {
      const result = await inFlight;
      if (key && result.id) await saveIdempotencyKey(key, result.id, characterRequestHash);
      return result;
    }
    const submit = async () => {
      if (key) {
        const duplicate = await findIdempotentGeneration(key, characterRequestHash);
        if (duplicate) {
          if (parseMetaObject(duplicate.meta_json).character_profile_id !== profile.id) throw new AppError({ code: 'CHARACTER_IDEMPOTENCY_CONFLICT', message: '提交标识已用于另一个人物，请刷新后重试', status: 409 });
          return duplicate;
        }
      }
      const option = videoTurnaroundOptions().find(item => item.id === videoPlan.engine);
      if (!option?.available) throw new AppError({ code: 'CHARACTER_VIDEO_ENGINE_UNAVAILABLE', message: option?.unavailable_reason || '视频三视图引擎当前不可用', status: 400 });
      const prepared = await buildVideoTurnaroundInput(profile, videoPlan);
      const result = await createVideoGeneration({ ...prepared, aspect_ratio: '9:16', resolution: '768p', mode: 'generate', optimize_prompt: false, post_process_cinema_grade: false, post_process_output_fps: 24, idempotencyKey: readIdempotencyKey(req), idempotencyFingerprint: characterRequestHash, rateLimitKey: clientKey(req) });
      if (!('__error' in result)) void characterVideoTurnaround.process(result.id);
      return result;
    };
    const promise = submit();
    characterVideoSubmissions.set(submissionKey, promise);
    try { return await promise; } finally { characterVideoSubmissions.delete(submissionKey); }
  }
  const engine = req.body?.engine != null || independentDefault ? await requireCharacterTurnaroundEngine(requestedEngine) : null;
  return createImageGeneration({ prompt: typeof req.body?.prompt === 'string' && req.body.prompt.trim() ? req.body.prompt.trim() : characterTurnaroundPrompt(profile.description), mode: 'edit', image_url: profile.turnaroundImageUrl || profile.imageUrl, resolution: typeof req.body?.resolution === 'string' && req.body.resolution.trim() ? req.body.resolution.trim() : '4k', aspect_ratio: typeof req.body?.aspect_ratio === 'string' && req.body.aspect_ratio.trim() ? req.body.aspect_ratio.trim() : '16:9', n: 1, optimize_prompt: false, character_profile_id: profile.id, character_reference: profile.turnaroundImageUrl ? 'turnaround_image' : 'image', ...(engine ? { turnaround_engine: engine } : {}), idempotencyKey: readIdempotencyKey(req), rateLimitKey: clientKey(req) });
}

/** 与任务投影保持同一套终态口径：上游确认结束后，旧请求号不能再阻止重新生成。 */
const UPSTREAM_TERMINAL_VIDEO_CODES = new Set([
  'AUTODL_TASK_CANCELLED', 'AUTODL_WORKFLOW_FAILED',
  'MINIMAX_TASK_CANCELLED', 'MINIMAX_TASK_FAILED', 'APIAW_TASK_FAILED',
]);
/** 上一次尝试留下的输出与诊断。原地重生成前清掉，避免旧选帧/黑画面结论污染新视频。 */
const TURNAROUND_ATTEMPT_META_KEYS = [
  'character_video_stage_started_at', 'character_video_failed_stage', 'character_video_error',
  'character_video_last_error', 'character_video_last_error_at', 'character_video_observation',
  'character_video_selection_answer', 'character_video_selection', 'character_video_candidate_count',
  'character_video_has_audio', 'character_attach_ok', 'character_attach_message',
  'character_video_sheet_asset_id', 'character_video_sheet_size', 'character_video_audio_asset_ids',
  'character_video_notes', 'active_asset_ids',
] as const;

/**
 * 失败视频三视图「重新生成视频」：在同一个任务号上重新提交一次上游视频，不新建记录。
 * 旧视频素材行原地复位，旧的候选帧/拼图/音轨与文件先清理；人物资料按当前版本重新快照。
 * 只有失败的记录可以进入；可能仍在上游运行的原任务必须先用 recheck 确认，避免重复计费。
 */
async function regenerateCharacterVideoTurnaround(
  profile: Awaited<ReturnType<typeof characterProfileService.get>>,
  generationId: number,
  req: Request,
) {
  if (!Number.isSafeInteger(generationId) || generationId < 1) {
    throw new AppError({ code: 'CHARACTER_TASK_QUERY_INVALID', message: '任务编号必须为正整数', status: 400 });
  }
  const row = await getAsync<GenerationRow>('SELECT * FROM generations WHERE id = ?', [generationId]);
  if (!row) throw new AppError({ code: 'CHARACTER_VIDEO_TASK_NOT_FOUND', message: '没有这个视频三视图任务', status: 404 });
  const meta = parseMetaObject(row.meta_json);
  const engine = typeof meta.character_turnaround_engine === 'string' ? meta.character_turnaround_engine : '';
  const videoPlan = videoTurnaroundPlan(engine);
  if (meta.character_profile_id !== profile.id || !videoPlan) {
    throw new AppError({ code: 'CHARACTER_VIDEO_TASK_MISMATCH', message: '该任务不属于这个人物的视频三视图', status: 404 });
  }
  if (characterVideoTurnaround.isActive(generationId) || characterVideoRegenerations.has(generationId) || isVideoJobActive(generationId)) {
    throw new AppError({ code: 'CHARACTER_VIDEO_REGENERATE_BUSY', message: '这条任务正在后台处理，进度会自动更新', status: 409, retryable: true });
  }
  if (row.status !== 'failed' || meta.character_video_stage === 'completed') {
    throw new AppError({ code: 'CHARACTER_VIDEO_REGENERATE_NOT_FAILED', message: '只有失败的视频三视图任务可以重新生成视频', status: 409 });
  }
  if (profile.archived) throw new AppError({ code: 'CHARACTER_ARCHIVED', message: `人物「${profile.name}」已停用，请先恢复`, status: 409 });
  if (!profile.imageUrl) throw new AppError({ code: 'CHARACTER_REFERENCE_REQUIRED', message: '该原型还没有参考图，请先上传一张再用它生成视图', status: 400 });
  if (!profile.description.trim()) throw new AppError({ code: 'CHARACTER_DESCRIPTION_REQUIRED', message: '请先填写人物描述，三视图需要用它固定外观', status: 400 });
  const option = videoTurnaroundOptions().find(item => item.id === videoPlan.engine);
  if (!option?.available) throw new AppError({ code: 'CHARACTER_VIDEO_ENGINE_UNAVAILABLE', message: option?.unavailable_reason || '视频三视图引擎当前不可用', status: 400 });
  const video = await getAsync<AssetRow>("SELECT * FROM media_assets WHERE generation_id = ? AND kind = 'video' ORDER BY id LIMIT 1", [generationId]);
  // 上游任务号还在且未被确认结束时，直接重提可能为同一条视频付两次钱：先让用户 recheck。
  const upstreamConfirmed = !!row.error_code && UPSTREAM_TERMINAL_VIDEO_CODES.has(row.error_code);
  if (video && video.status !== 'ready' && video.request_id && !upstreamConfirmed) {
    throw new AppError({ code: 'CHARACTER_VIDEO_REGENERATE_NEEDS_RECHECK', message: '原视频任务可能仍在上游运行，请先重新检查任务进程确认它已结束后再重新生成，避免重复计费', status: 409 });
  }
  characterVideoRegenerations.add(generationId);
  try {
    // 先做台词/提示词规划：它可能失败，失败时旧任务、旧视频原样保留。
    const prepared = await buildVideoTurnaroundInput(profile, videoPlan);
    // 清掉上次尝试的衍生素材与文件，避免旧候选帧/拼图混进新结果，或让任务素材越积越多。
    const previousAssets = await allAsync<{ id: number }>('SELECT id FROM media_assets WHERE generation_id = ?', [generationId]);
    for (const asset of previousAssets) {
      if (asset.id === video?.id) continue;
      await runAsync('DELETE FROM media_assets WHERE id = ? AND generation_id = ?', [asset.id, generationId]);
      await fs.rm(resolvePosterPath(mediaDir, asset.id), { force: true }).catch(() => undefined);
    }
    await fs.rm(path.join(mediaDir, 'character-turnaround', String(generationId)), { recursive: true, force: true }).catch(() => undefined);
    await patchGeneration(generationId, {
      meta: {
        character_video_stage: 'waiting',
        character_video_black: false,
        ...Object.fromEntries(TURNAROUND_ATTEMPT_META_KEYS.map(key => [key, null])),
      },
    });
    const result = await createVideoGeneration({
      ...prepared,
      generation_id: generationId,
      aspect_ratio: '9:16', resolution: '768p', mode: 'generate', optimize_prompt: false,
      post_process_cinema_grade: false, post_process_output_fps: 24,
      internal_retry: true,
      retry_asset_id: video?.id ?? null,
      retry_asset_any_status: true,
      idempotencyKey: readIdempotencyKey(req),
      rateLimitKey: clientKey(req),
    });
    if (!('__error' in result)) void characterVideoTurnaround.process(generationId);
    // 旧视频文件等新素材行已复位后再删；若新下载已复用同一路径则不碰。
    if (video?.id && video.local_path) {
      const current = await getAsync<{ local_path: string | null }>('SELECT local_path FROM media_assets WHERE id = ?', [video.id]);
      const oldFile = path.resolve(mediaDir, video.local_path);
      if (current?.local_path !== video.local_path && oldFile.startsWith(path.resolve(mediaDir) + path.sep)) {
        await fs.rm(oldFile, { force: true }).catch(() => undefined);
      }
    }
    return result;
  } finally {
    characterVideoRegenerations.delete(generationId);
  }
}

app.get('/api/character-profiles/turnaround-engines', async (_req: Request, res: Response) => {
  try {
    res.json({ default: DEFAULT_TURNAROUND_ENGINE, engines: [...listTurnaroundEngineOptions(process.env, await getTurnaroundGptProvider()), ...videoTurnaroundOptions()] });
  } catch (error) {
    respondError(res, error, { code: 'CHARACTER_TURNAROUND_ENGINES_FAILED', message: '读取三视图引擎失败', status: 500 });
  }
});
characterProfileService.register(app);

app.get('/api/character-profiles/:id/turnaround', async (req: Request, res: Response) => {
  try {
    await characterProfileService.get(String(req.params.id));
    const row = await getAsync<GenerationRow>(`SELECT ${SLIM_GENERATION_COLUMNS} FROM generations g WHERE json_valid(g.meta_json) AND json_extract(g.meta_json,'$.character_profile_id')=? ORDER BY g.id DESC LIMIT 1`, [String(req.params.id)]);
    res.json({ generation: row ? await withAssets(row, { slim: true }) : null });
  } catch (error) { respondError(res, error, { code: 'CHARACTER_TURNAROUND_STATUS_FAILED', message: '读取三视图任务失败', status: 500 }); }
});
app.post('/api/character-profiles/:id/turnaround/:generationId/process', async (req: Request, res: Response) => {
  try {
    const profile = await characterProfileService.get(String(req.params.id));
    await characterVideoTurnaround.retry(Number(req.params.generationId), profile.id);
    res.status(202).json({ generationId: Number(req.params.generationId), profileId: profile.id, name: profile.name });
  } catch (error) { respondError(res, error, { code: 'CHARACTER_VIDEO_RESUME_FAILED', message: '继续选帧拼图失败', status: 500 }); }
});
// 断网或上游抖动打断本地轮询时，只拿已保存的任务号复查一次上游状态：
// 不提交新任务、不重复计费，把还在跑或已完成的视频接回原来的处理流程里
app.post('/api/character-profiles/:id/turnaround/:generationId/recheck', async (req: Request, res: Response) => {
  try {
    const profile = await characterProfileService.get(String(req.params.id));
    const generationId = Number(req.params.generationId);
    const result = await characterVideoTurnaround.recheck(generationId, profile.id);
    res.json({ generationId, profileId: profile.id, name: profile.name, ...result });
  } catch (error) { respondError(res, error, { code: 'CHARACTER_VIDEO_RECHECK_FAILED', message: '复查任务进度失败', status: 500 }); }
});
// 已完成但选帧结果不对时重跑后处理：同一段视频重新选帧、重新拼图、重新回填，不提交新的视频。成的
app.post('/api/character-profiles/:id/turnaround/:generationId/reselect', async (req: Request, res: Response) => {
  try {
    const profile = await characterProfileService.get(String(req.params.id));
    await characterVideoTurnaround.reselect(Number(req.params.generationId), profile.id);
    res.status(202).json({ generationId: Number(req.params.generationId), profileId: profile.id, name: profile.name });
  } catch (error) { respondError(res, error, { code: 'CHARACTER_VIDEO_RESELECT_FAILED', message: '重新选帧拼图失败', status: 500 }); }
});
// 失败任务原地重新生成视频：同一个任务号上复位旧视频、清理上次尝试的衍生素材，再提交一次新的上游视频（产生新费用）。
app.post('/api/character-profiles/:id/turnaround/:generationId/regenerate', async (req: Request, res: Response) => {
  try {
    const profile = await characterProfileService.get(String(req.params.id));
    const generationId = Number(req.params.generationId);
    const result = await regenerateCharacterVideoTurnaround(profile, generationId, req);
    if ('__error' in result) {
      const normalized = result.__error as PublicError;
      res.status(normalized.status).json({ ...errorPayload(normalized), generationId });
      return;
    }
    res.status(202).json({ generationId, profileId: profile.id, name: profile.name });
  } catch (error) { respondError(res, error, { code: 'CHARACTER_VIDEO_REGENERATE_FAILED', message: '重新生成视频失败，请稍后重试', status: 500 }); }
});

// 三视图独立引擎：原有生图保留，新的视频引擎完成选帧、拼图与声音后回填写
app.post('/api/character-profiles/:id/turnaround', async (req: Request, res: Response) => {
  try {
    const profile = await characterProfileService.get(String(req.params.id));
    if (profile.archived) throw new AppError({ code: 'CHARACTER_ARCHIVED', message: `人物「${profile.name}」已停用，请先恢复`, status: 409 });
    if (!profile.imageUrl) throw new AppError({ code: 'CHARACTER_REFERENCE_REQUIRED', message: '该原型还没有参考图，请先上传一张再用它生成视图', status: 400 });
    if (!profile.description.trim()) throw new AppError({ code: 'CHARACTER_DESCRIPTION_REQUIRED', message: '请先填写人物描述，三视图需要用它固定外观', status: 400 });
    const result = await submitCharacterTurnaround(profile, req, true);
    if ('__error' in result) {
      const normalized = result.__error as PublicError;
      res.status(normalized.status).json({ error: normalized });
      return;
    }
    res.status(202).json({ generationId: result.id, profileId: profile.id, name: profile.name });
  } catch (err) {
    respondError(res, err, { code: 'CHARACTER_TURNAROUND_FAILED', message: '三视图生成提交失败，请稍后重试', status: 500 });
  }
});

/** 删除人物原型：只删记录，media/characters 下的参考图与声音保留（可能被其他原型共用或被历史快照引用）的*/
app.delete('/api/character-profiles/:id', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    const profile = await characterProfileService.get(id);
    // 三视图正在生成时删记录，回填就会无处落地，生成费也白花；先拦在删除之前视
    const inFlight = await getAsync<{ id: number }>(
      "SELECT id FROM generations WHERE status='processing' AND CASE WHEN json_valid(meta_json) THEN json_extract(meta_json,'$.character_profile_id') END=? LIMIT 1",
      [id],
    );
    if (inFlight) {
      throw new AppError({
        code: 'CHARACTER_TURNAROUND_IN_FLIGHT',
        message: `人物「${profile.name}」的三视图正在生成，请等它完成或先停用后再删除`,
        status: 409,
      });
    }
    const removed = await characterProfileService.remove(id);
    res.json(removed);
  } catch (err) {
    respondError(res, err, { code: 'CHARACTER_DELETE_FAILED', message: '删除人物原型失败', status: 500 });
  }
});

/** 图片建档一次最多几张：同一角色的多张参考图会一起分析，并按选择顺序拼成一张参考图。 */
const CHARACTER_IMAGE_SELECTION_MAX = 6;

/**
 * 图片建档的输入：优先 `image_urls`（1–6 张，顺序即用户选择顺序），兼容旧的单张 `image_url`。
 * 完全相同的内容只算一次：同一张图被重复选中时不该在参考图里拼出两格一样的视角。
 */
/** 建档时可选的用户自定义描述：优先级高于看图检测，冲突处由它覆盖。 */
function characterCustomDescription(body: unknown): string {
  const input = (body && typeof body === 'object' ? body : {}) as { custom_description?: unknown };
  return typeof input.custom_description === 'string' ? input.custom_description.trim().slice(0, 2000) : '';
}

function characterImageInputs(body: unknown): string[] {
  const input = (body && typeof body === 'object' ? body : {}) as { image_urls?: unknown; image_url?: unknown };
  const raw = input.image_urls != null
    ? (Array.isArray(input.image_urls) ? input.image_urls : [input.image_urls])
    : input.image_url != null ? [input.image_url] : [];
  if (!raw.length) throw new AppError({ code: 'CHARACTER_IMAGE_REQUIRED', message: '请上传要识别的参考图', status: 400 });
  if (raw.length > CHARACTER_IMAGE_SELECTION_MAX) {
    throw new AppError({
      code: 'CHARACTER_IMAGE_TOO_MANY',
      message: `一次最多选择 ${CHARACTER_IMAGE_SELECTION_MAX} 张图片，请分成几次建档`,
      status: 400,
    });
  }
  const values = raw.map((entry) => (typeof entry === 'string' ? entry.trim() : ''));
  if (values.some((value) => !value)) {
    throw new AppError({ code: 'CHARACTER_IMAGE_INVALID', message: '人物图片须为上传的图片文件', status: 400 });
  }
  return [...new Set(values)];
}

/**
 * 图片 → 人物原型：1–6 张图一起分析，三视图失败不影响已保存的原图与人物资料。
 *
 * 每张图片各自原样入库（`imageUrls`），不再拼成一张网格参考图：拼图会把每张照片
 * 缩进 768×1024 白底单元格再排版，下游模型拿到的是一张低分辨率排版图，人物长相与
 * 衣物细节都会走样。分开存之后每张照片按原分辨率各自发给模型。
 *
 * 分析模型看的仍是规范化后的单张单元格（不是几十 MB 的原图），多张按同一角色的
 * 多视角提示词工作。
 */
async function analyzeCharacterImage(body: unknown, requestedName = '') {
  const inputs = characterImageInputs(body);
  const customDescription = characterCustomDescription(body);
  // 自动起名要避开人物库里已有的名字：重名会让提示词里的「人物“X”」指向两个不同人物。
  const existingNames = await characterProfileService.names();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-character-images-'));
  try {
    // 先全部校验解码：任何一张非法都在花钱调用模型之前失败，也避免只建了一半的素材目录。
    const sources: Array<{ file: string; ext: string }> = [];
    for (const [index, value] of inputs.entries()) {
      const image = await characterProfileService.materializeImage(value);
      let file = image.file;
      if (!file) {
        file = path.join(workDir, `source-${index + 1}.${image.ext}`);
        await fs.writeFile(file, image.bytes!);
      }
      sources.push({ file, ext: image.ext });
    }

    // 每张原图各自入库（内容哈希命名，重复图共用同一个文件）。
    const imageUrls: string[] = [];
    for (const value of inputs) {
      const stored = await characterProfileService.storeImage(value);
      if (stored && !imageUrls.includes(stored)) imageUrls.push(stored);
    }

    // 分析输入：单张直接给原图；多张给规范化后的白底单元格，避免几十 MB 原图塞进一次 Chat 请求。
    let chatImages: string[];
    if (sources.length === 1) {
      chatImages = [(await resolveImageInputForXai(imageUrls[0])).url];
    } else {
      chatImages = await Promise.all(sources.map(async (source, index) => {
        const cell = path.join(workDir, `cell-${index + 1}.jpg`);
        await normalizeCharacterImageCell(source.file, cell);
        return `data:image/jpeg;base64,${(await fs.readFile(cell)).toString('base64')}`;
      }));
    }

    const draft = characterImageDraftPrompt(existingNames, sources.length, customDescription);
    const answer = await requestChatOptimizedPrompt({
      system: draft.system,
      user: [{ type: 'text', text: draft.user }, ...chatImages.map((url) => ({ type: 'image_url' as const, image_url: { url } }))],
      maxTokens: CHAT_MAX_TOKENS,
      temperature: 0.4,
      label: sources.length > 1 ? `人物原型·${sources.length} 图` : '人物原型·单图',
    });
    let parsed: Record<string, unknown>;
    try { parsed = extractJsonObject(answer.prompt); }
    catch { throw new AppError({ code: 'CHARACTER_IMAGE_OUTPUT_INVALID', message: '模型没有返回可用的人物资料，请重试或换一张图片', status: 502, retryable: true }); }
    const notes = typeof parsed.notes === 'string' ? parsed.notes.trim().slice(0, 600) : '';
    // 主体不限于人；兼容旧提示词/旧模型返回的 has_person 字段。
    const hasSubject = parsed.has_subject ?? parsed.has_person;
    if (hasSubject === false) throw new AppError({ code: 'CHARACTER_IMAGE_NO_SUBJECT', message: notes || '图片里没有可辨认的主体，请换一张主体更清楚的图片', status: 422 });
    const description = typeof parsed.description === 'string' && parsed.description.trim() ? parsed.description.trim().slice(0, 2000) : customDescription;
    if (hasSubject !== true || !description) throw new AppError({ code: 'CHARACTER_IMAGE_OUTPUT_INVALID', message: '模型返回的角色描述不完整，请重试或换一张图片', status: 502, retryable: true });
    // 名字不由模型起：用户填了就用用户的，否则从本地姓名库随机取一个库里没用过的。
    const name = requestedName || randomCharacterName(existingNames, Math.random, dominantCharacterNameStyle(existingNames));
    if (!name) throw new AppError({ code: 'CHARACTER_NAME_EXHAUSTED', message: '本地姓名库没有可用候选，请手动填写名称', status: 502, retryable: false });
    return { name, description, notes, imageUrl: imageUrls[0], imageUrls, imageCount: imageUrls.length };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

app.post('/api/character-profiles/analyze-image', async (req: Request, res: Response) => {
  try {
    enforceGenerateRateLimit(req);
    const { name, description, notes } = await analyzeCharacterImage(req.body);
    res.json({ name, description, notes });
  } catch (err) {
    respondError(res, err, { code: 'CHARACTER_IMAGE_ANALYSIS_FAILED', message: '参考图识别失败，请重试', status: 500 });
  }
});

app.post('/api/character-profiles/from-image', async (req: Request, res: Response) => {
  try {
    enforceGenerateRateLimit(req);
    const requestedName = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    const { name, description, notes, imageUrl, imageUrls, imageCount } = await analyzeCharacterImage(req.body, requestedName);
    // 用户手写的自定义描述单独存一份：三视图只认它，分析模型写的那段描述不进视频提示词。
    const profile = await characterProfileService.save({ name, description, imageUrl, imageUrls, customDescription: characterCustomDescription(req.body) });
    let generationId: number | null = null;
    let turnaroundError: PublicError | null = null;
    if (req.body?.generate_turnaround === true) {
      try {
        const submitted = await submitCharacterTurnaround(profile, req);
        if ('__error' in submitted) turnaroundError = submitted.__error as PublicError;
        else generationId = submitted.id;
      } catch (error) {
        turnaroundError = normalizeError(error, { code: 'CHARACTER_TURNAROUND_FAILED', message: '三视图生成提交失败', status: 500 });
      }
    }
    res.status(201).json({ profile, notes, imageCount, generationId, turnaround_error: turnaroundError });
  } catch (err) {
    respondError(res, err, { code: 'CHARACTER_IMAGE_PROFILE_FAILED', message: '从图片建立人物原型失败，请稍后重试', status: 500 });
  }
});

/** 视频里挑出来的帧号：去重、排序、丢掉越界值，最多留 6 帧数*/
function selectedFrameIndices(value: unknown, frameCount: number, limit = 6) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((entry) => Number(entry)).filter((entry) => Number.isInteger(entry) && entry >= 1 && entry <= frameCount))]
    .sort((left, right) => left - right)
    .slice(0, limit);
}

/** 从视频建档的抽帧数：默认 6，允许2」2是*/
function characterVideoFrameLimit(value: unknown) {
  const limit = value == null ? 6 : Number(value);
  if (!Number.isInteger(limit) || limit < 2 || limit > 12) {
    throw new AppError({ code: 'CHARACTER_VIDEO_FRAME_LIMIT_INVALID', message: '抽帧数必须是 2-12 之间的整数', status: 400 });
  }
  return limit;
}

/**
 * 用户手选的帧号。与模型的回填keep 分开校验：手选是显式，图片
 * 空数组不算“让模型决定”，而是没选帧，必须在提取前拒绝不
 */
function characterVideoSelectedFrames(value: unknown) {
  if (value == null) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new AppError({ code: 'CHARACTER_VIDEO_FRAMES_INVALID', message: '请至少选择 1 帧，帧号须在 1-12 之间', status: 400 });
  }
  const frames = value.map((entry) => Number(entry));
  if (frames.some((entry) => !Number.isInteger(entry) || entry < 1 || entry > 12)) {
    throw new AppError({ code: 'CHARACTER_VIDEO_FRAMES_INVALID', message: '请至少选择 1 帧，帧号须在 1-12 之间', status: 400 });
  }
  return [...new Set(frames)].sort((left, right) => left - right);
}

/**
 * 用户在关键帧选择页亲手选的时间点（秒）。与候选帧号分开传：
 * frame_times 按这些时刻重新抽帧，不受默认均匀抽帧的限制，最多 12 个。
 */
function characterVideoSelectedTimes(value: unknown) {
  if (value == null) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > 12) {
    throw new AppError({ code: 'CHARACTER_VIDEO_FRAME_TIMES_INVALID', message: '请选择 1-12 个关键帧时间点', status: 400 });
  }
  const times: number[] = [];
  for (const entry of value) {
    if ((typeof entry !== 'number' && typeof entry !== 'string') || (typeof entry === 'string' && !entry.trim())) {
      throw new AppError({ code: 'CHARACTER_VIDEO_FRAME_TIMES_INVALID', message: '关键帧时间点必须是有效的秒数', status: 400 });
    }
    const seconds = Number(entry);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 24 * 60 * 60) {
      throw new AppError({ code: 'CHARACTER_VIDEO_FRAME_TIMES_INVALID', message: '关键帧时间点必须是有效的秒数', status: 400 });
    }
    const rounded = Math.round(seconds * 1000) / 1000;
    if (!times.includes(rounded)) times.push(rounded);
  }
  if (!times.length) {
    throw new AppError({ code: 'CHARACTER_VIDEO_FRAME_TIMES_INVALID', message: '请选择 1-12 个关键帧时间点', status: 400 });
  }
  return times.sort((left, right) => left - right);
}

/**
 * 从视频建档的中间产物仍在这workKey 命名的子目录里：
 * 抽帧数character-video/，公网视频下载在 video-reverse/。成功或失败都一起清掉上
 */
async function removeCharacterVideoWork(workKey: string) {
  await Promise.all([
    fs.rm(path.join(mediaDir, 'character-video', workKey), { recursive: true, force: true }),
    fs.rm(path.join(mediaDir, 'video-reverse', workKey), { recursive: true, force: true }),
  ]).catch(() => undefined);
}

/**
 * 只抽帧、不认人：让用户在候选帧里自己挑参、图片
 * 返回 data URI 是为了临时目录可以立刻删掉；确认建档时会按同样的抽帧数重新抽一遍参
 */
app.post('/api/character-profiles/from-video/frames', async (req: Request, res: Response) => {
  const workKey = randomUUID();
  try {
    enforceGenerateRateLimit(req);
    const videoUrl = typeof req.body?.video_url === 'string' ? req.body.video_url.trim() : '';
    if (!videoUrl) {
      throw new AppError({ code: 'CHARACTER_VIDEO_REQUIRED', message: '请提供要从中建立人物原型的视频', status: 400 });
    }
    const frameLimit = characterVideoFrameLimit(req.body?.frame_limit);
    const source = await resolveVideoReverseSource({ videoUrl, runId: workKey });
    const observation = await observeVideo({
      file: source.localFile,
      mediaRoot: mediaDir,
      runId: workKey,
      frameLimit,
      subdir: 'character-video',
    });
    const frames = await Promise.all(observation.frames.map(async (frame) => {
      const bytes = await fs.readFile(safeMediaPath(frame.relativePath));
      return {
        index: frame.index,
        ptsSeconds: frame.ptsSeconds,
        ptsExact: frame.ptsExact,
        dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}`,
      };
    }));
    // 帧已经读进内存，先把临时目录删掉再回包，避免客户端收到响应后还能看到残留目录不
    await removeCharacterVideoWork(workKey);
    res.json({
      frames,
      durationSeconds: observation.probe.durationSeconds,
      width: observation.probe.width,
      height: observation.probe.height,
      notes: observation.notes,
    });
  } catch (err) {
    respondError(res, err, { code: 'CHARACTER_VIDEO_FRAMES_FAILED', message: '候选帧提取失败，请重试', status: 500 });
  } finally {
    await removeCharacterVideoWork(workKey);
  }
});

/**
 * 人物原型：从一段视频建档时
 *
 * 抽帧 的视觉模型认人（名称/ 语言 / 描述 / 选帧）→ 拼参考图 频建档 →（可选）直接生成三、图片
 * 与视频反推的 analyze 一样是同步请求：抽帧是本机 ffmpeg，认人是一次模型调用，
 * 链路长度有界且每一步都会失败得很清楚，不值得为它再加一张任务表中
 * `frames` 显式给出时按用户手选拼图，模型只负责名称与描述；不传则保持原来的自动选帧数
 * `media/character-video/<key>/` 只在建档过程中存在：参考图片media() 收进
 * `media/characters/` 之后就把抽帧目录删掉，不给存储统计留永远不清理的碎文件准
 */
app.post('/api/character-profiles/from-video', async (req: Request, res: Response) => {
  const workKey = randomUUID();
  const workDir = path.join(mediaDir, 'character-video', workKey);
  try {
    enforceGenerateRateLimit(req);
    const videoUrl = typeof req.body?.video_url === 'string' ? req.body.video_url.trim() : '';
    if (!videoUrl) {
      throw new AppError({ code: 'CHARACTER_VIDEO_REQUIRED', message: '请提供要从中建立人物原型的视频', status: 400 });
    }
    const frameLimit = characterVideoFrameLimit(req.body?.frame_limit);
    const requestedTimes = characterVideoSelectedTimes(req.body?.frame_times);
    if (requestedTimes && req.body?.frames != null) {
      throw new AppError({ code: 'CHARACTER_VIDEO_FRAME_SOURCE_CONFLICT', message: 'frames 与 frame_times 只能传一种选帧方式', status: 400 });
    }
    const requestedFrames = characterVideoSelectedFrames(req.body?.frames);
    const requestedName = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    const generateTurnaround = req.body?.generate_turnaround !== false;

    const source = await resolveVideoReverseSource({ videoUrl, runId: workKey });
    const observation = await observeVideo({
      file: source.localFile,
      mediaRoot: mediaDir,
      runId: workKey,
      frameLimit: requestedTimes ? Math.max(2, requestedTimes.length) : frameLimit,
      ...(requestedTimes ? { sampleAt: requestedTimes, exactSampleAt: true } : {}),
      subdir: 'character-video',
    });
    if (requestedFrames && requestedFrames.some((index) => index > observation.frames.length)) {
      throw new AppError({
        code: 'CHARACTER_VIDEO_FRAMES_OUT_OF_RANGE',
        message: `这次只抽取 ${observation.frames.length} 帧，选中的帧号超出范围，请重新提取后再选`,
        status: 409,
      });
    }

    // 认人：帧按时间顺序给出，模型负责给出名称、母语口音、人物描述，并返回一份参考帧、议。
    // 自动路径的它是keep 选帧；用户手选时 keep 只作参考，真正拼图的是 requestedFram。s写
    // 已有名字一并交给模型排除，避免同一个库里冒出两个同名、色版
    const existingNames = await characterProfileService.names();
    const customDescription = characterCustomDescription(req.body);
    const draft = characterVideoDraftPrompt(observation.frames.length, existingNames, customDescription);
    const resolvedFrames = await Promise.all(observation.frames.map(async (frame) => (await resolveImageInputForXai(frame.url)).url));
    const answer = await requestChatOptimizedPrompt({
      system: draft.system,
      user: [
        { type: 'text', text: draft.user },
        ...resolvedFrames.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
      ],
      maxTokens: CHAT_MAX_TOKENS,
      temperature: 0.4,
      label: '人物原型·视频',
    });
    let parsed: Record<string, unknown>;
    try {
      parsed = extractJsonObject(answer.prompt);
    } catch (error) {
      throw new AppError({
        code: 'CHARACTER_VIDEO_OUTPUT_INVALID',
        message: normalizeError(error, { code: 'CHARACTER_VIDEO_OUTPUT_INVALID', message: '模型没有返回可用的人物原型 JSON', status: 502 }).message,
        status: 502,
        retryable: true,
      });
    }
    const text = (value: unknown, limit: number) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');
    const language = text(parsed.language, 200);
    const notes = text(parsed.notes, 600);
    // 用户显式指定的名字照用；没填就从本地姓名库随机取一个库里没用过的（名字不再由模型起）。
    const description = text(parsed.description, 2000) || customDescription;
    const name = requestedName || randomCharacterName(existingNames, Math.random, dominantCharacterNameStyle(existingNames));
    if (!name) {
      throw new AppError({ code: 'CHARACTER_NAME_EXHAUSTED', message: '本地姓名库没有可用候选，请在请求里显式指定 name', status: 502 });
    }
    if (!description) {
      throw new AppError({ code: 'CHARACTER_VIDEO_DESCRIPTION_MISSING', message: '模型没有给出角色描述，无法建档', status: 502 });
    }

    // 用户手选帧号或手选时间点时就只按手选拼图；模型回填的 keep 只在自动路径生效。
    const kept = requestedTimes
      ? observation.frames.map((frame) => frame.index)
      : requestedFrames ?? selectedFrameIndices(parsed.keep, observation.frames.length);
    if (!requestedFrames && !requestedTimes && Array.isArray(parsed.keep) && !kept.length) {
      throw new AppError({
        code: 'CHARACTER_VIDEO_NO_SUBJECT',
        message: notes || '这些帧里找不到可辨认的主体，换一段主体更清楚的视频再试',
        status: 422,
      });
    }
    const chosen = (kept.length ? kept : observation.frames.map((frame) => frame.index)).map((index) => observation.frames[index - 1]);

    const sheetFile = path.join(workDir, 'sheet.png');
    await fs.mkdir(workDir, { recursive: true });
    const sheet = await composeContactSheet({ files: chosen.map((frame) => safeMediaPath(frame.relativePath)), outputFile: sheetFile });

    // 参考图只能力data URI 进人物库（media() 会把字节收进 media/characters/ 并做签名校验），
    // 所以这里把刚拼好的成读取data URI；拼图本身超过人物图片上限时先缩图，
    // 否则「帧太多拼得太大」会变成一个防不住的建档失败时
    const toProfileImage = async (file: string) => {
      const bytes = await fs.readFile(file);
      return bytes.length > CHARACTER_IMAGE_MAX_BYTES
        ? (await shrinkImageForProfile(file)).dataUri
        : `data:image/png;base64,${bytes.toString('base64')}`;
    };
    const profileImageUrl = await toProfileImage(sheetFile);

    // 另制头肩身份参考，完整截图拼图独立保留；无有效框时沿用完整参考图
    const crop = parseHeadShoulderCrop(parsed.crop);
    let turnaroundImageUrl: string | undefined;
    let faceSheet: ContactSheetResult | null = null;
    if (crop) {
      const faceFile = path.join(workDir, 'face.png');
      faceSheet = await composeContactSheet({ files: chosen.map((frame) => safeMediaPath(frame.relativePath)), outputFile: faceFile, crop });
      turnaroundImageUrl = await toProfileImage(faceFile);
    }

    const profile = await characterProfileService.save({
      name,
      description,
      customDescription,
      imageUrl: profileImageUrl,
      turnaroundImageUrl,
    });

    let generationId: number | null = null;
    let turnaroundError: PublicError | null = null;
    if (generateTurnaround) {
      try {
        const submitted = await submitCharacterTurnaround(profile, req);
        if ('__error' in submitted) turnaroundError = submitted.__error as PublicError;
        else generationId = submitted.id;
      } catch (error) {
        // 原型已经建好了，三视图只是加分项：失败如实返回，不把整个建档翻成」败时
        turnaroundError = normalizeError(error, { code: 'CHARACTER_TURNAROUND_FAILED', message: '三视图生成提交失败', status: 500 });
      }
    }

    // 参考图已经过收到media/characters/，抽帧目录到此为歃6。9。?
    await removeCharacterVideoWork(workKey);

    res.status(201).json({
      profile,
      source: {
        video_url: videoUrl,
        kind: source.kind,
        duration_seconds: observation.probe.durationSeconds,
        width: observation.probe.width,
        height: observation.probe.height,
      },
      frames: observation.frames.length,
      kept: kept.length ? kept : observation.frames.map((frame) => frame.index),
      language,
      notes,
      sheet: { columns: sheet.columns, rows: sheet.rows, width: sheet.width, height: sheet.height },
      turnaround_sheet: faceSheet
        ? { crop, columns: faceSheet.columns, rows: faceSheet.rows, width: faceSheet.width, height: faceSheet.height }
        : null,
      observation_notes: observation.notes,
      generationId,
      turnaround_error: turnaroundError,
    });
  } catch (err) {
    // 建档失败时把中间产物带走，别的media/ 里留下没人认领的「帧数
    await removeCharacterVideoWork(workKey);
    respondError(res, err, { code: 'CHARACTER_VIDEO_PROFILE_FAILED', message: '从视频建立人物原型失败，请稍后重试', status: 500 });
  }
});

const longVideoItemStore=createLongVideoItemStore({run:runAsync,get:getAsync,all:allAsync});
const longVideoService = createLongVideoService({
  syncItem:longVideoItemStore.sync,
  removeItems: longVideoItemStore.remove,
  characters: characterProfileService.snapshots,
  scene: sceneProfileService.snapshot,
  mediaRoot: mediaDir,
  run: runAsync,
  get: getAsync,
  all: allAsync,
  binding: () => {
    const binding = capabilityRuntime.video;
    return { providerId: binding.providerId, providerName: binding.providerName, baseUrl: binding.baseUrl, modelId: binding.modelId, family: detectProviderFamily(binding.baseUrl, binding.modelId) };
  },
  /** 任务页显式换绑：只认已配置账号，家族由地址与模型推出，不写回全局绑定性*/
  resolveVideoBinding: async (input) => {
    if (input.providerId == null) return null;
    const row = await getAsync<ApiProviderRow>('SELECT * FROM api_providers WHERE id=?', [Number(input.providerId)]);
    if (!row) return null;
    return { providerId: row.id, providerName: row.name, baseUrl: row.base_url, modelId: input.modelId, family: detectProviderFamily(row.base_url, input.modelId) };
  },
  chat: (system, user, maxTokens) => requestChatOptimizedPrompt({ system, user, maxTokens, temperature: 0.25, label: '长视频改写' }),
  /**
   * 长视频分段与创作栏共用来一次H3 链路：素材清单区分镜计划 择模仿未
   * 这里只把分段的实际素材（承接帧、人物图/声音、场景库图）装成 H3 上下文，
   * 三步仍由 optimizePromptForMedia 统一执行与校验；退回原稿时调用方拒绝提交失
   */
  h3Optimize: async (input) => {
    const characters: H3CharacterReference[] = input.characters.map((character) => {
      const binding = input.bindings.find((item) => item.id === character.id);
      return {
        name: character.name,
        description: character.description,
        ...(binding?.imageNumber ? { imageNumber: binding.imageNumber } : {}),
        ...(binding?.imageNumbers?.length ? { imageNumbers: binding.imageNumbers } : {}),
        ...(binding?.audioNumber ? { audioNumber: binding.audioNumber } : {}),
      };
    });
    const script = h3CharacterScript(input.prompt, characters);
    const method =
      input.direction && input.direction.preset !== 'none'
        ? compileDirectingMethod(input.direction.preset, input.direction.strength, {
            shot_reconstruction: input.direction.shotReconstruction,
            narrative_reconstruction: false,
          })
        : null;
    const styleSentence = resolveStylePresetSentence(input.direction?.stylePreset || '', script);
    const optimized = await optimizePromptForMedia({
      prompt: script,
      kind: 'video',
      mode: 'generate',
      enabled: true,
      strategy: 'h3_style',
      directingMethod: method,
      styleSentence: styleSentence || null,
      characters,
      minimaxH3Context: {
        prompt: script,
        duration: input.durationSeconds,
        ratio: input.aspectRatio,
        referenceImageUrls: input.referenceImageUrls,
        referenceAudioUrls: input.referenceAudioUrls,
        ...(input.anchorPictureNotes ? { anchorPictureNotes: input.anchorPictureNotes } : {}),
      },
    });
    return {
      prompt: ensureStyleLead(optimized.optimized, styleSentence),
      warning: optimized.warning,
      reverted: optimized.reverted,
      provider: optimized.provider,
      model: optimized.model,
      shotPlan: optimized.shotPlan,
      metrics: optimized.metrics,
    };
  },
  createGeneration: async (input) => {
    const result = await createVideoGeneration({ ...input, optimize_prompt: false, mode: 'generate', rateLimitKey: 'long-video' });
    const tracked=await longVideoItemStore.recover(input.idempotencyKey);
    if ('__error' in result) return { id: result.generation?.id, assetId:tracked?.assetId, __error: result.__error };
    if(!tracked)return {id:result.id,__error:{code:'LONG_VIDEO_ASSET_UNCONFIRMED',message:'提交资源未确认，禁止把其他段资源当作本段'}};
    return tracked;
  },
  generation: async (id) => {
    const row = await getAsync<GenerationRow>('SELECT * FROM generations WHERE id=?', [id]);
    return row ? await withAssets(row, { slim: true }) : undefined;
  },
  asset: (id) => getAsync<AssetRow>('SELECT * FROM media_assets WHERE id=?', [id]),
  recoverGeneration: longVideoItemStore.recover,
  respondError,
  idempotencyKey: readIdempotencyKey,
});
longVideoService.register(app);
const narrativeService = createNarrativeService({ mediaRoot: mediaDir, run: runAsync, get: getAsync, all: allAsync, respondError });
narrativeService.register(app);

// 上传体超限由 body-parser / raw-body 在进入路由前抛出；若不接管会走默认 HTML
// 错误页并打印整段堆栈，前端也拿不到可读原因。这里只把 413 转成结构化 JSON。
app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
  const status = typeof (error as { status?: unknown })?.status === 'number' ? (error as { status: number }).status : 0;
  const tooLarge = (error as { type?: unknown })?.type === 'entity.too.large' || status === 413;
  if (!tooLarge) {
    next(error);
    return;
  }
  const fallback =
    req.path === '/api/vchat/uploads'
      ? {
          code: 'VCHAT_VIDEO_TOO_LARGE',
          message:
            VIDEO_REVERSE_MAX_SOURCE_BYTES > 0
              ? `视频超过 ${Math.round(VIDEO_REVERSE_MAX_SOURCE_BYTES / 1024 ** 2)}MB 上限`
              : '视频过大',
          status: 413,
        }
      : {
          code: 'REQUEST_BODY_TOO_LARGE',
          message: `请求体超过 ${Math.round(MAX_JSON_BODY_BYTES / 1024 ** 2)}MB 上限`,
          status: 413,
        };
  respondError(res, new AppError(fallback), fallback);
});

await ensureMediaDir();
await ensureSchema();
await characterProfileService.init();
await sceneProfileService.init();
await longVideoItemStore.init();
await longVideoService.init();
await narrativeService.init();
await longVideoService.syncItems();

app.listen(PORT, HOST, () => {
  console.log(`Server running on http://${HOST}:${PORT}`);
  console.log(`DB: ${dbPath}`);
  console.log(`Media: ${mediaDir}`);
  console.log(
    `Bindings: chat=${capabilityRuntime.chat.providerName}/${capabilityRuntime.chat.modelId}, image=${capabilityRuntime.image.providerName}/${capabilityRuntime.image.modelId}, video=${capabilityRuntime.video.providerName}/${capabilityRuntime.video.modelId}`,
  );
  void failInterruptedPreSubmitVideos()
    .then(() => resumePendingVideos())
    .then(() => failInterruptedImageJobs())
    .then(() => characterVideoTurnaround.resume())
    .catch((error) => {
      console.error('Failed to recover pending jobs after startup:', error);
    });
  // Ordinary video jobs keep advancing after the browser stops polling, across
  // the wait-loop limit and even if nobody refreshes them again.
  videoBackgroundSync.start();
  // The MV pipeline runs without a browser: pending generations advance, the
  // finished clips get verified, the rejected ones are re-generated.
  setInterval(() => {
    void tickMvPipeline();
  }, 15_000);
});
