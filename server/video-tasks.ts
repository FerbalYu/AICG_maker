import type { VideoTask, VideoTaskAttempt, VideoTaskFailureStage, VideoTaskList } from '../shared/video-tasks.js';
import { videoTaskRetryBlocked } from '../shared/video-tasks.js';
import { VIDEO_TURNAROUND_ENGINES } from '../shared/turnaround-engines.js';

interface Dependencies {
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  /** 本机还有没有视频轮询在跑（`inFlightJobs` 里的键）。 */
  isActive(id: number): boolean;
}

interface TaskRow {
  id: number; status: VideoTask['status']; mode: string; phase: string | null;
  createdAt: string; updatedAt: string; error: string | null; errorCode: string | null; errorRetryable: number | null;
  title: string | null; duration: number | null; resolution: string | null; aspectRatio: string | null;
  provider: string | null; model: string | null; baseUrl: string | null;
}
interface AssetRow {
  id: number; generation_id: number; kind: string; role: string | null; status: string;
  phase: string | null; local_path: string | null; request_id: string | null; remoteReady: number;
  createdAt: string | null; error: string | null; errorCode: string | null;
}

/**
 * 普通视频任务 = 视频生成/编辑里除去人物三视图与长视频分镜的那些记录。
 * 长视频由「长视频」页按任务管理，分镜记录留在那儿，不在这里重复出现。
 */
const turnaroundEngineList = VIDEO_TURNAROUND_ENGINES.map(id => `'${id}'`).join(',');
const taskWhere = `g.type='video' AND json_valid(g.meta_json)
  AND COALESCE(json_extract(g.meta_json,'$.character_turnaround_engine'),'') NOT IN (${turnaroundEngineList})
  AND json_extract(g.meta_json,'$.character_profile_id') IS NULL
  AND json_extract(g.meta_json,'$.long_video_job_id') IS NULL
  AND g.archived_at IS NULL`;

/** 专用轻量投影：不读取优化后的完整提示词、人物描述、内联图片或供应商密钥。 */
const columns = `g.id,g.status,g.mode,g.phase,g.created_at AS createdAt,g.updated_at AS updatedAt,
  g.error_message AS error,g.error_code AS errorCode,g.error_retryable AS errorRetryable,
  g.duration,g.resolution,g.aspect_ratio AS aspectRatio,
  substr(COALESCE(NULLIF(TRIM(COALESCE(json_extract(g.meta_json,'$.content_prompt'),'')),''),g.prompt,''),1,180) AS title,
  json_extract(g.meta_json,'$.upstream_request.provider_name') AS provider,
  json_extract(g.meta_json,'$.upstream_request.model') AS model,
  json_extract(g.meta_json,'$.upstream_request.base_url') AS baseUrl`;

/** 超过这个时间还没有任何更新、本机也没有轮询，就如实标成「可能已中断」。 */
const STALL_MS = 3 * 60_000;

function ageMs(value: string) {
  const parsed = Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isFinite(parsed) ? Date.now() - parsed : 0;
}

function clip(value: string | null, limit: number) {
  const text = (value || '').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text || null;
}

/**
 * 一次尝试停在哪一步。有任务号就说明上游受理过；`phase` 还能把「下载失败」和
 * 「上游执行失败」分开——前者视频其实已经生成，值得先复查而不是重新花钱。
 */
function attemptStage(asset: AssetRow, errorCode: string | null): VideoTaskFailureStage {
  if (asset.status !== 'failed') return 'unknown';
  if (asset.phase === 'submitting') return 'submitting';
  if (asset.request_id) return asset.phase === 'downloading' ? 'download' : 'upstream';
  // 提交途中重启：任务号没存下来，但上游可能已经受理，错误码记在记录上。
  if (errorCode === 'VIDEO_SUBMIT_STATE_AMBIGUOUS') return 'submitting';
  return 'before_submit';
}

/** 末尾连续几次失败、且原因一字不差：用来判断「再重提一次会不会只是重复交学费」。 */
function trailingSameFailure(videos: AssetRow[]) {
  const tail = (videos.at(-1)?.error || '').trim();
  let count = 0;
  for (let index = videos.length - 1; index >= 0; index -= 1) {
    const asset = videos[index];
    if (asset.status !== 'failed') break;
    if ((asset.error || '').trim() !== tail) break;
    count += 1;
  }
  return count;
}

export async function listVideoTasks(deps: Dependencies, input: { page?: number; status?: string; query?: string; id?: number } = {}): Promise<VideoTaskList> {
  const page = Math.max(1, input.page || 1);
  const pageSize = 20;
  const filters = [taskWhere];
  const params: unknown[] = [];
  if (input.id != null) { filters.push('g.id=?'); params.push(input.id); }
  if (['processing', 'failed', 'completed'].includes(input.status || '')) { filters.push('g.status=?'); params.push(input.status); }
  if (input.query?.trim()) {
    const query = input.query.trim().replace(/^#/, '');
    filters.push(`(CAST(g.id AS TEXT)=? OR COALESCE(json_extract(g.meta_json,'$.content_prompt'),g.prompt,'') LIKE ? ESCAPE '\\')`);
    params.push(query, `%${query.replace(/[\\%_]/g, '\\$&')}%`);
  }
  const where = filters.join(' AND ');
  const [counts, totals, rows] = await Promise.all([
    deps.all<{ status: string; count: number }>(`SELECT g.status,COUNT(*) AS count FROM generations g WHERE ${taskWhere} GROUP BY g.status`),
    deps.all<{ count: number }>(`SELECT COUNT(*) AS count FROM generations g WHERE ${where}`, params),
    deps.all<TaskRow>(`SELECT ${columns} FROM generations g WHERE ${where}
      ORDER BY CASE g.status WHEN 'processing' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,g.id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize]),
  ]);
  const summary = { processing: 0, failed: 0, completed: 0, total: 0 };
  for (const count of counts) {
    if (count.status === 'processing' || count.status === 'failed' || count.status === 'completed') summary[count.status] = count.count;
    summary.total += count.count;
  }
  const assets = rows.length ? await deps.all<AssetRow>(`SELECT id,generation_id,kind,status,phase,local_path,request_id,remote_url IS NOT NULL AS remoteReady,
    created_at AS createdAt,error_message AS error,error_code AS errorCode,
    CASE WHEN json_valid(input_json) THEN json_extract(input_json,'$.role') END AS role
    FROM media_assets WHERE generation_id IN (${rows.map(() => '?').join(',')}) ORDER BY sort_order,id`, rows.map(row => row.id)) : [];
  const items = rows.map((row): VideoTask => {
    const media = assets.filter(asset => asset.generation_id === row.id);
    const videos = media.filter(asset => asset.kind === 'video');
    const active = deps.isActive(row.id);
    // 本机还在轮询时 `updated_at` 会跟着走；没人轮询又停更三分钟以上才敢说「可能已中断」。
    const stalled = row.status === 'processing' && !active && ageMs(row.updatedAt) > STALL_MS;
    // 只有「还没拿到成品的那个任务号」才值得再问一次上游；已经下载好的视频的任务号问了也白问。
    const pendingRequest = videos.find(asset => asset.request_id && asset.status !== 'ready');
    const requestId = pendingRequest?.request_id || videos.find(asset => asset.request_id)?.request_id || null;
    // 视频已经生成但没落盘、或者本地把这次提交判成失败时，都还能用任务号问一次上游。
    const canRecheck = row.status !== 'completed' && !!pendingRequest;
    // 「过程失败」：上游提交之前就断了（优化没通过、提交请求被拒、拿到任务号前掉线）。
    // 这类失败没有任务号可复查，原样重提也只是重新跑一遍优化与提交，不会重复计费；
    // 一旦还有未完成的上游任务号，就必须先复查，否则可能为同一条视频付两次钱。
    // 唯一例外是「提交途中重启、连上游是否受理都不知道」：那种必须人工核对。
    const ambiguousSubmit = videoTaskRetryBlocked({ errorCode: row.errorCode });
    const canRetry = row.status === 'failed' && !canRecheck && !active && !ambiguousSubmit;
    // 版本历史：一个素材就是一个版本，重试在原地重跑同一个版本，不新增条目。
    const latestFailed = videos.filter(asset => asset.status === 'failed').at(-1);
    const attempts = videos.map((asset): VideoTaskAttempt => {
      const errorCode = asset.errorCode || (asset.id === latestFailed?.id ? row.errorCode : null);
      const blocked = videoTaskRetryBlocked({ errorCode });
      const canRetry = asset.status === 'failed' && !asset.request_id && !active && !blocked;
      return {
        id: asset.id,
        status: asset.status,
        createdAt: asset.createdAt || row.createdAt,
        requestId: asset.request_id,
        error: asset.status === 'failed' ? clip(asset.error, 120) : null,
        stage: attemptStage(asset, errorCode),
        canRetry,
        retryReason: canRetry
          ? '按这个版本保存的提示词和参数重新提交。'
          : blocked ? '提交途中无法确认上游是否已受理，先核对任务记录。'
          : asset.request_id ? '这个版本已有上游任务号，先重新检查上游。'
          : active ? '本机还在处理这条任务，结束后可重试这个版本。'
          : '只有失败的版本才需要重新提交。',
      };
    });
    // 只有「现在这次是失败」才有失败位置；成功之后历史仍留在 attempts 里。
    const failureStage = row.status === 'failed' && latestFailed
      ? attemptStage(latestFailed, row.errorCode)
      : null;
    // 末尾连续几次失败且原因一模一样——到 2 次就说明「再点一次也一样」。
    const repeatFailureCount = trailingSameFailure(videos);
    return {
      id: row.id,
      title: (row.title || '').trim(),
      status: row.status,
      mode: row.mode,
      phase: row.phase,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      error: row.error,
      errorCode: row.errorCode,
      errorRetryable: !!row.errorRetryable,
      duration: row.duration ?? null,
      resolution: row.resolution ?? null,
      aspectRatio: row.aspectRatio ?? null,
      upstream: row.provider || row.model || row.baseUrl
        ? { provider: row.provider, model: row.model, baseUrl: row.baseUrl }
        : null,
      assets: media.map(asset => ({
        id: asset.id, kind: asset.kind, role: asset.role, status: asset.status,
        url: asset.status === 'ready' && asset.local_path
          ? `/media/${asset.local_path.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/')}`
          : null,
        requestId: asset.request_id,
      })),
      videoCount: videos.filter(asset => asset.status === 'ready').length,
      failedCount: media.filter(asset => asset.status === 'failed').length,
      attemptCount: videos.length,
      attempts,
      failureStage,
      repeatFailureCount,
      active,
      stalled,
      canRecheck,
      recheckReason: row.status === 'completed' ? '这条任务已经结束'
        : stalled ? '本机重启或断网后丢了轮询；用上游任务号问一次就能接上，不会重复提交或计费'
        : pendingRequest && active ? '本机正在轮询，点一次会立刻再问上游；不会重复提交或计费'
        : pendingRequest ? '用已保存的上游任务号问一次：已生成会直接下载，仍在跑就继续等，不会重复提交或计费'
        : requestId ? '这次失败发生在上游提交之前（已有视频用的是更早的任务号），没有可复查的任务号，直接重新提交这次任务即可'
        : '这条任务没有保存上游任务号，可以直接重新提交这次任务',
      canRetry,
      retryReason: canRetry
        ? repeatFailureCount >= 2
          ? `这条提示词已经连续 ${repeatFailureCount} 次死在同一个原因上：再点一次多半还是这样，改提示词比继续重提划算。`
          : '这次失败卡在上游提交之前，没有可复查的任务号。重新提交会重跑提示词优化并再次提交；上一次没有被上游受理，不会重复计费。'
        : ambiguousSubmit
          ? '本机在提交途中重启，无法确认上游是否已经受理。先到供应商后台核对任务记录，再决定要不要重提，避免同一条视频被计费两次。'
          : row.status !== 'failed'
          ? '只有失败的任务才需要重新提交'
          : canRecheck
            ? '上游任务号还在：先点「重新检查上游」问一次，仍在跑就直接接上，不必重提、也不会重复计费'
            : '本机还在处理这条任务，等它结束后再重提',
    };
  });
  const total = totals[0]?.count || 0;
  return { items, summary, pagination: { page, pageSize, total, hasMore: page * pageSize < total } };
}
