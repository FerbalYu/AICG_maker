/**
 * Deterministic shot-to-shot continuity checks for the storyboard pipeline.
 *
 * The story is written as one paragraph per shot, so every paragraph break is
 * a cut. A cut may change shot size, angle and camera position, but it may
 * never change a person's physical state: if a beat ends with someone
 * kneeling, the next beat has to start kneeling and spend a visible action on
 * standing up. This module detects that jump (the "上一秒还跪，切镜就站起来"
 * failure) and repairs it instead of failing the whole analysis, following the
 * sanitizer's repair-first convention.
 */

export type StoryboardPostureKey = 'stand' | 'sit' | 'squat' | 'kneel' | 'lie' | 'prone';

interface PostureDefinition {
  key: StoryboardPostureKey;
  label: string;
  /** Source of a /gu regex matching the posture as an ongoing state. */
  state: string;
  /** Source of a regex matching an explicit, visible transition into the posture. */
  transition: string;
}

const POSTURES: PostureDefinition[] = [
  {
    key: 'stand',
    label: '站姿',
    state: '站(?:着|立|定|直|起|稳|在|了)|(?<![车网电汽加])站(?!台)',
    transition: '起身|站起来|站起|站直|站起身|爬起|撑起|直起|立起|爬起来|撑起来|站了?起来',
  },
  { key: 'sit', label: '坐姿', state: '坐(?:着|下|在|到|起|回)', transition: '坐下|坐回|坐起|坐了?下去|坐上' },
  { key: 'squat', label: '蹲姿', state: '蹲(?:着|下|在|到|起)', transition: '蹲下|蹲了?下去' },
  { key: 'kneel', label: '跪姿', state: '跪(?:着|下|在|到|起)', transition: '跪下|屈膝|单膝|双膝' },
  { key: 'lie', label: '躺姿', state: '躺(?:着|下|在|到|起)', transition: '躺下|躺倒|躺了?下去|倒下|跌倒|摔倒|跌坐' },
  { key: 'prone', label: '趴姿', state: '趴(?:着|下|在|到|起)|俯卧', transition: '趴下|扑倒|趴倒在?' },
];

const POSTURE_BY_KEY = new Map(POSTURES.map((item) => [item.key, item]));

interface PostureHit {
  key: StoryboardPostureKey;
  index: number;
}

function matchPostures(text: string): PostureHit[] {
  const hits: PostureHit[] = [];
  POSTURES.forEach((posture) => {
    for (const match of text.matchAll(new RegExp(posture.state, 'gu'))) {
      hits.push({ key: posture.key, index: match.index ?? 0 });
    }
  });
  return hits.sort((left, right) => left.index - right.index);
}

function hasTransition(text: string, key: StoryboardPostureKey): boolean {
  const posture = POSTURE_BY_KEY.get(key);
  if (!posture) return false;
  return new RegExp(posture.transition, 'u').test(text);
}

export interface StoryboardContinuityIssue {
  /** 1-based index of the paragraph (shot) that opens in the wrong state. */
  shot: number;
  from: StoryboardPostureKey;
  to: StoryboardPostureKey;
  from_label: string;
  to_label: string;
  detail: string;
}

export function findStoryContinuityIssues(paragraphs: string[]): StoryboardContinuityIssue[] {
  const issues: StoryboardContinuityIssue[] = [];
  for (let i = 1; i < paragraphs.length; i += 1) {
    const previous = paragraphs[i - 1] ?? '';
    const current = paragraphs[i] ?? '';
    const fromHits = matchPostures(previous);
    const toHits = matchPostures(current);
    const from = fromHits.at(-1);
    const to = toHits[0];
    if (!from || !to || from.key === to.key) continue;
    // A posture change is legitimate only when some beat actually performs it:
    // either the previous beat ends with the transition, or the new beat plays it.
    if (hasTransition(previous, to.key) || hasTransition(current, to.key)) continue;
    const fromLabel = POSTURE_BY_KEY.get(from.key)?.label ?? from.key;
    const toLabel = POSTURE_BY_KEY.get(to.key)?.label ?? to.key;
    issues.push({
      shot: i + 1,
      from: from.key,
      to: to.key,
      from_label: fromLabel,
      to_label: toLabel,
      detail: `第 ${i} 段结束时人物是${fromLabel}，第 ${i + 1} 段开头直接变成${toLabel}，中间没有可见的过渡动作`,
    });
  }
  return issues;
}

const SUBJECT_STOP = /[\s，。；、！？：:（）()[\]「」“”"'…—]/u;
const SUBJECT_LEAD_NOISE =
  /^(?:正|正在|已|已经|仍|仍然|依旧|还是|突然|忽然|缓缓|慢慢|渐渐|先|又|才|就|却|一边|再|便|只|只是|一直|忍不住|下意识|踉跄|急|匆忙|连忙|赶紧|然后|接着|随后|于是|终于|只好|只得|马上|立刻)+/u;

const POSTURE_CHARS = '站|坐|蹲|跪|躺|趴';
const SUBJECT_CLAUSE_SPLIT = /^.*(?:看|望|盯|说|喊|叫|走|跑|冲|退|转|靠|扶|拉|推|抱|指|挥)/u;

function subjectBeforePosture(text: string, key: StoryboardPostureKey): string {
  const posture = POSTURE_BY_KEY.get(key);
  if (!posture) return '';
  const hits = [...text.matchAll(new RegExp(posture.state, 'gu'))];
  const last = hits.at(-1);
  if (!last || last.index === undefined) return '';
  const before = text.slice(Math.max(0, last.index - 14), last.index);
  const segment = before.split(SUBJECT_STOP).filter(Boolean).at(-1) ?? '';
  const trimmed = segment.replace(SUBJECT_LEAD_NOISE, '').slice(-8);
  if (!trimmed) return '';
  // "他站着看她跪下" must yield 她, not the whole leading clause; if the
  // subject still carries another posture after that, give up rather than
  // writing a clause that belongs to the wrong character.
  const stripped = trimmed.replace(SUBJECT_CLAUSE_SPLIT, '');
  const subject = stripped || trimmed;
  return new RegExp(POSTURE_CHARS, 'u').test(subject) ? '' : subject;
}

function transitionClause(from: StoryboardPostureKey, to: StoryboardPostureKey, subject: string): string {
  if (to === 'stand') {
    if (from === 'kneel') return `${subject}撑着地面缓缓起身，`;
    if (from === 'squat') return `${subject}直起身子站起，`;
    if (from === 'sit') return `${subject}撑着身侧起身，`;
    if (from === 'lie' || from === 'prone') return `${subject}撑着地面爬起，`;
    return `${subject}站起身，`;
  }
  if (to === 'sit') return from === 'stand' ? `${subject}先坐下，` : `${subject}坐起身，`;
  if (to === 'kneel') return `${subject}屈膝跪下，`;
  if (to === 'squat') return `${subject}蹲下身，`;
  if (to === 'lie') return `${subject}躺下，`;
  if (to === 'prone') return `${subject}趴下，`;
  return '';
}

export interface StoryboardContinuityRepair {
  script: string;
  repairs: string[];
  issues: StoryboardContinuityIssue[];
}

function splitParagraphs(script: string): string[] {
  return script
    .split(/\r?\n+/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function repairStoryContinuity(script: string): StoryboardContinuityRepair {
  const paragraphs = splitParagraphs(script);
  if (paragraphs.length < 2) return { script, repairs: [], issues: [] };
  const issues = findStoryContinuityIssues(paragraphs);
  if (!issues.length) return { script, repairs: [], issues };
  const repairs: string[] = [];
  issues.forEach((issue) => {
    const index = issue.shot - 1;
    const previous = paragraphs[index - 1] ?? '';
    const current = paragraphs[index] ?? '';
    const subject = subjectBeforePosture(previous, issue.from);
    const clause = subject ? transitionClause(issue.from, issue.to, subject) : '';
    if (!clause) {
      repairs.push(`第 ${issue.shot} 段开头缺少过渡动作（无法确定动作主体，未自动补写）`);
      return;
    }
    const label = current.match(/^\[[^\]\n]*\]\s*/u);
    const insertAt = label ? label[0].length : 0;
    paragraphs[index] = `${current.slice(0, insertAt)}${clause}${current.slice(insertAt)}`;
    repairs.push(`第 ${issue.shot} 段开头补出过渡动作：${clause.replace(/，$/u, '')}`);
  });
  return { script: paragraphs.join('\n'), repairs, issues };
}

interface ShotLike {
  start_state?: string;
  end_state?: string;
}

function comparable(value: string): string {
  return value.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

/**
 * Makes the shot ledger honest: the state a shot ends in is the state the next
 * shot starts in. Empty `start_state` is filled from the previous `end_state`,
 * and a `start_state` that silently drops it keeps the model's wording but is
 * prefixed with the carried-over state.
 */
export function enforceShotStateCarryOver<T extends ShotLike>(shots: T[]): T[] {
  const result = [...shots];
  for (let i = 0; i < result.length - 1; i += 1) {
    if ((result[i].end_state ?? '').trim()) continue;
    const nextStart = (result[i + 1].start_state ?? '').trim();
    if (nextStart) result[i] = { ...result[i], end_state: nextStart.slice(0, 260) };
  }
  for (let i = 1; i < result.length; i += 1) {
    const previousEnd = (result[i - 1].end_state ?? '').trim();
    if (!previousEnd) continue;
    const current = (result[i].start_state ?? '').trim();
    if (!current) {
      result[i] = { ...result[i], start_state: previousEnd.slice(0, 260) };
      continue;
    }
    if (comparable(current).includes(comparable(previousEnd))) continue;
    result[i] = { ...result[i], start_state: `${previousEnd}；${current}`.slice(0, 260) };
  }
  return result;
}
