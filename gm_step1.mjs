import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1400 } });
page.on('console', (m) => { if (m.type() === 'error') console.log('[console.error]', m.text().slice(0, 200)); });
await page.goto('http://localhost:5173/#', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);

// 1) 切到视频
await page.locator('button', { hasText: /^视频$/ }).last().click();
await page.waitForTimeout(1500);

// 2) 多图音频模式（人物原型只在此模式下可选）
await page.locator('button', { hasText: /^多图音频$/ }).click();
await page.waitForTimeout(2000);

const state = await page.evaluate(() => {
  const out = [];
  out.push('--- selects ---');
  document.querySelectorAll('select').forEach((el, i) => {
    out.push(`SELECT[${i}] value="${el.value}" opts=[${Array.from(el.options).map((o) => `${o.value}=${(o.textContent || '').trim().slice(0, 26)}`).join(' | ')}]`);
  });
  out.push('--- inputs ---');
  document.querySelectorAll('input,textarea').forEach((el, i) => {
    const tag = el.tagName.toLowerCase();
    out.push(`${tag.toUpperCase()}[${i}] type=${el.type || '-'} checked=${el.checked ?? '-'} ph="${(el.placeholder || '').slice(0, 26)}" val="${String(el.value || '').slice(0, 26)}"`);
  });
  out.push('--- buttons containing 人物 ---');
  Array.from(document.querySelectorAll('button')).forEach((el, i) => {
    const t = (el.textContent || '').trim().replace(/\s+/g, ' ');
    if (/人物|Sable|原型/.test(t)) out.push(`BTN[${i}] "${t.slice(0, 60)}"`);
  });
  out.push('--- all visible buttons tail ---');
  const btns = Array.from(document.querySelectorAll('button')).map((el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 44)).filter(Boolean);
  btns.slice(-28).forEach((t, i) => out.push(`BTN[${i}] "${t}"`));
  return out;
});
console.log(state.join('\n'));
await page.screenshot({ path: 'gm_step1_multi.png', fullPage: true });
await browser.close();
