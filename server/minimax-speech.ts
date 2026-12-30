/**
 * MiniMax 官方语音识别（Speech-to-Text）。
 *
 * 为什么换掉本地 faster-whisper：
 *   本地模型在"短切片 + 稀疏人声"上会直接崩。同一段 14 秒的母带切片，
 *   同参数连跑三次给出三个互相矛盾的结果——"🎵🎵🎵"、
 *   "This is the end of this video. Thank you for watching."、"Outro"，
 *   全是幻觉。母带整体（219 秒）解得好，切成 10–15 秒的段就不行了，
 *   而 MV 的时间轴恰恰只信切片。
 *
 * 官方 ASR 带强制对齐：`timestamp_level=word` 时英文按词、中文按字返回时间戳，
 * 而且强制对齐是解码的一部分，不是从文本里猜的，所以唱出来的人声也能拿到
 * 词级时间戳——这正是母带时间轴需要的。
 *
 * 官方文档：https://platform.minimax.cn/docs/api-reference/speech-to-text
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';
import type { MvAsrLine, MvAsrWord } from '../shared/mv-cues.js';

export const MINIMAX_SPEECH_BASE_URL = 'https://api.minimax.cn/v1/speech_to_text';
export const MINIMAX_SPEECH_MODEL = 'asr-1.0';
/** 官方硬限制：单次不超过 500 秒、50 MB。 */
export const MINIMAX_SPEECH_MAX_SECONDS = 500;

export interface MiniMaxSpeechSegment {
  id?: number;
  start: number;
  end: number;
  speaker?: string;
  text: string;
}

export interface MiniMaxSpeechPayload {
  text?: string;
  duration?: number;
  n_speakers?: number;
  segments?: MiniMaxSpeechSegment[];
  trace_id?: string;
}

/** One ASR unit plus the line it belongs to. */
export interface MiniMaxSpeechWord extends MvAsrWord {
  speaker?: string;
}

/** The result the MV pipeline consumes: lines for the sheet, words for the clock. */
export interface MiniMaxSpeechResult {
  duration: number;
  lines: MvAsrLine[];
  words: MvAsrWord[];
  speakers: number;
  traceId: string | null;
}

/**
 * A gap longer than this ends a line.
 *
 * Measured on a real master: gaps inside a sung phrase stay at or below 0.78 s
 * (those are the words the engine dropped), while the gap between two phrases
 * is 0.9 s or more. The threshold sits between the two.
 */
const LINE_BREAK_GAP_SECONDS = 0.85;
/** A line longer than this is split, so one long utterance cannot become one line. */
const LINE_MAX_CHARS = 160;

const SENTENCE_END = /[.!?。！？…]["'”’）)]?$/;

function isCjk(text: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
}

/**
 * Rebuild lines from word-level segments.
 *
 * The API returns one unit per word (English) or per character (Chinese) when
 * `timestamp_level=word`. The MV pipeline needs both levels: lines for the
 * lyric sheet, words for the timeline.
 */
export function groupSpeechSegmentsIntoLines(segments: MiniMaxSpeechSegment[]): {
  lines: MvAsrLine[];
  words: MvAsrWord[];
} {
  const words: MvAsrWord[] = [];
  const lines: MvAsrLine[] = [];
  let lineWords: MiniMaxSpeechWord[] = [];

  const flush = () => {
    if (!lineWords.length) return;
    const text = lineWords
      .map((word, index) => {
        if (index === 0) return word.text;
        const previous = lineWords[index - 1];
        return isCjk(word.text) || isCjk(previous.text) ? word.text : ` ${word.text}`;
      })
      .join('')
      .trim();
    if (text) {
      lines.push({
        text,
        start: lineWords[0].start,
        end: lineWords[lineWords.length - 1].end,
      });
    }
    lineWords = [];
  };

  for (const segment of segments) {
    const text = String(segment.text || '').trim();
    if (!text) continue;
    const start = Number(segment.start);
    const end = Number(segment.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    const word: MiniMaxSpeechWord = { text, start, end, probability: 1 };
    if (segment.speaker) word.speaker = segment.speaker;
    words.push(word);

    const previous = lineWords[lineWords.length - 1];
    const gap = previous ? start - previous.end : 0;
    const joined = previous
      ? lineWords.map(entry => entry.text).join(' ').length + text.length
      : text.length;
    if (previous && (gap > LINE_BREAK_GAP_SECONDS || SENTENCE_END.test(previous.text) || joined > LINE_MAX_CHARS)) {
      flush();
    }
    lineWords.push(word);
  }
  flush();
  return { lines, words };
}

export function minimaxSpeechError(status: number, payload: unknown): AppError {
  const detail =
    payload && typeof payload === 'object'
      ? String((payload as { error?: { message?: unknown } }).error?.message || '')
      : '';
  if (status === 401 || status === 403) {
    return new AppError({
      code: 'MV_ASR_AUTH_FAILED',
      message: 'MiniMax 语音识别鉴权失败，请检查 MINIMAX_ASR_API_KEY',
      status: 502,
    });
  }
  if (status === 402) {
    return new AppError({
      code: 'MV_ASR_BALANCE_INSUFFICIENT',
      message: 'MiniMax 账户余额或额度不足，无法做语音识别',
      status: 402,
    });
  }
  if (status === 413) {
    return new AppError({
      code: 'MV_ASR_TOO_LARGE',
      message: '音频超过 MiniMax 语音识别的 50MB 上限',
      status: 413,
    });
  }
  if (status === 422) {
    return new AppError({
      code: 'MV_ASR_CONTENT_REJECTED',
      message: '音频内容被 MiniMax 判定为敏感内容，未做识别',
      status: 502,
    });
  }
  if (status === 429) {
    return new AppError({
      code: 'MV_ASR_RATE_LIMITED',
      message: 'MiniMax 语音识别请求过于频繁，请稍后重试',
      status: 429,
      retryable: true,
    });
  }
  return new AppError({
    code: status >= 500 ? 'MV_ASR_UNAVAILABLE' : 'MV_ASR_REQUEST_FAILED',
    message: detail ? `MiniMax 语音识别失败：${detail}` : `MiniMax 语音识别失败（${status}）`,
    status: 502,
    retryable: status >= 500,
  });
}

/**
 * Merge the results of several chunk requests back into one timeline.
 *
 * The chunks overlap, so the same word can be heard twice; the duplicate is
 * dropped. The lines are rebuilt from the merged words, because one song
 * phrase must not become two lines just because a chunk boundary sat inside it.
 */
export function mergeSpeechChunkResults(
  chunks: { offset: number; result: MiniMaxSpeechResult }[],
): MiniMaxSpeechResult {
  const words: MiniMaxSpeechWord[] = [];
  for (const chunk of chunks) {
    for (const word of chunk.result.words) {
      words.push({ ...word, start: word.start + chunk.offset, end: word.end + chunk.offset });
    }
  }
  words.sort((left, right) => left.start - right.start);
  const deduped = words.filter((word, index) => {
    if (!index) return true;
    const previous = words[index - 1];
    return !(word.text === previous.text && Math.abs(word.start - previous.start) < 0.35);
  });
  const grouped = groupSpeechSegmentsIntoLines(
    deduped.map(word => ({ start: word.start, end: word.end, text: word.text, speaker: word.speaker })),
  );
  return {
    duration: Math.max(0, ...chunks.map(chunk => chunk.offset + chunk.result.duration)),
    lines: grouped.lines,
    words: grouped.words,
    speakers: chunks[0]?.result.speakers || 0,
    traceId: chunks.map(chunk => chunk.result.traceId).filter(Boolean).join(',') || null,
  };
}

/**
 * Transcribe one audio file with the official MiniMax endpoint.
 *
 * The file is uploaded as-is; callers pass the 16 kHz mono track that
 * `extractAudio()` produces, which is what the API recommends and what keeps
 * a 219-second master far below the size limit.
 */
export async function transcribeWithMiniMaxSpeech(options: {
  file: string;
  apiKey: string;
  baseUrl?: string;
  model?: string;
  language?: string;
  timestampLevel?: 'sentence' | 'word';
  timeoutMs?: number;
}): Promise<MiniMaxSpeechResult> {
  const apiKey = (options.apiKey || '').trim();
  if (!apiKey) {
    throw new AppError({
      code: 'MV_ASR_UNAVAILABLE',
      message: '尚未配置 MINIMAX_ASR_API_KEY，无法使用 MiniMax 语音识别',
      status: 503,
    });
  }
  const url = (options.baseUrl || MINIMAX_SPEECH_BASE_URL).trim();
  const model = (options.model || MINIMAX_SPEECH_MODEL).trim();
  const timeoutMs = Math.max(5_000, options.timeoutMs ?? 300_000);
  const buffer = await fs.readFile(options.file);
  const form = new FormData();
  form.append('model', model);
  form.append('response_format', 'verbose_json');
  form.append('timestamp_level', options.timestampLevel || 'word');
  form.append(
    'file',
    new Blob([new Uint8Array(buffer)], { type: 'audio/wav' }),
    path.basename(options.file),
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      body: form,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(options.language ? { language: options.language } : {}),
      },
    });
  } catch (error) {
    throw new AppError({
      code: 'MV_ASR_NETWORK_ERROR',
      message: `无法连接 MiniMax 语音识别接口：${(error as Error).message}`,
      status: 502,
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let payload: MiniMaxSpeechPayload | null = null;
  if (text) {
    try {
      payload = JSON.parse(text) as MiniMaxSpeechPayload;
    } catch {
      payload = null;
    }
  }
  if (!response.ok) throw minimaxSpeechError(response.status, payload);
  if (!payload) {
    throw new AppError({
      code: 'MV_ASR_INVALID_RESPONSE',
      message: 'MiniMax 语音识别返回了无法识别的响应',
      status: 502,
      retryable: true,
    });
  }

  const segments = Array.isArray(payload.segments) ? payload.segments : [];
  const grouped = groupSpeechSegmentsIntoLines(segments);
  return {
    duration: Number(payload.duration || 0),
    lines: grouped.lines,
    words: grouped.words,
    speakers: Number(payload.n_speakers || 0),
    traceId: payload.trace_id || null,
  };
}
