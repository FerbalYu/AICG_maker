import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { assembleMvVideo, extractMvEndFrame } from '../server/mv-assemble.js';

const exec = promisify(execFile);

let hasFfmpeg = true;
try {
  await exec(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', ['-version'], { timeout: 15_000 });
} catch {
  hasFfmpeg = false;
}

async function probe(file: string) {
  const { stdout } = await exec(
    process.env.FFPROBE_PATH?.trim() || 'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,avg_frame_rate,nb_frames', '-of', 'json', file],
    { timeout: 60_000 },
  );
  return JSON.parse(stdout) as {
    format: { duration: string };
    streams: { codec_type: string; width?: number; height?: number; avg_frame_rate?: string; nb_frames?: string }[];
  };
}

/**
 * The clips the model returns are always a little longer than the segment they
 * belong to, and the overshoot differs per request. The assembly has to cut
 * every clip back to the requested integer duration before concatenating,
 * otherwise the soundtrack drifts away from the picture.
 */
test('assembly trims every clip to its requested duration and lays the master under it', { skip: !hasFfmpeg }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mv-assemble-'));
  try {
    const clips = [
      { id: 'S01', file: path.join(root, 'S01.mp4'), seconds: 15.5, size: '320x180' },
      { id: 'S02', file: path.join(root, 'S02.mp4'), seconds: 14.25, size: '320x180' },
      { id: 'S03', file: path.join(root, 'S03.mp4'), seconds: 14.9, size: '240x160' },
    ];
    for (const clip of clips) {
      await exec(
        process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
        [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-f', 'lavfi', '-i', `testsrc2=size=${clip.size}:rate=48:duration=${clip.seconds}`,
          '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${clip.seconds}`,
          '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
          clip.file,
        ],
        { timeout: 120_000 },
      );
    }
    const master = path.join(root, 'master.wav');
    await exec(
      process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=43',
        '-ac', '2', '-c:a', 'pcm_s16le', master,
      ],
      { timeout: 120_000 },
    );

    const output = path.join(root, 'final.mp4');
    const result = await assembleMvVideo({
      masterFile: master,
      segments: [
        { segmentId: 'S01', file: clips[0].file, durationSeconds: 15 },
        { segmentId: 'S02', file: clips[1].file, durationSeconds: 14 },
        { segmentId: 'S03', file: clips[2].file, durationSeconds: 14 },
      ],
      outputFile: output,
      workDir: path.relative(process.cwd(), path.join(root, "work with space's")),
    });

    assert.equal(result.fps, 48);
    assert.equal(result.segmentCount, 3);
    assert.equal(result.durationSeconds, 43 - 4 / 48);
    for (const [index, clip] of clips.entries()) {
      const trimmedInfo = await probe(path.join(root, "work with space's", `${clip.id}.mp4`));
      const expectedFrames = [15 * 48 - 2, 14 * 48 - 2, 14 * 48][index];
      const stream = trimmedInfo.streams.find(stream => stream.codec_type === 'video');
      assert.equal(Number(stream?.nb_frames), expectedFrames, `${clip.id} 的保留帧数`);
    }

    const info = await probe(output);
    const duration = Number(info.format.duration);
    assert.ok(Math.abs(duration - 43) < 0.6, `成片时长 ${duration}s 应接近 43s`);
    assert.ok(
      info.streams.some((stream) => stream.codec_type === 'audio'),
      '成片必须带母带音轨',
    );
    const video = info.streams.find((stream) => stream.codec_type === 'video');
    assert.ok(video, '成片必须有画面');
    assert.equal(video.avg_frame_rate, '48/1', '合成必须保留源片 48fps');
    assert.equal(video?.width, result.width, '所有片段被归一到同一个宽度');
    assert.equal(video?.height, result.height, '所有片段被归一到同一个高度');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('continuity extracts the retained end frame rather than generated overshoot and rejects short clips', { skip: !hasFfmpeg }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mv-end-frame-'));
  const ffmpeg = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
  try {
    const source = path.join(root, 'source.mp4');
    const actual = path.join(root, 'end.png');
    const expected = path.join(root, 'expected.png');
    const overshoot = path.join(root, 'overshoot.png');
    await exec(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=2', '-c:v', 'libx264', source]);
    await extractMvEndFrame({ file: source, durationSeconds: 1, outputFile: actual });
    await exec(ffmpeg, ['-v', 'error', '-y', '-i', source, '-vf', 'trim=duration=1,fps=24,reverse', '-frames:v', '1', expected]);
    await exec(ffmpeg, ['-v', 'error', '-y', '-i', source, '-vf', 'fps=24,reverse', '-frames:v', '1', overshoot]);
    assert.deepEqual(await readFile(actual), await readFile(expected));
    assert.notDeepEqual(await readFile(actual), await readFile(overshoot));
    await assert.rejects(extractMvEndFrame({ file: source, durationSeconds: 3, outputFile: path.join(root, 'short.png') }), /视频不足计划秒长/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('assembly refuses to build a cut with no clips', async () => {
  await assert.rejects(
    () =>
      assembleMvVideo({
        masterFile: 'master.wav',
        segments: [],
        outputFile: 'final.mp4',
        workDir: 'work',
      }),
    /还没有已生成的片段/,
  );
});
