/**
 * 计划层的一次生成承载力检查。
 *
 * 长视频的「一段」就是**一次视频生成**（一次 createGeneration = 一条视频）。一段里
 * 可以写多个 [Shot N]（这是设计意图），但每次生成能可靠演出的东西有上限：实测
 * 《夜路地の連打と右フック》15 秒一段里写了 3 个镜头、7 次命中、1 次击飞和 1 个末
 * 状态，成片里决定性的一勾拳变成了普通倒地，末帧也从"倒地的全身"变成了面部近景。
 *
 * 这里按项目自己的成本表（server/combat-craft.ts）对**规划器写出的时间区间**计价，
 * 拦的是结构性错误：决定性事件（击飞/倒地）与其它动作或末状态挤在同一镜。
 * 检查是确定性的，不调用模型。
 */

/** 一次打击（成本 0.4–0.8 秒，取中值计价）。 */
const STRIKE_PHRASES = /直拳|勾拳|摆拳|刺拳|上勾拳|肘击|顶膝|膝击|踢|重击|重拳|连击/g;
/** 拟声与冲击描述词：不是动作，不计成本。 */
const SOUND_NOISE = /拳击声|击打声|挥击声|拍击声|拳声|肘击声|闷响|落地声|撞击声|冲击声/g;
const IMPACT_WORD = /拳峰|拳击/g;
/** 决定性事件：人被击飞、击退、打趴、倒地。 */
const KNOCKDOWN = /飞|击退|打退|撞飞|打趴|摔倒|倒地|趴下|仰面倒地/;
/** 结果/末状态镜头：倒地后的全身构图、收拳、余动、血污、末帧。 */
const RESULT_SHOT = /末帧|结尾画面|最后给出|定格|收拳|余动|胸口急促起伏|全身入画|全身构图|血污|肿成半开/;
/** 结果镜头允许静止；只有"打斗停在原地不动"才是问题。 */
const STATIC_STANDOFF = /静止对峙|近乎静止|原地不动|立定不动/;

const STRIKE_COST = 0.6;
const KNOCKDOWN_COST = 2.0;
const RESULT_COST = 1.5;
const KNOCKDOWN_MIN_SECONDS = 2.0;
const RESULT_MIN_SECONDS = 1.5;

export interface LongVideoShotRange {
  /** 1 起的区间序号。 */
  index: number;
  start: number;
  end: number;
  seconds: number;
  text: string;
}

export interface LongVideoShotBudgetIssue {
  range: number;
  code:
    | 'DECISIVE_WITH_OTHER_ACTIONS'
    | 'DECISIVE_WITH_RESULT'
    | 'KNOCKDOWN_TOO_SHORT'
    | 'RESULT_TOO_SHORT'
    | 'DENSITY_OVER_BUDGET'
    | 'STATIC_STANDOFF_ENDING';
  message: string;
}

/** 取出计划稿里的动作正文：优先 integrated_multimodal_description，其次 detailed_description。 */
function actionBody(planPrompt: string): string {
  const text = String(planPrompt || '');
  const marker = /integrated_multimodal_description|detailed_description/.exec(text);
  return marker ? text.slice(marker.index) : text;
}

/**
 * 解析规划器写出的时间区间：`0.0-4.8s 第一交锋…4.8-9.6s 第二交锋…`。
 * 规划器把它们连排在一行里，所以按标记位置切，而不是按行切。
 */
export function parseLongVideoShotRanges(planPrompt: string): LongVideoShotRange[] {
  const body = actionBody(planPrompt);
  const pattern = /(\d+(?:\.\d+)?)\s*[-–—~至]\s*(\d+(?:\.\d+)?)\s*s/gi;
  const marks: { start: number; end: number; from: number; to: number }[] = [];
  for (const match of body.matchAll(pattern)) {
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    marks.push({ start, end, from: match.index ?? 0, to: (match.index ?? 0) + match[0].length });
  }
  return marks.map((mark, index) => {
    const next = marks[index + 1];
    const text = (next ? body.slice(mark.to, next.from) : body.slice(mark.to)).trim();
    return { index: index + 1, start: mark.start, end: mark.end, seconds: Number((mark.end - mark.start).toFixed(2)), text };
  });
}

function countStrikes(text: string): number {
  const cleaned = text.replace(SOUND_NOISE, ' ').replace(IMPACT_WORD, ' ');
  const specific = cleaned.match(STRIKE_PHRASES)?.length ?? 0;
  const rest = cleaned.replace(STRIKE_PHRASES, ' ');
  const bare = rest.match(/(?:拳|肘)(?!声)/g)?.length ?? 0;
  return specific + bare;
}

/**
 * 一次生成能装下多少：按成本表给区间里的动作计价，超过区间时长就是装不下。
 * 结构性错误（决定性事件与末状态同镜）单独报，因为它们不是"挤一点"而是必丢。
 */
export function checkLongVideoShotBudget(planPrompt: string): LongVideoShotBudgetIssue[] {
  const issues: LongVideoShotBudgetIssue[] = [];
  for (const range of parseLongVideoShotRanges(planPrompt)) {
    const strikes = countStrikes(range.text);
    const knockdown = KNOCKDOWN.test(range.text);
    const result = RESULT_SHOT.test(range.text);
    if (knockdown && strikes >= 2) {
      issues.push({
        range: range.index,
        code: 'DECISIVE_WITH_OTHER_ACTIONS',
        message: `第 ${range.index} 个区间（${range.start}–${range.end} 秒）里，击飞/倒地这类决定性事件和另外 ${strikes} 次打击挤在同一镜：一次生成演不出这种密度，模型会丢掉因果，只剩互殴`,
      });
    }
    if (knockdown && result) {
      issues.push({
        range: range.index,
        code: 'DECISIVE_WITH_RESULT',
        message: `第 ${range.index} 个区间（${range.start}–${range.end} 秒）里，击飞/倒地和末状态（倒地后的全身构图）挤在同一镜：末状态必须独占一镜，否则末帧会变成倒地者的面部近景`,
      });
    }
    if (knockdown && range.seconds < KNOCKDOWN_MIN_SECONDS) {
      issues.push({
        range: range.index,
        code: 'KNOCKDOWN_TOO_SHORT',
        message: `第 ${range.index} 个区间只有 ${range.seconds} 秒，装不下击飞与落地（至少 ${KNOCKDOWN_MIN_SECONDS} 秒）`,
      });
    }
    if (result && range.seconds < RESULT_MIN_SECONDS) {
      issues.push({
        range: range.index,
        code: 'RESULT_TOO_SHORT',
        message: `第 ${range.index} 个区间只有 ${range.seconds} 秒，末状态镜头至少 ${RESULT_MIN_SECONDS} 秒，否则末帧来不及落到要求的构图`,
      });
    }
    const cost = strikes * STRIKE_COST + (knockdown ? KNOCKDOWN_COST : 0) + (result ? RESULT_COST : 0);
    if (cost > range.seconds) {
      issues.push({
        range: range.index,
        code: 'DENSITY_OVER_BUDGET',
        message: `第 ${range.index} 个区间（${range.start}–${range.end} 秒）按成本表约需 ${cost.toFixed(1)} 秒（${strikes} 次打击${knockdown ? ' + 击飞落地' : ''}${result ? ' + 末状态' : ''}），超过区间时长 ${range.seconds} 秒`,
      });
    }
    if (STATIC_STANDOFF.test(range.text)) {
      issues.push({
        range: range.index,
        code: 'STATIC_STANDOFF_ENDING',
        message: `第 ${range.index} 个区间把打斗收在原地不动：动作镜头要留余动，静止只允许出现在结果镜头`,
      });
    }
  }
  return issues;
}

/** 拼成给规划器看的修正说明。 */
export function longVideoShotBudgetSummary(issues: LongVideoShotBudgetIssue[]): string {
  return issues.map(issue => issue.message).join('；');
}

/** 给用户看的简短说明。 */
export function longVideoShotBudgetNotice(issues: LongVideoShotBudgetIssue[]): string {
  if (!issues.length) return '';
  return `计划的动作密度超出一次视频生成的承载力：${longVideoShotBudgetSummary(issues)}。已自动让规划器重排区间；仍然超限的话，请把这一段拆成更短的段（设置里可逐段改秒数）。`;
}
