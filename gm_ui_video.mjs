import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1400 } });
await page.goto('http://localhost:5173/#', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);

const videoBtn = page.locator('button', { hasText: /^视频$/ });
await videoBtn.last().click();
await page.waitForTimeout(2500);

const dump = await page.evaluate(() => {
  const out = [];
  document.querySelectorAll('select').forEach((el, i) => {
    const opts = Array.from(el.options).map((o) => `${o.value}=${(o.textContent || '').trim().slice(0, 34)}`);
    out.push(`SELECT[${i}] value="${el.value}" opts=[${opts.join(' | ')}]`);
  });
  document.querySelectorAll('input,textarea').forEach((el, i) => {
    const tag = el.tagName.toLowerCase();
    out.push(`${tag.toUpperCase()}[${i}] type=${el.type || '-'} ph="${(el.placeholder || '').slice(0, 32)}" val="${String(el.value || '').slice(0, 32)}"`);
  });
  const btns = Array.from(document.querySelectorAll('button')).map((el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 46)).filter(Boolean);
  out.push('\n--- BUTTONS (last 40) ---');
  btns.slice(-40).forEach((t, i) => out.push(`BTN[${i}] "${t}"`));
  return out;
});
console.log(dump.join('\n'));
await page.screenshot({ path: 'gm_video_mode.png', fullPage: true });
await browser.close();
