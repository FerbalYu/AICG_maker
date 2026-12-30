import { spawn } from 'node:child_process';
import path from 'node:path';
import { AppError } from './errors.js';
import type { MvAsrLine, MvAsrWord } from '../shared/mv-cues.js';

export interface MvForcedAlignment {
  lines: MvAsrLine[];
  words: MvAsrWord[];
  model: string;
  unaligned_words?: { text: string; line: string }[];
}

/** Separate timing from transcription: only the confirmed lyric text is aligned. */
export function alignMvLyrics(audio: string, lyrics: string[], language: string): Promise<MvForcedAlignment> {
  if (!lyrics.length) throw new AppError({ code: 'MV_ALIGNMENT_NO_LYRICS', message: '未匹配到原歌词，不能强制对齐', status: 422 });
  const python = process.env.MV_ALIGNMENT_PYTHON || path.resolve('.venv-mv-alignment', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  return new Promise((resolve, reject) => {
    const child = spawn(python, [path.resolve('scripts/mv-align.py')], { windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new AppError({ code: 'MV_ALIGNMENT_TIMEOUT', message: '歌词时间对齐超时，未更新原结果', status: 504 })); }, 120_000);
    child.stdout.setEncoding('utf8').on('data', (part: string) => { stdout += part; });
    child.stderr.setEncoding('utf8').on('data', (part: string) => { stderr = (stderr + part).slice(-4000); });
    child.on('error', () => { clearTimeout(timer); reject(new AppError({ code: 'MV_ALIGNMENT_UNAVAILABLE', message: '无法启动歌词强制对齐，请检查 MV_ALIGNMENT_PYTHON 与 stable-ts', status: 503 })); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) {
        console.error('[mv-alignment]', stderr);
        let message = '歌词强制对齐失败，原结果已保留，请检查对齐服务';
        try {
          const result = JSON.parse(stdout) as { error?: string };
          if (result.error) message = result.error;
        } catch { /* Python startup errors are retained in the server log only. */ }
        return reject(new AppError({ code: 'MV_ALIGNMENT_FAILED', message, status: 502 }));
      }
      try { resolve(JSON.parse(stdout) as MvForcedAlignment); } catch { reject(new AppError({ code: 'MV_ALIGNMENT_FAILED', message: '歌词对齐结果格式错误，未更新原结果', status: 502 })); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ audio: path.resolve(audio), lyrics, language, model: process.env.MV_ASR_MODEL || 'small' }));
  });
}
