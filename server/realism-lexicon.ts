/**
 * Realism lexicon: 触发条件 → 词库模块 → 确定性编译。
 *
 * 与 StyleIR / DirectingMethodIR 同构：数据驱动、可枚举、可审计、编译确定。
 * 本模块只产出词库片段，不直接改写 H3 提示词；接入方决定注入位置。
 */

export type LexiconImageSubject =
  | 'person'
  | 'product'
  | 'animal'
  | 'food'
  | 'scenery'
  | 'vehicle'
  | 'animated_character'
  | 'text_graphic';

export type LexiconDomainId =
  | 'live_action_base'
  | 'realistic_person'
  | 'product_ad'
  | 'food'
  | 'animal'
  | 'scenery'
  | 'fashion'
  | 'anime_cg';

export type LexiconDensity = 'compact' | 'standard' | 'full';
export type LexiconLanguage = 'zh' | 'en';

export interface LexiconSignal {
  /** 上游视觉判断出的主体类别。空数组表示没有可用判断。 */
  subjects?: LexiconImageSubject[];
  /** 用户正面提示词。 */
  prompt?: string;
  /** 用户已有负面提示词。命中的关键词会抑制对应词域，词条本身原样保留。 */
  negativePrompt?: string;
}

export interface LexiconCompileOptions {
  density?: LexiconDensity;
  language?: LexiconLanguage;
}

export interface CompiledLexiconDomain {
  id: LexiconDomainId;
  label: string;
  via: 'always' | 'subject' | 'keyword' | 'subject+keyword';
}

export interface CompiledLexiconSuppressed {
  id: LexiconDomainId;
  label: string;
  reason: 'negative_prompt' | 'conflict';
}

export interface CompiledLexicon {
  domains: CompiledLexiconDomain[];
  suppressed: CompiledLexiconSuppressed[];
  positive: string[];
  motion: string[];
  negative: string[];
  promptFragment: string;
  motionFragment: string;
  negativeFragment: string;
  fragment: string;
}

interface LexiconTerms {
  zh: string[];
  en: string[];
}

interface LexiconDomain {
  id: LexiconDomainId;
  label: string;
  /** 小者优先。冲突时高优先级域保留，低优先级域丢弃。 */
  priority: number;
  /** 恒真域，不依赖任何信号。 */
  always?: boolean;
  when: {
    anySubject?: LexiconImageSubject[];
    allSubjects?: LexiconImageSubject[];
    noneSubject?: LexiconImageSubject[];
    /** 正面提示词命中任一关键词即触发。中英混排，按子串匹配。 */
    keywords?: string[];
  };
  positive: LexiconTerms;
  motion: LexiconTerms;
  negative: LexiconTerms;
  /** 互斥域。已保留的更高优先级域会挤掉本域。 */
  conflicts?: LexiconDomainId[];
}

const DOMAINS: LexiconDomain[] = [
  {
    id: 'anime_cg',
    label: '动漫 / 二次元 / CG',
    priority: 10,
    when: {
      anySubject: ['animated_character', 'text_graphic'],
      keywords: ['动漫', '二次元', '赛璐璐', '插画', '卡通', '手绘', '厚涂', '3d渲染', '三维渲染', 'cg感', 'anime', 'cartoon', 'illustration', 'cel-shaded', '3d render', 'stylized render'],
    },
    positive: {
      zh: ['统一的美术风格与线条语言', '干净的色块与明确的光影分层', '角色设计与作画风格前后一致'],
      en: ['consistent art style and line language', 'clean color blocks with clear light/shadow layering', 'character design and drawing style stay consistent across shots'],
    },
    motion: {
      zh: ['运动以关键姿势驱动，中间帧干净利落', '镜头运动平滑可控，避免无意义的持续晃动'],
      en: ['motion driven by key poses with clean in-betweens', 'camera motion stays smooth and controlled, no idle continuous shake'],
    },
    negative: {
      zh: ['写实照片质感', '真实皮肤毛孔', '实拍噪点与手持抖动', '材质过度拟真导致的恐怖谷'],
      en: ['photorealistic texture', 'real skin pores', 'live-action grain and handheld shake', 'uncanny-valley over-realistic materials'],
    },
    conflicts: ['live_action_base'],
  },
  {
    id: 'live_action_base',
    label: '真人化底座',
    priority: 20,
    always: true,
    when: {},
    positive: {
      zh: ['实拍质感，电影感', '自然光与真实材质纹理', '高清晰度但保留自然瑕疵', '画面明亮通透，不做作'],
      en: ['live-action texture, cinematic', 'natural light and real material texture', 'high definition while keeping natural imperfections', 'bright and airy image, nothing feels staged'],
    },
    motion: {
      zh: ['从起始即有轻微动态，缓慢而均匀推进，并逐渐收束定格', '手持呼吸式微动：不规则轻微晃动，幅度克制', '给每个镜头明确的运动包络：起始、发展、收束'],
      en: ['slight motion from the very first frame, pushing in slowly and evenly, then settling to a hold', 'breathing-like handheld micro-movement: irregular slight shake with restrained amplitude', 'give every shot a clear motion envelope: onset, development, resolution'],
    },
    negative: {
      zh: ['塑料感与蜡像感', '过度磨皮与美颜滤镜', 'CG 渲染感与过度平滑', '机械的、周期性的匀速运镜'],
      en: ['plastic and wax-figure look', 'over-smoothed skin and beauty-filter look', 'CG render feel and over-polished surfaces', 'mechanical, perfectly periodic camera moves'],
    },
    conflicts: ['anime_cg'],
  },
  {
    id: 'realistic_person',
    label: '真人人物',
    priority: 30,
    when: {
      anySubject: ['person'],
      keywords: ['真人', '写真', '肖像', '自拍', '人物', '模特', 'real person', 'photorealistic', 'portrait', 'selfie', 'human subject'],
    },
    positive: {
      zh: ['真实自然的皮肤纹理，可见毛孔与细微起伏', '发丝自然垂落并有轻微飘动', '呼吸起伏与眨眼自然，眼神光真实', '淡妆或素颜质感，五官保留个人特征'],
      en: ['real natural skin texture with visible pores and fine variation', 'hair falls naturally with slight sway', 'natural breathing and blinking, believable catchlights', 'light or no makeup, facial features keep individual character'],
    },
    motion: {
      zh: ['不自主动作优先：呼吸、眨眼、发丝与衣摆微动、重心微移', '明确写出静止约束，例如头并未转回、双手保持不动', '动作必须有动机，避免为动而动的过量表演'],
      en: ['lead with involuntary motion: breathing, blinking, hair and fabric sway, slight weight shift', 'state an explicit stillness constraint, e.g. does not turn the head back, hands stay still', 'every deliberate action needs a motive; avoid over-acting for its own sake'],
    },
    negative: {
      zh: ['AI 脸与五官过度对称', '僵硬的刚体化身体', '假发感与块状头发', '手指数量或结构错误'],
      en: ['AI face and over-symmetrical features', 'rigid mannequin-like body', 'wig-like or blocky hair', 'wrong finger count or hand structure'],
    },
  },
  {
    id: 'product_ad',
    label: '产品广告',
    priority: 40,
    when: {
      anySubject: ['product'],
      noneSubject: ['person'],
      keywords: ['广告', '产品', '商品', '电商', '主图', '详情页', '白底', '棚拍', '产品展示', 'commercial', 'advertising', 'product shot', 'packshot', 'e-commerce', 'white background'],
    },
    positive: {
      zh: ['产品主体清晰，轮廓与边缘锐利', '材质与表面反射准确，高光干净', '商业棚拍布光，背景干净可控', '品牌级产品摄影的构图与比例'],
      en: ['product reads clearly with sharp contours and edges', 'accurate material and surface reflection with clean highlights', 'commercial studio lighting with a clean controlled background', 'brand-grade product framing and proportion'],
    },
    motion: {
      zh: ['镜头稳定为主：缓慢均匀的推进或环绕，不做手持抖动', '仅保留产品自身的反光流动与轻微位移', '运动收束在最终展示角度上'],
      en: ['prioritize stability: slow even push-in or orbit, no handheld shake', 'keep only the product\'s own highlight travel and slight displacement', 'motion resolves onto the final hero angle'],
    },
    negative: {
      zh: ['产品结构变形或比例失真', '错乱的 logo、包装与文字', '多余的手指、肢体或人物入侵', '廉价合成感与过度 HDR'],
      en: ['warped product structure or wrong proportion', 'garbled logos, packaging, or text', 'stray fingers, limbs, or an uninvited person', 'cheap composite look and excessive HDR'],
    },
  },
  {
    id: 'food',
    label: '美食',
    priority: 50,
    when: {
      anySubject: ['food'],
      keywords: ['美食', '菜品', '料理', '食物', '饮品', '菜单', 'food', 'dish', 'culinary', 'drink shot'],
    },
    positive: {
      zh: ['食材质感清晰，油脂与水分光泽真实', '暖调布光突出食欲与层次', '摆盘与器皿细节完整'],
      en: ['clear ingredient texture with believable fat and moisture sheen', 'warm lighting that sells appetite and depth', 'plating and tableware details stay intact'],
    },
    motion: {
      zh: ['蒸汽、气泡或油光的细微持续变化', '镜头缓慢贴近后收束在主体上'],
      en: ['subtle continuous change in steam, bubbles, or grease sheen', 'camera eases in slowly and settles on the hero subject'],
    },
    negative: {
      zh: ['塑料感的假食物', '浑浊或灰暗的色调', '器皿与餐具结构错乱'],
      en: ['plastic-looking fake food', 'muddy or grey color', 'broken tableware geometry'],
    },
  },
  {
    id: 'animal',
    label: '动物',
    priority: 60,
    when: {
      anySubject: ['animal'],
      keywords: ['宠物', '猫', '狗', '动物', 'pet', 'cat', 'dog', 'animal'],
    },
    positive: {
      zh: ['毛发层次与绒毛边缘真实', '眼睛湿润有神，反光自然', '体态结构与品种特征准确'],
      en: ['real fur layering and soft edge hairs', 'moist expressive eyes with natural catchlights', 'accurate body structure and breed features'],
    },
    motion: {
      zh: ['耳朵、尾巴与呼吸的被动微动优先', '重心转移与落地缓冲真实', '避免拟人化表演'],
      en: ['lead with passive micro-motion: ears, tail, breathing', 'realistic weight shift and landing absorption', 'avoid anthropomorphic acting'],
    },
    negative: {
      zh: ['毛发糊成色块', '眼睛过度卡通化', '肢体与关节结构错误'],
      en: ['fur smeared into flat color blocks', 'over-cartoonish eyes', 'wrong limb and joint structure'],
    },
  },
  {
    id: 'scenery',
    label: '风景空间',
    priority: 70,
    when: {
      anySubject: ['scenery', 'vehicle'],
      keywords: ['风景', '风光', '建筑', '室内', '街景', '空间', 'landscape', 'architecture', 'interior', 'cityscape'],
    },
    positive: {
      zh: ['空间透视与比例关系准确', '大气透视与真实光照方向', '材质细节随距离自然衰减'],
      en: ['accurate spatial perspective and proportion', 'aerial perspective with a consistent light direction', 'material detail falls off naturally with distance'],
    },
    motion: {
      zh: ['以视差体现景深，前景移动快于远景', '云、水、植被的持续细微变化', '运镜有明确的动机与收束'],
      en: ['parallax conveys depth: foreground moves faster than background', 'continuous subtle change in clouds, water, and foliage', 'camera moves with a clear motive and resolution'],
    },
    negative: {
      zh: ['建筑线条扭曲或透视崩坏', '天空与地平线断裂', '重复的贴图式纹理'],
      en: ['warped architectural lines or broken perspective', 'broken sky and horizon', 'repeating tiled textures'],
    },
  },
  {
    id: 'fashion',
    label: '时尚服装',
    priority: 80,
    // 图片里有人不等于服装片，因此服装域只由关键词触发。
    when: {
      keywords: ['服装', '穿搭', '时尚', '面料', '走秀', '样衣', 'fashion', 'outfit', 'fabric', 'runway'],
    },
    positive: {
      zh: ['面料垂坠与织纹真实', '缝线、纽扣与五金细节完整', '版型与人体贴合关系正确'],
      en: ['real fabric drape and weave texture', 'intact stitching, buttons, and hardware details', 'correct garment fit against the body'],
    },
    motion: {
      zh: ['衣摆与配饰随身体惯性滞后摆动', '走姿与转身的重量感真实'],
      en: ['hems and accessories lag behind the body with real inertia', 'walk and turn carry believable weight'],
    },
    negative: {
      zh: ['面料与皮肤粘连融合', '图案与格纹错乱', '衣物穿模或边缘撕裂'],
      en: ['fabric melting into skin', 'broken patterns and plaids', 'clipping through the body or torn hems'],
    },
  },
];

const ORDERED_DOMAINS = [...DOMAINS].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

/**
 * 每个词域各自的词条上限。按域取上限而不是按总量，否则恒真的通用底座会
 * 把后面具体词域的运动规则挤掉——而运动规则正是需要保留的部分。
 */
const DENSITY_LIMITS: Record<LexiconDensity, { positive: number; motion: number; negative: number }> = {
  compact: { positive: 2, motion: 1, negative: 2 },
  standard: { positive: 3, motion: 2, negative: 3 },
  full: { positive: Number.MAX_SAFE_INTEGER, motion: Number.MAX_SAFE_INTEGER, negative: Number.MAX_SAFE_INTEGER },
};

export const LEXICON_DOMAIN_IDS: LexiconDomainId[] = ORDERED_DOMAINS.map((domain) => domain.id);

export function isLexiconDomainId(value: unknown): value is LexiconDomainId {
  return typeof value === 'string' && DOMAINS.some((domain) => domain.id === value);
}

function normalizeText(value?: string) {
  return String(value || '').toLowerCase();
}

function hitKeyword(haystack: string, keywords: string[]) {
  return keywords.some((keyword) => keyword && haystack.includes(keyword.toLowerCase()));
}

function matchesSubjects(domain: LexiconDomain, subjects: LexiconImageSubject[]) {
  const { anySubject, allSubjects, noneSubject } = domain.when;
  if (!anySubject && !allSubjects && !noneSubject) return false;
  const set = new Set(subjects);
  if (allSubjects && !allSubjects.every((subject) => set.has(subject))) return false;
  if (anySubject && !anySubject.some((subject) => set.has(subject))) return false;
  if (noneSubject && noneSubject.some((subject) => set.has(subject))) return false;
  return true;
}

function pickTerms(terms: LexiconTerms, language: LexiconLanguage) {
  return language === 'en' ? terms.en : terms.zh;
}

function dedupe(values: string[]) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = value.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(value.trim());
  }
  return out;
}

function limit(values: string[], max: number) {
  return max >= values.length ? values : values.slice(0, max);
}

function joinZh(items: string[]) {
  return items.join('、');
}

function joinEn(items: string[]) {
  return items.join(', ');
}

export function compileLexicon(
  signal: LexiconSignal = {},
  options: LexiconCompileOptions = {},
): CompiledLexicon {
  const density = options.density ?? 'standard';
  const language = options.language ?? 'zh';
  const subjects = Array.isArray(signal.subjects) ? signal.subjects : [];
  const prompt = normalizeText(signal.prompt);
  const negativePrompt = normalizeText(signal.negativePrompt);

  const domains: CompiledLexiconDomain[] = [];
  const suppressed: CompiledLexiconSuppressed[] = [];
  const kept = new Set<LexiconDomainId>();

  for (const domain of ORDERED_DOMAINS) {
    const keywordHit = domain.when.keywords ? hitKeyword(prompt, domain.when.keywords) : false;
    // 用户负面提示词里出现的关键词反向抑制该词域，避免把用户明确不要的东西加回来。
    const negativeHit = domain.when.keywords ? hitKeyword(negativePrompt, domain.when.keywords) : false;
    if (negativeHit) {
      suppressed.push({ id: domain.id, label: domain.label, reason: 'negative_prompt' });
      continue;
    }
    const subjectHit = domain.always ? false : matchesSubjects(domain, subjects);
    if (!domain.always && !subjectHit && !keywordHit) continue;
    if (domain.conflicts?.some((id) => kept.has(id))) {
      suppressed.push({ id: domain.id, label: domain.label, reason: 'conflict' });
      continue;
    }
    const via = domain.always ? 'always' : subjectHit && keywordHit ? 'subject+keyword' : subjectHit ? 'subject' : 'keyword';
    domains.push({ id: domain.id, label: domain.label, via });
    kept.add(domain.id);
  }

  const caps = DENSITY_LIMITS[density];
  const positive: string[] = [];
  const motion: string[] = [];
  const negative: string[] = [];
  for (const active of domains) {
    const domain = DOMAINS.find((item) => item.id === active.id);
    if (!domain) continue;
    positive.push(...limit(pickTerms(domain.positive, language), caps.positive));
    motion.push(...limit(pickTerms(domain.motion, language), caps.motion));
    negative.push(...limit(pickTerms(domain.negative, language), caps.negative));
  }

  // 用户已有的负面词优先级最高，放在最前面并且不参与去重丢弃。
  const userNegative = String(signal.negativePrompt || '')
    .split(/[、,，;；\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

  const finalPositive = dedupe(positive);
  const finalMotion = dedupe(motion);
  const finalNegative = dedupe([...userNegative, ...negative]);

  const joiner = language === 'en' ? joinEn : joinZh;
  const promptFragment = joiner(finalPositive);
  const motionFragment = joiner(finalMotion);
  const negativeFragment = joiner(finalNegative);
  const fragment = language === 'en'
    ? [
        finalPositive.length ? `Look and medium: ${promptFragment}.` : '',
        finalMotion.length ? `Motion: ${motionFragment}.` : '',
        finalNegative.length ? `Avoid: ${negativeFragment}.` : '',
      ]
        .filter(Boolean)
        .join(' ')
    : [
        finalPositive.length ? `质感与媒介：${promptFragment}。` : '',
        finalMotion.length ? `运动：${motionFragment}。` : '',
        finalNegative.length ? `避免：${negativeFragment}。` : '',
      ]
        .filter(Boolean)
        .join('');

  return {
    domains,
    suppressed,
    positive: finalPositive,
    motion: finalMotion,
    negative: finalNegative,
    promptFragment,
    motionFragment,
    negativeFragment,
    fragment,
  };
}
