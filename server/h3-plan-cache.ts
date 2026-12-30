import { generationRequestFingerprint } from './idempotency.js';

export type H3PlanScope = 'subject_manifest' | 'shot_plan';

/**
 * Bump only together with the prompt templates / parsers for a scope. The
 * per-call input fingerprint (including the Chat route/model and every
 * reference/character/directing/language field) already makes a changed input a
 * different key; this version only guards against silently reusing a plan
 * produced by different instructions for identical inputs.
 */
export const H3_PLAN_CACHE_VERSION = 1;

export interface H3PlanCacheOptions {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
  enabled?: boolean;
}

export interface H3PlanCacheStats {
  enabled: boolean;
  hits: number;
  misses: number;
  stores: number;
  expired: number;
  evictions: number;
  entries: number;
}

interface CacheEntry {
  value: unknown;
  storedAt: number;
}

/** Stable SHA-256 key over the full cache descriptor (objects are key-sorted). */
export function h3PlanCacheKey(scope: H3PlanScope, descriptor: unknown): string {
  return generationRequestFingerprint({ scope, version: H3_PLAN_CACHE_VERSION, descriptor });
}

/**
 * A small per-process LRU with a TTL. Cached values are cloned on read and
 * write so callers cannot mutate an entry after it has been stored.
 */
export function createH3PlanCache(options: H3PlanCacheOptions = {}) {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 128));
  const ttlMs = Math.max(1, Math.floor(options.ttlMs ?? 30 * 60_000));
  const enabled = options.enabled ?? true;
  const now = options.now ?? Date.now;
  const entries = new Map<string, CacheEntry>();
  let hits = 0;
  let misses = 0;
  let stores = 0;
  let expired = 0;
  let evictions = 0;

  const cacheKey = (scope: H3PlanScope, key: string) => `${scope}\u0000${key}`;

  return {
    get<T>(scope: H3PlanScope, key: string): T | undefined {
      if (!enabled) return undefined;
      const fullKey = cacheKey(scope, key);
      const entry = entries.get(fullKey);
      if (!entry) {
        misses += 1;
        return undefined;
      }
      if (now() - entry.storedAt > ttlMs) {
        entries.delete(fullKey);
        expired += 1;
        misses += 1;
        return undefined;
      }
      // Refresh insertion order so the oldest entry is the least recently used.
      entries.delete(fullKey);
      entries.set(fullKey, entry);
      hits += 1;
      return structuredClone(entry.value) as T;
    },

    set<T>(scope: H3PlanScope, key: string, value: T): void {
      if (!enabled) return;
      const fullKey = cacheKey(scope, key);
      entries.delete(fullKey);
      entries.set(fullKey, { value: structuredClone(value), storedAt: now() });
      stores += 1;
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
        evictions += 1;
      }
    },

    stats(): H3PlanCacheStats {
      return { enabled, hits, misses, stores, expired, evictions, entries: entries.size };
    },

    clear(): void {
      entries.clear();
    },
  };
}

export type H3PlanCache = ReturnType<typeof createH3PlanCache>;

function positiveIntegerEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function defaultCacheOptions(): H3PlanCacheOptions {
  return {
    enabled: process.env.H3_PLAN_REUSE !== '0' && process.env.H3_PLAN_REUSE !== 'false',
    maxEntries: positiveIntegerEnv('H3_PLAN_CACHE_MAX_ENTRIES', 128),
    ttlMs: positiveIntegerEnv('H3_PLAN_CACHE_TTL_MS', 30 * 60_000),
  };
}

const defaultCache = createH3PlanCache(defaultCacheOptions());

/** Read a cached material manifest or shot plan; undefined means a miss. */
export function getCachedH3Plan<T>(scope: H3PlanScope, key: string): T | undefined {
  return defaultCache.get<T>(scope, key);
}

/** Store only a successful plan result (never a null/failed computation). */
export function storeH3Plan<T>(scope: H3PlanScope, key: string, value: T): void {
  defaultCache.set(scope, key, value);
}

export function h3PlanCacheStats(): H3PlanCacheStats {
  return defaultCache.stats();
}

export function clearH3PlanCache(): void {
  defaultCache.clear();
}
