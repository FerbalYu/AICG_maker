import { readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { AppError } from './errors.js';

/**
 * Grok Build 订阅通道。
 *
 * `cli-chat-proxy.grok.com` 不认普通 API Key：它要的是 `grok login` 写进
 * `~/.grok/auth.json` 的 OIDC 会话 token，外加一组 CLI 标识头。DSH 的
 * `dsh-llm-grok-subscription` 插件已经按同一套契约接入，这里复用同一个会话
 * 文件与刷新授权，GrokMaker 不另存一份 Key。
 */
const PROXY_HOST = 'cli-chat-proxy.grok.com';
const TOKEN_AUTH_SCHEME = 'xai-grok-cli';
const CLIENT_IDENTIFIER = 'grok-shell';
const MODEL_OVERRIDE = 'grok-build';
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const FALLBACK_CLIENT_VERSION = '1.0.98';

type AuthEntry = {
  key?: string;
  refresh_token?: string;
  expires_at?: string;
  auth_mode?: string;
  oidc_issuer?: string;
  oidc_client_id?: string;
};

export interface GrokSubscriptionOptions {
  authFile?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export function isGrokSubscriptionBaseUrl(baseUrl?: string | null): boolean {
  if (!baseUrl) return false;
  try {
    return new URL(baseUrl).hostname.toLowerCase() === PROXY_HOST;
  } catch {
    return false;
  }
}

function defaultAuthFile() {
  return join(process.env.GROK_HOME || join(homedir(), '.grok'), 'auth.json');
}

function selectAuthEntry(auth: unknown): AuthEntry | undefined {
  if (!auth || typeof auth !== 'object') return undefined;
  const entries = Object.entries(auth as Record<string, unknown>).filter(
    (entry): entry is [string, AuthEntry] => Boolean(entry[1]) && typeof entry[1] === 'object',
  );
  return (
    entries.find(([, value]) => value.auth_mode === 'oidc')?.[1] ??
    entries.find(([key]) => key.startsWith('https://auth.x.ai::'))?.[1] ??
    entries.find(([key]) => key === 'https://accounts.x.ai/sign-in')?.[1] ??
    (entries.length === 1 ? entries[0][1] : undefined)
  );
}

function authError(code: string, message: string) {
  return new AppError({ code, message, status: 503 });
}

async function readAuthFile(file: string): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    throw authError('GROK_AUTH_MISSING', `未找到 Grok 订阅登录，请先运行 grok login（${file}）`);
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw authError('GROK_AUTH_INVALID', `Grok 订阅登录文件无法解析，请重新运行 grok login（${file}）`);
  }
}

async function refreshToken(
  file: string,
  auth: Record<string, unknown>,
  entry: AuthEntry,
  options: GrokSubscriptionOptions,
  now: number,
): Promise<string> {
  const issuer = entry.oidc_issuer || 'https://auth.x.ai';
  let data: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; error?: unknown; error_description?: unknown } | undefined;
  try {
    const response = await (options.fetchImpl ?? fetch)(`${issuer}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: entry.refresh_token || '',
        client_id: entry.oidc_client_id || '',
      }).toString(),
    });
    data = (await response.json().catch(() => undefined)) as typeof data;
    if (!response.ok || typeof data?.access_token !== 'string' || !data.access_token) {
      const detail =
        (typeof data?.error_description === 'string' && data.error_description) ||
        (typeof data?.error === 'string' && data.error) ||
        `HTTP ${response.status}`;
      throw new Error(detail.slice(0, 200));
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw authError('GROK_AUTH_EXPIRED', `Grok 订阅登录续期失败（${detail}），请重新运行 grok login`);
  }
  entry.key = data.access_token;
  if (typeof data.refresh_token === 'string' && data.refresh_token) {
    entry.refresh_token = data.refresh_token;
  }
  const expiresIn = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 3600;
  entry.expires_at = new Date(now + expiresIn * 1000).toISOString();
  const temp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(auth, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, file);
  } catch {
    // 当前请求仍能用新 token；写回失败时保留原文件，下次请求会重新尝试续期。
  }
  return entry.key;
}

async function resolveToken(options: GrokSubscriptionOptions): Promise<string> {
  const file = options.authFile || defaultAuthFile();
  const now = (options.now ?? Date.now)();
  const auth = await readAuthFile(file);
  const entry = selectAuthEntry(auth);
  if (!entry) {
    throw authError('GROK_AUTH_MISSING', `Grok 订阅登录文件里没有可用会话，请重新运行 grok login（${file}）`);
  }
  const expiresAt = entry.expires_at ? Date.parse(entry.expires_at) : Number.NaN;
  const expiresSoon = !(expiresAt > now + REFRESH_MARGIN_MS);
  if (
    expiresSoon &&
    typeof entry.refresh_token === 'string' &&
    entry.refresh_token &&
    typeof entry.oidc_client_id === 'string' &&
    entry.oidc_client_id
  ) {
    return refreshToken(file, auth, entry, options, now);
  }
  if (typeof entry.key !== 'string' || !entry.key) {
    throw authError('GROK_AUTH_MISSING', `Grok 订阅会话没有可用 token，请重新运行 grok login（${file}）`);
  }
  return entry.key;
}

let authQueue: Promise<unknown> = Promise.resolve();

/** 串行化读-判断-续期-写回，避免并发请求同时消费同一个一次性 refresh_token。 */
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const next = authQueue.then(work, work);
  authQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

const versionCache = new Map<string, string>();

async function clientVersion(authFile?: string): Promise<string> {
  const dir = authFile ? dirname(authFile) : process.env.GROK_HOME || join(homedir(), '.grok');
  const cached = versionCache.get(dir);
  if (cached) return cached;
  try {
    const parsed = JSON.parse(await readFile(join(dir, 'version.json'), 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && /^\d+\.\d+\.\d+/.test(parsed.version)) {
      versionCache.set(dir, parsed.version);
      return parsed.version;
    }
  } catch {
    // 与 DSH 插件一致：读不到版本文件时退回已知可用的版本号。
  }
  return FALLBACK_CLIENT_VERSION;
}

/** 请求 `cli-chat-proxy.grok.com` 所需的鉴权与 CLI 标识头。 */
export async function grokSubscriptionHeaders(
  options: GrokSubscriptionOptions = {},
): Promise<Record<string, string>> {
  const token = await serialized(() => resolveToken(options));
  return {
    authorization: `Bearer ${token}`,
    'x-xai-token-auth': TOKEN_AUTH_SCHEME,
    'x-grok-client-version': await clientVersion(options.authFile),
    'x-grok-client-identifier': CLIENT_IDENTIFIER,
    'x-grok-model-override': MODEL_OVERRIDE,
  };
}
