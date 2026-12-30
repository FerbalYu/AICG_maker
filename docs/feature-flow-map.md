# GrokMaker 当前功能流程总览

> 核对日期：2026-12-15。依据源码（`src/`、`server/`、`shared/`、`tests/`）与 `docs/` 交叉核对；文档与代码不一致处以代码为准。
> 规模：服务端 74 个 TS 文件 / 33,331 行、前端 32 个 TS/TSX / 14,972 行、117 处路由注册、19 张 SQLite 表、83 个测试文件 / 约 973 个 `test()/it()` 用例。

## 0. 全局结构与入口

```text
浏览器（React SPA，Vite；桌面 Web 定向）
  ├─ #/ 或空 hash  ............ 画廊 + 底部创作栏（首页）
  ├─ #/tasks、#/tasks/:id ..... 任务进度 · 三视图任务
  ├─ #/tasks/video[/:id] ...... 任务进度 · 普通视频
  ├─ #/long-video ............. 长视频工作区
  ├─ #/mv ..................... MV 制作台
  ├─ #/narrative-video ........ 讲古漫剧
  ├─ #/characters ............. 人物原型库（整页）
  ├─ 设置视图（非 hash） ...... 接口配置与存储管理
  ├─ 右侧栏：Agent 会话 / 视频对话 / 上游 Chat 观察窗
  └─ 图推提示词 / 视频复刻 / 视频反推（模态或面板）
        │ fetch（src/api.ts，单一 API 客户端）
        ▼
Express（仅本机监听；CORS 白名单）
  ├─ server/index.ts：路由 + 生成流水线 + 提示词优化编排 + DB/存储/健康
  ├─ 适配层：server/adapters.ts、grok.ts、各 provider 实现
  ├─ 工作区服务：long-video-*、mv-*、character-*、narrative-video、scene-profiles
  ├─ 工作流：agent-runner、vchat、storyboard、video-reverse、video-observation
  └─ SQLite（generations.db，WAL）+ media/ 本地媒体
```

主要文件（体量提示）：`server/index.ts` 约 634 KB / 13,721 行 / 216 个顶层函数，承担了约 90 个路由和全部图片/视频/优化流水线；`src/components/Composer.tsx` 约 184 KB / 3,691 行；`src/api.ts` 约 68 KB / 1,776 行；`src/App.css` 约 153 KB。

### 能力绑定（4 个）

| 能力 | 用途 | 默认模型 |
| --- | --- | --- |
| `chat` | 提示词优化、分镜、视频反推、Agent、视觉分析 | 由环境/绑定决定 |
| `image` | 普通图片生成/编辑、分镜图以外所有图片 | 由环境/绑定决定 |
| `video` | 普通视频、长视频、MV、漫剧镜头的视频生成 | 由环境/绑定决定 |
| `video_understanding` | vchat 直传视频理解（不绑则确定性抽帧） | `mimo-v2.6-pro` |

Provider 家族（`providerFamily`）：`grok`、`grok-subscription`、`agnes`、`autodl`、`minimax`、`apiaw`、`goanyai`、`openrouter`、`openai-image`、`local-z-image`、`local-qwen-image`、`generic`。Chat 线格式另有 `chat_completions` / `anthropic_messages` / `responses`。图片编辑、视频编辑、首尾帧、多图音频等能力由家族 + 模型决定，前端只从服务端读取工作流目录（`GET /api/autodl/video-workflows`）。

---

## 1. 启动、健康、存储

### 服务端启动

`server/index.ts` 末尾：`ensureMediaDir → ensureSchema → characterProfileService.init → sceneProfileService.init → longVideoItemStore.init → longVideoService.init → narrativeService.init → longVideoService.syncItems → app.listen`。

监听后异步恢复：

1. `failInterruptedPreSubmitVideos()`：没有 `request_id` 的遗留提交（优化/提交被中断）标失败，不自动重提，避免重复计费。
2. `resumePendingVideos()`：对有 `request_id` 的 pending 视频资产逐个 `syncVideoJob(waitUntilDone:true)`。
3. `failInterruptedImageJobs()`：恢复遗留图片任务。
4. `characterVideoTurnaround.resume()`：恢复三视图处理。
5. 常驻定时器：`setInterval(tickMvPipeline, 15s)`（`server/index.ts:13718`，MV 不需浏览器也能推进）；长视频有自身内存 worker + 启动恢复；Chat 观察窗心跳。

### 前端启动（`src/App.tsx`）

- `hashchange` 决定 `AppView`；`viewFromHash()` 识别 tasks / long-video / narrative-video / characters / mv，其余回 gallery。
- 首次 `getGenerations({page:1,pageSize:20,type,status,query,archived})`；`App` 持有列表、健康、选择、存储、侧栏开关。
- 健康：每 30 s `checkHealth(false)`；手动刷新。本地与上游状态徽标；上游探活服务端有 60 s 缓存。
- 处理中轮询：`processingIds` 变化后立即 + 每 3 s 对每条 `POST /api/generations/:id/refresh`，结果 `upsertItem`（对象未变时保持引用）。
- 打开详情：`getGeneration(id,{includeInline:true})` 取得完整参考素材（列表/轮询是 slim，不内联 base64）。
- 新优化警告在轮询带回后弹出通知（历史已警告去重）。
- 固定挂载 `ChatMonitorPanel`（SSE 观察窗）。

### 健康与存储

- `GET /health`、`GET /api/health`：本地状态、上游探活结果、各能力 binding、配置数量、存储摘要；`probe=1` 强制探测。上游健康缓存 60 s（`getUpstreamHealth`），存储统计缓存 30 s。
- `GET /api/storage`：媒体占用/文件数/数据库大小/孤立文件。
- `POST /api/storage/cleanup`：`confirm !== true` 只预览返回孤立文件列表；`confirm:true` 才删除。前端二次确认后执行并重新统计。
- 当前 `calculateStorageStats` **只扫描 `media/` 顶层文件**并按 `media_assets.local_path` 判孤立；`media/` 子目录（characters、character-turnaround、refs、mv、long-video 等）不计入媒体大小也不参与孤立判定。本机实测顶层 13.45 GB vs 全目录 22.23 GB。

---

## 2. 生成主链路

### 2.1 创作栏（`src/components/Composer.tsx`，首页常驻 + 详情右侧复用）

**共用**：图片/视频意图切换、prompt、参考素材（本地上传 / 粘贴 Ctrl+V / 参考图/音频）、`optimizePrompt`、`promptLanguage`、导演方法 preset + 强度 + 分镜重构/叙事重构、镜头质感 preset（带背景来源图）、成片后处理（电影质感、插帧 48fps 默认开）、`图推提示词`入口、参数摘要。

**图片**：`count 1–8`、分辨率、比例（含 `auto` 按源图推断）、本地 z-image LoRA 列表（仅 `local-z-image`，最多 8 个，路径+权重 −100..100，服务端再校验）；`local-z-image/local-qwen-image` 目前仅支持文生图（编辑会被拒绝）。另有 `character_profile_id` / `scene_profile_id` 内部附图路径（三视图、场景模型图），不走普通绑定、不进画廊。
**视频**：按绑定家族显示不同输入形态：

| 形态 | 触发 | 输入/约束 |
| --- | --- | --- |
| 文生 / 首尾帧 / 多图多音频 | AutoDL H3 系列工作流；`GET /api/autodl/video-workflows` 决定选项 | 首尾帧 2 图；多图 1–9 图 + 0–3 音频，图/音各至少 1；文生禁用于详情内已有视频来源 |
| 角色替换 TiTi / 多角色替换 TiTiM | AutoDL `isAutoDlCharacterReplaceWorkflow` | 角色图 1 张（TiTi）/ 1–9 张（TiTiM）+ 引导视频（本地或公网）；`mode=edit`、5–25 s、768p 横竖、跳过提示词优化、公网校验、本地视频经七牛临时发布后清理 |
| MiniMax 官方 H3 / H3-Max | `minimax` 家族 | 文生/首尾帧/多图音频；预检（比例、2K × H3-Max 冲突等）在 202 前返回 400；本地素材转 data URI |
| apiaw Wan3 `w3.0-video` | `apiaw` 家族 | 文生 / 首尾帧 / 参考（图 ≤10、音频 ≤5）；首尾帧与参考互斥；时长 2–30 s |
| GoAnyAI / agnes-swap / xAI 等 | 各自适配器 | 参考视频/视频编辑；本地视频临时发布七牛；GoAnyAI 需要公网参考 |
| 按原素材重放（replay） | 详情里对已有视频重新生成 | 复用上一版 `image_url/last_frame_url/reference_image_urls/reference_audio_urls/video_url/seed/mode`，独立幂等键，追加新版本 |

AutoDL H3 `h3_style`（默认）还支持镜头质感、导演方法、提示词语言；`legacy` 为普通 Chat 改写；`h3_context_ir` 为旧客户端兼容（新界面不再可选）。TiTi 跳过优化。

**提交前**（`handleSubmit`）：校验 → 组装 payload（含 idempotencyKey）→ `generateImage` / `generateVideo` → 若有 `processing`，首页场景用 `waitForGeneration`（2/2.5 s 轮询 GET，必要时 refresh）直到终态；详情场景对 processing 直接返回、由 App/详情轮询。成功则清空输入；失败走通知并可原地重试。

### 2.2 图片生成 `POST /api/generate/image`（202）

`materializeInlineMediaFields` → 参数校验 → `createImageGeneration`：

1. 解析模型/引擎（三视图/场景模型图可用独立引擎）→ 校验 LoRA 仅本地 z-image → `count 1–8`。
2. 幂等检查 `generation_requests.idempotency_key → generation_id`；`enforceGenerateRateLimitForKey`。
3. `resolveGenerationId`：新建或复用 `generation_id`，写入 `meta`（参考图、action、optimize_prompt、upstream_request 记账、角色/场景/分镜信息）。
4. `createPendingAssets` 建 N 个 pending 图资源 → generation `processing/optimizing`。
5. 后台（HTTP 已返回 202）：可选 `optimizePromptForMedia` → 家族分派 `requestImageFromUpstream`（xAI / OpenRouter / OpenAI-image / agnes 等）、本地 runner、独立三视图引擎 → 结果 URL 或 b64 → `saveRemoteAsset` 下载/落盘到 `media/` → 回填角色/场景 → generation 聚合 completed/failed；meta 只留体积可控字段（不存 b64）。
6. 失败 → 资源/代际记录错误（`error_code`/`error_message`/`error_retryable`），不丢历史。

### 2.3 视频生成 `POST /api/generate/video`（202）

`createVideoGeneration`：

1. 入口预检（早于写库）：家族能力、编辑支持、参考输入数组合法、详情必须带来源图（防止静默文生）、结构化家族的 `adaptVideoStart` 预检（含 AutoDL/TiTi/MiniMax/apiaw 冲突、比例/分辨率/时长边界）、TiTi 公网视频校验。
2. 幂等 + 限流 → `resolveGenerationId` 写 `meta`（输入快照、`action`、optimize 真实请求、风格/导演 IR、seed、`phase`、`upstream_request`）→ `createPendingAssets`（视频 asset；多版本各自独立 request_id）→ 关联 long-video item/asset/attempt（若来自长视频）→ generation `processing`。
3. 后台流水线：
   - 提示词优化 `optimizePromptForMedia`：见 §4。
   - 角色/场景/风格参考解析：本地 `/media` 转 data URI / 公网直链 / 临时七牛发布（GoAnyAI、TiTi）。
   - `adaptVideoStart(family, …)` 出站；按家族 `xaiFetch('video', path)`；AutoDL 须 `code==='Success'`；取 `request_id`/`task_id`。
   - 写回：asset `request_id + phase generating`；generation `phase generating/progress`、全部输入/优化/记账字段；`upstream_request` 记录 `provider_id/provider_name/base_url/model/provider/...`（账单取证）。
   - `void syncVideoJob(jobId,{waitUntilDone:true, assetId, requestId})` 后台轮询；同时 UI 每 3 s `POST /api/generations/:id/refresh` 参与轮询。
4. 失败路径：提交前/提交中/下载失败分别归类并保留可重试信息；不暴露上游 HTML；中断恢复见 §1。

### 2.4 视频轮询状态机（`syncVideoJob` / `POST /api/generations/:id/refresh`）

- `resolveVideoJobTarget` 决定轮询哪条视频（显式 assetId / requestId / 最新 pending）；无 request_id 且仍在提交 → 等待；需要但缺失 → 409 `VIDEO_REQUEST_ID_MISSING`。
- 单飞去重：`inFlightJobs`（`generationId:assetId|requestId`）；刷新一次或 `waitUntilDone` 循环（最多 90 次 × 3 s）。
- 每轮 `fetchVideoResult(requestId, officialRegeneration)`（按家族/官方 2K 选端点）→ 归一进度 → 失败置 failed；完成则 `cleanupTempReferenceVideo` → 下载回调 `saveRemoteAsset`（可选后处理 `applyVideoPostProcess`：电影质感 + 48fps 插帧，本地 ffmpeg）→ 全部完成置 `completed/done`；下载失败保留 `request_id` 供“重新下载”。
- 聚合：`reconcileGenerationFromAssets` 按 active_asset_ids / pending / failed 资产汇总 generation 状态（长视频 item 存在时则由任务状态投影）。
- 启动恢复：`resumePendingVideos` 对 pending + request_id 资产再次 `syncVideoJob`；`failInterruptedPreSubmitVideos` 标记预提交中断并可手动重试；`failInterruptedImageJobs` 处理图片。

### 2.5 详情页（`src/components/DetailView.tsx`）

- 左栏该 generation 全部 `media_assets` 版本缩略图；主舞台按当前 ready 资产显示图/视频或 pending/failed 状态卡片。
- 操作：下载当前资源；复制提示词；归档/恢复；删除当前资源（可选删媒体）/删除整条记录（二次确认）；失败资源的“重新下载/重新获取并下载”；`POST /api/generations/:id/refresh`。
- 视频额外：`POST /api/generations/:id/video-regeneration`（官网提升 2K）——仅 MiniMax H3 768P 源，走 `MINIMAX_H3_CONTEXT_*` 独立官方账号；源视频 + 当时素材还原后重发，生成新 asset（保留旧），失败可复用公网 768P 地址重试。
- 优化提示记录展开、本次参考图、chips（模式/优化/导演/质感/后处理/phase/版本）。
- 底部 `Composer compact`：以当前 ready 资产为源继续生成/编辑/图生视频；重放旧视频时允许复用原参数；详情轮询由 App 的 processing 轮询覆盖（App 每 3 s refresh 全列表 processing 项）。

### 2.6 幂等 / 限流

- `Idempotency-Key` 头：格式 `[A-Za-z0-9._:-]{8,128}`；`generation_requests(idempotency_key PK, generation_id)`；重复 key 返回原 generation（**未绑定请求体指纹**，同 key 不同参数也返回旧记录）。
- `enforceGenerateRateLimit`：按客户端 key 的内存桶（图片/视频/Agent 共用生成桶）。
- `inFlightJobs` 内存单飞；进程内单实例假设（未做多进程队列/租约）。
- Agent 生成工具使用 `agent-{sessionId}-{historyLen}-{toolCallId}` 幂等键。

### 2.7 任务中心（`#/tasks`）

- `TasksView` 两个 tab：**三视图任务**（`TurnaroundTaskPane`，`GET /api/character-video-tasks[/:id]`）与**普通视频**（`VideoTaskPane`，`GET /api/video-tasks[/:id]`），hash 深链定位。
- `GET /api/video-tasks`（`server/video-tasks.ts`）：列表按状态排序 + 聚合计数；每条投影 `attempts[]`（最近 6）、`attemptCount`、`failureStage`（before_submit / submitting / upstream / download / unknown）、`canRetry`（仅失败且无 request_id 且非 ambiguous 错误码）、`canRecheck`（有 request_id 可只查不重提）、`stalled`（processing 但无活跃轮询且久未更新）、`repeatFailureCount`。`POST /api/video-tasks/:id/retry` 原版本重跑（内部重提，不新增画廊条目，排除已受理/ambiguous）。
- 三视图任务通过 `character-video-tasks` 投影，支持处理/重查/重选帧等（见 §7）。

---

## 3. 接口配置与设置（`src/components/SettingsView.tsx`）

- 能力页签 4 个：Chat / 图片 / 视频 / 视频理解；每个显示当前 binding + 模型下拉 + 测试。
- 供应源：列表、新建（`PROVIDER_PRESETS`：Grok 订阅、OpenRouter 图片、AutoDL.Art、Agnes-ai、MiniMax 官方 H3、GoAnyAI、本机 z-image、本机 Qwen Image 2.1 等）、编辑、删除、探测测试。
  - `POST/PATCH/DELETE /api/providers`；API Key 只在服务端存储且响应掩码。
  - 删除供应源会把指向它的 `api_capability_bindings.provider_id` 置空并重载运行时。
  - `POST /api/providers/:id/test`、`POST /api/providers/test`（草稿测试）、`POST /api/settings/bindings/:capability/test` → `diagnoseProviderConfig`（模型列表/连通/可选项）。
  - Chat 绑定有 `chat_endpoint`（chat_completions / anthropic_messages / responses）；Grok 订阅免 API Key，使用 CLI 登录态并可自动续期写回。
- `PUT /api/settings/bindings/:capability` 保存绑定（`api_capability_bindings`, 无 provider 时回退环境变量默认）。
- `GET /api/settings` 返回 providers、bindings、defaults；`GET /api/providers` 同源。
- 环境变量首次启动导入默认 provider/binding；`video_understanding` 仅认显式 `VIDEO_UNDERSTANDING_*`/`MIMO_*`/`MINIMAX_*` 环境配置，不走普通绑定回退。
- 存储管理：画廊顶栏“存储”→ `GET /api/storage` 摘要 + 清理孤立文件（见 §1）。

---

## 4. 提示词优化、图推提示词、视频反推

### 4.1 提示词优化 `optimizePromptForMedia`（`server/index.ts:2543`）

调用时机：图片/视频生成（`optimize_prompt` 默认视频开），以及独立端点 `POST /api/optimize-prompt`。分流：

- 关闭 / 空提示：原样返回。
- `h3_context_ir` + `minimaxH3Context`（旧路线，仅保留兼容）：调用 MiniMax 官方 H3-Context-IR（`MINIMAX_H3_CONTEXT_*` 独立凭据，与 Chat/视频绑定无关），按任务轮询取 `content.prompt`；失败回退。
- `h3_style`（AutoDL 默认、界面可选）：多模态主体清单 `requestH3SubjectManifest`（人物原型由确定性绑定提供；无档案参考图做视觉归类，失败告警并退回逐图路径）→ 分镜计划 `requestH3ShotPlan`（按真实输入路由：纯文本三段式 / 首尾帧 / 参考图六段式；可选导演方法 IR、镜头质感句、打斗流派 gate）→ 写手 → `validateH3PromptWithRepair`（格式校验 + 修复轮）→ `applyH3SubjectManifest` 回填 `<Subject N>` 定义/保留段 → `ensureH3CharacterBindings` 人物标签补齐/修复 → 对话策略修复（H3 dialogue policy）→ `validateH3PromptWithLanguageGuard`（语言守卫）。失败时按规则回退到确定性提示词并写 `optimize_warning` / `optimize_mode:null`；`meta.original_prompt` 保留原稿、`optimized_prompt` 保存终稿、`shotPlan`/`optimize_*` 写入输入快照与 meta。
- `legacy`：`requestChatOptimizedPrompt` 普通 Chat 改写 + `validateOptimizedPrompt`（保留参考标签、禁止导演指引泄漏），失败回退原稿。
- 图片优化：同一入口的轻量 Chat 改写（含参考标签恢复/校验）。
- 优化调用全部写入上游 Chat 观察窗（`chat-monitor` 内存环 + SSE）。

### 4.2 图推提示词（Composer 模态 `图推提示词`）

- 输入：图/视频作为参考（图片上传/粘贴；视频复刻可上传本机视频并截取 4–15 s 区间）；创作要求、主题、视觉技法（6 种 + auto 底稿）、时长 1–15 s、画幅、镜数自动/指定。
- 图片路径：`POST /api/storyboard/analyze`（chat 多模态，1–12 张参考，纯文本不落库）→ 返回 `plan/prompt/shots/continuity/uncertainties`；结果可编辑、复制、`填入`（同步类型/时长/画幅并关闭自动优化）→ 创作栏继续生成。`POST /api/storyboard/image` 可生成一张分镜整板（固定 `gpt-image-2.5-flare` 独立引擎，`shot_count/reference_count 1–12`）。
- 视频复刻路径：`POST /api/storyboard/video/analyze`（`video_url` 仅本机 media，区间 4–15 s，可带 ≤8 张用途声明图）→ 返回 `understanding/frames`；`GET /api/storyboard/video/:id` 读取；`POST /api/storyboard/video/:id/plan` 首次必须 `confirmed:true`（可带 corrections）→ 编译为 `StoryboardPlan`；之后可用 `source_prompt` 同步正文。
- `POST /api/storyboard/direct`：导演方法/分镜直导，编译为故事板导演结果（配合导演方法 IR）。
- 服务端确定性校验时长/镜号/总时长（0.1 s 对齐）/镜数范围；失败保留输入。

### 4.3 视频反推（`src/components/VideoReversePanel.tsx` + `server/video-reverse.ts`）

1. `POST /api/video-reverse/analyze`：源视频解析（本地/URL/data → 落盘 + ffprobe 事实 + 场景检测 + 抽帧 ≤24）→ 调 Chat/视频理解：返回理解（restatement/narrative/retentionTargets/keyQuestions/shots/facts），**不交付提示词**，状态 `awaiting_confirmation`，落 `video_reverse_runs` + 抽帧在 `media/video-reverse/<id>`。
2. `POST /api/video-reverse/runs/:id/confirm`：`{confirmed:true,corrections?}` 或 `{skipped:true}`；未确认直接 compile 会 409。
3. `POST /api/video-reverse/runs/:id/compile`：重跑/编译 `t2va`（H3 三字段）+ `i2v`（逐镜生产包）、`intentionalDeviations`、`audioHandoff`、`validation`（调 `validateH3Prompt`，确定性结果）；落库更新；删除会清源片与抽帧。
- 模式 `AUTO/T2VA/I2V/DUAL`，时长 4–15 s，源 >15 s 截断并提示拆分。
- Agent 也注册了 `analyze_video_reverse` / `compile_video_reverse` 工具；compile 工具层强制确认门（agent-relayed source）。

---

## 5. Agent 会话、视频对话、Chat 观察窗

### 5.1 Agent（`src/components/AgentPanel.tsx`，右侧栏）

- `POST /api/agent/sessions` 创建会话；`POST /api/agent/sessions/:id/turn`（同步等待整轮结束）→ 服务端工具循环（`server/agent-runner.ts`）→ 写入 `agent_sessions/agent_messages`。
- 当前 8 个工具：`list_generations`、`get_generation`、`generate_image`、`generate_video`、`analyze_storyboard`、`direct_storyboard`、`analyze_video_reverse`、`compile_video_reverse`。只有读与创建，无删除。
- 一轮：模型 → `tool_calls`（可并行）→ 服务端执行 → tool_result 回填 → 再调模型，直到总结或预算用尽（默认 8 轮 / 12 次工具调用，上限 16/24，可 env 或请求覆盖）。
- 生成类工具提交即返回（202 语义），后续用 `get_generation` 查；生成幂等键防重复；限流共用生成桶；同会话互斥（409）；`cancel` 中止本地循环（已提交上游的任务不撤回）；`DELETE` 删会话 + 消息（运行中先取消）。
- 用户附图 ≤12 张（本地 URL/http/data），data 先落 `media/refs/<sha256>`，消息只存 URL。
- 状态：completed / budget_exhausted / cancelled / failed；`GET /api/agent/sessions[/:id]`、`/api/agent/tools` 返回工具目录。

### 5.2 视频对话 vchat（`VideoChatPanel.tsx`）

- 复用 agent 会话/消息/工具循环；区别在附件通道：`POST /api/vchat/uploads` 原始字节上传（内容寻址 `media/refs/<sha256>.<ext>`，ffprobe 验证；空/超大/不可读拒绝），最多 3 个视频。
- `POST /api/vchat/sessions/:id/turn`：附件阶段决定
  - 绑定 `video_understanding` 且 ≤50 MB → data URI 直传模型（不再叠采样帧，事实块明说收到视频本体）；
  - 否则确定性抽帧（默认 8 帧 + 时长/帧率/音轨/候选切镜事实，并说明是离散帧）；
  - 库中永远只存 `/media` 地址。
- `POST /api/vchat/sessions/:id/cancel` 同 agent 取消。

### 5.3 上游 Chat 观察窗（`ChatMonitorPanel.tsx` + `server/chat-monitor.ts`）

- 内存环形缓冲记录所有优化/分镜/Chat 调用（id、label、模型、耗时、usage、状态、内容），`GET /api/chat-monitor/calls`、`/calls/:id/content`，`GET /api/chat-monitor/stream` SSE 实时推送。

---

## 6. 长视频工作区（`#/long-video`）

文档详解：`docs/long-video.md`；实现：`server/long-video-jobs.ts` + `shared/long-video.ts` + `LongVideoView.tsx`（68 KB）。

### 6.1 创建与计划

- 创建页：完整故事、目标总时长（AutoDL 2–300 s；MiniMax H3 4–300；H3-Max 5–300）、分段方式（按剧情阶段 / 按时长均分）、画幅、分辨率、逐段检查、可选人物原型（创建时固定快照，最多 7 个）、场景库快照、导演/质感/后处理等。
- `POST /api/long-video/estimate-duration`：按当前 Chat 估算剧情阶段最短/最长/推荐秒数（不提交视频）；`POST /api/long-video/jobs`（必须幂等键，202）→ 异步 `planning` → 文字模型返回 `segments[]`（title/scene/startScene/transitionMode/prompt/startState/endState/时长）+ 可选 `cast[]` + `scenes[]` → 校验后 `draft`；也可传人工整理 `plan` 绕过拆分。
- `segments` 每段时长是整数且在绑定家族区间内（AutoDL 2–15，MiniMax H3 4–15，H3-Max 5–15），最多 30 段；总时长严格等于 `targetSeconds`，不静默取整。
- 全片设置 `PATCH /api/long-video/jobs/:id/settings`：未提交前可直接保存；已有素材则“保存为新版本”或整条重做（`POST .../redo` 新 draft、`POST .../branch {index}` 复用前缀）；运行中编辑加锁。
- 人物/场景绑定：`PATCH .../characters`（提交过任何片段后 409 锁定，最多 7 个）；`PATCH .../scenes` 从场景库复制快照，生产后锁定；同场景标识共享固定空间设定。

### 6.2 生产与审片

- 段状态：`pending → generating → inspecting → review → accepted`，异常 `failed`；任务状态：`planning → draft → running → review/paused → assembling → completed`（或 failed）。
- `POST .../:action` 统一动作入口（resume / accept / retry / attach 等）：
  - 提交生成走普通视频核心 `createVideoGeneration({optimize_prompt:false, mode:'generate', longVideoJobId...})`，但提示词先由长视频自己的 `h3Optimize` 调用同一优化链（含导演/质感/人物锚点/H3 上下文），再带 `longVideoItem` 关联落账。
  - 复用 `syncVideoJob` 轮询；完成后本地抽帧（最多 6 张时间序）+ 实际末帧 + 文字检查（模型问题/结论）→ `review`。
  - 接受需实际结束描述有效；“连续生成，有检查问题时停下”自动推进无问题段；检查失败/暂停停止后续。
  - 重做单段（`retry` 显式新尝试 / 旧尝试保留）、attach 已有视频、裁剪（trimStart/trimEnd 向内对齐 24fps 完整帧，裁剪后清 observedEndState 必须重核末帧）。
  - `POST .../seam-preview`：本地生成接缝循环预览。
  - `POST .../assemble`：所有段 accepted 且源存在 → `assembleLongVideo`（ffmpeg，精确时长/帧数校验，可选 48fps 插帧 + 电影质感）→ generation + 本地成片 asset、`completed`；`GET .../download` attachment 下载。后处理参数与普通视频共享 `shared/video-post-process.ts`。
  - `POST .../pause` 只暂停后续；`DELETE` 只删任务记录（素材/画廊 item 保留，worker 持锁或 planning/running/assembling 拒绝）。
- 持久化：`long_video_jobs`（payload_json 全量任务）、`long_video_items`（job→generation 1:1）、`long_video_asset_links`（asset→job/role/segment/attempt）、`long_video_attempts`（幂等键→job/generation/asset/段/尝试）、`long_video_item_sources`（来源快照）。启动恢复：中断的检查回 review，worker 重新接管。
- 场景参考/承接末帧占位：上一段真实末帧优先，场景库图约束环境，人物图后追加；实际 `<Picture N>` 编号由 `shared/character-profiles.ts` 编译器统一。

---

## 7. MV 制作台（`#/mv`）

文档：`docs/mv.md`；实现：`MvView.tsx` + `server/mv-*.ts` + `shared/mv-*.ts`。

1. **建任务** `POST /api/mv/jobs`：上传音频 → 解码 48 kHz 立体声 PCM 母带 → 整数秒切段（10–15 s/段，`shared/mv-timeline.ts` 校验连续性/覆盖/保留尾部舍入）；`mv_jobs` + `mv_segments` 落库；`GET /api/mv/jobs[/:id]`、`DELETE`。
2. **歌词与选角**：`POST /api/mv/jobs/:id/lyrics` 保存歌词原文、角色绑定（每个概念角色绑定不同人物原型）、主唱 id、场景、intro/outro、auto_verify；解析歌词重复结构成 sections/groups；`POST .../split` 手动手动切点。
3. **听母带 ASR** `POST /api/mv/jobs/:id/asr`：默认 MiniMax 官方 speech_to_text（词级时间戳，`MINIMAX_ASR_*`），否则本地 faster-whisper 常驻 daemon；分块 + 对账漏段重试 + 覆盖度；`replan:true` 按新时间轴重写分镜；段级 `.../segments/:segmentId/asr`。
4. **定概念** `POST .../concept`：歌词结构 → 视觉世界/人物/风格（`PUT .../concept` 可手改）。
5. **写分镜** `POST .../segments/:segmentId/plan`、`POST .../plan-all`（串行，上段为下段锚点）→ 每段 visual/action/camera/lyric_focus/continuity；`PUT` 手动改 beat；`plan-all` 只补未分镜段。
6. **生成** `POST .../segments/:segmentId/submit`（英文 production brief；参考音频 = 该段母带切片；可选人物图；`MV_PRODUCTION_FORMAT` 绕过通用 H3 改写）→ 生成走 `createVideoGeneration`，`meta.mv_project_id` 使内部尝试不进画廊；`submit-all` 需 `confirm:true`，一次提交多段（每段一次计费）。
7. **自动推进** `tickMvPipeline`（15 s）：服务端逐段 `syncVideoJob(waitUntilDone:false)`；完成后若 ASR 词表存在 → `verifyMvSegment`（再识别生成片与母带对表：verdict pass/fail + 原因/偏移/onset/覆盖/相似度）→ 未通过且 auto_verify → 自动重生成（最多 `max_verify_attempts`=3）；优化中断可免计数重提；`POST .../verify`、`.../segments/:id/verify` 手动触发；`discard-videos` 丢弃视频重来。
8. **合成** `POST .../assemble`：按母带精确秒数裁回每段 → 拼接 → 铺母带音轨，结果写 gallery generation（meta.mv_project_id，首次新建，后续追加版本）+ `mv_jobs.meta.assembly`；不支持转场（硬切）。
9. 数据：`mv_jobs`（业务状态、source、timeline、master、meta）与 `mv_segments`（segment_id/起止/duration/status/generation_id/plan_json/submitted_prompt/asr_check_json/attempt/audio_path）；母带与切片在 `media/mv/<job>/`。

---

## 8. 人物原型 / 三视图 / 场景库 / 讲古漫剧

### 8.1 人物原型（`#/characters` 整页 + 选择弹窗 `CharacterPicker`）

- 字段：id、名称（≤80）、描述（≤2000）、最多 6 张参考图（`imageUrls`，第一张主视角）、可选声音（MP3/WAV/MP4/FLAC ≤20 MB；MP4 提交时抽音轨）、`turnaroundImageUrl`（头肩/三视图固定参考）、归档标志。
- 入口：整页管理；Composer 多图音频选人；长视频创建页；讲古漫剧镜头；MV 选角（角色逐位绑定不同原型）。
- 写操作：`GET/POST/PATCH /api/character-profiles`、`names`、`DELETE /:id`、`POST /from-image`、`/analyze-image`、`/from-video/frames`（先本机抽帧看缩略图，不调模型）、`/from-video`（用选中帧识别建档）。图片/音频上传经 data URI 落到 `media/characters/<sha256>`；建档时视觉模型分析名称/描述，可选生成三视图（`generate_turnaround` 默认依入口）。停用后不进新选择但历史快照可用；删除只删库行，媒体文件因哈希共享保留。
- 参考编号：`shared/character-profiles.ts` 编译器按实际数组分配 `<Picture N>` / `<Audio N>`；`character_ids` 进入 `POST /api/generate/video` 合并参考数组，快照与编号写入 generation meta/asset input_json，历史重生成不套用人物库最新状态。
- 三视图引擎（独立于普通图片绑定）：4 个图片引擎（`gpt-image-2.5-flare`、`seedream-5-pro`、`gemini-3-pro-image`、`gemini-3.1-flash-image`）+ 2 个视频引擎（`h3-video-turnaround` 4 镜、`h3-video-turnaround-v2` 3 镜上下拼接），`GET /api/character-profiles/turnaround-engines`。
- 三视图流程：`POST /api/character-profiles/:id/turnaround` 提交（等待/处理中 409；引擎参数）→ 图片引擎直接生成；视频引擎生成四镜/三镜视频 → `POST .../turnaround/:generationId/process` 选帧拼图（Chat 选帧、ffmpeg 拼图、缩图 ≤10MB）→ 回填 `turnaroundImageUrl/imageUrl` → `recheck`/`reselect` 可重查/重选；自动建档三视图不阻塞建档失败。三视图 generation 不在画廊显示（有 `meta.character_profile_id` 被列表过滤），但可在任务页 `character-video-tasks` 追踪。
- 场景库：`server/scene-profiles.ts` 独立 CRUD（name/description/imageUrl/modelImageUrl）；`POST /api/scene-profiles/:id/model` 用图片引擎生成五区模型图（同场景处理中去重），完成后回填；`GET .../model` 恢复进度；生成记录不进画廊。场景图/模型图被长视频、MV、图推提示词引用。

### 8.2 讲古漫剧（`#/narrative-video`）

- `NarrativeProject {title, shots[]}`：每镜 `narration/prompt/scene/characters/characterIds[≤9]/audioUrl/duration/visualUrl/visualType/generationId`；`GET/POST/PUT /api/narrative-projects` 存取到 `narrative_projects(payload_json)`（保存时 ffprobe 重算配音时长）。
- 资产：`POST /api/narrative-uploads {data,kind:audio|visual}`（≤40 MB；MP3/WAV/M4A/FLAC/OGG、PNG/JPEG/WebP、MP4/WebM；返回本地 URL 和实测时长）。
- 按旁白段落建镜头（每非空段一个）；逐镜上传配音/画面；也可按提示词生成图片或视频（调用普通生成 API，用 `characterIds` 拼原型描述；AutoDL 家族附原型参考图）；`检查生成` refresh 取回。
- `POST /api/narrative-projects/:id/assemble`：要求所有镜头有配音和画面 → ffmpeg 1280×720 MP4（图片保持到配音结束，短视频循环/长视频裁切）+ SRT 字幕；返回 videoUrl/subtitlesUrl。
- 前端 `NarrativeVideoView.tsx`：镜头编辑/上下移动/复制删除、项目列表、进度（可合成镜头数/配音累计时长）、成片预览与下载。

---

## 9. 数据模型（19 张表）

| 分组 | 表 | 说明 |
| --- | --- | --- |
| 生成核心 | `generations` | 一次 prompt/job 聚合；status、phase、progress、mode、prompt、meta_json（含 upstream_request/optimize_*/…）、error_*、request_id、pending_prompt |
| | `media_assets` | 一 job 多资源；kind、status、phase、progress、local_path/result_url/remote_url、request_id、input_json、meta、error_* |
| | `generation_requests` | 幂等 key → generation |
| 长视频 | `long_video_jobs` | id + payload_json 全量任务（idempotency_key unique、pause_requested） |
| | `long_video_items` / `long_video_item_sources` | job↔generation 归属、来源快照 |
| | `long_video_asset_links` / `long_video_attempts` | asset↔job/role/segment、幂等尝试账本 |
| MV | `mv_jobs` / `mv_segments` | 母带/时间轴/meta；段区间/plan/submitted_prompt/asr_check/attempt/generation |
| 人物/场景 | `character_profiles` / `scene_profiles` | payload_json + archived/时间戳 |
| 讲古漫剧 | `narrative_projects` | id + payload_json + updated_at |
| Agent | `agent_sessions` / `agent_messages` | 会话状态/model/meta；消息 role/content_json，级联删除 |
| 视频反推/复刻 | `video_reverse_runs` / `storyboard_video_runs` | 分析、帧、理解、交付/计划、确认状态 |
| 配置 | `api_providers` / `api_capability_bindings` | 供应源（key 掩码）、能力绑定与运行时元数据 |

SQLite：WAL、外键、busy timeout；schema 在 `ensureSchema` 内以 `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE ADD COLUMN` 增量迁移。媒体在 `media/` 顶层（主生成）及 `characters/`、`character-turnaround/`、`refs/`、`mv/<job>/`、`long-video/`、`previews/`、`video-reverse/`、`narrative/` 等子目录。

---

## 10. 当前流程中值得进一步确认的优化线索（含代码依据）

1. **普通视频完成依赖浏览器轮询（可靠性）**：提交后后台 `syncVideoJob(waitUntilDone:true)` 最多 90 次 × 3 s（约 4.5–6 分钟）；实测 AutoDL 任务有 9 分钟以上（`progress.md` 中 548 s）。循环耗尽后只是返回、generation 仍 `processing`；之后只能靠前端每 3 s 的 `/refresh`、或服务重启 `resumePendingVideos` 才能继续（`server/index.ts:5852,5860-5869,6071-6073`，调用处 `server/index.ts:12655`；前端见 `src/App.tsx:303-318`）。MV 有独立 15 s tick，长视频有 worker，普通视频没有等价的常驻轮询。
2. **存储统计/孤立清理只看 `media/` 顶层（正确性）**：`calculateStorageStats` 的 `readdir(mediaDir,{withFileTypes:true})` + `entry.isFile()` 只统计顶层；`local_path` 判孤立；子目录 8.78 GB（本机：顶层 13.45 GB / 全目录 22.23 GB）不计入容量/阈值/孤立列表（`server/index.ts:2973-2999,7146-7168`）。`STORAGE_WARNING_BYTES` 的 5 GB 告警因此与真实占用偏差大，子目录遗留文件无法通过该入口清理。
3. **幂等键不校验请求指纹**：`findIdempotentGeneration` 只按 key 查 `generation_id` 返回旧记录；同 key 不同请求体不会 409，也无 `request_hash`（`server/index.ts:5018-5032`）。对重试友好，但调用方误用 key 会静默拿到别的结果。
4. **轮询扇出/重复请求**：首页 Composer 提交后 `waitForGeneration` 每 2/2.5 s GET + 可能 refresh；同时 App 的 processing tick 每 3 s 对同一 id refresh；`syncVideoJob` 后台也可能在跑（`inFlightJobs` 只防同任务并发，不防重复 HTTP 查询）。页面不可见时仍轮询。桌面本地可接受，但可合并为事件驱动/统一订阅。
5. **单文件巨石维护成本**：`server/index.ts` 634 KB / 13.7k 行 / 216 函数承载图片、视频、优化、适配装配、MV tick、DB、存储与健康；`Composer.tsx` 3.7k 行、`api.ts` 1.8k 行、`App.css` 153 KB；功能横切时改动面大、审阅与测试成本高，也是当前多家族/多工作流逻辑容易分叉的根因之一。
6. **测试规模与反馈速度**：83 个测试文件、约 973 个 test/it；`npm test` 强制 `--test-concurrency=1` 串行跑全部（含大量上游 mock 的集成测试）。适合本地全量门禁，但缺少小步快跑的分层入口，日常回归成本高。
7. **提示词优化链每次完整重跑**：`h3_style` 通常包含主体清单 → 分镜计划 → 写手 → 多项校验/修复 → 装配/语言/对白守卫，全部串行 Chat 调用；同一原稿重生成/多版本时没有明显的跨请求结果复用（长视频在任务里持久化了 `shotPlan`，普通视频每次重新走）。可在保证一致性的前提下按素材/原稿 hash 缓存或复用计划。
8. **数据/表结构演进**：长视频整份 `payload_json` 大对象承担任务状态（每次保存全量写），而 MV 已有 per-segment 表；两套持久化风格并存，查询/统计/恢复逻辑各自实现。后续可评估统一任务投影层，但当前已有专门测试与恢复语义，不宜盲目重构。

### 附：主要上游适配要点

- **xAI**：`/v1/videos/generations` 提交 + `GET /v1/videos/{request_id}`；图片 `/v1/images`；Chat 走绑定 `chat_endpoint`。
- **AutoDL.Art**：`POST /api/v1/comfyui/comfyui_workflow/{workflow_id}` + `GET .../result/{task_id}`；原始 `Authorization: <token>`；`code==='Success'` 业务校验；首帧/尾帧、多图多音频、TiTi/TiTiM 工作流；本地素材转 data URI，视频参考先七牛临时发布并清理。
- **MiniMax 官方 H3**：`POST /v2/video_generation`（content 数组）+ `GET /v2/query/video_generation/{task_id}`；768P 源可由 `POST /api/generations/:id/video-regeneration` 按 `base_video` 提升 2K（`MINIMAX_H3_CONTEXT_*` 凭据）；H3-Context-IR 优化同为独立官方凭据。
- **apiaw Wan3**：`POST /v1/videos` + `GET /v1/videos/{task_id}`，`metadata.mode` 为 text/keyframe/reference 三选一；Bearer。
- **GoAnyAI**：参考视频需公网（本地经七牛临时发布），结果下载 + 清理临时对象。
- **本机 z-image / Qwen Image 2.1**：只支持文生图；z-image 支持 LoRA 参数（重复 `--lora <path> <strength>` 给 `zimage_runner.py`，最多 8）；健康探测/空闲回收定时器。
- **Grok 订阅**：`https://cli-chat-proxy.grok.com/v1`，无需 API Key，读共享 CLI `auth.json`，可自动续期写回；仅 chat 能力。

---

## 11. 专家评审与建议（2026-12-15）

> 咨询方式：把 §0–§10 的流程摘要与上列代码事实（脱敏）交给专家模型评审，要求给出可验收的优先级并指出被高估的问题。以下是评审结论，**未执行任何改动**；是否实施由后续确认。部分判断来自静态代码，落地前应先用回归测试复现。

### 11.1 优先级

| 优先级 | 事项 | 验收条件 |
| --- | --- | --- |
| P0 | 普通视频服务端持续同步 | 关闭浏览器后，超过 548 s 的任务仍能自动完成；重启后不重复提交 |
| P0 | 同任务防重入与终态保护 | 并发 refresh、后台轮询、启动恢复不会重复入库、扣费或覆盖成功状态 |
| P0 | 递归存储统计与清理隔离 | 统计覆盖全部媒体子目录；未知引用文件零误删 |
| P1 | 幂等增加请求指纹 | 同 key 同内容复用，不同内容返回 409；历史记录兼容 |
| P1 | 渐进拆分 `server/index.ts` | 拆分期间 HTTP 状态码、错误语义、计费取证、恢复契约不变且测试通过 |
| P1 | H3 各阶段耗时/调用次数测量 | 能量化定位阶段耗时、调用次数、修复率、回退率，再决定缓存 |
| P2 | H3 计划复用、测试分层提速、Composer 拆分 | 有量化收益；生成质量、请求参数和全量测试保持稳定 |

**专家认为被高估的点**：单文件规模和“测试串行所以慢”属于维护成本/反馈速度问题，不能直接证明性能问题；H3 优化在测量前不应先做缓存。也就是说：单文件拆分值得做但不应排在最紧急的可靠性问题之前；测试并行化也不是当前第一优先。

### 11.2 `server/index.ts` 渐进拆分顺序

每次只搬迁一个领域，**搬迁提交与行为修改提交分开**：

1. 存储扫描、路径处理、纯函数（文件夹夹具、统计结果、路径边界契约测试）。
2. 视频单次同步、后台调度（状态流转、上游调用次数、重启恢复测试）。
3. 设置、存储等只读/低风险路由（HTTP 状态码、响应结构、错误语义）。
4. 视频任务查询及恢复动作（`failureStage`、`canRetry`、`canRecheck`）。
5. H3 各优化阶段（固定样例、人物绑定、对白及语言约束）。
6. 生成提交、幂等、计费取证（并发提交、请求关联、计费证据）。
7. 启动初始化与恢复装配（启动顺序、各工作流恢复行为）。

**暂不动**：数据库迁移语义、`meta.upstream_request` 计费取证格式、ambiguous 错误下的重试规则、长视频 `payload_json` 结构、MV 表结构、启动恢复顺序。

### 11.3 普通视频后台同步的修复设计（建议）

复用 MV tick 的调度思路和 `syncVideoJob(waitUntilDone:false)` 单次查询：

```text
提交成功 / 启动恢复 / 手动 refresh / 每 15 s tick
                 ↓
        统一单任务同步入口
                 ↓
       按任务防重入（Map，进程内）+  DB 状态保护
                 ↓
   syncVideoJob(waitUntilDone:false)
                 ↓
 继续等待 / 保存结果 / 明确失败（本地等待超时≠上游失败）
```

- 恢复依据继续用 SQLite 中 `pending + request_id`；启动后继续查询原 request_id，不重新提交。
- 调度：15 s 扫描普通视频 pending/processing 任务；初始并发 2–3；长期等待/网络异常指数退避。
- 排除已由其他 worker 负责的任务（长视频 item、MV 段、内部生成）；禁止自动重提 ambiguous 任务；上游成功但下载失败时只恢复下载。
- 互斥：所有同步入口（提交后后台、tick、`/refresh`、启动恢复）共享同一 `Map<id, Promise>`。
- **防重复完成副作用**：内存互斥挡不住进程崩溃。需在落库资产时以 `request_id + asset 状态` 幂等，确认重复下载/重复保存不会新增重复资产或把 completed 改回 processing。
- 前端可逐步改为读本地任务状态，手动刷新改为触发这个统一入口。

验收场景：超长任务、浏览器关闭、并发 refresh、网络中断、下载中断、服务重启；上游提交次数始终为一次。

### 11.4 存储统计/清理的安全修复

当前漏统计约 8.78 GB（约占 `media/` 实际占用 39.5%）。专家建议统计范围与清理资格**彻底分离**，分四步：

1. 递归统计全部普通文件，跳过符号链接/目录联接；对同一快照验收占用 ≈ 实际 22.23 GB。
2. 建立“已引用 / 受保护 / 可清理 / 未知”四类互斥集合；**未知文件不进入清理集合**。
3. 补齐引用来源：人物库、refs、MV master/切片、长视频 JSON、脚本与活跃任务；仅被工作流引用的文件也要保护。
4. 清理预览 → 执行前复核 → 可恢复（隔离而非直接永久删）；扫描失败、引用解析失败、路径越界、写入中的文件一律禁止清理。

**最危险的改法**：直接递归扫描并继续仅凭 `media_assets.local_path` 判孤立——会把“统计不准”升级为“可能误删数据”。建议先只做递归统计，待引用覆盖验证后再扩大清理范围。

### 11.5 我的取舍与下一步建议

- **先做 P0 可靠性 + 存储统计**，这两项收益明确、影响面可控；再做 P1 拆分与观测。P0 都要先补/确认自动化回归测试，再动代码。
- **幂等指纹要谨慎**：同一 key 跨重试/工作流被复用的路径需要兼容老数据；可先只对新写入 key 记录 `request_hash`，旧 key 保持原语义，再评估是否对不匹配返回 409。
- **H3 先加计时/计数埋点**（分阶段 ms、调用次数、修复/回退率）再考虑计划复用；缓存必须参与素材/人物绑定/导演方法/语言等全部参数的指纹，否则可能改变生成结果。
- **单文件拆分排在可靠性与可观测性之后**，避免大规模搬迁与行为修复同时进行导致回归难定位。
- **产品流程层面**：最明显的重复劳动是“任务中心 / 长视频 / MV / 三视图”各有一套任务视图和恢复语义，以及同一生成同时在 App tick 与 Composer `waitForGeneration` 被轮询。建议先把任务状态源统一进一个本地任务模型/事件流（可由后端任务投影驱动 UI），这不要求引入外部基础设施，也能顺带消除重复轮询。
- **不建议现在做**：引入队列/Redis/多租户、全面重写前端状态管理、重写长视频或 MV 的持久化结构、并行化整个测试套件——收益/风险比不如以上 P0/P1。

**实施状态（2026-12-15）**：P0 的普通视频后台续轮询（默认 15s / 并发 2）、同 request 锁共享与终态保护、递归存储统计与清理白名单隔离已完成；P1 的幂等请求指纹（新列 `generation_requests.request_hash`，同键不同内容 409，历史 NULL 兼容）、H3 metrics 埋点（`server/optimize-metrics.ts`，落 generation meta 与长视频分段）以及 `server/index.ts` 的模块抽取（storage-scan / video-background-sync / idempotency / optimize-metrics）已完成。清理范围仍保守限定为「顶层 + app 生成命名 + 未被 media_assets 引用」，未按 §11.4 建议扩大引用来源。

**第二批（2026-12-15）**：已加 H3 计划复用（`server/h3-plan-cache.ts`，shot_plan / subject_manifest 的完整指纹进程内 LRU，命中记入 `meta_json.optimize_metrics.plan_cache`）；抽出 `server/h3-prompt-optimizer.ts`（H3 优化链）、`server/provider-settings-routes.ts`、`server/storage-service.ts`、`server/video-task-routes.ts`，并把幂等 DB 读写移入 `server/idempotency.ts`；Composer 的纯 helper 与完整分镜弹窗拆到 `src/components/composer/`。`server/index.ts` 从 13,878 降到 11,788 行，但仍未完成七步整体搬迁：`syncVideoJob` 单任务循环、视频任务恢复动作、图片/视频提交与计费取证编排、`app.listen` 启动装配/定时器仍在 index。`server/index.ts` 七步未全部完成、§11.3/§11.4 未做，详见 `docs/optimization-phase2-report.md`。
