import { AppError } from './errors.js';

const DEFAULT_CREATE_URL = 'https://api.minimaxi.com/v2/h3_context_ir';
const DEFAULT_QUERY_URL_TEMPLATE = 'https://api.minimaxi.com/v2/query/video_generation/{task_id}';
const DEFAULT_REGENERATION_URL = 'https://api.minimaxi.com/v2/video_regeneration';
const MODEL = 'MiniMax-H3';
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const SUPPORTED_TEXT_RATIOS = new Set(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']);

type H3ContentItem =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string }; role: 'first_frame' | 'last_frame' | 'reference_image' };

export interface MiniMaxH3ContextInput {
  prompt: string;
  duration?: number | null;
  ratio?: string | null;
  imageUrl?: string | null;
  lastFrameUrl?: string | null;
  referenceImageUrls?: string[];
  sceneReferenceIndex?: number;
  /**
   * 1-based <Picture N> → 锚点说明：显式声明这些图是动作/首帧锚点，
   * 直接预置进素材清单 anchors，不再交给视觉归类去猜、也不允许成为 <Subject>。
   */
  anchorPictureNotes?: Record<number, string>;
  /**
   * 仅用于 H3 的 Subject 清单：本次视频请求会带上的声音参考。
   * 官方 Context-IR 优化接口只接收文字与图片，不上传音频，因此这里只做编号绑定。
   */
  referenceAudioUrls?: string[];
  /**
   * Chat 模型不支持读图时的降级标记：视频请求仍然带图，标签与编号照常，
   * 但发给写手/分镜的图片会被省略，素材清单也不再做视觉归类。
   */
  textOnly?: boolean;
}

export interface MiniMaxH3ContextResult {
  prompt: string;
  taskId: string;
  model: string;
  usage: Record<string, number> | null;
}

export interface MiniMaxH3ContextClientOptions {
  apiKey?: string;
  createUrl?: string;
  queryUrlTemplate?: string;
  /** 768P → 2K 再生成端点；缺省跟随 `createUrl` 的域名。 */
  regenerationUrl?: string;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  requestTimeoutMs?: number;
}

export class MiniMaxH3ContextTaskError extends AppError {
  readonly taskId: string;
  readonly upstreamCode: string | null;

  constructor(input: {
    code: string;
    message: string;
    status?: number;
    retryable?: boolean;
    taskId: string;
    upstreamCode?: string | null;
  }) {
    super(input);
    this.name = 'MiniMaxH3ContextTaskError';
    this.taskId = input.taskId;
    this.upstreamCode = input.upstreamCode || null;
  }
}

function dataUriBytes(value: string) {
  const comma = value.indexOf(',');
  if (comma < 0) return 0;
  return Buffer.from(value.slice(comma + 1).replace(/\s/g, ''), 'base64').length;
}

function validateImageUrl(value: string) {
  if (!value.startsWith('data:')) return value;
  if (!/^data:image\/(?:jpg|jpeg|png|webp|heic|heif);base64,/i.test(value)) {
    throw new AppError({
      code: 'MINIMAX_H3_IMAGE_FORMAT_UNSUPPORTED',
      message: 'MiniMax H3 提示词优化仅支持 JPG、PNG、WebP、HEIC 或 HEIF 图片',
      status: 400,
    });
  }
  const bytes = dataUriBytes(value);
  if (!bytes || bytes > MAX_IMAGE_BYTES) {
    throw new AppError({
      code: 'MINIMAX_H3_IMAGE_TOO_LARGE',
      message: 'MiniMax H3 提示词优化的单张图片不能为空且不能超过 30MB',
      status: 413,
    });
  }
  return value;
}

function textRatio(value?: string | null) {
  const ratio = String(value || '').trim();
  if (SUPPORTED_TEXT_RATIOS.has(ratio)) return ratio;
  if (ratio === '2:3') return '3:4';
  if (ratio === '3:2') return '4:3';
  return '16:9';
}

/** 再生成端点默认跟随 createUrl 的域名（同一账号、同一环境配置）。 */
function regenerationUrlFor(createUrl: string) {
  try {
    return `${new URL(createUrl).origin}/v2/video_regeneration`;
  } catch {
    return DEFAULT_REGENERATION_URL;
  }
}

/**
 * 官方 Context-IR 只接受一段提示词，且长度上限是硬约束。写手 system 没有这个限制，
 * 所以附加规则必须按这个上限分级（见 scene-motion-policy.ts 的 composeOfficialOptimizerInput）。
 */
export const OFFICIAL_H3_PROMPT_LIMIT = 7000;

export function buildMiniMaxH3ContextBody(input: MiniMaxH3ContextInput) {
  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new AppError({ code: 'PROMPT_REQUIRED', message: '请输入提示词', status: 400 });
  }
  if (prompt.length > OFFICIAL_H3_PROMPT_LIMIT) {
    throw new AppError({
      code: 'MINIMAX_H3_PROMPT_TOO_LONG',
      message: `MiniMax H3 提示词优化最多支持 ${OFFICIAL_H3_PROMPT_LIMIT} 个字符`,
      status: 400,
    });
  }

  const referenceImageUrls = (input.referenceImageUrls || []).filter(Boolean);
  const hasReferences = referenceImageUrls.length > 0;
  const hasFrames = Boolean(input.imageUrl || input.lastFrameUrl);
  if (hasReferences && hasFrames) {
    throw new AppError({
      code: 'MINIMAX_H3_INPUT_CONFLICT',
      message: 'MiniMax H3 的首尾帧与多模态参考素材不能混用',
      status: 400,
    });
  }
  if (referenceImageUrls.length > 9) {
    throw new AppError({
      code: 'MINIMAX_H3_REFERENCE_LIMIT',
      message: 'MiniMax H3 最多支持 9 张参考图',
      status: 400,
    });
  }
  if (input.lastFrameUrl && !input.imageUrl) {
    throw new AppError({
      code: 'MINIMAX_H3_FIRST_FRAME_REQUIRED',
      message: 'MiniMax H3 尾帧模式必须同时提供首帧',
      status: 400,
    });
  }

  const content: H3ContentItem[] = [{ type: 'text', text: prompt }];
  if (hasReferences) {
    for (const url of referenceImageUrls) {
      content.push({
        type: 'image_url',
        image_url: { url: validateImageUrl(url) },
        role: 'reference_image',
      });
    }
  } else {
    if (input.imageUrl) {
      content.push({
        type: 'image_url',
        image_url: { url: validateImageUrl(input.imageUrl) },
        role: 'first_frame',
      });
    }
    if (input.lastFrameUrl) {
      content.push({
        type: 'image_url',
        image_url: { url: validateImageUrl(input.lastFrameUrl) },
        role: 'last_frame',
      });
    }
  }

  const requestedDuration = Number(input.duration);
  const duration = Number.isFinite(requestedDuration)
    ? Math.max(4, Math.min(15, Math.round(requestedDuration)))
    : 6;
  const body = {
    model: MODEL,
    content,
    duration,
    // Context-IR does not support 2:3. For image/reference input, adaptive is
    // analysis-only and must never overwrite AutoDL's final aspect_ratio.
    ratio: hasFrames || hasReferences ? 'adaptive' : textRatio(input.ratio),
  };
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BODY_BYTES) {
    throw new AppError({
      code: 'MINIMAX_H3_BODY_TOO_LARGE',
      message: 'MiniMax H3 提示词优化请求超过 64MB，请减少素材大小后重试',
      status: 413,
    });
  }
  return body;
}

function upstreamError(status: number, payload: unknown) {
  const detail =
    payload && typeof payload === 'object'
      ? String((payload as { error?: { message?: unknown } }).error?.message || '')
      : '';
  if (status === 401 || status === 403) {
    return new AppError({
      code: 'MINIMAX_H3_AUTH_FAILED',
      message: 'MiniMax 官方 H3 鉴权失败，请检查专用 API Key',
      status: 502,
    });
  }
  if (status === 402) {
    return new AppError({
      code: 'MINIMAX_H3_BALANCE_INSUFFICIENT',
      message: 'MiniMax 官方 H3 账户余额或额度不足',
      status: 402,
    });
  }
  if (status === 429) {
    return new AppError({
      code: 'MINIMAX_H3_RATE_LIMITED',
      message: 'MiniMax 官方 H3 请求过于频繁，请稍后重试',
      status: 429,
      retryable: true,
    });
  }
  return new AppError({
    code: status >= 500 ? 'MINIMAX_H3_UNAVAILABLE' : 'MINIMAX_H3_REQUEST_FAILED',
    message: detail ? `MiniMax 官方 H3 请求失败：${detail}` : `MiniMax 官方 H3 请求失败（${status}）`,
    status: 502,
    retryable: status >= 500,
  });
}

export function createMiniMaxH3ContextClient(options: MiniMaxH3ContextClientOptions = {}) {
  const apiKey = (options.apiKey || '').trim();
  const createUrl = options.createUrl || DEFAULT_CREATE_URL;
  const queryUrlTemplate = options.queryUrlTemplate || DEFAULT_QUERY_URL_TEMPLATE;
  const regenerationUrl = options.regenerationUrl || regenerationUrlFor(createUrl);
  const pollIntervalMs = Math.max(10, options.pollIntervalMs ?? 1500);
  const pollTimeoutMs = Math.max(pollIntervalMs, options.pollTimeoutMs ?? 180_000);
  const requestTimeoutMs = Math.max(1000, options.requestTimeoutMs ?? 30_000);

  async function request(url: string, init: RequestInit) {
    if (!apiKey) {
      throw new AppError({
        code: 'MINIMAX_H3_API_KEY_MISSING',
        message: '尚未配置 MiniMax 官方 H3 专用 API Key',
        status: 503,
      });
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          ...(init.headers || {}),
        },
      });
      const text = await response.text();
      let payload: unknown = null;
      if (text) {
        try {
          payload = JSON.parse(text) as unknown;
        } catch {
          throw new AppError({
            code: 'MINIMAX_H3_INVALID_RESPONSE',
            message: 'MiniMax 官方 H3 返回了无法识别的响应',
            status: 502,
            retryable: true,
          });
        }
      }
      if (!response.ok) throw upstreamError(response.status, payload);
      return payload;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError({
        code: 'MINIMAX_H3_NETWORK_ERROR',
        message: '无法连接 MiniMax 官方 H3 接口',
        status: 502,
        retryable: true,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  function queryUrl(taskId: string) {
    const encoded = encodeURIComponent(taskId);
    return queryUrlTemplate.includes('{task_id}')
      ? queryUrlTemplate.replace('{task_id}', encoded)
      : `${queryUrlTemplate.replace(/\/$/, '')}/${encoded}`;
  }

  return {
    isConfigured: () => Boolean(apiKey),
    /** 实际使用的端点，记 `meta.upstream_request` 用（账单取证）。 */
    endpoints: () => ({ createUrl, queryUrlTemplate, regenerationUrl }),
    async optimize(input: MiniMaxH3ContextInput): Promise<MiniMaxH3ContextResult> {
      const body = buildMiniMaxH3ContextBody(input);
      const created = (await request(createUrl, {
        method: 'POST',
        body: JSON.stringify(body),
      })) as { task_id?: unknown } | null;
      const taskId = String(created?.task_id || '').trim();
      if (!taskId) {
        throw new AppError({
          code: 'MINIMAX_H3_TASK_ID_MISSING',
          message: 'MiniMax 官方 H3 未返回任务 ID',
          status: 502,
          retryable: true,
        });
      }

      const deadline = Date.now() + pollTimeoutMs;
      while (Date.now() < deadline) {
        const payload = (await request(queryUrl(taskId), { method: 'GET' })) as {
          task?: {
            status?: unknown;
            model?: unknown;
            content?: { prompt?: unknown };
            usage?: unknown;
            error?: { code?: unknown; message?: unknown };
          };
        } | null;
        const task = payload?.task;
        const status = String(task?.status || '').toLowerCase();
        if (status === 'succeeded') {
          const prompt = String(task?.content?.prompt || '').trim();
          if (!prompt) {
            throw new AppError({
              code: 'MINIMAX_H3_PROMPT_MISSING',
              message: 'MiniMax 官方 H3 任务成功但未返回增强提示词',
              status: 502,
              retryable: true,
            });
          }
          const usage =
            task?.usage && typeof task.usage === 'object' && !Array.isArray(task.usage)
              ? (task.usage as Record<string, number>)
              : null;
          return { prompt, taskId, model: String(task?.model || MODEL), usage };
        }
        if (status === 'failed' || status === 'cancelled') {
          throw new MiniMaxH3ContextTaskError({
            code: status === 'cancelled' ? 'MINIMAX_H3_CANCELLED' : 'MINIMAX_H3_TASK_FAILED',
            message: String(task?.error?.message || 'MiniMax 官方 H3 提示词优化任务失败'),
            status: 502,
            retryable: false,
            taskId,
            upstreamCode: task?.error?.code == null ? null : String(task.error.code),
          });
        }
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      }
      throw new MiniMaxH3ContextTaskError({
        code: 'MINIMAX_H3_TIMEOUT',
        message: 'MiniMax 官方 H3 提示词优化超时',
        status: 504,
        retryable: true,
        taskId,
      });
    },
    /**
     * 768P → 2K 再生成：POST 官方 `video_regeneration`，只取 `task_id`。
     * 之后的轮询复用同一个查询端点和通用视频链路。
     */
    async regenerate(body: Record<string, unknown>): Promise<string> {
      const created = (await request(regenerationUrl, {
        method: 'POST',
        body: JSON.stringify(body),
      })) as { task_id?: unknown } | null;
      const taskId = String(created?.task_id || '').trim();
      if (!taskId) {
        throw new AppError({
          code: 'MINIMAX_H3_TASK_ID_MISSING',
          message: 'MiniMax 官方 H3 未返回任务 ID',
          status: 502,
          retryable: true,
        });
      }
      return taskId;
    },
    /** 通用任务查询（官方生成任务与再生成任务共用）。 */
    async queryTask(taskId: string): Promise<unknown> {
      return request(queryUrl(taskId), { method: 'GET' });
    },
  };
}

export const MINIMAX_H3_CONTEXT_DEFAULTS = {
  createUrl: DEFAULT_CREATE_URL,
  queryUrlTemplate: DEFAULT_QUERY_URL_TEMPLATE,
  regenerationUrl: DEFAULT_REGENERATION_URL,
  model: MODEL,
};
