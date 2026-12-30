import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  decodeMasterToPcmWav,
  materializeSegments,
  probeAudio,
  readPcmWavInfo,
  resolveMvAudioPaths,
  sliceMasterSegment,
  verifySegmentsReassembleMaster,
} from '../server/mv-audio.js';
import { MV_MASTER_CHANNELS, MV_MASTER_SAMPLE_RATE, planProductionTimeline } from '../shared/mv-timeline.js';

const execFileAsync = promisify(execFile);

/** A song-length source with a tail under one second, at a non-master format. */
const SOURCE_SECONDS = 62.5;
const USABLE_SECONDS = 62;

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
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
}

/** 44.1 kHz mono MP3 — deliberately not the canonical master format. */
async function synthesizeSource(file: string, seconds: number) {
  await ffmpeg([
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi',
    // A sweeping tone, so a shifted or re-encoded slice cannot coincidentally match.
    '-i', `aevalsrc=0.6*sin(2*PI*(220+40*t)*t):d=${seconds}:s=44100`,
    '-ac', '1',
    '-c:a', 'libmp3lame',
    '-b:a', '192k',
    file,
  ]);
}

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-mv-'));
  try {
    return await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('mv audio pipeline', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  await t.test('probes the source, plans a timeline, and cuts sample-exact slices', async () => {
    await withTempDir(async (dir) => {
      const source = path.join(dir, 'song.mp3');
      await synthesizeSource(source, SOURCE_SECONDS);

      const probe = await probeAudio(source);
      assert.equal(probe.channels, 1);
      assert.equal(probe.sampleRate, 44100);
      assert.equal(probe.codecName, 'mp3');
      assert.ok(Math.abs(probe.durationSeconds - SOURCE_SECONDS) < 0.05, `probed ${probe.durationSeconds}s`);

      const plan = planProductionTimeline(probe.durationSeconds, { authorizeTailDiscard: true });
      assert.equal(plan.ok, true);
      if (!plan.ok) return;
      assert.equal(plan.timeline.productionTimelineSeconds, USABLE_SECONDS);
      assert.deepEqual(
        plan.timeline.segments.map((segment) => segment.durationSeconds),
        [13, 13, 12, 12, 12],
      );

      const paths = resolveMvAudioPaths(dir, 7);
      const master = await decodeMasterToPcmWav(source, paths.masterFile);
      assert.equal(master.sampleRate, MV_MASTER_SAMPLE_RATE);
      assert.equal(master.channels, MV_MASTER_CHANNELS);
      assert.equal(master.bitsPerSample, 16);
      // The master keeps the source's full length; only the timeline discards the tail.
      assert.ok(Math.abs(master.durationSeconds - SOURCE_SECONDS) < 1 / 1000, `master ${master.durationSeconds}s`);

      const materialized = await materializeSegments({
        masterFile: paths.masterFile,
        segments: plan.timeline.segments,
        segmentsDir: paths.segmentsDir,
      });
      assert.equal(materialized.length, 5);
      for (const entry of materialized) {
        assert.equal(entry.samplesPerChannel, entry.segment.durationSeconds * MV_MASTER_SAMPLE_RATE);
        const info = await readPcmWavInfo(entry.file);
        assert.equal(info.durationSeconds, entry.segment.durationSeconds);
      }
      assert.equal(paths.segmentRelative('S01'), 'mv/7/segments/S01.wav');
      assert.equal(paths.masterRelative, 'mv/7/master.wav');
    });
  });

  await t.test('the slices rebuild the master byte for byte over the production range', async () => {
    await withTempDir(async (dir) => {
      const source = path.join(dir, 'song.mp3');
      await synthesizeSource(source, SOURCE_SECONDS);
      const probe = await probeAudio(source);
      const plan = planProductionTimeline(probe.durationSeconds, { authorizeTailDiscard: true });
      assert.equal(plan.ok, true);
      if (!plan.ok) return;

      const paths = resolveMvAudioPaths(dir, 1);
      await decodeMasterToPcmWav(source, paths.masterFile);
      const materialized = await materializeSegments({
        masterFile: paths.masterFile,
        segments: plan.timeline.segments,
        segmentsDir: paths.segmentsDir,
      });

      const report = await verifySegmentsReassembleMaster({
        masterFile: paths.masterFile,
        segments: materialized,
      });
      assert.equal(report.matches, true);
      assert.equal(report.comparedSamples, USABLE_SECONDS * MV_MASTER_SAMPLE_RATE);
      assert.equal(report.coverageSeconds, USABLE_SECONDS);
      assert.equal(report.firstMismatchSeconds, null);
    });
  });

  await t.test('a one-sample shift is caught, so the reassembly check is not vacuous', async () => {
    await withTempDir(async (dir) => {
      const source = path.join(dir, 'song.mp3');
      await synthesizeSource(source, SOURCE_SECONDS);
      const probe = await probeAudio(source);
      const plan = planProductionTimeline(probe.durationSeconds, { authorizeTailDiscard: true });
      assert.equal(plan.ok, true);
      if (!plan.ok) return;

      const paths = resolveMvAudioPaths(dir, 1);
      await decodeMasterToPcmWav(source, paths.masterFile);

      // Re-cut segment 3 one sample late: same length, wrong content.
      const target = plan.timeline.segments[2];
      const shifted = path.join(dir, 'shifted.wav');
      await ffmpeg([
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
        '-i', paths.masterFile,
        '-af',
        `atrim=start_sample=${target.startSeconds * MV_MASTER_SAMPLE_RATE + 1}:end_sample=${
          target.endSeconds * MV_MASTER_SAMPLE_RATE + 1
        },asetpts=PTS-STARTPTS`,
        '-c:a', 'pcm_s16le', '-ar', String(MV_MASTER_SAMPLE_RATE), '-ac', String(MV_MASTER_CHANNELS),
        '-f', 'wav', shifted,
      ]);

      const materialized = await materializeSegments({
        masterFile: paths.masterFile,
        segments: plan.timeline.segments,
        segmentsDir: paths.segmentsDir,
      });
      const tampered = materialized.map((entry, position) =>
        position === 2 ? { ...entry, file: shifted } : entry,
      );

      const report = await verifySegmentsReassembleMaster({
        masterFile: paths.masterFile,
        segments: tampered,
      });
      assert.equal(report.matches, false);
      // Segments 1 and 2 still matched, so the mismatch is reported at S03's start.
      assert.equal(report.comparedSamples, 26 * MV_MASTER_SAMPLE_RATE);
      assert.equal(report.firstMismatchSeconds, 26);
    });
  });

  await t.test('a padded slice is reported as a mismatch, and not at the padding point by luck', async () => {
    await withTempDir(async (dir) => {
      const source = path.join(dir, 'song.mp3');
      await synthesizeSource(source, SOURCE_SECONDS);
      const probe = await probeAudio(source);
      const plan = planProductionTimeline(probe.durationSeconds, { authorizeTailDiscard: true });
      assert.equal(plan.ok, true);
      if (!plan.ok) return;

      const paths = resolveMvAudioPaths(dir, 1);
      await decodeMasterToPcmWav(source, paths.masterFile);

      // Pad the last segment by one second of silence: the audio up to the
      // boundary is genuine, so only the frame count gives the fake away.
      const last = plan.timeline.segments.at(-1);
      assert.ok(last);
      const padded = path.join(dir, 'padded.wav');
      await ffmpeg([
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
        '-i', paths.masterFile,
        '-af',
        `atrim=start_sample=${last.startSeconds * MV_MASTER_SAMPLE_RATE}:end_sample=${
          last.endSeconds * MV_MASTER_SAMPLE_RATE
        },asetpts=PTS-STARTPTS,apad=pad_dur=1`,
        '-c:a', 'pcm_s16le', '-ar', String(MV_MASTER_SAMPLE_RATE), '-ac', String(MV_MASTER_CHANNELS),
        '-f', 'wav', padded,
      ]);
      const info = await readPcmWavInfo(padded);
      assert.equal(info.samplesPerChannel, (last.durationSeconds + 1) * MV_MASTER_SAMPLE_RATE);

      const report = await verifySegmentsReassembleMaster({
        masterFile: paths.masterFile,
        segments: [{ segment: last, file: padded }],
      });
      assert.equal(report.matches, false);
      // The divergence is reported exactly where the inserted silence starts.
      assert.equal(report.firstMismatchSeconds, last.endSeconds);
    });
  });

  await t.test('a source with no audio track is refused with a clear reason', async () => {
    await withTempDir(async (dir) => {
      const silent = path.join(dir, 'silent.mp4');
      await ffmpeg([
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc=duration=1:size=128x128:rate=10',
        '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', silent,
      ]);
      await assert.rejects(
        () => probeAudio(silent),
        (error: unknown) => {
          assert.equal((error as { code?: string }).code, 'MV_AUDIO_STREAM_MISSING');
          return true;
        },
      );
    });
  });

  await t.test('audio is taken from a video container when that is what the user has', async () => {
    await withTempDir(async (dir) => {
      const clip = path.join(dir, 'clip.mp4');
      await ffmpeg([
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc=duration=20:size=128x128:rate=10',
        '-f', 'lavfi', '-i', 'aevalsrc=0.5*sin(2*PI*300*t):d=20:s=48000',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip,
      ]);

      const probe = await probeAudio(clip);
      assert.equal(probe.codecName, 'aac');
      assert.ok(Math.abs(probe.durationSeconds - 20) < 0.1, `probed ${probe.durationSeconds}s`);

      const plan = planProductionTimeline(probe.durationSeconds, { authorizeTailDiscard: true });
      assert.equal(plan.ok, true);
      if (!plan.ok) return;

      const paths = resolveMvAudioPaths(dir, 2);
      const master = await decodeMasterToPcmWav(clip, paths.masterFile);
      assert.equal(master.channels, MV_MASTER_CHANNELS);
      assert.equal(master.sampleRate, MV_MASTER_SAMPLE_RATE);

      const materialized = await materializeSegments({
        masterFile: paths.masterFile,
        segments: plan.timeline.segments,
        segmentsDir: paths.segmentsDir,
      });
      const report = await verifySegmentsReassembleMaster({
        masterFile: paths.masterFile,
        segments: materialized,
      });
      assert.equal(report.matches, true);
    });
  });

  await t.test('a slice is refused when its frame count does not match the timeline', async () => {
    await withTempDir(async (dir) => {
      const source = path.join(dir, 'song.mp3');
      await synthesizeSource(source, SOURCE_SECONDS);
      const probe = await probeAudio(source);
      const plan = planProductionTimeline(probe.durationSeconds, { authorizeTailDiscard: true });
      assert.equal(plan.ok, true);
      if (!plan.ok) return;

      const paths = resolveMvAudioPaths(dir, 1);
      await decodeMasterToPcmWav(source, paths.masterFile);

      // Ask for a segment two seconds longer than the timeline declares.
      const wrong = { ...plan.timeline.segments[0], endSeconds: plan.timeline.segments[0].endSeconds + 2 };
      await assert.rejects(
        () =>
          sliceMasterSegment({
            masterFile: paths.masterFile,
            segment: wrong,
            outFile: path.join(dir, 'wrong.wav'),
          }),
        (error: unknown) => {
          assert.equal((error as { code?: string }).code, 'MV_SEGMENT_SAMPLE_MISMATCH');
          return true;
        },
      );
    });
  });
});
