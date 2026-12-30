---
id: honor-written-cut-times
at: 2026-12-03T11:43:10.651Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "改 server/h3-prompt-validator.ts：① normalizeH3Duration 的下限由 4 秒改为 1 秒（AutoDL 实际允许 1–15 秒，4 秒是 MiniMax 官方口径，被无条件套到所有 H3 请求上，把 2 秒请求当成 4 秒）；② 删掉“单镜 < 0.8 秒就按镜头数均匀重排切点”的两处逻辑（repairH3ShotTimeline 的 cramped 分支、retimeH3CutTimes 的挤片尾告警分支）——已经写进提示词且严格递增、在时长内的切点一律原样保留，镜头过短只由 collectH3ShotDurationWarnings 告警；③ 守卫 assertPromptPreservesShotTimeline 两侧都过同一份规范化后再比对。"
expect: "tests/h3-prompt-validator.test.ts 的 69b（421 尾段斜坡用例）改为断言切点原样保留 + 时长告警；tests/h3-shot-plan.test.ts 的守卫用例改为断言重排不再发生；#1160 真实 prompt 回放通过。"
direction: "FAIL→PASS：#1160（2 秒、四镜 0.5/1.0/1.5 秒，用户自己写的切点）提交稿保留 00:00.500/00:01.000/00:01.500，不再报“改写了时间点”，也不再出现超出 2 秒的 00:03.000 切点。"
falsify: "若落空：回放仍出现“改写时间点”或提交稿切点被改，说明还有第三条路径在动切点（例如 retimeH3CutTimes 的剧本区间分支或某次修复），需要先定位真正改写的那一处；若改成“保留”后 421 那类退化稿直接生成出每镜 0.2 秒的废片而没有任何告警，说明告警没接上，应补告警而不是恢复重排。"
---

# 提案 honor-written-cut-times

- 改什么：改 server/h3-prompt-validator.ts：① normalizeH3Duration 的下限由 4 秒改为 1 秒（AutoDL 实际允许 1–15 秒，4 秒是 MiniMax 官方口径，被无条件套到所有 H3 请求上，把 2 秒请求当成 4 秒）；② 删掉“单镜 < 0.8 秒就按镜头数均匀重排切点”的两处逻辑（repairH3ShotTimeline 的 cramped 分支、retimeH3CutTimes 的挤片尾告警分支）——已经写进提示词且严格递增、在时长内的切点一律原样保留，镜头过短只由 collectH3ShotDurationWarnings 告警；③ 守卫 assertPromptPreservesShotTimeline 两侧都过同一份规范化后再比对。
- 预期哪条检查会变化：tests/h3-prompt-validator.test.ts 的 69b（421 尾段斜坡用例）改为断言切点原样保留 + 时长告警；tests/h3-shot-plan.test.ts 的守卫用例改为断言重排不再发生；#1160 真实 prompt 回放通过。
- 预期变化方向：FAIL→PASS：#1160（2 秒、四镜 0.5/1.0/1.5 秒，用户自己写的切点）提交稿保留 00:00.500/00:01.000/00:01.500，不再报“改写了时间点”，也不再出现超出 2 秒的 00:03.000 切点。
- 若预测落空说明什么：若落空：回放仍出现“改写时间点”或提交稿切点被改，说明还有第三条路径在动切点（例如 retimeH3CutTimes 的剧本区间分支或某次修复），需要先定位真正改写的那一处；若改成“保留”后 421 那类退化稿直接生成出每镜 0.2 秒的废片而没有任何告警，说明告警没接上，应补告警而不是恢复重排。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
