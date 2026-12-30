// 一次性验收脚本：用真实 API 建一个不带模型调用、不提交视频的手工计划任务，
// 截图确认「计划推导的人物与场景」面板在真实链路上可见，随后删掉这个任务。
import { chromium } from 'playwright';

const API = 'http://localhost:3001';
const plan = {
  title: '面板验收用任务',
  visualAnchor: '两只猫在纸箱宫殿里',
  cast: [
    { name: '阿肥', role: 'lead', appearance: '长毛白猫，琥珀色眼睛，左耳有一小撮翘毛', voice: '', firstSegment: 1 },
    { name: '小箱子', role: 'supporting', appearance: '瓦楞纸箱，箱口有咬痕', firstSegment: 2 },
  ],
  scenes: [
    { id: 'living-room-box', description: '傍晚客厅，西侧窗户暖橙色斜光，木地板，纸箱与猫爬架在画面右侧', firstSegment: 1 },
    { id: 'hallway', description: '同一条走廊，夜晚冷白顶灯，门框重复形成纵深', firstSegment: 2 },
  ],
  segments: [
    { title: '追球到门口', scene: 'living-room-box', startScene: 'living-room-box', transitionMode: 'continue', prompt: '阿肥从纸箱边追球到门口，回头看镜头。', startState: '蹲在纸箱旁', endState: '站在门口回头' },
    { title: '小箱子大肚子', scene: 'living-room-box', startScene: 'living-room-box', transitionMode: 'continue', prompt: '阿肥跳进敞开的纸箱，纸箱被压出形变。', startState: '站在门口回头', endState: '蹲在纸箱内' },
    { title: '纸箱王室', scene: 'living-room-box', startScene: 'living-room-box', transitionMode: 'continue', prompt: '阿肥在纸箱里坐定，尾巴垂出箱口。', startState: '蹲在纸箱内', endState: '端坐箱中' },
  ],
};
const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() };
const created = await (await fetch(`${API}/api/long-video/jobs`, { method: 'POST', headers, body: JSON.stringify({ prompt: '两只猫与纸箱宫殿', targetSeconds: 30, plan }) })).json();
console.log('created', created.id, created.status, 'cast=', created.cast?.length, 'scenes=', created.scenes?.length);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
await page.goto(`http://localhost:5173/#/long-video/${created.id}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);
await page.screenshot({ path: 'output/playwright/lv-cast-plan-fold.png' });
console.log(JSON.stringify({
  panelVisible: await page.getByText('计划推导的人物与场景').first().isVisible(),
  castCards: await page.locator('.lv-cast li').count(),
  sceneCards: await page.locator('.lv-scenes li').count(),
  primaryButtons: await page.locator('.lv-workspace .lv-primary:visible').count(),
  primaryLabels: await page.locator('.lv-workspace .lv-primary:visible').allInnerTexts(),
  errors,
}, null, 2));
await browser.close();
const deleted = await fetch(`${API}/api/long-video/jobs/${created.id}`, { method: 'DELETE' });
console.log('deleted task:', deleted.status);
if (created.generationId) {
  const removed = await fetch(`${API}/api/generations/${created.generationId}`, { method: 'DELETE' });
  console.log('removed gallery item:', removed.status);
}
