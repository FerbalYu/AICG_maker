import { chromium } from 'playwright';

const r = await fetch('http://localhost:5173/shared/style-presets.ts');
const src = await r.text();
console.log('client bundle has cn_tv_sd_night:', src.includes('cn_tv_sd_night'));
console.log('client bundle has cn_tv_sd_interior:', src.includes('cn_tv_sd_interior'));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
await page.goto('http://localhost:5173/#', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);

const dump = await page.evaluate(() => {
  const out = [];
  const label = (el) => {
    const t = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    return t;
  };
  document.querySelectorAll('select').forEach((el, i) => {
    const opts = Array.from(el.options).map((o) => `${o.value}=${(o.textContent || '').trim().slice(0, 28)}`);
    out.push(`SELECT[${i}] name=${el.name || '-'} id=${el.id || '-'} value="${el.value}" opts=[${opts.join(' | ')}]`);
  });
  document.querySelectorAll('button').forEach((el, i) => {
    const t = label(el);
    if (t) out.push(`BUTTON[${i}] "${t}" disabled=${el.disabled}`);
  });
  document.querySelectorAll('input,textarea').forEach((el, i) => {
    const tag = el.tagName.toLowerCase();
    const ph = el.placeholder || '';
    out.push(`${tag.toUpperCase()}[${i}] type=${el.type || '-'} name=${el.name || '-'} placeholder="${ph.slice(0, 40)}" value="${String(el.value || '').slice(0, 40)}"`);
  });
  return out;
});
console.log('\n=== UI MAP ===');
console.log(dump.join('\n'));
await browser.close();
