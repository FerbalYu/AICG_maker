/**
 * 归档 → 继续生成 链路的真实浏览器验收：
 *
 *   1. 打开归档视图，进入一条已归档记录；
 *   2. 详情页必须显示「已归档」状态条和「恢复记录」按钮，且合成器不能提交；
 *   3. 点「恢复记录」后，详情页留在原地（以前会被弹回画廊），状态条消失，合成器恢复可用；
 *   4. 服务端确实把 archived_at 清空了。
 *
 * 用法：node scripts/verify-archive-restore-flow.mjs [generationId]
 * 前置：后端 :3001 与前端 :5173 都在跑；不传 id 时取归档列表第一条。
 */
import { chromium } from 'playwright';
import fs from 'node:fs/promises';

const API = process.env.VERIFY_API_URL || 'http://127.0.0.1:3001';
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5173';
const OUT = 'output/playwright';

const archived = async () => (await (await fetch(`${API}/api/generations?page=1&page_size=50&archived=true`)).json()).items;

async function setArchived(id, archivedFlag) {
  await fetch(`${API}/api/generations/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ archived: archivedFlag }),
  });
}

const steps = [];
const check = (label, ok, detail = '') => {
  steps.push({ label, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

await fs.mkdir(OUT, { recursive: true });

if (!process.argv[2]) {
  console.error('用法：node scripts/verify-archive-restore-flow.mjs <generationId>（会给该记录做归档→恢复，原状态会在结束时还原）');
  process.exit(1);
}
const target = Number(process.argv[2]);
const before = await (await fetch(`${API}/api/generations/${target}`)).json();
const originallyArchived = Boolean(before.archived_at);
await setArchived(target, true);
console.log(`目标记录 #${target}（已归档；原状态 archived=${originallyArchived}，结束时会还原）`);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});
page.on('pageerror', (error) => consoleErrors.push(String(error)));

try {
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.gallery-card', { timeout: 20000 });
  check('应用加载出画廊', true);

  // 归档视图按 updated_at 倒序取第一页，刚归档的记录必然在首位。
  const archivedResponse = page.waitForResponse(
    (response) => response.url().includes('/api/generations?') && response.url().includes('archived=true'),
    { timeout: 20000 },
  );
  await page.getByText('查看归档', { exact: true }).click();
  const listed = await (await archivedResponse).json();
  check(
    '归档接口把这条记录放在第一页',
    listed.items.some((item) => item.id === target),
    `total=${listed.pagination.total} 首条=#${listed.items[0]?.id}`,
  );
  const card = page.locator(`.gallery-card[data-generation-id="${target}"]`);
  await card.waitFor({ timeout: 20000 });
  check('归档视图里能找到这条记录', true, `#${target}`);
  await card.click();

  const banner = page.locator('.detail-archived-bar');
  await banner.waitFor({ timeout: 20000 });
  check('详情页显示「已归档」状态条', true, (await banner.innerText()).replace(/\s+/g, ' ').trim());
  check('状态条里有恢复按钮', await banner.getByRole('button', { name: '立即恢复' }).isVisible());
  check('详情页地址仍是这条记录', (await page.locator('.detail-view').count()) === 1);

  // 归档不是编辑锁：归档状态下合成器必须照常可用，提交时由服务端自动恢复记录。
  const primary = page.locator('.detail-inspector button.composer-action-btn-primary').first();
  await page.locator('.detail-inspector textarea').first().fill('验证归档状态下也能直接继续生成');
  const submittableWhileArchived = !(await primary.isDisabled());
  check(
    '归档状态下合成器仍然可以提交',
    submittableWhileArchived,
    submittableWhileArchived ? '主按钮可用' : `title=${await primary.getAttribute('title')}`,
  );

  await page.screenshot({ path: `${OUT}/archived-detail.png`, fullPage: false });

  // 恢复：详情页必须留在原地
  await banner.getByRole('button', { name: '立即恢复' }).click();
  await page.locator('.detail-archived-bar').waitFor({ state: 'detached', timeout: 20000 });
  check('恢复后状态条消失', true);
  check('恢复后仍在详情页（没有被弹回画廊）', (await page.locator('.detail-view').count()) === 1);
  const row = await (await fetch(`${API}/api/generations/${target}`)).json();
  check('服务端 archived_at 已清空', !row.archived_at, `archived_at=${JSON.stringify(row.archived_at)}`);
  check('恢复后合成器仍然可用', !(await primary.isDisabled()));
  await page.screenshot({ path: `${OUT}/restored-detail.png`, fullPage: false });

  check('浏览器控制台没有报错', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  // 还原这条记录原来的归档状态，脚本可以重复跑而不改动用户的历史。
  await setArchived(target, originallyArchived);
  console.log(`已还原 #${target} 的归档状态：archived=${originallyArchived}`);
}

const failed = steps.filter((step) => !step.ok);
console.log(`\n${steps.length - failed.length}/${steps.length} 通过`);
console.log(`截图：${OUT}/archived-detail.png, ${OUT}/restored-detail.png`);
process.exit(failed.length ? 1 : 0);
