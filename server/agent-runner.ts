import { AppError } from './errors.js';
import type { AgentToolDefinition, AgentMessage, AgentToolCall, VideoPartDialect } from './agent-chat.js';
import { isAgentFinishTruncated } from './agent-chat.js';

/**
 * Agent runner：一次用户输入 → 模型 + 工具循环到达成目标或预算尽。
 *
 * 工具执行体全部由 `server/index.ts` 注入（见 `AgentRuntimeContext`），
 * 因此本文件不依赖数据库与生成链路，循环语义可以独立测试。
 */

export interface AgentToolSpec extends AgentToolDefinition {
  /**
   * 在后端进程内执行；抛错即工具失败（回填 isError，不中断会话）。
   * `call` 是本次调用的模型侧标识（tool_call id），用于幂等键等防重放场景。
   */
  execute: (
    args: Record<string, unknown>,
    ctx: AgentToolContext,
    call?: AgentToolCall,
  ) => Promise<unknown>;
}

export interface AgentToolContext {
  sessionId: number;
  round: number;
  /** 本轮循环内剩余工具调用预算；执行前扣减。 */
  remainingToolCalls: () => number;
  consumeToolCall: () => boolean;
  /** 生成类工具的幂等键：`agent-{sessionId}-{round}-{toolCallId}`。 */
  idempotencyKeyFor: (toolCallId: string) => string;
}

export interface AgentRuntimeContext {
  /** 历史查询（精简投影）。 */
  listGenerations: (args: {
    page?: number;
    pageSize?: number;
    type?: 'image' | 'video' | null;
    status?: 'processing' | 'completed' | 'failed' | null;
    query?: string;
  }) => Promise<unknown>;
  getGeneration: (id: number) => Promise<unknown>;
  /** 文生图 / 图编辑：提交后立即返回（对齐 202 语义），不等待完成。 */
  generateImage: (args: {
    prompt: string;
    n?: number;
    aspect_ratio?: string;
    resolution?: string;
    image_url?: string;
    idempotencyKey: string;
  }) => Promise<unknown>;
  /** 视频生成：提交后立即返回。 */
  generateVideo: (args: {
    prompt: string;
    duration?: number;
    aspect_ratio?: string;
    image_url?: string;
    idempotencyKey: string;
  }) => Promise<unknown>;
  analyzeStoryboard: (args: {
    imageUrls: string[];
    theme?: string;
    instruction?: string;
    /** 省略时由目标时长自动定镜数；传了才按用户指定镜数。 */
    shotCount?: number;
    durationSeconds?: number;
    aspectRatio?: string;
  }) => Promise<unknown>;
  directStoryboard: (args: {
    script: string;
    preset: string;
    strength: string;
    shotCount?: number;
    imageUrls?: string[];
  }) => Promise<unknown>;
  /**
   * 视频反推第一阶段：观察 + 复述，刻意不返回提示词。
   * 返回值里有 run_id，第二阶段必须原样带回来，否则确认门无法对应到具体理解。
   */
  analyzeVideoReverse: (args: {
    videoUrl: string;
    mode?: string;
    theme?: string;
    instruction?: string;
    durationSeconds?: number;
    frameLimit?: number;
  }) => Promise<unknown>;
  /** 视频反推第二阶段：只在用户确认（或明确跳过）之后调用。 */
  compileVideoReverse: (args: {
    runId: number;
    mode?: string;
    durationSeconds?: number;
    userConfirmed: boolean;
    skipConfirmation: boolean;
    corrections?: string;
  }) => Promise<unknown>;
}

export interface AgentTurnLimits {
  maxRounds: number;
  maxToolCalls: number;
}

export const DEFAULT_AGENT_LIMITS: AgentTurnLimits = {
  maxRounds: Number(process.env.AGENT_MAX_ROUNDS || 8),
  maxToolCalls: Number(process.env.AGENT_MAX_TOOL_CALLS || 12),
};

const HARD_AGENT_LIMIT_CEILING = { rounds: 16, toolCalls: 24 };

export function resolveAgentLimits(input?: Partial<AgentTurnLimits>): AgentTurnLimits {
  const clamp = (value: unknown, fallback: number, ceiling: number) => {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return fallback;
    return Math.min(Math.floor(num), ceiling);
  };
  return {
    maxRounds: clamp(input?.maxRounds, DEFAULT_AGENT_LIMITS.maxRounds, HARD_AGENT_LIMIT_CEILING.rounds),
    maxToolCalls: clamp(
      input?.maxToolCalls,
      DEFAULT_AGENT_LIMITS.maxToolCalls,
      HARD_AGENT_LIMIT_CEILING.toolCalls,
    ),
  };
}

export const AGENT_SYSTEM_PROMPT = [
  '你是 GrokMaker 工作台的创作助手，通过调用工具替用户完成图片/视频生成与分镜任务。',
  '每次需要外部信息或执行动作时调用工具，不要编造结果；工具返回失败时如实告知并给出替代建议。',
  'generate_image / generate_video 是异步提交：返回任务 id 后不会阻塞等待完成，用 get_generation 查询进度。',
  '生成类工具会真实消耗额度，调用前确认用户的意图明确包含该生成动作；不要为试探参数而生成。',
  '视频反推（analyze_video_reverse）分两阶段：第一阶段只返回内容复述与待确认疑问，不返回提示词。拿到结果后必须把复述和疑问呈现给用户并等待回复，绝不可以声称用户已确认；只有用户真的回复确认或明确说不用确认，才可以调用 compile_video_reverse。',
  '所有回复使用简体中文。',
].join('\n');

// ---------------------------------------------------------------------------
// 工具注册表
// ---------------------------------------------------------------------------

const IMAGE_ASPECT_RATIOS = ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16'];

function toolError(code: string, message: string): never {
  throw new AppError({ code, message, status: 400 });
}

function requireString(args: Record<string, unknown>, key: string, label: string, maxLength: number) {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) toolError(`AGENT_TOOL_ARGS_INVALID`, `参数 ${label} 不能为空`);
  const text = value.trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

function optionalString(args: Record<string, unknown>, key: string, maxLength: number) {
  const value = args[key];
  if (value == null) return undefined;
  if (typeof value !== 'string') toolError('AGENT_TOOL_ARGS_INVALID', `参数 ${key} 必须是字符串`);
  const text = value.trim();
  if (!text) return undefined;
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

function optionalImageUrl(args: Record<string, unknown>, key: string) {
  const value = optionalString(args, key, 8192);
  if (!value) return undefined;
  // 工具层硬校验：本机 media 引用或公网 http(s) 才放行；data: 与任意其他 scheme 拒绝。
  if (value.startsWith('/media/') || /^https?:\/\//i.test(value)) return value;
  toolError('AGENT_TOOL_MEDIA_URL_INVALID', `参数 ${key} 只接受本机 /media/ 地址或 http(s) URL`);
}

function optionalImageUrls(args: Record<string, unknown>, key: string, max: number) {
  const value = args[key];
  if (value == null) return [];
  if (!Array.isArray(value)) toolError('AGENT_TOOL_ARGS_INVALID', `参数 ${key} 必须是字符串数组`);
  return value.slice(0, max).map((item) => {
    if (typeof item !== 'string' || !item.trim()) toolError('AGENT_TOOL_ARGS_INVALID', `参数 ${key} 内含无效地址`);
    const url = item.trim();
    if (!(url.startsWith('/media/') || /^https?:\/\//i.test(url))) {
      toolError('AGENT_TOOL_MEDIA_URL_INVALID', `参数 ${key} 只接受本机 /media/ 地址或 http(s) URL`);
    }
    return url;
  });
}

export function createAgentTools(runtime: AgentRuntimeContext): AgentToolSpec[] {
  return [
    {
      name: 'list_generations',
      description: '查询生成历史记录（分页）。可按类型（image/video）、状态（processing/completed/failed）和提示词关键词筛选。',
      parameters: {
        type: 'object',
        properties: {
          page: { type: 'number', description: '页码，从 1 开始，默认 1' },
          page_size: { type: 'number', description: '每页条数，默认 10，最大 50' },
          type: { type: 'string', enum: ['image', 'video'], description: '可选：只看图片或视频' },
          status: {
            type: 'string',
            enum: ['processing', 'completed', 'failed'],
            description: '可选：按任务状态筛选',
          },
          query: { type: 'string', description: '可选：提示词关键词' },
        },
      },
      async execute(args) {
        const type = args.type === 'image' || args.type === 'video' ? args.type : null;
        const status =
          args.status === 'processing' || args.status === 'completed' || args.status === 'failed'
            ? args.status
            : null;
        return runtime.listGenerations({
          page: Number(args.page) || 1,
          pageSize: Math.min(50, Math.max(1, Number(args.page_size) || 10)),
          type,
          status,
          query: optionalString(args, 'query', 120),
        });
      },
    },
    {
      name: 'get_generation',
      description: '查询单条生成任务的详情：状态、阶段、提示词和全部资源（图片/视频地址）。提交生成后用它查询进度。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'generation id' },
        },
        required: ['id'],
      },
      async execute(args) {
        const id = Number(args.id);
        if (!Number.isInteger(id) || id <= 0) toolError('AGENT_TOOL_ARGS_INVALID', '参数 id 必须是正整数');
        return runtime.getGeneration(id);
      },
    },
    {
      name: 'generate_image',
      description:
        '生成图片（文生图，或传 image_url 时为图生图编辑）。异步提交：返回任务 id 与初始状态，用 get_generation 查询结果。会真实消耗生成额度。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '图片提示词' },
          n: { type: 'number', description: '张数，1-8，默认 1' },
          aspect_ratio: { type: 'string', enum: IMAGE_ASPECT_RATIOS, description: '可选：画面比例，默认由模型决定' },
          resolution: { type: 'string', description: '可选：分辨率档位；OpenAI 系图片模型（gpt-image）只认 1k / 2k / 4k' },
          image_url: { type: 'string', description: '可选：要编辑的源图地址（本机 /media/ 或 http(s)）' },
        },
        required: ['prompt'],
      },
      async execute(args, ctx, call) {
        const prompt = requireString(args, 'prompt', 'prompt', 8000);
        const n = args.n == null ? 1 : Number(args.n);
        if (!Number.isInteger(n) || n < 1 || n > 8) toolError('AGENT_TOOL_ARGS_INVALID', '参数 n 必须是 1-8 的整数');
        const aspect = optionalString(args, 'aspect_ratio', 16);
        if (aspect && !IMAGE_ASPECT_RATIOS.includes(aspect)) {
          toolError('AGENT_TOOL_ARGS_INVALID', `参数 aspect_ratio 只能是 ${IMAGE_ASPECT_RATIOS.join(' / ')}`);
        }
        const resolution = optionalString(args, 'resolution', 32);
        return runtime.generateImage({
          prompt,
          n,
          aspect_ratio: aspect,
          resolution,
          image_url: optionalImageUrl(args, 'image_url'),
          idempotencyKey: ctx.idempotencyKeyFor(call?.id ?? 'image'),
        });
      },
    },
    {
      name: 'generate_video',
      description:
        '生成视频（按当前视频能力绑定自动路由供应商；传 image_url 时为图生视频）。异步提交：返回任务 id，用 get_generation 查询结果。会真实消耗生成额度。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '视频提示词' },
          duration: {
            type: 'number',
            description:
              '可选：时长（秒），1–15 的整数。各供应源会进一步收窄（AutoDL 1–15、MiniMax H3 4–15、H3-Max 5–15），越界会在提交前被拒。',
          },
          aspect_ratio: { type: 'string', enum: IMAGE_ASPECT_RATIOS, description: '可选：画面比例' },
          image_url: { type: 'string', description: '可选：图生视频的源图地址（本机 /media/ 或 http(s)）' },
        },
        required: ['prompt'],
      },
      async execute(args, ctx, call) {
        const prompt = requireString(args, 'prompt', 'prompt', 8000);
        const durationRaw = args.duration == null ? null : Number(args.duration);
        // 1–15 是各供应源的共同包络（见 adapters.ts 的 autoDlDuration /
        // miniMaxVideoDuration）：工具层先挡住明显越界，避免白烧一次工具调用，
        // 更细的按family 限制仍由 adaptVideoStart 在提交前给出准确错误。
        if (
          durationRaw != null &&
          (!Number.isInteger(durationRaw) || durationRaw < 1 || durationRaw > 15)
        ) {
          toolError('AGENT_TOOL_ARGS_INVALID', '参数 duration 必须是 1-15 之间的整数秒');
        }
        const aspect = optionalString(args, 'aspect_ratio', 16);
        if (aspect && !IMAGE_ASPECT_RATIOS.includes(aspect)) {
          toolError('AGENT_TOOL_ARGS_INVALID', `参数 aspect_ratio 只能是 ${IMAGE_ASPECT_RATIOS.join(' / ')}`);
        }
        return runtime.generateVideo({
          prompt,
          duration: durationRaw ?? undefined,
          aspect_ratio: aspect,
          image_url: optionalImageUrl(args, 'image_url'),
          idempotencyKey: ctx.idempotencyKeyFor(call?.id ?? 'video'),
        });
      },
    },
    {
      name: 'analyze_storyboard',
      description: '图推提示词：从参考图生成一份视频提示词、主体锁定和镜头时间轴，不生成视频。',
      parameters: {
        type: 'object',
        properties: {
          image_urls: {
            type: 'array',
            items: { type: 'string' },
            description: '参考图地址数组（本机 /media/ 或 http(s)），1-12 张',
          },
          theme: { type: 'string', description: '可选创作方向，如产品广告、角色PV、UI动效' },
          instruction: { type: 'string', description: '可选动作、风格、声音、精确文字与禁止项，最多2000字' },
          duration_seconds: { type: 'integer', minimum: 1, maximum: 15, description: '目标时长，默认15秒' },
          aspect_ratio: { type: 'string', enum: ['16:9', '9:16', '1:1', '2:3', '3:2', '4:3', '3:4'], description: '目标画幅，默认16:9' },
          shot_count: { type: 'integer', minimum: 1, maximum: 12, description: '可选：镜头数；不传则按目标时长自动定（15 秒约 4–7 镜，不固定 9 镜）' },
        },
        required: ['image_urls'],
      },
      async execute(args) {
        const imageUrls = optionalImageUrls(args, 'image_urls', 12);
        if (!imageUrls.length) toolError('AGENT_TOOL_ARGS_INVALID', '参数 image_urls 至少要 1 张图片');
        const shotCount = args.shot_count == null ? undefined : Number(args.shot_count);
        if (shotCount != null && (!Number.isInteger(shotCount) || shotCount < 1 || shotCount > 12)) {
          toolError('AGENT_TOOL_ARGS_INVALID', '参数 shot_count 必须在 1-12 之间');
        }
        return runtime.analyzeStoryboard({
          imageUrls,
          theme: optionalString(args, 'theme', 500),
          instruction: optionalString(args, 'instruction', 2000),
          durationSeconds: args.duration_seconds == null ? undefined : Number(args.duration_seconds),
          aspectRatio: optionalString(args, 'aspect_ratio', 16),
          shotCount,
        });
      },
    },
    {
      name: 'direct_storyboard',
      description: '导演改写分镜：把已有故事正文按导演方法改写成镜头版（只改讲法，不改事实；同步返回）。',
      parameters: {
        type: 'object',
        properties: {
          script: { type: 'string', description: '要改写的故事正文（唯一事实来源）' },
          preset: { type: 'string', description: '导演方法 preset id（来自导演方法目录）' },
          strength: { type: 'string', enum: ['light', 'medium', 'strong'], description: '力度，默认 medium' },
          shot_count: { type: 'number', description: '可选：镜头数上限 3-12，默认 9' },
          image_urls: { type: 'array', items: { type: 'string' }, description: '可选：核对用参考图' },
        },
        required: ['script', 'preset'],
      },
      async execute(args) {
        const script = requireString(args, 'script', 'script', 5000);
        const preset = requireString(args, 'preset', 'preset', 64);
        const strength = args.strength === 'light' || args.strength === 'strong' ? args.strength : 'medium';
        const shotCount = args.shot_count == null ? 9 : Number(args.shot_count);
        if (!Number.isInteger(shotCount) || shotCount < 3 || shotCount > 12) {
          toolError('AGENT_TOOL_ARGS_INVALID', '参数 shot_count 必须在 3-12 之间');
        }
        return runtime.directStoryboard({
          script,
          preset,
          strength,
          shotCount,
          imageUrls: optionalImageUrls(args, 'image_urls', 12),
        });
      },
    },
    {
      name: 'analyze_video_reverse',
      description:
        '视频反推（第一阶段）：给一段视频，返回可靠的「内容复述 + 叙事理解 + 目标保留项 + 待确认疑问」。' +
        '这一阶段刻意不产出任何提示词——必须先让用户确认或纠正理解。' +
        '拿到结果后请把 restatement、narrative 与 key_questions 原样呈现给用户并等待回复，不要替用户确认。',
      parameters: {
        type: 'object',
        properties: {
          video_url: { type: 'string', description: '视频地址（本机 /media/ 或 http(s) URL）' },
          mode: {
            type: 'string',
            enum: ['AUTO', 'T2VA', 'I2V', 'DUAL'],
            description: '目标交付模式，默认 AUTO（由内容自动判断）',
          },
          theme: { type: 'string', description: '可选：用户指定的主题' },
          instruction: { type: 'string', description: '可选：补充要求' },
          duration_seconds: { type: 'number', description: '可选：目标生成时长 4-15 秒' },
          frame_limit: { type: 'number', description: '可选：抽样帧数 2-24，默认 12' },
        },
        required: ['video_url'],
      },
      async execute(args) {
        // 复用参考图地址校验：只放行本机 /media 与公网 http(s)，data: 一律拒绝。
        const videoUrl = optionalImageUrl(args, 'video_url');
        if (!videoUrl) toolError('AGENT_TOOL_ARGS_INVALID', '参数 video_url 不能为空');
        const mode = args.mode == null ? undefined : String(args.mode).toUpperCase();
        if (mode != null && !['AUTO', 'T2VA', 'I2V', 'DUAL'].includes(mode)) {
          toolError('AGENT_TOOL_ARGS_INVALID', '参数 mode 必须是 AUTO / T2VA / I2V / DUAL 之一');
        }
        const durationSeconds = args.duration_seconds == null ? undefined : Number(args.duration_seconds);
        if (durationSeconds != null && (!Number.isFinite(durationSeconds) || durationSeconds < 4 || durationSeconds > 15)) {
          toolError('AGENT_TOOL_ARGS_INVALID', '参数 duration_seconds 必须是 4-15 之间的秒数');
        }
        const frameLimit = args.frame_limit == null ? undefined : Number(args.frame_limit);
        if (frameLimit != null && (!Number.isInteger(frameLimit) || frameLimit < 2 || frameLimit > 24)) {
          toolError('AGENT_TOOL_ARGS_INVALID', '参数 frame_limit 必须是 2-24 之间的整数');
        }
        return runtime.analyzeVideoReverse({
          videoUrl,
          ...(mode != null ? { mode } : {}),
          theme: optionalString(args, 'theme', 500),
          instruction: optionalString(args, 'instruction', 800),
          ...(durationSeconds != null ? { durationSeconds } : {}),
          ...(frameLimit != null ? { frameLimit } : {}),
        });
      },
    },
    {
      name: 'compile_video_reverse',
      description:
        '视频反推（第二阶段）：在用户已经确认或纠正过理解之后，把确认结果编译成可提交的 H3 提示词。' +
        '只有在用户真的回复了确认、或明确说不必确认时才能调用；用户纠正了理解就通过 corrections 传入，不得沿用被否定的解释。',
      parameters: {
        type: 'object',
        properties: {
          run_id: { type: 'number', description: 'analyze_video_reverse 返回的反推记录 id' },
          user_confirmed: { type: 'boolean', description: '用户是否已明确确认理解（未确认不得传 true）' },
          user_skipped_confirmation: { type: 'boolean', description: '用户是否明确表示不用确认' },
          corrections: { type: 'string', description: '用户对理解的纠正，会覆盖第一阶段结论' },
          mode: { type: 'string', enum: ['T2VA', 'I2V', 'DUAL'], description: '可选：覆盖交付模式' },
          duration_seconds: { type: 'number', description: '可选：目标生成时长 4-15 秒' },
        },
        required: ['run_id'],
      },
      async execute(args) {
        const runId = Number(args.run_id);
        if (!Number.isInteger(runId) || runId <= 0) {
          toolError('AGENT_TOOL_ARGS_INVALID', '参数 run_id 必须是正整数');
        }
        const userConfirmed = args.user_confirmed === true;
        const skipConfirmation = args.user_skipped_confirmation === true;
        // 确认门在工具层先拦一次：模型不能靠“我觉得用户可以接受”推进到编译。
        if (!userConfirmed && !skipConfirmation) {
          toolError(
            'AGENT_VIDEO_REVERSE_CONFIRMATION_REQUIRED',
            '用户尚未确认理解。请先把复述与疑问呈现给用户并等待回复，不要替用户确认。',
          );
        }
        const mode = args.mode == null ? undefined : String(args.mode).toUpperCase();
        if (mode != null && !['T2VA', 'I2V', 'DUAL'].includes(mode)) {
          toolError('AGENT_TOOL_ARGS_INVALID', '参数 mode 必须是 T2VA / I2V / DUAL 之一');
        }
        const durationSeconds = args.duration_seconds == null ? undefined : Number(args.duration_seconds);
        if (durationSeconds != null && (!Number.isFinite(durationSeconds) || durationSeconds < 4 || durationSeconds > 15)) {
          toolError('AGENT_TOOL_ARGS_INVALID', '参数 duration_seconds 必须是 4-15 之间的秒数');
        }
        return runtime.compileVideoReverse({
          runId,
          userConfirmed,
          skipConfirmation,
          ...(mode != null ? { mode } : {}),
          ...(durationSeconds != null ? { durationSeconds } : {}),
          corrections: optionalString(args, 'corrections', 2000),
        });
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// 循环
// ---------------------------------------------------------------------------

export interface AgentStepRecord {
  kind: 'assistant' | 'tool_call' | 'tool_result';
  text?: string;
  toolCall?: AgentToolCall;
  result?: unknown;
  isError?: boolean;
  errorMessage?: string;
  usage?: { promptTokens?: number; completionTokens?: number; reasoningTokens?: number };
  model?: string;
  durationMs?: number;
}

export interface AgentTurnResult {
  steps: AgentStepRecord[];
  messages: AgentMessage[];
  status: 'completed' | 'budget_exhausted' | 'cancelled' | 'failed';
  errorMessage?: string;
  totalUsage: { promptTokens: number; completionTokens: number; reasoningTokens: number };
}

const TOOL_RESULT_MAX_CHARS = 24 * 1024;

/** 工具结果序列化 + 截断：超长结果截断并标注，绝不把几十 KB 塞回模型上下文。 */
function serializeToolResult(value: unknown): string {
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (!text) text = '(空结果)';
  if (text.length <= TOOL_RESULT_MAX_CHARS) return text;
  return `${text.slice(0, TOOL_RESULT_MAX_CHARS)}\n…(结果过长已截断，原始长度 ${text.length} 字符)`;
}

/**
 * 跑一轮 agent 循环。`chat` 由调用方注入（通常是 grok client 的
 * `agentChat`），历史先 append 用户消息再进循环；产出的 assistant /
 * tool_result 消息也 append 进同一数组，调用方据此落库与续会话。
 */
/**
 * 解析出「本机 `/media` 附件地址 → 出站地址」的映射，供每一轮出站时套用。
 *
 * 只影响「发出去的那一份」：history 与数据库始终只留 URL，base64 不落库。
 * 返回空串表示这份附件不该/不能发给上游，套用时会剔除——宁可少给一份附件，
 * 也绝不把本机相对路径发出去换一个必然的 400。
 *
 * 注意这里是「先解析、后按需套用」，不能在解析时就把 history 快照下来：
 * 工具循环中途会把 assistant/tool_result 追加进 history，快照会让第二轮看不见
 * 自己的工具结果，于是反复调同一个工具直到预算耗尽。
 */
async function resolveLocalAttachmentsForUpstream(
  history: AgentMessage[],
  input: {
    resolveImagesForUpstream?: (urls: string[]) => Promise<string[]>;
    resolveVideosForUpstream?: (urls: string[]) => Promise<string[]>;
  },
): Promise<Map<string, string>> {
  const isLocalMedia = (url: string) => url.startsWith('/media/');
  const imageUrls = new Set<string>();
  const videoUrls = new Set<string>();
  history.forEach((message) => {
    if (message.role !== 'user') return;
    message.images?.forEach((url) => {
      if (isLocalMedia(url)) imageUrls.add(url);
    });
    message.videos?.forEach((url) => {
      if (isLocalMedia(url)) videoUrls.add(url);
    });
  });

  const resolvedByUrl = new Map<string, string>();
  const fill = async (urls: Set<string>, resolve?: (list: string[]) => Promise<string[]>) => {
    if (!urls.size || !resolve) return;
    const list = [...urls];
    const resolved = await resolve(list);
    list.forEach((url, index) => resolvedByUrl.set(url, resolved[index] ?? url));
  };
  await fill(imageUrls, input.resolveImagesForUpstream);
  await fill(videoUrls, input.resolveVideosForUpstream);
  return resolvedByUrl;
}

export async function runAgentTurn(input: {
  sessionId: number;
  history: AgentMessage[];
  userText: string;
  userImages?: string[];
  /**
   * 把附图换成上游真能读到的形式（本机 /media → 内联字节）。
   * 只影响发出去的请求体，history 与落库仍是 URL。不传则行为不变。
   */
  resolveImagesForUpstream?: (urls: string[]) => Promise<string[]>;
  /** vchat 附带的视频（落库形态：/media 地址）。 */
  userVideos?: string[];
  /** 视频发出去时的形态（base64 data URI）。同样只影响请求体。 */
  resolveVideosForUpstream?: (urls: string[]) => Promise<string[]>;
  /** 视频块方言；none 表示不发视频块（调用方应已回退抽帧）。 */
  videoDialect?: VideoPartDialect;
  tools: AgentToolSpec[];
  limits: AgentTurnLimits;
  system: string;
  model: string;
  maxTokens: number;
  temperature: number;
  chat: (payload: {
    model: string;
    system: string;
    messages: AgentMessage[];
    tools: AgentToolDefinition[];
    maxTokens: number;
    temperature: number;
    signal?: AbortSignal;
  }) => Promise<{
    text: string;
    toolCalls: AgentToolCall[];
    finishReason: string | null;
    usage: { promptTokens?: number; completionTokens?: number; reasoningTokens?: number } | null;
    model: string;
  }>;
  signal?: AbortSignal;
}): Promise<AgentTurnResult> {
  const steps: AgentStepRecord[] = [];
  const totalUsage = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0 };
  const toolMap = new Map(input.tools.map((tool) => [tool.name, tool]));

  input.history.push({
    role: 'user',
    text: input.userText,
    ...(input.userImages?.length ? { images: input.userImages } : {}),
    ...(input.userVideos?.length ? { videos: input.userVideos } : {}),
  });

  // 本机 /media 地址对远端模型是不可取的：上游只会收到一个它取不到的相对路径。
  // 这里的纪律是「落库留 URL，发出去换成模型真能读到的字节」——只替换请求体里的那一份，
  // history 本身不动，所以库里永远不会出现 base64。不传 resolver 时行为完全不变。
  //
  // 范围必须是**整段历史**，不只是当前这条消息：视频会话确认理解之后的第二轮只带文字，
  // 若历史里那些 /media 帧地址被原样发出去，上游会直接 400
  // "image_url must either be a base64-encoded image or a URL"，确认→编译链路整条走不通。
  const inlinedAttachments = await resolveLocalAttachmentsForUpstream(input.history, input);
  const messagesForUpstream = () => {
    if (!inlinedAttachments.size) return input.history;
    // 每一轮都套用到**当时**的 history：工具循环会往里追加消息，快照会让模型看不见自己的工具结果。
    return input.history.map((message) => {
      if (message.role !== 'user') return message;
      const outbound = (urls?: string[]) => {
        if (!urls) return undefined;
        return urls.map((url) => inlinedAttachments.get(url) ?? url).filter((url) => url !== '');
      };
      const images = outbound(message.images);
      const videos = outbound(message.videos);
      return {
        ...message,
        ...(images ? { images } : {}),
        ...(videos ? { videos } : {}),
      };
    });
  };

  let remainingToolCalls = input.limits.maxToolCalls;
  let status: AgentTurnResult['status'] = 'completed';
  let errorMessage: string | undefined;

  const toolContext: AgentToolContext = {
    sessionId: input.sessionId,
    round: 0,
    remainingToolCalls: () => remainingToolCalls,
    consumeToolCall: () => {
      if (remainingToolCalls <= 0) return false;
      remainingToolCalls -= 1;
      return true;
    },
    idempotencyKeyFor: (toolCallId) =>
      `agent-${input.sessionId}-${input.history.length}-${String(toolCallId).replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 48)}`.slice(0, 128),
  };

  for (let round = 1; round <= input.limits.maxRounds; round += 1) {
    if (input.signal?.aborted) {
      status = 'cancelled';
      errorMessage = '用户取消了本次任务';
      break;
    }
    toolContext.round = round;

    let turn: Awaited<ReturnType<typeof input.chat>>;
    try {
      turn = await input.chat({
        model: input.model,
        system: input.system,
        messages: messagesForUpstream(),
        tools: input.tools,
        maxTokens: input.maxTokens,
        ...(input.videoDialect && input.videoDialect !== 'none' ? { videoDialect: input.videoDialect } : {}),
        temperature: input.temperature,
        signal: input.signal,
      });
    } catch (error) {
      // 用户取消时上游请求会被中止，客户端抛的是「连接失败」一类错误。
      // 取消是预期结果而不是故障：按 cancelled 收尾，让会话回到可用状态。
      if (input.signal?.aborted) {
        status = 'cancelled';
        errorMessage = '用户取消了本次任务';
        break;
      }
      throw error;
    }

    if (turn.usage) {
      totalUsage.promptTokens += turn.usage.promptTokens || 0;
      totalUsage.completionTokens += turn.usage.completionTokens || 0;
      totalUsage.reasoningTokens += turn.usage.reasoningTokens || 0;
    }

    steps.push({
      kind: 'assistant',
      text: turn.text,
      usage: turn.usage
        ? {
            promptTokens: turn.usage.promptTokens,
            completionTokens: turn.usage.completionTokens,
            reasoningTokens: turn.usage.reasoningTokens,
          }
        : undefined,
      model: turn.model,
    });

    if (!turn.toolCalls.length) {
      input.history.push({ role: 'assistant', text: turn.text, toolCalls: [] });
      return { steps, messages: input.history, status, totalUsage };
    }

    if (isAgentFinishTruncated(turn.finishReason) && !turn.text && turn.toolCalls.length === 0) {
      throw new AppError({
        code: 'AGENT_OUTPUT_TRUNCATED',
        message: 'Agent 输出被 token 预算截断，未产出可用的回复',
        status: 502,
        retryable: true,
      });
    }

    // assistant 消息携带本批 tool_calls（并行调用是官方默认，整批回传）。
    input.history.push({ role: 'assistant', text: turn.text, toolCalls: turn.toolCalls });

    for (const call of turn.toolCalls) {
      if (input.signal?.aborted) {
        status = 'cancelled';
        errorMessage = '用户取消了本次任务';
        break;
      }
      steps.push({ kind: 'tool_call', toolCall: call });

      const tool = toolMap.get(call.name);
      if (!tool) {
        const message = `未知工具 ${call.name}`;
        steps.push({ kind: 'tool_result', result: message, isError: true, errorMessage: message });
        input.history.push({ role: 'tool_result', toolCallId: call.id, name: call.name, content: message, isError: true });
        continue;
      }

      let parsedArgs: Record<string, unknown>;
      try {
        const raw = call.arguments.trim();
        parsedArgs = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
          throw new Error('not an object');
        }
      } catch {
        const message = `工具 ${call.name} 的参数不是合法的 JSON 对象`;
        steps.push({ kind: 'tool_result', result: message, isError: true, errorMessage: message });
        input.history.push({ role: 'tool_result', toolCallId: call.id, name: call.name, content: message, isError: true });
        continue;
      }

      if (!toolContext.consumeToolCall()) {
        const message = `工具调用预算已用完（本轮上限 ${input.limits.maxToolCalls} 次），请基于已有结果总结并告知用户。`;
        steps.push({ kind: 'tool_result', result: message, isError: true, errorMessage: '预算用尽' });
        input.history.push({ role: 'tool_result', toolCallId: call.id, name: call.name, content: message, isError: true });
        status = 'budget_exhausted';
        continue;
      }

      const started = Date.now();
      try {
        const value = await tool.execute(parsedArgs, toolContext, call);
        const content = serializeToolResult(value);
        steps.push({ kind: 'tool_result', result: value, durationMs: Date.now() - started });
        input.history.push({ role: 'tool_result', toolCallId: call.id, name: call.name, content });
      } catch (error) {
        const message =
          error instanceof AppError
            ? error.message
            : `工具 ${call.name} 执行失败`;
        steps.push({
          kind: 'tool_result',
          result: message,
          isError: true,
          errorMessage: message,
          durationMs: Date.now() - started,
        });
        input.history.push({
          role: 'tool_result',
          toolCallId: call.id,
          name: call.name,
          content: `工具执行失败：${message}`,
          isError: true,
        });
      }
    }

    if (status === 'cancelled') break;
    // 预算用尽后不再进入下一轮模型调用：当前这批 tool_result 已告知模型收尾，
    // 但循环本身必须停，否则模型可能继续要工具而每次都被拒。
    if (status === 'budget_exhausted') break;
    if (round === input.limits.maxRounds) {
      status = 'budget_exhausted';
      errorMessage = `已达本轮对话上限（${input.limits.maxRounds} 轮），请基于已有结果总结`;
      break;
    }
  }

  return { steps, messages: input.history, status, errorMessage, totalUsage };
}
