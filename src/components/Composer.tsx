import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
} from 'react';
import { ArrowUp, ImagePlus, Pencil, RotateCcw, Sparkles, Video } from 'lucide-react';
import {
  DIRECTING_METHOD_CATALOG,
  DIRECTING_METHOD_LABELS,
} from '../../shared/directing-method-catalog';
import { autoDlSupportsSquare, isAutoDlTitiWorkflow, isAutoDlTitimWorkflow } from '../../shared/autodl-workflows';
import {
  H3_PROMPT_LANGUAGES,
  H3_PROMPT_LANGUAGE_LABELS,
  type H3PromptLanguage,
} from '../../shared/h3-prompt-language';
import { CharacterPicker } from './CharacterPicker';
import { notify } from '../notifications';
import { API_BASE_URL } from '../api';
import { storyboardImagePrompt, storyboardImageReference } from '../storyboard-image';
import { compileStoryboardPrompt, formatStoryboardTimecode, storyboardPlanError } from '../../shared/storyboard-plan';
import { storyboardShotBudget } from '../../shared/storyboard-pacing';
import { type StoryboardVideoSelection } from './StoryboardVideoSource';
import { type StoryboardVideoTarget } from '../../shared/storyboard-video';
import {
  checkHealth,
  analyzeStoryboard,
  analyzeStoryboardVideo,
  compileStoryboardVideo,
  type StoryboardVideoAnalysis,
  generateStoryboardImage,
  generateImage,
  generateVideo,
  getAutoDlVideoWorkflows,
  listSceneProfiles,
  waitForGeneration,
  type AutoDlWorkflowChoice,
  type GenerationResponse,
  type GenerationType,
  type DirectingMethodPreset,
  type DirectingMethodStrength,
  type SceneProfile,
  type StoryboardAnalysisResponse,
  uploadVchatVideo,
} from '../api';
import {
  VIDEO_DURATION_MIN,
  VIDEO_DURATION_MAX,
  GOANYAI_DURATION_MIN,
  GOANYAI_DURATION_MAX,
  clampVideoDuration,
  defaultOptimizePrompt,
  IMAGE_RESOLUTIONS,
  IMAGE_RATIOS,
  VIDEO_RATIOS,
  STORYBOARD_TECHNIQUES,
  OPTIMIZE_MODE_LABELS,
  DIRECTING_STRENGTH_LABELS,
  MAX_REFERENCE_BYTES,
  assetUrl,
  probeUrl,
  sourceRatioCache,
  readFileAsDataUrl,
  normalizeLoraPath,
  nearestRatio,
  loadImageSize,
  loadVideoSize,
  extractVideoReferenceFrames,
  type SubmitIntent,
  type AutoDlVideoMode,
  type VideoInputStrategy,
  type LocalZImageLoraInput,
  type ComposerProps,
  type SelectablePromptOptimizeMode,
} from './composer/composer-utils';
export type { ImageReplayInput, VideoReplayInput } from './composer/composer-utils';
import { StoryboardModal } from './composer/StoryboardModal';

export function Composer({
  onCreated,
  onUpdated,
  onGeneratingStart,
  initialPrompt = '',
  defaultType = 'image',
  sourceAsset = null,
  videoReplayInput = null,
  imageReplayInput = null,
  generationId,
  compact = false,
  continuationDraft = null,
}: ComposerProps) {
  // generationId alone means "append/retry on this record" (even with no ready asset).
  const inDetail = Boolean(generationId);
  const sourceIsImage = sourceAsset?.kind === 'image' && Boolean(assetUrl(sourceAsset));
  const sourceIsVideo = sourceAsset?.kind === 'video' && Boolean(assetUrl(sourceAsset));
  const sourceImageUrl = sourceIsImage ? assetUrl(sourceAsset) : '';
  const sourceVideoUrl = sourceIsVideo ? assetUrl(sourceAsset) : '';
  // A failed or pending video slot has no playable file to select, but the record still
  // carries the request that produced it, and replaying that request is the retry path.
  // It only stands in for a missing source when the request has one of its own: the server
  // rejects a detail video generation with neither a source image nor reference images.
  const replayCarriesSource = Boolean(
    videoReplayInput?.image_url || videoReplayInput?.reference_image_urls?.length,
  );
  const hasVideoReplay =
    Boolean(videoReplayInput) && !sourceIsImage && (sourceIsVideo || replayCarriesSource);

  const [type, setType] = useState<GenerationType>(defaultType);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [aspectRatio, setAspectRatio] = useState(defaultType === 'image' ? '2:3' : '16:9');
  const [resolution, setResolution] = useState(defaultType === 'image' ? '1k' : '720p');
  const [duration, setDuration] = useState(10);
  // Typed seconds live in their own string so a half-typed or out-of-range value
  // never becomes the submitted one; the field commits on change/blur.
  const [durationText, setDurationText] = useState('10');
  // Video model comes from server capability binding (settings), never hard-coded 1.0/1.5.
  const [boundVideoModelId, setBoundVideoModelId] = useState('');
  const [boundVideoFamily, setBoundVideoFamily] = useState('');
  // AutoDL 工作流目录与本次覆盖（空串 = 跟随设置页绑定）。803 另有高速/高质开关。
  const [autoDlWorkflows, setAutoDlWorkflows] = useState<AutoDlWorkflowChoice[]>([]);
  const [autoDlWorkflowId, setAutoDlWorkflowId] = useState('');
  const [autoDlSpeedMode, setAutoDlSpeedMode] = useState<'fast' | 'quality'>('quality');
  const [boundImageModelId, setBoundImageModelId] = useState('');
  const [boundImageFamily, setBoundImageFamily] = useState('');
  const [loraInputs, setLoraInputs] = useState<LocalZImageLoraInput[]>([]);
  const [autoDlVideoMode, setAutoDlVideoMode] = useState<AutoDlVideoMode>('text');
  const [videoInputStrategy, setVideoInputStrategy] = useState<VideoInputStrategy>('reference');
  const [count, setCount] = useState(1);
  const [optimizePrompt, setOptimizePrompt] = useState(() => defaultOptimizePrompt(defaultType));
  const [characterIds, setCharacterIds] = useState<string[]>([]);
  const [characterValidation, setCharacterValidation] = useState('');
  const [optimizeMode, setOptimizeMode] = useState<SelectablePromptOptimizeMode>('h3_style');
  // 最终提示词散文语言：默认跟随源提示，选中英文/中文后写手、分镜计划与语言守卫统一按它来。
  const [promptLanguage, setPromptLanguage] = useState<H3PromptLanguage>('auto');
  const [directingMethodPreset, setDirectingMethodPreset] = useState<DirectingMethodPreset>('none');
  const [directingMethodStrength, setDirectingMethodStrength] = useState<DirectingMethodStrength>('medium');
  const [directingMethodShotReconstruction, setDirectingMethodShotReconstruction] = useState(true);
  const [directingMethodNarrativeReconstruction, setDirectingMethodNarrativeReconstruction] = useState(false);
  // Pasted reference image is kept locally until submission (home or detail).
  const [pasteSourceDataUrl, setPasteSourceDataUrl] = useState('');
  const [storyboardImages, setStoryboardImages] = useState<string[]>([]);
  const [storyboardSource, setStoryboardSource] = useState<'images' | 'video'>('images');
  const [storyboardVideo, setStoryboardVideo] = useState<StoryboardVideoSelection | null>(null);
  const [storyboardVideoUploading, setStoryboardVideoUploading] = useState(false);
  const [storyboardVideoAnalysis, setStoryboardVideoAnalysis] = useState<StoryboardVideoAnalysis | null>(null);
  const [storyboardVideoCorrections, setStoryboardVideoCorrections] = useState('');
  const [storyboardTargets, setStoryboardTargets] = useState<StoryboardVideoTarget[]>([]);
  const [storyboardPlanImages, setStoryboardPlanImages] = useState<string[]>([]);
  const [storyboardPlanImageLabels, setStoryboardPlanImageLabels] = useState<string[]>([]);
  const storyboardVideoRef = useRef<HTMLVideoElement>(null);
  const storyboardImageLimit = storyboardSource === 'video' ? 8 : 12;
  const [storyboardTheme, setStoryboardTheme] = useState('');
  const [storyboardTechnique, setStoryboardTechnique] = useState('graphic');
  const selectedStoryboardTechnique = STORYBOARD_TECHNIQUES.find((item) => item.value === storyboardTechnique)!;
  const [storyboard, setStoryboard] = useState<StoryboardAnalysisResponse | null>(null);
  const [storyboardLoading, setStoryboardLoading] = useState(false);
  const [storyboardImageLoading, setStoryboardImageLoading] = useState(false);
  const [storyboardImage, setStoryboardImage] = useState<GenerationResponse | null>(null);
  const [storyboardImageError, setStoryboardImageError] = useState('');
  const storyboardImageKeyRef = useRef<string | null>(null);
  const storyboardBusy = storyboardLoading || storyboardImageLoading || storyboardVideoUploading;
  const storyboardReferenceImages = storyboardSource === 'video' ? storyboardPlanImages : storyboardImages;
  /**
   * 场景模型图是可选的空间参考：选了它，索引板第一格标 `Reference S1`，
   * 分镜格的机位号就能回指图上标出的机位点。只用有模型图的场景。
   */
  const [storyboardScenes, setStoryboardScenes] = useState<SceneProfile[]>([]);
  const [storyboardSceneId, setStoryboardSceneId] = useState('');
  const [storyboardScenesLoading, setStoryboardScenesLoading] = useState(false);
  const storyboardScene = storyboardScenes.find((scene) => scene.id === storyboardSceneId && scene.modelImageUrl) || null;
  const storyboardReferenceTotal = storyboardReferenceImages.length + (storyboardScene?.modelImageUrl ? 1 : 0);
  const storyboardVideoRangeError = storyboardSource !== 'video' ? '' : !storyboardVideo ? '先上传视频，再分析复刻方案。' : storyboardVideo.start < 0 || storyboardVideo.end > storyboardVideo.upload.probe.durationSeconds || storyboardVideo.end - storyboardVideo.start < 4 || storyboardVideo.end - storyboardVideo.start > 15.001 ? '请选择原片中连续的 4–15 秒；起止时间不能超出原片。' : '';
  const storyboardTarget = (index: number): StoryboardVideoTarget => storyboardTargets[index] || (['actor_a', 'actor_b', 'scene', 'style'] as const)[Math.min(index, 3)];
  const storyboardImageAsset = storyboardImage?.assets.find((asset) => asset.kind === 'image' && asset.status === 'ready');
  const [storyboardError, setStoryboardError] = useState('');
  const [storyboardNotice, setStoryboardNotice] = useState('');
  const [showStoryboardModal, setShowStoryboardModal] = useState(false);
  const [continuationSheetUrl, setContinuationSheetUrl] = useState('');
  const appliedContinuationKey = useRef('');

  // 「续写视频」只装填原视频素材与末秒分镜图；下一段/时长/画幅仍由这里填写，不在此提交。
  useEffect(() => {
    const draft = continuationDraft;
    if (!draft || draft.key === appliedContinuationKey.current) return;
    appliedContinuationKey.current = draft.key;
    setType('video');
    setRatioPinned(true); // 装填后锁住当前画幅，不让源片比例异步探测改动用户所见
    setAutoDlVideoMode('multi');
    setVideoInputStrategy('reference');
    setPasteSourceDataUrl('');
    setExtraReferenceDataUrls(draft.referenceImageUrls.slice(0, 8));
    setReferenceAudioDataUrls(draft.referenceAudioUrls.slice(0, 3));
    setContinuationSheetUrl(draft.sheetUrl);
    setError('');
    setStatus('');
  }, [continuationDraft]);
  const [storyboardView, setStoryboardView] = useState<'prompt' | 'plan' | 'image'>('prompt');
  const storyboardRequestRef = useRef(0);
  const storyboardFileInputRef = useRef<HTMLInputElement>(null);
  const [storyboardInstruction, setStoryboardInstruction] = useState('');
  const [storyboardDuration, setStoryboardDuration] = useState(15);
  const [storyboardRatio, setStoryboardRatio] = useState('16:9');
  /** 'auto' = 按目标时长和动作内容定镜数；数字 = 用户明确指定。不再固定 9 镜。 */
  const [storyboardShots, setStoryboardShots] = useState<'auto' | number>('auto');
  const storyboardAutoBudget = storyboardShotBudget(storyboardDuration);
  const storyboardRequestedShots = storyboardShots === 'auto' ? undefined : storyboardShots;
  const storyboardActiveBudget = storyboardShotBudget(storyboardDuration, storyboardRequestedShots);
  const [storyboardPrompt, setStoryboardPrompt] = useState('');
  const [storyboardImageSource, setStoryboardImageSource] = useState('');
  const storyboardPlanStale = Boolean(storyboard && storyboardPrompt !== storyboard.prompt);
  const storyboardPlanValidation = storyboard ? storyboardPlanError(storyboard) : '';
  const storyboardImageStale = Boolean(storyboardImage && (storyboardPlanStale || storyboardImageSource !== storyboardPrompt));

  // 场景库只读一次（每次打开弹窗重置）：目录很少变，不必跟着输入反复请求。
  const storyboardScenesLoadedRef = useRef(false);
  useEffect(() => {
    if (!showStoryboardModal || storyboardView !== 'image' || storyboardScenesLoadedRef.current) return;
    storyboardScenesLoadedRef.current = true;
    setStoryboardScenesLoading(true);
    listSceneProfiles()
      .then(({ items }) => setStoryboardScenes(items.filter((scene) => Boolean(scene.modelImageUrl))))
      .catch(() => setStoryboardScenes([]))
      .finally(() => setStoryboardScenesLoading(false));
  }, [showStoryboardModal, storyboardView]);

  const resetStoryboardResult = () => {
    setStoryboard(null);
    setStoryboardVideoAnalysis(null);
    setStoryboardPlanImages([]);
    setStoryboardPlanImageLabels([]);
    setStoryboardImage(null);
    setStoryboardVideoCorrections('');
    setStoryboardError('');
    setStoryboardNotice('');
    storyboardImageKeyRef.current = null;
  };

  const updateStoryboardPlan = (plan: StoryboardAnalysisResponse) => {
    let elapsed = 0;
    const shots = plan.shots.map(shot => {
      const timecode = formatStoryboardTimecode(elapsed / 10);
      elapsed += Math.round(shot.duration_sec * 10);
      return { ...shot, timecode };
    });
    const updated = { ...plan, shots, prompt: compileStoryboardPrompt({ ...plan, shots }) };
    setStoryboard(updated);
    setStoryboardPrompt(updated.prompt);
    setStoryboardNotice('镜头计划已同步到提示词。');
    storyboardImageKeyRef.current = null;
  };
  const [tailFrameDataUrl, setTailFrameDataUrl] = useState('');
  const [extraReferenceDataUrls, setExtraReferenceDataUrls] = useState<string[]>([]);
  /** TiTiM 的追踪对象：英文检测类型，空表示上游默认 person。 */
  const [subjectReplace, setSubjectReplace] = useState('');
  const [referenceAudioDataUrls, setReferenceAudioDataUrls] = useState<string[]>([]);
  const [referenceFrameTimes, setReferenceFrameTimes] = useState<number[]>([]);
  const [referenceVideoName, setReferenceVideoName] = useState('');
  const [showVideoReference, setShowVideoReference] = useState(false);
  const [videoReferenceUrl, setVideoReferenceUrl] = useState('');
  const [videoReferenceName, setVideoReferenceName] = useState('');
  const [uploadingVideoReference, setUploadingVideoReference] = useState(false);
  const videoReferenceInputRef = useRef<HTMLInputElement>(null);
  const [extractingReferences, setExtractingReferences] = useState(false);
  /** 镜头质感预设 id；空串表示不预设（保持现状）。 */
  const [stylePreset, setStylePreset] = useState('');
  const [styleBackgroundSource, setStyleBackgroundSource] = useState<{ index: number; url: string } | null>(null);
  // 成片后处理：都在本地 ffmpeg 里做，不重新生成、不产生上游费用。
  // 「电影质感」对应 shared/video-post-process.ts 的 cinemaGrade，「插帧」对应 outputFps 48。
  const [postProcessCinemaGrade, setPostProcessCinemaGrade] = useState(false);
  const [postProcessInterpolate, setPostProcessInterpolate] = useState(true);
  const [showRatioMenu, setShowRatioMenu] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const tailFileInputRef = useRef<HTMLInputElement>(null);
  const audioFileInputRef = useRef<HTMLInputElement>(null);
  const referenceVideoFileInputRef = useRef<HTMLInputElement>(null);
  const ratioWrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // The output spec belongs to the user: once the ratio is pinned it stays put,
  // and source auto-detection may only fill a ratio the user has not set.
  const [ratioPinned, setRatioPinned] = useState(false);
  // Without a playable video there are no frames to extract, so replay is the only
  // strategy that can submit; the strategy toggle is not even offered in that case.
  const replayingVideo = hasVideoReplay && (videoInputStrategy === 'replay' || (!sourceIsVideo && !pasteSourceDataUrl));

  // Auto-grow prompt field between 1 and 4 lines (detail + home share the same control).
  const resizePromptField = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const styles = window.getComputedStyle(el);
    const lineHeight = Number.parseFloat(styles.lineHeight) || 22.4;
    const padY =
      (Number.parseFloat(styles.paddingTop) || 0) + (Number.parseFloat(styles.paddingBottom) || 0);
    const maxH = lineHeight * 8 + padY;
    el.style.overflowY = el.scrollHeight > maxH + 1 ? 'auto' : 'hidden';
  }, []);

  // When switching thumbs in detail, show that asset's own prompt.
  useEffect(() => {
    setPrompt(initialPrompt || '');
  }, [initialPrompt, sourceAsset?.id]);

  useEffect(() => {
    setPasteSourceDataUrl('');
    setTailFrameDataUrl('');
    setExtraReferenceDataUrls([]);
    setReferenceAudioDataUrls([]);
    setReferenceFrameTimes([]);
    setReferenceVideoName('');
    setShowVideoReference(false);
    setVideoReferenceUrl('');
    setVideoReferenceName('');
    setExtractingReferences(false);
    setStylePreset(videoReplayInput?.style_preset ? 'auto' : '');
    setDirectingMethodPreset(videoReplayInput?.directing_method_preset || 'none');
    setDirectingMethodStrength(videoReplayInput?.directing_method_strength || 'medium');
    setDirectingMethodShotReconstruction(videoReplayInput?.directing_method_shot_reconstruction ?? true);
    setDirectingMethodNarrativeReconstruction(videoReplayInput?.directing_method_narrative_reconstruction ?? false);
    // 重新生成沿用当时选的提示词语言；旧记录没有这个字段就回到 `auto`。
    setPromptLanguage(videoReplayInput?.prompt_language || 'auto');
    setVideoInputStrategy('reference');
  }, [
    sourceAsset?.id,
    videoReplayInput?.style_preset,
    videoReplayInput?.prompt_language,
    videoReplayInput?.directing_method_preset,
    videoReplayInput?.directing_method_strength,
    videoReplayInput?.directing_method_shot_reconstruction,
    videoReplayInput?.directing_method_narrative_reconstruction,
  ]);

  useEffect(() => {
    resizePromptField();
  }, [prompt, resizePromptField, inDetail, compact]);

  // Keep request summary and provider-specific controls in sync with settings.
  useEffect(() => {
    let cancelled = false;
    const loadWorkflowCatalog = async () => {
      try {
        const catalog = await getAutoDlVideoWorkflows();
        if (!cancelled) setAutoDlWorkflows(catalog.items);
      } catch {
        if (!cancelled) setAutoDlWorkflows([]);
      }
    };
    const loadBoundVideoModel = async () => {
      void loadWorkflowCatalog();
      try {
        const health = await checkHealth(false);
        const modelId = health.bindings?.video?.modelId?.trim() || '';
        const family = health.bindings?.video?.family || '';
        const imageModelId = health.bindings?.image?.modelId?.trim() || '';
        const imageFamily = health.bindings?.image?.family || '';
        if (!cancelled) {
          setBoundVideoModelId(modelId);
          setBoundVideoFamily(family);
          setBoundImageModelId(imageModelId);
          setBoundImageFamily(imageFamily);
        }
      } catch {
        if (!cancelled) {
          setBoundVideoModelId('');
          setBoundVideoFamily('');
          setBoundImageModelId('');
          setBoundImageFamily('');
        }
      }
    };
    void loadBoundVideoModel();
    const onFocus = () => void loadBoundVideoModel();
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  // Keeps the committed seconds and the editable text in step, so replaying a
  // version or resetting the field never leaves the two disagreeing.
  const applyDuration = (value: string | number) => {
    const next = clampVideoDuration(value, duration, videoDurationMin, videoDurationMax);
    setDuration(next);
    setDurationText(String(next));
  };

  const isAutoDlVideo = boundVideoFamily === 'autodl';
  // 覆盖优先：用户在输出规格里选了别的工作流，就按它提交；没选才跟随绑定。
  const selectedAutoDlWorkflowId = autoDlWorkflowId || boundVideoModelId;
  const selectedAutoDlWorkflow =
    autoDlWorkflows.find((item) => item.id === selectedAutoDlWorkflowId) || null;
  const showAutoDlWorkflowPicker = isAutoDlVideo && type === 'video' && autoDlWorkflows.length > 0;
  // 803 是唯一带「高速 / 高质」开关的工作流；其它工作流的上游没有这个入参。
  const showAutoDlSpeedSwitch = showAutoDlWorkflowPicker && Boolean(selectedAutoDlWorkflow?.supportsSpeedMode);
  const boundAutoDlWorkflowLabel = useMemo(
    () =>
      autoDlWorkflows.find((item) => item.id === boundVideoModelId)?.label ||
      boundVideoModelId ||
      '未绑定',
    [autoDlWorkflows, boundVideoModelId],
  );
  // 官方 MiniMax H3：只有它认 768P / 2K 两档，极速版 Max 没有 2K。
  const isMiniMaxVideo = boundVideoFamily === 'minimax';
  const isMiniMaxFastVideo = isMiniMaxVideo && /h3-?max/i.test(boundVideoModelId || '');
  // GoAnyAI：视频时长 4–30 秒，分辨率只有 480p / 768p 两档。
  const isGoAnyAiVideo = boundVideoFamily === 'goanyai';
  /**
   * TiTi 角色替换：选中的工作流（或绑定）就是它时，整个视频面板切成「一张角色图 +
   * 一段引导视频」的编辑模式——不能再用文生 / 首尾帧 / 多图音频的入参形状提交。
   */
  // 目录说这个工作流需要引导视频（TiTi / TiTiM），就是编辑型的「角色替换」形态。
  const isTitiWorkflow =
    isAutoDlVideo &&
    (Boolean(selectedAutoDlWorkflow?.requiresGuideVideo) ||
      isAutoDlTitiWorkflow(selectedAutoDlWorkflowId));
  const isTitiMode = isAutoDlVideo && autoDlVideoMode === 'titi';
  /** 这条工作流能吃几张角色图：TiTi 1 张，TiTiM 到 9 张（一张换一个角色）。 */
  const characterImageLimit = Math.max(
    1,
    selectedAutoDlWorkflow?.maxCharacterImages ??
      (isAutoDlTitimWorkflow(selectedAutoDlWorkflowId) ? 9 : 1),
  );
  const isMultiCharacterReplace = isTitiWorkflow && characterImageLimit > 1;
  const videoDurationMin = isTitiWorkflow ? 5 : isGoAnyAiVideo ? GOANYAI_DURATION_MIN : VIDEO_DURATION_MIN;
  const videoDurationMax = isTitiWorkflow ? 25 : isGoAnyAiVideo ? GOANYAI_DURATION_MAX : VIDEO_DURATION_MAX;
  // 1:1 is a per-workflow capability, not a per-mode one: only the original
  // 15s multi-image workflow lacks a square option (u08 / u24 / 文生 / 首尾帧
  // all document `768p(1:1)`).
  const autoDlSquareBlocked =
    isAutoDlVideo &&
    (autoDlVideoMode === 'multi' || autoDlVideoMode === 'titi') &&
    !autoDlSupportsSquare(selectedAutoDlWorkflowId);
  const isSquareBlockedFor = (mode: 'text' | 'frames' | 'multi' | 'titi') =>
    isAutoDlVideo &&
    (mode === 'multi' || mode === 'titi') &&
    !autoDlSupportsSquare(selectedAutoDlWorkflowId);
  const isLocalZImage = boundImageFamily === 'local-z-image' && Boolean(boundImageModelId);
  // OpenAI 系图片模型（gpt-image-*）认 size 而不是 xAI 的 resolution，档位里多一个 4K。
  const isOpenAiImage = boundImageFamily === 'openai-image';
  const imageResolutionOptions = useMemo(
    () => (isOpenAiImage ? ['1k', '2k', '4k'] : [...IMAGE_RESOLUTIONS]),
    [isOpenAiImage],
  );
  const videoResolutionOptions = useMemo(
    () =>
      isAutoDlVideo
        ? isTitiWorkflow
          ? ['768p']
          : ['480p', '768p']
        : isMiniMaxVideo
          ? isMiniMaxFastVideo
            ? ['480p', '768p']
            : ['768p', '2k']
          : isGoAnyAiVideo
            ? ['480p', '768p']
            : ['480p', '720p', '1080p'],
    [isAutoDlVideo, isGoAnyAiVideo, isMiniMaxFastVideo, isMiniMaxVideo, isTitiWorkflow],
  );
  const videoResolutionDefault = isAutoDlVideo || isMiniMaxVideo || isGoAnyAiVideo ? '768p' : '720p';

  const configuredLoras = useMemo(
    () => loraInputs
      .map((item) => ({ path: normalizeLoraPath(item.path), strength: Number(item.strength) }))
      .filter((item) => item.path),
    [loraInputs],
  );

  const loraValidationMessage = useMemo(() => {
    for (const [index, item] of loraInputs.entries()) {
      const path = normalizeLoraPath(item.path);
      if (!path) continue;
      if (!/\.(safetensors|pt|ckpt)$/i.test(path)) {
        return `LoRA #${index + 1} 文件必须是 .safetensors、.pt 或 .ckpt`;
      }
      const strength = Number(item.strength);
      if (!item.strength.trim() || !Number.isFinite(strength) || strength < -100 || strength > 100) {
        return `LoRA #${index + 1} 权重必须在 -100 到 100 之间`;
      }
    }
    return '';
  }, [loraInputs]);

  useEffect(() => {
    if (!isAutoDlVideo || type !== 'video') return;
    if (resolution !== '480p' && resolution !== '768p') setResolution('768p');
    if (sourceIsImage && autoDlVideoMode === 'text') setAutoDlVideoMode('multi');
    if (sourceIsVideo && !replayingVideo && autoDlVideoMode === 'text') setAutoDlVideoMode('multi');
  }, [autoDlVideoMode, isAutoDlVideo, replayingVideo, resolution, sourceIsImage, sourceIsVideo, type]);

  // 切换 H3 / H3-Max 绑定后，2K 与 480P 档位可能不再合法，落回 768P。
  useEffect(() => {
    if (!isMiniMaxVideo || type !== 'video') return;
    if (!videoResolutionOptions.includes(resolution)) setResolution('768p');
  }, [isMiniMaxVideo, resolution, type, videoResolutionOptions]);

  // GoAnyAI 只有 480p / 768p 两档，时长下限 4 秒：切换绑定后把越界的值拉回合法区间。
  useEffect(() => {
    if (!isGoAnyAiVideo || type !== 'video') return;
    if (!videoResolutionOptions.includes(resolution)) setResolution('768p');
    if (duration < videoDurationMin) {
      setDuration(videoDurationMin);
      setDurationText(String(videoDurationMin));
    }
  }, [duration, isGoAnyAiVideo, resolution, type, videoDurationMin, videoResolutionOptions]);

  // 角色替换（TiTi 单角色 / TiTiM 多角色）是独立的入参形状：选中它切到 titi 模式，
  // 选走时退回文生 / 多图音频。
  useEffect(() => {
    if (!isAutoDlVideo || type !== 'video' || replayingVideo) return;
    if (isTitiWorkflow) {
      if (autoDlVideoMode !== 'titi') setAutoDlVideoMode('titi');
      if (!videoResolutionOptions.includes(resolution)) setResolution('768p');
      if (aspectRatio === '1:1') setAspectRatio('16:9');
      return;
    }
    if (autoDlVideoMode === 'titi') {
      setAutoDlVideoMode(sourceIsImage || sourceIsVideo ? 'multi' : 'text');
      setSubjectReplace('');
    }
  }, [
    aspectRatio,
    autoDlVideoMode,
    isAutoDlVideo,
    isTitiWorkflow,
    replayingVideo,
    resolution,
    sourceIsImage,
    sourceIsVideo,
    type,
    videoResolutionOptions,
  ]);

  // TiTi 时长 5–25 秒：切过来时把越界的值拉回区间，避免提交时才被服务端拦下。
  useEffect(() => {
    if (!isTitiWorkflow || type !== 'video') return;
    if (duration < videoDurationMin || duration > videoDurationMax) {
      const next = Math.min(videoDurationMax, Math.max(videoDurationMin, duration));
      setDuration(next);
      setDurationText(String(next));
    }
  }, [duration, isTitiWorkflow, type, videoDurationMax, videoDurationMin]);

  // 图片源在 gpt-image 与其它家族之间切换时，4K 档位可能不再合法，落回 1K。
  useEffect(() => {
    if (type !== 'image') return;
    if (!imageResolutionOptions.includes(resolution)) setResolution('1k');
  }, [imageResolutionOptions, resolution, type]);

  // Close aspect-ratio menu on outside click / Escape.
  useEffect(() => {
    if (!showRatioMenu) return;

    const onPointerDown = (event: MouseEvent) => {
      const root = ratioWrapRef.current;
      if (!root) return;
      if (event.target instanceof Node && !root.contains(event.target)) {
        setShowRatioMenu(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowRatioMenu(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showRatioMenu]);

  /** 多图参考 / 多角色替换的槽位数：主图占 1 张，其余进「补充图」。 */
  const roleImageLimit = isMultiCharacterReplace ? characterImageLimit : 9;
  const roleImageLabel = isMultiCharacterReplace ? '多角色替换' : 'AutoDL 多图参考';

  /**
   * 把新图并进主图 + 补充图（多图参考与多角色替换共用一套上传 / 粘贴逻辑）：
   * 主图位置空着就把第一张放主图，其余进补充图，总数不超过 roleImageLimit。
   */
  const appendRoleImages = (urls: string[]): { accepted: number; capped: boolean } => {
    const hasPrimary = Boolean(
      isMultiCharacterReplace ? pasteSourceDataUrl || sourceImageUrl : sourceIsImage || pasteSourceDataUrl,
    );
    const currentCount = (hasPrimary ? 1 : 0) + extraReferenceDataUrls.length;
    const accepted = urls.slice(0, Math.max(0, roleImageLimit - currentCount));
    if (!accepted.length) return { accepted: 0, capped: urls.length > 0 };
    if (hasPrimary) {
      setExtraReferenceDataUrls((previous) =>
        [...previous, ...accepted].slice(0, roleImageLimit - 1),
      );
    } else {
      setPasteSourceDataUrl(accepted[0]);
      if (accepted.length > 1) {
        setExtraReferenceDataUrls((previous) =>
          [...previous, ...accepted.slice(1)].slice(0, roleImageLimit - 1),
        );
      }
    }
    return { accepted: accepted.length, capped: accepted.length < urls.length };
  };

  const applyPastedImage = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setError('只能粘贴图片');
      return;
    }
    if (file.size > MAX_REFERENCE_BYTES) {
      setError('参考图不能超过 25MB');
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      if (type === 'video') setVideoInputStrategy('reference');
      setStoryboardImages((previous) => [...previous, dataUrl].slice(0, 12));
      resetStoryboardResult();
      setStoryboardError('');
      setStoryboardNotice('已添加参考图，可点击“生成提示词”');
      if (type === 'video' && isAutoDlVideo && autoDlVideoMode === 'text' && !isMultiCharacterReplace) {
        setAutoDlVideoMode('multi');
      }
      if (type === 'video' && isAutoDlVideo && (autoDlVideoMode === 'multi' || isMultiCharacterReplace)) {
        const { accepted, capped } = appendRoleImages([dataUrl]);
        if (!accepted) {
          setError(`${roleImageLabel}最多 ${roleImageLimit} 张图片`);
          return;
        }
        if (capped) setError(`${roleImageLabel}最多 ${roleImageLimit} 张图片`);
      } else {
        setPasteSourceDataUrl(dataUrl);
      }
      setStatus(
        type === 'video' && isAutoDlVideo && (autoDlVideoMode === 'multi' || isMultiCharacterReplace)
          ? isMultiCharacterReplace
            ? '已加入角色图'
            : '已加入多图参考'
          : type === 'video'
            ? '已选择首帧图'
            : '已粘贴参考图（base64）',
      );
    } catch {
      setError('粘贴图片读取失败');
    }
  };

  const handleStoryboardFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    const selected = files.slice(0, Math.max(0, storyboardImageLimit - storyboardImages.length));
    if (files.length > selected.length) {
      setStoryboardError(`参考图最多 ${storyboardImageLimit} 张`);
      return;
    }
    const invalid = selected.find((file) => !file.type.startsWith('image/') || file.size > MAX_REFERENCE_BYTES);
    if (invalid) {
      setStoryboardError(invalid.size > MAX_REFERENCE_BYTES ? '每张参考图不能超过 25MB' : '只能添加图片');
      return;
    }
    void Promise.all(selected.map(readFileAsDataUrl))
      .then((urls) => {
        setStoryboardImages((previous) => [...previous, ...urls].slice(0, 12));
        resetStoryboardResult();
        setStoryboardError('');
        setStoryboardNotice('已添加参考图，可点击“生成提示词”');
      })
      .catch(() => setStoryboardError('参考图读取失败'));
  };

  const removeStoryboardImage = (index: number) => {
    setStoryboardTargets(storyboardImages.map((_url, imageIndex) => storyboardTarget(imageIndex)).filter((_target, imageIndex) => imageIndex !== index));
    setStoryboardImages((previous) => previous.filter((_url, itemIndex) => itemIndex !== index));
    resetStoryboardResult();
    setStoryboardError('');
    setStoryboardNotice('');
  };

  const clearStoryboard = () => {
    storyboardRequestRef.current += 1;
    setStoryboardImages([]);
    setStoryboardTargets([]);
    setStoryboardVideo(null);
    resetStoryboardResult();
    setStoryboardImage(null);
    setStoryboardImageError('');
    storyboardImageKeyRef.current = null;
    setStoryboardError('');
    setStoryboardNotice('');
  };

  useEffect(() => {
    if (!showStoryboardModal) return undefined;
    const dialog = document.querySelector<HTMLElement>('.storyboard-modal');
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.querySelector<HTMLElement>('[aria-label="关闭图推提示词"]')?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !dialog) return;
      const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, a[href], [tabindex="0"]')).filter(element => element.getClientRects().length > 0 && element.tabIndex >= 0);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    window.addEventListener('keydown', handleKey);
    return () => { window.removeEventListener('keydown', handleKey); previousFocus?.focus(); };
  }, [showStoryboardModal]);

  useEffect(() => {
    if (!showStoryboardModal) return undefined;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !storyboardLoading) setShowStoryboardModal(false);
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [showStoryboardModal, storyboardLoading]);

  const runStoryboardVideoCompile = async (confirmed: boolean) => {
    if (!storyboardVideoAnalysis || storyboardBusy) return;
    const requestId = ++storyboardRequestRef.current;
    setStoryboardLoading(true);
    setStoryboardError('');
    setStoryboardNotice(confirmed ? '正在合并视频动作与外观参考…' : '正在按当前正文同步镜头计划…');
    try {
      const result = await compileStoryboardVideo(storyboardVideoAnalysis.id, confirmed
        ? { confirmed: true, corrections: storyboardVideoCorrections.trim() }
        : { source_prompt: storyboardPrompt.trim() });
      if (storyboardRequestRef.current !== requestId) return;
      setStoryboard(result.plan);
      setStoryboardPrompt(result.plan.prompt);
      setStoryboardPlanImages(result.reference_images);
      setStoryboardPlanImageLabels(result.reference_labels);
      if (confirmed) { setStoryboardImage(null); setStoryboardView('prompt'); }
      setStoryboardImageError('');
      storyboardImageKeyRef.current = null;
      setStoryboardNotice(confirmed ? '复刻方案已生成。可编辑镜头、预览分镜图或填入视频生成区。' : '镜头计划已按当前正文同步，请核对后生成分镜图。');
    } catch (error) {
      if (storyboardRequestRef.current === requestId) { setStoryboardError(error instanceof Error ? error.message : '复刻计划编译失败，请重试。'); setStoryboardNotice(''); }
    } finally { if (storyboardRequestRef.current === requestId) setStoryboardLoading(false); }
  };

  const runStoryboardAnalysis = async (sync = false) => {
    if (storyboardSource === 'video' && sync) { await runStoryboardVideoCompile(false); return; }
    if (storyboardBusy || (storyboardSource === 'video' ? Boolean(storyboardVideoRangeError) : !storyboardImages.length) || (sync && !storyboardPrompt.trim())) return;
    const requestId = storyboardRequestRef.current + 1;
    storyboardRequestRef.current = requestId;
    setStoryboardLoading(true);
    setStoryboardError('');
    setStoryboardNotice(sync ? '正在按当前正文同步镜头计划与参考分工…' : '正在提炼主体、视觉风格和动作时间轴，生成视频提示词…');
    try {
      if (storyboardSource === 'video' && storyboardVideo) {
        setStoryboardNotice('正在读取所选片段与动作时间线…');
        const analysis = await analyzeStoryboardVideo({
          video_url: storyboardVideo.upload.url, start_seconds: storyboardVideo.start, end_seconds: storyboardVideo.end,
          duration_seconds: storyboardDuration, aspect_ratio: storyboardRatio,
          image_urls: storyboardImages,
          bindings: storyboardImages.map((_url, index) => ({ image: index + 1, target: storyboardTarget(index) })),
          instruction: storyboardInstruction.trim(),
        });
        if (storyboardRequestRef.current !== requestId) return;
        setStoryboardVideoAnalysis(analysis);
        setStoryboard(null);
        setStoryboardVideoCorrections('');
        setStoryboardNotice('请核对下面的动作理解和图片分工，再生成复刻方案。');
        return;
      }
      const theme = [selectedStoryboardTechnique.instruction ? selectedStoryboardTechnique.label : '', storyboardTheme.trim()].filter(Boolean).join('；');
      const instruction = [
        storyboardInstruction.trim(),
        selectedStoryboardTechnique.instruction ? `视觉技法底稿（仅补充未说明处，冲突时上面的具体创作要求优先）：${selectedStoryboardTechnique.instruction}` : '',
      ].filter(Boolean).join('\n\n');
      const result = await analyzeStoryboard({
        image_urls: storyboardImages,
        source_prompt: sync ? storyboardPrompt.trim() : undefined,
        theme: sync ? undefined : theme || undefined,
        instruction: sync ? undefined : instruction || undefined,
        duration_seconds: storyboardDuration,
        aspect_ratio: storyboardRatio,
        shot_count: storyboardRequestedShots,
      });
      if (storyboardRequestRef.current !== requestId) return;
      setStoryboard(result);
      setStoryboardPrompt(result.prompt);
      if (!sync) {
        setStoryboardImage(null);
        setStoryboardView('prompt');
      }
      setStoryboardImageError('');
      storyboardImageKeyRef.current = null;
      setStoryboardNotice(sync ? '镜头计划已按当前正文同步，请核对后生成分镜图。' : '');
    } catch (error) {
      if (storyboardRequestRef.current !== requestId) return;
      setStoryboardError(error instanceof Error ? error.message : '图推提示词生成失败，请重试');
      setStoryboardNotice('');
    } finally {
      if (storyboardRequestRef.current === requestId) setStoryboardLoading(false);
    }
  };

  const runStoryboardImage = async () => {
    if (!storyboard || !storyboardPrompt.trim() || (!storyboardReferenceImages.length && !storyboardScene) || storyboardBusy || storyboardPlanStale || storyboardPlanValidation) return;
    if (storyboardReferenceTotal > 12) {
      setStoryboardImageError('参考图已经占满索引板的 12 格，先移除一张再加场景模型图。');
      return;
    }
    setStoryboardImageLoading(true);
    setStoryboardImageError('');
    let item = storyboardImage;
    try {
      if (item?.status !== 'processing') {
        storyboardImageKeyRef.current ??= crypto.randomUUID();
        const sceneSheetUrl = storyboardScene?.modelImageUrl || undefined;
        const imageUrl = await storyboardImageReference(storyboardReferenceImages, sceneSheetUrl);
        item = await generateStoryboardImage({
          prompt: storyboardImagePrompt(storyboard, storyboardReferenceTotal, Boolean(sceneSheetUrl)),
          image_url: imageUrl, shot_count: storyboard.shots.length, reference_count: storyboardReferenceTotal,
          idempotencyKey: storyboardImageKeyRef.current,
        });
        storyboardImageKeyRef.current = null;
        setStoryboardImageSource(storyboardPrompt);
        setStoryboardImage(item);
        onCreated?.(item);
      }
      if (item.status === 'processing') {
        item = await waitForGeneration(item.id, { onUpdate: (updated) => {
          setStoryboardImage(updated);
          onUpdated?.(updated);
        } });
      }
      setStoryboardImage(item);
      onUpdated?.(item);
      if (item.status === 'failed') throw new Error(item.error_message || '分镜图生成失败，失败记录已保存到画廊');
    } catch (error) {
      setStoryboardImageError(error instanceof Error ? error.message : '分镜图生成失败，请查看画廊中的任务状态');
    } finally {
      setStoryboardImageLoading(false);
    }
  };

  const applyStoryboardToPrompt = () => {
    if (!storyboard || !storyboardPrompt.trim() || storyboardPlanValidation) return;
    setType('video');
    setDuration(storyboard.duration_seconds);
    setAspectRatio(storyboard.aspect_ratio);
    setRatioPinned(true);
    setPrompt(storyboardPrompt.trim());
    setOptimizePrompt(false);
    setShowStoryboardModal(false);
  };

  const copyStoryboard = async () => {
    if (!storyboardPrompt.trim()) return;
    try {
      await navigator.clipboard.writeText(storyboardPrompt.trim());
      setStoryboardError('');
      setStoryboardNotice('视频提示词已复制');
    } catch {
      setStoryboardError('复制失败，可直接在提示词文本框中选择并复制');
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    if (type === 'video' && isAutoDlVideo && (autoDlVideoMode === 'multi' || isMultiCharacterReplace)) {
      void (async () => {
        const hasPrimary = Boolean(
          isMultiCharacterReplace ? pasteSourceDataUrl || sourceImageUrl : sourceIsImage || pasteSourceDataUrl,
        );
        const existingCount = (hasPrimary ? 1 : 0) + extraReferenceDataUrls.length;
        const room = Math.max(0, roleImageLimit - existingCount);
        const selected = files.slice(0, room);
        if (files.length > room) setError(`${roleImageLabel}最多 ${roleImageLimit} 张图片`);
        if (!selected.length) return;
        const invalid = selected.find((file) => !file.type.startsWith('image/') || file.size > MAX_REFERENCE_BYTES);
        if (invalid) {
          setError(!invalid.type.startsWith('image/') ? '只能选择图片' : '每张参考图不能超过 25MB');
          return;
        }
        try {
          const urls = await Promise.all(selected.map(readFileAsDataUrl));
          setStoryboardImages((previous) => [...previous, ...urls].slice(0, 12));
          resetStoryboardResult();
          setStoryboardError('');
          setStoryboardNotice('已添加参考图，可点击“生成提示词”');
          appendRoleImages(urls);
          if (!(pasteSourceDataUrl && referenceFrameTimes.length >= 3)) setReferenceFrameTimes([]);
          if (files.length <= room) setError('');
          setStatus(
            isMultiCharacterReplace
              ? `已加入 ${urls.length} 张角色图，当前共 ${existingCount + urls.length} 张`
              : `已加入 ${urls.length} 张参考图，当前共 ${existingCount + urls.length} 张`,
          );
        } catch {
          setError(isMultiCharacterReplace ? '角色图读取失败' : '参考图读取失败');
        }
      })();
    } else {
      void applyPastedImage(files[0]);
    }
    event.target.value = '';
  };

  const handleTailFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('尾帧只能选择图片');
      return;
    }
    if (file.size > MAX_REFERENCE_BYTES) {
      setError('尾帧不能超过 25MB');
      return;
    }
    void readFileAsDataUrl(file)
      .then((url) => {
        setTailFrameDataUrl(url);
        setReferenceFrameTimes([]);
        setError('');
        setStatus('已选择尾帧图片');
      })
      .catch(() => setError('尾帧读取失败'));
  };

  const handleAudioFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []).slice(0, 3);
    event.target.value = '';
    if (!files.length) return;
    const invalid = files.find(
      (file) =>
        !['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/flac', 'video/mp4'].includes(file.type) ||
        file.size > MAX_REFERENCE_BYTES,
    );
    if (invalid) {
      setError(
        invalid.size > MAX_REFERENCE_BYTES
          ? '每个参考音频不能超过 25MB'
          : '参考音频仅支持 MP3、WAV、MP4 或 FLAC',
      );
      return;
    }
    void Promise.all(files.map(readFileAsDataUrl))
      .then((urls) => {
        setReferenceAudioDataUrls(urls);
        setError('');
        setStatus(`已选择 ${urls.length} 个参考音频`);
      })
      .catch(() => setError('参考音频读取失败'));
  };

  const handleLoraFileChange = (index: number, event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!/\.(safetensors|pt|ckpt)$/i.test(file.name)) {
      setError('LoRA 仅支持 .safetensors、.pt 或 .ckpt 文件');
      return;
    }
    const selectedPath = normalizeLoraPath((file as File & { path?: string }).path || '');
    if (!selectedPath || !/^(?:[A-Za-z]:[\\/]|\\\\)/.test(selectedPath)) {
      setError('当前浏览器不会提供 LoRA 绝对路径；请在桌面壳/Electron 中运行，或直接填写路径');
      return;
    }
    setLoraInputs((previous) => previous.map((entry, entryIndex) => entryIndex === index
      ? { path: selectedPath, strength: entry.strength || '1' }
      : entry));
    setError('');
    setStatus(`已选择 LoRA：${file.name}`);
  };

  const applyPastedStoryboardImage = async (file: File) => {
    if (storyboardImages.length >= storyboardImageLimit) { setStoryboardError(`参考图最多 ${storyboardImageLimit} 张`); return; }
    if (!file.type.startsWith('image/')) {
      setStoryboardError('只能粘贴图片');
      return;
    }
    if (file.size > MAX_REFERENCE_BYTES) {
      setStoryboardError('每张参考图不能超过 25MB');
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setStoryboardImages((previous) => [...previous, dataUrl].slice(0, 12));
      resetStoryboardResult();
      setStoryboardError('');
      setStoryboardNotice('已粘贴参考图，可点击“生成提示词”');
    } catch {
      setStoryboardError('粘贴参考图读取失败');
    }
  };

  const handleStoryboardPaste = (event: ClipboardEvent) => {
    if (storyboardBusy) return;
    const items = event.clipboardData?.items;
    if (!items?.length) return;
    for (const item of items) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (!file) continue;
      event.preventDefault();
      event.stopPropagation();
      void applyPastedStoryboardImage(file);
      return;
    }
  };

  const handlePaste = (e: ClipboardEvent) => {
    if (loading) return;
    const items = e.clipboardData?.items;
    if (!items?.length) return;
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (!file) continue;
        e.preventDefault();
        void applyPastedImage(file);
        return;
      }
    }
  };

  // Detect source media ratio and keep it for auto video aspect selection.
  const [sourceRatio, setSourceRatio] = useState<string | null>(null);

  // `sourceAsset` is a fresh object on every parent poll, so key the probe on its
  // stable URL instead of its identity. Results are cached per URL to avoid
  // re-decoding the same image/video over and over.
  const sourceUrl = probeUrl(sourceAsset);

  useEffect(() => {
    let cancelled = false;
    if (!sourceUrl) {
      setSourceRatio(null);
      return;
    }

    const cached = sourceRatioCache.get(sourceUrl);
    if (cached !== undefined) {
      setSourceRatio(cached);
      return;
    }
    setSourceRatio(null);

    const run = async () => {
      const size = sourceIsImage
        ? await loadImageSize(sourceUrl)
        : sourceIsVideo
          ? await loadVideoSize(sourceUrl)
          : null;
      if (cancelled || !size?.width || !size?.height) return;
      const ratio = nearestRatio(size.width, size.height, VIDEO_RATIOS);
      sourceRatioCache.set(sourceUrl, ratio);
      setSourceRatio(ratio);
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [sourceUrl, sourceIsImage, sourceIsVideo]);

  // Selecting a source of the other kind switches the composer type. Kept apart
  // from the ratio probe so a late detection can never flip the user's choice back.
  useEffect(() => {
    if (sourceIsImage) {
      setType('image');
      setOptimizePrompt(defaultOptimizePrompt('image'));
    } else if (sourceIsVideo) {
      setType('video');
      setOptimizePrompt(defaultOptimizePrompt('video'));
    }
  }, [sourceAsset?.id, sourceIsImage, sourceIsVideo]);

  // A new source re-seeds only what the user has not pinned; resolution is
  // corrected only when the current value is not valid for the new media kind.
  useEffect(() => {
    if (sourceIsImage) {
      // Keep image tools defaults, but if we already know source ratio, use it.
      if (!ratioPinned) setAspectRatio(sourceRatio || '2:3');
      setResolution((current) => (imageResolutionOptions.includes(current) ? current : '1k'));
    } else if (sourceIsVideo) {
      // `auto` is an image-mode value; a video request must stay concrete.
      setAspectRatio((current) =>
        !ratioPinned || current === 'auto' ? sourceRatio || '16:9' : current,
      );
      setResolution((current) =>
        videoResolutionOptions.includes(current) ? current : videoResolutionDefault,
      );
    }
  }, [
    ratioPinned,
    sourceAsset?.id,
    sourceIsImage,
    sourceIsVideo,
    sourceRatio,
    videoResolutionDefault,
    videoResolutionOptions,
    imageResolutionOptions,
  ]);

  // The ratio probe lands asynchronously: auto-match it, never overwrite a pinned ratio.
  useEffect(() => {
    if (sourceRatio && !ratioPinned) setAspectRatio(sourceRatio);
  }, [sourceRatio, ratioPinned]);

  useEffect(() => {
    setTailFrameDataUrl('');
    setExtraReferenceDataUrls([]);
    setReferenceAudioDataUrls([]);
  }, [sourceAsset?.id]);

  // Seed the video controls from the selected version. Keyed on the replay values
  // themselves: the object identity is replaced by any parent re-render, and resetting
  // these controls on an unrelated poll would undo the user's own edits.
  const replayKey = videoReplayInput
    ? [
        videoReplayInput.mode,
        videoReplayInput.aspect_ratio,
        videoReplayInput.resolution,
        videoReplayInput.duration,
        videoReplayInput.image_url,
        videoReplayInput.last_frame_url,
        videoReplayInput.style_preset,
        videoReplayInput.style_background_reference_index,
        videoReplayInput.directing_method_preset,
        videoReplayInput.directing_method_strength,
        videoReplayInput.directing_method_shot_reconstruction,
        videoReplayInput.directing_method_narrative_reconstruction,
        videoReplayInput.model,
        videoReplayInput.speed_mode,
        (videoReplayInput.reference_image_urls || []).join(','),
        (videoReplayInput.reference_audio_urls || []).join(','),
      ].join('|')
    : '';

  useEffect(() => {
    if (!replayingVideo || !videoReplayInput) return;
    // Replaying a version re-applies that version's spec, so pin it: the source
    // media must not silently re-match the ratio away from what the user reused.
    setRatioPinned(true);
    setAspectRatio(videoReplayInput.aspect_ratio || '16:9');
    setResolution(videoReplayInput.resolution || (isAutoDlVideo ? '768p' : '720p'));
    applyDuration(Number(videoReplayInput.duration) || 10);
    setDirectingMethodPreset(videoReplayInput.directing_method_preset || 'none');
    setDirectingMethodStrength(videoReplayInput.directing_method_strength || 'medium');
    setDirectingMethodShotReconstruction(videoReplayInput.directing_method_shot_reconstruction ?? true);
    setDirectingMethodNarrativeReconstruction(videoReplayInput.directing_method_narrative_reconstruction ?? false);
    // 回放那一版真正用过的工作流：跟当前绑定相同就空串（跟随绑定），不同就显式覆盖，
    // 否则「重新生成」会悄悄换成绑定里的工作流。
    setAutoDlWorkflowId(
      videoReplayInput.model && videoReplayInput.model !== boundVideoModelId
        ? videoReplayInput.model
        : '',
    );
    setAutoDlSpeedMode(videoReplayInput.speed_mode === 'fast' ? 'fast' : 'quality');
    const backgroundIndex = videoReplayInput.style_background_reference_index;
    const backgroundUrl = backgroundIndex == null ? undefined : videoReplayInput.reference_image_urls?.[backgroundIndex];
    setStyleBackgroundSource(backgroundIndex != null && backgroundUrl ? { index: backgroundIndex, url: backgroundUrl } : null);
    if (isAutoDlTitiWorkflow(videoReplayInput.model) || isAutoDlTitimWorkflow(videoReplayInput.model)) {
      // 角色替换回放：把当时那段引导视频挂回面板，角色图 / 追踪对象由记录兜底回放，
      // 再按原时长 / 原工作流提交。多角色版把补充图也摆回面板，槽位计数才对得上。
      setAutoDlVideoMode('titi');
      setVideoReferenceUrl(videoReplayInput.video_url || '');
      setVideoReferenceName('');
      setShowVideoReference(true);
      setSubjectReplace(videoReplayInput.video_subject_to_replace || '');
      setExtraReferenceDataUrls(
        isAutoDlTitimWorkflow(videoReplayInput.model) ? videoReplayInput.reference_image_urls || [] : [],
      );
    } else if (videoReplayInput.reference_image_urls?.length || videoReplayInput.reference_audio_urls?.length) {
      setAutoDlVideoMode('multi');
    } else if (videoReplayInput.image_url && videoReplayInput.last_frame_url) {
      setAutoDlVideoMode('frames');
    } else {
      setAutoDlVideoMode('text');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- replayKey captures every field read above
  }, [isAutoDlVideo, replayingVideo, sourceAsset?.id, replayKey]);

  // Restore a failed request after the provider capability has loaded; keep polls
  // from resetting user edits by depending on the saved scalar values only.
  useEffect(() => {
    if (type !== 'image' || sourceIsImage || !imageReplayInput) return;
    setRatioPinned(true);
    setAspectRatio(imageReplayInput.aspect_ratio || '2:3');
    setResolution(imageReplayInput.resolution || '1k');
    setOptimizePrompt(imageReplayInput.optimize_prompt ?? defaultOptimizePrompt('image'));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scalar dependencies cover the saved input
  }, [type, sourceIsImage, boundImageFamily, imageReplayInput?.assetId, imageReplayInput?.image_url, imageReplayInput?.resolution, imageReplayInput?.aspect_ratio, imageReplayInput?.optimize_prompt]);

  const imageEditSourceUrl = pasteSourceDataUrl || sourceImageUrl || (type === 'image' ? imageReplayInput?.image_url || '' : '');
  const reusingImageInput = type === 'image' && !sourceIsImage && !pasteSourceDataUrl && Boolean(imageReplayInput?.image_url);
  // 角色替换的角色图：用户新选的那张优先；回放时用记录里的原角色图，非回放不猜。
  const titiCharacterImage =
    pasteSourceDataUrl || sourceImageUrl || (replayingVideo ? videoReplayInput?.image_url || '' : '');
  const autoDlPrimaryImageUrl = imageEditSourceUrl;
  const autoDlReferenceCount =
    (autoDlPrimaryImageUrl ? 1 : 0) + extraReferenceDataUrls.length;
  /** 角色替换的槽位计数：主图是 titiCharacterImage，不是 autoDlPrimaryImageUrl（回放时两者会分叉）。 */
  const characterReplaceCount = (titiCharacterImage ? 1 : 0) + extraReferenceDataUrls.length;
  const selectingCharacters = type === 'video' && isAutoDlVideo && autoDlVideoMode === 'multi' && !replayingVideo && characterIds.length > 0;
  const usingCharacterProfiles = selectingCharacters || Boolean(replayingVideo && videoReplayInput?.usesCharacterProfiles);
  // 人物原型把每个人固定到具体参考图和声音样本，只有 H3 结构改写能同时保住绑定和把
  // 剧本改写成 H3；旧版优化会把这些对应关系当普通散文改写掉，所以这里统一取 H3 策略
  // （服务端对同一组合返回 CHARACTER_OPTIMIZE_MODE_UNSUPPORTED，是这条规则的兜底）。
  const effectiveOptimizeMode: SelectablePromptOptimizeMode = usingCharacterProfiles ? 'h3_style' : optimizeMode;
  const usingVideoAsReference =
    isAutoDlVideo && sourceIsVideo && !replayingVideo && autoDlVideoMode !== 'text';
  const activeStylePreset = stylePreset;
  const activeDirectingMethodPreset = directingMethodPreset;
  const activeDirectingMethodStrength = directingMethodStrength;
  const referencePreviewUrls =
    autoDlVideoMode === 'frames'
      ? [autoDlPrimaryImageUrl, tailFrameDataUrl].filter(Boolean)
      : [autoDlPrimaryImageUrl, ...extraReferenceDataUrls].filter(Boolean);

  const styleBackgroundCandidates = replayingVideo
    ? videoReplayInput?.reference_image_urls || []
    : autoDlVideoMode === 'multi' ? referencePreviewUrls : [];
  const styleBackgroundIndex = styleBackgroundSource && styleBackgroundCandidates[styleBackgroundSource.index] === styleBackgroundSource.url
    ? styleBackgroundSource.index
    : null;

  const removeReferenceImage = (index: number) => {
    if (autoDlVideoMode === 'frames') {
      if (index === 0 && pasteSourceDataUrl) setPasteSourceDataUrl('');
      if (index === 1 || (index === 0 && !autoDlPrimaryImageUrl)) setTailFrameDataUrl('');
      setReferenceFrameTimes([]);
      return;
    }
    if (sourceIsImage) {
      if (index === 0) {
        setPasteSourceDataUrl('');
        return;
      }
      setExtraReferenceDataUrls((previous) => previous.filter((_url, itemIndex) => itemIndex !== index - 1));
    } else {
      const next = [pasteSourceDataUrl, ...extraReferenceDataUrls]
        .filter(Boolean)
        .filter((_url, itemIndex) => itemIndex !== index);
      setPasteSourceDataUrl(next[0] || '');
      setExtraReferenceDataUrls(next.slice(1));
    }
    if (index === 0) {
      setReferenceFrameTimes([]);
      setReferenceVideoName('');
    }
  };

  const prepareReferenceVideoFromUrl = async (
    videoUrl: string,
    mode: 'frames' | 'multi',
    sourceName = '',
  ) => {
    const existingHomeReferences = sourceName
      ? referenceFrameTimes.length >= 3
        ? extraReferenceDataUrls
        : [pasteSourceDataUrl, ...extraReferenceDataUrls].filter(Boolean)
      : [];
    setExtractingReferences(true);
    setError('');
    setStatus(mode === 'frames' ? '正在从参考视频提取首尾帧...' : '正在按视频长度抽帧并合成宫格参考图...');
    try {
      const extracted = await extractVideoReferenceFrames(videoUrl, mode);
      setPasteSourceDataUrl(extracted.urls[0] || '');
      if (mode === 'frames') {
        setTailFrameDataUrl(extracted.urls[1] || '');
        setExtraReferenceDataUrls([]);
        setReferenceVideoName('');
      } else {
        setTailFrameDataUrl('');
        setExtraReferenceDataUrls(existingHomeReferences.slice(0, 8));
        setReferenceVideoName(sourceName);
      }
      setReferenceFrameTimes(extracted.times);
      if (!ratioPinned) {
        const detectedRatio = nearestRatio(extracted.width, extracted.height, VIDEO_RATIOS);
        setAspectRatio(
          detectedRatio === '1:1' && isSquareBlockedFor('multi') ? '16:9' : detectedRatio,
        );
      }
      setStatus(
        mode === 'frames'
          ? '已从当前视频提取首尾帧，可预览后生成'
          : `${sourceName ? `已从 ${sourceName} ` : '已'}生成 1 张宫格参考图，包含 ${extracted.times.length} 个按时间顺序的画面`,
      );
    } catch (error) {
      // 抽帧失败针对的是刚选中的那段视频；放在底部小字里基本等于没提示。
      notify.error({
        key: 'composer:reference-video',
        message: '参考视频处理失败',
        description:
          error instanceof Error && error.message
            ? error.message
            : '没能从这段视频里提取画面，可以换一段更短或编码更常见的视频。',
      });
      setStatus('');
    } finally {
      setExtractingReferences(false);
    }
  };

  const prepareReferenceVideo = async () => {
    if (!sourceVideoUrl || (autoDlVideoMode !== 'frames' && autoDlVideoMode !== 'multi')) return;
    await prepareReferenceVideoFromUrl(sourceVideoUrl, autoDlVideoMode);
  };

  const handleReferenceVideoFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const supportedByName = /\.(mp4|webm|mov|m4v)$/i.test(file.name);
    if (!file.type.startsWith('video/') && !supportedByName) {
      setError('请选择可播放的视频文件（MP4、WebM、MOV 或 M4V）');
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    void prepareReferenceVideoFromUrl(objectUrl, 'multi', file.name).finally(() => {
      URL.revokeObjectURL(objectUrl);
    });
  };

  const ratios = useMemo(() => {
    if (type === 'image') return IMAGE_RATIOS;
    if (autoDlSquareBlocked) {
      return VIDEO_RATIOS.filter((ratio) => ratio.value !== '1:1');
    }
    return VIDEO_RATIOS;
  }, [autoDlSquareBlocked, type]);

  // Quiet by default. Only speak when the user is blocked or a job is running.
  const actionHint = useMemo(() => {
    if (usingCharacterProfiles && characterValidation) return characterValidation;
    if (type === 'video' && isAutoDlVideo) {
      if (sourceIsVideo && !replayingVideo && autoDlVideoMode === 'text') {
        return '当前 H3 不接收视频；请选择首尾帧或多图音频，把当前视频转换为图片参考';
      }
      if (replayingVideo) return '将复用原素材和参数追加一个新视频，旧视频不会被覆盖';
      if (autoDlVideoMode === 'frames') {
        if (usingVideoAsReference && !autoDlPrimaryImageUrl && !extractingReferences) {
          return '请先从当前视频提取首尾帧';
        }
        if (!autoDlPrimaryImageUrl) return '首尾帧模式需要先选择首帧图片';
        if (!tailFrameDataUrl) return '首尾帧模式还需要选择尾帧图片';
      }
      if (autoDlVideoMode === 'titi') {
        if (!titiCharacterImage) {
          return isMultiCharacterReplace
            ? '多角色替换需要先选择角色参考图（最多 9 张，一张换一个角色）'
            : '角色替换需要先选择一张角色参考图';
        }
        if (!videoReferenceUrl.trim()) return '角色替换还需要一段引导视频：原片的动作、口型与声音都由它决定';
      }
      if (autoDlVideoMode === 'multi' && autoDlReferenceCount === 0 && !usingCharacterProfiles) {
        if (usingVideoAsReference && !extractingReferences) return '请先从当前视频提取参考图';
        if (referenceAudioDataUrls.length === 0) return '多图多音频模式至少需要 1 张图片或 1 个参考音频';
      }
    }
    if (!inDetail) return '';
    if (type === 'video' && !sourceIsImage && !sourceIsVideo && !pasteSourceDataUrl) {
      return '请先选择左侧已生成成功的图片，或在创作指令中粘贴图片';
    }
    if (type === 'image' && !imageEditSourceUrl) {
      return '当前无可用原图，可粘贴图片进行编辑，或按提示词重新生成';
    }
    return '';
  }, [
    autoDlPrimaryImageUrl,
    autoDlReferenceCount,
    titiCharacterImage,
    usingCharacterProfiles,
    characterValidation,
    autoDlVideoMode,
    extractingReferences,
    imageEditSourceUrl,
    inDetail,
    isAutoDlVideo,
    isMultiCharacterReplace,
    pasteSourceDataUrl,
    sourceIsImage,
    sourceIsVideo,
    referenceAudioDataUrls.length,
    replayingVideo,
    tailFrameDataUrl,
    type,
    usingVideoAsReference,
    videoReferenceUrl,
  ]);

  const requestSummary = useMemo(() => {
    if (type === 'image') {
      const loraSummary = isLocalZImage && configuredLoras.length
        ? ` · LoRA ${configuredLoras.length}个（${configuredLoras.map((item) => item.strength).join('/') }）`
        : '';
      return `图片 · ${resolution.toUpperCase()} · ${aspectRatio} · ${count} 张${loraSummary}`;
    }
    const modelLabel = boundVideoModelId || '未配置视频模型';
    const workflowLabel = isAutoDlVideo
      ? replayingVideo && videoReplayInput
        ? videoReplayInput.reference_image_urls?.length || videoReplayInput.reference_audio_urls?.length
          ? `多图音频 ${videoReplayInput.reference_image_urls?.length || 0}图/${videoReplayInput.reference_audio_urls?.length || 0}音频`
          : videoReplayInput.image_url && videoReplayInput.last_frame_url
            ? '首尾帧'
            : '文生'
        : autoDlVideoMode === 'text'
          ? '文生'
          : autoDlVideoMode === 'titi'
            ? isMultiCharacterReplace
              ? `多角色替换 ${characterReplaceCount}图`
              : '角色替换'
            : autoDlVideoMode === 'frames'
            ? '首尾帧'
            : usingCharacterProfiles ? `多图音频 · 原型 ${characterIds.length} 人 · 追加 ${autoDlReferenceCount}图/${referenceAudioDataUrls.length}音频` : `多图音频 ${autoDlReferenceCount}图/${referenceAudioDataUrls.length}音频`
      : '';
    // 只有真正会生效时才显示，避免优化关掉后状态行还挂着预设名。
    const stylePresetLabel =
      !isTitiMode && isAutoDlVideo && optimizePrompt && effectiveOptimizeMode === 'h3_style'
        ? activeStylePreset ? '镜头质感开启' : ''
        : '';
    const optimizeLabel = isTitiMode
      ? '不优化'
      : optimizePrompt
        ? isAutoDlVideo
          ? effectiveOptimizeMode === 'h3_style' && usingCharacterProfiles
            ? `${OPTIMIZE_MODE_LABELS.h3_style}（人物原型）`
            : OPTIMIZE_MODE_LABELS[effectiveOptimizeMode]
          : '旧版优化'
        : '不优化';
    const directingLabel =
      !isTitiMode &&
      isAutoDlVideo &&
      optimizePrompt &&
      effectiveOptimizeMode === 'h3_style' &&
      activeDirectingMethodPreset !== 'none'
        ? ` · ${DIRECTING_METHOD_LABELS[activeDirectingMethodPreset]}·${DIRECTING_STRENGTH_LABELS[activeDirectingMethodStrength]}${directingMethodShotReconstruction ? '·分镜重构' : ''}${directingMethodNarrativeReconstruction ? '·叙事重构' : ''}`
        : '';
    return `视频 · ${modelLabel}${workflowLabel ? ` · ${workflowLabel}` : ''} · ${resolution} · ${duration}s · ${aspectRatio} · ${optimizeLabel}${stylePresetLabel ? ` · ${stylePresetLabel}` : ''}${directingLabel}`;
  }, [
    aspectRatio,
    activeStylePreset,
    activeDirectingMethodPreset,
    activeDirectingMethodStrength,
    directingMethodNarrativeReconstruction,
    directingMethodShotReconstruction,
    autoDlReferenceCount,
    autoDlVideoMode,
    boundVideoModelId,
    count,
    configuredLoras,
    duration,
    isAutoDlVideo,
    characterReplaceCount,
    isMultiCharacterReplace,
    isTitiMode,
    usingCharacterProfiles,
    characterIds.length,
    effectiveOptimizeMode,
    optimizePrompt,
    resolution,
    referenceAudioDataUrls.length,
    replayingVideo,
    type,
    videoReplayInput,
    isLocalZImage,
  ]);

  const canSubmit = useMemo(() => {
    const activeLoraValidation = type === 'image' && isLocalZImage ? loraValidationMessage : '';
    if (
      (!prompt.trim() && !isTitiMode) ||
      loading ||
      uploadingVideoReference ||
      extractingReferences ||
      activeLoraValidation ||
      (usingCharacterProfiles && characterValidation)
    ) return false;
    if (type === 'video' && isAutoDlVideo) {
      if (replayingVideo) return true;
      if (sourceIsVideo && autoDlVideoMode === 'text') return false;
      if (autoDlVideoMode === 'titi') {
        // 角色替换只有两个必填：角色图（TiTiM 可多张）与引导视频；提示词是可选的补充说明。
        return Boolean(
          titiCharacterImage &&
            videoReferenceUrl.trim() &&
            characterReplaceCount <= characterImageLimit,
        );
      }
      if (autoDlVideoMode === 'text') return !inDetail;
      if (autoDlVideoMode === 'frames') return Boolean(autoDlPrimaryImageUrl && tailFrameDataUrl);
      if (autoDlVideoMode === 'multi') {
        return (
          autoDlReferenceCount <= 9 &&
          referenceAudioDataUrls.length <= 3 &&
          (autoDlReferenceCount + referenceAudioDataUrls.length >= 1 || usingCharacterProfiles)
        );
      }
    }
    // Detail video actions must stay connected to a ready source asset, unless the
    // record itself supplies the source (replay). This prevents an intended
    // image-to-video action from silently becoming text-to-video.
    if (inDetail && type === 'video' && !sourceIsImage && !sourceIsVideo && !pasteSourceDataUrl && !replayingVideo) {
      return false;
    }
    return true;
  }, [
    autoDlPrimaryImageUrl,
    autoDlReferenceCount,
    characterImageLimit,
    characterReplaceCount,
    titiCharacterImage,
    usingCharacterProfiles,
    characterValidation,
    autoDlVideoMode,
    extractingReferences,
    isLocalZImage,
    loraValidationMessage,
    inDetail,
    isAutoDlVideo,
    isTitiMode,
    loading,
    uploadingVideoReference,
    pasteSourceDataUrl,
    prompt,
    referenceAudioDataUrls.length,
    replayingVideo,
    sourceIsImage,
    sourceIsVideo,
    tailFrameDataUrl,
    type,
    videoReferenceUrl,
  ]);

  // Edit needs a ready source. Redo re-runs from prompt (image: no source; video: keep i2v/edit source).
  const canEdit = useMemo(() => {
    if (!canSubmit) return false;
    if (!inDetail) return false;
    if (type === 'image') return Boolean(imageEditSourceUrl);
    if (isAutoDlVideo) return (Boolean(autoDlPrimaryImageUrl) || usingVideoAsReference) && autoDlVideoMode !== 'text';
    return Boolean(imageEditSourceUrl) || sourceIsVideo;
  }, [autoDlPrimaryImageUrl, autoDlVideoMode, canSubmit, imageEditSourceUrl, inDetail, isAutoDlVideo, sourceIsVideo, type, usingVideoAsReference]);

  const canRedo = useMemo(() => {
    if (!prompt.trim() || loading) return false;
    if (!inDetail) return false;
    if (type === 'video' && isAutoDlVideo) return canSubmit;
    // Video redo still needs a ready source so it doesn't silently become text-to-video.
    if (type === 'video') return sourceIsImage || sourceIsVideo;
    return true;
  }, [canSubmit, inDetail, isAutoDlVideo, loading, prompt, sourceIsImage, sourceIsVideo, type]);

  const switchType = (next: GenerationType) => {
    setRatioPinned(false);
    setType(next);
    // 两个输出类型的「优化」默认值不同：图片默认不优化、视频默认优化。
    // 手动切换输出类型时按新类型取默认值，用户勾选后仍可覆盖这一次提交。
    setOptimizePrompt(defaultOptimizePrompt(next));
    if (next === 'video') {
      // Image-to-video / video-edit: always prefer source media ratio.
      setAspectRatio(sourceRatio || '16:9');
      setResolution(videoResolutionDefault);
      if (isAutoDlVideo) {
        setAutoDlVideoMode(sourceIsImage || sourceIsVideo || pasteSourceDataUrl ? 'multi' : 'text');
      }
    } else {
      setAspectRatio(sourceRatio || '2:3');
      setResolution('1k');
    }
    setShowRatioMenu(false);
    setError('');
    setStatus('');
  };

  const selectAutoDlVideoMode = (next: AutoDlVideoMode) => {
    if (next === autoDlVideoMode) return;
    setAutoDlVideoMode(next);
    if (sourceIsVideo && !replayingVideo) {
      setPasteSourceDataUrl('');
      setTailFrameDataUrl('');
      setExtraReferenceDataUrls([]);
      setReferenceAudioDataUrls([]);
    }
    if (next === 'text') {
      setPasteSourceDataUrl('');
      setTailFrameDataUrl('');
      setExtraReferenceDataUrls([]);
      setReferenceAudioDataUrls([]);
    } else if (next === 'frames') {
      setExtraReferenceDataUrls([]);
      setReferenceAudioDataUrls([]);
      if (aspectRatio === '1:1' && isSquareBlockedFor('frames')) {
        setAspectRatio(sourceRatio && sourceRatio !== '1:1' ? sourceRatio : '16:9');
      }
      if (resolution === '1080p') setResolution('768p');
    } else {
      setTailFrameDataUrl('');
      if (aspectRatio === '1:1' && isSquareBlockedFor('multi')) {
        setAspectRatio(sourceRatio && sourceRatio !== '1:1' ? sourceRatio : '16:9');
      }
    }
    setError('');
    setStatus('');
    setReferenceFrameTimes([]);
    if (next !== 'multi') setReferenceVideoName('');
    setShowRatioMenu(false);
  };

  const selectVideoInputStrategy = (next: VideoInputStrategy) => {
    setVideoInputStrategy(next);
    setPasteSourceDataUrl('');
    setTailFrameDataUrl('');
    setExtraReferenceDataUrls([]);
    setReferenceAudioDataUrls([]);
    setReferenceFrameTimes([]);
    setReferenceVideoName('');
    setError('');
    setStatus('');
    if (next === 'reference') {
      setAutoDlVideoMode('multi');
      if (resolution !== '480p' && resolution !== '768p') setResolution('768p');
    }
  };

  const handleVideoReferenceUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploadingVideoReference(true);
    setError('');
    try {
      const uploaded = await uploadVchatVideo(file);
      setVideoReferenceUrl(uploaded.absolute_url);
      setVideoReferenceName(file.name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '参考视频上传失败，请重新选择');
    } finally {
      setUploadingVideoReference(false);
    }
  };

  const handleSubmit = async (intent: SubmitIntent = 'generate') => {
    const text = prompt.trim();
    // TiTi 角色替换的提示词是选填的补充说明，没有文字也能提交。
    if ((!text && !isTitiMode) || loading) return;

    if (type === 'image' && isLocalZImage && loraValidationMessage) {
      setError(loraValidationMessage);
      return;
    }

    if (intent === 'edit' && !canEdit) return;
    if (intent === 'redo' && !canRedo) return;
    if (intent === 'generate' && !canSubmit) return;

    setLoading(true);
    setError('');
    setStatus(
      optimizePrompt
        ? type === 'video' && isAutoDlVideo
          ? `${OPTIMIZE_MODE_LABELS[effectiveOptimizeMode]}处理中...`
          : '优化提示词中...'
        : type === 'video'
          ? '提交中...'
          : '生成中...',
    );
    const idempotencyKey = crypto.randomUUID();

    const optimisticCount = type === 'image' ? Math.max(1, count) : 1;
    // Image redo = fresh generate; image edit = source; home generate may paste-edit.
    // Video from image = generate; video from video = edit (including redo).
    const optimisticMode: 'generate' | 'edit' =
      type === 'image'
        ? intent === 'redo'
          ? 'generate'
          : intent === 'edit' || (intent === 'generate' && Boolean(imageEditSourceUrl))
            ? imageEditSourceUrl
              ? 'edit'
              : 'generate'
            : 'generate'
        : (isGoAnyAiVideo && !inDetail && Boolean(videoReferenceUrl.trim())) ||
            isTitiMode ||
            (sourceIsVideo && !usingVideoAsReference)
          ? 'edit'
          : 'generate';

    onGeneratingStart?.({
      kind: type,
      count: optimisticCount,
      prompt: text,
      mode: optimisticMode,
    });

    try {
      let item: GenerationResponse;

      if (type === 'image') {
        // Edit uses the visible pasted reference when present; redo remains text-only.
        const imageUrl = intent === 'redo' ? undefined : imageEditSourceUrl || undefined;

        setStatus(
          imageUrl
            ? '编辑图片中...'
            : intent === 'redo'
              ? '重做图片中...'
              : generationId
                ? '重新生成图片中...'
                : '生成图片中...',
        );
        item = await generateImage({
          prompt: text,
          aspect_ratio: aspectRatio,
          resolution,
          n: count,
          image_url: imageUrl,
          mode: imageUrl ? 'edit' : 'generate',
          loras: isLocalZImage && configuredLoras.length ? configuredLoras : undefined,
          // Model comes from server image binding — never hardcode or pick non-Grok models here.
          generation_id: generationId,
          optimize_prompt: optimizePrompt,
          idempotencyKey,
        });

        // Open detail immediately with pending thumbs (gallery + detail).
        onUpdated?.(item);
        if (!generationId) onCreated?.(item);
      } else {
        let imageUrl: string | undefined;
        let lastFrameUrl: string | undefined;
        let referenceImageUrls: string[] | undefined;
        let referenceAudioUrls: string[] | undefined;
        let videoUrl: string | undefined;
        let regenerateFromAssetId: number | undefined;
        // 与导演方法同一套生效条件：优化关闭或非模仿 H3 时不提交，避免服务端 400。
        const videoStylePreset =
          isAutoDlVideo && optimizePrompt && effectiveOptimizeMode === 'h3_style'
            ? activeStylePreset || undefined
            : undefined;
        let videoDirectingMethodPreset: DirectingMethodPreset = isAutoDlVideo
          ? directingMethodPreset
          : 'none';
        let videoDirectingMethodStrength: DirectingMethodStrength = directingMethodStrength;
        let videoSeed: number | undefined;
        let mode: 'generate' | 'edit' = 'generate';
        // The output spec is authoritative: only an unpinned ratio is re-detected
        // from the source image. `auto` is image-mode only, so resolve it here too.
        let finalRatio = aspectRatio === 'auto' ? sourceRatio || '16:9' : aspectRatio;

        if (replayingVideo && videoReplayInput && intent !== 'edit') {
          mode = videoReplayInput.mode === 'edit' ? 'edit' : 'generate';
          // 角色替换回放时面板允许换角色图 / 换引导视频，所以优先用当前面板上的值。
          imageUrl = isTitiMode
            ? autoDlPrimaryImageUrl || videoReplayInput.image_url
            : videoReplayInput.image_url;
          lastFrameUrl = videoReplayInput.last_frame_url;
          referenceImageUrls = isMultiCharacterReplace && extraReferenceDataUrls.length
            ? extraReferenceDataUrls
            : videoReplayInput.reference_image_urls;
          referenceAudioUrls = videoReplayInput.reference_audio_urls;
          videoUrl = (isTitiMode ? videoReferenceUrl.trim() : '') || videoReplayInput.video_url;
          videoDirectingMethodPreset = directingMethodPreset;
          videoDirectingMethodStrength = directingMethodStrength;
          videoSeed = videoReplayInput.seed;
          regenerateFromAssetId = sourceAsset?.id;
          // Ratio, resolution and duration were applied by the replay effect when this
          // version became the replay target. Re-applying the stored ratio here would
          // silently discard a ratio the user picked after entering replay mode.
          setStatus(`按原素材重新生成视频（${finalRatio}）...`);
        } else if (isAutoDlVideo) {
          mode = 'generate';
          if (autoDlVideoMode === 'titi') {
            // 角色替换是编辑型提交：角色图（TiTiM 可多张）+ 引导视频，原声与口型由引导视频决定。
            imageUrl = titiCharacterImage || undefined;
            videoUrl = videoReferenceUrl.trim();
            if (isMultiCharacterReplace) referenceImageUrls = extraReferenceDataUrls;
            mode = 'edit';
            setStatus(
              isMultiCharacterReplace
                ? `提交 AutoDL 多角色替换（${(titiCharacterImage ? 1 : 0) + extraReferenceDataUrls.length} 张角色图 · ${finalRatio} · ${duration}s）...`
                : `提交 AutoDL 角色替换（${finalRatio} · ${duration}s）...`,
            );
          } else if (autoDlVideoMode === 'frames') {
            imageUrl = autoDlPrimaryImageUrl || undefined;
            lastFrameUrl = tailFrameDataUrl || undefined;
            setStatus(`提交 AutoDL 首尾帧视频（${finalRatio}）...`);
          } else if (autoDlVideoMode === 'multi') {
            referenceImageUrls = [
              ...(autoDlPrimaryImageUrl ? [autoDlPrimaryImageUrl] : []),
              ...extraReferenceDataUrls,
            ];
            referenceAudioUrls = referenceAudioDataUrls;
            setStatus(
              `提交 AutoDL 多图多音频视频（${referenceImageUrls.length} 张 / ${referenceAudioDataUrls.length} 音频）...`,
            );
          } else {
            setStatus('提交 AutoDL 文生视频任务...');
          }
          if (
            autoDlVideoMode !== 'titi' &&
            autoDlPrimaryImageUrl &&
            !usingVideoAsReference &&
            !(autoDlVideoMode === 'multi' && referenceFrameTimes.length >= 3) &&
            !ratioPinned
          ) {
            const size = await loadImageSize(autoDlPrimaryImageUrl);
            if (size?.width && size?.height) {
              const detected = nearestRatio(size.width, size.height, VIDEO_RATIOS);
              if (!(isSquareBlockedFor('multi') && detected === '1:1')) {
                finalRatio = detected;
                setAspectRatio(finalRatio);
              }
            }
          }
          // 角色替换的输出按引导视频的比例裁剪，比例只决定 768p 横 / 竖。
          if (autoDlVideoMode === 'titi' && !ratioPinned && videoUrl) {
            const size = await loadVideoSize(videoUrl);
            if (size?.width && size?.height) {
              const detected = nearestRatio(size.width, size.height, VIDEO_RATIOS);
              finalRatio = detected === '1:1' ? '16:9' : detected;
              setAspectRatio(finalRatio);
            }
          }
        } else if (isGoAnyAiVideo && !inDetail && videoReferenceUrl.trim()) {
          videoUrl = videoReferenceUrl.trim();
          imageUrl = pasteSourceDataUrl || undefined;
          mode = 'edit';
          setStatus(`提交参考视频任务（${finalRatio}）...`);
        } else if (imageEditSourceUrl) {
          // A pasted image takes precedence over the selected image/video for image-to-video.
          imageUrl = imageEditSourceUrl;
          mode = 'generate';
          if (!ratioPinned) {
            const probe = probeUrl(sourceAsset);
            const size = probe ? await loadImageSize(probe) : null;
            if (size?.width && size?.height) {
              finalRatio = nearestRatio(size.width, size.height, VIDEO_RATIOS);
            } else if (sourceRatio) {
              finalRatio = sourceRatio;
            }
            setAspectRatio(finalRatio);
          }
          setStatus(
            intent === 'redo'
              ? `重做视频（${finalRatio}）...`
              : `根据当前图片生成视频（${finalRatio}）...`,
          );
        } else if (sourceIsVideo) {
          videoUrl = sourceVideoUrl;
          mode = 'edit';
          if (!ratioPinned) {
            const probe = probeUrl(sourceAsset);
            const size = probe ? await loadVideoSize(probe) : null;
            if (size?.width && size?.height) {
              finalRatio = nearestRatio(size.width, size.height, VIDEO_RATIOS);
            } else if (sourceRatio) {
              finalRatio = sourceRatio;
            }
            setAspectRatio(finalRatio);
          }
          setStatus(
            intent === 'redo' ? `重做视频编辑（${finalRatio}）...` : `编辑当前视频（${finalRatio}）...`,
          );
        } else {
          // No ready source: gallery create (optional paste) or failed-record retry.
          imageUrl = !inDetail ? pasteSourceDataUrl || undefined : undefined;
          mode = 'generate';
          if (imageUrl && !ratioPinned) {
            const size = await loadImageSize(imageUrl);
            if (size?.width && size?.height) {
              finalRatio = nearestRatio(size.width, size.height, VIDEO_RATIOS);
              setAspectRatio(finalRatio);
            }
          }
          setStatus(
            imageUrl
              ? `图生视频（${finalRatio}）...`
              : generationId
                ? '重新提交视频任务...'
                : '提交视频任务...',
          );
        }

        item = await generateVideo({
          prompt: text,
          aspect_ratio: finalRatio,
          resolution,
          duration: clampVideoDuration(durationText, duration, videoDurationMin, videoDurationMax),
          seed: videoSeed,
          // 显式选了别的 AutoDL 工作流才发 model；相同就交给绑定，避免请求里出现重复真相。
          // TiTi 例外：服务端要靠这个字段认出「提示词可以留空」的角色替换提交。
          model:
            isAutoDlVideo && autoDlWorkflowId && autoDlWorkflowId !== boundVideoModelId
              ? autoDlWorkflowId
              : isTitiMode && selectedAutoDlWorkflowId
                ? selectedAutoDlWorkflowId
                : undefined,
          // 803 才有高速 / 高质；其它工作流不发这个字段。
          speed_mode:
            isAutoDlVideo && selectedAutoDlWorkflow?.supportsSpeedMode
              ? autoDlSpeedMode
              : undefined,
          image_url: imageUrl,
          last_frame_url: lastFrameUrl,
          reference_image_urls: referenceImageUrls,
          reference_audio_urls: referenceAudioUrls,
          style_background_reference_index: videoStylePreset && styleBackgroundIndex !== null ? styleBackgroundIndex : undefined,
          character_ids: selectingCharacters ? characterIds : undefined,
          video_url: videoUrl,
          // 只有 TiTiM 吃这个字段：引导视频里要检测 / 替换的主体类型（英文，默认 person）。
          video_subject_to_replace:
            isMultiCharacterReplace && subjectReplace.trim() ? subjectReplace.trim() : undefined,
          mode,
          // Model comes from server video binding — do not hardcode 1.0/1.5 here.
          generation_id: generationId,
          optimize_prompt: optimizePrompt && !isTitiMode,
          optimize_mode: isAutoDlVideo && !isTitiMode ? effectiveOptimizeMode : 'legacy',
          prompt_language:
            isAutoDlVideo && optimizePrompt && effectiveOptimizeMode !== 'legacy'
              ? promptLanguage
              : undefined,
          regenerate_from_asset_id: regenerateFromAssetId,
          style_preset: videoStylePreset,
          directing_method_preset:
            isAutoDlVideo &&
            optimizePrompt &&
            effectiveOptimizeMode !== 'legacy' &&
            videoDirectingMethodPreset !== 'none'
              ? videoDirectingMethodPreset
              : undefined,
          directing_method_strength:
            isAutoDlVideo &&
            optimizePrompt &&
            effectiveOptimizeMode !== 'legacy' &&
            videoDirectingMethodPreset !== 'none'
              ? videoDirectingMethodStrength
              : undefined,
          directing_method_shot_reconstruction:
            isAutoDlVideo &&
            optimizePrompt &&
            effectiveOptimizeMode !== 'legacy' &&
            videoDirectingMethodPreset !== 'none'
              ? directingMethodShotReconstruction
              : undefined,
          directing_method_narrative_reconstruction:
            isAutoDlVideo &&
            optimizePrompt &&
            effectiveOptimizeMode !== 'legacy' &&
            videoDirectingMethodPreset !== 'none'
              ? directingMethodNarrativeReconstruction
              : undefined,
          // 插帧默认开启，取消勾选时显式提交 24fps。
          post_process_cinema_grade: postProcessCinemaGrade || undefined,
          post_process_output_fps: postProcessInterpolate ? 48 : 24,
          continuation_review_sheet_url: continuationSheetUrl || undefined,
          idempotencyKey,
        });

        // Same record: always update, never treat as brand-new gallery card jump target.
        onUpdated?.(item);
        if (!generationId) onCreated?.(item);
      }

      if (item.status === 'failed') {
        throw new Error(item.error_message || '生成失败');
      }

      // Each pending video asset owns its own request_id, so the detail composer can
      // release immediately while DetailView keeps polling the whole record.
      if (!inDetail || (type === 'video' && item.status === 'processing')) {
        setStatus(
          item.status === 'processing'
            ? inDetail
              ? '已提交，可继续生成其他版本'
              : '已提交，画廊会自动更新进度'
            : '完成',
        );
        if (inDetail) {
          setLoading(false);
          queueMicrotask(() => inputRef.current?.focus());
          return;
        }
        setPrompt('');
        setVideoReferenceUrl('');
        setVideoReferenceName('');
        setShowVideoReference(false);
        setPasteSourceDataUrl('');
        setTailFrameDataUrl('');
        setExtraReferenceDataUrls([]);
        setReferenceAudioDataUrls([]);
        setReferenceFrameTimes([]);
        setReferenceVideoName('');
        setLoading(false);
        queueMicrotask(() => inputRef.current?.focus());
        return;
      }

      if (item.status === 'processing') {
        setStatus(`生成中 ${item.progress ?? 0}%`);
        item = await waitForGeneration(item.id, {
          intervalMs: type === 'video' ? 2500 : 2000,
          onUpdate: (current) => {
            onUpdated?.(current);
            setStatus(
              current.status === 'processing'
                ? `生成中 ${current.progress ?? 0}%`
                : current.status,
            );
          },
        });
      }

      if (item.status === 'failed') {
        throw new Error(item.error_message || '生成失败');
      }

      setStatus(`已追加到 #${generationId}`);
      onUpdated?.(item);
    } catch (err) {
      // 生成失败以前被塞进 composer 底部那行小字里，和其他状态提示混在一起，
      // 提交完就滚出视野；现在走右上角通知，并允许原地重发。
      notify.error({
        key: 'composer:generate',
        message: intent === 'redo' ? '重新生成失败' : '生成失败',
        description:
          err instanceof Error && err.message
            ? err.message
            : '请求没有成功，可以重试，画廊里的历史记录不受影响。',
        btn: { label: '重试', onClick: () => void handleSubmit(intent) },
      });
      setStatus('');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className={`composer ${compact ? 'composer-compact' : 'composer-home detail-inspector'}`}
      onPaste={handlePaste}
    >
      <div className="composer-storyboard-launch">
        <button
          type="button"
          className="composer-storyboard-btn"
          onClick={() => { storyboardScenesLoadedRef.current = false; setShowStoryboardModal(true); }}
          disabled={storyboardLoading}
        >
          图推提示词
          {storyboardImages.length > 0 && <span>{storyboardImages.length}</span>}
        </button>
      </div>
      <div className="composer-shell">
        {inDetail && (
          <div className="composer-primary-heading">
            <span>创作指令</span>
            <span>Ctrl+V 粘贴图片 · Enter 执行 · Shift+Enter 换行</span>
          </div>
        )}
        {inDetail && (
          <div className="composer-intent-switch" role="radiogroup" aria-label="输出类型">
            <div className="composer-intent-options">
              <button
                type="button"
                role="radio"
                aria-checked={type === 'image'}
                className={type === 'image' ? 'active' : ''}
                onClick={() => switchType('image')}
                disabled={loading || sourceIsVideo}
              >
                图片
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={type === 'video'}
                className={type === 'video' ? 'active' : ''}
                onClick={() => switchType('video')}
                disabled={loading}
              >
                视频
              </button>
            </div>
          </div>
        )}
        <div className="composer-main">
          <div className="composer-attachments" role="group" aria-label="添加参考素材">
          {pasteSourceDataUrl ? (
            <div className="composer-paste-thumb" title="已粘贴参考图（Ctrl+V）">
              <img src={pasteSourceDataUrl} alt="" />
              <button
                type="button"
                className="composer-paste-clear"
                disabled={loading}
                onClick={() => {
                  setPasteSourceDataUrl('');
                  setReferenceFrameTimes([]);
                  setReferenceVideoName('');
                }}
                aria-label="清除粘贴图片"
              >
                ×
              </button>
            </div>
          ) : !inDetail ? (
            <button
              type="button"
              className="composer-attachment-button"
              title="选择参考图，或在输入框 Ctrl+V 粘贴"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading}
            >
              <ImagePlus size={16} strokeWidth={2} aria-hidden="true" /><span>图片</span>
            </button>
          ) : null}

          {type === 'video' && (isGoAnyAiVideo || isTitiMode) && (!inDetail || isTitiMode) && (
            <button
              type="button"
              className={`composer-attachment-button${showVideoReference || videoReferenceUrl ? ' active' : ''}`}
              aria-label={isTitiMode ? '添加引导视频' : '添加参考视频'}
              aria-expanded={showVideoReference}
              onClick={() => setShowVideoReference(value => !value)}
              disabled={loading || uploadingVideoReference}
            >
              <Video size={16} strokeWidth={2} aria-hidden="true" /><span>{videoReferenceUrl ? '视频已添加' : '视频'}</span>
            </button>
          )}
          </div>

          <input
            ref={storyboardFileInputRef}
            className="visually-hidden"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            onChange={handleStoryboardFileChange}
            tabIndex={-1}
          />
          <input
            ref={fileInputRef}
            className="visually-hidden"
            type="file"
            accept={
              type === 'video' && isAutoDlVideo
                ? 'image/png,image/jpeg,image/webp'
                : 'image/png,image/jpeg,image/webp,image/gif'
            }
            multiple={type === 'video' && isAutoDlVideo && autoDlVideoMode === 'multi'}
            onChange={handleFileChange}
            tabIndex={-1}
          />
          <input
            ref={tailFileInputRef}
            className="visually-hidden"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={handleTailFileChange}
            tabIndex={-1}
          />
          <input
            ref={audioFileInputRef}
            className="visually-hidden"
            type="file"
            accept="audio/mpeg,audio/wav,audio/x-wav,audio/flac,video/mp4,.mp3,.wav,.flac,.mp4"
            multiple
            onChange={handleAudioFileChange}
            tabIndex={-1}
          />
          <input
            ref={referenceVideoFileInputRef}
            className="visually-hidden"
            type="file"
            accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v"
            onChange={handleReferenceVideoFileChange}
            tabIndex={-1}
          />
          <textarea
            ref={inputRef}
            className={`composer-input${inDetail ? ' composer-input-detail' : ''}`}
            value={prompt}
            rows={1}
            onChange={(e) => {
              setPrompt(e.target.value);
              if (error) setError('');
              // Keep height in sync on every keystroke (effect covers external prompt swaps).
              queueMicrotask(resizePromptField);
            }}
            placeholder={
              inDetail
                ? type === 'image'
                  ? pasteSourceDataUrl ? '已粘贴参考图，描述如何编辑...' : '描述如何修改这张图片...'
                  : imageEditSourceUrl
                    ? '描述如何把这张图变成视频...'
                    : replayingVideo
                      ? '复用原素材与参数重新生成这段视频...'
                      : sourceIsVideo
                        ? usingVideoAsReference
                          ? '描述如何参考当前视频重新生成；可写“图1和图2是同一主体，图3不是”...'
                          : '请选择首尾帧或多图音频，将当前视频转换为图片参考...'
                        : '请先选择左侧已生成成功的图片...'
                : pasteSourceDataUrl
                  ? type === 'video'
                    ? '已粘贴首帧，描述如何生成视频...'
                    : '已粘贴参考图，描述如何编辑...'
                  : '输入你的想象（Ctrl+V 可粘贴参考图）'
            }
            disabled={loading}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && showRatioMenu) {
                e.preventDefault();
                setShowRatioMenu(false);
                return;
              }
              // Enter submits; Shift+Enter inserts a newline inside the 1–4 line field.
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                // Enter: edit only with ready source; failed slots regenerate.
                if (inDetail && canEdit) void handleSubmit('edit');
                else if (inDetail && canRedo) void handleSubmit(type === 'image' ? 'redo' : 'generate');
                else void handleSubmit('generate');
              }
            }}
          />

          <div className="composer-actions">
            {inDetail ? (
              <>
                {/* Failed / no ready source: only regenerate. Edit requires a ready asset. */}
                {canEdit ? (
                  <>
                    <button
                      type="button"
                      className="composer-action-btn composer-action-btn-ghost"
                      onClick={() => void handleSubmit('redo')}
                      disabled={!canRedo || loading}
                      title={
                        type === 'image'
                          ? '重做：按提示词重新生成（不基于当前图）'
                          : imageEditSourceUrl
                            ? '重做：再次根据当前参考图生成视频'
                            : usingVideoAsReference
                              ? '重做：再次根据当前视频提取的图片生成'
                              : '重做：再次编辑当前视频'
                      }
                    >
                      <RotateCcw size={15} strokeWidth={2.2} aria-hidden="true" />
                      <span>{reusingImageInput ? '按提示词生成' : '重新生成'}</span>
                    </button>
                    <button
                      type="button"
                      className="composer-action-btn composer-action-btn-primary"
                      onClick={() => void handleSubmit('edit')}
                      disabled={!canEdit || loading}
                      title={
                        type === 'image'
                          ? pasteSourceDataUrl ? '编辑：基于粘贴图片修改' : reusingImageInput ? '重试：复用本次参考图与参数' : '编辑：基于当前图修改'
                          : imageEditSourceUrl
                            ? '基于参考图生成视频'
                            : usingVideoAsReference
                              ? '根据提取的参考图生成视频'
                              : '编辑当前视频'
                      }
                    >
                      {type === 'video' && imageEditSourceUrl ? (
                        <Video size={15} strokeWidth={2.2} aria-hidden="true" />
                      ) : (
                        <Pencil size={15} strokeWidth={2.2} aria-hidden="true" />
                      )}
                      <span>
                      {type === 'image'
                        ? reusingImageInput ? '重试生成' : '编辑图片'
                        : imageEditSourceUrl || usingVideoAsReference
                          ? '生成视频'
                          : '编辑视频'}
                      </span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="composer-action-btn composer-action-btn-primary"
                    onClick={() => void handleSubmit(type === 'image' ? 'redo' : 'generate')}
                    disabled={!canRedo || loading}
                    title={
                      type === 'image'
                        ? '重新生成图片'
                        : replayingVideo
                          ? '复用原素材和参数追加一个新视频，旧视频保留'
                          : '请先选择左侧已生成成功的图片'
                    }
                  >
                    {loading ? (
                      <span className="composer-icon-ellipsis" aria-hidden="true">
                        …
                      </span>
                    ) : (
                      <Sparkles size={15} strokeWidth={2.2} aria-hidden="true" />
                    )}
                    <span>
                      {type === 'image' ? '重新生成图片' : replayingVideo ? '重新生成视频' : '生成视频'}
                    </span>
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                className="composer-action-btn composer-action-btn-primary composer-action-btn-round"
                onClick={() => void handleSubmit('generate')}
                disabled={!canSubmit}
                aria-label={loading ? '生成中' : '生成'}
                title={loading ? status || '生成中…' : requestSummary}
              >
                {loading ? (
                  <span className="composer-icon-ellipsis" aria-hidden="true">
                    …
                  </span>
                ) : (
                  <ArrowUp size={17} strokeWidth={2.4} aria-hidden="true" />
                )}
              </button>
            )}
          </div>
        </div>

        {type === 'video' && (isGoAnyAiVideo || isTitiMode) && (!inDetail || isTitiMode) && showVideoReference && (
          <section className="composer-video-reference" aria-label={isTitiMode ? '引导视频' : '参考视频'}>
            <div className="composer-video-reference-actions">
              <strong>{isTitiMode ? '引导视频（原片）' : '参考视频'}</strong>
              <button type="button" disabled={loading || uploadingVideoReference} onClick={() => videoReferenceInputRef.current?.click()}>
                {uploadingVideoReference ? '上传中…' : '选择本地视频'}
              </button>
              {videoReferenceUrl && <button type="button" disabled={loading || uploadingVideoReference} onClick={() => { setVideoReferenceUrl(''); setVideoReferenceName(''); }}>移除视频</button>}
            </div>
            <input
              ref={videoReferenceInputRef}
              className="visually-hidden"
              type="file"
              accept={isTitiMode ? 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov' : 'video/mp4,video/quicktime,.mp4,.mov'}
              onChange={event => void handleVideoReferenceUpload(event)}
              tabIndex={-1}
            />
            <label>视频地址
              <input type="url" aria-label={isTitiMode ? '引导视频地址' : '参考视频地址'} value={videoReferenceUrl} placeholder="https://…/video.mp4" disabled={loading || uploadingVideoReference} onChange={event => { setVideoReferenceUrl(event.target.value); setVideoReferenceName(''); }} />
            </label>
            {videoReferenceName && <span>{videoReferenceName}</span>}
            {videoReferenceUrl && <video src={videoReferenceUrl} controls preload="metadata" />}
            <p>
              {isTitiMode
                ? '角色替换保留这段视频的运镜、动作与声音，只把其中一个角色换成上面的角色图。MP4/WebM，最长 25 秒；本地视频会临时上传，任务结束后自动清理。'
                : '本地视频会临时上传，生成结束后自动清理；也可填写公网直链。MP4/MOV，2–15 秒，最大 50MB。'}
            </p>
          </section>
        )}

        <div className={`composer-tools${inDetail || !compact ? ' composer-tools-detail' : ''}`}>
          {!inDetail && <div className="composer-option-section composer-option-section-type">
            <div className="tool-group tool-group-type">
            <button
              type="button"
              className={type === 'image' ? 'active' : ''}
              onClick={() => switchType('image')}
              disabled={loading || (inDetail && sourceIsVideo)}
              title={
                inDetail && sourceIsVideo
                  ? '当前选中的是视频，请先点左侧图片缩略图'
                  : inDetail
                    ? '基于当前图片编辑（同条数据）'
                    : '生成图片'
              }
            >
              图片
            </button>
            <button
              type="button"
              className={type === 'video' ? 'active' : ''}
              onClick={() => switchType('video')}
              disabled={loading}
              title={
                inDetail
                  ? sourceIsImage
                    ? '根据当前图片生成视频（同条数据）'
                    : sourceIsVideo
                      ? '编辑当前视频（同条数据）'
                      : '请先选择左侧已生成成功的图片'
                  : '生成视频'
              }
            >
              视频
            </button>
            </div>
          </div>}

          {type === 'image' && isLocalZImage && (
            <div className="composer-lora-section" aria-label="Z-Image LoRA 设置">
              <div className="composer-lora-header">
                <strong>LoRA</strong>
                <span>仅作用于本机 z-image 模型，最多 8 个</span>
              </div>
              {loraInputs.map((item, index) => (
                <div className="composer-lora-row" key={`lora-${index}`}>
                  <div className="composer-lora-file-cell">
                    <label className={`composer-lora-file${item.path ? ' is-ready' : ''}`}>
                      <input
                        type="file"
                        accept=".safetensors,.pt,.ckpt"
                        onChange={(event) => handleLoraFileChange(index, event)}
                        disabled={loading}
                        aria-label={`选择 LoRA ${index + 1} 文件`}
                      />
                      <span title={item.path || '选择本机 LoRA 文件'}>
                        {item.path ? item.path.split(/[\\/]/).pop() : '选择 LoRA 文件'}
                      </span>
                    </label>
                    <input
                      className="composer-lora-path"
                      type="text"
                      value={item.path}
                      onChange={(event) => {
                        const value = event.target.value;
                        setLoraInputs((previous) => previous.map((entry, entryIndex) => entryIndex === index ? { ...entry, path: value } : entry));
                        if (error) setError('');
                      }}
                      placeholder="也可粘贴绝对路径"
                      aria-label={`LoRA ${index + 1} 绝对路径`}
                      disabled={loading}
                      spellCheck={false}
                    />
                  </div>
                  <input
                    type="number"
                    value={item.strength}
                    onChange={(event) => {
                      const value = event.target.value;
                      setLoraInputs((previous) => previous.map((entry, entryIndex) => entryIndex === index ? { ...entry, strength: value } : entry));
                    }}
                    min={-100}
                    max={100}
                    step={0.05}
                    placeholder="权重"
                    aria-label={`LoRA ${index + 1} 权重`}
                    disabled={loading}
                  />
                  <button
                    type="button"
                    onClick={() => setLoraInputs((previous) => previous.filter((_entry, entryIndex) => entryIndex !== index))}
                    disabled={loading}
                    aria-label={`移除 LoRA ${index + 1}`}
                    title="移除 LoRA"
                  >
                    ×
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="composer-lora-add"
                onClick={() => setLoraInputs((previous) => [...previous, { path: '', strength: '1' }].slice(0, 8))}
                disabled={loading || loraInputs.length >= 8}
              >
                {loraInputs.length >= 8 ? '已达上限' : '+ 添加 LoRA'}
              </button>
              {loraValidationMessage && <div className="composer-lora-error" role="alert">{loraValidationMessage}</div>}
              <div className="composer-lora-note">权重支持 -100 到 100；留空的行不会提交。路径必须是运行 GrokMaker 的这台电脑可访问的文件。</div>
            </div>
          )}

          {type === 'video' && isAutoDlVideo && (
          <section className="composer-settings-section composer-input-section">
            {inDetail && (
              <div className="composer-settings-section-head">
                <strong>输入来源</strong>
              </div>
            )}

          {type === 'video' && isAutoDlVideo && sourceIsVideo && videoReplayInput && (
            <div className="composer-option-section composer-option-section-strategy">
             
              <div className="tool-group tool-group-strategy" role="radiogroup" aria-label="当前视频用途">
              <button
                type="button"
                role="radio"
                aria-checked={videoInputStrategy === 'reference'}
                className={videoInputStrategy === 'reference' ? 'active' : ''}
                onClick={() => selectVideoInputStrategy('reference')}
                disabled={loading || extractingReferences}
              >
                提取画面参考
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={videoInputStrategy === 'replay'}
                className={videoInputStrategy === 'replay' ? 'active' : ''}
                onClick={() => selectVideoInputStrategy('replay')}
                disabled={loading || extractingReferences}
              >
                复用原素材
              </button>
              </div>
            </div>
          )}

          {type === 'video' && isAutoDlVideo && (
            <div className="composer-option-section composer-option-section-mode">
              <div className="tool-group tool-group-mode" role="radiogroup" aria-label="AutoDL 视频模式">
              {/* Never hide the checked radio: a detail page waiting on a source lands in
                  文生, and an invisible active mode reads as "nothing is selected". */}
              {isTitiWorkflow ? (
                <button type="button" role="radio" aria-checked className="active" disabled>
                  角色替换
                </button>
              ) : (
                <>
              {(!inDetail || replayingVideo || autoDlVideoMode === 'text') && (
                <button
                  type="button"
                  role="radio"
                  aria-checked={autoDlVideoMode === 'text'}
                  className={autoDlVideoMode === 'text' ? 'active' : ''}
                  onClick={() => selectAutoDlVideoMode('text')}
                  disabled={loading || replayingVideo}
                >
                  文生
                </button>
              )}
              <button
                type="button"
                role="radio"
                aria-checked={autoDlVideoMode === 'frames'}
                className={autoDlVideoMode === 'frames' ? 'active' : ''}
                onClick={() => selectAutoDlVideoMode('frames')}
                disabled={loading || extractingReferences || replayingVideo}
              >
                首尾帧
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={autoDlVideoMode === 'multi'}
                className={autoDlVideoMode === 'multi' ? 'active' : ''}
                onClick={() => selectAutoDlVideoMode('multi')}
                disabled={loading || extractingReferences || replayingVideo}
              >
                多图音频
              </button>
                </>
              )}
              </div>
            </div>
          )}

          {type === 'video' && isAutoDlVideo && autoDlVideoMode === 'titi' && (
            <div className="composer-option-section composer-option-section-reference composer-option-section-reference-style">
              <div className="tool-group tool-group-reference composer-reference-group" aria-label="角色替换输入">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={loading}
                  title={
                    isMultiCharacterReplace
                      ? '按从左到右的顺序选择角色参考图，一张换一个角色'
                      : '选择要替换进去的角色参考图'
                  }
                >
                  {isMultiCharacterReplace
                    ? `角色图 ${characterReplaceCount}/${characterImageLimit}`
                    : titiCharacterImage
                      ? '角色图 已选'
                      : '角色图 必选'}
                </button>
                {isMultiCharacterReplace && extraReferenceDataUrls.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setExtraReferenceDataUrls([])}
                    disabled={loading}
                    title="只清掉后加的图，保留第一张角色图"
                  >
                    清补充图
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowVideoReference(true)}
                  disabled={loading || uploadingVideoReference}
                  title="选择要被替换角色的引导视频（原片）"
                >
                  {videoReferenceUrl ? '引导视频 已选' : '引导视频 必选'}
                </button>
                <span className={titiCharacterImage && videoReferenceUrl ? 'is-ready' : 'is-missing'}>
                  {titiCharacterImage && videoReferenceUrl
                    ? isMultiCharacterReplace
                      ? `已就绪 · ${characterReplaceCount} 个角色`
                      : '已就绪'
                    : !titiCharacterImage && !videoReferenceUrl
                      ? '角色图 + 引导视频都还没选'
                      : !titiCharacterImage
                        ? '还缺角色图'
                        : '还缺引导视频'}
                </span>
              </div>
              {isMultiCharacterReplace && (
                <>
                  <label className="composer-character-subject">
                    <span>追踪对象</span>
                    <input
                      type="text"
                      aria-label="追踪对象"
                      value={subjectReplace}
                      placeholder="英文主体名，默认 person"
                      disabled={loading}
                      title="引导视频里要替换的主体类型，例如 person / dog / red cup；多个用英文逗号隔开"
                      onChange={(event) => setSubjectReplace(event.target.value)}
                    />
                  </label>
                  <p className="composer-subject-hint">
                    角色图按从左到右对应引导视频里的角色；人物最多 5 个效果最好（3 个最稳）。追踪对象只填英文主体名，留空即 person。
                  </p>
                </>
              )}
            </div>
          )}

          {type === 'video' && isAutoDlVideo && autoDlVideoMode === 'frames' && !replayingVideo && (
            <div className="composer-option-section composer-option-section-reference composer-option-section-reference-multi">
              <div className="tool-group tool-group-reference composer-reference-group" aria-label="首尾帧输入">
              <span className={autoDlPrimaryImageUrl ? 'is-ready' : 'is-missing'}>
                首帧 {autoDlPrimaryImageUrl ? '已选' : '必选'}
              </span>
              {!inDetail && !autoDlPrimaryImageUrl && (
                <button type="button" onClick={() => fileInputRef.current?.click()} disabled={loading}>
                  选首帧
                </button>
              )}
              {usingVideoAsReference && (
                <button type="button" onClick={() => void prepareReferenceVideo()} disabled={loading || extractingReferences}>
                  {extractingReferences ? '提取中...' : autoDlPrimaryImageUrl && tailFrameDataUrl ? '重新提取' : '提取首尾帧'}
                </button>
              )}
              <button type="button" onClick={() => tailFileInputRef.current?.click()} disabled={loading}>
                尾帧 {tailFrameDataUrl ? '已选' : '必选'}
              </button>
              {tailFrameDataUrl && (
                <button type="button" onClick={() => setTailFrameDataUrl('')} disabled={loading}>
                  清尾帧
                </button>
              )}
              </div>
            </div>
          )}

          {type === 'video' && isAutoDlVideo && autoDlVideoMode === 'multi' && !replayingVideo && (
            <div className="composer-option-section composer-option-section-reference composer-option-section-reference-style">
              <div className="tool-group tool-group-reference composer-reference-group" aria-label="多图多音频输入">
              {/* 本地视频入队始终走文件选择框：在详情页里用户也常常想换一段素材，
                  不能再让这个按钮静默复用当前视频。 */}
              <button
                type="button"
                onClick={() => referenceVideoFileInputRef.current?.click()}
                disabled={loading || extractingReferences}
                title={referenceVideoName ? `当前参考视频：${referenceVideoName}` : '选择本地视频并生成单张宫格参考图'}
              >
                {extractingReferences
                  ? '合成中...'
                  : referenceVideoName
                    ? '重选视频并合成'
                    : '从视频生成宫格图'}
              </button>
              {usingVideoAsReference && (
                <button
                  type="button"
                  onClick={() => void prepareReferenceVideo()}
                  disabled={loading || extractingReferences}
                  title="直接抽取当前视频的画面合成宫格图"
                >
                  {extractingReferences ? '合成中...' : '用当前视频'}
                </button>
              )}
              <button type="button" onClick={() => fileInputRef.current?.click()} disabled={loading}>
                {usingVideoAsReference ? '补充图片' : '参考图'} {autoDlReferenceCount}/9
              </button>
              <button type="button" onClick={() => audioFileInputRef.current?.click()} disabled={loading}>
                音频 {referenceAudioDataUrls.length}/3
              </button>
              {referenceAudioDataUrls.length > 0 && (
                <button type="button" onClick={() => setReferenceAudioDataUrls([])} disabled={loading}>
                  清音频
                </button>
              )}
              </div>
              <CharacterPicker selected={characterIds} onChange={setCharacterIds} onValidityChange={setCharacterValidation} images={referencePreviewUrls} audios={referenceAudioDataUrls} disabled={loading || extractingReferences} />
            </div>
          )}

          {type === 'video' && isAutoDlVideo && replayingVideo && videoReplayInput && (
            <div className="composer-option-section composer-option-section-reference">
              <div className="tool-group tool-group-reference composer-reference-group" aria-label="重新生成素材">
              <span className="is-ready">
                复用原素材
                {isTitiMode && videoReplayInput.video_url
                  ? ' 角色图+引导视频'
                  : videoReplayInput.reference_image_urls?.length
                    ? ` ${videoReplayInput.reference_image_urls.length}图`
                    : videoReplayInput.image_url
                      ? ' 首帧'
                      : ' 文生'}
                {videoReplayInput.reference_audio_urls?.length
                  ? `/${videoReplayInput.reference_audio_urls.length}音频`
                  : ''}
              </span>
              </div>
            </div>
          )}

          </section>
          )}

          <section className="composer-settings-section composer-option-section-prompt">
            {inDetail && (
              <div className="composer-settings-section-head">
                <strong>提示词增强</strong>
              </div>
            )}
            {isTitiMode ? (
              // 官方说 TiTi 用自然描述效果最好，写 H3 六段式反而更差，所以这里不给优化开关。
              <div className="tool-group tool-group-optimize-mode">
                <span title="角色替换按官方要求直接提交自然描述，不做 H3 结构化改写">
                  角色替换不做提示词优化（自然描述效果最好）
                </span>
              </div>
            ) : (
            <div className="tool-group tool-group-optimize">
            <label className={`tool-checkbox ${optimizePrompt ? 'active' : ''}`}>
              <input
                type="checkbox"
                checked={optimizePrompt}
                onChange={(event) => setOptimizePrompt(event.target.checked)}
                disabled={loading}
              />
              <span>优化</span>
            </label>
            </div>
            )}

          {type === 'video' && isAutoDlVideo && optimizePrompt && !isTitiMode && (
            usingCharacterProfiles ? (
              <div className="tool-group tool-group-optimize-mode">
                <span className="is-ready" title="人物原型已把每个人固定到具体参考图与声音样本，只有 H3 结构改写能同时保住这份对应关系">
                  人物原型固定使用「模仿 H3」结构优化
                </span>
              </div>
            ) : (
            <div className="tool-group tool-group-optimize-mode optimize-mode-group" role="radiogroup" aria-label="提示词优化方式">
              {(
                [
                  ['h3_style', '模仿 H3', '当前 Chat 按文生、关键帧或 full-reference 场景生成 H3 结构提示词'],
                  ['legacy', '旧版优化', '使用原来的普通 Chat 提示词改写'],
                ] as const
              ).map(([value, label, title]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={optimizeMode === value}
                  className={optimizeMode === value ? 'active' : ''}
                  onClick={() => setOptimizeMode(value)}
                  disabled={loading}
                  title={title}
                >
                  {label}
                </button>
              ))}
            </div>
            )
          )}

          {type === 'video' && isAutoDlVideo && optimizePrompt && optimizeMode === 'h3_style' && !isTitiMode && (
            <>
              <div className="tool-group tool-group-directing directing-method-group">
                <label className="directing-method-select">
                  <span>导演方法</span>
                  <select
                    aria-label="导演方法"
                    value={activeDirectingMethodPreset}
                    onChange={(event) => setDirectingMethodPreset(event.target.value as DirectingMethodPreset)}
                    disabled={loading}
                  >
                    <option value="none">关闭</option>
                    {DIRECTING_METHOD_CATALOG.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.options.map((option) => (
                          <option key={option.preset} value={option.preset}>
                            {option.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
              </div>
              <div className="tool-group tool-group-style directing-method-group">
                <label className="directing-method-select">
                  <span>镜头质感</span>
                  <select
                    aria-label="镜头质感"
                    value={activeStylePreset}
                    onChange={(event) => setStylePreset(event.target.value)}
                    disabled={loading}
                  >
                    <option value="">关闭</option>
                    <option value="auto">开启</option>
                  </select>
                </label>
              </div>
              {activeStylePreset && autoDlVideoMode !== 'frames' && styleBackgroundCandidates.length > 0 && (
                <div className="tool-group tool-group-style-background directing-method-group">
                  <label className="directing-method-select">
                    <span>背景来源</span>
                    <select
                      aria-label="镜头质感背景来源"
                      value={styleBackgroundIndex === null ? '' : String(styleBackgroundIndex)}
                      onChange={(event) => {
                        const index = Number(event.target.value);
                        setStyleBackgroundSource(event.target.value === '' ? null : { index, url: styleBackgroundCandidates[index] });
                      }}
                      disabled={loading}
                    >
                      <option value="">按剧本新生成</option>
                      {styleBackgroundCandidates.map((url, index) => (
                        <option key={`${index}-${url.slice(0, 40)}`} value={index}>重绘参考图 {index + 1}</option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
              {activeStylePreset && <div className="style-background-cost">将额外调用图片接口生成背景</div>}
              <div className="tool-group tool-group-language directing-method-group">
                <label
                  className="directing-method-select"
                  title="只改正文与两个声音节的散文语言；章节名、[Shot N]、时间码、参考标签始终保持英文。选「英文」时中文脚本会被译成英文，选「中文」时英文脚本会被译成中文。"
                >
                  <span>提示词语言</span>
                  <select
                    aria-label="提示词语言"
                    value={promptLanguage}
                    onChange={(event) => setPromptLanguage(event.target.value as H3PromptLanguage)}
                    disabled={loading}
                  >
                    {H3_PROMPT_LANGUAGES.map((value) => (
                      <option key={value} value={value}>
                        {H3_PROMPT_LANGUAGE_LABELS[value]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {activeDirectingMethodPreset !== 'none' && (
                <>
                  <div className="tool-group tool-group-strength directing-strength-group" role="radiogroup" aria-label="导演方法力度">
                    {(Object.keys(DIRECTING_STRENGTH_LABELS) as DirectingMethodStrength[]).map((value) => (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={activeDirectingMethodStrength === value}
                        className={activeDirectingMethodStrength === value ? 'active' : ''}
                        onClick={() => setDirectingMethodStrength(value)}
                        disabled={loading}
                      >
                        {DIRECTING_STRENGTH_LABELS[value]}
                      </button>
                    ))}
                  </div>
                  <div className="tool-group tool-group-reconstruction directing-reconstruction-group">
                    <label className={`tool-checkbox ${directingMethodShotReconstruction ? 'active' : ''}`} title="没有分镜时构造分镜，已有分镜时按导演方法重切">
                      <input
                        type="checkbox"
                        checked={directingMethodShotReconstruction}
                        onChange={(event) => setDirectingMethodShotReconstruction(event.target.checked)}
                        disabled={loading}
                      />
                      <span>分镜重构</span>
                    </label>
                    <label className={`tool-checkbox ${directingMethodNarrativeReconstruction ? 'active' : ''}`} title="只重排已有事件和信息节奏，不新增故事事实">
                      <input
                        type="checkbox"
                        checked={directingMethodNarrativeReconstruction}
                        onChange={(event) => setDirectingMethodNarrativeReconstruction(event.target.checked)}
                        disabled={loading}
                      />
                      <span>叙事重构</span>
                    </label>
                  </div>
                </>
              )}
            </>
          )}

          </section>

          <section className="composer-settings-section composer-option-section-output">
            {inDetail && (
              <div className="composer-settings-section-head">
                <strong>输出规格</strong>
              </div>
            )}
            {type === 'image' ? (
            <>
              <div className="composer-output-field">
                <div className="tool-group tool-group-output">
                  {imageResolutionOptions.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={resolution === value ? 'active' : ''}
                      onClick={() => setResolution(value)}
                      disabled={loading}
                    >
                      {value}
                    </button>
                  ))}
                </div>
              </div>
              <div className="composer-output-field">
                <div className="tool-group tool-group-output">
                  {[1, 2, 4].map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={count === value ? 'active' : ''}
                      onClick={() => setCount(value)}
                      disabled={loading}
                    >
                      ×{value}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <>
              {showAutoDlWorkflowPicker && (
                <div className="composer-output-field composer-output-field-model">
                  <div className="composer-model-row">
                    <label
                      className="composer-model-field"
                      title="这次提交跑哪条 AutoDL H3 工作流。跟随绑定＝设置页里「视频」能力选的模型；换工作流不改提示词、参考图和时长"
                    >
                      <span className="composer-model-label">模型</span>
                      <span className="composer-model-select-wrap">
                        <select
                          aria-label="AutoDL 工作流"
                          value={autoDlWorkflowId}
                          onChange={(event) => setAutoDlWorkflowId(event.target.value)}
                          disabled={loading}
                        >
                          <option value="">跟随绑定 · {boundAutoDlWorkflowLabel}</option>
                          {autoDlWorkflows.map((item) => (
                            <option key={item.id} value={item.id} title={item.detail}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                        <span className="composer-model-caret" aria-hidden="true">
                          ▾
                        </span>
                      </span>
                    </label>
                    {showAutoDlSpeedSwitch && (
                      <div className="tool-group tool-group-speed" role="radiogroup" aria-label="803 出片模式">
                        <button
                          type="button"
                          role="radio"
                          aria-checked={autoDlSpeedMode === 'quality'}
                          className={autoDlSpeedMode === 'quality' ? 'active' : ''}
                          onClick={() => setAutoDlSpeedMode('quality')}
                          disabled={loading}
                          title="高质模式：细节更稳，耗时更长（上游默认）"
                        >
                          高质
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={autoDlSpeedMode === 'fast'}
                          className={autoDlSpeedMode === 'fast' ? 'active' : ''}
                          onClick={() => setAutoDlSpeedMode('fast')}
                          disabled={loading}
                          title="高速模式：更快出片，人脸和细节更糙"
                        >
                          高速
                        </button>
                      </div>
                    )}
                  </div>
                  {selectedAutoDlWorkflow && (
                    <p className="composer-model-hint">{selectedAutoDlWorkflow.detail}</p>
                  )}
                </div>
              )}
              {/* 分辨率 / 时长 / 比例三件套各带自己的字段类，输出规格才能按行钉住位置。 */}
              <div className="composer-output-field composer-output-field-resolution">
                <div className="tool-group tool-group-output">
                  {videoResolutionOptions.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={resolution === value ? 'active' : ''}
                      onClick={() => setResolution(value)}
                      disabled={loading}
                    >
                      {value}
                    </button>
                  ))}
                </div>
              </div>
              <div className="composer-output-field composer-output-field-duration">
                <div className="tool-group tool-group-output tool-group-duration">
                  <input
                    type="text"
                    inputMode="numeric"
                    className="duration-input"
                    value={durationText}
                    onChange={(event) => {
                      const raw = event.target.value.replace(/[^\d]/g, '').slice(0, 2);
                      setDurationText(raw);
                      const typed = Number(raw);
                      if (raw && typed >= videoDurationMin && typed <= videoDurationMax) {
                        setDuration(typed);
                      }
                    }}
                    onBlur={() => applyDuration(durationText)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') applyDuration(durationText);
                    }}
                    disabled={loading}
                    aria-label={`视频时长（${videoDurationMin}–${videoDurationMax} 秒）`}
                    title={`${videoDurationMin}–${videoDurationMax} 秒`}
                  />
                  <span className="duration-unit">s</span>
                </div>
              </div>
              {/* 成片后处理：本地 ffmpeg，下载落盘时就地应用。对所有视频来源都生效（含 H3），
                  不重新生成、不产生上游费用，代价是本机多等一段合成时间。 */}
              <div className="composer-output-field composer-output-field-post">
                <label
                  className={`tool-checkbox ${postProcessCinemaGrade ? 'active' : ''}`}
                  title="本地 ffmpeg 调色：轻对比提饱和 + 柔和暗角 + 逐帧胶片颗粒，用来削弱 AI 图感。不动提示词、不重新生成"
                >
                  <input
                    type="checkbox"
                    checked={postProcessCinemaGrade}
                    onChange={(event) => setPostProcessCinemaGrade(event.target.checked)}
                    disabled={loading}
                    aria-label="电影质感"
                  />
                  <span>电影质感</span>
                </label>
                <label
                  className={`tool-checkbox ${postProcessInterpolate ? 'active' : ''}`}
                  title="本地 ffmpeg 运动补偿插帧 24→48fps，动作更顺滑。合成明显更久（本机实测约 0.3 秒/输出帧），复杂运动可能有拖影"
                >
                  <input
                    type="checkbox"
                    checked={postProcessInterpolate}
                    onChange={(event) => setPostProcessInterpolate(event.target.checked)}
                    disabled={loading}
                    aria-label="插帧到 48fps"
                  />
                  <span>插帧 48fps</span>
                </label>
              </div>
            </>
          )}

          <div className="composer-output-field composer-output-field-ratio">
            <div className="ratio-wrap" ref={ratioWrapRef}>
              <button
                type="button"
                className="ratio-btn"
                aria-haspopup="listbox"
                aria-expanded={showRatioMenu}
                onClick={() => setShowRatioMenu((v) => !v)}
                disabled={loading}
              >
                {aspectRatio} ▾
              </button>
              {showRatioMenu && (
                <div className="ratio-menu" role="listbox" aria-label="宽高比">
                  {type === 'video' && (
                    <button
                      type="button"
                      role="option"
                      aria-selected={!ratioPinned}
                      className={!ratioPinned ? 'active' : ''}
                      onClick={() => {
                        setRatioPinned(false);
                        setAspectRatio(sourceRatio || '16:9');
                        setShowRatioMenu(false);
                      }}
                    >
                      自动
                    </button>
                  )}
                  {ratios.map((ratio) => (
                    <button
                      key={ratio.value}
                      type="button"
                      role="option"
                      aria-selected={aspectRatio === ratio.value}
                      className={aspectRatio === ratio.value ? 'active' : ''}
                      onClick={() => {
                        setRatioPinned(true);
                        setAspectRatio(ratio.value);
                        setShowRatioMenu(false);
                      }}
                    >
                      {ratio.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          </section>
        </div>

        {(error || status || actionHint) && (
          <div className={`composer-status ${error ? 'is-error' : ''}`} role={error ? 'alert' : 'status'}>
            {error || status || actionHint}
          </div>
        )}
        {type === 'video' && isAutoDlVideo && autoDlVideoMode !== 'text' && (
          <>
            {referencePreviewUrls.length > 0 && !replayingVideo && (
              <div className="composer-reference-preview" aria-label="已选参考图片">
                {referencePreviewUrls.map((url, index) => {
                  const frameTime = referenceFrameTimes[index];
                  const frameRole = autoDlVideoMode === 'frames' ? (index === 0 ? '首帧' : '尾帧') : '';
                  const isContactSheet = autoDlVideoMode === 'multi' && referenceFrameTimes.length >= 3 && index === 0;
                  const removable = !(sourceIsImage && index === 0);
                  return (
                    <div
                      className={`composer-reference-thumb${isContactSheet ? ' is-contact-sheet' : ''}`}
                      key={`${index}-${url.slice(-24)}`}
                    >
                      <img src={url.startsWith('/') ? `${API_BASE_URL}${url}` : url} alt={`图${index + 1}${frameRole ? `，${frameRole}` : ''}`} />
                      <span>
                        图{index + 1}
                        {isContactSheet ? ` · 宫格图 · ${referenceFrameTimes.length}时间点` : ''}
                        {frameRole ? ` · ${frameRole}` : ''}
                        {autoDlVideoMode === 'frames' && Number.isFinite(frameTime) ? ` · ${frameTime.toFixed(1)}s` : ''}
                      </span>
                      {removable && (
                        <button
                          type="button"
                          onClick={() => removeReferenceImage(index)}
                          disabled={loading || extractingReferences}
                          aria-label={`移除图${index + 1}`}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {autoDlVideoMode === 'multi' && referencePreviewUrls.length > 0 && (
              <div className="composer-subject-hint">
                LLM 会先判断各图主体关系；用户声明优先。可写：图1和图2是同一主体，图3不是。支持 图1、图一、pic 1。
              </div>
            )}
            <div className="composer-provider-note">
              {usingVideoAsReference
                ? '当前视频只用于提取图片参考，AutoDL 不会收到原视频。'
                : 'AutoDL 图片和音频支持 URL 或 base64；本地素材会由后端转换为 base64。'}
            </div>
          </>
        )}
        <div className="composer-request-summary" title={requestSummary}>
          <span className="composer-request-label">参数</span>
          <span className="composer-request-value">{requestSummary}</span>
        </div>
      </div>
      {showStoryboardModal && (
        <StoryboardModal
          state={{
            applyStoryboardToPrompt,
            clearStoryboard,
            copyStoryboard,
            handleStoryboardPaste,
            removeStoryboardImage,
            resetStoryboardResult,
            runStoryboardAnalysis,
            runStoryboardImage,
            runStoryboardVideoCompile,
            selectedStoryboardTechnique,
            setShowStoryboardModal,
            setStoryboardDuration,
            setStoryboardError,
            setStoryboardInstruction,
            setStoryboardNotice,
            setStoryboardPrompt,
            setStoryboardRatio,
            setStoryboardSceneId,
            setStoryboardShots,
            setStoryboardSource,
            setStoryboardTargets,
            setStoryboardTechnique,
            setStoryboardTheme,
            setStoryboardVideo,
            setStoryboardVideoCorrections,
            setStoryboardVideoUploading,
            setStoryboardView,
            storyboard,
            storyboardActiveBudget,
            storyboardAutoBudget,
            storyboardBusy,
            storyboardDuration,
            storyboardError,
            storyboardFileInputRef,
            storyboardImage,
            storyboardImageAsset,
            storyboardImageError,
            storyboardImageKeyRef,
            storyboardImageLimit,
            storyboardImageLoading,
            storyboardImages,
            storyboardImageStale,
            storyboardInstruction,
            storyboardLoading,
            storyboardNotice,
            storyboardPlanImageLabels,
            storyboardPlanStale,
            storyboardPlanValidation,
            storyboardPrompt,
            storyboardRatio,
            storyboardReferenceImages,
            storyboardReferenceTotal,
            storyboardSceneId,
            storyboardScenes,
            storyboardScenesLoading,
            storyboardShots,
            storyboardSource,
            storyboardTarget,
            storyboardTechnique,
            storyboardTheme,
            storyboardVideo,
            storyboardVideoAnalysis,
            storyboardVideoCorrections,
            storyboardVideoRangeError,
            storyboardVideoRef,
            storyboardView,
            updateStoryboardPlan,
          }}
        />
      )}
    </div>
  );
}
