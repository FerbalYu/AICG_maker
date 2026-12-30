import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  H3_PROMPT_LANGUAGES,
  H3_PROMPT_LANGUAGE_LABELS,
  h3PromptLanguageTarget,
  isH3PromptLanguage,
} from '../shared/h3-prompt-language.js';
import { buildH3LanguageRepairMessages, buildH3StyleMessages, h3ProseLanguageRule } from '../server/h3-style-prompt.js';
import { buildH3ShotPlanMessages } from '../server/h3-shot-plan.js';
import { checkH3ProseLanguage } from '../server/h3-prompt-validator.js';
import type { MiniMaxH3ContextInput } from '../server/minimax-h3-context.js';

/** 实测样本：英文脚本、写手整篇写成中文（第 769 号任务），语言守卫因此多花了一次调用。 */
const ENGLISH_SCRIPT = `Vertical 9:16, 2.2s, handheld documentary, dim light. EMPTY SHOT — absolutely no
people, no human figure, no hands in frame. Cramped ground-floor room in a Guangzhou
urban village: peeling white walls, barred window behind a thin curtain, one warm
streetlight 3000K slicing through a gap onto tiled floor, dusty wall-mounted AC with
grey louvers, floral pillow and grey-blue duvet on the mattress. Slow handheld lateral
move to the left about 20 cm, fine dust floating only inside the light band.`;

const CHINESE_DRAFT = `summary:
[reference generation] 以<Subject 1>的城中村一楼隔间为唯一空间的竖屏写实纪录短片。

detailed_description:
实拍纪录片质感，竖屏 9:16，手持摄影，低照度实用光源，保留皮肤、墙面与空气介质的真实瑕疵，无塑料磨皮、无美颜滤镜、无过度抛光；画面克制、安静，可见轻微颗粒与噪点。全片不生成任何字幕、贴纸或画面文字。

[Shot 1] 9:16 竖屏。<Subject 1>内画面空无一人，绝对没有人物、人体或手入画。薄窗帘后的带栏杆窗户漏进一道 3000K 暖色路灯，斜切到瓷砖地面；壁挂空调百叶蒙尘。镜头以【缓慢手持横移】向左缓慢移动约 20 厘米。

overall_soundscape:
底层出租屋内持续低频的空调压缩机嗡鸣，远处车流声隔窗渗入。衣料轻擦、手机屏幕的极轻触控和呼吸声贴近人物。

non_diegetic_music:
N/A`;

test('poster language option covers auto / en / zh and maps onto the guard target', () => {
  assert.deepEqual([...H3_PROMPT_LANGUAGES], ['auto', 'en', 'zh']);
  assert.equal(H3_PROMPT_LANGUAGE_LABELS.auto, '跟随原文');
  assert.equal(H3_PROMPT_LANGUAGE_LABELS.en, '英文');
  assert.equal(H3_PROMPT_LANGUAGE_LABELS.zh, '中文');
  assert.equal(isH3PromptLanguage('zh'), true);
  assert.equal(isH3PromptLanguage('japanese'), false);
  assert.equal(isH3PromptLanguage(null), false);
  assert.equal(h3PromptLanguageTarget('en'), 'latin');
  assert.equal(h3PromptLanguageTarget('zh'), 'cjk');
  assert.equal(h3PromptLanguageTarget('auto'), null);
  assert.equal(h3PromptLanguageTarget(null), null);
});

test('an explicit language overrides the source-prompt guess instead of fighting the draft', () => {
  // 默认行为（auto）：英文脚本 + 中文稿 = 语言漂移，守卫要求重写。
  assert.match(
    checkH3ProseLanguage({ sourcePrompt: ENGLISH_SCRIPT, prompt: CHINESE_DRAFT }) || '',
    /detailed_description 几乎全是中文/,
  );
  // 选了中文：同一份稿子就是目标语言，不该再触发任何语言修复。
  assert.equal(
    checkH3ProseLanguage({ sourcePrompt: ENGLISH_SCRIPT, prompt: CHINESE_DRAFT, target: 'cjk' }),
    null,
  );
  // 选了英文：反向的不一致同样会被要求重写。
  assert.match(
    checkH3ProseLanguage({ sourcePrompt: CHINESE_DRAFT, prompt: CHINESE_DRAFT, target: 'latin' }) || '',
    /detailed_description 几乎全是中文/,
  );
});

test('the writer and shot planner both receive the selected prose language', () => {
  const context: MiniMaxH3ContextInput = { prompt: ENGLISH_SCRIPT, duration: 10 };

  const english = buildH3StyleMessages({
    prompt: ENGLISH_SCRIPT,
    kind: 'video',
    mode: 'generate',
    context,
    proseLanguage: 'en',
  });
  assert.match(english.system, /in English regardless of which language the source prompt uses/);
  assert.doesNotMatch(english.system, /in the same language as the original user prompt/);
  // 台词与画面文字的保护句必须同时出现在 en / zh 里，并且明确高于散文语言。
  for (const system of [english.system]) {
    assert.match(system, /Dialogue and lyrics inside language-tagged <d> blocks keep their original words, their original language and their original \[Language\] tag/);
    assert.match(system, /Never translate, transliterate, romanize, re-tag or "localize" either of them/);
    assert.match(system, /that preservation always outranks this instruction/);
    // 不许再出现“整篇不许留中文句子”这种会把台词一起拖下水的绝对句。
    assert.doesNotMatch(system, /never leave Chinese sentences in the body/);
    assert.doesNotMatch(system, /never leave English sentences in the body/);
  }
  // 机器可读 token 的契约不随语言选择变化。
  assert.match(english.system, /Use English for section headings, shot markers, timestamps/);
  assert.match(english.system, /A supplied visual-treatment sentence stays in English/);

  const chinese = buildH3StyleMessages({
    prompt: ENGLISH_SCRIPT,
    kind: 'video',
    mode: 'generate',
    context,
    proseLanguage: 'zh',
  });
  assert.match(chinese.system, /in Simplified Chinese regardless of which language the source prompt uses/);
  assert.match(chinese.system, /keep their original words, their original language and their original \[Language\] tag/);
  assert.match(chinese.system, /that preservation always outranks this instruction/);

  const plan = buildH3ShotPlanMessages({
    prompt: ENGLISH_SCRIPT,
    kind: 'video',
    mode: 'generate',
    context,
    proseLanguage: 'en',
  });
  assert.match(plan.system, /这一部分必须用英文书写/);
  assert.match(plan.system, /台词原句不翻译，按原语言与原始文字逐字保留/);
  assert.doesNotMatch(plan.system, /散文语言跟随原脚本语言，不要翻译/);

  const autoPlan = buildH3ShotPlanMessages({ prompt: ENGLISH_SCRIPT, kind: 'video', mode: 'generate', context });
  assert.match(autoPlan.system, /散文语言跟随原脚本语言，不要翻译/);
});

test('prose language rule keeps the auto wording byte-identical', () => {
  assert.equal(
    h3ProseLanguageRule('auto'),
    'Write all descriptive prose — visual, action, camera, lighting and sound, including the overall_soundscape and non_diegetic_music bodies — in the same language as the original user prompt. Do not translate Chinese prose into English or English prose into Chinese: the H3 format is the contract, not the language. When the source prompt mixes languages, follow the language that carries the shot and action description, not the language of stray medium keywords, and never translate that description wholesale.',
  );
  assert.match(h3ProseLanguageRule(null), /same language as the original user prompt/);
});

test('the language repair call still names its target language', () => {
  const messages = buildH3LanguageRepairMessages({
    prompt: CHINESE_DRAFT,
    kind: 'video',
    mode: 'generate',
    context: { prompt: ENGLISH_SCRIPT, duration: 10 },
    target: 'latin',
  });
  assert.match(messages.system, /Rewrite the descriptive prose of the supplied H3 prompt into English\./);
  assert.match(String(messages.user), /Target prose language: English/);
  assert.match(messages.system, /Dialogue preservation outranks the prose language/);
  assert.match(messages.system, /keeps its original words AND its original \[Language\] tag byte-for-byte identical/);
});

/**
 * 第 764 号任务：创作栏选了「英文」，写手交出英文稿，语言守卫却按中文剧本把目标语言
 * 判成中文，于是 `H3 语言修复` 又把整篇译回中文。守卫的 target 必须来自创作栏选择。
 */
test('every language-guard call carries the selected language instead of falling back to the script', () => {
  const source = readFileSync(new URL('../server/index.ts', import.meta.url), 'utf8');
  const calls = source.split('validateH3PromptWithLanguageGuard(guarded.prompt, {').slice(1);
  assert.equal(calls.length, 3, '官方 Context-IR、回退链与 Chat H3 模仿三条路径都要过守卫');
  for (const call of calls) {
    const block = call.slice(0, call.indexOf('});'));
    assert.match(block, /promptLanguage: input\.promptLanguage/);
  }
});

test('an explicit en choice never asks the guard to rewrite an English draft back into Chinese', () => {
  const englishDraft = `summary:
[reference generation] <Subject 1> waits on the rainy platform and then walks away through the station doors.

detailed_description:
Live-action documentary texture, wet tiles, a 3000K streetlight cutting across the floor. [Shot 1] <Subject 1> waits in the rain by the barred window, dust drifting through the light band.

overall_soundscape:
Rain hiss on the platform roof, a low compressors hum, and footsteps fading toward the exit.

non_diegetic_music:
N/A`;
  // 显式英文：英文稿就是目标语言，守卫不该再触发一次「语言修复」。
  assert.equal(
    checkH3ProseLanguage({ sourcePrompt: ENGLISH_SCRIPT, prompt: englishDraft, target: 'latin' }),
    null,
  );
  // 同一份稿子在中文目标下才会被判成漂移。
  assert.match(
    checkH3ProseLanguage({ sourcePrompt: ENGLISH_SCRIPT, prompt: englishDraft, target: 'cjk' }) || '',
    /detailed_description 几乎全是英文/,
  );
});
