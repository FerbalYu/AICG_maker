import assert from 'node:assert/strict';
import test from 'node:test';
import {
  H3_FRAME_RATE,
  MV_MAX_SEGMENT_SECONDS,
  MV_MIN_SEGMENT_SECONDS,
  distributeSegmentDurations,
  formatSegmentId,
  planProductionTimeline,
  predictH3FrameCount,
  predictH3OutputSeconds,
  validateProductionTimeline,
  type ProductionSegment,
} from '../shared/mv-timeline.js';

/**
 * Frame counts read back with ffprobe from this project's own generated files in
 * `media/`. Every `minimax_h3_zm_u24` result ever produced (n=82) and every
 * `..._v2_15s` result since the 2026-08-26 workflow change matched this rule.
 */
test('lyric-aware planning searches the complete timeline and never cuts a phrase', () => {
  const vocalIntervals = [{ start: 0.2, end: 12.4 }, { start: 13.6, end: 24.8 }, { start: 25.2, end: 39.8 }];
  const result = planProductionTimeline(40, { vocalIntervals });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.timeline.segments.map(segment => segment.endSeconds), [13, 25, 40]);
  assert.deepEqual(validateProductionTimeline(result.timeline.segments), []);
});

test('lyric-aware planning refuses continuous vocals, subsecond-only gaps and sung tail cuts', () => {
  for (const [duration, vocalIntervals] of [
    [30, [{ start: 0, end: 30 }]],
    [30, [{ start: 0, end: 14.2 }, { start: 14.8, end: 30 }]],
    [15.5, [{ start: 0, end: 15.4 }]],
    [40, [{ start: 0.1, end: 10.8 }, { start: 11.2, end: 22.8 }, { start: 23.2, end: 39.8 }]],
  ] as const) {
    const result = planProductionTimeline(duration, { authorizeTailDiscard: true, vocalIntervals });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.failure.reason, 'no-lyric-gap');
  }
});

const MEASURED_FRAME_COUNTS: Array<[requested: number, frames: number]> = [
  [5, 124],
  [6, 158],
  [8, 192],
  [10, 243],
  [12, 294],
  [15, 362],
];

test('the quantization rule reproduces every measured AutoDL frame count', () => {
  for (const [requested, frames] of MEASURED_FRAME_COUNTS) {
    assert.equal(predictH3FrameCount(requested), frames, `requested ${requested}s`);
  }
});

test('the full 1-30s contract stays within one quantum of the request', () => {
  for (let requested = 1; requested <= 30; requested += 1) {
    const frames = predictH3FrameCount(requested);
    assert.ok(frames >= requested * H3_FRAME_RATE, `${requested}s must not come back short`);
    assert.ok(frames - requested * H3_FRAME_RATE < 17, `${requested}s overshoot stays under one quantum`);
  }
});

test('overshoot is real and non-monotonic, so raw durations are not an edit list', () => {
  // 13s overshoots by 16 frames while 15s overshoots by only 2. Concatenating
  // raw outputs would accumulate this into audible drift.
  assert.equal(predictH3FrameCount(13) - 13 * H3_FRAME_RATE, 16);
  assert.equal(predictH3FrameCount(15) - 15 * H3_FRAME_RATE, 2);
  const output = predictH3OutputSeconds(13);
  assert.ok(Math.abs(output - 13.6667) < 0.001, `13s renders as ${output}s`);
});

test('a song is covered by contiguous integer segments with one sub-second tail dropped', () => {
  const result = planProductionTimeline(226.632, { authorizeTailDiscard: true });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const { timeline } = result;
  assert.equal(timeline.productionTimelineSeconds, 226);
  assert.ok(Math.abs(timeline.discardedTailSeconds - 0.632) < 1e-6);

  assert.equal(timeline.segments.length, 16);
  assert.equal(timeline.segments[0].startSeconds, 0);
  assert.equal(timeline.segments.at(-1)?.endSeconds, 226);
  assert.deepEqual(
    timeline.segments.map((segment) => segment.durationSeconds),
    [15, 15, ...Array.from({ length: 14 }, () => 14)],
  );
  assert.equal(
    timeline.segments.reduce((total, segment) => total + segment.durationSeconds, 0),
    226,
  );
  assert.deepEqual(validateProductionTimeline(timeline.segments), []);
});

test('the tail is never dropped without explicit authorization', () => {
  const result = planProductionTimeline(226.632);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.reason, 'tail-discard-not-authorized');
  if (result.failure.reason !== 'tail-discard-not-authorized') return;
  assert.ok(Math.abs(result.failure.tailSeconds - 0.632) < 1e-6);
});

test('a source that already lands on a whole second needs no tail decision', () => {
  const result = planProductionTimeline(60);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.timeline.discardedTailSeconds, 0);
  assert.deepEqual(
    result.timeline.segments.map((segment) => segment.durationSeconds),
    [15, 15, 15, 15],
  );
});

test('sources shorter than one segment are refused instead of padded', () => {
  const result = planProductionTimeline(9.4, { authorizeTailDiscard: true });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.reason, 'source-too-short');
});

test('totals that no combination of 10-15s parts can reach are refused, not faked', () => {
  // 16..19 have no cover: two parts need at least 20s and one part caps at 15s.
  for (const total of [16, 17, 18, 19]) {
    assert.equal(distributeSegmentDurations(total), null, `${total}s`);
    const result = planProductionTimeline(total, { authorizeTailDiscard: true });
    assert.equal(result.ok, false, `${total}s`);
    if (!result.ok) assert.equal(result.failure.reason, 'unpartitionable');
  }
  assert.deepEqual(distributeSegmentDurations(20), [10, 10]);
});

test('every reachable total from 10s to 300s plans into a clean timeline', () => {
  for (let total = 10; total <= 300; total += 1) {
    const result = planProductionTimeline(total, { authorizeTailDiscard: true });
    if (total <= 19 && total >= 16) {
      assert.equal(result.ok, false, `${total}s should be unpartitionable`);
      continue;
    }
    assert.equal(result.ok, true, `${total}s should plan`);
    if (!result.ok) continue;
    const durations = result.timeline.segments.map((segment) => segment.durationSeconds);
    assert.equal(
      durations.reduce((sum, value) => sum + value, 0),
      total,
    );
    for (const value of durations) {
      assert.ok(value >= MV_MIN_SEGMENT_SECONDS && value <= MV_MAX_SEGMENT_SECONDS, `${total}s -> ${value}s part`);
    }
    assert.deepEqual(validateProductionTimeline(result.timeline.segments), [], `${total}s`);
  }
});

test('the validator reports how an edited timeline breaks, without repairing it', () => {
  const base: ProductionSegment[] = [
    { id: 'S01', index: 1, startSeconds: 0, endSeconds: 12, durationSeconds: 12, localRange: '00:00-00:12' },
    { id: 'S02', index: 2, startSeconds: 12, endSeconds: 24, durationSeconds: 12, localRange: '00:12-00:24' },
  ];
  assert.deepEqual(validateProductionTimeline(base), []);

  const gapped = [base[0], { ...base[1], startSeconds: 13, endSeconds: 25 }];
  assert.deepEqual(
    validateProductionTimeline(gapped).map((violation) => violation.code),
    ['timeline-gap-or-overlap'],
  );

  const decimal = [{ ...base[0], durationSeconds: 11.707, endSeconds: 12 }];
  assert.deepEqual(
    validateProductionTimeline(decimal).map((violation) => violation.code),
    ['non-integer-seconds', 'duration-mismatch'],
  );

  const runt = [{ ...base[0], endSeconds: 20, durationSeconds: 20 }];
  assert.deepEqual(
    validateProductionTimeline(runt).map((violation) => violation.code),
    ['duration-out-of-range'],
  );

  const late = [{ ...base[0], startSeconds: 2, endSeconds: 14 }];
  assert.deepEqual(
    validateProductionTimeline(late).map((violation) => violation.code),
    ['timeline-gap-or-overlap', 'first-segment-not-at-zero'],
  );

  assert.deepEqual(validateProductionTimeline([]), [{ code: 'empty-timeline' }]);
});

test('segment identity is stable and sorts correctly past nine', () => {
  assert.equal(formatSegmentId(1), 'S01');
  assert.equal(formatSegmentId(9), 'S09');
  assert.equal(formatSegmentId(10), 'S10');
  assert.equal(formatSegmentId(100), 'S100');
});

test('a planned timeline carries the local clock ranges downstream stages reuse', () => {
  const short = planProductionTimeline(30, { authorizeTailDiscard: true });
  assert.equal(short.ok, true);
  if (!short.ok) return;
  assert.deepEqual(
    short.timeline.segments.map((segment) => segment.localRange),
    ['00:00-00:15', '00:15-00:30'],
  );

  // Past a minute the ranges must roll over rather than print seconds as 60+.
  const long = planProductionTimeline(90, { authorizeTailDiscard: true });
  assert.equal(long.ok, true);
  if (!long.ok) return;
  assert.deepEqual(
    long.timeline.segments.map((segment) => segment.localRange),
    ['00:00-00:15', '00:15-00:30', '00:30-00:45', '00:45-01:00', '01:00-01:15', '01:15-01:30'],
  );
});

test('an odd total is spread evenly rather than left with a runt tail', () => {
  // 46s cannot be three parts (16 exceeds the cap) and must not become 15+15+15+1.
  const result = planProductionTimeline(46, { authorizeTailDiscard: true });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(
    result.timeline.segments.map((segment) => segment.durationSeconds),
    [12, 12, 11, 11],
  );
  assert.equal(result.timeline.segments.at(-1)?.endSeconds, 46);
});

