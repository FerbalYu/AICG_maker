/** 三视图独立引擎：GPT 使用指定账户，Seedream / Gemini 使用各自环境变量。 */
import { AppError } from './errors.js';
import { createGrokClient } from './grok.js';
import type { TurnaroundEngineOption, TurnaroundEngineDriver } from '../shared/turnaround-engines.js';
import { GEMINI_TURNAROUND_MODELS, GPT_TURNAROUND_ENGINE, normalizeTurnaroundEngineId } from '../shared/turnaround-engines.js';

/** 单次出站默认最多等 10 分钟：这个模型正常就要 100–140 秒，慢的时候更久。 */
const DEFAULT_TURNAROUND_TIMEOUT_MS = 10 * 60 * 1000;
/**
 * GPT 那条路是 multipart 编辑，历史行为正常，不额外设限（0 = 沿用运行时的默认超时），
 * 免得改一个「加长超时」的需求顺手改掉另一条稳定链路的失败时机。
 */
const GPT_TIMEOUT_MS = 0;
/** 中继按 500000 quota 记 1 个计价单位（日志里 375000 就是 0.75）。 */
export const NEW_API_QUOTA_PER_UNIT = 500_000;

export const TURNAROUND_GPT_PROVIDER_NAME = 'gpt-image-2【6分/张】';

export interface TurnaroundGptProvider {
  id: number;
  baseUrl: string;
  apiKey: string;
}

export interface TurnaroundEngineRuntime {
  id: string;
  label: string;
  driver: TurnaroundEngineDriver;
  providerId?: number;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 出站尺寸 `WxH`。 */
  size: string;
  cost: string;
  detail: string;
  /** 默认只提交一次，避免网关超时后重复扣费。 */
  attempts: number;
  /** 单次出站最多等多久（毫秒）；0 表示不额外设限，沿用运行时的默认超时。 */
  timeoutMs: number;
}

const GPT_BUILT_IN: Omit<TurnaroundEngineRuntime, 'baseUrl' | 'apiKey'> = {
  id: GPT_TURNAROUND_ENGINE,
  label: TURNAROUND_GPT_PROVIDER_NAME,
  driver: 'openai-image',
  model: 'gpt-image-2.5-flare',
  size: '3840x2160',
  cost: '¥0.18/张',
  detail: 'GPT 参考图编辑，默认生成 4K 三视图',
  attempts: 1,
  timeoutMs: GPT_TIMEOUT_MS,
};

/**
 * 计费**与尺寸有关**：中继按尺寸把请求映射到档位模型，2026-10-13 的令牌日志实测
 * 2268x972 走 `…-260628-2k`、每次 0.75（quota 375000），1565x671 走基础档、每次 0.5
 * （quota 250000）。早先「固定预扣费与尺寸无关」的注释是错的，已按日志改正。
 */
const SEEDREAM_BUILT_IN: Omit<TurnaroundEngineRuntime, 'baseUrl' | 'apiKey'> = {
  id: 'seedream-5-pro',
  label: 'Seedream 5.0 pro',
  driver: 'seedream',
  model: 'dola-seedream-5-0-pro-260628',
  // 2268x972 是 21:9；相较更大的尺寸，已验证的输出 token 数和网关超时风险更低。
  size: '2268x972',
  cost: '约 ¥0.75/次（2K 档）',
  detail: '参考图以 data URI 直传，2K 档每次固定 0.75；正常约 2 分钟，网关超时或断连会失败但仍计费',
  attempts: 1,
  timeoutMs: DEFAULT_TURNAROUND_TIMEOUT_MS,
};

export function normalizeTurnaroundAttempts(raw: unknown): number {
  const value = Number(typeof raw === 'string' ? raw.trim() : raw);
  if (!Number.isFinite(value)) return 1;
  return Math.min(3, Math.max(1, Math.trunc(value)));
}

/** 下限 10 秒、上限 60 分钟；写错或非正数的值退回默认，不允许把等待时间调成 0。 */
export function normalizeTurnaroundTimeout(raw: unknown, fallback = DEFAULT_TURNAROUND_TIMEOUT_MS): number {
  const value = Number(typeof raw === 'string' ? raw.trim() : raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(60 * 60 * 1000, Math.max(10_000, Math.trunc(value)));
}

/** 每边 256–4096，总像素不超过 app 图片侧 4K 档的 8,294,400。 */
export function normalizeSeedreamSize(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/\s+/g, '') : '';
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(value);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 256 || height < 256 || width > 4096 || height > 4096) return null;
  if (width * height > 8_294_400) return null;
  return `${width}x${height}`;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export interface TurnaroundEngineEnv {
  TURNAROUND_GEMINI_BASE_URL?: string;
  TURNAROUND_GEMINI_API_KEY?: string;
  TURNAROUND_SEEDREAM_BASE_URL?: string;
  TURNAROUND_SEEDREAM_API_KEY?: string;
  TURNAROUND_SEEDREAM_MODEL?: string;
  TURNAROUND_SEEDREAM_SIZE?: string;
  TURNAROUND_SEEDREAM_ATTEMPTS?: string;
  /** 单次出站最多等多少毫秒；缺省 10 分钟。 */
  TURNAROUND_SEEDREAM_TIMEOUT_MS?: string;
}

/** 始终按 GPT、Seedream、Gemini Pro、Gemini Flash 的顺序返回。 */
export function turnaroundEngineRuntimes(env: TurnaroundEngineEnv, gptProvider: TurnaroundGptProvider | null = null): TurnaroundEngineRuntime[] {
  return [
    {
      ...GPT_BUILT_IN,
      providerId: gptProvider?.id,
      baseUrl: text(gptProvider?.baseUrl).replace(/\/+$/, ''),
      apiKey: text(gptProvider?.apiKey),
    },
    {
      ...SEEDREAM_BUILT_IN,
      model: text(env.TURNAROUND_SEEDREAM_MODEL) || SEEDREAM_BUILT_IN.model,
      size: normalizeSeedreamSize(env.TURNAROUND_SEEDREAM_SIZE) || SEEDREAM_BUILT_IN.size,
      attempts: normalizeTurnaroundAttempts(env.TURNAROUND_SEEDREAM_ATTEMPTS),
      timeoutMs: normalizeTurnaroundTimeout(env.TURNAROUND_SEEDREAM_TIMEOUT_MS),
      baseUrl: text(env.TURNAROUND_SEEDREAM_BASE_URL).replace(/\/+$/, ''),
      apiKey: text(env.TURNAROUND_SEEDREAM_API_KEY),
    },
    ...GEMINI_TURNAROUND_MODELS.map((model): TurnaroundEngineRuntime => ({
      id: model,
      label: model,
      driver: 'gemini',
      model,
      size: '21:9',
      cost: model === 'gemini-3.1-flash-image' ? '2K · ¥0.22/张' : '2K · 按上游计费',
      detail: 'Gemini 参考图生成，固定 21:9 / 2K，单次提交不重试',
      attempts: 1,
      timeoutMs: DEFAULT_TURNAROUND_TIMEOUT_MS,
      baseUrl: text(env.TURNAROUND_GEMINI_BASE_URL).replace(/\/+$/, ''),
      apiKey: text(env.TURNAROUND_GEMINI_API_KEY),
    })),
  ];
}

export function resolveTurnaroundEngine(id: string, env: TurnaroundEngineEnv, gptProvider: TurnaroundGptProvider | null = null): TurnaroundEngineRuntime | null {
  const normalized = normalizeTurnaroundEngineId(id);
  return turnaroundEngineRuntimes(env, gptProvider).find(engine => engine.id === normalized) || null;
}

/** 仅返回显示字段，账户凭据始终留在服务端。 */
export function listTurnaroundEngineOptions(env: TurnaroundEngineEnv, gptProvider: TurnaroundGptProvider | null = null): TurnaroundEngineOption[] {
  return turnaroundEngineRuntimes(env, gptProvider).map((engine): TurnaroundEngineOption => {
    const missing = engine.driver === 'openai-image'
      ? !engine.baseUrl || !engine.apiKey ? `供应源“${TURNAROUND_GPT_PROVIDER_NAME}”未配置地址或 Key；无需绑定普通图片能力` : null
      : engine.driver === 'gemini'
        ? !engine.baseUrl ? '未配置 TURNAROUND_GEMINI_BASE_URL' : !engine.apiKey ? '未配置 TURNAROUND_GEMINI_API_KEY' : null
        : !engine.baseUrl ? '未配置 TURNAROUND_SEEDREAM_BASE_URL' : !engine.apiKey ? '未配置 TURNAROUND_SEEDREAM_API_KEY' : null;
    return {
      id: engine.id,
      label: engine.label,
      driver: engine.driver,
      model: engine.model,
      cost: engine.cost,
      detail: `${engine.detail} · 输出 ${engine.size}`,
      available: !missing,
      unavailable_reason: missing,
    };
  });
}

export interface TurnaroundEngineImageItem {
  url?: string | null;
  b64_json?: string | null;
  mime_type?: string | null;
  media_type?: string | null;
}

/**
 * 中继令牌日志里的单条记录。
 *
 * 为什么要有这一层：Seedream 走同步 `POST /v1/images/generations`，上游出图要 100–140 秒，
 * 中继与 Cloudflare 之间经常正好在这个窗口上断连——本机看到 `ECONNRESET`/`524`，中继那边
 * 却已经出图并扣费。两边都没说谎，但本机没有任何证据。中继的令牌日志（响应头
 * `x-oneapi-request-id` 就是它的 request_id）能用令牌自己查，所以失败后可以直接核对
 * 「到底出没出图、扣没扣费」，不必再靠猜。日志只有元数据，**没有图片地址**。
 */
export interface TurnaroundBillingRecord {
  requestId: string;
  model: string;
  /** 中继记账的额度（500000 = 1 个计价单位）。 */
  quota: number;
  /** 中继侧上游调用耗时（秒）。 */
  useTimeSeconds: number;
  /** 中继写下这条日志的 Unix 秒（UTC，即上游完成时刻）。 */
  loggedAt: number;
  /** 日志 content，形如「大小 2268x972, 品质 standard, 生成数量 1」。 */
  summary: string;
}

/** 落到 generation meta 与错误文案里的对账结论。 */
export interface TurnaroundBillingVerdict {
  matched: boolean;
  request_id?: string;
  model?: string;
  quota?: number;
  billed_units?: number;
  use_time_seconds?: number;
  logged_at?: number;
  summary?: string;
}

/** 两边时钟不可能完全一致，允许中继把完成时刻记早这么多秒。 */
const BILLING_CLOCK_SKEW_SECONDS = 15;
/**
 * 认领容差（秒）。中继的 `created_at` 是上游完成时刻、`use_time` 是那次上游调用耗时，
 * 所以 `created_at - use_time`（中继开始调用上游的时刻）应当贴着本机发起请求的时刻——
 * 2026-10-13 两次真实失败实测差 4–5 秒（排队 + 时钟偏差）。按「最接近」认领，差距超过
 * 这个容差就不认：宁可报「查不到」，也不能把上一次或下一次尝试的扣费算到这一次头上。
 * 实测两次失败相隔 85–93 秒，所以 45 秒足够把「自己那次」和「紧邻那次」分开。
 */
const BILLING_MATCH_TOLERANCE_SECONDS = 45;
/** `use_time` 缺失（0）的日志只能弱匹配：它写在我们发起之后、且落在本轮可能等待的窗口里。 */
const BILLING_WEAK_MATCH_WINDOW_SECONDS = 300;
/**
 * 「上游还在跑」这一类失败要盯一会儿。网关在 100–130 秒上放弃等待（524/502/504）或回程被切断
 * （ECONNRESET）时，中继那边其实还在等上游，计费记录往往在**我们失败之后**才写出来。
 *
 * 2026-10-13 的三次真实失败给了两个数：一次是收到 524 之后 +5 秒写日志，另一次是 +15 秒
 * （#496：我们 22:49:25 记失败，中继 22:49:40 才落库，用时 139 秒、0.75 照扣）。
 * 所以这里不能只查一次——那正是最初版本的漏洞：它只对 ECONNRESET 轮询，对 524 只查一次，
 * 于是三次里有一次的结论是错的（写成了「查不到」，实际扣了钱）。
 */
const BILLING_POLL_ATTEMPTS = 15;
const BILLING_POLL_INTERVAL_MS = 2000;
/** 轮询总预算，也是「失败之后、写失败记录之前」的额外等待上限：30 秒。 */
const BILLING_POLL_DEADLINE_MS = 30_000;
/** 几秒内就失败的请求不可能已经计费（DNS、拒绝连接、立刻 502）：只查一次，不干等。 */
const BILLING_MIN_ELAPSED_MS = 15_000;
/** 单次查询本身的上限。 */
const BILLING_LOOKUP_TIMEOUT_MS = 4000;

export interface TurnaroundBillingLookupPlan {
  attempts: number;
  intervalMs: number;
  deadlineMs: number;
}

const BILLING_POLL_PLAN: TurnaroundBillingLookupPlan = {
  attempts: BILLING_POLL_ATTEMPTS,
  intervalMs: BILLING_POLL_INTERVAL_MS,
  deadlineMs: BILLING_POLL_DEADLINE_MS,
};
const BILLING_QUICK_PLAN: TurnaroundBillingLookupPlan = {
  attempts: 1,
  intervalMs: 0,
  deadlineMs: BILLING_LOOKUP_TIMEOUT_MS,
};

/** 同一进程内已认领的中继请求 id：两次并发尝试不能把上一条的扣费算到这一条头上。 */
const claimedBillingRequestIds = new Set<string>();

/** 仅供测试使用：清空认领记录。 */
export function resetTurnaroundBillingClaims() {
  claimedBillingRequestIds.clear();
}

function toBillingRecord(row: unknown): TurnaroundBillingRecord | null {
  if (!row || typeof row !== 'object') return null;
  const source = row as Record<string, unknown>;
  const requestId = typeof source.request_id === 'string' ? source.request_id.trim() : '';
  const loggedAt = Number(source.created_at);
  if (!requestId || !Number.isFinite(loggedAt)) return null;
  const quota = Number(source.quota);
  const useTime = Number(source.use_time);
  return {
    requestId,
    model: typeof source.model_name === 'string' ? source.model_name : '',
    quota: Number.isFinite(quota) ? quota : 0,
    useTimeSeconds: Number.isFinite(useTime) ? useTime : 0,
    loggedAt: Math.trunc(loggedAt),
    summary: typeof source.content === 'string' ? source.content : '',
  };
}

/**
 * 读中继的令牌日志。New API 这个接口有两个实测坑（都试错才知道）：
 * 必须**同时**带 `?key=` 与 `Authorization: Bearer`，只给一个都是 401
 * `{"message":"Token not provided"}`；而且它忽略 p/page/type/id 等一切过滤参数，
 * 永远返回该令牌的整份日志。任何失败都返回空数组——对账是尽力而为，不能盖掉原始错误。
 */
export async function fetchTurnaroundBillingLog(
  engine: TurnaroundEngineRuntime,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<TurnaroundBillingRecord[]> {
  // 这套日志是 New API 的；只对走中继的 Seedream 引擎尝试，不去问别的上游。
  if (engine.driver !== 'seedream' || !engine.baseUrl || !engine.apiKey) return [];
  const call = options.fetchImpl ?? fetch;
  try {
    const response = await call(`${engine.baseUrl}/api/log/token?key=${encodeURIComponent(engine.apiKey)}`, {
      headers: { Authorization: `Bearer ${engine.apiKey}` },
      signal: AbortSignal.timeout(Math.max(1000, options.timeoutMs ?? BILLING_LOOKUP_TIMEOUT_MS)),
    });
    if (!response.ok) return [];
    const payload = (await response.json()) as { data?: unknown } | null;
    if (!Array.isArray(payload?.data)) return [];
    return payload.data.map(toBillingRecord).filter((row): row is TurnaroundBillingRecord => row !== null);
  } catch {
    return [];
  }
}

/**
 * 从日志里挑出「属于这一次请求」的那条。
 *
 * 型号按前缀匹配（中继会把尺寸映射成 `…-260628-2k` 之类的档位名），完成时刻不能早于
 * 本次发起（允许少量时钟偏差），已经认领过的不再算，最后按「中继开始调用上游的时刻」
 * 离本次发起时刻最近来认领。之所以不是「取最新一条」：两次尝试的日志同时存在时，
 * 最新的一条可能是下一次尝试的扣费，那会把对账结论说反。
 */
export function matchTurnaroundBillingRecord(
  rows: TurnaroundBillingRecord[],
  input: { model: string; startedAt: number; claimed?: ReadonlySet<string> },
): TurnaroundBillingRecord | null {
  const startedSeconds = Math.floor(input.startedAt / 1000);
  let best: TurnaroundBillingRecord | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let weak: TurnaroundBillingRecord | null = null;
  for (const row of rows) {
    if (row.loggedAt < startedSeconds - BILLING_CLOCK_SKEW_SECONDS) continue;
    if (input.model && !row.model.startsWith(input.model)) continue;
    if (input.claimed?.has(row.requestId)) continue;
    if (row.useTimeSeconds > 0) {
      const score = Math.abs(row.loggedAt - row.useTimeSeconds - startedSeconds);
      if (score <= BILLING_MATCH_TOLERANCE_SECONDS && score < bestScore) {
        best = row;
        bestScore = score;
      }
      continue;
    }
    const elapsed = row.loggedAt - startedSeconds;
    if (!weak && elapsed >= 0 && elapsed <= BILLING_WEAK_MATCH_WINDOW_SECONDS) weak = row;
  }
  return best ?? weak;
}

/**
 * 失败后的对账：轮询中继日志，看这一次请求到底有没有在上游成功并被计费。
 * 找不到就返回 `{ matched: false }`；整个过程的墙钟时间由 deadlineMs 封顶，不抛错。
 */
export async function reconcileTurnaroundBilling(
  engine: TurnaroundEngineRuntime,
  input: {
    model: string;
    startedAt: number;
    attempts?: number;
    intervalMs?: number;
    deadlineMs?: number;
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  },
): Promise<TurnaroundBillingVerdict> {
  const clock = input.now ?? Date.now;
  const attempts = Math.max(1, input.attempts ?? BILLING_POLL_ATTEMPTS);
  const intervalMs = Math.max(0, input.intervalMs ?? BILLING_POLL_INTERVAL_MS);
  const deadline = clock() + Math.max(0, input.deadlineMs ?? BILLING_POLL_DEADLINE_MS);
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const remaining = deadline - clock();
    const rows = await fetchTurnaroundBillingLog(engine, {
      fetchImpl: input.fetchImpl,
      timeoutMs: Math.max(1000, Math.min(BILLING_LOOKUP_TIMEOUT_MS, remaining)),
    });
    const record = matchTurnaroundBillingRecord(rows, { model: input.model, startedAt: input.startedAt, claimed: claimedBillingRequestIds });
    if (record) {
      claimedBillingRequestIds.add(record.requestId);
      return {
        matched: true,
        request_id: record.requestId,
        model: record.model,
        quota: record.quota,
        billed_units: Number((record.quota / NEW_API_QUOTA_PER_UNIT).toFixed(4)),
        use_time_seconds: record.useTimeSeconds,
        logged_at: record.loggedAt,
        summary: record.summary,
      };
    }
    if (attempt >= attempts || clock() >= deadline) break;
    await sleep(intervalMs);
  }
  return { matched: false };
}

/**
 * 值不值得去对数、要查几轮。
 *
 * - 网关放弃等待（524/502/504）或回程被切断（`XAI_NETWORK_ERROR`）时，上游很可能还在跑，
 *   计费记录会晚十几秒才出现，所以要盯满预算；
 * - 但几秒内就失败的（DNS、拒绝连接、立刻 502）不可能已经计费，只查一次，不为此干等 30 秒；
 * - 其他 5xx 查一次；4xx 是拒稿，不会产生计费记录，不去打搅中继。
 */
export function turnaroundBillingLookupPlan(error: AppError, elapsedMs: number): TurnaroundBillingLookupPlan | null {
  // 4xx（拒稿、鉴权、限流）不会产生计费记录，不去打搅中继。注意上游 4xx 也会被映射成
  // `status: 502`，所以这里必须按 code 判断，不能只看 status。
  if (error.code !== 'XAI_NETWORK_ERROR' && error.code !== 'XAI_UNAVAILABLE') return null;
  // 上游真实状态码从 `details.upstream_status` 读（`status` 已被统一映射成 502）。
  const upstreamStatus = Number((error.details as { upstream_status?: unknown } | undefined)?.upstream_status) || error.status;
  // 524/504 只可能发生在网关已经等了很久之后（Cloudflare 的 524 就是「源站没在时限内回话」），
  // 所以它们不需要时间门槛：上游一定还在跑，计费记录一定晚到。
  if (upstreamStatus === 524 || upstreamStatus === 504) return BILLING_POLL_PLAN;
  const couldStillBeRunning = error.code === 'XAI_NETWORK_ERROR' || upstreamStatus === 502;
  if (couldStillBeRunning && elapsedMs >= BILLING_MIN_ELAPSED_MS) return BILLING_POLL_PLAN;
  return BILLING_QUICK_PLAN;
}

/** 把对账结论写进面向用户的错误文案里；`watchedSeconds` 是这次实际盯了多久。 */
export function turnaroundBillingSentence(verdict: TurnaroundBillingVerdict | null, watchedSeconds = 0) {
  if (!verdict) return '';
  if (!verdict.matched) {
    // 查不到不等于没受理：日志可能更晚才写出来。措辞要留住这个不确定，并说明我们盯了多久——
    // #496 就是这样：第一版只查一次，写下「查不到」的 15 秒后中继才落库，结论是错的。
    return watchedSeconds >= 5
      ? `（中继日志：盯了 ${watchedSeconds} 秒也没等到这一次的计费记录，可能上游真的没出图，也可能日志更晚才写出来）`
      : '（中继日志：查不到这一次的计费记录，可能上游还没出图，也可能还没写进日志）';
  }
  const when = verdict.logged_at ? new Date(verdict.logged_at * 1000).toLocaleString('sv-SE') : '';
  return `（中继日志：这次已在上游出图并计费 ${verdict.billed_units}，request id ${verdict.request_id}，上游用时 ${verdict.use_time_seconds} 秒${when ? `，中继记于 ${when}` : ''}；图片没有送达本机，重跑会再扣一次）`;
}

/**
 * 长调用的传输层：Node 的全局 fetch 有一个实测的硬天花板——等响应头超过 300 秒就抛
 * `UND_ERR_HEADERS_TIMEOUT`（实测 306.9s），而且没有任何 per-request 参数能抬高它，
 * 只能换 dispatcher。所以「给这个 2 分钟的模型留足时间」必须自己搭一层：
 * 用 undici 自己的 Agent + fetch（同一个包，避免和 Node 内置副本版本错配）。
 * 拿不到 undici 就返回 null，调用方退回全局 fetch——只是上限仍是 300 秒。
 */
async function createLongRunningTransport(timeoutMs: number) {
  try {
    // 动态 import + 自己写最小类型：undici 自带的 .d.ts 与 @types/node 内置的
    // undici-types 是两份互不兼容的声明，直接引用它们的类型会编译不过。
    const undici = (await import('undici')) as unknown as {
      Agent: new (options: Record<string, unknown>) => { close: () => Promise<void> };
      fetch: (input: unknown, init?: Record<string, unknown>) => Promise<Response>;
    };
    const dispatcher = new undici.Agent({
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
      connectTimeout: 30_000,
    });
    const fetchImpl = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      undici.fetch(input, { ...(init as Record<string, unknown>), dispatcher })) as unknown as typeof fetch;
    return {
      fetchImpl,
      close: async () => {
        await dispatcher.close().catch(() => undefined);
      },
    };
  } catch {
    return null;
  }
}

/**
 * Seedream / Gemini 参考图生成；GPT 使用现有 multipart 编辑链路。
 *
 * `imageUrl` 省略时按文生图发送（不带 `image` 字段）：场景模型图刻意不给参考图，
 * 否则氛围图的配色与打光会把 greybox 拉回成品画面，量不了尺寸。
 */
export async function requestTurnaroundEngineImage(
  engine: TurnaroundEngineRuntime,
  input: { prompt: string; imageUrl?: string; size?: string; reconcile?: boolean },
): Promise<{ data: TurnaroundEngineImageItem[] }> {
  const gemini = engine.driver === 'gemini';
  const reference = gemini ? /^data:(image\/[\w.+-]+);base64,([\s\S]+)$/.exec(input.imageUrl || '') : null;
  if (gemini && !reference) {
    throw new AppError({ code: 'TURNAROUND_ENGINE_REFERENCE_INVALID', message: 'Gemini 三视图需要本地图片参考', status: 400 });
  }
  const transport = engine.timeoutMs > 0 ? await createLongRunningTransport(engine.timeoutMs) : null;
  const client = createGrokClient({
    baseUrl: engine.baseUrl,
    apiKey: engine.apiKey,
    family: 'generic',
    ...(transport ? { fetchImpl: transport.fetchImpl } : {}),
  });
  const attempts = normalizeTurnaroundAttempts(engine.attempts);
  try {
    let payload: unknown;
    for (let attempt = 1; ; attempt += 1) {
      const startedAt = Date.now();
      try {
        payload = await client.request(gemini ? `/v1beta/models/${engine.model}:generateContent` : '/v1/images/generations', {
          method: 'POST',
          body: JSON.stringify(gemini ? {
            contents: [{ role: 'user', parts: [
              { text: input.prompt },
              { inlineData: { mimeType: reference![1], data: reference![2] } },
            ] }],
            generationConfig: {
              responseModalities: ['TEXT', 'IMAGE'],
              imageConfig: { aspectRatio: '21:9', imageSize: '2K' },
            },
          } : {
            model: engine.model,
            prompt: input.prompt,
            size: input.size || engine.size,
            n: 1,
            ...(input.imageUrl ? { image: [input.imageUrl] } : {}),
            watermark: false,
          }),
          // 这个模型正常就要 100–140 秒，慢的时候更久；显式给足等待时间，
          // 免得请求被本机自己提前掐断（那样失败原因会显示为“请求超时或已取消”）。
          ...(engine.timeoutMs > 0 ? { signal: AbortSignal.timeout(engine.timeoutMs) } : {}),
        });
        break;
      } catch (error) {
        const status = error instanceof AppError ? error.status : 0;
        if (status >= 500 && attempt < attempts) continue;
        if (error instanceof AppError) {
          // 同步接口没有任务号可查，所以失败后直接去中继对数：这一次到底有没有被计费。
          const plan = gemini || input.reconcile === false ? null : turnaroundBillingLookupPlan(error, Date.now() - startedAt);
          const reconcileStartedAt = Date.now();
          const verdict = plan
            ? await reconcileTurnaroundBilling(engine, {
              model: engine.model,
              startedAt,
              attempts: plan.attempts,
              intervalMs: plan.intervalMs,
              deadlineMs: plan.deadlineMs,
            })
            : null;
          const watchedSeconds = plan ? Math.round((Date.now() - reconcileStartedAt) / 1000) : 0;
          throw new AppError({
            code: 'TURNAROUND_ENGINE_UPSTREAM_FAILED',
            message: `${engine.label}：${error.message}${turnaroundBillingSentence(verdict, watchedSeconds)}`,
            status: error.status,
            retryable: error.retryable,
            ...(verdict ? { details: { turnaround_billing: verdict } } : {}),
          });
        }
        throw error;
      }
    }
    const geminiParts = (payload as { candidates?: Array<{ content?: { parts?: Array<{ thought?: boolean; inlineData?: { data?: string; mimeType?: string } }> } }> } | null)?.candidates?.[0]?.content?.parts;
    const items = gemini
      ? geminiParts?.filter(part => !part.thought && part.inlineData?.mimeType?.startsWith('image/') && part.inlineData.data)
        .slice(0, 1).map(part => ({ b64_json: part.inlineData!.data, mime_type: part.inlineData!.mimeType }))
      : (payload as { data?: unknown } | null)?.data;
    if (!Array.isArray(items) || items.length === 0) {
      throw new AppError({
        code: 'TURNAROUND_ENGINE_EMPTY_RESPONSE',
        message: `${engine.label} 没有返回图片，请稍后重试`,
        status: 502,
        retryable: true,
      });
    }
    return { data: items as TurnaroundEngineImageItem[] };
  } finally {
    await transport?.close();
  }
}
