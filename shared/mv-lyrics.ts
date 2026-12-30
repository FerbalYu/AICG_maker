/**
 * Lyrics → song structure → production segment assignment.
 *
 * A music video starts from two facts the machine actually owns: the song's
 * timeline (the master decode, integer seconds per production segment) and the
 * lyrics. This module turns the second into the first: which words are sung
 * during which segment, and how the song is structured (verse / chorus).
 *
 * The structure is derived from repetition, not from audio analysis: a chorus
 * is the lyric sequence that comes back more than once. That is how a human
 * reads a lyric sheet, it is deterministic, and it needs no model call.
 *
 * Everything here is pure so it can be unit-tested and replayed offline.
 */

/** One sung line. `translation` holds the other language when the file has one. */
export interface MvLyricLine {
  /** 1-based position in the lyric sheet. */
  index: number;
  text: string;
  translation: string;
}

/**
 * A lyric sequence that occurs more than once — the chorus.
 *
 * `ranges` holds one entry per occurrence, in sheet order.
 */
export interface MvRecurringGroup {
  id: string;
  label: string;
  /** Lines per occurrence. */
  length: number;
  occurrences: number;
  ranges: { start: number; end: number }[];
}

export interface MvSongSection {
  /** `SEC01`, `SEC02`, … */
  id: string;
  label: string;
  kind: 'verse' | 'chorus';
  /** 1 for the first appearance of a recurring group. */
  occurrence: number;
  /** 1-based inclusive line range. */
  lineStart: number;
  lineEnd: number;
  lineCount: number;
}

export interface MvLyrics {
  lines: MvLyricLine[];
  groups: MvRecurringGroup[];
  sections: MvSongSection[];
  /** Which script carries the sung text. */
  primary: 'latin' | 'cjk';
  warnings: string[];
}

const CJK_PATTERN = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const LATIN_PATTERN = /[A-Za-z\u00c0-\u024f]/;

function scriptOf(text: string): 'cjk' | 'latin' | 'other' {
  if (CJK_PATTERN.test(text)) return 'cjk';
  if (LATIN_PATTERN.test(text)) return 'latin';
  return 'other';
}

/** Sings roughly one unit of time per word (latin) or per two characters (cjk). */
export function lyricLineWeight(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  if (scriptOf(trimmed) === 'cjk') return Math.max(1, Math.ceil(trimmed.length / 2));
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  return Math.max(1, words);
}

function normalizeKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function cleanSourceLine(raw: string): string {
  return raw
    .replace(/^#+\s*/, '')
    .replace(/^>\s?/, '')
    .replace(/^[-*+]\s+/, '')
    .trim();
}

/**
 * Parse a lyric sheet into lines.
 *
 * Handles the three shapes a lyric file actually comes in:
 *   - one line per lyric (`Babe, you came out of nowhere`);
 *   - a line plus its translation on the next line;
 *   - both on one line separated by `|`.
 *
 * The script that carries the text is decided by majority over the whole file,
 * so an English song with Chinese glosses keeps English as the sung text and an
 * all-Chinese song keeps Chinese.
 */
export function parseLyrics(raw: string): MvLyrics {
  const warnings: string[] = [];
  const sourceLines = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(cleanSourceLine);

  let cjkParts = 0;
  let latinParts = 0;
  for (const line of sourceLines) {
    if (!line) continue;
    for (const part of line.split('|')) {
      const script = scriptOf(part.trim());
      if (script === 'cjk') cjkParts += 1;
      else if (script === 'latin') latinParts += 1;
    }
  }
  const primary: 'latin' | 'cjk' = cjkParts > latinParts ? 'cjk' : 'latin';

  interface Candidate {
    text: string;
    translation: string;
  }
  const candidates: Candidate[] = [];

  for (const line of sourceLines) {
    if (!line) continue;
    const parts = line
      .split('|')
      .map((part) => part.trim())
      .filter(Boolean);
    if (!parts.length) continue;

    const cjk = parts.filter((part) => scriptOf(part) === 'cjk');
    const latin = parts.filter((part) => scriptOf(part) === 'latin');

    if (parts.length > 1 && cjk.length === 1 && latin.length === parts.length - 1) {
      candidates.push({
        text: primary === 'cjk' ? cjk[0] : latin.join(' '),
        translation: primary === 'cjk' ? latin.join(' ') : cjk[0],
      });
      continue;
    }
    if (parts.length > 1 && latin.length === 1 && cjk.length === parts.length - 1) {
      candidates.push({
        text: primary === 'cjk' ? cjk.join(' ') : latin[0],
        translation: primary === 'cjk' ? latin[0] : cjk.join(' '),
      });
      continue;
    }

    for (const part of parts) {
      const script = scriptOf(part);
      if ((primary === 'latin' && script === 'cjk') || (primary === 'cjk' && script === 'latin')) {
        // A translation line: it belongs to the line above it.
        const previous = candidates[candidates.length - 1];
        if (previous && !previous.translation) {
          previous.translation = part;
          continue;
        }
        if (primary === 'latin') warnings.push(`第 ${candidates.length + 1} 行的中文没有对应的原文，已单独成行。`);
        candidates.push({ text: part, translation: '' });
        continue;
      }
      candidates.push({ text: part, translation: '' });
    }
  }

  const lines: MvLyricLine[] = candidates.map((candidate, position) => ({
    index: position + 1,
    text: candidate.text,
    translation: candidate.translation,
  }));

  const groups = findRecurringGroups(lines);
  const sections = deriveSections(lines, groups);
  if (!lines.length) warnings.push('没有解析出任何歌词行。');
  return { lines, groups, sections, primary, warnings };
}

/**
 * Find the lyric sequences that come back more than once.
 *
 * A repeated run of two or more consecutive lines is a candidate chorus. The
 * longest candidates win, and overlapping candidates are dropped, so a full
 * chorus that also contains a shorter hook is counted once, at full length.
 */
export function findRecurringGroups(lines: MvLyricLine[]): MvRecurringGroup[] {
  const keys = lines.map((line) => normalizeKey(line.text));
  const candidates: { start: number; length: number; positions: number[] }[] = [];

  const maxLength = Math.min(16, keys.length);
  for (let length = maxLength; length >= 2; length -= 1) {
    const positions = new Map<string, number[]>();
    for (let start = 0; start + length <= keys.length; start += 1) {
      const sequence = keys.slice(start, start + length).join('\u0001');
      const bucket = positions.get(sequence) || [];
      bucket.push(start);
      positions.set(sequence, bucket);
    }
    for (const bucket of positions.values()) {
      if (bucket.length < 2) continue;
      candidates.push({ start: bucket[0], length, positions: bucket });
    }
  }
  if (!candidates.length) return [];

  // Longest first; on a tie the earliest occurrence wins.
  candidates.sort((left, right) => right.length - left.length || left.start - right.start);

  const taken: boolean[] = new Array(lines.length).fill(false);
  const groups: MvRecurringGroup[] = [];
  for (const candidate of candidates) {
    const ranges = candidate.positions.map((start) => ({
      start: start + 1,
      end: start + candidate.length,
    }));
    const overlaps = ranges.some((range) => {
      for (let index = range.start - 1; index < range.end; index += 1) {
        if (taken[index]) return true;
      }
      return false;
    });
    if (overlaps) continue;
    for (const range of ranges) {
      for (let index = range.start - 1; index < range.end; index += 1) taken[index] = true;
    }
    groups.push({
      id: `GRP${String(groups.length + 1).padStart(2, '0')}`,
      label: `Chorus ${String.fromCharCode(65 + groups.length)}`,
      length: candidate.length,
      occurrences: ranges.length,
      ranges,
    });
  }

  groups.sort((left, right) => left.ranges[0].start - right.ranges[0].start);
  groups.forEach((group, position) => {
    group.id = `GRP${String(position + 1).padStart(2, '0')}`;
    group.label = `Chorus ${String.fromCharCode(65 + position)}`;
  });
  return groups;
}

/**
 * Group lines into song sections.
 *
 * Lines that belong to a recurring group become chorus sections; the runs
 * between them become verse sections. When no sequence repeats, the whole sheet
 * is one verse so the timeline still has a landmark.
 */
export function deriveSections(lines: MvLyricLine[], groups: MvRecurringGroup[]): MvSongSection[] {
  const sections: MvSongSection[] = [];
  const groupOfLine = new Map<number, MvRecurringGroup>();
  for (const group of groups) {
    for (const range of group.ranges) {
      for (let index = range.start; index <= range.end; index += 1) groupOfLine.set(index, group);
    }
  }

  const verseRuns: { start: number; end: number }[] = [];
  let cursor = 1;

  const occurrenceCount = new Map<string, number>();
  let verseNumber = 0;
  while (cursor <= lines.length) {
    const group = groupOfLine.get(cursor);
    if (!group) {
      const start = cursor;
      while (cursor <= lines.length && !groupOfLine.get(cursor)) cursor += 1;
      verseRuns.push({ start, end: cursor - 1 });
      continue;
    }
    const occurrence = (occurrenceCount.get(group.id) || 0) + 1;
    occurrenceCount.set(group.id, occurrence);
    sections.push({
      id: `SEC${String(sections.length + 1).padStart(2, '0')}`,
      label: occurrence > 1 ? `${group.label} (${occurrence})` : group.label,
      kind: 'chorus',
      occurrence,
      lineStart: cursor,
      lineEnd: cursor + group.length - 1,
      lineCount: group.length,
    });
    cursor += group.length;
  }

  // Verses are inserted before the chorus they precede, keeping sheet order.
  const ordered: MvSongSection[] = [];
  let runIndex = 0;
  for (const section of sections) {
    while (runIndex < verseRuns.length && verseRuns[runIndex].end < section.lineStart) {
      const run = verseRuns[runIndex];
      verseNumber += 1;
      pushVerseInto(ordered, run.start, run.end, verseNumber);
      runIndex += 1;
    }
    ordered.push(section);
  }
  while (runIndex < verseRuns.length) {
    const run = verseRuns[runIndex];
    verseNumber += 1;
    pushVerseInto(ordered, run.start, run.end, verseNumber);
    runIndex += 1;
  }

  if (!ordered.length && lines.length) {
    ordered.push({
      id: 'SEC01',
      label: 'Verse 1',
      kind: 'verse',
      occurrence: 1,
      lineStart: lines[0].index,
      lineEnd: lines[lines.length - 1].index,
      lineCount: lines.length,
    });
  }
  return ordered.map((section, position) => ({ ...section, id: `SEC${String(position + 1).padStart(2, '0')}` }));
}

function pushVerseInto(target: MvSongSection[], start: number, end: number, verseNumber: number) {
  if (end < start) return;
  target.push({
    id: `SEC${String(target.length + 1).padStart(2, '0')}`,
    label: `Verse ${verseNumber}`,
    kind: 'verse',
    occurrence: 1,
    lineStart: start,
    lineEnd: end,
    lineCount: end - start + 1,
  });
}

export interface MvSegmentLyricAssignment {
  segment_id: string;
  start_seconds: number;
  end_seconds: number;
  /** Section labels overlapping this segment, in order. */
  section_labels: string[];
  section_id: string | null;
  lines: MvLyricLine[];
  /** Sung text for this segment, one line per lyric line. */
  text: string;
  translation: string;
}

export interface MvAllocationOptions {
  /** Instrumental head before the first lyric lands. */
  intro_offset_seconds?: number;
  /** Instrumental tail after the last lyric lands. */
  outro_offset_seconds?: number;
}

/**
 * Spread the lyric sheet across the production timeline.
 *
 * Time is allocated by sung weight: every section takes a share of the lyric
 * window proportional to the weight of its lines, and every line takes a share
 * of its section proportional to its own weight. A line belongs to the segment
 * that contains its start time.
 */
export function allocateLyricsToSegments(
  lyrics: MvLyrics,
  segments: readonly { id: string; start_seconds: number; end_seconds: number }[],
  options: MvAllocationOptions = {},
): MvSegmentLyricAssignment[] {
  const assignments: MvSegmentLyricAssignment[] = segments.map((segment) => ({
    segment_id: segment.id,
    start_seconds: segment.start_seconds,
    end_seconds: segment.end_seconds,
    section_labels: [],
    section_id: null,
    lines: [],
    text: '',
    translation: '',
  }));

  if (!lyrics.lines.length || !lyrics.sections.length || !segments.length) {
    return assignments;
  }

  const timelineEnd = segments[segments.length - 1].end_seconds;
  const intro = Math.max(0, options.intro_offset_seconds || 0);
  const outro = Math.max(0, options.outro_offset_seconds || 0);
  const windowStart = Math.min(intro, Math.max(0, timelineEnd - 1));
  const windowEnd = Math.max(windowStart, timelineEnd - outro);
  const windowSeconds = Math.max(0.001, windowEnd - windowStart);

  const sectionWeight = lyrics.sections.map((section) =>
    lyrics.lines
      .filter((line) => line.index >= section.lineStart && line.index <= section.lineEnd)
      .reduce((total, line) => total + lyricLineWeight(line.text), 0),
  );
  const totalWeight = sectionWeight.reduce((total, value) => total + value, 0) || 1;

  const lineTimes = new Map<number, number>();
  const sectionSpans = lyrics.sections.map((section, position) => {
    const start = windowStart + (windowSeconds * cumulative(sectionWeight, position)) / totalWeight;
    const end = windowStart + (windowSeconds * cumulative(sectionWeight, position + 1)) / totalWeight;
    return { start, end };
  });

  lyrics.sections.forEach((section, position) => {
    const span = sectionSpans[position];
    const sectionLines = lyrics.lines.filter(
      (line) => line.index >= section.lineStart && line.index <= section.lineEnd,
    );
    const weights = sectionLines.map((line) => lyricLineWeight(line.text));
    const sectionTotal = weights.reduce((total, value) => total + value, 0) || 1;
    let consumed = 0;
    sectionLines.forEach((line, linePosition) => {
      const start = span.start + ((span.end - span.start) * consumed) / sectionTotal;
      consumed += weights[linePosition];
      lineTimes.set(line.index, start);
    });
  });

  const sectionOfSegment = new Map<string, string[]>();
  const primarySection = new Map<string, string>();
  lyrics.sections.forEach((section, position) => {
    const span = sectionSpans[position];
    for (const segment of assignments) {
      if (segment.end_seconds <= span.start || segment.start_seconds >= span.end) continue;
      const labels = sectionOfSegment.get(segment.segment_id) || [];
      if (!labels.includes(section.label)) labels.push(section.label);
      sectionOfSegment.set(segment.segment_id, labels);
      if (!primarySection.has(segment.segment_id)) primarySection.set(segment.segment_id, section.id);
    }
  });

  for (const line of lyrics.lines) {
    const time = lineTimes.get(line.index);
    if (time == null) continue;
    const target =
      assignments.find((segment) => time >= segment.start_seconds && time < segment.end_seconds) ||
      assignments[assignments.length - 1];
    target.lines.push(line);
  }

  for (const assignment of assignments) {
    assignment.section_labels = sectionOfSegment.get(assignment.segment_id) || [];
    assignment.section_id = primarySection.get(assignment.segment_id) || null;
    assignment.text = assignment.lines.map((line) => line.text).join('\n');
    assignment.translation = assignment.lines.map((line) => line.translation).filter(Boolean).join('\n');
  }
  return assignments;
}

function cumulative(weights: number[], upTo: number): number {
  let total = 0;
  for (let index = 0; index < upTo && index < weights.length; index += 1) total += weights[index];
  return total;
}

/** `mm:ss` for a whole number of seconds. */
export function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}
