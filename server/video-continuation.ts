/**
 * 本地提取“接上一个视频”的锚图：精确末帧（含保留区间末帧）或末秒 12 帧接触表（4×3、时间码）。
 * 只用 ffmpeg / ffprobe 本地处理，不调用任何上游模型接口。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppError } from './errors.js';
import { parseVideoContinuationMode, type VideoContinuationMode } from '../shared/video-continuation.js';

const execFileAsync = promisify(execFile);
const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const ffprobeBinary = () => process.env.FFPROBE_PATH?.trim() || 'ffprobe';
const TIMEOUT_MS = Math.max(30_000, Number(process.env.CONTACT_SHEET_TIMEOUT_MS || 120_000));

export interface ContinuationAnchorResult {
  mode: Exclude<VideoContinuationMode, 'none'>;
  outputFile: string;
  width: number;
  height: number;
  labels: string[];
  stamped: boolean;
}

export interface PreparedContinuationAnchor extends ContinuationAnchorResult {
  /** 相对 mediaDir 的 posix 路径，可直接拼 /media/ 或用 publicMediaUrl。 */
  relativePath: string;
}

async function runFfmpeg(args: string[]) {
  try {
    await execFileAsync(ffmpegBinary(), ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
      timeout: TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    const cause = error as NodeJS.ErrnoException & { stderr?: string };
    if (cause.code === 'ENOENT') {
      throw new AppError({ code: 'CONTINUATION_FFMPEG_MISSING', message: `未找到 ${ffmpegBinary()}，请安装 ffmpeg 或配置 FFMPEG_PATH`, status: 500 });
    }
    const detail = String(cause.stderr || cause.message || '').trim().split('\n').filter(Boolean).slice(-2).join(' / ');
    throw new AppError({ code: 'CONTINUATION_EXTRACT_FAILED', message: `提取续写锚图失败：${detail || 'ffmpeg 执行失败'}`, status: 500 });
  }
}

async function probeSource(file: string): Promise<{ duration: number; width: number; height: number; fps: number }> {
  try {
    const { stdout } = await execFileAsync(ffprobeBinary(), [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,r_frame_rate,duration:format=duration', '-of', 'json', file,
    ], { timeout: 30_000, windowsHide: true });
    const parsed = JSON.parse(String(stdout)) as { streams?: Array<{ width?: number; height?: number; r_frame_rate?: string; duration?: string }>; format?: { duration?: string } };
    const stream = parsed.streams?.[0] || {};
    const duration = Number(stream.duration) || Number(parsed.format?.duration) || 0;
    const [num, den] = String(stream.r_frame_rate || '24/1').split('/').map(Number);
    const fps = den && num ? num / den : 24;
    if (!(duration > 0) || !stream.width || !stream.height) throw new Error('empty video stream');
    return { duration, width: Number(stream.width), height: Number(stream.height), fps };
  } catch (error) {
    throw new AppError({ code: 'CONTINUATION_SOURCE_UNREADABLE', message: `读不出源视频画面：${path.basename(file)}（${(error as Error).message.slice(0, 80)}）`, status: 400 });
  }
}

function even(value: number) {
  return Math.max(2, Math.round(value / 2) * 2);
}

function timestampFont(): string | null {
  const candidates = [
    process.env.DRAWTEXT_FONT_FILE?.trim(),
    'C:/Windows/Fonts/arial.ttf',
    'C:/Windows/Fonts/msyh.ttc',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
  ].filter((item): item is string => Boolean(item));
  return candidates.find(candidate => existsSync(candidate)) || null;
}

async function hasNonEmptyFile(file: string) {
  const stat = await fs.stat(file).catch(() => null);
  return Boolean(stat && stat.size > 0);
}

/** 抽最后一帧：默认取文件真正末帧；给 endSeconds 时取该保留区间在 24fps 网格上的最后一帧（排除 H3 超拍尾巴）。 */
export async function extractContinuationLastFrame(input: {
  sourceFile: string;
  outputFile: string;
  endSeconds?: number;
}): Promise<ContinuationAnchorResult> {
  const probe = await probeSource(input.sourceFile);
  await fs.mkdir(path.dirname(input.outputFile), { recursive: true });
  if (input.endSeconds != null && Number.isFinite(input.endSeconds) && input.endSeconds < probe.duration - 0.02) {
    const lastIndex = Math.max(0, Math.round(input.endSeconds * 24) - 1);
    await runFfmpeg([
      '-i', input.sourceFile,
      '-vf', `fps=24,select=eq(n\\,${lastIndex})`,
      '-fps_mode', 'vfr', '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '2', input.outputFile,
    ]);
  } else {
    await runFfmpeg([
      '-sseof', '-0.25', '-i', input.sourceFile, '-an', '-vf', 'reverse',
      '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '2', input.outputFile,
    ]);
    if (!(await hasNonEmptyFile(input.outputFile))) {
      const lastIndex = Math.max(0, Math.round(Math.min(input.endSeconds ?? probe.duration, probe.duration) * 24) - 1);
      await runFfmpeg([
        '-i', input.sourceFile, '-vf', `fps=24,select=eq(n\\,${lastIndex})`,
        '-fps_mode', 'vfr', '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '2', input.outputFile,
      ]);
    }
  }
  if (!(await hasNonEmptyFile(input.outputFile))) {
    throw new AppError({ code: 'CONTINUATION_FRAME_MISSING', message: '源视频未抽出有效末帧', status: 400 });
  }
  return { mode: 'last_frame', outputFile: input.outputFile, width: probe.width, height: probe.height, labels: [], stamped: false };
}

/** 末秒 12 帧接触表：按时间在 [end-1s, end] 内均匀抽 12 帧，每格打时间码，4×3 拼接。 */
export async function extractContinuationContactSheet(input: {
  sourceFile: string;
  outputFile: string;
  endSeconds?: number;
  windowSeconds?: number;
  count?: number;
  columns?: number;
}): Promise<ContinuationAnchorResult> {
  const count = input.count || 12;
  const columns = input.columns || 4;
  const rows = Math.ceil(count / columns);
  const windowSeconds = input.windowSeconds || 1;
  const probe = await probeSource(input.sourceFile);
  const end = Math.min(input.endSeconds != null && input.endSeconds > 0 ? input.endSeconds : probe.duration, probe.duration);
  const start = Math.max(0, end - windowSeconds);
  const font = timestampFont();
  const fontEsc = font ? font.replace(/\\/g, '/').replace(':', '\\:') : '';
  // 每格长边缩到 ≤640，控制整图尺寸同时保留可读动作。
  const scale = Math.min(1, 640 / Math.max(probe.width, probe.height));
  const cellW = even(probe.width * scale);
  const cellH = even(probe.height * scale);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gm-continuation-sheet-'));
  try {
    const frameFiles: string[] = [];
    const labels: string[] = [];
    for (let k = 1; k <= count; k++) {
      // 取 12 个等分槽的中心，避免右端点压在 EOF 上；毫秒向下取整保证 -ss 不越过目标帧 PTS 边界。
      const t = Math.floor(Math.max(0, start + ((k - 0.5) * windowSeconds) / count) * 1000) / 1000;
      const file = path.join(tempDir, `f${String(k).padStart(2, '0')}.jpg`);
      await runFfmpeg(['-ss', Math.max(0, t).toFixed(3), '-i', input.sourceFile, '-an', '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '2', file]);
      if (!(await hasNonEmptyFile(file))) {
        await runFfmpeg(['-ss', Math.max(0, t - 0.12).toFixed(3), '-i', input.sourceFile, '-an', '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '2', file]);
      }
      if (!(await hasNonEmptyFile(file))) {
        throw new AppError({ code: 'CONTINUATION_FRAME_MISSING', message: `第 ${k} 帧抽帧失败（${t.toFixed(2)}s）`, status: 400 });
      }
      frameFiles.push(file);
      labels.push((Math.floor(t * 100 + 1e-6) / 100).toFixed(2));
    }

    const parts = frameFiles.map((_, i) => {
      const draw = font
        ? `,drawtext=fontfile='${fontEsc}':text='${labels[i]}':x=10:y=h-34:fontsize=${Math.max(18, Math.round(cellH * 0.08))}:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=5`
        : '';
      return `[${i}:v]scale=${cellW}:${cellH},setsar=1${draw}[v${i}]`;
    });
    const layout = Array.from({ length: count }, (_, i) => `${(i % columns) * cellW}_${Math.floor(i / columns) * cellH}`).join('|');
    const inputs = frameFiles.map((_, i) => `[v${i}]`).join('');
    parts.push(`${inputs}xstack=inputs=${count}:layout=${layout}[out]`);

    await fs.mkdir(path.dirname(input.outputFile), { recursive: true });
    await runFfmpeg([
      ...frameFiles.flatMap(file => ['-i', file]),
      '-filter_complex', parts.join(';'), '-map', '[out]',
      '-frames:v', '1', '-update', '1', '-pix_fmt', 'yuvj420p', '-q:v', '2', input.outputFile,
    ]);
    if (!(await hasNonEmptyFile(input.outputFile))) {
      throw new AppError({ code: 'CONTINUATION_SHEET_MISSING', message: '末秒接触表未生成文件', status: 500 });
    }
    return { mode: 'contact_sheet', outputFile: input.outputFile, width: columns * cellW, height: rows * cellH, labels, stamped: Boolean(font) };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 带本地缓存的锚图准备：同一源文件（大小+mtime）、同一区间末点与模式只抽一次。
 * mode='none' 返回 null，不碰 ffmpeg。
 */
export async function prepareContinuationAsset(input: {
  mediaRoot: string;
  relativeOutput: string;
  mode: VideoContinuationMode;
  sourceFile: string;
  endSeconds?: number;
}): Promise<PreparedContinuationAnchor | null> {
  const mode = parseVideoContinuationMode(input.mode);
  if (mode === 'none') return null;
  const relativePath = input.relativeOutput.split(path.sep).join('/');
  const outputFile = path.join(input.mediaRoot, relativePath);
  const metaFile = `${outputFile}.json`;
  const stat = await fs.stat(input.sourceFile).catch(() => null);
  if (!stat?.isFile() || stat.size <= 0) {
    throw new AppError({ code: 'CONTINUATION_SOURCE_MISSING', message: '源视频文件不在本地或为空，请先下载该视频', status: 409 });
  }
  try {
    const cached = JSON.parse(await fs.readFile(metaFile, 'utf8')) as ContinuationAnchorResult & { cacheVersion?: number; sourceMtimeMs: number; sourceSize: number; endSeconds?: number };
    if (
      cached.cacheVersion === 2 &&
      cached.sourceMtimeMs === stat.mtimeMs &&
      cached.sourceSize === stat.size &&
      cached.endSeconds === input.endSeconds &&
      (await hasNonEmptyFile(outputFile))
    ) {
      return { mode: cached.mode, outputFile, width: cached.width, height: cached.height, labels: cached.labels || [], stamped: Boolean(cached.stamped), relativePath };
    }
  } catch { /* cache miss or partial write: rebuild below */ }

  const extracted = mode === 'contact_sheet'
    ? await extractContinuationContactSheet({ sourceFile: input.sourceFile, outputFile, ...(input.endSeconds != null ? { endSeconds: input.endSeconds } : {}) })
    : await extractContinuationLastFrame({ sourceFile: input.sourceFile, outputFile, ...(input.endSeconds != null ? { endSeconds: input.endSeconds } : {}) });
  const metaPayload = { ...extracted, cacheVersion: 2, sourceMtimeMs: stat.mtimeMs, sourceSize: stat.size, ...(input.endSeconds != null ? { endSeconds: input.endSeconds } : {}) };
  const tmpMeta = `${metaFile}.${process.pid}.tmp`;
  await fs.writeFile(tmpMeta, JSON.stringify(metaPayload), 'utf8');
  await fs.rename(tmpMeta, metaFile).catch(async () => { await fs.copyFile(tmpMeta, metaFile); await fs.unlink(tmpMeta).catch(() => {}); });
  return { ...extracted, relativePath };
}
