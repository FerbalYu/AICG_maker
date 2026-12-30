---
id: turnaround-send-all-and-collapse-refs
at: 2026-12-01T14:59:02.110Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "1) server/index.ts submitCharacterTurnaround：视频三视图提交 AutoDL 时把 characterImageUrls(profile) 全部放进 reference_image_urls（v2 版式例图排在人物参考图之后，对应 <Picture N>），并把全部人物参考图传给服装/台词规划 Chat；v2 提示词（server/character-video-turnaround.ts）按实际参考图张数与版式例图编号动态生成 <Picture 1..N> 与 <Picture layoutIndex>；2) server/character-profiles.ts save()：新增 replaceAllImages?: boolean（或由三视图回填传 imageUrls: [sheet]），三视图回填（server/character-video-turnaround.ts 与 server/index.ts attachImageToCharacterProfile）只保留三视图拼图，把之前的散装参考图收起/替换掉。"
expect: "tests/character-profiles.test.ts 与 tests/character-video.integration.test.ts 新增/更新用例 PASS，真实浏览器详情页验证 PASS"
direction: "视频三视图提交 AutoDL 时发送全部参考图，三视图回填后详情只显示三视图拼图（不再保留其余散装参考图）"
falsify: "若视频三视图仍只发 1 张图或回填后仍显示多张参考图，说明提交或回填路径未覆盖到全部入口"
---

# 提案 turnaround-send-all-and-collapse-refs

- 改什么：1) server/index.ts submitCharacterTurnaround：视频三视图提交 AutoDL 时把 characterImageUrls(profile) 全部放进 reference_image_urls（v2 版式例图排在人物参考图之后，对应 <Picture N>），并把全部人物参考图传给服装/台词规划 Chat；v2 提示词（server/character-video-turnaround.ts）按实际参考图张数与版式例图编号动态生成 <Picture 1..N> 与 <Picture layoutIndex>；2) server/character-profiles.ts save()：新增 replaceAllImages?: boolean（或由三视图回填传 imageUrls: [sheet]），三视图回填（server/character-video-turnaround.ts 与 server/index.ts attachImageToCharacterProfile）只保留三视图拼图，把之前的散装参考图收起/替换掉。
- 预期哪条检查会变化：tests/character-profiles.test.ts 与 tests/character-video.integration.test.ts 新增/更新用例 PASS，真实浏览器详情页验证 PASS
- 预期变化方向：视频三视图提交 AutoDL 时发送全部参考图，三视图回填后详情只显示三视图拼图（不再保留其余散装参考图）
- 若预测落空说明什么：若视频三视图仍只发 1 张图或回填后仍显示多张参考图，说明提交或回填路径未覆盖到全部入口

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
