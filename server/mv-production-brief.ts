import type { MvSegmentPromptInput } from './mv-project.js';
import type { CharacterBinding, CharacterSnapshot } from '../shared/character-profiles.js';
import { characterPictureNumbers } from '../shared/character-profiles.js';
import type { MvSegmentCues } from '../shared/mv-cues.js';
import { AppError } from './errors.js';

// Persisted MV pipeline marker, also used by retries; the submitted prompt is compiled into H3 six sections below.
export const MV_PRODUCTION_FORMAT = 'promptsama-mv-v1';

export interface MvProductionInput extends MvSegmentPromptInput {
  profiles: CharacterSnapshot[];
  bindings: CharacterBinding[];
  leadSingerIds: string[];
  characterBindings: (string | null)[];
  sceneImages: { imageNumber: number }[];
}

export interface MvProductionProse {
  scene: string;
  geography: string;
  acting: string;
  light: string;
  camera: string;
  shots: { start: number; end: number; description: string }[];
}

/** Translate only visual prose. Audio, lyrics, identities and reference slots are assembled in code. */
export function mvProductionMessages(input: MvProductionInput) {
  const skeleton = compileMvProductionBrief(input, { scene: '', geography: '', acting: '', light: '', camera: '', shots: [{ start: 0, end: input.durationSeconds, description: '' }] });
  const proseBudget = Math.max(0, Math.min(2200, 7000 - skeleton.length - 400));
  const isSheet = Boolean(input.previousSegmentId) && input.continuationMode === 'contact_sheet';
  const sheetTag = `Image${input.contactSheetImageNumber || 2}`;
  const anchorRule = isSheet
    ? `The attached ${sheetTag} is a 4x3 storyboard contact sheet of the last 1 second of the previous clip (12 frames read left to right, top to bottom). Under the H3 specification a contact sheet is forbidden as the Image1 opening frame, so ${sheetTag} is NOT the opening frame. Inspect it to read motion direction, speed, pose and phase, then write the observable motion and opening state into the prose; never replay the twelve cells as a sequence and never render a grid, white lines, split screen or timestamps.`
    : "When the previous actual end frame is attached, inspect it and begin the first shot by explicitly describing the visible characters' screen positions, facing directions, poses, relative placement, camera framing and environment as observed in that image. The image is the authority for the opening state, even when the supplied beat describes something different; continue from that state with a plausible transition into the beat.";
  return {
    system: `Write the visual prose for a MiniMax H3 music-video production brief. Return JSON only:
{"scene":"...","geography":"...","acting":"...","light":"...","camera":"...","shots":[{"start":0,"end":15,"description":"..."}]}
Keep ALL prose values combined within ${proseBudget} characters, including shot descriptions. Use 1–3 shots, concise concrete actions and no repeated scene, identity, continuity or audio rules; those are compiled separately. This is a character budget, not a word or token budget.
All prose MUST be English. Use only Character1, Character2, etc. from the cast map; never print original character names or aliases. Translate the supplied story and style faithfully. Do not add people or change who carries the vocal part. Only the selected cast members carry the vocal part; every other cast member performs story actions only. When the vocal part is offscreen, it stays offscreen. Do not add dialogue, lyrics, captions, narration, music or sound instructions to these visual fields. Do not use <Subject>, <Picture>, <Audio>, <d>, six-section H3 syntax or markdown headers.
Shots must cover the entire segment consecutively from 0 to its duration, with no gaps or overlaps. Each shot states framing, camera, one main action and an observable end state. ${anchorRule} Do not invent offscreen details or claim motion from a still frame. For a phrase that continues across the segment boundary, use ONE continuous shot that preserves the same performer's breath and movement phase; no cuts and no restarted performance. The vocal schedule is measured on the master recording and compiled outside your prose: never describe singing, lip-sync, mouth movement, open mouths, spoken or sung words, or any sound timing. Do not write numeric vocal or word timestamps, lyric transcriptions or estimated timing into the visual prose. Do not invent fixed left/right positions that conflict with a supplied continuity frame.`,
    user: JSON.stringify({
      duration: input.durationSeconds,
      cast: input.profiles.map((person, index) => ({
        character: `Character${index + 1}`,
        sourceName: person.name,
        sourceRoles: input.concept.characters.filter((_, roleIndex) => input.characterBindings[roleIndex] === person.id).map(role => role.name),
        singer: input.leadSingerIds.includes(person.id),
        description: input.bindings.find(binding => binding.id === person.id)?.imageNumber ? undefined : person.description,
      })),
      visualWorld: input.concept.visual_world,
      style: input.concept.style_lead,
      beat: { visual: input.beat.visual, action: input.beat.action, camera: input.beat.camera, continuity: input.beat.continuity },
      previousSegment: input.previousSegmentId,
      ...(input.previousSegmentId
        ? {
            continuityFrame: isSheet
              ? `The attached ${sheetTag} is a 4x3 storyboard contact sheet of the last 1 second of the previous segment; under H3 it is not the Image1 opening frame, only a reference for reading motion direction and phase into prose. Do not copy the grid or timestamps.`
              : 'The attached image is the previous segment’s actual retained end frame and the authority for the opening state.',
          }
        : {}),
      continuesSinging: input.continuesSinging,
    }),
  };
}

export function mvProductionUserContent(user: string, continuityFrameUrl: string | null) {
  return continuityFrameUrl
    ? [{ type: 'text' as const, text: user }, { type: 'image_url' as const, image_url: { url: continuityFrameUrl } }]
    : user;
}

/**
 * The prose must not claim anything about the voice.
 *
 * The vocal schedule is compiled from the master recording, so a draft that
 * writes "he opens his mouth into lip-sync" is a contradiction the model would
 * win over: the singer starts seconds before the song does, and the words come
 * out garbled. The schedule is the only authority on voice and timing.
 */
const VOCAL_CLAIM_PATTERN =
  /\b(sings?|singing|sang|sung|lip-?sync(?:s|ed|ing)?|vocals?|vocalizing|vocalises?|voices?|voiceovers?|chant(?:s|ing|ed)?|murmur(?:s|ing|ed)?|hums?|humming|whistl(?:e|es|ing)|speaks?|speaking|spoken)\b/i;
const MOUTH_MOTION_PATTERN =
  /\b(?:mouth|lips?)\b[^.!?]{0,24}\b(?:opens?|open|opened|moves?|moving|movements?|forms?|forming|shapes?|shaping|syncs?|syncing|close[sd]?|closing)\b|\b(?:opens?|open|moves?|moving|forms?|forming|shapes?|shaping|syncs?|syncing|close[sd]?|closing)\b[^.!?]{0,24}\b(?:mouth|lips?)\b/i;

/** True when a draft claims a voice event that the locked schedule owns. */
export function mentionsVocalPerformance(text: string): boolean {
  const vocalClaims = text.replace(/\bperforms?\s+no\s+vocal\s+action\b/gi, '');
  return VOCAL_CLAIM_PATTERN.test(vocalClaims) || MOUTH_MOTION_PATTERN.test(vocalClaims);
}

export function parseMvProductionProse(value: unknown, input: MvProductionInput): MvProductionProse {
  const fail = (reason?: string): never => { throw new AppError({ code: 'MV_PRODUCTION_BRIEF_INVALID', message: `MV 英文制作稿${reason ? `：${reason}` : '格式、语言或镜头时间无效'}，未提交视频`, status: 502 }); };
  if (!value || typeof value !== 'object') return fail();
  const data = value as Record<string, unknown>;
  const prose = (text: unknown): string => {
    if (typeof text !== 'string' || !text.trim() || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]|<[^>]*>|\[[A-Z_ /]+\]/u.test(text)) return fail();
    for (const match of text.matchAll(/Character(\d+)/g)) if (Number(match[1]) < 1 || Number(match[1]) > input.profiles.length) return fail();
    if (mentionsVocalPerformance(text)) return fail('制作稿不要描述演唱、口型或任何声音时间，演唱时间由母带锁定');
    return text.trim();
  };
  let end = 0;
  if (!Array.isArray(data.shots) || !data.shots.length || (input.continuesSinging && data.shots.length !== 1)) return fail();
  const shots = data.shots.map((shot: unknown) => {
    if (!shot || typeof shot !== 'object') return fail();
    const row = shot as Record<string, unknown>;
    if (typeof row.start !== 'number' || typeof row.end !== 'number' || !Number.isFinite(row.start) || !Number.isFinite(row.end) || Math.abs(row.start - end) > 0.001 || row.end <= row.start || row.end > input.durationSeconds) return fail();
    end = row.end;
    return { start: row.start, end: row.end, description: prose(row.description) };
  });
  if (Math.abs(end - input.durationSeconds) > 0.001) return fail();
  return { scene: prose(data.scene), geography: prose(data.geography), acting: prose(data.acting), light: prose(data.light), camera: prose(data.camera), shots };
}

/** MM:SS.mmm — the same clock the H3 shot timeline uses. */
function cutTime(seconds: number): string {
  const milliseconds = Math.round(seconds * 1000);
  return `${String(Math.floor(milliseconds / 60000)).padStart(2, '0')}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0')}.${String(milliseconds % 1000).padStart(3, '0')}`;
}

/** One measured vocal moment of the segment. */
interface MvVocalMoment {
  start: number;
  end: number;
  text: string;
}

function vocalMoments(cues: MvSegmentCues | null | undefined, duration: number): MvVocalMoment[] {
  return (cues?.lines ?? [])
    .filter((line) => line.text && line.end > line.start)
    .map((line) => ({
      start: Math.max(0, Math.min(duration, line.start)),
      end: Math.max(0, Math.min(duration, line.end)),
      text: line.text,
    }))
    .filter((moment) => moment.end > moment.start)
    .sort((left, right) => left.start - right.start);
}

/**
 * The locked vocal schedule of one segment.
 *
 * The master recording is the only clock: ASR says when the voice enters and
 * leaves, the lyric sheet says which words it carries. Telling the model only
 * to "follow the song" gave back a singer who opened the mouth seconds before
 * the song did and babbled the words; every moment of the segment now has a
 * row, so the prompt says what is audible at which second.
 */
export function compileMvVocalSchedule(input: {
  cues: MvSegmentCues | null | undefined;
  durationSeconds: number;
  lyricLanguage: string;
  shotStart?: number;
  shotEnd?: number;
  singers?: string[];
}): string {
  const duration = Math.max(0, input.durationSeconds);
  const shotStart = input.shotStart ?? 0;
  const shotEnd = input.shotEnd ?? duration;
  const rows: string[] = [];
  let hasVocal = false;
  const silence = (start: number, end: number) => {
    const from = Math.max(start, shotStart);
    const to = Math.min(end, shotEnd);
    if (to - from > 0.001) rows.push(`${cutTime(from)}–${cutTime(to)}  keep every mouth closed.`);
  };
  const vocal = (start: number, end: number, text: string) => {
    if (start >= shotStart && start < shotEnd) {
      hasVocal = true;
      const performer = input.singers?.length
        ? `${input.singers.join(', ')} (${input.singers.map((_, index) => `S${index + 1}`).join(',')})`
        : 'Audio1';
      rows.push(`${cutTime(start)}–${cutTime(end)}  ${performer} lip-syncs, <d>[${input.lyricLanguage}] ${text.trim()}</d>.`);
    }
  };
  let cursor = 0;
  for (const moment of vocalMoments(input.cues, duration)) {
    if (moment.start - cursor > 0.001) silence(cursor, moment.start);
    vocal(moment.start, moment.end, moment.text);
    cursor = Math.max(cursor, moment.end);
  }
  silence(cursor, duration);
  if (hasVocal && input.singers?.length) rows.push('Only designated performers lip-sync; offscreen vocals stay offscreen.');
  return rows.join('\n');
}

export function compileMvProductionBrief(input: MvProductionInput, prose: MvProductionProse): string {
  const singers = input.profiles.flatMap((person, index) => input.leadSingerIds.includes(person.id) ? [`Character${index + 1}`] : []);
  const isSheet = Boolean(input.previousSegmentId) && input.continuationMode === 'contact_sheet';
  const sheetTag = `Image${input.contactSheetImageNumber || 2}`;
  const references = input.profiles.flatMap((person, index) => {
    const numbers = characterPictureNumbers(input.bindings.find(binding => binding.id === person.id) || {});
    return [`Character${index + 1} is the selected cast identity${numbers.length ? ` from ${numbers.map(number => `Image${number}`).join(', ')}` : ''}. Preserve its face, hair, body and wardrobe only. Ignore the reference background, pose, framing and multi-view layout; all views depict one person.`];
  });
  const labels = (text: string) => text.replace(/Character(\d+)/g, '<Subject $1>').replace(/Image(\d+)/g, '<Picture $1>').replace(/Audio1/g, '<Audio 1>');
  const section = (name: string, lines: string[]) => `${name}:\n${lines.filter(Boolean).map(labels).join('\n')}`;
  const prompt = [
    section('subject_definitions', [
      ...(input.previousSegmentId
        ? [isSheet
            ? `${sheetTag} is a 4x3 storyboard contact sheet of the last 1 second of the previous segment: twelve frames read left to right, top to bottom. Under the H3 specification a contact sheet is forbidden as the Image1 opening frame, so ${sheetTag} is NOT the opening frame and serves only as motion/phase reference; the written prose is the authority for the opening state. Never a Subject.`
            : 'Image1 is the previous segment\'s actual retained end frame. It controls the opening composition, positions, wardrobe, lighting, camera and ongoing action.']
        : []),
      ...input.sceneImages.map(image => `Image${image.imageNumber} defines the environment, layout and visual treatment only. Do not inherit its people or override the continuity frame.`),
      ...references,
      'Audio1 is the exact master-song slice for this segment; reuse it unchanged as the soundtrack.',
    ]),
    section('summary', [`[reference generation + audio reuse] A ${input.durationSeconds}-second music video in ${input.aspectRatio}, featuring ${input.profiles.map((_, index) => `Character${index + 1}`).join(', ')} with Audio1 reused as the complete original song soundtrack.`]),
    section('retention_analysis', [
      ...input.profiles.map((person, index) => {
        const numbers = characterPictureNumbers(input.bindings.find(binding => binding.id === person.id) || {});
        return `Character${index + 1}: fully_preserved${numbers.length ? ` from ${numbers.map(number => `Image${number}`).join(', ')}` : ''}; preserve face, hair, body and wardrobe throughout all appearances.`;
      }),
      ...input.sceneImages.map(image => `Image${image.imageNumber}: partially_preserved; retain environment, layout and visual treatment, excluding people and respecting the continuity frame.`),
      ...(input.previousSegmentId
        ? [isSheet
            ? `${sheetTag}: partially_preserved as motion reference only, not the opening frame; never draw its twelve-cell grid, white lines, borders or timestamps.`
            : 'Image1: fully_preserved as the opening frame; retain composition, positions, lighting, camera and ongoing action.']
        : []),
      'Audio1: fully_copy; reuse the complete master-song slice unchanged.',
    ]),
    section('detailed_description', [
      `Music video. Duration: ${input.durationSeconds}s. Aspect ratio: ${input.aspectRatio}. ${prose.light}`,
      prose.scene, prose.geography, prose.camera,
      `Use only the ${input.profiles.length} selected cast identities; never duplicate a person to separate actor and singer roles. Keep faces, hair, bodies, wardrobe, props, eyelines and screen direction consistent.`,
      input.previousSegmentId
        ? (isSheet
            ? `Continuation note (binding): ${sheetTag} is a 4x3 storyboard contact sheet of the last 1 second of the previous segment; under the H3 specification a contact sheet is forbidden as the <Picture 1> opening frame, so it is included only for motion inspection and the written prose is the authority for the opening state. Continue forward from the written end state without replaying the twelve cells, resetting to an earlier pose, or rendering a grid, white lines, split-screen collage or timestamps. Character identity comes only from <Subject N> defined by character reference images.`
            : 'Begin at the exact visible state of Image1; continue the same action without a new opening, pose reset, time jump, black frame or fade.')
        : '',
      input.continuesSinging ? 'One continuous shot across the segment boundary; preserve the ongoing action and motion phase.' : '',
      input.cues?.lines.some(line => line.continues_to_next) ? 'End in the ongoing action without an early transition or pose reset.' : '',
      prose.acting,
      'All timed lyrics belong to the lead vocal; lip-sync only that part. Background chorus, harmonies and ad-libs stay in Audio1 without additional mouth actions. Match the recorded delivery, cadence, pitch and phrasing; timestamps specify timing only.',
      ...prose.shots.map((shot, index) => `[Shot ${index + 1}]${index ? ` At ${cutTime(shot.start)},` : ''} ${shot.description}\n${compileMvVocalSchedule({ cues: input.cues, durationSeconds: input.durationSeconds, lyricLanguage: input.lyricLanguage, shotStart: shot.start, shotEnd: shot.end, singers })}`),
      'No extra people, identity drift, wardrobe swaps, subtitles, titles, watermarks or unmotivated cuts.',
    ]),
    section('overall_soundscape', ['N/A']),
    section('non_diegetic_music', ['Audio1 remains the complete original soundtrack, reused continuously for the entire segment. Strictly preserve its recorded vocals, melody, pitch, rhythm, instrumentation, mix and loudness; No re-singing, re-composition, pitch shifting or time stretching. No added music, speech, ambience, restart, fade or ending silence.']),
  ].join('\n\n');
  if (prompt.length > 7000) throw new AppError({ code: 'MV_PRODUCTION_BRIEF_TOO_LONG', message: 'MV 制作稿超过 7000 字符，请缩短本段分镜描述，未提交视频', status: 400 });
  return prompt;
}
