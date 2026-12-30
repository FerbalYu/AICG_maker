import type {
  DirectingMethodStrength,
  GenerationResponse,
  GenerationType,
  MediaAsset,
  PromptOptimizeMode,
  VideoGenerateInput,
} from '../../api';

export type SubmitIntent = 'generate' | 'edit' | 'redo';
export type AutoDlVideoMode = 'text' | 'frames' | 'multi' | 'titi';
export type VideoInputStrategy = 'reference' | 'replay';

export type LocalZImageLoraInput = { path: string; strength: string };

// AutoDL H3 accepts 1–15 whole seconds; the server rejects anything else.
export const VIDEO_DURATION_MIN = 1;
export const VIDEO_DURATION_MAX = 15;
// GoAnyAI 的文档枚举是 4–30 秒的整数。
export const GOANYAI_DURATION_MIN = 4;
export const GOANYAI_DURATION_MAX = 30;

export function clampVideoDuration(
  raw: string | number,
  fallback: number,
  min = VIDEO_DURATION_MIN,
  max = VIDEO_DURATION_MAX,
): number {
  const text = String(raw).trim();
  const value = Math.round(Number(text));
  if (!text || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export type VideoReplayInput = Pick<
  VideoGenerateInput,
  | 'mode'
  | 'aspect_ratio'
  | 'resolution'
  | 'duration'
  | 'seed'
  | 'image_url'
  | 'last_frame_url'
  | 'reference_image_urls'
  | 'reference_audio_urls'
  | 'style_background_reference_index'
  | 'video_url'
  | 'video_subject_to_replace'
  | 'style_preset'
  | 'prompt_language'
  | 'directing_method_preset'
  | 'directing_method_strength'
  | 'directing_method_shot_reconstruction'
  | 'directing_method_narrative_reconstruction'
  | 'model'
  | 'speed_mode'
> & { usesCharacterProfiles?: boolean };

export interface ImageReplayInput {
  image_url?: string;
  resolution?: string;
  aspect_ratio?: string;
  optimize_prompt?: boolean;
  assetId?: number;
}

export interface ComposerProps {
  onCreated?: (item: GenerationResponse) => void;
  onUpdated?: (item: GenerationResponse) => void;
  /** Fired immediately on submit so detail thumbs can show placeholders. */
  onGeneratingStart?: (info: {
    kind: GenerationType;
    count: number;
    prompt: string;
    mode: 'generate' | 'edit';
  }) => void;
  /** Prefill prompt (editable). */
  initialPrompt?: string;
  defaultType?: GenerationType;
  /** Detail-page context: image edit / image-to-video based on active asset. */
  sourceAsset?: MediaAsset | null;
  /** Saved inputs used to rerun the selected video without treating its output as a new source. */
  videoReplayInput?: VideoReplayInput | null;
  /** A failed image still has its original edit input and output settings. */
  imageReplayInput?: ImageReplayInput | null;
  /** When set, all outputs append to this generation id. */
  generationId?: number;
  compact?: boolean;
  /** 「续写视频」装填：原视频素材 + 末秒 12 帧分镜图进补充图片，并打上续写文字合同标记。 */
  continuationDraft?: {
    key: string;
    referenceImageUrls: string[];
    referenceAudioUrls: string[];
    /** 补充图片里末秒 12 帧分镜图的 URL，用于在提示词内标注 <Picture K>。 */
    sheetUrl: string;
  } | null;
}

/**
 * 「优化提示词」的默认值按输出类型分：图片默认**不**优化（提示词原样送去出图），
 * 视频默认优化（H3 结构改写是视频质量的基础）。用户手动改过的那次提交仍然
 * 按记录里保存的值回放（见 imageReplayInput / videoReplayInput）。
 */
export const defaultOptimizePrompt = (type: GenerationType) => type === 'video';

export const IMAGE_RESOLUTIONS = ['1k', '2k'];

export const IMAGE_RATIOS = [
  { value: '2:3', label: '2:3 高' },
  { value: '3:2', label: '3:2 宽' },
  { value: '1:1', label: '1:1 正方形' },
  { value: '9:16', label: '9:16 垂直' },
  { value: '16:9', label: '16:9 宽屏' },
  { value: 'auto', label: 'auto' },
];

export const VIDEO_RATIOS = [
  { value: '16:9', label: '16:9 宽屏' },
  { value: '9:16', label: '9:16 垂直' },
  { value: '1:1', label: '1:1 正方形' },
  { value: '2:3', label: '2:3 高' },
  { value: '3:2', label: '3:2 宽' },
  { value: '4:3', label: '4:3' },
  { value: '3:4', label: '3:4' },
];

export const STORYBOARD_TECHNIQUES = [
  {
    value: 'graphic', label: 'AE / MG 图形包装',
    summary: '遮罩揭示、分层视差、版面重组；让图形本身运动，默认使用这套底稿。',
    instruction: '采用Motion Design / Motion Graphics图形包装，把参考主体作为清晰原画图层。主体身份或产品结构保留，围绕它设计有明显变化的版面：轮廓抽出平行线带沿对角展开，斜切色块作为遮罩揭示下一版，前景、主体、背景错速滑移形成2.5D视差，最后各层沿路径聚拢成完整主视觉。固定机位也要有图形主事件，不能整片只做轻微浮动、旋转、扫光。不编造文字。',
  },
  {
    value: 'zine', label: 'zine / halftone 复印拼贴',
    summary: '粗糙复印纸、撕边切片、半色调点阵、套色偏移和拍点硬切。',
    instruction: '采用zine / cutout collage / halftone / print misregistration复古印刷拼贴。把原画背景裁成白色撕边纸片，错峰滑开露出粗糙黑纸底；阴影铺密集黑点，亮部点距拉大；从参考图选一强调色色版，横向错开几像素，黑白主版保持清楚，鼓点落下时色版扣齐。纸片、色版和前景纸带围绕同一主事件同步运动，纸带擦过成为下一版面遮罩，最后原画切片重组为KV。不把真人身体或产品实体切碎，不新增未指定文字。',
  },
  {
    value: 'procedural', label: 'TouchDesigner 黑白分形音画',
    summary: '镜像线网随节拍开合、扭转；椭圆连续变成X形和放射棱线。',
    instruction: '采用TouchDesigner风格的audio-reactive procedural motion。参考图轮廓只是可变母形，不作为不可变实体；黑白灰细密线条和半透明网格严格左右镜像。低频重拍向外开合、拍间聚拢，圆润四向椭圆连续挤压为尖锐X形与放射棱线，线条沿原路径恢复。固定机位，连续形变不切镜；结尾形态、位置和相位回到开场形成循环。无彩色、无文字，不声称已分析未提供的音乐或实际运行软件。',
  },
  {
    value: 'liquid', label: 'C4D 流体 / 膜面材质广告',
    summary: '液滴、张力膜、曲面高光与材质变化，保留参考主体真实结构。',
    instruction: '采用Cinema 4D风格的liquid morph / fluid surface材质广告。锁定参考主体真实结构与可确认标志；让周围的液滴或透明薄膜承担变化：液滴拉成长带，具有表面张力的薄膜沿主体曲面贴合，曲面高光随膜面移动，波纹从接触点向外传播，再连续收拢而非硬切换物。主体与流体有明确遮挡和反射关系，最终液膜退开呈现干净主视觉。不要仅做产品转台，不把真实容器改形或臆造不可见结构。',
  },
  {
    value: 'ui', label: 'UI 交互 / FUI 空间追踪',
    summary: '明确操作触发反馈；界面层级、物体锚点和遮挡关系保持连续。',
    instruction: '采用UI motion / FUI tracking视觉语法。按参考图实际内容选择屏幕界面或现实锚定界面，明确一次点击、拖动或凝视触发，再表现图形展开、状态变化和操作完成。屏幕UI写控件进入路径与反馈，现实FUI卡片锁在目标物角点，随透视缩放并被实物遮挡。镜头不是被动拍一张海报，不能用漂浮HUD代替交互。只使用用户提供或图片可确认的准确文字，其他反馈用图标和几何形。',
  },
  {
    value: 'mixed', label: '实拍 + 蜡笔手绘叠加',
    summary: '摄影底层保留；逐笔生长、笔触微抖和与真实物体的前后遮挡。',
    instruction: '采用live-action + hand-drawn / mixed-media合成。保留参考实景或主体的真实摄影纹理，从一条手绘线开始逐笔生长，蜡笔纹理与轻微逐帧抖动可见；线条连续变成少数图形，沿真实表面移动并被实物正确遮挡，接触实物时触发下一形态。变化有共同的笔触与运动方向，最后收回线条或留下明确小图形。不要把整个环境重绘成统一CG，不强加剧情冲突。',
  },
  { value: 'auto', label: '按图片自动构思', summary: '不使用技法底稿，由图片与创作要求决定；当前模型可能偏保守。', instruction: '' },
];

export const OPTIMIZE_MODE_LABELS: Record<PromptOptimizeMode, string> = {
  h3_context_ir: '官方 H3',
  h3_style: '模仿 H3',
  legacy: '旧版优化',
};

export const DIRECTING_STRENGTH_LABELS: Record<DirectingMethodStrength, string> = {
  light: '轻',
  medium: '中',
  strong: '强',
};

export type SelectablePromptOptimizeMode = Exclude<PromptOptimizeMode, 'h3_context_ir'>;

export const MAX_REFERENCE_BYTES = 25 * 1024 * 1024;

export function assetUrl(asset?: MediaAsset | null) {
  if (!asset) return '';
  // Prefer local result_url: server can convert /media/* to base64 for xAI.
  // Fall back to remote_url when local is missing.
  return asset.result_url || asset.remote_url || '';
}

export function probeUrl(asset?: MediaAsset | null) {
  if (!asset) return '';
  return asset.result_url || asset.remote_url || '';
}

/**
 * Media dimensions do not change for a given URL, so remembering the detected
 * ratio keeps an unrelated re-render (e.g. a polling tick) from re-decoding the
 * source and resetting the aspect controls.
 */
export const sourceRatioCache = new Map<string, string>();

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to read file'));
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function parseRatio(value: string): number | null {
  const m = value.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!w || !h) return null;
  return w / h;
}

export function normalizeLoraPath(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('“') && trimmed.endsWith('”')) ||
    (trimmed.startsWith('‘') && trimmed.endsWith('’'))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/** Pick closest supported ratio for a given width/height. */
export function nearestRatio(width: number, height: number, candidates: { value: string }[]): string {
  if (!width || !height) return candidates[0]?.value || '16:9';
  const target = width / height;
  let best = candidates[0]?.value || '16:9';
  let bestScore = Number.POSITIVE_INFINITY;
  for (const c of candidates) {
    const r = parseRatio(c.value);
    if (r == null) continue;
    const score = Math.abs(Math.log(r / target));
    if (score < bestScore) {
      bestScore = score;
      best = c.value;
    }
  }
  return best;
}

export function loadImageSize(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    if (!url || url.startsWith('data:')) {
      // data URLs still work with Image(), continue
    }
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
      });
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

export function loadVideoSize(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      resolve({
        width: video.videoWidth,
        height: video.videoHeight,
      });
      video.src = '';
    };
    video.onerror = () => resolve(null);
    video.src = url;
  });
}

export function waitForVideoMetadata(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      resolve();
      return;
    }
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('参考视频无法读取，请确认本地视频仍然存在'));
  });
}

export function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && Math.abs(video.currentTime - time) < 0.001) {
      resolve();
      return;
    }
    const timeout = window.setTimeout(() => reject(new Error('参考视频抽帧超时，请重试')), 10_000);
    video.onseeked = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    video.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error('参考视频抽帧失败，请确认视频可以正常播放'));
    };
    video.currentTime = time;
  });
}

export function formatContactSheetTime(seconds: number): string {
  const safeSeconds = Math.max(0, seconds);
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = safeSeconds - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${remainder.toFixed(1).padStart(4, '0')}`;
}

export async function extractVideoReferenceFrames(
  url: string,
  mode: 'frames' | 'multi',
): Promise<{ urls: string[]; times: number[]; width: number; height: number }> {
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.crossOrigin = 'anonymous';
  video.src = url;
  await waitForVideoMetadata(video);

  const duration = Number(video.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('参考视频缺少有效时长，无法提取图片');
  }

  const edgeInset = Math.min(0.12, duration / 20);
  const start = Math.min(edgeInset, duration / 2);
  const end = Math.max(start, duration - edgeInset);
  const count = mode === 'frames' ? 2 : Math.min(9, Math.max(3, Math.ceil(duration / 2) + 1));
  const times = Array.from({ length: count }, (_value, index) => {
    if (count === 1) return start;
    return start + ((end - start) * index) / (count - 1);
  });

  const sourceWidth = video.videoWidth || 960;
  const sourceHeight = video.videoHeight || 540;
  const maxCellEdge = mode === 'multi' ? 420 : 960;
  const scale = Math.min(1, maxCellEdge / Math.max(sourceWidth, sourceHeight));
  const cellWidth = Math.max(2, Math.round(sourceWidth * scale));
  const cellHeight = Math.max(2, Math.round(sourceHeight * scale));
  const gridColumns = mode === 'multi' ? (count === 4 ? 2 : Math.min(3, count)) : 1;
  const gridRows = mode === 'multi' ? Math.ceil(count / gridColumns) : 1;
  const canvas = document.createElement('canvas');
  canvas.width = cellWidth * gridColumns;
  canvas.height = cellHeight * gridRows;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('浏览器无法创建视频抽帧画布');

  const urls: string[] = [];
  try {
    if (mode === 'frames') {
      for (const time of times) {
        await seekVideo(video, time);
        context.drawImage(video, 0, 0, cellWidth, cellHeight);
        urls.push(canvas.toDataURL('image/jpeg', 0.88));
      }
    } else {
      context.fillStyle = '#111';
      context.fillRect(0, 0, canvas.width, canvas.height);
      const fontSize = Math.max(14, Math.min(24, Math.round(Math.min(cellWidth, cellHeight) * 0.08)));
      context.font = `600 ${fontSize}px system-ui, sans-serif`;
      context.textBaseline = 'middle';

      for (const [index, time] of times.entries()) {
        await seekVideo(video, time);
        const x = (index % gridColumns) * cellWidth;
        const y = Math.floor(index / gridColumns) * cellHeight;
        context.drawImage(video, x, y, cellWidth, cellHeight);

        const label = `${index + 1} · ${formatContactSheetTime(time)}`;
        const padX = Math.max(7, Math.round(fontSize * 0.45));
        const padY = Math.max(5, Math.round(fontSize * 0.3));
        const labelWidth = context.measureText(label).width + padX * 2;
        const labelHeight = fontSize + padY * 2;
        const labelX = x + Math.max(6, Math.round(fontSize * 0.35));
        const labelY = y + Math.max(6, Math.round(fontSize * 0.35));
        context.fillStyle = 'rgba(0, 0, 0, 0.76)';
        context.fillRect(labelX, labelY, labelWidth, labelHeight);
        context.fillStyle = '#fff';
        context.fillText(label, labelX + padX, labelY + labelHeight / 2);

        context.strokeStyle = 'rgba(255, 255, 255, 0.65)';
        context.lineWidth = Math.max(1, Math.round(scale));
        context.strokeRect(x + 0.5, y + 0.5, cellWidth - 1, cellHeight - 1);
      }

      urls.push(canvas.toDataURL('image/jpeg', 0.9));
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'SecurityError') {
      throw new Error('视频来源不允许浏览器读取画面，请先使用已下载的本地视频');
    }
    throw error;
  } finally {
    video.removeAttribute('src');
    video.load();
  }

  return { urls, times, width: sourceWidth, height: sourceHeight };
}
