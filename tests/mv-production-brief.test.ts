import assert from 'node:assert/strict';
import test from 'node:test';
import { compileCharacterReferences } from '../shared/character-profiles.js';
import { compileMvProductionBrief, compileMvVocalSchedule, mvProductionMessages, mvProductionUserContent, parseMvProductionProse, MV_PRODUCTION_FORMAT, type MvProductionInput, type MvProductionProse } from '../server/mv-production-brief.js';
import { replayVideoSubmitInput } from '../server/video-task-replay.js';
import { validateH3Prompt } from '../server/h3-prompt-validator.js';

const profiles = [
  { id: 'matt', name: 'Matt Wertz', description: '男主演兼主唱', imageUrl: 'https://example.test/matt.png', audioUrl: 'https://example.test/voice.wav', updatedAt: '' },
  { id: 'ella', name: '艾拉', description: '女主演', imageUrl: 'https://example.test/ella.png', updatedAt: '' },
];
const refs = compileCharacterReferences(profiles, ['https://example.test/coast.png'], ['https://example.test/master.wav'], { includeAudio: false });
const input: MvProductionInput = {
  concept: { title: 'Test', logline: '相遇', visual_world: '沿海小镇', style_lead: '35mm 电影', characters: [{ name: '他', description: '主演' }, { name: '她', description: '主演' }], notes: [] },
  beat: { segment_id: 'S01', section_label: 'Verse', visual: '海岸相遇', action: '他唱，她走', camera: '中景', lyric_focus: '', continuity: '开场' },
  assignment: { segment_id: 'S01', start_seconds: 0, end_seconds: 15, section_labels: [], section_id: null, lines: [{ index: 1, text: '月光照着你', translation: '' }], text: '月光照着你', translation: '' },
  durationSeconds: 15, aspectRatio: '16:9', lyricLanguage: 'Chinese',
  profiles, bindings: refs.bindings, leadSingerIds: ['matt'], characterBindings: ['matt', 'ella'], sceneImages: [{ imageNumber: 1 }],
  cues: { segment_id: 'S01', start_seconds: 0, end_seconds: 15, expected_text: '月光照着你', asr_text: '',
    lines: [{ text: '月光照着你', asr_text: '', sheet_index: 1, start: 11.24, end: 14.8, global_start: 11.24, global_end: 14.8, straddles: false }],
    vocal_windows: [{ start: 11.24, end: 14.8 }], silence_windows: [{ start: 0, end: 11.24 }], first_vocal_seconds: 11.24 },
};
const prose: MvProductionProse = {
  scene: 'A warm coastal town at dawn.', geography: 'Character1 faces Character2 across the shoreline.',
  acting: 'Character1 walks to the rail and lifts his gaze. Character2 keeps walking toward the water.',
  light: 'Warm dawn light, fine 35mm grain.', camera: 'A restrained medium two-shot.',
  shots: [{ start: 0, end: 15, description: 'Medium two-shot; Character2 walks toward the water while Character1 watches and turns his gaze to her. End with both facing the sea.' }],
};

test('#891 reference order and singer/actor ownership survive an English production brief', () => {
  assert.deepEqual(refs.audioUrls, ['https://example.test/master.wav']);
  const prompt = compileMvProductionBrief(input, parseMvProductionProse(prose, input));
  assert.match(prompt, /^subject_definitions:/);
  assert.deepEqual([...prompt.matchAll(/^(\w+):$/gm)].map(match => match[1]), ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music']);
  assert.match(prompt, /\[reference generation \+ audio reuse\]/);
  assert.match(prompt, /<Audio 1>: fully_copy/);
  assert.match(prompt, /All timed lyrics belong to the lead vocal; lip-sync only that part/);
  assert.match(prompt, /Background chorus, harmonies and ad-libs stay in <Audio 1> without additional mouth actions/);
  assert.match(prompt, /Match the recorded delivery, cadence, pitch and phrasing/);
  assert.doesNotMatch(prompt, /sings with a melodic delivery/);
  assert.match(prompt, /No re-singing, re-composition, pitch shifting or time stretching/);
  assert.match(prompt, /overall_soundscape:\nN\/A/);
  assert.match(prompt, /<Picture 1> defines the environment/);
  assert.match(prompt, /<Subject 1> is the selected cast identity from <Picture 2>/);
  assert.match(prompt, /<Subject 2> is the selected cast identity from <Picture 3>/);
  assert.match(prompt, /non_diegetic_music:\n<Audio 1> remains the complete original soundtrack/);
  assert.match(prompt, /No added music, speech, ambience/);
  assert.match(prompt, /\[Shot 1\][\s\S]*00:00\.000–00:11\.240 {2}keep every mouth closed\./);
  assert.match(prompt, /00:11\.240–00:14\.800 {2}<Subject 1> \(S1\) lip-syncs, <d>\[Chinese\] 月光照着你<\/d>/);
  assert.equal(prompt.split('月光照着你').length - 1, 1);
  assert.doesNotMatch(prompt, /follow the actual vocals|follows the existing vocals|estimated/i);
  const writerInput = JSON.parse(mvProductionMessages(input).user);
  assert.equal(writerInput.vocalWindows, undefined);
  assert.equal(writerInput.instrumentalWindows, undefined);
  assert.doesNotMatch(prompt, /Matt Wertz|艾拉|Character\d|Image\d|Audio1|subtle scene ambience/);
  assert.ok(prompt.length < 7000);
});

test('separate actor and singer never creates an additional identity for an existing actor', () => {
  const prompt = compileMvProductionBrief({ ...input, leadSingerIds: ['ella'] }, prose);
  assert.match(prompt, /<Subject 2> \(S1\) lip-syncs, <d>\[Chinese\] 月光照着你<\/d>/);
  assert.match(prompt, /Use only the 2 selected cast identities/);
  const cast = JSON.parse(mvProductionMessages(input).user).cast;
  assert.deepEqual(cast.map((row: { character: string; singer: boolean }) => [row.character, row.singer]), [['Character1', true], ['Character2', false]]);
});

test('continuity frame is Image1 and the scene and character slots follow the outgoing array', () => {
  const shifted = compileCharacterReferences(profiles, ['https://example.test/end.png', 'https://example.test/coast.png'], refs.audioUrls, { includeAudio: false });
  const next = { ...input, bindings: shifted.bindings, sceneImages: [{ imageNumber: 2 }], previousSegmentId: 'S01', continuesSinging: true };
  const prompt = compileMvProductionBrief(next, parseMvProductionProse(prose, next));
  assert.match(prompt, /<Picture 1> is the previous segment's actual retained end frame/);
  assert.match(prompt, /<Picture 2> defines the environment/);
  assert.match(prompt, /<Subject 1> is the selected cast identity from <Picture 3>/);
  assert.match(prompt, /One continuous shot across the segment boundary/);
  assert.doesNotThrow(() => validateH3Prompt(prompt, { duration: 15, referenceImageUrls: shifted.imageUrls, referenceAudioUrls: refs.audioUrls }));
});

test('bad translations, legacy tags, unknown cast and invalid shot budgets stop before video submission', () => {
  for (const changed of [
    { ...prose, scene: '沿海小镇' }, { ...prose, acting: '<Subject 1> sings.' },
    { ...prose, acting: 'Character3 sings.' },
    { ...prose, shots: [{ start: 1, end: 15, description: 'Wide shot.' }] },
    { ...prose, shots: [{ start: 0, end: 16, description: 'Wide shot.' }] },
    { ...prose, shots: [{ start: 0, end: 5, description: 'Wide shot.' }, { start: 6, end: 15, description: 'Close shot.' }] },
  ]) assert.throws(() => parseMvProductionProse(changed, input), /MV 英文制作稿/);
  assert.throws(() => parseMvProductionProse({ ...prose, shots: [{ start: 0, end: 5, description: 'Wide shot.' }, { start: 5, end: 15, description: 'Close shot.' }] }, { ...input, continuesSinging: true }), /MV 英文制作稿/);
});

test('H3 compilation preserves exact visual cut times and locks the vocal schedule', () => {
  const staged = { ...prose, shots: [
    { start: 0, end: 5.125, description: 'Character1 walks along the dock.' },
    { start: 5.125, end: 10, description: 'Character2 arrives beside Character1.' },
    { start: 10, end: 15, description: 'Character1 turns his gaze to the arriving figure.' },
  ] };
  const prompt = compileMvProductionBrief(input, parseMvProductionProse(staged, input));
  const checked = validateH3Prompt(prompt, { prompt, duration: 15, referenceImageUrls: refs.imageUrls, referenceAudioUrls: refs.audioUrls });
  assert.match(checked, /\[Shot 1\] <Subject 1> walks/);
  assert.match(checked, /\[Shot 2\] At 00:05\.125, <Subject 2> arrives/);
  assert.match(checked, /\[Shot 3\] At 00:10\.000, <Subject 1> turns/);
  assert.match(checked, /\[Shot 1\][\s\S]*00:00\.000–00:05\.125 {2}keep every mouth closed\.[\s\S]*\[Shot 2\][\s\S]*00:05\.125–00:10\.000 {2}keep every mouth closed\.[\s\S]*\[Shot 3\][\s\S]*00:10\.000–00:11\.240 {2}keep every mouth closed\.[\s\S]*00:11\.240–00:14\.800 {2}<Subject 1> \(S1\) lip-syncs, <d>\[Chinese\] 月光照着你<\/d>/);
  assert.equal(checked.split('月光照着你').length - 1, 1);
});

test('a draft that claims its own singing never becomes a prompt', () => {
  for (const claimed of [
    { ...prose, acting: 'Character1 sings only when the vocals begin.' },
    { ...prose, shots: [{ start: 0, end: 15, description: 'Character1 lip-syncs to the existing vocals in Audio1.' }] },
    { ...prose, shots: [{ start: 0, end: 15, description: 'Character1 opens his mouth into the song.' }] },
  ]) {
    assert.throws(() => parseMvProductionProse(claimed, input), /演唱、口型/);
  }
  // The writer is told to keep the voice out of the prose in the first place.
  const system = mvProductionMessages(input).system;
  assert.match(system, /never describe singing, lip-sync, mouth movement/);
});

test('a non-singer performing no vocal action is not rejected as singing', () => {
  const acting = 'Character1 takes a half-step nearer. Character2 performs no vocal action; she turns from the water to meet him.';
  assert.equal(parseMvProductionProse({ ...prose, acting }, input).acting, acting);
  assert.throws(() => parseMvProductionProse({ ...prose, acting: `${acting} Character1 sings.` }, input), /演唱、口型/);
});

test('continuation brief prioritizes the observed end frame over the planned opening', () => {
  const messages = mvProductionMessages({ ...input, previousSegmentId: 'S01' });
  assert.match(messages.system, /inspect it and begin the first shot by explicitly describing the visible characters' screen positions/);
  assert.match(messages.system, /image is the authority for the opening state, even when the supplied beat describes something different/);
  assert.match(JSON.parse(messages.user).continuityFrame, /actual retained end frame/);
  assert.equal(JSON.parse(mvProductionMessages(input).user).continuityFrame, undefined);
  assert.deepEqual(mvProductionUserContent(messages.user, 'data:image/png;base64,frame'), [
    { type: 'text', text: messages.user },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,frame' } },
  ]);
  assert.equal(mvProductionUserContent(messages.user, null), messages.user);
});

test('a segment without a measured vocal schedule stays silent instead of guessing', () => {
  const prompt = compileMvProductionBrief({ ...input, cues: null }, prose);
  assert.match(prompt, /\[Shot 1\][\s\S]*00:00\.000–00:15\.000 {2}keep every mouth closed/);
});

test('vocal schedule keeps each lyric line intact even with word timings', () => {
  const line = { ...input.cues!.lines[0], text: 'Babe, you came', start: 1, end: 2,
    continues_from_previous: true, continues_to_next: true,
    words: [
      { text: 'Babe', start: 1, end: 1.3, matched: true, estimated: false },
      { text: 'you', start: 1.3, end: 1.5, matched: true, estimated: false },
      { text: 'came', start: 1.5, end: 2, matched: true, estimated: false },
    ] };
  const cues = { ...input.cues!, lines: [line] };
  const words = compileMvVocalSchedule({ cues, durationSeconds: 15, lyricLanguage: 'English' });
  assert.match(words, /00:01\.000–00:02\.000  Audio1 lip-syncs, <d>\[English\] Babe, you came<\/d>/);
  assert.equal((words.match(/<d>/g) || []).length, 1);
  assert.doesNotMatch(words, /00:01\.300|00:01\.500|phrase (?:continues|started)/);
  const incomplete = compileMvVocalSchedule({ cues: { ...cues, lines: [{ ...line, words: line.words.slice(1) }] }, durationSeconds: 15, lyricLanguage: 'English' });
  assert.match(incomplete, /00:01\.000–00:02\.000  Audio1 lip-syncs, <d>\[English\] Babe, you came<\/d>/);
  assert.doesNotMatch(incomplete, /<d>\[English\] (?:you|came)<\/d>|phrase (?:continues|started)/);
});

test('a lyric crossing a shot boundary appears once in its starting shot', () => {
  const crossing = { ...input, cues: { ...input.cues!, lines: [{ ...input.cues!.lines[0], start: 4, end: 6 }] } };
  const staged = { ...prose, shots: [
    { start: 0, end: 5, description: 'Character1 walks.' },
    { start: 5, end: 15, description: 'Character2 turns.' },
  ] };
  const prompt = compileMvProductionBrief(crossing, staged);
  const firstShot = prompt.slice(prompt.indexOf('[Shot 1]'), prompt.indexOf('[Shot 2]'));
  assert.match(firstShot, /00:04\.000–00:06\.000  <Subject 1> \(S1\) lip-syncs, <d>\[Chinese\] 月光照着你<\/d>/);
  assert.equal(prompt.split('月光照着你').length - 1, 1);
  assert.match(prompt, /\[Shot 2\][\s\S]*00:06\.000–00:15\.000  keep every mouth closed/);
});

test('dense lead lyrics fit with bounded prose and preserve every timed line', () => {
  const lines = Array.from({ length: 16 }, (_, index) => ({ ...input.cues!.lines[0], text: `Lead lyric number ${index + 1}`, start: index * 0.8, end: index * 0.8 + 0.6 }));
  const dense = { ...input, cues: { ...input.cues!, lines } };
  const prompt = compileMvProductionBrief(dense, { ...prose, shots: [{ start: 0, end: 15, description: 'Character1 walks toward the sea with a steady measured stride; '.repeat(30) }] });
  assert.ok(prompt.length <= 7000, `actual characters: ${prompt.length}`);
  assert.equal((prompt.match(/<d>/g) || []).length, 16);
  for (const line of lines) assert.ok(prompt.includes(line.text));
  assert.equal(prompt.split(prose.scene).length - 1, 1);
  const system = mvProductionMessages(dense).system;
  assert.match(system, /ALL prose values combined within \d+ characters/);
  assert.match(system, /not a word or token budget/);
});

test('production-brief retries retain their format and unchanged English source prompt', () => {
  const prompt = compileMvProductionBrief(input, prose);
  const replay = replayVideoSubmitInput({ id: 123, type: 'video', mode: 'generate', prompt, aspect_ratio: '16:9', resolution: '768p', duration: 15,
    meta_json: JSON.stringify({ mv_prompt_format: MV_PRODUCTION_FORMAT, content_prompt: prompt, requested_optimize_prompt: false, prompt_language: 'en', reference_image_urls: refs.imageUrls, reference_audio_urls: refs.audioUrls, character_profiles: profiles, character_bindings: refs.bindings }) });
  assert.equal(replay.mv_prompt_format, MV_PRODUCTION_FORMAT);
  assert.equal(replay.optimize_prompt, false);
  assert.equal(replay.prompt, prompt);
  assert.equal(replay.prompt_language, 'en');
  assert.deepEqual(replay.reference_audio_urls, refs.audioUrls);
});
