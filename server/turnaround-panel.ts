import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const exec = promisify(execFile);

/**
 * 只做「量」不做「改」：把画面缩成 64×H 的灰度行数据，找上下两段之间那条
 * 几乎没有变化的灰色窄缝。版式本身由提示词和参考图约束，不在这里放大缩小。
 */

const RUN_ROW_SPREAD = 6;
const SEAM_GAP_RATIO = 0.004;

/** 每行灰度标准差。行越平，说明这一行只是背景。 */
export async function rowSpread(file: string, height: number, options: { ffmpeg: string; workdir: string }): Promise<Float64Array> {
  const raw = path.join(options.workdir, `rows-${path.basename(file, path.extname(file))}-${height}.gray`);
  await exec(options.ffmpeg, [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-i', file, '-vf', `scale=64:${height}`, '-frames:v', '1',
    '-pix_fmt', 'gray', '-f', 'rawvideo', '-y', raw,
  ], { windowsHide: true, timeout: 120_000 });
  const buffer = await fs.readFile(raw);
  await fs.rm(raw, { force: true });
  const columns = 64;
  const spread = new Float64Array(height);
  for (let y = 0; y < height; y += 1) {
    const start = y * columns;
    let sum = 0;
    let sumSquares = 0;
    for (let x = 0; x < columns; x += 1) {
      const value = buffer[start + x];
      sum += value;
      sumSquares += value * value;
    }
    spread[y] = Math.sqrt(Math.max(0, sumSquares / columns - (sum / columns) ** 2));
  }
  return spread;
}

/**
 * 找上下两段之间那条几乎没有变化的灰色窄缝。
 * 只在画面 35%–70% 之间找，避免误取头顶留白或脚下地面；找不到返回 null。
 */
export function findSeam(spread: Float64Array): number | null {
  const height = spread.length;
  const from = Math.floor(height * 0.35);
  const to = Math.ceil(height * 0.70);
  const busy = (a: number, b: number) => {
    for (let y = Math.max(0, a); y < Math.min(height, b); y += 1) if (spread[y] >= RUN_ROW_SPREAD * 2) return true;
    return false;
  };
  let best: { center: number; mean: number; start: number; end: number } | null = null;
  let start = -1;
  for (let y = from; y <= to; y += 1) {
    const quiet = y < to && spread[y] < RUN_ROW_SPREAD;
    if (quiet && start < 0) start = y;
    if (!quiet && start >= 0) {
      const end = y - 1;
      // 窄缝两侧都得有内容，否则整帧纯背景也会被当成拼版。
      if (end - start >= 5 && busy(from, start) && busy(end + 1, to)) {
        let sum = 0;
        for (let row = start; row <= end; row += 1) sum += spread[row];
        const mean = sum / (end - start + 1);
        if (!best || mean < best.mean) best = { center: Math.round((start + end) / 2), mean, start, end };
      }
      start = -1;
    }
  }
  return best ? best.center : null;
}

/** 下段（头到肩）在整帧里的起点：分界往后挪一点，避开灰缝。找不到就退回底部 45%。 */
export function headBandTop(height: number, seam: number | null): number {
  if (seam === null) return Math.max(0, height - Math.round(height * 0.45));
  return Math.min(height - 2, seam + Math.max(2, Math.round(height * SEAM_GAP_RATIO)));
}
