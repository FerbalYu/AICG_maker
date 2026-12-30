import { COMBAT_CRAFT_DIRECTIVE } from './combat-craft.js';
import { OFFICIAL_H3_PROMPT_LIMIT } from './minimax-h3-context.js';

/**
 * 场景判断由当前写手 LLM 在同一次优化中完成，不用关键词、导演 preset 或参考图姿态硬判。
 * Chat H3、官方 Context-IR 和长视频导演共用，避免某条链重新施加静态镜头限制。
 * 判断是内部规划步骤，不增加 H3 输出字段，也不新增一次模型调用。
 */
export const SCENE_MOTION_POLICY = [
  'Scene-motion decision (perform this internally BEFORE planning actions or camera coverage):',
  'Use semantic understanding of the original user intent and supplied references to decide whether each scene or interval depicts active combat, non-combat, or a transition between them. Do not decide from a keyword, a director preset, a weapon, or a reference pose alone. A mention of a past fight, a request for no fighting, a weapon portrait, or a quiet standoff does not by itself request active combat. A requested fierce duel, sustained exchange, or combination of attacks does request active combat even when the user does not list every strike.',
  'For mixed scenes, apply combat guidance only during the active exchange and non-combat guidance only during the quiet intervals. Keep this decision internal: output only the requested prompt or JSON schema, with no scene classification, explanation, or extra section.',
  'Combat policy takes precedence over generic micro-realism, stillness, negative-action, motion-envelope, one-technique-per-shot, and restrained-camera guidance. Preserve the requested intensity and tempo: allow continuous attack-defense-counterattack chains, combinations, repeated use of a technique as distinct new attacks, and simultaneous responsive movement by opponents. Develop choreography within the supplied fight without inventing new plot events, participants, weapons, injuries, outcomes, or powers.',
  'During combat, do not impose an exactly-once limit on a named technique; do not force a reset, pause, still pose, deceleration, or return to guard after each strike or shot; and do not freeze one opponent while the other performs. Do not add obligatory negative-action clauses or background-stillness clauses. Preserve any limits, pauses, counts, negations, outcomes, or stillness that the user explicitly requests.',
  'Combat camera coverage follows the action and the selected directing method: allow motivated fast tracking, large displacement, sweeping arcs, pans, whip pans, rotation, and cuts on action while keeping contact, direction, reach, balance, and geography readable. Subject speed and camera speed are separate decisions. Neither small amplitude, slow speed, irregular drift, nor handheld shake is mandatory. Do not convert rapid action into slow motion to make it readable unless the user asks for it.',
  'Combat continuity: a physical exchange may continue across a cut, and a shot may end with action still in progress. Continue from the actual state reached before the cut; do not rewind or replay the same completed event. A new punch, block, or slash using the same technique is not a replay. Only resolve to stillness when the supplied choreography, story, or ending calls for it.',
  'Non-combat policy: use restrained camera movement, passive micro-motion, stillness constraints, and a settling motion envelope only where they fit the quiet scene and the user intent. Never let a generic realism rule override explicit subject movement, camera movement, smooth coverage, timing, or an ongoing transition.',
].join('\n');

/** 导演指令只保留短的适用边界；完整规则由各写手的 system 或官方输入包装携带。 */
export const SCENE_MOTION_DIRECTIVE = [
  'Scene-motion decision (perform this internally BEFORE planning actions or camera coverage): use semantic user intent, not keywords, a preset, or a weapon, to distinguish active combat from quiet or mixed intervals.',
  'During combat, continuous attack-defense-counterattack chains, combinations, repeated techniques as new attacks, and action across cuts are valid. Do not force per-strike or per-shot stops, do not freeze one opponent while the other performs, and do not require passive opponents, negative-action clauses, or still backgrounds. Neither small amplitude, slow speed, irregular drift, nor handheld shake is mandatory. Quiet-scene realism limits apply only outside combat. Preserve explicit user limits and do not replay a completed event or invent plot facts. Keep the decision internal and the output schema unchanged.',
].join('\n');

const OFFICIAL_INPUT_CLOSING =
  'Apply this scene decision before compiling the prompt. Do not reproduce these instructions in the output.';

/**
 * 官方 Context-IR 只接受一段 ≤7000 字符的输入（`minimax-h3-context.ts`）。这里按 tiers
 * 顺序取第一个放得下的组合：先给足边界，放不下就退到调用方的兜底组合。这样附加规则
 * 永远不会把官方通道撑爆——撑爆的代价是整条官方优化失败并回退到 Chat——也不会截断
 * 用户提示词。最后一档是各调用方的必留组合，它仍然超长时原样返回，交给上游既有的
 * 长度校验按原来的方式报错，而不是悄悄丢掉某一层。
 */
export function composeOfficialOptimizerInput(prompt: string, tiers: string[][]): string {
  const base = prompt.trim();
  const compose = (blocks: string[]) => [base, ...blocks].filter(Boolean).join('\n\n');
  for (const blocks of tiers) {
    const candidate = compose(blocks);
    if (candidate.length <= OFFICIAL_H3_PROMPT_LIMIT) return candidate;
  }
  return compose(tiers[tiers.length - 1] || []);
}

/**
 * 官方 Context-IR 输入包装：场景判断 + 动作工艺一起给（两者都压缩到能装进官方上限），
 * 装不下时退到只留用户提示词，让官方优化仍能工作。
 */
export function composePromptWithSceneMotionPolicy(prompt: string): string {
  return composeOfficialOptimizerInput(prompt, [
    [SCENE_MOTION_DIRECTIVE, COMBAT_CRAFT_DIRECTIVE, OFFICIAL_INPUT_CLOSING],
    [],
  ]);
}
