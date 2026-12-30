import { AppError } from './errors.js';
import { isGrokSubscriptionBaseUrl } from './grok-subscription.js';
import {
  AUTODL_ACTION_INT8_WORKFLOW,
  AUTODL_TITI_WORKFLOW,
  AUTODL_TITI_WORKFLOW_PATH,
  AUTODL_TITIM_WORKFLOW,
  AUTODL_TITIM_WORKFLOW_PATH,
  AUTODL_TITIM_MAX_CHARACTER_IMAGES,
  AUTODL_WORKFLOWS_WITHOUT_SQUARE,
  isAutoDlCharacterReplaceWorkflow,
  isAutoDlTitimWorkflow,
} from '../shared/autodl-workflows.js';

/**
 * Provider-family adapter layer.
 *
 * GrokMaker's generation flows are shaped after the xAI / Grok contract
 * (image: sync `/v1/images/generations` with `n`; video: async
 * `/v1/videos/generations` + `request_id` + `status: done` poll with
 * `video.url`). Some gateways — currently agnes-ai — speak a slightly
 * different dialects:
 *
 * - agnes image (`agnes-image-2.1-flash`): sync, but NO `n` (one image per
 *   call), `size`/`ratio` instead of `resolution`/`aspect_ratio`,
 *   `response_format` lives under `extra_body`, and image edit source is an
 *   `extra_body.image[]` array instead of `image: { url, type }`.
 * - agnes video (`agnes-video-v2.0`): async task creation at `/v1/videos`
 *   returning `task_id`, poll result uses `status: completed` with the file
 *   at `metadata.url` and duration in `seconds`.
 * - AutoDL.Art MiniMax H3: two independent ComfyUI workflows (text-to-video
 *   and first+last-frame video), both returning a nested `data.task_id` and
 *   polling through the shared ComfyUI result endpoint.
 * - MiniMax 官方 H3 (platform.minimax.cn / platform.minimaxi.com): async
 *   `POST /v2/video_generation` with a multimodal `content` array returning
 *   `task_id`, polled at `GET /v2/query/video_generation/{task_id}` where the
 *   file lives at `task.content.url` and `task.status` is
 *   `queued|running|succeeded|failed|cancelled`. The same task object is shared
 *   with `POST /v2/video_regeneration` (768P → 2K), which is what
 *   `adaptVideoRegeneration` builds.
 * - apiaw / Wan3 (`w3.0-video`): async `POST /v1/videos` returning `task_id`,
 *   polled at `GET /v1/videos/{task_id}` (`queued|in_progress|completed|failed`),
 *   with the bytes at `GET /v1/videos/{task_id}/content`. Three mutually
 *   exclusive modes are selected by `metadata.mode`: `text`, `keyframe`
 *   (`images[0]` first frame, `images[1]` optional last frame) and `reference`
 *   (up to 10 images and 5 mp3/wav audios). The relay documents "publicly
 *   reachable http(s) URL" for every asset, but accepts base64 data URIs, so
 *   local media is inlined instead of being published.
 * - GoAnyAI（goanyai.com）：OpenAI 兼容的异步视频接口，任务创建
 *   `POST /v1/videos` 返回 `{ id, status: "processing" }`，轮询
 *   `GET /v1/videos/{task_id}` 返回 `{ status: "succeeded", result: { video } }`。
 *   入参是 `prompt` / `ratio` / `resolution` / `seconds` / `image_url` /
 *   `audio_url` / `video_url`（`ratio` 枚举 9:16、16:9、1:1、4:3、3:4、21:9，
 *   `resolution` 只有 480p、768p，`seconds` 是 4–30 的整数）。
 * - OpenRouter Image API: image generation and edits share `/v1/images`;
 *   edits use `input_references`, and responses are base64 `b64_json` items.
 * - OpenAI Images API（`gpt-image-*`，例如 pptoken 上的 `gpt-image-2`）：
 *   `size` 是唯一的尺寸参数（`1k/2k/4k` → 按比例算到 16 倍数、
 *   总像素 655,360–8,294,400、长边 ≤3840），不认 xAI 的
 *   `resolution`/`aspect_ratio`；编辑走官方 multipart，图片以文件字段上传。
 *   响应默认就是 `b64_json`——转发站把 `url` 回成自家/上游 CDN 地址时，
 *   本机既拿不到鉴权也连不上（实测 imgen.x.ai 连不通、中转站 CDN 401/404），
 *   所以这一族显式不走 `url`。
 *
 * The adapters below are pure functions keyed on a detected family; the
 * `grok`/`generic` families are pass-through so existing behavior is byte
 * for byte unchanged.
 */

export type ProviderFamily =
  | 'grok'
  | 'grok-subscription'
  | 'agnes'
  | 'autodl'
  | 'minimax'
  | 'apiaw'
  | 'goanyai'
  | 'openrouter'
  | 'openai-image'
  | 'local-z-image'
  | 'local-qwen-image'
  | 'generic';

export const AGNES_IMAGE_MODEL = 'agnes-image-2.1-flash';
export const AGNES_VIDEO_MODEL = 'agnes-video-v2.0';
export const MINIMAX_VIDEO_MODEL = 'MiniMax-H3';
/** 极速版：只有 480P / 768P，没有 2K。 */
export const MINIMAX_VIDEO_MODEL_MAX = 'MiniMax-H3-Max';
/** 视频再生成只输出 2K，且只支持 MiniMax-H3。 */
export const MINIMAX_REGENERATION_RESOLUTION = '2K';
export const AUTODL_H3_T2V_WORKFLOW = 'minimax_h3_lightx2v_no_pic';
export const AUTODL_H3_FRAME_WORKFLOW = 'minimax_h3_lightx2v';
export const AUTODL_H3_MULTI_IMAGE_WORKFLOW = 'minimax_h3_image_audio_to_video_v2_15s';
/** 多图多音频高速版：同一入参契约，步数更少、更快。 */
export const AUTODL_H3_MULTI_IMAGE_WORKFLOW_FAST = 'minimax_h3_zm_u08';
/** 多图多音频升级版：同一入参契约，画质优先级更高。 */
export const AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO = 'minimax_h3_zm_u24';
/**
 * 九图三音画质增强版：同一多图契约，但 `resolution` 换成带像素尺寸的枚举
 * （480p / 768p / 1088p / 1440p，只有横竖），并多一个 `mode`（高速 / 高质，默认高质）。
 * 768p 的实际高度是 1376（u24 是 1344），不是同一张画面。
 */
export const AUTODL_H3_MULTI_IMAGE_WORKFLOW_803 = 'minimax_h3_803';
/**
 * 超清画质版（30 步）：同一多图契约，`resolution` 多出 960p 横竖，`seed` 可锁。
 */
export const AUTODL_H3_MULTI_IMAGE_WORKFLOW_ULTRA = 'minimax_h3_zm_u30';
/**
 * 影视画质版：同一多图契约和 resolution 枚举（480p / 768p / 960p），
 * 但 `input_rules` 里**没有 `seed`** —— 种子由工作流内部决定，发了也不会生效；
 * 参考音频也只收 mp3 / wav（u30 那份还收 flac）。
 */
export const AUTODL_H3_MULTI_IMAGE_WORKFLOW_CINEMA = 'minimax_h3_zm_nono';
/**
 * 动作优化版（官方 INT8 非剪枝权重）：同一多图契约，`resolution` 含 1:1，
 * `prompt` 上限是 15000（其余多图工作流为 20000）。
 */
export const AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION = AUTODL_ACTION_INT8_WORKFLOW;
export const AUTODL_H3_ACTION_MAX_PROMPT_CHARS = 15000;
/**
 * 角色动迁替换（TiTi）：`ref_image`（一张角色图）+ `ref_video`（引导视频）+ 可选
 * `prompt` / `duration`(5–25) / `resolution`(768p 横竖)。它不是「生成」而是「替换」，
 * 所以提交走视频编辑模式，宽高比跟引导视频走。目录 id 见 shared/autodl-workflows.ts。
 */
export const AUTODL_H3_TITI_WORKFLOW = AUTODL_TITI_WORKFLOW;
export const AUTODL_H3_TITI_WORKFLOW_PATH = AUTODL_TITI_WORKFLOW_PATH;
export const AUTODL_TITI_DURATION_MIN = 5;
export const AUTODL_TITI_DURATION_MAX = 25;
export const AUTODL_TITI_DEFAULT_DURATION = 10;
export const AUTODL_TITI_MAX_PROMPT_CHARS = 2048;
/**
 * 多角色动迁替换（TiTiM）：`ref_image_0` … `ref_image_8`（最多 9 张，按从左到右对应
 * 引导视频里的角色）+ `ref_video` + 可选 `prompt` / `duration`(5–25) /
 * `resolution`(768p 横竖) / `video_subject_to_replace`（英文检测类型，默认 person）。
 * 与 TiTi 同一套编辑提交形态，区别只在角色图张数与检测类型。
 */
export const AUTODL_H3_TITIM_WORKFLOW = AUTODL_TITIM_WORKFLOW;
export const AUTODL_H3_TITIM_WORKFLOW_PATH = AUTODL_TITIM_WORKFLOW_PATH;
/** 上游 `video_subject_to_replace` 是英文自由文本；本地只做长度与字符集护栏。 */
export const AUTODL_TITIM_MAX_SUBJECT_CHARS = 300;
/**
 * AutoDL H3 全系工作流的 prompt 上限。
 *
 * 实测 `GET /api/v1/comfyui/workflows/{uuid}` 的 `input_rules`：nono / u30 / u24 /
 * u08 / 803 / 15s / lightx2v / lightx2v_no_pic 八条工作流的 prompt 一律
 * `max_length: 20000`。超过就是上游拒收（`参数: prompt 的长度: N 大于最大长度
 * 20000`），所以本地先拦，别让用户等到出图失败才知道。
 */
export const AUTODL_H3_MAX_PROMPT_CHARS = 20000;
export const LOCAL_Z_IMAGE_MODEL = 'z-image-local';

// ---------------------------------------------------------------------------
// apiaw / Wan3（w3.0-video）
// ---------------------------------------------------------------------------

export const APIAW_VIDEO_MODEL = 'w3.0-video';
/** 文档枚举：16:9 / 4:3 / 1:1 / 3:4 / 9:16。 */
export const APIAW_VIDEO_RATIOS = new Set(['16:9', '4:3', '1:1', '3:4', '9:16']);
/** 文档枚举：480p / 720p / 1080p。 */
export const APIAW_VIDEO_RESOLUTIONS = new Set(['480p', '720p', '1080p']);
export const APIAW_MAX_REFERENCE_IMAGES = 10;
/** 参考音频最多 5 个，且只收 mp3 / wav（其余格式在出站前就会被拒）。 */
export const APIAW_MAX_REFERENCE_AUDIOS = 5;
/** 参考音频合计秒数上限。文档约束，本机只在出站前校验格式与个数，不下载远端音频量时长。 */
export const APIAW_MAX_REFERENCE_AUDIO_SECONDS = 15;
/** 输出时长区间；输出与参考视频秒数相加另有 30 秒上限（本机没有参考视频入口）。 */
export const APIAW_MIN_DURATION = 2;
export const APIAW_MAX_DURATION = 30;

/** `metadata.mode` 的三个互斥取值。 */
export type ApiawVideoMode = 'text' | 'keyframe' | 'reference';

/**
 * 由素材推断 `metadata.mode`。首尾帧与参考素材是两套互斥合同，同时出现直接拒绝，
 * 而不是让上游去挑一个（那样会扣费后失败）。
 */
export function apiawVideoMode(input: {
  imageUrl?: string | null;
  lastFrameUrl?: string | null;
  referenceImageUrls?: string[] | null;
  referenceAudioUrls?: string[] | null;
}): ApiawVideoMode {
  const references = [
    ...(input.referenceImageUrls || []),
    ...(input.referenceAudioUrls || []),
  ].filter(Boolean).length;
  const frames = Boolean(input.imageUrl) || Boolean(input.lastFrameUrl);
  if (references > 0 && frames) {
    throw new AppError({
      code: 'APIAW_VIDEO_INPUT_CONFLICT',
      message: 'Wan3 的首尾帧与参考素材不能同时提交，请只选择一种视频模式',
      status: 400,
      retryable: false,
    });
  }
  if (references > 0) return 'reference';
  if (frames) return 'keyframe';
  return 'text';
}

/** 输出秒数。文档要求 `seconds` 是字符串、`duration` 是同一数值的整数。 */
export function apiawVideoDuration(duration?: number | null): number {
  const seconds = duration == null ? 5 : Math.round(Number(duration));
  if (!Number.isInteger(seconds) || seconds < APIAW_MIN_DURATION || seconds > APIAW_MAX_DURATION) {
    throw new AppError({
      code: 'APIAW_DURATION_INVALID',
      message: `Wan3 视频时长必须是 ${APIAW_MIN_DURATION}–${APIAW_MAX_DURATION} 秒的整数`,
      status: 400,
      retryable: false,
    });
  }
  return seconds;
}

/** 画幅。空值落到 16:9；给了不认识的档位就报错，不静默改档。 */
export function apiawVideoRatio(aspectRatio?: string | null): string {
  const requested = (aspectRatio || '').trim();
  if (!requested) return '16:9';
  if (!APIAW_VIDEO_RATIOS.has(requested)) {
    throw new AppError({
      code: 'APIAW_RATIO_UNSUPPORTED',
      message: `Wan3 不支持画幅 ${requested}，请选择 16:9、4:3、1:1、3:4 或 9:16`,
      status: 400,
      retryable: false,
    });
  }
  return requested;
}

/** 分辨率。空值落到 720p；给了不认识的档位就报错，不静默降级。 */
export function apiawVideoResolution(resolution?: string | null): string {
  const requested = (resolution || '').trim().toLowerCase();
  if (!requested) return '720p';
  if (!APIAW_VIDEO_RESOLUTIONS.has(requested)) {
    throw new AppError({
      code: 'APIAW_RESOLUTION_UNSUPPORTED',
      message: `Wan3 只支持 480p、720p、1080p，收到 ${resolution}`,
      status: 400,
      retryable: false,
    });
  }
  return requested;
}

// ---------------------------------------------------------------------------
// GoAnyAI（goanyai.com）
// ---------------------------------------------------------------------------

/** 文档枚举：9:16 / 16:9 / 1:1 / 4:3 / 3:4 / 21:9。 */
export const GOANYAI_VIDEO_RATIOS = new Set(['9:16', '16:9', '1:1', '4:3', '3:4', '21:9']);
/** 文档枚举：480p / 768p。 */
export const GOANYAI_VIDEO_RESOLUTIONS = new Set(['480p', '768p']);
export const GOANYAI_MIN_DURATION = 4;
export const GOANYAI_MAX_DURATION = 30;
export const GOANYAI_MAX_REFERENCE_IMAGES = 9;
export const GOANYAI_MAX_REFERENCE_AUDIOS = 3;
/** 官方调用示例里的默认视频模型。 */
export const GOANYAI_VIDEO_MODEL = 'MiniMax-H3';

/** 画幅。空值落到 16:9；文档枚举外的档位直接报错，不静默改档。 */
export function goanyaiVideoRatio(aspectRatio?: string | null): string {
  const requested = (aspectRatio || '').trim().replace(/\s+/g, '');
  if (!requested || requested === 'auto') return '16:9';
  if (GOANYAI_VIDEO_RATIOS.has(requested)) return requested;
  // 官方枚举里没有 2:3 / 3:2，映射到邻近档位（与 MiniMax 官方同一处理）。
  if (requested === '2:3') return '3:4';
  if (requested === '3:2') return '4:3';
  throw new AppError({
    code: 'GOANYAI_RATIO_UNSUPPORTED',
    message: `GoAnyAI 视频画幅只支持 ${[...GOANYAI_VIDEO_RATIOS].join('、')}，收到 ${requested}`,
    status: 400,
    retryable: false,
  });
}

/** 分辨率。空值落到 768p。 */
export function goanyaiVideoResolution(resolution?: string | null): string {
  const requested = (resolution || '').trim().toLowerCase();
  if (!requested) return '768p';
  if (GOANYAI_VIDEO_RESOLUTIONS.has(requested)) return requested;
  throw new AppError({
    code: 'GOANYAI_RESOLUTION_UNSUPPORTED',
    message: `GoAnyAI 视频分辨率只支持 480p、768p，收到 ${resolution}`,
    status: 400,
    retryable: false,
  });
}

/** 时长。文档枚举是 4–30 秒的整数，默认 6 秒。 */
export function goanyaiVideoDuration(duration?: number | null): number {
  const requested = duration == null ? 6 : Math.round(Number(duration));
  if (
    !Number.isFinite(requested) ||
    requested < GOANYAI_MIN_DURATION ||
    requested > GOANYAI_MAX_DURATION
  ) {
    throw new AppError({
      code: 'GOANYAI_DURATION_INVALID',
      message: `GoAnyAI 视频时长必须是 ${GOANYAI_MIN_DURATION}–${GOANYAI_MAX_DURATION} 秒的整数`,
      status: 400,
      retryable: false,
    });
  }
  return requested;
}

/**
 * GoAnyAI 的参考素材（参考图 / 参考音频 / 参考视频）必须是公网 http(s) 地址。
 *
 * 实测（2026-10-28）：上游渠道回的是
 * `reference must be a public http(s) URL (this channel cannot fetch data URLs or uploaded files)`，
 * 内联字节与上传文件一律不收，所以这里在提交前就挡住，别让用户等任务跑完才看到 400。
 */
export function assertGoAnyAiPublicReference(value: string | null | undefined, label: string): string {
  const url = String(value || '').trim();
  if (!miniMaxBaseVideoUrlIsPublic(url)) {
    throw new AppError({
      code: 'GOANYAI_REFERENCE_NOT_PUBLIC',
      message: `GoAnyAI ${label}只接受公网可访问的 http(s) 地址（该渠道不收内联文件或本机地址）`,
      status: 400,
      retryable: false,
    });
  }
  return url;
}

export interface CatalogModel {
  id: string;
  kind: 'image' | 'video';
  ownedBy: string | null;
}
/** Built-in catalog used when a provider exposes no documented model list. */
export const AGNES_MODEL_CATALOG: CatalogModel[] = [
  { id: AGNES_IMAGE_MODEL, kind: 'image', ownedBy: 'agnes-ai' },
  { id: AGNES_VIDEO_MODEL, kind: 'video', ownedBy: 'agnes-ai' },
];

export const AUTODL_MODEL_CATALOG: CatalogModel[] = [
  { id: AUTODL_H3_T2V_WORKFLOW, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_FRAME_WORKFLOW, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_MULTI_IMAGE_WORKFLOW, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_MULTI_IMAGE_WORKFLOW_FAST, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_MULTI_IMAGE_WORKFLOW_803, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_MULTI_IMAGE_WORKFLOW_ULTRA, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_MULTI_IMAGE_WORKFLOW_CINEMA, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_TITI_WORKFLOW, kind: 'video', ownedBy: 'autodl.art' },
  { id: AUTODL_H3_TITIM_WORKFLOW, kind: 'video', ownedBy: 'autodl.art' },
];

/** 官方 MiniMax 平台没有 OpenAI 兼容的 /v1/models，用内置目录代替。 */
export const MINIMAX_MODEL_CATALOG: CatalogModel[] = [
  { id: MINIMAX_VIDEO_MODEL, kind: 'video', ownedBy: 'minimax' },
  { id: MINIMAX_VIDEO_MODEL_MAX, kind: 'video', ownedBy: 'minimax' },
];

/**
 * All multi-image/audio workflows share one request contract
 * (`ref_image_N` / `ref_audio_N` / `duration` / `resolution` / `seed`), so an
 * explicit model id within this set selects which one runs.
 */
export const AUTODL_H3_MULTI_IMAGE_WORKFLOWS = new Set<string>([
  AUTODL_H3_MULTI_IMAGE_WORKFLOW,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_FAST,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_803,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_ULTRA,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_CINEMA,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION,
]);

/**
 * Documented `input_rules` 没有 `seed` 的工作流：种子由工作流内部决定。
 * 这几个不往请求体里塞 `seed`，以免参数表外的字段被上游判成非法。
 */
export const AUTODL_WORKFLOWS_WITHOUT_SEED = new Set<string>([
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_CINEMA,
]);

/** Workflows whose documented `resolution` enum has no square option. */
export const AUTODL_SQUARE_UNSUPPORTED_WORKFLOWS = new Set<string>(AUTODL_WORKFLOWS_WITHOUT_SQUARE);

/**
 * Documented default for the multi-image workflows' required `ref_image_0`
 * (AutoDL's own blank PNG). Sending it explicitly is what lets a text-only
 * prompt run through those higher-quality workflows.
 */
export const AUTODL_BLANK_IMAGE_URL =
  'https://codewithgpu.ks3-cn-beijing.ksyuncs.com/comfyui_api/blank/blank.png';

/**
 * Detect the provider family from the base URL and/or the model id.
 * Model id wins when it is unambiguously namespaced (e.g. `agnes-*`), so a
 * relay gateway with a neutral base URL still routes through the right adapter.
 */
export function detectProviderFamily(baseUrl?: string | null, modelId?: string | null): ProviderFamily {
  const base = (baseUrl || '').toLowerCase();
  const model = (modelId || '').toLowerCase();
  // goanyai 自家也挂着 MiniMax-H3 这类模型 id，域名必须先判：否则同一族会被
  // 模型名前缀带去 MiniMax 官方的 `/v2/video_generation`，请求直接 404。
  if (base.includes('goanyai.com')) {
    return 'goanyai';
  }
  if (
    base.includes('agnes-ai.com') ||
    base.includes('apihub.agnes') ||
    model.startsWith('agnes-')
  ) {
    return 'agnes';
  }
  if (base.includes('autodl.art') || model.startsWith('minimax_h3_')) {
    return 'autodl';
  }
  if (
    base.includes('api.minimax.cn') ||
    base.includes('api.minimaxi.com') ||
    model.startsWith('minimax-h3')
  ) {
    return 'minimax';
  }
  // apiaw 的 w3.0-video 就是 Wan3。模型名本身已经足够特指（同厂还换过域名），
  // 所以按 agnes 的做法：模型名优先，域名兜底。
  if (base.includes('apiaw.com') || model.startsWith(APIAW_VIDEO_MODEL)) {
    return 'apiaw';
  }
  if (base.includes('openrouter')) {
    return 'openrouter';
  }
  // Grok Build 订阅代理只认 CLI 会话头，不是普通 Bearer 中转；必须先于
  // `grok-*` 模型名判定，否则会被当成 api.x.ai 的 Key 通道。
  if (isGrokSubscriptionBaseUrl(base)) {
    return 'grok-subscription';
  }
  // OpenAI 自家的图片模型不走 xAI 方言，模型名本身就足以判定（`openai/gpt-image-*`
  // 这类带命名空间的 OpenRouter id 上面已经拦下）。
  if (model.startsWith('gpt-image') || model.startsWith('chatgpt-image')) {
    return 'openai-image';
  }
  if (base === 'local://qwen-image-2.1') return 'local-qwen-image';
  // 本机 z-image 的判定以端点标记为准。模型名只在完全没有 baseUrl 时兜底：
  // 线上供应源一旦被填上残留的 `z-image-local` 模型，旧写法会把整条链路重新
  // 判成 local-z-image，于是“换回线上源”永远不生效（还顺手污染该源的模型目录）。
  if (
    base.startsWith('local://z-image') ||
    (!base && (model === LOCAL_Z_IMAGE_MODEL || model.startsWith('z-image-local')))
  ) {
    return 'local-z-image';
  }
  if (base.includes('api.x.ai') || model.startsWith('grok-') || model.startsWith('imagine-')) {
    return 'grok';
  }
  return 'generic';
}

// ---------------------------------------------------------------------------
// OpenAI Images API（gpt-image-*）
// ---------------------------------------------------------------------------

/**
 * gpt-image-2 的尺寸合同（见 pptoken 帮助页「4K 图片生成」）：
 * 长边 ≤ 3840、宽高都是 16 的倍数、长宽比 ≤ 3:1、总像素 655,360–8,294,400。
 */
const OPENAI_IMAGE_MIN_PIXELS = 655_360;
const OPENAI_IMAGE_MAX_PIXELS = 8_294_400;
const OPENAI_IMAGE_MAX_EDGE = 3840;
const OPENAI_IMAGE_MAX_ASPECT = 3;

/** 档位总像素目标：1k = 1024²，2k = 2048²，4k = 合同上限（16:9 恰好 3840×2160）。 */
const OPENAI_IMAGE_TIERS: Record<string, number> = {
  '1k': 1_048_576,
  '1024': 1_048_576,
  '2k': 4_194_304,
  '2048': 4_194_304,
  '4k': OPENAI_IMAGE_MAX_PIXELS,
  '4096': OPENAI_IMAGE_MAX_PIXELS,
};

function floorTo16(value: number): number {
  return Math.max(16, Math.floor(value / 16) * 16);
}

/** `16:9` → `[16, 9]`；`auto`/空值按 1:1 处理（OpenAI 没有 auto 尺寸）。 */
function parseAspectRatio(aspectRatio?: string | null): [number, number] {
  const raw = (aspectRatio || '').trim();
  const match = /^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/.exec(raw);
  if (!match) return [1, 1];
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [1, 1];
  return [width, height];
}

/** 按比例把档位总像素摊成合法的 `WxH`。 */
function openAiImageSizeForRatio(aspectRatio: string | null | undefined, budget: number): string {
  const [ratioWidth, ratioHeight] = parseAspectRatio(aspectRatio);
  const aspect = ratioWidth / ratioHeight;
  if (aspect > OPENAI_IMAGE_MAX_ASPECT || 1 / aspect > OPENAI_IMAGE_MAX_ASPECT) {
    throw new AppError({
      code: 'OPENAI_IMAGE_RATIO_UNSUPPORTED',
      message: `gpt-image 图片长宽比不能超过 ${OPENAI_IMAGE_MAX_ASPECT}:1`,
      status: 400,
      retryable: false,
    });
  }
  let width = floorTo16(Math.sqrt((budget * ratioWidth) / ratioHeight));
  let height = floorTo16(Math.sqrt((budget * ratioHeight) / ratioWidth));
  const edge = Math.max(width, height);
  if (edge > OPENAI_IMAGE_MAX_EDGE) {
    const scale = OPENAI_IMAGE_MAX_EDGE / edge;
    width = floorTo16(width * scale);
    height = floorTo16(height * scale);
  }
  while (width * height > budget) {
    if (width >= height) width -= 16;
    else height -= 16;
  }
  while (width * height < OPENAI_IMAGE_MIN_PIXELS) {
    if (width <= height) width += 16;
    else height += 16;
  }
  if (width * height > OPENAI_IMAGE_MAX_PIXELS || Math.max(width, height) > OPENAI_IMAGE_MAX_EDGE) {
    throw new AppError({
      code: 'OPENAI_IMAGE_SIZE_INVALID',
      message: 'gpt-image 尺寸超出上游限制，请改用 1k / 2k / 4k 档位',
      status: 400,
      retryable: false,
    });
  }
  return `${width}x${height}`;
}

/**
 * `resolution` 档位（1k/2k/4k）+ `aspect_ratio` → OpenAI 的 `size` 参数。
 * 也接受显式 `WxH`（按同一套合同校验），方便 agent/接口直接点名尺寸。
 */
export function openAiImageSize(
  aspectRatio?: string | null,
  resolution?: string | null,
): string {
  const requested = (resolution || '').trim().toLowerCase();
  if (!requested) return openAiImageSizeForRatio(aspectRatio, OPENAI_IMAGE_TIERS['1k']);
  const exact = /^(\d{2,5})x(\d{2,5})$/.exec(requested);
  if (exact) {
    const width = Number(exact[1]);
    const height = Number(exact[2]);
    const pixels = width * height;
    if (
      width % 16 !== 0 ||
      height % 16 !== 0 ||
      pixels < OPENAI_IMAGE_MIN_PIXELS ||
      pixels > OPENAI_IMAGE_MAX_PIXELS ||
      Math.max(width, height) > OPENAI_IMAGE_MAX_EDGE ||
      Math.max(width / height, height / width) > OPENAI_IMAGE_MAX_ASPECT
    ) {
      throw new AppError({
        code: 'OPENAI_IMAGE_SIZE_INVALID',
        message: `gpt-image 尺寸 ${requested} 不合法：长边 ≤ ${OPENAI_IMAGE_MAX_EDGE}、宽高为 16 的倍数、长宽比 ≤ ${OPENAI_IMAGE_MAX_ASPECT}:1、总像素 ${OPENAI_IMAGE_MIN_PIXELS}–${OPENAI_IMAGE_MAX_PIXELS}`,
        status: 400,
        retryable: false,
      });
    }
    return `${width}x${height}`;
  }
  const budget = OPENAI_IMAGE_TIERS[requested];
  if (!budget) {
    throw new AppError({
      code: 'OPENAI_IMAGE_RESOLUTION_UNSUPPORTED',
      message: 'gpt-image 图片档位只支持 1k / 2k / 4k（或显式 WxH 尺寸）',
      status: 400,
      retryable: false,
    });
  }
  return openAiImageSizeForRatio(aspectRatio, budget);
}

/** gpt-image-2 帮助页给出的推荐画质；这一族的价格按张计，画质不再额外分化。 */
const OPENAI_IMAGE_QUALITY = 'high';

/** 统一的 `output_format`：png 落地后扩展名稳定，且编辑/生成都能解码。 */
const OPENAI_IMAGE_OUTPUT_FORMAT = 'png';

export interface OpenAiImageEditFormInput {
  prompt: string;
  model: string;
  count: number;
  aspectRatio?: string | null;
  resolution?: string | null;
  image: { filename: string; mimeType: string; bytes: Buffer };
}

/**
 * gpt-image 的图片编辑按官方合同发 multipart/form-data（中转站的 JSON 形态
 * `image: {url}` 会被回 `images[].image_url is required`，实测 400）。
 */
export function buildOpenAiImageEditForm(input: OpenAiImageEditFormInput): FormData {
  const form = new FormData();
  form.set('model', input.model);
  form.set('prompt', input.prompt);
  form.set('n', String(Math.max(1, input.count)));
  form.set('size', openAiImageSize(input.aspectRatio, input.resolution));
  form.set('quality', OPENAI_IMAGE_QUALITY);
  form.set('output_format', OPENAI_IMAGE_OUTPUT_FORMAT);
  form.set(
    'image',
    new Blob([new Uint8Array(input.image.bytes)], { type: input.image.mimeType }),
    input.image.filename,
  );
  return form;
}

// ---------------------------------------------------------------------------
// Image
// ---------------------------------------------------------------------------

export interface ImageRequestBodyInput {
  prompt: string;
  model: string;
  count: number;
  response_format?: string;
  aspect_ratio?: string | null;
  resolution?: string | null;
}

/** '1k'/'2k' → '1K'/'2K'; agnes accepts 1K..4K or legacy exact sizes. */
export function mapAgnesImageSize(resolution?: string | null): string {
  const r = (resolution || '').trim().toLowerCase();
  if (r === '2k' || r === '3k' || r === '4k') return r.toUpperCase();
  return '1K';
}

/** OpenRouter's Image API uses case-sensitive resolution tiers. */
export function mapOpenRouterImageResolution(resolution?: string | null): string | null {
  const value = (resolution || '').trim();
  if (!value) return null;
  const normalized = value.toLowerCase();
  if (normalized === '512') return '512';
  if (normalized === '1k') return '1K';
  if (normalized === '2k') return '2K';
  if (normalized === '4k') return '4K';
  return value;
}

export function adaptImageBody(
  family: ProviderFamily,
  input: ImageRequestBodyInput,
): Record<string, unknown> {
  if (family === 'agnes') {
    const body: Record<string, unknown> = {
      model: input.model,
      prompt: input.prompt,
      size: mapAgnesImageSize(input.resolution),
      extra_body: { response_format: input.response_format || 'url' },
    };
    const ratio = (input.aspect_ratio || '').trim();
    // agnes has no 'auto' ratio — omit it so the API uses its default.
    if (ratio && ratio !== 'auto') body.ratio = ratio;
    return body;
  }
  if (family === 'openrouter') {
    const body: Record<string, unknown> = {
      prompt: input.prompt,
      model: input.model,
      n: Math.max(1, input.count),
    };
    if (input.aspect_ratio) body.aspect_ratio = input.aspect_ratio;
    const resolution = mapOpenRouterImageResolution(input.resolution);
    if (resolution) body.resolution = resolution;
    return body;
  }
  if (family === 'openai-image') {
    // 不传 `response_format`：默认就是 b64_json，而 `url` 在中转站上取不回来。
    return {
      prompt: input.prompt,
      model: input.model,
      n: Math.max(1, input.count),
      size: openAiImageSize(input.aspect_ratio, input.resolution),
      quality: OPENAI_IMAGE_QUALITY,
      output_format: OPENAI_IMAGE_OUTPUT_FORMAT,
    };
  }
  const body: Record<string, unknown> = {
    prompt: input.prompt,
    model: input.model,
    n: Math.max(1, input.count),
    response_format: input.response_format || 'url',
  };
  if (input.aspect_ratio) body.aspect_ratio = input.aspect_ratio;
  if (input.resolution) body.resolution = input.resolution;
  return body;
}

/**
 * Attach the image-edit source. agnes puts image(s) in `extra_body.image`;
 * gpt-image never reaches here — its edits are multipart
 * (`buildOpenAiImageEditForm`).
 */
export function adaptImageEditSource(
  family: ProviderFamily,
  body: Record<string, unknown>,
  resolvedUrl: string,
): void {
  if (family === 'agnes') {
    const extra =
      body.extra_body && typeof body.extra_body === 'object'
        ? (body.extra_body as Record<string, unknown>)
        : {};
    const existing = Array.isArray(extra.image) ? (extra.image as unknown[]) : [];
    body.extra_body = { ...extra, image: [...existing, resolvedUrl] };
    return;
  }
  if (family === 'openrouter') {
    const existing = Array.isArray(body.input_references) ? (body.input_references as unknown[]) : [];
    body.input_references = [
      ...existing,
      { type: 'image_url', image_url: { url: resolvedUrl } },
    ];
    return;
  }
  body.image = { url: resolvedUrl, type: 'image_url' };
}

export type ImageItem = {
  url?: string | null;
  b64_json?: string | null;
  mime_type?: string | null;
  media_type?: string | null;
};
export type ImageSendFn = (body: unknown) => Promise<{ data?: ImageItem[] }>;

/**
 * agnes images have no `n` parameter (one image per call), so `n > 1` must be
 * issued as sequential requests whose `data` arrays are merged. Every other
 * family sends `n` in a single call. `body` is a JSON object for every family
 * except gpt-image edits, which is a multipart `FormData`.
 */
export async function requestImageItems(
  family: ProviderFamily,
  send: ImageSendFn,
  body: unknown,
  count: number,
): Promise<{ data?: ImageItem[] }> {
  if (family !== 'agnes') return send(body);
  const items: ImageItem[] = [];
  const perCall = Math.max(1, count);
  for (let i = 0; i < perCall; i += 1) {
    const result = await send({ ...(body as Record<string, unknown>) });
    if (Array.isArray(result?.data)) items.push(...result.data);
  }
  return { data: items };
}

// ---------------------------------------------------------------------------
// Video
// ---------------------------------------------------------------------------

export interface VideoStartInput {
  prompt: string;
  model: string;
  mode: 'generate' | 'edit';
  aspect_ratio?: string | null;
  resolution?: string | null;
  duration?: number | null;
  imageUrl?: string | null;
  lastFrameUrl?: string | null;
  referenceImageUrls?: string[] | null;
  referenceAudioUrls?: string[] | null;
  seed?: number | null;
  videoUrl?: string | null;
  /**
   * TiTiM 的 `video_subject_to_replace`：引导视频里要检测 / 替换的主体类型（英文），
   * 默认 `person`。TiTi 单角色版没有这个入参，传了也会被忽略。
   */
  subjectReplace?: string | null;
  /**
   * 803 的 `mode`（node 402）：`高速模式` / `高质模式`，上游默认高质。
   * 只有 `minimax_h3_803` 认这个字段，其它工作流忽略。
   */
  speed_mode?: 'fast' | 'quality' | null;
}

/** `minimax_h3_803` 的 resolution 枚举把像素尺寸写进了 label，且没有 1:1。 */
const AUTODL_803_RESOLUTION_LABELS: Record<string, { landscape: string; portrait: string }> = {
  '480p': { landscape: '480p横(864*480)', portrait: '480p竖(480*864)' },
  '768p': { landscape: '768p横(1376*768)', portrait: '768p竖(768*1376)' },
  '1088p': { landscape: '1088p横(1920*1088)', portrait: '1088p竖(1088*1920)' },
  '1440p': { landscape: '1440p横(2560*1440)', portrait: '1440p竖(1440*2560)' },
};

function autoDlQuality(resolution?: string | null): string {
  const requested = (resolution || '').trim().toLowerCase();
  if (requested === '480p') return '480p';
  if (requested === '1088p') return '1088p';
  // 803 把 2K/QHD 写成 1440p；其余工作流没有这一档，映射回 768p。
  if (requested === '1440p' || requested === '2k') return '1440p';
  return '768p';
}

function autoDlResolution(
  aspectRatio?: string | null,
  resolution?: string | null,
  workflowId?: string,
): string {
  const requestedQuality = autoDlQuality(resolution);
  const ratio = (aspectRatio || '16:9').trim();
  const [width, height] = ratio.split(':').map(Number);
  const square = Number.isFinite(width) && Number.isFinite(height) && width === height;
  const portrait = Number.isFinite(width) && Number.isFinite(height) ? width < height : false;
  if (workflowId === AUTODL_H3_MULTI_IMAGE_WORKFLOW_803) {
    // 这条工作流的枚举只有 9:16 / 16:9；1:1 不是降档，而是根本不接受。
    if (square) {
      throw new AppError({
        code: 'AUTODL_RATIO_UNSUPPORTED',
        message: 'AutoDL H3 minimax_h3_803 只支持 9:16 与 16:9，请选择横向或竖向比例',
        status: 400,
        retryable: false,
      });
    }
    const labels = AUTODL_803_RESOLUTION_LABELS[requestedQuality];
    return portrait ? labels.portrait : labels.landscape;
  }
  // 其余工作流只有 480p / 768p；1088p / 1440p 只属于 803，不能把档位透传给它们。
  const quality = requestedQuality === '480p' ? '480p' : '768p';
  if (square) {
    // Only the original 15s multi-image workflow lacks a square option; the
    // 高速版 / 升级版 / 文生 / 首尾帧 workflows all document `768p(1:1)`.
    if (workflowId && AUTODL_SQUARE_UNSUPPORTED_WORKFLOWS.has(workflowId)) {
      throw new AppError({
        code: 'AUTODL_RATIO_UNSUPPORTED',
        message: `AutoDL H3 ${workflowId} 不支持 1:1，请选择横向或竖向比例`,
        status: 400,
        retryable: false,
      });
    }
    return `${quality}(1:1)`;
  }
  return `${quality}${portrait ? '竖' : '横'}`;
}

function autoDlDuration(duration?: number | null): number {
  const seconds = duration == null ? 5 : Number(duration);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 15) {
    throw new AppError({
      code: 'AUTODL_DURATION_INVALID',
      message: 'AutoDL H3 视频时长必须是 1–15 秒的整数',
      status: 400,
      retryable: false,
    });
  }
  return seconds;
}

/** 角色替换（TiTi / TiTiM）：5–25 秒整数，未指定时按文档默认 10 秒。 */
function autoDlCharacterReplaceDuration(duration?: number | null): number {
  const seconds = duration == null ? AUTODL_TITI_DEFAULT_DURATION : Number(duration);
  if (
    !Number.isInteger(seconds) ||
    seconds < AUTODL_TITI_DURATION_MIN ||
    seconds > AUTODL_TITI_DURATION_MAX
  ) {
    throw new AppError({
      code: 'AUTODL_TITI_DURATION_INVALID',
      message: `角色替换时长必须是 ${AUTODL_TITI_DURATION_MIN}–${AUTODL_TITI_DURATION_MAX} 秒的整数`,
      status: 400,
      retryable: false,
    });
  }
  return seconds;
}

/**
 * 角色替换（TiTi / TiTiM）的 `resolution` 只有 `768p(竖)` / `768p(横)`：
 * 既没有 480p，也没有 1:1。输出按引导视频的宽高比裁剪，所以比例只用来选横竖。
 */
function autoDlCharacterReplaceResolution(aspectRatio?: string | null): string {
  const ratio = (aspectRatio || '16:9').trim();
  const [width, height] = ratio.split(':').map(Number);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new AppError({
      code: 'AUTODL_RATIO_INVALID',
      message: '视频比例格式无效，请选择横向或竖向比例',
      status: 400,
      retryable: false,
    });
  }
  if (width === height) {
    throw new AppError({
      code: 'AUTODL_RATIO_UNSUPPORTED',
      message: '角色替换只有 768p 横 / 768p 竖两档，请选择横向或竖向比例',
      status: 400,
      retryable: false,
    });
  }
  return `768p${width < height ? '竖' : '横'}`;
}

/**
 * TiTiM 的 `video_subject_to_replace`：要检测 / 替换的主体类型，英文，默认 `person`。
 * 官方要求「必须英文、多个用英文逗号隔开、一次只填一种」，所以这里拦掉中文和别的东西，
 * 别让一个中文词把整次付费任务变成默认人形检测。
 */
function autoDlCharacterReplaceSubject(value?: string | null): string | undefined {
  const subject = (value || '').trim();
  if (!subject) return undefined;
  if (subject.length > AUTODL_TITIM_MAX_SUBJECT_CHARS) {
    throw new AppError({
      code: 'AUTODL_TITIM_SUBJECT_INVALID',
      message: `追踪对象最多 ${AUTODL_TITIM_MAX_SUBJECT_CHARS} 个字符`,
      status: 400,
      retryable: false,
    });
  }
  // 只允许 ASCII 字母、数字、空格、逗号、连字符、斜杠、点号：中文与全角标点上游认不出来。
  if (!/^[A-Za-z0-9 ,./-]+$/.test(subject)) {
    throw new AppError({
      code: 'AUTODL_TITIM_SUBJECT_INVALID',
      message: '追踪对象只能填英文，例如 person、dog、red cup（多个用英文逗号隔开）',
      status: 400,
      retryable: false,
    });
  }
  return subject.replace(/\s+/g, ' ');
}

/** Base pairs (height 768) for the ratios the composer can pick. */
const AGNES_RATIO_DIMENSIONS: Record<string, { width: number; height: number }> = {
  '1:1': { width: 768, height: 768 },
  '3:4': { width: 576, height: 768 },
  '4:3': { width: 1024, height: 768 },
  '16:9': { width: 1152, height: 768 },
  '9:16': { width: 432, height: 768 },
  '2:3': { width: 512, height: 768 },
  '3:2': { width: 1152, height: 768 },
  '21:9': { width: 1792, height: 768 },
};

export function agnesVideoDimensions(
  aspectRatio?: string | null,
  resolution?: string | null,
): { width: number; height: number } {
  const key = (aspectRatio || '').trim().replace(/\s+/g, '');
  const base = AGNES_RATIO_DIMENSIONS[key] || AGNES_RATIO_DIMENSIONS['16:9'];
  const res = (resolution || '').trim().toLowerCase();
  const targetHeight = res === '480p' ? 480 : res === '1080p' ? 1080 : res === '720p' ? 720 : base.height;
  const scale = targetHeight / base.height;
  return { width: Math.round(base.width * scale), height: targetHeight };
}

/**
 * agnes `num_frames` must be ≤ 441 and follow the `8n + 1` rule
 * (seconds = num_frames / frame_rate). Snap the requested duration to the
 * nearest valid frame count at 24 fps.
 */
export function agnesNumFramesFromDuration(seconds: number): number {
  const fps = 24;
  const raw = Math.max(1, Math.round(seconds * fps));
  const capped = Math.min(441, raw);
  const k = Math.floor((capped - 1) / 8);
  return Math.max(1, k * 8 + 1);
}

/**
 * agnes-ai documents no video-edit endpoint. Reject such actions with a clear
 * error; kept as a shared helper so the request handler can fail fast and the
 * adapter stays defensive.
 */
export function assertVideoEditSupported(
  family: ProviderFamily,
  mode: 'generate' | 'edit',
  videoUrl?: string | null,
  model?: string | null,
): void {
  // TiTi / TiTiM 角色替换本身就是「引导视频 + 角色图」，编辑模式是它们的正常入口。
  if (family === 'autodl' && isAutoDlCharacterReplaceWorkflow(model)) return;
  if (
    (family === 'agnes' || family === 'autodl' || family === 'minimax' || family === 'apiaw') &&
    (mode === 'edit' || videoUrl)
  ) {
    const providerName =
      family === 'autodl'
        ? 'AutoDL.Art MiniMax H3'
        : family === 'minimax'
          ? 'MiniMax 官方 H3'
          : family === 'apiaw'
            ? 'Wan3（w3.0-video）'
            : 'agnes-ai';
    throw new AppError({
      code: 'PROVIDER_VIDEO_EDIT_UNSUPPORTED',
      message: `当前供应源（${providerName}）暂不支持视频编辑，请使用文生视频或首尾帧生成`,
      status: 400,
      retryable: false,
    });
  }
}

// ---------------------------------------------------------------------------
// MiniMax 官方 H3（视频生成 V2 / 视频再生成）
// ---------------------------------------------------------------------------

/** 官方文档给出的视频比例枚举；2:3、3:2 由调用方先映射到邻近档位。 */
export const MINIMAX_VIDEO_RATIOS = new Set(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']);
export const MINIMAX_MAX_REFERENCE_IMAGES = 9;
export const MINIMAX_MAX_REFERENCE_AUDIO = 3;
const MINIMAX_MAX_PROMPT_CHARS = 7000;
const MINIMAX_MAX_BODY_BYTES = 64 * 1024 * 1024;

/** `MiniMax-H3-Max` 是极速版：480P/768P、5–15 秒、不支持 2K 与 4 秒。 */
export function isMiniMaxFastModel(modelId?: string | null): boolean {
  return /h3-?max/i.test((modelId || '').trim());
}

export function miniMaxVideoResolution(
  modelId: string | null | undefined,
  resolution?: string | null,
): '480P' | '768P' | '2K' {
  const requested = (resolution || '').trim().toLowerCase();
  const fast = isMiniMaxFastModel(modelId);
  if (requested === '2k') {
    if (fast) {
      throw new AppError({
        code: 'MINIMAX_RESOLUTION_UNSUPPORTED',
        message: 'MiniMax-H3-Max 不支持 2K，请改用 MiniMax-H3 或选择 768P',
        status: 400,
        retryable: false,
      });
    }
    return '2K';
  }
  if (requested === '480p') {
    if (!fast) {
      throw new AppError({
        code: 'MINIMAX_RESOLUTION_UNSUPPORTED',
        message: 'MiniMax-H3 不支持 480P，请选择 768P 或 2K',
        status: 400,
        retryable: false,
      });
    }
    return '480P';
  }
  return '768P';
}

export function miniMaxVideoDuration(
  modelId: string | null | undefined,
  duration?: number | null,
): number {
  const fast = isMiniMaxFastModel(modelId);
  const min = fast ? 5 : 4;
  const requested = duration == null ? 6 : Math.round(Number(duration));
  if (!Number.isFinite(requested) || requested < min || requested > 15) {
    throw new AppError({
      code: 'MINIMAX_DURATION_INVALID',
      message: `MiniMax ${fast ? 'H3-Max' : 'H3'} 视频时长必须是 ${min}–15 秒的整数`,
      status: 400,
      retryable: false,
    });
  }
  return requested;
}

/**
 * 文生视频必须显式给出比例且不能是 `adaptive`；图文参考模式下比例由输入决定。
 * 2:3 / 3:2 官方没有对应档位，映射到邻近的 3:4 / 4:3。
 */
export function miniMaxTextRatio(aspectRatio?: string | null): string {
  const ratio = (aspectRatio || '').trim().replace(/\s+/g, '');
  if (MINIMAX_VIDEO_RATIOS.has(ratio)) return ratio;
  if (ratio === '2:3') return '3:4';
  if (ratio === '3:2') return '4:3';
  return '16:9';
}

/**
 * `base_video` 用公网地址时由 MiniMax 服务器主动拉取，localhost、内网和 `file:` 都必然
 * 404（实测 `media not found (HTTP 404)`），所以在提交前拦下来。内联 base64 不走这里。
 */
export function miniMaxBaseVideoUrlIsPublic(value?: string | null): boolean {
  const url = (value || '').trim();
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return false;
  }
  if (host === '::1' || host === '0.0.0.0') return false;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return false;
  const privateB = /^172\.(\d{1,3})\./.exec(host);
  if (privateB) {
    const second = Number(privateB[1]);
    if (second >= 16 && second <= 31) return false;
  }
  if (/^169\.254\./.test(host)) return false;
  return true;
}

/**
 * `base_video` 有两种合法形态：内联 `data:video/...;base64,`（视频随请求体上传，实测官方
 * 直接对内联字节跑 ffprobe）和公网 http(s) 地址（官方服务器亲自拉取）。localhost、内网、
 * `file:` 这类地址官方必然拿不到（实测 `media not found (HTTP 404)`）。
 */
export function miniMaxBaseVideoSourceIsUsable(value?: string | null): boolean {
  const raw = (value || '').trim();
  if (!raw) return false;
  if (/^data:video\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/i.test(raw)) return true;
  return miniMaxBaseVideoUrlIsPublic(raw);
}

/**
 * 内联 base64 的视频文件上限。base64 膨胀约 33%，留出素材和 64MB 请求体的余量；
 * 超过这个体积只能让用户把源视频放到公网再传地址。
 */
export const MINIMAX_INLINE_VIDEO_MAX_BYTES = 40 * 1024 * 1024;

export interface VideoRegenerationInput {
  /** 官方再生成当前只支持 `MiniMax-H3`；AutoDL 的工作流 id 不能发到官方。 */
  model: string;
  /** 源视频：本机文件转成的 data URI，或用户给的公网地址。 */
  baseVideo?: string | null;
  /** 生成这条 768P 视频时送入模型的其余输入（文本 + 素材），按官方语义原样附上。 */
  content?: Array<Record<string, unknown>> | null;
  resolution?: string | null;
  aigcWatermark?: boolean | null;
}

/**
 * 视频再生成（768P → 2K）。固定走「按源视频（`base_video`）」：源视频 + 当时实际送入
 * 模型的提示词和素材必须一起重发，官方据此再生成 2K。
 */
export function adaptVideoRegeneration(
  family: ProviderFamily,
  input: VideoRegenerationInput,
): { pathname: string; body: Record<string, unknown> } {
  if (family !== 'minimax') {
    throw new AppError({
      code: 'PROVIDER_VIDEO_REGENERATION_UNSUPPORTED',
      message: '视频再生成目前只支持 MiniMax 官方 H3 供应源',
      status: 400,
      retryable: false,
    });
  }
  const requested = (input.resolution || MINIMAX_REGENERATION_RESOLUTION).trim().toUpperCase();
  if (requested !== MINIMAX_REGENERATION_RESOLUTION) {
    throw new AppError({
      code: 'MINIMAX_REGENERATION_RESOLUTION_UNSUPPORTED',
      message: 'MiniMax 视频再生成当前只支持输出 2K',
      status: 400,
      retryable: false,
    });
  }
  const model = (input.model || '').trim() || MINIMAX_VIDEO_MODEL;
  if (isMiniMaxFastModel(model)) {
    throw new AppError({
      code: 'MINIMAX_REGENERATION_MODEL_UNSUPPORTED',
      message: 'MiniMax-H3-Max 不支持视频再生成，请使用 MiniMax-H3 生成 768P 后再生成 2K',
      status: 400,
      retryable: false,
    });
  }

  const body: Record<string, unknown> = { model, resolution: MINIMAX_REGENERATION_RESOLUTION };
  if (input.aigcWatermark) body.aigc_watermark = true;

  const baseVideo = String(input.baseVideo || '').trim();
  if (!miniMaxBaseVideoSourceIsUsable(baseVideo)) {
    throw new AppError({
      code: 'MINIMAX_BASE_VIDEO_NOT_PUBLIC',
      message:
        '再生成需要 MiniMax 能拿到的源视频：请提供本机已下载的文件或公网可下载地址',
      status: 400,
      retryable: false,
    });
  }

  const content: Array<Record<string, unknown>> = [];
  for (const item of input.content || []) {
    if (!item || typeof item !== 'object') continue;
    // 源视频项由 baseVideo 统一重建，避免两份 base_video。
    if (item.role === 'base_video') continue;
    content.push({ ...item });
  }
  content.push({ type: 'video_url', video_url: { url: baseVideo }, role: 'base_video' });
  body.content = content;
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MINIMAX_MAX_BODY_BYTES) {
    throw new AppError({
      code: 'MINIMAX_BODY_TOO_LARGE',
      message:
        '再生成请求体超过 64MB：源视频按 base64 内联后会膨胀约 33%，请把源视频放到公网后改填公网地址',
      status: 413,
      retryable: false,
    });
  }
  return { pathname: '/v2/video_regeneration', body };
}

export function adaptVideoStart(
  family: ProviderFamily,
  input: VideoStartInput,
): { pathname: string; body: Record<string, unknown>; workflowId?: string } {
  assertVideoEditSupported(family, input.mode, input.videoUrl, input.model);
  if (family === 'autodl') {
    // 角色替换（TiTi 单角色 / TiTiM 多角色）：一段引导视频 + 1–9 张角色图，
    // 是这两条工作流唯一的入口。它和生成模式的多图 / 首尾帧契约完全不同，先单独处理。
    if (isAutoDlCharacterReplaceWorkflow(input.model)) {
      const multiCharacter = isAutoDlTitimWorkflow(input.model);
      const extraImages = (input.referenceImageUrls || []).filter(Boolean);
      const extraAudio = (input.referenceAudioUrls || []).filter(Boolean);
      const characterImages = [input.imageUrl, ...extraImages].filter(Boolean) as string[];
      const maxImages = multiCharacter ? AUTODL_TITIM_MAX_CHARACTER_IMAGES : 1;
      if (!input.videoUrl) {
        throw new AppError({
          code: 'AUTODL_TITI_VIDEO_REQUIRED',
          message: '角色替换需要一段引导视频（MP4 / WebM），原片的口型与动作由它决定',
          status: 400,
          retryable: false,
        });
      }
      if (!characterImages.length) {
        throw new AppError({
          code: multiCharacter ? 'AUTODL_TITIM_IMAGE_REQUIRED' : 'AUTODL_TITI_IMAGE_REQUIRED',
          message: multiCharacter
            ? '多角色替换至少需要一张角色参考图（JPG / PNG / WebP），最多 9 张'
            : '角色替换需要一张角色参考图（JPG / PNG / WebP）',
          status: 400,
          retryable: false,
        });
      }
      // 先判输入冲突：TiTi 只能一张图，多给的图是「用错了模式」，比超上限更好懂。
      if (input.lastFrameUrl || extraAudio.length || (!multiCharacter && extraImages.length)) {
        throw new AppError({
          code: multiCharacter ? 'AUTODL_TITIM_INPUT_CONFLICT' : 'AUTODL_TITI_INPUT_CONFLICT',
          message: multiCharacter
            ? '多角色替换只收角色图和一段引导视频，不能同时提交首尾帧或参考音频'
            : '角色替换只收一张角色图和一段引导视频，不能同时提交首尾帧、多图或多音频参考',
          status: 400,
          retryable: false,
        });
      }
      if (characterImages.length > maxImages) {
        throw new AppError({
          code: 'AUTODL_TITIM_IMAGE_LIMIT',
          message: `多角色替换最多 ${maxImages} 张角色图：一张图换一个角色，多出来的图不会被使用`,
          status: 400,
          retryable: false,
        });
      }
      const prompt = (input.prompt || '').trim();
      if (prompt.length > AUTODL_TITI_MAX_PROMPT_CHARS) {
        throw new AppError({
          code: 'AUTODL_TITI_PROMPT_TOO_LONG',
          message: `角色替换提示词最多 ${AUTODL_TITI_MAX_PROMPT_CHARS} 个字符；这条工作流自带替换指令，通常不用写`,
          status: 400,
          retryable: false,
        });
      }
      const subject = multiCharacter ? autoDlCharacterReplaceSubject(input.subjectReplace) : undefined;
      const body: Record<string, unknown> = {
        duration: autoDlCharacterReplaceDuration(input.duration),
        ref_video: input.videoUrl,
        resolution: autoDlCharacterReplaceResolution(input.aspect_ratio),
      };
      if (multiCharacter) {
        characterImages.forEach((url, index) => {
          body[`ref_image_${index}`] = url;
        });
      } else {
        body.ref_image = characterImages[0];
      }
      if (prompt) body.prompt = prompt;
      if (subject) body.video_subject_to_replace = subject;
      return {
        pathname: `/api/v1/comfyui/comfyui_workflow/${
          multiCharacter ? AUTODL_H3_TITIM_WORKFLOW_PATH : AUTODL_H3_TITI_WORKFLOW_PATH
        }`,
        body,
        workflowId: multiCharacter ? AUTODL_H3_TITIM_WORKFLOW : AUTODL_H3_TITI_WORKFLOW,
      };
    }
    const hasFirst = Boolean(input.imageUrl);
    const hasLast = Boolean(input.lastFrameUrl);
    const referenceImageUrls = (input.referenceImageUrls || []).filter(Boolean);
    const referenceAudioUrls = (input.referenceAudioUrls || []).filter(Boolean);
    if (referenceImageUrls.length > 9) {
      throw new AppError({
        code: 'AUTODL_REFERENCE_IMAGE_LIMIT',
        message: 'AutoDL H3 多图参考最多支持 9 张图片',
        status: 400,
        retryable: false,
      });
    }
    if (referenceAudioUrls.length > 3) {
      throw new AppError({
        code: 'AUTODL_REFERENCE_AUDIO_LIMIT',
        message: 'AutoDL H3 多图多音频最多支持 3 个参考音频',
        status: 400,
        retryable: false,
      });
    }
    const hasReferences = referenceImageUrls.length > 0 || referenceAudioUrls.length > 0;
    if (hasReferences && (hasFirst || hasLast)) {
      throw new AppError({
        code: 'AUTODL_VIDEO_INPUT_CONFLICT',
        message: '多图参考与首尾帧不能同时提交，请选择一种视频模式',
        status: 400,
        retryable: false,
      });
    }
    if (hasFirst !== hasLast) {
      throw new AppError({
        code: 'AUTODL_FRAME_PAIR_REQUIRED',
        message: 'AutoDL H3 首尾帧生成需要同时提供首帧和尾帧图片',
        status: 400,
        retryable: false,
      });
    }
    // An explicitly bound multi-image/audio workflow (e.g. the 高速版 / 升级版
    // variants) wins over the default, including for text-only prompts — those
    // workflows require `ref_image_0`, so the documented blank PNG stands in
    // for "no reference image". First/last-frame pairs keep their workflow.
    const explicitWorkflow = (input.model || '').trim();
    const explicitMulti =
      AUTODL_H3_MULTI_IMAGE_WORKFLOWS.has(explicitWorkflow) && !hasFirst && !hasLast
        ? explicitWorkflow
        : null;
    const workflowId =
      explicitMulti ||
      (hasReferences
        ? AUTODL_H3_MULTI_IMAGE_WORKFLOW
        : hasFirst
          ? AUTODL_H3_FRAME_WORKFLOW
          : AUTODL_H3_T2V_WORKFLOW);
    const mode = AUTODL_H3_MULTI_IMAGE_WORKFLOWS.has(workflowId)
      ? 'multi'
      : hasFirst
        ? 'frames'
        : 'text';
    // 上游有硬上限（动作优化版 15000，其余 20000），本地先拦并说清超了多少，
    // 省得提交之后只回来一句「参数: prompt 的长度: N 大于最大长度 15000」。
    const prompt = typeof input.prompt === 'string' ? input.prompt : '';
    const promptLimit =
      workflowId === AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION
        ? AUTODL_H3_ACTION_MAX_PROMPT_CHARS
        : AUTODL_H3_MAX_PROMPT_CHARS;
    if (prompt.length > promptLimit) {
      throw new AppError({
        code: 'AUTODL_PROMPT_TOO_LONG',
        message: `AutoDL H3 提示词上限 ${promptLimit} 字符，当前 ${prompt.length} 字符（超出 ${prompt.length - promptLimit}）；请压缩分镜正文或减少镜头后再生成`,
        status: 400,
        retryable: false,
      });
    }
    const body: Record<string, unknown> = {
      prompt: input.prompt,
      duration: autoDlDuration(input.duration),
      resolution: autoDlResolution(input.aspect_ratio, input.resolution, workflowId),
    };
    // 803 是唯一带「高速 / 高质」开关的工作流；不传时上游按高质跑。
    if (workflowId === AUTODL_H3_MULTI_IMAGE_WORKFLOW_803 && input.speed_mode) {
      body.mode = input.speed_mode === 'fast' ? '高速模式' : '高质模式';
    }
    if (mode === 'frames') {
      body.first_frame = input.imageUrl;
      body.last_frame = input.lastFrameUrl;
    }
    if (mode === 'multi') {
      if (!referenceImageUrls.length) body.ref_image_0 = AUTODL_BLANK_IMAGE_URL;
      referenceImageUrls.forEach((url, index) => {
        body[`ref_image_${index}`] = url;
      });
      referenceAudioUrls.forEach((url, index) => {
        body[`ref_audio_${index}`] = url;
      });
      if (input.seed != null && !AUTODL_WORKFLOWS_WITHOUT_SEED.has(workflowId)) {
        const seed = Number(input.seed);
        if (!Number.isInteger(seed) || seed < 1 || seed > 999_999_999_999_999) {
          throw new AppError({
            code: 'AUTODL_SEED_INVALID',
            message: 'AutoDL H3 随机种子必须是 1 到 999999999999999 的整数',
            status: 400,
            retryable: false,
          });
        }
        body.seed = seed;
      }
    }
    return {
      pathname: `/api/v1/comfyui/comfyui_workflow/${workflowId}`,
      body,
      workflowId,
    };
  }
  if (family === 'agnes') {
    const { width, height } = agnesVideoDimensions(input.aspect_ratio, input.resolution);
    const body: Record<string, unknown> = { model: input.model, prompt: input.prompt, width, height };
    if (input.duration != null && Number.isFinite(Number(input.duration))) {
      body.num_frames = agnesNumFramesFromDuration(Number(input.duration));
    }
    if (input.imageUrl) body.image = input.imageUrl;
    return { pathname: '/v1/videos', body };
  }
  if (family === 'minimax') {
    const model = (input.model || '').trim() || MINIMAX_VIDEO_MODEL;
    const prompt = (input.prompt || '').trim();
    if (!prompt) {
      throw new AppError({ code: 'PROMPT_REQUIRED', message: '请输入提示词', status: 400 });
    }
    if (prompt.length > MINIMAX_MAX_PROMPT_CHARS) {
      throw new AppError({
        code: 'MINIMAX_PROMPT_TOO_LONG',
        message: `MiniMax H3 提示词最多支持 ${MINIMAX_MAX_PROMPT_CHARS} 个字符`,
        status: 400,
        retryable: false,
      });
    }
    const referenceImageUrls = (input.referenceImageUrls || []).filter(Boolean);
    const referenceAudioUrls = (input.referenceAudioUrls || []).filter(Boolean);
    const hasFrames = Boolean(input.imageUrl || input.lastFrameUrl);
    const hasReferences = referenceImageUrls.length > 0 || referenceAudioUrls.length > 0;
    if (hasFrames && hasReferences) {
      throw new AppError({
        code: 'MINIMAX_VIDEO_INPUT_CONFLICT',
        message: 'MiniMax H3 的首尾帧与多模态参考素材不能混用，请只选择一种模式',
        status: 400,
        retryable: false,
      });
    }
    if (input.lastFrameUrl && !input.imageUrl) {
      throw new AppError({
        code: 'MINIMAX_FIRST_FRAME_REQUIRED',
        message: 'MiniMax H3 尾帧模式必须同时提供首帧图片',
        status: 400,
        retryable: false,
      });
    }
    if (referenceImageUrls.length > MINIMAX_MAX_REFERENCE_IMAGES) {
      throw new AppError({
        code: 'MINIMAX_REFERENCE_IMAGE_LIMIT',
        message: `MiniMax H3 最多支持 ${MINIMAX_MAX_REFERENCE_IMAGES} 张参考图`,
        status: 400,
        retryable: false,
      });
    }
    if (referenceAudioUrls.length > MINIMAX_MAX_REFERENCE_AUDIO) {
      throw new AppError({
        code: 'MINIMAX_REFERENCE_AUDIO_LIMIT',
        message: `MiniMax H3 最多支持 ${MINIMAX_MAX_REFERENCE_AUDIO} 段参考音频`,
        status: 400,
        retryable: false,
      });
    }

    const content: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }];
    if (hasReferences) {
      for (const url of referenceImageUrls) {
        content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' });
      }
      for (const url of referenceAudioUrls) {
        content.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' });
      }
    } else {
      if (input.imageUrl) {
        content.push({ type: 'image_url', image_url: { url: input.imageUrl }, role: 'first_frame' });
      }
      if (input.lastFrameUrl) {
        content.push({ type: 'image_url', image_url: { url: input.lastFrameUrl }, role: 'last_frame' });
      }
    }

    const body: Record<string, unknown> = {
      model,
      content,
      resolution: miniMaxVideoResolution(model, input.resolution),
      duration: miniMaxVideoDuration(model, input.duration),
      // 图生视频的比例由输入图片决定（恒为 adaptive）；多模态参考可显式指定。
      ratio: hasFrames
        ? 'adaptive'
        : hasReferences
          ? (input.aspect_ratio && MINIMAX_VIDEO_RATIOS.has(String(input.aspect_ratio).trim())
              ? String(input.aspect_ratio).trim()
              : 'adaptive')
          : miniMaxTextRatio(input.aspect_ratio),
    };
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MINIMAX_MAX_BODY_BYTES) {
      throw new AppError({
        code: 'MINIMAX_BODY_TOO_LARGE',
        message: 'MiniMax H3 请求体超过 64MB，请减少参考素材或改用公网地址',
        status: 413,
        retryable: false,
      });
    }
    return { pathname: '/v2/video_generation', body };
  }

  if (family === 'apiaw') {
    const prompt = (input.prompt || '').trim();
    if (!prompt) {
      throw new AppError({ code: 'PROMPT_REQUIRED', message: '请输入提示词', status: 400 });
    }
    const referenceImageUrls = (input.referenceImageUrls || []).filter(Boolean);
    const referenceAudioUrls = (input.referenceAudioUrls || []).filter(Boolean);
    const mode = apiawVideoMode({
      imageUrl: input.imageUrl,
      lastFrameUrl: input.lastFrameUrl,
      referenceImageUrls,
      referenceAudioUrls,
    });
    if (referenceImageUrls.length > APIAW_MAX_REFERENCE_IMAGES) {
      throw new AppError({
        code: 'APIAW_REFERENCE_IMAGE_LIMIT',
        message: `Wan3 参考图最多 ${APIAW_MAX_REFERENCE_IMAGES} 张`,
        status: 400,
        retryable: false,
      });
    }
    if (referenceAudioUrls.length > APIAW_MAX_REFERENCE_AUDIOS) {
      throw new AppError({
        code: 'APIAW_REFERENCE_AUDIO_LIMIT',
        message: `Wan3 参考音频最多 ${APIAW_MAX_REFERENCE_AUDIOS} 个`,
        status: 400,
        retryable: false,
      });
    }
    const duration = apiawVideoDuration(input.duration);
    // reference 模式下 images 全是参考图；keyframe 模式下第 1 张是首帧、第 2 张是尾帧。
    const images =
      mode === 'reference'
        ? referenceImageUrls
        : mode === 'keyframe'
          ? [input.imageUrl, input.lastFrameUrl].filter((value): value is string => Boolean(value))
          : [];
    // `generate_audio` 故意不传：文档默认 true，而本机没有这个开关。实测传 false 也照样
    // 返回带声音的音轨，所以显式传 false 只会让记录与事实不符。
    const body: Record<string, unknown> = {
      model: (input.model || '').trim() || APIAW_VIDEO_MODEL,
      prompt,
      seconds: String(duration),
      duration,
      aspect_ratio: apiawVideoRatio(input.aspect_ratio),
      resolution: apiawVideoResolution(input.resolution),
      images,
      videos: [],
      audios: mode === 'reference' ? referenceAudioUrls : [],
      metadata: { mode },
    };
    return { pathname: '/v1/videos', body };
  }

  if (family === 'goanyai') {
    const prompt = (input.prompt || '').trim();
    if (!prompt) {
      throw new AppError({ code: 'PROMPT_REQUIRED', message: '请输入提示词', status: 400 });
    }
    if (input.lastFrameUrl) {
      throw new AppError({
        code: 'GOANYAI_LAST_FRAME_UNSUPPORTED',
        message: 'GoAnyAI 视频接口没有尾帧参数，首尾帧模式请改用 AutoDL.Art 或其它供应源',
        status: 400,
        retryable: false,
      });
    }
    const referenceImageUrls = (input.referenceImageUrls || []).filter(Boolean);
    const referenceAudioUrls = (input.referenceAudioUrls || []).filter(Boolean);
    // `image_url` 是「参考图」（最多 9 张），首帧与参考图在这一族里是同一个入口。
    const images = [input.imageUrl, ...referenceImageUrls].filter(
      (value): value is string => Boolean(value),
    );
    if (images.length > GOANYAI_MAX_REFERENCE_IMAGES) {
      throw new AppError({
        code: 'GOANYAI_REFERENCE_IMAGE_LIMIT',
        message: `GoAnyAI 参考图最多 ${GOANYAI_MAX_REFERENCE_IMAGES} 张`,
        status: 400,
        retryable: false,
      });
    }
    if (referenceAudioUrls.length > GOANYAI_MAX_REFERENCE_AUDIOS) {
      throw new AppError({
        code: 'GOANYAI_REFERENCE_AUDIO_LIMIT',
        message: `GoAnyAI 参考音频最多 ${GOANYAI_MAX_REFERENCE_AUDIOS} 个`,
        status: 400,
        retryable: false,
      });
    }
    const body: Record<string, unknown> = {
      model: (input.model || '').trim() || GOANYAI_VIDEO_MODEL,
      prompt,
      ratio: goanyaiVideoRatio(input.aspect_ratio),
      resolution: goanyaiVideoResolution(input.resolution),
      seconds: String(goanyaiVideoDuration(input.duration)),
    };
    // 官方示例给的是单个字符串；只有多张参考图才升级成数组。
    if (images.length === 1) body.image_url = assertGoAnyAiPublicReference(images[0], '参考图');
    else if (images.length > 1) {
      body.image_url = images.map((url) => assertGoAnyAiPublicReference(url, '参考图'));
    }
    if (referenceAudioUrls.length === 1) {
      body.audio_url = assertGoAnyAiPublicReference(referenceAudioUrls[0], '参考音频');
    } else if (referenceAudioUrls.length > 1) {
      body.audio_url = referenceAudioUrls.map((url) => assertGoAnyAiPublicReference(url, '参考音频'));
    }
    if (input.videoUrl) {
      body.video_url = assertGoAnyAiPublicReference(input.videoUrl, '参考视频');
    }
    return { pathname: '/v1/videos', body };
  }

  const body: Record<string, unknown> = { prompt: input.prompt, model: input.model };
  if (input.aspect_ratio) body.aspect_ratio = input.aspect_ratio;
  if (input.resolution) body.resolution = input.resolution;
  if (input.duration != null) body.duration = Number(input.duration);

  if (input.mode === 'edit' || input.videoUrl) {
    if (!input.videoUrl) {
      throw new AppError({
        code: 'VIDEO_SOURCE_REQUIRED',
        message: '视频编辑需要源视频地址',
        status: 400,
        retryable: false,
      });
    }
    body.video = { url: input.videoUrl };
    return { pathname: '/v1/videos/edits', body };
  }
  if (input.imageUrl) body.image = { url: input.imageUrl };
  return { pathname: '/v1/videos/generations', body };
}

export function adaptVideoPollPath(family: ProviderFamily, requestId: string): string {
  const encoded = encodeURIComponent(requestId);
  if (family === 'autodl') return `/api/v1/comfyui/comfyui_workflow/result/${encoded}`;
  // 视频生成、再生成与 H3-Context-IR 共用同一个查询接口。
  if (family === 'minimax') return `/v2/query/video_generation/${encoded}`;
  return `/v1/videos/${encoded}`;
}

/** Task identifier to store as `request_id` for polling/download recovery. */
export function extractVideoStartId(
  family: ProviderFamily,
  payload: Record<string, unknown>,
): string | null {
  if (family === 'agnes') {
    const taskId = typeof payload.task_id === 'string' ? payload.task_id : '';
    const id = typeof payload.id === 'string' ? payload.id : '';
    const videoId = typeof payload.video_id === 'string' ? payload.video_id : '';
    return (taskId || id || videoId || '').trim() || null;
  }
  if (family === 'autodl') {
    const data = payload.data && typeof payload.data === 'object'
      ? (payload.data as Record<string, unknown>)
      : {};
    const taskId = typeof data.task_id === 'string' ? data.task_id : '';
    return taskId.trim() || null;
  }
  if (family === 'minimax') {
    const taskId = payload.task_id;
    const value = typeof taskId === 'string' ? taskId : typeof taskId === 'number' ? String(taskId) : '';
    return value.trim() || null;
  }
  if (family === 'goanyai') {
    // 创建任务返回 `{ id, status }`；个别通道回 `task_id`，两者取其一。
    const value = payload.id ?? payload.task_id;
    const text =
      typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
    return text || null;
  }
  if (family === 'apiaw') {
    // 创建任务返回 `{ id, task_id }`，两者同值；优先 task_id，缺了用 id 兜底。
    const taskId = payload.task_id ?? payload.id;
    const value =
      typeof taskId === 'string' ? taskId.trim() : typeof taskId === 'number' ? String(taskId) : '';
    return value || null;
  }
  const requestId = typeof payload.request_id === 'string' ? payload.request_id : '';
  return requestId.trim() || null;
}

export interface NormalizedVideoResult {
  status?: string;
  progress?: number | null;
  model?: string | null;
  video?: { url?: string | null; duration?: number };
  error?: { code?: string; message?: string };
}

/** AutoDL 成功终态。 */
const AUTODL_DONE_STATUSES = new Set(['SUCCESS', 'SUCCEEDED', 'COMPLETED', 'DONE', 'FINISHED']);
/**
 * AutoDL 失败终态。`CANCEL` 是取消任务的真实返回值（#750 实测：`code` 仍是
 * `Success`，只有 `data.status` 才是终态依据），漏认它会让轮询把它当成“还在跑”。
 */
const AUTODL_FAILED_STATUSES = new Set([
  'FAILED', 'FAILURE', 'ERROR', 'CANCEL', 'CANCELED', 'CANCELLED',
  'STOPPED', 'ABORTED', 'TERMINATED', 'INTERRUPTED', 'TIMEOUT', 'TIMEDOUT', 'EXPIRED',
]);
/** 明确仍在执行的中间态；其余非空状态一律按终态处理，不再无限轮询。 */
const AUTODL_PENDING_STATUSES = new Set([
  'QUEUED', 'QUEUING', 'RUNNING', 'PENDING', 'WAITING', 'STARTED',
  'PROCESSING', 'IN_PROGRESS', 'CREATED', 'SUBMITTED',
]);
const AUTODL_CANCELLED_STATUSES = new Set([
  'CANCEL', 'CANCELED', 'CANCELLED', 'STOPPED', 'ABORTED', 'TERMINATED', 'INTERRUPTED',
]);

/**
 * Normalize an upstream poll payload into the shape syncVideoJob expects
 * (`status: done` + `video.url` + `video.duration`). Non-agnes/non-minimax
 * payloads pass through untouched.
 */
export function normalizeVideoResult(
  family: ProviderFamily,
  payload: Record<string, unknown>,
): NormalizedVideoResult {
  if (family === 'autodl') {
    const data = payload.data && typeof payload.data === 'object'
      ? (payload.data as Record<string, unknown>)
      : {};
    const rawStatus = typeof data.status === 'string' ? data.status.toUpperCase().trim() : '';
    /**
     * 只把「明确在跑」的状态当成进行中。旧实现把其它状态原样小写透传，`CANCEL`
     * 于是变成 `'cancel'`，轮询既不算 done 也不算 failed，90 次后静默退出，任务
     * 永远停在「进行中」——#750 就是这么挂住的。非空但没见过的状态现在按失败收口，
     * 把上游原值写进错误里，避免再出现无声卡死。
     */
    const status = AUTODL_DONE_STATUSES.has(rawStatus)
      ? 'done'
      : AUTODL_FAILED_STATUSES.has(rawStatus)
        ? 'failed'
        : AUTODL_PENDING_STATUSES.has(rawStatus)
          ? rawStatus === 'QUEUED' || rawStatus === 'RUNNING' ? rawStatus.toLowerCase() : 'running'
          : rawStatus
            ? 'failed'
            : undefined;
    const results = Array.isArray(data.results) ? data.results : [];
    const videoResult = results.find((item) => {
      if (!item || typeof item !== 'object') return false;
      const row = item as Record<string, unknown>;
      return row.type === 'video' && typeof row.url === 'string';
    }) as Record<string, unknown> | undefined;
    const url = typeof videoResult?.url === 'string' ? videoResult.url : null;
    const message = typeof data.message === 'string'
      ? data.message
      : typeof payload.msg === 'string'
        ? payload.msg
        : undefined;
    const result: NormalizedVideoResult = { status };
    if (url) result.video = { url };
    if (status === 'failed') {
      result.error = AUTODL_CANCELLED_STATUSES.has(rawStatus)
        ? {
            code: 'AUTODL_TASK_CANCELLED',
            message: message || 'AutoDL 任务已取消，结果未生成',
          }
        : AUTODL_FAILED_STATUSES.has(rawStatus)
          ? { code: 'AUTODL_WORKFLOW_FAILED', message: message || 'AutoDL 工作流执行失败' }
          : {
              code: 'AUTODL_TASK_STATUS_UNRECOGNIZED',
              message: `AutoDL 返回了无法识别的任务状态 ${rawStatus}，已停止轮询；请到上游核对任务结果${message ? `：${message}` : ''}`,
            };
    }
    return result;
  }
  if (family === 'minimax') {
    const task =
      payload.task && typeof payload.task === 'object'
        ? (payload.task as Record<string, unknown>)
        : {};
    const rawStatus = typeof task.status === 'string' ? task.status.toLowerCase() : '';
    const status =
      rawStatus === 'succeeded'
        ? 'done'
        : rawStatus === 'failed' || rawStatus === 'cancelled'
          ? 'failed'
          : rawStatus === 'queued' || rawStatus === 'running'
            ? rawStatus
            : undefined;
    const content =
      task.content && typeof task.content === 'object'
        ? (task.content as Record<string, unknown>)
        : {};
    const url = typeof content.url === 'string' ? content.url : null;
    const duration = typeof task.duration === 'number' ? task.duration : undefined;
    const model = typeof task.model === 'string' ? task.model : null;
    const result: NormalizedVideoResult = { status, model };
    if (url) result.video = { url, duration };
    else if (duration != null) result.video = { duration };
    const rawError =
      task.error && typeof task.error === 'object'
        ? (task.error as Record<string, unknown>)
        : null;
    if (status === 'failed') {
      result.error = {
        code:
          rawError && rawError.code != null
            ? String(rawError.code)
            : rawStatus === 'cancelled'
              ? 'MINIMAX_TASK_CANCELLED'
              : 'MINIMAX_TASK_FAILED',
        message:
          rawError && typeof rawError.message === 'string' && rawError.message.trim()
            ? rawError.message
            : rawStatus === 'cancelled'
              ? 'MiniMax 视频任务已取消'
              : 'MiniMax 视频任务失败',
      };
    }
    return result;
  }
  if (family === 'goanyai') {
    const rawStatus = typeof payload.status === 'string' ? payload.status.toLowerCase().trim() : '';
    const status =
      rawStatus === 'succeeded' || rawStatus === 'success' || rawStatus === 'completed'
        ? 'done'
        : rawStatus === 'failed' ||
            rawStatus === 'error' ||
            rawStatus === 'cancelled' ||
            rawStatus === 'canceled'
          ? 'failed'
          : rawStatus === 'processing' ||
              rawStatus === 'queued' ||
              rawStatus === 'pending' ||
              rawStatus === 'running' ||
              rawStatus === 'in_progress'
            ? rawStatus
            : undefined;
    const result =
      payload.result && typeof payload.result === 'object'
        ? (payload.result as Record<string, unknown>)
        : {};
    // 文档给的是 `result.video`；实测 2026-10-28 的真实回包是**顶层** `video_url`，
    // 两种形态都要认，否则任务成功却被判成「没有下载地址」。
    const nestedVideo =
      result.video && typeof result.video === 'object'
        ? (result.video as Record<string, unknown>)
        : null;
    const rawUrl =
      (typeof result.video === 'string' && result.video) ||
      (nestedVideo && typeof nestedVideo.url === 'string' && nestedVideo.url) ||
      (typeof result.video_url === 'string' && result.video_url) ||
      (typeof payload.video === 'string' && payload.video) ||
      (typeof payload.video_url === 'string' && payload.video_url) ||
      (typeof payload.result === 'string' && payload.result) ||
      '';
    const url = rawUrl.trim() || null;
    const duration =
      typeof result.duration === 'number'
        ? result.duration
        : typeof payload.duration === 'number'
          ? payload.duration
          : undefined;
    const model = typeof payload.model === 'string' ? payload.model : null;
    const progress = typeof payload.progress === 'number' ? payload.progress : null;
    const normalized: NormalizedVideoResult = { status, model, progress };
    if (url) normalized.video = { url, duration };
    else if (duration != null) normalized.video = { duration };
    if (status === 'failed') {
      const rawError = payload.error;
      const message =
        typeof rawError === 'string'
          ? rawError
          : rawError && typeof rawError === 'object'
            ? String((rawError as Record<string, unknown>).message ?? '')
            : typeof payload.message === 'string'
              ? payload.message
              : '';
      normalized.error = {
        code: 'GOANYAI_TASK_FAILED',
        message: message.trim() || 'GoAnyAI 视频任务失败',
      };
    }
    return normalized;
  }
  if (family === 'apiaw') {
    const rawStatus = typeof payload.status === 'string' ? payload.status.toLowerCase() : '';
    const status =
      rawStatus === 'completed' || rawStatus === 'succeeded' || rawStatus === 'success'
        ? 'done'
        : rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'cancelled'
          ? 'failed'
          : rawStatus === 'in_progress' || rawStatus === 'processing' || rawStatus === 'running'
            ? 'in_progress'
            : rawStatus === 'queued' || rawStatus === 'pending' || rawStatus === 'unknown'
              ? 'queued'
              : undefined;
    const metadata =
      payload.metadata && typeof payload.metadata === 'object'
        ? (payload.metadata as Record<string, unknown>)
        : {};
    let url = typeof metadata.url === 'string' && metadata.url.trim() ? metadata.url.trim() : null;
    if (!url) {
      // 兼容把结果直接摊开在顶层/数组里的写法（同一中转站的其它视频模型这么做）。
      const results = Array.isArray(payload.video_result) ? payload.video_result : [];
      const first = results.find(
        (item) => item && typeof item === 'object' && typeof (item as Record<string, unknown>).url === 'string',
      ) as Record<string, unknown> | undefined;
      if (first) url = String(first.url);
    }
    if (!url && status === 'done') {
      // 完成的响应只给相对下载地址，这里按文档拼出来；`providerMediaFallback` 认得
      // `/v1/videos/...` 前缀并补上 Bearer，下载不必再单独走一条链路。
      const id = typeof payload.task_id === 'string' ? payload.task_id : typeof payload.id === 'string' ? payload.id : '';
      if (id) url = `/v1/videos/${encodeURIComponent(id)}/content`;
    }
    const duration =
      typeof payload.duration === 'number'
        ? payload.duration
        : typeof metadata.duration === 'number'
          ? metadata.duration
          : undefined;
    const model = typeof payload.model === 'string' ? payload.model : null;
    const progress = typeof payload.progress === 'number' ? payload.progress : null;
    const result: NormalizedVideoResult = { status, model, progress };
    if (url) result.video = { url, duration };
    else if (duration != null) result.video = { duration };
    if (status === 'failed') {
      const rawError = payload.error;
      const message =
        typeof rawError === 'string'
          ? rawError
          : rawError && typeof rawError === 'object'
            ? String(
                (rawError as Record<string, unknown>).message ??
                  (rawError as Record<string, unknown>).error ??
                  '',
              )
            : typeof payload.message === 'string'
              ? payload.message
              : '';
      result.error = {
        code: 'APIAW_TASK_FAILED',
        message: message.trim() || 'Wan3 视频任务失败',
      };
    }
    return result;
  }
  if (family !== 'agnes') return payload as NormalizedVideoResult;

  const rawStatus = typeof payload.status === 'string' ? payload.status.toLowerCase() : '';
  const status = rawStatus === 'completed' ? 'done' : rawStatus || undefined;
  const metadata =
    payload.metadata && typeof payload.metadata === 'object'
      ? (payload.metadata as Record<string, unknown>)
      : {};
  const video =
    payload.video && typeof payload.video === 'object'
      ? (payload.video as Record<string, unknown>)
      : {};
  const url = typeof metadata.url === 'string' ? metadata.url : typeof video.url === 'string' ? video.url : null;
  const seconds = typeof payload.seconds === 'number' ? payload.seconds : undefined;
  const videoDuration = typeof video.duration === 'number' ? video.duration : undefined;
  const model = typeof payload.model === 'string' ? payload.model : null;
  const progress = typeof payload.progress === 'number' ? payload.progress : null;

  let error: { code?: string; message?: string } | undefined;
  const rawError = payload.error;
  if (typeof rawError === 'string') {
    error = { message: rawError };
  } else if (rawError && typeof rawError === 'object') {
    const e = rawError as Record<string, unknown>;
    error = {
      code: typeof e.code === 'string' ? e.code : undefined,
      message:
        typeof e.message === 'string'
          ? e.message
          : typeof e.error === 'string'
            ? e.error
            : undefined,
    };
  }

  const result: NormalizedVideoResult = { status, model, progress };
  if (url) {
    result.video = { url, duration: seconds ?? videoDuration };
  } else if (videoDuration != null || seconds != null) {
    result.video = { duration: seconds ?? videoDuration };
  }
  if (error) result.error = error;
  return result;
}

// 803 的 mode 枚举 label 是「高速模式 / 高质模式」（node 402），上游默认高质；实测 body_json 原样收 label。
