import type { MvAsrCheck } from './mv-verify.js';

export const MV_VERIFY_MAX_ATTEMPTS = 3;

/** 原子领取一次失败片段的重生成，手动验收和后台轮询只能有一个提交者。 */
export async function claimMvRegeneration(input: {
  jobId: number;
  segmentId: string;
  generationId: number | null;
  attempt: number;
  maxAttempts: number;
  checkJson: string | null;
  run: (sql: string, params: unknown[]) => Promise<{ changes: number }>;
}): Promise<boolean> {
  if (!input.generationId || !input.checkJson) return false;
  const check = JSON.parse(input.checkJson) as MvAsrCheck;
  const limit = Math.min(MV_VERIFY_MAX_ATTEMPTS, Math.max(1, input.maxAttempts));
  if (check.verdict !== 'fail' || check.generation_id !== input.generationId ||
      check.regeneration_requested || Math.max(1, input.attempt) >= limit) return false;
  const result = await input.run(
    `UPDATE mv_segments SET asr_check_json = ?
     WHERE job_id = ? AND segment_id = ? AND generation_id = ?
       AND attempt = ? AND asr_check_json = ?`,
    [JSON.stringify({ ...check, regeneration_requested: true }), input.jobId,
      input.segmentId, input.generationId, input.attempt, input.checkJson],
  );
  return result.changes === 1;
}
