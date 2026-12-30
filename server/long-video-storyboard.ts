import { createHash } from 'node:crypto';
import { longVideoTransitionMode, type LongVideoJob, type StoryboardReview } from '../shared/long-video.js';
import { longVideoContinuationMode } from '../shared/video-continuation.js';

export const STORYBOARD_OBSERVE_SYSTEM = `你是盲看片观察员，只能使用带来源/采样时间的图片，没有剧本也没有音轨。图片按源视频时间有序排列。先看清全段出现的环境变化，再记录实际事件时间线。
洞口在人背后且人物从门槛内向镜头/室外移动，属于exit；从外侧背对镜头向门槛深处移动属于enter。正面人物或背影本身、推镜造成主体变大都不是进出证据。观察脚步/身体位置相对洞口和地面的变化，有依据才判行走/方向。不确定运动或位置变化时写unknown，不编造‘凝视洞内’、‘抬灯’、‘登上坡道’等未证实动作。
只返回JSON {"timeline":[{"start":0,"end":4,"description":"实际可见事件","movement":"enter|exit|approach|stationary|other|unknown","location":"实际位置"}],"endState":"本段实际末帧，不带猜测"}。timeline只记录本段，上一段图仅辅助空间理解；时间必须完整覆盖本段指定保留区间，分界依实际画面变化，不能擅自凑5秒/10秒模板。按镜头变化拆分，明确洞口在人物前/后、身体朝向、实际相对位置。人物只称左侧/右侧，禁止按未提供的身份或计划补齐故事。`;

export const STORYBOARD_SYSTEM = `你是分镜检查员，不是剧情续写员。判断整段事件时间线与跨段因果，而不是只看末帧是否漂亮。
证据是有序离散画面，没有连续视频或音轨；不能把推镜导致的主体变大等同人物走向镜头。综合脚步/身体朝向、洞口门槛和环境位置变化；不确定必须uncertain，不得通过。只写证据支持的动作。
逐项检查：1.登陆/接近/进洞/发现等事件是否按原剧本顺序发生；2.从洞穴或门内走出与向内进入是否反向；3.上一段是否已做完下一段又重演，是否无因果折返或剧情退回；4.场景转换路径、轴线、人物/道具是否一致；5.关键事件缺失；6.手部与接触点：持物在哪只手、接触落在哪个部位、脱手后道具去向，是否与剧本和上一段末帧一致。镜头反打、正面人物或背影本身不能证明进出方向，禁止仅因面对镜头判出洞。
镜头关系continue要求从前段实际末帧推进；cut允许同场景换机位与构图，但不允许偷换人物姿态、持物或重演事件；scene-change允许计划中的地点/时间转换，不要求旧背景继续出现，仍需检查因果与转场是否成立。
不以修正下段起点掩盖本段剧情错误。导演重构只改变表达，不能取消这六项检查。若本段已经从洞内走出，但原故事此时尚未进入，则blocked；后段再次进入构成无依据重复/折返，也必须指出。
只能返回JSON：{"verdict":"pass|blocked|uncertain","summary":"结论","timeline":[{"start":0,"end":3,"description":"实际事件","movement":"enter|exit|approach|stationary|other|unknown","location":"实际地点"}],"issues":[{"severity":"blocking|warning","message":"错误及与原故事的矛盾，说明相关上一段时间","evidenceSeconds":[7,9]}],"endState":"实际末帧状态","nextPrompt":"仅在pass时建议衔接，保持下段事件与结局，不重复动作，否则空字符串"}。
时间线必须覆盖本段保留区间、按时间排序，有事件变化就分开记录；列出支持问题的本段采样秒数。无法判断运动方向或关键事件时verdict=uncertain且列出原因。严重错误不能包装为warning或pass。不要声称听过声音。`;

export function storyboardFingerprint(job: LongVideoJob, index: number): string {
  const s=job.segments[index]; const p=job.segments[index-1];
  const inputs: unknown[] = [job.sourcePrompt,job.segments.map(v=>[v.prompt,v.startState,v.endState,v.scene]), s.generationId,s.sourcePath,s.trimStart,s.trimEnd,s.prompt,s.startState,s.endState,s.scene,p?.generationId,p?.trimStart,p?.trimEnd,p?.prompt,p?.observedEndState];
  // Preserve existing fingerprints for the legacy/default continuation mode.
  // A meaningful shot-relation change still invalidates the narrative review.
  if (job.segments.some(v => longVideoTransitionMode(v) !== 'continue' || (v.startScene && v.startScene !== v.scene))) {
    inputs.push(job.segments.map(v => [longVideoTransitionMode(v), v.startScene || v.scene]));
  }
  if (s.characterImageIds !== undefined || s.characterAudioIds !== undefined) inputs.push([s.characterImageIds, s.characterAudioIds]);
  if (longVideoContinuationMode(s) !== 'last_frame') inputs.push(longVideoContinuationMode(s));
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}
export function parseStoryboardReview(raw: Record<string, unknown>, job: LongVideoJob, index: number, model: string): StoryboardReview {
  const s=job.segments[index];
  if (!['pass','blocked','uncertain'].includes(String(raw.verdict)) || typeof raw.summary!=='string' || !raw.summary.trim()) throw new Error('分镜检查缺少明确结论');
  if (!Array.isArray(raw.timeline) || !raw.timeline.length || raw.timeline.length>24 || !Array.isArray(raw.issues) || raw.issues.length>16) throw new Error('分镜检查时间线或问题列表无效');
  const timeline=raw.timeline.map((v: Record<string,unknown>)=>{
    if (!v || typeof v!=='object' || !Number.isFinite(v.start) || !Number.isFinite(v.end) || Number(v.start)<s.trimStart-0.05 || Number(v.end)>s.trimEnd+0.05 || Number(v.end)<=Number(v.start) || !['enter','exit','approach','stationary','other','unknown'].includes(String(v.movement)) || typeof v.description!=='string' || !v.description.trim() || typeof v.location!=='string' || !v.location.trim()) throw new Error('分镜事件的时间/方向/地点无效');
    return {start:Number(v.start),end:Number(v.end),description:v.description.slice(0,1600),movement:v.movement as StoryboardReview['timeline'][number]['movement'],location:v.location.slice(0,300)};
  });
  if (Math.abs(timeline[0].start-s.trimStart)>0.1 || Math.abs(timeline.at(-1)!.end-s.trimEnd)>0.1 || timeline.some((t,i)=>i>0&&Math.abs(t.start-timeline[i-1].end)>0.1)) throw new Error('分镜事件没有完整覆盖有序保留区间');
  const frames=s.storyboardFrames||s.frames;
  const issues=raw.issues.map((v: Record<string,unknown>)=>{
    if (!v || typeof v!=='object' || !['blocking','warning'].includes(String(v.severity)) || typeof v.message!=='string' || !v.message.trim() || !Array.isArray(v.evidenceSeconds) || v.evidenceSeconds.some(time=>typeof time!=='number'||!frames.some(f=>Math.abs(f.seconds-time)<0.11))) throw new Error('问题未引用实际采样时间');
    if (v.severity==='blocking'&&!v.evidenceSeconds.length) throw new Error('阻断问题缺少画面证据');
    return {severity:v.severity as 'blocking'|'warning',message:v.message.slice(0,2000),evidenceSeconds:v.evidenceSeconds as number[]};
  });
  let verdict=raw.verdict as StoryboardReview['verdict'];
  if (issues.some(i=>i.severity==='blocking')) verdict='blocked';
  if (verdict==='blocked'&&!issues.some(i=>i.severity==='blocking')) throw new Error('阻断结论缺少具体问题');
  if (timeline.some(t=>t.movement==='unknown')&&verdict==='pass') verdict='uncertain';
  return {version:1,verdict,model,checkedAt:new Date().toISOString(),fingerprint:storyboardFingerprint(job,index),summary:raw.summary.slice(0,2000),timeline,issues};
}
export function storyboardCanProceed(job: LongVideoJob,index: number): boolean {
  const r=job.segments[index].storyboardReview;
  return !!r && r.fingerprint===storyboardFingerprint(job,index) && (r.verdict==='pass'||!!r.manualOverride?.reason.trim());
}
