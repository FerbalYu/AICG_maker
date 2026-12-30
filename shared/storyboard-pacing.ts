/**
 * 分镜节奏预算。
 *
 * 镜头数不是常数，是目标时长和“一镜能不能读出来”共同决定的结果。之前客户端固定
 * 送 `shot_count: 9`、服务端固定要求“shots 共 9 个”，于是 15 秒也被硬切成 9 刀
 * （平均 1.7 秒一镜）：动作来不及走完，下一镜的开始状态接不上上一镜的结束状态，
 * 而且不管参考图和创作要求是什么，出来的都是同一个节奏。
 *
 * 这里的规则只有三条：
 * 1. 单镜短于 1.5 秒基本读不出动作与机位变化，所以镜数上限由时长除以 1.5 得来；
 * 2. 没有用户指定时，按平均 3 秒一镜给一个目标镜数，允许上下浮动一两镜；
 * 3. 用户明确指定镜数时，以用户为准，只做 1–12 的硬边界。
 */
export const STORYBOARD_MIN_SHOT_SECONDS = 1.5;
export const STORYBOARD_TARGET_SHOT_SECONDS = 3;
export const STORYBOARD_MAX_SHOTS = 12;

export interface StoryboardShotBudget {
  /** 提示词里写的软下限，不是校验下限。 */
  min: number;
  /** 硬上限：提示词按它要求，服务端也按它校验。 */
  max: number;
  /** 这个时长真正放得下的镜数；是参考值，不是必须凑满的配额。 */
  target: number;
  /** 目标镜数下每镜平均秒数，用于界面提示。 */
  averageSeconds: number;
  /** 该时长下的物理上限（不含用户收窄）。 */
  ceiling: number;
}

function roundTenths(value: number) {
  return Math.round(value * 10) / 10;
}

export function storyboardShotBudget(durationSeconds: number, requestedShots?: number | null): StoryboardShotBudget {
  const duration = Number.isFinite(durationSeconds) ? Math.max(1, Math.round(durationSeconds)) : 15;
  const ceiling = Math.max(1, Math.min(STORYBOARD_MAX_SHOTS, Math.floor(duration / STORYBOARD_MIN_SHOT_SECONDS)));
  if (requestedShots != null && Number.isInteger(requestedShots) && requestedShots > 0) {
    const requested = Math.max(1, Math.min(STORYBOARD_MAX_SHOTS, requestedShots));
    return {
      min: 1,
      max: requested,
      target: requested,
      averageSeconds: roundTenths(duration / requested),
      ceiling,
    };
  }
  const target = Math.max(1, Math.min(ceiling, Math.round(duration / STORYBOARD_TARGET_SHOT_SECONDS)));
  return {
    min: Math.max(1, target - 1),
    max: Math.min(ceiling, target + 2),
    target,
    averageSeconds: roundTenths(duration / target),
    ceiling,
  };
}

/** 界面上一句话解释自动镜数，避免用户以为又在套固定模板。 */
export function storyboardShotHint(budget: StoryboardShotBudget, durationSeconds: number): string {
  if (budget.min >= budget.max) return `${durationSeconds} 秒只放得下 ${budget.target} 镜，平均每镜约 ${budget.averageSeconds} 秒。`;
  return `${durationSeconds} 秒通常 ${budget.min}–${budget.max} 镜，平均每镜约 ${budget.averageSeconds} 秒；按动作内容定，不套固定镜数。`;
}
