import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';
import test from 'node:test';

/**
 * Regression coverage for the heap exhaustion crash.
 *
 * `generations.meta_json` and `media_assets.input_json` hold inline base64 reference
 * frames — multi-megabyte blobs, up to 20 MB and 41 MB in the reference database.
 * `GET /api/generations` used to `SELECT g.*`, which pulled a whole page of those
 * blobs into the V8 heap and then re-parsed and re-serialized them to strip the
 * inline media. The gallery polls every three seconds, so a handful of overlapping
 * requests exhausted the default ~4.3 GB old-space limit and killed the process
 * (`FATAL ERROR: Reached heap limit`).
 *
 * The contract these tests pin down: slim (list/poll) reads never materialize or
 * return the inline payload, hydrated (default detail) reads still do, and the slim
 * projection keeps every field the UI actually reads — including JSON booleans,
 * which `json_extract` would otherwise flatten to 1/0.
 */

async function getFreePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to reserve port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

/**
 * Windows keeps the SQLite file locked until the child is fully gone, so stop the
 * server first and retry the removal — same pattern as the other integration tests.
 */
async function stopServer(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode == null) {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
}

async function removeTempDir(tempDir: string) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  await fs.rm(tempDir, { recursive: true, force: true });
}

async function waitForServer(baseUrl: string, child: ChildProcessWithoutNullStreams) {
  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
  });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (child.exitCode != null) {
      throw new Error(`server exited early (code ${child.exitCode})\n${stderr}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not become ready\n${stderr}`);
}

function openDb(dbPath: string) {
  const db = new sqlite3.Database(dbPath);
  const run = (sql: string, params: unknown[] = []) =>
    new Promise<void>((resolve, reject) => db.run(sql, params, (error) => (error ? reject(error) : resolve())));
  const all = <T>(sql: string, params: unknown[] = []) =>
    new Promise<T[]>((resolve, reject) =>
      db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows as T[]))),
    );
  const close = () => new Promise<void>((resolve) => db.close(() => resolve()));
  return { run, all, close };
}

/** A realistic inline reference frame: a real data URI carrying `kilobytes` of payload. */
function referenceFrame(kilobytes: number, tag: string) {
  const payload = Buffer.alloc(kilobytes * 1024, tag).toString('base64');
  return `data:image/png;base64,${payload}`;
}

/**
 * `kilobytes` sizes the inline reference frame stored in both `meta_json` and the
 * asset's `input_json`, so a page of rows weighs far more than the response should.
 */
function seedGeneration(index: number, kilobytes: number) {
  const meta = {
    // The two fields the UI reads on every slim payload:
    optimize_warning: `warn-${index}`,
    original_prompt: `prompt-${index}`,
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 6,
    seed: 100 + index,
    mode: 'generate',
    action: 'generate',
    style_preset: 'hk_film_1980s',
    directing_method_preset: 'king_hu',
    directing_method_strength: 'strong',
    // JSON booleans: the replay panel compares these with `=== true` / `!== false`.
    directing_method_shot_reconstruction: true,
    directing_method_narrative_reconstruction: index % 2 === 0,
    reference_image_urls: [referenceFrame(kilobytes, `m${index % 10}`)],
    reference_audio_urls: [],
    upstream_request: { base_url: 'http://mock', model: 'mock-video' },
  };
  const input = {
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 6,
    seed: 100 + index,
    style_preset: 'hk_film_1980s',
    reference_image_urls: [referenceFrame(kilobytes, `a${index % 10}`)],
    optimize_warning: `warn-${index}`,
  };
  return { meta, input };
}

async function seed(db: ReturnType<typeof openDb>, count: number, kilobytes: number) {
  const ids: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const { meta, input } = seedGeneration(index, kilobytes);
    await db.run(
      `INSERT INTO generations (type, mode, prompt, status, phase, model, aspect_ratio, resolution, duration, meta_json)
       VALUES ('video', 'generate', ?, 'completed', 'done', 'mock-video', '16:9', '768p', 6, ?)`,
      [`prompt-${index}`, JSON.stringify(meta)],
    );
    const [row] = await db.all<{ id: number }>('SELECT last_insert_rowid() AS id');
    ids.push(row.id);
    await db.run(
      `INSERT INTO media_assets
         (generation_id, kind, prompt, mode, local_path, result_url, mime_type, status, progress, phase, input_json)
       VALUES (?, 'video', ?, 'generate', ?, ?, 'video/mp4', 'ready', 100, 'done', ?)`,
      [row.id, `prompt-${index}`, `seed-${index}.mp4`, `/media/seed-${index}.mp4`, JSON.stringify(input)],
    );
  }
  return ids;
}

test('slim list and poll payloads never carry inline reference media', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-slim-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      DB_PATH: dbPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    await db.close();
    await stopServer(child);
    await removeTempDir(tempDir);
  });

  await waitForServer(baseUrl, child);
  const db = openDb(dbPath);
  const [generationId] = await seed(db, 1, 4096);

  const listBody = await (await fetch(`${baseUrl}/api/generations?page=1&page_size=20`)).text();
  const list = JSON.parse(listBody) as {
    items: Array<{
      id: number;
      payload?: string;
      meta_json: string | null;
      assets: Array<{ input_json?: string | null }>;
    }>;
  };
  const item = list.items.find((entry) => entry.id === generationId);
  assert.ok(item, 'the seeded generation must be listed');
  assert.equal(item.payload, 'slim');
  // The whole point: a page whose stored blobs are megabytes must come back small.
  assert.ok(listBody.length < 64 * 1024, `list response was ${listBody.length} bytes`);
  assert.ok(!listBody.includes('data:image'), 'slim list must not ship inline reference media');
  assert.equal(item.assets[0].input_json, null);

  const slimMeta = JSON.parse(item.meta_json as string) as Record<string, unknown>;
  assert.equal(slimMeta.optimize_warning, 'warn-0');
  assert.equal(slimMeta.original_prompt, 'prompt-0');
  assert.equal(slimMeta.aspect_ratio, '16:9');
  assert.equal(slimMeta.seed, 100);
  assert.equal(slimMeta.directing_method_strength, 'strong');
  // JSON booleans must survive as booleans; `json_extract` would return 1, which
  // breaks `reconstruction !== false` / `=== true` in the replay panel.
  assert.equal(slimMeta.directing_method_shot_reconstruction, true);
  assert.equal(slimMeta.directing_method_narrative_reconstruction, true);
  assert.deepEqual(slimMeta.reference_image_urls, []);

  // The light detail read pollers use.
  const slimDetailBody = await (
    await fetch(`${baseUrl}/api/generations/${generationId}?include_inline=0`)
  ).text();
  assert.ok(slimDetailBody.length < 64 * 1024, `slim detail was ${slimDetailBody.length} bytes`);
  assert.ok(!slimDetailBody.includes('data:image'));
  const slimDetail = JSON.parse(slimDetailBody) as { payload?: string; assets: unknown[] };
  assert.equal(slimDetail.payload, 'slim');
  assert.equal((slimDetail.assets[0] as { input_json?: string | null }).input_json, null);

  // The three-second refresh poller.
  const refreshBody = await (
    await fetch(`${baseUrl}/api/generations/${generationId}/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
  ).text();
  assert.ok(refreshBody.length < 64 * 1024, `slim refresh was ${refreshBody.length} bytes`);
  assert.ok(!refreshBody.includes('data:image'));
  const refreshed = JSON.parse(refreshBody) as { payload?: string; meta_json: string | null };
  assert.equal(refreshed.payload, 'slim');
  assert.equal(
    (JSON.parse(refreshed.meta_json as string) as { optimize_warning?: string }).optimize_warning,
    'warn-0',
  );

  // Opening a record still hydrates it: the inline media must round-trip for replay.
  const fullDetail = (await (
    await fetch(`${baseUrl}/api/generations/${generationId}`)
  ).json()) as {
    payload?: string;
    meta_json: string;
    assets: Array<{ input_json?: string | null }>;
  };
  assert.equal(fullDetail.payload, 'full');
  assert.ok(fullDetail.meta_json.includes('data:image/png;base64,'));
  assert.ok((fullDetail.assets[0].input_json || '').includes('data:image/png;base64,'));

  const fullRefresh = (await (
    await fetch(`${baseUrl}/api/generations/${generationId}/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ include_inline: true }),
    })
  ).json()) as { payload?: string; meta_json: string };
  assert.equal(fullRefresh.payload, 'full');
  assert.ok(fullRefresh.meta_json.includes('data:image/png;base64,'));
});

test('gallery and poll traffic stays alive under a tight heap with large stored blobs', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-heap-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;

  // 12 rows x 2 MB of inline frames = ~32 MB of stored JSON. The old code needed
  // roughly 1.75x the blob size in heap per page (~56 MB) on top of the ~40 MB
  // baseline; the slim path keeps the blobs inside SQLite.
  const ROWS = 12;
  const KILOBYTES = 2048;
  const HEAP_MB = 128;

  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      DB_PATH: dbPath,
      NODE_OPTIONS: `--max-old-space-size=${HEAP_MB}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
  });

  t.after(async () => {
    await db.close();
    await stopServer(child);
    await removeTempDir(tempDir);
  });

  await waitForServer(baseUrl, child);
  const db = openDb(dbPath);
  await seed(db, ROWS, KILOBYTES);

  // Overlapping gallery polls plus poller traffic: the exact pattern that crashed.
  const pages = await Promise.all(
    Array.from({ length: 6 }, () => fetch(`${baseUrl}/api/generations?page=1&page_size=20`)),
  );
  assert.deepEqual(
    pages.map((page) => page.status),
    Array.from({ length: 6 }, () => 200),
    `gallery page failed; server stderr:\n${stderr}`,
  );
  for (const page of pages) {
    const body = await page.text();
    assert.ok(body.length < 256 * 1024, `page response was ${body.length} bytes`);
    assert.ok(!body.includes('data:image'), 'slim page leaked inline media');
  }

  const target = (await db.all<{ id: number }>('SELECT id FROM generations ORDER BY id ASC LIMIT 1'))[0];
  const refreshes = await Promise.all(
    Array.from({ length: 6 }, () =>
      fetch(`${baseUrl}/api/generations/${target.id}/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
    ),
  );
  assert.deepEqual(
    refreshes.map((response) => response.status),
    Array.from({ length: 6 }, () => 200),
    `refresh poll failed; server stderr:\n${stderr}`,
  );

  // The process must still be the one serving: an OOM would have replaced it.
  assert.equal(child.exitCode, null, `server died under a ${HEAP_MB} MB heap:\n${stderr}`);
  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
});

test('the legacy result-column backfill still runs without reading blob columns', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-backfill-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const env = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(appPort),
    MEDIA_DIR: mediaDir,
    PUBLIC_BASE_URL: baseUrl,
    DB_PATH: dbPath,
  };
  const startServer = () =>
    spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  let child = startServer();
  let verify: ReturnType<typeof openDb> | null = null;
  t.after(async () => {
    await verify?.close();
    await stopServer(child);
    await removeTempDir(tempDir);
  });

  // First boot creates the schema; then re-create the pre-migration shape: a
  // generation carrying its own result columns, with a large meta_json and no assets.
  await waitForServer(baseUrl, child);
  const db = openDb(dbPath);
  await db.run('ALTER TABLE generations ADD COLUMN result_url TEXT');
  await db.run('ALTER TABLE generations ADD COLUMN local_path TEXT');
  await db.run('ALTER TABLE generations ADD COLUMN remote_url TEXT');
  await db.run(
    `INSERT INTO generations (type, mode, prompt, status, phase, meta_json, result_url)
     VALUES ('video', 'generate', 'legacy row', 'completed', 'done', ?, '/media/legacy.mp4')`,
    [JSON.stringify({ optimize_warning: 'legacy', reference_image_urls: [referenceFrame(1024, 'L')] })],
  );
  const [legacy] = await db.all<{ id: number }>('SELECT last_insert_rowid() AS id');
  await db.close();

  child.kill('SIGTERM');
  if (child.exitCode == null) await once(child, 'exit');

  child = startServer();
  await waitForServer(baseUrl, child);
  verify = openDb(dbPath);

  const assets = await verify.all<{ result_url: string | null; kind: string }>(
    'SELECT result_url, kind FROM media_assets WHERE generation_id = ?',
    [legacy.id],
  );
  assert.equal(assets.length, 1, 'the legacy row must still be backfilled into media_assets');
  assert.equal(assets[0].result_url, '/media/legacy.mp4');
  assert.equal(assets[0].kind, 'video');
  // The narrowed backfill must not have copied the blob into the asset row.
  const [stored] = await verify.all<{ bytes: number }>(
    'SELECT COALESCE(LENGTH(input_json), 0) AS bytes FROM media_assets WHERE generation_id = ?',
    [legacy.id],
  );
  assert.equal(stored.bytes, 0);
});
