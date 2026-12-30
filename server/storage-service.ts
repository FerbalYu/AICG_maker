import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';
import { classifyCleanableOrphans, isCleanableOrphanName, scanMediaTree } from './storage-scan.js';

export interface StorageStats {
  mediaBytes: number;
  mediaFiles: number;
  databaseBytes: number;
  orphanFiles: string[];
  orphanCount: number;
}

export interface StorageCleanupResult {
  dryRun: boolean;
  orphanFiles?: string[];
  orphanCount?: number;
  deletedCount?: number;
  deleted?: string[];
}

export interface StorageServiceDeps {
  mediaDir: string;
  dbPath: string;
  /** Same `allAsync` used by the rest of the server (SQLite). */
  all: <T>(sql: string, params?: unknown[]) => Promise<T[]>;
  now?: () => number;
  cacheTtlMs?: number;
}

/**
 * Media storage accounting and conservative orphan cleanup. Moved verbatim out
 * of server/index.ts so stats/cleanup rules can be tested without an HTTP app.
 * The candidate set deliberately stays limited to generated root-level result
 * files (see storage-scan.ts); nested/character/MV/long-video assets are only
 * counted, never deleted.
 */
export function createStorageService(deps: StorageServiceDeps) {
  const mediaDir = path.resolve(deps.mediaDir);
  const now = deps.now ?? Date.now;
  const cacheTtlMs = deps.cacheTtlMs ?? 30_000;
  let cache: { checkedAt: number; payload: StorageStats } | null = null;

  function safeMediaPath(relativePath: string): string {
    const absolute = path.resolve(mediaDir, relativePath);
    const root = `${path.resolve(mediaDir)}${path.sep}`;
    if (!absolute.startsWith(root)) {
      throw new AppError({
        code: 'INVALID_MEDIA_PATH',
        message: '媒体文件路径无效',
        status: 400,
      });
    }
    return absolute;
  }

  async function calculateStorageStats(): Promise<StorageStats> {
    await fs.mkdir(mediaDir, { recursive: true });
    const scan = await scanMediaTree(mediaDir);
    const dbStat = await fs.stat(deps.dbPath).catch(() => null);
    const referenced = await deps.all<{ local_path: string | null }>(
      `SELECT local_path FROM media_assets WHERE local_path IS NOT NULL AND local_path != ''`,
    );
    const orphanFiles = classifyCleanableOrphans(
      scan,
      referenced.map((row) => row.local_path as string),
    );
    return {
      mediaBytes: scan.bytes,
      mediaFiles: scan.fileCount,
      databaseBytes: dbStat?.size || 0,
      orphanFiles,
      orphanCount: orphanFiles.length,
    };
  }

  async function getStorageStats(force = false): Promise<StorageStats> {
    if (!force && cache && now() - cache.checkedAt < cacheTtlMs) {
      return cache.payload;
    }
    const payload = await calculateStorageStats();
    cache = { checkedAt: now(), payload };
    return payload;
  }

  function invalidateStorageCache(): void {
    cache = null;
  }

  async function cleanupOrphans(confirm: boolean): Promise<StorageCleanupResult> {
    const stats = await getStorageStats(true);
    if (!confirm) {
      return { dryRun: true, orphanFiles: stats.orphanFiles, orphanCount: stats.orphanCount };
    }
    const deleted: string[] = [];
    for (const filename of stats.orphanFiles) {
      if (!isCleanableOrphanName(filename)) continue;
      try {
        await fs.unlink(safeMediaPath(filename));
        deleted.push(filename);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    invalidateStorageCache();
    return { dryRun: false, deletedCount: deleted.length, deleted };
  }

  return {
    mediaDir,
    calculateStorageStats,
    getStorageStats,
    invalidateStorageCache,
    cleanupOrphans,
    safeMediaPath,
  };
}

export type StorageService = ReturnType<typeof createStorageService>;
