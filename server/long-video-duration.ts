import type { LongVideoDurationEstimate } from '../shared/long-video.js';
import { H3_SCREEN_TIME_POLICY } from './h3-screen-time.js';

export const LONG_VIDEO_DURATION_SYSTEM = [
  '你是影视剧情时长评估师。评估原故事以自然速度完整演出来需要的时长，不改写故事，不根据用户设定的目标时长反推结论。',
  '先识别必须依次发生的剧情阶段；并行动作和对白只在确实可同时发生时共用时间，有先后依赖的动作累加。不要按总字数估算，也不要把布景、外貌、光线的描述误当作新事件。',
  '保留所有原句对白、必要动作、因果、停顿和结局，估计紧凑但清楚到自然舒展的区间。每个阶段给出简短标签和整数秒 minSeconds、maxSeconds。建议 1–12 个阶段；不要为了凑时长编造事件。',
  H3_SCREEN_TIME_POLICY,
  '只返回 JSON：{"summary":"用中文解释主要耗时来源和可并行部分","beats":[{"label":"阶段与耗时依据","minSeconds":8,"maxSeconds":12}]}。所有阶段按顺序发生，区间由系统相加，不输出另一个互相冲突的总时长。',
].join('\n');

export function parseLongVideoDurationEstimate(value: unknown, model: string): LongVideoDurationEstimate {
  const data = value as { summary?: unknown; beats?: unknown } | null;
  if (!data || typeof data.summary !== 'string' || !data.summary.trim() || !Array.isArray(data.beats) || !data.beats.length || data.beats.length > 24) throw new Error('剧情时长估算缺少有效的耗时依据，请重试');
  const beats = data.beats.map(raw => {
    const beat = raw as { label?: unknown; minSeconds?: unknown; maxSeconds?: unknown } | null;
    if (!beat || typeof beat.label !== 'string' || !beat.label.trim() || typeof beat.minSeconds !== 'number' || typeof beat.maxSeconds !== 'number' || !Number.isFinite(beat.minSeconds) || !Number.isFinite(beat.maxSeconds) || beat.minSeconds <= 0 || beat.maxSeconds < beat.minSeconds || beat.maxSeconds > 7200) throw new Error('剧情时长估算区间无效，请重试');
    return { label: beat.label.trim().slice(0, 400), minSeconds: Math.ceil(beat.minSeconds), maxSeconds: Math.ceil(beat.maxSeconds) };
  });
  const minSeconds = beats.reduce((total, beat) => total + beat.minSeconds, 0);
  const maxSeconds = beats.reduce((total, beat) => total + beat.maxSeconds, 0);
  const recommendedSeconds = Math.max(minSeconds, Math.min(maxSeconds, Math.round((minSeconds + maxSeconds) / 10) * 5));
  return { minSeconds, maxSeconds, recommendedSeconds, summary: data.summary.trim().slice(0, 2000), beats, model, estimatedAt: new Date().toISOString() };
}
