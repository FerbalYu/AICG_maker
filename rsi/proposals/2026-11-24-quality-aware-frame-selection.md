---
id: quality-aware-frame-selection
at: 2026-11-24T15:01:42.943Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "让「选帧」这一步除逐帧视角标签(labels)外，再由模型逐帧给出可用性(quality: best/good/bad)；服务端在同一视角的连续候选里按 quality 取最优帧（同一档位仍取中间），没有 quality 或数量对不上时保持现有「取段内中间帧」。改动文件：server/character-video-turnaround.ts（selectionSystem、user 提示、parseViewFrameLabels）、tests/character-video.integration.test.ts、docs/character-profiles.md、docs/api.md。动机：#1125 的选帧结果是候选 2/5/8/11，因为代码固定取每段位置居中的帧，模型从未被要求判断哪一帧更好；候选 1（0.75s，闭嘴、睁眼、锐利）比被选中的候选 2（1.0s，正在说话）更适合作身份参考。"
expect: "tests/character-video.integration.test.ts 中 parseViewFrameLabels 单元用例与四镜端到端用例：带 quality 时选帧索引改为该视角质量最优帧；不带 quality 或数量不符时索引仍为 [2,5,8,11]。"
direction: "新断言在改动前 FAIL（当前只取段内中间帧，永远选不到候选 1），改动后 PASS；既有无 quality 的选帧用例保持 PASS。"
falsify: "若改动后仍取中间帧、或无 quality 的旧用例也变了帧，说明 quality 没接进选帧路径或回退逻辑写错，这条改动无效；若只是真实模型不按契约返回 quality，则要改契约（而不是回退到中间帧），并说明模型侧不稳定这一残余风险。"
---

# 提案 quality-aware-frame-selection

- 改什么：让「选帧」这一步除逐帧视角标签(labels)外，再由模型逐帧给出可用性(quality: best/good/bad)；服务端在同一视角的连续候选里按 quality 取最优帧（同一档位仍取中间），没有 quality 或数量对不上时保持现有「取段内中间帧」。改动文件：server/character-video-turnaround.ts（selectionSystem、user 提示、parseViewFrameLabels）、tests/character-video.integration.test.ts、docs/character-profiles.md、docs/api.md。动机：#1125 的选帧结果是候选 2/5/8/11，因为代码固定取每段位置居中的帧，模型从未被要求判断哪一帧更好；候选 1（0.75s，闭嘴、睁眼、锐利）比被选中的候选 2（1.0s，正在说话）更适合作身份参考。
- 预期哪条检查会变化：tests/character-video.integration.test.ts 中 parseViewFrameLabels 单元用例与四镜端到端用例：带 quality 时选帧索引改为该视角质量最优帧；不带 quality 或数量不符时索引仍为 [2,5,8,11]。
- 预期变化方向：新断言在改动前 FAIL（当前只取段内中间帧，永远选不到候选 1），改动后 PASS；既有无 quality 的选帧用例保持 PASS。
- 若预测落空说明什么：若改动后仍取中间帧、或无 quality 的旧用例也变了帧，说明 quality 没接进选帧路径或回退逻辑写错，这条改动无效；若只是真实模型不按契约返回 quality，则要改契约（而不是回退到中间帧），并说明模型侧不稳定这一残余风险。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
