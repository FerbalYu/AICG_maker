import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError } from './errors.js';
import { probeVideo } from './video-observation.js';
import { videoPostProcessEnabled, type VideoPostProcess } from '../shared/video-post-process.js';

const execFileAsync = promisify(execFile);
const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';

/** 时间轴帧率：长视频裁剪与抽帧的网格，也是 24→48 插帧的基准。 */
export const TIMELINE_FPS = 24;
export const FFMPEG_BASE_TIMEOUT_MS = 10 * 60_000;
/**
 * 24→48 的 2× 运动补偿插帧。尾随的 `fps=` 不能省：minterpolate 会丢掉尾部若干帧
 * （本机实测 243 帧→483 帧而非 486，145→287 而非 290），丢掉的部分会让成片比音轨短、
 * 也会触发长视频合成的精确帧数校验。补上 `fps=` 后实测帧数与时长都精确。
 */
export const minterpolateFilter = (outputFps: number) =>
  `minterpolate=fps=${outputFps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,fps=${outputFps}`;
/** 去 AI 图感：轻对比提饱和 + 柔和暗角 + 逐帧胶片颗粒。必须压在插帧之后。 */
export const CINEMA_GRADE_FILTER = 'eq=contrast=1.08:saturation=1.12:gamma=1.0,vignette=angle=PI/7:mode=forward,noise=alls=4:allf=t';

/**
 * 插帧是运动估计，实测约 0.31s/输出帧（768×1344），远比编码昂贵：45 秒成片约 5–6 分钟。
 * 按输出帧数给预算，否则长片会在中途被 10 分钟上限杀掉。`VIDEO_POST_PROCESS_TIMEOUT_MS`
 * 可整体覆盖（毫秒，下限 60 秒）；`LONG_VIDEO_FFMPEG_TIMEOUT_MS` 作为旧名字继续生效。
 */
export function postProcessTimeoutMs(outputFrames: number, interpolated: boolean): number {
  const configured = Number(
    process.env.VIDEO_POST_PROCESS_TIMEOUT_MS || process.env.LONG_VIDEO_FFMPEG_TIMEOUT_MS || '',
  );
  if (Number.isFinite(configured) && configured >= 60_000) return configured;
  if (!interpolated) return FFMPEG_BASE_TIMEOUT_MS;
  return Math.max(FFMPEG_BASE_TIMEOUT_MS, 5 * 60_000 + Math.ceil(outputFrames * 500));
}
/**
 * 只拼滤镜串，不含 `-vf`。长视频合成与普通单条视频的后处理共用这一处，
 * 避免那个关键的 `fps=` 修正在两条链上各写一遍而漂移。
 */
export function postProcessFilters(postProcess: VideoPostProcess): string[] {
  const filters: string[] = [];
  if (postProcess.outputFps !== TIMELINE_FPS) filters.push(minterpolateFilter(postProcess.outputFps));
  if (postProcess.cinemaGrade) filters.push(CINEMA_GRADE_FILTER);
  return filters;
}

export interface PostProcessedVideo {
  /** 实测输出帧率（探针取值，不是请求值）。 */
  outputFps: number;
  seconds: number;
  width: number;
  height: number;
}

/**
 * 对一条已下载的视频应用后处理，另写一个新文件，源文件保留。
 *
 * 音轨是直接复制的，所以视频时长必须与源一致：插帧只改帧率不改时长，一旦真的变了就是
 * 音画错位，宁可判定失败让调用方回退到未处理的源视频，也不发布一条对不上的成片。
 */
export async function postProcessVideo(
  sourcePath: string,
  outputPath: string,
  postProcess: VideoPostProcess,
): Promise<PostProcessedVideo> {
  if (!videoPostProcessEnabled(postProcess)) {
    throw new AppError({ code: 'VIDEO_POST_PROCESS_DISABLED', message: '没有启用任何成片后处理', status: 400 });
  }
  const source = await probeVideo(sourcePath);
  const interpolated = postProcess.outputFps !== TIMELINE_FPS;
  const expectedFrames = Math.max(1, Math.round(source.durationSeconds * postProcess.outputFps));
  try {
    await execFileAsync(
      ffmpegBinary(),
      [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', sourcePath,
        '-vf', postProcessFilters(postProcess).join(','),
        '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p',
        '-c:a', 'copy', '-movflags', '+faststart', outputPath,
      ],
      { windowsHide: true, timeout: postProcessTimeoutMs(expectedFrames, interpolated), maxBuffer: 4 * 1024 * 1024 },
    );
  } catch (error) {
    const cause = error as NodeJS.ErrnoException;
    throw new AppError({
      code: cause.code === 'ENOENT' ? 'VIDEO_POST_PROCESS_FFMPEG_MISSING' : 'VIDEO_POST_PROCESS_FAILED',
      message: cause.code === 'ENOENT' ? '请安装 ffmpeg 或设置 FFMPEG_PATH' : '成片后处理失败，请检查源文件与 ffmpeg',
      status: 500,
    });
  }
  const output = await probeVideo(outputPath);
  if (Math.abs(output.durationSeconds - source.durationSeconds) > 0.05) {
    throw new AppError({
      code: 'VIDEO_POST_PROCESS_DURATION_DRIFT',
      message: `后处理改变了时长（${source.durationSeconds.toFixed(3)}s → ${output.durationSeconds.toFixed(3)}s），已放弃这条成片`,
      status: 500,
    });
  }
  // 只在请求插帧时校验帧率，否则 24→48 若被静默跳过会当成成功发布出去。
  if (interpolated && Math.abs(output.fps - postProcess.outputFps) > 0.5) {
    throw new AppError({
      code: 'VIDEO_POST_PROCESS_FPS_MISMATCH',
      message: `请求插帧到 ${postProcess.outputFps}fps，实测只有 ${output.fps}fps，已放弃这条成片`,
      status: 500,
    });
  }
  return { outputFps: output.fps, seconds: output.durationSeconds, width: output.width, height: output.height };
}
