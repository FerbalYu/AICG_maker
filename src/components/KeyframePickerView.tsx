import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertCircle,
  Check,
  DiamondPlus,
  Download,
  Image as ImageIcon,
  Info,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  buildStoreZip,
  formatKeyframeTimecode,
  keyframeFileName,
  keyframeZipName,
  type StoreZipEntry,
} from '../../shared/keyframe-export';
import './KeyframePickerView.css';

const TIMELINE_HEIGHT = 156;
const RULER_HEIGHT = 32;
const STRIP_TOP = 40;
const STRIP_BOTTOM = 14;
const MIN_THUMBS = 6;
const MAX_THUMBS = 16;
const THUMB_SLOT_PX = 92;
const SEEK_STEP_SECONDS = 0.1;
const DUPLICATE_EPSILON = 0.025;

interface SourceVideo {
  file: File;
  url: string;
}

interface VideoMeta {
  duration: number;
  width: number;
  height: number;
}

interface KeyframeFrame {
  id: string;
  time: number;
  blob: Blob;
  url: string;
  width: number;
  height: number;
}

type Phase = 'idle' | 'loading' | 'ready' | 'error';
type ThumbStatus = 'idle' | 'extracting' | 'ready' | 'error';

/** 人物建档的选帧模式：外部传入本地视频，选中帧的时间点交回建档流程。 */
export interface KeyframePickerSelection {
  file: File;
  active: boolean;
  busy?: boolean;
  error?: string;
  candidates?: Array<{ ptsSeconds: number }>;
  maxFrames?: number;
  onSubmit(times: number[]): void;
  onExit(): void;
  onSelectionChange?(times: number[]): void;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function isVideoFile(file: File) {
  return file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i.test(file.name);
}

function videoDecodeMessage(video: HTMLVideoElement) {
  const code = video.error?.code;
  if (code === 3) return '浏览器无法解码这个视频，请换用 H.264 MP4 或 WebM。';
  if (code === 4) return '浏览器不支持这个视频格式，请换用 H.264 MP4 或 WebM。';
  if (code === 2) return '读取视频失败，请重新选择文件。';
  return '无法读取这段视频，请重新选择文件。';
}

function roundRectPath(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

function drawCover(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  if (!sourceWidth || !sourceHeight || width <= 0 || height <= 0) return;
  const scale = Math.max(width / sourceWidth, height / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  context.drawImage(source, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight);
}

function timelineStep(duration: number, pixels: number) {
  const targetCount = Math.max(4, Math.min(10, Math.floor(pixels / 110)));
  const raw = duration / Math.max(1, targetCount - 1);
  const nice = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  return nice.find((value) => value >= raw) ?? 3600;
}

function tickLabel(seconds: number, step: number) {
  const minutes = Math.floor(seconds / 60);
  if (step < 1) {
    const precision = step < 0.1 ? 2 : 1;
    return `${String(minutes).padStart(2, '0')}:${(seconds - minutes * 60).toFixed(precision).padStart(precision + 3, '0')}`;
  }
  return formatKeyframeTimecode(seconds, false);
}

function waitForLoadedData(video: HTMLVideoElement, signal: AbortSignal, timeoutMs = 15_000) {
  return new Promise<void>((resolve, reject) => {
    if (video.readyState >= 2) {
      resolve();
      return;
    }
    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onReady = () => finish();
    const onError = () => finish(new Error('视频读取失败'));
    const onAbort = () => finish(new Error('已取消'));
    const timer = window.setTimeout(() => finish(new Error('视频加载超时')), timeoutMs);
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('error', onError);
    signal.addEventListener('abort', onAbort);
  });
}

function seekVideoTo(
  video: HTMLVideoElement,
  time: number,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
) {
  return new Promise<void>((resolve, reject) => {
    const signal = options.signal;
    if (signal?.aborted) {
      reject(new Error('已取消'));
      return;
    }
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : time;
    const target = clamp(time, 0, Math.max(0, duration - 0.001));
    if (Math.abs(video.currentTime - target) <= 0.0005 && video.readyState >= 2) {
      resolve();
      return;
    }
    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onSeeked = () => finish();
    const onError = () => finish(new Error('视频定位失败'));
    const onAbort = () => finish(new Error('已取消'));
    const timer = window.setTimeout(() => finish(new Error('视频定位超时')), options.timeoutMs ?? 10_000);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort);
    try {
      video.currentTime = target;
    } catch {
      finish(new Error('视频定位失败'));
    }
  });
}

async function settleVideoFrame(video: HTMLVideoElement, time: number) {
  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : time;
  const target = clamp(time, 0, Math.max(0, duration - 0.001));
  await seekVideoTo(video, target);
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
  });
  return clamp(Number.isFinite(video.currentTime) ? video.currentTime : target, 0, Math.max(0, duration - 0.001));
}

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 本地关键帧选择页：视频只在浏览器内用 object URL 解码，不上传。
 * Canvas 时间轴负责缩略帧、刻度、悬停时间、已选标记与播放头。
 */
export function KeyframePickerView({ onBack, selection }: { onBack(): void; selection?: KeyframePickerSelection }) {
  const selecting = Boolean(selection);
  const selectionFile = selection?.file;
  const selectionActive = selection?.active;
  const maxFrames = selection?.maxFrames ?? Number.POSITIVE_INFINITY;
  const [source, setSource] = useState<SourceVideo | null>(null);
  const [phase, setPhase] = useState<Phase>(selection ? 'loading' : 'idle');
  const [error, setError] = useState('');
  const [meta, setMeta] = useState<VideoMeta | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [timelineWidth, setTimelineWidth] = useState(0);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [thumbsVersion, setThumbsVersion] = useState(0);
  const [thumbState, setThumbState] = useState<{ status: ThumbStatus; done: number; total: number }>({
    status: 'idle',
    done: 0,
    total: 0,
  });
  const [frames, setFrames] = useState<KeyframeFrame[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const timelineRef = useRef<HTMLCanvasElement>(null);
  const timelineWrapRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const thumbsRef = useRef<(HTMLCanvasElement | null)[]>([]);
  const framesRef = useRef<KeyframeFrame[]>([]);
  const frameUrlsRef = useRef<Set<string>>(new Set());
  const sourceUrlRef = useRef('');
  const dragDepthRef = useRef(0);
  const scrubbingRef = useRef(false);
  const resumeAfterScrubRef = useRef(false);
  const autoLoadedRef = useRef<File | null>(null);
  const selectionChangeRef = useRef(selection?.onSelectionChange);
  selectionChangeRef.current = selection?.onSelectionChange;

  useEffect(() => {
    const frameUrls = frameUrlsRef.current;
    return () => {
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      sourceUrlRef.current = '';
      for (const url of frameUrls) URL.revokeObjectURL(url);
      frameUrls.clear();
      autoLoadedRef.current = null;
    };
  }, []);

  const commitFrames = (next: KeyframeFrame[]) => {
    framesRef.current = next;
    setFrames(next);
  };

  const clearSelected = () => {
    for (const frame of framesRef.current) {
      URL.revokeObjectURL(frame.url);
      frameUrlsRef.current.delete(frame.url);
    }
    commitFrames([]);
    setExportStatus(null);
  };

  const selectFile = (candidate: File | null | undefined) => {
    if (!candidate) return;
    if (!isVideoFile(candidate)) {
      setError('请选择视频文件。');
      return;
    }
    if (framesRef.current.length > 0 && !window.confirm(`更换视频将清空已选的 ${framesRef.current.length} 帧，是否继续？`)) {
      return;
    }
    videoRef.current?.pause();
    clearSelected();
    const nextUrl = URL.createObjectURL(candidate);
    const previousUrl = sourceUrlRef.current;
    sourceUrlRef.current = nextUrl;
    setSource({ file: candidate, url: nextUrl });
    if (previousUrl) window.setTimeout(() => URL.revokeObjectURL(previousUrl), 0);
    thumbsRef.current = [];
    setThumbsVersion(0);
    setThumbState({ status: 'idle', done: 0, total: 0 });
    setMeta(null);
    setPhase('loading');
    setError('');
    setPlaying(false);
    setCurrentTime(0);
    setHoverTime(null);
    setCapturing(false);
    setExporting(false);
  };

  useEffect(() => {
    if (!selectionFile || autoLoadedRef.current === selectionFile) return;
    autoLoadedRef.current = selectionFile;
    selectFile(selectionFile);
  }, [selectionFile]);

  useEffect(() => {
    if (selecting && !selectionActive) videoRef.current?.pause();
  }, [selecting, selectionActive]);

  useEffect(() => {
    if (!selecting) return;
    selectionChangeRef.current?.(frames.map((frame) => Number(frame.time.toFixed(3))));
  }, [frames, selecting]);

  const duration = meta?.duration ?? 0;
  const thumbCount = Math.max(
    MIN_THUMBS,
    Math.min(MAX_THUMBS, Math.round((timelineWidth || 720) / THUMB_SLOT_PX)),
  );
  const hasTimelineLayout = timelineWidth > 0;

  const syncMeta = () => {
    const video = videoRef.current;
    if (!video) return false;
    const nextDuration = video.duration;
    const nextWidth = video.videoWidth;
    const nextHeight = video.videoHeight;
    if (!Number.isFinite(nextDuration) || nextDuration <= 0 || !nextWidth || !nextHeight) return false;
    setMeta((previous) =>
      previous &&
      previous.duration === nextDuration &&
      previous.width === nextWidth &&
      previous.height === nextHeight
        ? previous
        : { duration: nextDuration, width: nextWidth, height: nextHeight },
    );
    return true;
  };

  const handleLoadedMetadata = () => {
    if (!syncMeta()) {
      setPhase('error');
      setError('无法读取视频参数，请换用 H.264 MP4 或 WebM。');
    }
  };

  const handleLoadedData = () => {
    const video = videoRef.current;
    if (!video) return;
    if (!syncMeta()) {
      setPhase('error');
      setError('无法读取视频参数，请换用 H.264 MP4 或 WebM。');
      return;
    }
    setPhase('ready');
  };

  const handleVideoError = () => {
    const video = videoRef.current;
    setPlaying(false);
    setPhase('error');
    setError(video ? videoDecodeMessage(video) : '无法读取这段视频，请重新选择文件。');
  };

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      if (now - last >= 33) {
        last = now;
        const video = videoRef.current;
        if (video) setCurrentTime(clamp(video.currentTime, 0, video.duration || 0));
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [playing]);

  useEffect(() => {
    if (phase !== 'ready') return;
    const node = timelineWrapRef.current;
    if (!node) return;
    const update = () => {
      const width = Math.floor(node.getBoundingClientRect().width);
      if (width > 0) setTimelineWidth((previous) => (previous === width ? previous : width));
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [phase, source?.url]);

  useEffect(() => {
    if (phase !== 'ready' || !source || !meta || meta.duration <= 0 || !hasTimelineLayout) return;
    const total = thumbCount;
    thumbsRef.current = new Array<HTMLCanvasElement | null>(total).fill(null);
    setThumbsVersion((value) => value + 1);
    setThumbState({ status: 'extracting', done: 0, total });

    const controller = new AbortController();
    const extractor = document.createElement('video');
    extractor.muted = true;
    extractor.playsInline = true;
    extractor.preload = 'auto';
    extractor.src = source.url;
    let cancelled = false;

    const cleanupExtractor = () => {
      extractor.pause();
      extractor.removeAttribute('src');
      extractor.load();
    };

    const run = async () => {
      try {
        await waitForLoadedData(extractor, controller.signal);
        for (let index = 0; index < total; index += 1) {
          if (cancelled) return;
          const time = ((index + 0.5) / total) * meta.duration;
          await seekVideoTo(extractor, time, { signal: controller.signal });
          if (cancelled) return;
          const thumb = document.createElement('canvas');
          thumb.width = 240;
          thumb.height = 135;
          const context = thumb.getContext('2d');
          if (!context) throw new Error('画布不可用');
          context.fillStyle = '#0c0d12';
          context.fillRect(0, 0, thumb.width, thumb.height);
          drawCover(
            context,
            extractor,
            extractor.videoWidth || meta.width,
            extractor.videoHeight || meta.height,
            0,
            0,
            thumb.width,
            thumb.height,
          );
          thumbsRef.current[index] = thumb;
          setThumbsVersion((value) => value + 1);
          setThumbState({ status: 'extracting', done: index + 1, total });
        }
        if (!cancelled) setThumbState({ status: 'ready', done: total, total });
      } catch {
        if (!cancelled && !controller.signal.aborted) setThumbState({ status: 'error', done: 0, total });
      } finally {
        cleanupExtractor();
      }
    };
    void run();
    return () => {
      cancelled = true;
      controller.abort();
      cleanupExtractor();
    };
  }, [phase, source, meta, hasTimelineLayout, thumbCount]);

  useEffect(() => {
    const canvas = timelineRef.current;
    if (!canvas || !meta || !timelineWidth) return;
    const cssWidth = Math.max(1, timelineWidth);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(cssWidth * dpr);
    const pixelHeight = Math.round(TIMELINE_HEIGHT * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, cssWidth, TIMELINE_HEIGHT);
    context.fillStyle = '#090b10';
    context.fillRect(0, 0, cssWidth, TIMELINE_HEIGHT);
    const rulerFill = context.createLinearGradient(0, 0, 0, RULER_HEIGHT);
    rulerFill.addColorStop(0, '#111522');
    rulerFill.addColorStop(1, '#0c0f18');
    context.fillStyle = rulerFill;
    context.fillRect(0, 0, cssWidth, RULER_HEIGHT);
    context.strokeStyle = '#222a3a';
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(0, RULER_HEIGHT + 0.5);
    context.lineTo(cssWidth, RULER_HEIGHT + 0.5);
    context.stroke();

    const step = timelineStep(meta.duration, cssWidth);
    context.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    context.textBaseline = 'alphabetic';
    for (let tick = 0, guard = 0; tick <= meta.duration + 0.001 && guard < 240; tick += step, guard += 1) {
      const x = clamp(meta.duration > 0 ? (tick / meta.duration) * cssWidth : 0, 0, cssWidth);
      context.strokeStyle = 'rgba(164, 176, 204, 0.28)';
      context.beginPath();
      context.moveTo(x + 0.5, RULER_HEIGHT - 7);
      context.lineTo(x + 0.5, RULER_HEIGHT - 1);
      context.stroke();
      context.fillStyle = '#929db3';
      context.textAlign = x < 28 ? 'left' : x > cssWidth - 28 ? 'right' : 'center';
      context.fillText(tickLabel(tick, step), x, 20);
    }

    const stripHeight = TIMELINE_HEIGHT - STRIP_TOP - STRIP_BOTTOM;
    const stripX = 1;
    const stripWidth = Math.max(1, cssWidth - 2);
    const stripBottom = STRIP_TOP + stripHeight;
    const cellWidth = Math.max(8, stripWidth / thumbCount);
    context.save();
    roundRectPath(context, stripX, STRIP_TOP, stripWidth, stripHeight, 8);
    context.clip();
    context.fillStyle = '#111522';
    context.fillRect(stripX, STRIP_TOP, stripWidth, stripHeight);
    for (let index = 0; index < thumbCount; index += 1) {
      const x = stripX + index * cellWidth;
      const thumb = thumbsRef.current[index];
      if (thumb) {
        drawCover(context, thumb, thumb.width, thumb.height, x, STRIP_TOP, cellWidth + 0.5, stripHeight);
      } else {
        context.fillStyle = index % 2 ? '#151a28' : '#121724';
        context.fillRect(x, STRIP_TOP, cellWidth, stripHeight);
        context.fillStyle = 'rgba(169, 189, 242, 0.05)';
        context.fillRect(x, STRIP_TOP, cellWidth, stripHeight);
      }
      if (index > 0) {
        context.strokeStyle = 'rgba(255, 255, 255, 0.12)';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(x + 0.5, STRIP_TOP);
        context.lineTo(x + 0.5, stripBottom);
        context.stroke();
      }
    }
    context.restore();
    context.strokeStyle = 'rgba(169, 189, 242, 0.38)';
    context.lineWidth = 1;
    roundRectPath(context, stripX + 0.5, STRIP_TOP + 0.5, stripWidth - 1, stripHeight - 1, 8);
    context.stroke();

    if (hoverTime != null && meta.duration > 0) {
      const x = clamp((hoverTime / meta.duration) * cssWidth, 0, cssWidth);
      context.strokeStyle = 'rgba(238, 240, 246, 0.34)';
      context.lineWidth = 1;
      context.setLineDash([3, 3]);
      context.beginPath();
      context.moveTo(x + 0.5, RULER_HEIGHT);
      context.lineTo(x + 0.5, stripBottom + 4);
      context.stroke();
      context.setLineDash([]);
      const label = formatKeyframeTimecode(hoverTime);
      context.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      const boxWidth = context.measureText(label).width + 12;
      const boxX = clamp(x - boxWidth / 2, 2, cssWidth - boxWidth - 2);
      const boxY = STRIP_TOP + 8;
      roundRectPath(context, boxX, boxY, boxWidth, 19, 4);
      context.fillStyle = 'rgba(9, 11, 16, 0.92)';
      context.fill();
      context.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      context.stroke();
      context.fillStyle = '#e8ebf3';
      context.textAlign = 'left';
      context.textBaseline = 'middle';
      context.fillText(label, boxX + 6, boxY + 10);
      context.textBaseline = 'alphabetic';
    }

    const playheadX = clamp(meta.duration > 0 ? (currentTime / meta.duration) * cssWidth : 0, 0, cssWidth);
    context.strokeStyle = 'rgba(245, 247, 255, 0.96)';
    context.lineWidth = 1.5;
    context.beginPath();
    context.moveTo(playheadX, RULER_HEIGHT - 7);
    context.lineTo(playheadX, stripBottom + 8);
    context.stroke();
    roundRectPath(context, clamp(playheadX - 4.5, 1, Math.max(1, cssWidth - 10)), 3, 9, 17, 4);
    context.fillStyle = '#f5f7ff';
    context.fill();

    for (const candidate of selection?.candidates ?? []) {
      if (!Number.isFinite(candidate.ptsSeconds) || candidate.ptsSeconds < 0 || candidate.ptsSeconds > meta.duration) continue;
      if (frames.some((frame) => Math.abs(frame.time - candidate.ptsSeconds) < DUPLICATE_EPSILON)) continue;
      const x = clamp((candidate.ptsSeconds / meta.duration) * cssWidth, 9, Math.max(9, cssWidth - 9));
      const cy = STRIP_TOP;
      const radius = 5.4;
      context.beginPath();
      context.moveTo(x, cy - radius);
      context.lineTo(x + radius, cy);
      context.lineTo(x, cy + radius);
      context.lineTo(x - radius, cy);
      context.closePath();
      context.fillStyle = 'rgba(9, 11, 16, 0.72)';
      context.fill();
      context.strokeStyle = 'rgba(242, 199, 119, 0.68)';
      context.lineWidth = 1.5;
      context.stroke();
    }

    for (const pinned of frames) {
      const active = Math.abs(pinned.time - currentTime) < DUPLICATE_EPSILON;
      const x = clamp((pinned.time / meta.duration) * cssWidth, 9, Math.max(9, cssWidth - 9));
      context.strokeStyle = active ? 'rgba(255, 221, 163, 0.95)' : 'rgba(242, 199, 119, 0.78)';
      context.lineWidth = active ? 1.8 : 1.2;
      context.beginPath();
      context.moveTo(x, RULER_HEIGHT + 1);
      context.lineTo(x, stripBottom - 1);
      context.stroke();
      const radius = active ? 8 : 6.5;
      const cy = STRIP_TOP;
      context.beginPath();
      context.moveTo(x, cy - radius);
      context.lineTo(x + radius, cy);
      context.lineTo(x, cy + radius);
      context.lineTo(x - radius, cy);
      context.closePath();
      context.save();
      context.shadowColor = 'rgba(242, 199, 119, 0.5)';
      context.shadowBlur = active ? 12 : 6;
      context.fillStyle = active ? '#ffdc9f' : '#f2c777';
      context.fill();
      context.restore();
      context.strokeStyle = '#17110a';
      context.lineWidth = 2;
      context.stroke();
    }
  }, [timelineWidth, currentTime, frames, hoverTime, thumbsVersion, thumbState.status, thumbState.done, thumbState.total, meta, thumbCount, selection?.candidates]);

  const seekTo = (time: number) => {
    const video = videoRef.current;
    if (!video || !meta || meta.duration <= 0) return;
    const target = clamp(time, 0, Math.max(0, meta.duration - 0.001));
    try {
      video.currentTime = target;
    } catch {
      return;
    }
    setCurrentTime(target);
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      if (video.ended || (meta && video.currentTime >= meta.duration - 0.02)) {
        video.currentTime = 0;
        setCurrentTime(0);
      }
      void video.play().catch(() => setError('无法播放这段视频，请重试或更换文件。'));
    } else {
      video.pause();
    }
  };

  const timeAtClientX = (clientX: number, canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect();
    if (!duration || rect.width <= 0) return 0;
    return clamp((clientX - rect.left) / rect.width, 0, 1) * duration;
  };

  const candidateAtClientX = (clientX: number, canvas: HTMLCanvasElement) => {
    if (!duration || selection?.busy) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const localX = clientX - rect.left;
    let nearest: { ptsSeconds: number } | null = null;
    let nearestDistance = 11;
    for (const candidate of selection?.candidates ?? []) {
      if (!Number.isFinite(candidate.ptsSeconds) || candidate.ptsSeconds < 0 || candidate.ptsSeconds > duration) continue;
      if (frames.some((frame) => Math.abs(frame.time - candidate.ptsSeconds) < DUPLICATE_EPSILON)) continue;
      const x = clamp((candidate.ptsSeconds / duration) * rect.width, 9, Math.max(9, rect.width - 9));
      const distance = Math.abs(x - localX);
      if (distance <= nearestDistance) {
        nearest = candidate;
        nearestDistance = distance;
      }
    }
    return nearest;
  };

  const handleTimelinePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 || !duration) return;
    event.preventDefault();
    event.currentTarget.focus();
    const candidate = candidateAtClientX(event.clientX, event.currentTarget);
    if (candidate) {
      seekTo(candidate.ptsSeconds);
      setHoverTime(null);
      void addKeyframe(candidate.ptsSeconds);
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const video = videoRef.current;
    resumeAfterScrubRef.current = Boolean(video && !video.paused);
    if (video && !video.paused) video.pause();
    scrubbingRef.current = true;
    const next = timeAtClientX(event.clientX, event.currentTarget);
    setHoverTime(next);
    seekTo(next);
  };

  const handleTimelinePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!duration) return;
    const next = timeAtClientX(event.clientX, event.currentTarget);
    setHoverTime(next);
    if (scrubbingRef.current) seekTo(next);
  };

  const finishScrub = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const video = videoRef.current;
    if (resumeAfterScrubRef.current && video && !video.ended) {
      resumeAfterScrubRef.current = false;
      void video.play().catch(() => undefined);
    }
  };

  const handleTimelinePointerLeave = () => {
    if (!scrubbingRef.current) setHoverTime(null);
  };

  const handleTimelineDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!duration) return;
    const target = timeAtClientX(event.clientX, event.currentTarget);
    seekTo(target);
    void addKeyframe(target);
  };

  const handleTimelineKeyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    const video = videoRef.current;
    if (!video || !meta) return;
    const base = Number.isFinite(video.currentTime) ? video.currentTime : currentTime;
    if (event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault();
      togglePlay();
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      seekTo(base - (event.shiftKey ? 1 : SEEK_STEP_SECONDS));
      setHoverTime(null);
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      seekTo(base + (event.shiftKey ? 1 : SEEK_STEP_SECONDS));
      setHoverTime(null);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      seekTo(0);
      setHoverTime(null);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      seekTo(meta.duration - 0.001);
      setHoverTime(null);
    }
  };

  const selectedAtCurrentTime = frames.some((frame) => Math.abs(frame.time - currentTime) < DUPLICATE_EPSILON);
  const atLimit = frames.length >= maxFrames;

  const addKeyframe = async (requestedTime?: number) => {
    const video = videoRef.current;
    if (!video || !meta || phase !== 'ready' || capturing || selection?.busy) return;
    if (framesRef.current.length >= maxFrames) {
      setExportStatus({ tone: 'error', text: `最多选择 ${maxFrames} 个关键帧` });
      return;
    }
    const target = clamp(requestedTime ?? video.currentTime, 0, Math.max(0, meta.duration - 0.001));
    if (framesRef.current.some((frame) => Math.abs(frame.time - target) < DUPLICATE_EPSILON)) return;
    setCapturing(true);
    setExportStatus(null);
    try {
      if (!video.paused) video.pause();
      const capturedTime = await settleVideoFrame(video, target);
      if (framesRef.current.some((frame) => Math.abs(frame.time - capturedTime) < DUPLICATE_EPSILON)) return;
      const width = video.videoWidth || meta.width;
      const height = video.videoHeight || meta.height;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('画布不可用');
      context.drawImage(video, 0, 0, width, height);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((result) => (result ? resolve(result) : reject(new Error('取帧失败'))), 'image/png');
      });
      if (framesRef.current.some((frame) => Math.abs(frame.time - capturedTime) < DUPLICATE_EPSILON)) return;
      const url = URL.createObjectURL(blob);
      frameUrlsRef.current.add(url);
      const frame: KeyframeFrame = { id: crypto.randomUUID(), time: capturedTime, blob, url, width, height };
      commitFrames([...framesRef.current, frame].sort((left, right) => left.time - right.time));
      setCurrentTime(capturedTime);
      setHoverTime(null);
    } catch {
      setExportStatus({ tone: 'error', text: '取帧失败，请重试' });
    } finally {
      setCapturing(false);
    }
  };

  const removeFrame = (id: string) => {
    const target = framesRef.current.find((frame) => frame.id === id);
    if (!target) return;
    URL.revokeObjectURL(target.url);
    frameUrlsRef.current.delete(target.url);
    commitFrames(framesRef.current.filter((frame) => frame.id !== id));
    setExportStatus(null);
  };

  const jumpToFrame = (frame: KeyframeFrame) => {
    const video = videoRef.current;
    if (video && !video.paused) video.pause();
    seekTo(frame.time);
    setHoverTime(null);
  };

  const downloadSingleFrame = (frame: KeyframeFrame, index: number) => {
    triggerDownload(frame.blob, keyframeFileName(index + 1, frame.time));
  };

  const exportSelected = async () => {
    if (!source || !meta || exporting) return;
    const ordered = [...framesRef.current].sort((left, right) => left.time - right.time);
    if (!ordered.length) return;
    setExporting(true);
    setExportStatus(null);
    try {
      const entries: StoreZipEntry[] = [];
      const manifestFrames = [];
      for (let index = 0; index < ordered.length; index += 1) {
        const frame = ordered[index];
        const fileName = keyframeFileName(index + 1, frame.time);
        entries.push({ name: fileName, data: new Uint8Array(await frame.blob.arrayBuffer()) });
        manifestFrames.push({
          index: index + 1,
          file: fileName,
          timeSeconds: Number(frame.time.toFixed(3)),
          timecode: formatKeyframeTimecode(frame.time),
          width: frame.width,
          height: frame.height,
          bytes: frame.blob.size,
        });
      }
      const manifest = {
        version: 1,
        exportedAt: new Date().toISOString(),
        source: {
          name: source.file.name,
          sizeBytes: source.file.size,
          durationSeconds: Number(meta.duration.toFixed(3)),
          width: meta.width,
          height: meta.height,
        },
        frames: manifestFrames,
      };
      entries.push({ name: 'keyframes.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) });
      const zip = buildStoreZip(entries);
      const blob = new Blob([zip], { type: 'application/zip' });
      triggerDownload(blob, keyframeZipName(source.file.name));
      setExportStatus({ tone: 'ok', text: `已导出 ${ordered.length} 帧 · ${formatBytes(blob.size)}` });
    } catch {
      setExportStatus({ tone: 'error', text: '导出失败，请重试' });
    } finally {
      setExporting(false);
    }
  };

  const handleDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const dropped = event.dataTransfer.files?.[0];
    if (dropped) selectFile(dropped);
  };

  const thumbBusy = thumbState.status === 'extracting';
  const timelineState = thumbBusy
    ? `生成缩略帧 ${thumbState.done}/${thumbState.total}`
    : thumbState.status === 'error'
      ? '缩略帧不可用'
      : frames.length > 0
        ? selecting
          ? `已选 ${frames.length} / ${maxFrames} 个关键帧`
          : `已添加 ${frames.length} 个关键帧`
        : '尚未添加关键帧';

  const playheadPercent = meta && meta.duration > 0 ? clamp((currentTime / meta.duration) * 100, 0, 100) : 0;

  const renderVideo = (className?: string) => (
    <video
      key={source?.url}
      className={className}
      ref={videoRef}
      src={source?.url}
      preload="auto"
      playsInline
      aria-label={className ? undefined : `${source?.file.name ?? '视频'} 预览`}
      aria-hidden={className ? true : undefined}
      onClick={className ? undefined : togglePlay}
      onLoadedMetadata={handleLoadedMetadata}
      onLoadedData={handleLoadedData}
      onError={handleVideoError}
      onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)}
      onEnded={() => setPlaying(false)}
      onTimeUpdate={(event) => {
        const length = event.currentTarget.duration;
        if (Number.isFinite(length) && length > 0) {
          setCurrentTime(clamp(event.currentTarget.currentTime, 0, length));
        }
      }}
      onSeeked={(event) => {
        const length = event.currentTarget.duration;
        if (Number.isFinite(length) && length > 0) {
          setCurrentTime(clamp(event.currentTarget.currentTime, 0, length));
        }
      }}
    />
  );

  return (
    <main
      className="kf-page"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,.mkv,.m4v"
        hidden
        onChange={(event) => {
          const selected = event.target.files?.[0];
          event.target.value = '';
          selectFile(selected);
        }}
      />

      <header className="kf-header">
        <button
          type="button"
          className="kf-btn kf-back"
          onClick={() => (selection ? selection.onExit() : onBack())}
          disabled={Boolean(selection?.busy)}
        >
          {selecting ? '← 返回建档' : '← 素材库'}
        </button>
        <div className="kf-heading">
          <div className="kf-title-row">
            <h1>{selecting ? '选择建档关键帧' : '关键帧'}</h1>
          </div>
          {source ? (
            <p className="kf-meta" title={source.file.name}>
              <span className="kf-file-name">{source.file.name}</span>
              <span>{formatBytes(source.file.size)}</span>
              {meta ? (
                <>
                  <span>
                    {meta.width}×{meta.height}
                  </span>
                  <span>{formatKeyframeTimecode(meta.duration, false)}</span>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        <div className="kf-header-actions">
          {!selecting && source && phase !== 'error' ? (
            <button
              type="button"
              className="kf-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={phase === 'loading'}
            >
              <RefreshCw size={14} />
              更换视频
            </button>
          ) : null}
          <details className="kf-info">
            <summary aria-label="关键帧说明" title="说明">
              <Info size={17} />
            </summary>
            <div className="kf-info-pop">
              <p>视频在本机浏览器解码，不上传。</p>
              <p>点击或拖动视频轴定位，再点播放头上的「添加关键帧」抓取当前画面；也可以直接双击视频轴。</p>
              {selecting ? (
                <p>空心菱形是候选帧，点一下即可加入；已选关键帧按时间顺序拼成人物参考图，最多 12 帧。</p>
              ) : (
                <p>已选关键帧可点击定位、下载单张 PNG 或移除；ZIP 内含按时间排序的 PNG 和 keyframes.json。</p>
              )}
              <p>视频轴聚焦时：空格播放或暂停，← / → 微调 0.1 秒，Shift + ← / → 调整 1 秒，Home / End 到首尾。</p>
            </div>
          </details>
        </div>
      </header>

      {phase === 'idle' || !source ? (
        <section className={`kf-empty${dragActive ? ' is-drag' : ''}`} aria-label="选择本地视频">
          <div className="kf-empty-icon">
            <Video size={32} />
          </div>
          <h2>拖入视频，选择关键帧</h2>
          {error ? (
            <div className="kf-alert" role="alert">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          ) : null}
          <button type="button" className="kf-btn kf-btn-primary kf-choose" onClick={() => fileInputRef.current?.click()}>
            <Upload size={16} />
            选择视频
          </button>
        </section>
      ) : phase === 'loading' ? (
        <section className="kf-empty kf-loading" aria-label="读取视频" aria-live="polite">
          {renderVideo('kf-preload-video')}
          <div className="kf-empty-icon">
            <Loader2 className="kf-spin" size={30} />
          </div>
          <h2>正在读取视频</h2>
        </section>
      ) : phase === 'error' ? (
        <section className="kf-failed" role="alert">
          <div className="kf-empty-icon is-error">
            <AlertCircle size={30} />
          </div>
          <h2>无法读取视频</h2>
          <p>{error || '请更换视频文件。'}</p>
          <button
            type="button"
            className="kf-btn kf-btn-primary kf-choose"
            onClick={() => (selection ? selection.onExit() : fileInputRef.current?.click())}
            disabled={Boolean(selection?.busy)}
          >
            {selection ? null : <RefreshCw size={15} />}
            {selecting ? '返回建档' : '重选视频'}
          </button>
        </section>
      ) : meta ? (
        <div className="kf-workspace">
          {error || selection?.error ? (
            <div className="kf-alert" role="alert">
              <AlertCircle size={15} />
              <span>{selection?.error || error}</span>
              {selection?.error ? null : (
                <button type="button" className="kf-alert-close" aria-label="关闭提示" onClick={() => setError('')}>
                  <X size={13} />
                </button>
              )}
            </div>
          ) : null}
          <section className="kf-viewer" aria-label="视频预览">
            <div className="kf-stage">
              {renderVideo()}
            </div>
            <div className="kf-transport" role="group" aria-label="播放控制">
              <button
                type="button"
                className="kf-play"
                aria-label={playing ? '暂停' : '播放'}
                title={playing ? '暂停' : '播放'}
                onClick={togglePlay}
              >
                {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
              </button>
              <button
                type="button"
                className="kf-step"
                aria-label="后退 0.1 秒"
                title="后退 0.1 秒"
                disabled={currentTime <= 0}
                onClick={() => seekTo(currentTime - SEEK_STEP_SECONDS)}
              >
                −0.1s
              </button>
              <button
                type="button"
                className="kf-step"
                aria-label="前进 0.1 秒"
                title="前进 0.1 秒"
                disabled={currentTime >= meta.duration - 0.001}
                onClick={() => seekTo(currentTime + SEEK_STEP_SECONDS)}
              >
                +0.1s
              </button>
              <div className="kf-time" aria-label="当前时间与总时长">
                <strong>{formatKeyframeTimecode(currentTime)}</strong>
                <span>/ {formatKeyframeTimecode(meta.duration)}</span>
              </div>
            </div>
          </section>
            <section className="kf-timeline-panel" aria-label="视频轴">
              <div className="kf-panel-head">
                <div className="kf-panel-title">
                  <h2>视频轴</h2>
                  <span className="kf-timeline-state" role="status">
                    {thumbBusy ? <Loader2 className="kf-spin" size={12} /> : null}
                    {thumbState.status === 'error' ? <AlertCircle size={12} /> : null}
                    {timelineState}
                  </span>
                </div>
              </div>
              <div
                className="kf-timeline-wrap"
                ref={timelineWrapRef}
                data-thumb-status={thumbState.status}
                data-candidate-count={selection?.candidates?.length ?? 0}
              >
                <canvas
                  ref={timelineRef}
                  tabIndex={0}
                  role="slider"
                  aria-label="视频时间轴：点击或拖动定位，再点播放头上的添加关键帧按钮，或直接双击添加关键帧"
                  aria-valuemin={0}
                  aria-valuemax={Number(meta.duration.toFixed(3))}
                  aria-valuenow={Number(currentTime.toFixed(3))}
                  aria-valuetext={formatKeyframeTimecode(currentTime)}
                  onPointerDown={handleTimelinePointerDown}
                  onPointerMove={handleTimelinePointerMove}
                  onPointerUp={finishScrub}
                  onPointerCancel={finishScrub}
                  onPointerLeave={handleTimelinePointerLeave}
                  onDoubleClick={handleTimelineDoubleClick}
                  onKeyDown={handleTimelineKeyDown}
                />
                <button
                  type="button"
                  className={`kf-add${selectedAtCurrentTime ? ' is-selected' : ''}`}
                  style={{ left: `clamp(64px, ${playheadPercent.toFixed(3)}%, calc(100% - 64px))` }}
                  title="在播放头位置添加关键帧（也可以双击视频轴）"
                  disabled={capturing || selectedAtCurrentTime || atLimit || Boolean(selection?.busy)}
                  onClick={() => void addKeyframe()}
                >
                  {capturing ? (
                    <>
                      <Loader2 className="kf-spin" size={14} />
                      正在取帧
                    </>
                  ) : selectedAtCurrentTime ? (
                    <>
                      <Check size={14} />
                      已添加关键帧
                    </>
                  ) : atLimit ? (
                    <>
                      <Check size={14} />
                      已选满 {maxFrames} 帧
                    </>
                  ) : (
                    <>
                      <DiamondPlus size={14} />
                      添加关键帧
                    </>
                  )}
                </button>
              </div>
            </section>

          <section className="kf-selected" aria-label="已选关键帧">
            <div className="kf-selected-head">
              <div className="kf-selected-title">
                <h2>已选关键帧</h2>
                <span className="kf-badge" aria-label={`已选 ${frames.length} 个关键帧`}>
                  {frames.length}
                </span>
              </div>
              <div className="kf-selected-actions">
                {exportStatus ? (
                  <p className={`kf-export-status${exportStatus.tone === 'error' ? ' is-error' : ''}`} role="status">
                    {exportStatus.tone === 'error' ? <AlertCircle size={13} /> : <Check size={13} />}
                    {exportStatus.text}
                  </p>
                ) : null}
                {frames.length > 0 ? (
                  <button type="button" className="kf-clear" disabled={Boolean(selection?.busy)} onClick={clearSelected}>
                    <Trash2 size={13} />
                    清空
                  </button>
                ) : null}
                {selection ? (
                  <button
                    type="button"
                    className="kf-export"
                    disabled={frames.length === 0 || Boolean(selection.busy)}
                    aria-busy={Boolean(selection.busy)}
                    onClick={() => selection.onSubmit(frames.map((frame) => Number(frame.time.toFixed(3))))}
                  >
                    {selection.busy ? (
                      <>
                        <Loader2 className="kf-spin" size={15} />
                        正在建档…
                      </>
                    ) : (
                      <>
                        <DiamondPlus size={15} />
                        用选中的 {frames.length} 帧建档
                      </>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="kf-export"
                    disabled={frames.length === 0 || exporting}
                    aria-busy={exporting}
                    onClick={() => void exportSelected()}
                  >
                    {exporting ? (
                      <>
                        <Loader2 className="kf-spin" size={15} />
                        正在打包…
                      </>
                    ) : (
                      <>
                        <Download size={15} />
                        导出 ZIP{frames.length > 0 ? `（${frames.length} 帧）` : ''}
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
            {frames.length === 0 ? (
              <div className="kf-selected-empty">
                <ImageIcon size={17} />
                <span>尚未添加关键帧</span>
              </div>
            ) : (
              <ol className="kf-frame-list">
                {frames.map((frame, index) => {
                  const active = Math.abs(frame.time - currentTime) < DUPLICATE_EPSILON;
                  const label = `K${String(index + 1).padStart(2, '0')}`;
                  return (
                    <li key={frame.id} className={`kf-frame-item${active ? ' is-active' : ''}`}>
                      <button
                        type="button"
                        className="kf-frame-main"
                        aria-label={`定位到 ${label} ${formatKeyframeTimecode(frame.time)}`}
                        disabled={Boolean(selection?.busy)}
                        onClick={() => jumpToFrame(frame)}
                      >
                        <span className="kf-frame-thumb">
                          <img src={frame.url} alt={`关键帧 ${index + 1}`} />
                          <span className="kf-frame-index">{label}</span>
                        </span>
                        <span className="kf-frame-info">
                          <strong>{formatKeyframeTimecode(frame.time)}</strong>
                          <small>
                            {frame.width}×{frame.height}
                          </small>
                        </span>
                      </button>
                      <div className="kf-frame-actions">
                        {selecting ? null : (
                          <button
                            type="button"
                            title="下载 PNG"
                            aria-label={`下载第 ${index + 1} 帧 PNG`}
                            onClick={() => downloadSingleFrame(frame, index)}
                          >
                            <Download size={15} />
                          </button>
                        )}
                        <button
                          type="button"
                          title="移除"
                          aria-label={`移除第 ${index + 1} 帧`}
                          disabled={Boolean(selection?.busy)}
                          onClick={() => removeFrame(frame.id)}
                        >
                          <X size={15} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </div>
      ) : null}

      {dragActive ? (
        <div className="kf-drop-overlay" aria-hidden="true">
          <Upload size={24} />
          松开以载入视频
        </div>
      ) : null}
    </main>
  );
}
