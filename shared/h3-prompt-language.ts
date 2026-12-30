/**
 * 最终 H3 提示词的散文语言。机器可读标签始终英文（章节名、`[Shot N]`、时间码、
 * `<Picture N>`/`<Subject N>`、retention marker、N/A 都是契约），这里只管散文：
 * 正文、`overall_soundscape`、`non_diegetic_music`。
 *
 * `auto` 是原来的行为：跟随源提示语言（源提示语言判不出明确偏向时就关掉守卫）。
 * `en` / `zh` 是显式覆盖，写手、分镜计划和语言守卫三处同时按它来，因此不会再出现
 * “模仿稿写完才发现语言不对、再花一次调用改回来”的情况。
 */
export type H3PromptLanguage = 'auto' | 'en' | 'zh';

export const H3_PROMPT_LANGUAGES: readonly H3PromptLanguage[] = ['auto', 'en', 'zh'];

export const H3_PROMPT_LANGUAGE_LABELS: Record<H3PromptLanguage, string> = {
  auto: '跟随原文',
  en: '英文',
  zh: '中文',
};

export function isH3PromptLanguage(value: unknown): value is H3PromptLanguage {
  return typeof value === 'string' && (H3_PROMPT_LANGUAGES as readonly string[]).includes(value);
}

/**
 * 显式选择时的目标散文语言；`auto` 返回 null，表示仍按源提示判定。
 * 注意返回值与 `h3-prompt-validator.ts` 的 `H3ProseLanguage` 对齐（cjk / latin）。
 */
export function h3PromptLanguageTarget(choice: H3PromptLanguage | null | undefined): 'cjk' | 'latin' | null {
  if (choice === 'zh') return 'cjk';
  if (choice === 'en') return 'latin';
  return null;
}
