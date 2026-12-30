import assert from 'node:assert/strict';
import test from 'node:test';
import {
  groupSpeechSegmentsIntoLines,
  mergeSpeechChunkResults,
  minimaxSpeechError,
  type MiniMaxSpeechResult,
  type MiniMaxSpeechSegment,
} from '../server/minimax-speech.js';
import { findUnheardRegions } from '../server/mv-asr.js';
import { sliceTranscriptToWindows } from '../shared/mv-cues.js';

const segments: MiniMaxSpeechSegment[] = [
  { start: 11.98, end: 12.12, text: 'Baby ' },
  { start: 12.12, end: 12.34, text: 'came ' },
  { start: 12.34, end: 12.48, text: 'out ' },
  { start: 12.48, end: 12.52, text: 'of ' },
  { start: 12.52, end: 12.68, text: 'nowhere ' },
  // A phrase break: the gap is longer than the threshold.
  { start: 14.08, end: 14.34, text: 'Now ' },
  { start: 14.34, end: 14.46, text: "you're " },
  { start: 14.46, end: 14.8, text: 'all ' },
];

test('MiniMax words become lines at the phrase breaks', () => {
  const { lines, words } = groupSpeechSegmentsIntoLines(segments);
  assert.equal(words.length, segments.length);
  assert.deepEqual(lines.map(line => line.text), ['Baby came out of nowhere', "Now you're all"]);
  assert.deepEqual(lines.map(line => [line.start, line.end]), [[11.98, 12.68], [14.08, 14.8]]);
});

test('Chinese units are joined without spaces', () => {
  const { lines } = groupSpeechSegmentsIntoLines([
    { start: 1, end: 1.2, text: '月' },
    { start: 1.2, end: 1.5, text: '光' },
    { start: 1.5, end: 1.9, text: '照' },
  ]);
  assert.deepEqual(lines.map(line => line.text), ['月光照']);
});

test('the master transcript is cut into segment-local slices', () => {
  const slices = sliceTranscriptToWindows(
    {
      lines: [
        { text: 'Baby came out of nowhere', start: 11.98, end: 12.68 },
        { text: "Now you're all", start: 14.08, end: 14.8 },
      ],
      words: [
        { text: 'Baby', start: 11.98, end: 12.12, probability: 1 },
        { text: 'Now', start: 14.08, end: 14.34, probability: 1 },
      ],
    },
    [
      { segment_id: 'S01', start_seconds: 0, end_seconds: 14 },
      { segment_id: 'S02', start_seconds: 14, end_seconds: 26 },
    ],
  );
  const first = slices.get('S01')!;
  assert.deepEqual(first.lines.map(line => [line.text, line.start, line.end]), [
    ['Baby came out of nowhere', 11.98, 12.68],
  ]);
  assert.deepEqual(first.words.map(word => [word.text, word.start]), [['Baby', 11.98]]);
  const second = slices.get('S02')!;
  assert.deepEqual(second.lines.map(line => [line.text, Number(line.start.toFixed(3)), Number(line.end.toFixed(3))]), [
    ["Now you're all", 0.08, 0.8],
  ]);
  assert.deepEqual(second.words.map(word => word.text), ['Now']);
});

test('upstream failures map to actionable errors', () => {
  assert.equal(minimaxSpeechError(401, null).code, 'MV_ASR_AUTH_FAILED');
  assert.equal(minimaxSpeechError(413, null).code, 'MV_ASR_TOO_LARGE');
  assert.equal(minimaxSpeechError(422, null).code, 'MV_ASR_CONTENT_REJECTED');
  assert.equal(minimaxSpeechError(429, null).code, 'MV_ASR_RATE_LIMITED');
  assert.equal(minimaxSpeechError(500, null).code, 'MV_ASR_UNAVAILABLE');
  assert.equal(minimaxSpeechError(400, null).code, 'MV_ASR_REQUEST_FAILED');
  assert.equal(minimaxSpeechError(402, null).code, 'MV_ASR_BALANCE_INSUFFICIENT');
});

function chunkResult(words: { text: string; start: number; end: number }[]): MiniMaxSpeechResult {
  const grouped = groupSpeechSegmentsIntoLines(words.map(word => ({ ...word, speaker: 1 })));
  return { duration: words.at(-1)?.end ?? 0, lines: grouped.lines, words: grouped.words, speakers: 1, traceId: null };
}

test('chunk results are merged back onto the master timeline', () => {
  const merged = mergeSpeechChunkResults([
    { offset: 0, result: chunkResult([{ text: 'Baby', start: 11.98, end: 12.12 }, { text: 'came', start: 12.12, end: 12.34 }]) },
    { offset: 114, result: chunkResult([{ text: 'love', start: 0.2, end: 0.4 }]) },
  ]);
  assert.deepEqual(merged.words.map(word => [word.text, Number(word.start.toFixed(2))]), [
    ['Baby', 11.98], ['came', 12.12], ['love', 114.2],
  ]);
  assert.equal(Number(merged.duration.toFixed(2)), 114.4);
});

test('a word heard in two overlapping chunks is kept once', () => {
  const merged = mergeSpeechChunkResults([
    { offset: 0, result: chunkResult([{ text: 'nowhere', start: 12.5, end: 12.68 }]) },
    { offset: 12, result: chunkResult([{ text: 'nowhere', start: 0.52, end: 0.7 }, { text: 'now', start: 2.1, end: 2.3 }]) },
  ]);
  assert.deepEqual(merged.words.map(word => [word.text, Number(word.start.toFixed(2))]), [
    ['nowhere', 12.5], ['now', 14.1],
  ]);
});

test('the stretch the engine dropped is reported as a hole', () => {
  const sheet = [
    { index: 1, text: 'Cant believe its true' },
    { index: 2, text: 'Spent my whole world waitin' },
    { index: 3, text: 'Baby what you doing to me' },
    { index: 4, text: 'Unexpected love' },
  ];
  const heard = {
    duration: 60,
    lines: chunkResult([
      { text: 'Cant believe its true', start: 54.12, end: 54.88 },
      { text: 'Unexpected love', start: 58.82, end: 59.12 },
    ]).lines,
    words: chunkResult([
      { text: 'Cant', start: 54.12, end: 54.3 },
      { text: 'believe', start: 54.3, end: 54.66 },
      { text: 'its', start: 54.66, end: 54.72 },
      { text: 'true', start: 54.72, end: 54.88 },
      { text: 'Unexpected', start: 58.82, end: 59.02 },
      { text: 'love', start: 59.02, end: 59.12 },
    ]).words,
  };
  const regions = findUnheardRegions(sheet, heard, 60);
  assert.equal(regions.length, 1);
  assert.ok(regions[0].start < 55 && regions[0].end > 58, JSON.stringify(regions));
});

test('a heard sheet leaves no hole to repair', () => {
  const sheet = [
    { index: 1, text: 'Cant believe its true' },
    { index: 2, text: 'Unexpected love' },
  ];
  const heard = chunkResult([
    { text: 'Cant believe its true', start: 54.12, end: 54.88 },
    { text: 'Unexpected love', start: 58.82, end: 59.12 },
  ]);
  assert.deepEqual(findUnheardRegions(sheet, { duration: 60, lines: heard.lines, words: heard.words }, 60), []);
});
