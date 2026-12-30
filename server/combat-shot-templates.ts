/**
 * 高燃武打分镜模板（50 式）。数据来源：公众号「AI漫剧指南」《50 个高燃武打分镜模板》，
 * 五类各 10/10/10/8/12 条，另附「万能公式」（8 要素 + 三层场景反馈 + 节奏三件套）。
 *
 * 与 `combat-craft.ts` 的分工：那边是**规则**（时间预算、七拍、受力、连续性、收尾），
 * 是写给写手的约束；这里是**样本**（景别 + 机位 + 运镜 + 身体动作 + 场景反馈），
 * 是给分镜师的可照抄候选。规则说"必须写场景反馈"，样本说"场景反馈长什么样"。
 *
 * 只进分镜师（`h3-shot-plan.ts`）与长视频分镜这类"排镜"调用，不追加给写手。
 * 理由不是长度：AutoDL 803 生成侧 prompt ≤20000 字符、Chat 写手无硬上限，位置还很宽；
 * 真正的原因是写手的职责是编译已经排好的分镜表，再塞一份样本只会诱导它重排镜头。
 *
 * 模板是候选不是清单：分镜师按用户脚本抽 1–3 条、换人物换场景，不允许整段照抄，
 * 也不允许因为抽了模板就新增用户没写的情节、对手或场地。
 */

export type CombatShotCategory = 'melee' | 'weapon' | 'arcane' | 'speed' | 'finisher';

/** 节奏：连击、重击、必杀。决定运镜三件套，而不是决定内容。 */
export type CombatShotRhythm = 'combo' | 'heavy' | 'finisher';

/** 场景反馈三层：地面、空气、背景。 */
export type SceneFeedbackLayer = 'ground' | 'air' | 'background';

export interface CombatShotTemplate {
  /** 原文编号 1–50，稳定标识，提示词里用它引用。 */
  id: number;
  category: CombatShotCategory;
  rhythm: CombatShotRhythm;
  /** 景别。 */
  scale: string;
  /** 机位。 */
  angle: string;
  /** 运镜。 */
  move: string;
  /** 身体动作 + 场景反馈原文。 */
  action: string;
}

const t = (
  id: number,
  category: CombatShotCategory,
  rhythm: CombatShotRhythm,
  scale: string,
  angle: string,
  move: string,
  action: string,
): CombatShotTemplate => ({ id, category, rhythm, scale, angle, move, action });

export const COMBAT_SHOT_TEMPLATES: readonly CombatShotTemplate[] = [
  // 01 近身爆发类（原 1–10）：贴身缠斗，靠冲击力和痛感抓人。
  t(1, 'melee', 'heavy', '中近景', '低角度仰拍', '跟拍', '主角沉胯转腰，右拳自下而上勾击，拳面拖白色气流；地面砖石逐块翻起，背景速度线放射。'),
  t(2, 'melee', 'heavy', '特写', '平视', '推镜', '肘击面颊，面部变形，牙齿飞出；画面黑白闪一帧，背景炸开环形气浪。'),
  t(3, 'melee', 'combo', '全景', '俯拍', '旋镜', '两人贴地缠斗，连续地面技转换；尘土环状炸开，镜头顺时针旋转一圈，碎石悬浮。'),
  t(4, 'melee', 'combo', '中景', '斜角', '急摇', '左摆拳落空，右勾拳跟进，对手下潜抱腿；镜头随动作下摇，地砖裂出蛛网。'),
  t(5, 'melee', 'heavy', '近景', '仰拍', '升格', '膝盖顶腹，受击者弯成 C 形；汗滴悬停，气浪从背部炸出，背景虚化成光斑。'),
  t(6, 'melee', 'combo', '中景', '平视', '跟拍', '抓住手腕反关节下压，对手肘响；地面被气劲压出裂圈，尘环外扩。'),
  t(7, 'melee', 'heavy', '特写', '俯拍', '推轨', '头槌撞鼻，血雾炸开；冲击波掀翻周围碎石，画面定格 0.5 秒。'),
  t(8, 'melee', 'combo', '全景', '低角度', '环绕', '鞭腿扫颈，脚背带风刃；发丝断成两截飘落，背景石柱削出平滑切口。'),
  t(9, 'melee', 'combo', '中近景', '过肩', '跟拍', '锁喉膝顶连击，对手挣扎；护体气碎裂，碎片倒飞，瞳孔骤缩。'),
  t(10, 'melee', 'heavy', '特写', '仰拍', '定格', '双拳对撞，冲击环外扩；地面塌陷成坑，瓦片螺旋上升，画面定格。'),

  // 02 兵器交锋类（原 11–20）：刀剑枪戟，胜负往往在一寸之间。
  t(11, 'weapon', 'combo', '中景', '平视', '横移跟拍', '剑客突刺，剑尖螺旋气流；对手侧身，剑锋擦过衣角，布料慢镜撕裂。'),
  t(12, 'weapon', 'heavy', '特写', '俯拍', '推轨', '双刃交斩，火花呈 X 形炸开；镜头穿过火花，两人瞳孔收缩，背景虚化。'),
  t(13, 'weapon', 'combo', '全景', '低角度', '环绕', '长枪横扫下盘，对手跃起；枪杆扫断三根石柱，碎石慢镜悬浮。'),
  t(14, 'weapon', 'combo', '中近景', '过肩', '跟拍', '刀客反手抹喉，刀光成弧线；对手后仰，发丝断成两截飘落，血珠悬停。'),
  t(15, 'weapon', 'heavy', '特写', '仰拍', '定格', '双剑十字格挡，剑刃崩口；冲击波掀飞瓦片，画面定格，火星滞留。'),
  t(16, 'weapon', 'heavy', '全景', '俯拍', '拉镜', '飞剑从地底冲出，穿透肩甲；带血回旋，地面裂出剑痕辐射。'),
  t(17, 'weapon', 'heavy', '中景', '平视', '升格', '枪尖螺旋穿透护盾；空气扭成涡流，地砖逐块翻起，尘环外扩。'),
  t(18, 'weapon', 'combo', '特写', '低角度', '跟拍', '刀锋贴地撩斩，火星沿刃炸开；残影拖三米，地面犁出深沟。'),
  t(19, 'weapon', 'combo', '全景', '仰拍', '旋镜', '戟刃削断发丝，断发凝滞慢镜；背景石壁炸出戟形凹坑。'),
  t(20, 'weapon', 'heavy', '中景', '俯拍', '急推', '双刀交错下劈，碰撞点迸出符文冲击环；地面塌陷，尘柱冲天。'),

  // 03 异能法术类（原 21–30）：元素出手，爽点在「形」。
  t(21, 'arcane', 'heavy', '全景', '俯拍', '拉镜', '法师双掌合拢，雷球凝聚；雷电向四周劈射，镜头拉远见焦痕辐射。'),
  t(22, 'arcane', 'heavy', '中景', '低角度', '推镜', '火拳轰出，火焰龙形缠绕手臂；龙口咬住对手，火星四散，地面炭化。'),
  t(23, 'arcane', 'heavy', '特写', '平视', '升格', '冰晶从脚底蔓延，冻结至膝盖；冰面裂纹扩散，寒气成雾，雨滴悬停。'),
  t(24, 'arcane', 'heavy', '全景', '仰拍', '旋镜', '风刃回旋成环，削断三根石柱；切口平滑，尘屑螺旋上升。'),
  t(25, 'arcane', 'combo', '中近景', '俯拍', '跟拍', '土刺从地面连环顶起，对手腾挪闪避；最后一根擦过脸颊见血，碎石飞溅。'),
  t(26, 'arcane', 'heavy', '特写', '仰拍', '推镜', '指弹金针，针尾拖雷弧；穿透护盾，盾面裂纹如蛛网，碎片倒飞。'),
  t(27, 'arcane', 'heavy', '全景', '低角度', '环绕', '水龙卷缠臂，龙头咬住兵刃；水珠炸成雾，彩虹折射，地面湿滑反光。'),
  t(28, 'arcane', 'combo', '中景', '平视', '跟拍', '藤蔓破砖缠踝，对手刀劈；藤汁飞溅凝成毒刺，地面裂出根须纹。'),
  t(29, 'arcane', 'heavy', '特写', '俯拍', '升格', '血珠化链锁喉，对手后仰；血链绷直震出音爆，空气扭曲。'),
  t(30, 'arcane', 'heavy', '全景', '仰拍', '拉镜', '星光成线，指尖一握；星线收紧勒爆护盾，碎片悬浮，夜空闪烁。'),

  // 04 高速瞬移类（原 31–38）：速度感的关键，是让观众「追不上」。
  t(31, 'speed', 'combo', '中景', '平视', '降格', '残影留在原地，真身已至背后；剑柄反撞肾位，残影才消散，地面裂出脚印。'),
  t(32, 'speed', 'combo', '全景', '低角度', '急推', '瞬身连闪三次，每次留残像；第三次真身膝顶胸口，气浪环外扩。'),
  t(33, 'speed', 'combo', '特写', '仰拍', '升格', '高速移动中交手，拳脚碰撞点连续炸开气环；背景拉成直线，尘屑悬浮。'),
  t(34, 'speed', 'heavy', '中景', '俯拍', '跟拍', '两人对冲，交错瞬间定格；背后气浪才炸开，衣袍猎猎，地面塌陷。'),
  t(35, 'speed', 'combo', '全景', '平视', '旋镜', '残影从四面八方围攻，真身从头顶下劈；地面裂成放射状，尘柱冲天。'),
  t(36, 'speed', 'heavy', '特写', '低角度', '定格', '指弹金针穿喉，血线喷出；画面转黑白，仅血为红色，背景虚化。'),
  t(37, 'speed', 'heavy', '中景', '仰拍', '跟拍', '瞬移对拳，碰撞点白光炸开；空间扭曲，碎石悬浮，画面全白。'),
  t(38, 'speed', 'heavy', '全景', '俯拍', '拉镜', '高速连击后落地，地面龟裂成蛛网；尘环外扩，背景建筑剪影崩解。'),

  // 05 必杀终结类（原 39–50）：一锤定音，把前面的压抑一次还清。
  t(39, 'finisher', 'finisher', '全景', '仰拍', '环绕', '主角腾空，背后法相金身显现；巨掌下拍，地面凹陷成掌印，尘柱冲天。'),
  t(40, 'finisher', 'finisher', '中景', '俯拍', '推镜', '万剑悬空，剑尖齐指；同时落下钉成剑阵，尘柱冲天，地面裂出剑痕。'),
  t(41, 'finisher', 'finisher', '特写', '平视', '升格', '拳掌相撞，白光吞屏；画面全白，余波推平云层，山岳剪影崩解。'),
  t(42, 'finisher', 'finisher', '全景', '低角度', '拉镜', '终局对轰，能量球膨胀；山岳剪影崩解，镜头拉远成远景，云层旋成涡。'),
  t(43, 'finisher', 'finisher', '中近景', '俯拍', '定格', '一剑穿心，对手跪地；剑尖滴血，画面定格，字幕起，背景虚化。'),
  t(44, 'finisher', 'finisher', '全景', '仰拍', '旋镜', '雷龙贴地窜出，焦痕分叉；龙口吞没对手，地面炸出龙形凹坑。'),
  t(45, 'finisher', 'finisher', '特写', '仰拍', '升格', '螺旋丸压入腹部，查克拉螺旋钻入；衣物炸裂，画面定格，尘环外扩。'),
  t(46, 'finisher', 'finisher', '全景', '俯拍', '跟拍', '气功波贯出，光束穿透云层；地面犁出深沟，山石崩解悬浮。'),
  t(47, 'finisher', 'finisher', '中景', '低角度', '环绕', '领域展开，黑色空间扩张；建筑崩解，咒力如雨，地面裂出符文。'),
  t(48, 'finisher', 'finisher', '特写', '平视', '定格', '黑闪发动，红黑闪电绕拳；击中瞬间空间扭曲，画面黑白闪。'),
  t(49, 'finisher', 'finisher', '全景', '仰拍', '拉镜', '元气弹落下，巨球压顶；地面凹陷成坑，尘柱冲天，云层旋成涡。'),
  t(50, 'finisher', 'finisher', '中景', '俯拍', '升格', '终局一刀斩首，血线喷出；鬼体崩解成灰，晨光穿透，镜头拉成远景。'),
];

export const COMBAT_SHOT_CATEGORY_LABELS: Record<CombatShotCategory, string> = {
  melee: '近身爆发',
  weapon: '兵器交锋',
  arcane: '异能法术',
  speed: '高速瞬移',
  finisher: '必杀终结',
};

export const COMBAT_SHOT_RHYTHM_LABELS: Record<CombatShotRhythm, string> = {
  combo: '连击',
  heavy: '重击',
  finisher: '必杀',
};

/**
 * 高燃节奏三件套：先定节奏，再挑景别机位。运镜不是随手挑的，节奏决定了一套固定搭配。
 * 这三行同时是「这个镜头该不该定格」的判据——定格属于重击，连击里出现定格就是自相矛盾。
 */
export const COMBAT_RHYTHM_KITS: readonly { rhythm: CombatShotRhythm; kit: string }[] = [
  { rhythm: 'combo', kit: '降格 + 跟拍 + 速度线' },
  { rhythm: 'heavy', kit: '升格 + 特写 + 定格' },
  { rhythm: 'finisher', kit: '环绕 + 拉镜 + 全白' },
];

/** 万能公式的 8 要素：一条分镜写全这 8 项，画面基本不会空。 */
export const COMBAT_SHOT_ELEMENTS = [
  '景别',
  '机位',
  '运镜',
  '角色',
  '身体动作',
  '特效层',
  '场景反馈',
  '节奏',
] as const;

/**
 * 场景反馈三层的词表。第一层地面（裂/陷/翻/犁）、第二层空气（气浪/尘环/速度线/空间扭曲）、
 * 第三层背景（石柱断/建筑崩/云层涡/山岳崩）。
 *
 * 这里的词表只用于**识别**画面里有没有写反馈（告警用），不参与生成规则：
 * 生成端怎么写由分镜师和写手决定，词表没有命中不等于镜头拍得不好。
 */
export const SCENE_FEEDBACK_VOCABULARY: Record<SceneFeedbackLayer, readonly string[]> = {
  ground: ['地面', '地砖', '砖石', '石板', '瓦片', '犁出', '焦痕', '塌陷', '凹陷', '龟裂', '裂圈', '裂出', '深沟', '脚印', '成坑'],
  air: ['气流', '气浪', '气环', '气劲', '尘环', '尘柱', '尘土', '尘屑', '碎石', '碎屑', '碎片', '倒飞', '速度线', '冲击波', '冲击环', '空间扭曲', '空气扭曲', '悬停', '悬浮', '全白', '黑白闪'],
  background: ['背景', '石柱', '石壁', '建筑', '山岳', '云层', '夜空', '剪影', '远景', '法相', '领域', '雨滴', '光斑'],
};

/** 这一镜写了哪几层场景反馈；空数组表示一句反馈都没有。 */
export function detectSceneFeedbackLayers(text: string): SceneFeedbackLayer[] {
  const body = String(text || '');
  if (!body) return [];
  return (Object.keys(SCENE_FEEDBACK_VOCABULARY) as SceneFeedbackLayer[]).filter((layer) =>
    SCENE_FEEDBACK_VOCABULARY[layer].some((token) => body.includes(token)),
  );
}

export interface CombatTemplateSelection {
  limit?: number;
  categories?: readonly CombatShotCategory[];
  rhythms?: readonly CombatShotRhythm[];
  /** 需要排除的编号（同一段里已经用过的模板不重复抽）。 */
  excludeIds?: readonly number[];
}

/**
 * 确定性抽样：按编号顺序取前 `limit` 条。不做随机、不做打分——分镜师的判断在提示词里，
 * 这里只负责「给一张能用的小抄」，同一段脚本重跑必须得到同一组候选。
 */
export function selectCombatShotTemplates(selection: CombatTemplateSelection = {}): CombatShotTemplate[] {
  const limit = Math.max(0, Math.floor(selection.limit ?? 6));
  const exclude = new Set(selection.excludeIds || []);
  const categories = selection.categories?.length ? new Set(selection.categories) : null;
  const rhythms = selection.rhythms?.length ? new Set(selection.rhythms) : null;
  return COMBAT_SHOT_TEMPLATES.filter(
    (template) =>
      !exclude.has(template.id) &&
      (!categories || categories.has(template.category)) &&
      (!rhythms || rhythms.has(template.rhythm)),
  ).slice(0, limit);
}

const CATEGORY_ORDER: readonly CombatShotCategory[] = ['melee', 'weapon', 'arcane', 'speed', 'finisher'];

/**
 * 默认抽样：五类轮流各取一条，凑满 limit。
 *
 * 不按关键词猜"这是刀戏还是法术戏"——关键词只用来判断要不要给模板块，类别选择交给
 * 分镜师按脚本语义做。给一份均衡小抄，用不上的那条忽略，比赌错类别更便宜。
 */
export function selectBalancedCombatShotTemplates(limit = 6): CombatShotTemplate[] {
  const buckets = CATEGORY_ORDER.map((category) =>
    COMBAT_SHOT_TEMPLATES.filter((template) => template.category === category),
  );
  const picked: CombatShotTemplate[] = [];
  const target = Math.max(0, Math.floor(limit));
  for (let round = 0; picked.length < target; round += 1) {
    let added = false;
    for (const bucket of buckets) {
      if (picked.length >= target) break;
      const next = bucket[round];
      if (!next) continue;
      picked.push(next);
      added = true;
    }
    if (!added) break;
  }
  return picked;
}

/** 单条模板压成一行，进提示词用。 */
export function formatCombatShotTemplate(template: CombatShotTemplate): string {
  const rhythm = COMBAT_SHOT_RHYTHM_LABELS[template.rhythm];
  return `${template.id}. ${COMBAT_SHOT_CATEGORY_LABELS[template.category]}·${rhythm}｜${template.scale}·${template.angle}·${template.move}｜${template.action}`;
}

/**
 * 模板块的使用规则。和样本一起给，否则模型会把 50 条当清单逐条填满，
 * 或者照抄「主角」「对手」而丢掉用户脚本里的人物与场地。
 */
export const COMBAT_TEMPLATE_POLICY = [
  '下面是武打分镜的候选样本，不是待完成清单。',
  '用法：先定节奏（连击 / 重击 / 必杀），再挑景别与机位，最后把地面、空气、背景三层反馈填满——地面塌了、空气炸了、背景崩了，画面才立起来。',
  '节奏三件套：连击 → 降格 + 跟拍 + 速度线；重击 → 升格 + 特写 + 定格；必杀 → 环绕 + 拉镜 + 全白。',
  '每个镜头只借 0 或 1 条样本，并必须换成本脚本的人物、兵器、场地与力量层级；允许改景别、改方向、只借其中一层反馈。',
  '不要在一段里重复同一条样本，不要为了用样本新增对手、场地、招式和用户没写的结果；样本之间没有先后顺序要求。',
  '三件套与样本里的升格、定格、全白只在用户要求相应效果时选用，不因“重击”自动添加；实时或 2 倍速的连击不套用。定稿式写法（「画面定格」「画面全白」「字幕起」）是额度设备：整段最多一两次，且只属于真正最重的那一次接触。',
].join('\n');

/** 给分镜师的完整块：规则 + 均衡抽样的样本。默认 6 条，控制在 3 KB 以内。 */
export function buildCombatTemplateBlock(selection: CombatTemplateSelection = {}): string {
  const limit = Math.max(0, Math.floor(selection.limit ?? 6));
  const filtered =
    selection.categories?.length || selection.rhythms?.length || selection.excludeIds?.length
      ? selectCombatShotTemplates({ limit, ...selection })
      : selectBalancedCombatShotTemplates(limit);
  if (!filtered.length) return '';
  return [COMBAT_TEMPLATE_POLICY, ...filtered.map(formatCombatShotTemplate)].join('\n');
}

/**
 * 打斗分镜的硬约束，优先于候选样本的机位、慢动作和时间分配。
 * #774 v2 的验收重点是连击中途不等待；开场蓄势与原文要求的倒地结果镜头仍可保留。
 */
export const COMBAT_PLAN_HARD_RULES = [
  '打斗硬约束（优先于样本建议）：',
  '1. 连击段优先保持同一连续动作组；可用跟拍、环绕或切动作跟随，但不得因为列举招式而插入停顿、回到中立姿势或冻结一方。',
  '2. 写清楚可见的距离和位移变化：谁踏进、谁后退、被推到哪里；只写原剧情或画面支持的变化，不为满足格式强加退步或重排。',
  '3. 每次接触写成 接触点 → 受力方向 → 身体后续（拳落左颧 → 头向右甩 → 头发和汗被带起），不写空泛的“狠狠打脸”；下一击可以在受力回收中立即开始。',
  '4. 结尾服从用户要求：明确要倒地、血污或全身结果时保留该构图并只留必要余动；未要求停手时，人物和镜头继续运动，不擅自收成对峙定格。',
  '5. 按用户剧情分配蓄势、持续动作和结果镜头，不套固定时间包络；允许用户剧情要求的开场蓄势和结尾结果停留，但连续殴打段不能逐拳回到预备姿势、持拳贴脸等待或插入单独的准备镜头。速度要求（含 2 倍速）须落实到该动作段的正文。',
  '6. 连击可以跨切镜延续：切点放在动作交接、空间变化或接触处，下一镜直接承接当前动势；不把切镜本身当成停顿原因，不强制所有连击塞在一镜或每招另切一镜。',
  '7. 连续殴打写成主动方持续追打、受击方在上一击余势中继续失衡和承受下一击，不能改成双方轮流出招或为了展示受力额外插入撞墙、回弹等事件；每次打击都短促接触后收回并接下一击，不许“打完站住等下一拳”。',
  '8. 攻击节奏（默认 7:3，优先于任何单一密度目标）：填满整个交锋时段，但约七成是不间断的密集连击（每组 4–5 记独立接触、组内间隔约 0.2 秒），约三成是单发重击锚点和换挡呼吸（组间停 0.5–0.7 秒，每 6–8 秒一记单发重击）。两种段都要写出每组几记，不要用「连打」「反复」「何度も」含糊代替。用户明确要求慢打、停顿或单次重击时按原文；要求更高频连环或 2 倍速时加密组内次数，但仍保留组间换挡，不糊成一段没有呼吸的连打。次数指独立的接触和回收，受力、头摆、声音不另算攻击。',
  '9. 身体动作必须是实拍能演出来的：抡臂（大臂带小臂、肩膀跟着转、拳划弧线砸过去）、格挡（挨打方抬臂挡、缩头、踉跄后退）、抓腕控制（抓住手腕或领口反拧，把对方的输出打断）、横飞（被重击后整个人腾空横着飞过镜头，落地后背砸地）。不要只写平直的直拳往脸上招呼，也不要让挨打的人只会站着后退。',
  '10. 发力（治「不用力」）：每一次接触都必须带动身体，至少写出躯干拧转（肩线明显转动）、重心前后移动、脚步错动这三项里的两项。只写手臂动作（拳、肘、手腕、掌）的镜头算未完成。写一记重击时按「蓄力 → 髋肩发力 → 接触 → 受力回收」写完整，蓄力段要有明显的反向预备动作，接触后的回收必须把重心带回下一记的起点。',
  '11. 受击方要有反应（治木讷）：每次被打中都要同时写身体反应和面部反应——下颌被打偏、眼睛眯起或瞪大、嘴张开吐气、汗从下巴甩出。只写「摇晃」「痛苦」而不写脸和呼吸的镜头算未完成。挨打的人不是靶子，是有表情的活人。',
  '12. 镜头必须跟着动作走（治幅度看不见）：连续打斗段的机位用跟拍、横移、推拉或环绕，让画面里有位移参照；固定机位只留给开场的短暂对峙和结尾的结果镜头。固定机位下再大的动作也拍不出幅度。',
  '13. 连贯性要写进每一镜正文（治连贯性差）：每一行分镜开头必须先写清本镜起始时两人各自的姿态、朝向、距离和动势（即上一镜结束时的状态），并明确本镜从「延续上一个动作的动势」开始，而不是重新回到中立站姿收势再起下一击。切镜不是重置：切点前后两人的动作必须是同一次发力或同一次受力的延续。',
  '14. 招式名与物理动作成对写（治「毫无招式」与「招式名不物理」）：模型执行不了「抛拳」「挂拳」「插拳」「鞭拳」「挂压」这类没有物理内容的分类名，遇到不会就回退成直拳互殴。每记动作先写流派词汇域里的招式名（日字冲拳、迎面斩、夺枪锁腕…），紧接能拍出来的物理过程——起手位置、发力方向、运动轨迹、打击目标、身体后续。写「日字冲拳：拳头从腰侧直线冲出、拳面平直撞进对方胸口、肩线转动送出」，不要只写招式名，也不要只写「右臂挥出」而没有名称。手型词（桥手、虎爪、挂手）可以留，那是手的形状不是招式名；路线词（上路、中路、下路）要写出来。',
  '15. 换手与路线轮换（治同一手蓄力出拳）：一组连招内部（4–5 记）可以是同一只手、同一条线的连续短冲拳——这叫「压制中线」，是连绵不绝的来源；但同一组里每一记的起手位置、发力方向、接触点必须不同，不许回到同一个预备姿势重复同一记。组与组之间必须换手、换线、换高低。一方被搭开、挡开或躲开之后，下一记必须换手换线。每记都要写明用哪只手、打哪条线（上路打头面、中路打胸腹、下路打腰腿）。双方都可以进攻也可以防守，不偏袒任何一方，节奏密度照旧。',
  '16. 前手后手分工（治机械臂）：前手拳是刺击与试探，没有髋转、速度快、力度轻；后手拳是带全身转动的重击，写后手重击时必须带上「髋先转、肩再送、脚掌蹬地」。一镜里通常前手铺垫、后手发力；不要每记都用同一只手从同一个预备姿势起。',
  '17. 收拳回到不同护位（治木偶感）：每记打完后，那只手回到另一个护位（打完中路回到耳侧，打完下路收到胸前偏下），不是回到原来的预备姿势再出下一记。两只手的护位在镜头里要看得见地交替。',
  '18. 轨迹必须带形状（治「还是直拳」）：只写发力来源不够，「沿中路撞向胸口」仍是直线，模型会照直画。每记动作必须写出拳头的路线形状——上挑的弧线、斜向下劈、从外侧绕进来的勾、贴身平推、钻进来再拧出去；并在接触前最后三分之一处留一个方向转折（拳峰转向、腕子翻转）。禁止只写方向词加目标（打向、砸向、撞向）而不写轨迹形状。',
  '19. 机位要拍得到发力段（治发力不可见）：连续打斗段至少有一镜从腰胯高度或更低拍摄，让髋转、肩送、重心转移、脚步错动进入画面。胸口以上的机位拍不到发力来源，人物就会看起来只在挥手臂。',
  '20. 换手靠机位切换显出来（治换手看不见）：两只手在同一机位里交替会被拍成同一只手。换手出招时用正手位、侧身位、过肩位之间的切换，让观众看出这一记换的是哪一侧的手臂；左右两侧的出招不要都在正面同框完成。',
  '21. 腿法为主、拳法为辅（治「像拳击比赛」）：每一镜至少安排一记腿法，不得连续两镜全是拳；整场打斗里腿法接触要占到一半左右，拳只占三成左右。腿法用得多、拳用来近身快打和封挡。正蹬、侧蹬、后摆、后扫、下劈、点踢、后踹、上撩挑这些腿法脚掌路径清楚、模型画得出来，要优先使用；不要整场都是拳对拳。（流派为兵器、太极或咏春等手法体系、缠抱、地面或能力型时，本条的腿法配额让路于打斗体系的流派词汇域，不得为凑配额插入与流派不符的腿法。）',
  '22. 腿法变式轮换（治单调；仅当本场确有腿法）：不得连续两记用同一种腿法，同一镜里要出现两种以上不同腿法。每种腿法都要写出脚掌的运动轨迹和目标：正蹬是脚掌正对推出，侧蹬是侧身把腿横着踹出去，后摆是转身背对把腿向后上方摆出，下劈是脚掌自上而下劈落，点踢是脚尖快速前戳。',
  '23. 连招用「接」「借」串成一条链（治招式套路）：一组连招里每一步都要写明接的是哪一步、借的是哪股力——「借上一脚落地紧接后摆」「接对手下落时补一脚」「借重心前倾顺势扫腿」。不要把几次出手写成互不相关的独立动作。',
  '24. 抓对方的失衡窗口出手（治速度感）：优先在对手失去平衡、下落、落地、格挡后重心前倾、收腿护脸的瞬间出脚或出拳。写明「在对手下落过程中快速补一脚」「对手落地未稳时立刻扫腿」。',
  '25. 至少一记跳跃型腿法（治观赏性）：腾空后旋踢、腾空侧踢、跳膝这类招式自带起跳、腾空、旋转，观赏性和力量感最强，一场对打里至少安排一记，并写明起跳、腾空高度、旋转方向和落点。（兵器、缠抱、地面或能力型打斗不适用；不因凑配额插入腾空动作。）',
  '26. 防守不能只是双手架住（治只招架不还手）：防守必须带身体动作——缩头、侧滑、后仰、转身卸力、屈膝下沉、贴地滚肩。手架住的同时身体一定要动，不许出现「双手举在胸前一动不动」的防守。',
  '27. 每一镜都要写明架势（治没气势）：开镜先写清两人的站法与手型位置——双脚成什么步、双手在身前什么高度、膝盖朝哪边夹、重心落在哪条腿。咏春式的架势要写成「双脚成二字步、双手钳在身前、双膝内扣、脚掌像钳子一样抓紧地面」，因为架势是力量感的静态前提，也是模型唯一能画准的力量线索。',
  '28. 打击目标优先选要害（治蛮力感）：出手优先指向眼睛、太阳穴、喉咙、裆部、肋骨、膝窝、后颈。写得越准、越小力越显专业；不要让所有人都靠抡大拳硬拼。',
  '29. 移动中反击、不靠停顿换挡（治连绵不绝）：反击必须发生在侧闪、转身、换步、下潜的过程中，不能站定不动地打；单发重击只是动作链里的换挡，击完不停手，直接接下一记，呼吸靠重心和镜头变化表达，不靠人物停下来喘气。',
  '',
  '出稿前逐条自检，任何一条不满足就重写这一镜：',
  '（1）这一镜有没有一记腿法？没有就改成腿法（正蹬/侧蹬/后扫/下劈/点踢/后摆/后踹/腾空后旋踢）。',
  '（2）这一镜里有没有「抛拳/挂拳/插拳/鞭拳/挂压」这类招式名？有就改写成能拍出来的物理动作。',
  '（3）这一镜的拳是不是全从同一个预备姿势出？是就换手、换路线（上路/中路/下路）。',
  '（4）这一镜的动作是不是写成平铺叙述？是就改成「接…借…接…」的链条，每一步借哪股力。',
  '（5）这一镜的接触够不够？10 秒全片至少 9 记接触，每镜 2–4 记；动作之间没有停顿。',
  '（6）这两个人是站着互殴，还是各自有架势、有重心、有位移？后者才算合格。',
  '（7）这一镜的景别装得下这镜的动作吗？有腿法、跨步或两人同时出招，却写成特写或胸口以上的近景，就是废镜，必须改成全身或膝上景别再并回去。',
  '合格示例（照这个密度和写法写，不要比它稀）：「槿右脚蹬地侧蹬Sena腰侧，Sena沉髋卸力并后撤半步，槿落地不收腿、髋一转接右腿后摆扫Sena下盘，Sena起跳避开、落地时左掌按向槿肩头，槿侧身卸开。」',
  '30. 先控后打（治没有套路）：每一组连招先控制再攻击——先用前一手控制住对方（抓腕、扣手、压住小臂、勾住来臂、缠住手腕、破开对方护在中线的手臂），再从控制里把力打出去。写「先扣住对方右手腕，顺势一记直拳顶进肋下」，不要写两个人隔空各打各的。',
  '31. 距离与景别配对（治隔空互殴与拍不到）：每一镜先写清两人这一刻的实际距离，再按距离选景别——相距两米用固定机位或中景全身；一臂以内用横移或环绕跟拍，两人全身与接触点同在画面里；贴身缠斗可用手持推近，但不得切到胸口以上。不许拉开两米外远距离对轰，也不许用特写去拍一臂以内的对拆。',
  '32. 景别必须容得下这镜的动作范围（治动作跑出画外）：只要这一镜里有腿法、跨步位移、或两人同时出招，取景就必须覆盖两人全身或至少膝盖以上，禁止用特写或胸口以上的近景拍这类镜头。特写只能作为同一镜里接触瞬间的短瞬插入（不超过 0.6 秒），不得独占一行分镜，也不得作为独立机位存在。判断标准是取景框能不能装下你写的那条运动轨迹：写后摆腿扫肩颈，却把镜头框在小臂与腰胯之间，这一镜就是废镜。',
  '实测依据（#797 四版同流程产出，用户按可看度排序）：第 3 版大幅动作 1 个 / 接触 14 次（比值 0.07）、第 4 版 5/16（0.31）、第 5 版 8/17（0.47）、第 6 版 7/11（0.64）——比值越高，成片里被静默丢掉的动作越多。第 5 版写了后摆腿扫肩颈、扣腕、膝窝正蹬，成片只剩上半身缠斗；第 6 版写了日字冲拳、虎尾脚、姜指掌、双撞拳、侧踹腿，实际只打出两三次。写进去但没发生的动作，等于没有，还会把已经发生的动作挤掉。',
  '33. 必须用招式词库（治没套路）：每一镜至少包含 2 个不同招式：优先取打斗体系的流派表，其次取本文件的招式词库；一组连招从同一流派里挑 2–4 个不同招式，按「控制 → 反击 → 变招」串起来。同一镜里不许重复同一个招式，不许整镜都用同一种拳。招式名后面必须跟它的物理写法（照抄词库那一行），只写名字等于没写。连续两记不许同一高度，高低位必须变招。',
].join('\n');

/**
 * 实拍动作模块：从真人动作片的动作编排里抄出来的身体动作，供分镜师照抄。
 *
 * 为什么要单独一层：50 条模板写的是「勾击 / 反关节下压 / 内力气浪」，那是动画与武侠的表达。
 * 实拍模型照抄这些词会拍成平直、均匀、没有重量的机关枪连拳——#774 v7 就是这样。
 * 真人动作片的力量感来自抡臂、格挡、抓腕、横飞这几个模块的组合，而不是打击密度。
 */
export interface CombatActionModule {
  id: string;
  /** 谁做这个动作。 */
  who: 'attacker' | 'defender' | 'both';
  name: string;
  action: string;
}

export const COMBAT_LIVE_ACTION_MODULES: readonly CombatActionModule[] = [
  {
    id: 'swing',
    who: 'attacker',
    name: '抡臂挥击',
    action:
      '大臂带小臂抡圆，肩膀跟着转，拳从侧上方划弧线砸向对方颧骨或太阳穴；带明显的运动模糊，落点有重量——不是直着捅出去的直拳。',
  },
  {
    id: 'block',
    who: 'defender',
    name: '格挡缩头',
    action:
      '挨打时双臂抬起格挡、头缩进肩窝，前臂被砸到脸侧；被挡开后整个人踉跄后退两步。挨打的人不是站着不动挨打。',
  },
  {
    id: 'grapple',
    who: 'both',
    name: '抓腕控制',
    action:
      '一方抓住对方的手腕或领口反拧、推肩，把对方的输出打断；控制动作天然带停顿，是连击之间的呼吸点。',
  },
  {
    id: 'fly',
    who: 'defender',
    name: '横飞穿越',
    action:
      '被重击后整个人腾空横着飞过镜头前景，肩背先撞到东西上，再落地后背砸地——不是原地滑倒。',
  },
];

export const COMBAT_LIVE_ACTION_POLICY = [
  '实拍动作模块（优先于上面的 50 条样本里的招式说法；那是动画/武侠表达，实拍要落在身体上）：',
  '每镜从这四个模块里挑 1–2 个写进镜头正文：抡臂挥击 / 格挡缩头 / 抓腕控制 / 横飞穿越。',
  '主动方要有抡臂或抓腕控制，不能只写平直的直拳；挨打方要有格挡或横飞，不能只会站着后退。',
  '这四个模块不是四个都要用：一段 10 秒的打斗通常用「抡臂 + 格挡」两次，「抓腕控制」一次作为换挡，「横飞」留给终结那一记。',
].join('\n');

/** 实拍动作模块块：规则 + 4 个模块。约 400 字符，直接进分镜师。 */
export function buildCombatLiveActionBlock(): string {
  return [
    COMBAT_LIVE_ACTION_POLICY,
    ...COMBAT_LIVE_ACTION_MODULES.map(
      (m) => `${m.id}. ${m.name}（${m.who === 'attacker' ? '主动方' : m.who === 'defender' ? '挨打方' : '双方'}）：${m.action}`,
    ),
  ].join('\n');
}

/**
 * 招式词库：从真人动作片的逐招拆解里抄下来的能拍出来的招式。
 *
 * 为什么要有这个库：光给规则（换手、发力、轨迹形状）只能让动作"对"，给不出"套路"。
 * 没有词库时模型只能从"直拳/出拳"里挑，于是整场都是同一种动作。
 * 每条都带 lane（高低）和 physical（必须写进提示词的物理写法），
 * 让分镜师能像挑装备一样挑招式、串成组，而不是自由发挥成直拳互殴。
 */
export interface CombatMove {
  id: string;
  name: string;
  kind: 'punch' | 'palm' | 'kick' | 'control' | 'guard' | 'stance';
  /** 打击高度，用来强制高低变招。 */
  lane: 'high' | 'mid' | 'low' | 'full';
  physical: string;
}

export const COMBAT_MOVE_LIBRARY: readonly CombatMove[] = [
  // —— 咏春：控制与破中门 ——
  {
    id: 'chan-gouqiao',
    name: '勾桥',
    kind: 'control',
    lane: 'high',
    physical: '前臂向内一勾，缠住对方挥来的手臂并把它带向自己身侧',
  },
  {
    id: 'chan-tanshou',
    name: '摊手',
    kind: 'control',
    lane: 'mid',
    physical: '前手掌心向下向外一摊，把对方来臂压到外侧，同时身体跟着前压',
  },
  {
    id: 'chan-biaozhi',
    name: '标指',
    kind: 'control',
    lane: 'high',
    physical: '食指与中指并拢如枪，手臂伸直直戳对方咽喉或眼窝，肩线跟着送出',
  },
  {
    id: 'chan-fuhu',
    name: '伏虎手',
    kind: 'control',
    lane: 'mid',
    physical: '手腕下扣成勾形，勾住对方来臂往下一带，把对方的攻势压低',
  },
  {
    id: 'chan-lanshou',
    name: '拦手',
    kind: 'control',
    lane: 'mid',
    physical: '手背向外横拦对方前臂，拦的同时另一只手已经换到出招位置',
  },
  {
    id: 'chan-chenqiao',
    name: '沉桥',
    kind: 'control',
    lane: 'high',
    physical: '前臂向下沉压，把对方从上往下的重击压到身侧并卸掉',
  },
  {
    id: 'chan-gaobaishou',
    name: '高榜首',
    kind: 'guard',
    lane: 'high',
    physical: '上侧手在面前屈成弧形，护住额头与面门，手肘夹紧不外张',
  },
  {
    id: 'chan-fushou',
    name: '扶手',
    kind: 'guard',
    lane: 'mid',
    physical: '下侧手横在腹前护住中盘，手腕内扣，肘尖朝下',
  },
  {
    id: 'chan-eryangma',
    name: '二字钳羊马',
    kind: 'stance',
    lane: 'full',
    physical: '双脚横向分开成二字步、双手钳在身前、双膝内扣、脚掌像钳子一样抓紧地面，上身前倾',
  },
  // —— 咏春：拳与掌 ——
  {
    id: 'chan-rizi',
    name: '日字冲拳',
    kind: 'punch',
    lane: 'mid',
    physical: '拳头握紧如日字形，拳面平直，从腰侧直线冲对方胸口，肩线转动送出',
  },
  {
    id: 'chan-shangchong',
    name: '上冲拳',
    kind: 'punch',
    lane: 'high',
    physical: '拳自下向上冲对方下颌，前脚跟进，重心整体上提',
  },
  {
    id: 'chan-fengyan',
    name: '凤眼锤',
    kind: 'punch',
    lane: 'high',
    physical: '拳眼突起成钩形，从对方外侧斜着砸向颧骨，带腕部翻转',
  },
  {
    id: 'chan-chuanxin',
    name: '穿心锤',
    kind: 'punch',
    lane: 'mid',
    physical: '整条手臂像枪一样直送出去，穿向对方心口，髋先转、肩再送',
  },
  {
    id: 'chan-shuangfeng',
    name: '双峰贯耳',
    kind: 'punch',
    lane: 'high',
    physical: '双手同时从两侧向内击向对方双耳，两臂对称',
  },
  {
    id: 'chan-dizhuang',
    name: '底撞锤',
    kind: 'punch',
    lane: 'low',
    physical: '拳自下向上撞进对方腹部，身体压低，重心下沉',
  },
  {
    id: 'chan-gongshuangtui',
    name: '弓步双推掌',
    kind: 'palm',
    lane: 'mid',
    physical: '前腿弓步压低，双掌从胸前平行推出，掌根发力，推到对方胸口',
  },
  {
    id: 'chan-lianhuanzhang',
    name: '连环掌',
    kind: 'palm',
    lane: 'mid',
    physical: '一手向下摊开对方来臂，另一手同时从另一侧掌根打进去，防御和反打同时发生',
  },
  // —— 白眉：硬爪与擒压 ——
  {
    id: 'bai-yingzhua',
    name: '硬爪',
    kind: 'control',
    lane: 'high',
    physical: '五指张开成爪形、指节微屈，整只手从对方手臂外侧抓进去',
  },
  {
    id: 'bai-chuanxinzhua',
    name: '穿心爪',
    kind: 'control',
    lane: 'mid',
    physical: '爪形手直抓对方心口与衣襟，抓住后顺势下扯',
  },
  {
    id: 'bai-qinwan',
    name: '起手擒腕扣桥',
    kind: 'control',
    lane: 'mid',
    physical: '一上来先擒住对方手腕外侧，再用另一只手扣住对方的前臂桥手',
  },
  {
    id: 'bai-kouwan',
    name: '扣腕擒拿',
    kind: 'control',
    lane: 'mid',
    physical: '扣住对方手腕反拧，把对方的手臂别到身后，顺势向后拉',
  },
  // —— 腿法：罗芙洛与黄仁植那一套 ——
  {
    id: 'kick-zhengdeng',
    name: '正蹬',
    kind: 'kick',
    lane: 'mid',
    physical: '支撑腿蹬地，另一条腿屈膝提起、脚掌正对目标直线蹬出，髋部正对',
  },
  {
    id: 'kick-cedeng',
    name: '侧蹬',
    kind: 'kick',
    lane: 'high',
    physical: '身体侧转，髋部外展，用脚掌外侧横着踹向对方腰侧',
  },
  {
    id: 'kick-zhuanshen',
    name: '转身后蹬腿',
    kind: 'kick',
    lane: 'high',
    physical: '转身背对对手，用脚跟向后上方蹬出，落地时已经换向',
  },
  {
    id: 'kick-gaosao',
    name: '高扫腿',
    kind: 'kick',
    lane: 'high',
    physical: '支撑腿转髋，腿从侧面划一道高弧线扫向对方头肩',
  },
  {
    id: 'kick-housao',
    name: '转身后摆腿',
    kind: 'kick',
    lane: 'high',
    physical: '转身背对，腿向后上方摆出，扫的是对方下盘或腰背',
  },
  {
    id: 'kick-xiapi',
    name: '下劈腿',
    kind: 'kick',
    lane: 'high',
    physical: '提膝后脚掌自上而下劈落，像斧子一样砍向对方肩颈',
  },
  {
    id: 'kick-tikou',
    name: '提膝勾脚',
    kind: 'kick',
    lane: 'low',
    physical: '提膝的同时脚尖下勾，勾住对方要撤的脚踝',
  },
  {
    id: 'kick-dijiao',
    name: '贴地低扫',
    kind: 'kick',
    lane: 'low',
    physical: '支撑腿屈得很低，腿贴地横扫对方小腿与脚踝',
  },
  {
    id: 'kick-tengkong',
    name: '腾空后旋踢',
    kind: 'kick',
    lane: 'high',
    physical: '蹬地起跳、离地、转身、腿向后旋出，脚尖朝对方胸口',
  },
  // —— 虎形拳（虎鹤双形）：爪、砸、翻 ——
  {
    id: 'hu-menghutanzhua',
    name: '猛虎探爪',
    kind: 'control',
    lane: 'high',
    physical: '身体前压成探身状，五指张开成爪形从下往上抓向对方面门',
  },
  {
    id: 'hu-ehunpu',
    name: '饿虎扑食',
    kind: 'control',
    lane: 'full',
    physical: '双脚蹬地整个人扑向前方，双爪同时张开直扑对方胸腹',
  },
  {
    id: 'hu-menghutuxia',
    name: '猛虎下山',
    kind: 'control',
    lane: 'mid',
    physical: '左右手连环扑抓，左右交替，一次比一次更贴身',
  },
  {
    id: 'hu-heihutaoxin',
    name: '黑虎掏心',
    kind: 'control',
    lane: 'mid',
    physical: '单爪成直线穿过对方双臂，直取心口',
  },
  {
    id: 'hu-huazhafenghou',
    name: '虎爪封喉',
    kind: 'control',
    lane: 'high',
    physical: '爪形手从下方绕上来，五指收拢扣住对方咽喉',
  },
  {
    id: 'hu-huweishaoshen',
    name: '虎尾扫身',
    kind: 'control',
    lane: 'mid',
    physical: '转身反手，用爪背由后向前撩向对方腰腹，防的是背后偷袭',
  },
  {
    id: 'hu-luohanshailin',
    name: '罗汉晒狮',
    kind: 'punch',
    lane: 'full',
    physical: '中门硬冲，双拳一上一下交替砸进对方怀里',
  },
  {
    id: 'hu-qiangziquan',
    name: '枪子拳穿喉',
    kind: 'punch',
    lane: 'high',
    physical: '拳像枪尖一样直直送出，扎向对方咽喉',
  },
  {
    id: 'hu-fudangshan',
    name: '伏虎挡山',
    kind: 'guard',
    lane: 'high',
    physical: '双爪上架在面前，像挡山一样护住头面',
  },
  {
    id: 'hu-fudunganshan',
    name: '伏虎蹲山',
    kind: 'stance',
    lane: 'full',
    physical: '屈膝沉胯扎成低架，双手护在中线，重心压到最低',
  },
  {
    id: 'hu-chenshouyama',
    name: '沉肩压马',
    kind: 'stance',
    lane: 'full',
    physical: '肩膀沉着往下压，把对方的拳压到身侧，同时前脚顶住对方的脚',
  },
  // —— 班卡苏拉（印尼魔术）：贴身短打、关节技 ——
  {
    id: 'pan-lianhuanzuanquan',
    name: '连环钻拳',
    kind: 'punch',
    lane: 'mid',
    physical: '连续短冲拳压着对方中线打，一记接一记往里钻，每记的接触点往里挪',
  },
  {
    id: 'pan-qiangchongquan',
    name: '蓄力冲拳',
    kind: 'punch',
    lane: 'mid',
    physical: '先沉肩收肘蓄力，随即脚掌蹬地整条手臂冲出去',
  },
  {
    id: 'pan-zhuangchong',
    name: '蓄力砸拳',
    kind: 'punch',
    lane: 'high',
    physical: '抡起手臂自上而下砸落，肩背绷紧，砸完顺势转身',
  },
  {
    id: 'pan-shuangtui',
    name: '蓄力双推掌',
    kind: 'palm',
    lane: 'mid',
    physical: '双掌叠在腹前蓄力，然后一齐平推出去',
  },
  {
    id: 'pan-fanquanzhuan',
    name: '反关节卸臂',
    kind: 'control',
    lane: 'mid',
    physical: '抓住手腕后向外一别，把对方肘关节别到超出角度',
  },
  {
    id: 'pan-qinwanlingbi',
    name: '擒腕拿肘',
    kind: 'control',
    lane: 'mid',
    physical: '一手擒住对方手腕，另一手压住其肘部，锁住整条手臂',
  },
  {
    id: 'pan-ningzhuansweitui',
    name: '拧身摆推肘',
    kind: 'punch',
    lane: 'high',
    physical: '拧腰转身，用肘尖横着撞向对方胸口',
  },
  {
    id: 'pan-manniuchongzhuang',
    name: '蛮牛冲撞',
    kind: 'control',
    lane: 'full',
    physical: '低头缩肩整个人像牛一样撞进对方怀里，把人撞翻',
  },
  {
    id: 'pan-jutoufanshuai',
    name: '举头翻摔',
    kind: 'control',
    lane: 'full',
    physical: '一手托住对方下巴一手抓领口，把人举起来掀翻在地',
  },
  {
    id: 'pan-feishenbazui',
    name: '飞身砸肘',
    kind: 'punch',
    lane: 'high',
    physical: '腾身跃起，用肘部自上而下砸向对方肩颈',
  },
  {
    id: 'pan-shuanglongchuhai',
    name: '双龙出海',
    kind: 'punch',
    lane: 'full',
    physical: '双臂同时由两侧向中间合击，像两条龙夹向对方胸口',
  },
  {
    id: 'pan-zhuawanqianla',
    name: '抓腕前拉',
    kind: 'control',
    lane: 'mid',
    physical: '抓住对方手腕猛地往自己身前拉，把人整个拽失衡',
  },
  {
    id: 'pan-tuzidengying',
    name: '兔子蹬鹰',
    kind: 'kick',
    lane: 'mid',
    physical: '被抓住时用脚从下往上蹬对方胸口，借力脱身',
  },
];

const MOVE_KIND_LABEL: Record<CombatMove['kind'], string> = {
  punch: '拳',
  palm: '掌',
  kick: '腿',
  control: '控制',
  guard: '架势手型',
  stance: '架势',
};

const MOVE_LANE_LABEL: Record<CombatMove['lane'], string> = {
  high: '高位',
  mid: '中路',
  low: '低位',
  full: '全身',
};

/**
 * 招式词库块：分门别类列出招式 + 物理写法 + 高低。
 * 约 1800 字符。分镜师从这里挑 2–4 个不同的招式串成一组连招。
 */
export function buildCombatMoveLibraryBlock(): string {
  const groups: { kind: CombatMove['kind']; title: string }[] = [
    { kind: 'control', title: '控制（先控后打的前半段）' },
    { kind: 'guard', title: '架势与护手' },
    { kind: 'stance', title: '架势' },
    { kind: 'punch', title: '拳' },
    { kind: 'palm', title: '掌' },
    { kind: 'kick', title: '腿法' },
  ];
  const lines: string[] = [
    '招式词库（从真人动作片逐招拆解里抄下来的，能拍出来的招式；每条给的是必须写进正文的物理写法）：',
    '用法：每组连招从库里挑 2–4 个**不同**招式，按「控制 → 反击 → 变招」串起来；同一镜里不许重复同一个招式；挑完把它的物理写法写进正文，不要只写招式名字。',
    '高低要变招：连续两记不能都在同一高度（高位打头面 → 低位打腰腿 → 高位），这是真人动作片和模型默认互殴的区别。',
  ];
  for (const g of groups) {
    const moves = COMBAT_MOVE_LIBRARY.filter((m) => m.kind === g.kind);
    if (!moves.length) continue;
    lines.push(`【${g.title}】`);
    for (const m of moves) {
      lines.push(
        `- ${m.name}（${MOVE_KIND_LABEL[m.kind]}·${MOVE_LANE_LABEL[m.lane]}）：${m.physical}`,
      );
    }
  }
  return lines.join('\n');
}

