/**
 * Gallery posters for video assets.
 *
 * Rendering a <video> per card — even paused, even first-frame-only — still costs a
 * media element, a decoder and a range request each; a full gallery kept enough of
 * them alive to OOM the tab. A single JPEG frame carries the same information at a
 * fraction of the cost, and the browser can lazy-load it like any other image.
 *
 * Posters are derived artifacts: they live in a media subdirectory so storage stats
 * and orphan cleanup (which only walk top-level files) neither count nor delete them,
 * and they are regenerated on demand if removed.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';

const execFileAsync = promisify(execFile);

const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const posterTimeoutMs = () => Math.max(10_000, Number(process.env.POSTER_FFMPEG_TIMEOUT_MS || 60_000));

/** Directory under the media root holding generated posters. */
export const POSTER_SUBDIR = 'previews';
/** Longest edge of a poster, in pixels; gallery cards render far smaller. */
const POSTER_MAX_EDGE = 640;
/** Seconds into the video to sample. Avoids the fade-in many generations open with. */
const POSTER_SEEK_SECONDS = 0.5;
/** Concurrent ffmpeg processes; a gallery first-load asks for many posters at once. */
const POSTER_CONCURRENCY = 2;

const posterFileName = (assetId: number | string) => `asset-${assetId}.jpg`;

export function resolvePosterPath(mediaRoot: string, assetId: number | string) {
  return path.join(mediaRoot, POSTER_SUBDIR, posterFileName(assetId));
}

async function runFfmpeg(args: string[]) {
  try {
    await execFileAsync(ffmpegBinary(), args, {
      maxBuffer: 4 * 1024 * 1024,
      timeout: posterTimeoutMs(),
      windowsHide: true,
    });
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === 'ENOENT') {
      throw new AppError({
        code: 'POSTER_FFMPEG_MISSING',
        message: `未找到 ${ffmpegBinary()}，请安装 ffmpeg 或通过 FFMPEG_PATH 指定路径`,
        status: 500,
      });
    }
    throw new AppError({
      code: 'POSTER_FFMPEG_FAILED',
      message: `视频预览图生成失败：${String(failure.stderr || failure.message || '未知错误')
        .trim()
        .split('\n')
        .filter(Boolean)
        .slice(-2)
        .join(' | ')
        .slice(0, 200)}`,
      status: 500,
    });
  }
}

/**
 * Extract one frame to `target`. Seeking is attempted first for speed; when the source
 * is shorter than the seek offset (or reports no duration) ffmpeg can emit nothing, so
 * that case retries from the very start.
 */
async function extractFrame(source: string, target: string) {
  const filter = `scale=${POSTER_MAX_EDGE}:${POSTER_MAX_EDGE}:force_original_aspect_ratio=decrease:force_divisible_by=2`;
  const encode = (target2: string) => ['-frames:v', '1', '-vf', filter, '-q:v', '4', '-f', 'image2', '-y', target2];

  for (const seek of [POSTER_SEEK_SECONDS, 0]) {
    const args = ['-nostdin', '-loglevel', 'error'];
    if (seek > 0) args.push('-ss', String(seek));
    args.push('-i', source, ...encode(target));
    try {
      await runFfmpeg(args);
    } catch (error) {
      // A missing ffmpeg binary is not something a different seek offset can fix.
      if (error instanceof AppError && error.code === 'POSTER_FFMPEG_MISSING') throw error;
      if (seek === 0) throw error;
      continue;
    }
    const stat = await fs.stat(target).catch(() => null);
    if (stat && stat.size > 0) return;
  }
  throw new AppError({ code: 'POSTER_EMPTY', message: '视频预览图生成失败：未解码出任何帧', status: 500 });
}

/** Bounds how many ffmpeg processes a burst of gallery poster requests can spawn. */
let activeExtractions = 0;
const extractionQueue: Array<() => void> = [];

async function acquireSlot() {
  if (activeExtractions < POSTER_CONCURRENCY) {
    activeExtractions += 1;
    return;
  }
  await new Promise<void>((resolve) => extractionQueue.push(resolve));
  activeExtractions += 1;
}

function releaseSlot() {
  activeExtractions = Math.max(0, activeExtractions - 1);
  extractionQueue.shift()?.();
}

/** In-flight generations, so concurrent requests for one asset share a single ffmpeg run. */
const inFlight = new Map<string, Promise<string>>();

export interface PosterRequest {
  mediaRoot: string;
  assetId: number | string;
  /** Absolute path of the downloaded source video. */
  sourcePath: string;
}

/** Absolute path of the poster, generating it when absent. Throws AppError on failure. */
export async function ensureVideoPoster({ mediaRoot, assetId, sourcePath }: PosterRequest): Promise<string> {
  const target = resolvePosterPath(mediaRoot, assetId);
  const existing = await fs.stat(target).catch(() => null);
  if (existing && existing.size > 0) return target;

  const key = String(assetId);
  const pending = inFlight.get(key);
  if (pending) return pending;

  const job = (async () => {
    await fs.mkdir(path.dirname(target), { recursive: true });
    // Write beside the target and rename, so a request never serves a half-written JPEG.
    const scratch = `${target}.${process.pid}.tmp.jpg`;
    await acquireSlot();
    try {
      await extractFrame(sourcePath, scratch);
      await fs.rename(scratch, target);
    } catch (error) {
      await fs.rm(scratch, { force: true }).catch(() => undefined);
      throw error;
    } finally {
      releaseSlot();
    }
    return target;
  })();

  inFlight.set(key, job);
  try {
    return await job;
  } finally {
    inFlight.delete(key);
  }
}
