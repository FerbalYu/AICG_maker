import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseSegmentAsr, type MvAsrResult } from '../server/mv-asr.js';
import { alignLyricsToTimeline } from '../shared/mv-cues.js';

const result = (lines: MvAsrResult['lines']): MvAsrResult => ({ duration: 7, lines, words: [] });

test('uses S14 lyric sequence and master timing, not familiar words elsewhere in the song', () => {
  const segment = { segment_id: 'S14', start_seconds: 147, end_seconds: 157 };
  const sheet = ['The best kind of love', 'Is unexpected', 'Unexpected love', "Can't believe it's true"].map((text, index) => ({ text, index: index + 1 }));
  const reference = alignLyricsToTimeline({ lines: sheet, segments: [segment], asrLines: [
    { text: sheet[0].text, start: 147.3, end: 148.56 },
    { text: sheet[1].text, start: 148.56, end: 148.88 },
    { text: sheet[2].text, start: 154.36, end: 154.66 },
    { text: sheet[3].text, start: 156.8, end: 157.84 },
  ] }).timed;
  const local = { ...result([
    { text: "The best kind of love that's honestly left for me", start: 0, end: 2.64 },
    { text: "But it's the feeling", start: 2.64, end: 5.06 },
    { text: "I can't believe it's true", start: 5.06, end: 7.9 },
    { text: "It's been my whole way", start: 7.9, end: 9.9 },
  ]), duration: 10 };
  const good = { ...result([
    { text: sheet[0].text, start: 0.3, end: 1.56 },
    { text: sheet[1].text, start: 1.56, end: 1.88 },
    { text: sheet[2].text, start: 7.36, end: 7.66 },
    { text: "Can't", start: 9.8, end: 10 },
  ]), duration: 10 };
  const lyrics = sheet.map(l => l.text).join('\n') + '\nTell the world how I feel\nSpent my whole world waiting';
  const selected = chooseSegmentAsr([{ provider: 'local', result: local }, { provider: 'minimax', result: good }], lyrics, { segment, reference });
  assert.equal(selected.provider, 'minimax');
  assert.ok(selected.scores[1].coverage > selected.scores[0].coverage);
  assert.ok(selected.scores[1].timingAgreement! > selected.scores[0].timingAgreement!);
});

test('uses timing anchors to break equal text matches and rejects out of range evidence', () => {
  const segment = { segment_id: 'S01', start_seconds: 0, end_seconds: 7 };
  const lines = [{ index: 1, text: 'Unexpected love' }];
  const reference = alignLyricsToTimeline({ lines, segments: [segment], asrLines: [{ text: lines[0].text, start: 5, end: 6 }] }).timed;
  const candidate = (start: number, end: number) => result([{ text: lines[0].text, start, end }]);
  const selected = chooseSegmentAsr([{ provider: 'local', result: candidate(0, 1) }, { provider: 'minimax', result: candidate(5, 6) }], lines[0].text, { segment, reference });
  assert.equal(selected.provider, 'minimax');
  assert.equal(chooseSegmentAsr([{ provider: 'local', result: candidate(6, 99) }, { provider: 'minimax', result: candidate(5, 6) }], lines[0].text, { segment, reference }).provider, 'minimax');
});

test('prefers ordered original lyric coverage over longer word durations', () => {
  const local = result([{ text: "Yeah that's what I'm showing off", start: 0, end: 2.22 }, { text: 'Tell the world how I feel', start: 2.22, end: 5.38 }]);
  const minimax = result([{ text: 'Yeah I just wanna show', start: 0.2, end: 1.42 }, { text: 'you off', start: 2.68, end: 2.92 }, { text: 'Tell the world how I feel', start: 2.92, end: 3.64 }]);
  const lyrics = 'Yeah I just wanna show you off Tell the world how I feel';
  assert.equal(chooseSegmentAsr([{ provider: 'local', result: local }, { provider: 'minimax', result: minimax }], lyrics).provider, 'minimax');
  assert.equal(chooseSegmentAsr([{ provider: 'local', result: result([{ text: 'unrelated', start: 0, end: 0.1 }]) }, { provider: 'minimax', result: local }], lyrics).provider, 'minimax');
});
