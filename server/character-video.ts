/**
 * 视频抽帧 → 人物原型参考图。
 *
 * 一个 400px 宽的手机竖屏帧里，人只有几百像素高；单帧当参考图，制图模型只能
 * 拿到一张小脸。把同一段视频里的多帧按网格拼成一张图，模型能同时看到正面、
 * 侧面与全身比例——这也正是人物库现有设计表的读法（见 media/contact-sheet.jpg）。
 *
 * 网格用 ffmpeg 的 hstack/vstack：每行横向拼接，行与行纵向拼接。最后一行不满时
 * 用 pad 补白而不是重复某一帧——重复的帧会让模型以为那是另一个视角。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import { AppError } from './errors.js';

const execFileAsync = promisify(execFile);

const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const ffprobeBinary = () => process.env.FFPROBE_PATH?.trim() || 'ffprobe';
const contactSheetTimeoutMs = () => Math.max(10_000, Number(process.env.CONTACT_SHEET_TIMEOUT_MS || 120_000));

export interface ContactSheetResult {
  columns: number;
  rows: number;
  /** 拼图整体尺寸（像素）。 */
  width: number;
  height: number;
  bytes: number;
  /** 为排满网格补白的格子数；0 表示刚好排满。 */
  blankCells: number;
}

/** 网格列数：1–3 帧排一行，4 帧排 2×2，更多按 3 列（参考图最多 6 帧，正好 3×2）。 */
export function contactSheetColumns(count: number) {
  if (count <= 1) return 1;
  if (count <= 3) return count;
  if (count <= 4) return 2;
  return 3;
}

async function imageSize(file: string) {
  const { stdout } = await execFileAsync(
    ffprobeBinary(),
    ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file],
    { timeout: 30_000, windowsHide: true },
  );
  const [width, height] = String(stdout).trim().split(',').map(Number);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new AppError({ code: 'CONTACT_SHEET_FRAME_UNREADABLE', message: `读不出帧尺寸：${file}`, status: 500 });
  }
  return { width, height };
}

export async function composeContactSheet(input: {
  /** 抽出的帧，绝对路径，按时间顺序。 */
  files: string[];
  /** 输出绝对路径。 */
  outputFile: string;
  columns?: number;
  /**
   * 归一化取景框（0–1）。给定时每帧先裁到同一个框再拼。
   * 用于额外制作面部与发型的身份参考，完整截图拼图仍单独保留。
   */
  crop?: { x: number; y: number; w: number; h: number } | null;
}): Promise<ContactSheetResult> {
  const files = input.files.filter(Boolean);
  if (!files.length) {
    throw new AppError({ code: 'CONTACT_SHEET_NO_FRAMES', message: '没有可用于拼图的帧', status: 400 });
  }
  const sizes = await Promise.all(files.map(imageSize));
  // 同一个源视频、同一套抽帧缩放参数，尺寸必然一致；不一致说明输入的帧不是同源，
  // 这时候拼出来的图会错位，必须报错而不是拼一张歪图。
  const source = sizes[0];
  if (sizes.some((size) => size.width !== source.width || size.height !== source.height)) {
    throw new AppError({
      code: 'CONTACT_SHEET_FRAME_SIZE_MISMATCH',
      message: '抽出的帧尺寸不一致，无法拼成网格',
      status: 500,
    });
  }

  // h264 的 yuv420p 要求宽高为偶数，裁出奇数尺寸会让整个 filter graph 失败。
  const even = (value: number, limit: number) => Math.max(2, Math.min(limit, Math.round(value / 2) * 2));
  const cell = input.crop
    ? {
        width: even(source.width * input.crop.w, source.width),
        height: even(source.height * input.crop.h, source.height),
        x: Math.max(0, Math.min(Math.round(source.width * input.crop.x), source.width - 2)),
        y: Math.max(0, Math.min(Math.round(source.height * input.crop.y), source.height - 2)),
      }
    : { width: source.width, height: source.height, x: 0, y: 0 };
  if (input.crop) {
    cell.x = Math.min(cell.x, source.width - cell.width);
    cell.y = Math.min(cell.y, source.height - cell.height);
  }

  const columns = Math.max(1, Math.min(input.columns ?? contactSheetColumns(files.length), files.length));
  const rows = Math.ceil(files.length / columns);

  const parts: string[] = [];
  const cellLabels = files.map((_, index) => {
    const label = `cell${index}`;
    parts.push(
      input.crop
        ? `[${index}:v]crop=${cell.width}:${cell.height}:${cell.x}:${cell.y}[${label}]`
        : `[${index}:v]null[${label}]`,
    );
    return `[${label}]`;
  });

  const rowLabels: string[] = [];
  let inputIndex = 0;
  for (let row = 0; row < rows; row += 1) {
    const cells = Math.min(columns, files.length - row * columns);
    const sources = cellLabels.slice(inputIndex, inputIndex + cells).join('');
    inputIndex += cells;
    const pad = cells < columns ? `,pad=width=${columns * cell.width}:height=${cell.height}:x=0:y=0:color=white` : '';
    const label = `row${row}`;
    parts.push(cells === 1 ? `${sources}${pad ? pad.slice(1) : 'null'}[${label}]` : `${sources}hstack=inputs=${cells}${pad}[${label}]`);
    rowLabels.push(`[${label}]`);
  }
  if (rows > 1) parts.push(`${rowLabels.join('')}vstack=inputs=${rows}[sheet]`);
  const outputLabel = rows > 1 ? '[sheet]' : rowLabels[0];

  try {
    await execFileAsync(
      ffmpegBinary(),
      [
        '-nostdin', '-hide_banner', '-loglevel', 'error',
        ...files.flatMap((file) => ['-i', file]),
        '-filter_complex', parts.join(';'),
        '-map', outputLabel,
        '-frames:v', '1',
        '-y', input.outputFile,
      ],
      { timeout: contactSheetTimeoutMs(), windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === 'ENOENT') {
      throw new AppError({
        code: 'CONTACT_SHEET_FFMPEG_MISSING',
        message: `未找到 ${ffmpegBinary()}，请安装 ffmpeg 或通过 FFMPEG_PATH 指定路径`,
        status: 500,
      });
    }
    throw new AppError({
      code: 'CONTACT_SHEET_FFMPEG_FAILED',
      message: `抽帧拼图失败：${String(failure.stderr || failure.message || '未知错误').trim().split('\n').filter(Boolean).slice(-2).join(' / ')}`,
      status: 500,
    });
  }

  const stat = await fs.stat(input.outputFile).catch(() => null);
  if (!stat?.size) {
    throw new AppError({ code: 'CONTACT_SHEET_EMPTY', message: '抽帧拼图没有产出文件', status: 500 });
  }
  return {
    columns,
    rows,
    width: columns * cell.width,
    height: rows * cell.height,
    bytes: stat.size,
    blankCells: columns * rows - files.length,
  };
}
