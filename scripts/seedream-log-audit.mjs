/**
 * 三视图 Seedream 计费对账（只读，零费用）。
 *
 * 为什么需要它：Seedream 走同步 `POST /v1/images/generations`，这个模型出图要
 * 100–140 秒，而中继与 Cloudflare 之间经常正好在这个时间窗上断连。本机看到的是
 * `无法连接上游服务（ECONNRESET …）` 或 `上游服务暂时不可用（524）`，中继那边却已经
 * 从上游拿到图并扣了费——同一件事在两边结论相反。中继的「令牌日志」用令牌自己就能查，
 * 所以失败后可以直接核对「到底扣没扣费、扣了多少」，不必靠猜。
 *
 * 中继侧两个实测细节（都试错过才会知道）：
 * 1. `GET /api/log/token` 必须**同时**带 `?key=<令牌>` 和 `Authorization: Bearer <令牌>`；
 *    只给其中一个都会返回 401 `{"message":"Token not provided"}`。
 * 2. 这个接口忽略 p/page/type/id/request_id 等一切过滤参数，永远返回该令牌的整份日志
 *    （本账号当前是最近 30 条）。日志里只有元数据，**没有响应体，也没有图片地址**，
 *    所以它是「扣费取证」工具，不是「找回图片」工具。
 *
 * 用法：
 *   node scripts/seedream-log-audit.mjs                 # 列出最近 15 条
 *   node scripts/seedream-log-audit.mjs <request-id>    # 只查这一条（大小写不敏感）
 *
 * request_id 也可以从响应头 `x-oneapi-request-id` 直接读到；连接被重置时本机拿不到
 * 任何响应头，那时就靠中继后台日志或本工具按时间对被扣费的那一条。
 */
import fs from 'node:fs';

/** New API 的计价单位：默认每 1 个货币单位 = 500000 quota。 */
const QUOTA_PER_UNIT = 500_000;

function readEnv(file = '.env') {
  return Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() && !line.trim().startsWith('#') && line.includes('='))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  );
}

/** 日志里的时间是 Unix 秒（UTC），按本机时区显示，方便和界面上的失败时间对齐。 */
function localTime(seconds) {
  const date = new Date(Number(seconds) * 1000);
  return Number.isNaN(date.getTime()) ? String(seconds) : date.toLocaleString('sv-SE');
}

function unit(quota) {
  const value = Number(quota);
  return Number.isFinite(value) ? (value / QUOTA_PER_UNIT).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') : '?';
}

const env = readEnv();
const baseUrl = (env.TURNAROUND_SEEDREAM_BASE_URL || '').trim().replace(/\/+$/, '');
const apiKey = (env.TURNAROUND_SEEDREAM_API_KEY || '').trim();
if (!baseUrl || !apiKey) {
  console.error('缺少 TURNAROUND_SEEDREAM_BASE_URL / TURNAROUND_SEEDREAM_API_KEY，无法对账。');
  process.exit(2);
}

const wanted = (process.argv[2] || '').trim().toLowerCase();
const response = await fetch(`${baseUrl}/api/log/token?key=${encodeURIComponent(apiKey)}`, {
  headers: { Authorization: `Bearer ${apiKey}` },
});
const payload = await response.json().catch(() => null);
if (!response.ok || !Array.isArray(payload?.data)) {
  console.error(`查询令牌日志失败：HTTP ${response.status} ${JSON.stringify(payload).slice(0, 300)}`);
  process.exit(1);
}

const rows = payload.data;
const matched = wanted ? rows.filter((row) => String(row.request_id || '').toLowerCase() === wanted) : rows.slice(0, 15);

console.log(`令牌日志共 ${rows.length} 条，显示 ${matched.length} 条（时间=本机时区，额度按 ${QUOTA_PER_UNIT}/单位折算）\n`);
for (const row of matched) {
  console.log(`${localTime(row.created_at)}  ${row.request_id}`);
  console.log(`    ${row.model_name}  upstream=${(() => { try { return JSON.parse(row.other || '{}').upstream_model_name || '-'; } catch { return '-'; } })()}`);
  console.log(`    用时 ${row.use_time}s  额度 ${row.quota}（≈${unit(row.quota)}）  输出 tokens ${row.completion_tokens}  渠道 ${row.channel}`);
  console.log(`    ${row.content}`);
}
if (wanted && matched.length === 0) {
  console.log('这份日志里没有该 request id：要么它属于别的令牌，要么已经滚出最近 30 条。');
  process.exitCode = 1;
}
