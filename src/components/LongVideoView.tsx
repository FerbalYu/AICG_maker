import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { API_BASE_URL, actOnLongVideoJob, bindLongVideoCharacter, bindLongVideoScene, createLongVideoJob, deleteLongVideoJob, getGenerations, getLongVideoJob, getSettings, listCharacterProfiles, listLongVideoJobs, redoLongVideoJob, branchLongVideoJob, renameLongVideoJob, saveCharacterProfile, updateLongVideoSettings, updateLongVideoSegment, type CharacterProfile, type LongVideoJob, type LongVideoSegment } from '../api';
import { longVideoCanAssemble, longVideoDurations, longVideoDurationLimits, longVideoDurationsFromBeats, longVideoKeptSeconds, longVideoSegmentRedoReason, longVideoBranchReason, longVideoTransitionMode, LONG_VIDEO_MAX_SECONDS, type LongVideoTransitionMode, type LongVideoSummary, type LongVideoDurationEstimate as DurationEstimate } from '../../shared/long-video';
import './LongVideoView.css';
import { LongVideoSeamPreviewPlayer } from './LongVideoSeamPreview';
import { CharacterPicker, CharacterSnapshots } from './CharacterPicker';
import { SceneLibrary } from './SceneLibrary';
import { ChatMonitorPanel } from './ChatMonitorPanel';
import { DIRECTING_METHOD_CATALOG, type DirectingMethodPreset, type DirectingMethodStrength } from '../../shared/directing-method-catalog';
import { VISIBLE_STYLE_PRESETS } from '../../shared/style-presets';
import { LongVideoProjectSettings } from './LongVideoProjectSettings';
import { LongVideoDurationEstimate, type LongVideoPlanSeconds } from './LongVideoDurationEstimate';
import { LongVideoSegmentDurations } from './LongVideoSegmentDurations';
import { VIDEO_CONTINUATION_OPTIONS, longVideoContinuationMode, type VideoContinuationMode } from '../../shared/video-continuation';

const statusNames: Record<string, string> = { planning: '拆分中', draft: '计划待开始', running: '生成与检查中', review: '待检查', paused: '已暂停', assembling: '合成中', completed: '已完成', failed: '处理失败', pending: '未提交', accepted: '已接受', generating: '生成中', inspecting: '检查中' };
const mediaUrl = (url: string) => url.startsWith('/') ? `${API_BASE_URL}${url}` : url;
function hashJobId() { return window.location.hash.match(/^#\/long-video\/([^/]+)$/)?.[1] || null; }
interface Props { onBack: () => void }
const verdictNames = { pass: '通过', blocked: '剧情错误，阻止继续', uncertain: '证据不足，需复核' } as const;
/** 本段的编辑草稿；单一来源，动作条与编辑区共用同一份 dirty/校验结果。 */
interface SegmentDraft { prompt: string; scene: string; startScene: string; transition: LongVideoTransitionMode; continuation: VideoContinuationMode; start: string; end: string; endState: string; characterImageIds?: string[]; characterAudioIds?: string[] }
function draftOf(segment: LongVideoSegment): SegmentDraft {
  return {
    prompt: segment.prompt, scene: segment.scene, startScene: segment.startScene || segment.scene,
    transition: longVideoTransitionMode(segment), continuation: longVideoContinuationMode(segment), start: String(segment.trimStart), end: String(segment.trimEnd), endState: segment.observedEndState || '',
    characterImageIds: segment.characterImageIds, characterAudioIds: segment.characterAudioIds,
  };
}
function draftDirty(draft: SegmentDraft, segment: LongVideoSegment) {
  return draft.prompt !== segment.prompt || draft.scene !== segment.scene || draft.startScene !== (segment.startScene || segment.scene)
    || draft.transition !== longVideoTransitionMode(segment) || Number(draft.start) !== segment.trimStart || Number(draft.end) !== segment.trimEnd
    || draft.continuation !== longVideoContinuationMode(segment)
    || draft.endState !== (segment.observedEndState || '')
    || JSON.stringify(draft.characterImageIds) !== JSON.stringify(segment.characterImageIds) || JSON.stringify(draft.characterAudioIds) !== JSON.stringify(segment.characterAudioIds);
}
function draftValid(draft: SegmentDraft, segment: LongVideoSegment) {
  const start = Number(draft.start); const end = Number(draft.end);
  const trimValid = Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && end <= Math.min(segment.durationSeconds, segment.sourceSeconds ?? segment.durationSeconds) + 0.001;
  return { trimValid, textValid: Boolean(draft.prompt.trim() && draft.scene.trim() && draft.startScene.trim()), ok: trimValid && Boolean(draft.prompt.trim() && draft.scene.trim() && draft.startScene.trim()) };
}

export function LongVideoView({ onBack }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(hashJobId);
  const [jobs, setJobs] = useState<LongVideoSummary[]>([]);
  const [sceneLibrary, setSceneLibrary] = useState<{ sceneId?: string; seed?: { name: string; description: string } } | null>(null);
  const [job, setJob] = useState<LongVideoJob | null>(null);
  const [segmentIndex, setSegmentIndex] = useState(0);
  const [draft, setDraft] = useState<SegmentDraft | null>(null);
  const [manualReason, setManualReason] = useState('');
  const [prompt, setPrompt] = useState('');
  const [seconds, setSeconds] = useState(45);
  const [resolution, setResolution] = useState('480p');
  const [ratio, setRatio] = useState('16:9');
  const [reviewEach, setReviewEach] = useState(true);
  const [director,setDirector]=useState<DirectingMethodPreset>('none');
  const [strength,setStrength]=useState<DirectingMethodStrength>('medium');
  const [shotReconstruction,setShotReconstruction]=useState(false);
  const [stylePreset,setStylePreset]=useState('');
  const [cinemaGrade,setCinemaGrade]=useState(false);
  const [interpolate,setInterpolate]=useState(true);
  const [family, setFamily] = useState('');
  const [modelId, setModelId] = useState('');
  /** 分段方式：按「剧情时长预计」的剧情阶段拆，或只按总时长均分。 */
  const [splitMode, setSplitMode] = useState<'beats' | 'even'>('beats');
  const [estimate, setEstimate] = useState<DurationEstimate | undefined>(undefined);
  /** 明确采用的逐段秒数：采用剧情拆分或手工调整后的结果；为空时按估算或均分计算。 */
  const [planDurations, setPlanDurations] = useState<number[] | null>(null);
  const [characterIds, setCharacterIds] = useState<string[]>([]);
  const [characterError, setCharacterError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');
  const [listLoading, setListLoading] = useState(true);
  const [view, setView] = useState<'production' | 'settings' | 'project'>('production');
  const [projectDirty, setProjectDirty] = useState(false);
  const changeView = (next: typeof view) => {
    if (next !== view && projectDirty && !window.confirm('全片设置有未保存的修改，放弃修改并切换视图？')) return;
    setView(next);
  };
  const [taskQuery, setTaskQuery] = useState('');
  const [showDiagnostics, setShowDiagnostics] = useState(true);
  const [bindCharacterId, setBindCharacterId] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [library, setLibrary] = useState<Array<{ id: number; label: string }>>([]);
  const [libraryError, setLibraryError] = useState('');
  const [assetId, setAssetId] = useState('');
  const [profiles, setProfiles] = useState<CharacterProfile[] | null>(null);
  const [profileError, setProfileError] = useState('');
  const [castPick, setCastPick] = useState<Record<string, string>>({});
  const createKey = useRef<string | null>(null);
  const redoKey = useRef<{ jobId: string; key: string } | null>(null);
  const branchKey = useRef<{ jobId: string; index: number; key: string } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const refreshList = useCallback(async () => { try { setJobs((await listLongVideoJobs()).items); setListError(''); } catch (cause) { setListError(cause instanceof Error ? cause.message : '读取任务列表失败'); } finally { setListLoading(false); } }, []);
  useEffect(() => {
    void refreshList();
    void getSettings().then(settings => { const video = settings.bindings.video; setFamily(video.family); setModelId(video.modelId); if (video.family === 'minimax') setResolution('768p'); }).catch(() => setFamily(''));
    const onHashChange = () => { setSelectedId(hashJobId()); setView('production'); setSceneLibrary(null); };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [refreshList]);
  useEffect(() => {
    if (!selectedId) { setJob(null); return; }
    let disposed = false;
    let fetching = false;
    setLoading(true); setError(''); setJob(null);
    const poll = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const updated = await getLongVideoJob(selectedId);
        if (!disposed) { setJob(previous => previous?.updatedAt === updated.updatedAt && previous.pauseRequested === updated.pauseRequested ? previous : updated); setError(''); void refreshList(); }
      } catch (cause) { if (!disposed) setError(cause instanceof Error ? cause.message : '读取任务失败'); }
      finally { fetching = false; if (!disposed) setLoading(false); }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 3000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [selectedId, refreshList]);
  const focusKey = job ? `${job.id}:${job.status}` : '';
  const firstUnacceptedIndex = job?.segments.findIndex(segment => segment.status !== 'accepted') ?? 0;
  const nextSegmentIndex = firstUnacceptedIndex < 0 ? Math.max(0, (job?.segments.length || 1) - 1) : firstUnacceptedIndex;
  useEffect(() => { if (focusKey) setSegmentIndex(nextSegmentIndex); }, [focusKey, nextSegmentIndex]);
  const current = job?.segments[segmentIndex];
  // 当前段的编辑草稿跟随服务端数据重置；attempt 变化也会重置，避免把上一版尝试的输入带过来。
  // 刻意不把 `current` 整体放进依赖：任务每 3 秒轮询一次，会把正在输入的内容清空。
  const draftSource = JSON.stringify(current ? draftOf(current) : null);
  const draftIdentity = `${job?.id}:${current?.index}:${current?.attempt}`;
  useEffect(() => { setDraft(JSON.parse(draftSource) as SegmentDraft | null); }, [draftSource, draftIdentity]);
  const select = (id: string | null) => {
    if ((dirty || projectDirty) && !window.confirm('有未保存的修改，放弃修改并切换任务？')) return;
    setSelectedId(id); setView('production');
    window.location.hash = id ? `/long-video/${id}` : '/long-video'; setError('');
  };
  const perform = async (operation: () => Promise<LongVideoJob>) => {
    setBusy(true); setError('');
    try { const updated = await operation(); setJob(updated); void refreshList(); return updated; }
    catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败'); return null; }
    finally { setBusy(false); }
  };
  const limits = longVideoDurationLimits({ family, modelId });
  // 「按剧情阶段」只有在拿到与当前故事一致的估算后才生效；否则退回按时长均分。
  const beatsActive = splitMode === 'beats' && Boolean(estimate);
  const beatPlan = beatsActive && estimate ? longVideoDurationsFromBeats(estimate.beats, limits) : null;
  let evenDurations: number[] = [];
  try { evenDurations = longVideoDurations(seconds, undefined, limits); } catch { /* Inline validation below. */ }
  const beatPlanFailed = beatsActive && !beatPlan;
  // 明确采用的逐段秒数（采用剧情拆分或手工调整）；为空时用估算结果或按时长均分。
  const durations = planDurations ?? (beatPlanFailed ? [] : beatPlan?.durations ?? evenDurations);
  const totalSeconds = durations.reduce((sum, value) => sum + value, 0);
  // 采用剧情阶段时把总时长同步回输入框：切回「按时长均分」不会突然跳回旧的手填值。
  const planTotal = beatPlan?.totalSeconds;
  useEffect(() => { if (planTotal) setSeconds(planTotal); }, [planTotal]);
  const useEstimatePlan = (plan: LongVideoPlanSeconds) => { setSplitMode('beats'); setPlanDurations(plan.durations); setSeconds(plan.totalSeconds); resetCreateKey(); };
  const adjustSegment = (next: { durations: number[]; totalSeconds: number }) => { setPlanDurations(next.durations); setSeconds(next.totalSeconds); resetCreateKey(); };
  const create = async () => {
    if (!createKey.current) createKey.current = crypto.randomUUID();
    const created = await perform(() => createLongVideoJob({ prompt, targetSeconds: totalSeconds, segmentDurations: planDurations ?? beatPlan?.durations, resolution, aspectRatio: ratio, reviewEachSegment: reviewEach, characterIds, direction:{preset:director,strength,shotReconstruction:director!=='none'&&shotReconstruction,stylePreset}, postProcess:{cinemaGrade,outputFps:interpolate?48:24} }, createKey.current!));
    if (created) { createKey.current = null; select(created.id); }
  };
  const redoWhole = async () => {
    if (!job) return;
    if (redoKey.current?.jobId !== job.id) redoKey.current = { jobId: job.id, key: crypto.randomUUID() };
    const created = await perform(() => redoLongVideoJob(job.id, redoKey.current!.key));
    if (created) { redoKey.current = null; select(created.id); }
  };
  const branchFrom = async (index: number) => {
    if (!job) return;
    if (branchKey.current?.jobId !== job.id || branchKey.current.index !== index) branchKey.current = { jobId: job.id, index, key: crypto.randomUUID() };
    const created = await perform(() => branchLongVideoJob(job.id, index, branchKey.current!.key));
    if (created) { branchKey.current = null; select(created.id); }
  };
  const resetCreateKey = () => { createKey.current = null; };
  const startRename = (item: { id: string; title: string }) => { setRenamingId(item.id); setRenameValue(item.title); setError(''); };
  const cancelRename = () => { setRenamingId(null); setRenameValue(''); };
  const submitRename = async (id: string) => {
    const title = renameValue.trim();
    if (!title) { setError('任务名称不能为空'); return; }
    setBusy(true); setError('');
    try {
      const updated = await renameLongVideoJob(id, title);
      setJob(previous => previous && previous.id === id ? updated : previous);
      cancelRename();
      await refreshList();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '重命名任务失败'); }
    finally { setBusy(false); }
  };
  const removeJob = async (item: { id: string; title: string }) => {
    if (!window.confirm(`删除任务「${item.title}」？只移除任务记录，已经生成的视频、分段素材与画廊 item 全部保留。`)) return;
    setBusy(true); setError('');
    try {
      await deleteLongVideoJob(item.id);
      cancelRename();
      if (selectedId === item.id) select(null);
      await refreshList();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '删除任务失败'); }
    finally { setBusy(false); }
  };
  const renameControls = (id: string) => <div className="lv-rename">
    <input value={renameValue} onChange={event => setRenameValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void submitRename(id); if (event.key === 'Escape') cancelRename(); }} maxLength={120} autoFocus aria-label="任务名称" placeholder="输入新的任务名称" />
    <div className="lv-actions"><button type="button" className="lv-primary" disabled={busy || !renameValue.trim()} onClick={() => void submitRename(id)}>保存名称</button><button type="button" disabled={busy} onClick={cancelRename}>取消</button></div>
  </div>;
  const processing = Boolean(job && ['planning', 'running', 'assembling'].includes(job.status));
  const needsReview = job?.segments.some(segment => segment.status === 'review');
  const canAssemble = Boolean(job && longVideoCanAssemble(job));
  const storyboardBlocked = job?.segments.some(s=>s.status==='accepted'&&(!s.storyboardReview||s.storyboardReview.stale||(s.storyboardReview.verdict!=='pass'&&!s.storyboardReview.manualOverride)));
  const locked = processing;

  // ---- 当前段的判定门：动作条与编辑区共用，避免两处各算一份 ----
  const report = current?.storyboardReview;
  useEffect(() => { setManualReason(''); }, [job?.id, current?.index, current?.attempt, report?.checkedAt]);
  const requiresManual = Boolean(report && !report.stale && report.verdict !== 'pass' && !report.manualOverride);
  const storyReady = Boolean(report && !report.stale && (report.verdict === 'pass' || report.manualOverride));
  const dirty = Boolean(current && draft && draftDirty(draft, current));
  useEffect(() => {
    if (!dirty && !projectDirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, projectDirty]);
  const validity = current && draft ? draftValid(draft, current) : { trimValid: true, textValid: true, ok: true };
  const editable = Boolean(current && draft && !locked && (['pending', 'review', 'failed'].includes(current.status) || (current.status === 'accepted' && !longVideoSegmentRedoReason(job!, segmentIndex))));
  const referenceEditable = editable && current?.status === 'pending' && !current.generationId && !current.assetId && !current.sourcePath;
  const checkable = Boolean(current?.sourcePath && ['review', 'accepted'].includes(current.status));
  const releaseManually = () => perform(async () => {
    const updated = await actOnLongVideoJob(job!.id, 'accept', { index: current!.index, manualReviewReason: manualReason });
    setManualReason('');
    return updated;
  });
  const [segmentPanel, setSegmentPanel] = useState<'edit' | 'review'>('edit');
  const segmentIsPending = current?.status === 'pending';
  useEffect(() => { setSegmentPanel(segmentIsPending ? 'edit' : 'review'); }, [job?.id, current?.index, current?.attempt, segmentIsPending]);

  /** 阻塞原因：一句话说明「现在为什么还不能往下走」，没有就说明可以往下走。 */
  const blocker = useMemo(() => {
    if (!job) return '';
    if (job.error) return job.error;
    if (job.status === 'failed' && !job.segments.length) return '分段计划没有生成成功。可以重新生成计划，原故事、人物和导演设置会保留。';
    if (job.status === 'planning') return '正在按故事拆分段落，计划就绪后才会提交视频。可以离开页面。';
    if (job.status === 'assembling') return '正在本地合成整条长视频，完成后可播放和下载。';
    if (job.status === 'completed') return '';
    if (storyboardBlocked) return '已接受片段的分镜报告缺失、过期或未通过，暂不继续生成或重合成；原成片仍可播放下载。';
    if (!current) return '';
    if (dirty) return '本段有未保存的修改。先保存，再接受或继续下一段。';
    const awaitingReview = job.segments.find(segment => segment.status === 'review');
    if (awaitingReview && current.status !== 'review') return `第 ${awaitingReview.index} 段还未确认，先检查这一段，再继续后面的制作。`;
    if (current.status === 'review') {
      if (!draft?.endState.trim()) return '看完视频，描述片段最后的状态，然后确认本段。';
      if (!report || report.stale) return '还没有当前有效的分镜检查报告。可以检查本段，也可以填写复核理由直接人工放行。';
      if (requiresManual) return `分镜检查结论：${verdictNames[report.verdict]}。可以重试检查，或写明复核理由人工放行（至少 12 字）。`;
      return '检查通过。核对末帧与下段起点后接受本段。';
    }
    if (current.status === 'failed') return `第 ${current.index} 段处理失败。有生成记录时先继续查询；确认原视频失败后，可用下方的重做操作重新生成。`;
    if (current.status === 'pending') return `第 ${current.index} 段尚未提交。确认本段提示词后开始分段生产。`;
    if (current.status === 'accepted') return `第 ${current.index} 段已接受。可以继续生产下一段。`;
    if (current.status === 'generating' || current.status === 'inspecting') return `第 ${current.index} 段${statusNames[current.status]}，等待上游返回。`;
    return '';
  }, [job, current, dirty, draft?.endState, report, requiresManual, storyboardBlocked]);

  /** 动作条只允许一个主按钮：先解决最靠前的阻塞，再轮到下一段生产。 */
  const primaryAction = (() => {
    if (!job || view !== 'production') return null;
    if (dirty && editable && draft) return { label: '保存本段修改', kind: 'primary' as const, disabled: busy || !validity.ok, run: () => void perform(() => updateLongVideoSegment(job.id, current!.index, { prompt: draft.prompt, scene: draft.scene, startScene: draft.startScene, transitionMode: draft.transition, continuationMode: draft.continuation, trimStart: Number(draft.start), trimEnd: Number(draft.end), observedEndState: draft.endState, ...(JSON.stringify(draft.characterImageIds) !== JSON.stringify(current!.characterImageIds) ? { characterImageIds: draft.characterImageIds } : {}), ...(JSON.stringify(draft.characterAudioIds) !== JSON.stringify(current!.characterAudioIds) ? { characterAudioIds: draft.characterAudioIds } : {}) })) };
    if (checkable && current && manualReason.trim().length >= 12 && !locked) return { label: '人工放行本段', kind: 'primary' as const, disabled: busy || dirty || (current.status === 'review' && !draft?.endState.trim()), run: () => void releaseManually() };
    if (current?.status === 'review' && storyReady && !locked) return { label: '接受本段', kind: 'primary' as const, disabled: busy || dirty || !draft?.endState.trim(), run: () => void perform(() => actOnLongVideoJob(job.id, 'accept', { index: current.index })) };
    if (checkable && (!report || report.stale) && !locked && (current?.status === 'review' || storyboardBlocked)) return { label: '检查本段', kind: 'primary' as const, disabled: busy || dirty, run: () => void perform(() => actOnLongVideoJob(job.id, 'check-storyboard', { index: current!.index })) };
    if (requiresManual && current && !locked && ['review', 'accepted'].includes(current.status)) return { label: '记录复核并放行', kind: 'primary' as const, disabled: busy || dirty || manualReason.trim().length < 12 || (current.status === 'review' && !draft?.endState.trim()), run: () => void releaseManually() };
    if (job.status === 'completed') return null;
    if (storyboardBlocked && !locked) {
      const blockedIndex = job.segments.findIndex(segment => segment.status === 'accepted' && (!segment.storyboardReview || segment.storyboardReview.stale || (segment.storyboardReview.verdict !== 'pass' && !segment.storyboardReview.manualOverride)));
      return { label: `复查第 ${blockedIndex + 1} 段`, kind: 'primary' as const, disabled: busy || dirty, run: () => setSegmentIndex(blockedIndex) };
    }
    if (needsReview && current?.status !== 'review' && !processing) {
      const reviewIndex = job.segments.findIndex(segment => segment.status === 'review');
      return { label: `先检查第 ${reviewIndex + 1} 段`, kind: 'primary' as const, disabled: busy || dirty, run: () => setSegmentIndex(reviewIndex) };
    }
    if (current?.status === 'failed' && !processing) return { label: current.generationId ? '继续查询已有视频' : '重新生成本段', kind: 'primary' as const, disabled: busy || dirty, run: () => void perform(() => actOnLongVideoJob(job.id, current.generationId ? 'resume' : 'retry', current.generationId ? {} : { index: current.index, expectedAttempt: current.attempt })) };
    if (job.status === 'failed' && !job.segments.length) return { label: '重新生成计划', kind: 'primary' as const, disabled: busy, run: () => void perform(() => actOnLongVideoJob(job.id, 'retry-plan')) };
    if (canAssemble && !processing && !storyboardBlocked) return { label: job.output ? '重新合成' : '合成长视频', kind: 'primary' as const, disabled: busy, run: () => void perform(() => actOnLongVideoJob(job.id, 'assemble')) };
    if (job.status === 'draft' && job.segments.length && !processing && !storyboardBlocked && !needsReview) return { label: job.reviewEachSegment ? `生成第 ${nextSegmentIndex + 1} 段` : '连续生成剩余片段', kind: 'primary' as const, disabled: busy, run: () => void perform(() => actOnLongVideoJob(job.id, 'resume')) };
    if (['paused', 'failed'].includes(job.status) && job.segments.length && !storyboardBlocked && !needsReview) return { label: job.segments[nextSegmentIndex]?.status === 'pending' ? (job.reviewEachSegment ? `生成第 ${nextSegmentIndex + 1} 段` : '连续生成剩余片段') : '继续查询进度', kind: 'primary' as const, disabled: busy, run: () => void perform(() => actOnLongVideoJob(job.id, 'resume')) };
    return null;
  })();

  const loadLibrary = async () => {
    setLibraryError('');
    try {
      const records = await getGenerations({ type: 'video', status: 'completed', pageSize: 50 });
      const assets = records.items.flatMap(item => (item.assets || []).filter(asset => asset.kind === 'video' && asset.status === 'ready' && asset.local_path).map(asset => ({ id: asset.id, label: `#${item.id} / 素材 ${asset.id} · ${item.prompt.slice(0, 55).replace(/\s+/g, ' ')}` })));
      setLibrary(assets);
      if (!assets.length) setLibraryError('没有已下载的视频。可以先生成这一段，或在画廊完成已有任务。');
    } catch (cause) { setLibraryError(cause instanceof Error ? cause.message : '读取视频素材失败'); }
  };
  const referenceLabel = (index: number) => { const character = current?.characterBindings?.find(binding => binding.imageNumber === index + 1); return character ? `${character.name}的人物原型` : index === 0 && (current?.index ?? 0) > 1 && longVideoTransitionMode(current!) === 'continue' ? '上一段实际末帧' : '同场景参考'; };
  const chooseSegment = (index: number) => {
    if (index === segmentIndex) return;
    if (dirty && !window.confirm('本段有未保存的修改，放弃修改并切换片段？')) return;
    setSegmentIndex(index);
  };
  const produced = Boolean(job?.segments.some(segment => segment.sourcePath || segment.generationId || segment.assetId));
  const taskScenes = [...new Set([...(job?.scenes || []).map(scene => scene.id), ...(job?.segments || []).flatMap(segment => [segment.startScene, segment.scene].filter((id): id is string => Boolean(id)))])].map(id => job?.scenes?.find(scene => scene.id === id) || { id, description: '' });
  const jobId = job?.id;
  useEffect(() => {
    if (!jobId || produced || view !== 'settings' || profiles !== null) return;
    let disposed = false;
    void listCharacterProfiles().then(result => { if (!disposed) { setProfiles(result.items); setProfileError(''); } }).catch(cause => { if (!disposed) setProfileError(cause instanceof Error ? cause.message : '人物库读取失败'); });
    return () => { disposed = true; };
  }, [jobId, produced, view, profiles]);
  const castBound = (name: string) => (job?.characters || []).find(character => character.name === name);
  const createProfileFromCast = async (member: { name: string; appearance: string }) => {
    setBusy(true); setError('');
    try {
      const created = await saveCharacterProfile({ name: member.name, description: member.appearance });
      setProfiles(previous => [created, ...(previous || [])]);
      await perform(() => bindLongVideoCharacter(job!.id, created.id));
    } catch (cause) { setError(cause instanceof Error ? cause.message : '建立人物原型失败'); }
    finally { setBusy(false); }
  };
  const kept = job ? longVideoKeptSeconds(job) : 0;
  const acceptedCount = job?.segments.filter(segment => segment.status === 'accepted').length ?? 0;

  return <div className="lv-workspace">
    <header className="lv-topbar">
      <div className="lv-topbar-left">
        <button type="button" className="lv-quiet" onClick={() => { if (!(dirty || projectDirty) || window.confirm('有未保存的修改，放弃修改并返回画廊？')) onBack(); }}>返回画廊</button>
        <h1>长视频</h1>
        <span className="lv-topbar-note">写故事 → 逐段制作 → 合成成片</span>
      </div>
      <div className="lv-topbar-right">
        <button type="button" onClick={() => setSceneLibrary({})}>场景库</button>
        <button type="button" aria-pressed={showDiagnostics} onClick={() => setShowDiagnostics(!showDiagnostics)}>上游 Chat{showDiagnostics ? ' · 隐藏' : ''}</button>
      </div>
    </header>

    <div className="lv-layout">
      <aside className="lv-task-rail" aria-label="长视频任务">
        <button type="button" className="lv-rail-new lv-block" onClick={() => select(null)}>＋ 新建长视频</button>
        <div className="lv-rail-heading"><h2>我的长视频</h2><span>{jobs.length}</span></div>
        <label className="lv-field lv-task-search"><span className="sr-only">搜索长视频</span><input type="search" value={taskQuery} onChange={event => setTaskQuery(event.target.value)} placeholder="搜索任务名称" /></label>
        {listError && <p className="lv-error" role="alert">{listError} <button type="button" onClick={() => void refreshList()}>重试读取任务</button></p>}
        {listLoading && <div className="lv-task-loading" role="status"><span>读取长视频…</span><i /><i /><i /></div>}
        {!listLoading && !jobs.length && !listError && <p className="lv-muted">新建一个故事，制作你的第一条长视频。</p>}
        {!!jobs.length && !jobs.some(item => item.title.toLowerCase().includes(taskQuery.trim().toLowerCase())) && <p className="lv-muted">没有匹配的任务，试试其他名称。</p>}
        <nav aria-label="选择长视频"><ul className="lv-task-list">{jobs.filter(item => item.title.toLowerCase().includes(taskQuery.trim().toLowerCase())).map(item => <li key={item.id}>
          <button type="button" aria-current={selectedId === item.id ? 'page' : undefined} onClick={() => select(item.id)}>
            <strong>{item.title}</strong><span><i className={`lv-dot lv-dot-${item.status}`} />{statusNames[item.status]}<span>{item.targetSeconds} 秒</span></span>
          </button>
        </li>)}</ul></nav>
      </aside>
      <main className="lv-stage" ref={stageRef}>
        {error && <div className="lv-error" role="alert">{error}</div>}
        {loading && <div className="lv-task-loading lv-page-loading" role="status"><span>正在读取长视频…</span><i /><i /><i /></div>}

        {!selectedId && <section className="lv-create">
          <p className="lv-eyebrow">第 1 步 / 写故事</p>
          <h2>把故事变成一条长视频</h2>
          <p className="lv-muted">先写故事、选人物，生成分段剧本后逐段确认。你决定何时开始生成视频。</p>
          <label className="lv-field">完整故事<textarea rows={7} value={prompt} maxLength={24000} disabled={busy} onChange={event => { setPrompt(event.target.value); resetCreateKey(); }} placeholder="谁，在什么地方，发生了什么，最后怎样结束？" /></label>
          <LongVideoDurationEstimate prompt={prompt} targetSeconds={totalSeconds} limits={limits} disabled={busy} onBusyChange={setBusy} onEstimateChange={setEstimate} onUsePlan={useEstimatePlan} />
          <div className="lv-form-row">
            <label className="lv-field">目标总时长（秒）<input type="number" min={limits.minSegmentSeconds} max={LONG_VIDEO_MAX_SECONDS} step="1" value={totalSeconds} disabled={Boolean(beatPlan) && !planDurations} onChange={event => { setSplitMode('even'); setPlanDurations(null); setSeconds(Number(event.target.value)); resetCreateKey(); }} /></label>
            <label className="lv-field">分段方式<select value={splitMode} onChange={event => { const mode = event.target.value as 'beats' | 'even'; setSplitMode(mode); if (mode === 'beats') { if (beatPlan) { setPlanDurations(beatPlan.durations); setSeconds(beatPlan.totalSeconds); } } else setPlanDurations(null); resetCreateKey(); }}><option value="beats">按剧情阶段拆</option><option value="even">按时长均分</option></select></label>
            <label className="lv-field">画幅<select value={ratio} onChange={event => { setRatio(event.target.value); resetCreateKey(); }}><option value="16:9">16:9 横屏</option><option value="9:16">9:16 竖屏</option></select></label>
          </div>
          {!!durations.length && <p className="lv-muted">{planDurations ? `${splitMode === 'beats' ? '按剧情阶段拆' : '按时长均分'}成 ${durations.length} 段：${durations.map(d => `${d}s`).join(' + ')}（共 ${totalSeconds} 秒，可逐段手工调整）` : beatPlan ? `按剧情阶段拆成 ${durations.length} 段：${durations.map(d => `${d}s`).join(' + ')}（共 ${totalSeconds} 秒，总时长随预计锁定）` : `${splitMode === 'beats' ? '尚未估算剧情时长，暂按时长均分：' : '按时长均分：'}${durations.length} 段，${durations.map(d => `${d}s`).join(' + ')}`}</p>}
          {!!durations.length && <LongVideoSegmentDurations durations={durations} limits={limits} disabled={busy} labels={splitMode === 'beats' ? beatPlan?.labels : undefined} onChange={adjustSegment} />}
          {beatPlanFailed && <p className="lv-error" role="alert">剧情时长预计无法拆成 {limits.minSegmentSeconds}–{limits.maxSegmentSeconds} 秒的整数分段，请改用按时长均分。</p>}
          {!durations.length && !beatPlanFailed && <p className="lv-error" role="alert">时长须为 {limits.minSegmentSeconds}–{LONG_VIDEO_MAX_SECONDS} 秒的整数。</p>}
          {splitMode === 'beats' && !estimate && <p className="lv-muted">先估算剧情时长，视频段数就会按剧情阶段决定；也可以直接按时长均分。</p>}
          <h3>人物参考 <span className="lv-muted">可选</span></h3>
          <p className="lv-muted">选定人物的外观和声音，后面可以为每段分别选择要用的素材。</p>
          <CharacterPicker selected={characterIds} onChange={ids => { setCharacterIds(ids); resetCreateKey(); }} onValidityChange={setCharacterError} imageLimit={7} disabled={busy} />
          <label className="lv-field">视频分辨率<select value={resolution} disabled={busy} onChange={event => { setResolution(event.target.value); resetCreateKey(); }}>{(family === 'minimax' ? ['768p'] : ['480p', '768p']).map(value => <option key={value} value={value}>{value}</option>)}</select></label>
          <details className="lv-fold lv-create-options"><summary>导演风格与成片处理</summary>
          <fieldset className="lv-director"><legend>导演与风格</legend>
            <div className="lv-form-row">
              <label className="lv-field">导演方法<select value={director} disabled={busy} onChange={e=>{setDirector(e.target.value as DirectingMethodPreset);resetCreateKey();}}><option value="none">保持原剧本</option>{DIRECTING_METHOD_CATALOG.map(group=><optgroup key={group.label} label={group.label}>{group.options.map(option=><option key={option.preset} value={option.preset}>{option.label} · {option.summary}</option>)}</optgroup>)}</select></label>
              <label className="lv-field">方法强度<select value={strength} disabled={busy||director==='none'} onChange={e=>{setStrength(e.target.value as DirectingMethodStrength);resetCreateKey();}}><option value="light">轻</option><option value="medium">中</option><option value="strong">强</option></select></label>
              <label className="lv-field">镜头质感<select value={stylePreset} disabled={busy} onChange={e=>{setStylePreset(e.target.value);resetCreateKey();}}><option value="">沿用故事</option>{VISIBLE_STYLE_PRESETS.map(preset=><option key={preset.id} value={preset.id}>{preset.label}</option>)}</select></label>
            </div>
            <label className="lv-check"><input type="checkbox" checked={shotReconstruction} disabled={busy || director==='none'} onChange={e=>{setShotReconstruction(e.target.checked);resetCreateKey();}} />允许本段镜头重构（不改剧情顺序与结局）</label>
          </fieldset>
          <fieldset className="lv-post"><legend>成片画面处理</legend>
            <label className="lv-check"><input type="checkbox" checked={interpolate} onChange={e=>{setInterpolate(e.target.checked);resetCreateKey();}} />插帧到 48fps</label>
            <label className="lv-check"><input type="checkbox" checked={cinemaGrade} onChange={e=>{setCinemaGrade(e.target.checked);resetCreateKey();}} />电影质感调色</label>
            <p className="lv-muted">只作用于本地合成，不改提示词、不重新生成、不产生上游费用。</p>
          </fieldset>
          </details>
          <label className="lv-check"><input type="checkbox" checked={reviewEach} onChange={e=>{setReviewEach(e.target.checked);resetCreateKey();}} />每段完成后停下来检查，再继续下一段</label>
          <p className="lv-muted">接下来只生成分段计划，会调用文字模型；生成视频需另行开始。</p>
          {characterError && <p className="lv-error" role="alert">{characterError}</p>}
          <button type="button" className="lv-primary lv-block" disabled={busy || !prompt.trim() || !durations.length || Boolean(characterError)} onClick={() => void create()}>{busy ? '正在提交…' : '拆分故事并保存计划'}</button>
        </section>}

        {job && <>
          <section className="lv-now" aria-label="当前进度与下一步">
            <div className="lv-now-summary">
              <div className="lv-now-head"><h2>{job.title}</h2><span className={`lv-state lv-state-${job.status}`}>{statusNames[job.status]}</span></div>
              <p className="lv-now-meta">{job.targetSeconds} 秒 · {job.segments.length || '等待拆分'} 段 · 已确认 {acceptedCount} 段</p>
            </div>
            <div className="lv-now-actions">
              {dirty && editable && !locked && <button type="button" className="lv-quiet" disabled={busy} onClick={() => setDraft(draftOf(current!))}>撤销修改</button>}
              {view === 'production' && primaryAction && <button type="button" className="lv-primary" disabled={primaryAction.disabled} onClick={primaryAction.run}>{busy ? '处理中…' : primaryAction.label}</button>}
              {job.status === 'running' && <button type="button" disabled={busy || job.pauseRequested} onClick={() => void perform(() => actOnLongVideoJob(job.id, 'pause'))}>暂停后续</button>}
              {job.status === 'completed' && job.output && <a className="lv-download" href={`${API_BASE_URL}/api/long-video/jobs/${encodeURIComponent(job.id)}/download`} download>下载长视频</a>}
            </div>
            {view === 'production' && blocker && <p className={job.error ? 'lv-error' : 'lv-blocker'} role="status">{blocker}</p>}
            {job.pauseRequested && <p className="lv-muted">已申请暂停后续：当前片段继续完成，之后不再提交下一段。</p>}
            {processing && <p className="lv-muted">任务在后台运行，可以离开页面，稍后从左侧返回查看进度。</p>}
          </section>

          <nav className="lv-view-nav" aria-label="工作区视图">
            <button type="button" aria-pressed={view === 'production'} onClick={() => changeView('production')}>{job.output ? '成片与片段' : '分段制作'}</button>
            <button type="button" aria-pressed={view === 'settings'} onClick={() => changeView('settings')}>人物与场景</button>
            <button type="button" aria-pressed={view === 'project'} onClick={() => changeView('project')}>全片设置</button>
          </nav>

          {view === 'settings' && <section className="lv-panel lv-plan" aria-label="人物与场景设定">
            <h3>人物与场景</h3>
            <p className="lv-muted">文字设定随片段自动提交。需要更稳定的外观或声音时，可以额外使用人物库的参考素材。</p>
            {!job.cast?.length && !job.scenes?.length && <p className="lv-muted">这份计划没有单独的人物与场景设定，继续使用原故事和片段中的描述。</p>}
            {profileError && <p className="lv-error" role="alert">{profileError} <button type="button" onClick={() => { setProfileError(''); setProfiles(null); setView('production'); }}>返回制作</button></p>}
            <h4>本片人物参考 · {job.characters?.length || 0} 人</h4>
            {!!job.characters?.length && <ul className="lv-bound-characters">{job.characters.map(character => <li key={character.id}>
              {character.imageUrl && <img src={mediaUrl(character.imageUrl)} alt={`${character.name}的人物参考`} />}<div><strong>{character.name}</strong><p className="lv-muted">{character.description}</p>{character.audioUrl ? <audio controls preload="none" src={mediaUrl(character.audioUrl)} aria-label={`${character.name}的声音参考`} /> : <span className="lv-muted">未绑定声音</span>}</div>
            </li>)}</ul>}
            {!produced ? <div className="lv-add-character"><label className="lv-field">从人物库添加<select value={bindCharacterId} disabled={busy || processing} onChange={event => setBindCharacterId(event.target.value)}><option value="">选择人物参考…</option>{(profiles || []).filter(profile => !profile.archived && !job.characters?.some(character => character.id === profile.id)).map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></label><button type="button" disabled={busy || processing || !bindCharacterId || dirty} onClick={() => void perform(() => bindLongVideoCharacter(job.id, bindCharacterId)).then(updated => { if (updated) setBindCharacterId(''); })}>添加到本片</button></div> : <p className="lv-muted">已开始制作，人物快照已固定。需要更换人物时，在「全片设置」重做整条长视频。</p>}
            {dirty && !produced && <p className="lv-hint">请先回到分段制作保存本段修改，再添加人物参考。</p>}
            {!!job.cast?.length && <>
              <h4>人物设定</h4>
              <ul className="lv-cast">
                {job.cast.map(member => {
                  const bound = castBound(member.name);
                  const unbound = (profiles || []).filter(profile => !profile.archived);
                  return <li key={member.name}>
                    <div className="lv-cast-head"><strong>{member.name}</strong><span className="lv-tag">{member.role === 'lead' ? '主角' : '配角'}</span>{member.firstSegment ? <span className="lv-muted">第 {member.firstSegment} 段登场</span> : null}</div>
                    <p className="lv-text">{member.appearance}</p>
                    {member.voice && <p className="lv-muted">声音：{member.voice}</p>}
                    {bound
                      ? <p className="lv-ok">已绑定人物原型「{bound.name}」{bound.imageUrl ? ' · 有参考图' : ' · 还没有参考图'}{bound.audioUrl ? ' · 有声音样本' : ''}</p>
                      : !produced && <div className="lv-cast-reference"><div className="lv-cast-actions">
                        <button type="button" disabled={busy} onClick={() => void createProfileFromCast(member)}>保存到人物库</button>
                        {!!unbound.length && <>
                          <select value={castPick[member.name] || ''} onChange={event => setCastPick(previous => ({ ...previous, [member.name]: event.target.value }))} aria-label={`为 ${member.name} 选择已有原型`}>
                            <option value="">或绑定已有原型…</option>
                            {unbound.map(profile => <option key={profile.id} value={profile.id}>{profile.name}{profile.imageUrl ? '' : '（无参考图）'}</option>)}
                          </select>
                          <button type="button" disabled={busy || produced || !castPick[member.name]} onClick={() => void perform(() => bindLongVideoCharacter(job.id, castPick[member.name]))}>绑定</button>
                        </>}
                      </div><p className="lv-muted">保存的是文字设定，不会自动生成参考图。</p></div>}
                  </li>;
                })}
              </ul>
            </>}
            {!!taskScenes.length && <>
              <h4>固定场景</h4><p className="lv-muted">同一场景在各段中沿用这份描述。{produced ? '已开始制作，场景已锁定；重做整条后可更换。' : '可以保存进场景库，或选用以前保存的场景。'}</p>
              {dirty && !produced && <p className="lv-hint">本段有未保存的修改，请返回分段计划保存后再选用场景。</p>}
              <ul className="lv-scenes">
                {taskScenes.map(scene => {
                  const used = job.segments.filter(segment => segment.scene === scene.id || segment.startScene === scene.id).length;
                  return <li key={scene.id}>
                     <div className="lv-cast-head"><code>{scene.id}</code><span className="lv-muted">{used ? `${used} 段使用` : '没有段落用到这个标识'}</span></div>
                     <p className="lv-text">{scene.description || '尚未固定场景描述。开始制作前可从场景库选用。'}</p>
                     {scene.library && <p className="lv-ok">已选用「{scene.library.name}」 · 已保存本片快照</p>}
                     {scene.library?.imageUrl && <img className="lv-scene-image" src={mediaUrl(scene.library.imageUrl)} alt={`${scene.library.name}场景参考图`} />}
                     <div className="lv-now-actions">
                       {!scene.library && <button type="button" disabled={busy} onClick={() => setSceneLibrary({ seed: { name: scene.id, description: scene.description } })}>保存到场景库</button>}
                       {!produced && <button type="button" disabled={busy || processing || !used || dirty} onClick={() => setSceneLibrary({ sceneId: scene.id })}>{scene.library ? '更换场景' : '从场景库选用'}</button>}
                     </div>
                   </li>;
                })}
              </ul>
            </>}
          </section>}

          {view === 'production' && <>
          {!produced && !!job.segments.length && <p className="lv-muted">计划已拆好。人物与场景设定会自动沿用；选一段查看剧情，需要时再修改提示词。</p>}
          {job.planWarning && <p className="lv-blocker" role="status">{job.planWarning}</p>}
          {job.output && <section className="lv-panel" aria-label="长视频成片">
            <div className="lv-panel-head"><h3>成片 · {job.output.seconds.toFixed(3)} 秒</h3></div>
            <video className="lv-video lv-video-final" controls preload="metadata" src={mediaUrl(job.output.url)} />
            <p className="lv-muted">{job.output.width}×{job.output.height} · {job.output.frames} 帧 · {job.output.fps ?? 24}fps · {job.output.hasAudio ? '保留每段原声；无音轨部分静音' : '无音轨'}</p>
          </section>}

          {!!job.segments.length && <nav className="lv-track" aria-label="分段计划"><ol className="lv-track-list">
            {job.segments.map((segment, index) => <li key={segment.index}>
              <button type="button" className={`lv-track-item ${segmentIndex === index ? 'is-active' : ''}`} onClick={() => chooseSegment(index)} aria-current={segmentIndex === index ? 'step' : undefined}>
                <span className="lv-track-top"><b>{segment.index}</b><span className={`lv-dot lv-dot-${segment.status}`} />{statusNames[segment.status]} · {segment.durationSeconds} 秒</span>
                <strong>{segment.title}</strong>
              </button>
            </li>)}
          </ol></nav>}

          {current && draft && <>
            <div className="lv-segment-toolbar"><h3>第 {current.index} 段 · {current.title}</h3>
            <nav className="lv-segment-nav" aria-label="片段工作区">
              <button type="button" aria-pressed={segmentPanel === 'edit'} onClick={() => setSegmentPanel('edit')}>剧本与参考</button>
              <button type="button" aria-pressed={segmentPanel === 'review'} onClick={() => setSegmentPanel('review')}>视频与审片{current.status === 'review' ? ' · 待确认' : ''}</button>
              {dirty && <span className="lv-warn" role="status">尚未保存</span>}
            </nav></div>
            {segmentPanel === 'review' && <div className="lv-work">
            <section className="lv-watch" aria-label={`第 ${current.index} 段画面`}>
              <div className="lv-panel-head"><h3>本段视频</h3></div>
              {current.videoUrl
                ? <video key={current.videoUrl} className="lv-video" src={mediaUrl(current.videoUrl)} controls preload="metadata" aria-label={`第 ${current.index} 段视频`} />
                : current.status === 'pending'
                  ? <div className="lv-plan-beat"><p>{current.startState}</p><span aria-hidden="true">↓</span><p>{current.endState}</p></div>
                  : <div className="lv-empty">本段还没有可播放的视频。</div>}
              {current.error && <p className="lv-error" role="alert">{current.error}</p>}
              {!!current.frames.length && <details className="lv-fold"><summary>查看采样画面与末帧</summary><div className="lv-strip" aria-label="片段抽帧证据">{current.frames.map((frame, index) => <a href={mediaUrl(frame.url)} target="_blank" rel="noreferrer" key={frame.url}><img src={mediaUrl(frame.url)} alt={`${index === current.frames.length - 1 ? '实际末帧' : '采样画面'}，约 ${frame.seconds.toFixed(2)} 秒`} loading="lazy" /><span>{index === current.frames.length - 1 ? '实际末帧' : `${frame.seconds.toFixed(2)}s`}</span></a>)}</div></details>}
              {segmentIndex > 0 && current.sourcePath && <details className="lv-fold"><summary>检查前后段衔接</summary><LongVideoSeamPreviewPlayer jobId={job.id} previous={job.segments[segmentIndex - 1]} current={current} disabled={busy || locked || dirty} /></details>}
              <details className="lv-fold"><summary>本次送出的参考素材（{current.referenceUrls.length} 图{current.referenceAudioUrls?.length ? ` · ${current.referenceAudioUrls.length} 音频` : ''}）</summary>
                {current.referenceUrls.length > 0 && <div className="lv-strip">{current.referenceUrls.map((url, index) => <a href={mediaUrl(url)} target="_blank" rel="noreferrer" key={url}><img src={mediaUrl(url)} alt={`图 ${index + 1}：${referenceLabel(index)}`} /><span>图{index + 1} · {referenceLabel(index)}</span></a>)}</div>}
                {!!current.characterBindings?.length && current.characterBindings.map(binding => <p className="lv-muted" key={binding.id}>{binding.name}：{binding.imageNumber ? `Picture ${binding.imageNumber}` : '文字描述'} · {binding.audioNumber ? `Audio ${binding.audioNumber}` : '无声音样本'}</p>)}
                {current.referenceAudioUrls?.map((url, index) => <audio key={`${index}:${url}`} controls preload="metadata" src={mediaUrl(url)} aria-label={`Audio ${index + 1} 参考样本`} />)}
              </details>
              {current.sourcePath && <section className="lv-trim" aria-label="裁剪本段视频"><h4>保留哪一段画面？</h4><div className="lv-form-row">
                <label className="lv-field">保留起点（秒）<input type="number" min="0" step="any" value={draft.start} onChange={event => setDraft({ ...draft, start: event.target.value })} disabled={!editable || busy} /></label>
                <label className="lv-field">保留终点（秒）<input type="number" min="0" step="any" value={draft.end} onChange={event => setDraft({ ...draft, end: event.target.value })} disabled={!editable || busy} /></label>
              </div><p className="lv-muted">修改后保存，会重新抽取末帧并重新检查，再确认本段。</p>
                {!validity.trimValid && <p className="lv-error" role="alert">起点须小于终点，且终点不能超过视频时长。</p>}
                {current.status !== 'review' && <label className="lv-field">实际结束状态<textarea value={draft.endState} maxLength={4000} onChange={event => setDraft({ ...draft, endState: event.target.value })} disabled={!editable || busy} rows={2} /></label>}
                {!editable && <p className="lv-muted">{locked ? '当前片段正在处理，暂停后续并等待本段完成后再修改。' : '后续已依赖本段或整片已完成，可从本段创建分支后调整。'}</p>}
              </section>}
              {current.suggestedNextPrompt && <details className="lv-fold"><summary>下段衔接建议（不会自动改写计划）</summary><p className="lv-text">{current.suggestedNextPrompt}</p></details>}
            </section>

            <section className="lv-judge" aria-label={`第 ${current.index} 段判定`}>
              <div className="lv-panel-head"><h3>{current.sourcePath ? '检查结论' : '本段操作'}</h3>{report && !report.stale && <span className={`lv-verdict lv-verdict-${report.verdict}`}>{verdictNames[report.verdict]}</span>}</div>
              {!report && current.sourcePath && <p className="lv-muted">还没有检查结论。检查会判断本段是否符合故事，并能否衔接下一段。</p>}
              {report?.stale && <p className="lv-warn">报告已过期：媒体、保留区间或镜头关系已改动，可以重新检查或人工复核放行。</p>}
              {report && !report.stale && <>
                <p className="lv-text">{report.summary}</p>
                {!!report.timeline.length && <details className="lv-fold"><summary>查看检查时间线</summary><ol className="lv-timeline">{report.timeline.map((beat, i) => <li key={i}><b>{beat.start.toFixed(2)}–{beat.end.toFixed(2)}s</b><span>{beat.location}</span><span>{beat.description}</span></li>)}</ol></details>}
                {!!report.issues.length && <ul className="lv-issues">{report.issues.map((issue, i) => <li key={i} className={issue.severity === 'blocking' ? 'is-blocking' : 'is-warning'}><b>{issue.severity === 'blocking' ? '阻断' : '提醒'}</b><span>{issue.message}</span><small>{issue.evidenceSeconds.map(t => `${t.toFixed(2)}s`).join('、')}</small></li>)}</ul>}
                {report.manualOverride && <p className="lv-muted">人工放行记录：{report.manualOverride.reason}</p>}
              </>}
              {current.status === 'review' && <label className="lv-field">片段最后停在什么状态？<textarea value={draft.endState} maxLength={4000} onChange={event => setDraft({ ...draft, endState: event.target.value })} disabled={!editable || busy} rows={2} placeholder="看完视频，描述最后的人物姿态、位置和道具，供下一段接续" /></label>}
              {checkable && <>
                <label className="lv-field">人工复核放行理由<textarea value={manualReason} maxLength={2000} onChange={event => setManualReason(event.target.value)} disabled={busy || locked} placeholder="播放完整片段后填写至少12字的放行理由，会保存放行记录" rows={3} /></label>
                <p className="lv-muted">无论检查是否通过、失败、缺失或过期，都可以人工放行。请先保存本段修改和实际结束状态。</p>
                <button type="button" disabled={busy || locked || dirty || manualReason.trim().length < 12 || (current.status === 'review' && !draft.endState.trim())} onClick={() => void releaseManually()}>人工放行本段</button>
              </>}
              {checkable && report && !report.stale && <button type="button" disabled={busy || locked || dirty} onClick={() => void perform(() => actOnLongVideoJob(job.id, 'check-storyboard', { index: current.index }))}>{busy ? '检查中…' : '重新检查本段'}</button>}
              {!!current.reviewNotes.length && <details className="lv-fold"><summary>画面检查记录（{current.reviewNotes.length}）</summary>
                <ul className="lv-notes-list">{current.reviewNotes.map((note, index) => <li key={index}>{note}</li>)}</ul>
                {current.suggestedTrimEnd != null && <p className="lv-muted">模型建议保留到约 {current.suggestedTrimEnd.toFixed(2)} 秒；请看视频定位准确切点后再保存。</p>}
              </details>}
            </section>
            </div>}

            {segmentPanel === 'edit' && <section className="lv-edit" aria-label="修改本段设置">
              <div className="lv-script-column"><h3>本段剧本</h3>
              <label className="lv-field">本段提示词<textarea value={draft.prompt} onChange={event => setDraft({ ...draft, prompt: event.target.value })} disabled={!editable || busy} rows={8} maxLength={24000} /></label>
              <p className="lv-muted">这里填本段剧本原稿。提交时会依次跑 H3 素材清单 → 分镜计划 → 模仿，最终提交稿与分镜计划另存。</p>
              {current.optimizeWarning && <p className="lv-hint">上次 H3 优化提示：{current.optimizeWarning}</p>}
              {current.submittedPrompt && current.submittedPrompt !== current.prompt && <details className="lv-fold"><summary>上次实际提交稿（H3 优化后）</summary><pre className="lv-prompt-preview">{current.submittedPrompt}</pre></details>}
              <p className="lv-muted">计划起点：{current.startState}<br />计划结尾：{current.endState}</p>
              {segmentIndex > 0 && <fieldset className="lv-transition" disabled={!editable || busy}><legend>与上一段如何衔接</legend>
                {([['continue', '连续承接', '从上一段末帧继续'], ['cut', '同场景切镜', '换机位，保持人物与道具状态'], ['scene-change', '换场景', '按剧本进入新地点']] as const).map(([value, label, hint]) => <label key={value}><input type="radio" name="segment-transition" value={value} checked={draft.transition === value} onChange={() => setDraft({ ...draft, transition: value })} /><span><strong>{label}</strong><small>{hint}</small></span></label>)}
              </fieldset>}
              {segmentIndex > 0 && <fieldset className="lv-transition" disabled={!editable || busy || draft.transition === 'scene-change'}>
                <legend>上一段画面接入</legend>
                {VIDEO_CONTINUATION_OPTIONS.map(option => (
                  <label key={option.value}>
                    <input type="radio" name="segment-continuation" value={option.value} checked={draft.continuation === option.value} onChange={() => setDraft({ ...draft, continuation: option.value })} />
                    <span><strong>{option.label}</strong><small>{option.hint}</small></span>
                  </label>
                ))}
                {draft.transition === 'scene-change' && <p className="lv-muted">换场景硬切不接上一段画面。</p>}
              </fieldset>}
              <details className="lv-fold"><summary>场景标识与衔接细节</summary>
              <div className="lv-edit-grid">
                <label className="lv-field">起始场景标识<input value={draft.startScene} onChange={event => setDraft({ ...draft, startScene: event.target.value })} disabled={!editable || busy} /></label>
                <label className="lv-field">结尾场景标识<input value={draft.scene} onChange={event => setDraft({ ...draft, scene: event.target.value })} disabled={!editable || busy} /></label>
              </div>
              <p className="lv-muted">{draft.transition === 'continue' ? '连续承接使用末帧图片参考，不包含视频运动上下文；动作惯性仍需审片确认。' : draft.transition === 'cut' ? '可以换机位和构图，人物姿态与道具仍需符合剧情。' : '使用人物原型保持身份，按本段剧本建立新场景。'} 同一地点使用相同场景标识，例如“街头”“夜店”。</p>
              </details></div>
              <div className="lv-material-column"><h3>本段人物参考</h3>
              {!job.characters?.some(character => character.imageUrl || character.audioUrl) && <div className="lv-reference-empty"><div><strong>还没有人物参考素材</strong><p className="lv-muted">可以直接按文字剧本制作，也可以先添加人物图片和声音。</p></div><button type="button" onClick={() => changeView('settings')}>设置人物参考</button></div>}
              {!!job.characters?.some(character => character.imageUrl || character.audioUrl) && <fieldset className="lv-director lv-reference-picker" disabled={!referenceEditable || busy}>
                <legend>本段人物参考</legend>
                <p className="lv-muted">默认沿用全部素材，可分别选择本段需要的人物图与声音。取消参考不会让角色自动退场，出场与动作仍以剧本为准；保存后生效。</p>
                <div className="lv-form-row">{([['characterImageIds', 'imageUrl', '人物图片'], ['characterAudioIds', 'audioUrl', '人物声音']] as const).map(([field, material, label]) => <div key={field}>
                  <strong>{label} · 已选 {job.characters!.filter(character => character[material] && (draft[field] === undefined || draft[field]!.includes(character.id))).length}/{job.characters!.filter(character => character[material]).length}</strong>
                  {job.characters!.filter(character => character[material]).map(character => <label className="lv-check" key={character.id}>
                    <input type="checkbox" aria-label={`${label}：${character.name}`} checked={draft[field] === undefined || draft[field]!.includes(character.id)} onChange={event => {
                      const selected = draft[field] ?? job.characters!.filter(item => item[material]).map(item => item.id);
                      setDraft({ ...draft, [field]: job.characters!.filter(item => item[material] && (item.id === character.id ? event.target.checked : selected.includes(item.id))).map(item => item.id) });
                    }} />{character.name}
                  </label>)}
                  {!job.characters!.some(character => character[material]) && <p className="lv-muted">没有可用的{label}素材。</p>}
                </div>)}</div>
              </fieldset>}
              {!referenceEditable && !!job.characters?.some(character => character.imageUrl || character.audioUrl) && <p className="lv-muted">{locked ? '当前任务正在处理，人物参考暂不可修改。' : '本段已经提交，参考选择已固定；从本段创建重做分支后可调整。'}</p>}
              {referenceEditable && segmentIndex > 0 && draft.transition !== 'scene-change' && job.segments[segmentIndex - 1].status === 'accepted' && job.segments[segmentIndex - 1].observedEndState && <p className="lv-text">下一次提交将承接上一段实际状态：{job.segments[segmentIndex - 1].observedEndState}</p>}
              {!validity.trimValid && <p className="lv-error" role="alert">保留区间须满足 0 ≤ 起点 &lt; 终点，且终点不超过源视频或计划时长。</p>}
              {!validity.textValid && <p className="lv-error" role="alert">请填写本段提示词和结尾场景标识，再保存。</p>}
              {!editable && <p className="lv-muted">{locked ? '当前任务正在处理：可以查看视频和证据，暂停后续并等当前片段完成后再修改。' : '后续片段或成片已依赖本段，请在下面创建重做分支后调整。'}</p>}
              </div>
            </section>}
            <section className="lv-segment-actions" aria-label="片段制作操作">
              {produced && <div className="lv-recovery-actions">
                {current.status !== 'pending' && primaryAction?.label !== '重新生成本段' && <div><button type="button" disabled={busy || locked || !!longVideoSegmentRedoReason(job, segmentIndex) || dirty} onClick={() => void perform(() => actOnLongVideoJob(job.id, 'retry', { index: current.index, expectedAttempt: current.attempt }))}>重做第 {current.index} 段</button><p className="lv-muted">{longVideoSegmentRedoReason(job, segmentIndex) || '重新生成这一段，会产生新的上游费用，旧视频保留。'}</p></div>}
                <div><button type="button" disabled={busy || locked || !!longVideoBranchReason(job, segmentIndex) || dirty} onClick={() => void branchFrom(current.index)}>从第 {current.index} 段另做一版</button><p className="lv-muted">{longVideoBranchReason(job, segmentIndex) || '保留前面已确认的视频，另建可编辑版本；开始制作后才生成后续片段。'}</p></div>
              </div>}
              {current.status === 'pending' && !locked && <div className="lv-existing-video">
                <div><h4>已经有这一段的视频？</h4><p className="lv-muted">直接选入下载好的素材，检查后继续，无需重新生成。</p></div>
                <button type="button" disabled={busy || dirty} onClick={() => void loadLibrary()}>选择已有视频</button>
                {libraryError && <p className="lv-error" role="alert">{libraryError}</p>}
                {library.length > 0 && <div className="lv-actions"><label className="lv-field">视频素材<select value={assetId} onChange={event => setAssetId(event.target.value)}><option value="">请选择</option>{library.map(asset => <option key={asset.id} value={asset.id}>{asset.label}</option>)}</select></label><button type="button" disabled={!assetId || busy || dirty} onClick={() => void perform(() => actOnLongVideoJob(job.id, 'attach', { index: current.index, assetId: Number(assetId) }))}>选入并检查</button></div>}
              </div>}
            </section>
          </>}

          </>}
          {view === 'project' && <section className="lv-panel lv-facts" aria-label="任务设置与操作">
            <h3>全片设置</h3>
              <dl className="lv-facts-grid">
                <div><dt>视频绑定</dt><dd>{job.binding.providerName} / {job.binding.modelId}</dd></div>
                <div><dt>保留时长</dt><dd>{job.segments.some(segment => segment.sourcePath) ? '当前保留区间合计' : '计划分段合计'} {kept.toFixed(3)}s</dd></div>
                {job.generationId && <div><dt>视频 item</dt><dd aria-label="本任务视频item">#{job.generationId} · 分段、重试与成片使用同一 item 下的不同素材</dd></div>}
              </dl>
              <LongVideoProjectSettings key={job.id} job={job} busy={busy} onDirtyChange={setProjectDirty} onSave={async (input, key) => {
                const updated = await perform(() => updateLongVideoSettings(job.id, input, key));
                if (updated && updated.id !== job.id) {
                  setProjectDirty(false); setSelectedId(updated.id); setView('production');
                  window.location.hash = '/long-video/' + updated.id;
                }
                return updated;
              }} />
              <CharacterSnapshots characters={job.characters || []} />
              <div className="lv-actions">
                {renamingId === job.id ? renameControls(job.id) : <button type="button" disabled={busy} onClick={() => startRename(job)}>重命名任务</button>}
                <button type="button" className="lv-danger" disabled={busy} onClick={() => void removeJob(job)}>删除任务</button>
                <button type="button" disabled={busy || processing} onClick={() => void redoWhole()}>重做整条长视频</button>
              </div>
              <p className="lv-muted">重做整条长视频沿用当前 {job.segments.length} 段分镜、人物快照、导演、成片后处理与画幅设置，另建待开始任务；原任务和视频完整保留。删除任务只移除任务记录，视频、分段素材与画廊 item 全部保留。</p>
              {job.redoOfJobId && <p className="lv-muted">本任务是 <a href={`#/long-video/${job.redoOfJobId}`}>原长视频</a> 的重做版本。</p>}
              {job.branchOfJobId && <p className="lv-muted">本任务从 <a href={`#/long-video/${job.branchOfJobId}`}>原长视频</a> 的第 {job.branchFromSegment} 段创建分支，前段视频已复用。</p>}
          </section>}
        </>}
      </main>

    </div>
    {showDiagnostics && <ChatMonitorPanel />}
    {sceneLibrary && <SceneLibrary onClose={() => setSceneLibrary(null)} seed={sceneLibrary.seed} target={sceneLibrary.sceneId} onUse={sceneLibrary.sceneId && job ? async profile => {
      setBusy(true);
      try { setJob(await bindLongVideoScene(job.id, sceneLibrary.sceneId!, profile.id)); }
      finally { setBusy(false); }
    } : undefined} />}
  </div>;
}
