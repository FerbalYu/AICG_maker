import { AppError } from './errors.js';
import type { MiniMaxH3ContextInput } from './minimax-h3-context.js';

export type H3PromptScenario = 'text-to-video' | 'first-frame' | 'first-and-last-frame' | 'last-frame' | 'full-reference';

type SectionName =
  | 'subject_definitions'
  | 'summary'
  | 'retention_analysis'
  | 'detailed_description'
  | 'integrated_multimodal_description'
  | 'overall_soundscape'
  | 'non_diegetic_music';

const BASE_SECTION_ORDER: SectionName[] = [
  'integrated_multimodal_description',
  'overall_soundscape',
  'non_diegetic_music',
];

const REFERENCE_SECTION_ORDER: SectionName[] = [
  'subject_definitions',
  'summary',
  'retention_analysis',
  'detailed_description',
  'overall_soundscape',
  'non_diegetic_music',
];

const VISUAL_RETENTION_MARKERS = [
  'fully_preserved',
  'partially_preserved',
  'attribute_transfer',
  'weak_reference',
];

const AUDIO_RETENTION_MARKERS = ['fully_copy', 'partially_copy', 'reference', 'weak_reference'];

export function getH3SectionOrder(scenario: H3PromptScenario): readonly SectionName[] {
  return scenario === 'full-reference' ? REFERENCE_SECTION_ORDER : BASE_SECTION_ORDER;
}

export function getH3PromptScenario(context: MiniMaxH3ContextInput): H3PromptScenario {
  const hasReferences = Boolean(context.referenceImageUrls?.some(Boolean));
  const hasFirstFrame = Boolean(context.imageUrl);
  const hasLastFrame = Boolean(context.lastFrameUrl);
  if (hasReferences) return 'full-reference';
  if (hasFirstFrame && hasLastFrame) return 'first-and-last-frame';
  if (hasFirstFrame) return 'first-frame';
  if (hasLastFrame) return 'last-frame';
  return 'text-to-video';
}

/**
 * H3 提示词的时长按请求本身走：AutoDL 实际允许 1–15 秒，MiniMax 官方的 4 秒下限由适配器在提交前
 * 拦。这里过去硬编码 4 秒下限，把 2 秒请求当成 4 秒，于是 0.5/1.0/1.5 秒的切点被判成"拥挤"并被
 * 重排到 1/2/3 秒——给一条 2 秒视频写出 3 秒的切点（#1160）。
 */
export function normalizeH3Duration(duration?: number | null) {
  const value = Number(duration);
  return Number.isFinite(value) ? Math.max(1, Math.min(15, Math.round(value))) : 6;
}

function fail(message: string): never {
  throw new AppError({
    code: 'H3_PROMPT_FORMAT_INVALID',
    message: `H3 提示词格式校验失败：${message}`,
    status: 502,
    retryable: true,
  });
}

function parseSections(prompt: string, expected: readonly SectionName[]) {
  const headingPattern = /^(subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music):[ \t]*/gm;
  const headings = [...prompt.matchAll(headingPattern)];
  if (headings.length !== expected.length) {
    fail(`必须包含且仅包含 ${expected.join('、')} 这些 section`);
  }
  headings.forEach((heading, index) => {
    if (heading[1] !== expected[index]) {
      fail(`section 顺序错误，期望 ${expected[index]}，实际 ${heading[1]}`);
    }
  });
  const sections = new Map<SectionName, string>();
  headings.forEach((heading, index) => {
    const start = (heading.index ?? 0) + heading[0].length;
    const end = index + 1 < headings.length ? headings[index + 1].index ?? prompt.length : prompt.length;
    const body = prompt.slice(start, end).trim();
    if (!body) fail(`${heading[1]} 不能为空`);
    sections.set(heading[1] as SectionName, body);
  });
  return sections;
}

const H3_SHOT_TIMESTAMP_PATTERN =
  /\[Shot[\s\u00a0\u3000]+(\d+)\](?:[\s\u00a0\u3000]*(?:[,;:：\-–—][\s\u00a0\u3000]*)?)?(?:[Aa]t|在)[\s\u00a0\u3000]+(\d{1,2})[:：](\d{1,2})(?:[.:：](\d{1,3}))?[,，、。]?/g;

/**
 * Chat models occasionally preserve the H3 timeline semantics while drifting
 * on casing, zero padding, millisecond precision, punctuation, or CJK spacing
 * around the timestamp. Canonicalize only an explicit timestamp immediately
 * following a later shot marker; strip the same pattern from [Shot 1], which
 * must not have a time. Do not invent a time for a shot that has none.
 */
function formatH3CutTime(seconds: number) {
  const totalMilliseconds = Math.round(seconds * 1000);
  const minutes = Math.floor(totalMilliseconds / 60000);
  const remaining = totalMilliseconds % 60000;
  const wholeSeconds = Math.floor(remaining / 1000);
  const milliseconds = remaining % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(wholeSeconds).padStart(2, '0')}.${String(milliseconds).padStart(3, '0')}`;
}

/**
 * 单镜最短可读时长。低于它只作为告警（`collectH3ShotDurationWarnings`），绝不再替作者改切点：
 * gen 421（15 秒恐怖喜剧）的优化稿把 Shot 2/3/4 写在 00:14.400/00:14.600/00:14.800，旧实现在
 * 这里按镜头数均匀重排；用户明确要求"我标了时间就按我的时间"，所以合法切点一律原样保留。
 */
export const H3_MIN_SHOT_SECONDS = 0.8;
/** 末镜要留出读结果的余量：与 h3-combat-timeline 的收尾口径一致。 */
export const H3_MIN_LAST_SHOT_SECONDS = 1.0;

function redistributeH3CutTimes(rawTimes: Array<number | null>, duration: number) {
  const laterCount = rawTimes.length - 1;
  if (laterCount <= 0) return rawTimes;
  const minStep = Math.min(0.2, duration / (laterCount + 2));
  const lastAllowed = duration - minStep;
  const firstAllowed = minStep;
  if (lastAllowed <= firstAllowed) {
    return rawTimes.map((_, index) => (index === 0 ? null : Math.max(minStep / 2, duration / 2)));
  }
  const usable = rawTimes.slice(1).map((value, index) => {
    const fallback = firstAllowed + ((lastAllowed - firstAllowed) * (index + 1)) / (laterCount + 1);
    if (value == null || !Number.isFinite(value)) return fallback;
    return Math.min(lastAllowed, Math.max(firstAllowed, value));
  });
  for (let index = 0; index < usable.length; index += 1) {
    const floor = index === 0 ? firstAllowed : usable[index - 1] + minStep;
    if (usable[index] < floor) usable[index] = floor;
  }
  for (let index = usable.length - 1; index >= 0; index -= 1) {
    const ceiling = index === usable.length - 1 ? lastAllowed : usable[index + 1] - minStep;
    if (usable[index] > ceiling) usable[index] = ceiling;
  }
  for (let index = 0; index < usable.length; index += 1) {
    const floor = index === 0 ? firstAllowed : usable[index - 1] + minStep;
    if (usable[index] < floor) usable[index] = floor;
  }
  return [null, ...usable.map((value) => Math.round(value * 1000) / 1000)];
}

function extractH3SectionRange(prompt: string, heading: 'detailed_description' | 'integrated_multimodal_description') {
  const match = new RegExp(`^${heading}:[ \\t]*`, 'im').exec(prompt);
  if (!match || match.index == null) return null;
  const start = match.index + match[0].length;
  const rest = prompt.slice(start);
  const nextHeading = rest.search(/\n(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music):[ \t]*/);
  const end = nextHeading >= 0 ? start + nextHeading : prompt.length;
  return { start, end };
}

function repairH3ShotTimeline(section: string, duration: number) {
  const shotPattern = /(?:^|\s)\[Shot\s+(\d+)\](?:\s+At\s+(\d{2}):(\d{2}\.\d{3}),)?/g;
  const shots = [...section.matchAll(shotPattern)];
  if (shots.length < 2) return section;
  const rawTimes = shots.map((shot, index) => {
    if (index === 0) return null;
    if (shot[2] == null) return null;
    return Number(shot[2]) * 60 + Number(shot[3]);
  });
  const needsRepair = shots.some((shot, index) => {
    if (index === 0) return false;
    if (shot[2] == null) return true;
    const time = Number(shot[2]) * 60 + Number(shot[3]);
    const previous = index === 1 ? 0 : Number(shots[index - 1][2]) * 60 + Number(shots[index - 1][3]);
    return !Number.isFinite(time) || time <= previous || time >= duration;
  });
  // 只在时间轴本身不成立（缺时间戳、非递增、越界）时才重排；已经写好且合法的切点原样保留，
  // 哪怕某一镜短到 0.2 秒——那是作者的标注，过短只由时长告警指出。
  if (!needsRepair) return section;
  const adjusted = redistributeH3CutTimes(rawTimes, duration);
  let cursor = 0;
  return section.replace(shotPattern, (match, shotNumber: string) => {
    const index = cursor;
    cursor += 1;
    const time = adjusted[index];
    const prefix = match.startsWith('[') ? '' : match[0];
    if (index === 0 || time == null) return `${prefix}[Shot ${Number(shotNumber)}]`;
    return `${prefix}[Shot ${Number(shotNumber)}] At ${formatH3CutTime(time)},`;
  });
}

export function normalizeH3ShotTimestamps(prompt: string, duration = 6) {
  const canonical = prompt.replace(
    H3_SHOT_TIMESTAMP_PATTERN,
    (match, shotNumber: string, minutes: string, seconds: string, milliseconds: string | undefined, offset: number, source: string) => {
      if (Number(shotNumber) === 1) {
        const next = source[offset + match.length];
        return next && !/\s/.test(next) ? '[Shot 1] ' : '[Shot 1]';
      }
      const normalizedMilliseconds = (milliseconds || '').padEnd(3, '0');
      return `[Shot ${shotNumber}] At ${minutes.padStart(2, '0')}:${seconds.padStart(2, '0')}.${normalizedMilliseconds},`;
    },
  );
  const range =
    extractH3SectionRange(canonical, 'detailed_description')
    || extractH3SectionRange(canonical, 'integrated_multimodal_description');
  if (!range) return canonical;
  const repaired = repairH3ShotTimeline(canonical.slice(range.start, range.end), duration);
  return `${canonical.slice(0, range.start)}${repaired}${canonical.slice(range.end)}`;
}

function ensureRef2VaStyleLead(prompt: string, scenario: H3PromptScenario) {
  if (scenario !== 'full-reference') return prompt;
  const heading = /^detailed_description:[ \t]*/im.exec(prompt);
  if (!heading || heading.index == null) return prompt;
  const start = heading.index + heading[0].length;
  const rest = prompt.slice(start);
  const nextHeading = rest.search(/\n(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music):[ \t]*/);
  const bodyEnd = nextHeading >= 0 ? start + nextHeading : prompt.length;
  const body = prompt.slice(start, bodyEnd);
  const leadingWhitespace = body.match(/^[\s\u00a0\u3000]*/)?.[0] ?? '';
  const trimmed = body.slice(leadingWhitespace.length);
  if (!/^\[Shot\s+1\]/.test(trimmed)) return prompt;
  const separator = leadingWhitespace.includes('\n') ? leadingWhitespace : '\n';
  const lead = 'Cinematic live-action coverage with consistent lighting, color, and identity continuity. ';
  return `${prompt.slice(0, start)}${separator}${lead}${trimmed}${prompt.slice(bodyEnd)}`;
}

function parseShots(body: string, duration: number) {
  const shotPattern = /(?:^|\s)\[Shot\s+(\d+)\](?:\s+At\s+(\d{2}):(\d{2}\.\d{3}),)?/g;
  const shots = [...body.matchAll(shotPattern)];
  if (!shots.length) fail('必须至少包含 [Shot 1]');
  let previousTime = 0;
  shots.forEach((shot, index) => {
    const number = Number(shot[1]);
    if (number !== index + 1) fail('镜头编号必须从 [Shot 1] 开始连续递增');
    const hasTime = shot[2] != null;
    if (index === 0 && hasTime) fail('[Shot 1] 不得带时间戳');
    if (index > 0 && !hasTime) fail(`后续镜头 [Shot ${number}] 必须带 At MM:SS.mmm 时间戳`);
    if (!hasTime) return;
    const minutes = Number(shot[2]);
    const seconds = Number(shot[3]);
    const time = minutes * 60 + seconds;
    if (seconds >= 60 || time <= previousTime || time >= duration) {
      fail(`[Shot ${number}] 的 cut time 必须严格递增且位于目标时长内`);
    }
    previousTime = time;
  });
  return shots.map((shot) => Number(shot[1]));
}

function sentenceCount(value: string) {
  const text = value.trim();
  if (text === 'N/A') return 0;
  // 英文句末要求空白或行尾，避免把 0.00 / 9.16 里的小数点算成句号；
  // 中文没有词间空格，。！？ 直接计数。
  const terminals = text.match(/[.!?](?=\s|$)|[。！？]/g)?.length || 0;
  return Math.max(1, terminals);
}

function validateSoundSection(name: string, body: string, maxSentences: number) {
  const count = sentenceCount(body);
  if (count > maxSentences) {
    fail(`${name} 最多允许 ${maxSentences} 句，或使用 N/A`);
  }
}

function validateAlignment(prompt: string, scenario: H3PromptScenario, duration: number, finalShot: number) {
  const lines = prompt.trim().split(/\r?\n/);
  if (scenario === 'text-to-video' || scenario === 'full-reference') return;
  if (lines.length < 3 || lines[1].trim() !== '') fail('关键帧对齐指令后必须有一个空行');
  const firstLine = lines[0];
  if (scenario === 'first-frame') {
    const expected = 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.';
    if (firstLine !== expected) fail('I2VA 首行对齐指令不符合官方格式');
    return;
  }
  if (scenario === 'first-and-last-frame') {
    const match = firstLine.match(
      /^How the reference pictures align with the target video — Picture 1 \(from Shot 1\) aligns with the 0\.00-second mark of the target video; Picture 2 \(from Shot (\d+)\) aligns with the (\d+\.\d{2})-second mark of the target video\.$/,
    );
    if (!match) fail('FL2VA 首行对齐指令不符合官方格式');
    if (Number(match[1]) !== finalShot) fail('FL2VA 的 Picture 2 必须引用实际最终镜头');
    if (Number(match[2]) !== duration) fail('FL2VA 尾帧时间必须与目标时长一致并保留两位小数');
    return;
  }
  const match = firstLine.match(
    /^How the reference pictures align with the target video — <Picture 1> \(from \[Shot (\d+)\]\) aligns with the (\d+\.\d{2})-second mark of the target video\.$/,
  );
  if (!match) fail('L2VA 首行对齐指令不符合官方格式');
  if (Number(match[1]) !== finalShot) fail('L2VA 的 Picture 1 必须引用实际最终镜头');
  if (Number(match[2]) !== duration) fail('L2VA 尾帧时间必须与目标时长一致并保留两位小数');
}

function validateReferenceLabels(sections: Map<SectionName, string>) {
  const definitions = sections.get('subject_definitions') || '';
  const retention = sections.get('retention_analysis') || '';
  const subjectTags = `${definitions}\n${sections.get('detailed_description') || ''}`.match(/<Subject\b[^>\n]*>/g) || [];
  if (subjectTags.some(label => !/^<Subject [1-9]\d*>$/.test(label))) {
    fail('Subject 标签必须使用数字编号，例如 <Subject 1>，不能使用人名');
  }
  const labels = [...definitions.matchAll(/<(Subject|Picture|Video|Audio)\s+(\d+)>/g)].map(
    (match) => `<${match[1]} ${match[2]}>`,
  );
  const definitionLines = [...definitions.matchAll(/^\s*<(Subject|Picture|Video|Audio)\s+(\d+)>.*$/gm)].map(
    (match) => `<${match[1]} ${match[2]}>`,
  );
  const uniqueLabels = [...new Set(labels)];
  const uniqueDefinitions = [...new Set(definitionLines)];
  if (!uniqueDefinitions.length) fail('subject_definitions 至少要定义一个引用内容');
  const allPromptLabels = [sections.get('summary'), sections.get('detailed_description')].join('\n');
  for (const label of [...new Set((allPromptLabels.match(/<(Subject|Picture|Video|Audio)\s+\d+>/g) || []))]) {
    if (!uniqueLabels.includes(label)) fail(`${label} 在 subject_definitions 中没有定义`);
  }
  for (const label of uniqueDefinitions) {
    const marker = label.startsWith('<Audio') ? AUDIO_RETENTION_MARKERS : VISUAL_RETENTION_MARKERS;
    // Accept harmless list punctuation or a colon after the label, but still
    // require the label and an allowed marker to occur on the same line.
    const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const line = retention
      .split(/\r?\n/)
      .find(
        (value) =>
          new RegExp(`^\\s*(?:[-*•]\\s*)?${escapedLabel}(?:\\s|[:：])`).test(value),
      );
    if (!line) fail(`${label} 缺少 retention_analysis 行`);
    if (!marker.some((value) => new RegExp(`\\b${value}\\b`).test(line))) {
      fail(`${label} 的 retention marker 不符合官方格式`);
    }
  }
}

function validateVoiceAndSpeakerRules(prompt: string, body: string) {
  // Treat each voiceover direction independently, ignoring quoted text and spoken words.
  // Mask with equal-length spaces so cue indices still point into the unmasked shot text.
  const directions = body.replace(/<d>[\s\S]*?<\/d>|"[^"\n]*"/g, match => ' '.repeat(match.length));
  const rawShots = body.split(/\[Shot \d+\]/);
  const maskedShots = directions.split(/\[Shot \d+\]/);
  for (let s = 0; s < maskedShots.length; s++) {
    const shot = maskedShots[s];
    const rawShot = rawShots[s] || '';
    const cues = [...shot.matchAll(/\bvoice[- ]?over\b/gi)];
    for (const [i, cue] of cues.entries()) {
      const end = cue.index + cue[0].length;
      const before = shot.slice(0, end);
      if (!/says in an off-screen voiceover$/i.test(before)) {
        fail('voiceover 必须使用 says in an off-screen voiceover');
      }
      if (!/[\p{L}\p{N}>）)\]]\s*\(S\d+(?:\s*,\s*S\d+)*\)\s+says in an off-screen voiceover$/iu.test(before)) {
        fail('voiceover 的 (Sx) 前必须写说话人身份或音色性别描述（如 The off-screen male voice (S1)），不能只写裸 (Sx)');
      }
      const afterCue = rawShot.slice(end, cues[i + 1]?.index);
      const closeBox = afterCue.indexOf('</d>');
      const afterBox = closeBox >= 0
        ? afterCue.slice(closeBox + 4).split(/\(S\d+(?:\s*,\s*S\d+)*\)/)[0]
        : '';
      if (!/lips remain completely closed/i.test(afterBox)) {
        fail('voiceover 的 </d> 后必须声明 lips remain completely closed（写清是谁嘴唇闭合，不要把未出镜的画外音绑成 <Subject N> 在说话）');
      }
    }
  }
  const parenthetical = [...prompt.matchAll(/\(([^()]*)\)/g)];
  for (const match of parenthetical) {
    if (/\bS\d+\b/.test(match[1]) && !/^S\d+(?:\s*,\s*S\d+)*$/.test(match[1].trim())) {
      fail(`speaker ID ${match[0]} 不符合 (S1) 或 (S1,S2) 格式`);
    }
  }
  const marker = '<scenetrans>';
  const total = prompt.split(marker).length - 1;
  if (!total) return;
  const error = '<scenetrans> 必须出现在跨切对白的连接两端，且相邻镜头的说话人必须一致';
  let pending: { shot: number; speaker: string } | undefined;
  let matched = 0;
  for (const [shot, text] of body.split(/\[Shot \d+\]/).entries()) {
    let offset = 0;
    let speaker = '';
    for (const block of text.matchAll(/(<scenetrans>\s*)?<d>\s*(?:\[[^\]\n]+\])?\s*([\s\S]*?)<\/d>(\s*<scenetrans>)?/g)) {
      const prefix = text.slice(offset, block.index);
      const id = prefix.match(/\(S\d+(?:\s*,\s*S\d+)*\)/g)?.at(-1);
      if (id) speaker = id.replace(/\s/g, '');
      offset = block.index + block[0].length;
      const words = block[2].trim();
      const incoming = !!block[1] || words.startsWith(marker);
      const outgoing = !!block[3] || words.endsWith(marker);
      if ((incoming || outgoing) && !words.replaceAll(marker, '').trim()) fail(error);
      if (incoming) {
        if (!pending || pending.shot + 1 !== shot || pending.speaker !== speaker) fail(error);
        pending = undefined;
        matched += 2;
      } else if (pending) fail(error);
      if (outgoing) {
        if (!shot || !speaker) fail(error);
        pending = { shot, speaker };
      }
    }
  }
  if (pending || matched !== total) fail(error);
}

function sectionRange(prompt: string, name: SectionName) {
  const heading = new RegExp(`^${name}:[ \\t]*`, 'm').exec(prompt);
  if (!heading || heading.index == null) return null;
  const start = heading.index + heading[0].length;
  const rest = prompt.slice(start);
  const nextHeading = rest.search(/\n(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music):[ \t]*/);
  return { start, end: nextHeading >= 0 ? start + nextHeading : prompt.length };
}

/**
 * 正文区（有参考图是 detailed_description，否则 integrated_multimodal_description）。
 * 镜头时间轴检查与校验器都按同一处取正文，避免两处各写一套 section 边界。
 */
export function h3ProseBodyRange(prompt: string) {
  return sectionRange(prompt, 'detailed_description') || sectionRange(prompt, 'integrated_multimodal_description');
}

function lineLabel(line: string) {
  const match = /^\s*(?:[-*•]\s*)?<(Subject|Picture|Video|Audio)\s+(\d+)>/.exec(line);
  return match ? `<${match[1]} ${match[2]}>` : '';
}

/**
 * 写手习惯给"只作为来源引用"的 <Picture N> 也开一行 retention，而规则 2/6 明确
 * 不许（引用不是可追踪单元）。这类行白占头部篇幅、稀释风格句的权重，所以按定义表
 * 做确定性清理：只保留在 subject_definitions 里真正定义过的标签行。
 */
export function dropUndefinedRetentionLines(prompt: string) {
  const definitions = sectionRange(prompt, 'subject_definitions');
  const retention = sectionRange(prompt, 'retention_analysis');
  if (!definitions || !retention) return prompt;
  const defined = new Set(
    prompt
      .slice(definitions.start, definitions.end)
      .split(/\r?\n/)
      .map(lineLabel)
      .filter(Boolean),
  );
  const lines = prompt.slice(retention.start, retention.end).split(/\r?\n/);
  const kept = lines.filter((line) => {
    const label = lineLabel(line);
    // `<Audio N>` 行不是“定义过才配保留”：声音标签按合同只活在这一节（正文与
    // subject_definitions 都不再写它），拿定义表当白名单会把它误删。
    if (label.startsWith('<Audio')) return true;
    return !label || defined.has(label);
  });
  if (kept.length === lines.length) return prompt;
  return `${prompt.slice(0, retention.start)}${kept.join('\n')}${prompt.slice(retention.end)}`;
}

/**
 * 反向检查（advisory）：subject_definitions 里定义过的 <Subject N> 必须在正文里被
 * 引用。gen 362 的 asset 1147 定义了 4 个 Subject，正文一个都没引用，照样通过校验，
 * optimize_warning 还是 null——正文因此没有绑定参考内容，参考图形同虚设。
 * 这里只产出告警，不拦生成：格式问题只警告，只有供应商/API 故障才拦。
 */
export function collectH3PromptWarnings(prompt: string, context: MiniMaxH3ContextInput) {
  const warnings: string[] = [];
  if (getH3PromptScenario(context) !== 'full-reference') return warnings;
  const definitions = sectionRange(prompt, 'subject_definitions');
  const body = sectionRange(prompt, 'detailed_description');
  if (!definitions || !body) return warnings;
  const defined = new Set(
    [...prompt.slice(definitions.start, definitions.end).matchAll(/<(Subject|Picture|Video|Audio)\s+\d+>/g)].map(
      (match) => match[0],
    ),
  );
  const used = new Set(
    [...prompt.slice(body.start, body.end).matchAll(/<(Subject|Picture|Video|Audio)\s+\d+>/g)].map(
      (match) => match[0],
    ),
  );
  const unusedSubjects = [...defined].filter((label) => label.startsWith('<Subject') && !used.has(label));
  if (unusedSubjects.length) {
    warnings.push(
      `subject_definitions 定义但正文未引用：${unusedSubjects.join('、')}；正文可能没有绑定这些参考内容`,
    );
  }
  return warnings;
}

export type H3ProseLanguage = 'cjk' | 'latin';

/**
 * 源提示语言判定的死区：判不出明确偏向就返回 mixed，调用方据此关闭语言守卫。
 * 误判成 latin 会把中文稿反向改写成英文，代价远大于漏检，所以宁可放过。
 */
const H3_SOURCE_LANGUAGE_RATIO = 1.5;
const H3_SOURCE_MIN_SIGNAL = 10;

/** 输出正文的语言信号下限，低于它才判定为"整篇被翻走"。 */
const H3_MIN_CJK_PROSE = 20;
const H3_MIN_LATIN_PROSE = 40;

const H3_CJK_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
const H3_LATIN_WORD = /[A-Za-z][A-Za-z'’-]*/g;

/**
 * 源提示的散文语言。H3 契约是"标签英文、散文跟源语言走"，中英混排时按携带镜头与
 * 动作描述的那一侧判定，而不是被 late-1980s / 35mm 这类零散媒介词带走。
 */
export function detectH3ProseLanguage(prompt: string): H3ProseLanguage | 'mixed' {
  const text = String(prompt || '');
  const cjk = (text.match(H3_CJK_CHAR) || []).length;
  const latinWords = (text.match(H3_LATIN_WORD) || []).length;
  if (cjk >= H3_SOURCE_MIN_SIGNAL && cjk >= latinWords * H3_SOURCE_LANGUAGE_RATIO) return 'cjk';
  if (latinWords >= H3_SOURCE_MIN_SIGNAL && latinWords >= cjk) return 'latin';
  return 'mixed';
}

/** 需要跟源语言走的节：正文 + 两个声音节（规则 5 也要求声音节与正文同语言）。 */
const H3_PROSE_SECTIONS: SectionName[] = [
  'detailed_description',
  'integrated_multimodal_description',
  'overall_soundscape',
  'non_diegetic_music',
];

const H3_CONTRACT_TOKENS: RegExp[] = [
  /^[ \t]*(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music)[ \t]*:[ \t]*/gm,
  /^[ \t]*(?:For the target video|How the reference pictures align with the target video)[^\n]*$/gm,
  /<d>[\s\S]*?<\/d>/g,
  /\[Shot\s+\d+\]/g,
  /\[[A-Za-z][^\]\n]*\]/g,
  /\bAt\s+\d{1,2}:\d{2}\.\d{3},?/g,
  /<[^<>\n]{0,40}>/g,
  /\b(?:N\/A|fully_preserved|partially_preserved|attribute_transfer|weak_reference|fully_copy|partially_copy|reference)\b/g,
  /\(\s*S\d+(?:\s*,\s*S\d+)*\s*\)/g,
  /"[^"\n]*"/g,
];

export interface H3ProseLanguageStats {
  cjk: number;
  latin: number;
}

export interface H3ProseSectionLanguage extends H3ProseLanguageStats {
  name: string;
}

/**
 * 统计一段文本的散文语言信号。标签、镜头标记、时间码、retention marker、对白盒、画面内
 * 可见文字的引号内容都是契约规定用英文或原样保留的，先剔除再计数，否则中文稿会被
 * <Picture 1> / fully_preserved 这类 token 拉高拉丁字母数。
 */
function countH3ProseLanguage(text: string, styleSentence: string): H3ProseLanguageStats {
  const collapsed = String(text || '').replace(/\s+/g, ' ');
  // 风格句是契约规定的英文固定句，不算正文语言。
  const masked = H3_CONTRACT_TOKENS.reduce(
    (value, pattern) => value.replace(pattern, ' '),
    styleSentence ? collapsed.split(styleSentence).join(' ') : collapsed,
  );
  return {
    cjk: (masked.match(H3_CJK_CHAR) || []).length,
    latin: (masked.match(/[A-Za-z]/g) || []).length,
  };
}

/**
 * 按节统计输出稿的散文语言。必须按节判定：实测的漂移是"头部/声音节还是中文、正文
 * 整段英文"（gen 362、368、370），把几节加起来统计会让这类稿子靠中文 summary 和
 * 声音节凑够信号量而蒙混过关。
 *
 * subject_definitions、summary、retention_analysis 不参与判定：那几节标签密集、篇幅短，
 * 统计不出可靠信号。结构还没成型（例如校验失败的回退稿）时退回全文统计。
 */
export function inspectH3ProseLanguage(
  prompt: string,
  options: { styleSentence?: string | null } = {},
): H3ProseSectionLanguage[] {
  const source = String(prompt || '');
  const style = String(options.styleSentence || '').replace(/\s+/g, ' ').trim();
  const sections = H3_PROSE_SECTIONS.flatMap((name) => {
    const range = sectionRange(source, name);
    if (!range) return [];
    return [{ name: name as string, text: source.slice(range.start, range.end) }];
  });
  const targets = sections.length ? sections : [{ name: 'prompt', text: source }];
  return targets
    .map((section) => ({ name: section.name, ...countH3ProseLanguage(section.text, style) }))
    .filter((section) => section.cjk > 0 || section.latin > 0);
}

function findLanguageViolation(
  section: H3ProseSectionLanguage,
  expected: H3ProseLanguage,
): string | null {
  // 双向都用信号量做门槛：N/A 和只有一两个词的声音节两边都不够，不会被判违规。
  const writtenInEnglish = section.cjk < H3_MIN_CJK_PROSE && section.latin >= H3_MIN_LATIN_PROSE;
  const writtenInChinese = section.latin < H3_MIN_LATIN_PROSE && section.cjk >= H3_MIN_CJK_PROSE;
  if (expected === 'cjk' && writtenInEnglish) {
    return `${section.name} 几乎全是英文（${section.cjk} 个中文字符、${section.latin} 个拉丁字母）`;
  }
  if (expected === 'latin' && writtenInChinese) {
    return `${section.name} 几乎全是中文（${section.cjk} 个中文字符、${section.latin} 个拉丁字母）`;
  }
  return null;
}

/**
 * 语言守卫（advisory，与格式校验同级）：源提示语言与输出散文语言不一致时返回告警
 * 文案，是否重写由调用方决定。
 *
 * 依据（generations.db，2026-09-18 回放）："标签保持英文、其余跟源语言"此前只写在写手
 * 的 system prompt 里，没有任何确定性校验。gen 369 与 gen 370 的源提示几乎是同一段中文，
 * 同通道、同模型，370 出中文正文、369 整篇出英文——软指令的非确定性遵从；同批里
 * gen 362、368、370 则是头部中文、正文整段英文。
 */
export function checkH3ProseLanguage(input: {
  sourcePrompt: string;
  prompt: string;
  styleSentence?: string | null;
  /**
   * 用户在创作栏显式选的散文语言（`prompt_language: 'en' | 'zh'`）。给出时它覆盖
   * 源提示判定，因此“英文脚本出中文稿”不再算漂移；不给出时沿用原行为。
   */
  target?: H3ProseLanguage | null;
}): string | null {
  const expected = input.target || detectH3ProseLanguage(input.sourcePrompt);
  if (expected === 'mixed') return null;
  const violations = inspectH3ProseLanguage(input.prompt, { styleSentence: input.styleSentence })
    .map((section) => findLanguageViolation(section, expected))
    .filter((item): item is string => Boolean(item));
  return violations.length ? `正文语言与源提示不一致：${violations.join('；')}` : null;
}


/**
 * Deterministic normalizations that never reject: canonical cut times and the
 * Ref2VA style lead. Used as the submitted prompt when validation is treated
 * as advisory, so a soft failure still ships the safest version we can build
 * without another model call.
 */
export function normalizeH3Prompt(prompt: string, context: MiniMaxH3ContextInput) {
  const scenario = getH3PromptScenario(context);
  const duration = normalizeH3Duration(context.duration);
  const normalized = dropUndefinedRetentionLines(
    normalizeH3ShotTimestamps(String(prompt || '').trim(), duration),
  );
  return ensureRef2VaStyleLead(normalized, scenario);
}

// A timed action, subtitle or sound is not a cut. Only use ranges attached to shot labels.
const SHOT_RANGE_LABEL = /(?:\[?shot\s*#?\d+\]?|(?:分镜|镜头|镜)\s*[一二三四五六七八九十百\d]+|第[一二三四五六七八九十百\d]+镜(?:头)?|切镜|切至|cut to)\s*[:：、.，,（(【\[\]】\-]*\s*$/i;
const H3_SCRIPT_RANGE_PATTERN =
  /(\d{1,3}(?:\.\d+)?)\s*[-–—~～至到]\s*(\d{1,3}(?:\.\d+)?)\s*(?:秒|s\b|sec(?:onds?)?\b)/gi;

/** 宽容地读出镜头时间戳：两位小数、缺 "At"、全角冒号都算，用于重排前后对比。 */
const H3_ANY_SHOT_TIME_PATTERN =
  /\[Shot[\s\u00a0\u3000]+(\d+)\][\s\u00a0\u3000]*(?:(?:[Aa]t|在)[\s\u00a0\u3000]*)?0{1,2}[:：](\d{1,2})(?:[.:：](\d{1,3}))?/g;

/** 同一形状，但连带吃掉时间戳后面的逗号/句号，供改写使用。 */
const H3_ANY_SHOT_TIME_REWRITE_PATTERN =
  /\[Shot[\s\u00a0\u3000]+(\d+)\][\s\u00a0\u3000]*(?:(?:[Aa]t|在)[\s\u00a0\u3000]*)?0{1,2}[:：]\d{1,2}(?:[.:：]\d{1,3})?[\s\u00a0\u3000]*[,，、。]?/g;

function readAnyShotTimes(prompt: string) {
  return [...String(prompt || '').matchAll(H3_ANY_SHOT_TIME_PATTERN)].map((match) => ({
    number: Number(match[1]),
    time: Number(match[2]) + Number(`0.${(match[3] || '0').padEnd(3, '0')}`),
  }));
}

const H3_SHOT_MARKER_COUNT_PATTERN = /\[Shot[\s\u00a0\u3000]+\d+\]/g;

/**
 * 从剧本里推导切点：只接受首尾相接、从 0 开始、能在目标时长内放下的区间链。
 * 链上出现倍数/年龄这类无关区间时按"跳过继续接"处理，不因为一句"持续 2-3 秒"整体放弃。
 */
export function deriveScriptCutTimes(scriptPrompt: string, durationInput?: number | null) {
  const duration = normalizeH3Duration(durationInput);
  const ranges = [...String(scriptPrompt || '').matchAll(H3_SCRIPT_RANGE_PATTERN)]
    .map((match) => ({ start: Number(match[1]), end: Number(match[2]) }))
    .filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start);
  if (ranges.length < 2) return null;
  const chain: Array<{ start: number; end: number }> = [];
  let expected = 0;
  for (const range of ranges) {
    if (Math.abs(range.start - expected) > 0.01) continue;
    chain.push(range);
    expected = range.end;
  }
  if (chain.length < 2 || Math.abs(chain[0].start) > 0.01) return null;
  if (expected > duration + 0.01) return null;
  // 剧本写的时间区间就是作者的时间：即使某一拍短于 H3_MIN_SHOT_SECONDS 也照用，过短只告警。
  return chain.slice(1).map((range) => Math.round(range.start * 1000) / 1000);
}

/**
 * 提交前的确定性重排：能算出剧本切点就按剧本改写；算不出来但时间轴把镜头挤在片尾时，
 * 由 normalizeH3Prompt 的均匀重排兜底，这里只负责把发生过的事说清楚（advisory）。
 */
export function retimeH3CutTimes(prompt: string, context: MiniMaxH3ContextInput) {
  const source = String(prompt || '');
  const duration = normalizeH3Duration(context.duration);
  const canonical = normalizeH3Prompt(source, context);
  const script = context.prompt || '';
  const shotRanges = [...script.matchAll(H3_SCRIPT_RANGE_PATTERN)].filter(match => {
    const prefix = script.slice(script.lastIndexOf('\n', match.index) + 1, match.index);
    const suffix = script.slice(match.index + match[0].length).match(/^[ \t:：、，,）)】\]-]*(\[?shot\s*#?\d+\]?|(?:分镜|镜头|镜)\s*[一二三四五六七八九十百\d]+|第[一二三四五六七八九十百\d]+镜(?:头)?)/i);
    return SHOT_RANGE_LABEL.test(prefix) || !!suffix;
  });
  const cuts = deriveScriptCutTimes(shotRanges.map(match => match[0]).join('\n'), duration);
  const scriptCuts = cuts && cuts.length + 1 === shotRanges.length ? cuts : null;
  if (scriptCuts) {
    const expectedShots = scriptCuts.length + 1;
    const markerCount = [...source.matchAll(H3_SHOT_MARKER_COUNT_PATTERN)].length;
    // 没有镜头标记说明送进来的根本不是镜头稿（例如对白修复回退到原剧本），不必拿区间去比。
    if (!markerCount) return { prompt: canonical, warning: null };
    if (markerCount !== expectedShots) {
      return {
        prompt: canonical,
        warning: `剧本写了 ${expectedShots} 个时间区间，优化稿有 ${markerCount} 个镜头，未能按剧本重排切点`,
      };
    }
    const rewritten = canonical.replace(H3_ANY_SHOT_TIME_REWRITE_PATTERN, (match, shotNumber: string) => {
      const number = Number(shotNumber);
      if (number <= 1) return match;
      const time = scriptCuts[number - 2];
      if (time == null) return match;
      return `[Shot ${number}] At ${formatH3CutTime(time)},`;
    });
    const applied = new Map(readAnyShotTimes(rewritten).map((shot) => [shot.number, shot.time]));
    const ok = scriptCuts.every((time, index) => {
      const value = applied.get(index + 2);
      return value != null && Math.abs(value - time) < 0.0005;
    });
    if (!ok) return { prompt: canonical, warning: null };
    if (rewritten === canonical) return { prompt: canonical, warning: null };
    return {
      prompt: rewritten,
      warning: `优化稿的镜头切点与剧本写的时间区间不一致，已按剧本区间改写为 ${scriptCuts.map(formatH3CutTime).join('、')}`,
    };
  }
  // 没有剧本区间就不再动切点：写在优化稿里的时间就是作者的时间，镜头过短只走时长告警。
  return { prompt: canonical, warning: null };
}

export function validateH3Prompt(prompt: string, context: MiniMaxH3ContextInput) {
  const scenario = getH3PromptScenario(context);
  const duration = normalizeH3Duration(context.duration);
  const normalized = normalizeH3Prompt(prompt, context);
  if (!normalized) fail('提示词不能为空');
  const expectedSections = getH3SectionOrder(scenario);
  const sections = parseSections(normalized, expectedSections);
  const body = sections.get(
    scenario === 'full-reference' ? 'detailed_description' : 'integrated_multimodal_description',
  ) as string;
  const shotNumbers = parseShots(body, duration);
  validateAlignment(normalized, scenario, duration, shotNumbers[shotNumbers.length - 1]);
  validateSoundSection('overall_soundscape', sections.get('overall_soundscape') as string, 4);
  validateSoundSection('non_diegetic_music', sections.get('non_diegetic_music') as string, 3);
  validateVoiceAndSpeakerRules(normalized, body);
  if (scenario === 'full-reference') {
    const summary = sections.get('summary') as string;
    if (!/^\[[^\]]+\]/.test(summary)) fail('summary 必须以方括号 task type 开头');
    const allowedTaskType = context.referenceAudioUrls?.length
      ? /^\[reference generation(?: \+ audio (?:reuse|reference))?\]/
      : /^\[reference generation\]/;
    if (!allowedTaskType.test(summary)) {
      fail('full-reference 必须使用 [reference generation]；有音频素材时可追加 audio reuse 或 audio reference');
    }
    validateReferenceLabels(sections);
    if (/^\[Shot 1\]/.test(body)) fail('Ref2VA 的 detailed_description 必须先写整体风格，再开始 [Shot 1]');
  }
  const allowedLabels = scenario === 'first-and-last-frame' ? ['<Picture 1>', '<Picture 2>'] : scenario === 'first-frame' || scenario === 'last-frame' ? ['<Picture 1>'] : [];
  if (scenario !== 'full-reference') {
    const labels = [...new Set(normalized.match(/<(Subject|Picture|Video|Audio)\s+\d+>/g) || [])];
    if (labels.some((label) => !allowedLabels.includes(label))) fail('基础模式包含未定义或不允许的引用标签');
  }
  return normalized;
}
