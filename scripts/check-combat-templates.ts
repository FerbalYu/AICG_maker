/**
 * 武打模板「有还是没有」的体检脚本。零成本、不调用模型、不提交任务。
 *
 *   npx tsx scripts/check-combat-templates.ts               # 只看历史分镜表
 *   npx tsx scripts/check-combat-templates.ts "打斗脚本…"    # 同时打印分镜 system 是否带模板块
 *
 * 三个判据（都写在输出末尾）：
 *   ① 分镜师 system 是否出现模板块（本地构造，0 元，能立刻答"有没有接线"）；
 *   ② 历史 / 新任务的分镜表里每镜有没有场景反馈（地面 / 空气 / 背景）；
 *   ③ 有没有整段照抄模板原词（主角 / 对手 / 石柱 / 衣袍）。
 *
 * 输出同时写到 output/combat-template-check.md，避免控制台编码吃掉中文。
 */
import fs from 'node:fs';
import path from 'node:path';
import sqlite3 from 'sqlite3';
import {
  COMBAT_SHOT_TEMPLATES,
  detectSceneFeedbackLayers,
} from '../server/combat-shot-templates.js';
import { buildH3ShotPlanMessages, shouldOfferCombatTemplates } from '../server/h3-shot-plan.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'output', 'combat-template-check.md');
const DB = process.env.DB_PATH || path.join(ROOT, 'generations.db');

const DEFAULT_FIGHT = '黑发男子握剑冲上去，一剑劈下，对方横刀格挡，两人缠斗到走廊尽头。';
const DEFAULT_QUIET = '女子站在窗边，风吹动窗帘，她慢慢低下头。';

const SCALE_WORDS = ['全景', '中景', '近景', '特写', '中近景', '远景'];
const MOVE_WORDS = ['仰拍', '俯拍', '平视', '过肩', '斜角', '低角度', '跟拍', '推', '拉', '摇', '环绕', '升降', '旋', '横移', '升格', '降格', '定格'];
const TEMPLATE_WORDS = ['主角', '石柱', '衣袍', '法相', '查克拉'];

interface ShotLine {
  time: string;
  camera: string;
  content: string;
}

/** 分镜表是 `MM:SS.mmm 【运镜语言】 内容` 一行一镜。 */
function parsePlanLines(plan: string): ShotLine[] {
  return String(plan || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .map((line) => {
      const match = line.match(/^(\d{1,2}:\d{2}\.\d{3})\s*[【［]([^】］]+)[】］]\s*(.*)$/);
      return match ? { time: match[1], camera: match[2], content: match[3] } : null;
    })
    .filter((shot): shot is ShotLine => Boolean(shot));
}

function scorePlan(plan: string) {
  const shots = parsePlanLines(plan);
  const feedback = shots.filter((shot) => detectSceneFeedbackLayers(shot.content).length > 0).length;
  // 景别可能写在【】里，也可能写在正文里（"中景，男子…"），两处都算。
  const scale = shots.filter(
    (shot) => SCALE_WORDS.some((word) => shot.camera.includes(word) || shot.content.includes(word)),
  ).length;
  const move = shots.filter((shot) => MOVE_WORDS.some((word) => shot.camera.includes(word))).length;
  const layers = new Set(shots.flatMap((shot) => detectSceneFeedbackLayers(shot.content)));
  const copied = TEMPLATE_WORDS.filter((word) => plan.includes(word));
  return {
    shots: shots.length,
    feedback,
    scale,
    move,
    layers: [...layers],
    copied,
    feedbackRate: shots.length ? feedback / shots.length : 0,
  };
}

function openDb(): Promise<sqlite3.Database> {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(DB)) {
      reject(new Error(`数据库不存在：${DB}`));
      return;
    }
    const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY, (error) => (error ? reject(error) : resolve(db)));
  });
}

function allRows(db: sqlite3.Database, sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows as Array<Record<string, unknown>>)));
  });
}

async function historySection(): Promise<string[]> {
  const lines: string[] = ['## 历史任务里的分镜表（baseline）', ''];
  const db = await openDb();
  try {
    const rows = await allRows(
      db,
      `SELECT id, status, created_at, meta_json FROM generations
       WHERE meta_json LIKE '%"shot_plan"%' ORDER BY id DESC LIMIT 40`,
    );
    if (!rows.length) {
      lines.push('库里还没有任何 `meta.shot_plan`。先跑一次开了「模仿 H3」优化的视频任务。');
      return lines;
    }
    lines.push('| # | 状态 | 镜数 | 有景别 | 有运镜 | 有场景反馈 | 反馈覆盖 | 模板原词 | 时间 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    let withPlan = 0;
    let feedbackTotal = 0;
    let shotTotal = 0;
    for (const row of rows) {
      const meta = JSON.parse(String(row.meta_json || '{}')) as { shot_plan?: string };
      const plan = String(meta.shot_plan || '');
      if (!plan) continue;
      withPlan += 1;
      const score = scorePlan(plan);
      feedbackTotal += score.feedback;
      shotTotal += score.shots;
      lines.push(
        `| ${row.id} | ${row.status} | ${score.shots} | ${score.scale} | ${score.move} | ${score.feedback} | ${(score.feedbackRate * 100).toFixed(0)}% | ${
          score.copied.join('/') || '-' } | ${row.created_at} |`,
      );
    }
    lines.push('');
    lines.push(
      `合计 ${withPlan} 条有效分镜表、${shotTotal} 镜，其中 ${feedbackTotal} 镜写了场景反馈（**${
        shotTotal ? ((feedbackTotal / shotTotal) * 100).toFixed(0) : 0 }%**）。`,
    );
  } finally {
    db.close();
  }
  return lines;
}

function promptSection(script: string): string[] {
  const context = { prompt: script, duration: 8 };
  const system = buildH3ShotPlanMessages({ prompt: script, kind: 'video', mode: 'generate', context }).system;
  const hasBlock = system.includes('武打候选样本');
  const quietSystem = buildH3ShotPlanMessages({
    prompt: DEFAULT_QUIET, kind: 'video', mode: 'generate', context: { prompt: DEFAULT_QUIET, duration: 8 },
  }).system;
  return [
    '## 分镜 system 里到底有没有模板块（0 元，本地构造）',
    '',
    `- 脚本：\`${script}\``,
    `- 打斗信号门控：\`shouldOfferCombatTemplates\` = **${shouldOfferCombatTemplates(script, context)}**`,
    `- system 里出现「武打候选样本」：**${hasBlock ? '有' : '没有'}**（system 全长 ${system.length} 字符）`,
    `- 安静脚本对照：**${quietSystem.includes('武打候选样本') ? '有（异常）' : '没有（正确）'}**`,
    '',
  ];
}

function verdictSection(): string[] {
  return [
    '## 判据',
    '',
    '| 判据 | 通过线 | 怎么看 |',
    '| --- | --- | --- |',
    '| 接线 | system 出现「武打候选样本」且安静脚本没有 | 本脚本第一部分，0 元 |',
    '| 反馈覆盖 | 打斗脚本的分镜表 ≥80% 的镜至少写一层反馈 | 第二部分「反馈覆盖」列 |',
    '| 运镜具体度 | 每镜【】里有景别或机位词（不是"镜头运动"） | 「有景别」「有运镜」两列应等于镜数 |',
    '| 不照抄 | 模板原词列为空；镜数与用户脚本的事件数同量级 | 「模板原词」列与镜数 |',
    '',
    `模板库现有 ${COMBAT_SHOT_TEMPLATES.length} 条；模板块只进分镜师，不进写手，也不改 H3 schema。`,
    '',
  ];
}

async function main() {
  const script = process.argv[2]?.trim() || DEFAULT_FIGHT;
  const lines = [
    '# 武打模板体检',
    '',
    `生成时间：${new Date().toISOString()}`,
    `数据库：${DB}`,
    '',
    ...promptSection(script),
    ...(await historySection()),
    ...verdictSection(),
  ];
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, lines.join('\n'), 'utf8');
  process.stdout.write(`写出 ${OUT}\n`);
  for (const line of lines) process.stdout.write(`${line}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
