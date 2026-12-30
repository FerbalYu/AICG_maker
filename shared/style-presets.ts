/**
 * 镜头质感预设：把"介质"从写手的自由裁量变成一个确定的输入。
 *
 * 依据（2026-09-18 实测，generations.db）：gen 348 的 7 条同源素材，源提示全都写了
 * late-1980s + 35mm + film + grain，出站风格句只有 3 条把它放进了媒介槽，3 条一个
 * 介质词都没留。写手按压字与注意力随机取舍风格句，所以风格句由这里给出，并在优化
 * 结束后用 ensureStyleLead 确定性注入正文首句，不再交给写手现编。
 *
 * sentence 的值是逐字固定的：两条独立成功样本（手写 H3 稿）用的是同一句原文，
 * 改动它等于换一个未经实测的风格句，需要重新做 A/B。
 */

export interface StylePreset {
  id: string;
  label: string;
  /** 正文首句原文。 */
  sentence: string;
  /**
   * 用户自带风格时被替换掉的年代/片种短语。
   *
   * 用户开头明确给出的影像风格是事实：预设只补质感，不能把年代和片种覆盖掉。
   */
  eraGenrePhrase?: string;
  /**
   * 用户自带风格时一并去掉的子句——属于该质感特有、不能与别的风格混用的部分。
   */
  eraOnlyPhrases?: string[];
}

export const STYLE_PRESETS: readonly StylePreset[] = [
  {
    id: 'hk_film_1980s',
    label: '80年代香港电影',
    sentence:
      'Live-action 1980s Hong Kong period drama with warm nostalgic color grading, heavy film grain, '
      + 'soft natural lighting and slight handheld instability throughout, maintaining strict chronological '
      + 'continuity without any stylistic artifacts or over-smoothing; no plastic skin, no beauty-filter look, '
      + 'no over-smoothing, no wax-figure symmetry, natural imperfections preserved.',
    eraGenrePhrase: 'Live-action 1980s Hong Kong period drama',
    eraOnlyPhrases: [' and slight handheld instability throughout'],
  },
  {
    id: 'cn_tv_sd_auto',
    label: '90年代国产电视剧·场景自适应',
    sentence:
      '1990s Chinese television drama broadcast capture with soft standard-definition video texture, '
      + 'muted colors, gentle electronic softness, subtle compression noise and natural skin and fabric texture; '
      + 'adapt the lighting and palette to the scene described and any background reference image, preserving '
      + 'its actual location, time of day and weather without inventing scenery or weather; no beauty-filter '
      + 'look, no plastic skin, no excessive sharpening.',
    eraGenrePhrase: '1990s Chinese television drama broadcast capture',
  },
  // 以下三条来自标清电视剧截帧的逐项反推（内景 / 外景 / 夜景），
  // 与 hk_film_1980s 不同：它们没有 A/B 样本，句子按解剖表逐条写成，未做过实测对照。
  {
    id: 'cn_tv_sd_interior',
    label: '90年代国产电视剧·内景',
    sentence:
      '1990s Chinese television drama screen capture, indoor scene, soft flat overhead lighting with almost no '
      + 'hard shadows, warm yellow skin tone, desaturated pink-brown and grey palette, crushed shadow detail, '
      + 'mild color banding, compression noise along the edges, slightly blurry analog softness, fine film grain, '
      + 'natural skin texture and real fabric weave, no plastic skin, no beauty-filter look, no over-smoothing, '
      + 'no wax-figure symmetry.',
    eraGenrePhrase: '1990s Chinese television drama screen capture, indoor scene',
  },
  {
    id: 'cn_tv_sd_exterior',
    label: '90年代国产电视剧·外景',
    sentence:
      '1990s Chinese television drama screen capture, outdoor scene, soft backlit natural daylight, warm '
      + 'yellow-gold light filtering through leaves, background dissolved into soft green-brown bokeh, slightly '
      + 'hazy filmic look, muted desaturated green and warm ochre palette, faint dust motes in the light, rim '
      + 'light along hair and shoulders, mild color banding, compression noise, slightly blurry analog softness, '
      + 'fine film grain, natural skin texture, no plastic skin, no beauty-filter look, no over-smoothing.',
    eraGenrePhrase: '1990s Chinese television drama screen capture, outdoor scene',
  },
  {
    id: 'cn_tv_sd_night',
    label: '90年代国产电视剧·夜景',
    sentence:
      '1990s Chinese television drama screen capture, night scene, cool blue-grey low-key lighting, warm amber '
      + 'pools from paper lanterns and window light, falling snow caught in the light, heavy analog video noise, '
      + 'mild color banding, soft blurry broadcast edge, crushed shadow detail, desaturated night palette, fine '
      + 'film grain, natural skin texture, no plastic skin, no beauty-filter look, no over-smoothing.',
    eraGenrePhrase: '1990s Chinese television drama screen capture, night scene',
  },
];

export const VISIBLE_STYLE_PRESETS = STYLE_PRESETS.filter((preset) =>
  !['cn_tv_sd_interior', 'cn_tv_sd_exterior', 'cn_tv_sd_night'].includes(preset.id)
);

export const STYLE_PRESET_IDS: readonly string[] = STYLE_PRESETS.map((preset) => preset.id);

export function isStylePresetId(value: unknown): boolean {
  return typeof value === 'string' && STYLE_PRESET_IDS.includes(value);
}

export function resolveStylePresetSentence(presetId: unknown, sourcePrompt = ''): string {
  if (!isStylePresetId(presetId)) return '';
  const preset = STYLE_PRESETS.find((item) => item.id === presetId);
  if (!preset) return '';
  const sentence = preset.sentence;
  // 用户开头明确给出的影像风格是事实；预设只补质感，不能把年代和片种覆盖掉。
  const sourceStyle = sourcePrompt.trim().match(/^([^，,。.!?！？\n]{1,120}(?:风格|画风|质感|\bstyle|\baesthetic))(?=[，,。.!?！？\n]|$)/i)?.[1];
  if (!sourceStyle) return sentence;
  let resolved = sentence;
  // 年代/片种短语由每条预设自己声明：换掉它，用户写的风格才是唯一事实来源。
  if (preset.eraGenrePhrase) resolved = resolved.replace(preset.eraGenrePhrase, `Visual treatment: ${sourceStyle}`);
  for (const phrase of preset.eraOnlyPhrases || []) resolved = resolved.replace(phrase, '');
  return resolved;
}

/** 正文节：全参考场景是 detailed_description，其余场景是 integrated_multimodal_description。 */
export const H3_BODY_SECTIONS = ['detailed_description', 'integrated_multimodal_description'] as const;

function findBodySection(prompt: string) {
  for (const name of H3_BODY_SECTIONS) {
    const heading = new RegExp(`^${name}:[ \\t]*`, 'm').exec(prompt);
    if (!heading || heading.index == null) continue;
    const bodyStart = heading.index + heading[0].length;
    const rest = prompt.slice(bodyStart);
    const nextHeading = rest.search(/\n(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music):[ \t]*/);
    const bodyEnd = nextHeading >= 0 ? bodyStart + nextHeading : prompt.length;
    return { headingStart: heading.index, bodyStart, bodyEnd, name };
  }
  return null;
}

function normalizeForCompare(value: string) {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * 第一句的结束位置；返回 0 表示这段文字里没有可识别的句末（此时不切，直接前置）。
 * 中文句号后没有空格，英文句号要求后面是空白或结尾，避免把 0.00 / 9.16 的小数点当句末。
 */
function firstSentenceEnd(text: string, limit = 600) {
  const max = Math.min(text.length, limit);
  for (let index = 0; index < max; index += 1) {
    const char = text[index];
    if (char === '。' || char === '！' || char === '？') return index + 1;
    if (char === '.' || char === '!' || char === '?') {
      const next = text[index + 1];
      if (next === undefined || /\s/.test(next)) return index + 1;
    }
  }
  return 0;
}

/**
 * 确定性保证：正文第一节的第一句就是预设句。
 *
 * - 写手已经写了别的风格句（最常见）→ 用预设句替换掉那一句；
 * - 正文直接以 [Shot 1] 开头（违反规则 7）→ 直接前置；
 * - 正文已经是预设句 → 原样返回。
 *
 * 只改正文节，绝不碰正文之前的对齐行——首帧/首尾帧场景的对齐指令必须是全文第 1 行。
 */
export function ensureStyleLead(prompt: string, sentence: string) {
  const text = String(prompt || '');
  const lead = normalizeForCompare(sentence);
  if (!text.trim() || !lead) return text;
  const section = findBodySection(text);
  if (!section) return text;
  const rawBody = text.slice(section.bodyStart, section.bodyEnd);
  const leadingWhitespace = rawBody.match(/^[\s\u00a0\u3000]*/)?.[0] ?? '';
  const body = rawBody.slice(leadingWhitespace.length);
  if (!body) return text;
  if (normalizeForCompare(body).startsWith(lead)) return text;
  // 正文直接以镜头标记开头时没有可替换的风格句，只能前置；否则第一句会被当成
  // 风格句连镜头内容一起切掉。
  const cut = /^\[Shot\b/.test(body) ? 0 : firstSentenceEnd(body);
  const remainder = cut ? body.slice(cut).trimStart() : body;
  const rebuiltBody = `${leadingWhitespace}${sentence}${remainder ? ` ${remainder}` : ''}`;
  return `${text.slice(0, section.bodyStart)}${rebuiltBody}${text.slice(section.bodyEnd)}`;
}
