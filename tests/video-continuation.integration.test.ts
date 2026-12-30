import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import sqlite3 from 'sqlite3';

const execute = promisify(execFile);

async function getFreePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to reserve port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function readBody(request: import('node:http').IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function waitForServer(baseUrl: string, child: ChildProcessWithoutNullStreams) {
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk.toString(); });
  child.stderr.on('data', chunk => { logs += chunk.toString(); });
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Server exited early:\n${logs}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return logs;
    } catch { /* retry */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start:\n${logs}`);
}

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function openDb(file: string) {
  const db = new sqlite3.Database(file);
  const run = (sql: string, params: unknown[] = []) => new Promise<void>((resolve, reject) => db.run(sql, params, error => error ? reject(error) : resolve()));
  const get = <T>(sql: string, params: unknown[] = []) => new Promise<T | undefined>((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row as T | undefined)));
  const insert = async (table: string, data: Record<string, unknown>) => {
    const cols = await new Promise<Array<{ name: string; notnull: number; dflt_value: unknown }>>((resolve, reject) =>
      db.all(`PRAGMA table_info(${table})`, (error, rows) => error ? reject(error) : resolve(rows as Array<{ name: string; notnull: number; dflt_value: unknown }>)));
    const names = new Set(cols.map(col => col.name));
    const row: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) if (names.has(key) && value !== undefined) row[key] = value;
    for (const col of cols) {
      if (col.name in row || !col.notnull || col.dflt_value != null || col.name === 'id') continue;
      row[col.name] = /time|at$/.test(col.name) ? new Date().toISOString() : 0;
    }
    const keys = Object.keys(row);
    await run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map(k => row[k]));
    return get<{ id: number }>(`SELECT id FROM ${table} WHERE rowid = last_insert_rowid()`);
  };
  return { db, run, get, insert, close: () => new Promise<void>((resolve, reject) => db.close(error => error ? reject(error) : resolve())) };
}

const WRITER_H3 = [
  'summary:',
  '[reference generation] <Subject 1> 从当前状态继续向前走。',
  '',
  'detailed_description:',
  '写实手持镜头，自然光，动作连贯。',
  '[Shot 1] <Subject 1> 从参考图当前状态继续向前迈步，镜头平稳跟随。',
  '',
  'overall_soundscape:',
  '轻微脚步声与室内环境声。',
  '',
  'non_diegetic_music:',
  'N/A',
].join('\n');

const SHOT_PLAN = '00:00.000 【固定机位跟拍】角色继续向前迈步，动作连续。';
const MV_PROSE = JSON.stringify({
  scene: 'A quiet studio room.', geography: 'A wooden table stands in the center.', acting: 'Character1 turns toward the table.',
  light: 'Soft window daylight.', camera: 'Static medium shot.',
  shots: [{ start: 0, end: 5, description: 'Character1 stands beside the wooden table and turns slightly' }],
});

async function startMockGateway() {
  const port = await getFreePort();
  const creates: Array<Record<string, unknown>> = [];
  const chats: Array<{ system: string; user: string }> = [];
  let taskSeq = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const raw = await readBody(request);
    if (url.pathname === '/docs/comfyui_api/') {
      response.setHeader('content-type', 'text/html');
      response.end('<html>AutoDL ComfyUI API</html>');
      return;
    }
    if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const body = JSON.parse(raw || '{}') as { messages?: Array<{ role: string; content: unknown }> };
      const system = String(body.messages?.[0]?.content || '');
      const user = typeof body.messages?.[1]?.content === 'string'
        ? body.messages![1].content as string
        : JSON.stringify(body.messages?.[1]?.content || '');
      chats.push({ system, user });
      let content = WRITER_H3;
      if (system.includes('You are the subject binder') || user.includes('You are the subject binder')) {
        const combined = system + '\n' + user;
        const unresolvedLine = combined.split('\n').find(line => line.includes('Unresolved pictures')) || '';
        const pics = [...unresolvedLine.matchAll(/<Picture (\d+)>/g)].map(match => Number(match[1]));
        content = JSON.stringify({
          subjects: pics.map((picture, index) => ({ name: `角色${index + 1}`, kind: 'character', pictures: [picture], identity: '黑发青年，面部特征清晰', retention: 'fully_preserved' })),
          attach: [], anchors: [],
        });
      } else if (system.includes('你是分镜师')) {
        content = SHOT_PLAN;
      } else if (system.includes('Write the visual prose for a MiniMax H3 music-video production brief')) {
        content = MV_PROSE;
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ model: 'mock-h3-chat', choices: [{ finish_reason: 'stop', message: { content } }] }));
      return;
    }
    const createMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/(minimax_h3_.+)$/);
    if (request.method === 'POST' && createMatch) {
      creates.push({ workflow: createMatch[1], ...JSON.parse(raw || '{}') as Record<string, unknown> });
      taskSeq += 1;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ code: 'Success', data: { task_id: `vc-task-${taskSeq}`, status: 'QUEUED' }, msg: '' }));
      return;
    }
    const pollMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/result\/(vc-task-.+)$/);
    if (request.method === 'GET' && pollMatch) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ code: 'Success', data: { task_id: pollMatch[1], status: 'RUNNING', results: [] }, msg: '' }));
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { server, port, creates, chats };
}

test('续写视频与 MV 三档接帧 HTTP 全链路（假上游出站载荷验证，不调用付费服务）', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-vc-http-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  await fs.mkdir(path.join(mediaDir, 'refs'), { recursive: true });
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  await execute(ffmpeg, [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=4.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    path.join(mediaDir, 'source-clip.mp4'),
  ]);
  await execute(ffmpeg, [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=#335577:s=320x240:d=1', '-frames:v', '1',
    path.join(mediaDir, 'refs', 'character.png'),
  ]);
  await fs.mkdir(path.join(mediaDir, 'mv'), { recursive: true });
  await execute(ffmpeg, [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100:duration=5',
    path.join(mediaDir, 'mv', 's01.mp3'),
  ]);
  await fs.copyFile(path.join(mediaDir, 'mv', 's01.mp3'), path.join(mediaDir, 'mv', 's02.mp3'));

  const mock = await startMockGateway();
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(appPort), DB_PATH: dbPath, MEDIA_DIR: mediaDir, PUBLIC_BASE_URL: baseUrl,
      GENERATE_RATE_LIMIT: '100',
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'vc-test-token', XAI_HEALTH_PATH: '/docs/comfyui_api/', XAI_CHAT_MODEL: 'mock-h3-chat',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let store = openDb(dbPath);
  t.after(async () => {
    await store.close().catch(() => {});
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(mock.server);
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await waitForServer(baseUrl, child);
  store = openDb(dbPath);

  const bind = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_zm_u24' }),
  });
  assert.equal(bind.status, 200, await bind.text());

  // 种入一条本地已下载成功的视频素材（附带人物参考图）。
  const now = new Date().toISOString();
  const characterUrl = `${baseUrl}/media/refs/character.png`;
  const generationId = (await store.insert('generations', {
    type: 'video', mode: 'generate', prompt: '小林在房间起身走向窗边', model: 'minimax_h3_zm_u24', status: 'completed',
    created_at: now, updated_at: now,
    meta_json: JSON.stringify({ model: 'minimax_h3_zm_u24', aspect_ratio: '16:9' }),
  }))!.id;
  const assetId = (await store.insert('media_assets', {
    generation_id: generationId, kind: 'video', status: 'ready', local_path: 'source-clip.mp4',
    result_url: '/media/source-clip.mp4', duration_sec: 4, created_at: now,
    input_json: JSON.stringify({ reference_image_urls: [characterUrl], model: 'minimax_h3_zm_u24' }),
  }))!.id;

  // 1. 预览接口：三档 + 非法模式 400 + 生成文件可通过 /media 访问。
  const sheetPreviewRes = await fetch(`${baseUrl}/api/video-continuation/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ asset_id: assetId, continuation_mode: 'contact_sheet' }),
  });
  const sheetPreviewText = await sheetPreviewRes.text();
  assert.equal(sheetPreviewRes.status, 200, sheetPreviewText);
  const sheetPreview = JSON.parse(sheetPreviewText) as { url: string; labels: string[]; width: number };
  assert.equal(sheetPreview.labels.length, 12);
  assert.ok(sheetPreview.url.startsWith('/media/continuations/'));
  const sheetBytes = await fetch(`${baseUrl}${sheetPreview.url}`);
  assert.equal(sheetBytes.status, 200);
  assert.ok((await sheetBytes.arrayBuffer()).byteLength > 10_000);

  const lastPreview = await (await fetch(`${baseUrl}/api/video-continuation/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ asset_id: assetId, continuation_mode: 'last_frame' }),
  })).json() as { url: string };
  assert.match(lastPreview.url, /last_frame\.jpg$/);
  const nonePreview = await (await fetch(`${baseUrl}/api/video-continuation/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ asset_id: assetId, continuation_mode: 'none' }),
  })).json() as { url: string | null };
  assert.equal(nonePreview.url, null);

  const badMode = await fetch(`${baseUrl}/api/video-continuation/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ asset_id: assetId, continuation_mode: 'turn_video' }),
  });
  assert.equal(badMode.status, 400);

  // 2. 普通视频「续写视频」装填到生成与编辑后走 /api/generate/video：
  //    原素材占 <Picture 1>，分镜图作为补充图片占 <Picture 2>，提示词写明 H3 禁令。
  const postContinuation = async (withSheet: boolean, prompt: string) => {
    const before = mock.creates.length;
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': `vc-http-${withSheet}-${mock.creates.length}` },
      body: JSON.stringify({
        prompt, duration: 15, aspect_ratio: '16:9', resolution: '480p', generation_id: generationId,
        reference_image_urls: [characterUrl, ...(withSheet ? [sheetPreview.url] : [])],
        ...(withSheet ? { continuation_review_sheet_url: sheetPreview.url } : {}),
      }),
    });
    const text = await response.text();
    assert.equal(response.status, 202, text);
    for (let i = 0; i < 50 && mock.creates.length === before; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(mock.creates.length, before + 1, `${withSheet} did not reach upstream`);
    return mock.creates.at(-1)!;
  };

  const sheetCreate = await postContinuation(true, '小林核对末秒分镜图里的运动后走到桌前拿起杯子喝水');
  assert.ok(sheetCreate.ref_image_0 && sheetCreate.ref_image_1, '原人物素材与末秒分镜图都应作为补充图片出站');
  assert.notEqual(sheetCreate.ref_image_0, sheetCreate.ref_image_1);
  const sheetPrompt = String(sheetCreate.prompt);
  assert.match(sheetPrompt, /<Subject 1>/);
  assert.match(sheetPrompt, /<Picture 2> 是上一段末秒 12 帧分镜/);
  assert.match(sheetPrompt, /禁止作为 <Picture 1> 首帧/);
  assert.match(sheetPrompt, /续写说明（硬约束）/);
  assert.doesNotMatch(sheetPrompt, /TURN_|@Video/);

  const plainCreate = await postContinuation(false, '小林独自坐在沙发上看书');
  assert.doesNotMatch(String(plainCreate.prompt), /续写说明（硬约束）|storyboard contact sheet/);

  // 3. MV 三档接帧：PATCH 持久化 + contact_sheet 出站 + none 绕过前段未就绪门禁。
  const characterDataUri = `data:image/png;base64,${(await fs.readFile(path.join(mediaDir, 'refs', 'character.png'))).toString('base64')}`;
  const profileRes = await fetch(`${baseUrl}/api/character-profiles`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '小林', description: '黑发青年', imageUrl: characterDataUri }),
  });
  const profileText = await profileRes.text();
  assert.ok(profileRes.ok, profileText);
  const profile = JSON.parse(profileText) as { id: string };
  assert.ok(profile.id, '角色原型 ID 不能为空');
  const concept = { title: '测试MV', logline: 'test', visual_world: 'Room', characters: [{ name: '甲', description: '黑发角色' }], style_lead: 'Film', notes: [] };
  const mvId = (await store.insert('mv_jobs', {
    title: '接帧测试', status: 'segmented', production_timeline_seconds: 15, aspect_ratio: '16:9', resolution: '480p',
    meta_json: JSON.stringify({
      concept, manual_boundaries: true, lyrics_raw: 'Hello world', character_bindings: [profile.id],
      lead_singer_ids: [profile.id], character_ids: [profile.id],
    }),
  }))!.id;
  const beat = { segment_id: 'S02', section_label: 'Verse', visual: 'Room', action: 'Turn', camera: 'Medium', lyric_focus: '', continuity: 'Continue' };
  await store.insert('mv_segments', { job_id: mvId, segment_id: 'S01', position: 0, start_seconds: 0, end_seconds: 5, duration_seconds: 5, audio_path: 'mv/s01.mp3' });
  await store.insert('mv_segments', { job_id: mvId, segment_id: 'S02', position: 1, start_seconds: 5, end_seconds: 10, duration_seconds: 5, audio_path: 'mv/s02.mp3', plan_json: JSON.stringify({ ...beat, segment_id: 'S02' }) });
  await store.insert('mv_segments', { job_id: mvId, segment_id: 'S03', position: 2, start_seconds: 10, end_seconds: 15, duration_seconds: 5, audio_path: 'mv/s01.mp3', plan_json: JSON.stringify({ ...beat, segment_id: 'S03' }) });

  const persistedMv = await (await fetch(`${baseUrl}/api/mv/jobs/${mvId}`)).json() as { character_bindings?: string[] };
  assert.deepEqual(persistedMv.character_bindings, [profile.id]);

  // 给 MV S01 种入已完成成片。
  const mvS01Gen = (await store.insert('generations', { type: 'video', mode: 'generate', prompt: 'mv s01', status: 'completed', created_at: now, updated_at: now }))!.id;
  await store.insert('media_assets', { generation_id: mvS01Gen, kind: 'video', status: 'ready', local_path: 'source-clip.mp4', result_url: '/media/source-clip.mp4', created_at: now });
  await store.run('UPDATE mv_segments SET generation_id=? WHERE job_id=? AND segment_id=\'S01\'', [mvS01Gen, mvId]);

  const badPatch = await fetch(`${baseUrl}/api/mv/jobs/${mvId}/continuation-mode`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ continuation_mode: 'bad' }),
  });
  assert.equal(badPatch.status, 400);

  const setMvMode = async (mode: string) => {
    const res = await fetch(`${baseUrl}/api/mv/jobs/${mvId}/continuation-mode`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ continuation_mode: mode }),
    });
    assert.equal(res.status, 200, res.statusText);
    const data = await res.json() as { continuation_mode: string };
    assert.equal(data.continuation_mode, mode);
  };

  await setMvMode('contact_sheet');
  const mvBefore1 = mock.creates.length;
  const mvSheetSubmit = await fetch(`${baseUrl}/api/mv/jobs/${mvId}/segments/S02/submit`, { method: 'POST' });
  const mvSheetSubmitText = await mvSheetSubmit.text();
  assert.equal(mvSheetSubmit.status, 200, mvSheetSubmitText);
  JSON.parse(mvSheetSubmitText);
  for (let i = 0; i < 50 && mock.creates.length === mvBefore1; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(mock.creates.length, mvBefore1 + 1);
  const mvSheetCreate = mock.creates.at(-1)!;
  assert.ok(mvSheetCreate.ref_image_0, 'MV contact_sheet 出站缺 ref_image_0');
  const mvSheetPrompt = String(mvSheetCreate.prompt);
  assert.match(mvSheetPrompt, /<Picture \d+> is a 4x3 storyboard contact sheet/);
  assert.match(mvSheetPrompt, /forbidden as the <Picture 1> opening frame/);
  assert.doesNotMatch(mvSheetPrompt, /actual retained end frame/);
  assert.match(mvSheetPrompt, /<Subject 1>/);

  // 此时 S02 已提交但还在 processing（未下载完成）：切「不接入」后 S03 应直接提交成功，不再被前段末帧卡死。
  await setMvMode('none');
  const mvBefore2 = mock.creates.length;
  const mvNoneSubmit = await fetch(`${baseUrl}/api/mv/jobs/${mvId}/segments/S03/submit`, { method: 'POST' });
  const mvNoneSubmitText = await mvNoneSubmit.text();
  assert.equal(mvNoneSubmit.status, 200, mvNoneSubmitText);
  JSON.parse(mvNoneSubmitText);
  for (let i = 0; i < 50 && mock.creates.length === mvBefore2; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(mock.creates.length, mvBefore2 + 1);
  const mvNonePrompt = String(mock.creates.at(-1)!.prompt);
  assert.doesNotMatch(mvNonePrompt, /previous segment's actual retained end frame|contact sheet/);
  assert.match(mvNonePrompt, /<Subject 1>/);
}, 120_000);
