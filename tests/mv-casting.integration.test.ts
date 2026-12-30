import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sqlite3 from 'sqlite3';

test('MV saves multiple lead singers separately and freezes selected scenes', { timeout: 30000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-mv-casting-'));
  const portServer = createServer();
  await new Promise<void>(resolve => portServer.listen(0, '127.0.0.1', resolve));
  const port = (portServer.address() as { port: number }).port;
  await new Promise<void>(resolve => portServer.close(() => resolve()));
  let minimaxCalls = 0;
  let minimaxFail = false;
  const minimaxServer = createServer((request, response) => {
    minimaxCalls++;
    request.resume();
    request.on('end', () => {
      if (minimaxFail) {
        response.writeHead(502, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'no speech' }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ duration: 13, segments: [{ text: 'unrelated', start: 0, end: 0.1 }] }));
    });
  });
  await new Promise<void>(resolve => minimaxServer.listen(0, '127.0.0.1', resolve));
  const minimaxPort = (minimaxServer.address() as { port: number }).port;
  const worker = path.join(root, 'asr-fixture.cjs');
  const fixture = path.join(root, 'asr.json');
  await fs.writeFile(worker, `const fs = require('node:fs'); require('node:readline').createInterface({input:process.stdin}).on('line', line => { const request = JSON.parse(line); const payload = JSON.parse(fs.readFileSync(${JSON.stringify(fixture)})); const clip = payload.byClip?.[require('node:path').basename(request.path)]; if (payload.byClip && !clip) throw new Error('Unexpected audio input: ' + request.path); console.log(JSON.stringify({id:request.id, ok:true, ...(clip || payload)})); });`);
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DB_PATH: path.join(root, 'test.db'), MEDIA_DIR: path.join(root, 'media'), XAI_API_BASE_URL: '', XAI_API_KEY: '', MINIMAX_ASR_API_KEY: 'test-key', MINIMAX_ASR_BASE_URL: `http://127.0.0.1:${minimaxPort}`, MV_ASR_PROVIDER: 'local', MV_ASR_PYTHON: process.execPath, MV_ASR_WORKER: worker },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk.toString(); });
  child.stderr.on('data', chunk => { logs += chunk.toString(); });
  let db: sqlite3.Database | undefined;
  try {
    for (let attempt = 0; attempt < 100 && !logs.includes(`http://127.0.0.1:${port}`); attempt++) {
      if (child.exitCode != null) throw new Error(logs);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(logs.includes(`http://127.0.0.1:${port}`), logs);
    db = new sqlite3.Database(path.join(root, 'test.db'));
    await new Promise<void>((resolve, reject) => db!.run("INSERT INTO mv_jobs(id,title,status,meta_json) VALUES(1,'Casting test','segmented','{\"auto_verify\":false}')", error => error ? reject(error) : resolve()));
    const request = async (url: string, method = 'GET', input?: unknown) => {
      const response = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: input === undefined ? undefined : JSON.stringify(input) });
      const result = await response.json();
      assert.equal(response.ok, true, JSON.stringify(result));
      return result;
    };
    const original = await request('/api/mv/jobs/1');
    assert.deepEqual(original.lead_singer_ids, []);
    assert.deepEqual(original.scenes, []);
    const singers = [];
    for (const name of ['Singer A', 'Singer B']) singers.push(await request('/api/character-profiles', 'POST', { name, description: `${name} appearance` }));
    const actor = await request('/api/character-profiles', 'POST', { name: 'Actor', description: 'Supporting actor' });
    const scene = await request('/api/scene-profiles', 'POST', { name: 'Pier', description: 'Golden light over the wooden pier' });
    const cast = { lead_singer_ids: singers.map(person => person.id), character_ids: [actor.id], scene_ids: [scene.id] };
    await request('/api/mv/jobs/1/lyrics', 'POST', cast);
    const saved = await request('/api/mv/jobs/1');
    assert.deepEqual(saved.lead_singer_ids, cast.lead_singer_ids);
    assert.deepEqual(saved.character_ids, cast.character_ids);
    assert.equal(saved.scenes[0].description, scene.description);
    await request(`/api/scene-profiles/${scene.id}`, 'PATCH', { description: 'Changed in library' });
    await request('/api/mv/jobs/1/lyrics', 'POST', { scene_ids: [scene.id], lyrics: 'Updated lyric' });
    assert.equal((await request('/api/mv/jobs/1')).scenes[0].description, scene.description);
    const invalid = await fetch(`http://127.0.0.1:${port}/api/mv/jobs/1/lyrics`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lead_singer_ids: [123] }) });
    assert.equal(invalid.status, 400);
    assert.deepEqual((await request('/api/mv/jobs/1')).lead_singer_ids, cast.lead_singer_ids);
    const cleared = await request('/api/mv/jobs/1/lyrics', 'POST', { lead_singer_ids: [], scene_ids: [] });
    assert.deepEqual(cleared.lead_singer_ids, []);
    assert.deepEqual(cleared.scenes, []);
    assert.deepEqual(cleared.character_ids, [actor.id]);

    const concept = { title: 'Roles', logline: 'Two people', visual_world: 'Pier', characters: [{ name: '他', description: 'Lead' }, { name: '她', description: 'Partner' }], style_lead: 'Film', notes: [] };
    await new Promise<void>((resolve, reject) => db!.run('UPDATE mv_jobs SET meta_json = ? WHERE id = 1', [JSON.stringify({ concept })], error => error ? reject(error) : resolve()));
    assert.deepEqual((await request('/api/mv/jobs/1')).character_bindings, [null, null]);
    const bindings = [singers[0].id, actor.id];
    await request('/api/mv/jobs/1/lyrics', 'POST', { character_bindings: bindings });
    const bound = await request('/api/mv/jobs/1');
    assert.deepEqual(bound.character_bindings, bindings);
    assert.deepEqual(bound.character_ids, bindings);
    for (const invalidBindings of [[actor.id], [actor.id, actor.id], [actor.id, null], [...bindings, singers[1].id]]) {
      const rejected = await fetch(`http://127.0.0.1:${port}/api/mv/jobs/1/lyrics`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ character_bindings: invalidBindings }) });
      assert.equal(rejected.status, 400);
    }
    assert.deepEqual((await request('/api/mv/jobs/1')).character_bindings, bindings);

    // A missing previous video must stop before any provider lookup or paid call.
    const run = (sql: string, params: unknown[] = []) => new Promise<void>((resolve, reject) => db!.run(sql, params, error => error ? reject(error) : resolve()));
    await run('INSERT INTO mv_jobs(id,title,status,production_timeline_seconds,meta_json) VALUES(2,?, ?,30,?)', ['Continuity test', 'segmented', JSON.stringify({ concept, auto_verify: false, lyrics_raw: 'Hello world' })]);
    await run('INSERT INTO mv_segments(job_id,segment_id,position,start_seconds,end_seconds,duration_seconds) VALUES(2,\'S01\',0,0,15,15)');
    const beat = { segment_id: 'S02', section_label: 'Verse', visual: 'Pier', action: 'Continue singing', camera: 'Medium shot', lyric_focus: '', continuity: 'Continue the same performance' };
    await run('INSERT INTO mv_segments(job_id,segment_id,position,start_seconds,end_seconds,duration_seconds,plan_json) VALUES(2,\'S02\',1,15,30,15,?)', [JSON.stringify(beat)]);
    const blocked = await fetch(`http://127.0.0.1:${port}/api/mv/jobs/2/segments/S02/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(blocked.status, 409);
    assert.match(JSON.stringify(await blocked.json()), /MV_PREVIOUS_FRAME_REQUIRED/);
    const batch = await request('/api/mv/jobs/2/segments/submit-all', 'POST', { confirm: true });
    assert.equal(batch.batch.submitted, 0);
    assert.deepEqual(batch.batch.failed, []);
    assert.equal(batch.batch.waiting[0].segment_id, 'S02');
    const untouched = await request('/api/mv/jobs/2');
    assert.equal(untouched.segments[1].generation_id, null);
    assert.equal(untouched.segments[1].attempt, 0);

    // Real HTTP + ffmpeg slicing, with deterministic ASR timing and no model billing.
    const master = path.join(root, 'media', 'mv', '3', 'master.wav');
    await fs.mkdir(path.dirname(master), { recursive: true });
    await promisify(execFile)(process.env.FFMPEG_PATH || 'ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '40', '-c:a', 'pcm_s16le', master]);
    await run("INSERT INTO mv_jobs(id,title,status,source_duration_seconds,production_timeline_seconds,master_path,meta_json) VALUES(3,'Lyric gaps','segmented',40,40,'mv/3/master.wav','{}')");
    for (const [index, start, end] of [[1, 0, 14], [2, 14, 27], [3, 27, 40]]) await run('INSERT INTO mv_segments(job_id,segment_id,position,start_seconds,end_seconds,duration_seconds) VALUES(3,?,?,?,?,?)', [`S0${index}`, index, start, end, end - start]);
    await fs.writeFile(fixture, JSON.stringify({ duration: 40, lines: [{ text: 'First', start: 0.2, end: 12.4 }, { text: 'Second', start: 13.6, end: 24.8 }, { text: 'Third', start: 25.2, end: 39.8 }], words: [] }));
    await run('UPDATE mv_segments SET generation_id=123 WHERE job_id=3 AND segment_id=\'S01\'');
    const resliced = await request('/api/mv/jobs/3/split', 'POST', { cuts: [13, 26, 27], discard_previous: true });
    assert.deepEqual(resliced.segments.map((segment: any) => segment.end_seconds), [13, 26, 27, 40]);
    assert.ok(resliced.segments.every((segment: any) => segment.generation_id === null && segment.beat === null));
    for (const segment of resliced.segments) assert.match(segment.audio_url, /manual-segments-/);
    const originalPaths = resliced.segments.map((segment: any) => segment.audio_url);
    for (const cuts of [[13, 12, 26], [13.5, 26], [13, 13, 26], [13, 40], [1]]) {
      const invalid = await fetch(`http://127.0.0.1:${port}/api/mv/jobs/3/split`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cuts, discard_previous: true }) });
      assert.equal(invalid.status, 400);
    }
    await fs.writeFile(fixture, JSON.stringify({ byClip: {
      'master.16k.wav': { duration: 40, lines: [{ text: 'Babe you came out of nowhere', start: 11, end: 12.8 }, { text: "Now you're all I wanna do", start: 12.9, end: 15.5 }, { text: 'Final phrase', start: 28, end: 30 }], words: [] },
      'S01.16k.wav': { duration: 13, lines: [{ text: 'Thanks for watching', start: 3, end: 4 }], words: [] },
      'S02.16k.wav': { duration: 13, lines: [{ text: 'Now you are all I wanna do', start: 0.4, end: 2.5 }], words: [] },
      'S03.16k.wav': { duration: 1, lines: [], words: [] },
      'S04.16k.wav': { duration: 13, lines: [{ text: 'Final phrase', start: 1, end: 3 }], words: [] },
    } }));
    await run('UPDATE mv_jobs SET meta_json=json_set(meta_json,\'$.lyrics_raw\',?) WHERE id=3', ["Babe you came out of nowhere\nNow you're all I wanna do\nFinal phrase"]);
    const heard = await request('/api/mv/jobs/3/asr', 'POST', { replan: false });
    assert.deepEqual(heard.segments.map((segment: any) => segment.audio_url), originalPaths);
    assert.equal(heard.segments[0].cues.expected_text, 'Babe you came out of nowhere');
    assert.doesNotMatch(heard.segments.map((segment: any) => segment.lyrics.text).join('\n'), /thanks|watching/i);
    assert.ok(heard.segments[0].cues.lines[0].words.every((word: any) => word.estimated));
    assert.doesNotMatch(heard.segments[0].lyrics.text, /\bnow\b/i);
    assert.match(heard.segments[1].cues.expected_text, /^Now/);
    assert.equal(heard.segments[1].cues.lines[0].start, 0.4);
    assert.equal(heard.segments[2].cues.expected_text, '');
    const beforeRetry = await new Promise<{ meta_json: string }>((resolve, reject) => db!.get('SELECT meta_json FROM mv_jobs WHERE id=3', (error, row) => error ? reject(error) : resolve(row as { meta_json: string })));
    const priorAsr = JSON.parse(beforeRetry.meta_json).asr;
    await fs.writeFile(fixture, JSON.stringify({ byClip: {
      'S02.16k.wav': { duration: 13, lines: [{ text: 'Now you are all I wanna do', start: 1.2, end: 2.8 }], words: [] },
    } }));
    await run("UPDATE mv_segments SET asr_check_json='{}' WHERE job_id=3 AND segment_id='S02'");
    await request('/api/mv/jobs/3/segments/S02/asr', 'POST', {});
    const afterRetry = await new Promise<{ meta_json: string }>((resolve, reject) => db!.get('SELECT meta_json FROM mv_jobs WHERE id=3', (error, row) => error ? reject(error) : resolve(row as { meta_json: string })));
    const updatedAsr = JSON.parse(afterRetry.meta_json).asr;
    assert.equal(updatedAsr.clips.S02.lines[0].start, 1.2);
    assert.equal(updatedAsr.clips.S02.provider, 'local');
    assert.equal(minimaxCalls, 1);
    assert.deepEqual(updatedAsr.clips.S01, priorAsr.clips.S01);
    assert.deepEqual(updatedAsr.lines, priorAsr.lines);
    const check = await new Promise<{ asr_check_json: string | null }>((resolve, reject) => db!.get("SELECT asr_check_json FROM mv_segments WHERE job_id=3 AND segment_id='S02'", (error, row) => error ? reject(error) : resolve(row as { asr_check_json: string | null })));
    assert.equal(check.asr_check_json, null);
    minimaxFail = true;
    await run("UPDATE mv_segments SET asr_check_json='{}' WHERE job_id=3 AND segment_id='S02'");
    const fallback = await request('/api/mv/jobs/3/segments/S02/asr', 'POST', {});
    assert.equal(fallback.segments[1].cues.asr_provider, 'local');
    assert.match(fallback.segments[1].cues.asr_warning, /MiniMax/);
    assert.equal(minimaxCalls, 2);
    const retryMeta = JSON.parse(afterRetry.meta_json);
    retryMeta.lyrics_raw = "Now you're all I wanna do\nThere used to be an empty space";
    retryMeta.asr.lines = [
      { text: "Now you're all I wanna do", start: 14.2, end: 15.8 },
      { text: 'There used to be an empty space', start: 16, end: 17 },
    ];
    retryMeta.asr.words = [];
    retryMeta.asr.clips.S01.lines = [];
    retryMeta.asr.clips.S04.lines = [];
    await run('UPDATE mv_jobs SET meta_json=? WHERE id=3', [JSON.stringify(retryMeta)]);
    const retried = await request('/api/mv/jobs/3/segments/S02/asr', 'POST', {});
    assert.match(retried.segments[1].cues.expected_text, /Now/);
    assert.doesNotMatch(retried.segments[1].cues.expected_text, /empty space/i);
    // Stale clip recognition must not fall back to global ASR or proportional lyrics.
    const metaRow = await new Promise<{ meta_json: string }>((resolve, reject) => db!.get('SELECT meta_json FROM mv_jobs WHERE id=3', (error, row) => error ? reject(error) : resolve(row as { meta_json: string })));
    const staleMeta = JSON.parse(metaRow.meta_json);
    staleMeta.lyrics_raw = 'Now this belongs to another cut';
    staleMeta.asr.clips.S01.audio_path = 'old-cut.wav';
    await run('UPDATE mv_jobs SET meta_json=? WHERE id=3', [JSON.stringify(staleMeta)]);
    const stale = await request('/api/mv/jobs/3');
    assert.equal(stale.segments[0].cues, null);
    assert.equal(stale.segments[0].lyrics.text, '');
  } finally {
    if (db) await new Promise<void>(resolve => db!.close(() => resolve()));
    if (child.exitCode == null) { child.kill(); await once(child, 'exit'); }
    await new Promise<void>(resolve => minimaxServer.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
});
