---
id: character-multi-image-reference
at: 2026-12-01T03:52:37.759Z
checks: ["eval/run.mjs","eval/baseline.json"]
verdict: pending
change: "人物原型不再把多张参考图拼成一张网格：图片建档时最多 6 张各自原图分别入库（CharacterProfile 增加 imageUrls，imageUrl 仍是第 1 张主视角），删掉 composeCharacterImageSheet 的拼图产物；下游 compileCharacterReferences 把一个人物的多张图各自编成一个 <Picture N>，H3 人物绑定增加 imageNumbers（主视角仍是 imageNumber），subject manifest 的 pictures 带上全部图片。"
expect: "rsi/eval 目录当前缺失（evalHash=missing，无历史行），巡检无法给出基线；本条以 npm test / tsc / 真实浏览器路径为准：tests/character-profiles.test.ts 的 compileCharacterReferences 断言需从「每人物 1 图」改为「每人物 N 图」，tests/h3-character-contract.test.ts 与 tests/long-video-cast-scenes.test.ts 的 imageNumber 断言需相应扩展。"
direction: "行为变化：多图人物的参考图从 1 张网格变为 N 张独立图片；PASS→PASS（既有断言按新契约调整），新增回归覆盖「N 张图各自一个 Picture 编号」与「图片位预算按实际张数计」。"
falsify: "若多图人物在 H3 路径因新增 <Picture N> 校验导致写手频繁判不合格、退回确定性剧本，则说明「一个 Subject 引用多张图」的契约不成立，应改为只把第 1 张交给写手、其余图片仅作为参考图附在提交里，或退回合并网格但提高网格分辨率。"
---

# 提案 character-multi-image-reference

- 改什么：人物原型不再把多张参考图拼成一张网格：图片建档时最多 6 张各自原图分别入库（CharacterProfile 增加 imageUrls，imageUrl 仍是第 1 张主视角），删掉 composeCharacterImageSheet 的拼图产物；下游 compileCharacterReferences 把一个人物的多张图各自编成一个 <Picture N>，H3 人物绑定增加 imageNumbers（主视角仍是 imageNumber），subject manifest 的 pictures 带上全部图片。
- 预期哪条检查会变化：rsi/eval 目录当前缺失（evalHash=missing，无历史行），巡检无法给出基线；本条以 npm test / tsc / 真实浏览器路径为准：tests/character-profiles.test.ts 的 compileCharacterReferences 断言需从「每人物 1 图」改为「每人物 N 图」，tests/h3-character-contract.test.ts 与 tests/long-video-cast-scenes.test.ts 的 imageNumber 断言需相应扩展。
- 预期变化方向：行为变化：多图人物的参考图从 1 张网格变为 N 张独立图片；PASS→PASS（既有断言按新契约调整），新增回归覆盖「N 张图各自一个 Picture 编号」与「图片位预算按实际张数计」。
- 若预测落空说明什么：若多图人物在 H3 路径因新增 <Picture N> 校验导致写手频繁判不合格、退回确定性剧本，则说明「一个 Subject 引用多张图」的契约不成立，应改为只把第 1 张交给写手、其余图片仅作为参考图附在提交里，或退回合并网格但提高网格分辨率。

## 判定

（未判定。先运行 rsi_eval_run，再用 rsi_status 查看，判定由 judge 记录。）
