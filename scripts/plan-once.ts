/**
 * 只跑分镜师（H3 分镜计划）一次，不出视频。用来验证"换个模型，分镜会不会好一点"——
 * 一次 chat 调用几分钱，比再烧一次视频便宜得多。
 *
 *   npx tsx scripts/plan-once.ts                       # 用 #762 的脚本，绑定里的 chat 模型
 *   npx tsx scripts/plan-once.ts --model grok-4.5      # 换模型
 *   npx tsx scripts/plan-once.ts --duration 10 --file my-script.txt
 *
 * 输出同时写到 output/plan-once-<model>.md。
 */
import fs from 'node:fs';
import path from 'node:path';
import sqlite3 from 'sqlite3';
import { buildH3ShotPlanMessages } from '../server/h3-shot-plan.js';

const DB = process.env.DB_PATH || path.resolve(process.cwd(), 'generations.db');

function arg(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
const all = (sql: string, params: unknown[] = []) =>
  new Promise<Array<Record<string, unknown>>>((resolve, reject) =>
    db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows as Array<Record<string, unknown>>))),
  );

function chatUrl(baseUrl: string) {
  const base = baseUrl.trim().replace(/\/+$/, '');
  return /\/v1$/.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

async function main() {
  const binding = (await all("SELECT provider_id, model_id FROM api_capability_bindings WHERE capability = 'chat'"))[0];
  if (!binding) throw new Error('没有 chat 能力绑定');
  const provider = (
    await all('SELECT base_url, api_key, chat_endpoint FROM api_providers WHERE id = ?', [binding.provider_id])
  )[0];
  if (!provider) throw new Error(`provider ${binding.provider_id} 不存在`);

  const model = arg('model') || String(binding.model_id);
  const duration = Number(arg('duration') || 10);

  const file = arg('file');
  const fromId = arg('id');
  let script: string;
  if (file) {
    script = fs.readFileSync(path.resolve(file), 'utf8').trim();
  } else {
    const row = (
      await all('SELECT meta_json FROM generations WHERE id = ?', [Number(fromId || 762)])
    )[0];
    const meta = JSON.parse(String(row?.meta_json || '{}')) as { original_prompt?: string };
    script = String(meta.original_prompt || '').trim();
  }
  if (!script) throw new Error('脚本为空');

  const messages = buildH3ShotPlanMessages({
    prompt: script,
    kind: 'video',
    mode: 'generate',
    context: { prompt: script, duration },
  });
  const userContent =
    typeof messages.user === 'string'
      ? messages.user
      : (messages.user as Array<{ type: string; text?: string }>)
          .map((part) => (part.type === 'text' ? part.text || '' : ''))
          .join('\n');

  console.log(`model=${model} provider=${provider.base_url} system=${messages.system.length} 字符`);
  const body = {
    model,
    messages: [
      { role: 'system', content: messages.system },
      { role: 'user', content: userContent },
    ],
    max_tokens: 4000,
    temperature: 0.2,
    stream: false,
  };

  const started = Date.now();
  const call = async (maxTokens: number) => {
    const response = await fetch(chatUrl(String(provider.base_url)), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${String(provider.api_key)}`,
      },
      body: JSON.stringify({ ...body, max_tokens: maxTokens }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}\n${text.slice(0, 800)}`);
    const json = JSON.parse(text) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string }; finish_reason?: string }>;
      usage?: unknown;
    };
    return { plan: String(json.choices?.[0]?.message?.content || '').trim(), finish: json.choices?.[0]?.finish_reason };
  };
  // 绑定的 chat 模型是推理模型：reasoning 会先吃掉预算，content 为空时按 finish_reason=length 重发一次更大的预算。
  let result = await call(4000);
  if (!result.plan && result.finish === 'length') result = await call(16000);
  if (!result.plan) throw new Error(`模型只回了推理没有正文（finish=${result.finish}）`);
  const plan = result.plan;

  const out = path.join(process.cwd(), 'output', `plan-once-${model.replace(/[^\w.-]+/g, '_')}.md`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `# 分镜师单跑 · ${model}\n\n## system\n\n${messages.system}\n\n## 脚本\n\n${script}\n\n## 分镜表\n\n${plan}\n`, 'utf8');
  console.log(`\n${Date.now() - started}ms · ${plan.length} 字符 · 写出 ${out}\n`);
  console.log(plan);
  db.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
