import { AppError } from './errors.js';
import { normalizeH3Duration, normalizeH3ShotTimestamps } from './h3-prompt-validator.js';

const SHOT_MARKER = /\[Shot\s+(\d+)\](?:\s+At\s+(\d{2}:\d{2}\.\d{3}))?/gi;

/**
 * H3 格式要求 `[Shot 1]` 不带时间戳，而它的起点恒为 0——写 `At 00:00.000` 与不写表达同一件事。
 * 校验器 `normalizeH3ShotTimestamps` 一定会把 `[Shot 1] At 00:00.000` 剥掉，所以守卫不能把这次
 * 剥离当成优化器改写时间点。其它镜头仍逐字比对 cut time。
 */
const SHOT_ONE_START = '00:00.000';

function shotStartTime(shot: RegExpExecArray): string | null {
  if (shot[2]) return shot[2];
  return shot[1] === '1' ? SHOT_ONE_START : null;
}

/** 将有独立开场的旧式编号脚本规范成 H3 编号；只移动编号，不移动动作或切点。 */
export function normalizeH3SourceShotTimeline(source: string): string {
  // 正式 H3 的章节和 retention 中可能引用镜头号，不能当成未编号开场。
  if (/^\s*(?:subject_definitions|summary|integrated_multimodal_description|detailed_description):/mi.test(source)) {
    return source;
  }
  const shots = [...source.matchAll(SHOT_MARKER)];
  const first = shots[0];
  if (!first || first[1] !== '1' || !first[2] || first[2] === '00:00.000' || !source.slice(0, first.index).trim()) {
    return source;
  }
  if (shots.some((shot, index) => Number(shot[1]) !== index + 1)) return source;
  return `[Shot 1] ${source.replace(/\[Shot\s+(\d+)\]/gi, (_, number: string) => `[Shot ${Number(number) + 1}]`)}`;
}

export function assertPromptPreservesShotTimeline(
  original: string,
  optimized: string,
  duration?: number | null,
): string {
  // 源稿先过一遍与提交稿相同的规范化：校验器会剥掉 [Shot 1] 的起始时间戳，并对缺时间戳、非
  // 递增或越界的切点做确定性重排。拿未规范化的源稿比对，就会把程序自己的规范化判成“优化器
  // 改写了时间点”（#1160）。出站稿保持原样比对，它写错/写坏的时间戳仍然要被抓出来。
  const canonicalDuration = normalizeH3Duration(duration);
  const expected = [...normalizeH3ShotTimestamps(original, canonicalDuration).matchAll(SHOT_MARKER)];
  const actual = [...optimized.matchAll(SHOT_MARKER)];
  for (const shot of expected) {
    const number = shot[1];
    const timestamp = shotStartTime(shot);
    const candidates = actual.filter((candidate) => candidate[1] === number);
    if (!candidates.length) {
      throw new AppError({
        code: 'H3_PROMPT_SHOT_LOST',
        message: `优化结果丢失镜头标记：[Shot ${number}]`,
        status: 502,
        retryable: true,
      });
    }
    if (timestamp && !candidates.some((candidate) => shotStartTime(candidate) === timestamp)) {
      const found = candidates.find((candidate) => candidate[2])?.[2] || '缺失';
      throw new AppError({
        code: 'H3_PROMPT_SHOT_TIMELINE_CHANGED',
        message: `优化结果改写了 [Shot ${number}] 的时间点（应为 ${timestamp}，实际 ${found}）`,
        status: 502,
        retryable: true,
      });
    }
  }
  return optimized;
}
