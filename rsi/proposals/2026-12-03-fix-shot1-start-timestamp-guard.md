---
id: fix-shot1-start-timestamp-guard
at: 2026-12-03T11:32:44.477Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "改 server/h3-shot-timeline.ts 的 assertPromptPreservesShotTimeline：把 [Shot 1] 的起点按 00:00.000 处理（写 At 00:00.000 与不写等价），不再因为校验器按 H3 格式剥掉 [Shot 1] 的起始时间戳就判定“优化结果改写时间点”。其它镜头的 cut time 比对不变，[Shot 1] 写成非 0 时间仍报错。"
expect: "tests/h3-shot-plan.test.ts 新增回归：源稿含 [Shot 1] At 00:00.000、优化稿经 normalizeH3ShotTimestamps 剥掉后必须通过 assertPromptPreservesShotTimeline（现状抛 H3_PROMPT_SHOT_TIMELINE_CHANGED \"实际 缺失\"）；同时该文件既有 4 项时间线用例继续全绿。"
direction: "FAIL→PASS：失败的是生成 #1160 这条真实任务（content_prompt 里写着 [Shot 1] At 00:00.000），修复后同形态输入不再在提交视频前整单失败。"
falsify: "若该用例仍失败或 #1160 形态的输入仍报同一错误，说明失败点不在守卫本身（例如失败发生在归一化之前的另一处比对，或源稿的镜头 1 时间被别的路径改写），那这条改动就是打在错的地方，需要先定位真正抛错的调用点再改。"
---

# 提案 fix-shot1-start-timestamp-guard

- 改什么：改 server/h3-shot-timeline.ts 的 assertPromptPreservesShotTimeline：把 [Shot 1] 的起点按 00:00.000 处理（写 At 00:00.000 与不写等价），不再因为校验器按 H3 格式剥掉 [Shot 1] 的起始时间戳就判定“优化结果改写时间点”。其它镜头的 cut time 比对不变，[Shot 1] 写成非 0 时间仍报错。
- 预期哪条检查会变化：tests/h3-shot-plan.test.ts 新增回归：源稿含 [Shot 1] At 00:00.000、优化稿经 normalizeH3ShotTimestamps 剥掉后必须通过 assertPromptPreservesShotTimeline（现状抛 H3_PROMPT_SHOT_TIMELINE_CHANGED "实际 缺失"）；同时该文件既有 4 项时间线用例继续全绿。
- 预期变化方向：FAIL→PASS：失败的是生成 #1160 这条真实任务（content_prompt 里写着 [Shot 1] At 00:00.000），修复后同形态输入不再在提交视频前整单失败。
- 若预测落空说明什么：若该用例仍失败或 #1160 形态的输入仍报同一错误，说明失败点不在守卫本身（例如失败发生在归一化之前的另一处比对，或源稿的镜头 1 时间被别的路径改写），那这条改动就是打在错的地方，需要先定位真正抛错的调用点再改。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
