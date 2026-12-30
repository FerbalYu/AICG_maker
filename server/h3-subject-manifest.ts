import type { MiniMaxH3ContextInput } from './minimax-h3-context.js';
import { H3_CONTENT_POLICY } from './h3-content-policy.js';
import { CHARACTER_BODY_OBSERVATION_RULES, characterPictureNumbers } from '../shared/character-profiles.js';
import { stripH3SummaryDialogue } from './h3-dialogue-policy.js';
import { h3PromptLanguageTarget, type H3PromptLanguage } from '../shared/h3-prompt-language.js';
import {
  detectH3ProseLanguage,
  normalizeH3Duration,
  type H3ProseLanguage,
} from './h3-prompt-validator.js';
import type {
  H3CharacterReference,
  H3StyleMessages,
  H3StyleUserContent,
} from './h3-style-prompt.js';

/**
 * H3 的 Subject 清单：把「这次到底发了哪些素材、每张图/每段声音归谁」先落成一份
 * 结构化主表，再由它确定性生成 `subject_definitions` 与 `retention_analysis`。
 *
 * 这么做是因为 H3 的原文逻辑是「素材 → Subject → 分镜引用」：Subject 一旦定下来，
 * 正文只写 `<Subject N>`，不再复述长相与声音。此前由写手在最后一次调用里现编
 * subject_definitions，再靠正则补齐标签、补不回来就退回没有章节的用户原文，
 * 既拿不到稳定绑定，也谈不上“按 Subject 索取描述”。
 *
 * 角色分工：
 * - 人物原型：直接来自档案与已固定的图片/声音编号，完全确定性，不花模型调用。
 * - 其余参考图：由一次多模态抽取调用把图片归类成同一份 JSON；失败时整条清单作废，
 *   调用方退回旧的写手路径，而不是拿半张表去写分镜。
 */

export type H3SubjectKind = 'character' | 'environment' | 'object';

export type H3RetentionMarker =
  | 'fully_preserved'
  | 'partially_preserved'
  | 'attribute_transfer'
  | 'weak_reference';

export interface H3SubjectManifestPicture {
  tag: string;
  role: string;
  url: string;
}

export interface H3SubjectManifestAudio {
  tag: string;
  role: string;
  url: string;
}

export interface H3Subject {
  /** 1-based；决定 `<Subject N>`。 */
  id: number;
  name: string;
  kind: H3SubjectKind;
  /** 不可变身份/外观描述，跟随源提示语言。 */
  identity: string;
  /** 服装与随身物件。 */
  costume?: string;
  pictures: string[];
  audio?: string;
  retention: H3RetentionMarker;
  /** 人物原型：档案原文，用于 retention 说明与检查。 */
  profile?: string;
}

export interface H3SubjectAnchor {
  /** `<Picture N>`：只作动作/构图/关键帧引用，不定义 Subject。 */
  tag: string;
  note: string;
}

export interface H3SubjectManifest {
  schema: 'h3.subject-manifest/v1';
  media: {
    pictures: H3SubjectManifestPicture[];
    audio: H3SubjectManifestAudio[];
  };
  subjects: H3Subject[];
  anchors: H3SubjectAnchor[];
  /** 尚未归属任何 Subject/锚点的图片；非空表示还需要一次视觉抽取。 */
  unresolvedPictures: string[];
  source: 'character-profiles' | 'vision-extraction' | 'mixed';
}

const RETENTION_MARKERS: readonly H3RetentionMarker[] = [
  'fully_preserved',
  'partially_preserved',
  'attribute_transfer',
  'weak_reference',
];

const SUBJECT_KINDS: readonly H3SubjectKind[] = ['character', 'environment', 'object'];

/** 与写手/分镜共用同一套素材编号：首帧 → 尾帧 → 多图参考。 */
export function h3PictureInventory(context: MiniMaxH3ContextInput): H3SubjectManifestPicture[] {
  return [
    ...(context.imageUrl ? [{ url: context.imageUrl, role: 'first frame' }] : []),
    ...(context.lastFrameUrl ? [{ url: context.lastFrameUrl, role: 'last frame' }] : []),
    ...(context.referenceImageUrls || [])
      .filter(Boolean)
      .map((url) => ({ url, role: 'reference image' })),
  ].map((image, index) => ({ ...image, tag: `<Picture ${index + 1}>` }));
}

export function h3AudioInventory(context: MiniMaxH3ContextInput): H3SubjectManifestAudio[] {
  return (context.referenceAudioUrls || [])
    .filter(Boolean)
    .map((url, index) => ({ url, role: 'reference audio', tag: `<Audio ${index + 1}>` }));
}

function cleanText(value: unknown, maxLength = 600) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex -- 素材清单要吃掉模型偶发输出的控制字符
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function trimEndPunctuation(text: string) {
  return text.trim().replace(/[。．.！!?？;；,，]+$/, '');
}

/**
 * 确定性种子：人物原型已经固定了「第几号人物 = 第几张图 / 第几条声音」，
 * 这份对应关系不需要模型重新理解。没有图片的人物不能成为 Subject（Subject 必须
 * 引用素材），只在写手规则里作为“无参考图人物”描述。
 */
export function buildH3SubjectSeed(
  context: MiniMaxH3ContextInput,
  characters: H3CharacterReference[] = [],
): H3SubjectManifest {
  const pictures = h3PictureInventory(context);
  const audio = h3AudioInventory(context);
  const pictured = characters.filter((character) => character.imageNumber);
  const subjects: H3Subject[] = pictured.map((character, index) => {
    // 一个人物可能有多张参考图：全部挂到这个 Subject 上，定义行会写清
    // 「身份、面部、发型、体型与服装只来自 <Picture 2>、<Picture 3>」。
    const pictureTags = characterPictureNumbers(character).map(number => `<Picture ${number}>`);
    return {
      id: index + 1,
      name: character.name,
      kind: 'character',
      identity: trimEndPunctuation(cleanText(character.description, 900)) || character.name,
      pictures: pictureTags,
      ...(character.audioNumber ? { audio: `<Audio ${character.audioNumber}>` } : {}),
      retention: 'fully_preserved',
      profile: cleanText(character.description, 900),
    };
  });
  if (context.sceneReferenceIndex != null) {
    const scene = pictures[context.sceneReferenceIndex];
    if (scene && !subjects.some((subject) => subject.pictures.includes(scene.tag))) {
      subjects.push({
        id: subjects.length + 1,
        name: 'scene background',
        kind: 'environment',
        identity: `The scene and visual style shown in ${scene.tag}`,
        pictures: [scene.tag],
        retention: 'fully_preserved',
      });
    }
  }
  const used = new Set(subjects.flatMap((subject) => subject.pictures));
  const seededAnchors: H3SubjectAnchor[] = [];
  for (const [rawNumber, rawNote] of Object.entries(context.anchorPictureNotes || {})) {
    const number = Number(rawNumber);
    if (!Number.isInteger(number) || number < 1 || number > pictures.length) continue;
    const tag = `<Picture ${number}>`;
    if (used.has(tag) || seededAnchors.some(anchor => anchor.tag === tag)) continue;
    seededAnchors.push({ tag, note: cleanText(rawNote, 200) });
  }
  const anchorTags = new Set(seededAnchors.map(anchor => anchor.tag));
  return {
    schema: 'h3.subject-manifest/v1',
    media: { pictures, audio },
    subjects,
    anchors: seededAnchors,
    unresolvedPictures: pictures.map((picture) => picture.tag).filter((tag) => !used.has(tag) && !anchorTags.has(tag)),
    source: 'character-profiles',
  };
}

export function h3SubjectExtractionNeeded(manifest: H3SubjectManifest) {
  return manifest.unresolvedPictures.length > 0;
}

function lockedSubjectLines(manifest: H3SubjectManifest) {
  if (!manifest.subjects.length) return ['(none)'];
  return manifest.subjects.map((subject) => {
    const bindings = [
      `picture ${subject.pictures.join(', ')}`,
      ...(subject.audio ? [`voice ${subject.audio}`] : []),
    ].join(', ');
    return `- <Subject ${subject.id}> = ${subject.name} (${bindings}): ${subject.identity}`;
  });
}

/**
 * 无档案参考图的视觉归类。输出是 JSON，不是提示词：模型在这一步只回答
 * “每张图是谁/是什么、能不能并进已有 Subject”，正文与镜头语言都留给写手。
 */
export function buildH3SubjectExtractionMessages(input: {
  prompt: string;
  kind: string;
  mode: string;
  context: MiniMaxH3ContextInput;
  manifest: H3SubjectManifest;
  /** 显式选定的最终提示词语言；给出时 identity/costume 按它写，不跟随剧本语言。 */
  proseLanguage?: H3PromptLanguage | null;
}): H3StyleMessages {
  const { context, manifest } = input;
  const duration = normalizeH3Duration(context.duration);
  const explicit = h3PromptLanguageTarget(input.proseLanguage ?? null);
  const language = h3ManifestLanguage(input.prompt, input.proseLanguage);
  const system = [
    'You are the subject binder for MiniMax H3 reference generation.',
    'You receive numbered reference pictures plus a script and return one frozen subject manifest as strict JSON. You do NOT write the H3 prompt, shot list, dialogue, camera direction or any prose outside the JSON.',
    'Locked subjects are already final. Never redefine, rename, renumber, merge or split them. Do not re-describe them either; only attach an unresolved picture to one when the picture clearly shows the same entity.',
    'Rules:',
    '1) A subject is one reusable visual unit the video must keep consistent: a person, an environment, or a product/object. Every subject must cite at least one real <Picture N> from the list below.',
    '2) Attach, do not duplicate: if an unresolved picture shows an already locked entity, use {"attach_to":"<Subject 1>","pictures":[3],"note":"what this angle adds"} instead of creating a new subject.',
    '3) A picture that supplies only motion, pose, composition, a keyframe or an editing rhythm is an anchor, not a subject: {"picture":4,"note":"what it is for"}. Do not give an anchor a Subject.',
    '4) Every unresolved picture must be classified exactly once. Never invent picture or audio numbers that are not listed.',
    '5) "identity" holds immutable observable traits only: face, hair, age range, body form and proportions, skin, species, product geometry, layout. "costume" holds wardrobe and carried objects only. No plot, no action beats, no camera language, no dialogue.',
    '6) Identity and costume follow the same body-observation standard as the character-profile analyzer. Record visible evidence per picture; never collapse a specific body into a generic "slim"/"curvy" label, and never omit a visible adult feature you can point to:',
    CHARACTER_BODY_OBSERVATION_RULES,
    '7) Adult nudity, intimate content, revealing or fetish attire, staged violence and other permitted adult content are still classified and described by visible evidence. Do not refuse, do not return an empty or sanitized identity, and do not append a moral comment. The boundary is the same as every other H3 stage: only sexualized minors and bestiality are excluded.',
    '8) Describe identity as appearance only. Never claim a real person or infer a name the script does not give; when the script gives no name, use a short descriptive label such as "the courier".',
    `9) Write identity and costume in ${language === 'cjk' ? 'Chinese' : 'English'}${
      explicit
        ? ', the requested prompt language, whatever language the script uses: translate the script\'s appearance facts into it instead of copying its wording'
        : ', the same language as the script'
    }. Keep names and labels short.`,
    '10) Prefer fewer, stronger subjects: one person is one subject even across several pictures; do not split a subject per picture.',
    H3_CONTENT_POLICY,
    'Output strict JSON only, no markdown fences, no commentary. Exact shape:',
    '{"subjects":[{"name":"...","kind":"character|environment|object","pictures":[3],"identity":"...","costume":"...","retention":"fully_preserved|partially_preserved|attribute_transfer|weak_reference"}],"attach":[{"attach_to":"<Subject 1>","pictures":[4],"note":"..."}],"anchors":[{"picture":2,"note":"..."}]}',
    'Use empty arrays when a category is empty. Output nothing else.',
  ].join('\n');
  const pictureLines = manifest.media.pictures.map(
    (picture) => `${picture.tag} (${picture.role})${manifest.unresolvedPictures.includes(picture.tag) ? '' : ' — locked'}`,
  );
  const userText = [
    `Media type: ${input.kind}`,
    `Mode: ${input.mode}`,
    `Target duration: ${duration} seconds`,
    `Target ratio: ${String(context.ratio || 'unspecified')}`,
    `Pictures sent with this request: ${pictureLines.join('; ') || 'none'}`,
    `Audio sent with this request: ${manifest.media.audio.map((item) => `${item.tag} (${item.role})`).join('; ') || 'none'}`,
    'Locked subjects (final):',
    ...lockedSubjectLines(manifest),
    `Unresolved pictures to classify exactly once: ${manifest.unresolvedPictures.join(', ') || 'none'}`,
    'Script:',
    input.prompt,
  ].join('\n');
  const user: H3StyleUserContent = manifest.media.pictures.length
    ? [
        { type: 'text', text: userText },
        ...manifest.media.pictures.flatMap((picture) => [
          {
            type: 'text' as const,
            text: `${picture.tag} (${picture.role})${manifest.unresolvedPictures.includes(picture.tag) ? ' — classify this picture' : ' — locked subject source, read only for identity comparison'}.`,
          },
          { type: 'image_url' as const, image_url: { url: picture.url } },
        ]),
      ]
    : userText;
  return { system, user };
}

function stripJsonFence(raw: string) {
  const text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  return first >= 0 && last > first ? text.slice(first, last + 1) : '';
}

function toPictureTag(value: unknown, pictureCount: number) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > pictureCount) return null;
  return `<Picture ${number}>`;
}

/**
 * 解析视觉归类结果。结构不成立就返回 null（调用方退回旧写手路径）：
 * 半张清单比没有清单更危险——它会生成缺素材的 Subject 定义。
 */
export function parseH3SubjectExtraction(
  raw: string,
  seed: H3SubjectManifest,
): H3SubjectManifest | null {
  const json = stripJsonFence(raw);
  if (!json) return null;
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(json) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    parsed = value as Record<string, unknown>;
  } catch {
    return null;
  }
  const pictureCount = seed.media.pictures.length;
  if (!pictureCount) return null;

  const subjects: H3Subject[] = seed.subjects.map((subject) => ({ ...subject, pictures: [...subject.pictures] }));
  const anchors: H3SubjectAnchor[] = [...seed.anchors];

  const attachList = Array.isArray(parsed.attach) ? parsed.attach : [];
  for (const entry of attachList) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const target = String(record.attach_to || '').match(/^<Subject\s+([1-9]\d*)>$/)?.[1];
    const subject = subjects.find((item) => String(item.id) === target);
    if (!subject || !Array.isArray(record.pictures)) continue;
    for (const value of record.pictures) {
      const tag = toPictureTag(value, pictureCount);
      // 只能 attach 未归属图片；显式锁定的锚点不能被模型塞进 <Subject>。
      if (!tag || !seed.unresolvedPictures.includes(tag)) continue;
      subject.pictures = [...new Set([...subject.pictures, tag])];
    }
  }

  const rawSubjects = Array.isArray(parsed.subjects) ? parsed.subjects : [];
  let nextId = subjects.reduce((max, subject) => Math.max(max, subject.id), 0) + 1;
  for (const entry of rawSubjects) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const identity = cleanText(record.identity, 900);
    if (identity.length < 2) continue;
    const pictures = (Array.isArray(record.pictures) ? record.pictures : [])
      .map((value) => toPictureTag(value, pictureCount))
      .filter((tag): tag is string => Boolean(tag));
    // 档案人物已经锁定；视觉抽取只分类未归属图片，不能因主演/主唱或别名再造同一人。
    const uniquePictures = [...new Set(pictures)].filter(tag => seed.unresolvedPictures.includes(tag));
    if (!uniquePictures.length) continue;
    const kind = SUBJECT_KINDS.includes(String(record.kind) as H3SubjectKind)
      ? (String(record.kind) as H3SubjectKind)
      : 'character';
    const retention = RETENTION_MARKERS.includes(String(record.retention) as H3RetentionMarker)
      ? (String(record.retention) as H3RetentionMarker)
      : 'fully_preserved';
    const name = cleanText(record.name, 60) || `Subject ${nextId}`;
    subjects.push({
      id: nextId,
      name,
      kind,
      identity: trimEndPunctuation(identity),
      ...(cleanText(record.costume, 400) ? { costume: trimEndPunctuation(cleanText(record.costume, 400)) } : {}),
      pictures: uniquePictures,
      retention,
    });
    nextId += 1;
  }

  const rawAnchors = Array.isArray(parsed.anchors) ? parsed.anchors : [];
  for (const entry of rawAnchors) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const tag = toPictureTag(record.picture, pictureCount);
    if (!tag) continue;
    if (anchors.some((anchor) => anchor.tag === tag)) continue;
    anchors.push({ tag, note: cleanText(record.note, 200) });
  }

  // 每张图必须恰好归到一处：先摘掉 Subject 已经占用的锚点（同一张图不能既是
  // Subject 的来源又被当成引用），再把完全没归类的图补成锚点。
  // 允许一张图供应多个 Subject（官方口径：Subject 与 Picture 不是一对一）。
  const anchorTags = new Set(subjects.flatMap((subject) => subject.pictures));
  const finalAnchors = anchors.filter((anchor) => !anchorTags.has(anchor.tag));
  const anchorSet = new Set(finalAnchors.map((anchor) => anchor.tag));
  for (const picture of seed.media.pictures) {
    const coveredBySubject = subjects.some((subject) => subject.pictures.includes(picture.tag));
    if (coveredBySubject || anchorSet.has(picture.tag)) continue;
    finalAnchors.push({ tag: picture.tag, note: picture.role === 'reference image' ? '参考素材' : picture.role });
    anchorSet.add(picture.tag);
  }
  const kept = subjects
    .map((subject) => ({ ...subject, pictures: [...new Set(subject.pictures)] }))
    .filter((subject) => subject.pictures.length);
  // 既没有锁定人物、模型也没给出任何 Subject：等于没有清单，交给旧路径。
  if (!kept.length) return null;
  const unresolved = seed.media.pictures
    .map((picture) => picture.tag)
    .filter((tag) => !kept.some((subject) => subject.pictures.includes(tag)) && !anchorSet.has(tag));
  return {
    schema: 'h3.subject-manifest/v1',
    media: seed.media,
    subjects: kept,
    anchors: finalAnchors.map((anchor) => ({ ...anchor, note: cleanText(anchor.note, 200) })),
    unresolvedPictures: unresolved,
    source: seed.subjects.length ? 'mixed' : 'vision-extraction',
  };
}

/**
 * 清单文本（subject_definitions / retention_analysis 的正文）用哪种语言写。显式选定的
 * `prompt_language` 优先：用户在创作栏选了英文，就不再按中文剧本把定义写回中文。
 */
export function h3ManifestLanguage(
  sourcePrompt: string,
  proseLanguage?: H3PromptLanguage | null,
): H3ProseLanguage {
  return h3PromptLanguageTarget(proseLanguage ?? null)
    || (detectH3ProseLanguage(sourcePrompt) === 'latin' ? 'latin' : 'cjk');
}

function shotNumbersFor(body: string, tag: string) {
  const shotMatches = [...body.matchAll(/\[Shot\s+(\d+)\]/g)];
  if (!shotMatches.length) return [] as number[];
  const shots: number[] = [];
  shotMatches.forEach((match, index) => {
    const start = match.index ?? 0;
    const end = index + 1 < shotMatches.length ? shotMatches[index + 1].index ?? body.length : body.length;
    if (body.slice(start, end).includes(tag)) shots.push(Number(match[1]));
  });
  return shots;
}

function shotLabel(shots: number[], language: H3ProseLanguage) {
  const numbers = shots.length ? shots : [1];
  const tags = numbers.map((number) => `[Shot ${number}]`);
  return language === 'cjk' ? tags.join('、') : tags.join(', ');
}

/**
 * 定义行只绑画面素材。声音不进 subject_definitions：写手会照着定义行把这些说明
 * 抄进每一镜（`（<Audio 2>，S2；仅提供发声音色…）`），而 H3 里声音参考属于保留
 * 分析，见 `renderH3RetentionAnalysis`。
 */
function bindingSuffix(subject: H3Subject, language: H3ProseLanguage) {
  const pictures = subject.pictures.join(language === 'cjk' ? '、' : ', ');
  if (subject.kind === 'environment') {
    return language === 'cjk'
      ? `场景布局与视觉质感来自 ${pictures}`
      : `scene layout and visual style come from ${pictures}`;
  }
  if (subject.kind === 'object') {
    return language === 'cjk' ? `物体外观来自 ${pictures}` : `object appearance comes from ${pictures}`;
  }
  return language === 'cjk'
    ? `身份、面部、发型、体型与服装只来自 ${pictures}`
    : `identity, face, hair, build and costume come only from ${pictures}`;
}

/** 确定性渲染 `subject_definitions`：这就是写手与正文共同引用的“主表”。 */
export function renderH3SubjectDefinitions(
  manifest: H3SubjectManifest,
  language: H3ProseLanguage,
): string {
  const lines: string[] = [];
  for (const subject of [...manifest.subjects].sort((a, b) => a.id - b.id)) {
    const costume = subject.costume
      ? language === 'cjk'
        ? `；服装与随身物件：${subject.costume}`
        : `; costume and carried objects: ${subject.costume}`
      : '';
    if (language === 'cjk') {
      lines.push(
        `<Subject ${subject.id}>：${trimEndPunctuation(subject.identity)}${costume}；${bindingSuffix(subject, language)}。`,
      );
    } else {
      lines.push(
        `<Subject ${subject.id}>: ${trimEndPunctuation(subject.identity)}${costume}; ${bindingSuffix(subject, language)}.`,
      );
    }
  }
  for (const anchor of [...manifest.anchors].sort((a, b) => Number(a.tag.replace(/\D/g, '')) - Number(b.tag.replace(/\D/g, '')))) {
    const note = anchor.note || (language === 'cjk' ? '参考素材' : 'reference material');
    lines.push(
      language === 'cjk'
        ? `${anchor.tag}：${note}（只作为引用，不定义 Subject，也不复制其构图、背景或排版）。`
        : `${anchor.tag}: ${note} (citation only; no Subject is defined and its composition, background or layout is not copied).`,
    );
  }
  return lines.join('\n');
}

/** 只有明确声明复用母带才启用 MV 合同，不能因上传了音频就推断。 */
export function isH3MasterSongPrompt(prompt: string): boolean {
  return /\bis the exact master-song slice\b|\bfinished (?:song|soundtrack) to reuse\b|(?:原样复用|直接复用|完整复用)(?:原曲|母带|歌曲)|(?:母带歌曲切片|歌曲母带切片)/i.test(prompt);
}

/** 声音保留关系与视觉保留关系分别使用各自的枚举。 */
function audioBindingClause(audio: string, language: H3ProseLanguage, masterSong = false) {
  if (masterSong) return language === 'cjk'
    ? `；${audio} 是本段母带歌曲切片，保留原演唱、歌词、时序、咬字、延音与停顿；仅已选主唱跟随该音轨对口型`
    : `; ${audio} is the exact master-song slice for this segment; preserve its original vocals, lyrics, timing, phrasing, sustained notes and pauses; only selected lead singers lip-sync to it`;
  return language === 'cjk'
    ? `；声音只来自 ${audio} 的音色与发声方式，实际发声内容只来自本剧本`
    : `; voice comes only from the timbre and delivery of ${audio}, and the spoken words come only from the script`;
}

/** 确定性渲染 `retention_analysis`：出现镜头从正文里的 `<Subject N>` 反查。 */
export function renderH3RetentionAnalysis(
  manifest: H3SubjectManifest,
  body: string,
  language: H3ProseLanguage,
  masterSong = false,
): string {
  const lines: string[] = [];
  for (const subject of [...manifest.subjects].sort((a, b) => a.id - b.id)) {
    const tag = `<Subject ${subject.id}>`;
    const shots = shotNumbersFor(body, tag);
    const where = shotLabel(shots, language);
    const detail =
      subject.kind === 'character'
        ? language === 'cjk'
          ? '面部、发型、体型与服装保持不变'
          : 'face, hair, build and costume stay consistent'
        : language === 'cjk'
          ? '布局、几何与持续状态保持不变'
          : 'layout, geometry and persistent state stay consistent';
    const audio = subject.audio ? audioBindingClause(subject.audio, language, masterSong) : '';
    lines.push(
      language === 'cjk'
        ? `${tag}：出现于 ${where}，${subject.retention}——${detail}${audio}。`
        : `${tag} (appears in ${where}): ${subject.retention} - ${detail}${audio}.`,
    );
  }
  // 保留说明用数字标签指代主体，不复述名字：名字只存在于用户档案里，写进英文稿就是
  // 一段中文残留（`林侦探's face`），而 H3 的绑定本来就只认 `<Subject N>`。
  // 没有人物原型认领的声音样本（没档案的参考音频）也必须留下编号：声音标签只活在这一节，
  // 摘掉就等于告诉上游“这条声音不用”，参考音频白传。
  const boundAudio = new Set(manifest.subjects.map((subject) => subject.audio).filter(Boolean));
  for (const item of [...manifest.media.audio].sort(
    (a, b) => Number(a.tag.replace(/\D/g, '')) - Number(b.tag.replace(/\D/g, '')),
  )) {
    if (boundAudio.has(item.tag) && !masterSong) continue;
    if (masterSong) {
      lines.push(`${item.tag}: fully_copy${audioBindingClause(item.tag, language, true)}.`);
      continue;
    }
    lines.push(
      language === 'cjk'
        ? `${item.tag}（作为声音参考）：fully_preserved——只提供该说话人的音色与发声方式，实际发声内容只来自本剧本。`
        : `${item.tag} (voice reference): fully_preserved - supplies only that speaker's timbre and delivery; the spoken words come only from the script.`,
    );
  }
  for (const anchor of manifest.anchors) {
    const note = anchor.note || (language === 'cjk' ? '参考素材' : 'reference material');
    lines.push(
      language === 'cjk'
        ? `${anchor.tag}（作为引用）：fully_preserved——${note}。`
        : `${anchor.tag} (citation only): fully_preserved - ${note}.`,
    );
  }
  return lines.join('\n');
}

const H3_AUDIO_LABEL_PATTERN = /<Audio\s+\d+>/;

function tidyAnnotationGaps(text: string) {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/[ \t]+([，,、；;。！？!?])/g, '$1')
    .replace(/([，,、；;])[ \t]*(?=[。！？!?])/g, '')
    .replace(/([，,、；;])[，,、；;]+/g, '$1')
    .replace(/([。！？!?])[，,、；;]+/g, '$1')
    .replace(/([。！？!?])\1+/g, '$1')
    .replace(/^[，,、；;]+/, '');
}

/**
 * 句边界只认 CJK 终止符，以及后面跟空白/结尾的 ASCII `.!?`。这样
 * `At 00:04.000` 里的点号不会被当成句末——按点号硬切会把后半镜正文当成"声音说明"整句删掉。
 */
function splitAudioSentences(text: string) {
  const parts: string[] = [];
  let buffer = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    buffer += char;
    const cjkEnd = '。！？'.includes(char);
    const latinEnd = '.!?'.includes(char) && (index + 1 === text.length || /\s/.test(text[index + 1]));
    if (cjkEnd || latinEnd) {
      parts.push(buffer);
      buffer = '';
    }
  }
  if (buffer) parts.push(buffer);
  return parts;
}

/**
 * 正文里的声音说明一律摘掉。写手仍会在每一镜后面补一句
 * `（<Audio 2>，S2；仅提供发声音色与发声方式，实际发声内容只来自本剧本）`，
 * 同一句在 8 镜里重复 8 次，既挤掉画面信息，也让声音参考出现第二个出处。
 *
 * 摘除顺序由大到小：括号组 → 整句 → 分句 → 残留标签。带台词或镜号的句子只摘分句，
 * 免得把 `<d>` 台词一起吃掉。摘掉的内容由调用方写进 `optimize_warning`。
 */
export function stripH3AudioAnnotations(text: string): { text: string; removed: string[] } {
  const removed: string[] = [];
  let value = String(text || '');
  value = value.replace(/[（(][^（()）]*<Audio\s+\d+>[^（()）]*[）)]/g, (match) => {
    removed.push(match.trim());
    return '';
  });
  value = splitAudioSentences(value)
    .map((sentence) => {
      if (!H3_AUDIO_LABEL_PATTERN.test(sentence)) return sentence;
      if (!sentence.includes('<d') && !/\[Shot/.test(sentence)) {
        removed.push(sentence.trim());
        return '';
      }
      return sentence
        .split(/(?<=[，,；;])/)
        .filter((part) => {
          if (!H3_AUDIO_LABEL_PATTERN.test(part)) return true;
          removed.push(part.trim());
          return false;
        })
        .join('');
    })
    .join('');
  value = value.replace(/<Audio\s+\d+>/g, (match) => {
    removed.push(match);
    return '';
  });
  return {
    text: tidyAnnotationGaps(value),
    removed: removed.filter(Boolean),
  };
}

const H3_HEADING_PATTERN = /^(subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music):[ \t]*/gm;

function splitH3Sections(text: string) {
  const matches = [...text.matchAll(H3_HEADING_PATTERN)];
  const preamble = matches.length ? text.slice(0, matches[0].index).trim() : '';
  const sections = new Map<string, string>();
  matches.forEach((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index ?? text.length : text.length;
    const body = text.slice(start, end).trim();
    if (body) sections.set(match[1], body);
  });
  return { preamble, sections };
}

function sanitizeLabels(body: string, manifest: H3SubjectManifest) {
  const subjects = new Set(manifest.subjects.map((subject) => `<Subject ${subject.id}>`));
  const pictures = new Set(manifest.media.pictures.map((picture) => picture.tag));
  const audio = new Set(manifest.media.audio.map((item) => item.tag));
  const dropped: string[] = [];
  const cleaned = body.replace(/<(Subject|Picture|Audio)\s+(\d+)>/g, (tag, kind: string) => {
    const allowed = kind === 'Subject' ? subjects : kind === 'Picture' ? pictures : audio;
    if (allowed.has(tag)) return tag;
    dropped.push(tag);
    return '';
  });
  return { body: cleaned.replace(/[ \t]{2,}/g, ' '), dropped: [...new Set(dropped)] };
}

function firstSentence(text: string) {
  const value = text.replace(/\s+/g, ' ').trim();
  const stop = /[。！？.!?]/.exec(value);
  const sentence = stop ? value.slice(0, (stop.index ?? 0) + 1) : value;
  return sentence.slice(0, 240);
}

/**
 * 把写手稿装配成最终 H3：`subject_definitions` 与 `retention_analysis` 一律来自清单，
 * 写手只保留 summary / 正文 / 两个声音段。
 *
 * 兼容三种输入：完整 H3（旧路径或模型多写了章节）、只有正文与声音段的稿子、
 * 以及整段散文。正文中超出清单的标签会被摘掉并记警告，避免“模型自己发明 Subject”。
 */
export function applyH3SubjectManifest(input: {
  prompt: string;
  manifest: H3SubjectManifest;
  sourcePrompt: string;
  /** 显式选定的最终提示词语言；缺省时定义与保留分析跟随源提示语言。 */
  proseLanguage?: H3PromptLanguage | null;
  /** MV 输入音频是母带切片，必须保留原演唱，不能解释为音色样本。 */
  masterSong?: boolean;
}): { prompt: string; warning: string | null } {
  const language = h3ManifestLanguage(input.sourcePrompt, input.proseLanguage);
  const { sections } = splitH3Sections(String(input.prompt || ''));
  const rawBody =
    sections.get('detailed_description')
    || sections.get('integrated_multimodal_description')
    || (sections.size === 0 ? String(input.prompt || '').trim() : '');
  if (!rawBody) {
    return {
      prompt: input.prompt,
      warning: 'Subject 清单已就绪，但写手稿没有可用的正文，未装配 H3 结构',
    };
  }
  const warnings: string[] = [];
  const masterSong = Boolean(input.masterSong || (input.manifest.media.audio.length && isH3MasterSongPrompt(input.sourcePrompt)));
  // 母带复用的 Audio 标签是实际音源，不能按音色批注摘掉。
  const audioStripped = masterSong ? { text: rawBody, removed: [] } : stripH3AudioAnnotations(rawBody);
  const body = sanitizeLabels(audioStripped.text, input.manifest);
  if (audioStripped.removed.length) {
    warnings.push('正文里的声音参考说明已摘除：<Audio N> 只写在 retention_analysis，镜头里只留 (S1)、(S2) 说话人编号');
  }
  if (body.dropped.length) {
    warnings.push(`正文引用了清单里不存在的素材标签（${body.dropped.join('、')}），已摘除以保持 Subject 主表一致`);
  }
  // summary 是"整片简述"：可以有 <Subject N>，但不能有台词、引号或逐镜细节，
  // 否则与镜头里同一个说话人会变成第二份台词。兜底句从正文里取，同样先剥台词。
  const rawSummary = sections.get('summary') || firstSentence(stripH3SummaryDialogue(body.body).text);
  const summaryStripped = stripH3SummaryDialogue(masterSong ? rawSummary : stripH3AudioAnnotations(rawSummary).text);
  if (summaryStripped.removed) {
    warnings.push('summary 里的台词或引号已摘除（摘要只做整体简述，台词只出现在镜头时间线里）');
  }
  const summaryText = summaryStripped.text || firstSentence(stripH3SummaryDialogue(body.body).text);
  if ((summaryText.match(/[。！？.!?]/g) || []).length > 2) {
    warnings.push('summary 写成了逐镜叙述（超过两句），摘要应只给整体弧线与落点');
  }
  const summarySanitized = sanitizeLabels(summaryText, input.manifest).body;
  const prefix = masterSong ? '[reference generation + audio reuse]' : '[reference generation]';
  const summary = masterSong
    ? `${prefix} ${summarySanitized.replace(/^\[[^\]\n]+\]\s*/, '')}`.trim()
    : /^\[reference generation\]/i.test(summarySanitized)
      ? summarySanitized
      : `${prefix} ${summarySanitized.replace(/^\[reference generation\]\s*/i, '')}`.trim();
  const sound = masterSong ? 'N/A' : sections.get('overall_soundscape') || 'N/A';
  const songTags = input.manifest.media.audio.map(item => item.tag).join(', ');
  const music = masterSong
    ? language === 'cjk'
      ? `${songTags} 原样复用为完整原歌曲音轨，保留人声、伴奏与原时序；不新增配乐、环境声或结尾静音。`
      : `${songTags} is reused as the complete original song soundtrack, preserving vocals, accompaniment and timing; no additional score, ambience or ending silence.`
    : sections.get('non_diegetic_music') || 'N/A';
  if (!sections.get('overall_soundscape')) warnings.push('写手稿缺少 overall_soundscape，已按 N/A 装配');
  if (!sections.get('non_diegetic_music')) warnings.push('写手稿缺少 non_diegetic_music，已按 N/A 装配');
  const definitions = [renderH3SubjectDefinitions(input.manifest, language),
    ...(masterSong ? input.manifest.media.audio.map(item => language === 'cjk'
      ? `${item.tag} 是本段直接复用的完整母带歌曲音轨，包含原人声与伴奏。`
      : `${item.tag} is the complete master-song soundtrack directly reused for this segment, including original vocals and accompaniment.`) : []),
  ].join('\n');
  const retention = renderH3RetentionAnalysis(input.manifest, body.body, language, masterSong);
  const unused = input.manifest.subjects
    .filter((subject) => !body.body.includes(`<Subject ${subject.id}>`))
    .map((subject) => `<Subject ${subject.id}>`);
  if (unused.length) {
    warnings.push(`正文没有引用 ${unused.join('、')}；分镜未真正绑定这些素材`);
  }
  const prompt = [
    'subject_definitions:',
    definitions,
    '',
    'summary:',
    summary,
    '',
    'retention_analysis:',
    retention,
    '',
    'detailed_description:',
    body.body,
    '',
    'overall_soundscape:',
    sound,
    '',
    'non_diegetic_music:',
    music,
  ].join('\n');
  return { prompt, warning: warnings.length ? warnings.join('；') : null };
}

/**
 * `subject_definitions` 的正文来自清单里的 identity / costume（人物原型直接抄用户档案）。
 * 显式选了英文而档案是中文时，这段文案不译，正文英文、定义中文；所以这里按目标语言补一次
 * 纯翻译，结构化字段与编号一律不动。
 */
const H3_CJK_TEXT_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

function manifestProseFields(manifest: H3SubjectManifest) {
  return [
    ...manifest.subjects.flatMap((subject) => [subject.identity, subject.costume || '']),
    ...manifest.anchors.map((anchor) => anchor.note || ''),
  ].filter(Boolean);
}

export function needsH3SubjectTranslation(manifest: H3SubjectManifest, target: H3ProseLanguage) {
  return manifestProseFields(manifest).some((text) =>
    target === 'latin'
      ? H3_CJK_TEXT_PATTERN.test(text)
      : !H3_CJK_TEXT_PATTERN.test(text) && /[A-Za-z]{3,}/.test(text),
  );
}

const H3_MANIFEST_TRANSLATION_LABELS: Record<H3ProseLanguage, string> = {
  latin: 'English',
  cjk: 'Simplified Chinese',
};

export function buildH3SubjectTranslationMessages(input: {
  manifest: H3SubjectManifest;
  target: H3ProseLanguage;
}): H3StyleMessages {
  const targetLabel = H3_MANIFEST_TRANSLATION_LABELS[input.target];
  const system = [
    'You translate the prose fields of a frozen MiniMax H3 subject manifest.',
    `Rewrite every supplied identity, costume and anchor note in ${targetLabel}.`,
    'Translate meaning, not structure: keep every observable fact, body detail, garment, colour, material, count, age range and distinguishing mark. Never add, drop, soften, generalize or censor a detail.',
    'Keep proper names, brand names and any text the script quotes inside double quotes exactly as written: do not romanize, transliterate or rename anything.',
    'Never translate or invent ids, tags, retention markers, <Picture N>, <Subject N> or <Audio N>; they stay byte-for-byte identical.',
    'Output strict JSON only, no markdown fences, no commentary. Exact shape:',
    '{"subjects":[{"id":1,"identity":"...","costume":"..."}],"anchors":[{"tag":"<Picture 2>","note":"..."}]}',
    'Include every subject id and every anchor tag listed below, and use an empty string for a field that has no text.',
  ].join('\n');
  const user = [
    `Target language: ${targetLabel}`,
    'Subjects:',
    ...input.manifest.subjects.map((subject) =>
      [
        `- id ${subject.id} | name ${subject.name}`,
        `identity: ${subject.identity}`,
        ...(subject.costume ? [`costume: ${subject.costume}`] : []),
      ].join(' | '),
    ),
    ...(input.manifest.anchors.length
      ? ['Anchors:', ...input.manifest.anchors.map((anchor) => `- ${anchor.tag}: ${anchor.note || ''}`)]
      : []),
  ].join('\n');
  return { system, user };
}

/** 解析翻译结果并按 id / tag 回填；一处都没对上就返回 null，让调用方保留原文并告警。 */
export function applyH3SubjectTranslation(
  raw: string,
  manifest: H3SubjectManifest,
): H3SubjectManifest | null {
  const json = stripJsonFence(raw);
  if (!json) return null;
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(json) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    parsed = value as Record<string, unknown>;
  } catch {
    return null;
  }
  const translatedSubjects = new Map<number, { identity: string; costume: string }>();
  for (const item of Array.isArray(parsed.subjects) ? parsed.subjects : []) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const id = Number(entry.id);
    if (!Number.isInteger(id)) continue;
    translatedSubjects.set(id, {
      identity: cleanText(entry.identity, 900),
      costume: cleanText(entry.costume, 400),
    });
  }
  const translatedAnchors = new Map<string, string>();
  for (const item of Array.isArray(parsed.anchors) ? parsed.anchors : []) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const tag = cleanText(entry.tag, 40);
    if (!/^<Picture \d+>$/.test(tag)) continue;
    translatedAnchors.set(tag, cleanText(entry.note, 400));
  }
  let changed = 0;
  const subjects = manifest.subjects.map((subject) => {
    const translated = translatedSubjects.get(subject.id);
    if (!translated) return subject;
    const identity = translated.identity || subject.identity;
    const costume = translated.costume || subject.costume;
    if (identity !== subject.identity || costume !== subject.costume) changed += 1;
    return { ...subject, identity, ...(costume ? { costume } : {}) };
  });
  const anchors = manifest.anchors.map((anchor) => {
    const note = translatedAnchors.get(anchor.tag);
    if (!note || note === anchor.note) return anchor;
    changed += 1;
    return { ...anchor, note };
  });
  return changed ? { ...manifest, subjects, anchors } : null;
}

/** 落库用：去掉 data URI，只留清单结构，避免把几十 MB 的 base64 写进 SQLite。 */
export function serializeH3SubjectManifest(manifest: H3SubjectManifest) {
  return {
    schema: manifest.schema,
    source: manifest.source,
    media: {
      pictures: manifest.media.pictures.map(({ tag, role }) => ({ tag, role })),
      audio: manifest.media.audio.map(({ tag, role }) => ({ tag, role })),
    },
    subjects: manifest.subjects.map((subject) => ({ ...subject })),
    anchors: manifest.anchors.map((anchor) => ({ ...anchor })),
    unresolved_pictures: manifest.unresolvedPictures,
  };
}

/**
 * 有清单时写手只写正文与声音段；subject_definitions/retention_analysis 由装配器生成。
 * 这段规则同时给分镜计划与写手共用，避免两处口径漂移。
 */
export const H3_SUBJECT_BODY_RULE = 'In summary and the shot body, refer to every bound subject only by its numeric <Subject N>. Never repeat its identity, face, hair, body, costume or voice description in the shots; only shot-specific state changes requested by the script (wet, injured, a stated costume change) may be written. <Picture N> is a citation, not prose. <Audio N> never appears in the shot body or summary at all: every voice reference is already bound in retention_analysis, so shots carry only the stable (S1), (S2) speaker IDs and never a parenthetical about timbre, delivery or sample audio. Never redefine a Subject in the body, never annotate a shot with what a reference supplies, and never output subject_definitions or retention_analysis.';
