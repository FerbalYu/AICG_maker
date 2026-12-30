/**
 * H3 分镜用的紧凑摄影参考，不是必须执行的效果清单。
 * 分类参考：https://melies.co/cinematic-techniques；卡片为本项目的执行摘要。
 * 仅送给分镜师，不复制到 H3 写手、修复稿或最终视频提示词中。
 */
export const H3_CINEMATIC_TECHNIQUES = [
  // name / narrative purpose / visible execution / conditions and pitfalls
  ['固定机位 Locked-off', 'Let performance or a changing scene carry attention.', 'Hold camera position, angle and focal length.', 'Valid default; do not invent drift, shake or cuts.'],
  ['缓推 Dolly in', 'Concentrate attention or approach a discovery.', 'Move the camera toward the subject; perspective and subject size change.', 'Needs travel time; differs from optical zoom.'],
  ['后拉 Dolly out', 'Reveal context, distance or isolation.', 'Move away so subject becomes smaller and surroundings emerge.', 'Reveal only supplied surroundings, not a new story fact.'],
  ['横移 Lateral tracking', 'Read movement or spatial relationships.', 'Translate sideways with readable foreground/background parallax.', 'Keep screen direction; do not confuse with a pan.'],
  ['跟拍 Follow shot', 'Share a supplied journey or pursuit.', 'Travel with the moving subject at a stable relative distance.', 'Do not invent walking just to motivate a follow shot.'],
  ['水平摇摄 Pan', 'Transfer attention between supplied subjects or details.', 'Rotate horizontally from a fixed position to a defined endpoint.', 'Needs a reason and endpoint; not sideways camera travel.'],
  ['俯仰 Tilt', 'Reveal vertical scale or a supplied detail.', 'Rotate up or down from a fixed position.', 'Avoid unrelated scanning and invented overhead objects.'],
  ['弧线环绕 Arc', 'Reveal a changed relationship or viewpoint.', 'Move along a short arc around the subject with changing background.', 'Budget travel time; avoid automatic full 360-degree circles.'],
  ['手持 Handheld', 'Convey subjective urgency or an unstable observer.', 'Follow the action with motivated small positional corrections.', 'Optional; preserve readable contact and faces; no mandatory shake.'],
  ['推拉变焦 Dolly zoom', 'Make a sudden realization feel spatially unsettling.', 'Dolly while counter-zooming; hold subject size as background perspective changes.', 'Use a depth-rich scene; avoid digital stretch or ordinary push-in; never disturb exact keyframes.'],
  ['缓慢变焦 Slow zoom', 'Narrow attention without changing viewpoint.', 'Change focal length slowly while keeping the camera position fixed.', 'No travel parallax; do not combine with a dolly unless intentionally using dolly zoom.'],
  ['升降 Pedestal', 'Reveal height or follow a supplied vertical action.', 'Translate the camera vertically without changing its tilt.', 'Keep geometry stable; not a tilt or an unrequested aerial journey.'],
  ['全景 Wide shot', 'Establish geography and readable whole-body action.', 'Show subject and relevant surroundings in one coherent space.', 'Keep supplied action large enough to read; add no set or extra people.'],
  ['中景 Medium shot', 'Read dialogue, gesture and relationships together.', 'Frame the upper body and the meaningful working area.', 'Good ordinary coverage; do not crop a required hand action.'],
  ['特写 Close-up', 'Focus on a supplied reaction or significant detail.', 'Frame the face or relevant detail closely.', 'Do not invent a reaction or cut away from required full-body action.'],
  ['插入镜头 Insert', 'Clarify an already supplied object or action detail.', 'Isolate that detail while preserving its state and location.', 'Only cut for new information; never replay the same action.'],
  ['过肩 Over-the-shoulder', 'Show a conversation or shared line of sight.', 'Frame one subject beyond another subject’s shoulder.', 'Maintain axis, eyelines and identities; requires the supplied second subject.'],
  ['低机位 Low angle', 'Emphasize power or vertical presence.', 'Place the camera below the subject and look upward.', 'Keep anatomy and spatial relationships plausible; not always a power cue.'],
  ['引导线 Leading lines', 'Guide attention to the important supplied subject.', 'Use existing edges and perspective lines to lead toward it.', 'Do not invent roads, architecture or props for the composition.'],
  ['对称 Symmetry', 'Suggest order, ritual or controlled tension.', 'Balance the existing scene around a central axis.', 'Do not reposition fixed keyframes or distort architecture to force symmetry.'],
  ['负空间 Negative space', 'Express isolation or anticipation.', 'Leave meaningful empty space around the subject or along their gaze.', 'Do not fill that space with an invented threat or reveal.'],
  ['层次纵深 Layered depth', 'Clarify geography and depth.', 'Separate existing foreground, subject and background.', 'No added foreground props; keep the required action unobstructed.'],
  ['柔和侧光 Soft side light', 'Model a face gently and retain readable emotion.', 'Use a broad soft source from one side with gradual shadow falloff.', 'Keep the supplied source, time of day and visual treatment.'],
  ['低调光 Low-key', 'Build concealment or tension.', 'Use selective illumination and a high shadow-to-lit-area ratio.', 'Do not hide essential action or turn a supplied daylight scene into night.'],
  ['轮廓光 Rim light', 'Separate a silhouette from its surroundings.', 'Let an existing back or side-back source trace visible edges.', 'Do not invent a light source, glow or supernatural aura.'],
  ['场景实用光 Practicals', 'Ground atmosphere in the visible setting.', 'Let supplied lamps or screens motivate local light and color.', 'Requires an existing source; do not add lamps, signs or screens.'],
  ['黄金时段 Golden hour', 'Support warmth, intimacy or an ending.', 'Use low warm sunlight and coherent long shadows.', 'Only when compatible with supplied time, weather and reference frames.'],
  ['浅景深 Shallow focus', 'Separate the important subject from background detail.', 'Keep the subject sharp while the background falls softly out of focus.', 'Do not blur evidence or a second performer the audience must read.'],
  ['深焦 Deep focus', 'Let simultaneous spatial relationships remain readable.', 'Keep relevant foreground and background in acceptable focus.', 'Do not invent simultaneous events or extra depth layers.'],
  ['移焦 Rack focus', 'Shift attention between two already supplied depth planes.', 'Transfer sharp focus from one plane to the other in a single shot.', 'Allow transfer time; two meaningful planes required; no camera move needed.'],
] as const;

export const H3_CINEMATIC_PLANNING_POLICY = [
  '电影技巧选择（内部规划，不新增输出字段）：用户指定的镜头、动作、台词、人物、剧情、首尾帧及视觉基调优先；导演方法在这些边界内指导选择，技巧卡只是参考，不是待完成清单。',
  '先判断每镜必须让观众看到的新信息、情绪变化或动作关系，再决定是否使用技巧；没有明确收益就不用特殊技巧，固定机位是完整有效的选择。不要为了展示技巧新增情节、反应、道具、光源或切镜。',
  '区分实际事件与人物的预期、假设或过去：镜头只呈现脚本实际发生的状态与动作。某物“本应在场却不见了”不等于要求先拍它在场再让它消失；不要把发现或理解写成新增的物理变化。',
  '每镜至多一个主运镜；景别、焦点、构图与灯光配合该目的，不另堆效果。推拉变焦本身是一个协调动作，不是随意叠加多个运镜；仅在空间、时长与叙事确实合适时使用。不要把每镜都写成推近、环绕或手持。',
  '用可见执行描述替代单独术语：写清相机相对主体的方向、幅度、速度及画面变化；固定镜头无需虚构运动参数。灯光和构图保持全片连续，不逐镜换一套风格。',
  '输出前在内部复查每镜：技巧是否服务新信息或情绪、时间是否够、与主体动作或相邻镜头是否冲突、是否重复已完成事件。超时先简化或删除自己增加的运镜、移焦与表演阶段；可保持固定覆盖，不删用户明确要求的动作、台词或摄影设计。固定需求仍超时，按原意保留给现有预算检查报告，不伪装成可执行。',
  '只输出既定分镜行；不要输出技巧卡、卡片编号、选择理由、复查过程或内部预算。以下卡片用英文压缩描述，最终分镜散文仍跟随用户脚本语言。',
  ...H3_CINEMATIC_TECHNIQUES.map(([name, purpose, execution, boundary]) => `${name} | ${purpose} ${execution} ${boundary}`),
].join('\n');

/** 仅用于已经触发预算/动作修复的那次调用，不授权普通写手重新排镜。 */
export const H3_CINEMATIC_BUDGET_REPAIR_RULE = 'Camera simplification during budget repair: the shot plan is proposed coverage, not a user requirement. Simplify or remove model-added camera travel, orbit, focus-transfer and decorative phases before sacrificing required action or dialogue; fixed coverage is valid. Preserve camera moves, shot sizes, composition, shot lists and time ranges explicitly required by the original user, supplied keyframe alignment, and the fixed visual treatment. Do not replace a required technique with another just to pass the budget. If protected requirements still cannot fit, preserve them for the existing warning check rather than hiding the conflict with fast-forward, omitted events or already-completed states. This permission applies only to budget repair, not ordinary H3 compilation.';
