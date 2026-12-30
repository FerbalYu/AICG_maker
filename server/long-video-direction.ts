import type { LongVideoDirection } from '../shared/long-video.js';
import { compileDirectingMethod, isDirectingMethodPreset, isDirectingMethodStrength } from './directing-method.js';
import { SCENE_MOTION_POLICY } from './scene-motion-policy.js';
import { COMBAT_CRAFT_DIRECTIVE_ZH } from './combat-craft.js';
import { isStylePresetId, resolveStylePresetSentence, ensureStyleLead } from '../shared/style-presets.js';

export function validateLongVideoDirection(raw: unknown): LongVideoDirection {
  const v=raw==null?{}:raw;
  if(typeof v!=='object'||Array.isArray(v))throw new Error('导演设置须为对象');
  const value=v as Partial<LongVideoDirection>;
  const preset=value.preset??'none',strength=value.strength??'medium',shotReconstruction=value.shotReconstruction??false,stylePreset=value.stylePreset??'';
  if(!isDirectingMethodPreset(preset)||!isDirectingMethodStrength(strength)||typeof shotReconstruction!=='boolean'||typeof stylePreset!=='string'||(stylePreset!==''&&!isStylePresetId(stylePreset)))throw new Error('导演方法、强度、镜头重构或质感设置无效');
  return {preset,strength,shotReconstruction:preset==='none'?false:shotReconstruction,stylePreset};
}
export function longVideoDirectionDirective(direction?: LongVideoDirection): string {
  if(!direction)return '';
  const method=compileDirectingMethod(direction.preset,direction.strength,{shot_reconstruction:direction.shotReconstruction,narrative_reconstruction:false});
  const sentence=resolveStylePresetSentence(direction.stylePreset);
  return [method?.directive,COMBAT_CRAFT_DIRECTIVE_ZH,sentence?`镜头质感正文首句逐字保留：${sentence}`:'','长视频硬性边界：保留原故事事件顺序、每段分工和实际末帧。镜头重构只调整本段覆盖/景别/运镜，不跨段挪动、重演或撤销事件。进出门洞方向、运动轴线、动作因果必须可读。无对白时不得添加对白、旁白或虚构语言。'].filter(Boolean).join('\n');
}
export function applyLongVideoStyle(prompt: string,direction?: LongVideoDirection): string {
  return ensureStyleLead(prompt,resolveStylePresetSentence(direction?.stylePreset));
}
export const LONG_VIDEO_DIRECTOR_SYSTEM='你是长视频分镜导演。将导演方法编入可直接提交H3的中文镜头正文，不输出方法名、指导文或preset id。只返回JSON {"prompt":"正文"}。保留输入所有事件、动作因果、实际末帧起点、人物名称、逐字台词、材料<Picture N>/<Audio N>编号、时长、结局和画幅，不能添加人物/道具/场景。图片1是实际末帧时必须从其姿态与地点继续；角色设计表只提供外貌。不能通过重新进入、走出、重演上一段动作来实现运镜。先依据用户意图和参考资料在内部判断各时段是否为实际打斗：打斗允许连续攻防、组合招式、同种招式的新攻击及跨镜头延续，不强制每镜停住、不限制双方轮流动作、不强制慢速小幅运镜。禁止的是重放已经完成的同一事件，不是再次使用同一种招式；用户明确规定的次数、停手和否定要求仍须保留。正文采用 subject_definitions、summary、detailed_description（有参考图片）或integrated_multimodal_description，声音字段明确无对白或原文对白。镜头写清景别、位置、运动触发原因、幅度/速度、起止时间和进出方向，不要堆泛化电影感词。保留既有镜头顺序；只有明确允许镜头重构时可调整本段镜头覆盖和时间分配，不能改变剧情顺序。'+'\n'+COMBAT_CRAFT_DIRECTIVE_ZH+'\n'+SCENE_MOTION_POLICY;
