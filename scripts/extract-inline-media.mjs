#!/usr/bin/env node
/**
 * Extracts inline base64 media out of the database into files.
 *
 * `generations.meta_json`, `media_assets.input_json` and `media_assets.result_url`
 * store reference frames as `data:` URIs. In the reference database that is ~1.05 GB of
 * base64, and every read of those columns turns into a V8 string — which is what caused
 * the `Reached heap limit` crash, and what still makes a single heavy detail response
 * 114 MB and a gallery page ~1 s of SQLite JSON parsing.
 *
 * This tool moves the bytes into content-addressed files under `media/refs/` and
 * rewrites each stored value to the public URL the server already resolves back to
 * bytes (`isLocalMediaUrl` -> `localMediaFilename` -> file -> data URI at the upstream
 * boundary). Nothing about the read path has to change: a `/media/refs/<hash>.<ext>`
 * URL is indistinguishable from any other local media URL.
 *
 * Properties that make it safe to run on a live database:
 *
 * - **Dry run by default.** Writing requires `--apply`.
 * - **Per row, not all at once.** One row is read, rewritten and written back, so the
 *   migration itself stays well inside a normal heap.
 * - **Compare-and-set.** Each UPDATE requires the column length it read, so a row the
 *   running server patches mid-migration is skipped rather than clobbered.
 * - **Idempotent and interruptible.** Re-running is a no-op; every row is independently
 *   either fully migrated or untouched, and the server serves both forms.
 * - **Verified.** A row is only written when the rewrite provably changed nothing but
 *   data URIs, and every file written is read back and hash-checked.
 * - **Content addressed.** The 806 MB of payload collapses to ~203 MB of unique files;
 *   `media/refs/` is a subdirectory, which the existing storage stats ignore (same as
 *   `media/previews/`), so nothing can auto-delete a shared reference.
 *
 * Usage:
 *   node scripts/extract-inline-media.mjs                 # report only
 *   node scripts/extract-inline-media.mjs --apply         # move the bytes
 *   node scripts/extract-inline-media.mjs --apply --vacuum # ...then reclaim the file
 *
 * Environment: DB_PATH, MEDIA_DIR, PUBLIC_BASE_URL, PORT (same as the server).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import sqlite3 from 'sqlite3';

const DB_PATH = process.env.DB_PATH || 'generations.db';
const MEDIA_DIR = process.env.MEDIA_DIR || 'media';
const PUBLIC_BASE_URL = (
  process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3001}`
).replace(/\/+$/, '');
const REF_DIR = path.join(MEDIA_DIR, 'refs');
const APPLY = process.argv.includes('--apply');
const VACUUM = process.argv.includes('--vacuum');

/** MIME -> extension, chosen so `mimeFromExt` round-trips the MIME exactly. */
const EXTENSION_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

/**
 * A complete `data:` URI: `data:<type>/<subtype>` + optional parameters + `;base64,<payload>`.
 * Base64 characters never include a quote or backslash, so this cannot straddle a JSON
 * string boundary; anything it fails to match is caught by the post-rewrite assertion.
 */
const DATA_URI = /data:([a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*)(?:;[a-z0-9=._-]+)*;base64,([A-Za-z0-9+/=]+)/gi;

const db = new sqlite3.Database(DB_PATH);
const all = (sql, params = []) =>
  new Promise((resolve, reject) => db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows))));
const run = (sql, params = []) =>
  new Promise((resolve, reject) =>
    db.run(sql, params, function callback(error) {
      if (error) reject(error);
      else resolve({ changes: this.changes });
    }),
  );

const stats = {
  rowsScanned: 0,
  rowsChanged: 0,
  rowsWritten: 0,
  rowsSkipped: 0,
  occurrences: 0,
  perColumn: new Map(),
  unsupported: new Map(),
  files: new Map(), // hash -> bytes
  failures: [],
};
const verifiedFiles = new Set();
let lastProgress = Date.now();

function note(column, bytes) {
  stats.perColumn.set(column, (stats.perColumn.get(column) || 0) + bytes);
}

const mb = (bytes) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

/** The URL a data URI maps to. Pure: no stats, no file writes, so auditors can call it. */
function refUrlFor(mime, payload) {
  const ext = EXTENSION_BY_MIME[mime.toLowerCase()];
  if (!ext) return null;
  const hash = crypto.createHash('sha256').update(Buffer.from(payload, 'base64')).digest('hex');
  return `${PUBLIC_BASE_URL}/media/refs/${hash}.${ext}`;
}

/** Pure rewrite used by the auditor: exactly what the stored value should become. */
function expectedRewrite(text) {
  return text.replace(DATA_URI, (whole, mime, payload) => refUrlFor(mime, payload) ?? whole);
}

/**
 * Writes `payload` to `media/refs/<sha256>.<ext>` (content addressed, so duplicates
 * collapse) and returns the URL to store. Returns null for MIME types we cannot map to
 * an extension the server would serve back with the same MIME — those stay inline.
 */
function materialize(mime, payload, column) {
  const ext = EXTENSION_BY_MIME[mime.toLowerCase()];
  if (!ext) {
    stats.unsupported.set(mime.toLowerCase(), (stats.unsupported.get(mime.toLowerCase()) || 0) + 1);
    return null;
  }
  const buffer = Buffer.from(payload, 'base64');
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const name = `${hash}.${ext}`;
  const url = `${PUBLIC_BASE_URL}/media/refs/${name}`;
  stats.occurrences += 1;
  note(column, buffer.length);

  if (!stats.files.has(hash)) stats.files.set(hash, buffer.length);

  if (!APPLY) return url;

  const target = path.join(REF_DIR, name);
  if (!fs.existsSync(target)) {
    const temp = `${target}.tmp-${process.pid}`;
    fs.writeFileSync(temp, buffer);
    fs.renameSync(temp, target);
  }

  // Read the bytes back and re-hash: the file must be exactly what was inlined.
  if (!verifiedFiles.has(name)) {
    const written = fs.readFileSync(target);
    const actual = crypto.createHash('sha256').update(written).digest('hex');
    if (actual !== hash || written.length !== buffer.length) {
      throw new Error(`ref file ${name} does not match its payload (${actual}, ${written.length} B)`);
    }
    verifiedFiles.add(name);
  }
  return url;
}

function replaceDataUris(text, column) {
  const replaced = text.replace(DATA_URI, (whole, mime, payload) => materialize(mime, payload, column) ?? whole);
  return replaced.includes('data:') ? null : replaced;
}

/** Walks a parsed value, rewriting every string that carries inline media. */
function rewriteNode(node, column) {
  if (typeof node === 'string') return replaceDataUris(node, column) ?? node;
  if (Array.isArray(node)) return node.map((entry) => rewriteNode(entry, column));
  if (node && typeof node === 'object') {
    const next = {};
    for (const [key, value] of Object.entries(node)) next[key] = rewriteNode(value, column);
    return next;
  }
  return node;
}

/**
 * Proves the rewrite changed nothing except data URIs: identical shape, identical keys,
 * identical every other value, and every changed string is exactly the old string with
 * its data URIs swapped for the corresponding URL.
 */
function findUnintendedChange(before, after, trail = '$') {
  if (typeof before === 'string') {
    if (typeof after !== 'string') return `${trail}: type changed`;
    if (before === after) return null;
    const expected = expectedRewrite(before);
    if (expected !== after) return `${trail}: string altered beyond the media rewrite`;
    return null;
  }
  if (Array.isArray(before)) {
    if (!Array.isArray(after) || before.length !== after.length) return `${trail}: array shape changed`;
    for (let index = 0; index < before.length; index += 1) {
      const issue = findUnintendedChange(before[index], after[index], `${trail}[${index}]`);
      if (issue) return issue;
    }
    return null;
  }
  if (before && typeof before === 'object') {
    if (!after || typeof after !== 'object' || Array.isArray(after)) return `${trail}: type changed`;
    const beforeKeys = Object.keys(before);
    const afterKeys = Object.keys(after);
    if (beforeKeys.length !== afterKeys.length) return `${trail}: key count changed`;
    for (const key of beforeKeys) {
      if (!Object.hasOwn(after, key)) return `${trail}.${key}: key dropped`;
      const issue = findUnintendedChange(before[key], after[key], `${trail}.${key}`);
      if (issue) return issue;
    }
    return null;
  }
  return before === after ? null : `${trail}: value changed`;
}

function report(message) {
  console.log(message);
}

function progress(label) {
  if (Date.now() - lastProgress < 3000) return;
  lastProgress = Date.now();
  process.stdout.write(
    `\r  ${label}: ${stats.rowsScanned} rows, ${stats.occurrences} data URIs, ` +
      `${stats.files.size} unique files (${mb([...stats.files.values()].reduce((a, b) => a + b, 0))})   `,
  );
}

/** Iterates a column one row at a time, so no more than one row is ever in memory. */
async function migrateColumn({ table, column, json, extraWhere = '', extraParams = [], label }) {
  let lastId = 0;
  for (;;) {
    const [row] = await all(
      `SELECT id, ${column} AS value FROM ${table}
        WHERE id > ? AND ${column} LIKE ? ${extraWhere}
        ORDER BY id LIMIT 1`,
      [lastId, '%data:%', ...extraParams],
    );
    if (!row) break;
    lastId = row.id;
    stats.rowsScanned += 1;
    progress(label);

    const original = row.value;
    if (typeof original !== 'string' || !original.includes('data:')) continue;

    let rewritten;
    try {
      if (json) {
        const parsed = JSON.parse(original);
        const next = rewriteNode(parsed, column);
        rewritten = JSON.stringify(next);
        const issue = findUnintendedChange(parsed, next);
        if (issue) throw new Error(`unintended change: ${issue}`);
      } else {
        rewritten = replaceDataUris(original, column);
        if (rewritten === null) throw new Error('unsupported MIME left inline');
      }
    } catch (error) {
      stats.failures.push(`${table}#${row.id}: ${error.message}`);
      stats.rowsSkipped += 1;
      continue;
    }

    if (rewritten === null) {
      stats.failures.push(`${table}#${row.id}: data URIs remained after rewrite`);
      stats.rowsSkipped += 1;
      continue;
    }
    if (rewritten === original) continue;

    stats.rowsChanged += 1;
    if (!APPLY) continue;

    // Compare-and-set so a concurrent server write wins. The guard compares the stored
    // value itself: `LENGTH()` counts characters while a JS string counts UTF-16 code
    // units, so any astral character in a prompt (emoji, rare CJK) makes the two
    // disagree and would skip rows for no reason.
    const { changes } = await run(
      `UPDATE ${table} SET ${column} = ? WHERE id = ? AND ${column} = ?`,
      [rewritten, row.id, original],
    );
    if (changes === 0) {
      stats.rowsSkipped += 1;
      stats.failures.push(`${table}#${row.id}: changed concurrently, skipped`);
    } else {
      stats.rowsWritten += 1;
    }
  }
  if (stats.rowsScanned > 0) process.stdout.write('\r'.padEnd(80) + '\r');
}

const dbSizeBefore = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
report(`database: ${DB_PATH} (${mb(dbSizeBefore)})`);
report(`media:    ${MEDIA_DIR}   refs -> ${REF_DIR}`);
report(`urls:     ${PUBLIC_BASE_URL}/media/refs/<sha256>.<ext>`);
report(`mode:     ${APPLY ? 'APPLY (writing)' : 'dry run (nothing is written)'}\n`);

if (APPLY) {
  fs.mkdirSync(REF_DIR, { recursive: true });
  await run('PRAGMA busy_timeout = 15000');
}

await migrateColumn({ table: 'generations', column: 'meta_json', json: true, label: 'generations.meta_json' });
await migrateColumn({ table: 'media_assets', column: 'input_json', json: true, label: 'media_assets.input_json' });
await migrateColumn({ table: 'media_assets', column: 'result_url', json: false, label: 'media_assets.result_url' });

const uniqueBytes = [...stats.files.values()].reduce((sum, bytes) => sum + bytes, 0);
report(`rows scanned:  ${stats.rowsScanned}`);
report(`rows changed:  ${stats.rowsChanged}${APPLY ? ` (written: ${stats.rowsWritten})` : ''}`);
report(`data URIs:     ${stats.occurrences}`);
report(`unique files:  ${stats.files.size} -> ${mb(uniqueBytes)} on disk`);
if (stats.perColumn.size > 0) {
  report('by column:');
  for (const [column, bytes] of [...stats.perColumn.entries()].sort((a, b) => b[1] - a[1])) {
    report(`  ${column}: ${mb(bytes)}`);
  }
}
if (stats.unsupported.size > 0) {
  report('left inline (unsupported MIME):');
  for (const [mime, count] of stats.unsupported) report(`  ${mime}: ${count}`);
}
if (stats.failures.length > 0) {
  report(`failures/skips: ${stats.failures.length}`);
  for (const failure of stats.failures.slice(0, 20)) report(`  ${failure}`);
}
if (stats.rowsSkipped > 0) process.exitCode = 1;

if (APPLY && VACUUM) {
  report('\nvacuuming to reclaim file space...');
  const before = fs.statSync(DB_PATH).size;
  await run('VACUUM');
  const after = fs.statSync(DB_PATH).size;
  report(`database: ${mb(before)} -> ${mb(after)}`);
}

db.close();
report(APPLY ? '\ndone (apply).' : '\ndone (dry run). Re-run with --apply to move the bytes.');
