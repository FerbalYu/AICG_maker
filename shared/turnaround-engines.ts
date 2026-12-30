/** 人物原型三视图独立引擎，不跟随普通图片能力绑定。 */
export type TurnaroundEngineDriver = 'openai-image' | 'seedream' | 'gemini' | 'video';
export const VIDEO_TURNAROUND_ENGINE = 'h3-video-turnaround';
/** 第二版视频三视图：三个镜头，每镜上 2/3 全身、下 1/3 头到颈近景。 */
export const VIDEO_TURNAROUND_ENGINE_V2 = 'h3-video-turnaround-v2';
export const VIDEO_TURNAROUND_ENGINES = [VIDEO_TURNAROUND_ENGINE, VIDEO_TURNAROUND_ENGINE_V2] as const;
export const GPT_TURNAROUND_ENGINE = 'gpt-image-2.5-flare';

export interface TurnaroundEngineOption {
  id: string;
  label: string;
  driver: TurnaroundEngineDriver;
  /** 该引擎固定使用的出站模型。 */
  model: string;
  /** 单次消耗提示。只用于界面告知，服务端不据此计价。 */
  cost: string;
  detail: string;
  available: boolean;
  unavailable_reason: string | null;
}

export const DEFAULT_TURNAROUND_ENGINE = VIDEO_TURNAROUND_ENGINE;
export const GEMINI_TURNAROUND_MODELS = ['gemini-3-pro-image', 'gemini-3.1-flash-image'] as const;
export const BUILT_IN_TURNAROUND_ENGINES = [GPT_TURNAROUND_ENGINE, 'seedream-5-pro', ...GEMINI_TURNAROUND_MODELS] as const;

/** 引擎 id 只允许字母、数字、点、下划线与短横线：它会被写进 meta 与界面。 */
export function normalizeTurnaroundEngineId(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isTurnaroundEngineId(value: unknown): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(normalizeTurnaroundEngineId(value));
}
