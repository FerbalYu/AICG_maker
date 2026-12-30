/**
 * 把"机器听到的"和"歌词表写的"对齐成一条可信的时间轴。
 *
 * 这是 MV 制作里唯一的时间事实来源：
 *   - 歌词表（人写的）是**文字**的权威；
 *   - ASR（机器听的）是**时间**的权威；
 *   - 两者对齐之后，每一段才知道自己该在第几秒唱哪一句。
 *
 * 没有这一层，按字数比例摊歌词只能得到"大概在第几秒"，实测平均错位 39 秒，
 * 最大 118 秒——画面里的人在母带还没唱到那句词的时候就把嘴张开了。
 *
 * 全部是纯函数：可以离线重放，也可以单测。
 */

export interface MvAsrWord {
  text: string;
  start: number;
  end: number;
  probability: number;
}

export interface MvAsrLine {
  text: string;
  start: number;
  end: number;
}

export interface MvLyricSheetLine {
  index: number;
  text: string;
  translation?: string;
}

export interface MvTimedWord {
  text: string;
  start: number;
  end: number;
  matched: boolean;
  estimated: boolean;
}

/** One lyric line, placed on the song's clock. */
export interface MvTimedLyric {
  /** The lyric sheet's text — the authority for the words. */
  text: string;
  /** What the ASR heard at that place — kept for comparison. */
  asr_text: string;
  /** Position in the lyric sheet (1-based). */
  sheet_index: number;
  /** Global seconds on the master. */
  start: number;
  end: number;
  /** Which production segment the line starts in. */
  segment_id: string | null;
  /** 0..1 — how well the sheet line matched the heard words. */
  confidence: number;
  /** True when the line was matched to the audio at all. */
  matched: boolean;
  words?: MvTimedWord[];
}

export interface MvSegmentWindow {
  segment_id: string;
  start_seconds: number;
  end_seconds: number;
}

export interface MvCueLine {
  /** Lyric sheet text (authoritative). */
  text: string;
  /** What the ASR heard. */
  asr_text: string;
  /** Position in the lyric sheet (1-based). */
  sheet_index: number;
  /** Seconds from the start of this segment. */
  start: number;
  end: number;
  global_start: number;
  global_end: number;
  /** The line is cut by a segment boundary and continues in the next one. */
  straddles: boolean;
  original_text?: string;
  continues_from_previous?: boolean;
  continues_to_next?: boolean;
  words?: MvTimedWord[];
}

/** What one production segment is supposed to sound like, to the second. */
export interface MvSegmentCues {
  segment_id: string;
  start_seconds: number;
  end_seconds: number;
  lines: MvCueLine[];
  /** Where the master is singing, in segment-local seconds. */
  vocal_windows: { start: number; end: number }[];
  /** Where the master is instrumental, in segment-local seconds. */
  silence_windows: { start: number; end: number }[];
  /** First singing moment of the segment, in segment-local seconds. */
  first_vocal_seconds: number | null;
  /** The lyric sheet text sung in this segment. */
  expected_text: string;
  /** What the ASR heard in this segment. */
  asr_text: string;
  asr_provider?: string;
  asr_warning?: string;
}

export interface MvVerification {
  verdict: 'pass' | 'fail';
  reasons: string[];
  /** Clip onset minus expected onset, in seconds. Negative = the clip sings early. */
  offset_seconds: number | null;
  expected_onset: number | null;
  actual_onset: number | null;
  /** Share of the expected keywords the clip actually sang. */
  keyword_coverage: number | null;
  text_similarity: number | null;
}

/** Tolerances of the acceptance check. They are the policy, so they live here. */
export const MV_VERIFY_TOLERANCE_SECONDS = 0.8;
export const MV_VERIFY_MIN_KEYWORD_COVERAGE = 0.2;
export const MV_VERIFY_MIN_TEXT_SIMILARITY = 0.18;

/** Silence shorter than this is a breath, not an instrumental gap. */
const MIN_SILENCE_SECONDS = 1;

export function tokenize(text: string): string[] {
  return text.toLowerCase().replace(/[’']/g, '').match(/[a-z0-9]+|[\u3400-\u9fff]/g) || [];
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'i', 'if', 'in', 'is', 'it',
  'my', 'no', 'of', 'on', 'or', 'so', 'that', 'the', 'to', 'was', 'with', 'you', 'your', 'me',
  'we', 'im', 'ive', 'dont', 'cant', 'am', 'all', 'get', 'got', 'do', 'did', 'have', 'not',
]);

function distinctiveTokens(text: string): string[] {
  return tokenize(text).filter((token) => token.length >= 4 && !STOP_WORDS.has(token));
}

/** 0..1 — how alike two words are. Exact match is 1, a shared stem is close. */
function tokenAffinity(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.length >= 4 && right.length >= 4 && (left.startsWith(right) || right.startsWith(left))) {
    return 0.8;
  }
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (shorter.length >= 4 && longer.includes(shorter)) return 0.7;
  return 0;
}

/**
 * A word that is far away from its own line was attributed to the wrong phrase.
 *
 * The forced alignment sometimes hangs a word on the next phrase when a long
 * instrumental break sits between them: "Babe, you came out of nowhere" was
 * heard as "of" at 12.66s and "nowhere" at 14.08s — 1.4 s later, after the
 * break. The line has to stay together, so such a word is demoted to an
 * estimate and put back inside the line it belongs to.
 */
const MAX_IN_LINE_WORD_GAP = 1.0;

function repairMisattributedWords(pieces: readonly string[][], words: MvTimedWord[]): void {
  let offset = 0;
  for (const piece of pieces) {
    const lineWords = words.slice(offset, offset + piece.length);
    offset += piece.length;
    for (let index = 0; index < lineWords.length; index += 1) {
      const word = lineWords[index];
      if (!word.matched) continue;
      let previous = -1;
      for (let scan = index - 1; scan >= 0; scan -= 1) {
        if (lineWords[scan].matched) { previous = scan; break; }
      }
      if (previous < 0) continue;
      if (word.start - lineWords[previous].end <= MAX_IN_LINE_WORD_GAP) continue;
      const before = lineWords[previous].end;
      let next = -1;
      for (let scan = index + 1; scan < lineWords.length; scan += 1) {
        if (lineWords[scan].matched) { next = scan; break; }
      }
      word.matched = false;
      word.estimated = true;
      if (next >= 0) {
        const after = lineWords[next].start;
        word.start = before;
        word.end = after;
      } else {
        word.start = before;
        word.end = before + 0.25;
      }
    }
  }
}

/**
 * Align two token sequences (Needleman–Wunsch).
 *
 * Whisper groups several sung lines into one utterance and garbles single
 * words, so a line-to-line comparison is not enough: the alignment has to be
 * done on words.
 */
function alignTokens(
  left: string[],
  right: string[],
): { pairs: [number, number][]; score: number } {
  const gap = -0.55;
  const rows = left.length + 1;
  const columns = right.length + 1;
  const matrix: number[][] = Array.from({ length: rows }, () => new Array<number>(columns).fill(0));
  const trace: Uint8Array[] = Array.from({ length: rows }, () => new Uint8Array(columns));

  for (let row = 1; row < rows; row += 1) {
    matrix[row][0] = matrix[row - 1][0] + gap;
    trace[row][0] = 1;
  }
  for (let column = 1; column < columns; column += 1) {
    matrix[0][column] = matrix[0][column - 1] + gap;
    trace[0][column] = 2;
  }

  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const affinity = tokenAffinity(left[row - 1], right[column - 1]);
      const diagonal = matrix[row - 1][column - 1] + (affinity > 0 ? affinity : -0.9);
      const up = matrix[row - 1][column] + gap;
      const side = matrix[row][column - 1] + gap;
      const best = Math.max(diagonal, up, side);
      matrix[row][column] = best;
      trace[row][column] = best === diagonal ? 0 : best === up ? 1 : 2;
    }
  }

  const pairs: [number, number][] = [];
  let row = left.length;
  let column = right.length;
  while (row > 0 || column > 0) {
    const move = row === 0 ? 2 : column === 0 ? 1 : trace[row][column];
    if (move === 0) {
      const affinity = tokenAffinity(left[row - 1], right[column - 1]);
      if (affinity > 0) pairs.push([row - 1, column - 1]);
      row -= 1;
      column -= 1;
    } else if (move === 1) {
      row -= 1;
    } else {
      column -= 1;
    }
  }
  pairs.reverse();
  return { pairs, score: matrix[rows - 1][columns - 1] };
}

function segmentOf(segments: readonly MvSegmentWindow[], time: number): string | null {
  const found = segments.find((segment) => time >= segment.start_seconds && time < segment.end_seconds);
  return found ? found.segment_id : segments.length ? segments[segments.length - 1].segment_id : null;
}

/**
 * Put every lyric line on the master's clock.
 *
 * The sheet is the sequence of words; the ASR is the sequence of sounds. They
 * are aligned word by word, and a line's time comes from the words it matched.
 * Lines the ASR never heard keep their place between their neighbours.
 */
export function alignLyricsToTimeline(input: {
  lines: readonly MvLyricSheetLine[];
  asrLines: readonly MvAsrLine[];
  asrWords?: readonly MvAsrWord[];
  segments: readonly MvSegmentWindow[];
  repairWordGaps?: boolean;
}): { timed: MvTimedLyric[]; unmatched: number[] } {
  const { lines, asrLines, asrWords = [], segments, repairWordGaps = true } = input;
  if (!lines.length) return { timed: [], unmatched: [] };
  const pieces = lines.map((line) => lyricWordPieces(line.text));
  const flat = pieces.flat();
  const sheetTokens = flat.map((word) => tokenize(word)[0]);
  const heardTokens: string[] = [];
  const heardTimes: { start: number; end: number }[] = [];
  const sourceWords = asrWords.length ? asrWords : asrLines.flatMap((line) => {
    const tokens = tokenize(line.text);
    return tokens.map((text, index) => ({ text,
      start: line.start + (line.end - line.start) * index / tokens.length,
      end: line.start + (line.end - line.start) * (index + 1) / tokens.length,
    }));
  });
  for (const word of sourceWords) {
    const tokens = tokenize(word.text);
    tokens.forEach((token, index) => {
      heardTokens.push(token);
      heardTimes.push({
        start: word.start + (word.end - word.start) * index / tokens.length,
        end: word.start + (word.end - word.start) * (index + 1) / tokens.length,
      });
    });
  }
  const { pairs } = alignTokens(sheetTokens, heardTokens);
  const matches = new Map(pairs.map(([sheetIndex, heardIndex]) => [sheetIndex, heardIndex]));
  const words: MvTimedWord[] = flat.map((text, index) => {
    const heardIndex = matches.get(index);
    const time = heardIndex == null ? null : heardTimes[heardIndex];
    return { text, start: time?.start ?? 0, end: time?.end ?? 0,
      matched: heardIndex != null, estimated: !asrWords.length || heardIndex == null };
  });
  // 只为未听清的词插值，不移动后面已有实测时间的词。估计值在界面明确标识。
  const lineBounds: { start: number; end: number }[] = [];
  pieces.reduce((total, piece) => {
    lineBounds.push({ start: total, end: total + piece.length });
    return total + piece.length;
  }, 0);
  let cursor = 0;
  while (cursor < words.length) {
    if (words[cursor].matched) { cursor += 1; continue; }
    let next = cursor;
    while (next < words.length && !words[next].matched) next += 1;
    const hasNext = next < words.length;
    const nextLineStart = hasNext
      ? (asrLines.find((line) => line.start <= words[next].start && line.end > words[next].start)?.start ?? words[next].start)
      : 0;
    const previousEnd = cursor > 0 ? words[cursor - 1].end : 0;
    const end = hasNext
      ? Math.max(nextLineStart, words[next].start)
      : (asrLines.find((line) => line.start <= previousEnd && line.end >= previousEnd)?.end ?? previousEnd);
    // 整行都没听清时（官方引擎漏掉的整段），用两边的空档补上；只要这一行还有
    // 听到的词，就守住旧约定：估计词不往前奏的空档里填。
    const lineHasHeardWord = lineBounds.some((bound) => {
      if (bound.end <= cursor || bound.start >= next) return false;
      return words.slice(bound.start, bound.end).some(word => word.matched);
    });
    const previous = cursor > 0
      ? (lineHasHeardWord ? Math.max(previousEnd, nextLineStart) : previousEnd)
      : end;
    const span = Math.max(0, end - previous);
    for (let index = cursor; index < next; index += 1) {
      words[index].start = previous + span * (index - cursor) / (next - cursor);
      words[index].end = previous + span * (index - cursor + 1) / (next - cursor);
    }
    cursor = next;
  }
  if (repairWordGaps) repairMisattributedWords(pieces, words);
  let offset = 0;
  const timed: MvTimedLyric[] = lines.map((line, lineIndex) => {
    const lineWords = words.slice(offset, offset + pieces[lineIndex].length);
    const heard = lineWords.map((_, index) => matches.get(offset + index))
      .filter((index): index is number => index != null).map((index) => heardTokens[index]);
    offset += lineWords.length;
    const hits = lineWords.filter((word) => word.matched).length;
    const start = lineWords[0]?.start ?? 0;
    return { text: line.text, asr_text: heard.join(' '), sheet_index: line.index,
      start, end: lineWords.at(-1)?.end ?? start, segment_id: segmentOf(segments, start),
      confidence: hits / Math.max(1, lineWords.length), matched: hits > 0, words: lineWords };
  });
  return { timed, unmatched: timed.flatMap((line, index) => line.matched ? [] : [index]) };
}

/** Confirmed lyrics supply text; cut ASR supplies primary timing, reference recovers omitted lines. */
export function reconcileCutLyrics(input: {
  lines: readonly MvLyricSheetLine[];
  reference: readonly MvTimedLyric[];
  asrLines: readonly MvAsrLine[];
  asrWords?: readonly MvAsrWord[];
  segments: readonly MvSegmentWindow[];
}): MvTimedLyric[] {
  const { timed } = alignLyricsToTimeline(input);
  // 全局匹配仅定位歌词顺序；正文和词时在每条切片 ASR 句子内重新核对。
  const sentenceOf = timed.map((line, index) => {
    const heard = line.words?.filter(word => word.matched) || [];
    const reference = input.reference[index];
    let best = -1;
    let score = 0;
    input.asrLines.forEach((sentence, sentenceIndex) => {
      const support = heard.length
        ? heard.filter(word => word.end > sentence.start && word.start < sentence.end).length
        : reference ? Math.max(0, Math.min(reference.end, sentence.end) - Math.max(reference.start, sentence.start)) : 0;
      if (support > score) { best = sentenceIndex; score = support; }
    });
    return best;
  });
  const corrected = new Map<number, MvTimedLyric>();
  input.asrLines.forEach((sentence, sentenceIndex) => {
    const indices = sentenceOf.flatMap((owner, index) => owner === sentenceIndex ? [index] : []);
    if (!indices.length) return;
    const local = alignLyricsToTimeline({ lines: indices.map(index => input.lines[index]),
      asrLines: [sentence], asrWords: input.asrWords?.filter(word => word.end > sentence.start && word.start < sentence.end),
      segments: input.segments }).timed;
    indices.forEach((index, localIndex) => corrected.set(index, local[localIndex]));
  });
  return timed.map((global, index) => {
    const sentence = input.asrLines[sentenceOf[index]];
    const line = corrected.get(index) || global;
    // 实测词确实分属两个裁片时保留逐词跨段；估计词不能证明跨段。
    const heardSegments = new Set(global.words?.filter(word => word.matched)
      .map(word => segmentOf(input.segments, (word.start + word.end) / 2)));
    if (heardSegments.size > 1) return global;
    if (line.matched && sentence) {
      const clamp = (time: number) => Math.max(sentence.start, Math.min(sentence.end, time));
      const start = clamp(line.start);
      const end = clamp(line.end);
      if (end <= start) return line;
      return { ...line, start, end,
        words: line.words?.map(word => ({ ...word, start: clamp(word.start), end: clamp(word.end) })) };
    }
    const reference = input.reference[index];
    if (!reference || !reference.matched || reference.end <= reference.start) return line;
    // 漏掉的整句只在实际 ASR 句子内部补齐，不把母带句首溢出到相邻裁片。
    // 句子和母带时间完全不搭时，说明这句落在这段的空档里，保留母带自己估出来的时间。
    const overlaps = Boolean(sentence) && reference.start < sentence!.end && reference.end > sentence!.start;
    const start = overlaps ? Math.max(reference.start, sentence!.start) : reference.start;
    const end = overlaps ? Math.min(reference.end, sentence!.end) : reference.end;
    if (end <= start) return line;
    return { ...reference, start, end, segment_id: segmentOf(input.segments, start), matched: false, confidence: 0,
      words: lyricWordPieces(reference.text).map((text, wordIndex, all) => ({ text,
        start: start + (end - start) * wordIndex / all.length,
        end: start + (end - start) * (wordIndex + 1) / all.length,
        matched: false, estimated: true })) };
  });
}

/**
 * Cut one transcript into per-segment slices.
 *
 * The official ASR refuses short instrumental cuts ("No clear speaker was
 * detected"), and the local model hallucinates on them, so the master is
 * transcribed once and the cuts are taken out of that one result. Times are
 * segment-local, exactly like a per-cut transcription.
 */
export function sliceTranscriptToWindows(
  transcript: { lines: readonly MvAsrLine[]; words: readonly MvAsrWord[] },
  windows: readonly MvSegmentWindow[],
): Map<string, { lines: MvAsrLine[]; words: MvAsrWord[] }> {
  const slices = new Map<string, { lines: MvAsrLine[]; words: MvAsrWord[] }>();
  for (const window of windows) {
    const offset = window.start_seconds;
    const lines = transcript.lines
      .filter(line => line.start < window.end_seconds && line.end > window.start_seconds)
      .map(line => ({ text: line.text, start: Math.max(0, line.start - offset), end: Math.max(0, line.end - offset) }));
    const words = transcript.words
      .filter(word => word.start < window.end_seconds && word.end > window.start_seconds)
      .map(word => ({ text: word.text, start: Math.max(0, word.start - offset), end: Math.max(0, word.end - offset), probability: word.probability }));
    slices.set(window.segment_id, { lines, words });
  }
  return slices;
}

/** 保留原词大小写、缩写和句尾标点；中文按字对齐。 */
function lyricWordPieces(text: string): string[] {
  return text.match(/[\u3400-\u9fff]|['’]?[a-z0-9]+(?:['’][a-z0-9]+)*['’]?[.,!?;:]?/gi) || [];
}

function joinLyricWords(words: readonly { text: string }[]): string {
  return words.map((word) => word.text).join(' ').replace(/([\u3400-\u9fff]) (?=[\u3400-\u9fff])/g, '$1');
}

function mergeWindows(windows: { start: number; end: number }[], gap = 0.4): { start: number; end: number }[] {
  const sorted = [...windows].sort((left, right) => left.start - right.start);
  const merged: { start: number; end: number }[] = [];
  for (const window of sorted) {
    const last = merged[merged.length - 1];
    if (last && window.start - last.end <= gap) {
      last.end = Math.max(last.end, window.end);
      continue;
    }
    merged.push({ ...window });
  }
  return merged;
}

/**
 * A line only counts as singing when it carries more than one word.
 *
 * Whisper happily reports a single word over instrumental noise ("You" at
 * 214.96s in the test song, right after the last lyric). Treating that as a
 * vocal line would tell the video model to open its mouth in an empty outro.
 */
export function isSingingLine(line: MvAsrLine): boolean {
  return tokenize(line.text).length >= 2;
}

/** Include the neighbouring original lines so a shifted master timestamp cannot hide a cut's first/last lyric. */
export function segmentLyricCandidates(reference: readonly MvTimedLyric[], segment: MvSegmentWindow): MvTimedLyric[] {
  const indices = reference.flatMap((line, index) => line.end > segment.start_seconds - 10 && line.start < segment.end_seconds + 10 ? [index] : []);
  if (!indices.length) return [];
  return reference.slice(Math.max(0, indices[0] - 1), Math.min(reference.length, indices.at(-1)! + 2));
}

export function buildDirectSegmentCues(input: {
  segment: MvSegmentWindow;
  lines: readonly MvAsrLine[];
  words?: readonly MvAsrWord[];
  reference: readonly MvTimedLyric[];
}): MvSegmentCues {
  const { segment, lines, words = [], reference } = input;
  const duration = segment.end_seconds - segment.start_seconds;
  const heard = lines.filter(line => tokenize(line.text).length > 0 && line.end > line.start && line.start < duration && line.end > 0)
    .map(line => ({ text: line.text, start: segment.start_seconds + Math.max(0, line.start), end: segment.start_seconds + Math.min(duration, line.end) }));
  const nearby = segmentLyricCandidates(reference, segment);
  const heardWords = words.filter(word => word.end > 0 && word.start < duration)
    .map(word => ({ ...word, start: segment.start_seconds + Math.max(0, word.start), end: segment.start_seconds + Math.min(duration, word.end) }));
  const aligned = alignLyricsToTimeline({ lines: nearby.map(line => ({ index: line.sheet_index, text: line.text })), asrLines: heard, asrWords: heardWords, segments: [segment], repairWordGaps: false }).timed;
  let estimated = false;
  const timed = aligned.flatMap((line) => {
    // A zero-duration token still proves its text was recognized, but provides no timing boundary.
    const matched = (line.words || []).filter(word => word.matched && word.end >= word.start);
    const timedWords = matched.filter(word => word.end > word.start);
    const required = 2;
    const supported = timedWords.length > 0 && matched.length >= required && matched.some(word => tokenize(word.text).some(token => /[\u3400-\u9fff]/.test(token) || (token.length >= 4 && !STOP_WORDS.has(token))));
    const start = timedWords[0]?.start ?? 0;
    const end = timedWords.at(-1)?.end ?? start;
    // 母带只缩小候选歌词范围，不能决定本段归属或替切片生成时间。
    if (!supported || line.confidence < 0.5) return [];
    const uncertain = timedWords.length !== line.words?.length || !heardWords.length;
    estimated ||= uncertain;
    return [{ ...line, start, end, words: [{ text: line.text, start, end, matched: true, estimated: uncertain }] }];
  });
  const cues = buildSegmentCues({ asrLines: timed.map(line => ({ text: line.text, start: line.start, end: line.end })), timed, segments: [segment], includeSingleWords: true }).get(segment.segment_id)!;
  cues.asr_text = heard.map(line => line.text).join(' ');
  cues.asr_warning = estimated
    ? '识别结果存在错词或缺少词级时间，所列时间仍需试听核对。'
    : '时间来自自动识别，尚未逐句核验；识别缺句不会自动补入。';
  return cues;
}

/**
 * Build the per-segment cue sheet: when the master sings, what it sings, and
 * when it is silent.
 */
export function buildSegmentCues(input: {
  asrLines: readonly MvAsrLine[];
  timed?: readonly MvTimedLyric[];
  segments: readonly MvSegmentWindow[];
  includeSingleWords?: boolean;
}): Map<string, MvSegmentCues> {
  const { asrLines, timed = [], segments, includeSingleWords = false } = input;
  const cues = new Map<string, MvSegmentCues>();

  for (const segment of segments) {
    const duration = Math.max(0, segment.end_seconds - segment.start_seconds);
    const inside = asrLines.filter(
      (line) => line.start < segment.end_seconds && line.end > segment.start_seconds && (includeSingleWords ? tokenize(line.text).length > 0 : isSingingLine(line)),
    );
    const windows = inside.map((line) => ({
      start: Math.max(0, line.start - segment.start_seconds),
      end: Math.min(duration, line.end - segment.start_seconds),
    }));
    const vocalWindows = mergeWindows(windows);

    const silenceWindows: { start: number; end: number }[] = [];
    let cursor = 0;
    for (const window of vocalWindows) {
      if (window.start - cursor >= MIN_SILENCE_SECONDS) {
        silenceWindows.push({ start: cursor, end: window.start });
      }
      cursor = Math.max(cursor, window.end);
    }
    if (duration - cursor >= MIN_SILENCE_SECONDS) {
      silenceWindows.push({ start: cursor, end: duration });
    }

    // 同一原句可跨多个片段；只把本段真正唱到的词传给分镜和视频模型。
    const cueLines: MvCueLine[] = [];
    for (const entry of timed) {
      const source = entry.words || lyricWordPieces(entry.text).map((text, index, all) => ({
        text, start: entry.start + (entry.end - entry.start) * index / all.length,
        end: entry.start + (entry.end - entry.start) * (index + 1) / all.length,
        matched: entry.matched, estimated: true,
      }));
      const overlapping = source.filter((word) => word.end > segment.start_seconds && word.start < segment.end_seconds);
      if (!overlapping.length) continue;
      const startsBefore = entry.start < segment.start_seconds;
      const endsAfter = entry.end > segment.end_seconds;
      const clipped = overlapping.map((word) => ({ ...word,
        start: Math.max(0, word.start - segment.start_seconds),
        end: Math.min(duration, word.end - segment.start_seconds),
      }));
      cueLines.push({ text: joinLyricWords(overlapping), original_text: entry.text,
        asr_text: entry.asr_text, sheet_index: entry.sheet_index,
        start: clipped[0].start, end: clipped.at(-1)!.end,
        global_start: Math.max(entry.start, segment.start_seconds),
        global_end: Math.min(entry.end, segment.end_seconds),
        straddles: startsBefore || endsAfter, continues_from_previous: startsBefore,
        continues_to_next: endsAfter, words: clipped,
      });
    }

    cues.set(segment.segment_id, {
      segment_id: segment.segment_id,
      start_seconds: segment.start_seconds,
      end_seconds: segment.end_seconds,
      lines: cueLines,
      vocal_windows: vocalWindows,
      silence_windows: silenceWindows,
      first_vocal_seconds: vocalWindows.length ? vocalWindows[0].start : null,
      expected_text: cueLines.map((entry) => entry.text).join('\n'),
      asr_text: inside.map((line) => line.text).join(' '),
    });
  }
  return cues;
}

/** Dice coefficient over the token sets of two texts. */
export function textSimilarity(left: string, right: string): number {
  const leftTokens = new Set(tokenize(left));
  const rightTokens = new Set(tokenize(right));
  if (!leftTokens.size || !rightTokens.size) return 0;
  let shared = 0;
  for (const token of leftTokens) if (rightTokens.has(token)) shared += 1;
  return (2 * shared) / (leftTokens.size + rightTokens.size);
}

/** Share of the expected keywords the clip actually sang. */
export function keywordCoverage(expected: string, actual: string): number {
  const expectedTokens = distinctiveTokens(expected);
  if (!expectedTokens.length) return 1;
  const actualTokens = new Set(tokenize(actual));
  let hits = 0;
  for (const token of expectedTokens) {
    for (const heard of actualTokens) {
      if (tokenAffinity(token, heard) > 0) {
        hits += 1;
        break;
      }
    }
  }
  return hits / expectedTokens.length;
}

/**
 * Accept or reject a generated clip against the master's cue sheet.
 *
 * The clip is judged on the thing the final cut depends on: does the singing in
 * the picture happen when the master sings it? The words are a second check,
 * kept lenient because the model renders the song in its own way.
 */
export function evaluateSegmentClip(input: {
  cues: MvSegmentCues;
  clip: { lines: readonly MvAsrLine[]; words?: readonly MvAsrWord[] };
  tolerance?: number;
}): MvVerification {
  const tolerance = input.tolerance ?? MV_VERIFY_TOLERANCE_SECONDS;
  const { cues, clip } = input;
  const reasons: string[] = [];

  const clipWords = clip.words?.length
    ? clip.words
    : clip.lines.flatMap((line) =>
        tokenize(line.text).map((token) => ({
          text: token,
          start: line.start,
          end: line.end,
          probability: 1,
        })),
      );
  const actualOnset = clipWords.length ? clipWords[0].start : null;
  const clipText = clip.lines.map((line) => line.text).join(' ');
  const expectedOnset = cues.first_vocal_seconds;

  if (expectedOnset == null) {
    if (actualOnset != null) {
      reasons.push(
        `母带这一段没有人声（${cues.start_seconds}–${cues.end_seconds}s），生成片段却在 ${actualOnset.toFixed(2)}s 开口`,
      );
      return {
        verdict: 'fail',
        reasons,
        offset_seconds: null,
        expected_onset: null,
        actual_onset: actualOnset,
        keyword_coverage: null,
        text_similarity: null,
      };
    }
    return {
      verdict: 'pass',
      reasons: ['母带这一段是器乐，生成片段也没有人声'],
      offset_seconds: null,
      expected_onset: null,
      actual_onset: null,
      keyword_coverage: null,
      text_similarity: null,
    };
  }

  if (actualOnset == null) {
    reasons.push(`母带这一段在 ${expectedOnset.toFixed(2)}s 有人声，生成片段没有唱`);
    return {
      verdict: 'fail',
      reasons,
      offset_seconds: null,
      expected_onset: expectedOnset,
      actual_onset: null,
      keyword_coverage: null,
      text_similarity: null,
    };
  }

  const offset = actualOnset - expectedOnset;
  if (Math.abs(offset) > tolerance) {
    reasons.push(
      `开口时间差 ${offset > 0 ? '+' : ''}${offset.toFixed(2)}s（母带 ${expectedOnset.toFixed(2)}s，片段 ${actualOnset.toFixed(2)}s），超过 ${tolerance}s`,
    );
  }

  // Singing where the master is silent is the most visible break in the cut.
  for (const window of cues.silence_windows) {
    const inside = clipWords.filter((word) => word.start >= window.start && word.start < window.end);
    if (inside.length) {
      reasons.push(
        `片段在母带的器乐段（${window.start.toFixed(2)}–${window.end.toFixed(2)}s）里开了口`,
      );
      break;
    }
  }

  const similarity = textSimilarity(cues.expected_text || cues.asr_text, clipText);
  const coverage = keywordCoverage(cues.expected_text || cues.asr_text, clipText);
  if (cues.expected_text && similarity < MV_VERIFY_MIN_TEXT_SIMILARITY && coverage < MV_VERIFY_MIN_KEYWORD_COVERAGE) {
    reasons.push(`唱的词与母带不一致（相似度 ${similarity.toFixed(2)}，关键词覆盖 ${(coverage * 100).toFixed(0)}%）`);
  }

  return {
    verdict: reasons.length ? 'fail' : 'pass',
    reasons,
    offset_seconds: offset,
    expected_onset: expectedOnset,
    actual_onset: actualOnset,
    keyword_coverage: coverage,
    text_similarity: similarity,
  };
}
