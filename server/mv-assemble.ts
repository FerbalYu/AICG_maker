/**
 * Final assembly of a music video.
 *
 * The generated clips are always slightly longer than the segment they belong
 * to — H3 rounds the requested frame count up to the next value congruent to 5
 * modulo 17 — and the overshoot is not monotonic, so the raw durations cannot be
 * used as an edit list. Every clip is therefore trimmed back to its requested
 * duration before concatenation, then each non-final clip loses 1/24 second
 * of tail frames to remove the shared seam. The master plays continuously from
 * zero and ends with the shortened picture; no retiming or internal audio cuts.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const exec = promisify(execFile);

export interface MvAssemblySegment {
  segmentId: string;
  /** Local file of the generated clip. */
  file: string;
  /** Exact seconds this segment must occupy in the final cut. */
  durationSeconds: number;
}

export interface MvAssemblyResult {
  outputFile: string;
  segmentCount: number;
  /** Length of the assembled video in seconds. */
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
}

export class MvAssemblyError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function ffmpegBinary(): string {
  return process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
}

function ffprobeBinary(): string {
  return process.env.FFPROBE_PATH?.trim() || 'ffprobe';
}

async function runFfmpeg(args: string[], timeoutMs = 900_000): Promise<void> {
  try {
    await exec(ffmpegBinary(), ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    const detail = error as { stderr?: string; message?: string };
    const stderr = String(detail.stderr || '').trim().split('\n').slice(-3).join(' ');
    throw new MvAssemblyError(
      'MV_ASSEMBLE_FAILED',
      `合成失败：${stderr || detail.message || 'ffmpeg 返回错误'}`,
    );
  }
}

async function probeVideoSize(file: string): Promise<{ width: number; height: number; fps: number }> {
  try {
    const probe = await exec(
      ffprobeBinary(),
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,avg_frame_rate', '-of', 'json', file],
      { timeout: 60_000 },
    );
    const info = JSON.parse(probe.stdout) as { streams?: { width?: number; height?: number; avg_frame_rate?: string }[] };
    const stream = info.streams?.[0];
    const width = Math.round(Number(stream?.width));
    const height = Math.round(Number(stream?.height));
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) {
      throw new MvAssemblyError('MV_ASSEMBLE_FAILED', `无法读取视频尺寸：${path.basename(file)}`);
    }
    const [numerator, denominator] = (stream?.avg_frame_rate || '').split('/').map(Number);
    const fps = numerator / denominator;
    if (!Number.isFinite(fps) || fps <= 0) throw new MvAssemblyError('MV_ASSEMBLE_FAILED', `无法读取视频帧率：${path.basename(file)}`);
    return { width: width - (width % 2), height: height - (height % 2), fps };
  } catch (error) {
    if (error instanceof MvAssemblyError) throw error;
    throw new MvAssemblyError(
      'MV_ASSEMBLE_FAILED',
      `无法读取视频尺寸：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Extract the last frame retained by MV assembly, excluding H3's overshoot. */
export async function extractMvEndFrame(input: {
  file: string;
  durationSeconds: number;
  outputFile: string;
}): Promise<void> {
  await fs.mkdir(path.dirname(input.outputFile), { recursive: true });
  const last = Math.round(input.durationSeconds * 24) - 1;
  await runFfmpeg([
    '-i', input.file,
    '-vf', `fps=24,select=eq(n\\,${last})`,
    '-frames:v', '1',
    input.outputFile,
  ]);
  const frame = await fs.stat(input.outputFile).catch(() => null);
  if (!frame?.size) {
    throw new MvAssemblyError('MV_END_FRAME_MISSING', '前段视频不足计划秒长，无法抽取成片实际末帧，请重新生成前段');
  }
}

/**
 * Trim every clip to its requested duration, concatenate them and lay the
 * master audio underneath.
 */
export async function assembleMvVideo(input: {
  masterFile: string;
  segments: MvAssemblySegment[];
  outputFile: string;
  workDir: string;
  fps?: number;
}): Promise<MvAssemblyResult> {
  if (!input.segments.length) {
    throw new MvAssemblyError('MV_ASSEMBLE_EMPTY', '还没有已生成的片段，无法合成成片。');
  }
  // Concat entries resolve relative to the list, not the Node process cwd.
  const workDir = path.resolve(input.workDir).replace(/\\/g, '/');
  await fs.mkdir(workDir, { recursive: true });
  await fs.mkdir(path.dirname(input.outputFile), { recursive: true });

  const first = input.segments[0];
  const size = await probeVideoSize(first.file);
  const fps = input.fps || size.fps;
  const trimmed: string[] = [];
  const seamFrames = Math.max(1, Math.round(fps / 24));
  let totalFrames = 0;

  for (const [index, segment] of input.segments.entries()) {
    const frames = Math.round(segment.durationSeconds * fps) - (index < input.segments.length - 1 ? seamFrames : 0);
    totalFrames += frames;
    const target = path.posix.join(workDir, `${segment.segmentId}.mp4`);
    await runFfmpeg([
      '-i', segment.file,
      '-frames:v', String(frames),
      '-vf',
      `scale=${size.width}:${size.height}:force_original_aspect_ratio=decrease,` +
        `pad=${size.width}:${size.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`,
      '-an',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '18',
      '-pix_fmt', 'yuv420p',
      target,
    ]);
    trimmed.push(target);
  }

  const listFile = path.posix.join(workDir, 'concat.txt');
  await fs.writeFile(
    listFile,
    trimmed.map((file) => `file '${file.replace(/'/g, "'\\''")}'`).join('\n'),
    'utf8',
  );
  const silent = path.posix.join(workDir, 'silent.mp4');
  await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', silent]);

  await runFfmpeg([
    '-i', silent,
    '-i', input.masterFile,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ar', '48000',
    '-ac', '2',
    '-shortest',
    '-movflags', '+faststart',
    input.outputFile,
  ]);

  const totalSeconds = totalFrames / fps;
  return {
    outputFile: input.outputFile,
    segmentCount: input.segments.length,
    durationSeconds: totalSeconds,
    width: size.width,
    height: size.height,
    fps,
  };
}
