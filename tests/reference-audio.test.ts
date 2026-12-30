import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { referenceAudioDataUri } from '../server/reference-audio.js';

const run = promisify(execFile);
const maxBytes = 25 * 1024 ** 2;

test('MP4 reference becomes a full playable WAV without video; invalid and oversized conversions fail', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-audio-test-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const source = path.join(temporary, 'sample.mp4');
  await run(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', source]);
  const bytes = await fs.readFile(source);
  for (const mime of ['video/mp4', 'audio/mp4', 'audio/wav']) {
    const uri = await referenceAudioDataUri(bytes, mime, maxBytes);
    assert.match(uri, /^data:audio\/wav;base64,/);
    const decoded = Buffer.from(uri.split(',')[1], 'base64');
    assert.equal(decoded.toString('ascii', 0, 4), 'RIFF');
    assert.equal(decoded.toString('ascii', 8, 12), 'WAVE');
    const output = path.join(temporary, `${mime.replace('/', '-')}.wav`);
    await fs.writeFile(output, decoded);
    const { stdout } = await run(process.env.FFPROBE_PATH || 'ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output]);
    const probe = JSON.parse(stdout);
    assert.equal(probe.streams.length, 1);
    assert.equal(probe.streams[0].codec_type, 'audio');
    assert.equal(probe.streams[0].codec_name, 'pcm_s16le');
    assert.ok(Math.abs(Number(probe.format.duration) - 2) < 0.1, 'must preserve sample duration');
  }
  await assert.rejects(referenceAudioDataUri(bytes, 'video/mp4', 100), { code: 'REFERENCE_AUDIO_CONVERTED_TOO_LARGE' });
  await assert.rejects(referenceAudioDataUri(Buffer.from('invalid'), 'video/mp4', maxBytes), { code: 'REFERENCE_AUDIO_CONVERSION_FAILED' });
  const mute = path.join(temporary, 'mute.mp4');
  await run(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-an', '-c:v', 'copy', mute]);
  await assert.rejects(referenceAudioDataUri(await fs.readFile(mute), 'video/mp4', maxBytes), { code: 'REFERENCE_AUDIO_CONVERSION_FAILED' });
  assert.deepEqual(await fs.readFile(source), bytes, 'source must remain unchanged');
});

test('supported audio bytes pass through unchanged; x-wav uses canonical MIME', async () => {
  const bytes = Buffer.from('unchanged-audio');
  for (const mime of ['audio/mpeg', 'audio/wav', 'audio/flac']) assert.equal(await referenceAudioDataUri(bytes, mime, maxBytes), `data:${mime};base64,${bytes.toString('base64')}`);
  assert.equal(await referenceAudioDataUri(bytes, 'audio/x-wav', maxBytes), `data:audio/wav;base64,${bytes.toString('base64')}`);
});
