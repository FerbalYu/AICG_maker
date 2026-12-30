// Probe: newapi.apiaw.com Seedream 5.0 pro — does it accept a reference image and return a character turnaround (三视图)?
// Usage: node scripts/seedream-three-view.mjs <refImagePath> [outDir]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const BASE = process.env.SEEDREAM_BASE_URL || 'https://newapi.apiaw.com';
// 不在脚本里写死任何 key：探针是给人手动跑的，凭据一律从环境变量或 .env 来。
const KEY = process.env.SEEDREAM_API_KEY || '';
const MODEL = process.env.SEEDREAM_MODEL || 'dola-seedream-5-0-pro-260628';

if (!KEY) {
  console.error('请先设置 SEEDREAM_API_KEY（例如从 .env 里的 TURNAROUND_SEEDREAM_API_KEY 取），脚本不内置任何凭据。');
  process.exit(2);
}

const ref = process.argv[2];
const outDir = process.argv[3] || path.join(process.cwd(), 'media', 'seedream-test');
if (!ref) { console.error('usage: node seedream-three-view.mjs <ref.png> [outDir]'); process.exit(2); }

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function getModels() {
  const res = await fetch(`${BASE}/v1/models`, { headers: { Authorization: `Bearer ${KEY}` } });
  const text = await res.text();
  let ids = [];
  try {
    const json = JSON.parse(text);
    ids = (json.data || json.models || []).map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean);
  } catch { /* non-JSON */ }
  return { status: res.status, ok: res.ok, count: ids.length, hasModel: ids.includes(MODEL), seedream: ids.filter((i) => /seedream|dola/i.test(i)), raw: text.slice(0, 400) };
}

// Prompt: SEEDREAM_PROMPT (inline) > SEEDREAM_PROMPT_FILE > scripts/prompts/character-sheet-80s.txt
const DEFAULT_PROMPT_FILE = path.join(HERE, 'prompts', 'character-sheet-80s.txt');
const PROMPT = (process.env.SEEDREAM_PROMPT
  || (process.env.SEEDREAM_PROMPT_FILE ? fs.readFileSync(process.env.SEEDREAM_PROMPT_FILE, 'utf8') : fs.readFileSync(DEFAULT_PROMPT_FILE, 'utf8'))
).trim();
const WATERMARK = process.env.SEEDREAM_WATERMARK !== 'false';

async function main() {
  fs.mkdirSync(outDir, { recursive: true });

  log('GET /v1/models ...');
  try {
    const m = await getModels();
    log(`models: HTTP ${m.status} ok=${m.ok} count=${m.count} hasTargetModel=${m.hasModel}`);
    if (m.seedream.length) log('seedream-ish ids:', m.seedream.join(', '));
    if (!m.seedream.length) log('raw head:', m.raw);
  } catch (e) {
    log('models probe failed:', e.message);
  }

  const buf = fs.readFileSync(ref);
  const mime = /\.jpe?g$/i.test(ref) ? 'image/jpeg' : /\.webp$/i.test(ref) ? 'image/webp' : 'image/png';
  const dataUri = `data:${mime};base64,${buf.toString('base64')}`;
  log(`ref=${path.basename(ref)} ${(buf.length / 1024).toFixed(0)}KB ${mime} -> dataURI ${(dataUri.length / 1024).toFixed(0)}KB`);

  const body = { model: MODEL, prompt: PROMPT, size: process.env.SEEDREAM_SIZE || '2048x2048', n: 1, image: [dataUri], watermark: WATERMARK };
  // 每次尝试都是一次真金白银的固定预扣费（524 也会计费），所以默认只打一次；
  // 想重试就显式设 SEEDREAM_ATTEMPTS=3，别让脚本替你多花钱。
  const ATTEMPTS = Math.max(1, Number(process.env.SEEDREAM_ATTEMPTS || 1) || 1);
  log(`model=${MODEL} size=${body.size} watermark=${WATERMARK} attempts=${ATTEMPTS} prompt=${PROMPT.length} chars`);
  log('POST /v1/images/generations ...');
  let res, text;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const t0 = Date.now();
    res = await fetch(`${BASE}/v1/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    text = await res.text();
    log(`[attempt ${attempt}] HTTP ${res.status} in ${((Date.now() - t0) / 1000).toFixed(1)}s, ${text.length} bytes`);
    if (res.ok) break;
    // Cloudflare 524 / 5xx：上游往往还在出图，但这次请求已经拿不到结果了，而且已经计费。
    if (res.status >= 500 && attempt < ATTEMPTS) { log('  5xx from gateway (CF timeout?), retrying ...'); continue; }
    break;
  }

  let json = null;
  try { json = JSON.parse(text); } catch { /* keep raw */ }
  if (!res.ok) {
    console.error('ERROR BODY:', text.slice(0, 2000));
    process.exit(1);
  }
  if (!json) { console.error('NON-JSON BODY:', text.slice(0, 2000)); process.exit(1); }

  const item = (json.data || [])[0] || {};
  log('response keys:', Object.keys(json).join(','), '| data[0] keys:', Object.keys(item).join(','));
  if (json.usage) log('usage:', JSON.stringify(json.usage));
  if (json.created) log('created:', json.created);

  let saved = null;
  if (item.b64_json) {
    saved = path.join(outDir, 'three-view.png');
    fs.writeFileSync(saved, Buffer.from(item.b64_json, 'base64'));
  } else if (item.url) {
    log('downloading url:', String(item.url).slice(0, 120));
    const r = await fetch(item.url);
    if (!r.ok) { console.error('download failed HTTP', r.status); process.exit(1); }
    const ab = Buffer.from(await r.arrayBuffer());
    const ext = /\.jpe?g($|\?)/i.test(item.url) ? '.jpg' : '.png';
    saved = path.join(outDir, `three-view${ext}`);
    fs.writeFileSync(saved, ab);
  } else {
    console.error('no b64_json/url in response; full body:', text.slice(0, 2000));
    process.exit(1);
  }
  log('SAVED:', saved, fs.statSync(saved).size, 'bytes');
  fs.writeFileSync(path.join(outDir, 'response-meta.json'), JSON.stringify({
    base: BASE, model: MODEL, size: body.size, watermark: WATERMARK, prompt: PROMPT,
    revised_prompt: item.revised_prompt, usage: json.usage, created: json.created,
    output: path.basename(saved), at: new Date().toISOString(),
  }, null, 2));
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
