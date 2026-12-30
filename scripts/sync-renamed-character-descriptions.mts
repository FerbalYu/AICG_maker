/**
 * 一次性：改名后，把人物描述里嵌着的旧名（「角色名澄」「创作名 Sable」「成年女性 Sena」）
 * 精确替换成新名。只替换该人物自己的旧基名，其余描述一字不动；走正式 PATCH 接口。
 * 前置：已执行 rename-numbered-character-names.mts --apply，output/rename-log.json 记录了 old -> next。
 * 用法：node --experimental-strip-types scripts/sync-renamed-character-descriptions.mts [--apply]
 */
import { readFileSync, writeFileSync } from 'node:fs';

const base = process.env.GROKMAKER_API ?? 'http://127.0.0.1:3001';
const apply = process.argv.includes('--apply');
const log = JSON.parse(readFileSync('output/rename-log.json', 'utf8')) as Array<{ id: string; old: string; next: string }>;
const oldBase = (name: string) => name.replace(/\s+\d+$/, '');
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const page = (await (await fetch(`${base}/api/character-profiles?archived=true&limit=500`)).json()) as { items: Array<{ id: string; name: string; description: string }> };
const byId = new Map(page.items.map(item => [item.id, item]));

const plan: Array<{ id: string; old: string; next: string; before: string; after: string; hits: number }> = [];
for (const entry of log) {
  const profile = byId.get(entry.id);
  if (!profile || profile.name !== entry.next) throw new Error(`库内名字与改名记录不一致：${entry.id} 期望 ${entry.next}，实际 ${profile?.name}`);
  const stem = oldBase(entry.old);
  // 词边界：西文名两侧不能是字母数字；中文名后面不能紧跟汉字（避免「澄清」被当成名字「澄」），
  // 但前面紧邻汉字是常态（「角色名澄」「女性岚」），所以中文名不加前向断言。
  const pattern = /[A-Za-z]/.test(stem)
    ? new RegExp(`(?<![A-Za-z0-9])${escapeRe(stem)}(?![A-Za-z0-9])`, 'g')
    : new RegExp(`${escapeRe(stem)}(?![\\u4e00-\\u9fff])`, 'g');
  const hits = (profile.description.match(pattern) ?? []).length;
  if (!hits) continue;
  // 空格规则：西文新名与汉字之间留一个空格（「成年女性 Sena」→「成年女性 Olivia Brooks」，「成年女性Sena」→「成年女性 Olivia Brooks」）；
  // 中文/日系新名紧贴汉字，不加空格（「成年女性岚，」→「成年女性顾亦心，」）。原有空格一律归一为一个。
  const latin = /^[A-Za-z]/.test(entry.next);
  const han = /[\u4e00-\u9fff]/;
  const matches = [...profile.description.matchAll(pattern)];
  let rebuilt = '';
  let cursor = 0;
  for (const match of matches) {
    const start = match.index!;
    const head = profile.description.slice(cursor, start).replace(/\s+$/, '');
    const rest = profile.description.slice(start + match[0].length);
    const next = rest.replace(/^\s+/, '');
    const lead = latin && han.test(head.slice(-1)) ? ' ' : '';
    const tail = latin && han.test(next.slice(0, 1)) ? ' ' : '';
    rebuilt += head + lead + entry.next + tail;
    cursor = start + match[0].length + (rest.length - next.length);
  }
  rebuilt += profile.description.slice(cursor);
  plan.push({ id: entry.id, old: entry.old, next: entry.next, before: profile.description, after: rebuilt, hits });
}

console.log(`需要同步描述 ${plan.length} 条，共 ${plan.reduce((sum, p) => sum + p.hits, 0)} 处`);
for (const p of plan.slice(0, 8)) {
  const i = p.before.search(new RegExp(escapeRe(oldBase(p.old))));
  console.log(`  ${p.old} -> ${p.next}: 「${p.before.slice(Math.max(0, i - 10), i + 14).replace(/\n/g, ' ')}」 => 「${p.after.slice(Math.max(0, i - 10), i + 22).replace(/\n/g, ' ')}」`);
}
if (!apply) { console.log('\n（dry-run，加 --apply 执行）'); process.exit(0); }

const results: Array<{ id: string; old: string; next: string; hits: number; ok: boolean; status?: number }> = [];
for (const p of plan) {
  const response = await fetch(`${base}/api/character-profiles/${encodeURIComponent(p.id)}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: p.next, description: p.after }),
  });
  const body = (await response.json()) as { name?: string; description?: string; error?: { message?: string } };
  const ok = response.ok && body.name === p.next && body.description === p.after;
  results.push({ id: p.id, old: p.old, next: p.next, hits: p.hits, ok, status: response.status });
  if (!ok) console.error(`FAILED ${p.old}: ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
}
writeFileSync('output/rename-description-sync-log.json', JSON.stringify(results, null, 2));
const failed = results.filter(r => !r.ok);
console.log(`\n完成：成功 ${results.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
