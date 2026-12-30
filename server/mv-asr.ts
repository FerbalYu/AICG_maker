/**
 * 本地 ASR：把音频转成带词级时间戳的歌词行。
 *
 * 用法上它是"让机器先听一遍歌"的唯一入口。母带只听一次，拿到全局时间戳；
 * 生成出来的片段再听一次，用来验收画面里的嘴型是不是真的对上了母带。
 *
 * 引擎是本机的 faster-whisper（GPU）。云端 provider 都没有 /v1/audio/transcriptions，
 * 所以这里只走本地进程：一个常驻 Python 进程，模型只加载一次。
 */
import { execFile } from 'node:child_process';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';
import type { MvAsrLine, MvAsrWord } from '../shared/mv-cues.js';
import { alignLyricsToTimeline, tokenize, type MvLyricSheetLine, type MvTimedLyric, type MvSegmentWindow } from '../shared/mv-cues.js';
import { parseLyrics } from '../shared/mv-lyrics.js';
import {
  MINIMAX_SPEECH_BASE_URL,
  MINIMAX_SPEECH_MODEL,
  mergeSpeechChunkResults,
  transcribeWithMiniMaxSpeech,
  type MiniMaxSpeechResult,
} from './minimax-speech.js';

const execFileAsync = promisify(execFile);

export type { MvAsrLine, MvAsrWord };

export interface MvAsrResult {
  duration: number;
  lines: MvAsrLine[];
  words: MvAsrWord[];
}

interface PendingRequest {
  resolve: (value: MvAsrResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const pythonBinary = () => process.env.MV_ASR_PYTHON?.trim() || 'python';
const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';

function workerScript(): string {
  const configured = process.env.MV_ASR_WORKER?.trim();
  if (configured) return configured;
  // server/mv-asr.ts -> repo root/scripts/mv-asr-daemon.py
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  return path.resolve(here, '..', 'scripts', 'mv-asr-daemon.py');
}

function requestTimeoutMs(): number {
  return Math.max(30_000, Number(process.env.MV_ASR_TIMEOUT_MS || 10 * 60 * 1000));
}

let worker: ChildProcessWithoutNullStreams | null = null;
let workerBroken = false;
let workerBuffer = '';
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();

function failAllPending(message: string) {
  for (const [, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(new AppError({ code: 'MV_ASR_FAILED', message, status: 503, retryable: true }));
  }
  pending.clear();
}

function handleWorkerLine(line: string) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let payload: any;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (payload?.type === 'ready') return;
  if (payload?.type === 'fatal') {
    workerBroken = true;
    failAllPending(String(payload.error || 'ASR 进程启动失败'));
    return;
  }
  const id = Number(payload?.id);
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  clearTimeout(entry.timer);
  if (payload?.ok) {
    entry.resolve({
      duration: Number(payload.duration || 0),
      lines: Array.isArray(payload.lines) ? payload.lines : [],
      words: Array.isArray(payload.words) ? payload.words : [],
    });
  } else {
    entry.reject(
      new AppError({
        code: 'MV_ASR_FAILED',
        message: `转写失败：${String(payload?.error || '未知错误')}`,
        status: 502,
        retryable: true,
      }),
    );
  }
}

function startWorker(): ChildProcessWithoutNullStreams {
  const script = workerScript();
  const child = spawn(pythonBinary(), [script], {
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      HF_HUB_DISABLE_TELEMETRY: '1',
      DO_NOT_TRACK: '1',
    },
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    workerBuffer += chunk;
    let index = workerBuffer.indexOf('\n');
    while (index >= 0) {
      const line = workerBuffer.slice(0, index);
      workerBuffer = workerBuffer.slice(index + 1);
      handleWorkerLine(line);
      index = workerBuffer.indexOf('\n');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    const text = chunk.trim();
    if (text) process.stderr.write(`[mv-asr] ${text}\n`);
  });
  child.on('exit', (code) => {
    worker = null;
    if (code !== 0) workerBroken = true;
    failAllPending(`ASR 进程已退出（code ${code}）`);
  });
  child.on('error', (error) => {
    worker = null;
    workerBroken = true;
    failAllPending(`ASR 进程无法启动：${error.message}`);
  });
  return child;
}

function ensureWorker(): ChildProcessWithoutNullStreams {
  if (worker && !workerBroken) return worker;
  if (workerBroken) {
    throw new AppError({
      code: 'MV_ASR_UNAVAILABLE',
      message: '本地 ASR 不可用：进程启动失败，请检查 python 与 faster-whisper',
      status: 503,
    });
  }
  try {
    worker = startWorker();
  } catch (error) {
    throw new AppError({
      code: 'MV_ASR_UNAVAILABLE',
      message: `本地 ASR 无法启动：${(error as Error).message}`,
      status: 503,
    });
  }
  return worker;
}

/** Ask the worker to transcribe one file. The model stays loaded between calls. */
export function transcribeFile(file: string, options: { language?: string } = {}): Promise<MvAsrResult> {
  const child = ensureWorker();
  const id = nextRequestId++;
  return new Promise<MvAsrResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(
        new AppError({
          code: 'MV_ASR_TIMEOUT',
          message: '本地 ASR 超时',
          status: 504,
          retryable: true,
        }),
      );
    }, requestTimeoutMs());
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(`${JSON.stringify({ id, path: file, language: options.language || null })}\n`);
  });
}

/** Extract a 16 kHz mono track; whisper wants that and it halves the decode cost. */
export async function extractAudio(inputFile: string, outputFile: string): Promise<string> {
  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  try {
    await execFileAsync(
      ffmpegBinary(),
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        inputFile,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'pcm_s16le',
        outputFile,
      ],
      { windowsHide: true, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 },
    );
  } catch (error) {
    const cause = error as NodeJS.ErrnoException;
    if (cause.code === 'ENOENT') {
      throw new AppError({
        code: 'MV_ASR_FFMPEG_MISSING',
        message: `未找到 ${ffmpegBinary()}，无法提取音轨`,
        status: 500,
      });
    }
    throw new AppError({
      code: 'MV_ASR_FFMPEG_FAILED',
      message: '提取音轨失败',
      status: 500,
      retryable: true,
    });
  }
  return outputFile;
}

/** Which engine transcribes the master and the cuts. */
export type MvAsrProvider = 'minimax' | 'local';

export function chooseSegmentAsr(
  candidates: { provider: MvAsrProvider; result: MvAsrResult }[],
  lyrics: string,
  context?: { segment: MvSegmentWindow; reference: readonly MvTimedLyric[] },
) {
  const nearby = context?.reference.filter(line => line.end > context.segment.start_seconds && line.start < context.segment.end_seconds);
  const sheet = nearby?.map(line => ({ index: line.sheet_index, text: line.text })) ?? parseLyrics(lyrics).lines;
  const scores = candidates.map(candidate => {
    const duration = context ? context.segment.end_seconds - context.segment.start_seconds : candidate.result.duration;
    const valid = (entry: MvAsrLine) => Number.isFinite(entry.start) && Number.isFinite(entry.end) && entry.end > entry.start && entry.start >= 0 && entry.end <= duration + 0.05;
    const lines = candidate.result.lines.filter(valid);
    const words = candidate.result.words.filter(valid);
    const timed = alignLyricsToTimeline({ lines: sheet, asrLines: lines, asrWords: words,
      segments: [{ segment_id: context?.segment.segment_id || 'clip', start_seconds: 0, end_seconds: duration }], repairWordGaps: false }).timed;
    const hits = timed.reduce((sum, line) => sum + (line.words?.filter(word => word.matched).length || 0), 0);
    const expected = sheet.reduce((sum, line) => sum + tokenize(line.text).length, 0);
    const heard = (words.length ? words : lines).reduce((sum, entry) => sum + tokenize(entry.text).length, 0);
    const coverage = hits / Math.max(1, expected);
    const precision = hits / Math.max(1, heard);
    const sentenceCoverage = timed.filter(line => line.confidence >= 0.5).length / Math.max(1, sheet.length);
    // 母带只为已匹配的高置信句提供时间锚点；不奖励拖长的幻听，也不靠全歌常见词选赢家。
    const anchors = timed.flatMap((line, index) => {
      const reference = nearby?.[index];
      if (!context || !reference || reference.confidence < 0.75 || line.confidence < 0.5) return [];
      const expectedStart = Math.max(0, reference.start - context.segment.start_seconds);
      const expectedEnd = Math.min(duration, reference.end - context.segment.start_seconds);
      const delta = (Math.abs(line.start - expectedStart) + Math.abs(line.end - expectedEnd)) / 2;
      return [Math.max(0, 1 - delta / Math.max(1, expectedEnd - expectedStart))];
    });
    const timingAgreement = anchors.length ? anchors.reduce((sum, value) => sum + value, 0) / anchors.length : null;
    const score = heard ? (coverage * 0.5 + precision * 0.25 + sentenceCoverage * 0.25) * (timingAgreement == null ? 1 : 0.8 + timingAgreement * 0.2) : -1;
    return { provider: candidate.provider, score, coverage, precision, sentenceCoverage, timingAgreement };
  });
  const best = scores.reduce((best, score, index) => score.score > scores[best].score ? index : best, 0);
  return { ...candidates[best], scores };
}

export interface MvAsrProviderConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  language: string;
}

/**
 * The official MiniMax speech-to-text engine, if it is configured.
 *
 * Only an explicitly configured `MINIMAX_ASR_API_KEY` counts. The key for one
 * MiniMax product is never reused for another: the accounts, the quotas and
 * the billing are the user's call, so the app asks instead of guessing.
 *
 * The local faster-whisper model is kept as the fallback: it is good on the
 * full master but collapses on 10–15 second cuts of a song.
 */
export function minimaxAsrConfig(): MvAsrProviderConfig | null {
  const apiKey = (process.env.MINIMAX_ASR_API_KEY || '').trim();
  if (!apiKey) return null;
  return {
    apiKey,
    baseUrl: (process.env.MINIMAX_ASR_BASE_URL || MINIMAX_SPEECH_BASE_URL).trim(),
    model: (process.env.MINIMAX_ASR_MODEL || MINIMAX_SPEECH_MODEL).trim(),
    language: (process.env.MINIMAX_ASR_LANGUAGE || '').trim(),
  };
}

/** MiniMax when a key is configured, the local model otherwise. */
export function resolveAsrProvider(): MvAsrProvider {
  const requested = (process.env.MV_ASR_PROVIDER || '').trim().toLowerCase();
  if (requested === 'minimax' || requested === 'local') return requested;
  return minimaxAsrConfig() ? 'minimax' : 'local';
}

/** The label stored with a transcription, so the engine is visible later. */
export function currentAsrModelLabel(): string {
  if (resolveAsrProvider() === 'minimax') {
    return `minimax/${(process.env.MINIMAX_ASR_MODEL || MINIMAX_SPEECH_MODEL).trim()}`;
  }
  return (process.env.MV_ASR_MODEL || 'small').trim();
}

/**
 * A fingerprint of the key that paid for a transcript.
 *
 * Which key spends the user's money is their business, so the job record
 * carries a short digest of the key that was used — never the key itself.
 */
export function currentAsrKeyHint(): string | undefined {
  const apiKey = (process.env.MINIMAX_ASR_API_KEY || '').trim();
  if (!apiKey) return undefined;
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 8);
}

/**
 * Split a wav into overlapping chunks.
 *
 * A song is not decoded in one shot: the official engine loses whole stretches
 * when it hears 219 seconds at once (measured: the sheet coverage drops from
 * 0.95 with chunks to 0.72 without). Chunks overlap so a phrase that sits on a
 * boundary is still heard whole by one of them.
 */
export async function splitAudioIntoChunks(
  wav: string,
  workDir: string,
  options: { chunkSeconds?: number; overlapSeconds?: number; durationSeconds?: number } = {},
): Promise<{ file: string; offset: number }[]> {
  const chunkSeconds = Math.max(10, options.chunkSeconds ?? 120);
  const overlapSeconds = Math.max(0, Math.min(chunkSeconds - 5, options.overlapSeconds ?? 6));
  const duration = options.durationSeconds && options.durationSeconds > 0
    ? options.durationSeconds
    : await probeAudioDuration(wav);
  if (!duration || duration <= chunkSeconds) return [{ file: wav, offset: 0 }];
  const step = chunkSeconds - overlapSeconds;
  await fs.mkdir(workDir, { recursive: true });
  const chunks: { file: string; offset: number }[] = [];
  for (let index = 0, offset = 0; offset < duration; index += 1, offset += step) {
    const file = path.join(workDir, `chunk-${String(index).padStart(2, '0')}.wav`);
    await execFileAsync(
      ffmpegBinary(),
      ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-ss', String(offset), '-t', String(chunkSeconds),
        '-i', wav, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', file],
      { windowsHide: true, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 },
    );
    chunks.push({ file, offset });
  }
  return chunks;
}

/** The length of an audio file, in seconds. */
async function probeAudioDuration(file: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
      { windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 },
    );
    const seconds = Number(String(stdout).trim());
    return Number.isFinite(seconds) ? seconds : 0;
  } catch {
    return 0;
  }
}

/**
 * The parts of the song the engine did not hear.
 *
 * The lyric sheet says which words exist; the alignment says which ones the
 * engine caught. A stretch where the sheet has lines but the engine has none
 * is a stretch the engine dropped — the official engine loses whole verses at
 * random, and the gap is where it lost them.
 */
export function findUnheardRegions(
  sheet: readonly MvLyricSheetLine[],
  heard: MvAsrResult,
  durationSeconds: number,
): { start: number; end: number; lines: number }[] {
  if (!sheet.length) return [];
  const { timed } = alignLyricsToTimeline({ lines: sheet, asrLines: heard.lines, asrWords: heard.words, segments: [] });
  const regions: { start: number; end: number; lines: number }[] = [];
  let index = 0;
  while (index < timed.length) {
    if (timed[index].matched) { index += 1; continue; }
    const first = index;
    while (index < timed.length && !timed[index].matched) index += 1;
    const missed = index - first;
    let start = 0;
    for (let scan = first - 1; scan >= 0; scan -= 1) {
      if (timed[scan].matched) { start = timed[scan].end; break; }
    }
    let end = durationSeconds;
    for (let scan = index; scan < timed.length; scan += 1) {
      if (timed[scan].matched) { end = timed[scan].start; break; }
    }
    // 每行至少要放得下；放不下的部分就是引擎漏掉的。
    if (end - start > missed * 0.5 + 1.5) regions.push({ start, end, lines: missed });
  }
  return regions;
}

/** Decode one chunk; a chunk without any speaker is not an error, it has no words. */
async function decodeChunk(
  chunk: { file: string; offset: number },
  config: MvAsrProviderConfig,
  language: string | undefined,
): Promise<MiniMaxSpeechResult | null> {
  try {
    return await transcribeWithMiniMaxSpeech({
      file: chunk.file,
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
      language,
    });
  } catch (error) {
    if ((error as { code?: string }).code === 'MV_ASR_CONTENT_REJECTED') return null;
    throw error;
  }
}

/**
 * Transcribe a master with the official engine, chunk by chunk.
 *
 * The engine loses whole stretches at random, so the master is cut into chunks
 * and every chunk that lost something is decoded again; the attempt that heard
 * the most words wins. The lyric sheet is what makes the loss visible.
 */
export async function transcribeWithMiniMaxChunks(
  wav: string,
  workDir: string,
  config: MvAsrProviderConfig,
  options: { sheet?: readonly MvLyricSheetLine[]; durationSeconds?: number; language?: string } = {},
): Promise<MvAsrResult> {
  const chunkSeconds = Number(process.env.MINIMAX_ASR_CHUNK_SECONDS || 120);
  const overlapSeconds = Number(process.env.MINIMAX_ASR_CHUNK_OVERLAP_SECONDS || 6);
  const chunks = await splitAudioIntoChunks(wav, path.join(workDir, 'chunks'), {
    chunkSeconds,
    overlapSeconds,
    durationSeconds: options.durationSeconds,
  });
  const language = options.language ?? config.language;
  const best = new Map<number, MiniMaxSpeechResult | null>();
  for (const chunk of chunks) best.set(chunk.offset, await decodeChunk(chunk, config, language));
  const sheet = options.sheet || [];
  const rounds = Math.max(1, Number(process.env.MINIMAX_ASR_CHUNK_ROUNDS || 3));
  for (let round = 0; round < rounds; round += 1) {
    const merged = mergeSpeechChunkResults(
      [...best.entries()].filter((entry): entry is [number, MiniMaxSpeechResult] => Boolean(entry[1]))
        .map(([offset, result]) => ({ offset, result })),
    );
    const heard: MvAsrResult = { duration: merged.duration, lines: merged.lines, words: merged.words };
    const regions = findUnheardRegions(sheet, heard, options.durationSeconds || merged.duration);
    if (!regions.length) break;
    let fixed = false;
    for (const region of regions) {
      for (const chunk of chunks) {
        const chunkEnd = chunk.offset + chunkSeconds;
        if (chunkEnd <= region.start || chunk.offset >= region.end) continue;
        const candidate = await decodeChunk(chunk, config, language);
        if (!candidate) continue;
        const current = best.get(chunk.offset);
        if (!current || candidate.words.length > current.words.length) {
          best.set(chunk.offset, candidate);
          fixed = true;
        }
      }
    }
    if (!fixed) break;
  }
  const merged = mergeSpeechChunkResults(
    [...best.entries()].filter((entry): entry is [number, MiniMaxSpeechResult] => Boolean(entry[1]))
      .map(([offset, result]) => ({ offset, result })),
  );
  if (!merged.words.length) {
    throw new AppError({
      code: 'MV_ASR_CONTENT_REJECTED',
      message: 'MiniMax 语音识别没有在这段音频里听到任何说话人',
      status: 502,
    });
  }
  return { duration: merged.duration, lines: merged.lines, words: merged.words };
}

/** Transcribe any media file: extract the track first, then hand it to the engine. */
export async function transcribeMedia(
  inputFile: string,
  workDir: string,
  options: {
    language?: string;
    name?: string;
    provider?: MvAsrProvider;
    sheet?: readonly MvLyricSheetLine[];
    durationSeconds?: number;
  } = {},
): Promise<MvAsrResult> {
  const stem = options.name || path.basename(inputFile, path.extname(inputFile));
  const wav = path.join(workDir, `${stem}.16k.wav`);
  await extractAudio(inputFile, wav);
  const provider = options.provider || resolveAsrProvider();
  if (provider === 'minimax') {
    const config = minimaxAsrConfig();
    if (!config) {
      throw new AppError({
        code: 'MV_ASR_UNAVAILABLE',
        message: '尚未配置 MINIMAX_ASR_API_KEY，无法使用 MiniMax 语音识别',
        status: 503,
      });
    }
    const heard = await transcribeWithMiniMaxChunks(wav, path.join(workDir, `${stem}.chunks`), config, {
      sheet: options.sheet,
      durationSeconds: options.durationSeconds,
      language: options.language,
    });
    return heard;
  }
  return transcribeFile(wav, { language: options.language });
}

/** Release the worker (tests and shutdown). */
export function stopAsrWorker() {
  if (worker) {
    worker.kill();
    worker = null;
  }
  failAllPending('ASR 已停止');
}
