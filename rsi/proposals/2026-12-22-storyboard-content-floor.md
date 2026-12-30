---
id: storyboard-content-floor
at: 2026-12-21T17:06:50.472Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "在图推系统提示里加入与人物生成对齐的内容边界：只拒绝不满21岁的性内容，以及非自愿性行为（含用可识别真人照片编造其未同意的露骨性行为）。恐怖、血腥等电影题材必须按要求写完，不得拒答或改写成安全画面。改动 server/storyboard-references.ts 的新常量，并注入 server/index.ts 的图推 system。"
expect: "tests/server.integration.test.ts 的图推出站断言：system 含不满21岁、非自愿性行为、恐怖血腥、不得拒答。"
direction: "该集成子测试由缺这些句子变为断言通过。"
falsify: "若出站 system 仍不含这些句子，说明常量没进图推请求，这条提示词改动无效；若断言通过但真实 Chat 仍拒答，则是上游模型没遵守提示，不是这条文案没发出。"
---

# 提案 storyboard-content-floor

- 改什么：在图推系统提示里加入与人物生成对齐的内容边界：只拒绝不满21岁的性内容，以及非自愿性行为（含用可识别真人照片编造其未同意的露骨性行为）。恐怖、血腥等电影题材必须按要求写完，不得拒答或改写成安全画面。改动 server/storyboard-references.ts 的新常量，并注入 server/index.ts 的图推 system。
- 预期哪条检查会变化：tests/server.integration.test.ts 的图推出站断言：system 含不满21岁、非自愿性行为、恐怖血腥、不得拒答。
- 预期变化方向：该集成子测试由缺这些句子变为断言通过。
- 若预测落空说明什么：若出站 system 仍不含这些句子，说明常量没进图推请求，这条提示词改动无效；若断言通过但真实 Chat 仍拒答，则是上游模型没遵守提示，不是这条文案没发出。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
