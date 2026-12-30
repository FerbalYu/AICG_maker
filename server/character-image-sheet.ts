/**
 * 单张图片按比例缩进白底单元格，输出 JPEG。
 *
 * 只有分析模型看图时用得到：多张图片一起交给模型时，统一成同尺寸白底单元格，
 * 比例一致、透明图也不会被压成黑底。人物参考图本身不再拼图——拼图会把每张照片
 * 缩进小格子再排版，下游模型拿到的是一张低分辨率排版图，人物与衣物细节都会走样。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';

const execFileAsync = promisify(execFile);
const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const cellTimeoutMs = () => Math.max(10_000, Number(process.env.CHARACTER_SHEET_TIMEOUT_MS || 60_000));

/** 参考图单元格：3:4 竖幅，够看清脸、发型、服装与身形比例。 */
export const CHARACTER_SHEET_CELL = { width: 768, height: 1024 };

/** 把一张图片按比例缩进白底单元格，输出 JPEG。 */
export async function normalizeCharacterImageCell(sourceFile: string, outputFile: string) {
  const { width, height } = CHARACTER_SHEET_CELL;
  try {
    await execFileAsync(
      ffmpegBinary(),
      [
        '-nostdin', '-hide_banner', '-loglevel', 'error',
        '-i', sourceFile,
        '-f', 'lavfi', '-i', `color=c=white:s=${width}x${height}:d=1`,
        '-filter_complex',
        `[0:v]scale=${width}:${height}:force_original_aspect_ratio=decrease[fg];[1:v][fg]overlay=(W-w)/2:(H-h)/2[out]`,
        '-map', '[out]',
        '-frames:v', '1',
        '-q:v', '4',
        '-y', outputFile,
      ],
      { timeout: cellTimeoutMs(), windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === 'ENOENT') {
      throw new AppError({
        code: 'CHARACTER_SHEET_FFMPEG_MISSING',
        message: `未找到 ${ffmpegBinary()}，多张图片需要它拼成参考图；请安装 ffmpeg 或通过 FFMPEG_PATH 指定路径`,
        status: 500,
      });
    }
    throw new AppError({
      code: 'CHARACTER_SHEET_FFMPEG_FAILED',
      message: `图片规范化失败：${String(failure.stderr || failure.message || '未知错误').trim().split('\n').filter(Boolean).slice(-2).join(' / ')}`,
      status: 500,
    });
  }
  const stat = await fs.stat(outputFile).catch(() => null);
  if (!stat?.size) {
    throw new AppError({ code: 'CHARACTER_SHEET_CELL_EMPTY', message: '图片规范化没有产出文件', status: 500 });
  }
}
