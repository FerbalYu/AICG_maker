/**
 * 一个视频任务此刻该轮询哪个上游任务号。
 *
 * request_id 不只存在一处：generations 行记着「当前这一次」的任务号，每一条
 * media_assets 也各自记着自己那一次。新一次提交先把行上的 request_id 置空
 * （resolveGenerationId），等上游受理后才写回，所以「还没有任务号」是提交在途
 * 的正常状态，不是坏数据——不能因此把调用方判成失败。
 */
export type VideoJobTarget =
  /** 轮询这个任务号。 */
  | { kind: 'poll'; requestId: string }
  /** 上游还没受理，没有可轮询的任务号：等下一拍。 */
  | { kind: 'wait' }
  /** 任务已经不在生成中却没有任务号：记录坏了，调用方必须报错。 */
  | { kind: 'missing' };

export interface VideoJobTargetInput {
  /** 调用方直接指定的任务号，优先级最高。 */
  explicitRequestId?: string | null;
  /** 调用方直接指定的素材 id：只有这条素材的任务号算数。 */
  targetedAssetId?: number | null;
  /** 被指定素材上的任务号。 */
  targetedAssetRequestId?: string | null;
  /** generations 行上的任务号。 */
  rowRequestId?: string | null;
  /** generations 行的状态。 */
  generationStatus?: string | null;
  /** 这条记录的媒体素材（只传视频素材）。 */
  videoAssets?: { id: number; request_id?: string | null; sort_order?: number | null }[];
}

export function resolveVideoJobTarget(input: VideoJobTargetInput): VideoJobTarget {
  const explicit = input.explicitRequestId?.trim();
  if (explicit) return { kind: 'poll', requestId: explicit };

  const processing = input.generationStatus === 'processing';

  if (input.targetedAssetId != null) {
    const targeted = input.targetedAssetRequestId?.trim();
    if (targeted) return { kind: 'poll', requestId: targeted };
    return processing ? { kind: 'wait' } : { kind: 'missing' };
  }

  // 最新一次提交才有意义：更早的 take 往往早就完成了，轮询它只会把这条记录
  // 在 completed 和 processing 之间反复拽。
  const videos = [...(input.videoAssets ?? [])].sort(
    (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id,
  );
  const newest = videos[videos.length - 1];
  if (newest) {
    const id = newest.request_id?.trim();
    if (id) return { kind: 'poll', requestId: id };
    // 最新一次还没有任务号：它的提交还在路上。
    return processing ? { kind: 'wait' } : { kind: 'missing' };
  }

  const row = input.rowRequestId?.trim();
  if (row) return { kind: 'poll', requestId: row };
  return processing ? { kind: 'wait' } : { kind: 'missing' };
}
