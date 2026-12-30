# 核心词库（Realism Lexicon）

**代码**：`server/realism-lexicon.ts` · **测试**：`tests/realism-lexicon.test.ts`

---

## 1. 它解决什么

一条提示词该注入哪些"真人化 / 专业化"词条，取决于**这张图是什么**和**用户想干什么**。

- 图片判断为**真人**（或提示词写了"真人"）→ 要皮肤纹理、呼吸发丝微动、反 AI 脸。
- 图片**只有**产品（或提示词写了"广告"）→ 要轮廓锐利、反射准确、**运镜稳定**——手持抖动在这里是减分项。

这两套词是互相冲突的。词库把「触发条件 → 词条集合」固化成数据，而不是每次让模型临场发挥。

---

## 2. 触发模型

三种输入信号：

| 信号 | 含义 |
| --- | --- |
| `subjects` | 上游视觉判断的主体类别（`person` / `product` / `animal` / `food` / `scenery` / `vehicle` / `animated_character` / `text_graphic`） |
| `prompt` | 用户正面提示词 |
| `negativePrompt` | 用户已有负面提示词，用于**反向抑制** |

每个词域 = 一个 `when` 条件 + 三个词桶：

| 词桶 | 作用 | 注入位置 |
| --- | --- | --- |
| `positive` | 质感、媒介、主体特征 | `integrated_multimodal_description` 正文 |
| `motion` | 微动、运镜、运动包络 | 同上，专门补强"动作弱" |
| `negative` | 负面提示词 | negative prompt |

命中规则：

- **图片主体条件与提示词关键词是 OR**——图片判断为真人 **或** 提示词有"真人"，都触发真人域。
- 主体条件支持 `anySubject` / `allSubjects` / `noneSubject`，可表达"**只有**产品"：`any: [product]` + `none: [person]`。
- 关键词是中英混排的子串匹配。

---

## 3. 词域表

| 域 | 图片主体触发 | 关键词触发（节选） | 运动取向 |
| --- | --- | --- | --- |
| `live_action_base` 真人化底座 | —（**恒真**） | — | 手持呼吸式微动 + 运动包络收束 |
| `realistic_person` 真人人物 | `person` | 真人 / 写真 / 肖像 / 自拍 / real person / portrait / selfie | 不自主动作优先 + **静止约束** |
| `product_ad` 产品广告 | `product` 且**无** `person` | 广告 / 产品 / 电商 / 主图 / 棚拍 / commercial / packshot | **稳定为主，不做手持抖动** |
| `food` 美食 | `food` | 美食 / 菜品 / 饮品 / culinary | 蒸汽气泡的持续细微变化 |
| `animal` 动物 | `animal` | 宠物 / 猫 / 狗 / pet | 耳尾呼吸的被动微动，避免拟人化 |
| `scenery` 风景空间 | `scenery` / `vehicle` | 风景 / 建筑 / 室内 / landscape / interior | 视差体现景深 |
| `fashion` 时尚服装 | —（仅关键词） | 服装 / 穿搭 / 面料 / 走秀 / fashion / outfit | 衣摆随惯性滞后摆动 |
| `anime_cg` 动漫 / 二次元 / CG | `animated_character` / `text_graphic` | 动漫 / 二次元 / 插画 / 3d渲染 / anime / cel-shaded | 关键姿势驱动，不做无意义晃动 |

> `fashion` 刻意不设主体触发：**图片里有人不等于服装片**。它只由关键词触发。

---

## 4. 冲突与抑制

**冲突（互斥域）**：`anime_cg` 与 `live_action_base` 互斥，优先级高者保留，被挤掉者进 `suppressed[reason='conflict']`。

效果：二次元片不会混进"实拍、手持抖动"；反过来，真人片也不会混进"赛璐璐"。

**抑制（负面提示词）**：词域关键词若命中用户的**负面**提示词，该域整体禁用，进 `suppressed[reason='negative_prompt']`。

例：用户负面写了"不要真人、不要实拍感" → 真人域与底座域都不注入，不会把用户明确不要的东西加回来。

**用户负面词优先**：用户已有的负面词条永远排在最前，且不因去重被丢弃。

---

## 5. 编译

```ts
compileLexicon(signal, { density, language }) → {
  domains, suppressed,
  positive, motion, negative,
  promptFragment, motionFragment, negativeFragment, fragment
}
```

密度上限（**按域取上限，不是按总量**）：

| density | 每域 positive | motion | negative |
| --- | --- | --- | --- |
| `compact` | 2 | 1 | 2 |
| `standard` | 3 | 2 | 3 |
| `full` | 全部 | 全部 | 全部 |

> 为什么按域：`live_action_base` 是恒真域，若按总量截断，它会把后面具体词域的运动规则全挤掉——而运动规则正是要补强的部分。实现时踩过这个坑，已由测试锁住。

其他保证：域按 `priority` 固定顺序、词条去重（大小写不敏感）、`language: 'zh' | 'en'` 双语文案。**同输入必同输出**（有测试）。

---

## 6. 示例

**输入** `{ subjects: ['person'], prompt: '她转过身' }` → 命中 `live_action_base`(always) + `realistic_person`(subject)

```text
质感与媒介：实拍质感，电影感、自然光与真实材质纹理、高清晰度但保留自然瑕疵；
真实自然的皮肤纹理，可见毛孔与细微起伏、发丝自然垂落并有轻微飘动、呼吸起伏与眨眼自然，眼神光真实。
运动：从起始即有轻微动态，缓慢而均匀推进，并逐渐收束定格、手持呼吸式微动：不规则轻微晃动，幅度克制；
不自主动作优先：呼吸、眨眼、发丝与衣摆微动、重心微移、明确写出静止约束，例如头并未转回、双手保持不动。
避免：塑料感与蜡像感、过度磨皮与美颜滤镜、CG 渲染感与过度平滑、机械的、周期性的匀速运镜；
AI 脸与五官过度对称、僵硬的刚体化身体、假发感与块状头发、手指数量或结构错误。
```

**输入** `{ subjects: ['product'] }` → `product_ad`，运动桶变成"镜头稳定为主：缓慢均匀的推进或环绕，**不做手持抖动**"——与真人域相反，这就是分域的价值。

**输入** `{ prompt: '一段二次元动漫风格的短片' }` → 只有 `anime_cg`，`live_action_base` 被挤掉；且负面桶出现"写实照片质感、真实皮肤毛孔、实拍噪点与手持抖动"——**负面方向随域翻转**。

---

## 7. 当前状态

- 已实现，14 项单测通过，全量 `npm test` 114/114 通过，类型检查与 lint 干净（lint 仅有既有的 `.tmp/chattest.mjs` 未使用 `fs` warning）。
- **尚未接入 H3 提示词生成**（未改 `server/h3-style-prompt.ts`）。这是有意保留的：接线会改变现有 H3 输出指纹，需要连测试一起改，并先做盲测确认收益。

---

## 8. 扩展方式

1. 在 `DOMAINS` 里加一项：`id` / `label` / `priority` / `when` / 三桶（`zh` + `en`）。
2. 无主体条件且无关键词的域不会触发；需要恒真就加 `always: true`。
3. 与其他域互斥就写 `conflicts`。
4. 跑 `npx tsx --test tests/realism-lexicon.test.ts`，并按需补断言。
5. 新增测试文件记得加进 `package.json` 的 `test` 脚本（该脚本是显式文件列表）。

**坑**：关键词是子串匹配，不要写太短的英文词——`ad` 会命中 `add`、`advance`。现有词条用 `commercial` / `advertising` / `packshot` 等完整词。

---

## 9. 相关

- 真人化机制拆解与 H3 补强建议：`docs/h3-realism-micro-motion-report.md`
- 风格图 / Style IR：`docs/style-reference-h3-context-ir-report.md`
- 导演方法 IR（同构的 catalog + 编译模式）：`server/directing-method.ts`
