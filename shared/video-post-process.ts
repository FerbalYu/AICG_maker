/**
 * 本地 ffmpeg 后处理：电影质感与插帧。
 *
 * 长视频合成（server/long-video-media.ts）与普通单条视频的下载落盘
 * （server/index.ts fulfillAssetFromRemote）共用这一份合同与同一组滤镜串。
 * 两处都必须引用这里的定义：滤镜串里的 `fps=` 修正是防止插帧丢帧、音画错位的关键，
 * 各写一份必然漂移。
 *
 * 与 `LongVideoDirection.stylePreset` / 普通视频的 `style_preset`（镜头质感）是两件事：
 * 那个进提示词、影响生成；这里只作用于已生成的画面，不改提示词、不重新生成、不产生上游费用。
 */
export interface VideoPostProcess {
  /** 电影质感：轻对比提饱和 + 柔和暗角 + 逐帧胶片颗粒，用来削弱 AI 生成图感。 */
  cinemaGrade: boolean;
  /**
   * 输出帧率。24 为原生帧率、不插帧；48 为 24×2 插帧。
   * 只允许 24/48：48 是 24 的整数倍，帧数与时长都精确，不必放宽长视频合成的精确帧数保证。
   */
  outputFps: 24 | 48;
}
export const VIDEO_POST_PROCESS_OFF: VideoPostProcess = { cinemaGrade: false, outputFps: 24 };
export const VIDEO_POST_PROCESS_DEFAULT: VideoPostProcess = { cinemaGrade: false, outputFps: 48 };
/** 读取已存记录用：缺省、旧任务或字段损坏一律按关闭处理，不抛错。 */
export function resolveVideoPostProcess(value: unknown): VideoPostProcess {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...VIDEO_POST_PROCESS_OFF };
  const input = value as Record<string, unknown>;
  return { cinemaGrade: input.cinemaGrade === true, outputFps: input.outputFps === 48 ? 48 : 24 };
}
/** 入参校验用：字段存在但类型不对时直接拒绝，不静默降级成关闭。 */
export function validateVideoPostProcess(value: unknown): VideoPostProcess {
  if (value === undefined || value === null) return { ...VIDEO_POST_PROCESS_DEFAULT };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('成片后处理设置格式无效');
  const input = value as Record<string, unknown>;
  const cinemaGrade = input.cinemaGrade === undefined ? false : input.cinemaGrade;
  const outputFps = input.outputFps === undefined ? VIDEO_POST_PROCESS_DEFAULT.outputFps : input.outputFps;
  if (typeof cinemaGrade !== 'boolean') throw new Error('电影质感开关必须是布尔值');
  if (outputFps !== 24 && outputFps !== 48) throw new Error('插帧输出帧率只能是 24 或 48');
  return { cinemaGrade, outputFps };
}
/** 两项都关时不必跑 ffmpeg，也就没有额外的耗时与体积代价。 */
export function videoPostProcessEnabled(value: VideoPostProcess): boolean {
  return value.cinemaGrade || value.outputFps !== 24;
}
export function videoPostProcessSummary(value: VideoPostProcess): string {
  const parts: string[] = [];
  if (value.cinemaGrade) parts.push('电影质感');
  if (value.outputFps !== 24) parts.push(`插帧 ${value.outputFps}fps`);
  return parts.length ? parts.join(' · ') : '无';
}
