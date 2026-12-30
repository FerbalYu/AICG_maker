import { AppError } from './errors.js';
import { STORYBOARD_VIDEO_TARGETS, type StoryboardVideoInput, type StoryboardVideoAnalysis } from '../shared/storyboard-video.js';
import type { StoryboardReferenceRole } from '../shared/storyboard-plan.js';

const invalid = (message: string) => new AppError({ code: 'STORYBOARD_VIDEO_INPUT_INVALID', message, status: 400 });
export function parseStoryboardVideoInput(raw: Record<string, unknown>): StoryboardVideoInput {
  const start = raw.start_seconds;
  const end = raw.end_seconds;
  const duration = raw.duration_seconds;
  if (typeof raw.video_url !== 'string' || !/^\/media\/(?!.*(?:\.\.|[\\?#]))[^\s]+$/.test(raw.video_url)) throw invalid('请先上传本机视频。');
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < 4 || end - start > 15.001) throw invalid('请选择原片中连续的 4–15 秒片段。');
  if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 4 || duration > 15) throw invalid('目标时长须为 4–15 秒的整数。');
  if (typeof raw.aspect_ratio !== 'string' || !['16:9', '9:16', '1:1', '2:3', '3:2', '4:3', '3:4'].includes(raw.aspect_ratio)) throw invalid('请选择有效画幅。');
  const images = raw.image_urls ?? [];
  const bindings = raw.bindings ?? [];
  if (!Array.isArray(images) || images.length > 8 || images.some(url => typeof url !== 'string' || !url.trim())) throw invalid('视频复刻最多添加 8 张外观参考图。');
  if (!Array.isArray(bindings) || bindings.length !== images.length) throw invalid('请指定每张图片的替换对象。');
  const targets = bindings.map((value: unknown, index: number) => {
    const binding = value as Record<string, unknown> | null;
    if (!binding || binding.image !== index + 1 || typeof binding.target !== 'string' || !Object.hasOwn(STORYBOARD_VIDEO_TARGETS, binding.target)) throw invalid('图片分工必须逐图指定为角色 A、角色 B、场景或画风。');
    return { image: index + 1, target: binding.target as keyof typeof STORYBOARD_VIDEO_TARGETS };
  });
  if (raw.instruction != null && (typeof raw.instruction !== 'string' || raw.instruction.length > 2000)) throw invalid('创作要求最多 2000 字。');
  return { video_url: raw.video_url, start_seconds: start, end_seconds: end, duration_seconds: duration, aspect_ratio: raw.aspect_ratio, image_urls: images as string[], bindings: targets, instruction: typeof raw.instruction === 'string' ? raw.instruction.trim() : '' };
}

export function assertStoryboardVideoTimeline(input: StoryboardVideoInput, understanding: StoryboardVideoAnalysis['understanding']) {
  if (understanding.analysisStatus === 'BLOCKED' || !understanding.restatement.trim() || !understanding.shots.length || understanding.shots.length > 12) throw new AppError({ code: 'STORYBOARD_VIDEO_UNDERSTANDING_INVALID', message: '未得到可核对的镜头理解，请调整片段后重试。', status: 502, retryable: true });
  let cursor = input.start_seconds;
  for (const [index, shot] of understanding.shots.entries()) {
    if (shot.index !== index + 1 || !Number.isFinite(shot.startSeconds) || !Number.isFinite(shot.endSeconds) || Math.abs(shot.startSeconds - cursor) > 0.05 || shot.endSeconds <= shot.startSeconds || shot.endSeconds > input.end_seconds + 0.05) throw new AppError({ code: 'STORYBOARD_VIDEO_TIMELINE_INVALID', message: '反推镜头未连续覆盖所选原片区间，请重新分析。', status: 502, retryable: true });
    cursor = shot.endSeconds;
  }
  if (Math.abs(cursor - input.end_seconds) > 0.05) throw new AppError({ code: 'STORYBOARD_VIDEO_TIMELINE_INVALID', message: '反推镜头未覆盖片段结尾，请重新分析。', status: 502, retryable: true });
}

/** Largest remainders preserve proportions and the exact output duration in tenths. */
export function storyboardVideoDurations(input: StoryboardVideoInput, shots: StoryboardVideoAnalysis['understanding']['shots']) {
  const spans = shots.map(shot => shot.endSeconds - shot.startSeconds);
  const total = spans.reduce((sum, span) => sum + span, 0);
  const exact = spans.map(span => span / total * input.duration_seconds * 10);
  const ticks = exact.map(value => Math.floor(value));
  const order = exact.map((value, index) => ({ index, fraction: value - ticks[index] })).sort((a, b) => b.fraction - a.fraction);
  const missing = input.duration_seconds * 10 - ticks.reduce((sum, value) => sum + value, 0);
  for (let i = 0; i < missing; i++) ticks[order[i].index]++;
  if (ticks.some(value => value < 1)) throw new AppError({ code: 'STORYBOARD_VIDEO_SHOT_TOO_SHORT', message: '存在不足 0.1 秒的切镜，无法在目标时长内保留；请调整片段或增加时长。', status: 400 });
  return ticks.map(value => value / 10);
}

export function storyboardVideoMaterials(analysis: StoryboardVideoAnalysis) {
  const budget = Math.min(8, 12 - analysis.input.image_urls.length, analysis.frames.length);
  const frames = Array.from({ length: budget }, (_, index) => analysis.frames[Math.round(index * (analysis.frames.length - 1) / Math.max(1, budget - 1))]);
  const images = [...analysis.input.image_urls, ...frames.map(frame => frame.url)];
  const bindings = analysis.input.bindings;
  return { frames, images, bindings };
}

export function storyboardVideoCompileSystem() {
  return [
    '你是复刻镜头计划编译师。把已确认的视频理解与图片分工合成唯一镜头计划。只输出中文 JSON。',
    '视频提供动作阶段、攻防顺序、受力方向、轴线、摄影与切镜节奏。图片仅在指定用途内替换外观；用户明确纠正优先。不能因静态人物图姿态改变动作，不能加入招式、停顿、定格或新切镜。',
    '角色 A/B 按已确认的原片理解固定，不因服装或图片顺序交换角色。人物图只改指定角色，场景图只改环境，画风图只改色材媒介。借用内容必须说明对象。不把原片人物脸、衣服继承到已替换的角色。',
    '提供的是带 PTS 的离散帧，不是连续视频，也没有听过音轨。看不清的接触、速度与中间阶段保留不确定性，不把猜测写成事实；声音仅作为创作设计或原声后期交接，不声称已复制原声。',
    '逐镜严格按给定 index、数量、顺序和时长填充；不重拆、不合并、不删镜。空间参考与动作冲突时在 uncertainties 中写出需要调整之处，不擅自删除动作。',
    '每镜 references 只能使用给出的编号及用途，明确 use 和 avoid。不得给未出现的角色自动添加外观。参考编号属于本次合成素材清单，不是上传次序。',
    '同步正文时，以用户的当前正文为唯一创作依据，保留事件、次序、声音、文字与参考分工，只整理字段；原片时间和镜数仍由证据固定，不能伪造新的来源。无法保留时返回 error。',
    '结构：{"title":"","logline":"","prompt":"视觉总述、外观替换、整体声音、禁止项，不重复时间轴","subject_locks":[""],"observed_facts":[{"text":"仅描述实际可见事实","confidence":"high|medium|low"}],"shots":[{"index":1,"duration_sec":3,"shot_size":"","angle":"","camera":"","start_state":"","action":"具体画面与动作","end_state":"","continuity":"","sound":"","transition":"","references":[{"image":1,"role":"motion|identity|scene|palette","use":"指定借用内容","avoid":"不继承内容"}]}],"continuity_notes":[""],"uncertainties":[""]}',
  ].join('\n');
}

export const storyboardVideoRole = (target: keyof typeof STORYBOARD_VIDEO_TARGETS): StoryboardReferenceRole => target === 'scene' ? 'scene' : target === 'style' ? 'palette' : 'identity';
