import fs from 'node:fs/promises';

/**
 * Windows 上「用一个新文件覆盖旧文件」会失败得很随机。
 *
 * `fs.rename` 走的是 `MoveFileEx(MOVEFILE_REPLACE_EXISTING)`：只要目标或源还被任何进程
 * 打开着（杀毒软件刚写完的文件要扫一遍、索引器在做全文索引、播放器还开着、同一个文件
 * 被并发写了第二次），系统就返回 `ERROR_ACCESS_DENIED`，Node 抛 `EPERM`。这类锁通常
 * 几百毫秒内就消失，而一次成片后处理是几分钟的 ffmpeg 换来的，不该因为一次瞬时占用
 * 就被丢掉——`media/` 下实测已经躺着 6 个没发布出去的 `.post.mp4`。
 */
const TRANSIENT_REPLACE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);

export const REPLACE_ATTEMPTS = 6;
export const REPLACE_BASE_DELAY_MS = 60;

/** 只有「被占用」这类错误值得重试；文件不存在、路径非法重试多少次都一样。 */
export function isTransientReplaceError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && TRANSIENT_REPLACE_CODES.has(code);
}

/**
 * 覆盖式改名的重试版。返回用掉的次数，便于日志说明是第几次才成功。
 * `rename` 可注入，测试用假的实现模拟前几次 EPERM。
 */
export async function replaceFileWithRetry(
  sourcePath: string,
  targetPath: string,
  options: {
    attempts?: number;
    baseDelayMs?: number;
    rename?: (from: string, to: string) => Promise<void>;
  } = {},
): Promise<{ attempts: number }> {
  const attempts = Math.max(1, options.attempts ?? REPLACE_ATTEMPTS);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? REPLACE_BASE_DELAY_MS);
  const rename = options.rename ?? ((from: string, to: string) => fs.rename(from, to));
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await rename(sourcePath, targetPath);
      return { attempts: attempt };
    } catch (error) {
      lastError = error;
      if (!isTransientReplaceError(error) || attempt === attempts) break;
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** (attempt - 1)));
    }
  }
  throw lastError;
}

/**
 * 覆盖被永久占住时的退路：把处理好的文件按新名字发布，别丢掉这次后处理。
 * 名字沿用媒体文件的既有形状（`video-<task>-<序号>-<时间戳>.mp4`），只是换个时间戳。
 */
export function processedVariantPath(relativePath: string, stamp: number | string = Date.now()): string {
  const match = /^(.*?)(\.[^.\\/]+)?$/.exec(relativePath);
  const stem = match?.[1] ?? relativePath;
  const ext = match?.[2] ?? '';
  return `${stem}.pp-${stamp}${ext}`;
}
