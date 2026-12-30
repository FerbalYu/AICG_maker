import { characterUsesCantonese, type CharacterSnapshot } from '../shared/character-profiles.js';
import { AppError } from './errors.js';

// H3 is a video model: its prompt is the film script, not a chat message. Speech is written once,
// inside the shot timeline, as <d>[Language] words</d>. Validation stays in code and never becomes
// extra prompt text, because a trailing rules block makes the model speak the same line twice.
export function looksLikeLostUnicode(value: string): boolean {
  const questions = (value.match(/\?/g) || []).length;
  return (/\?{8,}/.test(value) && questions / Math.max(value.length, 1) > 0.2) || /\uFFFD{3,}/.test(value);
}

const CONTROL_TOKEN = /<\/?(?:scenetrans|cutoff)>/g;
const hasControlToken = (text: string) => /<\/?(?:scenetrans|cutoff)>/.test(text);
const canonicalLanguage = (text: string) => /[\u3040-\u30ff]/.test(text) ? 'Japanese'
  : /[\uac00-\ud7af]/.test(text) ? 'Korean'
    : /[㐀-鿿豈-﫿]/.test(text) ? 'Chinese'
      : 'English';
const isLanguagePlaceholder = (language: string) => /^(?:Language|语言)$/i.test(language.trim());
const isDialogueTemplate = (language: string, text: string) =>
  isLanguagePlaceholder(language) && /^(?:原文|台词原文|实际台词|\.\.\.|…|original text)$/i.test(text.trim());
/** Official syntax is <d> immediately followed by the language tag, one space, then the words. */
const canonicalBox = (language: string, text: string) =>
  `<d>[${isLanguagePlaceholder(language) ? canonicalLanguage(text) : language}] ${text.trim()}</d>`;
const spokenWords = (text: string) => text.replace(CONTROL_TOKEN, '').replace(/\s/g, '');
/**
 * Second-chance comparison: the same words with no punctuation and no whitespace.
 * An optimizer that keeps every word but adds a full stop or turns 「，」 into 「,」
 * has not changed what is spoken, and the script owns the punctuation anyway — the
 * matched anchor is replaced by the script's box, so the submitted line is verbatim.
 */
const spokenLetters = (text: string) => spokenWords(text)
  .replace(/[，。！？、；：!?;:…“”「」『』]/g, '')
  // Decimal points, numeric separators, apostrophes and hyphens can change spoken meaning.
  .replace(/(?<!\d)[,.]|[,.](?!\d)/g, '');

/**
 * Drop a legacy trailing rules block and normalize dialogue syntax. Nothing is added here: the
 * only writes repair text that already exists, so the submitted script stays the film script.
 */
function cleanPrompt(prompt: string): string {
  return prompt
    .replace(/(?:^|\r?\n[ \t]*)对白硬性规则[:：][^\r\n]*(?:\r?\n(?![ \t]*\r?\n)[^\r\n]+)*/g, '')
    .replace(/<d\s+\[([^\]\r\n]+)\]\s*>/gi, (_, language: string) => `<d>[${language.trim()}]`)
    .replace(/<d>\s+\[([^\]\r\n]+)\]/gi, (_, language: string) => `<d>[${language.trim()}]`)
    .replace(/<\/d\s*>/gi, '</d>')
    .replace(/<d>\[([^\]\r\n]+)\]([\s\S]*?)<\/d>/g, (box, language: string, text: string) =>
      isDialogueTemplate(language, text) ? '' : box);
}

// 中文剧本几乎不用"说道"，用的是"说到"（"说到「烧心」时他按住上腹"）和"讲"。少了这两个词，
// 正文里的引号台词就一个都认不出来，整段被当成没有台词的散文原样送给 H3，模型只好自己复读。
const QUOTED_SPEECH = /(?:^[ \t]*(?:广东话|粤语|廣東話|粵語)|说(?:道|到|完)?|讲(?:道|到|完)?|台词|对白|旁白|喊(?:道)?|唱(?:道)?|惊愕(?:道)?|惊呼|惊叫|低语|嘀咕|says?|dialogue|voiceover|shouts?|sings?)\s*[:：]?\s*([“"「『][^”"」』]+[”"」』](?:\s*[“"「『][^”"」』]+[”"」』])*)|^[ \t]*([“"「『][^”"」』\r\n]+[”"」』])[ \t]*$/gim;

/** A quoted name or visible sign is not dialogue: only speech cues or a standalone script line qualify. */
function quotedSpans(prompt: string) {
  const spans: Array<{ index: number; end: number; text: string }> = [];
  for (const group of prompt.matchAll(QUOTED_SPEECH)) {
    const lines = group[1] || group[2];
    const start = group.index + group[0].indexOf(lines);
    for (const match of lines.matchAll(/[“"「『]([^”"」』]+)[”"」』]/g)) {
      const index = start + match.index;
      spans.push({ index, end: index + match[0].length, text: match[1].trim() });
    }
  }
  return spans;
}

/**
 * 不加引号的剧本台词行："角色：台词"（聊天式剧本几乎都这么写）。
 * 说话人标签只能出现在行首，或紧跟在句末标点/换行之后——剧本里"0-4秒\t恐怖氛围： 昏暗客厅…"
 * 这类分段说明也因此被挡在外面（标签里带数字、时间与制表符，不是名字形状）。
 */
const SCRIPT_SPEECH_LINE = /(?:^|(?<=[\n。！？…；;”"』】）).!?]))([ \t]*)([^:\n：]{1,24})[:：][ \t]*(\S[^\t\n]*)/g;
/** 明确的说话提示词；出现它的标签一定是台词，不是制作说明。英文靠这些词，而不是词形。 */
const SPEECH_CUE = /内心台词|心声|独白|自语|台词|旁白|对白|唱词|\b(?:dialogue|dialog|voice-?over|narration|narrator|says|speaks)\b/i;
/** 制作说明、分段说明与清单标签：这些行后面跟的是音效/字幕/外观/剧情分段/规则，不是有人说话。 */
const NON_SPEAKER_LABEL = /主唱|主演|选角|动作|关键句|开口时间|逐词|音效|声音|配乐|音乐|bgm|字幕|场次|场景|画面|镜头|景别|机位|视觉|摄影|光线|色彩|色调|风格|构图|运镜|时长|节拍|节奏|道具|服装|外貌|发型|身形|人物|角色|参考|说明|示例|摘要|总结|概览|要点|清单|备注|如下|表达|要求|结构|关系|地点|氛围|转场|特效|动机|情绪|标题|台本|剧本|正片|转折|场面|结局|开头|结尾|铺垫|高潮|特写|全景|中景|近景|远景|视角|段落|分镜|衔接|\b(?:shot|scene|duration|time|lens|camera|action|visual|lighting|light|sound|audio|music|sfx|transition|aspect|ratio|framing|angle|movement|subject|location|wardrobe|style|format|note|notes|text|subtitle|subtitles|caption|captions)\b/i;
/**
 * 分镜字段之间的分隔既有半角空格也有全角空格（U+3000）。只认 [ \t] 时，
 * "…原文：「我住的环境大概像这样」　衔接：…" 的边界判不出来，下一个字段会被并进台词。
 */
/** 台词：角色：原文 —— 下一个制作字段（或换行）结束这句话。 */
const STORYBOARD_DIALOGUE_FIELD = /(?:台词|对白)[ \t\u3000]*[:：][ \t\u3000]*([^:\r\n：]{1,24})[:：][ \t\u3000]*(\S[^\r\n]*?)(?=[ \t\u3000]+(?:\[补\][ \t\u3000]*)?(?:场次|时长|景别|机位|运镜|画面|特效层|声音|台词|对白|衔接)[ \t\u3000]*[:：]|\r?\n|$)/g;
/** 台词：原文 —— 没有角色名的写法，边界同上。 */
const STORYBOARD_FLAT_DIALOGUE = /(?:台词|对白)[ \t\u3000]*[:：][ \t\u3000]*([^\r\n]*?)(?=[ \t\u3000]+(?:\[补\][ \t\u3000]*)?(?:场次|时长|景别|机位|运镜|画面|特效层|声音|台词|对白|衔接)[ \t\u3000]*[:：]|\r?\n|$)/g;
/** 字幕、压字、帖文、截图是画面上的文字：塞进 <d> 上游就会照念成一句没人说过的台词。 */
const VISIBLE_TEXT_MARK = /字幕|压字|帖文|贴文|截图|弹幕|\b(?:subtitle|caption|on-?screen|chyron|slate)\b/i;
/** 无对白 / 无台词 / no dialogue / no captions 是明确的静默声明，不是一句话。 */
const NO_SPEECH = /^(?:无|没有)\s*(?:对白|台词|旁白|独白|心声|人声)|^(?:no|without|silent|mute)\b[^:：]{0,20}\b(?:dialogue|dialog|speech|voice-?over|narration|text|captions?|subtitles?|sound)\b|^(?:silent|n\/a)$/i;
/** 英文说话人 ID：S1 / s2。不含数字的通则会把 9:16 这类画幅误判成说话人。 */
const SPEAKER_ID = /^s\d{1,2}$/i;
const LATIN_LABEL = /^[A-Za-z0-9 _.'’-]+$/;
/** 固定 section 名与"第 N 段"：它们是结构，不是说话人。 */
const SECTION_LABEL = /^第[一二三四五六七八九十\d]+[段幕场镜]$|^(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music)$/i;
/** 说话人名字形状：不含数字——"竖屏9:16日间实拍"这类画幅说明否则会被当成"竖屏9 在说话"。 */
const NAME_SHAPED_LABEL = /^[\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z·・]{0,7}$/;
const TRAILING_PARENTHETICAL = /[（(][^）)]*[）)]\s*$/;
const QUOTE_WRAPPED = /^[“"「『]([\s\S]*?)[”"」』]$/;

/** 该标签是不是这一行的开头（前面只有空白）。英文靠它区分"Woman: hi"与句中"Atmosphere: hazy"。 */
const atLineStart = (prompt: string, index: number) =>
  !prompt.slice(prompt.lastIndexOf('\n', index - 1) + 1, index).trim();

/**
 * 剧本里没加引号的台词行。
 *
 * gen 421 的剧本写的是「女鬼（内心台词）：谁把乐高扔地上的啊！！！」「年轻人：姐，你鬼设崩了。」，
 * 旧实现只认"提示词 + 引号"或整行引号，于是把用户自己写的台词判成 invented 删掉，还在正文里
 * 留下空的"女鬼内心台词："标签。这里按标签识别台词，同时把音效/字幕/外貌/分段说明排除在外——
 * 把效果音或场景说明误当成台词，上游就会真的把它念出来。
 */
function scriptSpeechSpans(prompt: string) {
  const spans: Array<{ index: number; end: number; text: string }> = [];
  // Read nested storyboard dialogue first, before the generic line matcher can consume its label.
  const candidates = [
    ...[...prompt.matchAll(STORYBOARD_DIALOGUE_FIELD)].map(field => ({
      label: field[1].trim(), words: field[2], index: field.index + field[0].length - field[2].length,
      labelIndex: field.index + field[0].indexOf(field[1]),
    })),
    ...[...prompt.matchAll(STORYBOARD_FLAT_DIALOGUE)].map(field => ({
      label: '台词', words: field[1], index: field.index + field[0].length - field[1].length,
      labelIndex: field.index,
    })),
    ...[...prompt.matchAll(SCRIPT_SPEECH_LINE)].map(line => ({
      label: line[2].trim(), words: line[3], index: line.index + line[0].length - line[3].length,
      labelIndex: line.index + line[0].indexOf(line[2]),
    })),
  ];
  for (const candidate of candidates) {
    const label = candidate.label;
    const words = candidate.words.trim();
    if (!words || /^[[（(]/.test(words)) continue;
    // 逐字台词、字幕原文与截图文字长得一模一样，只有"谁在说"能区分：没有角色的字幕不进 <d>。
    if (NO_SPEECH.test(label) || NO_SPEECH.test(words)
      || VISIBLE_TEXT_MARK.test(label) || VISIBLE_TEXT_MARK.test(words.slice(0, 16))) continue;
    const bareLabel = label.replace(TRAILING_PARENTHETICAL, '').trim();
    const cued = SPEECH_CUE.test(label);
    if (!cued && !NAME_SHAPED_LABEL.test(bareLabel) && !SPEAKER_ID.test(bareLabel)) continue;
    if (!cued && (NON_SPEAKER_LABEL.test(label) || SECTION_LABEL.test(label))) continue;
    // 英文分镜里 "Woman: hi" 与 "Atmosphere: hazy"、"Lens: 24mm" 词形一样。行首或引号里的才算台词，
    // 句中只有明确说话提示（dialogue / voiceover / says）才算——否则上游会把技术字段念出来。
    if (!cued && LATIN_LABEL.test(bareLabel) && !QUOTE_WRAPPED.test(words) && !atLineStart(prompt, candidate.labelIndex)) continue;
    let index = candidate.index + (candidate.words.length - candidate.words.trimStart().length);
    let end = index + words.length;
    // A nested dialogue field already supplied the words; never include its outer label or neighbors.
    if (spans.some(span => index < span.end && span.index < end)) continue;
    let text = words;
    // 台词写成「年轻人：“姐，……”」时，<d> 里只要引号内的字，不要引号本身。
    const wrapped = QUOTE_WRAPPED.exec(words);
    if (wrapped) {
      index += 1;
      end -= 1;
      text = wrapped[1].trim();
    }
    spans.push({ index, end, text });
  }
  return spans.sort((a, b) => a.index - b.index);
}

/** 说话人标签尾巴：删除台词时连它一起删，避免留下空标签。 */
const SPEECH_LABEL_TAIL = /([\u4e00-\u9fffA-Za-z0-9_·・()（）\s]{0,16}?(?:内心台词|台词|旁白|对白|心声|独白|说道|说到|说完|说|讲))\s*[:：]\s*$/;
const BARE_LABEL_TAIL = /(?:^|[\s。！？；;，,、])([\u4e00-\u9fffA-Za-z]{1,8})\s*[:：]\s*$/;

/**
 * 删除一句台词时要替换的起点：把它前面的说话人标签一并吃掉。
 * 只删台词不删标签，正文里就会留下"女鬼内心台词："这种空标签——上游会把空标签当成
 * "这里应该有一句台词"，反而更容易自己编一句（gen 421 实测）。
 */
function removalStart(text: string, index: number) {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const before = text.slice(lineStart, index);
  const cued = SPEECH_LABEL_TAIL.exec(before);
  if (cued) return lineStart + cued.index;
  const bare = BARE_LABEL_TAIL.exec(before);
  if (bare) return lineStart + bare.index + (bare[0].length - bare[1].length - 1);
  return index;
}

const H3_SECTION_NAMES = 'subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music';

/**
 * 段落标题的位置。分段导演常把整段写成一行（"…后。summary：…。integrated_multimodal_description：…"），
 * 并且用全角冒号；只认「行首 + 半角冒号」会定位不到时间线，summary 里的台词就被当成正文台词
 * 保留下来，同一句于是被说两遍。
 */
function sectionHeadings(prompt: string) {
  const pattern = new RegExp(`(?:^|[\\n。；;])[ \\t]*(${H3_SECTION_NAMES})\\s*[:：]`, 'gi');
  const headings: Array<{ name: string; start: number; end: number }> = [];
  for (const match of prompt.matchAll(pattern)) {
    const start = match.index + match[0].indexOf(match[1]);
    headings.push({ name: match[1].toLowerCase(), start, end: match.index + match[0].length });
  }
  return headings;
}

function timelineRange(prompt: string) {
  const headings = sectionHeadings(prompt);
  const body = headings.find(heading => heading.name === 'detailed_description' || heading.name === 'integrated_multimodal_description');
  if (!body) return undefined;
  const next = headings.find(heading => heading.start > body.start);
  return { start: body.end, end: next ? next.start : prompt.length };
}

const ANY_QUOTE = /[“"「『]([^”"」』\r\n]{1,80})[”"」』]/g;

/**
 * summary 是整片简述，不是台词稿：`<d>` 块与引号内容都不属于它。装配器每次渲染
 * summary 都先过一遍这里，否则同一句台词会在镜头里被念第二遍（镜头与 summary 里
 * 出现同一个说话人时尤其明显）。返回 `removed` 便于调用方如实告警。
 */
export function stripH3SummaryDialogue(text: string) {
  let removed = 0;
  const withoutBoxes = String(text || '').replace(/<d>[\s\S]*?<\/d>/gi, () => {
    removed += 1;
    return '';
  });
  const withoutQuotes = withoutBoxes.replace(ANY_QUOTE, () => {
    removed += 1;
    return '';
  });
  return {
    text: withoutQuotes
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+([，。；、：,.!?！？])/g, '$1')
      .trim(),
    removed,
  };
}

/** summary 段里的所有引号：摘要是剧情概述、不逐字念台词，这些引号只会变成第二份台词。 */
function summaryQuoteSpans(prompt: string) {
  const headings = sectionHeadings(prompt);
  const spans: Array<{ index: number; end: number; text: string }> = [];
  for (const summary of headings.filter(heading => heading.name === 'summary')) {
    const next = headings.find(heading => heading.start > summary.start);
    const end = next ? next.start : prompt.length;
    for (const match of prompt.slice(summary.end, end).matchAll(ANY_QUOTE)) {
      const index = summary.end + match.index;
      spans.push({ index, end: index + match[0].length, text: match[1].trim() });
    }
  }
  return spans;
}

type Speech = {
  index: number; end: number; text: string; box: string; kind: 'box' | 'quote'; inTimeline: boolean;
  speaker?: string; character?: string;
};

/** Every place a prompt already carries speech: formatted <d> blocks plus cued quotes. */
function readSpeech(
  prompt: string,
  timeline: { start: number; end: number } | undefined,
  options: { scriptForm?: boolean } = {},
): Speech[] {
  const boxes = [...prompt.matchAll(/<d>\[([^\]\r\n]+)\]([\s\S]*?)<\/d>/g)].map(match => ({
    index: match.index, end: match.index + match[0].length, kind: 'box' as const,
    text: match[2].trim(), box: canonicalBox(match[1], match[2]),
  }));
  const anchors: Speech[] = boxes.map(box => ({
    ...box, inTimeline: !timeline || (box.index >= timeline.start && box.index < timeline.end),
  }));
  // 剧本里反向成对的中文引号也可标记对白。等长替换，保留原文位置。
  const quoted = options.scriptForm
    ? prompt.replace(/(说|讲|广东话|粤语|廣東話|粵語)([ \t]*[:：]?[ \t]*)”([^“”\r\n]+)“/g, '$1$2“$3”')
    : prompt;
  const spans = quotedSpans(quoted);
  for (const span of options.scriptForm ? scriptSpeechSpans(prompt) : []) {
    // 已被引号形式认出来的句子不重复计算（"说：“……”" 会同时命中两种写法）。
    if (spans.some(existing => span.index < existing.end && existing.index < span.end)) continue;
    spans.push(span);
  }
  const scriptCantonese = options.scriptForm && /(?:广东话|粤语|廣東話|粵語)/.test(quoted);
  for (const span of spans) {
    if (boxes.some(box => span.index >= box.index && span.index < box.end)) continue;
    const cuePrefix = quoted.slice(Math.max(0, span.index - 60), span.index);
    const directCantonese = options.scriptForm && (
      /^\s*(?:广东话|粤语|廣東話|粵語)\s*[:：]?\s*[“"「『]/.test(quoted)
      || /(?:广东话|粤语|廣東話|粵語)[^。！？!?；;“”]{0,16}$/.test(cuePrefix)
    );
    anchors.push({
      ...span, kind: 'quote',
      box: canonicalBox(
        directCantonese || (scriptCantonese && canonicalLanguage(span.text) === 'Chinese')
          ? 'Cantonese' : canonicalLanguage(span.text),
        span.text,
      ),
      inTimeline: !timeline || (span.index >= timeline.start && span.index < timeline.end),
    });
  }
  return anchors.sort((a, b) => a.index - b.index);
}

function identify(items: Speech[], prompt: string,
  characterIn: (text: string) => Pick<CharacterSnapshot, 'name' | 'description'> | undefined,
  speakerCharacters: Map<string, Pick<CharacterSnapshot, 'name' | 'description'>>,
  // 单人场景的兜底：整段只登记了一个人物时，没写名字前缀的台词也归他。否则同一段会一半
  // [Cantonese]、一半 [Chinese]（老华那段的第 1 句是粤语、后两句成了中文），模型中途换语言。
  fallbackCharacter?: Pick<CharacterSnapshot, 'name' | 'description'>) {
  items.forEach((item, position) => {
    const start = Math.max(prompt.lastIndexOf('\n', item.index - 1) + 1, items[position - 1]?.end || 0);
    const prefix = prompt.slice(start, item.index);
    item.speaker = prefix.match(/\(S\d+(?:,S\d+)*\)/g)?.at(-1);
    const character = characterIn(prefix)
      || (item.speaker ? speakerCharacters.get(item.speaker) : undefined)
      || fallbackCharacter;
    item.character = character?.name;
    if (item.box.startsWith('<d>[Chinese]') && characterUsesCantonese(character || { name: '', description: prefix })) {
      item.box = item.box.replace('[Chinese]', '[Cantonese]');
    }
  });
}

function applyEdits(prompt: string, edits: Array<{ index: number; end: number; text: string }>) {
  let result = '', cursor = 0;
  for (const edit of [...edits].sort((a, b) => a.index - b.index)) {
    if (edit.index < cursor) continue;
    result += prompt.slice(cursor, edit.index) + edit.text;
    cursor = edit.end;
  }
  return result + prompt.slice(cursor);
}

export type DialogueMismatchReason = 'duplicate' | 'speaker' | 'invented' | 'missing' | 'order';

export type DialogueMismatch = {
  reason: DialogueMismatchReason;
  /** 1-based position of the speech event in the shot timeline. */
  index: number;
  /** What the optimized prompt wrote there — or, when a line is missing, what it has instead. */
  optimizedLine?: string;
  /** The scripted words that should have been spoken. */
  scriptLine?: string;
};

export type DialoguePolicyReport = {
  prompt: string;
  /** Speech events that matched the script only after punctuation/whitespace was ignored. */
  warning?: string;
  normalizedPunctuation: number;
};

/** 按名字找剧本里最近一次提到的角色（用于说话人归属与粤语判定）。 */
function characterLookup(characters: Pick<CharacterSnapshot, 'name' | 'description'>[]) {
  return (text: string) => characters
    .map(character => ({ character, at: text.lastIndexOf(character.name) }))
    .filter(match => match.character.name && match.at >= 0)
    .sort((a, b) => b.at - a.at || b.character.name.length - a.character.name.length)[0]?.character;
}

function speakerCharacterMap(texts: string[], characterIn: (text: string) => Pick<CharacterSnapshot, 'name' | 'description'> | undefined) {
  const map = new Map<string, Pick<CharacterSnapshot, 'name' | 'description'>>();
  for (const text of texts) {
    for (const speaker of text.matchAll(/\(S\d+(?:,S\d+)*\)/g)) {
      const character = characterIn(text.slice(text.lastIndexOf('\n', speaker.index - 1) + 1, speaker.index));
      if (character && !map.has(speaker[0])) map.set(speaker[0], character);
    }
  }
  return map;
}

/**
 * 剧本的规范版本：把台词（含不加引号的"角色：台词"）统一写成 <d> 形式，别的什么都不改。
 * 与 withH3DialoguePolicyReport 不同，这里不要求 1:1 对齐，所以"剧本 → 剧本"永远可以成功：
 * 修复链路需要一个稳定的剧本基准，也需要一条最终兜底可提交的稿子。
 */
export function canonicalizeH3DialogueSource(
  source: string,
  characters: Pick<CharacterSnapshot, 'name' | 'description'>[] = [],
) {
  const script = cleanPrompt(source);
  const speeches = readSpeech(script, timelineRange(script), { scriptForm: true })
    .filter(speech => speech.inTimeline);
  if (!speeches.length) return script;
  const characterIn = characterLookup(characters);
  identify(speeches, script, characterIn, speakerCharacterMap([script], characterIn));
  return applyEdits(script, speeches.map(speech => ({ index: speech.index, end: speech.end, text: speech.box })));
}

const UNPROVIDED_DIALOGUE = '优化结果的对白重复、改写、角色不符或含有未提供的对白';
const MISSING_DIALOGUE = '优化结果的对白遗漏、错序或角色与剧本不一致';
const REASON_TEXT: Record<DialogueMismatchReason, string> = {
  duplicate: '剧本里这句话只说一次，优化稿写了两遍',
  speaker: '用词与剧本相同，但说话人或角色对不上',
  invented: '剧本没有提供这句台词',
  missing: '剧本这句台词没有出现在优化稿的镜头时间线里',
  order: '剧本这句台词的先后顺序被改动',
};

/** The message names the line so the user can fix the script instead of guessing. */
function mismatchMessage(mismatch: DialogueMismatch, context: string, scriptLines: string[] = []) {
  const quoted = (value: string) => `「${value.length > 60 ? `${value.slice(0, 60)}…` : value}」`;
  const parts = [
    mismatch.optimizedLine ? `优化稿：${quoted(mismatch.optimizedLine)}` : null,
    mismatch.scriptLine ? `剧本：${quoted(mismatch.scriptLine)}` : null,
    // An invented line has no counterpart, so show what the script actually offers.
    mismatch.reason === 'invented' && scriptLines.length
      ? `剧本现有台词：${scriptLines.slice(0, 3).map(quoted).join('、')}`
      : null,
    REASON_TEXT[mismatch.reason],
  ].filter(Boolean);
  return `${context}（${parts.join('；')}），未提交视频。请修正镜头正文或关闭提示词优化后重试。`;
}

const clipped = (value: string) => (value.length > 200 ? `${value.slice(0, 200)}…` : value);

// Only an explicit whole-script instruction can turn an unrecognized script into silence.
function requestsSilence(source: string) {
  return /(?:^|[\n。！？；，,;.!?])\s*(?:全片|全程|整段|全段|视频)?\s*(?:(?:无|没有|不要|不加|禁止|不允许)(?:任何)?(?:对白|对话|台词|人声|说话)|(?:no|without)\s+(?:dialogue|dialog|speech|talking)|silent)\s*(?:$|[\n。！？；，,;.!?])/i.test(source);
}

// A plan locates literal source words. Repeated cues must account for every occurrence in order.
export function dialogueSourceFromPlan(source: string, plan?: string | null) {
  if (!plan || requestsSilence(source)) return source;
  const timeline = timelineRange(source);
  const known = readSpeech(source, timeline, { scriptForm: true });
  const edits: Array<{ index: number; end: number; text: string }> = [];
  const cues = new Map<string, string[]>();
  for (const match of plan.matchAll(/对白\[([A-Za-z][A-Za-z -]*)\]「([^「」\r\n]+)」/g)) {
    const words = match[2].trim();
    if (!words) continue;
    const languages = cues.get(words) || [];
    languages.push(match[1]);
    cues.set(words, languages);
  }
  for (const [words, languages] of cues) {
    const positions: number[] = [];
    const limit = timeline?.end ?? source.length;
    for (let start = timeline?.start ?? 0; start < limit;) {
      const index = source.indexOf(words, start);
      if (index < 0 || index + words.length > limit) break;
      start = index + words.length;
      const existing = known.find(item => index < item.end && item.index < start);
      if (existing) {
        if (existing.text.trim() !== words) continue;
      } else {
        const prefix = source.slice(0, index).split(/[\n。！？；，,;]/).pop() || '';
        if (VISIBLE_TEXT_MARK.test(prefix)) continue;
      }
      positions.push(index);
    }
    if (positions.length !== languages.length) continue;
    positions.forEach((index, i) => {
      const end = index + words.length;
      if (known.some(item => index < item.end && item.index < end)
        || edits.some(item => index < item.end && item.index < end)) return;
      let startAt = index, endAt = end;
      if (/[“「『"]/.test(source[startAt - 1] || '') && /[”」』"]/.test(source[endAt] || '')) {
        startAt -= 1;
        endAt += 1;
      }
      edits.push({ index: startAt, end: endAt, text: canonicalBox(languages[i], words) });
    });
  }
  return applyEdits(source, edits);
}

/**
 * `strict` (default) refuses to submit a prompt whose speech does not match the script 1:1.
 * `strict: false` is for re-sending a prompt that already produced a video (the 2K boost): the
 * words cannot be re-decided there, so extra or invented blocks are dropped instead of failing.
 *
 * Punctuation and whitespace never count as a difference: the script owns them, and a matched
 * line is rewritten as the script's box, so what is submitted stays verbatim.
 */
export function withH3DialoguePolicyReport(source: string, rendered: string, characters: Pick<CharacterSnapshot, 'name' | 'description'>[] = [], options: { strict?: boolean } = {}): DialoguePolicyReport {
  const strict = options.strict !== false;
  const script = cleanPrompt(source);
  const body = cleanPrompt(rendered);
  const speeches = readSpeech(script, timelineRange(script), { scriptForm: true }).filter(speech => speech.inTimeline);
  const anchors = readSpeech(body, timelineRange(body));
  const characterIn = characterLookup(characters);
  const speakerCharacters = speakerCharacterMap([script, body], characterIn);
  const soloCharacter = characters.length === 1 ? characters[0] : undefined;
  identify(speeches, script, characterIn, speakerCharacters, soloCharacter);
  identify(anchors, body, characterIn, speakerCharacters, soloCharacter);

  // Dialogue belongs only to the shot timeline. A stray <d> in summary/soundscape/music is a
  // format error and is removed so the same line cannot be spoken twice.
  // summary 里没有"说/说到"引导的引号（"再解释是夸饭馆「贵是贵的」"）也一律删掉：摘要从不逐字念台词，
  // 留着它就是给模型第二份台词，这是复读的主要来源。
  const straySummary = summaryQuoteSpans(body).map(span => ({
    index: removalStart(body, span.index), end: span.end, text: '',
  }));
  const edits: Array<{ index: number; end: number; text: string }> = [
    ...anchors.filter(anchor => !anchor.inTimeline)
      .map(anchor => ({ index: removalStart(body, anchor.index), end: anchor.end, text: '' })),
    ...straySummary,
  ];
  // 未识别出原文台词不等于用户要求静音。只清理镜头外的重复文本。
  if (!speeches.length) {
    const silent = requestsSilence(script);
    const hasDialogue = anchors.some(anchor => anchor.inTimeline);
    return {
      prompt: applyEdits(body, silent ? [
        ...anchors.map(anchor => ({ index: removalStart(body, anchor.index), end: anchor.end, text: '' })),
        ...straySummary,
      ] : edits),
      normalizedPunctuation: 0,
      ...(!silent && hasDialogue ? { warning: '原稿对白未能明确识别，已保留镜头内对白' } : {}),
    };
  }

  const used = new Set<Speech>();
  const matched: Speech[] = [];
  const timelineAnchors = anchors.filter(anchor => anchor.inTimeline);
  let normalizedPunctuation = 0;
  const detailsOf = (mismatch: DialogueMismatch) => ({
    dialogue_mismatch: {
      reason: mismatch.reason,
      index: mismatch.index,
      optimized_line: mismatch.optimizedLine || null,
      script_line: mismatch.scriptLine || null,
      script_lines: speeches.slice(0, 20).map(speech => clipped(speech.text)),
      optimized_lines: timelineAnchors.slice(0, 20).map(anchor => clipped(anchor.text)),
    },
  });
  /** Script lines whose words are these words once layout and punctuation are ignored. */
  const sameWords = (anchor: Speech) => speeches.filter(speech =>
    spokenWords(speech.text) === spokenWords(anchor.text)
    || spokenLetters(speech.text) === spokenLetters(anchor.text));
  const fail = (mismatch: DialogueMismatch, context: string): never => {
    throw new AppError({
      code: 'H3_DIALOGUE_MISMATCH',
      status: 422,
      message: mismatchMessage(mismatch, context, speeches.map(speech => speech.text)),
      details: detailsOf(mismatch),
    });
  };
  for (let index = 0; index < timelineAnchors.length; index++) {
    const anchor = timelineAnchors[index];
    const parts = [anchor];
    const pick = (acrossCut: boolean, normalize: (value: string) => string) => speeches.find(speech => !used.has(speech)
      && normalize(acrossCut ? parts.map(part => part.text).join('') : anchor.text) === normalize(speech.text)
      && !(speech.speaker && anchor.speaker && speech.speaker !== anchor.speaker)
      && !(speech.character && anchor.character && speech.character !== anchor.character));
    // Exact wording first, so a genuine rewrite is never excused by the relaxed pass.
    const find = (acrossCut: boolean) => {
      const exact = pick(acrossCut, spokenWords);
      if (exact) return { speech: exact, relaxed: false };
      const relaxed = acrossCut ? undefined : pick(false, spokenLetters);
      return relaxed ? { speech: relaxed, relaxed: true } : undefined;
    };
    // A paired native <scenetrans> continues one utterance across a cut instead of repeating it.
    let found = find(false);
    while (!found && anchor.text.endsWith('<scenetrans>')) {
      const next = timelineAnchors[index + parts.length];
      if (!next || !next.text.startsWith('<scenetrans>') || next.speaker !== anchor.speaker || next.character !== anchor.character) break;
      parts.push(next);
      found = find(true);
    }
    if (!found) {
      const same = sameWords(anchor);
      const diagnosis: DialogueMismatch = {
        reason: same.length
          ? same.every(speech => used.has(speech)) ? 'duplicate' : 'speaker'
          : 'invented',
        index: index + 1,
        optimizedLine: anchor.text.trim(),
        scriptLine: same[0]?.text,
      };
      if (strict) fail(diagnosis, UNPROVIDED_DIALOGUE);
      // A re-sent prompt keeps one copy per scripted line: the extra copy is the defect itself.
      edits.push({ index: removalStart(body, anchor.index), end: parts.at(-1)!.end, text: '' });
      index += parts.length - 1;
      continue;
    }
    const supplied = found.speech;
    if (found.relaxed) normalizedPunctuation += 1;
    used.add(supplied);
    matched.push(supplied);
    const opening = supplied.box.slice(0, supplied.box.indexOf(']') + 1);
    if (parts.length === 1 && !hasControlToken(anchor.text)) {
      // The script owns the words and punctuation; the body keeps only this one spoken copy.
      edits.push({ index: anchor.index, end: anchor.end, text: supplied.box });
    } else {
      const rewritten = parts.map((part, position) => `${opening} ${part.text}</d>`
        + (position + 1 < parts.length ? body.slice(part.end, parts[position + 1].index) : '')).join('');
      edits.push({ index: anchor.index, end: parts.at(-1)!.end, text: rewritten });
    }
    index += parts.length - 1;
  }
  if (strict && (matched.length !== speeches.length || matched.some((speech, index) => speech !== speeches[index]))) {
    const positions = matched.map(speech => speeches.indexOf(speech));
    const ordered = positions.every((value, index) => value > (index ? positions[index - 1] : -1));
    // 剧本那几句都在、只是优化稿漏了几行时，"遗漏"比按位置比对出来的"错序"准确得多（gen 421 实测）。
    // 一句都没对上（positions 为空）同样按"遗漏"报，缺的是剧本第一句。
    const gap = ordered && matched.length < speeches.length
      ? Math.max(0, positions.findIndex((value, index) => value !== index))
      : -1;
    if (gap >= 0) {
      fail({
        reason: 'missing',
        index: gap + 1,
        optimizedLine: timelineAnchors[gap - 1]?.text.trim(),
        scriptLine: speeches[gap]?.text,
      }, MISSING_DIALOGUE);
    }
    const wrongAt = matched.findIndex((speech, index) => speech !== speeches[index]);
    const position = wrongAt >= 0 ? wrongAt : matched.length;
    fail({
      reason: 'order',
      index: position + 1,
      optimizedLine: timelineAnchors[position]?.text.trim(),
      scriptLine: (speeches[position] || speeches[speeches.length - 1])?.text,
    }, MISSING_DIALOGUE);
  }
  return { prompt: applyEdits(body, edits), normalizedPunctuation };
}

export function withH3DialoguePolicy(source: string, rendered: string, characters: Pick<CharacterSnapshot, 'name' | 'description'>[] = [], options: { strict?: boolean } = {}): string {
  return withH3DialoguePolicyReport(source, rendered, characters, options).prompt;
}

export type DialogueRepairResult = DialoguePolicyReport & {
  method: 'none' | 'inline' | 'chat' | 'source';
  diagnosis: Record<string, unknown> | null;
};

export function buildH3DialogueRepairMessages(source: string, rendered: string) {
  return {
    system: [
      '修复视频镜头正文，只返回修复后的完整提示词，不输出解释、校验清单或规则段。',
      '原剧本决定每句对白、语言、说话人和先后顺序。台词逐字保留，只在相应镜头的 <d>[实际语言] 原文</d> 中出现一次；原剧本明确重复的台词保留其次数。',
      '删除优化稿自创或重复的台词，把改写的台词恢复原文，补回遗漏的台词并修正说话人。无对白的剧本不得补写对白、旁白或歌词。',
      '保留优化稿的章节、镜头、运镜、动作、时长、风格与素材编号。把正确对白融入对应镜头，不在 summary、声音字段或末尾再复制台词。',
      '保留每个说话人 (Sx) 前的身份与音色性别描述（如 The off-screen male voice）以及 <Subject N> (Sx) 绑定；未出镜的画外音不要绑成画面人物的台词，闭嘴声明放在该句 </d> 之后。',
      '不得改变原剧本的人物、事件、动作因果、结局、图片/音频绑定。跨切对白保留成对的 <scenetrans>，不得重说整句。',
    ].join('\n'),
    user: `原剧本（台词与角色以此为准）：\n${source}\n\n待修复的优化稿：\n${rendered}`,
  };
}

/**
 * Generation uses repair, not rejection. Fix an unambiguous slot locally; ask the optimizer
 * once for missing lines or mismatched speakers. If that repair is unavailable or still
 * wrong, submit the canonical original script instead of blocking or sending invented words.
 * Strict comparison is an internal verifier, never a demand that the user repair LLM output.
 */
const H3_SECTION_HEADINGS =
  /^(?:integrated_multimodal_description|detailed_description|overall_soundscape|non_diegetic_music|subject_definitions|summary|retention_analysis)\s*:/;

/** 最后一个镜头段落的结束位置：对白必须落在镜头里，不能掉到声音字段后面。 */
function lastShotInsertOffset(prompt: string): number | null {
  const marker = prompt.lastIndexOf('[Shot ');
  if (marker < 0) return null;
  const tail = prompt.slice(marker);
  const heading = tail.search(new RegExp(`\\n${H3_SECTION_HEADINGS.source}`, 'm'));
  const paragraph = tail.indexOf('\n\n');
  if (heading >= 0 && (paragraph < 0 || heading < paragraph)) return marker + heading;
  if (paragraph >= 0) return marker + paragraph;
  return prompt.length;
}

/**
 * 结构重建之后的对白兜底：把原剧本里还没出现在正文中的台词补写回最后一个镜头。
 *
 * 结构重建是一次新的模型调用，可能把台词整体丢掉；直接沿用重建稿等于让用户
 * 剧本里的台词消失，而退回裸剧本又会丢掉整个 H3 结构（#432）。这里只做一件
 * 最小的事——按原剧本逐字把缺失的 <d> 补进时间线，绝不改写已存在的台词。
 */
export function appendMissingScriptDialogue(source: string, rendered: string): { prompt: string; appended: number } {
  const canonical = canonicalizeH3DialogueSource(source, []);
  const boxes = canonical.match(/<d>\[[^\]]+\][^]*?<\/d>/g) || [];
  if (!boxes.length) return { prompt: rendered, appended: 0 };
  // 比较时只取台词正文：<d>[Chinese] 前缀里的语言标记不是台词的一部分。
  const words = (box: string) => spokenLetters(/^<d>\[[^\]]+\]([\s\S]*?)<\/d>$/.exec(box)?.[1] ?? box);
  const present = readSpeech(rendered, timelineRange(rendered)).map((speech) => spokenLetters(speech.text));
  const missing = boxes.filter((box) => !present.includes(words(box)));
  if (!missing.length) return { prompt: rendered, appended: 0 };
  const offset = lastShotInsertOffset(rendered);
  if (offset == null) return { prompt: rendered, appended: 0 };
  const head = rendered.slice(0, offset).replace(/\s+$/, '');
  const tail = rendered.slice(offset);
  return { prompt: `${head} ${missing.join(' ')}${tail}`.trimEnd(), appended: missing.length };
}

export async function repairH3DialoguePolicy(
  source: string,
  rendered: string,
  characters: Pick<CharacterSnapshot, 'name' | 'description'>[] = [],
  repair?: (messages: { system: string; user: string }) => Promise<string>,
  shotPlan?: string | null,
): Promise<DialogueRepairResult> {
  let diagnosis: Record<string, unknown> | null = null;
  try {
    const checked = withH3DialoguePolicyReport(source, rendered, characters);
    if (checked.warning) diagnosis = { reason: 'uncertain', warning: checked.warning };
    return { ...checked, method: checked.prompt === rendered ? 'none' : 'inline', diagnosis };
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'H3_DIALOGUE_MISMATCH') throw error;
    diagnosis = (error.details?.dialogue_mismatch as Record<string, unknown>) || null;
  }

  const canonicalScript = canonicalizeH3DialogueSource(source, characters);
  const scripted = readSpeech(canonicalScript, timelineRange(canonicalScript)).filter(speech => speech.inTimeline);
  const body = cleanPrompt(rendered);
  const anchors = readSpeech(body, timelineRange(body));
  const slots = anchors.filter(anchor => anchor.inTimeline);
  const speakerBefore = (prompt: string, speech: Speech) =>
    prompt.slice(prompt.lastIndexOf('\n', speech.index - 1) + 1, speech.index).match(/\(S\d+(?:,S\d+)*\)/g)?.at(-1);
  const compatible = (script: Speech, slot: Speech) => {
    const a = speakerBefore(canonicalScript, script), b = speakerBefore(body, slot);
    return !a || !b || a === b;
  };
  // A partial parse must not make a second, verbatim line look invented.
  const unresolved = slots.some(slot => slot.text && source.includes(slot.text)
    && !scripted.some(line => spokenLetters(line.text) === spokenLetters(slot.text)));
  if (unresolved) {
    return { prompt: rendered, normalizedPunctuation: 0, method: 'none', diagnosis,
      warning: '原稿另有未能确定归属的台词，已保留完整写手稿' };
  }
  let chosen: Speech[] = [];
  if (!['speaker', 'missing', 'order'].includes(String(diagnosis?.reason))
    && !slots.some(slot => hasControlToken(slot.text))
    && !scripted.some(speech => hasControlToken(speech.text))) {
    if (scripted.length === 1 && slots.length) {
      const slot = slots.find(slot => spokenWords(slot.text) === spokenWords(scripted[0].text)) || slots[0];
      if (compatible(scripted[0], slot)) chosen = [slot];
    } else if (scripted.length === slots.length && scripted.every((speech, index) => compatible(speech, slots[index]))) {
      chosen = slots;
    } else {
      let cursor = 0;
      for (const speech of scripted) {
        const index = slots.findIndex((slot, index) => index >= cursor
          && spokenWords(slot.text) === spokenWords(speech.text) && compatible(speech, slot));
        if (index < 0) break;
        chosen.push(slots[index]); cursor = index + 1;
      }
    }
  }
  if (scripted.length && chosen.length === scripted.length) {
    const replacements = new Map(chosen.map((slot, index) => [slot, scripted[index].box]));
    const candidate = applyEdits(body, anchors.map(anchor => {
      const replacement = replacements.get(anchor);
      return replacement
        ? { index: anchor.index, end: anchor.end, text: replacement }
        : { index: removalStart(body, anchor.index), end: anchor.end, text: '' };
    }));
    try {
      return { ...withH3DialoguePolicyReport(source, candidate, characters), method: 'inline', diagnosis };
    } catch { /* Ambiguous identity or placement: repair the complete timeline below. */ }
  }

  if (repair) {
    try {
      const candidate = await repair(buildH3DialogueRepairMessages(source, rendered));
      const references = [...new Set((`${source}\n${rendered}`).match(/<(?:Picture|Audio|Video) \d+>/g) || [])];
      if (candidate.trim() && references.every(reference => candidate.includes(reference))) {
        return { ...withH3DialoguePolicyReport(source, candidate, characters), method: 'chat', diagnosis };
      }
    } catch { /* Optimizer failure must not turn into a generation failure. */ }
  }
  // Keep the complete shot structure if the one repair attempt failed.
  if (/^\[Shot 1\]/m.test(body)) {
    if (diagnosis?.reason === 'missing') {
      const shots = [...body.matchAll(/^\[Shot (\d+)\]/gm)];
      const plan = shotPlan?.split(/\r?\n/) || [];
      const remaining = [...slots];
      const inserts: Array<{ index: number; end: number; text: string }> = [];
      for (const line of scripted) {
        const existing = remaining.findIndex(slot => spokenLetters(slot.text) === spokenLetters(line.text));
        if (existing >= 0) { remaining.splice(existing, 1); continue; }
        const locations = plan.flatMap((shot, i) => shot.includes('「' + line.text + '」') ? [i] : []);
        const target = shots.length === 1 ? 0 : locations.length === 1 && plan.length === shots.length ? locations[0] : -1;
        if (target < 0 || !shots[target]) continue;
        const start = shots[target].index;
        const offset = lastShotInsertOffset(body.slice(start, shots[target + 1]?.index));
        if (offset == null) continue;
        const at = start + offset;
        inserts.push({ index: at, end: at, text: ' ' + (line.speaker || '') + line.box + '\n' });
      }
      if (inserts.length) {
        try {
          const checked = withH3DialoguePolicyReport(source, applyEdits(body, inserts), characters);
          return { ...checked, method: 'inline', diagnosis };
        } catch (error) {
          if (!(error instanceof AppError) || error.code !== 'H3_DIALOGUE_MISMATCH') throw error;
        }
      }
    }
    return { prompt: rendered, normalizedPunctuation: 0, method: 'none', diagnosis,
      warning: '对白修复未通过，已保留修复前的完整分镜稿' };
  }
  return { prompt: canonicalScript, normalizedPunctuation: 0, method: 'source', diagnosis };
}

const CANTONESE_BOX = /<d>\[Cantonese\]([\s\S]*?)<\/d>/g;

/**
 * 标了 [Cantonese] 不等于台词就自动是粤语。剧本写的是普通话（"后来才知道，是夸饭馆的"），
 * 模型拿着粤语标签去读普通话句子，出来的是夹生腔——这就是"音色对、语气全错"的来源。
 *
 * 这里只做一件事：把 [Cantonese] 里的文字改写成地道粤语口语，标签、条数、顺序、专有名词都不动。
 * 任何一步不确定（模型挂了、条数对不上、长度异常）就原样放行：宁可腔调不准，也不能改掉用户写的台词。
 */
export async function localizeCantoneseDialogue(
  prompt: string,
  translate: (messages: { system: string; user: string }) => Promise<string>,
): Promise<{ prompt: string; converted: number }> {
  const boxes = [...prompt.matchAll(CANTONESE_BOX)];
  if (!boxes.length) return { prompt, converted: 0 };
  const lines = boxes.map(box => box[1].trim());
  let answer: string;
  try {
    answer = await translate(buildCantoneseMessages(lines));
  } catch {
    return { prompt, converted: 0 };
  }
  const converted = parseCantoneseLines(answer, lines.length);
  if (!converted) return { prompt, converted: 0 };
  // 一条进一条出：条数不对、冒出空行、或者长度翻了三倍，都当成改写失败，不提交。
  const sane = converted.every((line, index) =>
    line.trim().length > 0 && line.trim().length <= Math.max(24, lines[index].length * 3));
  if (!sane) return { prompt, converted: 0 };
  let result = prompt;
  for (let index = boxes.length - 1; index >= 0; index--) {
    const box = boxes[index];
    result = result.slice(0, box.index)
      + `<d>[Cantonese] ${converted[index].trim()}</d>`
      + result.slice(box.index + box[0].length);
  }
  return { prompt: result, converted: boxes.length };
}

function buildCantoneseMessages(lines: string[]) {
  return {
    system: [
      '把普通话台词改写成地道粤语口语，保持原意与说话人的身份语气。',
      '只返回 JSON：{"lines":["粤语台词", …]}，条数与顺序必须与输入完全一致。',
      '不增删句子、不合并拆分、不加解释或旁白、不改人名与专有名词。',
      '用香港口语用字（唔、係、嘅、咁、佢、嚟、睇、咩、咪、啦、囉），不要写成书面语。',
    ].join('\n'),
    user: JSON.stringify({ lines }),
  };
}

function parseCantoneseLines(answer: string, expected: number): string[] | null {
  const text = answer.replace(/^[\s\S]*?```(?:json)?/i, '').replace(/```[\s\S]*$/, '').trim() || answer.trim();
  const body = text.slice(text.indexOf('{') >= 0 ? text.indexOf('{') : 0, text.lastIndexOf('}') + 1 || undefined);
  try {
    const parsed = JSON.parse(body || text);
    const lines = Array.isArray(parsed) ? parsed : parsed?.lines;
    if (!Array.isArray(lines) || lines.length !== expected) return null;
    if (!lines.every(line => typeof line === 'string')) return null;
    return lines as string[];
  } catch {
    return null;
  }
}
