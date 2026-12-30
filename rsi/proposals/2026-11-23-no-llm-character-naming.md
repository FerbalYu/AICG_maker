---
id: no-llm-character-naming
at: 2026-11-23T08:42:20.771Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "建档（from-image / from-video / analyze-image）不再让模型起名：提示词删掉 name 字段与起名规则，服务端用 randomCharacterName（用户未填 name 时）填充；删除 CHARACTER_NAME_GENERIC 与 CHARACTER_VIDEO_NAME_MISSING 两条报错路径。"
expect: "tests/character-video.integration.test.ts（建档流程）"
direction: "tests/character-video.integration.test.ts 中名字相关断言改为「非重名 + 形态合法」后通过；模型输出里出现性别标签作名字不再导致 502。"
falsify: "若建档仍依赖模型返回 name（如 description 解析失败），说明提示词删字段影响了输出结构，需要调整 JSON schema 兼容。"
---

# 提案 no-llm-character-naming

- 改什么：建档（from-image / from-video / analyze-image）不再让模型起名：提示词删掉 name 字段与起名规则，服务端用 randomCharacterName（用户未填 name 时）填充；删除 CHARACTER_NAME_GENERIC 与 CHARACTER_VIDEO_NAME_MISSING 两条报错路径。
- 预期哪条检查会变化：tests/character-video.integration.test.ts（建档流程）
- 预期变化方向：tests/character-video.integration.test.ts 中名字相关断言改为「非重名 + 形态合法」后通过；模型输出里出现性别标签作名字不再导致 502。
- 若预测落空说明什么：若建档仍依赖模型返回 name（如 description 解析失败），说明提示词删字段影响了输出结构，需要调整 JSON schema 兼容。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
