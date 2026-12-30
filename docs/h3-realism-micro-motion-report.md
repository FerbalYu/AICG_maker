# H3 Context-IR：真人化提示词拆解与"动作弱"补强设计

**样本来源**：一次 H3 Context-IR 改写输出（`integrated_multimodal_description` + `overall_soundscape` + `non_diegetic_music`，竖屏 9:16 自拍视角、单镜头 5 秒、年轻女性）。样本中部分字符为识别噪声，本文只引用可读片段。

**目的**：回答两个问题。

1. Context-IR 改写是否应改用中文以"省字数"。
2. 该提示词为何能出真人化效果，核心词是什么，其中有哪些可以固化进 H3 Context-IR 合同，特别是补强模型表现动作时的"弱"。

---

## 1. 结论速览

| 问题 | 结论 |
| --- | --- |
| 中文能省字数吗 | 能。同样内容中文约为英文的 **0.27 倍字符数**（实测：镜头段 328 vs 1223 字符）。 |
| 中文能省 token 吗 | **不能，反而更贵**。GPT 系分词下中文是英文的 **1.28–1.9 倍 token**（实测见 2.2）。 |
| 所以该不该改中文 | 该改，但**理由不是省 token**。正当理由是：避免中译英的语义漂移，以及绕过官方 H3 的 7000 字符上限。 |
| 真人化的核心机制 | 不是某一个词，而是 8 层结构；其中**最高杠杆是"媒介声明 + 否定式反 AI 约束 + 微观不自主动作"三层**。 |
| H3 该学什么 | 6 条，其中 4 条直接针对"动作弱"：微观真实层、运镜三元组必填、运动包络、反向动作约束。 |
| 核心词怎么组织 | 做成带触发条件的**词库**：图片主体 / 提示词关键词（含负面抑制）→ 词域 → 正面 / 运动 / 负面三桶。已实现，见 `docs/realism-lexicon.md`。 |

---

## 2. 中文 vs 英文：省的是字数，不是 token

### 2.1 字符数：中文压倒性优势

对同一段内容做忠实互译后比较：

| 段落 | 中文字符 | 英文字符 | 中文/英文 |
| --- | --- | --- | --- |
| 镜头描述 | 328 | 1223 | 0.27 |
| 声音景观 | 189 | 736 | 0.26 |

### 2.2 token 数：中文反而更贵

用 `tiktoken` 实测（`.tmp/tok_bench.py`）：

| 分词器 | 镜头段 中/英 | 声音段 中/英 |
| --- | --- | --- |
| `cl100k_base` | 432 / 234 = **1.85x** | 275 / 145 = **1.90x** |
| `o200k_base` | 296 / 231 = **1.28x** | 178 / 141 = **1.26x** |

中文字符紧凑（0.27x），但每个字要 1–2 个 token，而英文一个词平均 1.3 个 token 却承载更多语义。净结果是中文更贵。

### 2.3 因此要看"卡的是哪种额度"

本项目里有**两个不同的额度**，方向相反：

| 位置 | 额度类型 | 中文的影响 |
| --- | --- | --- |
| `server/minimax-h3-context.ts:97` 官方 H3 `prompt.length > 7000` | **字符数** | 中文能塞进约 3.7 倍信息，是实打实的收益 |
| `server/index.ts:1161` Chat fallback `maxTokens: 1800` | **token** | 中文更容易被截断，是净损失 |

所以"改用中文省字数"这个直觉，只在官方 H3 的字符上限这一侧成立；在 Chat fallback 的 token 上限这一侧是反向的。

### 2.4 修正后的建议

1. **保留中文散文**，但理由改为"避免中译英漂移"——原提示是中文时，`淡妆白皙肌肤`、`通透`、`电影质感` 这类质感词译成英文必然丢棱角，且模型会顺手替你把语义"补全"成它更熟悉的英文套话。
2. **如果改中文，必须同步抬高 `maxTokens`**。1800 token 在 `cl100k` 系分词下约等于 1400 个汉字，扣掉结构标记后余量很紧。建议提到 3000+，或按场景区分。
3. **机器可读标记继续用英文**：`[Shot N] At MM:SS.mmm`、`<Picture N>`、`<Subject N>`、`N/A`、`<d>`、`<scenetrans>`、`fully_preserved` 等一律不动。这部分的 token 开销占比极小，不值得为了省而破坏上游解析。
4. **注意分词器依赖**：以上实测基于 GPT 系分词器。Chat fallback 实际用的是 `hy4-preview`，其分词器未测量；若它是中文友好的分词器，中文 token 成本可能反转为更省。**这一点应实测后再定，不要照搬本文数字。**

---

## 3. 真人化效果的 8 层拆解

样本提示词（去噪后）大致包含以下 8 层。按对"像真人"的贡献排序。

### L1 媒介/域声明 —— 全局先验开关（最高杠杆）

> 实拍、电影感 / 高清晰度 / 营造出非AI风格的高清晰度真实感

作用：把采样从"CGI 渲染 / AIGC 精致感"分布拉到"手机实拍 / 摄影"分布。这是唯一一条能一次性改变整帧统计特性的指令。**单独的 `photorealistic` 远不如 `实拍` + 画幅 + 视角的组合**，因为后者同时约束了镜头、噪点、景深和构图习惯。

### L2 否定式反 AI 约束 —— 直接压模型默认失败模式

> 不粗糙、不过于光滑、**没有塑料感**、**没有过度美颜的痕迹**、一切显得真实而不刻意、保留自然的瑕疵

关键点：否定的是**渲染属性词**，不是内容词。AI 人脸的默认失败模式就是过度平滑 + 美颜滤镜，用否定句正面压它，比堆 `realistic skin` 有效得多。

### L3 微观不自主动作 —— "活"的信号（第二高杠杆）

> 她的呼吸保持自然 / 发丝轻轻飘动 / 呼吸式微动

真人的"活"来自**不受控的被动运动**。生成视频最常见的破绽是：主体刚体化，只有主动动作，被动部件（头发、衣摆、呼吸起伏）不动。这一层是 H3 目前最缺的。

### L4 运镜三轴分解 + 幅度/速率/规则性

> 缓慢而均匀地**向前推进**（Z）+ 不规则的**轻微横向漂移**（X）+ **极小的高度起伏**（Y）+ 微妙的晃动幅度**克制**

真实手持不是单轴匀速，而是"主轴规则 + 扰动不规则"的三轴叠加。其中 **`不规则` 三个字是反 AI 的关键**——模型默认生成的运镜过于平滑、过于周期性。

### L5 有动机的微事件 + 反向动作约束

> 确认无事后，她**轻轻松了口气**，**但头并未转回**，侧脸定格于此

给了动作的"因"（确认无事）和"界"（头没转回）。生成模型表现动作时的"弱"，一大表现就是要么动作无因、要么动作过量。**反向动作约束是一句极廉价的刹车**，比反复强调"subtle"有用。

### L6 运动包络 —— 起始、持续、收束

> 从**起始**即有轻微动态 → 缓慢推进 → **定格于此**

给了时间轴上的形状，而不是"一直在动"。没有包络的运动会被模型摊平成恒定强度。

### L7 材质与光的物理描述

> 皮肤呈现真实、自然、高清的**纹理** / 画面**明亮通透**、温暖、富有电影质感

### L8 声音与运动包络同步（含收束）

> 动作音**随镜头与人物行为同步**出现——镜头推进时伴有…摩擦声；人物伸手拨动头发时…发丝摩擦；呼吸声在镜头贴近面部时**略微增强**。风渐平息时，树叶沙沙声随之减弱，鸟鸣渐远，环境音**缓缓归于宁静**。

声音不是背景墙纸，而是运动的**镜像**与**收束信号**。这一条目前 H3 合同完全没写，是纯增量。

---

## 4. 核心词表

> **已落地为核心词库**：`server/realism-lexicon.ts`。它把「触发条件 → 词条集合」固化成数据：图片主体判断 / 提示词关键词（含**负面提示词抑制**）/ 互斥域冲突消解 / 中英双语 / 确定性编译。设计与扩展方式见 `docs/realism-lexicon.md`。
> 下面 4.1 / 4.2 保留为**人工速查**，不再是代码来源。

### 4.1 真人化核心词（中文 / 英文）

| 层级 | 核心词 |
| --- | --- |
| 媒介 | 实拍 / 电影感 / 高清晰度 / 非AI风格 · live-action footage, cinematic, non-AI look |
| 反 AI 否定 | 没有塑料感 / 无过度美颜 / 不过于光滑 / 不粗糙 / 不刻意 / 保留自然瑕疵 · no plastic skin, no beauty-filter look, not over-smoothed, not over-polished |
| 皮肤材质 | 真实自然的皮肤纹理 / 毛孔与细微起伏 · natural skin texture, visible pores |
| 微动 | 呼吸自然 / 发丝轻拂 / 衣摆微动 / 眨眼 / 重心微移 · natural breathing, hair sway, fabric micro-motion |
| 手持 | 呼吸式微动 / 轻微晃动 / 不规则漂移 / 幅度克制 · breathing-like micro-shake, irregular drift, restrained amplitude |
| 幅度速率限定 | 轻微 / 极小 / 缓慢 / 均匀 / 不规则 / 克制 · slight, minimal, slow, even, irregular, restrained |
| 运动包络 | 从起始即有 / 逐渐 / 定格 / 归于平静 · from the very start, gradually, settles, comes to rest |
| 反向约束 | 但并未 / 保持不动 / 没有转头 / 双手未抬起 · but does not, remains still, without turning |
| 光色 | 明亮通透 / 温暖 / 电影质感 · bright and airy, warm, cinematic |

### 4.2 复制即用的中文模板

```text
[镜头1] 实拍、电影感，<画幅与视角>构图。镜头从起始即有轻微动态，<主轴运动，缓慢而均匀>，
同时伴有不规则的<横向/纵向>漂移和极小的高度起伏，幅度克制以保持真实的手持质感，
保留自然的瑕疵，一切显得真实而不刻意。<主体>的呼吸保持自然，<发丝/衣摆>轻轻微动。
<有动机的微事件>，但<反向动作约束>，<部位>定格于此。画面明亮通透、温暖，
皮肤呈现真实自然的高清纹理——不粗糙、不过于光滑，没有塑料感或过度美颜的痕迹。
```

**核心词提取（最小集，约 40 字）**：

```text
实拍、电影感；呼吸自然、发丝微动；手持不规则轻微晃动、幅度克制；
不塑料、不过度美颜、保留瑕疵；从起始即有、定格收束。
```

---

## 5. H3 Context-IR 该学的 6 条（含"动作弱"补强）

现状：`server/h3-style-prompt.ts` 的 Shared timeline rules 第 2 条只写了

> "Prefer meaningful camera motion written as natural action. State motion type plus amplitude and speed **only when useful**."

"only when useful" 在实践中等于"默认不写"——这正是动作描写弱的直接来源之一。以下 6 条建议替换/新增。

> **状态：已实施（2026-09-07）**。落地在 `server/h3-style-prompt.ts`：共享规则第 2 条（运镜三元组）、第 5 条（声音—运动同步 + 跟随源语言）、新增第 8–11 条（微观真实层、运动包络、动作动机与反向约束、反 AI 质感守卫）。覆盖测试见 `tests/h3-style-prompt.test.ts`。**尚未做真实模型盲测**，不应据测试通过宣称成片质量提升。

### 5.1 微观真实层（新增，针对"动作弱"，最高优先）

```text
Micro-realism layer: for any shot containing a person or animal, always write all three of:
(a) involuntary micro-motion (breathing, blink, hair or fabric sway, weight shift);
(b) handheld instability of the camera;
(c) an explicit stillness constraint naming at least one thing that does NOT move.
Never leave a living subject rigid or a camera perfectly smooth.
```

### 5.2 运镜三元组必填（替换现有第 2 条）

```text
Camera motion contract: every camera move must state direction/axis, amplitude, rate,
and regularity (e.g. slow even forward push, with irregular slight lateral drift and
minimal vertical rise). Never write a camera move as a bare verb. Prefer compound motion
over a single clean axis, and mark the perturbation as irregular rather than periodic.
```

### 5.3 运动包络（新增）

```text
Motion envelope: give each shot a start state, a mid development, and a resolution
(settles, holds, slows to still, comes to rest). Do not leave motion running at
constant intensity until the end of the shot.
```

### 5.4 动作动机 + 反向动作约束（新增，针对"动作过量"）

```text
Action motivation and negative action: give every deliberate action a cause, and add at
least one negative constraint on the subject (does not turn, does not speak, hands stay
still) to prevent over-acting.
```

### 5.5 声音—运动同步（替换/补充现有第 5 条）

```text
Sound-motion sync: bind each action sound to a specific visible action and moment, and
make the ambience follow the motion envelope, fading or resolving as the motion settles.
```

### 5.6 反 AI 质感守卫（新增）

```text
Anti-AI texture guard: when the target is photographic realism, state the medium
(live action) and deny the artifacts explicitly (no plastic skin, no over-smoothing,
no beauty-filter look, no over-polished render).
```

---

## 6. 代码侧问题（均已修复，保留原文以追溯原因）

### 6.1 语言规则自相矛盾（已修：统一为跟随源语言）

`server/h3-style-prompt.ts` 内部有两条冲突规则：

- `:108`（system 总则）：「Use the original prompt language for descriptive prose; when the source prompt is Chinese, write the visual, action, camera, lighting, **and sound** descriptions in concise Chinese.」
- `:116`（Shared rule 5）：「overall_soundscape contains ambience … in 1–4 **English** sentences」

样本输出是中文声音景观，说明模型按 `:108` 走了，`:116` 实际未生效。应统一为「跟随源语言」。

### 6.2 中文句读导致声音段句数限制失效（已修：句读识别支持 `。！？`）

`server/h3-prompt-validator.ts:233` 的 `sentenceCount`：

```ts
const terminals = text.match(/[.!?](?=\s|$)/g)?.length || 0;
return Math.max(1, terminals);
```

只数 ASCII 句末标点。中文用 `。！？` 时，`terminals` 恒为 0，函数恒返回 1，于是 `validateSoundSection` 的 1–4 句上限**对中文完全失效**。需把 `。！？；` 纳入，或改用行数/字符数上限。

### 6.3 `maxTokens` 与中文不匹配（历史结论：按源提示语言取 1800 / 3200；现已统一 65535）

> 2026-10-17 更新：推理模型（deepseek-v4* 等）的思考与正文共用一份 `max_tokens`，
> 按语言标定 1800 / 3200 仍会被思考吃掉（#27「人物原型·视频」4,000 额度里 3,899 花在
> 思考上，正文 165 字就被 `finish_reason=length` 截断）。现在所有 Chat 调用统一取
> `CHAT_MAX_TOKENS`（65535，见 `server/chat-budget.ts`），下面的 1800 只是当时的现状记录。

`server/index.ts:1161` 的 `maxTokens: 1800` 是在「英文输出」假设下调的（注释提到 hy4-preview 上 1800 会截断为空）。若输出改中文，按 2.2 的实测需相应上调，否则会出现"中文写到一半被截断、格式校验失败、再走一遍修复"的连锁。

---

## 7. 验证建议

不要因为规则写进去就宣称有效（参见 [[directing-method-reconstruction-defects]] 的教训）。建议做固定样本盲测：

1. 同一段中文源提示 + 同一张参考图，跑「现合同」与「加 5.1–5.6 后合同」各 N 次。
2. 评价维度：主体是否刚体化、被动部件（发/衣/呼吸）是否动、运镜是否单轴匀速、动作是否过量、收束是否发生、皮肤是否塑料感。
3. 同时记录：官方 H3 的 7000 字符占用、Chat fallback 的实际 token 消耗与截断率。
4. 中文 vs 英文的取舍，用**成片盲评**定，不要用 token 数定。

---

## 8. 相关代码位置

- H3 改写 system/user 构造：`server/h3-style-prompt.ts`
- 格式校验与句数限制：`server/h3-prompt-validator.ts`（`sentenceCount` / `validateSoundSection`）
- 官方 H3 body 与 7000 字符上限：`server/minimax-h3-context.ts`
- Chat fallback 调用与 `maxTokens`：`server/index.ts`（`requestH3StylePrompt`）
- 核心词库：`server/realism-lexicon.ts`、`tests/realism-lexicon.test.ts`、`docs/realism-lexicon.md`
- 风格图 / Style IR 设计：`docs/style-reference-h3-context-ir-report.md`
