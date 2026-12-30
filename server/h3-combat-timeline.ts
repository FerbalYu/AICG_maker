import type { MiniMaxH3ContextInput } from './minimax-h3-context.js';
import { EXPENSIVE_ACTION_MARKERS, isResultShotText, isStaticEnding } from './combat-craft.js';
import { COMBAT_SCHOOL_SIGNAL_PATTERN } from './combat-schools.js';
import { h3ProseBodyRange, H3_MIN_LAST_SHOT_SECONDS, H3_MIN_SHOT_SECONDS, normalizeH3Duration } from './h3-prompt-validator.js';

/**
 * 时间轴与动作工艺的确定性检查（advisory）。
 *
 * 检查函数只返回提示；调用方可据此请求重编（见 server/index.ts），因此不能把
 * 攻击词、接触词或受力描写的出现次数当成动作总数，更不能由其推断每秒拳数上限。
 * 保留镜长、重型动作组合、静态收尾、特效超时与介质漩涡等各自的检查口径；
 * 这些启发式提示不是对成片物理可行性的证明。
 *
 * 打斗相关的几条只在正文出现足够多打斗信号时才检查：非打斗片（安静收尾、静止构图）
 * 本来就应该允许克制写法，用关键词门控只是为了避免刷屏式误报；它不参与生成规则，
 * 生成端是否按打斗处理仍由写手 LLM 的场景判断决定（见 scene-motion-policy.ts）。
 */

export interface H3ShotInterval {
  number: number;
  start: number;
  end: number;
  seconds: number;
  text: string;
}

const SHOT_MARKER_PATTERN = /(?:^|\s)\[Shot\s+(\d+)\](?:\s+At\s+(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?,)?/g;

/**
 * 打斗信号：用于决定是否跑"放不放得下"这一类动作检查，以及是否给分镜师武打样本。
 *
 * 三种语言各一条：#762 第三版是全日文脚本（パンチ / 肘打ち / 殴る音 / 右フック / 吹っ飛ぶ），
 * 只认中文和英文时信号数是 1，模板因此没有触发——用户看到的就是"打半天没碰到人"。
 */
const COMBAT_SIGNAL_PATTERNS = [
  /拳|掌|肘|膝|踢|踹|劈|斩|刺|格挡|招架|闪避|反击|追击|擒|摔|缠斗|交手|对决|对战|打斗|兵刃|刀|剑|枪|棍|鞭|锤|斧|镖|弩|机甲|妖兽/,
  /\bpunch|\bkick|\bstrike|\bslash|\bthrust|\bparry|\bblock(?:s|ed|ing)?\b|\bdodge|\bcounter|\bgrapple|\bduel|\bfight|\bcombat|\bblade|\bsword|\bfist|\bweapon/i,
  /パンチ|キック|殴打|殴(?:る|られ|っ|り)|なぐ|蹴(?:る|り)|膝蹴|肘打ち|張り手|フック|ジャブ|乱闘|決闘|喧嘩|吹っ飛|吹き飛|ダウン/,
  // 流派名与招式名（洪拳、蔡李佛、转马挂拳…）同样说明这段在打，见 combat-schools.ts。
  COMBAT_SCHOOL_SIGNAL_PATTERN,
];

const OCCLUSION_FULL_FRAME_PATTERNS = [
  /(?:遮满|铺满|填满|占满|充满)(?:整个)?(?:画面|画幅|屏幕|镜头)/,
  /\bfills? the (?:entire|whole) frame\b/i,
  /\bfull[-\s]?frame\b/i,
];

const MEDIUM_VORTEX_PATTERNS = [
  /漩涡|涡眼|涡流|传送门|环形空洞|竖立(?:的)?(?:云墙|水墙|烟墙)/,
  /\bvortex|\bwhirlpool|\bmaelstrom|\bportal\b/i,
];

const SLOW_MOTION_PATTERNS = [
  /升格|慢动作|慢镜|慢放/,
  /\bslow[-\s]?mo(?:tion)?\b/i,
  /\bhit[-\s]?stop\b/i,
  /\btime[-\s]?ramp|\bspeed[-\s]?ramp/i,
];

const IMPACT_FRAME_PATTERNS = [/冲击帧|白闪/, /\bimpact frame\b/i];

const DISPLACEMENT_PATTERNS = [
  /倒飞|击飞|踢飞|飞出|撞飞|犁(?:出|开)|滑行/,
  /\bknocked (?:back|airborne)|\bsent flying|\bflies back|\blaunched|\bhurled|\bskids?\b/i,
];

const DURATION_IN_SENTENCE_PATTERN = /\d+(?:\.\d+)?\s*(?:秒|s\b|seconds?\b)/i;

const USER_NO_SLOW_MOTION_PATTERN =
  /(?:不要|别|禁止|无需|避免|杜绝|不用|没有)\s*[^，。；\n]{0,10}(?:慢动作|慢镜|慢放|升格)|\bno slow[-\s]?mo/i;
const USER_NO_CHARGE_PATTERN = /(?:不要|别|禁止|避免|杜绝|不用|没有)\s*[^，。；\n]{0,8}蓄力/;
const USER_NO_DIALOGUE_PATTERN =
  /(?:不要|别|禁止|无|没有|不带)\s*[^，。；\n]{0,8}(?:对白|台词|说话|字幕)|\bno (?:dialogue|dialog|speech|subtitles)\b/i;

const GENERATED_DIALOGUE_PATTERN = /<d>[\s\S]*?<\/d>|\(\s*S\d+(?:\s*,\s*S\d+)*\s*\)/;

/** 复制成正则时保留原有 flags（丢掉 i 会让英文词表整体失效）。 */
function globalPattern(pattern: RegExp) {
  return new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
}

function countPatterns(text: string, patterns: RegExp[]) {
  return patterns.reduce((total, pattern) => total + (text.match(globalPattern(pattern))?.length || 0), 0);
}

function firstMatch(text: string, patterns: RegExp[]) {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[0];
  }
  return null;
}

function sentences(text: string) {
  return text
    .split(/(?<=[。！？!?；;])|\n+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * 从正文解析镜头区间。时间戳缺失时按前一个镜头的结束时间兜底，
 * 保证区间连续、不重叠，且最后一个镜头一直延伸到目标时长。
 */
export function parseH3ShotIntervals(prompt: string, durationInput?: number | null): H3ShotInterval[] {
  const duration = normalizeH3Duration(durationInput);
  const range = h3ProseBodyRange(prompt);
  if (!range) return [];
  const body = prompt.slice(range.start, range.end);
  const markers = [...body.matchAll(SHOT_MARKER_PATTERN)];
  if (!markers.length) return [];
  const starts: number[] = [];
  let cursor = 0;
  markers.forEach((marker, index) => {
    if (index === 0) {
      starts.push(0);
      return;
    }
    // 缺时间戳时沿用上一个已知起点：区间长度为 0，会被下游的 seconds > 0 判据跳过，
    // 而不是回退到 0 造出一个横跨整片的假区间。
    if (marker[2] != null) {
      cursor = Number(marker[2]) * 60 + Number(marker[3]) + Number(`0.${(marker[4] || '').padEnd(3, '0')}`);
    }
    starts.push(cursor);
  });
  return markers.map((marker, index) => {
    const start = starts[index] ?? 0;
    const end = index + 1 < markers.length ? starts[index + 1] ?? start : duration;
    const textStart = (marker.index ?? 0) + marker[0].length;
    const textEnd =
      index + 1 < markers.length ? markers[index + 1].index ?? body.length : body.length;
    return {
      number: Number(marker[1]),
      start,
      end,
      seconds: Math.max(0, Number((end - start).toFixed(3))),
      text: body.slice(textStart, textEnd).trim(),
    };
  });
}

export function combatSignalCount(text: string) {
  return COMBAT_SIGNAL_PATTERNS.reduce(
    (total, pattern) => total + (text.match(globalPattern(pattern))?.length || 0),
    0,
  );
}

/**
 * 打斗相关的"放不放得下"检查，只在正文打斗信号足够多时运行。
 */
export function collectH3ActionTimelineWarnings(
  prompt: string,
  durationInput?: number | null,
): string[] {
  const warnings: string[] = [];
  const intervals = parseH3ShotIntervals(prompt, durationInput);
  if (!intervals.length) return warnings;
  if (combatSignalCount(intervals.map((shot) => shot.text).join('\n')) < 2) return warnings;

  for (const shot of intervals) {
    // 接触、受力和回收可能属于同一次打击；文字密度不能当成出拳数量或超载证据。
    // 纯镜长下限仍由 collectH3ShotDurationWarnings 检查，重型动作组合保留以下提示。
    const expensive = EXPENSIVE_ACTION_MARKERS.filter((marker) => shot.text.includes(marker));
    if (shot.seconds <= 3.5 && expensive.length >= 3) {
      warnings.push(
        `[Shot ${shot.number}] 在 ${shot.seconds.toFixed(1)} 秒里堆了 ${expensive.join('、')}：按耗时成本表放不下，应拆到相邻镜头或删减，不要压缩单个动作的物理时间`,
      );
    }
  }

  return warnings;
}

/**
 * 单镜时长本身是否放得下内容：这是时长算术，不是打斗工艺，所以**不设打斗门控**。
 *
 * 实测 gen 421（15 秒恐怖喜剧）的优化稿把 Shot 2/3/4 写在 00:14.400/00:14.600/00:14.800
 * ——每镜 0.2 秒，却各写了 2–4 秒才演得完的动作。它当时一条告警都没有：末镜过短原本和
 * 动作预算共用"打斗信号 ≥2"的门控，而这条喜剧全文只有一个"摔"字。
 */
export function collectH3ShotDurationWarnings(
  prompt: string,
  durationInput?: number | null,
): string[] {
  const warnings: string[] = [];
  const intervals = parseH3ShotIntervals(prompt, durationInput);
  if (!intervals.length) return warnings;

  for (const shot of intervals) {
    if (shot.seconds > 0 && shot.seconds < H3_MIN_SHOT_SECONDS) {
      warnings.push(
        `[Shot ${shot.number}] 只有 ${shot.seconds.toFixed(2)} 秒（单镜下限 ${H3_MIN_SHOT_SECONDS} 秒）：正文写的动作与镜头语言放不下，会被压缩或直接丢掉；切点应落在剧本给出的区间起点上`,
      );
    }
  }

  const last = intervals[intervals.length - 1];
  if (last.seconds > 0 && last.seconds < H3_MIN_LAST_SHOT_SECONDS) {
    warnings.push(
      `末镜 [Shot ${last.number}] 只有 ${last.seconds.toFixed(2)} 秒：片尾没有读结果的余量，建议至少留 ${H3_MIN_LAST_SHOT_SECONDS} 秒`,
    );
  }
  return warnings;
}

/**
 * 保守启发式：仅检查明确的先后阶段、慢速完成过程与实际 <d> 台词。
 * 不把服装/光线的描述长度当成动作量，也不宣称关键词能精确预测表演时间。
 */
export function collectH3ScreenTimeWarnings(prompt: string, durationInput?: number | null): string[] {
  const warnings: string[] = [];
  for (const shot of parseH3ShotIntervals(prompt, durationInput)) {
    if (shot.seconds <= 0) continue;
    const prose = shot.text.replace(/<d>[\s\S]*?<\/d>/g, '');
    const sequential = prose.match(/随后|随即|然后|接着|之后(?:再)?|结束后|停顿后|\bthen\b|\bafterwards?\b|\bfinally\b/gi)?.length || 0;
    // 两次明确承接意味着至少三个阶段；快打斗仍走既有攻防成本检查。
    if (combatSignalCount(prose) < 2 && sequential >= 2 && shot.seconds < (sequential + 1) * 0.8) {
      warnings.push(`[Shot ${shot.number}] 只有 ${shot.seconds.toFixed(2)} 秒，却描述了至少 ${sequential + 1} 个先后阶段，疑似表演超载：应合并模型自编覆盖、删去自加动作，并按实际操作耗时重编，不能只均分切点`);
    }
    if (shot.seconds < 2 && /逐一亮起|逐枚黯淡|逐渐吞没|环绕结束|无人回应的停顿|\bcompletes? (?:the |an? )?orbit\b|\bone by one\b/i.test(prose)) {
      warnings.push(`[Shot ${shot.number}] 只有 ${shot.seconds.toFixed(2)} 秒，却要求渐变、完整环绕或等待的可读过程，疑似超时：给过程留足时间或去掉模型自加的阶段`);
    }
    const lines = [...shot.text.matchAll(/<d>\s*\[[^\]]+\]([\s\S]*?)<\/d>/g)].map(match => match[1].replace(/<[^>]+>/g, ''));
    const slow = /低沉|慢说|缓慢|独白|slow(?:ly)?|voiceover/i.test(prose);
    const speechSeconds = lines.reduce((total, line) => {
      const cjk = line.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length || 0;
      const words = line.match(/[a-zA-Z]+(?:['’-][a-zA-Z]+)*/g)?.length || 0;
      return total + cjk / (slow ? 3 : 4) + words / (slow ? 2 : 2.5);
    }, 0);
    if (speechSeconds > shot.seconds) {
      warnings.push(`[Shot ${shot.number}] 只有 ${shot.seconds.toFixed(2)} 秒，原句对白保守估计至少需 ${speechSeconds.toFixed(1)} 秒（尚未计停顿），疑似超时：保留原句，重分配发声区间，不靠加速或删台词凑时长`);
    }
  }
  return warnings;
}

/** 收尾、特效、转场、介质与用户否定项检查：与是否打斗无关，始终运行。 */
export function collectH3CraftWarnings(prompt: string, context: MiniMaxH3ContextInput): string[] {
  const warnings: string[] = [];
  const intervals = parseH3ShotIntervals(prompt, context.duration);
  const body = intervals.map((shot) => shot.text).join('\n') || prompt;
  const last = intervals[intervals.length - 1];
  const combatSignals = combatSignalCount(body);

  if (last && (combatSignals >= 2 || /近乎静|归于平寂|near[-\s]?still/i.test(last.text))) {
    // 故事明确要求的结果镜头（倒地的全身构图、收拳定格）允许静止：它不是"收尾僵住"。
    if (isStaticEnding(last.text) && !isResultShotText(last.text)) {
      warnings.push(
        `末镜 [Shot ${last.number}] 以静止收尾：末 1–2 秒应保持镜头运动（持续后拉或横移）并保留呼吸、衣发、尘土等余动，静止造型不超过 1 秒`,
      );
    }
  }

  for (const sentence of sentences(body)) {
    if (OCCLUSION_FULL_FRAME_PATTERNS.some((pattern) => pattern.test(sentence)) && !DURATION_IN_SENTENCE_PATTERN.test(sentence)) {
      warnings.push(
        `遮挡写了"铺满/遮满画面"却没有写死时长：模型会照字面渲染成整屏水墙或黑帧，应压到约三分之二画幅并保留主体轮廓，确需满画须 ≤0.5 秒且每段一次`,
      );
      break;
    }
  }

  const vortex = firstMatch(body, MEDIUM_VORTEX_PATTERNS);
  if (vortex) {
    warnings.push(
      `介质穿越出现"${vortex}"写法：应改为三段式（介质几何→穿入遮满 0.3–1 秒→穿出后定向），禁漩涡、涡眼、传送门与持续空洞`,
    );
  }

  const slowMotion = countPatterns(body, SLOW_MOTION_PATTERNS);
  const impactFrames = countPatterns(body, IMPACT_FRAME_PATTERNS);
  if (slowMotion + impactFrames > 2) {
    warnings.push(
      `升格/慢动作/冲击帧共 ${slowMotion + impactFrames} 处，超过配额：全片 1–2 次，重设备只留给最重的一次接触`,
    );
  }
  for (const sentence of sentences(body)) {
    if (
      SLOW_MOTION_PATTERNS.some((pattern) => pattern.test(sentence)) &&
      DISPLACEMENT_PATTERNS.some((pattern) => pattern.test(sentence))
    ) {
      warnings.push(
        '升格覆盖了位移：升格只给命中瞬间 0.3–0.5 秒，倒飞、犁地与落地必须回到实时，否则会变成持续数秒的静态造型',
      );
      break;
    }
  }

  const userPrompt = String(context.prompt || '');
  if (USER_NO_SLOW_MOTION_PATTERN.test(userPrompt)) {
    const hit = firstMatch(body, SLOW_MOTION_PATTERNS);
    if (hit) warnings.push(`用户明确要求不要慢动作，优化结果仍出现"${hit}"：应保持用户要求的速度，用连续动作与受力衔接体现节奏，不插入停手`);
  }
  if (USER_NO_CHARGE_PATTERN.test(userPrompt) && /蓄力/.test(body)) {
    warnings.push('用户明确要求不要蓄力，优化结果仍出现"蓄力"：应删除蓄力铺垫');
  }
  if (USER_NO_DIALOGUE_PATTERN.test(userPrompt) && GENERATED_DIALOGUE_PATTERN.test(body)) {
    warnings.push('用户明确要求无对白，优化结果仍出现对白块或说话人编号：应删除对白与 (S N) 标记');
  }
  return warnings;
}

/** 人体仿生词只作可见歧义检查，不推断原剧本里是否真的存在某种怪兽。 */
export function collectH3HumanImitationWarnings(prompt: string, context: MiniMaxH3ContextInput): string[] {
  const source = String(context.prompt || '');
  if (!/女子|女人|女性|男子|男人|男性|人类|\bwoman\b|\bwomen\b|\bman\b|\bmen\b|\bhuman\b/i.test(source) ||
      !/模仿|效仿|仿照|借鉴|\bimitat|\bemulat|\binspired by/i.test(source)) return [];
  const warnings: string[] = [];
  for (const shot of parseH3ShotIntervals(prompt, context.duration)) {
    if (/甩尾|尾扫|\btail[ -]?(?:sweep|whip)/i.test(shot.text) &&
        !/扫腿|扫踢|扫堂腿|\bsweeping (?:leg|kick)|\bleg sweep/i.test(shot.text)) {
      warnings.push(`[Shot ${shot.number}] 人体仿生动作仍写尾部攻击，未写转体带动扫腿；明确原演员和实际身体动作，不要把模仿对象实体化`);
    }
    if (/重爪|爪击|\bclaw (?:strike|attack|slam)/i.test(shot.text) &&
        !/手掌|手指|掌击|掌根|\bhand\b|\bfingers?\b|\bpalm\b/i.test(shot.text)) {
      warnings.push(`[Shot ${shot.number}] 人体仿生动作仍写爪部攻击，未写手掌或手指路径；保留力量效果，用原演员的人体招式表达`);
    }
  }
  return warnings;
}

/** 校验器与 index.ts 统一调用的入口。 */
export function collectH3CombatWarnings(prompt: string, context: MiniMaxH3ContextInput): string[] {
  return [
    ...collectH3ShotDurationWarnings(prompt, context.duration),
    ...collectH3ActionTimelineWarnings(prompt, context.duration),
    ...collectH3ScreenTimeWarnings(prompt, context.duration),
    ...collectH3CraftWarnings(prompt, context),
    ...collectH3HumanImitationWarnings(prompt, context),
  ];
}
