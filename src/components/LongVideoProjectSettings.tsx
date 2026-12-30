import { useEffect, useRef, useState } from 'react';
import { getSettings, type ApiProvider, type CapabilityBinding, type LongVideoJob } from '../api';
import { longVideoDurations, longVideoDurationLimits, longVideoDurationsFromBeats, longVideoHasProduction, resolveLongVideoPostProcess, LONG_VIDEO_MAX_SECONDS, type LongVideoSettingsUpdate } from '../../shared/long-video';
import { DIRECTING_METHOD_CATALOG, type DirectingMethodPreset, type DirectingMethodStrength } from '../../shared/directing-method-catalog';
import { VISIBLE_STYLE_PRESETS } from '../../shared/style-presets';
import { LongVideoDurationEstimate, type LongVideoPlanSeconds } from './LongVideoDurationEstimate';
import { LongVideoSegmentDurations } from './LongVideoSegmentDurations';

function settingsOf(job: LongVideoJob) {
  return {
    sourcePrompt: job.sourcePrompt, targetSeconds: job.targetSeconds, resolution: job.resolution,
    aspectRatio: job.aspectRatio, visualAnchor: job.visualAnchor, reviewEachSegment: job.reviewEachSegment,
    direction: job.direction || { preset: 'none' as const, strength: 'medium' as const, shotReconstruction: false, stylePreset: '' },
    postProcess: resolveLongVideoPostProcess(job), refreshBinding: false,
    binding: null as null | { providerId: number | null; modelId: string },
  };
}
interface Props {
  job: LongVideoJob;
  busy: boolean;
  onSave: (input: LongVideoSettingsUpdate, idempotencyKey?: string) => Promise<LongVideoJob | null>;
  onDirtyChange: (dirty: boolean) => void;
}
export function LongVideoProjectSettings({ job, busy, onSave, onDirtyChange }: Props) {
  const [draft, setDraft] = useState(() => settingsOf(job));
  const [estimating, setEstimating] = useState(false);
  const [message, setMessage] = useState('');
  const [estimate, setEstimate] = useState(job.durationEstimate);
  /** 本次保存要采用的分段：按剧情阶段或明确改为按时长均分。 */
  const [plan, setPlan] = useState<(LongVideoPlanSeconds & { mode: 'beats' | 'even' }) | null>(null);  const versionKey = useRef<string | null>(null);
  /** 全局视频绑定与可选供应源：让任务页既能同步全局，也能直接换绑，不必跳去设置页。 */
  const [globalVideo, setGlobalVideo] = useState<CapabilityBinding | null>(null);
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  useEffect(() => {
    let cancelled = false;
    void getSettings()
      .then(result => { if (!cancelled) { setGlobalVideo(result.bindings.video); setProviders(result.providers); } })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  const source = JSON.stringify(settingsOf(job));
  useEffect(() => { setDraft(JSON.parse(source) as ReturnType<typeof settingsOf>); setPlan(null); }, [source]);
  const dirty = JSON.stringify(draft) !== source || plan !== null;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  const locked = longVideoHasProduction(job);
  const processing = ['planning', 'running', 'assembling'].includes(job.status);
  const disabled = busy || processing || estimating;
  const limits = longVideoDurationLimits(job.binding);
  const replan = draft.sourcePrompt.trim() !== job.sourcePrompt || draft.targetSeconds !== job.targetSeconds || plan !== null;
  const baseline = settingsOf(job);
  const productionChanged = plan !== null || draft.refreshBinding || draft.binding !== null || (['sourcePrompt', 'targetSeconds', 'resolution', 'aspectRatio', 'visualAnchor', 'direction'] as const).some(key => JSON.stringify(draft[key]) !== JSON.stringify(baseline[key]));
  const newVersion = locked && productionChanged;
  let durations: number[] = [];
  try { durations = longVideoDurations(draft.targetSeconds, undefined, limits); } catch { /* Show the validation next to the duration. */ }
  const plannedDurations = plan?.durations ?? durations;
  // 估算与当前故事不一致时组件会报告 undefined；旧的剧情分段随之作废，避免把过期阶段带进新故事。
  useEffect(() => { if (!estimate) setPlan(null); }, [estimate]);
  const change = <K extends keyof typeof draft>(key: K, value: typeof draft[K]) => { setMessage(''); versionKey.current = null; setDraft(previous => ({ ...previous, [key]: value })); };
  const direction = (value: Partial<typeof draft.direction>) => change('direction', { ...draft.direction, ...value });
  /** 绑定三选一：保持任务绑定 / 同步当前全局 / 指定供应源与模型。 */
  const bindingMode = draft.refreshBinding ? 'global' : draft.binding ? 'custom' : 'keep';
  const switchBindingMode = (mode: 'keep' | 'global' | 'custom') => {
    setMessage(''); versionKey.current = null;
    setDraft(previous => ({
      ...previous,
      refreshBinding: mode === 'global',
      binding: mode === 'custom'
        ? previous.binding ?? { providerId: job.binding.providerId ?? providers[0]?.id ?? null, modelId: job.binding.modelId }
        : null,
    }));
  };
  const setBindingField = (value: Partial<{ providerId: number | null; modelId: string }>) => {
    setMessage(''); versionKey.current = null;
    setDraft(previous => ({
      ...previous,
      binding: { providerId: previous.binding?.providerId ?? null, modelId: previous.binding?.modelId ?? '', ...value },
    }));
  };
  const bindingModels = [...new Set([job.binding.modelId, globalVideo?.modelId || '', ...providers.map(provider => provider.recommendedVideoModel || '')].filter(Boolean))];
  const applyPlan = (next: LongVideoPlanSeconds) => {
    setMessage('已按剧情阶段设置分段；保存后重新拆分计划。');
    versionKey.current = null;
    setPlan({ ...next, mode: 'beats' });
    setDraft(previous => ({ ...previous, targetSeconds: next.totalSeconds }));
  };
  /** 手工调整某一段：总时长随各段之和变化，与逐段秒数一起提交。 */
  const adjustSegment = (next: { durations: number[]; totalSeconds: number }) => {
    versionKey.current = null;
    const current = job.segments.map(segment => segment.durationSeconds);
    if (next.totalSeconds === job.targetSeconds && JSON.stringify(next.durations) === JSON.stringify(current)) { setPlan(null); setMessage(''); return; }
    setPlan(previous => ({ ...(previous ?? { mode: 'even' as const }), durations: next.durations, totalSeconds: next.totalSeconds }));
    setDraft(previous => ({ ...previous, targetSeconds: next.totalSeconds }));
    setMessage('已手工调整逐段时长；保存后重新拆分计划。');
  };
  const switchSplitMode = (mode: 'beats' | 'even') => {
    if (disabled) return;
    if (mode === 'even') {
      let even: number[] = [];
      try { even = longVideoDurations(draft.targetSeconds, undefined, limits); } catch { /* 由时长校验提示。 */ }
      if (!even.length) { setMessage(`时长须为 ${limits.minSegmentSeconds}–${LONG_VIDEO_MAX_SECONDS} 秒的整数。`); return; }
      // 与当前任务完全一致时不发起一次多余的重新拆分。
      const current = job.segments.map(segment => segment.durationSeconds);
      if (draft.targetSeconds === job.targetSeconds && JSON.stringify(even) === JSON.stringify(current)) { setPlan(null); setMessage(''); versionKey.current = null; return; }
      setPlan({ mode: 'even', durations: even, totalSeconds: draft.targetSeconds });
      setMessage('已改为按时长均分；保存后重新拆分计划。');
      versionKey.current = null;
      return;
    }
    if (!estimate) { setMessage('请先在上方估算剧情时长，再按剧情阶段拆分。'); return; }
    const next = longVideoDurationsFromBeats(estimate.beats, limits);
    if (!next) { setMessage('剧情时长预计无法拆成合法分段，请改用按时长均分。'); return; }
    applyPlan(next);
  };
  const save = async () => {
    const baseline = settingsOf(job);
    const changes = Object.fromEntries(Object.entries(draft).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(baseline[key as keyof typeof baseline]))) as LongVideoSettingsUpdate;
    if (newVersion && !versionKey.current) versionKey.current = crypto.randomUUID();
    const updated = await onSave({ ...changes, ...(plan ? { segmentDurations: plan.durations } : {}), ...(replan ? { replan: true } : {}), ...(newVersion ? { newVersion: true } : {}) }, newVersion ? versionKey.current! : undefined);
    if (updated) { setDraft(settingsOf(updated)); setPlan(null); setMessage(replan ? '设置已保存，正在重新拆分计划；完成后可回到分段制作。' : '全片设置已保存。'); }
  };
  return <div className="lv-project-editor">
    {processing && <p className="lv-warn">任务正在处理中，请等当前操作完成或先暂停后续，再修改全片设置。</p>}
    {locked && <p className="lv-warn">本任务已有视频或历史尝试。修改故事、总时长、规格或导演设置将保存为新版本，保留原任务和素材；只改检查方式和成片后处理可直接保存。</p>}
    <LongVideoDurationEstimate prompt={draft.sourcePrompt} targetSeconds={plan?.totalSeconds ?? draft.targetSeconds} limits={limits} jobId={job.id} initialEstimate={job.durationEstimate} savedPrompt={job.sourcePrompt} disabled={disabled} onBusyChange={setEstimating} onEstimateChange={setEstimate} onUsePlan={applyPlan} />
    <fieldset className="lv-project-fields" disabled={disabled}>
      <legend>故事与生成设置</legend>
      <div className="lv-form-row">
        <label className="lv-field">目标总时长（秒）<input type="number" min={limits.minSegmentSeconds} max={LONG_VIDEO_MAX_SECONDS} step="1" value={plan ? plan.totalSeconds : draft.targetSeconds || ''} disabled={plan?.mode === 'beats'} onChange={e => { setPlan(null); change('targetSeconds', Number(e.target.value)); }} /></label>
        <label className="lv-field">分段方式<select value={plan ? plan.mode : 'even'} onChange={e => switchSplitMode(e.target.value as 'beats' | 'even')}><option value="beats">按剧情阶段拆</option><option value="even">按时长均分</option></select></label>
        <label className="lv-field">画幅<select value={draft.aspectRatio} onChange={e => change('aspectRatio', e.target.value)}><option value="16:9">16:9 横屏</option><option value="9:16">9:16 竖屏</option></select></label>
        <label className="lv-field">视频分辨率<select value={draft.resolution} onChange={e => change('resolution', e.target.value)}>{(job.binding.family === 'minimax' && !draft.refreshBinding ? ['768p'] : ['480p', '768p']).map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      </div>
      {!plannedDurations.length ? <p className="lv-error" role="alert">时长须为 {limits.minSegmentSeconds}–{LONG_VIDEO_MAX_SECONDS} 秒的整数。</p> : <p className="lv-muted">{plan ? `${plan.mode === 'beats' ? '按剧情阶段' : '按时长均分'}：${plan.durations.length} 段，${plan.durations.map(s => s + 's').join(' + ')}（共 ${plan.totalSeconds} 秒）。` : `${replan ? '重新拆分后' : '目标时长'}：${durations.length} 段，${durations.map(s => s + 's').join(' + ')}。`}当前计划 {job.segments.length} 段。</p>}
      {!!plannedDurations.length && <LongVideoSegmentDurations durations={plannedDurations} limits={limits} disabled={disabled} labels={plan?.mode === 'beats' ? plan.labels : undefined} onChange={adjustSegment} />}
      <p className="lv-muted">任务绑定：{job.binding.providerName} / {job.binding.modelId}{globalVideo && globalVideo.providerName === job.binding.providerName && globalVideo.modelId === job.binding.modelId ? '（与全局一致）' : ''}</p>
      <div className="lv-form-row">
        <label className="lv-field">视频绑定<select value={bindingMode} onChange={e => switchBindingMode(e.target.value as 'keep' | 'global' | 'custom')}>
          <option value="keep">保持任务绑定</option>
          <option value="global" disabled={!globalVideo}>{globalVideo ? `同步全局：${globalVideo.providerName} / ${globalVideo.modelId}` : '同步全局（未配置视频绑定）'}</option>
          <option value="custom" disabled={!providers.length}>指定供应源与模型…</option>
        </select></label>
        {bindingMode === 'custom' && <>
          <label className="lv-field">供应源<select value={draft.binding?.providerId ?? ''} onChange={e => setBindingField({ providerId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">选择供应源</option>
            {providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
          </select></label>
          <label className="lv-field">视频模型<input list={`lv-binding-models-${job.id}`} value={draft.binding?.modelId ?? ''} placeholder="例如 minimax_h3_zm_u24" onChange={e => setBindingField({ modelId: e.target.value })} /></label>
          <datalist id={`lv-binding-models-${job.id}`}>{bindingModels.map(model => <option key={model} value={model} />)}</datalist>
        </>}
      </div>
      {bindingMode === 'global' && <p className="lv-muted">保存后改用全局视频绑定；已有视频的分段保留，需要时按提示另存新版本。</p>}
      {bindingMode === 'custom' && <p className="lv-muted">只改本任务的供应源与模型，不动设置页的全局视频绑定；模型须属于 AutoDL.Art 或 MiniMax H3。</p>}
      <div className="lv-form-row">
        <label className="lv-field">导演方法<select value={draft.direction.preset} onChange={e => direction({ preset: e.target.value as DirectingMethodPreset, shotReconstruction: e.target.value === 'none' ? false : draft.direction.shotReconstruction })}><option value="none">保持原剧本</option>{DIRECTING_METHOD_CATALOG.map(group => <optgroup key={group.label} label={group.label}>{group.options.map(option => <option key={option.preset} value={option.preset}>{option.label}</option>)}</optgroup>)}</select></label>
        <label className="lv-field">方法强度<select value={draft.direction.strength} disabled={draft.direction.preset === 'none'} onChange={e => direction({ strength: e.target.value as DirectingMethodStrength })}><option value="light">轻</option><option value="medium">中</option><option value="strong">强</option></select></label>
        <label className="lv-field">镜头质感<select value={draft.direction.stylePreset} onChange={e => direction({ stylePreset: e.target.value })}><option value="">沿用故事</option>{VISIBLE_STYLE_PRESETS.map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}</select></label>
      </div>
      <label className="lv-check"><input type="checkbox" checked={draft.direction.shotReconstruction} disabled={draft.direction.preset === 'none'} onChange={e => direction({ shotReconstruction: e.target.checked })} />允许镜头重构（不改剧情顺序与结局）</label>
      <details className="lv-fold"><summary>编辑完整故事与全片画面约束</summary>
        <label className="lv-field">完整故事<textarea rows={8} maxLength={30000} value={draft.sourcePrompt} onChange={e => change('sourcePrompt', e.target.value)} /></label>
        <label className="lv-field">全片画面约束<textarea rows={3} maxLength={8000} value={draft.visualAnchor} onChange={e => change('visualAnchor', e.target.value)} /></label>
        {replan && <p className="lv-muted">重新拆分时会按新故事和导演设置重新推导画面约束。</p>}
      </details>
    </fieldset>
    <fieldset className="lv-post" disabled={disabled}><legend>检查与成片后处理</legend>
      <label className="lv-check"><input type="checkbox" checked={draft.reviewEachSegment} onChange={e => change('reviewEachSegment', e.target.checked)} />每段完成后停下来检查，再继续下一段</label>
      <label className="lv-check"><input type="checkbox" checked={draft.postProcess.outputFps === 48} onChange={e => change('postProcess', { ...draft.postProcess, outputFps: e.target.checked ? 48 : 24 })} />插帧到 48fps</label>
      <label className="lv-check"><input type="checkbox" checked={draft.postProcess.cinemaGrade} onChange={e => change('postProcess', { ...draft.postProcess, cinemaGrade: e.target.checked })} />电影质感调色</label>
      <p className="lv-muted">后处理在下次本地合成时生效；已有成片保留，需要重新合成才能应用。</p>
    </fieldset>
    {replan && <p className="lv-warn">{newVersion ? '新版本将按修改后的故事与时长重新拆分，原任务和素材完整保留。' : '保存将替换尚未提交的分段计划和分段文字修改。'}重新推导人物草稿与场景，已绑定人物参考保留。只调用文字模型，生成视频需另行开始。</p>}
    {newVersion && !replan && <p className="lv-warn">将沿用分镜文字创建待开始的新版本；原任务和素材保留，生成视频需另行开始。</p>}
    <div className="lv-actions">
      <button type="button" className="lv-primary" disabled={disabled || !dirty || !draft.sourcePrompt.trim() || !plannedDurations.length} onClick={() => void save()}>{busy ? '正在保存…' : newVersion ? (replan ? '保存为新版本并重新拆分' : '保存为新版本') : replan ? '保存并重新拆分计划' : '保存全片设置'}</button>
      <button type="button" disabled={disabled || !dirty} onClick={() => { setDraft(settingsOf(job)); setPlan(null); setMessage(''); }}>放弃设置修改</button>
      {dirty && <span className="lv-muted">有未保存的设置</span>}
      {message && <p className="lv-muted" role="status">{message}</p>}
    </div>
  </div>;
}
