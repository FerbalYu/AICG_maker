export const STORYBOARD_REFERENCE_ROLES = {
  identity: '身份/外观',
  scene: '场景/空间',
  palette: '色彩/材质',
  composition: '构图',
  motion: '运动机制',
} as const;

export type StoryboardReferenceRole = keyof typeof STORYBOARD_REFERENCE_ROLES;

export interface StoryboardReferenceUse {
  /** One-based image number in this request, never an unrelated file or URL. */
  image: number;
  role: StoryboardReferenceRole;
  use: string;
  avoid: string;
}

export interface StoryboardShot {
  index: number;
  timecode: string;
  duration_sec: number;
  shot_size: string;
  angle: string;
  camera: string;
  start_state: string;
  action: string;
  end_state: string;
  continuity: string;
  sound: string;
  transition: string;
  references?: StoryboardReferenceUse[];
  /** Immutable provenance; output timing may change without rewriting source evidence. */
  source?: {
    run_id: number;
    start_seconds: number;
    end_seconds: number;
    frame_indices: number[];
    boundary: 'certain' | 'uncertain';
  };
}

export interface StoryboardPromptPlan {
  brief: string;
  duration_seconds: number;
  aspect_ratio: string;
  shots: StoryboardShot[];
}

export function formatStoryboardTimecode(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  return `${String(Math.floor(tenths / 600)).padStart(2, '0')}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}

export function formatStoryboardReferences(references: StoryboardReferenceUse[] = []): string {
  return references.map(reference =>
    `图${reference.image}（${STORYBOARD_REFERENCE_ROLES[reference.role]}）：${reference.use}${reference.avoid ? `；不继承：${reference.avoid}` : ''}`,
  ).join('；');
}

/** The prompt and contact sheet read the same ordered, timed shot plan. */
export function compileStoryboardPrompt(plan: StoryboardPromptPlan): string {
  let elapsedTenths = 0;
  const timeline = plan.shots.map(shot => {
    const start = elapsedTenths / 10;
    elapsedTenths += Math.round(shot.duration_sec * 10);
    const references = formatStoryboardReferences(shot.references);
    return [
      `${start}–${elapsedTenths / 10}秒：${shot.shot_size}，${shot.angle}，${shot.camera}。`,
      shot.start_state ? `开始：${shot.start_state}。` : '',
      shot.action,
      shot.end_state ? `结束：${shot.end_state}。` : '',
      shot.continuity ? `连续性：${shot.continuity}。` : '',
      references ? `参考分工：${references}。` : '',
      shot.sound ? `声音：${shot.sound}。` : '',
      shot.transition ? `衔接：${shot.transition}。` : '',
    ].filter(Boolean).join(' ');
  }).join('\n');
  return `生成${plan.duration_seconds}秒、${plan.aspect_ratio}视频。\n${plan.brief.trim()}\n\n时间轴：\n${timeline}`;
}

export function storyboardPlanError(plan: StoryboardPromptPlan): string {
  if (!plan.brief.trim()) return '请填写视觉总述。';
  if (plan.shots.some(shot => !shot.action.trim())) return '请填写每镜动作。';
  if (plan.shots.some(shot => shot.references?.some(reference => !reference.use.trim()))) return '请填写每项参考的借用内容，或移除不使用的参考。';
  if (plan.shots.some(shot => !Number.isFinite(shot.duration_sec) || shot.duration_sec < 0.1 || shot.duration_sec > 30)) return '每镜时长须为 0.1–30 秒。';
  const totalTenths = plan.shots.reduce((sum, shot) => sum + Math.round(shot.duration_sec * 10), 0);
  return totalTenths === plan.duration_seconds * 10 ? '' : `镜头总时长为 ${totalTenths / 10} 秒，请调整为 ${plan.duration_seconds} 秒。`;
}
