import type { MiniMaxH3ContextInput } from './minimax-h3-context.js';
import { normalizeH3Duration } from './h3-prompt-validator.js';
import { h3CharacterAlias, h3CharacterScript, type H3StyleMessages, type H3StyleUserContent, type H3CharacterReference } from './h3-style-prompt.js';
import type { CompiledDirectingMethod } from './directing-method.js';
import { characterPictureNumbers } from '../shared/character-profiles.js';
import { normalizePictureAliases } from './prompt-relations.js';
import type { H3SubjectManifest } from './h3-subject-manifest.js';
import { isH3MasterSongPrompt } from './h3-subject-manifest.js';
import { H3_SCREEN_TIME_POLICY } from './h3-screen-time.js';
import { COMBAT_ACTION_DENSITY_POLICY } from './combat-craft.js';
import { H3_CONTENT_POLICY } from './h3-content-policy.js';
import { H3_EXPRESSION_RULE_ZH, H3_EXPRESSION_ACTION_RULE_ZH, H3_SPEECH_TONE_RULE_ZH, H3_SPEECH_TONE_SONG_NOTE_ZH } from './h3-expression.js';
import { H3_CINEMATIC_PLANNING_POLICY } from './h3-cinematic-techniques.js';
import { buildCombatTemplateBlock, buildCombatLiveActionBlock, buildCombatMoveLibraryBlock, COMBAT_PLAN_HARD_RULES } from './combat-shot-templates.js';
import { buildCombatSchoolBlock } from './combat-schools.js';
import { combatSignalCount } from './h3-combat-timeline.js';
import type { H3PromptLanguage } from '../shared/h3-prompt-language.js';

export interface H3ShotPlanShot {
  /** Seconds from the start of the clip; shot 1 is always 0. */
  start: number;
  /** 【运镜语言】 as written by the planner. */
  camera: string;
  /** What the shot shows: staging, action, light, sound. */
  content: string;
}

/**
 * 锁定格式之前的中间产物：一行一镜的「开始时间 +【运镜语言】+ 内容」。
 *
 * 这一步存在的理由是 H3 写手一次要同时做“分镜、切点、摄影语言、H3 章节、对白、
 * 人物绑定”，任何一项漂移都要靠事后格式修复救回。把分镜单独拆成一次调用，可以
 * 让切点和运镜在进入锁定格式之前就被确定下来，写手只负责把它编译进章节结构；
 * 参考图也在这一步提交，模特身份、服装、场景证据先被读取一次，而不是等到写手
 * 在已经排好的镜头里猜。
 */
export const H3_SHOT_PLAN_LINE = 'MM:SS.mmm 【运镜语言】 内容';

const TIME_SOURCE = String.raw`(?:\d{1,2}:)?\d{1,2}(?:\.\d{1,3})?`;

/** `00:02.500 【横移跟拍】 …`，允许 镜头2 / [Shot 2] / 2.5秒 等前缀。 */
const PLAN_LINE = new RegExp(
  String.raw`^\s*(?:[\[［【]?\s*(?:shot\s*\d+|镜头\s*\d+|第\s*\d+\s*[镜幕])\s*[\]］】]?\s*[:：]?\s*)?` +
    String.raw`(?:[\[［]\s*(${TIME_SOURCE})\s*[\]］]\s*[:：]?\s*)?` +
    String.raw`(${TIME_SOURCE})\s*(?:秒|s)?\s*[，,、:：\-–—]?\s*` +
    String.raw`[【［]([^】］\n]{1,80})[】］]\s*(\S.*)$`,
  'i',
);

function toSeconds(source: string): number | null {
  const trimmed = source.trim();
  const colon = trimmed.match(/^(\d{1,2}):(\d{1,2}(?:\.\d{1,3})?)$/);
  if (colon) return Number(colon[1]) * 60 + Number(colon[2]);
  const bare = trimmed.match(/^(\d{1,2}(?:\.\d{1,3})?)$/);
  return bare ? Number(bare[1]) : null;
}

/** Canonical `MM:SS.mmm`, the same token the H3 body uses after `At`. */
export function formatH3ShotPlanTime(seconds: number) {
  const clamped = Math.max(0, seconds);
  const minutes = Math.floor(clamped / 60);
  const rest = clamped - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${rest.toFixed(3).padStart(6, '0')}`;
}

/**
 * 解析分镜计划。任何不满足“首镜 0 秒、严格递增、全部落在时长内”的输出都返回 null：
 * 调用方据此跳过这一步并继续用原文交给写手，而不是把半张分镜表当成权威切点。
 */
export function parseH3ShotPlan(plan: string, durationInput?: number | null): H3ShotPlanShot[] | null {
  const duration = normalizeH3Duration(durationInput);
  const shots: H3ShotPlanShot[] = [];
  for (const rawLine of String(plan || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(PLAN_LINE);
    if (!match) {
      // 折行的散文继续属于上一镜，不因为模型换行就丢掉内容。
      if (shots.length) shots[shots.length - 1].content += ` ${line}`;
      continue;
    }
    const start = toSeconds(match[2]);
    const camera = match[3].trim();
    const content = match[4].trim();
    if (start == null || !camera || !content) {
      if (shots.length) shots[shots.length - 1].content += ` ${line}`;
      continue;
    }
    shots.push({ start, camera, content });
  }
  if (!shots.length) return null;
  if (Math.abs(shots[0].start) > 0.001) return null;
  for (let index = 1; index < shots.length; index += 1) {
    if (!(shots[index].start > shots[index - 1].start + 0.001)) return null;
  }
  if (shots.some((shot) => shot.start >= duration - 0.001)) return null;
  return shots.map((shot) => ({
    ...shot,
    camera: shot.camera.replace(/[【】［］[\]]/g, '').trim(),
    content: shot.content.replace(/^[】］\]]+\s*/, '').replace(/\s+/g, ' ').trim(),
  }));
}

/** Canonical plan text handed to the H3 writer as the approved staging. */
export function formatH3ShotPlan(shots: H3ShotPlanShot[]): string {
  return shots
    .map(
      (shot) =>
        `${formatH3ShotPlanTime(shot.start)} 【${shot.camera.replace(/[【】]/g, '').trim()}】 ${shot.content}`,
    )
    .join('\n');
}

/** 计划给出的切点（不含 0），用于校验写手有没有照抄。 */
export function h3ShotPlanCutTimes(shots: H3ShotPlanShot[]): number[] {
  return shots.slice(1).map((shot) => shot.start);
}

function planImageInputs(context: MiniMaxH3ContextInput) {
  if (context.textOnly) return [];
  return [
    ...(context.imageUrl ? [{ url: context.imageUrl, role: 'first frame' }] : []),
    ...(context.lastFrameUrl ? [{ url: context.lastFrameUrl, role: 'last frame' }] : []),
    ...(context.referenceImageUrls || []).filter(Boolean).map((url) => ({ url, role: 'reference image' })),
  ].map((image, index) => ({ ...image, picture: `<Picture ${index + 1}>` }));
}

/**
 * 计划是否丢掉了原文的人物外观事实。分镜调用本身可能因为自身审查或“写简洁”而
 * 省略服装、体型、比例这类描述（#387 实测：半透明保留，罩杯与胸型被删）。这里只
 * 报告，不改写计划：真正的修复交给写手规则，最终是否保留仍要看出站稿。
 */
const APPEARANCE_ANCHORS = [
  '半透明', '透明', '透视', '胸部', '胸型', '罩杯', '沙漏', '巨乳', '丰满', '曲线',
  '裸', '露肩', '露背', '露腰', '短裙', '短裤', '紧身', '修身',
];

export function collectH3ShotPlanLossWarnings(source: string, plan: string): string[] {
  const from = String(source || '');
  const into = String(plan || '');
  if (!from || !into) return [];
  const lost = APPEARANCE_ANCHORS.filter((term) => from.includes(term) && !into.includes(term));
  return lost.length
    ? [`分镜计划丢失了原文的人物外观描述（${lost.join('、')}）；这些不是分镜职责，已要求写手按原文补回，出站稿请再次确认`]
    : [];
}

/**
 * 脚本里的人物段是素材设定，不是剧情。长视频规划器会把人物外观写成
 * `subject_definitions：…`；分镜若照读就会把这整段抄进第一镜，看到的就是
 * 「分镜计划里又出现人物介绍」。出站稿的人物段由素材清单或装配步骤承载，
 * 分镜只需要知道有谁、做什么，所以这里先把这一段摘掉。
 */
const H3_PLAN_SECTION_TITLES = 'summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music';

export function stripH3SubjectDefinitions(prompt: string): { text: string; stripped: boolean } {
  const source = String(prompt || '');
  const head = /(?:^|\n)[ \t]*subject_definitions[ \t]*[:：][ \t]*/.exec(source);
  if (!head) return { text: source, stripped: false };
  const rest = source.slice((head.index ?? 0) + head[0].length);
  // 设定段之后紧跟的仍是章节（summary 等）：正文从那里接回来；没有就整段丢弃。
  const next = new RegExp(`\\n[ \\t]*(?:${H3_PLAN_SECTION_TITLES})[ \\t]*[:：]`).exec(rest);
  const text = `${source.slice(0, head.index)}${next ? rest.slice(next.index) : ''}`.trim();
  return { text, stripped: true };
}

/**
 * 要不要给分镜师武打样本。
 *
 * 两道门：① 打斗信号 ≥2 且不是首尾帧单镜任务——首尾帧默认一个连续镜头，塞分镜模板
 * 会把"一镜到底"往切镜方向拽；② 样本只进分镜这一次调用，不追加给写手（写手只编译
 * 分镜表，给样本会诱导它重排），也不进官方 Context-IR 输入。关键词在这里只决定
 * "要不要给样本"，不参与场景判断，也不改 H3 输出 schema。
 */
export function shouldOfferCombatTemplates(
  prompt: string,
  context: MiniMaxH3ContextInput,
): boolean {
  if (context.imageUrl && context.lastFrameUrl) return false;
  return combatSignalCount(prompt) >= 2;
}

export function buildH3ShotPlanMessages(input: {
  prompt: string;
  kind: string;
  mode: string;
  context: MiniMaxH3ContextInput;
  /** 镜头质感预设：分镜也要拍出这条质感，否则写手还得再改一次。 */
  styleSentence?: string | null;
  /** 选定的导演方法：分镜就是它的第一现场，运镜语言从这里长出来。 */
  directingMethod?: CompiledDirectingMethod | null;
  characters?: H3CharacterReference[] | null;
  /** 已冻结的 Subject 清单：分镜直接用数字标签指代素材主体。 */
  subjects?: H3SubjectManifest | null;
  /**
   * 最终提示词的散文语言。分镜是写手的唯一底稿，所以这里也要对齐：计划写成中文、
   * 写手就得再翻一遍（实测连英文脚本都会被排成中文计划），语言守卫随后还要多花一次
   * 调用纠正。
   */
  proseLanguage?: H3PromptLanguage | null;
}): H3StyleMessages {
  const context = input.context;
  const duration = normalizeH3Duration(context.duration);
  const images = planImageInputs(context);
  const characters = (input.characters || []).filter(Boolean);
  // 母带歌的演唱语气由音频定，分镜不能再另给语气。
  const masterSong = Boolean(context.referenceAudioUrls?.length && isH3MasterSongPrompt(input.prompt));
  const styleSentence = String(input.styleSentence || '').trim();
  // 先摘掉人物设定段：分镜只排镜头，外观留给出站稿的 subject_definitions。
  // 只有在别处确实有人物身份（参考图、人物代号或已冻结清单）时才摘；三者都没有时，
  // 分镜正文是外观的唯一载体，摘掉就等于让人物变成无名路人。
  const script = h3CharacterScript(input.prompt, characters);
  const stripped = images.length || characters.length || input.subjects?.subjects.length
    ? stripH3SubjectDefinitions(script)
    : { text: script, stripped: false };
  const system = [
    '你是分镜师。把用户脚本先排成一张能直接开拍的分镜表，之后才由另一位写手编译成 MiniMax H3 提示词。',
    `只输出分镜表本身，一行一镜，格式严格是：${H3_SHOT_PLAN_LINE}`,
    '结合全文理解口语、方言和不规范标点。在对应镜头内写明说话人、语气，每次发声用 对白[语言英文名]「原文」 标一次，按原顺序和次数逐字保留。仅在此标记内写台词，不重复列清单，不把画面文字当对白。没有明确台词时不要编造。',
    '第一行的时间必须是 00:00.000；其余各行时间严格递增，且必须早于目标时长结尾，最后一行覆盖到视频结束。',
    '每行代表一个实际镜头，不是一个动作时间点：同一连续镜头里的说话、停顿或动作发展写在同一行，不另起一行。用户明确“不切镜”“一镜到底”或要求单镜时，整张表必须只有 00:00.000 一行；不要用多个相同机位的行把它拆成多个镜头。脚本的时间段先看用途：明确标为镜号、切换或分镜起止的，按镜头边界处理；只标动作、对白、音效发生时间的，在本镜正文保留时序，不把每段起点变成切点。自主设计的切镜要交代新信息；仅需改变景别且连续运镜能完成时，优先在本镜完成。没有给出镜头表时，能在一个连续镜头内清楚呈现就保持一镜，不为展示技巧增加覆盖镜头。',
    '【】里只写具体的运镜语言，例如【低机位缓慢推近】【横移跟拍】【环绕后侧跟】【固定机位仰拍】，写方向、幅度和速度，一镜只用一个主运镜，不要写“镜头运动”这种空话。',
    '运镜语言后面写这镜拍到的内容：人物与位置、动作与受力、光线、声音。'
      + (input.proseLanguage === 'en'
        ? '这一部分必须用英文书写，原脚本即使是中文也要译成英文；台词原句不翻译，按原语言与原始文字逐字保留。'
        : input.proseLanguage === 'zh'
          ? '这一部分必须用简体中文书写，原脚本即使是英文也要译成中文；台词原句不翻译，按原语言与原始文字逐字保留。'
          : '散文语言跟随原脚本语言，不要翻译。'),
    '逐镜细化：每镜先交代主体的位置、相互关系或关键物体的起始状态，再按先后或并行关系写明哪个主体做什么可见动作、作用于谁或哪里、产生什么可见变化，最后交代本镜留下的位置、姿态、动势或物体状态，供下一镜承接。不能只复述剧情大纲或用气氛词概括整个过程。',
    '道具要交代归属与落点：写明此刻由谁、哪只手握着，另一只手是否空着；道具被丢出、击落或换手时，写出离手方式、落点、是否仍在画面内，以及何时由谁拾起。不要用「他拿着刀」代替换手与脱手后的去向。',
    '空间连续性：按本次人物、道具和行进路线建立左右、前后、视线与运动方向，切镜承接已发生的道具状态，不凭空换边、换手或复原。默认保持动作轴线；用户要求越轴或方向变化时，交代连续可见的机位移动或重新建立空间关系，不把默认约束写成禁止用户调度。',
    '转场只在脚本或选定方法需要时设计：写明切换触发点及前后画面的连接依据，例如已有遮挡物覆盖画面、甩镜达到最大模糊或两个既有材质形态相似的瞬间；说明转换后承接的动作与构图。一镜到底保持连续，不为套转场新增遮挡物、场景、形变或切镜。画面固定遮罩、产品外形、标志与可见文字仅按用户要求锁定。',
    '细节按剧情需要选择：身体动作写清发起者、动作路径、作用目标与反应；对话写已有台词对应的视线、表情和动作；静物与空镜写构图中实际发生的光线、物体或环境变化。没有变化的静态镜头可以保持原状态，不强塞动作。具体方向、动作侧别和衔接由本次脚本及参考约束决定，不预设人物性别、人数、攻防关系、招式或次数。',
    ...H3_EXPRESSION_RULE_ZH,
    ...H3_EXPRESSION_ACTION_RULE_ZH,
    ...(masterSong ? H3_SPEECH_TONE_SONG_NOTE_ZH : H3_SPEECH_TONE_RULE_ZH),
    '细化只展开已有事件的可见过程，不新增剧情事件、人物、道具、对白或结果；原文明确的动作先后、同时关系、次数、角色分工与状态变化必须保留。细节写在本镜的连续正文内，不因写得细而逐动作拆镜、添加逐帧时间码、停顿或固定字数要求。',
    '原脚本给出的镜头数和时间区间优先；没有给出就自己按动作耗时切分，但每一镜都要有足够的画面时间。',
    H3_SCREEN_TIME_POLICY,
    COMBAT_ACTION_DENSITY_POLICY,
    H3_CINEMATIC_PLANNING_POLICY,
    ...(shouldOfferCombatTemplates(input.prompt, context)
      ? [
          '这份脚本是打斗：先按下面的打斗体系定载体与流派，把每个关键动作写成五阶段，再排镜头；流派表与五阶段优先于后面样本里的招式说法。',
          buildCombatSchoolBlock(),
          '下面是可照抄的武打候选样本，按节奏挑用，不要逐条填满，也不要因为样本存在就新增镜头或招式。',
          buildCombatTemplateBlock(),
          buildCombatLiveActionBlock(),
          buildCombatMoveLibraryBlock(),
          COMBAT_PLAN_HARD_RULES,
        ]
      : []),
    ...(context.imageUrl && context.lastFrameUrl
      ? ['本次是首尾帧输入：默认一个连续镜头，从给定首帧发展到给定尾帧；只有原脚本明确要求切镜才可切，导演分镜重构开关本身不代表用户要求切镜。技巧不得改变两端的构图、人物与物体状态、光线或机位关系。']
      : []),
    '对话原句逐字保留，只出现在它真正发生的那一镜里，不要写进镜头语言，也不要重复。',
    '模仿某对象或生物的动作时，把力量和节奏落成演员自己的身体动作，不新增实体生物、尾巴或变身。',
    images.length
      ? '分镜只安排镜头中的人物、位置、动作、运镜与声音。完整人物外观由后续 subject_definitions 保存，不要把人物简介、母语、面部或身材清单抄进分镜。保留剧情明确要求的换装、表情、受力、汗湿等本镜状态与变化。'
      : (characters.length || input.subjects?.subjects.length)
        ? '没有参考图，但本次已给出人物设定：分镜用人物名或代号指代人物，不要展开人物简介、外观清单、服装、肤色、发型或身材描述；外观由出站稿的人物设定段承载。保留剧情明确要求的换装、表情、受力、汗湿等本镜状态与变化。'
        : '没有参考图时，保留原脚本的人物外观设定，在人物首次出现的镜头建立外观。',
    ...(images.length
      ? [
          `随附 ${images.length} 张参考图，已经按顺序标注：先读图，再排镜。`,
          '先按用户声明和逐镜参考分工读取附图：身份图固定人物面部、发型、服装与体型；场景图只固定环境；色彩/材质、构图或运动机制参考不授权复制其中的人物、道具或剧情。参考约束只在绑定镜头生效，不因相邻自动继承。把具体借用内容和不继承项落入对应镜头正文。',
          '图中的姿态只是可选调度，不是必须复现的动作，也不是必须重新演一遍的事件。静态图不能证明速度、接触先后或声音，运动机制以用户明确要求及可观察线索为依据；实际首尾帧仍须严格满足端点约束。',
          '明确写出图与用户脚本冲突时以脚本为准，并在那一镜说明取舍。',
        ]
      : ['这次没有参考图：只依据脚本建立人物与场景，不要编造参考图或标签。']),
    ...(styleSentence ? ['分镜的光线与质感保持这条视觉基调：', styleSentence] : []),
    ...(input.directingMethod
      ? [
          '这一版选了导演方法。分镜就是这位导演的第一现场：把下面的匿名方法提示直接落成具体的【运镜语言】、节奏和景别选择，不要写出方法名或指令原文。',
          input.directingMethod.directive,
          input.directingMethod.reconstruction.shot_reconstruction
            ? '分镜重构已开启：只依据已给事实重新排镜，方法可以改切点与调度。'
            : '分镜重构未开启：保留原脚本已有的镜头结构，方法只改运镜与节奏。',
          input.directingMethod.reconstruction.narrative_reconstruction
            ? '叙事重构已开启：可以重排事件与信息释放顺序。'
            : '叙事重构未开启：保持原脚本的事件顺序与信息释放。',
        ]
      : []),
    ...(input.subjects?.subjects.length
      ? [
          '本次 Subject 清单（已冻结；分镜只用这些数字标签指代素材主体）：',
          ...input.subjects.subjects.map(
            (subject) => `- <Subject ${subject.id}> = ${subject.name}（身份参考 ${subject.pictures.join('、')}）`,
          ),
          '镜头中用 <Subject N> 指代已绑定的主体，不展开人物档案、外观清单或声音说明；不写声音参考说明（声音标签只出现在 retention_analysis，分镜里最多留 (S1)、(S2) 说话人编号）；不要发明新的 <Subject N>/<Picture N>/<Audio N>，也不要把人写成新的主体。',
        ]
      : characters.length
      ? [
          '本次人物代号（只用于引用人物，不是剧情或对白）：',
          ...characters.map((character, index) => `- ${h3CharacterAlias(character, index, characters)} = ${character.name}${character.imageNumber ? `；身份参考 ${characterPictureNumbers(character).map(number => `<Picture ${number}>`).join('、')}` : ''}`),
          '镜头中用上述完整 [@人物名称] 代号指代人物，不把代号读成台词，不展开人物档案。人物完整描述会单独提供给 H3 写手。',
        ]
      : []),
    H3_CONTENT_POLICY,
    '只输出分镜表：不要写章节标题、[Shot N]、<Picture N>、说明、注释、总结或代码块。',
    ...(stripped.stripped
      ? ['脚本里的人物设定段（subject_definitions）已单独保留、不放进分镜输入：分镜只用人物名或代号指代人物，不要凭印象复述外貌、服装、肤色、发型或身材清单。']
      : []),
  ].join('\n');
  const planScript = stripped.text;
  const userText = [
    `媒体类型: ${input.kind}`,
    `模式: ${input.mode}`,
    `目标时长: ${duration} 秒`,
    `画幅: ${String(context.ratio || '未指定')}`,
    `参考图: ${images.length ? images.map((image) => `${image.picture}: ${image.role}`).join('; ') : '无'}`,
    '原始脚本：',
    images.length ? normalizePictureAliases(planScript) : planScript,
  ].join('\n');
  const user: H3StyleUserContent = images.length
    ? [
        { type: 'text', text: userText },
        ...images.flatMap((image) => [
          {
            type: 'text' as const,
            text: `${image.picture}（${image.role}）：先读这张图的人物与场景证据，再排分镜。`,
          },
          { type: 'image_url' as const, image_url: { url: image.url } },
        ]),
      ]
    : userText;
  return { system, user };
}
