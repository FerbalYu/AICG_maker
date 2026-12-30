import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createNarrativeService } from '../server/narrative-video.js';

const exec = promisify(execFile);
test('narrative import, measured durations, save/reload and image/video assembly', { timeout: 60000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-narrative-test-'));
  const rows = new Map<string, { payload_json: string }>();
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  const service = createNarrativeService({
    mediaRoot: root,
    run: async (sql, params = []) => { if (sql.startsWith('INSERT')) rows.set(String(params[0]), { payload_json: String(params[1]) }); },
    get: async <T>(_sql: string, params: unknown[] = []) => rows.get(String(params[0])) as T | undefined,
    all: async <T>() => [...rows.values()] as T[],
    respondError: (res, error) => res.status(400).json({ error: { message: String(error) } }),
  });
  await service.init();
  service.register(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.on('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const request = async (route: string, body?: unknown) => {
    const response = await fetch(base + route, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  try {
    const audio = path.join(root, 'source.wav');
    const image = path.join(root, 'source.png');
    const video = path.join(root, 'source.mp4');
    await exec('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6', audio]);
    await exec('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90', '-frames:v', '1', image]);
    await exec('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:d=0.2', '-pix_fmt', 'yuv420p', video]);
    const upload = async (file: string, mime: string, kind: string) => request('/api/narrative-uploads', { data: `data:${mime};base64,${(await fs.readFile(file)).toString('base64')}`, kind });
    const voice = await upload(audio, 'audio/wav', 'audio');
    assert.ok(Math.abs(voice.duration - 0.6) < 0.01);
    const still = await upload(image, 'image/png', 'visual');
    const motion = await upload(video, 'video/mp4', 'visual');
    const shots = [still, motion].map((asset, i) => ({ id: `shot-${i}`, narration: `旁白 ${i + 1}`, prompt: '', scene: '', characters: '', characterIds: i === 0 ? ['char-a', 'char-b', 'char-a'] : [], audioUrl: voice.url, duration: 99, visualUrl: asset.url, visualType: asset.type }));
    const saved = await request('/api/narrative-projects', { title: 'integration test', shots });
    assert.equal(saved.shots[0].duration, voice.duration);
    // 人物原型 id 原样存回去，重复 id 去重；第二个镜头没选就是空。
    assert.deepEqual(saved.shots[0].characterIds, ['char-a', 'char-b']);
    assert.deepEqual(saved.shots[1].characterIds, []);
    // 超过 9 个或非字符串的 id 直接拒绝，别把脏数据写进项目。
    const rejected = await fetch(base + '/api/narrative-projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'bad', shots: [{ ...shots[0], characterIds: Array.from({ length: 10 }, (_, i) => `c-${i}`) }] }) });
    assert.equal(rejected.status, 400);
    const list = await request('/api/narrative-projects');
    assert.equal(list.items[0].id, saved.id);
    const output = await request(`/api/narrative-projects/${saved.id}/assemble`, {});
    const outputPath = path.join(root, output.videoUrl.slice('/media/'.length));
    const probe = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', outputPath]);
    const info = JSON.parse(probe.stdout);
    assert.ok(Math.abs(Number(info.format.duration) - 1.2) < 0.15);
    assert.ok(info.streams.some((stream: { codec_type: string }) => stream.codec_type === 'audio'));
    assert.ok(info.streams.some((stream: { width: number; height: number }) => stream.width === 1280 && stream.height === 720));
    const srt = await fs.readFile(path.join(root, output.subtitlesUrl.slice('/media/'.length)), 'utf8');
    assert.match(srt, /00:00:00,600 --> 00:00:01,200/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    // Only this test's unique mkdtemp directory is removed.
    await fs.rm(root, { recursive: true, force: true });
  }
});
