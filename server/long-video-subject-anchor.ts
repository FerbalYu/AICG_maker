/**
 * 出站稿的人物锚点装配。
 *
 * H3 的 `subject_definitions` 段在有参考图时由素材清单确定性编译出来；但没有参考图时
 * 清单不存在，写手又被明令"不要输出 subject_definitions"，于是这一段整段消失——
 * 人物外观只剩镜头正文里的散文，出了站很容易被视频模型换成通用形象。
 *
 * 这里在提交前把计划里已经写好的人物设定段（退而求其次用角色设计表）补进出站稿，
 * 让"人物是谁、长什么样"以结构化段落进入上游提示词。不改写镜��正文，不新增角色。
 */

const SECTION_NAMES = [
  'subject_definitions',
  'summary',
  'retention_analysis',
  'detailed_description',
  'integrated_multimodal_description',
  'overall_soundscape',
  'non_diegetic_music',
] as const;

interface SectionMarker {
  name: string;
  /** 段标题本身的起始位置（用于切上一段的正文）。 */
  start: number;
  /** 段正文的起始位置。 */
  bodyStart: number;
}

/** 找出提示词里的 H3 段落。计划稿用全角冒号连排，写手稿用半角冒号换行，两种都认。 */
function findSections(prompt: string): SectionMarker[] {
  // 用后行断言而不是把分隔符吃掉：上一段的正文要保留句末标点。
  const pattern = new RegExp(`(?:^|(?<=[\\s、。，；;]))\\**(${SECTION_NAMES.join('|')})\\**\\s*[:：][ \\t]*`, 'gm');
  const markers: SectionMarker[] = [];
  for (const match of prompt.matchAll(pattern)) {
    markers.push({ name: match[1], start: match.index ?? 0, bodyStart: (match.index ?? 0) + match[0].length });
  }
  return markers;
}

/** 取某个 H3 段的正文；没有这一段时返回 null。 */
export function h3SectionText(prompt: string, name: string): string | null {
  const markers = findSections(String(prompt || ''));
  const index = markers.findIndex(marker => marker.name === name);
  if (index < 0) return null;
  const start = markers[index].bodyStart;
  const end = index + 1 < markers.length ? markers[index + 1].start : prompt.length;
  const body = prompt.slice(start, end).trim();
  return body || null;
}

export interface LongVideoSubjectAnchorInput {
  /** 计划里该段的提示词（通常带 subject_definitions 段）。 */
  planPrompt: string;
  /** H3 写手给出的出站稿。 */
  optimizedPrompt: string;
  /** 全片角色设计表，作为计划稿缺人物段时的退路。 */
  cast?: Array<{ name: string; appearance?: string }>;
}
export interface LongVideoSubjectAnchorResult {
  prompt: string;
  /** existing=出站稿本来就带人物段；plan=用计划里的；cast=用角色设计表；none=没有可用人物设定。 */
  source: 'existing' | 'plan' | 'cast' | 'none';
  warning?: string;
}

export function assembleLongVideoSubjectAnchor(input: LongVideoSubjectAnchorInput): LongVideoSubjectAnchorResult {
  const optimized = String(input.optimizedPrompt || '');
  // 已经有的人物锚点段不动：有参考图的链路里，这一段由素材清单编译出来，权威且带 <Subject N>。
  if (h3SectionText(optimized, 'subject_definitions')) return { prompt: optimized, source: 'existing' };
  const planBlock = h3SectionText(input.planPrompt, 'subject_definitions');
  if (planBlock) {
    return {
      prompt: `subject_definitions:\n${planBlock}\n\n${optimized.trim()}`,
      source: 'plan',
      warning: '本次没有参考图，已把计划里的人物设定段装配进出站稿',
    };
  }
  const members = (input.cast || []).filter(member => member.name && member.appearance);
  if (members.length) {
    const block = members.map(member => `${member.name}：${member.appearance}`).join('\n');
    return {
      prompt: `subject_definitions:\n${block}\n\n${optimized.trim()}`,
      source: 'cast',
      warning: '本次没有参考图，已把角色设计表装配成出站稿的人物设定段',
    };
  }
  return { prompt: optimized, source: 'none' };
}
