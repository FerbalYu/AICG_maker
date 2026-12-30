/**
 * 验收：把生成出来的片段再听一遍，和母带的 cue sheet 对表。
 *
 * 成片用的是母带的音轨，模型自己唱的那条音轨最后会被丢掉。所以验收问的
 * 不是"画面好不好看"，而是"画面里的人在母带唱到那句词的时候开口了吗"。
 *
 * 验收不过就自动重生成：同一段再跑一次生成，让模型按同一份时间轴重来。
 */
import path from 'node:path';
import {
  evaluateSegmentClip,
  type MvAsrLine,
  type MvAsrWord,
  type MvSegmentCues,
} from '../shared/mv-cues.js';
import { transcribeMedia } from './mv-asr.js';

/** The acceptance result of one generated clip. */
export interface MvAsrCheck {
  verdict: 'pass' | 'fail';
  reasons: string[];
  /** Clip onset minus expected onset, in seconds. Negative = the clip sings early. */
  offset_seconds: number | null;
  expected_onset: number | null;
  actual_onset: number | null;
  keyword_coverage: number | null;
  text_similarity: number | null;
  /** How many times this segment has been generated, including the first one. */
  attempt: number;
  /** The generation that was checked. */
  generation_id: number | null;
  /** What the machine heard in the clip. */
  heard_text: string;
  checked_at: string;
  regeneration_requested?: boolean;
  interrupted_retry?: boolean;
}

/** What the machine heard in a generated clip. */
export interface MvClipHearing {
  lines: MvAsrLine[];
  words: MvAsrWord[];
}

/**
 * Listen to a generated clip: the model has its own voice, and it can be wrong.
 *
 * The official ASR refuses clips it cannot find a speaker in ("No clear
 * speaker was detected"), which happens for instrumental stretches. The local
 * model is the fallback there: on a clip of a singing model it is far better
 * than nothing, and it is only used when the official engine refuses.
 */
export async function hearClip(clipFile: string, workDir: string, name: string): Promise<MvClipHearing> {
  try {
    const result = await transcribeMedia(clipFile, workDir, { name });
    return { lines: result.lines, words: result.words };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== 'MV_ASR_CONTENT_REJECTED' && code !== 'MV_ASR_NETWORK_ERROR') throw error;
    const result = await transcribeMedia(clipFile, workDir, { name, provider: 'local' });
    return { lines: result.lines, words: result.words };
  }
}

/** Judge one clip against the master's cue sheet. */
export function judgeClip(input: {
  cues: MvSegmentCues;
  hearing: MvClipHearing;
  attempt: number;
  generationId: number | null;
}): MvAsrCheck {
  const verdict = evaluateSegmentClip({ cues: input.cues, clip: input.hearing });
  return {
    verdict: verdict.verdict,
    reasons: verdict.reasons,
    offset_seconds: verdict.offset_seconds,
    expected_onset: verdict.expected_onset,
    actual_onset: verdict.actual_onset,
    keyword_coverage: verdict.keyword_coverage,
    text_similarity: verdict.text_similarity,
    attempt: input.attempt,
    generation_id: input.generationId,
    heard_text: input.hearing.lines.map((line) => line.text).join(' '),
    checked_at: new Date().toISOString(),
  };
}

/** Where the extracted audio of a clip is kept between runs. */
export function clipWorkDir(jobRoot: string, segmentId: string): string {
  return path.join(jobRoot, 'asr', segmentId.replace(/[^\w.-]+/g, '_'));
}
