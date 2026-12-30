import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Copy,
  Download,
  Trash2,
} from 'lucide-react';
import { DIRECTING_METHOD_LABELS } from '../../shared/directing-method-catalog';
import {
  deleteAsset,
  API_BASE_URL,
  assetPosterUrl,
   refreshGeneration,
   regenerateVideo,
   previewVideoContinuation,
   setGenerationArchived,
  type GenerationResponse,
  type GenerationMode,
  type GenerationType,
  type MediaAsset,
} from '../api';
import { Composer, type ImageReplayInput, type VideoReplayInput } from './Composer';
import { notify, reportFailure } from '../notifications';

interface DetailViewProps {
  item: GenerationResponse;
  onBack: () => void;
  onUpdated: (item: GenerationResponse) => void;
  /**
   * 归档成功：这条记录离开画廊，详情页也随之关闭。
   */
  onArchived: () => void;
  /**
   * 恢复成功：记录回到活跃画廊，但详情页留在原地——用户恢复它通常就是为了接着生成。
   */
  onRestored: (item: GenerationResponse) => void;
  onDeleted: () => void;
}

type LocalPlaceholder = {
  key: string;
  kind: GenerationType;
  prompt: string;
  mode: GenerationMode;
};

/** 「官网提升 2K 画质」的图标：2K 徽标 + 向上的箭头。 */
function Boost2kIcon() {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden="true" focusable="false">
      <rect
        x="1.6"
        y="7.6"
        width="15"
        height="10.6"
        rx="2.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <text
        x="9.1"
        y="15.4"
        textAnchor="middle"
        fontSize="7.6"
        fontWeight="700"
        fill="currentColor"
        stroke="none"
      >
        2K
      </text>
      <path
        d="M19.8 9.4V3.2m0 0-2.3 2.3m2.3-2.3 2.3 2.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function isDownloadError(message?: string | null, errorCode?: string | null) {
  if (errorCode === 'MEDIA_DOWNLOAD_FAILED' || errorCode === 'VIDEO_URL_MISSING') return true;
  return /fetch failed|download failed|Failed to download|Media file is too large|aborted|ECONN|ETIMEDOUT|network|下载到本地失败|下载失败|保存到本地失败|无法下载|本地下载|未返回可下载地址/i.test(
    message || '',
  );
}

function canRedownloadAsset(asset: MediaAsset, generation?: GenerationResponse) {
  if(asset.long_video_role==='final')return false;
  const state = assetStatus(asset);
  if (state === 'ready' && asset.result_url) return false;
  // A generation stores only the latest video request_id. Do not apply it to every
  // historical 400/503 video failure appended to the same record.
  if (asset.kind === 'video' && generation?.request_id) {
    if (asset.remote_url) return true;
    if (state === 'pending') return true;
    return (
      generation.status === 'failed' &&
      isDownloadError(asset.error_message) &&
      isDownloadError(generation.error_message, generation.error_code)
    );
  }
  // Generation-level errors may belong to another asset in this mixed history record.
  // Images and non-video assets are downloadable only when this asset kept a remote URL.
  if (!asset.remote_url) return false;
  if (state === 'pending' && asset.remote_url) return true;
  if (state !== 'failed') return false;
  return Boolean(asset.remote_url);
}

function assetStatus(asset: MediaAsset): 'pending' | 'ready' | 'failed' {
  if (asset.status === 'pending' || asset.status === 'ready' || asset.status === 'failed') {
    return asset.status;
  }
  if (asset.result_url) return 'ready';
  if (asset.remote_url && !asset.result_url) {
    return isDownloadError(asset.error_message) ? 'failed' : 'pending';
  }
  if (!asset.result_url) return 'pending';
  return 'ready';
}

const PHASE_LABELS: Record<string, string> = {
  queued: '等待处理',
  optimizing: '优化提示词',
  submitting: '提交任务',
  generating: '生成中',
  downloading: '保存到本地',
  'post-processing': '成片后处理中',
  done: '已完成',
  failed: '失败',
};

/**
 * Status line for one pending version. Prefer this version's own percentage when
 * the upstream reports it per slot; otherwise fall back to its stage, and only
 * when neither exists does the caller need the aggregate version count.
 */
function pendingAssetLabel(asset: MediaAsset) {
  const progress = typeof asset.progress === 'number' ? asset.progress : null;
  if (progress != null && progress > 0 && progress < 100) return `${progress}%`;
  const phaseLabel = asset.phase ? PHASE_LABELS[asset.phase] : '';
  return phaseLabel || '';
}

function hasOwnProgress(asset: MediaAsset) {
  return typeof asset.progress === 'number' && asset.progress > 0 && asset.progress < 100;
}

/** Version position of this asset, e.g. "第 2/2 版". */
function versionLabel(asset: MediaAsset, assets: MediaAsset[]) {
  if(asset.long_video_role==='final')return `成片 · ${asset.duration_sec||0}秒`;
  if(asset.long_video_role==='segment')return `第${asset.long_video_segment}段 · 第${asset.long_video_attempt}次${asset.long_video_selected?'（当前）':'（旧尝试）'}`;
  const index = assets.findIndex((candidate) => candidate.id === asset.id);
  return index >= 0 ? `第 ${index + 1}/${assets.length} 版` : '';
}

const DIRECTING_STRENGTH_LABELS: Record<string, string> = {
  light: '轻',
  medium: '中',
  strong: '强',
};

function parseGenerationMeta(raw?: string | null): Record<string, unknown> {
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

function stringValue(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function stringArray(value: unknown) {
  return Array.isArray(value)
    ? value.map((item) => stringValue(item)).filter((item): item is string => Boolean(item))
    : undefined;
}

function initialVideoIndex(item: GenerationResponse) {
  const assets = item.assets || [];
  const videoIndex = assets.findLastIndex((asset) => asset.kind === 'video');
  return videoIndex >= 0 ? videoIndex : Math.max(0, assets.length - 1);
}

export function DetailView({ item, onBack, onUpdated, onArchived, onRestored, onDeleted }: DetailViewProps) {
  const [activeIndex, setActiveIndex] = useState(() => initialVideoIndex(item));
  const selectionItemId = useRef(item.id);
  const [refreshing, setRefreshing] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenerationSourceUrl, setRegenerationSourceUrl] = useState('');
  // 只有官方要求公网源视频时才展开地址输入（正常路径一个图标就够）。
  const [boostNeedsUrl, setBoostNeedsUrl] = useState(false);
  const [localPlaceholders, setLocalPlaceholders] = useState<LocalPlaceholder[]>([]);
  const [actionBusy, setActionBusy] = useState(false);
  const [continuationBusy, setContinuationBusy] = useState(false);
  const [continuationDraft, setContinuationDraft] = useState<{
    key: string;
    referenceImageUrls: string[];
    referenceAudioUrls: string[];
    sheetUrl: string;
  } | null>(null);

  const serverAssets = useMemo(() => item.assets || [], [item.assets]);
  const pendingServerCount = serverAssets.filter((a) => assetStatus(a) === 'pending').length;
  // Optimistic slots only cover the submit round-trip. They are dropped wholesale
  // once the server reports its own pending slots — showing a mix of both made the
  // thumb count (and therefore activeIndex) oscillate.
  const displayItems: Array<
    | { kind: 'asset'; asset: MediaAsset; index: number }
    | { kind: 'local'; local: LocalPlaceholder; index: number }
  > = [
    ...serverAssets.map((asset, index) => ({ kind: 'asset' as const, asset, index })),
    ...localPlaceholders.map((local, i) => ({
      kind: 'local' as const,
      local,
      index: serverAssets.length + i,
    })),
  ];

  const activeEntry = displayItems[activeIndex] || displayItems[displayItems.length - 1] || null;
  const active: MediaAsset | null =
    activeEntry?.kind === 'asset' ? activeEntry.asset : null;
  const activeLocal = activeEntry?.kind === 'local' ? activeEntry.local : null;
  const generationMeta = useMemo(() => parseGenerationMeta(item.meta_json), [item.meta_json]);
  const assetInputMeta = useMemo(() => parseGenerationMeta(active?.input_json), [active?.input_json]);
  const replayMeta = Object.keys(assetInputMeta).length ? assetInputMeta : generationMeta;
  const originalImageUrl = active?.kind === 'image' ? stringValue(replayMeta.image_url) || '' : '';
  const originalImagePreviewUrl = originalImageUrl.startsWith('/media/') ? `${API_BASE_URL}${originalImageUrl}` : originalImageUrl;
  const imageReplayInput = useMemo<ImageReplayInput | null>(() => active?.kind === 'image' ? {
    assetId: active.id,
    image_url: originalImageUrl || undefined,
    resolution: stringValue(replayMeta.resolution) || item.resolution || undefined,
    aspect_ratio: stringValue(replayMeta.aspect_ratio) || item.aspect_ratio || undefined,
    optimize_prompt: typeof replayMeta.optimize_prompt === 'boolean' ? replayMeta.optimize_prompt : undefined,
  } : null, [active?.kind, active?.id, originalImageUrl, replayMeta, item.resolution, item.aspect_ratio]);
  const primaryOptimizeFailureMessage =
    stringValue(replayMeta.primary_optimize_error_message) ||
    stringValue(generationMeta.primary_optimize_error_message);
  const optimizeWarning =
    stringValue(replayMeta.optimize_warning) || stringValue(generationMeta.optimize_warning);
  const optimizeNotice = optimizeWarning || (
    active?.kind === 'video' &&
    active.optimize_provider === 'chat_h3_style_fallback' &&
    primaryOptimizeFailureMessage
      ? `官方 H3 未通过：${primaryOptimizeFailureMessage}；已由模仿 H3 继续生成`
      : ''
  );
  const activePrompt = active?.long_video_role==='final'?item.prompt:
    (active?.kind === 'video'
      ? active.original_prompt || stringValue(generationMeta.original_prompt)
      : null) ||
    active?.prompt ||
    activeLocal?.prompt ||
    item.prompt ||
    '';
  const activeState = active
    ? assetStatus(active)
    : activeLocal
      ? 'pending'
      : null;
  const activeCanRedownload = Boolean(active && canRedownloadAsset(active, item));
  const recordedFailureMessage =
    active?.error_message || (item.status === 'failed' ? item.error_message : null) || '资源处理失败';
  const activeFailureMessage = /^优化结果的对白/.test(recordedFailureMessage)
    ? '上次生成因优化稿台词错误而中断。重新生成时会自动修正台词后继续生成。'
    : recordedFailureMessage;
  // Only block the active pending slot; other ready/failed assets stay deletable.
  const canDeleteActive = Boolean(active) && activeState !== 'pending' && !active?.long_video_selected;
  // Scalar stand-ins for the selected asset: polling replaces `active` with a new
  // object every tick, so the memo below must not read it directly.
  const activeKind = active?.kind ?? null;
  const activeDurationSec = active?.duration_sec ?? null;
  const videoReplayInput = useMemo<VideoReplayInput | null>(() => {
    if (activeKind !== 'video') return null;
    const mode = replayMeta.mode === 'edit' || replayMeta.action === 'edit' ? 'edit' : 'generate';
    return {
      mode,
      aspect_ratio: stringValue(replayMeta.aspect_ratio) || item.aspect_ratio || undefined,
      resolution: stringValue(replayMeta.resolution) || item.resolution || undefined,
      duration: Number(replayMeta.duration) || item.duration || activeDurationSec || undefined,
      seed: Number(replayMeta.seed) || undefined,
      // 回放当时真正用过的工作流与 803 出片模式，避免「重新生成」悄悄换成当前绑定。
      model: stringValue(replayMeta.model) || undefined,
      speed_mode:
        replayMeta.video_speed_mode === 'fast'
          ? 'fast'
          : replayMeta.video_speed_mode === 'quality'
            ? 'quality'
            : undefined,
      image_url: stringValue(replayMeta.image_url),
      last_frame_url: stringValue(replayMeta.last_frame_url),
      reference_image_urls: stringArray(Array.isArray(replayMeta.style_background_input_reference_image_urls) ? replayMeta.style_background_input_reference_image_urls : replayMeta.reference_image_urls),
      reference_audio_urls: stringArray(replayMeta.reference_audio_urls),
      style_background_reference_index: Number.isInteger(replayMeta.style_background_reference_index) ? Number(replayMeta.style_background_reference_index) : undefined,
      usesCharacterProfiles: Array.isArray(replayMeta.character_profiles) && replayMeta.character_profiles.length > 0,
      video_url: stringValue(replayMeta.video_url),
      video_subject_to_replace: stringValue(replayMeta.video_subject_to_replace),
      style_preset: stringValue(replayMeta.style_preset),
      prompt_language: (stringValue(replayMeta.prompt_language) || undefined) as VideoReplayInput['prompt_language'],
      directing_method_preset:
        stringValue(replayMeta.directing_method_preset) as VideoReplayInput['directing_method_preset'],
      directing_method_strength:
        stringValue(replayMeta.directing_method_strength) as VideoReplayInput['directing_method_strength'],
      directing_method_shot_reconstruction: replayMeta.directing_method_shot_reconstruction !== false,
      directing_method_narrative_reconstruction: replayMeta.directing_method_narrative_reconstruction === true,
    };
    // Depend on stable scalars, not on `active`, whose object identity is replaced
    // by each poll even when the asset itself did not change.
  }, [
    activeKind,
    activeDurationSec,
    item.aspect_ratio,
    item.duration,
    item.resolution,
    replayMeta,
  ]);

  useEffect(() => {
    // Polls replace the item object; keep manual version selection until the record changes.
    if (selectionItemId.current === item.id) return;
    selectionItemId.current = item.id;
    setActiveIndex(initialVideoIndex(item));
    setLocalPlaceholders([]);
    setBoostNeedsUrl(false);
  }, [item]);

  // 换一个版本就收起上一次留下的公网地址行（地址仍留着，方便下次直接点图标）。
  useEffect(() => {
    setBoostNeedsUrl(false);
  }, [active?.id]);

  useEffect(() => {
    if (activeIndex >= displayItems.length) {
      setActiveIndex(Math.max(0, displayItems.length - 1));
    }
  }, [displayItems.length, activeIndex]);

  // Escape returns to gallery; ←/→ switch thumbs when not typing.
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isTypingTarget(event.target)) {
          // First Esc blurs the field; second Esc (when not focused) goes back.
          (event.target as HTMLElement).blur();
          return;
        }
        onBack();
        return;
      }

      if (isTypingTarget(event.target)) return;
      if (displayItems.length <= 1) return;

      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((index) => Math.max(0, index - 1));
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((index) => Math.min(displayItems.length - 1, index + 1));
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [displayItems.length, onBack]);

  const handleSelectItem = (index: number) => {
    setActiveIndex(index);
  };

  // Safety net for paths that never call back (idempotent replay, request aborted):
  // drop the optimistic slots once the server reports slots of its own.
  useEffect(() => {
    if (localPlaceholders.length === 0) return;
    if (pendingServerCount >= localPlaceholders.length) {
      setLocalPlaceholders([]);
    }
  }, [pendingServerCount, localPlaceholders.length]);

  // Polling is owned by App (one writer per record). A second poller here ran on a
  // different cadence, so two overlapping writers could land out of order and churn
  // every prop in this subtree.

  // Compact chips only — no long "how to use" prose jammed into the status row.
  const metaChips = useMemo(() => {
    const kindLabel = active?.kind === 'video' || activeLocal?.kind === 'video' ? '视频' : '图片';
    const modeLabel =
      active?.mode === 'regenerate' || activeLocal?.mode === 'regenerate'
        ? '官网 2K 提升'
        : active?.mode === 'edit' || activeLocal?.mode === 'edit'
          ? '编辑'
          : '生成';
    const selectedState = activeLocal ? 'pending' : active ? assetStatus(active) : null;
    const phaseKey = selectedState === 'ready' ? 'done' : selectedState === 'failed' ? 'failed'
      : activeLocal ? 'queued' : active?.phase || item.phase || '';
    const phase = PHASE_LABELS[phaseKey] || phaseKey;
    const chips: Array<{ key: string; label: string; tone: 'default' | 'muted' | 'danger' | 'ok' }> = [
      { key: 'kind', label: kindLabel, tone: 'default' },
      { key: 'mode', label: modeLabel, tone: 'default' },
    ];
    if (active?.kind === 'video' && active.optimize_mode) {
      const optimizeLabel =
        active.optimize_mode === 'h3_context_ir'
          ? active.optimize_provider === 'chat_h3_style_fallback'
            ? '官方 H3 → 模仿回退'
            : '官方 H3'
          : active.optimize_mode === 'h3_style'
            ? '模仿 H3'
            : active.optimize_mode === 'legacy'
              ? '旧版优化'
              : active.optimize_mode;
      chips.push({ key: 'optimize', label: optimizeLabel, tone: 'muted' });
    }
    const directingPreset = stringValue(replayMeta.directing_method_preset) || '';
    const directingStrength = stringValue(replayMeta.directing_method_strength) || '';
    const directingLabel = (DIRECTING_METHOD_LABELS as Readonly<Record<string, string>>)[directingPreset];
    if (active?.kind === 'video' && directingLabel) {
      chips.push({
        key: 'directing-method',
        label: `${directingLabel}·${DIRECTING_STRENGTH_LABELS[directingStrength] || '中'}`,
        tone: 'muted',
      });
      if (replayMeta.directing_method_shot_reconstruction === true) {
        chips.push({ key: 'shot-reconstruction', label: '分镜重构', tone: 'muted' });
      }
      if (replayMeta.directing_method_narrative_reconstruction === true) {
        chips.push({ key: 'narrative-reconstruction', label: '叙事重构', tone: 'muted' });
      }
    }
    // 成片后处理只在勾选时显示：用户需要一眼确认这条视频到底调没调色、插没插帧。
    if (active?.kind === 'video') {
      if (replayMeta.post_process_cinema_grade === true) {
        chips.push({ key: 'post-process-grade', label: '电影质感', tone: 'muted' });
      }
      if (Number(replayMeta.post_process_output_fps) === 48) {
        chips.push({ key: 'post-process-interpolate', label: '插帧 48fps', tone: 'muted' });
      }
    }
    if (item.aspect_ratio) chips.push({ key: 'ratio', label: item.aspect_ratio, tone: 'muted' });
    // 一个记录可以同时有 768P 与「官网提升 2K」的产物，所以档位认当前这一版自己的
    // input_json；提升中的那一版在精简轮询载荷里没有 input_json，这时用记录级的目标档位，
    // 否则 2K 会被标成 768p、看不出哪一版是提升后的。
    let assetResolution = stringValue(replayMeta.resolution);
    if (!assetResolution && active?.mode === 'regenerate') {
      assetResolution = stringValue(generationMeta.regeneration_resolution) || '2K';
    }
    if (!assetResolution) assetResolution = item.resolution || '';
    if (assetResolution) chips.push({ key: 'res', label: assetResolution, tone: 'muted' });
    if (phase) {
      const tone =
        phaseKey === 'failed'
          ? ('danger' as const)
          : phaseKey === 'done'
            ? ('ok' as const)
            : ('default' as const);
      chips.push({ key: 'phase', label: phase, tone });
    }
    if (displayItems.length > 1) {
      chips.push({
        key: 'index',
        label: `${activeIndex + 1}/${displayItems.length}`,
        tone: 'muted',
      });
    }
    return chips;
  }, [item, active, activeLocal, activeIndex, displayItems.length, replayMeta, generationMeta]);

  // Only surface recovery / blocking hints — idle edit tips live on the buttons.
  const contextHint = useMemo(() => {
    if (activeLocal || activeState === 'pending') return '生成中，左侧占位会自动更新';
    if (!active) return '暂无可用媒体';
    if (activeCanRedownload) {
      return active.kind === 'video' && item.request_id
        ? '未保存到本地，可在画布中回源下载'
        : '未保存到本地，可在画布中重新下载';
    }
    if (activeState === 'failed') return '当前资源失败，可在下方重新生成';
    if (optimizeNotice) return '提示词优化有提示，详见右侧「优化详情」';
    return '';
  }, [
    active,
    activeCanRedownload,
    activeLocal,
    activeState,
    item.request_id,
    optimizeNotice,
  ]);

  /** 点「续写视频」直接抽末秒 12 帧分镜图，与原素材一起装入右侧「生成与编辑」，不弹窗、不提交生成。 */
  const handleContinueVideo = async () => {
    if (!active || active.kind !== 'video' || activeState !== 'ready' || continuationBusy) return;
    setContinuationBusy(true);
    notify.destroy('detail:continue-video');
    try {
      const preview = await previewVideoContinuation({ asset_id: active.id, continuation_mode: 'contact_sheet' });
      if (!preview.url) throw new Error('末秒 12 帧分镜图未生成');
      const baseImages = (stringArray(replayMeta.reference_image_urls) || []).filter(url => !url.includes('/continuations/'));
      setContinuationDraft({
        key: crypto.randomUUID(),
        referenceImageUrls: [...baseImages.slice(0, 8), preview.url],
        referenceAudioUrls: (stringArray(replayMeta.reference_audio_urls) || []).slice(0, 3),
        sheetUrl: preview.url,
      });
      notify.success({ key: 'detail:continue-video', message: '已装入生成与编辑：原素材 + 末秒 12 帧分镜图' });
    } catch (error) {
      notify.error({
        key: 'detail:continue-video',
        message: '无法装续写素材',
        description: error instanceof Error ? error.message : '抽取末秒分镜图失败',
      });
    } finally {
      setContinuationBusy(false);
    }
  };

  const handleRefresh = async (assetId?: number) => {
    setRefreshing(true);
    notify.destroy('detail:refresh');
    try {
      // The open record is hydrated for replay; ask for the full payload so this
      // refresh does not drop its inline reference media.
      const next = await refreshGeneration(item.id, false, { assetId, includeInline: true });
      onUpdated(next);
      if (assetId != null) {
        const idx = (next.assets || []).findIndex((a) => a.id === assetId);
        if (idx >= 0) setActiveIndex(idx);
        const target = (next.assets || []).find((a) => a.id === assetId);
        if (target && assetStatus(target) === 'ready' && target.result_url) {
          const text =
            next.recovery === 'request_id'
              ? '已通过 request_id 回源并重新下载'
              : '重新下载成功';
          notify.success({ key: 'detail:refresh', message: text });
        } else {
          notify.error({
            key: 'detail:refresh',
            message: '重新下载失败',
            description:
              next.download_retry?.errors?.[0] ||
              target?.error_message ||
              next.error_message ||
              (item.request_id
                ? '可再试一次，会用 request_id 回源。'
                : '远程地址可能已失效。'),
            btn: { label: '再试一次', onClick: () => void handleRefresh(assetId) },
          });
        }
      } else if (next.status === 'completed') {
        const text =
          next.recovery === 'request_id'
            ? '已通过 request_id 回源并重新下载'
            : next.download_retry && next.download_retry.recovered > 0
              ? `已恢复 ${next.download_retry.recovered}/${next.download_retry.attempted} 个资源`
              : '状态已更新';
        notify.success({ key: 'detail:refresh', message: text });
      } else if (next.download_retry && next.download_retry.attempted > 0) {
        if (next.download_retry.recovered > 0) {
          notify.success({
            key: 'detail:refresh',
            message: `已恢复 ${next.download_retry.recovered}/${next.download_retry.attempted} 个资源`,
          });
        } else {
          notify.error({
            key: 'detail:refresh',
            message: '重新下载失败',
            description: next.download_retry.errors[0] || next.error_message || '远程地址可能已失效。',
            btn: { label: '再试一次', onClick: () => void handleRefresh() },
          });
        }
      }
    } catch (error) {
      reportFailure(error, {
        key: 'detail:refresh',
        action: '重新下载',
        btn: { label: '再试一次', onClick: () => void handleRefresh(assetId) },
      });
    } finally {
      setRefreshing(false);
    }
  };

  /**
   * 官网提升 2K 画质：把这条 MiniMax H3 系列的 768P 产物连同当时送入模型的提示词和素材
   * 重发给官方再生成接口。资格看这条视频自己的来源（官方 H3 或 AutoDL 的 minimax_h3_*），
   * 不看当前绑定；已经 2K 的产物和 480P 产物不提供入口。
   */
  const canBoost2k = useMemo(() => {
    if (!active || active.kind !== 'video' || active.long_video_role==='final') return false;
    if (assetStatus(active) !== 'ready') return false;
    if (!/^minimax[-_]h3/i.test(item.model || '')) return false;
    const resolution = String(stringValue(replayMeta.resolution) || item.resolution || '')
      .trim()
      .toLowerCase();
    return resolution !== '2k' && resolution !== '480p';
  }, [active, item.model, item.resolution, replayMeta.resolution]);

  const handleBoost2k = async () => {
    if (!active) return;
    const baseVideoUrl = regenerationSourceUrl.trim();
    setRegenerating(true);
    notify.destroy('detail:boost2k');
    try {
      const next = await regenerateVideo({
        generationId: item.id,
        assetId: active.id,
        baseVideoUrl: baseVideoUrl || undefined,
      });
      onUpdated(next);
      setBoostNeedsUrl(false);
      notify.success({
        key: 'detail:boost2k',
        message: '已提交官方提升到 2K',
        description: baseVideoUrl
          ? '这条视频连同当时的提示词和素材已提交，正在按公网源视频处理。'
          : '这条视频连同当时的提示词和素材已提交，正在处理。',
      });
    } catch (error) {
      // 本机文件超过内联上限时官方只能自己拉，这时才需要用户给一个公网地址。
      const code = (error as { code?: string } | null)?.code;
      if (code === 'MINIMAX_BASE_VIDEO_TOO_LARGE' || code === 'MINIMAX_BODY_TOO_LARGE') {
        setBoostNeedsUrl(true);
      }
      notify.error({
        key: 'detail:boost2k',
        message: '2K 提升失败',
        description:
          error instanceof Error && error.message
            ? error.message
            : '官方接口没有接受这次提升请求，可以稍后再试。',
        btn: { label: '重试', onClick: () => void handleBoost2k() },
      });
    } finally {
      setRegenerating(false);
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(activePrompt);
      notify.success({ key: 'detail:copy', message: '提示词已复制' });
    } catch {
      notify.error({ key: 'detail:copy', message: '复制失败', description: '请手动选中提示词复制。' });
    }
  };

  /**
   * 归档 / 恢复。两者结局不同，所以分开处理：
   * - 归档：记录离开画廊，详情页关掉（留在一条已隐藏的记录上没有意义）。
   * - 恢复：记录回到画廊，详情页留在原地——恢复一条记录通常就是为了在它上面接着生成，
   *   以前两种方向都走 onArchived()，于是「恢复」把用户弹回画廊，还得重新找到这条记录，
   *   看起来就像恢复没生效。
   *
   * 注意归档不是编辑锁：归档记录照样能生成/编辑，那种情况下由服务端自动恢复
   * （server 的 restoreArchivedGeneration），这条横幅只是把状态说清楚。
   */
  const handleArchive = async () => {
    setActionBusy(true);
    notify.destroy('detail:archive');
    const restoring = Boolean(item.archived_at);
    try {
      const saved = await setGenerationArchived(item.id, !restoring);
      if (restoring) {
        onRestored(saved);
        notify.success({
          key: 'detail:archive',
          message: '已恢复，可继续生成',
          description: '这条记录回到了画廊，可以接着生成或编辑。',
        });
      } else {
        notify.success({ key: 'detail:archive', message: '已归档记录' });
        onArchived();
      }
    } catch (error) {
      reportFailure(error, {
        key: 'detail:archive',
        action: restoring ? '恢复记录' : '归档记录',
        btn: { label: '重试', onClick: () => void handleArchive() },
      });
    } finally {
      setActionBusy(false);
    }
  };

  /** 归档横幅上的恢复按钮：与工具栏那个图标是同一个动作，只是放在看得见的地方。 */
  const handleRestore = () => void handleArchive();

  const handleDeleteActiveAsset = async () => {
    if (!active) {
      notify.warning({ key: 'detail:delete-asset', message: '请先选择要删除的图片/视频' });
      return;
    }
    if (!canDeleteActive) {
      notify.warning({ key: 'detail:delete-asset', message: '处理中的资源暂时不能删除' });
      return;
    }

    const kindLabel = active.kind === 'video' ? '视频' : '图片';
    const isLast = serverAssets.length <= 1;
    const confirmed = window.confirm(
      isLast
        ? `确认删除当前${kindLabel}？这是本条记录的最后一个资源，删除后整条记录也会清除。此操作不可撤销。`
        : `确认删除当前${kindLabel}？仅删除此资源，不会删除整条记录。此操作不可撤销。`,
    );
    if (!confirmed) return;

    setActionBusy(true);
    notify.destroy('detail:delete-asset');
    try {
      const result = await deleteAsset(item.id, active.id, true);
      if (result.generationDeleted) {
        onDeleted();
        return;
      }
      if (result.generation) {
        onUpdated(result.generation);
        const nextLen = result.generation.assets?.length || 0;
        setActiveIndex((index) => Math.min(index, Math.max(0, nextLen - 1)));
        notify.success({ key: 'detail:delete-asset', message: `已删除当前${kindLabel}` });
      }
    } catch (error) {
      reportFailure(error, {
        key: 'detail:delete-asset',
        action: `删除当前${kindLabel}`,
      });
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="detail-view">
      <aside className="detail-rail" aria-label="素材版本">
        <div className="detail-rail-header">
          <button type="button" className="detail-back" onClick={onBack} aria-label="返回画廊" title="返回画廊 (Esc)">
            <ArrowLeft size={18} strokeWidth={2.25} aria-hidden="true" />
          </button>
          <div className="detail-rail-title">
            <strong>{item.long_video?.title||'素材'}</strong>
            <span>{displayItems.length} 个{item.long_video?'素材':'版本'}</span>
          </div>
        </div>

        <div className="detail-thumbs">
        {displayItems.length === 0 && (
          <div className="thumb placeholder">
            {item.status === 'processing' ? `${item.progress ?? 0}%` : '—'}
          </div>
        )}
        {displayItems.map((entry) => {
          if (entry.kind === 'local') {
            return (
              <button
                key={entry.local.key}
                type="button"
                className={`thumb status-pending ${entry.index === activeIndex ? 'active' : ''}`}
                onClick={() => handleSelectItem(entry.index)}
                title={entry.local.prompt || '生成中'}
              >
                <div className="thumb-pending">
                  <span className="thumb-spinner" />
                  <span className="thumb-pending-label">...</span>
                </div>
              </button>
            );
          }

          const asset = entry.asset;
          const state = assetStatus(asset);
          const canRetryDownload = canRedownloadAsset(asset, item);

          return (
            <button
              key={asset.id}
              aria-label={asset.long_video_role?versionLabel(asset,serverAssets):undefined}
              type="button"
              className={`thumb status-${state} ${entry.index === activeIndex ? 'active' : ''}`}
              onClick={() => handleSelectItem(entry.index)}
              title={
                state === 'pending'
                  ? asset.prompt || '生成中'
                  : state === 'failed'
                    ? `${asset.error_message || '资源失败'}${canRetryDownload ? '；选中后可重新下载' : ''}`
                    : asset.prompt || (asset.kind === 'image' ? '图片' : '视频')
              }
            >
              {asset.long_video_role&&<span className="thumb-long-label">{asset.long_video_role==='final'?'成片':`${asset.long_video_segment}段·${asset.long_video_attempt}次`}</span>}
              {state === 'ready' && asset.result_url ? (
                asset.kind === 'video' ? (
                  <>
                    <img src={assetPosterUrl(asset.id)} alt="" loading="lazy" />
                    <span className="thumb-duration">
                      {asset.duration_sec
                        ? `0:${String(Math.round(asset.duration_sec)).padStart(2, '0')}`
                        : 'video'}
                    </span>
                  </>
                ) : (
                  <img src={asset.result_url} alt="" />
                )
              ) : state === 'pending' ? (
                <div className="thumb-pending">
                  <span className="thumb-spinner" />
                  <span className="thumb-pending-label">
                    {pendingAssetLabel(asset) ||
                      (pendingServerCount > 1
                        ? '处理中'
                        : item.status === 'processing'
                          ? `${item.progress ?? 0}%`
                          : '...')}
                  </span>
                </div>
              ) : (
                <div className="thumb-failed">
                  <span className="thumb-failed-mark" aria-hidden="true">!</span>
                  <span className="visually-hidden">
                    {canRetryDownload ? '下载失败，选中后可重新下载' : '资源失败'}
                  </span>
                </div>
              )}
            </button>
          );
        })}
        </div>
      </aside>

      <main className="detail-workspace">
        <div className="detail-layout">
          <section className="detail-stage" aria-label="当前素材预览">
          {activeState === 'ready' && active?.result_url ? (
            active.kind === 'video' ? (
              <video key={active.id} src={active.result_url} controls autoPlay loop playsInline />
            ) : (
              <img key={active.id} src={active.result_url} alt={activePrompt || item.prompt} />
            )
          ) : (
            <div className={`detail-empty detail-empty-${activeState || 'idle'}`}>
              {activeState === 'pending' || item.status === 'processing' ? (
                <div className="detail-state-card">
                  <span className="thumb-spinner" aria-hidden="true" />
                  <strong>
                    {active && hasOwnProgress(active)
                      ? `正在处理 ${active.progress}%`
                      : active && pendingAssetLabel(active)
                        ? `${versionLabel(active, serverAssets)} · ${pendingAssetLabel(active)}`
                        : pendingServerCount > 1
                          ? `${pendingServerCount} 个版本正在处理`
                          : `正在处理 ${item.progress ?? 0}%`}
                  </strong>
                  <span>完成后会自动保存到本地。</span>
                </div>
              ) : activeState === 'failed' ? (
                <div className="detail-state-card detail-state-card-error" role="alert">
                  <span className="detail-state-icon" aria-hidden="true">!</span>
                  <strong>{activeCanRedownload ? '本地保存失败' : '资源生成失败'}</strong>
                  <span className="detail-state-reason">{activeFailureMessage}</span>
                  {activeCanRedownload && active ? (
                  <button
                    type="button"
                    className="detail-retry-primary"
                    disabled={refreshing}
                    onClick={() => void handleRefresh(active.id)}
                  >
                    {refreshing
                      ? '下载中...'
                      : active.kind === 'video' && item.request_id
                        ? '重新获取并下载'
                        : '重新下载'}
                  </button>
                  ) : (
                    <span className="detail-recovery-hint">
                      {item.error_retryable
                        ? '这是临时故障，可在下方保留参数后重新生成。'
                        : '该资源没有可用下载地址，请在下方重新生成。'}
                    </span>
                  )}
                </div>
              ) : (
                <div className="detail-state-card">
                  <strong>暂无媒体</strong>
                  <span>{item.error_message || '此记录还没有可展示的资源。'}</span>
                </div>
              )}
            </div>
          )}
          </section>
        </div>

        <section className="detail-current-card detail-canvas-card" aria-labelledby="detail-current-heading">
          {item.long_video&&<a className="long-video-workspace-link" href={`#/long-video/${item.long_video.id}`}>分段与分镜检查</a>}
          {Boolean(active?.long_video_selected)&&<p className="long-video-asset-note">此素材正在用于长视频，分段替换请到分段工作区操作。</p>}
          <div className="detail-section-heading">
            <div>
              <strong id="detail-current-heading">当前素材</strong>
              <span>{active?.long_video_role?versionLabel(active,serverAssets):`版本 ${displayItems.length ? activeIndex + 1 : 0}`}</span>
            </div>
            <div className="detail-icon-actions">
              {active?.kind === 'video' && activeState === 'ready' && (
                <button
                  type="button"
                  className="detail-continue-btn"
                  onClick={() => void handleContinueVideo()}
                  disabled={continuationBusy}
                  title="抽取末秒 12 帧分镜图，连同原素材装入右侧「生成与编辑」"
                >
                  {continuationBusy ? '抽分镜图中…' : '续写视频'}
                </button>
              )}
              {canBoost2k && (
                <button
                  type="button"
                  className="detail-icon-btn detail-boost-2k"
                  disabled={regenerating}
                  onClick={() => void handleBoost2k()}
                  title="官网提升 2K 画质：把这条 768P 视频连同当时的提示词和素材（多图 / 音频 / 首尾帧）交给 MiniMax 官方再生成 2K，旧视频保持不变。本地文件超过 40MB 时点击后会要求填公网源视频地址。"
                  aria-label="官网提升 2K 画质"
                >
                  {regenerating ? <span className="boost-2k-spinner" aria-hidden="true" /> : <Boost2kIcon />}
                </button>
              )}
              <button
                type="button"
                className="detail-icon-btn"
                onClick={() => void handleCopyPrompt()}
                title="复制提示词"
                aria-label="复制提示词"
              >
                <Copy size={16} strokeWidth={2.1} aria-hidden="true" />
              </button>
              {activeState === 'ready' && active?.result_url && (
                <a
                  className="detail-icon-btn"
                  href={active.result_url}
                  download
                  target="_blank"
                  rel="noreferrer"
                  title="下载当前资源"
                  aria-label="下载当前资源"
                >
                  <Download size={16} strokeWidth={2.1} aria-hidden="true" />
                </a>
              )}
              <button
                type="button"
                className="detail-icon-btn"
                disabled={actionBusy}
                onClick={() => void handleArchive()}
                title={item.archived_at ? '恢复归档' : '归档'}
                aria-label={item.archived_at ? '恢复归档' : '归档'}
              >
                {item.archived_at ? (
                  <ArchiveRestore size={16} strokeWidth={2.1} aria-hidden="true" />
                ) : (
                  <Archive size={16} strokeWidth={2.1} aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="detail-icon-btn is-danger"
                disabled={actionBusy || !canDeleteActive}
                onClick={() => void handleDeleteActiveAsset()}
                title={
                  canDeleteActive
                    ? serverAssets.length <= 1
                      ? '删除当前资源（将同时清除本条记录）'
                      : '删除当前图片/视频'
                    : '处理中的资源不能删除'
                }
                aria-label="删除当前资源"
              >
                <Trash2 size={16} strokeWidth={2.1} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="detail-prompt-bar">
            <div className="detail-prompt-text" title={activePrompt}>
              {activePrompt || '（该资源暂无提示词）'}
            </div>
          </div>
          {/* 归档详情页以前只在工具栏留一个归档图标：用户既看不出这条记录已归档，也不知道
              「不能继续生成」的解法就在眼前。 */}
          {/* 归档只是「不在画廊里」，不是编辑锁：这里只说明状态，生成/编辑照常可用，
              提交时服务端会把记录自动恢复（见 server 的 restoreArchivedGeneration）。 */}
          {item.archived_at ? (
            <div className="detail-archived-bar" role="status">
              <span className="detail-archived-label">已归档</span>
              <span className="detail-archived-text">
                这条记录不在画廊里；继续生成或编辑会自动把它恢复到画廊。
              </span>
              <button type="button" disabled={actionBusy} onClick={handleRestore}>
                {actionBusy ? '恢复中...' : '立即恢复'}
              </button>
            </div>
          ) : null}
          <div className="detail-meta">
            <div className="detail-meta-chips" aria-label="当前资源信息">
              {metaChips.map((chip) => (
                <span key={chip.key} className={`detail-meta-chip tone-${chip.tone}`}>
                  {chip.label}
                </span>
              ))}
              <time className="detail-meta-time tabular-nums" dateTime={item.created_at}>
                {new Date(item.created_at).toLocaleString('zh-CN')}
              </time>
            </div>
            {contextHint ? <div className="detail-context-hint">{contextHint}</div> : null}
          </div>
          {item.error_message && !active && (
            <div className="detail-error" role="alert">
              <strong>{item.error_code || '任务失败'}</strong>
              <span>{item.error_message}</span>
              {item.error_retryable && <span>建议稍后重试。</span>}
            </div>
          )}
          {/* 操作结果（重新下载、2K 提升、归档、删除）走右上角通知：这些提示原来挤在
              预览区下方，滚出视口或被海报挡住时看不到，失败尤其容易被忽略。 */}
          {/* 后处理失败时视频本身仍然可用，所以不会落在上面的 failed 分支；单独说清楚，
              否则用户勾了电影质感却拿到原片，界面上一点提示都没有。 */}
          {stringValue(generationMeta.post_process_error) && (
            <div className="detail-error" role="status">
              <strong>成片后处理未生效</strong>
              <span>{stringValue(generationMeta.post_process_error)}</span>
              <span>这条视频仍是可用的未处理版本。</span>
            </div>
          )}
          {/* 默认路径只靠工具栏里的 2K 图标；只有官方要求公网源视频时才展开这一行。 */}
          {canBoost2k && boostNeedsUrl && (
            <div className="detail-boost-url">
              <input
                type="url"
                className="detail-boost-url-input"
                value={regenerationSourceUrl}
                onChange={(event) => setRegenerationSourceUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && regenerationSourceUrl.trim() && !regenerating) {
                    event.preventDefault();
                    void handleBoost2k();
                  }
                }}
                placeholder="这台机器上的视频官方拉不到，请填公网 768P 源视频 URL"
                disabled={regenerating}
                aria-label="公网 768P 源视频地址"
              />
              <button
                type="button"
                className="detail-icon-btn detail-boost-url-submit"
                disabled={regenerating || !regenerationSourceUrl.trim()}
                onClick={() => void handleBoost2k()}
                title="按这个公网地址提升到 2K"
                aria-label="按公网地址提升到 2K"
              >
                {regenerating ? <span className="boost-2k-spinner" aria-hidden="true" /> : <Boost2kIcon />}
              </button>
            </div>
          )}
        </section>
      </main>

      <aside className="detail-inspector" aria-label="素材信息与生成设置">
        <div className="detail-inspector-scroll">
          <section className="detail-create-card" aria-labelledby="detail-create-heading">
            <div className="detail-section-heading detail-create-heading">
              <div>
                <strong id="detail-create-heading">生成与编辑</strong>
              </div>
            </div>
            {active && optimizeNotice && (
              <details className="detail-optimize-notice" key={active.id}>
                <summary>优化详情 · 有提示</summary>
                <p>优化过程有调整或校验提示，生成已继续。完整记录如下：</p>
                <div className="detail-optimize-report" tabIndex={0} aria-label="提示词优化完整记录">
                  {optimizeNotice}
                </div>
              </details>
            )}
            {originalImagePreviewUrl && (
              <section className="detail-input-reference" aria-label="本次生成使用的参考图">
                <strong>本次生成使用的参考图</strong>
                <a href={originalImagePreviewUrl} target="_blank" rel="noreferrer" aria-label="查看本次参考原图">
                  <img src={originalImagePreviewUrl} alt="本次生成使用的参考图" />
                  <span>查看原图 ↗</span>
                </a>
              </section>
            )}
            <Composer
              compact
              initialPrompt={activePrompt}
              defaultType={
                active?.kind === 'video' || activeLocal?.kind === 'video' ? 'video' : 'image'
              }
              // Only pass ready media as edit/i2v source. Failed/pending slots still keep generationId
              // so send stays enabled for retry on the same record.
              sourceAsset={active && assetStatus(active) === 'ready' ? active : null}
              videoReplayInput={videoReplayInput}
              imageReplayInput={imageReplayInput}
              generationId={item.id}
              continuationDraft={continuationDraft}
              onGeneratingStart={({ kind, count, prompt, mode }) => {
                const next = Array.from({ length: count }, (_, i) => ({
                  key: `local-${Date.now()}-${i}`,
                  kind,
                  prompt,
                  mode,
                }));
                setLocalPlaceholders((prev) => [...prev, ...next]);
              }}
              onUpdated={(next) => {
                // The submit response already carries this record's real pending
                // slots, so the optimistic ones have done their job.
                setLocalPlaceholders([]);
                onUpdated(next);
              }}
            />
          </section>
        </div>
      </aside>
    </div>
  );
}
