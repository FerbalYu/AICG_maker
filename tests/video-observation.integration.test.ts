import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  VIDEO_OBSERVE_MAX_FRAMES,
  detectSceneCuts,
  observeVideo,
  planSamplePoints,
  probeVideo,
  resolveVideoObservationPaths,
} from '../server/video-observation.js';

const execFileAsync = promisify(execFile);

async function ffmpegAvailable(): Promise<boolean> {
  try {
    await execFileAsync(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', ['-version'], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const hasFfmpeg = await ffmpegAvailable();

async function ffmpeg(args: string[]) {
  await execFileAsync(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', args, {
    timeout: 60_000,
    windowsHide: true,
  });
}

/**
 * 6 秒合成素材：0–3 秒纯红、3–6 秒纯蓝，10fps，带正弦音轨。
 * 红蓝之间是一次真实硬切（3.0s），用于验证候选切镜检测。
 */
async function makeCutVideo(target: string) {
  await ffmpeg([
    '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=3,format=yuv420p',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=3,format=yuv420p',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]',
    '-map', '[v]', '-map', '2:a',
    '-r', '10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest',
    target,
  ]);
}

test('video observation', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-video-obs-'));
  const mediaRoot = path.join(tempDir, 'media');
  const source = path.join(tempDir, 'source.mp4');
  await fs.mkdir(mediaRoot, { recursive: true });
  await makeCutVideo(source);

  t.after(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  });

  // ---------------------------------------------------------------------
  // 探测：只读元数据
  // ---------------------------------------------------------------------
  const probe = await probeVideo(source);
  assert.equal(probe.width, 320);
  assert.equal(probe.height, 240);
  assert.equal(probe.fps, 10);
  assert.equal(probe.videoCodec, 'h264');
  assert.equal(probe.hasAudio, true);
  assert.equal(probe.audioCodec, 'aac');
  assert.equal(probe.audioChannels, 1);
  assert.ok(Math.abs(probe.durationSeconds - 6) < 0.1, `时长应约为 6 秒，实际 ${probe.durationSeconds}`);
  assert.ok(probe.sizeBytes > 0);

  // 只有音轨、没有视频流时必须拒绝，而不是产出一堆空帧。
  const audioOnly = path.join(tempDir, 'audio-only.m4a');
  await ffmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', audioOnly]);
  await assert.rejects(() => probeVideo(audioOnly), /不包含视频流/);

  // ---------------------------------------------------------------------
  // 采样规划：必含首帧与末帧起点
  // ---------------------------------------------------------------------
  const points = planSamplePoints(probe, { frameLimit: 6 });
  assert.equal(points.length, 6);
  assert.equal(points[0], 0);
  // 末帧起点是 duration - 一个帧周期（0.1s），不能取 duration 本身：
  // 实测 -ss 落在末帧之后会以 -22 退出且不产出文件。
  assert.ok(
    Math.abs(points[points.length - 1] - (probe.durationSeconds - 1 / probe.fps)) < 0.01,
    `末点应为 duration-1/fps，实际 ${points[points.length - 1]}`,
  );
  assert.ok(points.every((value) => value < probe.durationSeconds), '采样点必须严格小于时长');
  assert.deepEqual(points, [...points].sort((a, b) => a - b), '采样点必须按时间递增');
  for (let i = 1; i < points.length; i += 1) {
    assert.ok(points[i] > points[i - 1], '采样点之间不得重复');
  }

  // 上限必须真的生效，不能因为调用方传了超大值就无限抽帧。
  assert.equal(planSamplePoints(probe, { frameLimit: 999 }).length, VIDEO_OBSERVE_MAX_FRAMES);

  // 显式采样点被保留，且同样被钳制进合法区间。
  const explicit = planSamplePoints(probe, { frameLimit: 4, sampleAt: [1, 99] });
  assert.ok(explicit.includes(1));
  assert.ok(explicit.every((value) => value < probe.durationSeconds), '显式点也要被钳制');

  // ---------------------------------------------------------------------
  // 候选切镜：真实硬切在 3.0s
  // ---------------------------------------------------------------------
  const scenes = await detectSceneCuts(source, { threshold: 0.3 });
  assert.equal(scenes.source, 'ffmpeg-scene-detector');
  assert.ok(scenes.cuts.length >= 1, '应至少检测到一次切镜');
  assert.ok(
    scenes.cuts.some((cut) => Math.abs(cut - 3) <= 0.5),
    `切镜候选应落在 3.0s 附近，实际 ${JSON.stringify(scenes.cuts)}`,
  );

  // ---------------------------------------------------------------------
  // 完整观察：抽帧落盘、PTS 真实、路径可服务
  // ---------------------------------------------------------------------
  const observation = await observeVideo({ file: source, mediaRoot, runId: 7, frameLimit: 5 });
  assert.equal(observation.runId, 7);
  assert.equal(observation.audio.status, 'present');
  assert.equal(observation.audio.codec, 'aac');
  assert.ok(observation.frames.length >= 2, '至少应抽到首帧与末帧');
  assert.equal(observation.frames.length, 5);

  const paths = resolveVideoObservationPaths(mediaRoot, 7);
  for (const frame of observation.frames) {
    // 序号连续、URL 指向 media 下的子目录（顶层文件才会被孤儿清理误删）。
    assert.ok(frame.relativePath.startsWith('video-reverse/7/frames/'));
    assert.match(frame.url, /^\/media\/video-reverse\/7\/frames\/f\d{3}_[\d-]+\.jpg$/);
    assert.ok(frame.ptsSeconds >= 0 && frame.ptsSeconds <= probe.durationSeconds + 0.05);
    assert.ok(frame.bytes > 0);
    assert.ok(frame.sourceWidth > 0 && frame.sourceHeight > 0);

    // 落盘文件真实存在，且 sha256 与实际字节一致。
    const absolute = path.join(mediaRoot, frame.relativePath);
    const buffer = await fs.readFile(absolute);
    assert.equal(crypto.createHash('sha256').update(buffer).digest('hex'), frame.sha256);
    assert.equal(buffer.length, frame.bytes);
    // 是真正的 JPEG，不是空文件或错误文本。
    assert.equal(buffer.subarray(0, 2).toString('hex'), 'ffd8');
  }

  // 帧序号从 1 连续，PTS 单调不减。
  assert.deepEqual(
    observation.frames.map((frame) => frame.index),
    observation.frames.map((_, index) => index + 1),
  );
  for (let i = 1; i < observation.frames.length; i += 1) {
    assert.ok(
      observation.frames[i].ptsSeconds >= observation.frames[i - 1].ptsSeconds,
      'PTS 必须单调不减',
    );
  }
  // 首帧贴近 0；末帧必须落在时长之内（这正是 -22 那个坑）。
  assert.ok(observation.frames[0].ptsSeconds <= 0.2, `首帧应贴近 0，实际 ${observation.frames[0].ptsSeconds}`);
  const last = observation.frames[observation.frames.length - 1];
  assert.ok(
    last.ptsSeconds < probe.durationSeconds,
    `末帧 PTS 必须小于时长，实际 ${last.ptsSeconds} vs ${probe.durationSeconds}`,
  );
  assert.ok(last.ptsSeconds > probe.durationSeconds - 0.3, '末帧应接近片尾而不是中段');

  // 抽帧文件在子目录里：存储统计只遍历 media 顶层，因此不会被当成孤儿删掉。
  const topLevel = await fs.readdir(mediaRoot);
  assert.deepEqual(topLevel, ['video-reverse']);

  // 重复观察同一 runId 是幂等的（覆盖同名文件），不会散出更多目录。
  const again = await observeVideo({ file: source, mediaRoot, runId: 7, frameLimit: 5 });
  assert.equal(again.frames.length, observation.frames.length);
  const frameFiles = await fs.readdir(paths.framesDir);
  assert.equal(frameFiles.length, observation.frames.length);

  // 选区采样必须保留绝对 PTS；区间外的候选切镜和帧不进入模型证据。
  const range = { start: 1.23, end: 5.23 };
  const ranged = await observeVideo({ file: source, mediaRoot, runId: 8, frameLimit: 6, range });
  assert.equal(ranged.frames.length, 6);
  assert.ok(ranged.frames.every(frame => frame.ptsExact && frame.ptsSeconds >= range.start && frame.ptsSeconds < range.end));
  assert.ok(ranged.frames[0].ptsSeconds >= 1.23 && ranged.frames[0].ptsSeconds < 1.5);
  assert.ok(ranged.sceneCuts.every(at => at >= range.start && at < range.end));
  assert.throws(() => planSamplePoints(probe, { range: { start: 2, end: 9 } }), /超出原片/);

  // 缺口说明要如实记录，不能假装一切都拿到了。
  assert.ok(Array.isArray(observation.notes));
});
