import { characterVideoSteps, type CharacterVideoTask, type CharacterVideoTaskList } from '../shared/character-video-tasks.js';

interface Dependencies {
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  isActive(id: number): boolean;
}
interface TaskRow {
  id: number; status: CharacterVideoTask['status']; phase: string | null;
  createdAt: string; updatedAt: string; error: string | null; errorCode: string | null;
  profileId: string; profileName: string; profileExists: number;
  stage: string | null; failedStage: string | null; stageSince: string | null;
  lastError: string | null; lastErrorAt: string | null;
  attachOk: number | null; attachMessage: string | null; hasAudio: number | null; selectedCount: number | null;
  engine: string | null; blackVideo: number | null; profileArchived: number | null;
}
interface AssetRow {
  id: number; generation_id: number; kind: string; role: string | null; status: string;
  phase: string | null; local_path: string | null; request_id: string | null; remoteReady: number;
}
/**
 * 上游已经确认结束的错误码。带着这类标记还劝用户「再复查一次」只会让他反复点按钮：
 * 上游不会再给出别的结论，正确动作是重新生成。
 */
const UPSTREAM_TERMINAL_CODES = new Set([
  'AUTODL_TASK_CANCELLED', 'AUTODL_WORKFLOW_FAILED',
  'MINIMAX_TASK_CANCELLED', 'MINIMAX_TASK_FAILED', 'APIAW_TASK_FAILED',
]);
const taskWhere = "json_valid(g.meta_json) AND json_extract(g.meta_json,'$.character_turnaround_engine') IN ('h3-video-turnaround','h3-video-turnaround-v2')";
const columns = `g.id,g.status,g.phase,g.created_at AS createdAt,g.updated_at AS updatedAt,g.error_message AS error,g.error_code AS errorCode,
  json_extract(g.meta_json,'$.character_profile_id') AS profileId,
  COALESCE(json_extract(g.meta_json,'$.character_video_profile_snapshot.name'),json_extract(p.payload_json,'$.name'),'未命名人物') AS profileName,
  p.id IS NOT NULL AS profileExists,
  json_extract(g.meta_json,'$.character_video_stage') AS stage,
  json_extract(g.meta_json,'$.character_video_failed_stage') AS failedStage,
  json_extract(g.meta_json,'$.character_video_stage_started_at') AS stageSince,
  json_extract(g.meta_json,'$.character_video_last_error') AS lastError,
  json_extract(g.meta_json,'$.character_video_last_error_at') AS lastErrorAt,
  json_extract(g.meta_json,'$.character_attach_ok') AS attachOk,
  json_extract(g.meta_json,'$.character_attach_message') AS attachMessage,
  COALESCE(json_extract(g.meta_json,'$.character_video_has_audio'),json_extract(g.meta_json,'$.character_video_observation.probe.hasAudio')) AS hasAudio,
  json_array_length(json_extract(g.meta_json,'$.character_video_selection')) AS selectedCount,
  json_extract(g.meta_json,'$.character_turnaround_engine') AS engine,
  json_extract(g.meta_json,'$.character_video_black') AS blackVideo,
  p.archived AS profileArchived`;

/** 专用轻量投影：不读取提示词、人物描述、内联图片或供应商密钥。 */
export async function listCharacterVideoTasks(deps: Dependencies, input: { page?: number; status?: string; query?: string; id?: number } = {}): Promise<CharacterVideoTaskList> {
  const page = Math.max(1, input.page || 1);
  const pageSize = 20;
  const filters = [taskWhere];
  const params: unknown[] = [];
  if (input.id != null) { filters.push('g.id=?'); params.push(input.id); }
  if (['processing', 'failed', 'completed'].includes(input.status || '')) { filters.push('g.status=?'); params.push(input.status); }
  if (input.query?.trim()) {
    filters.push("(CAST(g.id AS TEXT)=? OR COALESCE(json_extract(g.meta_json,'$.character_video_profile_snapshot.name'),json_extract(p.payload_json,'$.name'),'') LIKE ? ESCAPE '\\')");
    const query = input.query.trim().replace(/^#/, '');
    params.push(query, `%${query.replace(/[\\%_]/g, '\\$&')}%`);
  }
  const from = `FROM generations g LEFT JOIN character_profiles p ON p.id=json_extract(g.meta_json,'$.character_profile_id')`;
  const where = filters.join(' AND ');
  const [counts, totals, rows] = await Promise.all([
    deps.all<{ status: string; count: number }>(`SELECT g.status,COUNT(*) AS count FROM generations g WHERE ${taskWhere} GROUP BY g.status`),
    deps.all<{ count: number }>(`SELECT COUNT(*) AS count ${from} WHERE ${where}`, params),
    deps.all<TaskRow>(`SELECT ${columns} ${from} WHERE ${where} ORDER BY CASE g.status WHEN 'processing' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,g.id DESC LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]),
  ]);
  const summary = { processing: 0, failed: 0, completed: 0, total: 0 };
  for (const count of counts) {
    if (count.status === 'processing' || count.status === 'failed' || count.status === 'completed') summary[count.status] = count.count;
    summary.total += count.count;
  }
  const assets = rows.length ? await deps.all<AssetRow>(`SELECT id,generation_id,kind,status,phase,local_path,request_id,remote_url IS NOT NULL AS remoteReady,
    CASE WHEN json_valid(input_json) THEN json_extract(input_json,'$.role') END AS role
    FROM media_assets WHERE generation_id IN (${rows.map(() => '?').join(',')}) ORDER BY sort_order,id`, rows.map(row => row.id)) : [];
  const items = rows.map((row): CharacterVideoTask => {
    const media = assets.filter(asset => asset.generation_id === row.id);
    const video = media.find(asset => asset.kind === 'video');
    const videoReady = video?.status === 'ready' && !!video.local_path;
    const hasRole = (role: string) => media.some(asset => asset.role === role && asset.status === 'ready');
    const inferred = !videoReady ? video?.phase === 'downloading' || video?.remoteReady ? 'downloading' : 'generating'
      : hasRole('four_view_sheet') ? media.filter(asset => asset.kind === 'audio' && asset.status === 'ready').length >= 2 || row.hasAudio === 0 ? 'saving' : 'audio'
      : row.selectedCount ? 'composing' : media.some(asset => asset.role?.startsWith('candidate_frame_')) ? 'selecting' : 'extracting';
    const stageInferred = row.status === 'failed' && (!row.failedStage || row.failedStage === 'waiting');
    const stage = row.status === 'completed' ? 'completed'
      : row.status === 'failed' ? stageInferred ? inferred : row.failedStage!
      : row.stage === 'waiting' ? 'waiting'
      : ['extracting', 'selecting', 'composing', 'audio', 'saving'].includes(row.stage || '') ? row.stage!
      : inferred;
    const active = deps.isActive(row.id);
    const videoBlack = Number(row.blackVideo) === 1;
    /** 上游已经给出终态（例如 #750 的 CANCEL）：没有可接回的结果，只能重新生成。 */
    const upstreamConfirmed = row.status === 'failed' && !!row.errorCode && UPSTREAM_TERMINAL_CODES.has(row.errorCode);
    // 全黑画面无论重跑多少次选帧都得不到三视图，只能重新生成视频，不再提供续跑。
    const canResume = row.status !== 'completed' && !active && !!row.profileExists && !upstreamConfirmed && !videoBlack && !!(videoReady || (video?.request_id && (video.status !== 'failed' || video.remoteReady)));
    // 本地轮询被断网打断时也会把视频标成 failed，但上游任务往往还在跑：
    // 只要任务号还在，就先让用户复查一次上游，而不是让他重新花钱生成。
    // 上游已确认取消/失败时不再给这个按钮，复查只会得到同一个结论。
    const canRecheck = row.status !== 'completed' && !active && !!row.profileExists && !upstreamConfirmed && !videoReady && !!video?.request_id;
    // 上游任务号还在且未确认结束时，原任务可能仍在跑：先复查，别直接重提造成双重计费。
    const upstreamStillPossible = row.status === 'failed' && !!video && !videoReady && !!video.request_id && !upstreamConfirmed;
    const canRegenerate = row.status === 'failed' && !active && !!row.profileExists && !row.profileArchived && !upstreamStillPossible;
    const regenerateReason = row.status === 'completed' ? '处理已完成，无需重新生成'
      : active ? '正在后台处理，等它结束后再决定是否重新生成'
      : !row.profileExists ? '人物已删除，无法重新生成视频'
      : row.profileArchived ? '人物已停用，请先恢复人物再重新生成视频'
      : upstreamStillPossible ? '原视频任务可能仍在上游运行，请先用「重新检查任务进程」确认结束后再重新生成'
      : videoBlack ? '原视频是纯黑画面，重新生成会替换原视频与候选帧，并产生新的上游费用；任务编号不变'
      : '按当前人物资料和同一引擎在这个任务上重新生成视频，会产生新的上游费用；原内容会被替换';
    const resumeReason = row.status === 'completed' ? '处理已结束'
      : active ? '正在后台处理，无需重复续跑；离开页面不会中断任务'
      : !row.profileExists ? '人物已删除，已有素材仍保留，无法回填'
      : upstreamConfirmed ? '上游已确认这条视频任务结束，没有结果可以接回；需要重新生成视频'
      : videoBlack ? '原视频是纯黑画面，继续选帧或拼图不会得到可用三视图，需要重新生成视频'
      : video?.status === 'failed' && !video.remoteReady
        ? video?.request_id ? '本地轮询中断，上游状态未确认；先用「重新检查任务进程」问一次，确认后再续跑' : '原视频生成已失败且没有任务号，此操作不会提交新的视频生成'
      : !videoReady && !video?.request_id ? '等待原视频任务提交；尚无可续查的任务号'
      : videoReady ? '复用已下载视频；重新选帧可能产生分析费用，不会重新生成视频'
      : '续查已有视频任务，下载完成后继续选帧与拼图，不会重新生成视频';
    const recheckReason = row.status === 'completed' ? '处理已结束'
      : active ? '正在后台处理，稍后会自动更新'
      : !row.profileExists ? '人物已删除，结果无法回填'
      : upstreamConfirmed ? '上游已确认这条视频任务结束（取消或失败），没有可接回的结果'
      : !video?.request_id ? '这条任务没有保存上游任务号，只能重新生成视频'
      : '用已保存的上游任务号再问一次：上游仍在跑或已完成都会直接接上，不会重复提交或计费';
    const hasAudio = row.hasAudio == null ? null : !!row.hasAudio;
    return {
      id: row.id, profileId: row.profileId, profileName: row.profileName,
      status: row.status, stage, stageInferred, stageSince: row.stageSince,
      createdAt: row.createdAt, updatedAt: row.updatedAt, error: row.error, errorCode: row.errorCode,
      lastError: row.lastError, lastErrorAt: row.lastErrorAt,
      attachOk: row.attachOk, attachMessage: row.attachMessage, hasAudio, engine: row.engine || '', videoBlack, active, canResume, resumeReason, canRecheck, recheckReason, canRegenerate, regenerateReason,
      assets: media.map(asset => ({ id: asset.id, kind: asset.kind, role: asset.role, status: asset.status, phase: asset.phase,
        url: asset.status === 'ready' && asset.local_path ? `/media/${asset.local_path.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/')}` : null,
        requestId: asset.request_id })),
      steps: characterVideoSteps(stage, row.status, hasAudio, row.attachOk),
    };
  });
  const total = totals[0]?.count || 0;
  return { items, summary, pagination: { page, pageSize, total, hasMore: page * pageSize < total } };
}
