/**
 * 一次性：把库里带编号的人物名（Sena 2…18）和精确重名改成随机姓名库的名字。
 * 走正式 PATCH 接口（经服务端校验与乐观锁），不直接改 SQLite。
 * 用法：node --experimental-strip-types scripts/rename-numbered-character-names.mts [--apply]
 */
import { randomCharacterName, type CharacterNameStyle } from '../shared/character-profiles.ts';

const base = process.env.GROKMAKER_API ?? 'http://127.0.0.1:3001';
const apply = process.argv.includes('--apply');
const numbered = /^(.*?)\s+(\d+)$/;

const page = (await (await fetch(`${base}/api/character-profiles?archived=true&limit=500`)).json()) as { items: Array<{ id: string; name: string; updatedAt: string; archived: boolean }>; total: number };
if (page.total > page.items.length) throw new Error(`分页没拿全：${page.items.length}/${page.total}`);
const items = page.items;

// 哪些要改：带编号的全部；精确重名保留「最早创建」的那个（updatedAt 最小），其余改。
const targets = new Map<string, string>();
for (const item of items) { const m = numbered.exec(item.name); if (m) targets.set(item.id, m[1]); }
const byBase = new Map<string, typeof items>();
for (const item of items) { const key = item.name.trim().toLowerCase(); (byBase.get(key) ?? byBase.set(key, []).get(key)!).push(item); }
// 精确重名（如两个「岚」）：保留最早创建的那个，其余也要改——即使这个名字同时还有编号兄弟（岚 2…5）。
for (const group of byBase.values()) {
  if (group.length < 2) continue;
  const sorted = [...group].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  for (const item of sorted.slice(1)) targets.set(item.id, item.name);
}

const styleOf = (name: string): CharacterNameStyle => (/[\u4e00-\u9fff]/.test(name) ? 'chinese' : (Math.random() < 0.5 ? 'western' : 'japanese'));
const taken = new Set(items.map(item => item.name.trim().toLowerCase()));
const changes: Array<{ id: string; old: string; base: string; next: string }> = [];
for (const [id, baseName] of targets) {
  const style = styleOf(baseName);
  let next = '';
  for (let attempt = 0; attempt < 200 && !next; attempt++) {
    const candidate = randomCharacterName([...taken], Math.random, style);
    if (candidate && !taken.has(candidate.toLowerCase())) next = candidate;
  }
  if (!next) throw new Error(`没有可用候选：${baseName}`);
  taken.add(next.toLowerCase());
  changes.push({ id, old: items.find(item => item.id === id)!.name, base: baseName, next });
}

const byStyle = changes.reduce<Record<string, number>>((acc, c) => { acc[styleOf(c.base)] = (acc[styleOf(c.base)] ?? 0) + 1; return acc; }, {});
console.log(`待改名 ${changes.length} 个（${Object.entries(byStyle).map(([k, v]) => `${k} ${v}`).join('，')}）`);
for (const c of changes.sort((a, b) => a.base.localeCompare(b.base) || a.old.localeCompare(b.old, undefined, { numeric: true }))) console.log(`  ${c.old.padEnd(14)} -> ${c.next}`);

if (!apply) { console.log('\n（dry-run，加 --apply 执行）'); process.exit(0); }

const log: Array<{ id: string; old: string; next: string; ok: boolean; status?: number; error?: string }> = [];
for (const c of changes) {
  const response = await fetch(`${base}/api/character-profiles/${encodeURIComponent(c.id)}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: c.next }),
  });
  const body = (await response.json()) as { name?: string; error?: { message?: string } };
  const ok = response.ok && body.name === c.next;
  log.push({ id: c.id, old: c.old, next: c.next, ok, status: response.status, error: ok ? undefined : JSON.stringify(body).slice(0, 200) });
  if (!ok) console.error(`FAILED ${c.old} -> ${c.next}: ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
}
const failed = log.filter(entry => !entry.ok);
console.log(`\n完成：成功 ${log.length - failed.length}，失败 ${failed.length}`);
const { writeFile } = await import('node:fs/promises');
await writeFile('output/rename-log.json', JSON.stringify(log, null, 2));
process.exit(failed.length ? 1 : 0);
