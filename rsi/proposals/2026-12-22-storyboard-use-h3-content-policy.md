---
id: storyboard-use-h3-content-policy
at: 2026-12-21T17:22:40.806Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "图推系统提示整段改用 server/h3-content-policy.ts 的 H3_CONTENT_POLICY：server/storyboard-references.ts 的 STORYBOARD_CONTENT_POLICY 改为再导出该常量；server/index.ts 继续注入同一符号。集成测试断言改为英文边界句（幼女/兽交硬禁、其余含非自愿成人当视频效果、不拒答）。"
expect: "tests/server.integration.test.ts 图推出站 system 含 H3_CONTENT_POLICY 关键句（willing intimacy / Never output a refusal / bestiality），不再依赖旧中文「不满21岁」「非自愿性行为」「校服」断言。"
direction: "该集成子测试由匹配旧中文边界句改为匹配 H3 英文边界句并通过。"
falsify: "若出站 system 仍是旧中文 STORYBOARD_CONTENT_POLICY，说明再导出没接到图推请求；若只换了断言但请求仍含旧句，则替换无效。"
---

# 提案 storyboard-use-h3-content-policy

- 改什么：图推系统提示整段改用 server/h3-content-policy.ts 的 H3_CONTENT_POLICY：server/storyboard-references.ts 的 STORYBOARD_CONTENT_POLICY 改为再导出该常量；server/index.ts 继续注入同一符号。集成测试断言改为英文边界句（幼女/兽交硬禁、其余含非自愿成人当视频效果、不拒答）。
- 预期哪条检查会变化：tests/server.integration.test.ts 图推出站 system 含 H3_CONTENT_POLICY 关键句（willing intimacy / Never output a refusal / bestiality），不再依赖旧中文「不满21岁」「非自愿性行为」「校服」断言。
- 预期变化方向：该集成子测试由匹配旧中文边界句改为匹配 H3 英文边界句并通过。
- 若预测落空说明什么：若出站 system 仍是旧中文 STORYBOARD_CONTENT_POLICY，说明再导出没接到图推请求；若只换了断言但请求仍含旧句，则替换无效。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
