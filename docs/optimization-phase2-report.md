# feature-flow-map §11 第二批实施报告（2026-12-15）

范围：接续 [优化实施报告](optimization-implementation-report.md) 中标记未做的三块——H3 计划复用缓存、`server/index.ts` 进一步领域拆分、`src/components/Composer.tsx` 拆分。本批不改变 HTTP 成功/错误语义，不做数据库迁移，不改计费取证字段；所有验证使用本地 mock，未调用付费上游。

## 一、H3 计划与素材清单复用

- 新增 `server/h3-plan-cache.ts`：按 `scope + key` 存缓存的内存 LRU，带条目上限（默认 128）、TTL（默认 30 分钟）、`structuredClone` 防调用方修改、命中/未命中统计与 clear；默认开关 `H3_PLAN_REUSE`（设为 `0` / `false` 关闭），`H3_PLAN_CACHE_MAX_ENTRIES`、`H3_PLAN_CACHE_TTL_MS` 调整容量与寿命。
- 缓存键是完整请求指纹的 SHA-256（`h3PlanCacheKey`，固定 cache version）：以 canonical JSON（键排序）序列化输入，包含 prompt、kind、mode、context、人物/导演/风格句/主体清单/散文语言、送给 Chat 的全部 messages、temperature、maxTokens 和 chat 路由指纹（providerId、baseUrl、modelId、chatEndpoint、当前绑定 model；不含 API key）。键的任何部分变化都会 miss。
- 接入两处（原逻辑现在位于 `server/h3-prompt-optimizer.ts`）：
  - `requestH3ShotPlan` 的 `shot_plan`：命中直接返回缓存计划；只有非空 plan 才写入。
  - `requestH3SubjectManifest` 的 Chat 提取路径 `subject_manifest`：仅当 `output.manifest` 存在且没有本地化失败告警（`warning == null`）时写入，失败/降级结果不会污染缓存。
- 每次查找记录 `meta_json.optimize_metrics.plan_cache: [{ name: 'shot_plan' | 'subject_manifest', hit }]`（`server/optimize-metrics.ts` 与长视频 payload 类型同步）。缓存只在当前进程内有效，重启后从空开始；不改变确定性路径，也不缓存 writer 正文。
- 证据：`tests/h3-plan-cache.test.ts` 覆盖规范化键/范围隔离、克隆、LRU/TTL、开关关闭、clear；新增集成用例“同输入的 H3 请求复用素材清单与分镜计划，不再重复调用对应的 Chat”验证同一请求第二次提交时 `plan_cache` 两项均为 hit、binder 与分镜师 Chat 各只调用 1 次，而两次生成仍各自创建（不会把整次生成误当幂等复用）。

## 二、`server/index.ts` 进一步拆分（部分完成）

`server/index.ts` 本轮从 13,878 行降到 11,788 行（约 -15%）；新增/扩充的模块：

- `server/h3-prompt-optimizer.ts`（1,564 行）：整块抽出 H3 提示词优化链——`cleanOptimizedPrompt`、标签/导演指令/时间轴校验、`recoverReferenceLabels`、`requestChatOptimizedPrompt`（流式与非流式回退、拒答/截断重试）、shot plan、subject manifest、写手、语言/人物/格式修复与 `optimizePromptForMedia` 包装。通过 `createH3PromptOptimizer({ capabilityRuntime, capabilityClients, chatMonitor, getBoundModel, minimaxH3ContextClient })` 注入运行时状态；其余纯 helper、校验器与指标模块直接 import。`index.ts` 只用解构出的五个函数和 `PromptOptimizeMode`/`ChatUserContent` 类型、`PROMPT_OPTIMIZE_MODES`。
- `server/provider-settings-routes.ts`（716 行）：`/api/settings`、AutoDL 工作流选项、`/api/providers` CRUD、绑定/测试等设置路由及 `parseProviderInput` 等私有 helper；通过依赖对象注入 runtime、DB、健康缓存写入等，路由行为不变。
- `server/storage-service.ts`（119 行）：递归存储统计缓存、`safeMediaPath`、清理候选与确认清理逻辑，供 `/api/storage`、`/api/storage/cleanup` 与 health 调用。
- `server/video-task-routes.ts`（68 行）：普通视频与人物三视图视频的四条只读任务查询路由，错误码与响应形状保持原样。
- `server/idempotency.ts` 扩充（106 行）：新增 `createGenerationIdempotencyStore` 与 `readIdempotencyKey`，把 `generation_requests` 的查询/冲突判定/写入从 index 移入；保留“历史 `request_hash` 为 NULL 仍可复放、同键不同指纹返回 409 `IDEMPOTENCY_KEY_REUSED`、`INSERT OR IGNORE` 不移动已有键”的语义。
- 第一批已有的 `storage-scan.ts`、`video-background-sync.ts`、`optimize-metrics.ts`、`h3-plan-cache.ts` 继续使用。

**仍未整体完成**：§11.2 七步没有全部搬完。还在 `server/index.ts` 的主要有：普通视频单任务 `syncVideoJob` 的完整等待/下载循环；视频任务 retry/recheck/重新提交等恢复动作（只读查询已搬）；图片/视频 `createGeneration` 提交、计费取证与 asset 落盘编排（幂等 DB 访问已搬）；`app.listen` 前的初始化/恢复装配与常驻定时器启动；部分生成路由处理体。没有改坏这些路径，但它们是后续拆分工作。

## 三、`Composer.tsx` 拆分

- 新增 `src/components/composer/composer-utils.ts`（400 行）：创作栏类型（`SubmitIntent`、`ComposerProps` 等）、时长/比例常量、`clampVideoDuration`、图片/视频尺寸探测、参考帧抽取、比例缓存和 `assetUrl` 等纯 helper，原样从组件抽出。
- 新增 `src/components/composer/StoryboardModal.tsx`（326 行）：完整分镜弹窗——portal 挂载到 `document.body`、backdrop/header、素材来源切换、视频/图片输入、分镜计划编辑与图片预览、提示词复制/应用和关闭逻辑。DOM 结构、className、文案与事件处理保持原样；Composer 的状态通过一个带类型的 `StoryboardModalState` 对象传入，条件渲染仍是 `showStoryboardModal && ...`。
- `Composer.tsx` 从 3,691 行降到 3,244 行（-447 行，约 -12%），并继续 re-export `ImageReplayInput`/`VideoReplayInput` 以保持 `DetailView` 的既有 import 路径；未新增或改动任何界面文案。

## 验证

- `npx tsc -b --pretty false`：通过。
- `npx oxlint`（Composer、composer 模块、index 与本批 server 模块）：0 warnings / 0 errors。
- `npx tsx --test tests/idempotency.test.ts tests/h3-plan-cache.test.ts tests/optimize-metrics.test.ts`：13/13 通过。
- `tests/h3-prompt-language.integration.test.ts` 新增缓存复用用例：通过（详见下方整组结果）。
- 本批最终整组验证结果见文末“最终验证”。

## 边界与后续

- 本批没有做 §11.3 的跨进程 DB 幂等锁，也没有扩大 §11.4 的孤立文件引用来源检查；H3 修复率/回退率目前仍只有现有 `optimize_metrics` 的阶段与 Chat 调用计数，没有新增显式百分比字段。
- H3 缓存是进程内 LRU，不是持久缓存；同进程内命中可省去 Chat 调用，重启或多实例不会共享。若后续需要跨进程复用，应另行评估持久化与容量。
- 七步拆分尚未完成的清单见上一节，不能把本报告当作“index.ts 七步全部完成”的证明。

## 最终验证

- `npx tsc -b --pretty false`：通过；`npm run build`：通过（tsc -b + vite build，`dist` 生成成功，仅剩既有 chunk 大小提示）。
- `npx oxlint`：本批 server 模块与 Composer/composer 模块均为 0 warnings / 0 errors。
- 单元测试：`tests/h3-plan-cache.test.ts`、`tests/optimize-metrics.test.ts`、`tests/idempotency.test.ts` 共 13/13 通过。
- 集成测试（7 个文件：`h3-prompt-language`、`h3-chat-truncation`、`h3-chat-refusal`、`long-video-h3-optimize`、`autodl-h3-character-optimize`、`chat-think-tags`、`server.integration`）共 59 项，57 通过 / 2 失败。2 条失败是同一个既有用例：`autodl-h3-character-optimize.integration.test.ts` 的 “MV English production brief reaches the video gateway unchanged without generic H3 rewriting”（含其父 suite 汇总项）——夹具 `acting: 'Character1 follows the existing vocals in Audio1; Character2 never sings.'` 命中既有 `VOCAL_CLAIM_PATTERN`，`progress.md` 2026-12-03 条目已记录同一失败，本批没有改该规则或夹具。其余 H3 语言、缓存复用、截断/拒答、长视频 H3、AutoDL 人物优化、Chat 思考分流与服务端 44 项集成（含 metrics 落盘、幂等 409、存储隔离）全部通过。
- 缓存注入到优化器后，定向重跑缓存复用集成用例：1/1 通过（第二次提交 `plan_cache` 两项 hit，对应 Chat 不重复调用）。
- 未调用付费上游；没有重跑全量 `npm test`/`test:integration` 和两个已知图片集成漂移用例。
