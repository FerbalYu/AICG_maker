/**
 * Backend-down path: one notification on the healthy -> down transition, withdrawn
 * once a later probe succeeds (errors are sticky, so an unwithdrawn card would sit
 * there forever). The probe is failed until the test flips the flag, then left to
 * the app's own 30s timer.
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const OUT = 'output/playwright/notification-backend-check.json';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

await page.addInitScript(() => {
  const original = window.fetch;
  window.__failHealth = true;
  window.__healthCalls = 0;
  window.fetch = function patched(input, init) {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/health')) {
      window.__healthCalls += 1;
      if (window.__failHealth) return Promise.reject(new TypeError('Failed to fetch'));
    }
    return original(input, init);
  };
});

await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.notice-card', { timeout: 20000 });
const during = await page.evaluate(() => ({
  calls: window.__healthCalls,
  texts: [...document.querySelectorAll('.notice-card')].map((card) => card.innerText.replace(/\n+/g, ' | ')),
  health: document.querySelector('.health-indicator')?.textContent?.trim() || '',
}));

// Recover the probe and wait for the app's own 30s interval to notice.
await page.evaluate(() => {
  window.__failHealth = false;
});
await page.waitForFunction(() => document.querySelectorAll('.notice-card').length === 0, null, {
  timeout: 45000,
});
const after = await page.evaluate(() => ({
  calls: window.__healthCalls,
  cards: document.querySelectorAll('.notice-card').length,
  health: document.querySelector('.health-indicator')?.textContent?.trim() || '',
}));

writeFileSync(OUT, JSON.stringify({ during, after, errors }, null, 2));
await browser.close();
