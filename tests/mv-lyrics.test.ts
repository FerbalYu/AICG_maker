import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allocateLyricsToSegments,
  deriveSections,
  findRecurringGroups,
  formatClock,
  lyricLineWeight,
  parseLyrics,
} from '../shared/mv-lyrics.js';

const SHEET = [
  'Babe, you came out of nowhere',
  '不知道你从何而来',
  '',
  'Now you\'re all I wanna do',
  '你是我心中唯一所想',
  '',
  'I was fine flyin\' solo',
  '',
  'Unexpected love',
  "Can't believe it's true",
  'Spent my whole world waitin\'',
  'Baby what you doing to me?',
  '',
  'I know you\'re feelin\' it too',
  '',
  'Unexpected love',
  "Can't believe it's true",
  'Spent my whole world waitin\'',
  'Baby what you doing to me?',
].join('\n');

test('a translation line attaches to the line above it', () => {
  const lyrics = parseLyrics(SHEET);
  assert.equal(lyrics.primary, 'latin');
  assert.equal(lyrics.lines[0].text, 'Babe, you came out of nowhere');
  assert.equal(lyrics.lines[0].translation, '不知道你从何而来');
  assert.equal(lyrics.lines[1].text, "Now you're all I wanna do");
  assert.equal(lyrics.lines[1].translation, '你是我心中唯一所想');
  assert.equal(lyrics.lines.length, 12, 'translations never become lines of their own');
});

test('a pipe separated line keeps both scripts on one line', () => {
  const lyrics = parseLyrics('Babe, you came out of nowhere | 不知道你从何而来');
  assert.equal(lyrics.lines.length, 1);
  assert.equal(lyrics.lines[0].text, 'Babe, you came out of nowhere');
  assert.equal(lyrics.lines[0].translation, '不知道你从何而来');
});

test('a Chinese song keeps Chinese as the sung text', () => {
  const lyrics = parseLyrics('不知道你从何而来\n你是我心中唯一所想');
  assert.equal(lyrics.primary, 'cjk');
  assert.equal(lyrics.lines[0].text, '不知道你从何而来');
});

test('the repeated chorus is found and labelled, the verses are not', () => {
  const lyrics = parseLyrics(SHEET);
  assert.equal(lyrics.groups.length, 1);
  assert.equal(lyrics.groups[0].length, 4);
  assert.equal(lyrics.groups[0].occurrences, 2);
  assert.equal(lyrics.groups[0].label, 'Chorus A');

  const labels = lyrics.sections.map((section) => section.label);
  assert.deepEqual(labels, ['Verse 1', 'Chorus A', 'Verse 2', 'Chorus A (2)']);
});

test('a song without any repetition stays one section', () => {
  const lyrics = parseLyrics('First line\nSecond line\nThird line');
  assert.equal(lyrics.groups.length, 0);
  assert.equal(lyrics.sections.length, 1);
  assert.equal(lyrics.sections[0].lineCount, 3);
});

test('the longest repeated run wins over the shorter hook inside it', () => {
  const lyrics = parseLyrics(
    [
      'A one',
      'B two',
      'C three',
      'D four',
      'A one',
      'B two',
      'C three',
      'D four',
    ].join('\n'),
  );
  assert.equal(lyrics.groups.length, 1);
  assert.equal(lyrics.groups[0].length, 4, 'the four-line refrain beats the two-line prefix');
  assert.equal(lyrics.groups[0].occurrences, 2);
});

test('sections never overlap and cover every line', () => {
  const lyrics = parseLyrics(SHEET);
  let cursor = 1;
  for (const section of lyrics.sections) {
    assert.equal(section.lineStart, cursor, `${section.label} must start where the previous ended`);
    assert.ok(section.lineEnd >= section.lineStart);
    cursor = section.lineEnd + 1;
  }
  assert.equal(cursor, lyrics.lines.length + 1, 'the last section reaches the last line');
});

test('deriveSections can be called on its own with hand-made groups', () => {
  const lyrics = parseLyrics(SHEET);
  const sections = deriveSections(lyrics.lines, []);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].kind, 'verse');
});

test('findRecurringGroups ignores a single occurrence', () => {
  const lyrics = parseLyrics('Only one line here');
  assert.deepEqual(findRecurringGroups(lyrics.lines), []);
});

test('every lyric line lands in exactly one production segment', () => {
  const lyrics = parseLyrics(SHEET);
  const segments = [
    { id: 'S01', start_seconds: 0, end_seconds: 10 },
    { id: 'S02', start_seconds: 10, end_seconds: 20 },
    { id: 'S03', start_seconds: 20, end_seconds: 30 },
  ];
  const assignments = allocateLyricsToSegments(lyrics, segments);
  const assigned = assignments.flatMap((entry) => entry.lines.map((line) => line.index));
  assert.deepEqual(assigned, lyrics.lines.map((line) => line.index));
});

test('an intro offset pushes the lyrics later on the timeline', () => {
  const lyrics = parseLyrics(SHEET);
  const segments = [
    { id: 'S01', start_seconds: 0, end_seconds: 10 },
    { id: 'S02', start_seconds: 10, end_seconds: 20 },
    { id: 'S03', start_seconds: 20, end_seconds: 30 },
  ];
  const straight = allocateLyricsToSegments(lyrics, segments);
  const delayed = allocateLyricsToSegments(lyrics, segments, { intro_offset_seconds: 12 });
  assert.ok(
    straight[0].lines.length > delayed[0].lines.length,
    'the first segment keeps fewer lines when the song starts later',
  );
  assert.equal(
    delayed.flatMap((entry) => entry.lines).length,
    straight.flatMap((entry) => entry.lines).length,
    'no line is lost by the offset',
  );
});

test('segments report the sections they overlap', () => {
  const lyrics = parseLyrics(SHEET);
  const segments = [
    { id: 'S01', start_seconds: 0, end_seconds: 10 },
    { id: 'S02', start_seconds: 10, end_seconds: 20 },
    { id: 'S03', start_seconds: 20, end_seconds: 30 },
  ];
  const assignments = allocateLyricsToSegments(lyrics, segments);
  const labels = assignments.flatMap((entry) => entry.section_labels);
  assert.ok(labels.includes('Chorus A'), 'the chorus is named on the segment it falls into');
});

test('line weight counts words for latin and half a character for cjk', () => {
  assert.equal(lyricLineWeight('one two three'), 3);
  assert.equal(lyricLineWeight('四个字'), 2);
  assert.equal(lyricLineWeight('   '), 0);
});

test('the clock formats whole seconds as mm:ss', () => {
  assert.equal(formatClock(0), '00:00');
  assert.equal(formatClock(75), '01:15');
  assert.equal(formatClock(219), '03:39');
});
