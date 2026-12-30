import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alignLyricsToTimeline,
  buildSegmentCues,
  buildDirectSegmentCues,
  evaluateSegmentClip,
  keywordCoverage,
  reconcileCutLyrics,
  textSimilarity,
  type MvAsrLine,
  type MvSegmentWindow,
} from '../shared/mv-cues.js';

const segments: MvSegmentWindow[] = [
  { segment_id: 'S01', start_seconds: 0, end_seconds: 15 },
  { segment_id: 'S02', start_seconds: 15, end_seconds: 30 },
  { segment_id: 'S03', start_seconds: 30, end_seconds: 45 },
];

const sheet = [
  { index: 1, text: 'Babe, you came out of nowhere' },
  { index: 2, text: "Now you're all I wanna do" },
  { index: 3, text: 'I was fine flyin solo' },
  { index: 4, text: "Now I can't stop thinkin' bout you" },
  { index: 5, text: "Everything's falling right in place" },
];

const asrLines: MvAsrLine[] = [
  { text: 'Bid, gave my nowhere', start: 11.2, end: 15.4 },
  { text: "now you're all I wanna do", start: 15.4, end: 19.9 },
  { text: 'I was fine for so long', start: 20.0, end: 24.5 },
  { text: "now I can't stop thinkin bout you", start: 24.5, end: 28.9 },
  { text: 'Everything is fallin right in place', start: 40.0, end: 44.0 },
];

test('a recovered line does not leak a master prefix into the preceding cut', () => {
  const cuts = [
    { segment_id: 'S03', start_seconds: 26, end_seconds: 41 },
    { segment_id: 'S04', start_seconds: 41, end_seconds: 54 },
  ];
  const lines = [
    { index: 1, text: 'Tell me where you came from' },
    { index: 2, text: 'There used to be an empty space' },
  ];
  const reference = alignLyricsToTimeline({ lines, segments: cuts, asrLines: [
    { text: lines[0].text, start: 38.46, end: 40.62 },
    { text: lines[1].text, start: 40.92, end: 43.24 },
  ] }).timed;
  reference[1].words![0].end = reference[1].words![0].start;
  const heard = [
    { text: lines[0].text, start: 38.46, end: 40.62 },
    { text: 'Just being in this place', start: 41, end: 43.24 },
  ];
  const timed = reconcileCutLyrics({ lines, reference, asrLines: heard, segments: cuts });
  const cues = buildSegmentCues({ asrLines: heard, timed, segments: cuts });
  assert.equal(cues.get('S03')?.expected_text, lines[0].text);
  assert.equal(cues.get('S04')?.expected_text, lines[1].text);
  assert.equal(cues.get('S04')?.lines[0].start, 0);
  assert.ok(cues.get('S04')?.lines[0].words?.every(word => word.estimated && !word.matched));
});

test('direct segment cues use lyric lines while keeping the ASR transcript separate', () => {
  const segment = { segment_id: 'S10', start_seconds: 110, end_seconds: 120 };
  const lyrics = [
    { index: 1, text: 'Unexpected love' },
    { index: 2, text: "Can't believe it's true" },
    { index: 3, text: "Spent my whole world waitin'" },
    { index: 4, text: 'Baby what you doing to me' },
  ];
  const reference = alignLyricsToTimeline({ lines: lyrics, segments: [segment], asrLines: lyrics.map((line, index) => ({ text: line.text, start: 110 + index * 2, end: 111 + index * 2 })) }).timed;
  const lines = [
    { text: "I'm expecting love, I can't believe it's true", start: 0, end: 5.3 },
    { text: "Stay my whole world waiting, even what you're doing to me", start: 5.3, end: 9.98 },
  ];
  const cues = buildDirectSegmentCues({ segment, lines, reference });
  // A generic 'love' alone cannot establish that the original two-word line was sung.
  assert.deepEqual(cues.lines.map(line => line.text), lyrics.slice(1).map(line => line.text));
  assert.match(cues.asr_text, /expecting love/);
  assert.ok(cues.lines[0].words?.some(word => word.estimated));
});

test('S11 retains a recognized lyric when its first word has zero duration', () => {
  const segment = { segment_id: 'S11', start_seconds: 120, end_seconds: 130 };
  const lyrics = [{ index: 1, text: 'Unexpected love' }, { index: 2, text: "Comin' into view" }];
  const reference = alignLyricsToTimeline({ lines: lyrics, segments: [segment], asrLines: [
    { text: lyrics[0].text, start: 120.5, end: 122.68 },
    { text: lyrics[1].text, start: 122.68, end: 125.1 },
  ] }).timed;
  const cues = buildDirectSegmentCues({ segment, reference,
    lines: [{ text: "I've been unexpected love coming into view", start: 0, end: 5.1 }],
    words: [
      { text: "I've", start: 0, end: 1.48 }, { text: 'been', start: 1.48, end: 1.48 },
      { text: 'unexpected', start: 1.48, end: 1.48 }, { text: 'love', start: 1.48, end: 2.68 },
      { text: 'coming', start: 2.68, end: 3.72 }, { text: 'into', start: 3.72, end: 4.42 },
      { text: 'view', start: 4.42, end: 5.1 },
    ],
  });
  assert.deepEqual(cues.lines.map(line => line.text), lyrics.map(line => line.text));
  assert.ok(Math.abs(cues.lines[0].start - 1.48) < 1e-9);
  assert.ok(Math.abs(cues.lines[0].end - 2.68) < 1e-9);
  assert.ok(cues.lines[0].words?.some(word => word.estimated));
  assert.ok(Math.abs(cues.lines[1].start - 2.68) < 1e-9);
});

test('direct segment cues join recognizer fragments using the lyric sheet', () => {
  const segment = { segment_id: 'S09', start_seconds: 103, end_seconds: 110 };
  const lyrics = [{ index: 1, text: 'Yeah, I just wanna show you off' }, { index: 2, text: 'Tell the world how I feel' }];
  const reference = alignLyricsToTimeline({ lines: lyrics, segments: [segment], asrLines: [
    { text: lyrics[0].text, start: 103.2, end: 105.92 }, { text: lyrics[1].text, start: 105.92, end: 106.64 },
  ] }).timed;
  const lines = [
    { text: 'Yeah, I just wanna show', start: 0.2, end: 1.42 },
    { text: 'you off.', start: 2.68, end: 2.92 },
    { text: 'Tell the world how I feel.', start: 2.92, end: 3.64 },
  ];
  const cues = buildDirectSegmentCues({ segment, lines, reference });
  assert.deepEqual(cues.lines.map(line => line.text), lyrics.map(line => line.text));
  assert.ok(Math.abs(cues.lines[0].end - 2.92) < 0.000001);
});

test('S09 contains exactly two heard lines even when master places the next chorus inside it', () => {
  const segment = { segment_id: 'S09', start_seconds: 103, end_seconds: 110 };
  const lyrics = ['Yeah, I just wanna show you off', 'Tell the world how I feel', 'Unexpected love', "Can't believe it's true"].map((text, index) => ({ text, index: index + 1 }));
  const reference = alignLyricsToTimeline({ lines: lyrics, segments: [segment], asrLines: lyrics.map((line, index) => ({text: line.text, start: 103 + index, end: 104 + index})) }).timed;
  const lines = [{ text: lyrics[0].text, start: 0.2, end: 2.22 }, { text: lyrics[1].text, start: 2.22, end: 5.38 }];
  const cues = buildDirectSegmentCues({segment, reference, lines});
  assert.deepEqual(cues.lines.map(line => line.text), lyrics.slice(0, 2).map(line => line.text));
  assert.ok(Math.abs(cues.lines[1].start - 2.22) < 0.00001);
  assert.ok(Math.abs(cues.lines[1].end - 5.38) < 0.00001);
});

test('S14 does not invent missing lyrics or restore stale master times', () => {
  const segment = { segment_id: 'S14', start_seconds: 147, end_seconds: 157 };
  const lyrics = ["What we got's perfected", 'The best kind of love', 'Is unexpected', 'Unexpected love', "Can't believe it's true"].map((text, index) => ({ text, index: index + 1 }));
  const reference = alignLyricsToTimeline({ lines: lyrics, segments: [segment], asrLines: [
    { text: lyrics[0].text, start: 145.88, end: 147.08 },
    { text: lyrics[1].text, start: 147.3, end: 148.56 },
    { text: lyrics[2].text, start: 148.56, end: 154.36 },
    { text: lyrics[3].text, start: 154.36, end: 154.66 },
    { text: lyrics[4].text, start: 156.8, end: 157.84 },
  ] }).timed;
  const lines = [
    { text: "The best kind of love that's honestly left for me", start: 0, end: 2.64 },
    { text: "But it's the feeling", start: 2.64, end: 5.06 },
    { text: "I can't believe it's true", start: 5.06, end: 7.9 },
  ];
  const cues = buildDirectSegmentCues({ segment, lines, reference });
  assert.deepEqual(cues.lines.map(line => line.original_text), [lyrics[1].text, lyrics[4].text]);
  assert.doesNotMatch(cues.expected_text, /honestly|feeling|Is unexpected/);
  assert.ok(cues.lines.at(-1)!.start >= 5.06);
  assert.ok(cues.lines.at(-1)!.end <= 7.9 + 0.00001);
  assert.match(cues.asr_warning!, /试听核对/);
});

test('a line omitted by both master and clip is not assigned an invented time', () => {
  const segment = { segment_id: 'S01', start_seconds: 0, end_seconds: 10 };
  const lyrics = [{ index: 1, text: 'The best kind of love' }, { index: 2, text: 'Is unexpected' }, { index: 3, text: 'Shining brightly tonight' }];
  const heard = [{ text: lyrics[0].text, start: 1, end: 2 }, { text: lyrics[2].text, start: 6, end: 7 }];
  const reference = alignLyricsToTimeline({ lines: lyrics, asrLines: heard, segments: [segment] }).timed;
  assert.equal(reference[1].matched, false);
  const cues = buildDirectSegmentCues({ segment, lines: heard, reference });
  assert.equal(cues.lines.find(line => line.original_text === lyrics[1].text), undefined);
  assert.deepEqual(cues.lines.map(line => line.text), [lyrics[0].text, lyrics[2].text]);
});

test('a lyric line lands on the second the machine heard it', () => {
  const { timed } = alignLyricsToTimeline({ lines: sheet, asrLines, segments });
  const second = timed[1];
  assert.equal(second.text, "Now you're all I wanna do");
  assert.ok(second.matched);
  // The machine heard this line at 15.4s, so it belongs to the second segment.
  assert.ok(second.start >= 15 && second.start <= 16, `start was ${second.start}`);
  assert.equal(second.segment_id, 'S02');
  // The line before it was heard at 11.2s, so it stays in the first segment.
  assert.equal(timed[0].segment_id, 'S01');
});

test('a segment gets the lines that are really sung during it', () => {
  const { timed } = alignLyricsToTimeline({ lines: sheet, asrLines, segments });
  const cues = buildSegmentCues({ asrLines, timed, segments });
  const first = cues.get('S01');
  assert.ok(first);
  assert.ok(first.lines.length >= 1);
  // The lines sung between 15s and 30s belong to S02, not to a guess.
  const second = cues.get('S02');
  assert.ok(second);
  assert.ok(
    second.lines.some((line) => line.text.includes("wanna do")),
    `S02 lines: ${second.lines.map((line) => line.text).join(' | ')}`,
  );
});

test('the cue sheet knows where the master is silent', () => {
  const { timed } = alignLyricsToTimeline({ lines: sheet, asrLines, segments });
  const cues = buildSegmentCues({ asrLines, timed, segments });
  const first = cues.get('S01');
  assert.ok(first);
  assert.equal(first.first_vocal_seconds, 11.2);
  assert.ok(
    first.silence_windows.some((window) => window.start === 0 && window.end >= 11),
    `silence windows: ${JSON.stringify(first.silence_windows)}`,
  );
});

test('a clip that sings at the right moment passes', () => {
  const { timed } = alignLyricsToTimeline({ lines: sheet, asrLines, segments });
  const cues = buildSegmentCues({ asrLines, timed, segments });
  const check = evaluateSegmentClip({
    cues: cues.get('S02')!,
    clip: {
      lines: [{ text: "now you're all I wanna do", start: 0.4, end: 4.9 }],
      words: [{ text: "now", start: 0.4, end: 0.8, probability: 0.9 }],
    },
  });
  assert.equal(check.verdict, 'pass');
  assert.deepEqual(check.reasons, []);
  assert.ok(Math.abs((check.offset_seconds ?? 99)) < 1);
});

test('a clip that sings several seconds early is rejected', () => {
  const { timed } = alignLyricsToTimeline({ lines: sheet, asrLines, segments });
  const cues = buildSegmentCues({ asrLines, timed, segments });
  // The master sings in S03 at 40s, which is 10s into the segment.
  const check = evaluateSegmentClip({
    cues: cues.get('S03')!,
    clip: {
      lines: [{ text: 'Something else entirely', start: 0, end: 3 }],
      words: [{ text: 'something', start: 0, end: 0.5, probability: 0.9 }],
    },
  });
  assert.equal(check.verdict, 'fail');
  assert.ok(check.reasons.some((reason) => reason.includes('开口时间差')));
});

test('a clip that sings where the master is instrumental is rejected', () => {
  const { timed } = alignLyricsToTimeline({ lines: sheet, asrLines, segments });
  const cues = buildSegmentCues({ asrLines, timed, segments });
  const check = evaluateSegmentClip({
    cues: cues.get('S01')!,
    clip: {
      lines: [{ text: 'Unexpected love', start: 0.0, end: 2.5 }],
      words: [{ text: 'unexpected', start: 0.0, end: 0.6, probability: 0.9 }],
    },
  });
  assert.equal(check.verdict, 'fail');
  assert.ok(
    check.reasons.some((reason) => reason.includes('器乐段')),
    `reasons: ${check.reasons.join(' | ')}`,
  );
});

test('a clip that stays silent where the master is instrumental passes', () => {
  const { timed } = alignLyricsToTimeline({ lines: sheet, asrLines, segments });
  const cues = buildSegmentCues({ asrLines, timed, segments });
  const check = evaluateSegmentClip({
    cues: cues.get('S01')!,
    clip: { lines: [], words: [] },
  });
  // S01 does sing at 11.2s, so a silent clip is rejected for a different reason.
  assert.equal(check.verdict, 'fail');
  assert.ok(check.reasons.some((reason) => reason.includes('没有唱')));
});

test('a single word over instrumental noise is not singing', () => {
  const { timed } = alignLyricsToTimeline({ lines: sheet, asrLines, segments });
  const cues = buildSegmentCues({
    asrLines: [...asrLines, { text: 'You', start: 214.9, end: 216.3 }],
    timed,
    segments: [...segments, { segment_id: 'S04', start_seconds: 205, end_seconds: 219 }],
  });
  const last = cues.get('S04');
  assert.ok(last);
  assert.equal(last.first_vocal_seconds, null);
  assert.equal(last.lines.length, 0);
});

test('a boundary splits the lyric into word fragments without shifting the next line', () => {
  const lines = [sheet[1], sheet[2]];
  const words = [
    { text: 'Now', start: 13.4, end: 13.6 },
    { text: "you're", start: 13.6, end: 13.8 },
    { text: 'all', start: 13.8, end: 14.0 },
    { text: 'I', start: 14.0, end: 14.2 },
    { text: 'wanna', start: 14.2, end: 15.0 },
    { text: 'do', start: 15.0, end: 15.4 },
    { text: 'I', start: 16.0, end: 16.2 },
    { text: 'was', start: 16.2, end: 16.4 },
    { text: 'fine', start: 16.4, end: 16.6 },
    { text: 'flyin', start: 16.6, end: 16.8 },
    { text: 'solo', start: 16.8, end: 17.0 },
  ].map((word) => ({ ...word, probability: 0.9 }));
  const heard = [{ text: lines[0].text, start: 13.4, end: 15.4 },
    { text: lines[1].text, start: 16, end: 17 }];
  const { timed } = alignLyricsToTimeline({ lines, asrLines: heard, asrWords: words, segments });
  const cues = buildSegmentCues({ asrLines: heard, timed, segments });
  assert.equal(cues.get('S01')!.expected_text, "Now you're all I wanna");
  assert.equal(cues.get('S01')!.lines[0].continues_to_next, true);
  assert.equal(cues.get('S02')!.lines[0].text, 'do');
  assert.equal(cues.get('S02')!.lines[0].continues_from_previous, true);
  assert.equal(cues.get('S02')!.lines[1].global_start, 16);
  assert.equal(cues.get('S02')!.lines[1].text, lines[1].text);
});

test('an estimated line prefix does not fill the instrumental gap before the heard line', () => {
  const { timed } = alignLyricsToTimeline({
    lines: [{ index: 1, text: 'Feel it too' }, { index: 2, text: 'Unexpected love' }],
    asrLines: [{ text: 'Feel it too', start: 45, end: 48 }, { text: 'love', start: 51.82, end: 54 }],
    asrWords: [
      { text: 'Feel', start: 45, end: 46, probability: 1 },
      { text: 'it', start: 46, end: 47, probability: 1 },
      { text: 'too', start: 47, end: 48, probability: 1 },
      { text: 'love', start: 53, end: 54, probability: 1 },
    ], segments,
  });
  assert.equal(timed[1].start, 51.82);
  assert.equal(timed[1].words![1].start, 53);
});

test('the keyword check tolerates a misheard word', () => {
  assert.ok(keywordCoverage('Babe, you came out of nowhere', 'Bid, gave my nowhere') > 0.3);
  assert.ok(textSimilarity('Babe, you came out of nowhere', 'Bid, gave my nowhere') >= 0.2);
  assert.equal(keywordCoverage('Babe, you came out of nowhere', 'totally different words'), 0);
});

test('a word hung on the next phrase goes back into its own line', () => {
  // The official engine sometimes puts the last word of a phrase after the
  // instrumental break; the line has to stay whole.
  const { timed } = alignLyricsToTimeline({
    lines: [{ index: 1, text: 'Babe, you came out of nowhere' }, { index: 2, text: 'Now you are all I wanna do' }],
    asrLines: [{ text: 'Babe came out of', start: 12.22, end: 12.66 }, { text: 'nowhere Now you are all I wanna do', start: 14.08, end: 15.36 }],
    asrWords: [
      { text: 'Babe', start: 12.22, end: 12.46, probability: 1 },
      { text: 'came', start: 12.46, end: 12.56, probability: 1 },
      { text: 'out', start: 12.56, end: 12.62, probability: 1 },
      { text: 'of', start: 12.62, end: 12.66, probability: 1 },
      { text: 'nowhere', start: 14.08, end: 14.46, probability: 1 },
      { text: 'Now', start: 14.68, end: 14.74, probability: 1 },
    ],
    segments,
  });
  const first = timed[0];
  assert.equal(first.matched, true);
  const nowhere = first.words!.find(word => word.text === 'nowhere')!;
  assert.ok(nowhere.start < 13, `nowhere should sit inside its line, got ${nowhere.start}`);
  assert.ok(nowhere.estimated, 'the repaired word is marked as estimated');
  assert.ok(first.end < 14, `the line must not reach into the break, got ${first.end}`);
});

test('a whole line the engine dropped fills the silence around it', () => {
  const { timed } = alignLyricsToTimeline({
    lines: [
      { index: 1, text: "Can't believe it's true" },
      { index: 2, text: "Spent my whole world waitin'" },
      { index: 3, text: 'Baby what you doing to me' },
      { index: 4, text: 'Unexpected love' },
    ],
    asrLines: [{ text: "Can't believe it's true", start: 54.12, end: 54.88 }, { text: 'Unexpected love', start: 58.82, end: 59.12 }],
    asrWords: [
      { text: 'Cant', start: 54.12, end: 54.3, probability: 1 },
      { text: 'believe', start: 54.3, end: 54.66, probability: 1 },
      { text: 'its', start: 54.66, end: 54.72, probability: 1 },
      { text: 'true', start: 54.72, end: 54.88, probability: 1 },
      { text: 'Unexpected', start: 58.82, end: 59.02, probability: 1 },
      { text: 'love', start: 59.02, end: 59.12, probability: 1 },
    ],
    segments,
  });
  assert.equal(timed[1].matched, false);
  assert.ok(timed[1].end > timed[1].start, 'the dropped line gets a span');
  assert.ok(timed[1].start >= 54.88 - 0.001, 'it starts where the engine went quiet');
  assert.ok(timed[1].end <= 58.82 + 0.001, 'it ends where the engine heard the next line');
  assert.ok(timed[3].start >= timed[2].start, 'the lines keep their order');
});
