/**
 * Production timeline for a song-length music video.
 *
 * A song is far longer than any single generated clip, so it is covered by a
 * chain of independently submitted segments. Two layers are kept deliberately
 * apart: the *creative* song structure (musical events, millisecond accuracy)
 * and the *production* segments (integer-second containers the video model can
 * accept). The production grid is transport — it must never be allowed to
 * rewrite the song's actual form.
 *
 * Invariants enforced here:
 *   - `startSeconds` / `endSeconds` / `durationSeconds` are integers;
 *   - `durationSeconds` is within [`MV_MIN_SEGMENT_SECONDS`, `MV_MAX_SEGMENT_SECONDS`];
 *   - the first segment starts at 0 and every later start equals the previous end;
 *   - the final end equals `productionTimelineSeconds`;
 *   - only the sub-second remainder of the source may be dropped, and only when
 *     the caller authorizes it — never by padding, stretching, or repeating.
 */

export const MV_MIN_SEGMENT_SECONDS = 10;
export const MV_MAX_SEGMENT_SECONDS = 15;

/** H3 generates at a fixed rate. */
export const H3_FRAME_RATE = 24;

/**
 * Canonical master audio format. The source is decoded to this once and every
 * segment is cut from that decode, so segment boundaries land on whole samples
 * and the slices concatenate back to the master exactly. Re-cutting the
 * compressed source per segment would accumulate codec and rounding error.
 */
export const MV_MASTER_SAMPLE_RATE = 48000;
export const MV_MASTER_CHANNELS = 2;
export const MV_MASTER_BITS_PER_SAMPLE = 16;

/** Exact PCM frames per channel a segment of `durationSeconds` must contain. */
export function samplesForSegment(durationSeconds: number): number {
  return durationSeconds * MV_MASTER_SAMPLE_RATE;
}

const H3_QUANTUM = 17;
const H3_QUANTUM_OFFSET = 5;

function positiveModulo(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

/**
 * H3 duration quantization, measured against this project's own AutoDL output.
 *
 * The frame count is the requested frame count rounded *up* to the next value
 * congruent to 5 modulo 17. Verified over 82/82 `minimax_h3_zm_u24` results
 * (2026-09-01..2026-09-14) and every `..._v2_15s` result since 2026-08-26.
 * Earlier `v2_15s` runs used other conventions (`8n+1`, `+1` frame); the
 * current workflow config is uniformly this one.
 *
 * Consequences a caller must not ignore:
 *   - the returned clip is always slightly *longer* than requested — from 2
 *     frames (+0.083s) at 15s up to 16 frames (+0.667s) at 13s;
 *   - the overshoot is not monotonic in the requested duration, so raw output
 *     durations cannot be used as an edit list — concatenating them would let
 *     the error accumulate and desync the master audio;
 *   - the requested integer duration stays the edit authority.
 */
export function predictH3FrameCount(durationSeconds: number): number {
  const requested = Math.max(H3_QUANTUM_OFFSET, Math.round(durationSeconds * H3_FRAME_RATE));
  return requested + positiveModulo(H3_QUANTUM_OFFSET - positiveModulo(requested, H3_QUANTUM), H3_QUANTUM);
}

/** Real container duration of an H3 clip generated for `durationSeconds`. */
export function predictH3OutputSeconds(durationSeconds: number): number {
  return predictH3FrameCount(durationSeconds) / H3_FRAME_RATE;
}

export interface ProductionSegment {
  /** Stable segment identity used by audio files, prompts, and submissions. */
  id: string;
  /** 1-based position in the chain. */
  index: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  /** Local `mm:ss-mm:ss` range, the time base every downstream stage must use. */
  localRange: string;
}

export interface ProductionTimeline {
  sourceDurationSeconds: number;
  productionTimelineSeconds: number;
  /** Sub-second remainder of the source that no segment covers. */
  discardedTailSeconds: number;
  segments: ProductionSegment[];
}

export type TimelinePlanFailure =
  | { reason: 'source-too-short'; sourceDurationSeconds: number; usableSeconds: number }
  | { reason: 'tail-discard-not-authorized'; sourceDurationSeconds: number; usableSeconds: number; tailSeconds: number }
  | { reason: 'unpartitionable' | 'no-lyric-gap'; sourceDurationSeconds: number; usableSeconds: number };

export type TimelinePlanResult =
  | { ok: true; timeline: ProductionTimeline }
  | { ok: false; failure: TimelinePlanFailure };

export interface TimelinePlanOptions {
  /**
   * The pipeline drops the sub-second remainder of the source rather than
   * padding or stretching it. That is a delivery decision, so it stays opt-in.
   */
  authorizeTailDiscard?: boolean;
  minSegmentSeconds?: number;
  maxSegmentSeconds?: number;
  /** Global lyric/ASR intervals: internal boundaries must lie strictly in their gaps. */
  vocalIntervals?: readonly { start: number; end: number }[];
}

export function manualProductionSegments(totalSeconds: number, cuts: readonly number[]): ProductionSegment[] {
  if (!Number.isInteger(totalSeconds) || totalSeconds < 1) throw new Error('母带有效时长无效');
  const boundaries = [0, ...cuts, totalSeconds];
  return boundaries.slice(1).map((endSeconds, position) => {
    const startSeconds = boundaries[position];
    const durationSeconds = endSeconds - startSeconds;
    if (!Number.isInteger(endSeconds) || endSeconds > totalSeconds || durationSeconds < 1 || durationSeconds > 15) throw new Error(`S${position + 1} 必须为 1–15 秒的整数段，切点须严格递增且位于母带范围内`);
    return { id: formatSegmentId(position + 1), index: position + 1, startSeconds, endSeconds, durationSeconds, localRange: `${formatLocalClock(startSeconds)}-${formatLocalClock(endSeconds)}` };
  });
}

/** `S01`, `S02`, … — zero padded so filenames and task lists sort correctly. */
export function formatSegmentId(index: number): string {
  return `S${String(index).padStart(2, '0')}`;
}

function formatLocalClock(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

/**
 * Split `totalSeconds` into integer parts inside `[min, max]`, keeping the parts
 * as even as possible so the chain does not end in a runt.
 *
 * Returns `null` when the total cannot be covered at all. That happens for
 * totals below `min`, and for `max + 1 … 2*min - 1` (16–19 with the defaults),
 * where no combination of valid parts adds up. Callers must surface that to the
 * user instead of inventing filler, silence, or a decimal segment.
 */
export function distributeSegmentDurations(
  totalSeconds: number,
  minSegmentSeconds: number = MV_MIN_SEGMENT_SECONDS,
  maxSegmentSeconds: number = MV_MAX_SEGMENT_SECONDS,
): number[] | null {
  if (!Number.isInteger(totalSeconds) || totalSeconds < minSegmentSeconds) return null;
  const count = Math.ceil(totalSeconds / maxSegmentSeconds);
  if (count * minSegmentSeconds > totalSeconds) return null;
  const base = Math.floor(totalSeconds / count);
  const remainder = totalSeconds - base * count;
  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0));
}

/**
 * Plan the integer production timeline that covers a source audio file.
 *
 * `usableSeconds` is the source rounded down to whole seconds: the leftover is
 * always under one second, so it can only be discarded, never absorbed.
 */
export function planProductionTimeline(
  sourceDurationSeconds: number,
  options: TimelinePlanOptions = {},
): TimelinePlanResult {
  const min = options.minSegmentSeconds ?? MV_MIN_SEGMENT_SECONDS;
  const max = options.maxSegmentSeconds ?? MV_MAX_SEGMENT_SECONDS;
  if (!Number.isFinite(sourceDurationSeconds) || sourceDurationSeconds <= 0) {
    return { ok: false, failure: { reason: 'source-too-short', sourceDurationSeconds, usableSeconds: 0 } };
  }

  const usableSeconds = Math.floor(sourceDurationSeconds);
  const tailSeconds = Number((sourceDurationSeconds - usableSeconds).toFixed(6));

  if (usableSeconds < min) {
    return { ok: false, failure: { reason: 'source-too-short', sourceDurationSeconds, usableSeconds } };
  }
  if (tailSeconds > 0 && !options.authorizeTailDiscard) {
    return {
      ok: false,
      failure: { reason: 'tail-discard-not-authorized', sourceDurationSeconds, usableSeconds, tailSeconds },
    };
  }

  let durations = distributeSegmentDurations(usableSeconds, min, max);
  if (durations && options.vocalIntervals) {
    const intervals = options.vocalIntervals;
    // Solve the whole timeline, rather than greedily leaving an impossible tail.
    const best: ({ durations: number[]; penalty: number } | undefined)[] = Array(usableSeconds + 1);
    best[0] = { durations: [], penalty: 0 };
    for (let end = min; end <= usableSeconds; end += 1) {
      if (intervals.some((line) => line.start <= end && line.end >= end && (end < usableSeconds || line.end > end))) continue;
      const clearance = end === usableSeconds ? 1 : Math.min(1, ...intervals.map((line) => Math.min(Math.abs(end - line.start), Math.abs(end - line.end))));
      for (let duration = min; duration <= max && duration <= end; duration += 1) {
        const previous = best[end - duration];
        if (!previous) continue;
        const candidate = { durations: [...previous.durations, duration], penalty: previous.penalty + (max - duration) ** 2 + 1 / (0.01 + clearance) };
        const current = best[end];
        if (!current || candidate.durations.length < current.durations.length || (candidate.durations.length === current.durations.length && candidate.penalty < current.penalty)) best[end] = candidate;
      }
    }
    durations = best[usableSeconds]?.durations ?? null;
    if (!durations) return { ok: false, failure: { reason: 'no-lyric-gap', sourceDurationSeconds, usableSeconds } };
  }
  if (!durations) {
    return { ok: false, failure: { reason: 'unpartitionable', sourceDurationSeconds, usableSeconds } };
  }

  let cursor = 0;
  const segments = durations.map((durationSeconds, position) => {
    const startSeconds = cursor;
    const endSeconds = startSeconds + durationSeconds;
    cursor = endSeconds;
    return {
      id: formatSegmentId(position + 1),
      index: position + 1,
      startSeconds,
      endSeconds,
      durationSeconds,
      localRange: `${formatLocalClock(startSeconds)}-${formatLocalClock(endSeconds)}`,
    };
  });

  return {
    ok: true,
    timeline: {
      sourceDurationSeconds,
      productionTimelineSeconds: cursor,
      discardedTailSeconds: Number((sourceDurationSeconds - cursor).toFixed(6)),
      segments,
    },
  };
}

export type TimelineViolation =
  | { code: 'empty-timeline' }
  | { code: 'non-integer-seconds'; segment: string }
  | { code: 'duration-out-of-range'; segment: string; durationSeconds: number }
  | { code: 'duration-mismatch'; segment: string; expected: number; actual: number }
  | { code: 'first-segment-not-at-zero'; startSeconds: number }
  | { code: 'timeline-gap-or-overlap'; segment: string; expectedStart: number; actualStart: number }
  | { code: 'duplicate-segment-id'; segment: string }
  | { code: 'timeline-shorter-than-source'; productionTimelineSeconds: number; usableSeconds: number };

/**
 * Check an externally supplied timeline — one written by the director or edited
 * by the user — against the same invariants the planner produces. Normalizing
 * may repair paths and recompute derived fields, but it must not invent or drop
 * creative boundaries, so violations are reported rather than silently fixed.
 */
export function validateProductionTimeline(
  segments: readonly ProductionSegment[],
  options: TimelinePlanOptions = {},
): TimelineViolation[] {
  const min = options.minSegmentSeconds ?? MV_MIN_SEGMENT_SECONDS;
  const max = options.maxSegmentSeconds ?? MV_MAX_SEGMENT_SECONDS;
  if (!segments.length) return [{ code: 'empty-timeline' }];

  const violations: TimelineViolation[] = [];
  const seen = new Set<string>();
  let cursor = 0;

  for (const segment of segments) {
    if (seen.has(segment.id)) violations.push({ code: 'duplicate-segment-id', segment: segment.id });
    seen.add(segment.id);

    const integers = [segment.startSeconds, segment.endSeconds, segment.durationSeconds];
    if (integers.some((value) => !Number.isInteger(value))) {
      violations.push({ code: 'non-integer-seconds', segment: segment.id });
    }
    if (segment.durationSeconds < min || segment.durationSeconds > max) {
      violations.push({ code: 'duration-out-of-range', segment: segment.id, durationSeconds: segment.durationSeconds });
    }
    const expectedDuration = segment.endSeconds - segment.startSeconds;
    if (expectedDuration !== segment.durationSeconds) {
      violations.push({
        code: 'duration-mismatch',
        segment: segment.id,
        expected: expectedDuration,
        actual: segment.durationSeconds,
      });
    }
    if (segment.startSeconds !== cursor) {
      violations.push({
        code: 'timeline-gap-or-overlap',
        segment: segment.id,
        expectedStart: cursor,
        actualStart: segment.startSeconds,
      });
    }
    cursor = segment.endSeconds;
  }

  if (segments[0]?.startSeconds !== 0) {
    violations.push({ code: 'first-segment-not-at-zero', startSeconds: segments[0]?.startSeconds ?? 0 });
  }

  return violations;
}
