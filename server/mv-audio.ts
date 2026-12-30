/**
 * Audio side of the MV pipeline: one canonical master decode, then sample-exact
 * slices cut from it.
 *
 * Everything downstream measures time against this master. A segment slice is
 * only accepted when it contains exactly `durationSeconds × 48000` frames per
 * channel, and the full set of slices is checked to concatenate back into the
 * master byte for byte — decoding the compressed source again per segment, or
 * padding to reach a round length, would both break that equality.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';
import {
  MV_MASTER_BITS_PER_SAMPLE,
  MV_MASTER_CHANNELS,
  MV_MASTER_SAMPLE_RATE,
  samplesForSegment,
  type ProductionSegment,
} from '../shared/mv-timeline.js';

const execFileAsync = promisify(execFile);

const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const ffprobeBinary = () => process.env.FFPROBE_PATH?.trim() || 'ffprobe';
const ffmpegTimeoutMs = () => Math.max(10_000, Number(process.env.MV_FFMPEG_TIMEOUT_MS || 10 * 60 * 1000));
const maxSourceSeconds = () => Math.max(60, Number(process.env.MV_MAX_SOURCE_SECONDS || 30 * 60));

/** Directory under the media root that holds MV masters and segment slices. */
export const MV_MEDIA_SUBDIR = 'mv';

export interface MvAudioPaths {
  /** Absolute directory for one job's audio artifacts. */
  root: string;
  /** Absolute path of the decoded canonical master. */
  masterFile: string;
  /** Absolute directory holding one WAV per segment. */
  segmentsDir: string;
  /** Media-root-relative master path, safe to store in the database. */
  masterRelative: string;
  /** Media-root-relative path of a segment slice. */
  segmentRelative: (segmentId: string) => string;
}

export function resolveMvAudioPaths(mediaRoot: string, jobId: number | string): MvAudioPaths {
  const relativeRoot = `${MV_MEDIA_SUBDIR}/${String(jobId)}`;
  const root = path.join(mediaRoot, MV_MEDIA_SUBDIR, String(jobId));
  const segmentRelative = (segmentId: string) => `${relativeRoot}/segments/${segmentId}.wav`;
  return {
    root,
    masterFile: path.join(root, 'master.wav'),
    segmentsDir: path.join(root, 'segments'),
    masterRelative: `${relativeRoot}/master.wav`,
    segmentRelative,
  };
}

async function run(binary: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(binary, args, {
      maxBuffer: 16 * 1024 * 1024,
      timeout: ffmpegTimeoutMs(),
      windowsHide: true,
    });
    return stdout;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
    if (failure.code === 'ENOENT') {
      throw new AppError({
        code: 'MV_FFMPEG_MISSING',
        message: `未找到 ${binary}，请安装 ffmpeg 或通过 FFMPEG_PATH / FFPROBE_PATH 指定路径`,
        status: 500,
      });
    }
    const detail = String(failure.stderr || failure.message || '')
      .trim()
      .split('\n')
      .filter(Boolean)
      .slice(-3)
      .join(' | ')
      .slice(0, 300);
    throw new AppError({
      code: 'MV_FFMPEG_FAILED',
      message: `${binary} 执行失败：${detail || '未知错误'}`,
      status: 500,
    });
  }
}

export interface AudioProbe {
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  codecName: string;
  container: string;
}

/** Read container/stream facts from any source a user may upload. */
export async function probeAudio(file: string): Promise<AudioProbe> {
  const stdout = await run(ffprobeBinary(), [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    file,
  ]);

  let parsed: {
    streams?: Array<Record<string, unknown>>;
    format?: Record<string, unknown>;
  };
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new AppError({ code: 'MV_AUDIO_PROBE_FAILED', message: '无法解析音频信息', status: 500 });
  }

  const stream = (parsed.streams || []).find((entry) => entry.codec_type === 'audio');
  if (!stream) {
    throw new AppError({
      code: 'MV_AUDIO_STREAM_MISSING',
      message: '该文件不包含音轨，请选择歌曲音频或带音轨的视频',
      status: 400,
    });
  }

  const durationSeconds = Number(parsed.format?.duration ?? stream.duration);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new AppError({ code: 'MV_AUDIO_DURATION_UNKNOWN', message: '无法读取音频时长', status: 400 });
  }
  if (durationSeconds > maxSourceSeconds()) {
    throw new AppError({
      code: 'MV_AUDIO_SOURCE_TOO_LONG',
      message: `音频超过 ${Math.round(maxSourceSeconds() / 60)} 分钟上限`,
      status: 400,
    });
  }

  return {
    durationSeconds,
    sampleRate: Number(stream.sample_rate) || 0,
    channels: Number(stream.channels) || 0,
    codecName: String(stream.codec_name || 'unknown'),
    container: String(parsed.format?.format_name || 'unknown'),
  };
}

export interface PcmWavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  bytesPerFrame: number;
  dataOffset: number;
  dataBytes: number;
  samplesPerChannel: number;
  durationSeconds: number;
}

/**
 * Parse a canonical RIFF/WAVE container. The header is read directly rather than
 * shelling out to ffprobe so the sample count is exact — this is the check that
 * proves a slice holds `duration × 48000` frames.
 */
export function parsePcmWav(buffer: Buffer, label = 'WAV'): PcmWavInfo {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new AppError({ code: 'MV_WAV_FORMAT_INVALID', message: `${label} 不是有效的 WAV 文件`, status: 500 });
  }

  let format: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | null = null;
  let data: { offset: number; size: number } | null = null;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (body + chunkSize > buffer.length) {
      // The declared size can exceed the file only for the final chunk; clamp it.
      if (chunkId !== 'data') break;
    }
    if (chunkId === 'fmt ' && chunkSize >= 16) {
      format = {
        audioFormat: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        bitsPerSample: buffer.readUInt16LE(body + 14),
      };
    } else if (chunkId === 'data') {
      data = { offset: body, size: Math.min(chunkSize, Math.max(0, buffer.length - body)) };
    }
    offset = body + chunkSize + (chunkSize % 2);
  }

  if (!format || !data) {
    throw new AppError({ code: 'MV_WAV_FORMAT_INVALID', message: `${label} 缺少 fmt 或 data 块`, status: 500 });
  }
  // 1 = PCM, 0xFFFE = WAVE_FORMAT_EXTENSIBLE wrapping PCM.
  if (format.audioFormat !== 1 && format.audioFormat !== 0xfffe) {
    throw new AppError({
      code: 'MV_WAV_NOT_PCM',
      message: `${label} 不是 PCM 编码（format=${format.audioFormat}）`,
      status: 500,
    });
  }

  const bytesPerFrame = (format.bitsPerSample / 8) * format.channels;
  const samplesPerChannel = bytesPerFrame > 0 ? Math.floor(data.size / bytesPerFrame) : 0;
  return {
    sampleRate: format.sampleRate,
    channels: format.channels,
    bitsPerSample: format.bitsPerSample,
    bytesPerFrame,
    dataOffset: data.offset,
    dataBytes: data.size,
    samplesPerChannel,
    durationSeconds: format.sampleRate > 0 ? samplesPerChannel / format.sampleRate : 0,
  };
}

export async function readPcmWavInfo(file: string): Promise<PcmWavInfo> {
  return parsePcmWav(await fs.readFile(file), path.basename(file));
}

/**
 * Decode the source once into the canonical master. Every later stage slices
 * this file, never the original upload.
 */
export async function decodeMasterToPcmWav(sourceFile: string, outFile: string): Promise<PcmWavInfo> {
  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await run(ffmpegBinary(), [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    sourceFile,
    '-vn',
    '-map',
    '0:a:0',
    '-ac',
    String(MV_MASTER_CHANNELS),
    '-ar',
    String(MV_MASTER_SAMPLE_RATE),
    '-c:a',
    'pcm_s16le',
    '-map_metadata',
    '-1',
    '-f',
    'wav',
    outFile,
  ]);

  const info = await readPcmWavInfo(outFile);
  if (
    info.sampleRate !== MV_MASTER_SAMPLE_RATE ||
    info.channels !== MV_MASTER_CHANNELS ||
    info.bitsPerSample !== MV_MASTER_BITS_PER_SAMPLE
  ) {
    throw new AppError({
      code: 'MV_MASTER_FORMAT_INVALID',
      message: `母带格式异常：${info.sampleRate}Hz/${info.channels}ch/${info.bitsPerSample}bit`,
      status: 500,
    });
  }
  return info;
}

/**
 * Cut one segment with `atrim` on sample indices and a PTS reset, so the slice
 * starts at local zero and holds an exact frame count.
 */
export async function sliceMasterSegment(input: {
  masterFile: string;
  segment: ProductionSegment;
  outFile: string;
}): Promise<PcmWavInfo> {
  const { masterFile, segment, outFile } = input;
  const startSample = samplesForSegment(segment.startSeconds);
  const endSample = samplesForSegment(segment.endSeconds);
  await fs.mkdir(path.dirname(outFile), { recursive: true });

  await run(ffmpegBinary(), [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    masterFile,
    '-af',
    `atrim=start_sample=${startSample}:end_sample=${endSample},asetpts=PTS-STARTPTS`,
    '-c:a',
    'pcm_s16le',
    '-ar',
    String(MV_MASTER_SAMPLE_RATE),
    '-ac',
    String(MV_MASTER_CHANNELS),
    '-map_metadata',
    '-1',
    '-f',
    'wav',
    outFile,
  ]);

  const info = await readPcmWavInfo(outFile);
  const expected = samplesForSegment(segment.durationSeconds);
  if (info.samplesPerChannel !== expected) {
    throw new AppError({
      code: 'MV_SEGMENT_SAMPLE_MISMATCH',
      message: `${segment.id} 切片得到 ${info.samplesPerChannel} 个采样，应为 ${expected}`,
      status: 500,
    });
  }
  return info;
}

export interface MaterializedSegment {
  segment: ProductionSegment;
  file: string;
  samplesPerChannel: number;
}

/** Cut every segment of a timeline into `paths.segmentsDir`. */
export async function materializeSegments(input: {
  masterFile: string;
  segments: readonly ProductionSegment[];
  segmentsDir: string;
}): Promise<MaterializedSegment[]> {
  const { masterFile, segments, segmentsDir } = input;
  await fs.mkdir(segmentsDir, { recursive: true });
  const materialized: MaterializedSegment[] = [];
  for (const segment of segments) {
    const file = path.join(segmentsDir, `${segment.id}.wav`);
    const info = await sliceMasterSegment({ masterFile, segment, outFile: file });
    materialized.push({ segment, file, samplesPerChannel: info.samplesPerChannel });
  }
  return materialized;
}

export interface ReassemblyReport {
  /** True when every slice byte-matches the master at its own offset. */
  matches: boolean;
  masterSamples: number;
  comparedSamples: number;
  coverageSeconds: number;
  /** Start of the first differing sample, in seconds from the master's start. */
  firstMismatchSeconds: number | null;
}

/**
 * Prove the slices rebuild the master: walk them in timeline order and compare
 * each against the master at the running offset. A gap, an overlap, or a
 * re-encoded slice all surface here rather than as drift in the final film.
 */
export async function verifySegmentsReassembleMaster(input: {
  masterFile: string;
  segments: readonly Pick<MaterializedSegment, 'segment' | 'file'>[];
}): Promise<ReassemblyReport> {
  const masterBuffer = await fs.readFile(input.masterFile);
  const master = parsePcmWav(masterBuffer, path.basename(input.masterFile));
  const masterData = masterBuffer.subarray(master.dataOffset, master.dataOffset + master.dataBytes);

  let cursor = 0;
  let firstMismatch: number | null = null;

  for (const entry of input.segments) {
    const sliceBuffer = await fs.readFile(entry.file);
    const slice = parsePcmWav(sliceBuffer, path.basename(entry.file));
    if (slice.sampleRate !== master.sampleRate || slice.bytesPerFrame !== master.bytesPerFrame) {
      return {
        matches: false,
        masterSamples: master.samplesPerChannel,
        comparedSamples: cursor,
        coverageSeconds: cursor / master.sampleRate,
        firstMismatchSeconds: cursor / master.sampleRate,
      };
    }

    const sliceData = sliceBuffer.subarray(slice.dataOffset, slice.dataOffset + slice.dataBytes);
    const sliceStart = slicesIndex(entry.segment, master.sampleRate) * master.bytesPerFrame;
    const sliceEnd = sliceStart + sliceData.length;
    const region = masterData.subarray(sliceStart, sliceEnd);

    if (sliceData.length !== region.length || !sliceData.equals(region)) {
      const mismatchByte = firstDifferingByte(sliceData, region);
      firstMismatch = (sliceStart + (mismatchByte < 0 ? 0 : mismatchByte)) / master.bytesPerFrame / master.sampleRate;
      return {
        matches: false,
        masterSamples: master.samplesPerChannel,
        comparedSamples: cursor,
        coverageSeconds: cursor / master.sampleRate,
        firstMismatchSeconds: firstMismatch,
      };
    }
    cursor += sliceData.length / master.bytesPerFrame;
  }

  return {
    matches: true,
    masterSamples: master.samplesPerChannel,
    comparedSamples: cursor,
    coverageSeconds: cursor / master.sampleRate,
    firstMismatchSeconds: null,
  };
}

function slicesIndex(segment: ProductionSegment, sampleRate: number): number {
  return segment.startSeconds * sampleRate;
}

function firstDifferingByte(left: Buffer, right: Buffer): number {
  const limit = Math.min(left.length, right.length);
  for (let index = 0; index < limit; index += 1) {
    if (left[index] !== right[index]) return index;
  }
  return left.length === right.length ? -1 : limit;
}
