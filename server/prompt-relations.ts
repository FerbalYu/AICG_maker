const CHINESE_PICTURE_NUMBERS: Record<string, number> = {
  '一': 1,
  '二': 2,
  '三': 3,
  '四': 4,
  '五': 5,
  '六': 6,
  '七': 7,
  '八': 8,
  '九': 9,
};

/** Normalize user-facing picture aliases without changing the rest of the prompt. */
export function normalizePictureAliases(prompt: string): string {
  return String(prompt || '')
    .replace(/\bpic(?:ture)?\s*([1-9])(?!\d)/gi, (_match, value: string) => `<Picture ${value}>`)
    .replace(/图\s*([1-9])(?!\d)/g, (_match, value: string) => `<Picture ${value}>`)
    .replace(/图\s*([一二三四五六七八九])/g, (_match, value: string) => {
      return `<Picture ${CHINESE_PICTURE_NUMBERS[value]}>`;
    });
}
