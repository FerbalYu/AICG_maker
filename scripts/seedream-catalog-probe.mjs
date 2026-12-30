// Probe newapi gateway: which model ids are provisioned for this key/group, and what each pre-charge costs.
// Signals are free: "no available channel" = not provisioned, "insufficient_user_quota" = provisioned (+ price).
const BASE = process.env.SEEDREAM_BASE_URL || 'https://newapi.apiaw.com';
// 同 seedream-three-view.mjs：脚本不内置凭据。
const KEY = process.env.SEEDREAM_API_KEY || '';

if (!KEY) {
  console.error('请先设置 SEEDREAM_API_KEY，脚本不内置任何凭据。');
  process.exit(2);
}

const ids = [
  'dola-seedream-5-0-pro-260628', 'dola-seedream-5-0-pro-260628-ep',
  'dola-seedream-5-0-pro-260628-1k', 'dola-seedream-5-0-pro-260628-2k', 'dola-seedream-5-0-pro-260628-2k+',
  'dola-seedream-5-0-260128', 'dola-seedream-5-0-260128-ep',
  'dola-seedream-5-0-flash-260915', 'dola-seedream-5-0-flash-260915-ep',
  'seedream-5-0-260128', 'seedream-5-0-pro-260628',
  'dola-seedream-4-5-250911', 'dola-seedream-4-5-250911-ep',
  'dola-seedream-4-0-250828', 'dola-seedream-4-0-250828-ep',
  'doubao-seedream-4-0-250828',
];

for (const model of ids) {
  for (const size of ['2048x2048']) {
    const res = await fetch(`${BASE}/v1/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: 'ping', size, n: 1 }),
    });
    const t = await res.text();
    let note = t.slice(0, 200);
    try {
      const j = JSON.parse(t);
      const m = j?.error?.message || '';
      const price = /需要预扣费额度: ¥([\d.]+)/.exec(m)?.[1];
      const left = /用户剩余额度: ¥([\d.]+)/.exec(m)?.[1];
      note = j?.error?.code === 'model_not_found' ? 'NOT PROVISIONED'
        : j?.error?.code === 'insufficient_user_quota' ? `PROVISIONED price=¥${price} left=¥${left}`
        : `${j?.error?.code || res.status}: ${m.slice(0, 140)}`;
    } catch { /* keep raw */ }
    console.log(String(res.status).padEnd(4), model.padEnd(36), size.padEnd(10), note);
  }
}
