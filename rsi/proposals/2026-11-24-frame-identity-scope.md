---
id: frame-identity-scope
at: 2026-11-24T15:08:26.289Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "把选帧 Chat 的 identity_consistent 判据写清楚：只比较这批候选帧彼此是不是同一个人、同一套服装，不与文字描述逐条比对。改 server/character-video-turnaround.ts 的两版 selectionSystem 与 user 提示词（不改代码逻辑、不改失败行为）。动机：#1125 用新逻辑重跑时，模型给出的 quality 完全正确（每组第一帧标 best，即候选 1/4/7/10），却因为拿视频里的浅蓝色衬衫去比对描述里的黑色衬衫而判 identity_consistent=false，整条任务失败。progress.md 已写明该判据「只比较候选帧彼此，不与参考图比对」，模型这次偏离了既定口径。"
expect: "真实链路：#1125 用原视频重跑选帧时不再因「描述与视频穿着有出入」被判身份不一致而失败，且选帧结果取 quality=best 的候选 1/4/7/10。回归：tests/character-video.integration.test.ts 全绿（identity_consistent=false 仍然抛 CHARACTER_VIDEO_IDENTITY_MISMATCH）。"
direction: "FAIL→PASS：改动前真实重跑失败（CHARACTER_VIDEO_IDENTITY_MISMATCH），改动后任务完成、选帧取候选 1；单元层 identity_consistent=false 的拒绝行为保持不变。"
falsify: "若落空——若模型仍然把「与描述的服装颜色差异」当成身份不一致（说明提示词口径没写进模型实际读到的位置），说明这条改动无效，需要换成服务端放宽（例如只在帧与帧之间明显换人时才判失败），而不是继续加提示词。"
---

# 提案 frame-identity-scope

- 改什么：把选帧 Chat 的 identity_consistent 判据写清楚：只比较这批候选帧彼此是不是同一个人、同一套服装，不与文字描述逐条比对。改 server/character-video-turnaround.ts 的两版 selectionSystem 与 user 提示词（不改代码逻辑、不改失败行为）。动机：#1125 用新逻辑重跑时，模型给出的 quality 完全正确（每组第一帧标 best，即候选 1/4/7/10），却因为拿视频里的浅蓝色衬衫去比对描述里的黑色衬衫而判 identity_consistent=false，整条任务失败。progress.md 已写明该判据「只比较候选帧彼此，不与参考图比对」，模型这次偏离了既定口径。
- 预期哪条检查会变化：真实链路：#1125 用原视频重跑选帧时不再因「描述与视频穿着有出入」被判身份不一致而失败，且选帧结果取 quality=best 的候选 1/4/7/10。回归：tests/character-video.integration.test.ts 全绿（identity_consistent=false 仍然抛 CHARACTER_VIDEO_IDENTITY_MISMATCH）。
- 预期变化方向：FAIL→PASS：改动前真实重跑失败（CHARACTER_VIDEO_IDENTITY_MISMATCH），改动后任务完成、选帧取候选 1；单元层 identity_consistent=false 的拒绝行为保持不变。
- 若预测落空说明什么：若落空——若模型仍然把「与描述的服装颜色差异」当成身份不一致（说明提示词口径没写进模型实际读到的位置），说明这条改动无效，需要换成服务端放宽（例如只在帧与帧之间明显换人时才判失败），而不是继续加提示词。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
