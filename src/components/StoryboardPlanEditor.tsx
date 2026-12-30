import { ChevronDown } from 'lucide-react';
import type { StoryboardAnalysisResponse, StoryboardShot } from '../api';
import { STORYBOARD_REFERENCE_ROLES, formatStoryboardTimecode, type StoryboardReferenceRole } from '../../shared/storyboard-plan';

interface Props {
  plan: StoryboardAnalysisResponse;
  referenceCount: number;
  disabled: boolean;
  onChange: (plan: StoryboardAnalysisResponse) => void;
  onSeekSource?: (start: number, end: number) => void;
}

/** Editing the plan is deterministic; only free-form prose needs model reconciliation. */
export function StoryboardPlanEditor({ plan, referenceCount, disabled, onChange, onSeekSource }: Props) {
  const changeShot = (position: number, patch: Partial<StoryboardShot>) => {
    onChange({ ...plan, shots: plan.shots.map((shot, index) => index === position ? { ...shot, ...patch } : shot) });
  };
  const total = plan.shots.reduce((sum, shot) => sum + Math.round(shot.duration_sec * 10), 0) / 10;
  let elapsed = 0;
  return <section className="storyboard-plan-editor" aria-label="镜头计划与参考分工">
    <div className="storyboard-plan-intro"><p>展开镜头编辑，修改会同步到提示词。</p><span>{plan.shots.length} 镜 · {total} / {plan.duration_seconds} 秒</span></div>
    <details className="storyboard-overview-editor">
      <summary>视觉总述与全片声音<ChevronDown size={16} aria-hidden="true" /></summary>
      <label className="storyboard-prompt-field"><span className="visually-hidden">视觉总述与全片声音</span>
        <textarea value={plan.brief} rows={4} disabled={disabled} onChange={event => onChange({ ...plan, brief: event.target.value })} />
      </label>
    </details>
    <div className="storyboard-shot-list">
      {plan.shots.map((shot, position) => {
        const start = elapsed;
        elapsed += Math.round(shot.duration_sec * 10);
        return <details key={shot.index} className="storyboard-shot" name="storyboard-shot">
          <summary className="storyboard-shot-summary">
            <span className="storyboard-shot-number">{String(shot.index).padStart(2, '0')}</span>
            <span className="storyboard-shot-description">
              <span className="storyboard-shot-meta">{formatStoryboardTimecode(start / 10)}–{formatStoryboardTimecode(elapsed / 10)} <span>· {shot.shot_size} · {shot.camera}</span></span>
              <strong>{shot.action || '请填写镜头动作'}</strong>
              {shot.source && <span className="storyboard-shot-references">原片 {shot.source.start_seconds}–{shot.source.end_seconds} 秒{shot.source.boundary === 'uncertain' ? ' · 切镜边界待核对' : ''}</span>}
              <span className="storyboard-shot-references">{shot.references?.length ? shot.references.map(ref => `图${ref.image} · ${STORYBOARD_REFERENCE_ROLES[ref.role]}`).join(' / ') : '未绑定参考图'}</span>
            </span>
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <fieldset disabled={disabled} className="storyboard-shot-editor" aria-label={`镜头${shot.index}编辑`}>
            {shot.source && onSeekSource && <button type="button" className="storyboard-text-button" onClick={() => onSeekSource(shot.source!.start_seconds, shot.source!.end_seconds)}>播放原片这一镜（{shot.source.start_seconds}–{shot.source.end_seconds}秒）</button>}
            <div className="storyboard-output-fields storyboard-camera-fields">
              <label><span>时长（秒）</span><input aria-label={`镜头${shot.index}时长（秒）`} type="number" min={0.1} max={30} step={0.1} value={shot.duration_sec} onChange={event => changeShot(position, { duration_sec: Math.round(Number(event.target.value) * 10) / 10 })} /></label>
              <label><span>景别</span><input aria-label={`镜头${shot.index}景别`} value={shot.shot_size} maxLength={80} onChange={event => changeShot(position, { shot_size: event.target.value })} /></label>
              <label><span>角度</span><input aria-label={`镜头${shot.index}角度`} value={shot.angle} maxLength={100} onChange={event => changeShot(position, { angle: event.target.value })} /></label>
              <label><span>运镜</span><input aria-label={`镜头${shot.index}运镜`} value={shot.camera} maxLength={180} onChange={event => changeShot(position, { camera: event.target.value })} /></label>
            </div>
            <label className="storyboard-prompt-field"><span>镜头动作</span><textarea aria-label={`镜头${shot.index}动作`} rows={3} maxLength={400} value={shot.action} onChange={event => changeShot(position, { action: event.target.value })} /></label>
            <details className="storyboard-shot-continuity">
              <summary>起止状态、声音与衔接<ChevronDown size={16} aria-hidden="true" /></summary>
              <div className="storyboard-state-fields">{([
                ['start_state', '起始状态'], ['end_state', '结束状态'], ['continuity', '连续性'], ['sound', '声音'], ['transition', '衔接'],
              ] as const).map(([field, label]) => <label className="storyboard-prompt-field" key={field}>
                <span>{label}</span><textarea aria-label={`镜头${shot.index}${label}`} rows={2} maxLength={400} value={shot[field]} onChange={event => changeShot(position, { [field]: event.target.value })} />
              </label>)}</div>
            </details>
            <div className="storyboard-reference-heading"><strong>参考分工</strong><small>只借用指定内容，仅对本镜生效</small></div>
            {(shot.references || []).map((reference, referenceIndex) => {
              const changeReference = (patch: Partial<typeof reference>) => changeShot(position, { references: shot.references!.map((item, index) => index === referenceIndex ? { ...item, ...patch } : item) });
              return <div className="storyboard-reference-editor" key={referenceIndex}>
                <div className="storyboard-reference-controls">
                  <label><span>参考图</span><select aria-label={`镜头${shot.index}参考${referenceIndex + 1}图号`} value={reference.image} onChange={event => changeReference({ image: Number(event.target.value) })}>
                    {Array.from({ length: referenceCount }, (_, index) => <option key={index + 1} value={index + 1}>图{index + 1}</option>)}
                  </select></label>
                  <label><span>用途</span><select aria-label={`镜头${shot.index}参考${referenceIndex + 1}用途`} value={reference.role} onChange={event => changeReference({ role: event.target.value as StoryboardReferenceRole })}>
                    {Object.entries(STORYBOARD_REFERENCE_ROLES).map(([role, label]) => <option key={role} value={role}>{label}</option>)}
                  </select></label>
                  <button type="button" className="storyboard-text-button" aria-label={`移除镜头${shot.index}参考${referenceIndex + 1}`} onClick={() => changeShot(position, { references: shot.references!.filter((_, index) => index !== referenceIndex) })}>移除</button>
                </div>
                <label className="storyboard-prompt-field"><span>借用内容</span><textarea aria-label={`镜头${shot.index}参考${referenceIndex + 1}借用内容`} aria-invalid={!reference.use.trim()} rows={2} maxLength={300} value={reference.use} placeholder="例如：借用侧向构图和人物运动方向" onChange={event => changeReference({ use: event.target.value })} />{!reference.use.trim() && <small className="storyboard-field-error">填写具体借用内容，或移除此参考。</small>}</label>
                <label className="storyboard-prompt-field"><span>不继承内容 <small>可选</small></span><input aria-label={`镜头${shot.index}参考${referenceIndex + 1}不继承内容`} maxLength={300} value={reference.avoid} placeholder="例如：不继承人物身份和背景" onChange={event => changeReference({ avoid: event.target.value })} /></label>
              </div>;
            })}
            <button type="button" className="storyboard-text-button" disabled={(shot.references?.length || 0) >= 12 || referenceCount === 0} onClick={() => changeShot(position, { references: [...(shot.references || []), { image: 1, role: 'composition', use: '', avoid: '' }] })}>+ 添加参考</button>
          </fieldset>
        </details>;
      })}
    </div>
    <p className="storyboard-plan-note">静态图仅提供可见线索，不能证明动作速度、接触顺序或声音。</p>
  </section>;
}
