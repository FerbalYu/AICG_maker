import { useState } from 'react';
import { longVideoAdjustedDuration, type LongVideoDurationLimits } from '../../shared/long-video';

interface Props {
  durations: number[];
  limits: LongVideoDurationLimits;
  disabled?: boolean;
  /** 每段对应的剧情阶段名（来自「剧情时长预计」）；没有阶段时省略。 */
  labels?: string[];
  /** 调整成功时回传新的逐段秒数与新的总时长。 */
  onChange: (next: { durations: number[]; totalSeconds: number }) => void;
}
/** 逐段时长手工调整：每段一个整数秒输入框，总时长随各段之和变化。 */
export function LongVideoSegmentDurations({ durations, limits, disabled, labels, onChange }: Props) {
  const [error, setError] = useState('');
  const total = durations.reduce((sum, value) => sum + value, 0);
  return <div className="lv-segment-durations">
    <div className="lv-segment-duration-row">
      {durations.map((seconds, index) => <label className="lv-field lv-segment-duration" key={index}>
        <span>第 {index + 1} 段</span>
        <input type="number" min={limits.minSegmentSeconds} max={limits.maxSegmentSeconds} step="1" value={seconds} disabled={disabled}
          onChange={event => {
            const next = longVideoAdjustedDuration(durations, index, Number(event.target.value), limits);
            if (!next) { setError(`第 ${index + 1} 段须为 ${limits.minSegmentSeconds}–${limits.maxSegmentSeconds} 秒的整数，且总时长不超过 300 秒`); return; }
            setError('');
            onChange(next);
          }} />
        {labels?.[index] && <em className="lv-segment-duration-label">{labels[index]}</em>}
      </label>)}
      <p className="lv-muted lv-segment-duration-total">合计 <strong>{total}</strong> 秒</p>
    </div>
    {error && <p className="lv-error" role="alert">{error}</p>}
  </div>;
}
