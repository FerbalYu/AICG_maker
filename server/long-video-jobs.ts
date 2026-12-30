import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { Express, Request, Response } from 'express';
import { AppError, safeStoredMessage } from './errors.js';
import { CHAT_MAX_TOKENS } from './chat-budget.js';
import { looksLikeLostUnicode, repairH3DialoguePolicy, localizeCantoneseDialogue } from './h3-dialogue-policy.js';
import { STORYBOARD_OBSERVE_SYSTEM, STORYBOARD_SYSTEM, parseStoryboardReview, storyboardCanProceed, storyboardFingerprint } from './long-video-storyboard.js';
import { validateLongVideoDirection, longVideoDirectionDirective, applyLongVideoStyle, LONG_VIDEO_DIRECTOR_SYSTEM } from './long-video-direction.js';
import { compileCharacterReferences, characterReferenceError, type CharacterSnapshot, type CharacterBinding } from '../shared/character-profiles.js';
import { assembleLongVideo, previewLongVideoSeam, inspectLongVideoSegment, extractStoryboardFrames, quantizeLongVideoTrim, resolveLongVideoMedia } from './long-video-media.js';
import { prepareContinuationAsset } from './video-continuation.js';
import {
  longVideoContinuationMode,
  parseVideoContinuationMode,
  videoContinuationAnchorNote,
  videoContinuationDirective,
  type VideoContinuationMode,
} from '../shared/video-continuation.js';
import { longVideoCharacters, longVideoCanAssemble, longVideoDurations, longVideoDurationLimits, validateLongVideoDurations, longVideoSceneSetting, longVideoSegmentRedoReason, longVideoBranchReason, longVideoTransitionMode, resolveLongVideoPostProcess, type LongVideoCastMember, type LongVideoCreateInput, type LongVideoJob, type LongVideoScene, type LongVideoSummary, type LongVideoSegment, type LongVideoSegmentUpdate } from '../shared/long-video.js';
import { validateVideoPostProcess } from '../shared/video-post-process.js';
import { longVideoHasProduction, type LongVideoSettingsUpdate } from '../shared/long-video.js';
import { LONG_VIDEO_DURATION_SYSTEM, parseLongVideoDurationEstimate } from './long-video-duration.js';
import { assembleLongVideoSubjectAnchor } from './long-video-subject-anchor.js';
import { checkLongVideoShotBudget, longVideoShotBudgetNotice, longVideoShotBudgetSummary } from './long-video-shot-budget.js';
import { LONG_VIDEO_PLANNER_SYSTEM, longVideoPlannerUser } from './long-video-planner.js';

import type { SceneSnapshot } from '../shared/scene-profiles.js';

interface Asset { id: number; generation_id: number; kind: string; status?: string | null; local_path?: string | null; error_message?: string | null }
interface Generation { id: number; status: string; error_message?: string | null; assets?: Asset[] }
interface Row { payload_json: string; pause_requested: number }
type ChatContent = string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
/** 本段 H3 优化入参：与创作栏共用同一套素材清单/分镜计划/模仿链路。 */
export interface LongVideoH3OptimizeInput {
  prompt: string;
  durationSeconds: number;
  aspectRatio: string;
  referenceImageUrls: string[];
  referenceAudioUrls: string[];
  characters: CharacterSnapshot[];
  bindings: CharacterBinding[];
  direction?: LongVideoJob['direction'];
  anchorPictureNotes?: Record<number, string>;
}
export interface LongVideoH3OptimizeResult {
  prompt: string;
  warning?: string | null;
  reverted?: boolean;
  provider?: string | null;
  model?: string | null;
  shotPlan?: string | null;
  metrics?: {
    duration_ms: number;
    stages: Array<{ name: string; duration_ms: number }>;
    chat_calls: Array<{ label: string; duration_ms: number; ok: boolean }>;
    plan_cache?: Array<{ name: string; hit: boolean }>;
  };
}
export interface LongVideoDependencies {
  mediaRoot: string;
  run(sql: string, params?: unknown[]): Promise<unknown>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  binding(): LongVideoJob['binding'];
  /** 把「供应源 + 模型」解析成任务绑定；找不到供应源时返回 null。 */
  resolveVideoBinding?(input: { providerId: number | null; modelId: string }): Promise<LongVideoJob['binding'] | null>;
  chat(system: string, user: ChatContent, maxTokens: number): Promise<{ prompt: string; model: string }>;
  characters?(ids: unknown): Promise<CharacterSnapshot[]>;
  scene?(id: string): Promise<SceneSnapshot>;
  syncItem?(job: LongVideoJob): Promise<void>;
  /** 删除任务时收回 item 归属；素材、generations 与本地文件一律不动。 */
  removeItems?(jobId: string): Promise<void>;
  createGeneration(input: { generation_id?: number; longVideoJobId?: string; longVideoSegment?: number; longVideoAttempt?: number; prompt: string; model: string; duration: number; resolution: string; aspect_ratio: string; reference_image_urls: string[]; reference_audio_urls?: string[]; character_context?: { profiles: CharacterSnapshot[]; bindings: CharacterBinding[] }; idempotencyKey: string }): Promise<{ id?: number; assetId?: number; __error?: unknown }>;
  /** 提交前跑 H3 素材清单 → 分镜计划 → 模仿；缺省时沿用旧的长视频导演路径。 */
  h3Optimize?(input: LongVideoH3OptimizeInput): Promise<LongVideoH3OptimizeResult>;
  generation(id: number): Promise<Generation | undefined>;
  asset(id: number): Promise<Asset | undefined>;
  recoverGeneration(key: string): Promise<number | {id:number;assetId:number} | undefined>;
  respondError(res: Response, error: unknown, fallback: { code: string; message: string; status: number }): void;
  idempotencyKey(req: Request): string | null;
  pollIntervalMs?: number;
}
function fail(message: string, status = 409, code = 'LONG_VIDEO_CONFLICT'): never { throw new AppError({ code, message, status }); }
function objectJson(text: string): Record<string, unknown> {
  try {
    const clean = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const value = JSON.parse(clean);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Return a structured failure rather than guessing or splitting the story by punctuation. */ }
  return fail('模型未返回有效计划或检查结果，请重试或手动编辑', 502, 'LONG_VIDEO_CHAT_FORMAT');
}
function text(value: unknown, name: string, max = 12_000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(`${name}须为非空文字，且不超过 ${max} 字符`, 400, 'LONG_VIDEO_INPUT_INVALID');
  if (looksLikeLostUnicode(value)) fail(`${name}疑似编码损坏，请通过 UTF-8 提交完整原文`, 400, 'PROMPT_ENCODING_INVALID');
  return value.trim();
}
function transitionMode(value: unknown): NonNullable<LongVideoSegment['transitionMode']> {
  if (value == null) return 'continue';
  if (!['continue', 'cut', 'scene-change'].includes(String(value)) || typeof value !== 'string') fail('镜头关系须为连续承接、同场景切镜或换场景', 400, 'LONG_VIDEO_TRANSITION_INVALID');
  return value as NonNullable<LongVideoSegment['transitionMode']>;
}
function continuationModeValue(value: unknown): VideoContinuationMode {
  try { return parseVideoContinuationMode(value, 'last_frame'); }
  catch { return fail('接帧方式须为不接入、末帧指明为首帧或末秒 12 帧接触表', 400, 'LONG_VIDEO_CONTINUATION_INVALID'); }
}
/** 推导字段可选：缺失即不产出，条目不合规则跳过，不因为一项人物写法废掉整份计划。 */
function plannedCast(value: unknown): LongVideoCastMember[] {
  if (value == null) return [];
  if (!Array.isArray(value)) return fail('人物列表必须是数组', 400, 'LONG_VIDEO_PLAN_INVALID');
  return value.flatMap(raw => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const appearance = typeof item.appearance === 'string' ? item.appearance.trim() : '';
    if (!name || !appearance || name.length > 120 || appearance.length > 2000) return [];
    return [{
      name, appearance,
      role: item.role === 'supporting' ? 'supporting' as const : 'lead' as const,
      voice: typeof item.voice === 'string' && item.voice.trim() ? item.voice.trim().slice(0, 600) : undefined,
      firstSegment: Number.isInteger(item.firstSegment) ? Number(item.firstSegment) : undefined,
    }];
  });
}
function plannedScenes(value: unknown): LongVideoScene[] {
  if (value == null) return [];
  if (!Array.isArray(value)) return fail('场景列表必须是数组', 400, 'LONG_VIDEO_PLAN_INVALID');
  const seen = new Set<string>();
  return value.flatMap(raw => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    if (!id || !description || seen.has(id) || id.length > 120 || description.length > 2000) return [];
    seen.add(id);
    return [{ id, description, firstSegment: Number.isInteger(item.firstSegment) ? Number(item.firstSegment) : undefined }];
  });
}
function characterIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id.trim()) || new Set(value).size !== value.length) fail('本段人物素材须为不重复的人物 ID 数组', 400, 'LONG_VIDEO_CHARACTER_SELECTION_INVALID');
  return value as string[];
}
function validateCharacterSelection(job: LongVideoJob, segment: LongVideoSegment) {
  for (const [field, material] of [['characterImageIds', 'imageUrl'], ['characterAudioIds', 'audioUrl']] as const) {
    const ids = characterIds(segment[field]);
    if (ids?.some(id => !job.characters?.some(character => character.id === id && character[material]))) fail('本段只能选择任务快照中已有的对应人物素材', 400, 'LONG_VIDEO_CHARACTER_SELECTION_INVALID');
  }
}
/** 实际状态仅作已发生的起点，不复述整段时间线，避免把旧事件编译成待重演动作。 */
export function longVideoContinuityDirective(job: LongVideoJob, index: number): string {
  const previous = job.segments[index - 1];
  const current = job.segments[index];
  if (!previous || previous.status !== 'accepted' || !previous.observedEndState?.trim() || longVideoTransitionMode(current) === 'scene-change') return '';
  const cm = longVideoContinuationMode(current);
  const camera = cm === 'contact_sheet'
    ? '末秒 12 帧分镜图仅供人眼核对运动方向与相位，按 H3 规范不作为首帧或开场画面；运动接续以这里的文字描述为准，不重演前段动作。'
    : cm === 'none'
      ? '本段未附上一段末帧或分镜图；按上面的上一段结束状态文字与本段剧本衔接，不重演前段动作。'
      : longVideoTransitionMode(current) === 'cut'
    ? '允许同场景换机位与构图，但人物姿态、位置、持物和动作进度仍须符合该起点。'
    : '从图1实际末帧中的姿态、位置、持物和动作进度继续，不重新摆回动作开始前。';
  return `\n\n承接起点（上一段已接受的实际结束状态，仅作起点事实，不是待重演动作）：\n${previous.observedEndState.trim()}\n${camera}只向前执行本段剧本中尚未完成的事件，不重演前段已经完成的动作；不借承接改写本段事件顺序或结局，不把错误末状态合理化。`;
}
export function validateLongVideoPlan(value: unknown, durations: number[]): { title: string; visualAnchor: string; segments: LongVideoSegment[]; cast?: LongVideoCastMember[]; scenes?: LongVideoScene[] } {
  if (!value || typeof value !== 'object') return fail('分段计划格式无效', 400);
  const plan = value as Record<string, unknown>;
  if (!Array.isArray(plan.segments) || plan.segments.length !== durations.length) fail(`计划必须恰好包含 ${durations.length} 段`, 400, 'LONG_VIDEO_PLAN_INVALID');
  const cast = plannedCast(plan.cast);
  const scenes = plannedScenes(plan.scenes);
  return {
    title: text(plan.title, '片名', 120), visualAnchor: text(plan.visualAnchor, '角色与风格锚点', 8000),
    ...(cast.length ? { cast } : {}), ...(scenes.length ? { scenes } : {}),
    segments: plan.segments.map((raw, index) => {
      if (!raw || typeof raw !== 'object') return fail('片段格式无效', 400);
      const segment = raw as Record<string, unknown>;
      const mode = transitionMode(segment.transitionMode);
      const cm = segment.continuationMode == null ? undefined : continuationModeValue(segment.continuationMode);
      return { index: index + 1, title: text(segment.title, '片段标题', 120), scene: text(segment.scene, '结尾场景标识', 120), startScene: segment.startScene == null ? undefined : text(segment.startScene, '起始场景标识', 120), transitionMode: mode, ...(cm && cm !== 'last_frame' ? { continuationMode: cm } : {}), ...(segment.characterImageIds !== undefined ? { characterImageIds: characterIds(segment.characterImageIds) } : {}), ...(segment.characterAudioIds !== undefined ? { characterAudioIds: characterIds(segment.characterAudioIds) } : {}), prompt: text(segment.prompt, '片段提示词'), startState: text(segment.startState, '起始状态', 3000), endState: text(segment.endState, '结束状态', 3000), durationSeconds: durations[index], status: 'pending', attempt: 1, previousGenerationIds: [], referenceUrls: [], frames: [], trimStart: 0, trimEnd: durations[index], reviewNotes: [] };
    }),
  };
}
/** Scene anchors come from accepted END frames, never from a previous scene's identity photograph. */
export function longVideoReferenceUrls(job: LongVideoJob, index: number, contactSheetUrl?: string): string[] {
  const current = job.segments[index];
  const sceneImages = [...new Set([current.startScene, current.scene].flatMap(id => {
    const image = job.scenes?.find(scene => scene.id === id)?.library?.imageUrl;
    return image ? [image] : [];
  }))];
  if (index === 0) return sceneImages;
  const previous = job.segments[index - 1];
  const mode = longVideoTransitionMode(current);
  const cm = longVideoContinuationMode(current);
  if (mode !== 'scene-change' && cm === 'none') {
    if (previous.status !== 'accepted') fail('请先接受上一段');
    return sceneImages;
  }
  if (mode !== 'scene-change' && cm === 'contact_sheet') {
    if (previous.status !== 'accepted' || !contactSheetUrl) fail('请先接受上一段并生成末秒分镜图');
    // 分镜图排在场景参考之后占 <Picture K>（K≥2，不当首帧）；无场景图时不喂合图，只走文字续写。
    return sceneImages.length ? [...new Set([...sceneImages, contactSheetUrl])] : [];
  }
  if (previous.status !== 'accepted' || !previous.endFrameUrl) fail('请先接受上一段并提取实际末帧');
  if (sceneImages.length) {
    // Keep two environment slots: continuation always retains its real predecessor frame.
    if (mode === 'continue') {
      const destination = job.scenes?.find(scene => scene.id === current.scene)?.library?.imageUrl || sceneImages[0];
      return [...new Set([previous.endFrameUrl, destination])];
    }
    return sceneImages;
  }
  // A scene change deliberately carries no old background. Identity references
  // are appended independently by the shared character compiler.
  if (mode === 'scene-change') return [];
  const sameScene = job.segments.slice(0, index).find(segment => segment.status === 'accepted' && segment.scene === (current.startScene || current.scene) && segment.endFrameUrl);
  if (mode === 'cut') return sameScene?.endFrameUrl ? [sameScene.endFrameUrl] : [];
  return [...new Set([previous.endFrameUrl, sameScene?.endFrameUrl].filter((url): url is string => Boolean(url)))];
}
export function createLongVideoService(deps: LongVideoDependencies) {
  const workers = new Map<string, Promise<void>>();
  const mutating = new Set<string>();
  const getJob = async (id: string): Promise<LongVideoJob> => {
    const row = await deps.get<Row>('SELECT payload_json, pause_requested FROM long_video_jobs WHERE id=?', [id]);
    if (!row) return fail('长视频任务不存在', 404, 'LONG_VIDEO_NOT_FOUND');
    const job: LongVideoJob = { ...JSON.parse(row.payload_json), pauseRequested: Boolean(row.pause_requested) };
    // 时序参考拼图已实测否决并从合同移除；清掉短暂存在的历史字段，避免旧任务继续携带已废弃输入。
    job.segments.forEach(segment => { delete (segment as unknown as Record<string, unknown>).temporalReferenceFrames; delete (segment as unknown as Record<string, unknown>).temporalReferenceUrl; });
    job.segments.forEach((segment,index)=>{if(segment.storyboardReview) segment.storyboardReview.stale=segment.storyboardReview.fingerprint!==storyboardFingerprint(job,index);});
    return job;
  };
  const save = async (job: LongVideoJob) => {
    await deps.syncItem?.(job);
    job.updatedAt = new Date().toISOString();
    await deps.run('UPDATE long_video_jobs SET status=?, payload_json=?, updated_at=? WHERE id=?', [job.status, JSON.stringify(job), job.updatedAt, job.id]);
  };
  const exclusive = async <T>(id: string, action: () => Promise<T>): Promise<T> => {
    if (workers.has(id) || mutating.has(id)) return fail('任务正在处理，请等当前操作完成或先暂停后续');
    mutating.add(id);
    try { return await action(); } finally { mutating.delete(id); }
  };
  const launch = (id: string, task: () => Promise<void>) => {
    if (workers.has(id)) return;
    const worker = task().catch(async error => {
      const job = await getJob(id);
      job.error = safeStoredMessage(error instanceof Error ? error.message : '', '长视频处理失败');
      job.status = 'failed'; job.phase = job.segments.length ? '处理失败，已完成的片段保留' : '分段计划生成失败，请重试';
      const current = job.segments.find(segment => segment.status === 'generating' || segment.status === 'inspecting');
      if (current) { current.status = 'failed'; current.error = job.error; }
      await save(job);
    }).finally(() => workers.delete(id));
    workers.set(id, worker);
  };
  const ensureBinding = (job: LongVideoJob) => {
    const active = deps.binding();
    if (active.providerId !== job.binding.providerId || active.baseUrl !== job.binding.baseUrl || active.modelId !== job.binding.modelId) fail('视频绑定已改变，请恢复任务创建时的供应源和模型后继续', 409, 'LONG_VIDEO_BINDING_CHANGED');
  };
  const analyze = async (job: LongVideoJob, index: number, auditOnly = false) => {
    const segment = job.segments[index];
    const next = job.segments[index + 1];
    const previous = job.segments[index - 1];
    segment.storyboardFrames = await extractStoryboardFrames(deps.mediaRoot, job.id, segment);
    const content: Exclude<ChatContent, string> = [{ type: 'text', text: `原故事：${job.sourcePrompt}\n分段事件计划：${JSON.stringify(job.segments.map(s=>({index:s.index,prompt:s.prompt,start:s.startState,end:s.endState,startScene:s.startScene,endScene:s.scene,transitionMode:longVideoTransitionMode(s)})))}\n当前第${segment.index}段，保留区间${segment.trimStart}–${segment.trimEnd}秒。计划起点：${segment.startState}\n计划结尾场景：${segment.scene}\n本段提示词：${segment.prompt}\n计划结束状态：${segment.endState}\n上一段实际末状态：${previous?.observedEndState || '无'}\n上一段检查时间线：${JSON.stringify(previous?.storyboardReview?.timeline || [])}\n下段原提示词：${next?.prompt || '这是最后一段'}\n下面先列人物参考，再列上一段和本段带采样时间的真实画面，必须区别来源。` }];
    for (const character of job.characters || []) {
      content.push({ type: 'text', text: `人物原型“${character.name}”：${character.description}。下面若有图，是角色参考设计表，不是片段采样；多视角表示同一人。` });
      if (character.imageUrl) {
        const file = resolveLongVideoMedia(deps.mediaRoot, character.imageUrl.replace(/^\/media\//, ''));
        const mime = file.endsWith('.jpg') ? 'image/jpeg' : file.endsWith('.webp') ? 'image/webp' : 'image/png';
        content.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${(await fs.readFile(file)).toString('base64')}` } });
      }
    }
    const evidence: Exclude<ChatContent,string> = [];
    for (const [origin, frames] of [['上一段', previous?.storyboardFrames || previous?.frames || []], ['本段', segment.storyboardFrames]] as const) for (const frame of frames) {
      const file = resolveLongVideoMedia(deps.mediaRoot, frame.url.replace(/^\/media\//, ''));
      evidence.push({ type: 'text', text: `${origin}采样时间约 ${frame.seconds.toFixed(3)} 秒` });
      evidence.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${(await fs.readFile(file)).toString('base64')}` } });
    }
    const observed = await deps.chat(STORYBOARD_OBSERVE_SYSTEM,[{type:'text',text:`本段保留区间${segment.trimStart}–${segment.trimEnd}秒。还原本段实际事件时间线和运动方向；下面所有画面标明来源，上一段仅辅助空间判断。本段最后采样是实际末帧。`},...evidence],CHAT_MAX_TOKENS);
    const observation = objectJson(observed.prompt);
    const timeline = parseStoryboardReview({...observation,verdict:'uncertain',summary:'盲看片时间线',issues:[]},job,index,observed.model).timeline;
    const actualEnd = text(observation.endState,'盲看片实际末状态',4000);
    content.push({type:'text',text:`独立盲看片结果（不是计划，判官不能改写或补齐）：${JSON.stringify({timeline,endState:actualEnd})}\n以此事件序列判剧情和衔接，有unknown则需复核；若发现盲看片与图片冲突，结论uncertain，不能用剧本替代实际事件。`},...evidence);
    const result = await deps.chat(STORYBOARD_SYSTEM, content, CHAT_MAX_TOKENS);
    const review: Record<string,unknown> = {...objectJson(result.prompt),timeline,endState:actualEnd};
    segment.storyboardReview = parseStoryboardReview(review, job, index, result.model);
    segment.storyboardReview.observationModel = observed.model;
    if (!auditOnly) segment.observedEndState = text(review.endState, '实际结束状态', 4000);
    segment.reviewNotes = segment.storyboardReview.issues.map(issue => issue.message);
    const suggested = Number(review.suggestedTrimEnd);
    if (review.suggestedTrimEnd != null && Number.isFinite(suggested) && suggested > segment.trimStart && suggested < segment.trimEnd) segment.suggestedTrimEnd = suggested;
    segment.suggestedNextPrompt = !auditOnly && segment.storyboardReview.verdict === 'pass' && next?.status === 'pending' && typeof review.nextPrompt === 'string' && review.nextPrompt.trim() ? text(review.nextPrompt, '衔接建议') : undefined;
  };
  const inspect = async (job: LongVideoJob, index: number) => {
    const segment = job.segments[index];
    segment.status = 'inspecting'; job.status = 'running'; job.phase = `第 ${index + 1} 段正在抽帧`;
    await save(job);
    const { shortened, ...evidence } = await inspectLongVideoSegment(deps.mediaRoot, job.id, segment);
    Object.assign(segment, evidence);
    segment.reviewNotes = []; segment.suggestedTrimEnd = undefined;
    job.phase = `第 ${index + 1} 段正在检查画面，采样证据已保存`;
    await save(job);
    try { await analyze(job, index); }
    catch (error) {
      const message=`分镜检查未完成：${safeStoredMessage(error instanceof Error ? error.message : '', '未知错误')}。不能按末帧外观自动通过，请复查整段。`;
      segment.reviewNotes=[message];
      segment.storyboardReview={version:1,verdict:'uncertain',model:'',checkedAt:new Date().toISOString(),fingerprint:storyboardFingerprint(job,index),summary:message,timeline:[],issues:[]};
    }
    if (job.characters?.some(character => character.audioUrl)) segment.reviewNotes.push('人物声音参考已随生成请求发送；画面检查没有听音，请试听确认音色、人物对应与对白后再接受。');
    if (shortened) segment.reviewNotes.unshift(`源视频短于计划时长，仅保留实际 ${segment.trimEnd.toFixed(3)} 秒；请确认是否接受短片段，不会补视频帧。`);
    segment.status = 'review'; segment.error = undefined;
    job.status = 'review'; job.phase = `第 ${index + 1} 段待检查`;
    await save(job);
  };
  const waitForGeneration = async (job: LongVideoJob, index: number) => {
    const segment = job.segments[index];
    const deadline = Date.now() + 45 * 60_000;
    while (Date.now() < deadline) {
      const generation = await deps.generation(segment.generationId!);
      if (!generation) return fail('关联的生成记录已被删除', 404, 'LONG_VIDEO_GENERATION_MISSING');
      const asset = generation.assets?.find(item => item.kind === 'video' && (segment.assetId==null || item.id===segment.assetId));
      if(segment.assetId&&!asset)return fail('该段素材已被删除或归属不符，请核对历史后处理',404,'LONG_VIDEO_ASSET_MISSING');
      if (asset?.status === 'ready' && asset.local_path) {
        segment.assetId = asset.id; segment.sourcePath = asset.local_path; segment.videoUrl = `/media/${asset.local_path}`;
        await save(job); return;
      }
      if ((!segment.assetId && generation.status === 'failed') || asset?.status === 'failed') fail(generation.error_message || asset?.error_message || '该段生成失败', 502, 'LONG_VIDEO_GENERATION_FAILED');
      await new Promise(resolve => setTimeout(resolve, deps.pollIntervalMs || 3000));
    }
    fail('生成等待超时。已有生成任务保留，点击继续只查询原任务，不自动重提', 504, 'LONG_VIDEO_POLL_TIMEOUT');
  };
  const run = async (id: string) => {
    let job = await getJob(id);
    for (let index = 0; index < job.segments.length; index++) {
      job = await getJob(id);
      const segment = job.segments[index];
      if (segment.status === 'accepted') {
        if (!storyboardCanProceed(job,index)) fail(`第${index+1}段分镜未通过或已过期，请重新检查，不能按错误末帧继续`,409,'LONG_VIDEO_STORYBOARD_BLOCKED');
        continue;
      }
      if (segment.status === 'review') { job.status = 'review'; await save(job); return; }
      if (job.pauseRequested) { job.status = 'paused'; job.phase = '已暂停后续，现有片段保留'; await save(job); return; }
      if (segment.status === 'failed') fail('请继续查询已有任务，或明确重新生成失败段');
      job.status = 'running'; job.phase = `第 ${index + 1}/${job.segments.length} 段生成中`; job.error = undefined;
      if (!segment.generationId) {
        ensureBinding(job);
        const previous = job.segments[index - 1];
        const mode = longVideoTransitionMode(segment);
        const cm = longVideoContinuationMode(segment);
        let contactSheetUrl: string | undefined;
        let contactSheetStamped = true;
        if (previous && cm === 'contact_sheet' && mode !== 'scene-change') {
          if (previous.status !== 'accepted' || !previous.sourcePath) fail('请先接受上一段并下载成片，才能抽末秒接触表');
          const relativeSheet = `long-video/${job.id}/continuity/seg-${segment.index}-from-a${previous.attempt}-${previous.assetId || 'asset'}-sheet12.jpg`;
          const preparedSheet = await prepareContinuationAsset({
            mediaRoot: deps.mediaRoot,
            relativeOutput: relativeSheet,
            mode: 'contact_sheet',
            sourceFile: resolveLongVideoMedia(deps.mediaRoot, previous.sourcePath),
            endSeconds: previous.trimEnd,
          });
          contactSheetUrl = preparedSheet ? `/media/${preparedSheet.relativePath}` : undefined;
          contactSheetStamped = preparedSheet?.stamped !== false;
        }
        const continuityUrls = longVideoReferenceUrls(job, index, contactSheetUrl);
        // 长视频走 H3 原生路径：人物档案已经通过 character_context 单独提交，正文里只留 <Picture N>/<Audio N>
        // 的编号映射。再抄一遍小传，同一段人物设定就会在 prompt 里出现两三次，模型按文字重建长相而不是照图。
        validateCharacterSelection(job, segment);
        const characters = longVideoCharacters(job, segment);
        const materials = compileCharacterReferences(characters, continuityUrls, [], { biography: false });
        const continuation = longVideoContinuityDirective(job, index);
        segment.referenceUrls = materials.imageUrls;
        segment.referenceAudioUrls = materials.audioUrls;
        segment.characterBindings = materials.bindings;
        // References describe roles/order only. Do not narrate predecessor events
        // again: duplicated event prose can become instructions to replay them.
        const libraryReferences = (job.scenes || []).filter(scene => [segment.startScene, segment.scene].includes(scene.id) && scene.library?.imageUrl && materials.imageUrls.includes(scene.library.imageUrl));
        const sceneReferenceDirective = libraryReferences.map(scene => `\n<Picture ${materials.imageUrls.indexOf(scene.library!.imageUrl!) + 1}> 是场景“${scene.id}”的环境参考，仅固定空间布局、陈设、材质和光线，不复制图中人物、动作或镜头构图。`).join('');
        const sheetIncluded = Boolean(contactSheetUrl && materials.imageUrls.includes(contactSheetUrl));
        const anchorPictureNumber = sheetIncluded ? materials.imageUrls.indexOf(contactSheetUrl!) + 1 : 0;
        const secondIsScene = libraryReferences.some(scene => scene.library?.imageUrl === continuityUrls[1]);
        const continuity = !previous ? ''
          : cm === 'contact_sheet' && mode !== 'scene-change'
            ? sheetIncluded
              ? `\n<Picture ${anchorPictureNumber}> 是上一段保留区间末秒的 12 帧分镜图（4×3，从左到右、从上到下为时间顺序），按 H3 规范不作为首帧喂入，仅供人眼核对运动方向与相位；运动接续以文字描述为准。`
              : '\n本段末秒 12 帧分镜图仅供人眼核对运动，按 H3 规范不作为首帧或参考图喂入；运动接续以文字起点状态与本段剧本为准。'
            : cm === 'none' && mode !== 'scene-change'
              ? '\n本段不接入上一段末帧或分镜图，只按文字起点状态、人物参考与本段剧本继续。'
              : mode === 'continue'
                ? `\n图1是上一段实际末帧，必须从它继续。${continuityUrls.length > 1 && !secondIsScene ? '图2只用于同场景的身份、服装与环境一致性。' : ''}`
                : mode === 'cut' ? '\n同场景切镜；参考图用于身份与环境，不固定首帧构图。' : '\n换场景；人物参考只用于身份，不固定旧背景。';
        const anchorContractBlock = cm === 'contact_sheet' && mode !== 'scene-change'
          ? `\n\n${videoContinuationDirective('contact_sheet', { pictureNumber: anchorPictureNumber || 2, stamped: contactSheetStamped, lang: 'zh' })}`
          : '';
        // 场景固化：同一 scene 标识的所有段落共用拆分时写定的同一段空间设定，导演与风格可以改，设定不改。
        const sceneText = longVideoSceneSetting(job, segment.scene);
        const startSceneText = segment.startScene && segment.startScene !== segment.scene ? longVideoSceneSetting(job, segment.startScene) : '';
        const sceneSetting = `${startSceneText ? `\n起始场景设定：${startSceneText}` : ''}${sceneText ? `\n本段场景设定（与其它同场景段落共用，不得改写）：${sceneText}` : ''}`;
        const cast = (job.cast || []).filter(member => !(job.characters || []).some(character => character.name === member.name));
        const castSetting = cast.length ? `\n固定人物设定（仅约束本段剧本里出场的人物，不增加出场角色）：${cast.map(member => `${member.name}：${member.appearance}${member.voice ? `；声音：${member.voice}` : ''}`).join('\n')}` : '';
        segment.submittedPrompt = `${segment.prompt}\n\n全片身份与风格约束：${job.visualAnchor}${castSetting}${sceneSetting}\n本段时长 ${segment.durationSeconds} 秒，本地时间从 0 秒开始，只演本段事件。${continuity}${sceneReferenceDirective}${materials.directive}`;
        const originalSegmentPrompt = segment.submittedPrompt;
        if (deps.h3Optimize) {
          // 与创作栏同一条链：素材清单 → 分镜计划 → H3 模仿。三步都在提交前跑完，
          // 失败或退回原稿就停在付费之前，不把计划稿直接交给上游。
          let optimized: LongVideoH3OptimizeResult;
          try {
            optimized = await deps.h3Optimize({
              prompt: originalSegmentPrompt,
              durationSeconds: segment.durationSeconds,
              aspectRatio: job.aspectRatio,
              referenceImageUrls: segment.referenceUrls,
              referenceAudioUrls: segment.referenceAudioUrls || [],
              characters,
              bindings: materials.bindings,
              direction: job.direction,
              ...(sheetIncluded ? { anchorPictureNotes: { [anchorPictureNumber]: videoContinuationAnchorNote('contact_sheet') } } : {}),
            });
          } catch (error) {
            // 优化还没走到提交，不能沿用“提交结果未知”那套恢复语义。
            segment.status = 'failed';
            segment.error = safeStoredMessage(error instanceof Error ? error.message : '', 'H3 优化失败，未提交视频');
            await save(job);
            throw error;
          }
          if (optimized.reverted) {
            const message = `本段 H3 优化退回了原稿${optimized.warning ? `（${optimized.warning}）` : ''}，未提交视频`;
            segment.status = 'failed';
            segment.error = message;
            await save(job);
            fail(message, 502, 'LONG_VIDEO_H3_OPTIMIZE_REVERTED');
          }
          segment.submittedPrompt = optimized.prompt;
          segment.optimizeProvider = optimized.provider || undefined;
          segment.optimizeWarning = optimized.warning || undefined;
          segment.shotPlan = optimized.shotPlan || undefined;
          segment.optimizeMetrics = optimized.metrics;
          // 没有参考图时 H3 不会产出人物设定段（写手被明令不要输出，编译器又没清单可编），
          // 人物外观会只剩镜头正文里的散文，出了站容易被视频模型换成通用形象。
          // 这里把计划里写好的人物设定段补进出站稿，再交给对白/粤语/承接处理。
          const anchored = assembleLongVideoSubjectAnchor({ planPrompt: segment.prompt, optimizedPrompt: optimized.prompt, cast: job.cast });
          segment.submittedPrompt = anchored.prompt;
          if (anchored.warning) segment.optimizeWarning = [segment.optimizeWarning, anchored.warning].filter(Boolean).join('；') || undefined;
          // 标了粤语就必须说粤语：台词是普通话写的，提交前换成粤语口语，否则是粤语音色念普通话句子。
          const spoken = await localizeCantoneseDialogue(segment.submittedPrompt,
            async messages => (await deps.chat(messages.system, messages.user, CHAT_MAX_TOKENS)).prompt);
          segment.submittedPrompt = `${spoken.prompt}${continuation}${anchorContractBlock}`;
        } else {
          if (job.direction?.preset && job.direction.preset !== 'none') {
            const directed = await deps.chat(LONG_VIDEO_DIRECTOR_SYSTEM, `${segment.submittedPrompt}\n\n${longVideoDirectionDirective(job.direction)}${continuation}\n承接起点由系统在最终请求单独追加；镜头调度须符合该状态，输出不要重复这段承接说明。`, CHAT_MAX_TOKENS);
            segment.directedPrompt = text(objectJson(directed.prompt).prompt, '导演镜头正文', 24000);
            // Material numbering and exact dialogue remain unchanged by the director.
            const tags = [...segment.submittedPrompt.matchAll(/<(?:Picture|Audio) \d+>/g)].map(m=>m[0]);
            if (tags.some(tag=>!segment.directedPrompt!.includes(tag))) fail('导演正文丢失参考编号，未提交视频',502,'LONG_VIDEO_DIRECTION_REFERENCES');
            segment.submittedPrompt = segment.directedPrompt;
          }
          const dialogue = await repairH3DialoguePolicy(originalSegmentPrompt, segment.submittedPrompt, characters,
            async messages => (await deps.chat(messages.system, messages.user, CHAT_MAX_TOKENS)).prompt);
          if (dialogue.warning) segment.optimizeWarning = [segment.optimizeWarning, dialogue.warning].filter(Boolean).join('；');
          segment.submittedPrompt = applyLongVideoStyle(dialogue.prompt, job.direction);
          // 标了粤语就必须说粤语：台词是普通话写的，提交前换成粤语口语，否则是粤语音色念普通话句子。
          const spoken = await localizeCantoneseDialogue(segment.submittedPrompt,
            async messages => (await deps.chat(messages.system, messages.user, CHAT_MAX_TOKENS)).prompt);
          segment.submittedPrompt = `${spoken.prompt}${continuation}${anchorContractBlock}`;
        }
        segment.status = 'generating';
        await save(job);
        const result = await deps.createGeneration({ generation_id:job.generationId,longVideoJobId:job.id,longVideoSegment:segment.index,longVideoAttempt:segment.attempt, prompt: segment.submittedPrompt, model: job.binding.modelId, duration: segment.durationSeconds, resolution: job.resolution, aspect_ratio: job.aspectRatio, reference_image_urls: segment.referenceUrls, reference_audio_urls: segment.referenceAudioUrls, character_context: characters.length ? { profiles: characters, bindings: materials.bindings } : undefined, idempotencyKey: `${id}:segment:${index + 1}:attempt:${segment.attempt}` });
        if (result.id) segment.generationId = result.id;
        if (result.assetId) segment.assetId=result.assetId;
        await save(job);
        if (!result.id || result.__error) fail('该段提交失败，请核对生成记录后处理', 502, 'LONG_VIDEO_SUBMIT_FAILED');
      } else { segment.status = 'generating'; await save(job); }
      if (!segment.sourcePath) await waitForGeneration(job, index);
      await inspect(job, index);
      const fresh = await getJob(id);
      if (job.reviewEachSegment || segment.reviewNotes.length || fresh.pauseRequested || !storyboardCanProceed(job,index)) return;
      segment.status = 'accepted'; await save(job);
    }
    job = await getJob(id);
    job.status = 'assembling'; job.phase = '正在合成并检查真实帧数'; await save(job);
    job.output = await assembleLongVideo(deps.mediaRoot, job);
    job.status = 'completed'; job.phase = '成片完成'; job.error = undefined; await save(job);
  };
  const create = async (input: LongVideoCreateInput, key: string | null) => {
    if (!key) return fail('创建长视频任务需要请求标识', 400, 'LONG_VIDEO_IDEMPOTENCY_REQUIRED');
    const existing = await deps.get<{ id: string }>('SELECT id FROM long_video_jobs WHERE idempotency_key=?', [key]);
    if (existing) return getJob(existing.id);
    const sourcePrompt = text(input.prompt, '故事提示词', 30_000);
    const binding = deps.binding();
    if (!['autodl', 'minimax'].includes(binding.family)) fail('长视频承接当前支持 AutoDL.Art 和 MiniMax H3，请先绑定支持多图参考的视频供应源', 400, 'LONG_VIDEO_PROVIDER_UNSUPPORTED');
    const limits = longVideoDurationLimits(binding);
    let durations: number[];
    try {
      durations = Array.isArray(input.segmentDurations)
        ? validateLongVideoDurations(input.segmentDurations, Number(input.targetSeconds), limits)
        : longVideoDurations(Number(input.targetSeconds), Array.isArray(input.plan?.segments) ? input.plan.segments.length : undefined, limits);
    } catch (error) { return fail((error as Error).message, 400, 'LONG_VIDEO_DURATION_INVALID'); }
    if (input.characterIds?.length && !deps.characters) fail('人物原型服务不可用', 503, 'CHARACTER_SERVICE_UNAVAILABLE');
    const characters = deps.characters ? await deps.characters(input.characterIds) : [];
    const characterError = characterReferenceError(characters, [], [], 7);
    if (characterError) fail(characterError, 400, 'CHARACTER_REFERENCE_LIMIT');
    let direction: LongVideoJob['direction'];
    try { direction=validateLongVideoDirection(input.direction); } catch(error) { return fail((error as Error).message,400,'LONG_VIDEO_DIRECTION_INVALID'); }
    // 只影响本地合成；类型不对直接拒绝，不静默降级成关闭。
    let postProcess: LongVideoJob['postProcess'];
    try { postProcess = validateVideoPostProcess(input.postProcess); } catch (error) { return fail((error as Error).message, 400, 'LONG_VIDEO_POSTPROCESS_INVALID'); }
    const now = new Date().toISOString();
    const job: LongVideoJob = { direction, postProcess, characters, id: randomUUID(), title: '长视频计划', sourcePrompt, visualAnchor: '', targetSeconds: Number(input.targetSeconds), plannedDurations: durations, resolution: input.resolution || (binding.family === 'minimax' ? '768p' : '480p'), aspectRatio: input.aspectRatio || '16:9', reviewEachSegment: input.reviewEachSegment !== false, status: input.plan ? 'draft' : 'planning', phase: input.plan ? '计划待开始' : '正在拆分故事', pauseRequested: false, binding, segments: [], createdAt: now, updatedAt: now };
    if (input.plan) Object.assign(job, validateLongVideoPlan(input.plan, durations));
    job.segments.forEach(segment => validateCharacterSelection(job, segment));
    await deps.run('INSERT OR IGNORE INTO long_video_jobs(id,idempotency_key,status,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?)', [job.id, key, job.status, JSON.stringify(job), now, now]);
    const inserted = await deps.get<{ id: string }>('SELECT id FROM long_video_jobs WHERE idempotency_key=?', [key]);
    if (inserted?.id !== job.id) return getJob(inserted!.id);
    await save(job);
    if (!input.plan) launchPlan(job, durations);
    return getJob(job.id);
  };
  const redo = (id: string, key: string | null) => exclusive(id, async () => {
    if (!key) fail('重做整条长视频需要请求标识', 400, 'LONG_VIDEO_IDEMPOTENCY_REQUIRED');
    const redoKey = `${id}:redo:${key}`;
    const existing = await deps.get<{ id: string }>('SELECT id FROM long_video_jobs WHERE idempotency_key=?', [redoKey]);
    if (existing) return getJob(existing.id);
    const source = await getJob(id);
    if (!source.segments.length) fail('原分段计划尚未生成，请先重新生成计划');
    const plan = validateLongVideoPlan({
      title: `${source.title.slice(0, 110)}（重做）`, visualAnchor: source.visualAnchor,
      // 场景固化随计划一起带走：重做不应该让同一个地点换一套设定。
      cast: source.cast, scenes: source.scenes,
      segments: source.segments.map(segment => ({ title: segment.title, scene: segment.scene, startScene: segment.startScene, transitionMode: segment.transitionMode, ...(segment.continuationMode ? { continuationMode: segment.continuationMode } : {}), characterImageIds: segment.characterImageIds, characterAudioIds: segment.characterAudioIds, prompt: segment.prompt, startState: segment.startState, endState: segment.endState })),
    }, source.segments.map(segment => segment.durationSeconds));
    const now = new Date().toISOString();
    const job: LongVideoJob = {
      id: randomUUID(), redoOfJobId: source.id, ...plan, sourcePrompt: source.sourcePrompt,
      targetSeconds: source.targetSeconds, resolution: source.resolution, aspectRatio: source.aspectRatio,
      reviewEachSegment: source.reviewEachSegment, direction: source.direction, postProcess: source.postProcess, characters: source.characters, scenes: source.scenes,
      binding: source.binding, plannerModel: source.plannerModel, status: 'draft',
      phase: '重做任务已创建，确认原分镜后从第 1 段开始', pauseRequested: false, createdAt: now, updatedAt: now,
    };
    await deps.run('INSERT OR IGNORE INTO long_video_jobs(id,idempotency_key,status,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?)', [job.id, redoKey, job.status, JSON.stringify(job), now, now]);
    const inserted = await deps.get<{ id: string }>('SELECT id FROM long_video_jobs WHERE idempotency_key=?', [redoKey]);
    if (inserted?.id !== job.id) return getJob(inserted!.id);
    await save(job);
    return getJob(job.id);
  });
  const branch = (id: string, fromSegment: unknown, key: string | null) => exclusive(id, async () => {
    if (!key) fail('创建重做分支需要请求标识', 400, 'LONG_VIDEO_IDEMPOTENCY_REQUIRED');
    if (typeof fromSegment !== 'number' || !Number.isInteger(fromSegment)) fail('起始段号须为整数', 400, 'LONG_VIDEO_BRANCH_INVALID');
    const branchKey = `${id}:branch:${fromSegment}:${key}`;
    const existing = await deps.get<{ id: string }>('SELECT id FROM long_video_jobs WHERE idempotency_key=?', [branchKey]);
    if (existing) return getJob(existing.id);
    const source = await getJob(id);
    const index = fromSegment - 1;
    const reason = longVideoBranchReason(source, index);
    if (reason) fail(reason, 409, 'LONG_VIDEO_BRANCH_CONFLICT');
    const plan = validateLongVideoPlan({
      title: `${source.title.slice(0, 95)}（从第${fromSegment}段重做）`, visualAnchor: source.visualAnchor,
      cast: source.cast, scenes: source.scenes,
      segments: source.segments.map(segment => ({ title: segment.title, scene: segment.scene, startScene: segment.startScene, transitionMode: segment.transitionMode, ...(segment.continuationMode ? { continuationMode: segment.continuationMode } : {}), characterImageIds: segment.characterImageIds, characterAudioIds: segment.characterAudioIds, prompt: segment.prompt, startState: segment.startState, endState: segment.endState })),
    }, source.segments.map(segment => segment.durationSeconds));
    // Reused records remain immutable in the source task. syncItem copies asset
    // rows into the new item and shares protected media files; no upstream call.
    for (let i = 0; i < index; i++) plan.segments[i] = JSON.parse(JSON.stringify(source.segments[i]));
    const now = new Date().toISOString();
    const job: LongVideoJob = {
      id: randomUUID(), branchOfJobId: source.id, branchFromSegment: fromSegment, ...plan,
      sourcePrompt: source.sourcePrompt, targetSeconds: source.targetSeconds, resolution: source.resolution,
      aspectRatio: source.aspectRatio, reviewEachSegment: source.reviewEachSegment, direction: source.direction,
      postProcess: source.postProcess, characters: source.characters, scenes: source.scenes, binding: source.binding,
      plannerModel: source.plannerModel, status: 'draft', phase: `已复用前 ${index} 段，确认计划后从第 ${fromSegment} 段开始`,
      pauseRequested: false, createdAt: now, updatedAt: now,
    };
    await deps.run('INSERT OR IGNORE INTO long_video_jobs(id,idempotency_key,status,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?)', [job.id, branchKey, job.status, JSON.stringify(job), now, now]);
    const inserted = await deps.get<{ id: string }>('SELECT id FROM long_video_jobs WHERE idempotency_key=?', [branchKey]);
    if (inserted?.id !== job.id) return getJob(inserted!.id);
    await save(job);
    return getJob(job.id);
  });
  /**
   * 把一个人物原型补进本任务的人物快照。只能在本任务尚未提交任何片段时做：
   * 一旦有段落提交过，改快照会让后续段落的参考编号与已提交段对不上。
   */
  const bindCharacter = (id: string, characterId: unknown) => exclusive(id, async () => {
    if (typeof characterId !== 'string' || !characterId.trim()) fail('请选择要绑定的人物原型', 400, 'LONG_VIDEO_CHARACTER_INVALID');
    if (!deps.characters) fail('人物原型服务不可用', 503, 'CHARACTER_SERVICE_UNAVAILABLE');
    const job = await getJob(id);
    if (job.segments.some(segment => segment.generationId || segment.assetId || segment.sourcePath)) fail('本任务已经开始生产，人物快照不能再改；请用「重做整条长视频」沿用新的设置', 409, 'LONG_VIDEO_CHARACTER_LOCKED');
    const characters = job.characters || [];
    if (characters.some(character => character.id === characterId)) return job;
    // 长视频要为两张承接画面预留位置，人物图最多 7 张（与创建时的限额一致）。
    const [snapshot] = await deps.characters([characterId]);
    if (!snapshot) fail('人物原型不存在，请刷新人物库', 404, 'CHARACTER_NOT_FOUND');
    if (characters.length + 1 > 7) fail('本任务最多绑定 7 个人物原型（另有两张位置留给承接画面）', 400, 'LONG_VIDEO_CHARACTER_LIMIT');
    job.characters = [...characters, snapshot];
    job.updatedAt = new Date().toISOString();
    await save(job);
    return job;
  });
  const bindScene = (id: string, sceneId: unknown, profileId: unknown) => exclusive(id, async () => {
    if (typeof sceneId !== 'string' || typeof profileId !== 'string' || !profileId.trim()) fail('请选择要使用的场景', 400, 'LONG_VIDEO_SCENE_INVALID');
    const job = await getJob(id);
    if (['planning', 'running', 'assembling'].includes(job.status) || job.segments.some(segment => segment.generationId || segment.assetId || segment.sourcePath)) fail('制作开始后场景设定已固定；可重做整条长视频后选择新场景', 409, 'LONG_VIDEO_SCENE_LOCKED');
    if (!job.segments.some(segment => segment.scene === sceneId || segment.startScene === sceneId)) fail('该场景标识没有用于任何片段', 400, 'LONG_VIDEO_SCENE_INVALID');
    if (!deps.scene) fail('场景库服务不可用', 503, 'SCENE_SERVICE_UNAVAILABLE');
    const snapshot = await deps.scene(profileId);
    const current = job.scenes?.find(scene => scene.id === sceneId);
    const replacement: LongVideoScene = { id: sceneId, description: snapshot.description, firstSegment: current?.firstSegment, library: snapshot };
    job.scenes = [...(job.scenes || []).filter(scene => scene.id !== sceneId), replacement];
    // Reject excess references before the user starts paid production.
    const imageError = characterReferenceError(job.characters || [], [], [], 7);
    if (imageError) fail(imageError, 400, 'LONG_VIDEO_SCENE_REFERENCE_LIMIT');
    job.updatedAt = new Date().toISOString();
    await save(job);
    return job;
  });
  const seam = (id: string, index: unknown) => exclusive(id, async () => {
    if (typeof index !== 'number' || !Number.isInteger(index)) fail('段号须为整数', 400, 'LONG_VIDEO_SEAM_INVALID');
    return previewLongVideoSeam(deps.mediaRoot, await getJob(id), index - 1);
  });
  const launchPlan = (job: LongVideoJob, fixedDurations?: number[]) => {
    const durations = fixedDurations ?? job.plannedDurations ?? longVideoDurations(job.targetSeconds, undefined, longVideoDurationLimits(job.binding));
    job.plannedDurations = durations;
    const sourcePrompt = job.sourcePrompt;
    const characters = job.characters || [];
    launch(job.id, async () => {
      const plannerUser = longVideoPlannerUser({
        sourcePrompt,
        characters: characters.map(character => ({ name: character.name, description: character.description, hasImage: Boolean(character.imageUrl), hasVoice: Boolean(character.audioUrl) })),
        direction: job.direction,
        targetSeconds: job.targetSeconds,
        durations,
      });
      const result = await deps.chat(LONG_VIDEO_PLANNER_SYSTEM, plannerUser, CHAT_MAX_TOKENS);
      Object.assign(job, validateLongVideoPlan(objectJson(result.prompt), durations));
      job.plannerModel = result.model;
      // 一段 = 一次视频生成：规划器写的镜头区间必须装得下这一段的戏。
      // 超限时让规划器重排一次（只重排区间，不改事件与结局）；仍超限就写进计划提示，由用户决定。
      const issues = checkLongVideoShotBudget(job.segments.map(segment => segment.prompt).join('\n'));
      if (issues.length) {
        let repairFailed: string | null = null;
        try {
          const repaired = await deps.chat(LONG_VIDEO_PLANNER_SYSTEM, longVideoPlannerUser({
            sourcePrompt,
            characters: characters.map(character => ({ name: character.name, description: character.description, hasImage: Boolean(character.imageUrl), hasVoice: Boolean(character.audioUrl) })),
            direction: job.direction,
            targetSeconds: job.targetSeconds,
            durations,
            correction: longVideoShotBudgetSummary(issues),
          }), CHAT_MAX_TOKENS);
          Object.assign(job, validateLongVideoPlan(objectJson(repaired.prompt), durations));
          job.plannerModel = repaired.model;
        } catch (error) {
          repairFailed = `计划重排失败，仍按原计划执行：${safeStoredMessage(error instanceof Error ? error.message : '', '未知错误')}`;
        }
        const remaining = checkLongVideoShotBudget(job.segments.map(segment => segment.prompt).join('\n'));
        if (remaining.length) job.planWarning = [repairFailed, longVideoShotBudgetNotice(remaining)].filter(Boolean).join('；') || undefined;
        else if (repairFailed) job.planWarning = repairFailed;
      }
      job.status = 'draft'; job.phase = '计划待开始'; await save(job);
    });
  };
  const updateSegment = async (job: LongVideoJob, index: number, update: LongVideoSegmentUpdate) => {
    const segment = job.segments[index];
    if (!segment) return fail('片段不存在', 404);
    if (!['pending', 'review', 'failed'].includes(segment.status) && !(segment.status === 'accepted' && !longVideoSegmentRedoReason(job, index))) fail('只能修改尚未提交、待检查、失败或没有后续依赖的已接受片段');
    const beforeFingerprint=storyboardFingerprint(job,index);
    if (update.characterImageIds !== undefined || update.characterAudioIds !== undefined) {
      if (segment.status !== 'pending' || segment.generationId || segment.assetId || segment.sourcePath) fail('本段已经提交，人物素材选择已固定；请创建重做分支后调整', 409, 'LONG_VIDEO_CHARACTER_SELECTION_LOCKED');
      const selection = { ...segment, ...(update.characterImageIds !== undefined ? { characterImageIds: characterIds(update.characterImageIds) } : {}), ...(update.characterAudioIds !== undefined ? { characterAudioIds: characterIds(update.characterAudioIds) } : {}) };
      validateCharacterSelection(job, selection);
      segment.characterImageIds = selection.characterImageIds;
      segment.characterAudioIds = selection.characterAudioIds;
    }
    if (update.prompt != null) segment.prompt = text(update.prompt, '片段提示词');
    if (update.scene != null) segment.scene = text(update.scene, '结尾场景标识', 120);
    if (update.startScene != null) segment.startScene = text(update.startScene, '起始场景标识', 120);
    if (update.transitionMode != null) segment.transitionMode = transitionMode(update.transitionMode);
    if (update.continuationMode != null) {
      const cm = continuationModeValue(update.continuationMode);
      if (cm === 'last_frame') delete segment.continuationMode;
      else segment.continuationMode = cm;
    }
    if (update.observedEndState != null) {
      if (typeof update.observedEndState !== 'string') fail('实际结束状态须为文字', 400, 'LONG_VIDEO_INPUT_INVALID');
      segment.observedEndState = update.observedEndState.trim() ? text(update.observedEndState, '实际结束状态', 4000) : undefined;
    }
    if (update.trimStart != null || update.trimEnd != null) {
      const trim = quantizeLongVideoTrim(Number(update.trimStart ?? segment.trimStart), Number(update.trimEnd ?? segment.trimEnd));
      if (trim.end > Math.min(segment.durationSeconds, segment.sourceSeconds ?? segment.durationSeconds) + 0.001) fail('保留终点不能超过计划时长或源视频时长', 400, 'LONG_VIDEO_TRIM_INVALID');
      const rangeChanged = trim.start !== segment.trimStart || trim.end !== segment.trimEnd;
      Object.assign(segment, { trimStart: trim.start, trimEnd: trim.end });
      if (segment.sourcePath && rangeChanged) {
        Object.assign(segment, await inspectLongVideoSegment(deps.mediaRoot, job.id, segment));
        segment.observedEndState = undefined;
        segment.reviewNotes = ['保留区间已改变，旧的结束描述已清除；请核对新末帧并填写实际结束状态'];
      }
    }
    if (beforeFingerprint!==storyboardFingerprint(job,index)) { segment.storyboardReview=undefined; segment.directedPrompt=undefined; }
    await save(job); return job;
  };
  const action = (id: string, type: string, body: Record<string, unknown> = {}) => exclusive(id, async () => {
    const job = await getJob(id);
    if (type === 'retry-plan') {
      if (job.status !== 'failed' || job.segments.length) fail('只能重试尚未生成分段计划的失败任务', 409, 'LONG_VIDEO_PLAN_RETRY_CONFLICT');
      job.status = 'planning'; job.phase = '正在重新拆分故事'; job.error = undefined;
      await save(job);
      launchPlan(job);
      return getJob(id);
    }
    if (type === 'resume') {
      if (job.status === 'planning' || !job.segments.length) fail('请先完成分段计划');
      if (job.status === 'completed') return job;
      const failed = job.segments.find(segment => segment.status === 'failed');
      if (failed) {
        if (!failed.generationId) {
          const recovered = await deps.recoverGeneration(`${id}:segment:${failed.index}:attempt:${failed.attempt}`);
          if (!recovered) fail('上次提交结果未确认，请先核对历史，再明确重新生成该段');
          failed.generationId = typeof recovered==='number'?recovered:recovered.id;
          if(typeof recovered!=='number')failed.assetId=recovered.assetId;
        }
        const source = await deps.generation(failed.generationId);
        if (!source || (failed.assetId ? source.assets?.find(a=>a.id===failed.assetId)?.status==='failed' : source.status==='failed')) fail('原生成已失败，请明确重新生成该段');
        failed.status = 'pending'; failed.error = undefined;
      }
      if (job.segments.some(segment => segment.status === 'review')) fail('请先检查并接受当前片段');
      if (job.segments.some((s,i)=>s.status==='accepted'&&!storyboardCanProceed(job,i))) fail('已接受片段的分镜检查缺失、阻断或过期，请先复查，不能继续付费生成',409,'LONG_VIDEO_STORYBOARD_BLOCKED');
      await deps.run('UPDATE long_video_jobs SET pause_requested=0 WHERE id=?', [id]);
      job.status = 'running'; job.phase = '准备继续'; job.error = undefined; await save(job);
      launch(id, () => run(id)); return getJob(id);
    }
    if (type === 'check-storyboard') {
      const index=Number(body.index)-1, segment=job.segments[index];
      if (!segment?.sourcePath || !['review','accepted'].includes(segment.status)) fail('仅能检查已有待审或已接受片段，不会重新生成视频');
      try { await analyze(job,index,true); }
      catch(error) { segment.storyboardReview={version:1,verdict:'uncertain',model:'',checkedAt:new Date().toISOString(),fingerprint:storyboardFingerprint(job,index),summary:`分镜检查未完成：${safeStoredMessage((error as Error).message,'未知错误')}`,timeline:[],issues:[]}; }
      await save(job); return job;
    }
    if (type === 'accept') {
      const index = Number(body.index) - 1;
      const segment = job.segments[index];
      if (!segment || !['review', 'accepted'].includes(segment.status)) fail('该段尚未完成或已经接受');
      if (segment.status === 'review' && !segment.observedEndState?.trim()) fail('请填写实际结束状态，保证下一段从新末帧继续');
      if (body.manualReviewReason !== undefined) {
        if (!segment.sourcePath) fail('该段尚无视频，不能人工放行');
        const reason = text(body.manualReviewReason, '人工分镜复核理由', 2000);
        if (reason.length < 12) fail('人工放行请填写至少12字的复核理由', 400, 'LONG_VIDEO_MANUAL_REVIEW_INVALID');
        const fingerprint = storyboardFingerprint(job, index);
        const now = new Date().toISOString();
        // Manual review applies to the current media/plan even without an automatic
        // report. Never relabel an expired model timeline as a current inspection.
        if (!segment.storyboardReview || segment.storyboardReview.fingerprint !== fingerprint) {
          segment.storyboardReview = { version: 1, verdict: 'uncertain', model: '', checkedAt: now, fingerprint, summary: '当前版本未经自动分镜检查，已由用户人工复核放行。', timeline: [], issues: [] };
        }
        segment.storyboardReview.manualOverride = { reason, at: now };
      } else if (!storyboardCanProceed(job, index)) {
        const report = segment.storyboardReview;
        if (!report || report.fingerprint !== storyboardFingerprint(job, index)) fail('分镜报告缺失或已过期，请重新检查或人工放行', 409, 'LONG_VIDEO_STORYBOARD_REQUIRED');
        fail('分镜存在错误或不确定，请重新检查或填写复核理由人工放行', 409, 'LONG_VIDEO_STORYBOARD_BLOCKED');
      }
      segment.status = 'accepted';
      job.status = 'paused'; job.phase = longVideoCanAssemble(job) ? '所有片段已接受，可以合成' : '已接受，可以继续下一段';
      job.error = undefined; await save(job); return job;
    }
    if (type === 'retry') {
      const index = Number(body.index) - 1;
      const segment = job.segments[index];
      if (!segment) fail('片段不存在', 404);
      if (body.expectedAttempt != null) {
        const expected = Number(body.expectedAttempt);
        if (!Number.isInteger(expected) || expected < 1 || expected > segment.attempt) fail('片段版本已改变，请刷新后重做', 409, 'LONG_VIDEO_ATTEMPT_CONFLICT');
        if (expected < segment.attempt) return job;
      }
      const existingAttempt=segment.assetId?await deps.asset(segment.assetId):undefined;
      if(existingAttempt?.status==='pending')fail('该段原任务仍在生成，请继续查询已有任务，不能重复提交',409,'LONG_VIDEO_ATTEMPT_PENDING');
      const reason = longVideoSegmentRedoReason(job, index);
      if (reason) fail(reason);
      if (segment.generationId) segment.previousGenerationIds.push(segment.generationId);
      if(segment.assetId)(segment.previousAssetIds||=[]).push(segment.assetId);
      segment.storyboardReview=undefined; segment.storyboardFrames=undefined; segment.directedPrompt=undefined; segment.submittedPrompt=undefined; segment.suggestedTrimEnd=undefined; segment.suggestedNextPrompt=undefined;
      segment.attempt++; segment.status = 'pending'; segment.generationId = undefined; segment.assetId = undefined; segment.sourcePath = undefined; segment.videoUrl = undefined; segment.frames = []; segment.endFrameUrl = undefined; segment.firstFrameUrl = undefined; segment.error = undefined; segment.reviewNotes = []; segment.observedEndState = undefined; segment.sourceSeconds = undefined; segment.trimStart = 0; segment.trimEnd = segment.durationSeconds;
      job.status = 'paused'; job.phase = '准备重新生成该段，旧记录保留'; job.error = undefined; await save(job);
      await deps.run('UPDATE long_video_jobs SET pause_requested=0 WHERE id=?', [id]);
      launch(id, () => run(id)); return getJob(id);
    }
    if (type === 'assemble') {
      if (!longVideoCanAssemble(job)) fail('请先接受全部片段');
      if (job.segments.some((s,i)=>!storyboardCanProceed(job,i))) fail('分镜检查未通过或已过期，现有成片保留，请先复查再重合成',409,'LONG_VIDEO_STORYBOARD_BLOCKED');
      job.status = 'assembling'; job.phase = '正在合成'; job.error = undefined; await save(job);
      launch(id, async () => { job.output = await assembleLongVideo(deps.mediaRoot, job); job.status = 'completed'; job.phase = '成片完成'; await save(job); }); return getJob(id);
    }
    if (type === 'attach') {
      const segment = job.segments[Number(body.index) - 1];
      if (!segment || segment.status !== 'pending') fail('只能为未提交段选择已有视频');
      if (segment.index > 1 && job.segments[segment.index - 2].status !== 'accepted') fail('请先接受上一段');
      const asset = await deps.asset(Number(body.assetId));
      if (!asset || asset.kind !== 'video' || asset.status !== 'ready' || !asset.local_path) fail('请选择已下载完成的视频素材', 400);
      segment.generationId = asset.generation_id; segment.assetId = asset.id; segment.sourcePath = asset.local_path; segment.videoUrl = `/media/${asset.local_path}`;
      await save(job);
      job.status = 'running'; job.phase = '检查已有视频'; await save(job);
      launch(id, () => inspect(job, segment.index - 1)); return getJob(id);
    }
    fail('不支持的长视频操作', 400);
  });
  const init = async () => {
    await deps.run(`CREATE TABLE IF NOT EXISTS long_video_jobs (id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL, payload_json TEXT NOT NULL, pause_requested INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    const interrupted = await deps.all<{ id: string }>("SELECT id FROM long_video_jobs WHERE status IN ('planning','running','assembling','paused')");
    for (const row of interrupted) {
      const job = await getJob(row.id);
      const interruptedChecks = job.segments.filter(segment => segment.status === 'inspecting' && segment.sourcePath);
      if (job.status === 'paused' && !interruptedChecks.length) continue;
      job.status = job.segments.length ? 'paused' : 'failed';
      job.phase = job.segments.length ? '服务重启，点击继续恢复已有任务' : '拆分计划被中断，请重新创建计划';
      if (interruptedChecks.length) {
        for (const segment of interruptedChecks) {
          segment.status = 'review';
          segment.reviewNotes.push('检查被服务重启中断；已有视频保留，可重新检查或重做该段。');
        }
        job.phase = '已有视频检查中断，可重新检查或重做当前片段';
      }
      for (const segment of job.segments) if (segment.status === 'generating' && !segment.generationId) {
        const recovered = await deps.recoverGeneration(`${job.id}:segment:${segment.index}:attempt:${segment.attempt}`);
        if (recovered) {segment.generationId=typeof recovered==='number'?recovered:recovered.id;if(typeof recovered!=='number')segment.assetId=recovered.assetId;}
        else { segment.status = 'failed'; segment.error = '提交结果未知，请先核对历史'; }
      }
      await save(job);
    }
  };
  const syncItems=async()=>{for(const row of await deps.all<{id:string}>('SELECT id FROM long_video_jobs'))await save(await getJob(row.id));};
  const list = async () => {
    const rows = await deps.all<LongVideoSummary>(`SELECT id,status,created_at AS createdAt,updated_at AS updatedAt,pause_requested AS pauseRequested,
      json_extract(payload_json,'$.title') AS title,json_extract(payload_json,'$.phase') AS phase,
      json_extract(payload_json,'$.targetSeconds') AS targetSeconds,
      (SELECT COUNT(*) FROM json_each(payload_json,'$.segments')) AS segmentCount,
      (SELECT COUNT(*) FROM json_each(payload_json,'$.segments') WHERE json_extract(value,'$.status')='accepted') AS acceptedCount
      FROM long_video_jobs ORDER BY created_at DESC LIMIT 100`);
    return rows.map(row => ({ ...row, pauseRequested: Boolean(row.pauseRequested) }));
  };
  const pause = async (id: string) => {
    const job = await getJob(id);
    await deps.run('UPDATE long_video_jobs SET pause_requested=1 WHERE id=?', [id]);
    if (!workers.has(id) && !['completed', 'planning', 'assembling'].includes(job.status)) { job.status = 'paused'; job.phase = '已暂停后续'; await save(job); }
    return getJob(id);
  };
  const updateSettings = (id: string, body: LongVideoSettingsUpdate, key?: string | null) => exclusive(id, async () => {
    const versionKey = `${id}:settings:${key}`;
    if (body.newVersion) {
      if (!key) fail('保存设置新版本需要请求标识', 400, 'LONG_VIDEO_IDEMPOTENCY_REQUIRED');
      const existing = await deps.get<{ id: string }>('SELECT id FROM long_video_jobs WHERE idempotency_key=?', [versionKey]);
      if (existing) return getJob(existing.id);
    }
    const job = await getJob(id);
    if (['planning', 'running', 'assembling'].includes(job.status)) fail('请等当前操作完成或暂停任务后再修改设置', 409, 'LONG_VIDEO_SETTINGS_BUSY');
    for (const key of ['reviewEachSegment', 'refreshBinding', 'replan', 'newVersion'] as const) {
      if (body[key] !== undefined && typeof body[key] !== 'boolean') fail('设置开关必须为布尔值', 400, 'LONG_VIDEO_SETTINGS_INVALID');
    }
    const next = { ...job };
    if (body.sourcePrompt !== undefined) next.sourcePrompt = text(body.sourcePrompt, '故事提示词', 30_000);
    if (body.targetSeconds !== undefined) {
      next.targetSeconds = body.targetSeconds;
    }
    if (body.resolution !== undefined) {
      if (!['480p', '768p'].includes(body.resolution)) fail('视频分辨率须为 480p 或 768p', 400, 'LONG_VIDEO_SETTINGS_INVALID');
      next.resolution = body.resolution;
    }
    if (body.aspectRatio !== undefined) {
      if (!['16:9', '9:16'].includes(body.aspectRatio)) fail('视频画幅须为 16:9 或 9:16', 400, 'LONG_VIDEO_SETTINGS_INVALID');
      next.aspectRatio = body.aspectRatio;
    }
    if (body.visualAnchor !== undefined) {
      if (typeof body.visualAnchor !== 'string' || body.visualAnchor.length > 8000) fail('全片画面约束须为 8000 字以内的文字', 400, 'LONG_VIDEO_SETTINGS_INVALID');
      next.visualAnchor = body.visualAnchor.trim();
    }
    try {
      if (body.direction !== undefined) {
        const raw = body.direction;
        next.direction = raw && typeof raw === 'object' && !Array.isArray(raw)
          ? validateLongVideoDirection({ ...(job.direction || {}), ...raw })
          : validateLongVideoDirection(raw);
      }
      if (body.postProcess !== undefined) {
        const raw = body.postProcess;
        next.postProcess = raw && typeof raw === 'object' && !Array.isArray(raw)
          ? validateVideoPostProcess({ ...resolveLongVideoPostProcess(job), ...raw })
          : validateVideoPostProcess(raw);
      }
    } catch (error) { fail((error as Error).message, 400, 'LONG_VIDEO_SETTINGS_INVALID'); }
    if (body.reviewEachSegment !== undefined) next.reviewEachSegment = body.reviewEachSegment;
    // 绑定既能同步全局，也能显式指定；两种都在这里落地，再按新家族统一校验。
    if (body.refreshBinding) next.binding = deps.binding();
    if (body.binding !== undefined) {
      const raw = body.binding;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('视频绑定格式无效', 400, 'LONG_VIDEO_SETTINGS_INVALID');
      const providerId = raw.providerId == null ? null : Number(raw.providerId);
      const modelId = typeof raw.modelId === 'string' ? raw.modelId.trim() : '';
      if (!modelId) fail('请填写视频模型名称', 400, 'LONG_VIDEO_SETTINGS_INVALID');
      const resolved = deps.resolveVideoBinding ? await deps.resolveVideoBinding({ providerId, modelId }) : null;
      if (!resolved) fail('找不到这个视频供应源，请在供应源设置中选择已配置的账号', 400, 'LONG_VIDEO_BINDING_UNKNOWN');
      next.binding = resolved;
    }
    if (body.refreshBinding || body.binding !== undefined) {
      if (!['autodl', 'minimax'].includes(next.binding.family)) fail('当前视频绑定不支持长视频，请在供应源设置中选择 AutoDL.Art 或 MiniMax H3', 400, 'LONG_VIDEO_PROVIDER_UNSUPPORTED');
      if (next.binding.family === 'minimax' && next.resolution !== '768p') fail('MiniMax H3 请选用 768p 分辨率', 400, 'LONG_VIDEO_SETTINGS_INVALID');
    }
    // 分段区间随视频源能力变化（AutoDL 2–15 秒、MiniMax 4/5–15 秒），必须在同步绑定之后再校验。
    const limits = longVideoDurationLimits(next.binding);
    if (body.targetSeconds !== undefined) {
      try { longVideoDurations(next.targetSeconds, undefined, limits); } catch (error) { fail((error as Error).message, 400, 'LONG_VIDEO_DURATION_INVALID'); }
    }
    let requestedDurations: number[] | undefined;
    if (body.segmentDurations !== undefined) {
      try { requestedDurations = validateLongVideoDurations(body.segmentDurations, next.targetSeconds, limits); } catch (error) { fail((error as Error).message, 400, 'LONG_VIDEO_DURATION_INVALID'); }
    }
    const currentDurations = job.segments.map(segment => segment.durationSeconds);
    const durationsChanged = requestedDurations !== undefined && JSON.stringify(requestedDurations) !== JSON.stringify(currentDurations);
    const needsReplan = next.sourcePrompt !== job.sourcePrompt || next.targetSeconds !== job.targetSeconds || durationsChanged;
    const productionChanged = needsReplan || next.resolution !== job.resolution || next.aspectRatio !== job.aspectRatio || next.visualAnchor !== job.visualAnchor || JSON.stringify(next.direction) !== JSON.stringify(job.direction) || JSON.stringify(next.binding) !== JSON.stringify(job.binding);
    const newVersion = productionChanged && longVideoHasProduction(job) && body.newVersion === true;
    if (productionChanged && longVideoHasProduction(job) && !newVersion) fail('本任务已有视频或历史尝试；请将生成设置保存为新版本，保留原任务和素材', 409, 'LONG_VIDEO_SETTINGS_LOCKED');
    if (needsReplan && !body.replan) fail('故事或总时长已变化，请明确保存并重新拆分计划', 409, 'LONG_VIDEO_REPLAN_REQUIRED');
    if (newVersion) {
      const plan = validateLongVideoPlan({
        title: `${job.title.slice(0, 110)}（新设置）`, visualAnchor: next.visualAnchor, cast: job.cast, scenes: job.scenes,
        segments: job.segments.map(s => ({ title: s.title, scene: s.scene, startScene: s.startScene, transitionMode: s.transitionMode, characterImageIds: s.characterImageIds, characterAudioIds: s.characterAudioIds, prompt: s.prompt, startState: s.startState, endState: s.endState })),
      }, job.segments.map(s => s.durationSeconds));
      const now = new Date().toISOString();
      Object.assign(next, plan, { scenes: job.scenes, id: randomUUID(), redoOfJobId: job.id, branchOfJobId: undefined, branchFromSegment: undefined, generationId: undefined, output: undefined, pauseRequested: false, createdAt: now, updatedAt: now });
    }
    if (next.sourcePrompt !== job.sourcePrompt) next.durationEstimate = undefined;
    if (body.replan && needsReplan) {
      next.plannedDurations = requestedDurations;
      next.segments = []; next.cast = undefined; next.scenes = undefined;
      next.status = 'planning'; next.phase = '正在按新设置重新拆分故事'; next.error = undefined;
    } else if (productionChanged) {
  next.segments = next.segments.map(segment => ({ ...segment, status: 'pending', error: undefined, submittedPrompt: undefined, shotPlan: undefined, directedPrompt: undefined, optimizeProvider: undefined, optimizeWarning: undefined, optimizeMetrics: undefined }));
      next.status = next.segments.length ? 'draft' : 'failed';
      next.phase = next.segments.length ? '设置已保存，计划待开始' : '请重新生成分段计划'; next.error = undefined;
    }
    if (newVersion) {
      await deps.run('INSERT OR IGNORE INTO long_video_jobs(id,idempotency_key,status,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?)', [next.id, versionKey, next.status, JSON.stringify(next), next.createdAt, next.updatedAt]);
      const inserted = await deps.get<{ id: string }>('SELECT id FROM long_video_jobs WHERE idempotency_key=?', [versionKey]);
      if (inserted?.id !== next.id) return getJob(inserted!.id);
    }
    await save(next);
    if (body.replan && needsReplan) launchPlan(next, requestedDurations);
    return getJob(next.id);
  });
  const estimateDuration = async (body: { prompt?: unknown; jobId?: unknown }) => {
    const prompt = text(body.prompt, '故事提示词', 30_000);
    const estimate = async () => {
      const result = await deps.chat(LONG_VIDEO_DURATION_SYSTEM, '待估算的故事原文：\n' + prompt, CHAT_MAX_TOKENS);
      try { return parseLongVideoDurationEstimate(objectJson(result.prompt), result.model); }
      catch (error) { return fail((error as Error).message, 502, 'LONG_VIDEO_ESTIMATE_INVALID'); }
    };
    if (body.jobId === undefined) return estimate();
    if (typeof body.jobId !== 'string' || !body.jobId) fail('任务标识无效', 400, 'LONG_VIDEO_NOT_FOUND');
    return exclusive(body.jobId, async () => {
      const job = await getJob(body.jobId as string);
      const result = await estimate();
      if (job.sourcePrompt === prompt) { job.durationEstimate = result; await save(job); }
      return result;
    });
  };
  const rename = (id: string, body: Record<string, unknown>) => exclusive(id, async () => {
    const job = await getJob(id);
    job.title = text(body.title, '任务名称', 120);
    await save(job);
    return getJob(id);
  });
  /** 只删任务记录：分段素材、成片与画廊 item 完整保留，处理中的任务必须先暂停。 */
  const remove = (id: string) => exclusive(id, async () => {
    const job = await getJob(id);
    if (['planning', 'running', 'assembling'].includes(job.status)) fail('任务仍在处理中，请先暂停后续并等当前操作完成，再删除任务');
    await deps.removeItems?.(id);
    await deps.run('DELETE FROM long_video_jobs WHERE id=?', [id]);
    return { id: job.id, title: job.title };
  });
  const register = (app: Express) => {
    const route = (handler: (req: Request) => Promise<unknown>, status = 200) => async (req: Request, res: Response) => {
      try { res.status(status).json(await handler(req)); }
      catch (error) { deps.respondError(res, error, { code: 'LONG_VIDEO_REQUEST_FAILED', message: '长视频操作失败', status: 500 }); }
    };
    app.post('/api/long-video/estimate-duration', route(req => estimateDuration(req.body)));
    app.patch('/api/long-video/jobs/:id/settings', route(req => updateSettings(String(req.params.id), req.body, deps.idempotencyKey(req))));
    app.get('/api/long-video/jobs', route(async () => ({ items: await list() })));
    app.post('/api/long-video/jobs', route(req => create(req.body, deps.idempotencyKey(req)), 202));
    app.get('/api/long-video/jobs/:id', route(req => getJob(String(req.params.id))));
    app.patch('/api/long-video/jobs/:id', route(req => rename(String(req.params.id), req.body)));
    app.delete('/api/long-video/jobs/:id', route(req => remove(String(req.params.id))));
    app.get('/api/long-video/jobs/:id/download', async (req: Request, res: Response) => {
      try {
        const job = await getJob(String(req.params.id));
        if (!job.output) fail('长视频尚未合成完成', 409, 'LONG_VIDEO_OUTPUT_MISSING');
        const file = resolveLongVideoMedia(deps.mediaRoot, job.output.path);
        await fs.access(file);
        const filename = `${job.title.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')}.mp4`;
        res.download(file, filename, error => {
          if (error && !res.headersSent) deps.respondError(res, error, { code: 'LONG_VIDEO_DOWNLOAD_FAILED', message: '成片下载失败，请检查文件是否仍在本地', status: 404 });
        });
      } catch (error) { deps.respondError(res, error, { code: 'LONG_VIDEO_DOWNLOAD_FAILED', message: '成片下载失败，请检查文件是否仍在本地', status: 404 }); }
    });
    app.patch('/api/long-video/jobs/:id/segments/:index', route(req => exclusive(String(req.params.id), async () => updateSegment(await getJob(String(req.params.id)), Number(req.params.index) - 1, req.body))));
    app.patch('/api/long-video/jobs/:id/characters', route(req => bindCharacter(String(req.params.id), req.body?.characterId)));
    app.patch('/api/long-video/jobs/:id/scenes', route(req => bindScene(String(req.params.id), req.body?.sceneId, req.body?.profileId)));
    app.post('/api/long-video/jobs/:id/pause', route(req => pause(String(req.params.id))));
    app.post('/api/long-video/jobs/:id/redo', route(req => redo(String(req.params.id), deps.idempotencyKey(req)), 202));
    app.post('/api/long-video/jobs/:id/branch', route(req => branch(String(req.params.id), req.body.index, deps.idempotencyKey(req)), 202));
    app.post('/api/long-video/jobs/:id/seam-preview', route(req => seam(String(req.params.id), req.body.index)));
    app.post('/api/long-video/jobs/:id/:action', route(req => action(String(req.params.id), String(req.params.action), req.body), 202));
  };
  return { init, syncItems, register, create, redo, branch, seam, bindCharacter, bindScene, getJob, list, action, pause, updateSegment, updateSettings, estimateDuration, rename, remove, waitForIdle: async (id: string) => { await workers.get(id); }, workers };
}
