/**
 * Real-app verification: the gallery load failure must surface as a fixed-corner
 * notification (not an inline banner), and its retry action must re-issue the
 * request. Also checks that switching views does not tear the notification down.
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const OUT = 'output/playwright/notification-app-check.json';
const SHOTS = 'output/playwright';
const APP = 'http://localhost:5173/';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});
page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

const results = {};
let failGenerations = true;
let generationsCalls = 0;

// The API lives on a second origin (http://localhost:3001), so the pattern has to
// name the API host explicitly for the interception to apply.
const GENERATIONS = 'http://localhost:3001/api/generations';
await page.route(new RegExp(`^${GENERATIONS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), async (route) => {
  generationsCalls += 1;
  if (failGenerations) {
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ error: { code: 'INTERNAL', message: '数据库连接中断（模拟故障）' } }),
    });
    return;
  }
  await route.continue();
});

await page.goto(APP, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.notification-stack .notice-card', { timeout: 15000 });
await page.waitForTimeout(400);

results.firstFailure = await page.evaluate(() => {
  const card = document.querySelector('.notification-stack .notice-card');
  const rect = card.getBoundingClientRect();
  return {
    stackClass: card.parentElement.className,
    role: card.getAttribute('role'),
    text: card.innerText,
    hasRetry: Boolean(card.querySelector('.notice-btn')),
    stackedAboveGallery: rect.top < 120 && window.innerWidth - rect.right < 40,
    bannerStillInDocument: Boolean(document.querySelector('.banner-error')),
    documentHasNotificationInFlow: document.querySelectorAll('main .notice-card').length,
  };
});
await page.screenshot({ path: `${SHOTS}/notification-app-gallery.png` });

// Retry action must re-issue the request and keep the card mounted.
const callsBeforeRetry = generationsCalls;
await page.locator('.notification-stack .notice-card .notice-btn').first().click();
await page.waitForTimeout(1200);
results.afterRetryClick = {
  callsBeforeRetry,
  callsAfterRetry: generationsCalls,
  cardCount: await page.locator('.notification-stack .notice-card').count(),
};

// Recover, then confirm the notification survives a view switch until it succeeds.
failGenerations = false;
await page.locator('.notification-stack .notice-card .notice-btn').first().click();
await page.waitForTimeout(1500);
results.afterRecovery = {
  cardCount: await page.locator('.notification-stack .notice-card').count(),
  generationsCalls,
};

// Settings failure path: a bogus provider probe must notify without leaving the page.
await page.route('http://localhost:3001/api/settings', async (route) => {
  await route.fulfill({
    status: 500,
    contentType: 'application/json',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ error: { code: 'INTERNAL', message: 'SQLITE_BUSY: database is locked' } }),
  });
});
await page.getByRole('button', { name: '接口' }).click();
await page.waitForSelector('.settings-page', { timeout: 10000 });
await page.waitForTimeout(400);
results.settingsFailure = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('.notification-stack .notice-card')];
  return {
    count: cards.length,
    texts: cards.map((card) => card.innerText.replace(/\n+/g, ' | ')),
    banners: document.querySelectorAll('.banner-error').length,
  };
});
await page.screenshot({ path: `${SHOTS}/notification-app-settings.png` });

results.consoleErrors = consoleErrors;
writeFileSync(OUT, JSON.stringify(results, null, 2));
await browser.close();
