/**
 * 参考素材标签的补写与兜底。
 *
 * `<Picture N>` / `<Audio N>` / `<Video N>` 决定上游到底用不用那张图、那条声音，所以改写
 * 漏掉它们不能静默放行；但一次漏标签也不该废掉整条已经通过其它校验的提示词——写手漏掉
 * 一个只出现一次的 `<Audio 1>`，代价不该是整次付费生成失败。
 *
 * 这里的策略是：先由调用方定向补写一次；补不回来就退回原稿提交（原稿一定带着这些标签），
 * 并把原因写进告警，让任务继续跑下去。
 */

/** 原稿里出现、且由真实素材支撑的参考标签；`<Subject N>` 由写手自己重排，不在此列。 */
export function referenceMediaLabels(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(/<(Picture|Video|Audio)\s+\d+>/g)].map((match) => match[0]))];
}

/** 改写结果里丢掉的媒体标签，按原稿出现顺序。 */
export function lostReferenceLabels(original: string, candidate: string): string[] {
  return referenceMediaLabels(original).filter((label) => !candidate.includes(label));
}

export interface ReferenceLabelRecoveryInput {
  original: string;
  missing: string[];
  /** 定向补写一次；补不出来或调用失败时返回 null，不要抛错。 */
  repair(missing: string[]): Promise<string | null>;
  /** 结构与标签校验；不合格时抛错。原稿与补写稿都要过这一关。 */
  validate(prompt: string): string;
}

/**
 * 补写一次 → 校验 → 仍不合格就退回原稿。返回的 `reverted` 表示这次提交用的是原稿
 * （调用方据此把 `optimize_mode` 记成未优化，别把原稿冒充成改写结果）。
 */
export async function recoverLostReferenceLabels(
  input: ReferenceLabelRecoveryInput,
): Promise<{ prompt: string; warning: string | null; reverted: boolean }> {
  const reason = `改写漏掉了 ${input.missing.join('、') || '参考标签'}，参考素材绑定会失效`;
  const repaired = await input.repair(input.missing).catch(() => null);
  if (repaired) {
    try {
      return { prompt: input.validate(repaired), warning: `${reason}，已定向补回`, reverted: false };
    } catch {
      // 补写稿没过校验：继续走原稿兜底，别把半成品交出去。
    }
  }
  return {
    prompt: input.validate(input.original),
    warning: `${reason}，已退回原稿提交`,
    reverted: true,
  };
}
