// 一次性取证脚本：把长视频工作区在桌面宽度下截成整页图，用于界面现状审计。
// 用法：node scripts/shot-longvideo.mjs [jobId] [outName]
import { chromium } from 'playwright';

const jobId = process.argv[2] || 'de64b489-1bbd-4cb4-b7d5-1f3bfd4e0ba2';
const outName = process.argv[3] || 'lv-current-1440';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
await page.goto(`http://localhost:5173/#/long-video/${jobId}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
await page.screenshot({ path: `output/playwright/${outName}-full.png`, fullPage: true });
await page.screenshot({ path: `output/playwright/${outName}-fold.png` });
console.log(JSON.stringify({
  url: page.url(),
  title: await page.title(),
  scrollHeight: await page.evaluate(() => document.documentElement.scrollHeight),
  segments: await page.locator('.lv-segments button').count(),
  videos: await page.locator('video').count(),
  buttons: await page.getByRole('button').count(),
  inputs: await page.locator('input, textarea, select').count(),
}, null, 2));
await browser.close();
