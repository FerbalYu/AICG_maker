// 把「生成三视图」真正会发给上游的提示词渲染到文件，供探针脚本使用。
// 手抄一份提示词去测试等于测了别的东西，所以这里直接复用 shared 里的模板。
// Usage: node node_modules/tsx/dist/cli.mjs scripts/render-turnaround-prompt.ts "<描述>" [outPath]
import fs from 'node:fs';
import path from 'node:path';
import { characterTurnaroundPrompt } from '../shared/character-profiles.js';

const description = process.argv[2] || '';
const outPath = process.argv[3] || path.join(process.cwd(), 'scripts', 'prompts', 'turnaround-live.txt');
if (!description.trim()) {
  console.error('usage: tsx scripts/render-turnaround-prompt.ts "<人物描述>" [outPath]');
  process.exit(2);
}
const prompt = characterTurnaroundPrompt(description);
fs.writeFileSync(outPath, prompt, 'utf8');
console.log(`written ${prompt.length} chars -> ${outPath}`);
