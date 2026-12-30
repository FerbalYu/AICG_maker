/**
 * 真实页面验收：「优化提示词」默认值按输出类型分。
 *
 *   首页 / 详情页：图片默认**不**勾选优化；切到视频默认勾选；再切回图片仍然不勾选。
 *
 * 用法：node scripts/verify-optimize-defaults.mjs [generationId]
 * 前置：后端 :3001 与前端 :5173 都在跑。只要读页面状态，不提交任何生成。
 */
import { chromium } from 'playwright';

const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5173';

const steps = [];
const check = (label, ok, detail = '') => {
  steps.push({ label, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});
page.on('pageerror', (error) => consoleErrors.push(String(error)));

const optimizeBox = (scope) =>
  page.locator(`${scope} label.tool-checkbox:has(span:text-is("优化")) input[type="checkbox"]`).first();

/** 详情页的输出类型是 role=radio 的分段控件；首页是同款按钮但没有 radio 语义。 */
const checkedType = async (scope) =>
  (await page.locator(`${scope} .composer-intent-switch button[aria-checked="true"]`).first().innerText()).trim();
const activeType = async (scope) =>
  (await page.locator(`${scope} .tool-group-type button.active`).first().innerText()).trim();

try {
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.gallery-card', { timeout: 20000 });

  // 首页合成器：默认图片，优化默认不勾选
  const home = '.composer-home';
  await page.locator(home).waitFor({ timeout: 20000 });
  check('首页默认输出类型是图片', (await activeType(home)) === '图片', await activeType(home));
  const homeImage = await optimizeBox(home).isChecked();
  check('首页图片默认不勾选优化', homeImage === false, `checked=${homeImage}`);

  await page.locator(`${home} .tool-group-type button:has-text("视频")`).click();
  const homeVideo = await optimizeBox(home).isChecked();
  check('首页切到视频默认勾选优化', homeVideo === true, `checked=${homeVideo}`);

  await page.locator(`${home} .tool-group-type button:has-text("图片")`).click();
  const homeBackToImage = await optimizeBox(home).isChecked();
  check('首页切回图片默认不勾选优化', homeBackToImage === false, `checked=${homeBackToImage}`);

  // 详情页：默认类型跟随当前素材，图片素材下同样默认不勾选
  const target = Number(process.argv[2]);
  if (target) {
    await page.locator(`.gallery-card[data-generation-id="${target}"]`).first().click();
    const detail = '.detail-inspector';
    await page.locator(detail).waitFor({ timeout: 20000 });
    const kind = (await checkedType(detail)) === '视频' ? 'video' : 'image';
    const detailChecked = await optimizeBox(detail).isChecked();
    check(
      `详情页（#${target}，默认${kind === 'video' ? '视频' : '图片'}）优化默认值符合类型`,
      detailChecked === (kind === 'video'),
      `checked=${detailChecked}`,
    );
    await page.locator(`${detail} .composer-intent-switch button:has-text("视频")`).click();
    const detailVideo = await optimizeBox(detail).isChecked();
    check('详情页切到视频默认勾选优化', detailVideo === true, `checked=${detailVideo}`);
    await page.locator(`${detail} .composer-intent-switch button:has-text("图片")`).click();
    const detailImage = await optimizeBox(detail).isChecked();
    check('详情页切到图片默认不勾选优化', detailImage === false, `checked=${detailImage}`);
    await page.screenshot({ path: 'output/playwright/optimize-default-detail.png' });
  } else {
    console.log('（没传 generationId，跳过详情页检查）');
  }

  await page.screenshot({ path: 'output/playwright/optimize-default-home.png' });
  check('浏览器控制台没有报错', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

const failed = steps.filter((step) => !step.ok);
console.log(`\n${steps.length - failed.length}/${steps.length} 通过`);
process.exit(failed.length ? 1 : 0);
