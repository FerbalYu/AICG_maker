import { chromium } from 'playwright';

const SUBMIT = process.argv.includes('--submit');
const PROMPT = [
  '深夜的现代城市街道积雪未融，冷蓝灰的夜色里只有零星路灯和店面的暖橙灯光。',
  'Sable 14 独自走在人行道上，呼出的白气在冷空气里散开。',
  '她放慢脚步，抬起头看向飘雪的夜空，肩膀被风吹得微微缩起。',
].join('');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1400 } });
page.on('console', (m) => { if (m.type() === 'error') console.log('[console.error]', m.text().slice(0, 160)); });
await page.goto('http://localhost:5173/#', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);

// 1) 视频 + 多图音频模式
await page.locator('button', { hasText: /^视频$/ }).last().click();
await page.waitForTimeout(1200);
await page.locator('button', { hasText: /^多图音频$/ }).click();
await page.waitForTimeout(1200);

// 2) 人物原型库 → 选 Sable 14
await page.locator('button', { hasText: /^人物原型$/ }).last().click();
await page.waitForTimeout(2000);
await page.locator('input[type="search"]').fill('Sable 14');
await page.waitForTimeout(1500);

const card = page.locator('button[aria-label="查看Sable 14"]');
console.log('Sable 14 card found:', await card.count());
if (await card.count() === 0) {
  const names = await page.evaluate(() => Array.from(document.querySelectorAll('button[aria-label^="查看"]')).map((b) => b.getAttribute('aria-label')).slice(0, 30));
  console.log('available:', names.join(', '));
  await browser.close();
  process.exit(1);
}
const box = await card.boundingBox();
const item = card.locator('xpath=ancestor::*[contains(@class,"cp-item") or contains(@class,"cp-card")][1]');
const scope = (await item.count()) ? item : card.locator('xpath=..');
await scope.locator('input[type="checkbox"]').first().check({ force: true });
await page.waitForTimeout(800);
console.log('selected chips:', await page.locator('.cp-selection-names button').allTextContents());

// 3) 确认应用人物
const apply = page.locator('button', { hasText: /使用所选人物/ });
await apply.click();
await page.waitForTimeout(1500);

// 4) 镜头质感 = 标清电视剧·夜景
const styleSel = page.locator('select').filter({ has: page.locator('option[value="cn_tv_sd_night"]') });
await styleSel.selectOption('cn_tv_sd_night');
await page.waitForTimeout(500);

// 5) 优化方式：选人物后被锁定为「模仿 H3」(h3_style)，这正是 style_preset 的前置条件
const locked = page.locator('text=人物原型固定使用「模仿 H3」结构优化');
console.log('optimize mode locked to H3:', await locked.count() > 0);
const optimizeChecked = await page.locator('.tool-group-optimize input[type="checkbox"]').isChecked();
console.log('optimize checkbox checked:', optimizeChecked);

// 6) 分辨率 768p
await page.locator('button', { hasText: /^768p$/ }).click();
await page.waitForTimeout(400);

// 7) 时长 5 秒
const dur = page.locator('input[type="text"]').last();
await dur.fill('5');
await dur.blur();
await page.waitForTimeout(400);

// 8) 画幅 4:3
await page.locator('button', { hasText: /^\d+:\d+ ▾$/ }).first().click();
await page.waitForTimeout(700);
const r43 = page.locator('button', { hasText: /^4:3$/ });
console.log('4:3 option count:', await r43.count());
if (await r43.count()) { await r43.first().click(); await page.waitForTimeout(600); }

// 9) 提示词
await page.locator('textarea').fill(PROMPT);
await page.waitForTimeout(500);

const state = await page.evaluate(() => {
  const out = [];
  document.querySelectorAll('select').forEach((el, i) => {
    if (el.options.length > 40) return;
    out.push(`SELECT[${i}] value="${el.value}"`);
  });
  const btns = Array.from(document.querySelectorAll('button')).map((el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30)).filter(Boolean);
  out.push('TAIL BUTTONS: ' + btns.slice(-16).join(' | '));
  document.querySelectorAll('input[type=text]').forEach((el, i) => out.push(`TEXT[${i}] val="${el.value}"`));
  const ta = document.querySelector('textarea');
  out.push(`TEXTAREA len=${ta ? ta.value.length : 0}`);
  out.push('reference badge: ' + (document.body.innerText.match(/参考图 \d+\/\d+/) || ['-'])[0]);
  out.push('character badge: ' + (document.body.innerText.match(/多图音频[^\n]{0,60}/) || ['-'])[0]);
  return out;
});
console.log('\n=== STATE ===\n' + state.join('\n'));
await page.screenshot({ path: 'gm_step3_configured.png', fullPage: true });

if (SUBMIT) {
  await page.locator('button.composer-action-btn-primary').first().click();
  console.log('\n>>> submitted');
  await page.waitForTimeout(6000);
  await page.screenshot({ path: 'gm_step3_submitted.png', fullPage: false });
}
await browser.close();
