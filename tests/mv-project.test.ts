import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileMvSegmentPrompt,
  compileMvAudioTiming,
  parseMvConcept,
  parseMvSegmentBeat,
  type MvConcept,
} from '../server/mv-project.js';
import type { MvSegmentLyricAssignment } from '../shared/mv-lyrics.js';
import { canonicalizeH3DialogueSource, withH3DialoguePolicy } from '../server/h3-dialogue-policy.js';

const assignment: MvSegmentLyricAssignment = {
  segment_id: 'S06',
  start_seconds: 75,
  end_seconds: 90,
  section_labels: ['Chorus A'],
  section_id: 'SEC02',
  lines: [
    { index: 1, text: 'Unexpected love', translation: '意外之爱' },
    { index: 2, text: "Can't believe it's true", translation: '难以置信' },
  ],
  text: 'Unexpected love\nCan\'t believe it\'s true',
  translation: '意外之爱\n难以置信',
};

const concept: MvConcept = {
  title: 'Unexpected Love',
  logline: '一次不请自来的相遇。',
  visual_world: '当代沿海小镇的同一条岸线，晨光暖金，午夜银蓝。',
  characters: [{ name: '他', description: '二十五岁上下，清瘦。' }],
  style_lead: '35mm 电影感，细颗粒，轻微手持。',
  notes: [],
};

test('MV lip-sync belongs only to selected singers, including when the lead actor is a different person', () => {
  const prompt = compileMvAudioTiming();
  assert.match(prompt, /Only selected lead singers may lip-sync/);
  assert.match(prompt, /lead actor who is not a selected singer.*without singing or lyric lip-sync/);
  assert.match(prompt, /singer is offscreen.*never transfer lip-sync to the actor/);
  assert.match(prompt, /both actor and singer uses one shared Subject/);
});

test('a concept without a visual world is rejected', () => {
  assert.throws(
    () => parseMvConcept({ title: 'x', logline: 'y', visual_world: '', characters: [], style_lead: 'z' }),
    /视觉世界/,
  );
});

test('a concept keeps the characters and drops malformed rows', () => {
  const parsed = parseMvConcept({
    title: 'Unexpected Love',
    logline: '一次不请自来的相遇。',
    visual_world: '海岸线。',
    style_lead: '35mm。',
    characters: [
      { name: '他', description: '清瘦。' },
      { name: '', description: '无名。' },
      { description: '没有名字。' },
    ],
  });
  assert.equal(parsed.characters.length, 1);
  assert.equal(parsed.characters[0].name, '他');
});

test('a segment beat must belong to the segment that was asked for', () => {
  assert.throws(
    () =>
      parseMvSegmentBeat(
        { segment_id: 'S07', section_label: 'Chorus A', visual: 'a', action: 'b', camera: 'c', lyric_focus: 'd', continuity: 'e' },
        'S06',
      ),
    /S07/,
  );
});

test('a segment beat fills every field the prompt needs', () => {
  const beat = parseMvSegmentBeat(
    {
      segment_id: 'S06',
      section_label: 'Chorus A',
      visual: '她走进光里。',
      action: '他转身。',
      camera: '中远景，轻手持。',
      lyric_focus: 'Unexpected love',
      continuity: '接上一段的码头。',
    },
    'S06',
  );
  assert.equal(beat.segment_id, 'S06');
  assert.equal(beat.visual, '她走进光里。');
});

test('a segment without lyrics may leave the lyric focus empty', () => {
  const beat = parseMvSegmentBeat(
    {
      segment_id: 'S01',
      section_label: 'Intro',
      visual: '空码头。',
      action: '海浪。',
      camera: '固定。',
      lyric_focus: '',
      continuity: '开场。',
    },
    'S01',
  );
  assert.equal(beat.lyric_focus, '');
});

test('an empty lyric focus falls back to the first line of the segment', () => {
  const beat = parseMvSegmentBeat(
    {
      segment_id: 'S02',
      section_label: 'Verse 1',
      visual: '她走进光里。',
      action: '他转身。',
      camera: '中远景。',
      lyric_focus: '',
      continuity: '接上一段。',
    },
    'S02',
    'Babe, you came out of nowhere',
  );
  assert.equal(beat.lyric_focus, 'Babe, you came out of nowhere');
});

test('the segment prompt carries the lyrics as verbatim dialogue blocks', () => {
  const beat = parseMvSegmentBeat(
    {
      segment_id: 'S06',
      section_label: 'Chorus A',
      visual: '她走进光里。',
      action: '他转身。',
      camera: '中远景，轻手持。',
      lyric_focus: 'Unexpected love',
      continuity: '接上一段的码头。',
    },
    'S06',
  );
  const prompt = compileMvSegmentPrompt({
    concept,
    beat,
    assignment,
    durationSeconds: 15,
    aspectRatio: '16:9',
    lyricLanguage: 'English',
  });
  assert.match(prompt, /<d>\[English\] Unexpected love<\/d>/);
  assert.match(prompt, /<d>\[English\] Can't believe it's true<\/d>/);
  assert.match(prompt, /她走进光里/);
  assert.match(prompt, /35mm 电影感/);
  assert.match(prompt, /15 秒/);
  assert.match(prompt, /本片人物：他。/);
  assert.ok(!prompt.includes(concept.characters[0].description), 'character introductions must not be appended to the segment prompt');
  assert.doesNotMatch(prompt, /意外之爱/, 'the translation must not reach the model');
});

test('MV compilation through H3 dialogue processing speaks only lyrics, once', () => {
  for (const instrumental of [false, true]) {
    const lines = instrumental ? [] : assignment.lines;
    const prompt = compileMvSegmentPrompt({
      concept,
      beat: parseMvSegmentBeat({ segment_id: 'S06', section_label: 'Chorus A',
        visual: '他站在岸边。', action: '他把好运归给天意，抬头望向天空。',
        camera: '中景缓慢推近。', lyric_focus: instrumental ? '' : lines[0].text,
        continuity: '接上一段的码头。' }, 'S06'),
      assignment: { ...assignment, lines }, durationSeconds: 15, aspectRatio: '16:9', lyricLanguage: 'English',
      cues: { segment_id: 'S06', start_seconds: 75, end_seconds: 90,
        lines: lines.map((line, index) => ({ text: line.text, asr_text: line.text, sheet_index: line.index,
          start: 5 + index * 3, end: 8 + index * 3, global_start: 80 + index * 3, global_end: 83 + index * 3,
          straddles: false, words: [{ text: line.text, start: 5 + index * 3, end: 8 + index * 3, matched: true, estimated: false }] })),
        vocal_windows: instrumental ? [] : [{ start: 5, end: 11 }],
        silence_windows: [{ start: 0, end: instrumental ? 15 : 5 }],
        first_vocal_seconds: instrumental ? null : 5,
        expected_text: lines.map(line => line.text).join('\n'), asr_text: '' },
    });
    const canonical = canonicalizeH3DialogueSource(prompt);
    const expected = lines.map(line => `<d>[English] ${line.text}</d>`);
    assert.deepEqual(canonical.match(/<d>[\s\S]*?<\/d>/g) || [], expected);
    assert.equal(canonical, prompt, 'visual fields and cue timing must stay outside speech blocks');
    assert.equal(withH3DialoguePolicy(prompt, canonical), prompt);
  }
});

test('continuation pins Picture 1 to the previous retained end frame without adding sung words', () => {
  const prompt = compileMvSegmentPrompt({
    concept,
    beat: parseMvSegmentBeat({ segment_id: 'S06', section_label: 'Verse', visual: '岸边。', action: '继续演唱。', camera: '中景。', lyric_focus: '', continuity: '接前段。' }, 'S06'),
    assignment, durationSeconds: 15, aspectRatio: '16:9', lyricLanguage: 'English',
    previousSegmentId: 'S05', continuesSinging: true,
    cues: { segment_id: 'S06', start_seconds: 75, end_seconds: 90,
      lines: [{ text: 'Unexpected love', asr_text: '', sheet_index: 1, start: 0, end: 15,
        global_start: 75, global_end: 90, straddles: true, continues_from_previous: true, continues_to_next: true }],
      vocal_windows: [{ start: 0, end: 15 }], silence_windows: [], first_vocal_seconds: 0, expected_text: 'Unexpected love', asr_text: '' },
  });
  assert.match(prompt, /<Picture 1>.*S05.*实际最后一帧/);
  assert.match(prompt, /第 0 帧必须从该画面接续/);
  assert.match(prompt, /跨段续唱是强制连续镜头/);
  assert.match(prompt, /禁止换人、切镜、重新起唱/);
  assert.match(prompt, /末帧必须保留演唱进行中的口型/);
  assert.deepEqual(canonicalizeH3DialogueSource(prompt).match(/<d>[\s\S]*?<\/d>/g), ['<d>[English] Unexpected love</d>']);
});

test('a segment without lyrics says so instead of inventing words', () => {
  const beat = parseMvSegmentBeat(
    {
      segment_id: 'S01',
      section_label: 'Intro',
      visual: '空码头。',
      action: '海浪。',
      camera: '固定。',
      lyric_focus: '（无）',
      continuity: '开场。',
    },
    'S01',
  );
  const prompt = compileMvSegmentPrompt({
    concept,
    beat,
    assignment: { ...assignment, lines: [], text: '', translation: '' },
    durationSeconds: 15,
    aspectRatio: '16:9',
    lyricLanguage: 'English',
  });
  assert.match(prompt, /这一段没有歌词/);
  assert.doesNotMatch(prompt, /<d>/);
});
