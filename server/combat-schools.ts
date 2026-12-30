/**
 * 打斗体系层：流派词汇域 + 五阶段物理 + 15 秒骨架。
 *
 * 与另外两层的关系：
 * - `combat-craft.ts` 是**规则**（时间预算、连续性账本、受力几何、收尾纪律）；
 * - `combat-shot-templates.ts` 是**样本**（50 式景别/机位/运镜、实拍动作模块、招式物理写法）；
 * - 这里是**词汇域与动作成立条件**：这一场按哪一派打、每记动作用什么词、五格填不满就不算动作、
 *   15 秒的五个区间各自承担什么。
 *
 * 为什么三层不能合并：样本给"长什么样"，规则给"放不放得下"，词汇域给"这是哪一派的打"。
 * 缺第三层时，咏春、苗刀、机甲都会被写成同一套直拳互殴——#774 系列的实测翻车就是这个词
 * 汇缺失，而不是规则不足。
 *
 * 冲突优先级：本层的流派与五阶段优先于 50 式样本的招式说法、腿法配额和"不许写招式名"。
 * 样本仍可借景别、机位、运镜与场景反馈三层，但不得借它的招式与受力。
 *
 * 只进分镜师的打斗分支（`h3-shot-plan.ts`），不追加给写手，也不进官方 Context-IR 输入。
 */

/** 动作载体：先定载体，再选流派。双方载体不同时不得写成同一套招式。 */
export type CombatCarrier = 'unarmed' | 'blade' | 'polearm' | 'flexible' | 'firearm' | 'power';

export const COMBAT_CARRIER_LABELS: Record<CombatCarrier, string> = {
  unarmed: '徒手',
  blade: '短兵',
  polearm: '长兵',
  flexible: '软兵',
  firearm: '火器',
  power: '能力/机械',
};

export interface CombatSchool {
  id: string;
  name: string;
  carrier: CombatCarrier;
  /** 招式词汇域：分镜只能从这里取词，不临时生造流派术语。 */
  moves: readonly string[];
  /** 发力链：力量从哪一节发出、经哪条链传导。 */
  power: string;
  /** 接触与受力的物理反馈。 */
  contact: string;
  /** 15 秒结构里的定位：连击段主力 / 逆转 / 终结 / 位移段。 */
  use: string;
  /** 徒手方可以合法接触的非锋利部位；只有兵器条目才有。 */
  safeContact?: string;
}

export const COMBAT_SCHOOLS: readonly CombatSchool[] = [
  {
    id: 'wing-chun',
    name: '咏春',
    carrier: 'unarmed',
    moves: ['日字冲拳', '摊手', '膀手', '拍手', '寸拳', '肘底锤', '低位横踢', '提膝'],
    power: '转马带腰，贴身后十厘米内寸劲爆发',
    contact: '桥手贴黏、连消带打同拍成立，对方护架被压回中线',
    use: '连击段主力；终结改肘、膝或摔，不用远距飞踢',
  },
  {
    id: 'baji',
    name: '八极',
    carrier: 'unarmed',
    moves: ['顶肘', '贴身靠', '撑锤', '铁山靠', '震脚', '虎扑'],
    power: '蹬地沉胯撞肩，力走直线整劲',
    contact: '肩肘胯整体撞入，地面震脚同步，对方整段位移',
    use: '第一次逆转与终结一拍；连续两次必须换攻击线',
  },
  {
    id: 'taiji',
    name: '太极',
    carrier: 'unarmed',
    moves: ['揽雀尾', '云手', '单鞭', '搬拦捶', '转身蹬脚', '玉女穿梭'],
    power: '弧形引化后借对方前冲反送',
    contact: '先贴、引、卸，再在同一接触点反转；对方重心越过支撑面自失',
    use: '卸力→借力→反击三段式；弧线必须在运动中完成',
  },
  {
    id: 'xingyi',
    name: '形意',
    carrier: 'unarmed',
    moves: ['劈拳', '崩拳', '钻拳', '炮拳', '横拳', '三体式'],
    power: '后腿蹬、前脚进，一步一拳',
    contact: '拳到脚到、冲击沿直线贯穿，对方护架中段失守',
    use: '抢攻段压迫；直线超过三拍必须插入变线或侧移',
  },
  {
    id: 'tongbei',
    name: '通背',
    carrier: 'unarmed',
    moves: ['摔掌', '拍掌', '穿掌', '劈掌', '撩掌'],
    power: '腰胯带动整条手臂如鞭梢甩出',
    contact: '掌背或掌根抽击，速度快于位移，护架被抽开',
    use: '中距离交替攻防；长桥抽击后必须收臂或换线',
  },
  {
    id: 'boxing',
    name: '拳击',
    carrier: 'unarmed',
    moves: ['刺拳', '直拳', '勾拳', '上勾拳', '摇闪', '滑步'],
    power: '后脚蹬地→转髋→送肩，拳走最短线',
    contact: '拳峰命中、护具或衣料瞬间凹陷，头部偏转、脚步后撤',
    use: '抢攻与终结都成立；无步法移动的原地互殴算失败',
  },
  {
    id: 'muay-thai',
    name: '泰拳',
    carrier: 'unarmed',
    moves: ['扫腿', '低扫', '内门膝', '横肘', '抱颈膝撞', '提膝防御'],
    power: '支撑腿轴转、髋部甩出，胫骨为刃',
    contact: '胫骨或肘尖命中闷响，对方支撑脚离位',
    use: '中段高强度交换；抱缠只留一两拍，随后分开或摔投',
  },
  {
    id: 'shaolin',
    name: '少林长拳',
    carrier: 'unarmed',
    moves: ['弓步冲拳', '扫腿', '腾空飞脚', '旋风脚', '扑步穿掌'],
    power: '长距离助跑或抡臂甩出，力从肩背贯到掌脚',
    contact: '大开面的劈、扫、踹，对方被大幅击退、线路拉开',
    use: '空间开阔的位移段；腾空动作一支片最多两次',
  },
  {
    id: 'dao',
    name: '单刀',
    carrier: 'blade',
    moves: ['劈刀', '砍刀', '撩刀', '缠头裹脑', '回身斩'],
    power: '转腰送肩，刀走立圆',
    contact: '刃口切入、木屑或衣料飞散、金属摩擦声',
    use: '斜向劈斩构成主攻击线；每次劈落后回收慢半拍，这是切入窗口',
    safeContact: '刀背、护手、刀柄',
  },
  {
    id: 'qiang',
    name: '长枪',
    carrier: 'polearm',
    moves: ['拦枪', '拿枪', '扎枪', '崩枪', '挑枪'],
    power: '后手送、前手控、腰马合一',
    contact: '尖端贯穿、沿枪线推退，刺出后回收最慢',
    use: '全程距离优势，逼对手必须切入；刺空后的回收是全片最合理的逆转点',
    safeContact: '枪杆中段',
  },
  {
    id: 'miaodao',
    name: '苗刀',
    carrier: 'blade',
    moves: ['腰斩', '迎面斩', '下劈', '回身斩', '贴身刺'],
    power: '整身转、刀随身走，双手长刃',
    contact: '重劈使目标塌陷或弹开，碎片沿力线飞散',
    use: '终结一击的最佳载体；终结前必须留下一处可读空档',
    safeContact: '刀镡、刀柄',
  },
  {
    id: 'nunchaku',
    name: '双截棍',
    carrier: 'flexible',
    moves: ['抡甩', '横向抽打', '过肩绕击', '腋下穿棍', '身后接棍'],
    power: '腕部甩动、二次加速，末端速度最高',
    contact: '抽击使手腕震麻或兵器脱手，接棍必须真实接住',
    use: '节奏变化与甩—缠—抽三拍；每支片一次收节或甩开变距',
    safeContact: '链节',
  },
  {
    id: 'gun-fu',
    name: 'Gun-Fu',
    carrier: 'firearm',
    moves: ['抬手射击', '滑步单手射击', '夺枪锁腕', '过肩摔接抢射', '战术换弹'],
    power: '枪口方向始终可读，后坐与换弹写清',
    contact: '弹道、跳弹、掩体结果必须明确，命中写具体部位',
    use: '抢攻与换位；每支片最多一次夺枪或换弹，且要交代弹匣去向',
    safeContact: '枪管、握把（避开扳机与枪口）',
  },
  {
    id: 'mecha',
    name: '机甲/巨物',
    carrier: 'power',
    moves: ['推进器加速', '机械臂抓握', '炮口指向', '关节液压迟滞', '制动喷口'],
    power: '启动慢、停止慢、转向有惯性',
    contact: '按材质破坏：金属凹陷、混凝土塌陷、玻璃碎裂方向',
    use: '每一击写启动—加速—命中—制动四拍，命中后不得瞬间复位',
  },
  // —— 南拳：旧词库里的控制系招式与用户脚本里最常见的两种拳种 ——
  {
    id: 'hung-gar',
    name: '洪拳',
    carrier: 'unarmed',
    moves: ['桥手压打', '虎爪截脉', '十字冲拳', '双撞拳', '耕手拨打', '虎尾脚', '沉桥'],
    power: '马步沉稳、桥手走直，拳从肩井送出，腰马贯通',
    contact: '桥手硬接硬进、爪扣住即下扯，接触带闷响，对方重心被带偏',
    use: '短桥近身压制；桥手与爪交替，不写腾空与花腿',
  },
  {
    id: 'choy-li-fut',
    name: '蔡李佛',
    carrier: 'unarmed',
    moves: ['转马挂拳', '抛拳', '插拳', '鞭拳', '穿心捶', '姜指掌', '低扫腿', '侧踹腿'],
    power: '转马换步带动躯干，拳自下而上或斜下切入',
    contact: '挂、抛、插、鞭四种弧线交替，接触前三分之一翻腕',
    use: '连击段换线主力，拳腿混合；转马必须真的转髋换向',
  },
  {
    id: 'bak-mei',
    name: '白眉',
    carrier: 'unarmed',
    moves: ['硬爪', '穿心爪', '擒腕', '扣手', '寸劲拳', '桥压'],
    power: '短促寸劲、指节承力，身法与手同步压入',
    contact: '爪扣住即下扯或内拧，对方手臂被带动，肩线被打散',
    use: '控制段与终结前的锁控；只写爪不写受力等于摆造型',
  },
  {
    id: 'tiger-crane',
    name: '虎鹤双形',
    carrier: 'unarmed',
    moves: ['虎爪', '鹤啄', '双击掌', '标指', '虎鹤双撞', '翻掌劈'],
    power: '一刚一巧：虎形沉肘、鹤形探手，两个节奏交替',
    contact: '虎爪扣压与鹤啄点刺形成力道对比，接触面积一小一大',
    use: '同一段里换力气与巧手；不写成单一刚猛',
  },
  {
    id: 'pencak-silat',
    name: '班卡苏拉',
    carrier: 'unarmed',
    moves: ['连环钻拳', '抢冲拳', '横扫腿', '旋踢', '擒腕', '剪刀腿摔', '扑倒缠斗'],
    power: '贴身短打，步法先切斜角，手脚同步',
    contact: '近身以关节锁、腕锁、摔投改变对方朝向',
    use: '斜角切入与摔投；每次接触写清谁的重心被破坏',
  },
  {
    id: 'kickboxing',
    name: '踢拳/自由搏击',
    carrier: 'unarmed',
    moves: ['刺拳', '直拳', '低扫', '高扫', '正蹬', '转身后摆', '膝撞'],
    power: '拳腿连击靠步法推进，转髋发力的腿法为主',
    contact: '胫骨接触带闷响、护架被震开，被扫的腿出现动作迟滞',
    use: '通用腿法载体；腿法只在本场需要时出现，不凑配额',
  },
];

/**
 * 五阶段：任何关键动作必须能填满这五格。
 * 填不满的动作只是姿态描述，不许进分镜正文。
 */
export interface CombatStage {
  stage: string;
  writes: string;
  fails: string;
}

export const COMBAT_PHYSICS_STAGES: readonly CombatStage[] = [
  { stage: '起始', writes: '支撑脚、重心位置、肌肉或机械预紧、兵器指向', fails: '“摆好姿势”' },
  { stage: '发力', writes: '力量从哪一节发出、经哪条链传导、速度如何变化', fails: '“快速出拳”' },
  { stage: '接触', writes: '打击点精确到身体部位或物件、接触面积、形变、声音材质', fails: '“打中对方”' },
  { stage: '受力', writes: '被击方偏转方向、离地、滑退、护架崩溃、呼吸中断', fails: '“对方后退”' },
  { stage: '结束', writes: '收势方向、回收延迟、下一动作的触发条件', fails: '“收招站定”' },
];

/** 15 秒五区间骨架：只给攻击线顺序与交接方式，招式从流派词汇域取。 */
export interface CombatBeatSkeleton {
  id: string;
  name: string;
  /** 适用载体。 */
  carriers: readonly CombatCarrier[];
  /** 五个区间各自的攻击线 + 交接要求。 */
  beats: readonly [string, string, string, string, string];
}

export const COMBAT_BEAT_SKELETONS: readonly CombatBeatSkeleton[] = [
  {
    id: 'close-unarmed',
    name: '贴身徒手',
    carriers: ['unarmed'],
    beats: [
      '抢中线：两记正线出拳被卸开，第三记擦过颊侧，护架被迫抬起',
      '贴身锁距：斜下压桥接膝部直上，撞中大腿外侧，对方下沉被压向墙柱',
      '逆转：横向拍击化开反击，竖向下砸落进护架缝，护架崩溃上身后仰',
      '封锁：绕至侧后四十五度，两拳命中肋侧、一拳擦墙，沿墙滑退',
      '终结：整身撞击接竖直下压，后背撞柱后落地，己方前冲半步未停',
    ],
  },
  {
    id: 'long-unarmed',
    name: '长桥徒手',
    carriers: ['unarmed', 'power'],
    beats: [
      '远程压迫：自上斜下劈掌，第一记被架、第二记抽中锁骨，后退两步',
      '变线：腾空或扑步转低位直穿，飞脚被侧闪、落地即穿掌命中腹侧',
      '逆转：由内向外拨开直拳，掌根落于耳侧，头部偏转撞碎环境物',
      '封锁：低位横扫逼跳，上撩掌在落地瞬间命中，膝盖触地',
      '终结：转身一百八十度直线蹬出，脚掌命中胸口，整体抛飞撞毁结构',
    ],
  },
  {
    id: 'inner',
    name: '内家听劲',
    carriers: ['unarmed'],
    beats: [
      '引化：接手后向外侧弧线引带，接触点持续贴黏不硬接，对方第一步踏空',
      '绕侧：走圈步绕至持械侧后，掌根贴击肩胛，攻击线被打断',
      '借力逆转：先横引再直线贯入，引力使其前倾，捶落在背肋',
      '封锁：上架转前探，架开来击、掌探喉侧，退入狭窄通道',
      '终结：引开护架后直线贯入胸腹中线，沿通道墙滑退坐倒',
    ],
  },
  {
    id: 'blade',
    name: '短兵/长兵',
    carriers: ['blade', 'polearm', 'flexible'],
    beats: [
      '抢攻：中线直线两次，第一刺被侧闪、第二刺擦臂，距离被压缩',
      '不利显现：被贴身或抓杆，转向迟滞、中门被顶开，靠尾端短打救场',
      '逆转：换握反打或转身回抽，尾端或刀背命中胸侧，重新拉开距离',
      '封锁：横扫封路转斜向穿刺，横扫逼跳、追刺命中落地腿侧',
      '终结：高举下砸命中肩背，地面塌陷，兵器因反震回弹',
    ],
  },
  {
    id: 'power',
    name: '能力/机械',
    carriers: ['power', 'firearm'],
    beats: [
      '成型与抢攻：起势或点火，第一击被结构卸开、地面开裂，碎片未落',
      '变线：侧切转水平横扫，命中装甲或护体气罩，裂纹扩散',
      '逆转：贴墙反蹬接局部强化直击，命中关节或接缝，能量外溢',
      '封锁：压缩活动区域，两次命中一次擦过，退入坍塌区',
      '终结：全部输出从真实方向贯入薄弱处，失去支撑塌落，余波持续到最后一帧',
    ],
  },
];

/**
 * 本层与旧层的冲突裁决。必须和样本一起给，否则模型会同时服从两套互斥的要求
 * （腿法过半、不许写招式名），把流派差异抹平成直拳互殴。
 */
export const COMBAT_SCHOOL_POLICY = [
  '打斗体系（优先于下面的候选样本与旧规则）：',
  '1. 先定载体：看参考图与用户声明，为每个主体选徒手 / 短兵 / 长兵 / 软兵 / 火器 / 能力之一。双方载体不同时不得写成同一套招式；徒手方对锋刃只写侧闪、切线、控非锋利部位、贴身或环境借力，不裸手硬接。',
  '2. 再定流派：从下表取招式名，名后必须紧跟物理写法（起手位置、发力方向、轨迹形状、打击目标、身体后续）。只写招式名不算完成；不写招式名也不算完整。',
  '3. 五阶段：每个关键动作写成 起始 → 发力 → 接触 → 受力 → 结束，接触点要具体到身体部位或物件。填不满五格的动作只是姿态，不许进正文；同一攻击线内的快速连击可共用受力与回收两拍。',
  '4. 结构：15 秒默认五区间（0—3 抢攻 / 3—6 变线 / 6—10 逆转 / 10—13 封锁 / 13—15 终结），≤10 秒用四段。每个区间末尾必须已经触发下一段动作；用户要求无停顿时不写蓄力、收势、站定或定格。',
  '5. 礼仪动作（抱拳礼、持械礼、立正亮相）只作运动中半步内的过渡，不作开场或结尾静止帧。',
  '6. 冲突让路：下表与五阶段优先于样本里的招式说法、腿法配额与“不许写招式名”。样本只借景别、机位、运镜与地面/空气/背景三层反馈，不借它的招式与受力。',
].join('\n');

/** 表格里的一行：名称｜载体｜招式｜发力｜接触｜定位。 */
export function formatCombatSchool(school: CombatSchool): string {
  const parts = [
    school.name,
    COMBAT_CARRIER_LABELS[school.carrier],
    school.moves.join('·'),
    school.power,
    school.contact,
    school.use,
  ];
  if (school.safeContact) parts.push(`可反制部位：${school.safeContact}`);
  return parts.join('｜');
}

export interface CombatSchoolSelection {
  limit?: number;
  carriers?: readonly CombatCarrier[];
  excludeIds?: readonly string[];
}

/** 确定性选取：同一段脚本重跑必须得到同一张表。 */
export function selectCombatSchools(selection: CombatSchoolSelection = {}): CombatSchool[] {
  const limit = Math.max(0, Math.floor(selection.limit ?? COMBAT_SCHOOLS.length));
  const exclude = new Set(selection.excludeIds || []);
  const carriers = selection.carriers?.length ? new Set(selection.carriers) : null;
  return COMBAT_SCHOOLS.filter(
    (school) => !exclude.has(school.id) && (!carriers || carriers.has(school.carrier)),
  ).slice(0, limit);
}

/**
 * 给分镜师的流派块：裁决规则 + 流派表 + 五阶段 + 五区间骨架。
 * 默认全表；控制在 6 KB 以内，超了先砍流派行，不砍五阶段与裁决规则。
 */
export function buildCombatSchoolBlock(selection: CombatSchoolSelection = {}): string {
  const schools = selectCombatSchools(selection);
  if (!schools.length) return '';
  const skeleton = COMBAT_BEAT_SKELETONS.map(
    (item) => `${item.name}：${item.beats.map((beat, index) => `${index + 1}) ${beat}`).join(' → ')}`,
  );
  return [
    COMBAT_SCHOOL_POLICY,
    '流派表（名称｜载体｜招式｜发力｜接触｜定位）：',
    ...schools.map(formatCombatSchool),
    `五阶段：${COMBAT_PHYSICS_STAGES.map((stage) => `${stage.stage}（${stage.writes}）`).join(' → ')}`,
    '五区间骨架（挑一条，招式换成上表的词）：',
    ...skeleton,
  ].join('\n');
}

export const COMBAT_SCHOOL_BLOCK_TARGET = 6000;

/**
 * 流派名与招式名也算打斗信号。
 *
 * 起因是 #797 v3 这类脚本：「以洪拳逼步，以蔡李佛应对，招式幅度大，出招快」——
 * 通篇没有「打、踢、击中、格挡」这些动词，旧信号计数只数到「洪拳」里那一个「拳」字，
 * 于是打斗门控不成立，流派块与样本都不会进分镜师。用招式词汇表自动生成这条正则，
 * 保证流派表扩容时信号词跟着走。
 */
export const COMBAT_SCHOOL_SIGNAL_PATTERN = new RegExp(
  [...new Set(COMBAT_SCHOOLS.flatMap((school) => [school.name, ...school.moves]))]
    .sort((a, b) => b.length - a.length)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
    .join('|'),
);
