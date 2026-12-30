import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppError } from './errors.js';

const execFileAsync = promisify(execFile);

/** AutoDL input_rules accept audio/mpeg, audio/wav and audio/flac, not video/mp4.
 * Keep the stored source/snapshot intact; only normalize the outgoing audio slot.
 */
export async function referenceAudioDataUri(bytes: Buffer, mime: string, maxBytes: number): Promise<string> {
  const isMp4 = /^(?:video|audio)\/mp4$/i.test(mime) || (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp');
  if (!isMp4) return `data:${mime === 'audio/x-wav' ? 'audio/wav' : mime};base64,${bytes.toString('base64')}`;
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-reference-audio-'));
  const source = path.join(temporary, 'source.mp4');
  const output = path.join(temporary, 'audio.wav');
  try {
    await fs.writeFile(source, bytes);
    try {
      await execFileAsync(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', source,
        '-map', '0:a:0', '-vn', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2',
        output,
      ], { timeout: 60_000, maxBuffer: 1024 * 1024, windowsHide: true });
    } catch (cause) {
      const failure = cause as NodeJS.ErrnoException;
      throw new AppError({
        code: failure.code === 'ENOENT' ? 'REFERENCE_AUDIO_FFMPEG_MISSING' : 'REFERENCE_AUDIO_CONVERSION_FAILED',
        message: failure.code === 'ENOENT'
          ? 'MP4 声音样本需要 ffmpeg 提取音轨，请安装 ffmpeg 或设置 FFMPEG_PATH 后重试'
          : '无法提取 MP4 声音样本的音轨，请确认文件包含可播放声音，或改用 MP3、WAV、FLAC',
        status: failure.code === 'ENOENT' ? 500 : 400,
        retryable: false,
      });
    }
    const stat = await fs.stat(output);
    if (!stat.size || stat.size > maxBytes) throw new AppError({
      code: 'REFERENCE_AUDIO_CONVERTED_TOO_LARGE',
      message: `MP4 提取后的音频超过 ${Math.round(maxBytes / 1024 ** 2)} MB，请缩短声音样本或上传 MP3、FLAC；不会自动截断`,
      status: 413,
      retryable: false,
    });
    return `data:audio/wav;base64,${(await fs.readFile(output)).toString('base64')}`;
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}
