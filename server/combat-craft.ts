/**
 * 战斗与动作工艺（craft）。
 *
 * 与 `scene-motion-policy.ts` 的分工：那边判断"这一段到底是不是打斗"，并划定打斗/
 * 非打斗各自的运动与镜头边界；这里是不随场景判断变化的**动作工艺**——时间预算、
 * 动作链、受力、连续性、特效与声音因果、转场、介质、收尾。
 *
 * 时间成本表是数据，不是散文：`ACTION_COSTS` 同时供提示词文本与
 * `h3-combat-timeline.ts` 的确定性检查使用，避免两处各写一份而漂移。
 */

export interface ActionCost {
  /** 英文动作名，直接进提示词。 */
  action: string;
  minSeconds: number;
  maxSeconds: number;
}

/**
 * 独立完整动作在实时速度下的粗略耗时参考，不是最小时长或平台参数。
 * 连击中的出拳、受力、回收可能衔接重叠，不得逐词计数或机械累加；用户指定速度优先。
 */
export const ACTION_COSTS: readonly ActionCost[] = [
  { action: 'expression or reaction beat, brief standoff micro-beat', minSeconds: 0.3, maxSeconds: 0.8 },
  { action: 'committed strike driven from the hip and shoulder, with weight shift and recovery', minSeconds: 0.8, maxSeconds: 1.3 },
  { action: 'single strike, slash, or shot including wind-up and recovery', minSeconds: 0.4, maxSeconds: 0.8 },
  { action: 'contact beat that also reads on the struck face — jaw, eyes and breath', minSeconds: 0.3, maxSeconds: 0.6 },
  { action: 'one strike with a step of approach', minSeconds: 1.0, maxSeconds: 1.5 },
  { action: 'one complete weapon exchange (attack, block, separate, reset)', minSeconds: 1.5, maxSeconds: 2.5 },
  { action: 'one feedback chain (block, deflect, evade, counter, or attack, divert, redirect, pursue)', minSeconds: 1.5, maxSeconds: 2.5 },
  { action: 'sprint into contact over roughly five to ten meters', minSeconds: 1.0, maxSeconds: 1.5 },
  { action: 'takeoff, jump, and landing absorption', minSeconds: 1.5, maxSeconds: 2.5 },
  { action: 'airborne downstrike with a block and knockback', minSeconds: 2.0, maxSeconds: 3.0 },
  { action: 'fall or dive across one area', minSeconds: 2.0, maxSeconds: 4.0 },
  { action: 'area change including an occluded transition', minSeconds: 1.0, maxSeconds: 2.0 },
  { action: 'complete ability or weapon lifecycle (charge, channel, travel, meet, respond, dissipate)', minSeconds: 2.0, maxSeconds: 4.0 },
  { action: 'beam lock or grapple (charge, meet, struggle, push back, result)', minSeconds: 4.0, maxSeconds: 7.0 },
  { action: 'decisive blow (disarm, break guard, knockdown, system failure)', minSeconds: 2.0, maxSeconds: 3.0 },
  { action: 'settling beat (pull back, result confirmation)', minSeconds: 1.5, maxSeconds: 3.0 },
  { action: 'establishing wide or aerial shot', minSeconds: 2.0, maxSeconds: 4.0 },
];

/** 成本表的一行式文本，进提示词用；改 `ACTION_COSTS` 会同步改这里。 */
export const ACTION_COST_TABLE_TEXT = ACTION_COSTS.map(
  ({ action, minSeconds, maxSeconds }) => `${action} ${minSeconds}–${maxSeconds}s`,
).join('; ');

/** 成本最高的几个动作，确定性检查用它识别"一个镜头塞太多重动作"。 */
export const EXPENSIVE_ACTION_MARKERS = [
  '俯冲',
  '穿障',
  '穿墙',
  '穿云',
  '坠机',
  '腾空下劈',
  '对波',
  '角力',
  '蓄力',
  '决胜',
  '毁机',
] as const;

/** 规划与编译共用；不依赖导演 preset、样本门控或具体打斗题材。 */
export const COMBAT_ACTION_DENSITY_POLICY = [
  '通用打斗动作量：先按语义区分实际持续打斗、安静段与用户要求的结果停留；本规则只作用于实际持续打斗，不把持械摆姿、回忆打斗或明确不打斗的场景变成打斗。',
  '持续打斗默认填满整个交锋时段，但按 7:3 分配：约七成时间是不间断的密集连击（每组 4–5 记独立接触、组内间隔约 0.2 秒），剩下三成留给单发重击锚点和换挡呼吸（组与组之间停 0.5–0.7 秒，每 6–8 秒安排一记单发重击当锚点）。两种段都要写出具体次数，不要用「连打」「反复」「何度も」含糊代替。用户明确要求慢打、停顿或单次重击时按原文；要求更高频连环或 2 倍速时加密组内次数，但仍保持组间换挡，不把整段时间糊成一段没有呼吸的连打。',
  '动作量用真实的新攻击、应对和追进实现：上一动作只回收短行程便接下一动作，受力反应与后续动作重叠，跨镜承接未完动势；但重击之间要留出可读的蓄力与反馈，不靠汗液衣摆和音效代替真实动作。不得用几个代表动作、持拳贴脸、击后站住、单独展示反应或慢慢回到预备姿势耗尽镜长。',
  '动作种类和攻防关系服从原文授权：徒手、兵器或能力交锋都按各自动作编排，不给所有题材套同一最低拳数、每秒配额、招式或固定时间包络；不为增加数量新增角色、武器、能力、剧情结果或对等反击。明确次数、单次动作、慢打、停顿、准备和结果镜头优先于默认动作量。数量指不同的新动作，不能把同一接触的受力、头摆和声音重复计数，也不靠超出用户要求的播放速度或机械累加每击完整起手收势来凑数。',
  '编译已确定分镜时，保留其中动作数量、连续组数、循环轮数、衔接和切点，把数量及连续执行方式写进最终镜头正文，不压成少数代表招式或空泛连打，也不自行增加次数或重新排镜。',
  '发力与连贯（写手编译时必须落地）：每次接触要带动躯拧、重心前后移动、脚步错动中的至少两项，并写清蓄力、髋肩发力、接触、受力回收四段；单臂动作不能代替身体发力。受击方每次被打中都要同时有身体反应和面部反应（下颌被打偏、眼睛反应、嘴张吐气、汗甩出），不写「摇晃」「痛苦」了事。每一镜正文开头先写清本镜起始时双方的姿态、朝向、距离与动势，并说明从上一镜的动势延续，不重新回到中立站姿收势再起下一击；切点前后必须是同一次发力或同一次受力的延续。连续打斗段机位用跟拍、横移、推拉或环绕，固定机位只留给开场对峙和结尾结果镜头。',
  '招式要写成物理动作，不写招式名：模型执行不了「抛拳」「挂拳」「插拳」「鞭拳」「挂压」这类分类名，遇到不会就回退成直拳互殴。每记动作写成能拍出来的过程——起手位置、发力方向、运动轨迹、打击目标、身体后续（例如「右臂从腰侧甩起、拳头划弧线撞进对方左侧肋骨、手臂完全伸直」）。手型词（桥手、虎爪、挂手）保留，路线词（上路、中路、下路）必须写出来。',
  '换手与前手后手（治机械臂）：同一镜内连续两记不能是同一只手打同一条路线；一方被搭开、挡开或躲开之后，下一记必须换手。每记写明用哪只手、打哪条线（上路头面、中路胸腹、下路腰腿）。前手拳是刺击与试探，没有髋转、速度快、力度轻；后手拳是带全身转动的重击，必须写「髋先转、肩再送、脚掌蹬地」。每记打完后那只手回到另一个护位（打完中路回耳侧，打完下路收到胸前偏下），不回到原预备姿势再出下一记。双方都可以进攻也可以防守，不偏袒任何一方，节奏密度不因这些要求而降低。',
  '轨迹形状与机位（治「还是直拳」「发力看不见」「换手看不见」）：每记动作写出拳头的路线形状——上挑的弧线、斜向下劈、从外侧绕进来的勾、贴身平推、钻进来再拧出去，接触前最后三分之一处留一个方向转折；只写「打向/砸向/撞向」而不写轨迹形状会被照直画。连续打斗段至少一镜从腰胯高度或更低拍摄，让髋转、肩送、重心转移进画面；胸口以上机位拍不到发力。换手出招时用正手位、侧身位、过肩位之间的切换，让观众看出换的是哪一侧手臂，左右两侧的出招不要都在正面同框完成。',
  '腿法为主与连招链（治「像拳击比赛」「没套路」）：每一镜至少安排一记腿法，不得连续两镜全是拳，整场打斗里腿法接触占到一半左右、拳约三成，拳用来近身快打和封挡。腿法优先用正蹬、侧蹬、后摆、后扫、下劈、点踢、后踹、上撩挑，不得连续两记同一种腿法，每种腿法写出脚掌轨迹和目标。一组连招用「接」「借」串成链：每一步写明接哪一步、借哪股力（借上一脚落地紧接后摆、接对手下落时补一脚、借重心前倾顺势扫腿）。优先在对手失去平衡、下落、落地、格挡后重心前倾、收腿护脸的瞬间出手，写明「在对手下落过程中快速补一脚」「对手落地未稳时立刻扫腿」。至少安排一记跳跃型腿法（腾空后旋踢、腾空侧踢、跳膝），写明起跳、腾空高度、旋转方向和落点。防守必须带身体动作（缩头、侧滑、后仰、转身卸力、屈膝下沉、贴地滚肩），手架住的同时身体要动，不许双手举在胸前一动不动。每一镜开头写明两人的架势：双脚成什么步、双手在身前什么高度、膝盖朝哪边夹、重心落在哪条腿（例如「双脚成二字步、双手钳在身前、双膝内扣、脚掌像钳子一样抓紧地面」）。打击目标优先指向眼睛、太阳穴、喉咙、裆部、肋骨、膝窝、后颈，越准越小力越显专业。反击发生在侧闪、转身、换步、下潜的过程中，不站定打；单发重击只是动作链里的换挡，击完不停手，呼吸靠重心和镜头变化表达，不靠停下来喘气。先控后打：每组连招先用前一手控制对方（抓腕、扣手、压小臂、勾来臂、缠手腕、破开对方护中线的手臂），再从控制里把力打出去。两人始终在一臂以内、小臂交错，边拆边换步，不许拉开到两米开外远距离对轰。全片至少一镜特写（被击部位或两手接触瞬间）。每镜至少包含招式词库里的 2 个不同招式，一组连招挑 2–4 个不同招式按「控制 → 反击 → 变招」串起来，连续两记不许同一高度，高低位必须变招，招式名后面必须跟它的物理写法。',
].join('\n');

/**
 * 动作工艺全文：进 Chat 写手 system 与官方 Context-IR 输入包装。
 * 前半段（时间、动作链、受力、连续性）只在打斗时段生效；从第 7 条起的
 * 特效因果、转场、介质、收尾对所有场景都成立。
 */
export const COMBAT_CRAFT_RULES = [
  'Action craft (apply the parts that fit the internal scene-motion decision: rules 1–6 are for active exchanges, rules 7–13 hold for every scene):',
  COMBAT_ACTION_DENSITY_POLICY,
  `1) Timeline cost model: timestamps are an output, not an input. Default sustained combat to a dense fill of the active interval mixed about 7:3 — roughly 70% unbroken dense flurry (groups of 4–5 distinct brief contacts about 0.2s apart) and 30% single-heavy anchor hits with a 0.5–0.7s gear-change breath every 6–8s; begin the next attack during recoil, and let camera follow or cut on the handoff. When the user explicitly asks for fast, dense, continuous, or 2x-speed action, raise the contact count per group but keep the gear-change breaths instead of filling the interval with one breathless run. Then place cut times. Rough reference for independent complete actions, not minimum durations: ${ACTION_COST_TABLE_TEXT}. Do not impose a fixed strike-rate cap or an exchange-per-five-seconds quota. A linked combination is one flowing exchange: attacks, recoil, footwork, and reactions may overlap without separate holds. Preserve attack counts and rates from the source or shot plan; do not replace a counted combination with one representative strike or a vague flurry. For rapid repeated hits, retain the planned number of distinct brief contacts, each followed by withdrawal into the next attack. Explicit user-requested performance speed, pauses, single blows, and ceremonial preparation take precedence over the default rhythm and real-time estimates. Keep the decisive result readable in motion; cut times must be contiguous and non-overlapping and the last shot must run to the target duration. If genuinely sequential actions do not fit, remove only model-invented padding or coverage, not requested strikes or repetitions; never compress the physical time of a single action beyond the requested performance speed.`,
  '2) Seven-beat action chain for every major exchange: current position and support → initiation → attack trajectory and target → opponent response → contact or miss → force result → next usable posture. These are causal relationships within continuous movement, not seven separately timed poses. Write linked combinations compactly; the next strike begins during the previous recoil without returning to a neutral guard. Name who initiates and who answers, and use character names or A and B instead of repeating pronouns. A foot must be planted before pushing off, a kick needs the other leg as support, a jump needs a takeoff point, an arc, and a landing, and any airborne redirection needs a visible source such as a ground push, a wall, a weapon, a thruster, a wire, or a spell. Keep weapon ownership, gripping hand, edge direction, and contact point readable; hand swaps, drops, breaks, and recoveries happen on screen. Distance changes by footwork or displacement, never by teleporting. State hit, block, graze, or miss unambiguously — one strike must never both miss and produce impact effects, and a defender reacts after the threat appears and gives ground after taking force. Use blocks, misses, and counters only when compatible with the supplied choreography; continuous one-sided hits must stay hits, without inventing parity or a reset.',
  '3) Force feedback: for each key hit choose two or three of these four channels. Body — guard compression, shoulder or torso turning under the force, catch step, lost balance, airborne posture, landing absorption. Object and environment — armor dent, blade vibration, water or dust thrown along the force direction, debris breaking in the force direction. Camera — follow-through framing or a controlled brief shake at contact without suspending the performers. Temporal accents such as an impact frame or hit-stop require an explicit user request; do not add a pre-contact pause. Sound — swing whoosh, then material contact with low frequency, then ring-off, then landing. Match the material: bare fists and cloth never spark, cold steel may give a short metallic ring with a few sparks, energy collisions give a light burst, shockwave, and particles rather than welding sparks, and never add water or dust the scene does not have. Scale the response to the power tier: an ordinary fighter staggers, slides, or drops to one knee with dust lines and cracked wood; a martial expert slides along the ground and cracks stone, breaking pillars and walls; a superhuman is knocked airborne and through structures, shattering platforms and notching rock; powered armor dents, overloads joints, and vents thrust; a giant beast cracks the ground and shakes each step. Usually give only one or two hero hits and keep light beats light.',
  '4) Force geometry: for every knockback, launch, or slam state the start point, the flight distance, and the landing point, and never let the start and the landing coincide, or the model freezes the subject in place as a static pose. If an obstacle sits directly behind the receiver, angle the flight away from it or first use a displacement beat to move the fight into open ground, and put the landing obstacle ahead along the flight path. Any requested hit-stop or slow motion covers only the contact instant; displacement and landing return to real time, and a slow-motion beat must never carry a whole knockback sequence.',
  '5) Continuity ledger: end every shot with a six-field state — position relative to a named anchor, facing on screen, distance, momentum, damage or faults, and resources and weapon grip — and start the next shot from that state. A cut changes the camera, not the world: damage does not heal, debris and wreckage stay, light direction and weather hold, headcount does not duplicate, and a dropped weapon does not return to the hand. Never reset the scene to neutral between shots.',
  '6) One primary camera trajectory per continuous action group. Do not split a flowing combination just to enumerate punches, blocks, or camera devices; cut only on a motivated change of action, position, or readable contact. Reserve full-frame flash or hit-stop for an explicitly requested heavy contact. Do not use slow motion to make fast action readable unless the user asks for it; when the user forbids slow motion, keep the performers moving in continuous real time without inserted pauses.',
  '7) Effect order: contact first, then force, then debris, shake, and sound. An effect that arrives before the hit reads as fake. Never cover the contact point or the faces with effects, and keep one energy color family per scene.',
  '8) Ability and weapon lifecycle in six steps: charge → channel → travel → meet → respond → dissipate. For ranged or energy attacks write source → propagation with trail, pass-bys, and sequence → meeting a shield, armor, or target → response → after-state such as recoil, heat, or spent ammunition. Never write that the source flashes and a distant target explodes at the same instant. Give any full-screen effect an explicit duration inside the sentence, for example that the burst lasts 0.8 seconds and then collapses to a residual arc at the contact point, and never leave a lingering glowing ring on the ground as an aftereffect.',
  '9) Occluded transitions are the preferred invisible cut: an occluder sweeps across the trend of the action, stays at about two thirds of the frame with the subject silhouette or a foreground object still readable at the edge, and a full-frame occluder lasts at most 0.5 seconds and happens at most once per segment. Never write that something fills the entire frame without a duration, because the model renders a literal full-screen wall of water or a black frame.',
  '10) Medium traversal for cloud, smoke, fog, water, fire, a sandstorm, or an energy curtain, in three stages. Geometry first: is the medium a horizontal layer or a vertical wall, which side the subject is on, and where its boundary is. Then entry: the direction the subject enters from, how the medium parts and in which direction, and the frame briefly covered by the medium for 0.3–1 second as the transition. Then exit: the spatial relations on the new side, and when emerging above, the camera must look down and show the medium surface together with the subject’s height against it. Never write the medium as a vortex, an eye, a symmetric double swirl, a portal, a vertical cloud wall, or a lasting ring-shaped hole; a hole may only be a momentary rebound dent from a shockwave. Never leave the subject hovering motionless in front of the medium, and never write only the result, such as arriving above the clouds, without the crossing.',
  '11) Sound layers in causal order: swing whoosh, then material contact with low frequency, then ring-off, then landing, with every action sound bound to its visible moment. In combat the ambience does not have to fade out at each cut; it may carry across a cut or rise with the fight.',
  '12) Anti-template self-check before writing: the beat sequence, the area count, and the ending must be derivable from the user’s own sentence, and if swapping the genre would leave the route unchanged it is a template. Do not introduce elements the user never asked for. A metaphor is not a scene instruction: like a tide, a sea of people, and a steel flood describe density and motion, not a literal water, sandstorm, or insect-nest location, so the location comes only from the plot. Imitation is not identity or anatomy: when a human imitates an animal, monster, or named creature, keep that same human throughout, with the supplied gender and headcount. Translate the borrowed movement into observable human mechanics: a tail sweep becomes a torso turn driving a sweeping leg, a claw strike becomes a hand or finger strike, and a beast charge becomes a planted-foot forward lunge or shoulder rush. Do not introduce the imitated creature, an extra combatant, claws, a tail, or a transformation unless the user explicitly requests their physical presence. Preserve requested shockwaves, debris, and force effects without changing the performer. State the named human attacker, human action path, and opponent response in every combat shot; a style name plus a list of animal actions is not choreography.',
  '13) Ending discipline: keep the camera moving through the final one to two seconds with a continued pull-back or lateral move, and keep residual motion alive — breathing, cloth, hair, drifting dust, weapon micro-tremor. A frozen tableau holds for at most about one second. Do not end on the two standing still and facing each other, halting in place, or slowing to near-still; when the fight stops, the camera and the world keep living. In a fast clip the end state must not be a standoff pose but ongoing motion — pursuing, closing, withdrawing, or settling while still moving. The one exception is a result shot the story actually asks for (the fallen fighter in full body, a held end pose, the final frame with the damage): that shot may hold still or push in slowly, because the story asked for a static result composition, not for a standoff.',
].join('\n');

/**
 * 精简版：导演指令用它。导演指令有 6000 字符预算（见 tests/directing-method.test.ts），
 * 全文由各消费方另行附加，所以这里只留不能违反的边界，避免同一套规则在指令里重复膨胀。
 */
export const COMBAT_CRAFT_DIRECTIVE =
  'Action craft boundary: dense fill mixed 7:3 — 70% flurry (groups of 4–5 contacts ~0.2s), 30% single-heavy anchor hits with a 0.5–0.7s breath every 6–8s; counts in shot prose. Explicit counts/tempo/pauses/results win; no fixed cap or resets; preserve requested tempo and planned contact counts; do not compress one action beyond requested speed. Pass six-field state the next shot resumes from, rather than freezing into a standoff; requested results may hold.';

/** 中文精简版：长视频分镜导演用。 */
export const COMBAT_CRAFT_DIRECTIVE_ZH = [
  COMBAT_ACTION_DENSITY_POLICY,
  '打斗工艺：默认填满整个动作段，按 7:3 分配——约七成是不间断的密集连击（每组 4–5 记独立接触、组内间隔约 0.2 秒），约三成是单发重击锚点和换挡呼吸（组间停 0.5–0.7 秒，每 6–8 秒一记单发重击）。两种段都要写出具体次数，不设每秒动作或每5秒交换的固定配额；保留原文或分镜约定的接触次数与节奏，不能把多拳压成一拳或用泛泛“连打”代替数量。动作、受力、回收可以重叠，时间戳连续覆盖到片尾；明确的慢打、停顿、单次重击和仪式性准备服从原文；超时先删模型自加的停顿与覆盖镜头，不删用户要求的重复攻击，不超出用户要求的速度压缩动作。',
  '每个主要交锋保留七拍的因果关系（支撑→发起→轨迹与目标→应对→接触或落空→受力结果→下一拍姿态），但把它写成连续身体动作，不拆成七个停顿；标明谁发起谁应对，被挡或落空只在原剧情允许时写。受力按力量层级选2–3个通道，击退写明起点、飞行距离与落点且三者不重合，受力者身后有障碍就先把打斗移到开阔处。',
  '每镜以六字段收尾（位置、朝向、距离、动量、伤损、资源与握持）并由下一镜承接，切镜不重置世界；一个连续动作组只选一个主运镜，先接触后特效，能力写六步生命周期并给全屏特效写死时长；遮挡约三分之二画幅；介质穿越三段式且禁漩涡与传送门；结尾按用户要求收束，未要求停手时保留追击、撤步、呼吸、衣发或尘土等余动，不得擅自加入对峙停住；故事明确要求的结果镜头（倒地后的全身构图、收拳定格、末帧血污）允许静止或缓推。',
].join('\n');

/**
 * 结果镜头：故事明确要求的"结果定格"（倒地后的全身构图、收拳、血污、末帧）。
 *
 * 这类镜头**允许静止**——原故事写的是"倒在地上全身的 cut"，而"最后 1–2 秒镜头必须
 * 持续运动"的工艺规则会和它正面冲突：实测《夜路地の連打と右フック》末帧因此从
 * "倒地的全身"变成了倒地者的面部近景。动作镜头仍然不许以静止对峙收尾。
 */
export const RESULT_SHOT_PATTERNS = [
  /末帧/,
  /结尾画面/,
  /最后给出/,
  /定格/,
  /收拳/,
  /余动/,
  /全身入画/,
  /全身构图/,
  /胸口急促起伏/,
  /血污/,
  /肿成半开/,
  /仰面倒地/,
  /\bfull[-\s]?body\b/i,
  /\bends? on the (?:final|last) frame\b/i,
];

/** 这一镜是不是"结果镜头"。 */
export function isResultShotText(text: string): boolean {
  return RESULT_SHOT_PATTERNS.some((pattern) => pattern.test(String(text || '')));
}

/** 确定性检查共用的收尾静止词表（中英）。 */
export const STATIC_ENDING_PATTERNS = [
  /立定/,
  /站定/,
  /停住/,
  /静止/,
  /不动/,
  /近乎静/,
  /归于平寂/,
  /\bstands? still\b/i,
  /\bcomes? to (?:a )?(?:rest|stop|standstill)\b/i,
  /\bmotionless\b/i,
  /\bfreezes?\b/i,
  /\bnear[-\s]?still\b/i,
];

/** 收尾句中只要出现这些"镜头仍在动"的词，就不算静态收尾。 */
export const CONTINUING_CAMERA_MOTION_PATTERNS = [
  /后拉/,
  /横移/,
  /推移/,
  /推近/,
  /前推/,
  /摇/,
  /跟/,
  /漂移/,
  /上升/,
  /下降/,
  /环绕/,
  /侧移/,
  /\bpull(?:ing)? (?:back|out|away)\b/i,
  /\bdolly\b/i,
  /\btrack(?:ing|s)?\b/i,
  /\bpan(?:ning|s)?\b/i,
  /\bcrane\b/i,
  /\borbit(?:ing|s)?\b/i,
  /\blateral (?:move|drift|track)\b/i,
  /\bdrift(?:ing|s)?\b/i,
];

/**
 * 否定式运动/静止描述必须先剥离再判定。实测语料里"镜头几乎不再推进""没有新的摇移"
 * 会被运动词表命中，把静态收尾误判成"镜头还在动"；反过来"没有静止"也不该算静态。
 */
const NEGATED_MOTION_PATTERN =
  /(?:不再有|不再|没有|没有了|无|几乎不|停止|未再)[^。；，,、]{0,6}(?:推进|后拉|横移|摇移|摇|跟移|跟|漂移|移动|运动|推近|前推)|\b(?:no longer|does not|doesn't|stops?|without)\s+(?:\w+\s+){0,3}(?:mov\w*|pan\w*|track\w*|doll\w*|drift\w*|push\w*)/gi;

const NEGATED_STATIC_PATTERN =
  /(?:没有|不再|未|无|不)[^。；，,、]{0,4}(?:停住|站定|立定|静止|不动)/g;

/** 完整的静态收尾判据：显式"放慢到静止"，或"站定且镜头也不再动"。 */
export function isStaticEnding(shotText: string): boolean {
  const text = String(shotText || '');
  const withoutNegatedStill = text.replace(NEGATED_STATIC_PATTERN, ' ');
  if (!STATIC_ENDING_PATTERNS.some((pattern) => pattern.test(withoutNegatedStill))) return false;
  if (/近乎静|直至.*静|归于平寂|near[-\s]?still|comes? to (?:a )?(?:rest|stop|standstill)/i.test(withoutNegatedStill)) {
    return true;
  }
  const withoutNegatedMotion = withoutNegatedStill.replace(NEGATED_MOTION_PATTERN, ' ');
  return !CONTINUING_CAMERA_MOTION_PATTERNS.some((pattern) => pattern.test(withoutNegatedMotion));
}
