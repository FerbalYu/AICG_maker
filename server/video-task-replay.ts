import type { CharacterBinding, CharacterSnapshot } from '../shared/character-profiles.js';
import { VIDEO_TURNAROUND_ENGINES } from '../shared/turnaround-engines.js';
import { AppError } from './errors.js';
import { MV_PRODUCTION_FORMAT } from './mv-production-brief.js';

/** 生成记录里重提需要的那些列（不读 assets、不读上游响应）。 */
export interface ReplayableGenerationRow {
  id: number;
  type: string;
  mode: string;
  prompt: string;
  phase?: string | null;
  aspect_ratio: string | null;
  resolution: string | null;
  duration: number | null;
  pending_prompt?: string | null;
  meta_json: string | null;
  attempt_input_json?: string | null;
  archived_at?: string | null;
}

/** 与 `createVideoGeneration` 的入参同形，只差本次请求的幂等键与限流键。 */
export interface ReplayedVideoSubmit {
  prompt: string;
  generation_id: number;
  mode: 'generate' | 'edit';
  model?: string;
  aspect_ratio?: string;
  resolution?: string;
  duration?: number;
  seed?: number;
  image_url?: string;
  last_frame_url?: string;
  video_url?: string;
  /** TiTiM 的追踪对象（英文检测类型）；没填就不带，上游默认 person。 */
  video_subject_to_replace?: string;
  reference_image_urls: string[];
  reference_audio_urls: string[];
  style_background_reference_index?: number;
  character_context?: { profiles: CharacterSnapshot[]; bindings: CharacterBinding[] };
  regenerate_from_asset_id?: number;
  style_preset?: string;
  post_process_cinema_grade: boolean;
  post_process_output_fps?: number;
  directing_method_preset?: string;
  directing_method_strength?: string;
  directing_method_shot_reconstruction: boolean;
  directing_method_narrative_reconstruction: boolean;
  optimize_prompt: boolean;
  optimize_mode?: string;
  /** 803 的「高速 / 高质」；没选过就不带，上游按高质跑。 */
  speed_mode?: string;
  /** 当时选的最终提示词语言；缺省即 `auto`，与首次提交保持一致。 */
  prompt_language?: string;
  mv_prompt_format?: typeof MV_PRODUCTION_FORMAT;
}

/** 任务进度页「普通视频」那一栏的范围：与 `server/video-tasks.ts` 的 `taskWhere` 一致。 */
export function isOrdinaryVideoTask(row: Pick<ReplayableGenerationRow, 'type' | 'archived_at' | 'meta_json'>) {
  if (row.type !== 'video' || row.archived_at) return false;
  const meta = parseMeta(row.meta_json);
  return !VIDEO_TURNAROUND_ENGINES.includes(meta.character_turnaround_engine as never)
    && meta.character_profile_id == null
    && meta.long_video_job_id == null;
}

function parseMeta(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function text(meta: Record<string, unknown>, key: string) {
  const value = meta[key];
  return typeof value === 'string' ? value.trim() : '';
}

function textList(meta: Record<string, unknown>, key: string) {
  const value = meta[key];
  return Array.isArray(value)
    ? value.map((item) => String(item ?? '').trim()).filter(Boolean)
    : [];
}

function positiveInt(value: unknown) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/**
 * 人物快照是当时冻结的证据，重提必须沿用它，而不是读现在的人物库：
 * 用户可能已经改了人物资料，那时重提就不该悄悄换成新的长相与声音。
 */
function replayCharacters(meta: Record<string, unknown>) {
  const profiles = Array.isArray(meta.character_profiles) ? meta.character_profiles : [];
  const bindings = Array.isArray(meta.character_bindings) ? meta.character_bindings : [];
  const snapshot = (value: unknown): CharacterSnapshot | null => {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!id || !name) return null;
    return {
      id,
      name,
      description: typeof record.description === 'string' ? record.description : '',
      ...(typeof record.imageUrl === 'string' && record.imageUrl ? { imageUrl: record.imageUrl } : {}),
      // 多图档案的快照：整组参考图一起还原，重提不能只剩主视角。
      ...(Array.isArray(record.imageUrls) && record.imageUrls.filter((url): url is string => typeof url === 'string' && !!url).length
        ? { imageUrls: [...new Set(record.imageUrls.filter((url): url is string => typeof url === 'string' && !!url))] }
        : {}),
      ...(typeof record.audioUrl === 'string' && record.audioUrl ? { audioUrl: record.audioUrl } : {}),
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
    };
  };
  const binding = (value: unknown): CharacterBinding | null => {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!id || !name) return null;
    const imageNumbers = Array.isArray(record.imageNumbers)
      ? record.imageNumbers.map((number) => positiveInt(number)).filter((number): number is number => number !== undefined)
      : [];
    return {
      id,
      name,
      ...(positiveInt(record.imageNumber) ? { imageNumber: positiveInt(record.imageNumber) } : {}),
      ...(imageNumbers.length > 1 ? { imageNumbers } : {}),
      ...(positiveInt(record.audioNumber) ? { audioNumber: positiveInt(record.audioNumber) } : {}),
    };
  };
  return {
    profiles: profiles.map(snapshot).filter((item): item is CharacterSnapshot => !!item),
    bindings: bindings.map(binding).filter((item): item is CharacterBinding => !!item),
  };
}

/**
 * 用指定版本保存的入参还原提交内容；旧版本缺少的字段沿用生成记录。
 *
 * 只读用户这一侧的内容：`content_prompt` 是原稿，`optimized_prompt` 是上一轮的产物，
 * 上游任务号、素材占位、错误记录都不参与——重提会重新走一遍优化与提交，而不是把旧结果
 * 再发一次。优化开关读 `requested_optimize_mode`：优化稿被回退时 `optimize_mode` 会被
 * 改写成 null，只看它会把「本来要优化」的重提悄悄降级成不优化。
 */
export function replayVideoSubmitInput(row: ReplayableGenerationRow): ReplayedVideoSubmit {
  const meta = { ...parseMeta(row.meta_json), ...parseMeta(row.attempt_input_json) };
  const prompt =
    text(meta, 'content_prompt') ||
    text(meta, 'original_prompt') ||
    (row.pending_prompt || '').trim() ||
    row.prompt;
  const mode: 'generate' | 'edit' = meta.mode === 'generate' || meta.mode === 'edit'
    ? meta.mode
    : meta.action === 'edit' || row.mode === 'edit' ? 'edit' : 'generate';
  const videoUrl = text(meta, 'video_url');
  if (mode === 'edit' && !videoUrl) {
    throw new AppError({
      code: 'VIDEO_TASK_RETRY_SOURCE_MISSING',
      message: '这条编辑任务没有保存源视频地址，不能原样重提；请回画廊重新选择源视频',
      status: 409,
    });
  }
  const characters = replayCharacters(meta);
  const requestedOptimizeMode = text(meta, 'requested_optimize_mode') || text(meta, 'optimize_mode');
  const outputFps = positiveInt(meta.post_process_output_fps);
  return {
    prompt,
    generation_id: row.id,
    mode,
    model: text(meta, 'model') || undefined,
    aspect_ratio: text(meta, 'aspect_ratio') || row.aspect_ratio || undefined,
    resolution: text(meta, 'resolution') || row.resolution || undefined,
    duration: positiveInt(meta.duration) ?? row.duration ?? undefined,
    seed: positiveInt(meta.seed),
    image_url: text(meta, 'image_url') || undefined,
    last_frame_url: text(meta, 'last_frame_url') || undefined,
    video_url: videoUrl || undefined,
    video_subject_to_replace: text(meta, 'video_subject_to_replace') || undefined,
    reference_image_urls: Array.isArray(meta.style_background_input_reference_image_urls)
      ? textList(meta, 'style_background_input_reference_image_urls')
      : textList(meta, 'reference_image_urls'),
    reference_audio_urls: textList(meta, 'reference_audio_urls'),
    ...(Number.isInteger(meta.style_background_reference_index) && Number(meta.style_background_reference_index) >= 0
      ? { style_background_reference_index: Number(meta.style_background_reference_index) }
      : {}),
    ...(characters.profiles.length
      ? { character_context: { profiles: characters.profiles, bindings: characters.bindings } }
      : {}),
    regenerate_from_asset_id: positiveInt(meta.regenerate_from_asset_id),
    style_preset: text(meta, 'style_preset') || undefined,
    post_process_cinema_grade: meta.post_process_cinema_grade === true,
    post_process_output_fps: outputFps === 24 || outputFps === 48 ? outputFps : undefined,
    directing_method_preset: text(meta, 'directing_method_preset') || undefined,
    directing_method_strength: text(meta, 'directing_method_strength') || undefined,
    directing_method_shot_reconstruction: meta.directing_method_shot_reconstruction !== false,
    directing_method_narrative_reconstruction: meta.directing_method_narrative_reconstruction === true,
    optimize_prompt: requestedOptimizeMode
      ? true
      : meta.requested_optimize_prompt !== false && meta.optimize_prompt !== false,
    optimize_mode: requestedOptimizeMode || undefined,
    prompt_language: text(meta, 'prompt_language') || undefined,
    ...(meta.mv_prompt_format === MV_PRODUCTION_FORMAT ? { mv_prompt_format: MV_PRODUCTION_FORMAT } : {}),
    speed_mode: text(meta, 'video_speed_mode') || undefined,
  };
}
