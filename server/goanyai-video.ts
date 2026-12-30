import { AppError } from './errors.js';
import type { VideoProbe } from './video-observation.js';

/**
 * GoAnyAI（goanyai.com）的 `video_url` 参考视频限制。
 *
 * 来源：模型广场 → 模型详情 →「调用示例 → 参数说明」里的 video_url 表
 * （2026-10-28 抓取）。上游对不合规的文件会直接拒绝，所以在本地先挡一次，
 * 免得用户等到任务跑完才看到一句笼统的失败。
 */
export const GOANYAI_VIDEO_REFERENCE_LIMITS = {
  /** 参考视频最多 3 个（一次请求里本机只送 1 个）。 */
  maxFiles: 3,
  /** 单文件大小上限 50MB。 */
  maxBytes: 50 * 1024 ** 2,
  /** 单段时长 [2, 15] 秒。 */
  minDurationSeconds: 2,
  maxDurationSeconds: 15,
  /** 总时长上限 15 秒。 */
  maxTotalDurationSeconds: 15,
  /** 宽高范围 [256, 5760] px。 */
  minDimension: 256,
  maxDimension: 5760,
  /** 宽高比（宽/高）[0.4, 2.5]。 */
  minAspect: 0.4,
  maxAspect: 2.5,
  /** 帧率 [23.976, 60]。 */
  minFps: 23.976,
  maxFps: 60,
} as const;

/** 允许的容器：MP4（.mp4）、MOV（.mov）。 */
const ALLOWED_CONTAINERS = ['mp4', 'mov', 'qt', 'm4v', '3gp'];
/** 允许的视频编码：H.264/AVC、H.265/HEVC。 */
const ALLOWED_VIDEO_CODECS = ['h264', 'hevc', 'avc', 'h265'];
/** 允许的音频编码：AAC、MP3。 */
const ALLOWED_AUDIO_CODECS = ['aac', 'mp3'];

function fail(code: string, message: string, status = 400): never {
  throw new AppError({ code, message, status, retryable: false });
}

/**
 * 用 ffprobe 读出来的事实对照 GoAnyAI 的 video_url 表格。
 * 只在本地文件与内联 data URI 上做（公网地址由上游自己拉、自己判）。
 */
export function assertGoAnyAiVideoReference(probe: VideoProbe): void {
  const limits = GOANYAI_VIDEO_REFERENCE_LIMITS;
  const label = 'GoAnyAI 参考视频';

  const container = (probe.container || '').toLowerCase();
  const containerOk = ALLOWED_CONTAINERS.some((name) => container.includes(name));
  if (!containerOk) {
    fail(
      'GOANYAI_VIDEO_CONTAINER_UNSUPPORTED',
      `${label}只支持 MP4（.mp4）或 MOV（.mov）容器，当前文件是 ${probe.container || '未知'}`,
    );
  }

  const videoCodec = (probe.videoCodec || '').toLowerCase();
  if (!ALLOWED_VIDEO_CODECS.includes(videoCodec)) {
    fail(
      'GOANYAI_VIDEO_CODEC_UNSUPPORTED',
      `${label}的视频编码只支持 H.264/AVC、H.265/HEVC，当前是 ${probe.videoCodec || '未知'}`,
    );
  }

  if (probe.audioCodec) {
    const audioCodec = probe.audioCodec.toLowerCase();
    if (!ALLOWED_AUDIO_CODECS.includes(audioCodec)) {
      fail(
        'GOANYAI_AUDIO_CODEC_UNSUPPORTED',
        `${label}的音频编码只支持 AAC、MP3，当前是 ${probe.audioCodec}`,
      );
    }
  }

  const duration = probe.durationSeconds;
  if (
    duration < limits.minDurationSeconds ||
    duration > limits.maxDurationSeconds ||
    duration > limits.maxTotalDurationSeconds
  ) {
    fail(
      'GOANYAI_VIDEO_DURATION_UNSUPPORTED',
      `${label}的单段时长要在 ${limits.minDurationSeconds}–${limits.maxDurationSeconds} 秒之间（总时长不超过 ${limits.maxTotalDurationSeconds} 秒），当前是 ${duration} 秒`,
    );
  }

  const { width, height } = probe;
  if (
    width < limits.minDimension ||
    width > limits.maxDimension ||
    height < limits.minDimension ||
    height > limits.maxDimension
  ) {
    fail(
      'GOANYAI_VIDEO_DIMENSION_UNSUPPORTED',
      `${label}的宽高要在 ${limits.minDimension}–${limits.maxDimension} px 之间，当前是 ${width}×${height}`,
    );
  }

  if (width > 0 && height > 0) {
    const aspect = width / height;
    if (aspect < limits.minAspect || aspect > limits.maxAspect) {
      fail(
        'GOANYAI_VIDEO_ASPECT_UNSUPPORTED',
        `${label}的宽高比要在 ${limits.minAspect}–${limits.maxAspect} 之间，当前是 ${aspect.toFixed(2)}`,
      );
    }
  }

  if (probe.fps > 0 && (probe.fps < limits.minFps || probe.fps > limits.maxFps)) {
    fail(
      'GOANYAI_VIDEO_FPS_UNSUPPORTED',
      `${label}的帧率要在 ${limits.minFps}–${limits.maxFps} 之间，当前是 ${probe.fps}`,
    );
  }

  if (probe.sizeBytes > limits.maxBytes) {
    fail(
      'GOANYAI_VIDEO_TOO_LARGE',
      `${label}单文件不能超过 ${Math.round(limits.maxBytes / 1024 ** 2)}MB，当前是 ${Math.round(
        probe.sizeBytes / 1024 ** 2,
      )}MB`,
      413,
    );
  }
}
