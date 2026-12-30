---
id: random-character-name-pool
at: 2026-11-23T08:17:16.721Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "在 shared/character-profiles.ts 增加随机姓名池 randomCharacterName(existingNames)，在人物库编辑器名称旁加「随机姓名」按钮（前端调用、避开已用名）；同时把 uniqueCharacterName 的重名后缀改为从池中挑未用名（不再产生「Sena 16」式后缀），并把 characterNameExclusionRule 的 40 个截断改为不再截断、改为把「库里已多次出现的名字」单独点名。"
expect: "tests/character-profiles.test.ts（自动起名查重用例）"
direction: "tests/character-profiles.test.ts 新增/修改断言通过；不再出现新的数字后缀名。"
falsify: "若池中候选不足或仍产生重复，说明姓名池设计有缺陷，需要扩大池或改去重策略。"
---

# 提案 random-character-name-pool

- 改什么：在 shared/character-profiles.ts 增加随机姓名池 randomCharacterName(existingNames)，在人物库编辑器名称旁加「随机姓名」按钮（前端调用、避开已用名）；同时把 uniqueCharacterName 的重名后缀改为从池中挑未用名（不再产生「Sena 16」式后缀），并把 characterNameExclusionRule 的 40 个截断改为不再截断、改为把「库里已多次出现的名字」单独点名。
- 预期哪条检查会变化：tests/character-profiles.test.ts（自动起名查重用例）
- 预期变化方向：tests/character-profiles.test.ts 新增/修改断言通过；不再出现新的数字后缀名。
- 若预测落空说明什么：若池中候选不足或仍产生重复，说明姓名池设计有缺陷，需要扩大池或改去重策略。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
