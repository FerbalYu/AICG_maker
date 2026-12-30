import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-optimization-call observability. H3 style optimization fans out into
 * several Chat calls (subject manifest, shot plan, writer, guards/repairs) and
 * used to be a black box: this collects wall-clock time per stage and per chat
 * call without changing what is sent upstream.
 */
export interface OptimizeStageMetric {
  name: string;
  duration_ms: number;
}

export interface OptimizeChatCallMetric {
  label: string;
  duration_ms: number;
  ok: boolean;
}

export interface OptimizePlanCacheLookup {
  name: string;
  hit: boolean;
}

export interface OptimizeMetrics {
  duration_ms: number;
  stages: OptimizeStageMetric[];
  chat_calls: OptimizeChatCallMetric[];
  /** H3 material manifest / shot plan reuse lookups made by this optimization. */
  plan_cache: OptimizePlanCacheLookup[];
}

interface OptimizeMetricsStore {
  startedAt: number;
  stages: OptimizeStageMetric[];
  chatCalls: OptimizeChatCallMetric[];
  planCache: OptimizePlanCacheLookup[];
}

const storage = new AsyncLocalStorage<OptimizeMetricsStore>();

function currentStore(): OptimizeMetricsStore | undefined {
  return storage.getStore();
}

/** Run a prompt optimization and return its result together with metrics. */
export async function withOptimizeMetrics<T>(
  run: () => Promise<T>,
): Promise<{ result: T; metrics: OptimizeMetrics }> {
  const store: OptimizeMetricsStore = { startedAt: Date.now(), stages: [], chatCalls: [], planCache: [] };
  const result = await storage.run(store, run);
  return {
    result,
    metrics: {
      duration_ms: Date.now() - store.startedAt,
      stages: store.stages,
      chat_calls: store.chatCalls,
      plan_cache: store.planCache,
    },
  };
}

/** Time one optimization stage; a no-op when no metrics context is active. */
export async function withOptimizeStage<T>(name: string, run: () => Promise<T>): Promise<T> {
  const store = currentStore();
  const startedAt = Date.now();
  try {
    return await run();
  } finally {
    store?.stages.push({ name, duration_ms: Date.now() - startedAt });
  }
}

/** Record one upstream Chat call made while optimizing (including retries). */
export function recordOptimizeChatCall(label: string, durationMs: number, ok: boolean): void {
  currentStore()?.chatCalls.push({
    label,
    duration_ms: Math.max(0, Math.round(durationMs)),
    ok,
  });
}

/** Record whether an H3 material-manifest or shot-plan computation was reused. */
export function recordOptimizePlanCache(name: 'subject_manifest' | 'shot_plan', hit: boolean): void {
  currentStore()?.planCache.push({ name, hit });
}
