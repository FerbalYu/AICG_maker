export interface VideoBackgroundSyncTask {
  generationId: number;
  assetId: number;
  requestId: string;
}

export interface VideoBackgroundSyncOptions {
  /** Pending video assets that are NOT owned by another worker (long video, MV, character turnaround). */
  listPending: () => Promise<VideoBackgroundSyncTask[]>;
  /** One bounded poll pass; must share the in-process per-task lock with every other caller. */
  sync: (task: VideoBackgroundSyncTask) => Promise<void>;
  intervalMs?: number;
  concurrency?: number;
  /** Upper bound for exponential backoff after repeated sync failures. */
  maxBackoffMs?: number;
  now?: () => number;
  log?: (message: string, error?: unknown) => void;
}

export function videoBackgroundSyncTaskKey(task: VideoBackgroundSyncTask): string {
  return `${task.generationId}:${task.requestId}`;
}

/**
 * Browser-independent polling for ordinary video generations.
 *
 * `syncVideoJob(waitUntilDone:true)` only keeps ~90×3s alive after submission;
 * after that, a processing job used to advance only while a browser kept
 * refreshing it. This scheduler runs in the single local server process and
 * polls pending video assets once per interval. It intentionally does NOT
 * submit, retry, or revive failed jobs, and it iterates assets (not just
 * generations) so a generation with multiple concurrent video takes gets every
 * pending take polled — `syncVideoJob` without an asset id only follows the
 * newest one.
 */
export function createVideoBackgroundSync(options: VideoBackgroundSyncOptions) {
  const intervalMs = Math.max(20, options.intervalMs ?? 15_000);
  const concurrency = Math.max(1, Math.min(8, options.concurrency ?? 2));
  const maxBackoffMs = Math.max(intervalMs, options.maxBackoffMs ?? 5 * 60_000);
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? ((message: string, error?: unknown) => console.error(message, error));
  const failures = new Map<string, { count: number; retryAt: number }>();
  let running = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function runTick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const listed = await options.listPending();
      const tasks = new Map<string, VideoBackgroundSyncTask>();
      for (const task of listed) {
        if (!task.requestId) continue;
        tasks.set(videoBackgroundSyncTaskKey(task), task);
      }
      for (const key of [...failures.keys()]) {
        if (!tasks.has(key)) failures.delete(key);
      }
      const eligible = [...tasks.entries()].filter(
        ([key]) => (failures.get(key)?.retryAt ?? 0) <= now(),
      );
      let next = 0;
      const workers = Array.from({ length: Math.min(concurrency, eligible.length) }, async () => {
        while (next < eligible.length) {
          const [key, task] = eligible[next++];
          try {
            await options.sync(task);
            failures.delete(key);
          } catch (error) {
            const count = (failures.get(key)?.count ?? 0) + 1;
            const delay = Math.min(intervalMs * 2 ** Math.min(count - 1, 6), maxBackoffMs);
            failures.set(key, { count, retryAt: now() + delay });
            log(`[video-background-sync] poll failed for generation #${task.generationId}; retry in ${delay}ms`, error);
          }
        }
      });
      await Promise.all(workers);
    } catch (error) {
      log('[video-background-sync] tick failed', error);
    } finally {
      running = false;
    }
  }

  return {
    runTick,
    start() {
      if (timer) return;
      timer = setInterval(() => void runTick(), intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    /** Read-only diagnostics for tests / health. */
    pendingFailures: () => [...failures.entries()].map(([key, value]) => ({ key, ...value })),
  };
}
