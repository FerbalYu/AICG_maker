/**
 * 重跑 #762（v3 之后追加一版）：用原始提交入参 + 当前管线（含武打模板门控）。
 *
 *   npx tsx scripts/rerun-762.ts          # 只打印将要提交的入参，不花钱
 *   npx tsx scripts/rerun-762.ts GO       # 真提交（一次视频生成，会计费）
 *
 * 环境变量：
 *   MODEL=minimax_h3_803  工作流（默认 803；u24 堵塞时切这条）
 *   ATTACH=1              把这次尝试追加到 #762 的版本历史（默认开新记录）
 */
import path from 'node:path';
import sqlite3 from 'sqlite3';
import { replayVideoSubmitInput } from '../server/video-task-replay.js';

const DB = process.env.DB_PATH || path.resolve(process.cwd(), 'generations.db');
const TARGET = Number(process.env.TARGET_ID || 762);
const API = process.env.API_BASE || 'http://localhost:3001';
const MODEL = (process.env.MODEL || 'minimax_h3_803').trim();
const ATTACH = process.env.ATTACH === '1';
/** 480p / 768p / 1088p / 1440p（只有 803 支持后两档）。 */
const RESOLUTION = (process.env.RES || '').trim();
/** 803 专用：fast = 高速模式，quality = 高质模式，空 = 不带（上游默认高质）。 */
const SPEED = (process.env.SPEED || '').trim();

const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
const get = (sql: string, params: unknown[] = []) =>
  new Promise<Record<string, unknown>>((resolve, reject) =>
    db.get(sql, params, (error, row) => (error ? reject(error) : resolve(row as Record<string, unknown>))),
  );

async function main() {
  const mode = process.argv[2] || '';
  const row = (await get(
    'SELECT id,type,mode,prompt,phase,aspect_ratio,resolution,duration,pending_prompt,meta_json,archived_at FROM generations WHERE id = ?',
    [TARGET],
  )) as never;

  const replay = replayVideoSubmitInput(row);
  const body = {
    prompt: replay.prompt,
    model: MODEL,
    mode: replay.mode,
    ...(ATTACH ? { generation_id: TARGET } : {}),
    ...(SPEED ? { speed_mode: SPEED } : {}),
    aspect_ratio: replay.aspect_ratio,
    duration: replay.duration,
    resolution: RESOLUTION || replay.resolution,
    seed: replay.seed,
    reference_image_urls: replay.reference_image_urls,
    reference_audio_urls: replay.reference_audio_urls,
    optimize_prompt: replay.optimize_prompt,
    optimize_mode: replay.optimize_mode,
    post_process_cinema_grade: replay.post_process_cinema_grade,
    post_process_output_fps: replay.post_process_output_fps,
    directing_method_shot_reconstruction: replay.directing_method_shot_reconstruction,
    directing_method_narrative_reconstruction: replay.directing_method_narrative_reconstruction,
  };

  const summary = {
    ...body,
    prompt: `${body.prompt.slice(0, 80)}…(${body.prompt.length} 字)`,
    reference_image_urls: body.reference_image_urls.map((url) => url.slice(0, 48) + '…'),
  };
  console.log(JSON.stringify(summary, null, 1));

  if (mode !== 'GO') {
    console.log('\n(dry run：没有提交。加 GO 才会真的生成并计费)');
    db.close();
    return;
  }

  const response = await fetch(`${API}/api/generate/video`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  console.log(`\nHTTP ${response.status}`);
  console.log(text.slice(0, 1200));
  db.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
