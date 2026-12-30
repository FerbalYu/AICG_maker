import { STORYBOARD_REFERENCE_ROLES, type StoryboardReferenceUse } from '../shared/storyboard-plan.js';
import { AppError } from './errors.js';

/** 图推提示词与 H3 写手/分镜共用同一内容边界。 */
export { H3_CONTENT_POLICY as STORYBOARD_CONTENT_POLICY } from './h3-content-policy.js';

export const STORYBOARD_REFERENCE_POLICY = [
  '逐镜参考契约：每镜在 references 中只绑定该镜实际使用的附图，image 为本次请求从 1 开始的图号，role 为 identity（身份/外观）、scene（场景/空间）、palette（色彩/材质）、composition（构图）或 motion（运动机制）。同图可分担不同职责，不为凑齐角色强行绑定。use 写具体区域、空间机制或可观察约束，avoid 写不继承的人物、道具、背景、文字或姿态；没有相关参考就返回空数组。',
  '用户声明的参考用途优先。只借色彩、材质、构图或运动机制的图，不得把其中的人物身份、道具、地点或事件加入当前脚本；身份图中的姿态不自动成为必须表演的动作。参考分工只在绑定镜头生效，不因相邻就继承。实际首尾帧的端点约束仍优先，不能降级成风格参考。',
  '你只接收到附图：静态图片不能证明运动速度、接触先后或声音。motion 只使用用户明确说明的运动机制或画面可见的姿态/方向线索，无法证实的内容写入 uncertainties，不编造视频时间段或声称看过原视频。保留用户明确要求的连续高速动作，不强制每招停顿、定版或新增切镜。',
].join('\n');

/** Validate model output before any image number becomes an executable binding. */
export function normalizeStoryboardReferences(raw: unknown, imageCount: number): StoryboardReferenceUse[] {
  if (raw == null) return [];
  const fail = (): never => { throw new AppError({ code: 'STORYBOARD_REFERENCES_INVALID', message: '逐镜参考契约无效：请检查参考图号、用途和借用内容后重试', status: 502, retryable: true }); };
  if (!Array.isArray(raw) || raw.length > 12) return fail();
  return raw.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return fail();
    const { image, role, use, avoid } = item as Record<string, unknown>;
    if (typeof image !== 'number' || !Number.isInteger(image) || image < 1 || image > imageCount || typeof role !== 'string' || !Object.hasOwn(STORYBOARD_REFERENCE_ROLES, role) || typeof use !== 'string' || !use.trim() || use.length > 300 || (avoid != null && (typeof avoid !== 'string' || avoid.length > 300))) return fail();
    return { image, role: role as StoryboardReferenceUse['role'], use: use.trim(), avoid: typeof avoid === 'string' ? avoid.trim() : '' };
  });
}
