/**
 * 视频观察：确定性证据层（不调用任何模型）。
 *
 * 这一层只回答「文件里客观有什么」——时长、画幅、帧率、有无音轨、在哪些时刻
 * 抽到了帧、哪些时刻是候选剪辑边界。它**没有看过画面**，也永远不声称看过：
 * 理解画面是上层 LLM 的职责，这里产出的只是可核对的时间与素材事实。
 *
 * 与仓库其它 ffmpeg 用法一致（见 mv-audio.ts / posters.ts）：
 * - 二进制路径可由 FFMPEG_PATH / FFPROBE_PATH 覆盖；
 * - 抽帧结果落在 media/ 的子目录里，因此存储统计与孤儿清理不会误删
 *   （calculateStorageStats 只遍历 media/ 顶层文件）；
 * - 末帧必须回退一个帧周期：实测 -ss 落在末帧之后会以 -22 退出且**不产出文件**，
 *   直接取 duration 会让「保证含首尾帧」静默失效。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';

const execFileAsync = promisify(execFile);

const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const ffprobeBinary = () => process.env.FFPROBE_PATH?.trim() || 'ffprobe';
const toolTimeoutMs = () => Math.max(10_000, Number(process.env.VIDEO_OBSERVE_TIMEOUT_MS || 5 * 60 * 1000));

/** 抽帧上限：每帧约 40–120KB JPEG，24 帧仍在单次请求的合理体积内。 */
export const VIDEO_OBSERVE_MAX_FRAMES = 24;
/** 默认抽帧数（含首尾帧）。 */
export const VIDEO_OBSERVE_DEFAULT_FRAMES = 12;
/** 单次观察的源视频时长上限，防止误喂长片。 */
export const VIDEO_OBSERVE_MAX_SECONDS = Math.max(30, Number(process.env.VIDEO_OBSERVE_MAX_SECONDS || 10 * 60));
/** 抽帧降采样后的最长边，控制 base64 体积。 */
export const VIDEO_OBSERVE_FRAME_MAX_EDGE = Math.max(256, Number(process.env.VIDEO_OBSERVE_FRAME_MAX_EDGE || 768));

export interface VideoProbe {
  /** 容器时长（秒）。 */
  durationSeconds: number;
  width: number;
  height: number;
  /** 平均帧率；用于把「一个帧周期」换算成秒。 */
  fps: number;
  videoCodec: string;
  container: string;
  sizeBytes: number;
  hasAudio: boolean;
  audioCodec: string | null;
  audioChannels: number | null;
}

export interface VideoFrameSample {
  /** 本次观察内的序号，从 1 开始。 */
  index: number;
  /** 请求的采样时刻（秒）。 */
  requestedSeconds: number;
  /** 实际写入那一帧的源时间轴时刻；ptsExact=false 时等于 requestedSeconds。 */
  ptsSeconds: number;
  /** showinfo 是否报出了真实 pts。 */
  ptsExact: boolean;
  /** 相对 media 根目录的路径，可入库。 */
  relativePath: string;
  /** 对外 URL（/media/...）。 */
  url: string;
  sha256: string;
  bytes: number;
  /** 源视频分辨率的帧（抽帧文件可能已降采样）。 */
  sourceWidth: number;
  sourceHeight: number;
}

export interface VideoObservation {
  runId: number | string;
  probe: VideoProbe;
  frames: VideoFrameSample[];
  /** 候选剪辑边界（秒）。这是**候选**：连续推拉/环绕不会被识别为切镜，反向也会误报。 */
  sceneCuts: number[];
  sceneCutSource: 'ffmpeg-scene-detector' | 'unavailable';
  sceneThreshold: number;
  /** 音频事实：是否存在、编码、声道。注意“存在音轨”不等于“听过”。 */
  audio: {
    status: 'present' | 'absent';
    codec: string | null;
    channels: number | null;
  };
  /** 采样点钳制、抽帧失败等需要如实上报的情况。 */
  notes: string[];
}

export interface VideoObservationPaths {
  /** 绝对目录（<mediaRoot>/video-reverse/<runId>）。 */
  root: string;
  /** 抽帧绝对目录。 */
  framesDir: string;
  /** 相对 media 根的目录。 */
  relativeRoot: string;
  relativeFrames: string;
}

export function resolveVideoObservationPaths(
  mediaRoot: string,
  runId: number | string,
  subdir = 'video-reverse',
): VideoObservationPaths {
  const relativeRoot = `${subdir}/${String(runId)}`;
  return {
    root: path.join(mediaRoot, subdir, String(runId)),
    framesDir: path.join(mediaRoot, subdir, String(runId), 'frames'),
    relativeRoot,
    relativeFrames: `${relativeRoot}/frames`,
  };
}

interface CaptureResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * 跑一个外部工具并同时拿到 stdout/stderr。
 * `tolerateFailure` 用于「失败可接受」的探测（如切镜检测）：调用方自己判断输出。
 */
async function capture(binary: string, args: string[], tolerateFailure = false): Promise<CaptureResult> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, {
      maxBuffer: 32 * 1024 * 1024,
      timeout: toolTimeoutMs(),
      windowsHide: true,
    });
    return { stdout: String(stdout), stderr: String(stderr), code: 0 };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: number | string };
    if (failure.code === 'ENOENT') {
      throw new AppError({
        code: 'VIDEO_TOOL_MISSING',
        message: `未找到 ${binary}，请安装 ffmpeg 或通过 FFMPEG_PATH / FFPROBE_PATH 指定路径`,
        status: 500,
      });
    }
    if (tolerateFailure) {
      return {
        stdout: String(failure.stdout || ''),
        stderr: String(failure.stderr || ''),
        code: typeof failure.code === 'number' ? failure.code : 1,
      };
    }
    const detail = String(failure.stderr || failure.message || '')
      .trim()
      .split('\n')
      .filter(Boolean)
      .slice(-3)
      .join(' | ')
      .slice(0, 300);
    throw new AppError({
      code: 'VIDEO_TOOL_FAILED',
      message: `${path.basename(binary)} 执行失败：${detail || '未知错误'}`,
      status: 500,
    });
  }
}

function parseRational(value: unknown): number {
  if (typeof value !== 'string' || !value.includes('/')) return Number(value) || 0;
  const [numerator, denominator] = value.split('/').map(Number);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return 0;
  return numerator / denominator;
}

function round3(value: number) {
  return Math.round(value * 1000) / 1000;
}

/** 读容器与流事实。只读元数据，不解码画面。 */
export async function probeVideo(file: string): Promise<VideoProbe> {
  let stdout: string;
  try {
    ({ stdout } = await capture(ffprobeBinary(), [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      file,
    ]));
  } catch (error) {
    // 工具缺失是服务端配置问题（保持 500）；但「文件读不出来」是调用方给了坏文件，
    // 属于客户端错误，不能回 500 让用户以为是服务器挂了。
    if (error instanceof AppError && error.code === 'VIDEO_TOOL_MISSING') throw error;
    throw new AppError({
      code: 'VIDEO_UNREADABLE',
      message: '无法解析该视频：文件可能不是视频、不完整或已损坏',
      status: 400,
    });
  }

  let parsed: {
    streams?: Array<Record<string, unknown>>;
    format?: Record<string, unknown>;
  };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch {
    throw new AppError({
      code: 'VIDEO_UNREADABLE',
      message: '无法解析该视频：文件可能不是视频、不完整或已损坏',
      status: 400,
    });
  }

  const videoStream = (parsed.streams || []).find((stream) => stream.codec_type === 'video');
  if (!videoStream) {
    throw new AppError({
      code: 'VIDEO_STREAM_MISSING',
      message: '该文件不包含视频流，请选择视频文件',
      status: 400,
    });
  }
  const audioStream = (parsed.streams || []).find((stream) => stream.codec_type === 'audio');

  // 容器时长优先，其次视频流时长；都没有时按帧数与帧率推算，最后才放弃。
  const containerDuration = Number(parsed.format?.duration);
  const streamDuration = Number(videoStream.duration);
  const fps = parseRational(videoStream.avg_frame_rate) || parseRational(videoStream.r_frame_rate);
  const frameCount = Number(videoStream.nb_frames);
  const durationSeconds = Number.isFinite(containerDuration) && containerDuration > 0
    ? containerDuration
    : Number.isFinite(streamDuration) && streamDuration > 0
      ? streamDuration
      : Number.isFinite(frameCount) && frameCount > 0 && fps > 0
        ? frameCount / fps
        : 0;

  if (!(durationSeconds > 0)) {
    throw new AppError({
      code: 'VIDEO_DURATION_UNREADABLE',
      message: '无法读取视频时长，可能是不完整或损坏的文件',
      status: 400,
    });
  }
  if (durationSeconds > VIDEO_OBSERVE_MAX_SECONDS) {
    throw new AppError({
      code: 'VIDEO_TOO_LONG',
      message: `视频时长 ${Math.round(durationSeconds)} 秒超过观察上限 ${VIDEO_OBSERVE_MAX_SECONDS} 秒，请先切片`,
      status: 400,
    });
  }

  const stat = await fs.stat(file).catch(() => null);
  return {
    durationSeconds: round3(durationSeconds),
    width: Number(videoStream.width) || 0,
    height: Number(videoStream.height) || 0,
    fps: fps > 0 ? round3(fps) : 0,
    videoCodec: String(videoStream.codec_name || 'unknown'),
    container: String(parsed.format?.format_name || 'unknown'),
    sizeBytes: stat?.size || 0,
    hasAudio: Boolean(audioStream),
    audioCodec: audioStream ? String(audioStream.codec_name || 'unknown') : null,
    audioChannels: audioStream ? Number(audioStream.channels) || null : null,
  };
}

/** 一个帧周期的秒数；fps 不可信时退化为 1/25 秒的保守值。 */
function framePeriod(probe: VideoProbe): number {
  return probe.fps > 0 ? 1 / probe.fps : 0.04;
}

/**
 * 规划采样点。规则：
 * - 必含首帧与**末帧起点**（duration - 一个帧周期，而不是 duration）；
 * - 其余在时间轴上均匀铺开，保证连续时间覆盖；
 * - 候选切镜点单独加入（去重、靠近已有采样点时让位），因为切镜处最容易漏事件；
 * - 显式传入的 sampleAt 优先，并同样被钳制到合法区间。
 */
export function planSamplePoints(
  probe: VideoProbe,
  options: { sceneCuts?: number[]; frameLimit?: number; sampleAt?: number[]; exactSampleAt?: boolean; range?: { start: number; end: number } } = {},
): number[] {
  if (options.range) {
    const { start, end } = options.range;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > probe.durationSeconds + 0.01) throw new AppError({ code: 'VIDEO_RANGE_INVALID', message: '所选片段超出原片时长，请调整起止时间。', status: 400 });
    return planSamplePoints({ ...probe, durationSeconds: end - start }, {
      frameLimit: options.frameLimit,
      sceneCuts: options.sceneCuts?.filter(at => at > start && at < end).map(at => at - start),
      sampleAt: options.sampleAt?.filter(at => at >= start && at < end).map(at => at - start),
    }).map(at => round3(at + start));
  }
  const limit = Math.max(2, Math.min(VIDEO_OBSERVE_MAX_FRAMES, options.frameLimit ?? VIDEO_OBSERVE_DEFAULT_FRAMES));
  const period = framePeriod(probe);
  const lastUsable = Math.max(0, probe.durationSeconds - period);
  const clamp = (value: number) => round3(Math.min(lastUsable, Math.max(0, value)));

  const points: number[] = [];
  const push = (value: number) => {
    const candidate = clamp(value);
    // 半个帧周期以内视为同一采样点，避免重复抽同一帧。
    if (points.some((existing) => Math.abs(existing - candidate) < period / 2)) return;
    points.push(candidate);
  };

  const explicit = (options.sampleAt || []).filter((value) => Number.isFinite(value));
  if (explicit.length) {
    explicit.slice(0, limit).forEach(push);
    // 人物建档手选的关键帧时刻只取用户指定的点，不补首尾或均匀点。
    if (options.exactSampleAt) return points.sort((a, b) => a - b).slice(0, limit);
    // 显式采样不足以覆盖时间轴时，补上首尾与均匀点，但不挤掉用户指定点。
    if (points.length < limit) {
      push(0);
      push(lastUsable);
    }
    let cursor = 0;
    while (points.length < limit && cursor < limit * 2) {
      cursor += 1;
      push((probe.durationSeconds * cursor) / (limit + 1));
    }
    return points.sort((a, b) => a - b).slice(0, limit);
  }

  // 均匀覆盖：把时长等分成 limit-1 段，端点即首尾。
  if (limit === 2) {
    push(0);
    push(lastUsable);
    return points;
  }
  for (let i = 0; i < limit; i += 1) {
    push((probe.durationSeconds * i) / (limit - 1));
  }

  // 候选切镜：有预算就加，无预算就替换掉离它最近的均匀点（切镜处信息量更大）。
  for (const cut of options.sceneCuts || []) {
    if (!Number.isFinite(cut)) continue;
    const candidate = clamp(cut);
    if (points.some((existing) => Math.abs(existing - candidate) < period)) continue;
    if (points.length < limit) {
      points.push(candidate);
      continue;
    }
    let nearestIndex = -1;
    let nearestDistance = Infinity;
    for (let i = 1; i < points.length - 1; i += 1) {
      const distance = Math.abs(points[i] - candidate);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestIndex = i;
      }
    }
    if (nearestIndex > 0) points[nearestIndex] = candidate;
  }

  return points.sort((a, b) => a - b).slice(0, limit);
}

/**
 * 候选剪辑边界。用 ffmpeg 的 scene 检测器，属于**启发式**信号：
 * 实测对真实硬切会晚报一到两帧，连续推拉/环绕也不会识别为切镜。
 * 失败不影响观察整体，返回空数组并把来源标为 unavailable。
 */
export async function detectSceneCuts(
  file: string,
  options: { threshold?: number; maxCuts?: number } = {},
): Promise<{ cuts: number[]; source: VideoObservation['sceneCutSource'] }> {
  const threshold = options.threshold ?? 0.3;
  const maxCuts = Math.max(1, Math.min(64, options.maxCuts ?? 24));
  const result = await capture(
    ffmpegBinary(),
    [
      '-hide_banner',
      '-nostats',
      '-i',
      file,
      '-filter:v',
      `select='gt(scene,${threshold})',showinfo`,
      '-an',
      '-f',
      'null',
      '-',
    ],
    true,
  );
  const cuts: number[] = [];
  for (const line of `${result.stdout}\n${result.stderr}`.split('\n')) {
    const match = /pts_time:\s*([0-9]+(?:\.[0-9]+)?)/.exec(line);
    if (!match) continue;
    const seconds = Number(match[1]);
    if (Number.isFinite(seconds)) cuts.push(round3(seconds));
  }
  if (!cuts.length && result.code !== 0) {
    return { cuts: [], source: 'unavailable' };
  }
  const unique = [...new Set(cuts)].sort((a, b) => a - b);
  return { cuts: unique.slice(0, maxCuts), source: 'ffmpeg-scene-detector' };
}

export interface ExtractedFrame {
  requestedSeconds: number;
  ptsSeconds: number;
  ptsExact: boolean;
  relativePath: string;
  url: string;
  sha256: string;
  bytes: number;
  sourceWidth: number;
  sourceHeight: number;
}

/**
 * 抽取单帧。
 * `-copyts` 让 showinfo 报出**源时间轴**的 pts，而不是被 -ss 归零后的时间；
 * 实测 `-ss` 落在末帧之后会以 -22 退出且不产出文件，因此失败时按帧周期逐次
 * 回退重试，全部失败则返回 null，由调用方如实记为缺口，绝不伪造 PTS。
 */
export async function extractFrame(input: {
  file: string;
  seconds: number;
  outputFile: string;
  probe: VideoProbe;
  maxEdge?: number;
  frameIndexForRetry?: number;
}): Promise<ExtractedFrame | null> {
  const period = framePeriod(input.probe);
  const maxEdge = Math.max(128, Math.min(2048, input.maxEdge ?? VIDEO_OBSERVE_FRAME_MAX_EDGE));
  const attempts = [input.seconds];
  for (let step = 1; step <= 3; step += 1) {
    const backoff = input.seconds - period * step;
    if (backoff >= 0) attempts.push(round3(backoff));
  }
  if (input.seconds > 0.5) attempts.push(round3(input.seconds - 0.5));

  for (const attempt of attempts) {
    const result = await capture(
      ffmpegBinary(),
      [
        '-hide_banner',
        '-nostats',
        '-copyts',
        '-ss',
        String(Math.max(0, attempt)),
        '-i',
        input.file,
        '-frames:v',
        '1',
        // showinfo 放在 scale 之前，报出的是源分辨率；写盘的 JPEG 才是降采样后的。
        '-vf',
        `showinfo,scale='min(${maxEdge},iw)':-2`,
        '-q:v',
        '3',
        '-y',
        input.outputFile,
      ],
      true,
    );
    const stat = await fs.stat(input.outputFile).catch(() => null);
    if (!stat || stat.size === 0) {
      await fs.rm(input.outputFile, { force: true }).catch(() => undefined);
      continue;
    }
    const infoLine = `${result.stderr}\n${result.stdout}`
      .split('\n')
      .find((line) => line.includes('pts_time:'));
    const match = infoLine ? /pts_time:\s*([0-9]+(?:\.[0-9]+)?)/.exec(infoLine) : null;
    const sizeMatch = infoLine ? /s:(\d+)x(\d+)/.exec(infoLine) : null;
    const buffer = await fs.readFile(input.outputFile);
    return {
      requestedSeconds: round3(input.seconds),
      ptsSeconds: match ? Number(match[1]) : round3(attempt),
      ptsExact: Boolean(match),
      relativePath: '',
      url: '',
      sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
      bytes: buffer.length,
      sourceWidth: sizeMatch ? Number(sizeMatch[1]) : input.probe.width,
      sourceHeight: sizeMatch ? Number(sizeMatch[2]) : input.probe.height,
    };
  }
  return null;
}

/**
 * 一次完整观察：探测 → 候选切镜 → 采样规划 → 抽帧。
 * 纯本地、确定性，不访问网络、不调用模型。
 */
export async function observeVideo(input: {
  file: string;
  mediaRoot: string;
  runId: number | string;
  frameLimit?: number;
  sampleAt?: number[];
  exactSampleAt?: boolean;
  sceneThreshold?: number;
  range?: { start: number; end: number };
  maxEdge?: number;
  /** 输出子目录，默认 video-reverse；vchat 用自己的命名空间。 */
  subdir?: string;
}): Promise<VideoObservation> {
  const paths = resolveVideoObservationPaths(input.mediaRoot, input.runId, input.subdir);
  await fs.mkdir(paths.framesDir, { recursive: true });

  const probe = await probeVideo(input.file);
  const notes: string[] = [];

  const { cuts, source } = await detectSceneCuts(input.file, { threshold: input.sceneThreshold });
  if (source === 'unavailable') {
    notes.push('切镜检测不可用；本次只用均匀采样点，真实剪辑边界需要人眼在帧上确认。');
  }

  const scopedCuts = input.range ? cuts.filter(at => at >= input.range!.start && at < input.range!.end) : cuts;
  const points = planSamplePoints(probe, {
    sceneCuts: scopedCuts,
    frameLimit: input.frameLimit,
    sampleAt: input.sampleAt,
    exactSampleAt: input.exactSampleAt,
    range: input.range,
  });

  const frames: VideoFrameSample[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const requested = points[i];
    const filename = `f${String(i + 1).padStart(3, '0')}_${requested.toFixed(3).replace('.', '-')}.jpg`;
    const outputFile = path.join(paths.framesDir, filename);
    const extracted = await extractFrame({
      file: input.file,
      seconds: requested,
      outputFile,
      probe,
      maxEdge: input.maxEdge,
    });
    if (!extracted) {
      notes.push(`采样点 ${requested}s 抽帧失败（可能落在末帧之后），已记为缺口。`);
      continue;
    }
    if (input.range && (extracted.ptsSeconds < input.range.start || extracted.ptsSeconds >= input.range.end)) {
      notes.push(`采样点 ${requested}s 的解码帧落在所选区间外，已排除。`);
      continue;
    }
    const relativePath = `${paths.relativeFrames}/${filename}`;
    frames.push({
      index: frames.length + 1,
      requestedSeconds: extracted.requestedSeconds,
      ptsSeconds: extracted.ptsSeconds,
      ptsExact: extracted.ptsExact,
      relativePath,
      url: `/media/${relativePath}`,
      sha256: extracted.sha256,
      bytes: extracted.bytes,
      sourceWidth: extracted.sourceWidth,
      sourceHeight: extracted.sourceHeight,
    });
  }

  if (!frames.length) {
    throw new AppError({
      code: 'VIDEO_FRAMES_UNAVAILABLE',
      message: '未能从该视频抽出任何帧，请检查文件是否可解码',
      status: 400,
    });
  }
  if (frames.some((frame) => !frame.ptsExact)) {
    notes.push('部分帧未能读到精确 pts，已用请求采样时刻代替并标记 ptsExact=false。');
  }

  return {
    runId: input.runId,
    probe,
    frames,
    sceneCuts: scopedCuts,
    sceneCutSource: source,
    sceneThreshold: input.sceneThreshold ?? 0.3,
    audio: {
      status: probe.hasAudio ? 'present' : 'absent',
      codec: probe.audioCodec,
      channels: probe.audioChannels,
    },
    notes,
  };
}
