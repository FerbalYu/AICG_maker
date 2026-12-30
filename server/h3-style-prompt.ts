import type { MiniMaxH3ContextInput } from './minimax-h3-context.js';
import { CHAT_MAX_TOKENS } from './chat-budget.js';
import { normalizePictureAliases } from './prompt-relations.js';
import { SCENE_MOTION_POLICY } from './scene-motion-policy.js';
import { COMBAT_CRAFT_RULES } from './combat-craft.js';
import { H3_SCREEN_TIME_POLICY } from './h3-screen-time.js';
import { H3_CONTENT_POLICY } from './h3-content-policy.js';
import { H3_EXPRESSION_ACTION_RULE_EN, H3_EXPRESSION_PLAN_NOTE_EN, H3_EXPRESSION_REPAIR_NOTE_EN, H3_EXPRESSION_RULE_EN, H3_SPEECH_TONE_RULE_EN, H3_SPEECH_TONE_SONG_NOTE_EN } from './h3-expression.js';
import type { CompiledDirectingMethod } from './directing-method.js';
import type { H3PromptLanguage } from '../shared/h3-prompt-language.js';
import { characterPictureNumbers } from '../shared/character-profiles.js';
import {
  renderH3SubjectDefinitions,
  isH3MasterSongPrompt,
  h3ManifestLanguage,
  H3_SUBJECT_BODY_RULE,
  type H3SubjectManifest,
} from './h3-subject-manifest.js';
import {
  getH3PromptScenario,
  getH3SectionOrder,
  normalizeH3Duration,
  type H3ProseLanguage,
  h3ProseBodyRange,
} from './h3-prompt-validator.js';

/**
 * 散文语言规则。机器可读 token 永远英文，这一段只管散文（正文 + 两个声音节）。
 * `auto` 的文案是原来的默认行为，`en` / `zh` 是用户在创作栏显式选的语言：写手、
 * 分镜计划与语言守卫三处同时按它走，第一次就写对，不再靠事后重写纠偏。
 */
export function h3ProseLanguageRule(choice: H3PromptLanguage | null | undefined): string {
  // 台词与画面内可见文字的保护句对 en / zh 必须逐字相同：切换散文语言只改“描述”，
  // 一旦被读成“整篇翻译”，<d> 里的台词和最上的 [Language] 标签会一起被译掉——那是最
  // 不该动的东西。确定性兜底在 h3-dialogue-policy（台词与标签按剧本恢复），但提示词这
  // 一层不能先把模型往错的方向推。
  const dialogueProtection = 'This covers descriptive prose only. Dialogue and lyrics inside language-tagged <d> blocks keep their original words, their original language and their original [Language] tag; text visibly present in the scene inside English double quotes keeps its original text. Never translate, transliterate, romanize, re-tag or "localize" either of them to match the prose language — that preservation always outranks this instruction.';
  if (choice === 'en') {
    return `Write all descriptive prose — visual, action, camera, lighting and sound, including the overall_soundscape and non_diegetic_music bodies — in English regardless of which language the source prompt uses: translate the source description into English instead of carrying its wording over. ${dialogueProtection}`;
  }
  if (choice === 'zh') {
    return `Write all descriptive prose — visual, action, camera, lighting and sound, including the overall_soundscape and non_diegetic_music bodies — in Simplified Chinese regardless of which language the source prompt uses: translate the source description into Chinese instead of carrying its English wording over. ${dialogueProtection}`;
  }
  return 'Write all descriptive prose — visual, action, camera, lighting and sound, including the overall_soundscape and non_diegetic_music bodies — in the same language as the original user prompt. Do not translate Chinese prose into English or English prose into Chinese: the H3 format is the contract, not the language. When the source prompt mixes languages, follow the language that carries the shot and action description, not the language of stray medium keywords, and never translate that description wholesale.';
}

export type H3StyleUserContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;

export interface H3StyleMessages {
  system: string;
  user: H3StyleUserContent;
}

/**
 * 人物原型在选择时就已经固定了「谁在第几个 <Picture N> / <Audio N>」。
 * 编号来自实际发送数组，不能被写手重排或改写，所以身份事实以结构化字段交给
 * 优化器，而不是只留在原始提示词的中文段落里。
 */
export interface H3CharacterReference {
  name: string;
  description: string;
  imageNumber?: number;
  /** 该人物占用的全部参考图编号（主视角在前）；只有一张时与 imageNumber 相同。 */
  imageNumbers?: number[];
  audioNumber?: number;
}

/** 旧任务与确定性回退仍带这段附录；进入 H3 编译时，资料由 characters 单独提供。 */
export function h3CharacterScript(prompt: string, characters: H3CharacterReference[] = []) {
  if (!characters.length) return prompt.trim();
  return prompt.split('\n\n人物原型与本次素材对应关系（以此处实际编号为准）：')[0].trim();
}

/** 分镜使用可读的完整代号；同名人物附编号，避免替换时合并身份。 */
export function h3CharacterAlias(character: H3CharacterReference, index: number, characters: H3CharacterReference[]) {
  const suffix = characters.filter(item => item.name === character.name).length > 1 ? `#${index + 1}` : '';
  return `[@${character.name}${suffix}]`;
}

/** 编译边界只替换约定代号，不替换普通人名，也不改写对白原文。 */
export function resolveH3CharacterAliases(prompt: string, characters: H3CharacterReference[] = []) {
  return prompt.split(/(<d>[\s\S]*?<\/d>)/g).map(part => {
    if (part.startsWith('<d>')) return part;
    return characters.reduce((text, character, index) => text.split(h3CharacterAlias(character, index, characters))
      .join(character.imageNumber ? `<Subject ${index + 1}>` : character.name), part);
  }).join('');
}

/** 固定主体编号与素材编号独立：正文必须引用主体，而不只是把图片标签放进头部。 */
export function h3CharacterBindingProblems(prompt: string, characters: H3CharacterReference[]) {
  const problems: string[] = [];
  const definitions = prompt.match(/^subject_definitions:[ \t]*([\s\S]*?)(?=^summary:)/m)?.[1] || '';
  const range = h3ProseBodyRange(prompt);
  const body = range ? prompt.slice(range.start, range.end) : '';
  const shotBody = body.includes('[Shot 1]') ? body.slice(body.indexOf('[Shot 1]')) : '';
  const unresolvedAliases = prompt.replace(/<d>[\s\S]*?<\/d>/g, '').match(/\[@[^\]\r\n]+\]/g) || [];
  if (unresolvedAliases.length) problems.push(`Unresolved character aliases in H3 output: ${[...new Set(unresolvedAliases)].join(', ')}`);
  characters.forEach((character, index) => {
    if (!character.imageNumber) return;
    const subject = `<Subject ${index + 1}>`;
    const definition = definitions.split(subject)[1]?.split(/<Subject\s+\d+>/)[0] || '';
    if (!definition.includes(`<Picture ${character.imageNumber}>`)) {
      problems.push(`${subject} (${character.name}) must be defined with <Picture ${character.imageNumber}>`);
    }
    if (!shotBody.includes(subject)) problems.push(`${subject} (${character.name}) is not referenced in the shot body`);
    const profile = character.description.trim().replace(/[。.!！?？;；]+$/, '');
    // 短特征可能自然出现在动作里；这里只拦整段档案的逐字复制。
    if (profile.length >= 40 && body.includes(profile)) {
      problems.push(`${character.name}'s full profile is duplicated in the shot body; keep it only in subject_definitions`);
    }
  });
  return problems;
}

export const H3_CHARACTER_BODY_RULE = 'For pictured characters, keep full profiles only in subject_definitions. In the shot body, identify each pictured character with its assigned numeric <Subject N>; names may accompany that label but never replace it. Do not copy profile biographies, native-language notes or appearance inventories into shots. Preserve shot-specific costume changes, expressions, physical states and actions.';

/** 人物绑定是硬事实：写手必须把每个已绑定标签落进 H3 结构里，不能再附一段说明。 */
export function characterRuleLines(characters: H3CharacterReference[]) {
  if (!characters.length) return [];
  const labels = characters.flatMap((character) => [
    ...characterPictureNumbers(character).map(number => `<Picture ${number}>`),
    ...(character.audioNumber ? [`<Audio ${character.audioNumber}>`] : []),
  ]);
  return [
    'Supplied character references (authoritative; the numbering is already fixed and must not be reassigned):',
    ...characterFactLines(characters),
    'Character-binding rules:',
    `1) Define every pictured character above with its assigned numeric <Subject N> in subject_definitions, citing that character's exact picture label. A character's identity, face, hair, build and costume description belongs only inside that definition. Never invent, renumber, merge or split these labels to fit the shots.`,
    H3_CHARACTER_BODY_RULE,
    'Internal [@character name] aliases are planning symbols. Compile them to the assigned numeric Subject tags; never output an internal alias in the final shot prose.',
    '2) Give each assigned <Subject N> its own retention_analysis line with fully_preserved and a short preservation explanation naming the character. A Picture used only as its source citation needs no separate retention line. A label that appears nowhere else in the output is a failure.',
    `3) Every one of these labels must appear somewhere in the output: ${labels.join(', ')}. Keep them machine-readable: <Picture N> is a citation inside the definition, and <Audio N> belongs on that character's own retention_analysis line — never inside a shot.`,
    '4) A character <Audio N> supplies only that speaker\'s timbre and delivery. Its sample words, background sound and music are never reused; the words come only from the user script. Write that single sentence once, on the character\'s retention_analysis line, and name the stable (S1), (S2) speaker ID it belongs to. Shots carry only the speaker ID: never put <Audio N>, a timbre note, a delivery note or a reference parenthetical inside shot text.',
    '5) Write the character facts into the H3 sections themselves. Never append a separate appendix, glossary, binding list, or a copied/translated version of the binding text after the last section, and never restate the binding as a standalone paragraph.',
    ...(characters.some((character) => !character.imageNumber)
      ? ['6) A character above without a picture label has no reference image: describe that character from its description inside the shot prose and do not invent a <Picture N> for it.']
      : []),
  ];
}

function characterFactLines(characters: H3CharacterReference[]) {
  return characters.map((character, index) => {
    const pictureNumbers = characterPictureNumbers(character);
    const bindings = [
      pictureNumbers.length ? `picture ${pictureNumbers.map(number => `<Picture ${number}>`).join(', ')}` : 'no reference picture',
      character.audioNumber ? `voice sample <Audio ${character.audioNumber}>` : 'no voice sample',
    ].join(', ');
    return `- ${h3CharacterAlias(character, index, characters)} = ${character.name}${character.imageNumber ? ` = <Subject ${index + 1}>` : ''} (${bindings}): ${character.description}`;
  });
}

/**
 * H3 写手 / 格式修复 / 语言修复的输出预算。
 *
 * 输出语言跟随源提示语言，而中文散文比英文更费 token（实测 cl100k 约 1.85 倍、
 * o200k 约 1.28 倍）。按语言分别标定只解决「够不够」，而推理模型的思考与正文抢同
 * 一份额度，标定得再细也会被思考吃掉——所以这里和其余 Chat 调用一样取上游上限，
 * 语言差异不再需要单独给额度。函数保留：调用方按语言语义取预算，换模型或改上限
 * 时只改 `CHAT_MAX_TOKENS` 一处。
 */
export function h3StyleMaxTokens(_prompt?: string, _targetProseLanguage?: H3ProseLanguage) {
  return CHAT_MAX_TOKENS;
}

/**
 * 模型偶尔不写稿，只回一句「这一条我无法撰写。」。拒答不是提示词：既不能当格式修复的
 * 底稿，也不能交给视频模型，所以识别出来后由调用方原地重试一次。
 *
 * 只认这句中文拒答。正式稿一定带 H3 章节或镜头标记，剧本里恰好写了这句话时不会被误判。
 */
const H3_REFUSAL_PATTERN = /这一条我无法撰写|这条我无法撰写|我无法撰写(?:这一条|这条)/;
const H3_PROMPT_STRUCTURE_PATTERN =
  /subject_definitions\s*[:：]|detailed_description\s*[:：]|integrated_multimodal_description\s*[:：]|\[Shot\s+\d+\]/;

export function isH3RefusalOutput(text: string) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  return H3_REFUSAL_PATTERN.test(trimmed) && !H3_PROMPT_STRUCTURE_PATTERN.test(trimmed);
}

/**
 * 语言修复：只改散文语言，结构、标签、时间码、对白一律原样保留。写手的语言规则是软
 * 指令，实测会整篇飘成英文（见 checkH3ProseLanguage 的依据注释），所以命中语言守卫
 * 后由这里给一次定向重写的机会。
 */
export function buildH3LanguageRepairMessages(input: {
  prompt: string;
  kind: string;
  mode: string;
  context: MiniMaxH3ContextInput;
  target: H3ProseLanguage;
  styleSentence?: string | null;
  characters?: H3CharacterReference[] | null;
}): H3StyleMessages {
  const scenario = getH3PromptScenario(input.context);
  const characters = (input.characters || []).filter(Boolean);
  const targetLabel =
    input.target === 'cjk'
      ? 'Chinese, keeping the same Chinese script (Simplified or Traditional) that the source prompt uses'
      : 'English';
  const styleSentence = String(input.styleSentence || '').trim();
  const system = [
    'You are a strict MiniMax H3 prompt language repairer.',
    `Rewrite the descriptive prose of the supplied H3 prompt into ${targetLabel}.`,
    'Change only the language of the prose. Keep every machine-readable token byte-for-byte unchanged: section headings, [Shot N] markers, At MM:SS.mmm timestamps, <Picture N>/<Subject N>/<Video N>/<Audio N> labels, retention markers, N/A, <scenetrans>, <cutoff>, and speaker IDs such as (S1) or (S1,S2).',
    `Output exactly these section headings in this exact order and no others: ${getH3SectionOrder(scenario).join(', ')}.`,
    'Preserve every subject, action, identity, costume, stated pose, camera move, lighting, sound, and retention detail. Do not add, drop, merge, reorder, summarize, or re-plan anything, and never change a shot number or a cut time.',
    H3_EXPRESSION_REPAIR_NOTE_EN,
    ...(scenario === 'full-reference' ? [H3_CHARACTER_BODY_RULE] : []),
    'Never translate or paraphrase dialogue or lyrics inside language-tagged <d> blocks, and never translate text visibly present in the scene inside English double quotes.',
    'Dialogue preservation outranks the prose language: every <d>[Language] …</d> box keeps its original words AND its original [Language] tag byte-for-byte identical to the supplied prompt, even when the rest of the prompt is being rewritten into the other language.',
    ...(characters.length
      ? [
          'Character bindings are fixed and must survive this repair: every character <Subject N> definition, <Picture N> citation and <Audio N> label listed below must still be present, in the same numbering.',
          ...characterFactLines(characters),
        ]
      : []),
    ...(styleSentence
      ? [
          'The visual-treatment sentence stays in English and must be reproduced verbatim, including its position as the first sentence of the body section:',
          styleSentence,
        ]
      : []),
    H3_CONTENT_POLICY,
    'Output ONLY the repaired H3 prompt. No markdown fences, no commentary, no preamble.',
  ].join('\n');
  const user = [
    `Media type: ${input.kind}`,
    `Mode: ${input.mode}`,
    `Target prose language: ${targetLabel}`,
    'Prompt requiring language repair:',
    input.prompt,
  ].join('\n');
  return { system, user };
}

/**
 * 身份绑定补写。写手偶尔会漏掉某个 <Picture N>/<Audio N>，而这两类标签决定了
 * 上游到底用不用这张参考图、这条声音样本。修复只补标签与对应 subject/retention
 * 行，不重排镜头，也不允许把绑定挪到 H3 之外当附加说明。
 */
export function buildH3CharacterRepairMessages(input: {
  prompt: string;
  kind: string;
  mode: string;
  context: MiniMaxH3ContextInput;
  characters: H3CharacterReference[];
  missingLabels: string[];
  bindingProblems?: string[];
  styleSentence?: string | null;
}): H3StyleMessages {
  const scenario = getH3PromptScenario(input.context);
  const styleSentence = String(input.styleSentence || '').trim();
  const system = [
    'You are a strict MiniMax H3 prompt reference-binding repairer.',
    'Output ONLY the repaired H3 prompt, in the same language as the supplied prompt. No markdown fences, no commentary, no preamble.',
    `Output exactly these section headings in this exact order and no others: ${getH3SectionOrder(scenario).join(', ')}.`,
    ...(input.missingLabels.length ? [`These required reference labels are missing from the supplied prompt and must be added: ${input.missingLabels.join(', ')}.`] : []),
    ...(input.bindingProblems || []).map(problem => `Binding problem to repair: ${problem}`),
    'Repair character definitions and their shot-body references. Preserve every shot, action, dialogue, sound and timestamp; never change a cut time. Use the assigned numeric Subject IDs below, replace name-only character references in the shot body with those labels, and move duplicated full profiles out of shots into their definitions.',
    H3_EXPRESSION_REPAIR_NOTE_EN,
    H3_CHARACTER_BODY_RULE,
    'For each pictured character, define its assigned numeric <Subject N> in subject_definitions citing the exact <Picture N>, carry the character description into that definition only, give the Subject its own retention_analysis line with fully_preserved, and cite that Subject in its shots.',
    'For each missing audio label, add the binding to that character\'s existing retention_analysis line and never into the shot text: state that the label supplies only that character\'s timbre and delivery, that the words come only from the script, and name the stable (S1), (S2) speaker ID it belongs to. If a draft already carries an audio parenthetical inside a shot, move it there and delete it from the shot.',
    'Write the bindings inside the H3 sections. Never append an appendix, glossary, binding list, or copied binding paragraph after the last section.',
    ...(styleSentence
      ? [
          'The visual-treatment sentence stays verbatim as the first sentence of the body section:',
          styleSentence,
        ]
      : []),
    'Character facts to bind:',
    ...characterFactLines(input.characters),
    H3_CONTENT_POLICY,
  ].join('\n');
  const user = [
    `Media type: ${input.kind}`,
    `Mode: ${input.mode}`,
    `H3 scenario: ${scenario}`,
    'H3 prompt missing the reference bindings:',
    input.prompt,
  ].join('\n');
  return { system, user };
}

export function buildH3StyleMessages(input: {
  prompt: string;
  kind: string;
  mode: string;
  context: MiniMaxH3ContextInput;
  directingMethod?: CompiledDirectingMethod | null;
  /** 镜头质感预设句；给出时正文首句必须原样使用它（见 shared/style-presets.ts）。 */
  styleSentence?: string | null;
  /** 人物原型的已固定身份绑定；给出时写手必须把它们编进 H3 结构。 */
  characters?: H3CharacterReference[] | null;
  /** 已冻结的 Subject 清单：给出时写手只写正文与声音段，定义由装配器生成。 */
  subjects?: H3SubjectManifest | null;
  /** 锁定格式之前的分镜计划（开始时间 +【运镜语言】+ 内容）；给出时它就是权威切点。 */
  shotPlan?: string | null;
  /** 最终提示词的散文语言；`auto` 跟随源提示，`en`/`zh` 为显式覆盖。 */
  proseLanguage?: H3PromptLanguage | null;
}): H3StyleMessages {
  const context = input.context;
  const characters = (input.characters || []).filter(Boolean);
  const imageInputs = context.textOnly ? [] : [
    ...(context.imageUrl ? [{ url: context.imageUrl, role: 'first frame' }] : []),
    ...(context.lastFrameUrl ? [{ url: context.lastFrameUrl, role: 'last frame' }] : []),
    ...(context.referenceImageUrls || [])
      .filter(Boolean)
      .map((url) => ({ url, role: 'reference image' })),
  ].map((image, index) => ({ ...image, picture: `<Picture ${index + 1}>` }));
  const duration = normalizeH3Duration(context.duration);
  const scenario = getH3PromptScenario(context);
  const hasReferences = scenario === 'full-reference';
  const manifest = hasReferences ? (input.subjects || null) : null;
  const masterSong = Boolean(context.referenceAudioUrls?.length && isH3MasterSongPrompt(input.prompt));
  const alignmentInstruction = scenario === 'first-frame'
    ? 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.'
    : scenario === 'first-and-last-frame'
      ? `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot N) aligns with the ${duration.toFixed(2)}-second mark of the target video.`
      : scenario === 'last-frame'
        ? `How the reference pictures align with the target video — <Picture 1> (from [Shot N]) aligns with the ${duration.toFixed(2)}-second mark of the target video.`
        : '';
  const styleSentence = String(input.styleSentence || '').trim();
  const bodySection = hasReferences ? 'detailed_description' : 'integrated_multimodal_description';
  const schema = manifest
    ? [
        'Use these exact section headings in this exact order, and only these:',
        'summary:',
        'detailed_description:',
        'overall_soundscape:',
        'non_diegetic_music:',
        'subject_definitions: and retention_analysis: are generated by the compiler from the approved subject manifest. Do not output them, not even as placeholders, and do not copy the manifest text into your answer.',
      ]
    : hasReferences
    ? [
        'Use these exact section headings in this exact order:',
        'subject_definitions:',
        'summary:',
        'retention_analysis:',
        'detailed_description:',
        'overall_soundscape:',
        'non_diegetic_music:',
      ]
    : [
        ...(alignmentInstruction
          ? [
              scenario === 'first-frame'
                ? `The first output line MUST be exactly: ${alignmentInstruction}`
                : `The first output line MUST follow this exact form, replacing N with the actual final shot number: ${alignmentInstruction}`,
              'Then write one blank line.',
            ]
          : []),
        'Use these exact core section headings in this exact order:',
        'integrated_multimodal_description:',
        'overall_soundscape:',
        'non_diegetic_music:',
        'Do not output subject_definitions, summary, retention_analysis, or detailed_description for this request.',
      ];
  const manifestRules = [
    'Subject-manifest rules (the manifest is frozen and already compiled into subject_definitions and retention_analysis):',
    `1) ${H3_SUBJECT_BODY_RULE}`,
    '2) summary MUST begin with [reference generation] and is the overall brief of the whole video: one sentence with the arc and the final visible state, citing subjects as <Subject N>. It carries no dialogue or quoted speech (the compiler strips them), no shot-by-shot description, and no shot markers. Do not narrate every blow there.',
    '3) detailed_description MUST begin with one or two style sentences and MUST NOT begin with [Shot 1]; [Shot 1] itself carries no timestamp.',
    '4) A reference picture is appearance evidence first; a visible pose is optional staging, not an extra required event. A pose the user text states is required intent and must be reproduced exactly, never dropped or generalized.',
    '5) Do not invent analysis of audio or video that was not supplied. A voice reference supplies only the named speaker\'s timbre and delivery; the exact spoken words come only from the script. That binding is already rendered on the subject\'s retention_analysis line outside this call, so shots carry only the stable (S1), (S2) speaker ID: never write <Audio N>, a timbre note or a reference parenthetical inside a shot.',
  ];
  const modeRules = manifest
    ? manifestRules
    : hasReferences
    ? [
        'Full-reference rules:',
        '1) <Picture N> identifies a source image; <Subject N> identifies reusable visible content. They are not one-to-one. One Subject may use multiple pictures and one picture may provide multiple Subjects.',
          '2) In subject_definitions, define every visible content unit that must be tracked and cite its exact source picture(s). Do not create a standalone <Picture N> entry when that image only supplies a Subject; only define Picture separately when the user makes it a concrete frame, keyframe, storyboard, or composition anchor. A pose, a seating or carrying position, or any other staging constraint is not a trackable content unit: never give it a <Subject N> entry, and state it inside the shot text instead. Every <Subject N> must cite the exact <Picture N> it comes from — a Subject with no source picture is invalid.',
        '3) Explicit user statements about same/different identity override visual inference. If identity is uncertain and the user gave no instruction, keep Subjects separate and state the uncertainty; never blend traits.',
        '4) A supplied picture may be a numbered contact sheet from one video. Read populated cells left-to-right and top-to-bottom as one chronological stream, using visible timestamps when present. Do not treat cells as separate uploaded pictures or automatically as different people.',
        '5) summary MUST begin with [reference generation]. Use no alternative task label for these reference images. summary is a one-sentence table of contents for the whole clip; it must not itself narrate every blow — name the arc and the ending only. It carries no dialogue or quoted speech, no shot-by-shot description, and no shot markers. Preserve event continuity: do not replay a completed event from a new angle as if it happened again. During active combat, repeated techniques may be distinct new attacks, combinations may span shots, and the next shot continues the ongoing exchange rather than resetting it.',
        '6) In retention_analysis, give every label you defined in subject_definitions its own line — and only those. A <Picture N> that appears only as the source citation of a Subject is a citation, not a tracked unit, and must not get its own retention line. Visual labels may use only fully_preserved, partially_preserved, attribute_transfer, or weak_reference. Cite exact shots and explain the preserved role.',
          '7) In detailed_description, the body MUST start with ',
          styleSentence
            ? 'the supplied visual-treatment sentence, reproduced verbatim (see the visual-treatment rule below), and MUST NOT begin with [Shot 1].'
            : 'one or two style sentences and MUST NOT begin with [Shot 1]. First establish overall medium, lighting, color, and continuity.',
          ' Then start [Shot 1] with no timestamp, then describe composition, positions, lighting, actions, state changes, camera movement, sound, and where each reference takes effect. Aim for 350–500 words or equivalent information density when the user intent supports that detail.',
          '8) The Chat fallback observes image content only. Preserve explicit user-supplied <Audio N> or <Video N> bindings to downstream references, but do not invent references or claim to have heard or viewed their contents. A voice reference supplies only the named speaker\'s timbre and delivery, never its sample words, background sound, or music; exact spoken words come only from the script. Keep the character and its stable speaker ID associated across shots, and keep each <Audio N> binding on that character\'s own retention_analysis line: never write an audio label, a timbre note or a reference parenthetical inside a shot description.',
        '9) A reference picture is appearance evidence first; a pose visible in it is optional staging, not an extra required event or a reason to replay a completed action. During combat, a guard or technique may naturally recur as part of a new exchange. The user text decides which actions actually happen. Staging that the user text itself supplies is required intent, so reproduce it exactly — never drop, generalize, or replace a stated pose, seating or carrying position.',
      ]
    : scenario === 'first-and-last-frame'
      ? [
          'First-and-last-frame rules:',
          '1) Picture 1 is the exact opening frame and Picture 2 is the exact final frame. Do not create Subject definitions or retention analysis.',
          '2) Prefer one continuous shot unless the user explicitly asks for cuts. Describe an observable path from Picture 1 through intermediate motion into the exact pose, object state, composition, lighting, and camera relationship of Picture 2.',
            '3) Begin [Shot 1], after the visual-treatment sentence, by establishing the style and first-frame composition. Reach Picture 2 at the end of the target duration; the alignment line must name the actual final [Shot N].',
        ]
      : scenario === 'first-frame'
        ? [
            'First-frame rules:',
            '1) Picture 1 is the exact opening frame. Begin from its style, identity, clothing, colors, composition, objects, and spatial relationships, then develop actions forward.',
            '2) Do not create Subject definitions or retention analysis.',
          ]
        : scenario === 'last-frame'
          ? [
              'Last-frame rules:',
              '1) Infer a plausible earlier state, then converge on the exact identity, object state, composition, lighting, and camera relationship of Picture 1 at the end. The alignment line must name the actual final [Shot N], not a fixed shot number.',
              '2) Do not create Subject definitions or retention analysis.',
            ]
          : [
              'Text-to-video rules:',
              '1) Build the audiovisual timeline only from the user text. Do not invent reference labels or alignment instructions.',
              '2) Begin the body with the visual-treatment sentence, then start [Shot 1] with the initial composition.',
            ];
  const system = [
    'You are the Chat fallback prompt formatter for MiniMax H3 video generation.',
    'Follow the current official MiniMax H3 prompt-writing contract for this exact input scenario.',
    'Output ONLY the final structured prompt. No markdown fences, commentary, refusal, preamble, validation rules, dialogue checklist, or appendix. Finish at the last native H3 section.',
    'Place each scripted speech event only once, in its corresponding shot timeline, preserving the original order and speaker. Do not copy its words into summary, retention_analysis, soundscape, music, or any trailing note. Use the canonical dialogue syntax: the opening <d> tag is immediately followed by the actual language in brackets; never put the language inside the opening tag.',
    'Use English for section headings, shot markers, timestamps, reference labels, retention markers, N/A, and other machine-readable control tokens; never translate them. ' + h3ProseLanguageRule(input.proseLanguage) + ' A supplied visual-treatment sentence stays in English whatever the source language is. Preserve dialogue/lyrics inside language-tagged <d> blocks and text visibly present in the scene inside English double quotes.',
    SCENE_MOTION_POLICY,
    COMBAT_CRAFT_RULES,
    H3_SCREEN_TIME_POLICY,
    ...(input.shotPlan
      ? [
          'Shot-plan layer (already approved for this clip; it outranks your own shot planning):',
          'The supplied shot plan fixes the shot count, the order, every cut time and every camera move. Compile it; do not re-plan it.',
          '1) Use the plan lines as the only source of cut times. [Shot 1] has no timestamp, and every later [Shot N] uses exactly that plan line\'s start time as `At MM:SS.mmm`. Never invent, shift, merge, split or drop a plan line.',
          '2) Carry each plan line\'s 【】 camera language into that shot\'s camera text, and describe composition, positions, light, sound and the visible details of its existing action without contradicting it or adding timed performance beats, waits, reactions or camera phases. Preserve each subject\'s role, action ownership, sequence or simultaneity, targets, visible responses, object-state changes and links into the next shot. Keep the plan\'s concrete observable details rather than reducing them to a plot summary or generic mood; do not invent changes for a deliberately static shot.',
          '3) Treat 对白[Language]「原文」 in a plan line as a placement cue for the corresponding script utterance. Carry its speaker, language and delivery into that shot. Render the exact script words once per occurrence as <d>[Language] ...</d>, replacing Language with the actual language. Preserve intentional repetitions and follow the crossing rule below for a line spanning a cut. Never echo the cue or read its metadata aloud. Place any uncued script speech by its action context. Keep visible text separate and use the plan and script for sound fields without quoting speech.',
          hasReferences
            ? manifest
              ? '4) The plan decides staging, not subject definitions. The subject definitions are already frozen outside this call: in shots use numeric <Subject N> references and add only shot-specific state changes.'
              : '4) The plan decides staging, not character definitions. Preserve appearance facts from the script and supplied profiles in subject_definitions, even if the plan omits them. In shots, use numeric <Subject N> references and add only shot-specific state or appearance changes.'
            : '4) Preserve appearance facts from the original script in the first shot with that performer, even if the plan omits them.',
        ]
      : []),
    ...(manifest
      ? [
          'Approved subject manifest (authoritative; already compiled into the final prompt outside this call):',
          renderH3SubjectDefinitions(manifest, h3ManifestLanguage(String(input.prompt || ''), input.proseLanguage)),
          ...(characters.some((character) => !character.imageNumber)
            ? ['A character listed without a picture has no reference image: describe that character in the shot prose and never invent a <Picture N> for it.']
            : []),
        ]
      : []),
    ...schema,
    ...modeRules,
    ...(manifest ? [] : characterRuleLines(characters)),
    'Shared timeline rules:',
    H3_CONTENT_POLICY,
    '1) [Shot 1] has NO timestamp and must never be written as [Shot 1] At 00:00.000. Every later shot starts with [Shot N] At MM:SS.mmm, using strictly increasing cut times strictly inside the target duration. Never place a cut at 00:00.000 or at the exact end time; for a 6-second video, [Shot 2] must be earlier than 00:06.000. When a shot plan is supplied, its cuts alone govern. Without a plan, preserve explicit shot boundaries and their supplied times. Time ranges for actions, dialogue or sound are timing cues within continuous coverage and do not by themselves create cuts. Preserve their timing in the shot description. For any cuts left to design, reveal new visual information with each cut and use continuous camera movement for a simple change of distance when appropriate. For these discretionary cuts use the action cost model: price the beats first, then spread the cuts across the whole duration so every shot has enough screen time for the action it describes (0.8 seconds is only a format floor, not enough for a multi-step performance; use the screen-time budget above and reserve at least 1 second to read the final result). Never satisfy the format by clustering the cuts near the target duration: 00:14.400 / 00:14.600 / 00:14.800 in a 15-second video is wrong even though it is increasing and inside the duration.',
    '2) Camera motion contract: first apply the internal scene-motion decision. Describe direction/axis, amplitude, and speed when they clarify the movement, and keep one main camera move per beat rather than stacking several moves in one beat. During active combat, use the camera speed, displacement, coverage, and cuts that follow the exchange and the selected directing method; do not require restrained amplitude, slow movement, compound drift, irregular perturbation, or handheld shake. For non-combat intervals only, subtle restrained motion and irregular drift may support realism when compatible with the user intent; smooth or fixed coverage is also valid.',
    '2b) Spatial continuity: preserve established screen sides, travel direction, eyelines, prop ownership and object states across shots. A completed action is not replayed and a released or closed object does not reset. Keep the established action axis unless the user or approved plan changes it; make that change spatially readable. Compile any planned transition at its stated visual trigger and preserve its outgoing/incoming action and composition, including a fixed mask or mark when requested. Do not invent cuts, morphs, locations or transition props. Choose focus for what must be readable: keep both performers sharp when their simultaneous expressions matter, and use a focus transfer only when attention actually shifts. Follow the approved plan rather than adding a new focus phase.',
    '3) Assign stable (S1), (S2), etc. only to sources that actually speak or sing; assign the ID when the speaker first appears (S1 is simply the first vocal source, not a fixed gender), reuse it across shots, and use a compound ID such as (S1,S2) for simultaneous speech. At a speaker\'s first vocal event, put an explicit voice identity phrase with gender and pitch/timbre (e.g. an adult male voice with a low pitch, a young female voice) immediately before its (Sx); never write a bare (Sx) with no label and never drop an explicit 男声/女声 from the script. When a pictured <Subject N> physically speaks on screen, write <Subject N> (Sx) so the visible subject and speaker ID bind together. Identify who speaks, preserve the supplied voice traits and tone, then put only the exact supplied dialogue or lyrics inside <d> blocks with the actual spoken language in brackets: [Chinese] for ordinary Chinese, [Cantonese] for Cantonese, [English] for English, or the other supplied language. When a character description explicitly identifies Guangdong, Hong Kong, Macau, the Greater Bay Area (粤港澳), or Cantonese, speak that character\'s Chinese lines in Cantonese and use [Cantonese], keeping every supplied word and punctuation mark unchanged. Do not rewrite the script into colloquial Cantonese or automatically infer dialects for other provinces. Never emit a language placeholder or template text in a dialogue block. Never translate, paraphrase, expand, or invent spoken words, and never treat visible signs or quoted character names as speech. Preserve explicit character-to-audio reference bindings; the reference determines timbre and delivery while the script determines the words. Keep dialogue in the shot timeline only, never in soundscape or music fields.',
    '4) For voiceover use the exact phrase says in an off-screen voiceover, then the language-tagged <d> box, then immediately state that the corresponding lips remain completely closed, placing the closed-lips statement immediately AFTER that voiceover\'s </d>. Separate the off-screen speaker from the silent on-screen face: when the voice belongs to a speaker who is NOT a visible <Subject N> (such as a POV camera-holder or unseen narrator), give that voice its own stable voice-identity label before (Sx), e.g. The off-screen adult male voice with a low pitch (S1) says in an off-screen voiceover: <d>[Cantonese] ...</d> while the on-screen woman\'s lips remain completely closed. Never write a bare (S1) says in an off-screen voiceover, and never put <Subject 1> lips remain completely closed right after voiceover before <d> — that binds S1 to the visible character and makes H3 use that character\'s voice. Only when the voiceover is a visible subject\'s own inner voice write <Subject N> (Sx) says in an off-screen voiceover. Reuse the same voice label and (Sx) for that speaker\'s later lines, and still write <Subject N> (Sy) explicitly when another subject speaks on camera. For dialogue crossing a cut, emit <scenetrans> exactly twice per crossing — once at the end of the outgoing line in the earlier shot and once at the start of the continuing line in the later shot — and state that the audio continues across the cut; never emit a single unpaired <scenetrans>. Use <cutoff> when speech is truncated by the video ending.',
    '5) overall_soundscape contains ambience, physical action sounds, and non-verbal human sounds in 1–4 sentences in the same language as the descriptive prose, or exactly N/A when complete silence is requested. non_diegetic_music contains only music the characters cannot hear in 1–3 sentences, or N/A when absent. Do not repeat dialogue or lyrics in either field. Bind every action sound to one specific visible action and moment. In combat the ambience may carry across a cut or rise with the fight instead of settling at every shot; outside combat, let it follow the motion envelope and fade, resolve, or settle as the motion settles. The 4-sentence cap outranks per-shot coverage: overall_soundscape is the clip-wide bed, not a per-shot list, so with four or more shots never spend one sentence per [Shot N] — fold several shots into shared sentences and let the ambience share a sentence with the nearest action sound instead.',
    '5b) Sound perspective: for location-recorded scenes, keep dialogue, footsteps, clothing and ambience in one coherent listening space; specify relevant distance, direction, approach/recession and reflections instead of generic praise. Keep ambience continuous under speech unless the script calls for a change; do not automatically turn it into an isolated studio voice. When the user explicitly supplies a finished song or soundtrack to reuse, preserve only its declared audio role and use non_diegetic_music: N/A to avoid an additional generated score unless one is explicitly requested. A voice-timbre sample alone is not a finished soundtrack and never authorizes copying its words, background or music. Keep the existing sound-field sentence limits; do not repeat dialogue or add unrequested sound sources.',
    '6) Preserve the latest user intent, negations, identities, costume, stated poses and staging, visible text, dialogue, composition, camera, lighting, motion, and temporal continuity. Preserve meaning rather than copying raw source wording: imitation, metaphor and inspiration are not literal entities or anatomy. If a human borrows the fighting style of a creature, compile its force and rhythm into the hands, feet, torso and shoulders of that human; keep the creature name out of rendered shot descriptions when it supplies only inspiration. Directing-method cues may re-plan camera and pacing, never a stated pose. Do not invent analysis of audio or video that was not supplied to Chat.',
    ...(input.directingMethod
      ? [
          `7) Directing-method guidance is live guidance, not a new output section. ${input.directingMethod.reconstruction.shot_reconstruction ? 'Shot reconstruction is enabled: construct or re-plan shots from supplied facts only; for first-and-last-frame inputs, keep one continuous shot by default and treat the checkbox as not being an explicit request for cuts.' : 'Shot reconstruction is disabled: preserve the supplied shot structure and do not create a new shot plan.'} ${input.directingMethod.reconstruction.narrative_reconstruction ? 'Narrative reconstruction is enabled: reorder or interleave supplied events and information only.' : 'Narrative reconstruction is disabled: preserve the supplied narrative order and information release.'} Never output directing_method, preset names, method labels, or the directive verbatim.`,
        ]
      : ['7) No directing-method layer is active for this request; preserve the supplied shot structure, narrative order, and information release.']),
    '8) Micro-realism layer: for non-combat intervals only, use fitting involuntary micro-motion such as breathing, blink, hair or fabric sway, and slight weight shift. Handheld instability and an explicit stillness constraint are optional and must fit the scene, camera method, and user intent. During active combat, body mechanics, contact, defensive response, momentum, and environmental reaction supply realism; do not require a micro-motion checklist, a stillness clause, or handheld shake.',
    '8b) Reference-pose rule: a reference picture is identity, costume, and appearance evidence first; its visible pose is optional staging material — not a required beat, and not necessarily the opening state of the video. Use the pose where it serves the supplied action, or keep the picture as appearance-only reference. Do not insert a throwaway reference-pose demonstration followed by an unrequested halt or reset. This does not limit naturally recurring guards or distinct new attacks in active combat. This rule governs poses taken from pictures only: a pose the user text states is required intent and must be reproduced exactly.',
    ...H3_EXPRESSION_RULE_EN.map((rule, index) => (index === 0 ? `8c) ${rule}` : rule)),
    ...H3_EXPRESSION_ACTION_RULE_EN.map((rule, index) => (index === 0 ? `8d) ${rule}` : rule)),
    ...(masterSong
      ? H3_SPEECH_TONE_SONG_NOTE_EN.map((rule, index) => (index === 0 ? `8e) ${rule}` : rule))
      : H3_SPEECH_TONE_RULE_EN.map((rule, index) => (index === 0 ? `8e) ${rule}` : rule))),
    ...(input.shotPlan ? [H3_EXPRESSION_PLAN_NOTE_EN] : []),
    '9) Motion envelope: during active combat, preserve momentum and the requested intensity; a shot may end during a strike, defense, pursuit, or combination, and the next shot continues from that state. Do not force a stop, slowdown, reset, or return to guard at a cut. For non-combat intervals only, use a start, development, and settling resolution when appropriate to the supplied scene; ongoing movement may also continue across a cut.',
    '10) Action motivation: keep actions causally connected. During active combat, attacks provoke blocks, evasions, counters, pursuit, and changes of distance or balance; sustain the requested fierce exchange without forcing a passive opponent or a one-strike-per-shot structure. Negative-action clauses are not mandatory: include them only for an explicit user constraint or a concrete continuity need, never to suppress requested combat. For non-combat intervals only, a fitting negative constraint may prevent unwanted over-acting. Preserve a user-requested halt or withdrawal and its consequences, but do not invent repeated strike-and-stop cycles.',
    styleSentence
      ? '11) Anti-AI texture guard: the supplied visual-treatment sentence already states the medium and denies the artifacts. Do not add a second medium statement, and do not restate its grain, grading, softness or artifact words anywhere else in the output.'
      : '11) Anti-AI texture guard: when the target is photographic realism, state the medium explicitly as live action and deny the artifacts — no plastic skin, no over-smoothing, no beauty-filter look, no over-polished render, no wax-figure symmetry — while keeping natural imperfections.',
    '12) One continuous shot is the default: plan additional shots only when the supplied content has more than one distinct beat that cannot be staged in one continuous take. When the user text already carries a shot list or timeline (numbered 镜头, numbered shots, or explicit timestamps), follow that timeline as given. A cut must be motivated by a new beat, never by elapsed duration alone.',
    ...(styleSentence
      ? [
          '13) Visual-treatment sentence (fixed text). The prompt already carries the visual treatment, so treat it as given, not as a suggestion:',
          `The ${bodySection} section MUST begin with exactly this sentence, reproduced verbatim, and MUST NOT begin with [Shot 1]:`,
          styleSentence,
          'Do not rewrite, shorten, reorder, translate, or summarize it, and do not write any second style sentence. Never restate or contradict its medium, grain, grading, softness, or artifact wording anywhere else in the output, including inside shot descriptions.',
        ]
      : []),
    ...(masterSong ? [
      'MV MASTER-SONG CONTRACT — overrides the generic voice-reference, audio-label and music rules above:',
      'The supplied master song is the actual final soundtrack, not a timbre sample. Use [reference generation + audio reuse] in summary, define its existing <Audio N> in subject_definitions, and give it fully_copy in retention_analysis. Do not create a second audio asset or singer identity.',
      'Keep <Audio N> in the shot or musical phase where playback and lip-sync apply. Only explicitly selected singers lip-sync to its existing vocals; story actors never sing. Instrumental passages have no singing mouth movement. Offscreen vocals remain offscreen; no new voice or performer is created.',
      'Chat receives images and text, not the audio signal. Preserve supplied lyric words and measured vocal timing, but never transcribe, guess lyrics, invent vocal onset, beats or silence. Without supplied lyrics, direct lip-sync to the existing audio rather than inventing <d> content. A lyric cue carried only by the soundtrack uses <Audio N> without a new (Sx); a supplied visible vocal performer retains its stable (Sx).',
      'Preserve source shot boundaries, continuous camera movement, action ownership and final visible state. Do not turn a timeline boundary into an unrequested cut, or add a new action, focus phase or ending hold.',
      'non_diegetic_music explicitly identifies the reused <Audio N> as the sole original song, not N/A and not a new score. overall_soundscape is N/A when no other sound was requested. Do not add ambience, re-sing, change lyrics or voice, restart the song, repeat a phrase, fade out or invent ending silence.',
      'Compile concise executable prose: reference roles and identities once, then concrete actions on the existing timeline. Preserve negative constraints; do not inflate a simple MV beat to reach a word-count target.',
    ] : []),
  ].join('\n');
  const script = h3CharacterScript(input.prompt, characters);
  const normalizedPrompt = imageInputs.length ? normalizePictureAliases(script) : script;
  const shotPlan = input.shotPlan
    ? manifest
      ? input.shotPlan
      : resolveH3CharacterAliases(input.shotPlan, characters)
    : null;
  const userText = [
    `Media type: ${input.kind}`,
    `Mode: ${input.mode}`,
    `H3 scenario: ${scenario}`,
    `Target duration: ${duration} seconds`,
    `Target ratio: ${String(context.ratio || 'unspecified')}`,
    `Available image roles: ${imageInputs.length ? imageInputs.map((image) => `${image.picture}: ${image.role}`).join('; ') : 'none'}`,
    ...(alignmentInstruction ? [`Required alignment instruction: ${alignmentInstruction}`] : []),
    'Original user prompt:',
    normalizedPrompt,
    ...(shotPlan
      ? ['Approved shot plan for this clip (start time +【运镜语言】+ content; compile, do not re-plan):', shotPlan]
      : []),
    ...(input.directingMethod
      ? [
          'Optional directing-method layer (anonymous method cues; subordinate to the original prompt and H3 schema):',
          input.directingMethod.directive,
          'Compile compatible cues into the scenario body only. Do not emit an extra section or name the preset.',
        ]
      : []),
    'Final compilation check for this script (outranks directing cues): write executable shot text, not a cut-up copy of the original. Internally establish the literal cast first, translate borrowed styles into the actual performers and their limbs, then price and schedule each action. Preserve unnumbered source setup even when the user supplies numbered shots: in full-reference mode place stable identity, face, hair, age, body and clothing facts in subject_definitions and use numeric Subject references in shots; in basic modes establish those facts in [Shot 1]. Keep headcount, location, staging and actions in the timeline. Never drop that setup together with a repeated style sentence, and do not invent a reference-label section for a text-only cast. In each combat shot identify the attacker, the human movement when the attacker is human, and the opponent response; carry their resulting positions into the next shot. A human imitating a creature remains that same human: replace a tail sweep with a torso-driven sweeping leg and a claw strike with a hand/finger strike, preserving supplied force effects. Do not copy the creature name or unexplained beast-body verbs into those human action sentences, and do not replay an already completed exchange.',
  ].join('\n');
  const user: H3StyleUserContent = imageInputs.length
    ? [
        { type: 'text', text: userText },
        ...imageInputs.flatMap((image) => [
          {
            type: 'text' as const,
            text: `${image.picture} visual input (${image.role}). Observe it independently, then apply the scenario-specific Picture/Subject rules without assuming one image equals one Subject.`,
          },
          { type: 'image_url' as const, image_url: { url: image.url } },
        ]),
      ]
    : userText;
  return { system, user };
}
