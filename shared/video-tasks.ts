/** 普通视频任务（不含人物三视图、不含长视频分镜）的进度投影。 */
export interface VideoTaskAsset {
  id: number;
  kind: string;
  role: string | null;
  status: string;
  url: string | null;
  requestId: string | null;
}

/**
 * 一个版本（一条视频素材）。重试是在这个版本上原地重跑，版本号不变，
 * 上一次的失败原因会被这次重试的结果替换。
 * 失败发生在哪一步，比错误码本身更能说明「还能不能救、要不要花钱重来」。
 */
export interface VideoTaskAttempt {
  id: number;
  status: string;
  createdAt: string;
  /** 这一次是不是拿到了上游任务号（拿到就说明上游受理过）。 */
  requestId: string | null;
  /** 失败的那一次才有：上游或本机给出的原因（已截断）。 */
  error: string | null;
  stage: VideoTaskFailureStage;
  canRetry: boolean;
  retryReason: string;
}

/** 失败停在哪一步：决定「重提会不会重复计费」和「还能不能救回来」。 */
export type VideoTaskFailureStage = 'before_submit' | 'submitting' | 'upstream' | 'download' | 'unknown';

export interface VideoTask {
  id: number;
  /** 用户原稿的首段摘要，列表里只给这一小段，不搬整条提示词。 */
  title: string;
  status: 'processing' | 'completed' | 'failed';
  /** 生成 / 编辑：编辑任务在列表里单独标出来。 */
  mode: string;
  phase: string | null;
  createdAt: string;
  updatedAt: string;
  error: string | null;
  errorCode: string | null;
  errorRetryable: boolean;
  duration: number | null;
  resolution: string | null;
  aspectRatio: string | null;
  /** 本次实际使用的上游（billing forensics），缺失时为空。 */
  upstream: { provider: string | null; model: string | null; baseUrl: string | null } | null;
  assets: VideoTaskAsset[];
  videoCount: number;
  failedCount: number;
  /** 这条记录一共提交过几次（含重提）。 */
  attemptCount: number;
  /** 全部版本的提交明细，最旧的在前。 */
  attempts: VideoTaskAttempt[];
  /** 这条记录当前这次失败停在哪一步；没有失败时为空。 */
  failureStage: VideoTaskFailureStage | null;
  /**
   * 连续几次死在同一个原因上（只看末尾连续失败的那几次）。
   * 到 2 就说明「再点一次也一样」，该改提示词而不是继续重提。
   */
  repeatFailureCount: number;
  /** 本机还有轮询在跑。 */
  active: boolean;
  /** 仍标着进行中，但本机没有轮询、且很久没有更新：多半是重启后丢了。 */
  stalled: boolean;
  /** 上游任务号还在：可以只问一次，不重新提交。 */
  canRecheck: boolean;
  recheckReason: string;
  /**
   * 这次失败卡在上游提交之前（没有可复查的任务号），可以原样重提：
   * 重提会重跑提示词优化并重新提交，不会让同一条视频被计费两次。
   */
  canRetry: boolean;
  retryReason: string;
}

export interface VideoTaskList {
  items: VideoTask[];
  summary: { processing: number; failed: number; completed: number; total: number };
  pagination: { page: number; pageSize: number; total: number; hasMore: boolean };
}

/**
 * 这些失败连「上游到底有没有受理」都不确定：重提有可能为同一条视频付两次钱，
 * 必须先到供应商后台核对任务记录。其余「提交之前就失败」的错误码都可以直接重提。
 */
const RETRY_BLOCKED_ERROR_CODES: readonly string[] = ['VIDEO_SUBMIT_STATE_AMBIGUOUS'];

export function videoTaskRetryBlocked(task: Pick<VideoTask, 'errorCode'>): boolean {
  return task.errorCode != null && RETRY_BLOCKED_ERROR_CODES.includes(task.errorCode);
}

/**
 * 进行中任务停在哪一步。`phase` 是后端每一步真的写进去的，比「进行中」有用得多：
 * 卡在「正在优化提示词」说明还没花上游的钱，卡在「上游正在生成」说明已经在等结果。
 */
const PROCESSING_PHASE_LABELS: Record<string, string> = {
  queued: '已排队',
  optimizing: '正在优化提示词',
  submitting: '正在提交上游',
  generating: '上游正在生成',
  downloading: '正在下载保存',
};

/** 失败停在哪一步：说清楚「会不会重复计费」，也决定该重提还是该改提示词。 */
const FAILURE_STAGE_LABELS: Record<VideoTaskFailureStage, string> = {
  before_submit: '上游提交之前，这一次没有被受理，不会计费',
  submitting: '提交途中，上游有没有受理还不确定',
  upstream: '上游执行阶段，任务号已经存在',
  download: '下载保存阶段，视频可能已经在供应商那边生成',
  unknown: '失败阶段不明',
};

export function videoTaskFailureStageLabel(stage: VideoTaskFailureStage | null): string {
  return stage ? FAILURE_STAGE_LABELS[stage] : FAILURE_STAGE_LABELS.unknown;
}

/** 普通视频任务只有一条上游视频任务，状态文案比三视图简单得多。 */
export function videoTaskStageLabel(
  task: Pick<VideoTask, 'status' | 'active' | 'stalled' | 'videoCount' | 'phase'>,
): string {
  if (task.status === 'completed') return '视频已保存';
  if (task.status === 'failed') return task.videoCount ? '已有视频，这次提交失败' : '上游未完成';
  if (task.stalled) return '可能已中断（本机没有在轮询）';
  const phase = task.phase ? PROCESSING_PHASE_LABELS[task.phase] : null;
  if (phase) return phase;
  if (task.active) return '正在生成视频';
  return '等待处理';
}
