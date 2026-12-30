import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import sqlite3 from 'sqlite3';

const exec = promisify(execFile);

test('MV segment attempts stay out of the gallery and assembled cuts share one record', { timeout: 60000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-mv-gallery-'));
  const media = path.join(root, 'media');
  await fs.mkdir(path.join(media, 'mv', '1'), { recursive: true });
  const portServer = createServer();
  await new Promise<void>((resolve) => portServer.listen(0, '127.0.0.1', resolve));
  const port = (portServer.address() as { port: number }).port;
  await new Promise<void>((resolve) => portServer.close(() => resolve()));
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DB_PATH: path.join(root, 'test.db'), MEDIA_DIR: media,
      XAI_API_BASE_URL: '', XAI_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (chunk) => { logs += chunk.toString(); });
  child.stderr.on('data', (chunk) => { logs += chunk.toString(); });
  let db: sqlite3.Database | undefined;
  try {
    let base = '';
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const match = logs.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match && match[1] !== '0') { base = match[0]; break; }
      if (child.exitCode != null) throw new Error(logs);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(base, logs);
    db = new sqlite3.Database(path.join(root, 'test.db'));
    const run = (sql: string, params: unknown[] = []) => new Promise<void>((resolve, reject) => {
      db!.run(sql, params, (error) => error ? reject(error) : resolve());
    });
    await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=24:d=10', '-c:v', 'libx264', '-preset', 'ultrafast', path.join(media, 'clip.mp4')]);
    await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=10', '-ac', '2', path.join(media, 'mv', '1', 'master.wav')]);
    await run("INSERT INTO mv_jobs(id,title,status,production_timeline_seconds,meta_json) VALUES(1,'MV gallery test','segmented',10,'{\"auto_verify\":false}')");
    for (const id of [1, 2]) {
      await run("INSERT INTO generations(id,type,mode,prompt,status) VALUES(?,'video','generate','segment attempt','completed')", [id]);
      await run('INSERT INTO generation_requests(idempotency_key,generation_id) VALUES(?,?)', [`mv:1:S01:${id}`, id]);
      await run("INSERT INTO media_assets(generation_id,kind,local_path,status) VALUES(?,'video','clip.mp4','ready')", [id]);
    }
    await run("INSERT INTO mv_segments(job_id,segment_id,position,start_seconds,end_seconds,duration_seconds,generation_id) VALUES(1,'S01',0,0,10,10,2)");
    const request = async (url: string, method = 'GET') => {
      const response = await fetch(`${base}${url}`, { method });
      const body = await response.json();
      assert.equal(response.ok, true, JSON.stringify(body));
      return body;
    };
    assert.equal((await request('/api/generations')).items.length, 0);
    const first = await request('/api/mv/jobs/1/assemble', 'POST');
    const second = await request('/api/mv/jobs/1/assemble', 'POST');
    assert.notEqual(first.assembly.url, second.assembly.url);
    const gallery = await request('/api/generations');
    assert.equal(gallery.items.length, 1);
    const detail = await request(`/api/generations/${gallery.items[0].id}`);
    assert.equal(detail.assets.length, 2);
    for (const version of [first, second]) {
      assert.equal((await fetch(`${base}${new URL(version.assembly.url, base).pathname}`)).ok, true);
    }
  } finally {
    if (db) await new Promise<void>((resolve) => db!.close(() => resolve()));
    if (child.exitCode == null) { child.kill(); await once(child, 'exit'); }
    await fs.rm(root, { recursive: true, force: true });
  }
});
