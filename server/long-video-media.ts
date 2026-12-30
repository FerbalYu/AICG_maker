import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';
import { probeVideo } from './video-observation.js';
import { CINEMA_GRADE_FILTER, FFMPEG_BASE_TIMEOUT_MS, TIMELINE_FPS, minterpolateFilter, postProcessTimeoutMs } from './video-post-process.js';
import { resolveLongVideoPostProcess, type LongVideoJob, type LongVideoSegment, type LongVideoSeamPreview } from '../shared/long-video.js';

const execFileAsync = promisify(execFile);
/** 时间轴帧率：裁剪区间、抽帧与段落归一的网格。后处理的输出帧率见 job.postProcess。 */
const fps = TIMELINE_FPS;
const ffmpeg = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
export function resolveLongVideoMedia(mediaRoot: string, relative: string): string {
  const root = path.resolve(mediaRoot);
  const file = path.resolve(root, relative);
  if (!file.startsWith(root + path.sep)) throw new AppError({ code: 'LONG_VIDEO_PATH_INVALID', message: '长视频素材路径无效', status: 400 });
  return file;
}
async function execute(args: string[], timeoutMs = FFMPEG_BASE_TIMEOUT_MS) {
  try {
    await execFileAsync(ffmpeg(), ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], {
      windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024,
    });
  } catch (error) {
    const cause = error as NodeJS.ErrnoException;
    throw new AppError({ code: 'LONG_VIDEO_MEDIA_FAILED', message: cause.code === 'ENOENT' ? '请安装 ffmpeg 或设置 FFMPEG_PATH' : '视频抽帧或合成失败，请检查源文件及 ffmpeg', status: 500 });
  }
}
export function quantizeLongVideoTrim(start: number, end: number): { start: number; end: number; frames: number } {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    throw new AppError({ code: 'LONG_VIDEO_TRIM_INVALID', message: '保留区间须满足 0 ≤ 起点 < 终点', status: 400 });
  }
  const first = Math.max(0, Math.ceil(start * fps - 1e-6));
  const last = Math.floor(end * fps + 1e-6);
  if (last <= first) throw new AppError({ code: 'LONG_VIDEO_TRIM_INVALID', message: '保留区间至少须包含一帧', status: 400 });
  return { start: first / fps, end: last / fps, frames: last - first };
}
export async function inspectLongVideoSegment(mediaRoot: string, jobId: string, segment: LongVideoSegment) {
  if (!segment.sourcePath) throw new Error('Missing downloaded segment');
  const source = resolveLongVideoMedia(mediaRoot, segment.sourcePath);
  const probe = await probeVideo(source);
  const shortened = segment.trimEnd > probe.durationSeconds + 0.001;
  const kept = quantizeLongVideoTrim(segment.trimStart, Math.min(segment.trimEnd, probe.durationSeconds));
  const relativeRoot = `long-video/${jobId}/segment-${segment.index}/attempt-${segment.attempt}/range-${Math.round(kept.start * fps)}-${Math.round(kept.end * fps)}`;
  const root = resolveLongVideoMedia(mediaRoot, relativeRoot);
  await fs.mkdir(root, { recursive: true });
  // Inspect the exact normalized frame grid that assembly uses. Seeking by raw
  // container time can choose a different end frame when the stream has a PTS offset.
  const count = Math.min(6, kept.frames);
  const first = Math.round(kept.start * fps);
  const last = Math.round(kept.end * fps) - 1;
  const indices = Array.from({ length: count }, (_, index) => count === 1 ? first : Math.round(first + (last - first) * index / (count - 1)));
  const select = indices.map(index => `eq(n,${index})`).join('+');
  await execute(['-y', '-i', source, '-vf', `setpts=PTS-STARTPTS,fps=${fps},select='${select}',scale=768:768:force_original_aspect_ratio=decrease`, '-fps_mode', 'vfr', '-frames:v', String(count), '-q:v', '2', resolveLongVideoMedia(mediaRoot, `${relativeRoot}/frame-%d.jpg`)]);
  const frames: LongVideoSegment['frames'] = [];
  for (const [index, frameIndex] of indices.entries()) {
    const relative = `${relativeRoot}/frame-${index + 1}.jpg`;
    const written = await fs.stat(resolveLongVideoMedia(mediaRoot, relative)).catch(() => null);
    if (!written?.size) throw new AppError({ code: 'LONG_VIDEO_FRAME_MISSING', message: '没有抽到有效画面，请检查保留区间和源视频', status: 400 });
    frames.push({ seconds: frameIndex / fps, url: `/media/${relative}` });
  }
  return { sourceSeconds: probe.durationSeconds, frames, firstFrameUrl: frames[0].url, endFrameUrl: frames.at(-1)!.url, trimStart: kept.start, trimEnd: kept.end, shortened };
}
/** Separate dense evidence for the storyboard inspector; never replaces canonical end-frame references. */
export async function extractStoryboardFrames(mediaRoot: string, jobId: string, segment: LongVideoSegment) {
  if (!segment.sourcePath) throw new Error('Missing downloaded segment');
  const source=resolveLongVideoMedia(mediaRoot,segment.sourcePath);
  const kept=quantizeLongVideoTrim(segment.trimStart,segment.trimEnd);
  const first=Math.round(kept.start*fps), last=Math.round(kept.end*fps)-1;
  const count=Math.min(16,kept.frames);
  const indices=Array.from({length:count},(_,i)=>count===1?first:Math.round(first+(last-first)*i/(count-1)));
  const relative=`long-video/${jobId}/segment-${segment.index}/attempt-${segment.attempt}/storyboard-${first}-${last+1}`;
  await fs.mkdir(resolveLongVideoMedia(mediaRoot,relative),{recursive:true});
  await execute(['-y','-i',source,'-vf',`setpts=PTS-STARTPTS,fps=${fps},select='${indices.map(i=>`eq(n,${i})`).join('+')}',scale=480:480:force_original_aspect_ratio=decrease`,'-fps_mode','vfr','-frames:v',String(count),'-q:v','3',resolveLongVideoMedia(mediaRoot,`${relative}/shot-%d.jpg`)]);
  const frames=[];
  for(const [i,n] of indices.entries()) {
    const url=`/media/${relative}/shot-${i+1}.jpg`;
    if(!(await fs.stat(resolveLongVideoMedia(mediaRoot,url.slice('/media/'.length)))).size) throw new Error('分镜检查缺少画面');
    frames.push({seconds:n/fps,url});
  }
  return frames;
}
/** Original kept footage only: no upstream calls, state changes or final-output replacement. */
export async function previewLongVideoSeam(mediaRoot: string, job: LongVideoJob, index: number): Promise<LongVideoSeamPreview> {
  const previous = job.segments[index - 1];
  const current = job.segments[index];
  if (!Number.isInteger(index) || !previous?.sourcePath || !current?.sourcePath || previous.status !== 'accepted') {
    throw new AppError({ code: 'LONG_VIDEO_SEAM_INVALID', message: '接缝预览需要已接受的上一段和本段已下载的视频', status: 409 });
  }
  const pair = [previous, current];
  const signatures = await Promise.all(pair.map(async segment => {
    const stat = await fs.stat(resolveLongVideoMedia(mediaRoot, segment.sourcePath!));
    return [segment.assetId, segment.sourcePath, stat.size, stat.mtimeMs, segment.trimStart, segment.trimEnd];
  }));
  const fingerprint = createHash('sha256').update(JSON.stringify(['original-seam-v1', signatures])).digest('hex');
  const relativeRoot = `long-video/${job.id}/seams/${fingerprint}`;
  const manifest = resolveLongVideoMedia(mediaRoot, `${relativeRoot}/preview.json`);
  const tail = quantizeLongVideoTrim(Math.max(previous.trimStart, previous.trimEnd - 1), previous.trimEnd);
  const head = quantizeLongVideoTrim(current.trimStart, Math.min(current.trimEnd, current.trimStart + 1));
  const expectedFrames = tail.frames + head.frames;
  try {
    const cached: LongVideoSeamPreview = JSON.parse(await fs.readFile(manifest, 'utf8'));
    if (cached.fingerprint === fingerprint && cached.frames === expectedFrames && cached.joinSeconds === tail.frames / fps && cached.url.startsWith(`/media/${relativeRoot}/`) && (await fs.stat(resolveLongVideoMedia(mediaRoot, cached.url.slice('/media/'.length)))).size) return { ...cached, segmentIndex: current.index };
  } catch { /* Missing/incomplete preview is rebuilt without changing the task. */ }
  const previewJob: LongVideoJob = {
    ...job, id: `${job.id}/seams/${fingerprint}`, postProcess: { cinemaGrade: false, outputFps: 24 },
    segments: pair.map((segment, i) => ({ ...segment, status: 'accepted', trimStart: i ? head.start : tail.start, trimEnd: i ? head.end : tail.end })),
  };
  const output = await assembleLongVideo(mediaRoot, previewJob);
  const preview: LongVideoSeamPreview = { url: output.url, seconds: output.seconds, frames: output.frames, hasAudio: output.hasAudio, joinSeconds: tail.frames / fps, fingerprint, segmentIndex: current.index };
  await fs.writeFile(manifest, JSON.stringify(preview), 'utf8');
  return preview;
}
export async function assembleLongVideo(mediaRoot: string, job: LongVideoJob): Promise<NonNullable<LongVideoJob['output']>> {
  if (!job.segments.length || job.segments.some(segment => segment.status !== 'accepted' || !segment.sourcePath)) {
    throw new AppError({ code: 'LONG_VIDEO_NOT_ACCEPTED', message: '请先检查并接受每一段再合成', status: 409 });
  }
  const sources = job.segments.map(segment => resolveLongVideoMedia(mediaRoot, segment.sourcePath!));
  const probes = await Promise.all(sources.map(probeVideo));
  const width = probes[0].width - probes[0].width % 2;
  const height = probes[0].height - probes[0].height % 2;
  const hasAudio = probes.some(probe => probe.hasAudio);
  const postProcess = resolveLongVideoPostProcess(job);
  const outputFps = postProcess.outputFps;
  const interpolated = outputFps !== fps;
  // 24→48 恰好是整数倍，帧数与时长都精确；这也是只放行 24/48 的原因。
  const frameFactor = outputFps / fps;
  const filters: string[] = [];
  const inputs: string[] = [];
  const joins: string[] = [];
  let expectedFrames = 0;
  for (const [index, segment] of job.segments.entries()) {
    const trim = quantizeLongVideoTrim(segment.trimStart, segment.trimEnd);
    if (trim.end > probes[index].durationSeconds + 0.001) throw new AppError({ code: 'LONG_VIDEO_SOURCE_TOO_SHORT', message: `第 ${index + 1} 段短于保留区间`, status: 400 });
    expectedFrames += trim.frames * frameFactor;
    inputs.push('-i', sources[index]);
    // 后处理只挂在每段归一之后、拼接之前：暗角与颗粒作用于已经定好画幅的画面，
    // 且插帧逐段进行，不会在硬切处把相邻两段的画面互相运动估计成鬼影。
    const stage = [
      'setpts=PTS-STARTPTS', `fps=${fps}`,
      `trim=start_frame=${Math.round(trim.start * fps)}:end_frame=${Math.round(trim.end * fps)}`,
      'setpts=PTS-STARTPTS',
      `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
      'setsar=1',
    ];
    // 插帧必须早于颗粒：否则运动估计会去追踪上一帧刚加上的噪点，既拖慢又产生拖影。
    if (interpolated) stage.push(minterpolateFilter(outputFps));
    if (postProcess.cinemaGrade) stage.push(CINEMA_GRADE_FILTER);
    filters.push(`[${index}:v]${stage.join(',')}[v${index}]`);
    joins.push(`[v${index}]`);
    if (hasAudio) {
      // 音频仍按原始时间轴长度；插帧是整数倍，成片时长与这里完全一致。
      const seconds = trim.frames / fps;
      const audio = probes[index].hasAudio
        ? `[${index}:a]aresample=48000,asetpts=PTS-STARTPTS,atrim=start=${trim.start}:end=${trim.end},asetpts=PTS-STARTPTS,apad=whole_dur=${seconds},atrim=duration=${seconds}`
        : `anullsrc=r=48000:cl=stereo,atrim=duration=${seconds}`;
      filters.push(`${audio},aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:d=0.03,afade=t=out:st=${Math.max(0, seconds - 0.06)}:d=0.06[a${index}]`);
      joins.push(`[a${index}]`);
    }
  }
  filters.push(`${joins.join('')}concat=n=${sources.length}:v=1:a=${hasAudio ? 1 : 0}[v]${hasAudio ? '[a]' : ''}`);
  const relative = `long-video/${job.id}/output-${Date.now()}.mp4`;
  const output = resolveLongVideoMedia(mediaRoot, relative);
  await fs.mkdir(path.dirname(output), { recursive: true });
  const args = ['-y', ...inputs, '-filter_complex', filters.join(';'), '-map', '[v]', ...(hasAudio ? ['-map', '[a]'] : []), '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-threads', '2', ...(hasAudio ? ['-c:a', 'aac', '-b:a', '160k'] : ['-an']), '-movflags', '+faststart', output];
  const timeoutMs = postProcessTimeoutMs(expectedFrames, interpolated);
  await execute(args, timeoutMs);
  const { stdout } = await execFileAsync(process.env.FFPROBE_PATH?.trim() || 'ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', output], { timeout: 30_000, windowsHide: true });
  const streams = JSON.parse(stdout).streams as Array<{ codec_type: string; duration: string; nb_frames: string; width: number; height: number }>;
  const video = streams.find(stream => stream.codec_type === 'video');
  if (!video || Number(video.nb_frames) !== expectedFrames || Math.abs(Number(video.duration) - expectedFrames / outputFps) > 0.002) {
    throw new AppError({ code: 'LONG_VIDEO_TIMELINE_MISMATCH', message: '合成结果的真实帧数与保留区间不一致，成片未发布', status: 500 });
  }
  await execute(['-i', output, '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null'], timeoutMs);
  return { path: relative, url: `/media/${relative}`, seconds: Number(video.duration), frames: expectedFrames, width, height, hasAudio, fps: outputFps };
}
