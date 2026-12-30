---
id: rename-numbered-character-names
at: 2026-11-23T09:08:00.799Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "库内 123 个带编号人物名（Sena 2…18、Vera 2…16、Sable 2…15 等）和 2 个精确重名（岚、艾拉）改为本地姓名库随机名，通过正式 PATCH 接口逐个改名，改名前备份 generations.db。"
expect: "generations.db character_profiles 表（数据改动，不改代码）"
direction: "改名后库内不再有「名字 N」形式的人名、无精确重名；人物 id、描述、图片、声音、创建时间不变。"
falsify: "若改名后某人物的 id/描述/图片被改动或出现重名，说明改名路径绕过了校验或生成器避开已用名的逻辑失效。"
---

# 提案 rename-numbered-character-names

- 改什么：库内 123 个带编号人物名（Sena 2…18、Vera 2…16、Sable 2…15 等）和 2 个精确重名（岚、艾拉）改为本地姓名库随机名，通过正式 PATCH 接口逐个改名，改名前备份 generations.db。
- 预期哪条检查会变化：generations.db character_profiles 表（数据改动，不改代码）
- 预期变化方向：改名后库内不再有「名字 N」形式的人名、无精确重名；人物 id、描述、图片、声音、创建时间不变。
- 若预测落空说明什么：若改名后某人物的 id/描述/图片被改动或出现重名，说明改名路径绕过了校验或生成器避开已用名的逻辑失效。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
