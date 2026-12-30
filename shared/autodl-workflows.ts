/**
 * AutoDL ComfyUI workflow facts shared by the server adapter and the composer,
 * so the UI can offer exactly what the bound workflow actually accepts.
 *
 * Source of truth: `GET /api/v1/comfyui/workflows/{uuid}` → `input_rules`.
 */

/** 角色动迁替换工作流的目录 id（AutoDL 页面写的是全小写）。 */
export const AUTODL_TITI_WORKFLOW = 'minimax_h3_zm_titi';

/**
 * 提交路径段。AutoDL 的文档与「查看API」示例写的是 `minimax_h3_zm_TiTi`
 * （camel-case），和目录 id 不完全同形；提交时必须用这一份。
 */
export const AUTODL_TITI_WORKFLOW_PATH = 'minimax_h3_zm_TiTi';

/** 大小写不敏感地判断某个模型/工作流 id 是不是 TiTi 角色替换。 */
export function isAutoDlTitiWorkflow(id?: string | null): boolean {
  return (id || '').trim().toLowerCase() === AUTODL_TITI_WORKFLOW;
}

/** 多角色动迁替换工作流的目录 id。 */
export const AUTODL_TITIM_WORKFLOW = 'minimax_h3_zm_titim';

/**
 * 提交路径段。这一条的「查看 API」写的就是全小写 `minimax_h3_zm_titim`；
 * 实测提交路径大小写不敏感（`minimax_h3_zm_TiTiM` 同样能进参数校验），这里按文档用全小写。
 */
export const AUTODL_TITIM_WORKFLOW_PATH = AUTODL_TITIM_WORKFLOW;

/** 大小写不敏感地判断某个模型/工作流 id 是不是 TiTiM 多角色替换。 */
export function isAutoDlTitimWorkflow(id?: string | null): boolean {
  return (id || '').trim().toLowerCase() === AUTODL_TITIM_WORKFLOW;
}

/** TiTi 与 TiTiM 共用同一套「引导视频 + 角色图」编辑提交形态。 */
export function isAutoDlCharacterReplaceWorkflow(id?: string | null): boolean {
  return isAutoDlTitiWorkflow(id) || isAutoDlTitimWorkflow(id);
}

/** TiTiM 最多 9 张角色图（`ref_image_0` … `ref_image_8`）。 */
export const AUTODL_TITIM_MAX_CHARACTER_IMAGES = 9;

/** 动作优化版（官方 INT8 非剪枝权重）：多图多音频契约，含 1:1，prompt 上限 15000。 */
export const AUTODL_ACTION_INT8_WORKFLOW = 'minimax_h3_adl_int8_action';

/**
 * Workflows whose `resolution` enum has no square option.
 *
 * `minimax_h3_803` 更进一步：它连 1:1 的枚举都没有，只有 9:16 / 16:9 两档比例。
 * `minimax_h3_zm_titi` 也只有 `768p(竖)` / `768p(横)` 两档，且没有 480p。
 */
export const AUTODL_WORKFLOWS_WITHOUT_SQUARE: readonly string[] = [
  'minimax_h3_image_audio_to_video_v2_15s',
  'minimax_h3_803',
  'minimax_h3_zm_u30',
  'minimax_h3_zm_nono',
  AUTODL_TITI_WORKFLOW,
  AUTODL_TITIM_WORKFLOW,
];

/** Multi-image/audio workflows: same request contract, different quality/speed. */
export const AUTODL_MULTI_IMAGE_WORKFLOWS: readonly string[] = [
  'minimax_h3_image_audio_to_video_v2_15s',
  'minimax_h3_zm_u08',
  'minimax_h3_zm_u24',
  'minimax_h3_803',
  'minimax_h3_zm_u30',
  'minimax_h3_zm_nono',
  AUTODL_ACTION_INT8_WORKFLOW,
];

/**
 * 多图多音频工作流里，`input_rules` 没有 `seed` 的那几条。
 * 种子由工作流内部决定，请求体不发 `seed`：发一个参数表外的字段可能被判非法。
 */
export const AUTODL_WORKFLOWS_WITHOUT_SEED: readonly string[] = [
  'minimax_h3_zm_nono',
  AUTODL_TITI_WORKFLOW,
  AUTODL_TITIM_WORKFLOW,
];

/**
 * 生成栏「模型」下拉的选项。全部来自真实 `input_rules`，不是按印象编的：
 * - `supportsSeed`：请求体能否锁种子（nono / titi 没有 `seed` 入参）。
 * - `supportsSpeedMode`：是否有「高速 / 高质」开关（只有 803 有 `mode`）。
 * - `supportsSquare`：`resolution` 枚举里有没有 1:1（u30 / nono / 803 / titi 都没有）。
 * - `resolutionTiers`：该工作流的档位，用于切模型时把非法档位落回合法值。
 * - `requiresGuideVideo`：是否需要一段引导视频（TiTi / TiTiM），此时提交走视频编辑。
 * - `maxCharacterImages`：引导视频里能替换的角色数上限（TiTi 只有 1，TiTiM 到 9）。
 */
export interface AutoDlVideoWorkflowChoice {
  id: string;
  label: string;
  detail: string;
  supportsSeed: boolean;
  supportsSpeedMode: boolean;
  supportsSquare: boolean;
  resolutionTiers: readonly string[];
  requiresGuideVideo?: boolean;
  maxCharacterImages?: number;
}

export const AUTODL_VIDEO_WORKFLOW_CHOICES: readonly AutoDlVideoWorkflowChoice[] = [
  {
    id: 'minimax_h3_image_audio_to_video_v2_15s',
    label: '标准 15s',
    detail: '多图多音频基线；480p / 768p 可选，可锁种子',
    supportsSeed: true,
    supportsSpeedMode: false,
    supportsSquare: false,
    resolutionTiers: ['480p', '768p'],
  },
  {
    id: 'minimax_h3_zm_u08',
    label: '高速 u08',
    detail: '少步数换速度；480p / 768p 可选',
    supportsSeed: true,
    supportsSpeedMode: false,
    supportsSquare: true,
    resolutionTiers: ['480p', '768p'],
  },
  {
    id: 'minimax_h3_zm_u24',
    label: '升级 u24',
    detail: '比 u08 多步数，细节更稳；480p / 768p 可选',
    supportsSeed: true,
    supportsSpeedMode: false,
    supportsSquare: true,
    resolutionTiers: ['480p', '768p'],
  },
  {
    id: 'minimax_h3_803',
    label: '画质 803',
    detail: '九图三音画质增强；只有 16:9 与 9:16，可切高速 / 高质',
    supportsSeed: true,
    supportsSpeedMode: true,
    supportsSquare: false,
    resolutionTiers: ['480p', '768p', '1088p', '1440p'],
  },
  {
    id: 'minimax_h3_zm_u30',
    label: '超清 u30',
    detail: '30 步超清画质；480p / 768p 可选，可锁种子',
    supportsSeed: true,
    supportsSpeedMode: false,
    supportsSquare: false,
    resolutionTiers: ['480p', '768p', '960p'],
  },
  {
    id: 'minimax_h3_zm_nono',
    label: '影视 nono',
    detail: '影视观感；480p / 768p 可选，seed 由工作流内部决定',
    supportsSeed: false,
    supportsSpeedMode: false,
    supportsSquare: false,
    resolutionTiers: ['480p', '768p', '960p'],
  },
  {
    id: AUTODL_ACTION_INT8_WORKFLOW,
    label: '动作优化 INT8',
    detail: '官方 INT8 非剪枝权重，大动作更有张力；九图三音，480p / 768p 含 1:1，可锁种子',
    supportsSeed: true,
    supportsSpeedMode: false,
    supportsSquare: true,
    resolutionTiers: ['480p', '768p'],
  },
  {
    id: AUTODL_TITI_WORKFLOW,
    label: '角色替换 TiTi',
    detail: '一张角色图替换引导视频里的角色（动迁）；5–25 秒，只有 768p 横/竖',
    supportsSeed: false,
    supportsSpeedMode: false,
    supportsSquare: false,
    resolutionTiers: ['768p'],
    requiresGuideVideo: true,
    maxCharacterImages: 1,
  },
  {
    id: AUTODL_TITIM_WORKFLOW,
    label: '多角色替换 TiTiM',
    detail: '最多 9 张角色图同时替换引导视频里的多个角色；5–25 秒，只有 768p 横/竖',
    supportsSeed: false,
    supportsSpeedMode: false,
    supportsSquare: false,
    resolutionTiers: ['768p'],
    requiresGuideVideo: true,
    maxCharacterImages: AUTODL_TITIM_MAX_CHARACTER_IMAGES,
  },
];

export function autoDlWorkflowChoice(id?: string | null): AutoDlVideoWorkflowChoice | null {
  const key = (id || '').trim();
  if (!key) return null;
  return AUTODL_VIDEO_WORKFLOW_CHOICES.find((item) => item.id === key) ?? null;
}

export function autoDlSupportsSquare(workflowId?: string | null): boolean {
  const id = (workflowId || '').trim();
  if (!id) return true;
  return !AUTODL_WORKFLOWS_WITHOUT_SQUARE.includes(id);
}

export function autoDlSupportsSeed(workflowId?: string | null): boolean {
  const id = (workflowId || '').trim();
  if (!id) return true;
  return !AUTODL_WORKFLOWS_WITHOUT_SEED.includes(id);
}
