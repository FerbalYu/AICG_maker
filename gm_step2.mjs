import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1400 } });
await page.goto('http://localhost:5173/#', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);
await page.locator('button', { hasText: /^视频$/ }).last().click();
await page.waitForTimeout(1200);
await page.locator('button', { hasText: /^多图音频$/ }).click();
await page.waitForTimeout(1500);

// 打开人物原型库（Composer 里那个，不是顶部导航）
await page.locator('button', { hasText: /^人物原型$/ }).last().click();
await page.waitForTimeout(2500);

const dump = await page.evaluate(() => {
  const out = [];
  const dlg = document.querySelector('.cp-header')?.closest('div[class]')?.parentElement || document.body;
  out.push('--- dialog inputs ---');
  dlg.querySelectorAll('input,textarea').forEach((el, i) => {
    out.push(`${el.tagName}[${i}] type=${el.type || '-'} ph="${(el.placeholder || '').slice(0, 30)}" val="${String(el.value || '').slice(0, 30)}"`);
  });
  out.push('--- dialog buttons ---');
  Array.from(dlg.querySelectorAll('button')).forEach((el, i) => {
    const t = (el.textContent || '').trim().replace(/\s+/g, ' ');
    if (t) out.push(`BTN[${i}] "${t.slice(0, 50)}"`);
  });
  out.push('--- list items containing Sable ---');
  Array.from(dlg.querySelectorAll('*')).forEach((el) => {
    const t = (el.textContent || '').trim();
    if (/^Sable/.test(t) && el.children.length === 0) out.push(`LEAF "${t.slice(0, 70)}"`);
  });
  return out;
});
console.log(dump.slice(0, 90).join('\n'));
await page.screenshot({ path: 'gm_step2_picker.png', fullPage: true });
await browser.close();
