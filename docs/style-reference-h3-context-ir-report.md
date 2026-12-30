# 风格图接入 MiniMax H3 Context-IR 的设计报告

> **已下线（2026-09-18）**：风格图与 Style IR 抽取链已从产品中移除，改由“镜头质感预设 + 确定性注入”承担（见 `shared/style-presets.ts`、`docs/architecture.md`）。本报告保留为当时的设计论证与失败复盘：全库 257 条视频生成只有 2 条真正用过该链路，抽出来的都是 “contemporary digital cinema / digital-foundational footage” 一类当代数字影像词——抽取器忠实描述“参考图是什么”，而不是“你要生成什么”，目标错位是无法靠改提示词解决的。

**目标**：让用户上传截图作为“风格图”时，系统只迁移其视觉语言（介质、年代、色彩、光线、镜头、纹理、特效、氛围等），而不复制截图中的人物、服装、道具、地点、动作、剧情或构图。

**适用范围**：GrokMaker 的 AutoDL 视频生成、MiniMax 官方 H3 Context-IR 接入，以及当前的 Chat “模仿 H3”提示词优化路径。

---

## 1. 结论

当前项目里的图片输入只有“首帧 / 尾帧 / 参考图”的上游语义，适合主体和场景复现，不适合直接承担纯风格迁移。

要稳定支持风格图，应在 GrokMaker 内部把图片用途拆分为：

1. **内容参考图**：复现人物、服装、物品、场景、构图或主体关系。
2. **风格图**：只抽取视觉风格，绝不复现图内实体和事件。
3. **首帧 / 尾帧**：约束视频的起点、终点和时间连续性。

对于官方 H3，上游仍可兼容地发送 `reference_image`；但应用内部必须将其标记为 `style_reference`，并用明确的文本合同约束模型只做风格迁移。更可靠的产品方案是先从风格图提取结构化 **Style IR**，再将内容提示词和 Style IR 交给 H3，而不要在最终 H3 调用中继续发送会污染内容的风格截图。

---

## 2. 当前实现与问题定位

### 2.1 官方 H3 Context-IR 图片角色

`server/minimax-h3-context.ts` 中的上游类型只允许：

```ts
type H3ContentItem =
  | { type: 'text'; text: string }
  | {
      type: 'image_url';
      image_url: { url: string };
      role: 'first_frame' | 'last_frame' | 'reference_image';
    };
```

上游 API 没有 `style_image` / `style_reference` role，不能伪造不受支持的 role。风格图在传给官方 H3 时只能映射为 `reference_image`，真正的“只传风格、不传内容”语义必须由 GrokMaker 自己记录和提示词合同实现。

### 2.2 当前 Chat “模仿 H3”把所有图片都当内容参考

`server/index.ts` 的 `h3StyleFallbackMessages()` 当前要求模型：

- 对每张图片独立提取人物/主体、脸部、发型、服装、姿势、构图、环境、灯光和视频角色；
- 推断跨图主体是否相同；
- 在 `retention_analysis` 中建立身份保留规则；
- 在 `detailed_description` 中撰写逐镜头动作和时间戳；
- 最后补写环境音与非画内音乐。

这对于内容参考图和首尾帧是合理的，但它会把风格图里的内容泄漏到最终提示词。例如，布袋戏截图被误当内容参考时，模型会把“木偶角色、白发、绿色法术、山石、特定姿势”等带入用户本来无关的场景。

### 2.3 纯风格词同样会被当前 H3 仿写器过度扩写

当前 H3 仿写器已改为按输入场景路由官方结构，但它仍会把普通内容提示词扩写成逐镜头动作、音效和音乐。若输入只有“80 年代欧美恐怖片”一类风格词，模型仍可能补出人物、场景和叙事；因此纯风格抽取必须继续走独立 Style IR，而不能复用内容型 H3 仿写器。

---

## 3. 产品语义与用户界面

上传素材时，用户应能明确选择用途：

| 用途 | 应保留 | 必须排除 |
| --- | --- | --- |
| 内容参考图 | 人物身份、服装、物体、场景、构图、关系 | 无关风格不必强行复现 |
| 风格图 | 介质、年代、色彩、灯光、镜头、纹理、后期、特效、气氛 | 人物、脸、服装、道具、文字、地点、动作、剧情、精确构图 |
| 首帧/尾帧 | 起止画面和过渡连续性 | 作为泛用风格库使用 |

建议前端采用“内容提示词”和“风格图”分离的输入方式：

```text
内容提示词
[ 一个白衣剑客站在雨中的桥上 ]

风格图
[ 上传截图 ] [上传截图] [上传截图]

图片用途
( ) 内容参考   (●) 仅风格   ( ) 首帧/尾帧
```

风格图的 UI 文案需要明确：

> 系统只学习画面质感、色彩、摄影、特效和氛围；不会复制图中的人物、服装、地点、道具、动作或剧情。

---

## 4. 推荐架构：两阶段 Style IR 管线

### 4.1 推荐数据流

```text
用户内容提示词 + 风格截图
          │
          ▼
Style Extractor（视觉 LLM / Chat 多模态）
          │
          ▼
Style IR（受 schema 约束、可编辑、可审计）
          │
          ▼
确定性 Style IR 编译器
          │
          ▼
用户内容提示词 + 编译后的风格指令
          │
          ▼
官方 H3 Context-IR / Chat H3-style / AutoDL
```

关键点：最终的 H3 生成调用最好只收到文本 Style IR，而不再收到原始风格图。这样 H3 没有机会复制风格截图里的角色、地点或事件。

### 4.2 Style Extractor 的任务合同

Style Extractor 必须只返回 JSON，且不可返回或保留任何具体画面内容。

建议 system prompt：

```text
You extract a reusable visual style specification from style-reference images.

The images are STYLE REFERENCES ONLY, never content references.
Extract only visual medium, production era, genre language, color palette,
lighting, camera/lens tendencies, image texture, material rendering,
practical/post-production effects, atmosphere, and abstract motion language.

Do not describe, name, retain, or transfer characters, faces, identities,
species, costumes, hairstyles, props, weapons, symbols, logos, readable text,
locations, architecture, story events, actions, or exact compositions.

Return valid JSON matching the required Style IR schema. Do not add prose.
```

### 4.3 Style IR 建议 schema

```ts
export interface StyleIR {
  medium: string[];
  eraGenre: string[];
  format: string[];
  colorLighting: string[];
  opticsCamera: string[];
  textureMaterial: string[];
  effectsAtmosphere: string[];
  motionLanguage: string[];
  exclusions: string[];
}
```

字段含义：

- `medium`：影像/制作媒介，例如 `Taiwanese glove-puppetry fantasy wuxia`。
- `eraGenre`：年代、类型和美学语言，例如 `early-2000s television fantasy drama`。
- `format`：屏幕/传输/胶片格式，例如 `soft broadcast-video texture`。
- `colorLighting`：调色、光源、明暗关系。
- `opticsCamera`：镜头、对焦、摄影倾向；不可保存具体构图。
- `textureMaterial`：颗粒、视频软化、布料/材质抽象渲染特征。
- `effectsAtmosphere`：烟雾、体积光、实拍或后期特效语言。
- `motionLanguage`：抽象运动特征，例如 `operatic wind-swept motion`；不可保存截图中的具体动作。
- `exclusions`：明确不迁移的内容类别或抽取时识别出的潜在污染项。

### 4.4 示例：台湾布袋戏奇幻武侠截图

以下是风格图的合法抽取结果，不包含截图角色、白发、衣服、山石、绿光法术或动作事件：

```json
{
  "medium": [
    "Taiwanese glove-puppetry fantasy wuxia",
    "ornate operatic puppet craftsmanship"
  ],
  "eraGenre": [
    "early-2000s television fantasy drama",
    "dramatic wuxia melodrama visual language"
  ],
  "format": [
    "soft broadcast-video image texture",
    "slight analog video softness"
  ],
  "colorLighting": [
    "theatrical stage lighting",
    "high-contrast emerald-green magical illumination",
    "cool blue-black shadow palette"
  ],
  "opticsCamera": [
    "stylized studio fantasy cinematography"
  ],
  "textureMaterial": [
    "ornate textile and costume material rendering",
    "soft image bloom"
  ],
  "effectsAtmosphere": [
    "practical fantasy visual effects",
    "volumetric smoke and mist",
    "sparkling particle effects"
  ],
  "motionLanguage": [
    "dramatic flowing-fabric motion",
    "operatic wind-swept motion"
  ],
  "exclusions": [
    "characters and puppet identity",
    "faces and hairstyles",
    "specific costume design",
    "specific spell or prop",
    "mountain setting",
    "depicted action and composition"
  ]
}
```

### 4.5 确定性编译

Style IR 不应再次由自由 LLM 改写。应采用固定字段排序、去重、限长和冲突检查后编译：

```text
<medium>, <eraGenre>, <format>, <colorLighting>,
<opticsCamera>, <textureMaterial>, <effectsAtmosphere>, <motionLanguage>
```

例如：

```text
Taiwanese glove-puppetry fantasy wuxia, ornate operatic puppet craftsmanship,
early-2000s television fantasy drama, soft broadcast-video image texture,
theatrical stage lighting, high-contrast emerald-green magical illumination,
cool blue-black shadow palette, stylized studio fantasy cinematography,
soft image bloom, practical fantasy visual effects, volumetric smoke and mist,
dramatic flowing-fabric motion
```

再与用户的内容提示词合并：

```text
A white-robed swordsman standing on a bridge in the rain.

Style directive: Taiwanese glove-puppetry fantasy wuxia, ornate operatic puppet craftsmanship,
early-2000s television fantasy drama, soft broadcast-video image texture,
theatrical stage lighting, high-contrast emerald-green magical illumination,
cool blue-black shadow palette, stylized studio fantasy cinematography,
soft image bloom, practical fantasy visual effects, volumetric smoke and mist,
dramatic flowing-fabric motion.
```

---

## 5. H3 最终生成阶段的文本合同

无论走官方 H3 还是 Chat 仿写，在最终生成阶段都应附带如下边界：

```text
STYLE TRANSFER BOUNDARY

The style directive modifies only rendering, cinematography, color,
lighting, texture, effects, atmosphere, and abstract motion language.

The user's content prompt is the sole source of all subjects, identities,
clothing, props, locations, actions, events, story, and composition.

Do not copy, introduce, infer, or reproduce any content from the style
reference images. Do not add a subject, costume, prop, location, action,
or narrative element that is absent from the user's content prompt.

Preserve supplied style terms verbatim whenever possible.
```

对于只有风格词、没有内容场景的输入，还应增加：

```text
If the user provides only stylistic descriptors and no scene, subject, or action,
do not invent any subject, location, action, narrative event, sound, or music.
Return only a concise style directive.
```

---

## 6. 最小可行改造与完整方案

### 6.1 最小可行改造（短期）

只改 `server/index.ts` 的 `h3StyleFallbackMessages()`：

1. 在现有规则后加入“风格守卫”规则：

```text
If the user prompt contains no scene, subject, or action (only stylistic descriptors),
do not invent new subjects, locations, narrative events, sounds, or music.
Use a single [Shot 1] spanning the target duration, preserve the supplied style
keywords verbatim, and keep other mandatory sections neutral and minimal.
```

2. 仅在请求文本中为已有风格词新增一行（如果调用层能提供）：

```text
User style directive (must be preserved verbatim): <style words>
```

3. 对用户显式标记为“仅风格”的图片，在 system prompt 中增加：

```text
Images marked STYLE_REFERENCE are style references only.
Never transfer their subjects, faces, costumes, props, locations, actions,
stories, or exact composition. Extract only abstract visual style attributes.
```

这个方案能减轻纯风格词的过度编造，但仍有内容泄漏概率，因为模型最终仍可看见风格图。

### 6.2 推荐完整方案（中期）

1. 新建 `server/style-ir.ts`：定义 schema、校验、去重、冲突检查和确定性编译器。
2. 新建独立的多模态 Style Extractor：输入风格图，只输出 `StyleIR` JSON。
3. 在生成请求中增加内部字段，例如：

```ts
style_reference_image_urls?: string[];
style_ir?: StyleIR;
```

4. 在 `media_assets.input_json` 与 generation meta 中保存：
   - 原始内容提示词；
   - 风格图数量和来源；
   - 抽取得到的 `style_ir`；
   - 编译后的 `compiled_style_prompt`；
   - 最终提交给 H3 / AutoDL 的 prompt。
5. 最终 H3 调用只发送文本 `Style IR`；避免把风格截图再发送给最终生成模型。
6. 前端允许用户在发送前查看、编辑或删除 Style IR 词条。

### 6.3 为什么不建议把风格图直接等同于 `reference_image`

`reference_image` 在 H3 的常规语义里天然倾向于主体和画面复现。即使在文本中声明“仅风格”，多模态模型仍可能把显著内容带入输出。对于需要长期稳定、可复用风格库的产品，先抽取 Style IR 并剥离原图是更可审计、更可预测的路径。

---

## 7. 测试与验收

至少需要覆盖：

1. **Style IR schema 校验**：拒绝未知字段、超长词条和非字符串数组。
2. **内容泄漏防护**：对带人物、武器、特定场景的风格图，Style Extractor 输出不得包含身份、服装、道具、地点、动作或故事描述。
3. **确定性编译**：同一份 Style IR 不受数组输入顺序影响；输出字段顺序固定；重复词会消除。
4. **风格冲突**：例如 `VHS tape tracking artifacts` 与 `IMAX 70mm large-format clarity` 同时出现时，提供可解释的冲突提示或优先级处理。
5. **最终 H3 合同**：Mock Chat / H3 请求必须包含 Style Transfer Boundary；最终 prompt 必须包含全部经用户确认的风格词。
6. **内容不变性**：用户内容为“白衣剑客站在雨中的桥上”时，最终 prompt 不得因布袋戏风格图自动增加木偶、白发、绿色法术、山石、特定服装或截图中的动作。
7. **纯风格词输入**：输入仅为“80 年代欧美恐怖片”时，结果不得生成主体、场景、剧情、声音或音乐。
8. **历史兼容**：已有 `h3_style` 场景路由和 `h3_context_ir` 官方上游协议测试必须维持通过；reference image 仍使用六段式，纯文本与关键帧使用官方三段式变体。

验收不应只看 TypeScript 或单元测试；还需要以固定内容提示词配合风格图进行实际生成抽样，人工检查是否发生内容泄漏，并记录结果用于后续 Style IR 词典校正。

---

## 8. 实施优先级

### P0：语义防护

- 为“仅风格”建立内部标记；
- 增加最终 prompt 的 Style Transfer Boundary；
- 为纯风格词增加“禁止虚构内容”的约束；
- 增加对应 Mock 请求断言。

### P1：稳定、可复用的风格资产

- 实现 `StyleIR`、验证和确定性编译；
- 用专用的 Style Extractor 从截图抽取 Style IR；
- 将抽取结果、最终风格串和最终 prompt 写入 asset 快照。

### P2：可用性与质量闭环

- Composer 增加风格图上传区、用途选择和 Style IR 编辑器；
- 增加预设风格库与冲突提示；
- 收集真实生成样本，维护“风格图内容泄漏率”“用户保留/删除词条比例”“Style IR 到成片的一致性”等指标。

---

## 9. 相关代码位置

- 官方 H3 Context-IR body 构造与图片 role：`server/minimax-h3-context.ts`
- H3 仿写 system/user messages：`server/index.ts` 的 `h3StyleFallbackMessages()`
- H3 仿写调用与官方 H3 回退：`server/index.ts` 的 `optimizePromptForMedia()`
- AutoDL 视频生成与 prompt 优化分支：`server/index.ts` 的 `/api/generate/video`
- 前端 AutoDL 优化模式：`src/components/Composer.tsx`
- 官方 H3 单元测试：`tests/minimax-h3-context.test.ts`
- AutoDL / H3 集成测试：`tests/autodl.integration.test.ts`

---

## 10. 最终建议

不要把“风格图”当作普通参考图的一个文案变体。它应是一个独立的产品语义：

> **内容提示词决定画面里有什么；Style IR 决定画面看起来像什么。**

只有把这两部分在数据模型、提示词合同、模型调用与历史记录中持续分离，才能让用户稳定地从截图学习到质感，而不把截图中的角色和剧情意外复制到新视频里。
