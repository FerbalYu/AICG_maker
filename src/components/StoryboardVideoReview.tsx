import type { StoryboardVideoAnalysis } from '../api';
import { STORYBOARD_VIDEO_TARGETS } from '../../shared/storyboard-video';

interface Props {
  analysis: StoryboardVideoAnalysis;
  corrections: string;
  disabled: boolean;
  error: string;
  notice: string;
  onCorrections: (value: string) => void;
  onConfirm: () => void;
}
export function StoryboardVideoReview({ analysis, corrections, disabled, error, notice, onCorrections, onConfirm }: Props) {
  return <>
    <div className="storyboard-result-heading"><div><h3>核对复刻理解</h3><p>确认动作与图片分工后，再生成可编辑镜头计划。</p></div><span className="storyboard-result-meta">原片 {analysis.input.start_seconds}–{analysis.input.end_seconds} 秒</span></div>
    <div className="storyboard-result-scroll storyboard-video-review">
      {(error || notice) && <div className={`storyboard-status${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}>{error || notice}</div>}
      <h4>动作与镜头</h4><p>{analysis.understanding.restatement}</p><p className="storyboard-panel-description">{analysis.understanding.narrative}</p>
      <h4>需要保留</h4><ul>{analysis.understanding.retentionTargets.map(item => <li key={item}>{item}</li>)}</ul>
      <h4>外观替换</h4>{analysis.input.bindings.length ? <ul>{analysis.input.bindings.map(binding => <li key={binding.image}>图{binding.image} → {STORYBOARD_VIDEO_TARGETS[binding.target]}，不改变动作和镜头节奏</li>)}</ul> : <p>不替换外观，尽量保留原片人物与场景。</p>}
      {analysis.understanding.keyQuestions.length > 0 && <div className="storyboard-review-questions"><h4>需要你核对</h4><ul>{analysis.understanding.keyQuestions.map(question => <li key={question}>{question}</li>)}</ul></div>}
      <label className="storyboard-prompt-field"><span>纠正或回答 <small>可选；会随确认一起提交</small></span><textarea aria-label="复刻理解纠正" value={corrections} maxLength={2000} rows={3} disabled={disabled} onChange={event => onCorrections(event.target.value)} placeholder="例如：第三招只是格挡，没有命中；A是左侧持刀者。" /></label>
      <details className="storyboard-evidence"><summary>采样依据与不确定项</summary><p>{analysis.frames.length} 张带原片时间戳的采样帧，不代表已观察到连续动作。</p><p>{analysis.understanding.audioNote}</p>{analysis.understanding.uncertainties.map(item => <p key={item}>{item}</p>)}</details>
    </div>
    <footer className="storyboard-result-actions"><p>使用当前 Chat 模型编译文本；不会生成收费图片或视频。</p><button type="button" className="storyboard-primary-button" disabled={disabled} onClick={onConfirm}>{disabled ? '正在编译…' : '理解正确，生成复刻方案'}</button></footer>
  </>;
}
