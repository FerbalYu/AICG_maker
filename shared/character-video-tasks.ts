export const CHARACTER_VIDEO_STEPS = [
  { key: 'generating', label: '生成视频' },
  { key: 'downloading', label: '下载视频' },
  { key: 'extracting', label: '提取候选帧' },
  { key: 'selecting', label: '识别与选帧' },
  { key: 'composing', label: '选帧拼图' },
  { key: 'audio', label: '提取声音' },
  { key: 'saving', label: '回填人物' },
] as const;

export type CharacterVideoStep = typeof CHARACTER_VIDEO_STEPS[number]['key'];
export type CharacterVideoStepState = 'done' | 'current' | 'pending' | 'failed' | 'skipped' | 'attention';
export interface CharacterVideoTaskAsset {
  id: number;
  kind: string;
  role: string | null;
  status: string;
  phase: string | null;
  url: string | null;
  requestId: string | null;
}
export interface CharacterVideoTask {
  id: number;
  profileId: string;
  profileName: string;
  status: 'processing' | 'completed' | 'failed';
  stage: string;
  stageInferred: boolean;
  stageSince: string | null;
  createdAt: string;
  updatedAt: string;
  error: string | null;
  /** 归一化后的失败原因，例如 `AUTODL_TASK_CANCELLED` 表示上游已确认取消。 */
  errorCode: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  attachOk: number | null;
  attachMessage: string | null;
  hasAudio: boolean | null;
  /** 生成这条任务时使用的三视图引擎，原地重新生成时沿用。 */
  engine: string;
  /** 候选帧全部为纯黑画面：继续选帧或拼图无法得到三视图。 */
  videoBlack: boolean;
  active: boolean;
  canResume: boolean;
  resumeReason: string;
  /** 上游任务号还在：可以只问一次上游状态，把本地被断网打断的失败接回去。 */
  canRecheck: boolean;
  recheckReason: string;
  /** 任务失败且人物可用：可在当前任务号上按当前人物资料重新生成视频，会产生新的上游费用；原内容会被替换。 */
  canRegenerate: boolean;
  regenerateReason: string;
  assets: CharacterVideoTaskAsset[];
  steps: { key: CharacterVideoStep; label: string; state: CharacterVideoStepState }[];
}
export interface CharacterVideoTaskList {
  items: CharacterVideoTask[];
  summary: { processing: number; failed: number; completed: number; total: number };
  pagination: { page: number; pageSize: number; total: number; hasMore: boolean };
}

export function characterVideoSteps(stage: string, status: CharacterVideoTask['status'], hasAudio: boolean | null, attachOk: number | null): CharacterVideoTask['steps'] {
  const index = CHARACTER_VIDEO_STEPS.findIndex(step => step.key === stage);
  return CHARACTER_VIDEO_STEPS.map((step, position) => {
    let state: CharacterVideoStepState = 'pending';
    if (status === 'completed' || (index >= 0 && position < index)) state = 'done';
    else if (position === index) state = status === 'failed' ? 'failed' : 'current';
    if (step.key === 'audio' && hasAudio === false && (state === 'done' || state === 'current')) state = 'skipped';
    if (step.key === 'saving' && status === 'completed' && attachOk === 0) state = 'attention';
    return { ...step, state };
  });
}
