/**
 * 零成本校验：在花钱调用视频上游之前，先确认一份 H3 提示词能过 validateH3Prompt。
 *
 * 提交真人视频前跑这一步的理由：H3 的 section 顺序、镜头时间戳、retention marker、
 * 声音节句数上限都是硬约束，错一条就是一次白花的视频生成。这里不联网、不读写媒体文件。
 *
 * Usage: npx tsx scripts/validate-h3-prompt.ts <prompt-file> [duration=12] [reference-image-count=1]
 */
import { readFileSync } from 'node:fs';
import { adaptVideoStart } from '../server/adapters.js';
import { collectH3PromptWarnings, validateH3Prompt } from '../server/h3-prompt-validator.js';

const [file, durationArg, imageCountArg] = process.argv.slice(2);
if (!file) {
  console.error('用法：npx tsx scripts/validate-h3-prompt.ts <prompt-file> [duration=12] [reference-image-count=1]');
  process.exit(2);
}

const prompt = readFileSync(file, 'utf8').trim();
const duration = Number(durationArg || 12);
const imageCount = Math.max(1, Number(imageCountArg || 1));
// 只要有参考图就是 full-reference 场景，文件名不参与判断，所以这里给占位地址即可。
const context = {
  prompt,
  duration,
  ratio: '9:16',
  referenceImageUrls: Array.from({ length: imageCount }, (_, index) => `ref-${index + 1}.png`),
};

try {
  const normalized = validateH3Prompt(prompt, context);
  const warnings = collectH3PromptWarnings(normalized, context);
  console.log(`通过  ${file}  (duration=${duration}s, ${imageCount} 张参考图)`);
  console.log(normalized === prompt ? '校验未改写正文' : `校验改写了正文：\n${normalized}`);
  for (const warning of warnings) console.log(`警告：${warning}`);

  // 顺带证明「提交形状」也不会被适配器打回：这两个 400（比例不支持、时长越界）
  // 本来只有在真花了钱的那一次提交里才会暴露。
  const outbound = adaptVideoStart('autodl', {
    prompt: normalized,
    model: 'minimax_h3_image_audio_to_video_v2_15s',
    mode: 'generate',
    aspect_ratio: '9:16',
    resolution: '768p',
    duration,
    referenceImageUrls: context.referenceImageUrls,
  });
  const body = outbound.body as Record<string, unknown>;
  console.log(
    `出站 ${outbound.workflowId}：resolution=${String(body.resolution)} duration=${String(body.duration)} ` +
      `ref_image_0=${String(body.ref_image_0)} ref_image_1=${String(body.ref_image_1)}`,
  );
} catch (error) {
  console.error(`未通过  ${file}`);
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
