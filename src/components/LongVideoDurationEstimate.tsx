import { useEffect, useState } from 'react';
import { estimateLongVideoDuration } from '../api';
import { LONG_VIDEO_MAX_SECONDS, longVideoDurationLimits, longVideoDurationsFromBeats, type LongVideoDurationEstimate as Estimate, type LongVideoDurationLimits } from '../../shared/long-video';

export interface LongVideoPlanSeconds {
  durations: number[];
  totalSeconds: number;
  /** 每段对应的剧情阶段名，用于在逐段输入框上标注来源。 */
  labels?: string[];
}
interface Props {
  prompt: string;
  /** 当前生效的目标总时长：按剧情阶段拆分时传各段之和，而不是输入框里的旧值。 */
  targetSeconds: number;
  limits?: LongVideoDurationLimits;
  jobId?: string;
  initialEstimate?: Estimate;
  savedPrompt?: string;
  disabled?: boolean;
  /** 采用「按剧情阶段」的分段：段数由估算的剧情阶段决定，界面据此同步总时长。 */
  onUsePlan?: (plan: LongVideoPlanSeconds) => void;
  onEstimateChange?: (estimate: Estimate | undefined) => void;
  onBusyChange?: (busy: boolean) => void;
}
export function LongVideoDurationEstimate({ prompt, targetSeconds, limits = longVideoDurationLimits(), jobId, initialEstimate, savedPrompt, disabled, onUsePlan, onEstimateChange, onBusyChange }: Props) {
  const [local, setLocal] = useState<{ prompt: string; estimate: Estimate } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const estimate = local?.prompt === prompt.trim() ? local.estimate : prompt.trim() === savedPrompt ? initialEstimate : undefined;
  // 只把与当前故事一致的估算交给父级；改故事后旧估算立即失效，分段计划也跟着回到均分。
  useEffect(() => { onEstimateChange?.(estimate); }, [estimate, onEstimateChange]);
  const plan = estimate ? longVideoDurationsFromBeats(estimate.beats, limits) : null;
  const run = async () => {
    const source = prompt.trim();
    setPending(true); setError(''); onBusyChange?.(true);
    try { setLocal({ prompt: source, estimate: await estimateLongVideoDuration(source, jobId) }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '剧情时长估算失败，请重试'); }
    finally { setPending(false); onBusyChange?.(false); }
  };
  return <section className="lv-duration-estimate" aria-label="剧情时长预计" aria-busy={pending}>
    <div className="lv-estimate-heading"><strong>剧情时长预计</strong><button type="button" disabled={disabled || pending || !prompt.trim()} onClick={() => void run()}>{pending ? '正在分析对白与动作…' : estimate ? '重新估算剧情时长' : '估算剧情时长'}</button></div>
    {!estimate && <p className="lv-muted">按对白、动作先后和转场估计完整演出的时间；点击后调用文字模型。</p>}
    {pending && <p className="lv-muted" role="status">正在逐段评估自然表演所需时间…</p>}
    {error && <p className="lv-error" role="alert">{error}</p>}
    {estimate && <>
      <p className="lv-estimate-range">预计 <strong>{estimate.minSeconds}–{estimate.maxSeconds} 秒</strong> · 推荐 {estimate.recommendedSeconds} 秒 · 当前目标 {targetSeconds || '—'} 秒</p>
      <p className={targetSeconds < estimate.minSeconds || targetSeconds > estimate.maxSeconds ? 'lv-warn' : 'lv-muted'}>{targetSeconds < estimate.minSeconds ? '当前目标偏短，完整保留对白与动作可能来不及；建议增加时长或精简故事。' : targetSeconds > estimate.maxSeconds ? '当前目标长于预计，可能需要更多停顿或留白。' : '当前目标在预计区间内。'}实际节奏仍以分镜和成片为准。</p>
      <p className="lv-muted">{estimate.summary}</p>
      {plan
        ? <p className="lv-estimate-plan">按剧情阶段：<strong>{plan.durations.length} 段</strong>（{plan.durations.map(seconds => `${seconds}s`).join(' + ')}，共 {plan.totalSeconds} 秒）</p>
        : <p className="lv-warn">剧情阶段无法直接变成 {limits.minSegmentSeconds}–{limits.maxSegmentSeconds} 秒的整数分段（可能超过单任务 {LONG_VIDEO_MAX_SECONDS} 秒或阶段过多），请改用按时长均分。</p>}
      {onUsePlan && plan && <button type="button" disabled={disabled || pending} onClick={() => onUsePlan(plan)}>采用剧情拆分（{plan.durations.length} 段 / {plan.totalSeconds} 秒）</button>}
      {estimate.recommendedSeconds > LONG_VIDEO_MAX_SECONDS && <p className="lv-warn">推荐时长超过单任务 {LONG_VIDEO_MAX_SECONDS} 秒上限，建议将故事拆成多个任务。</p>}
      <details><summary>查看耗时依据 · {estimate.model}</summary><ul className="lv-estimate-beats">{estimate.beats.map((beat, index) => <li key={index}><span>{beat.label}</span><b>{beat.minSeconds}–{beat.maxSeconds} 秒</b></li>)}</ul></details>
    </>}
  </section>;
}
