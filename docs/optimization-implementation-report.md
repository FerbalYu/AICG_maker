# feature-flow-map §11 优化实施报告（2026-12-15）

> 第一批记录（历史原文）。其中“未做”的 H3 计划复用、Composer 拆分与 `server/index.ts` 进一步拆分已在同日第二批完成/推进，见 [第二批实施报告](optimization-phase2-report.md)；`index.ts` 七步拆分仍有部分代码留在原文件，第二批报告如实列出。

范围：按 `docs/feature-flow-map.md` §11 的优先级落地 P0、P1 的可交付项，并在 P2 中完成测试分层。没有重跑付费上游，也没有改动计费取证字段、ambiguous 重试规则或启动恢复顺序。

## 已完成

### P0-1 普通视频服务端持续同步

- 新增 `server/video-background-sync.ts`：`createVideoBackgroundSync` 默认每 15 秒扫描待同步的普通视频 asset，最多并发 2 个；单个 tick 单飞，失败按指数退避（上限 5 分钟），成功后清除失败记录；`start()` 的定时器 `unref()`。
- `server/index.ts` 增加 `listPendingVideoSyncTasks()`，只选 `media_assets.kind='video' AND status='pending'` 且 generation 仍为 `processing` 的普通任务，排除长视频、MV 与人物三视图视频（它们有各自驱动者）。调度器放在 `app.listen` 的启动恢复之后。
- 调度器只轮询/下载已有 `request_id`，不提交、不自动重试失败任务、不恢复 `failed` 任务。
- 可通过 `VIDEO_BACKGROUND_SYNC_INTERVAL_MS`、`VIDEO_BACKGROUND_SYNC_CONCURRENCY` 调整；`VIDEO_SYNC_INTERVAL_MS` / `VIDEO_SYNC_MAX_ATTEMPTS` 只影响单次等待循环，默认值不变（90 × 3 秒）。

### P0-2 同任务防重入与终态保护

- `syncVideoJob` 的进程内锁键从 generation + assetId 改为 `generationId:requestId`：刷新、后台调度、启动恢复、人物视频等入口拿到同一上游任务号时共享同一把锁，不会并发重复轮询/下载。
- 后台调度只筛 `pending` 且 generation 为 `processing` 的行，完成/失败终态不在候选集；终态后重复 `refresh` 不会新增上游提交。
- 集成测试验证：前台等待循环只允许 1 次尝试时，后台调度仍在无浏览器刷新下把任务推进到 `completed`；同一任务只提交上游 1 次；连续 refresh 后状态仍为 `completed` 且提交次数不变。

### P0-3 递归存储统计与清理隔离

- 新增 `server/storage-scan.ts`：`scanMediaTree` 迭代遍历整个 `MEDIA_DIR` 子目录，跳过符号链接/目录联接，只累加常规文件；不存在的根返回空统计。
- `calculateStorageStats()` 的 `mediaBytes` / `mediaFiles` 改为全树统计（此前只统计顶层，实测原数据顶层 13.45 GB，全树 22.23 GB）。数据库/API 返回结构不变。
- 清理候选只接受**顶层**、名称符合本应用生成产物规则（`image|video|audio|file-<generation>-<index>-<timestamp>...`，兼容旧版本和 `.mp4.post.mp4` 变体）、且不被任何 `media_assets.local_path` 引用的文件。清理执行前再次用 `isCleanableOrphanName(filename)` 校验；未知命名、手工文件、嵌套目录（`refs/`、`long-video/` 等）既不列出也不删除。历史 `media_assets` 引用集合仍参与判断，因此被引用但已移入子目录的文件不会被误删。

### P1-1 幂等请求指纹

- 新增 `server/idempotency.ts`：递归规范化 JSON（对象键排序、丢弃 undefined、BigInt 转字符串），并在任意层级剔除传输字段 `idempotencyKey`、`rateLimitKey`、`idempotencyFingerprint`，以 SHA-256 作为请求内容指纹。
- `generation_requests` 新增 `request_hash TEXT` 列（建表 + 旧库 `ALTER TABLE ADD COLUMN` 迁移）。同键同内容复放原 generation；同键不同内容返回 `409 IDEMPOTENCY_KEY_REUSED`，不会静默复用旧任务。`request_hash` 为 NULL 的历史记录保持旧行为。
- 已接入图片生成、普通视频生成，以及人物三视图视频（在调用 Chat 之前按 `{profile_id, turnaround_engine}` 稳定指纹判重，避免重放时重复调用模型）。重复提交成功的幂等结果也会补写指纹。

### P1-2 `server/index.ts` 低风险拆分（部分完成）

本轮把新增或有清晰边界的逻辑抽成模块，未改动既有调用顺序与 API：

- `server/storage-scan.ts`：存储递归扫描、孤立候选分类与命名白名单。
- `server/video-background-sync.ts`：普通视频续轮询调度器（依赖注入 listPending/sync）。
- `server/idempotency.ts`：规范化 JSON 与请求指纹。
- `server/optimize-metrics.ts`：`AsyncLocalStorage` 驱动的 H3 阶段耗时/调用观测。

`server/index.ts` 仍保留既有的大型路由/任务编排代码，未执行 §11 所列的七步整体搬迁。

### P1-3 H3 优化观测

- 新增 `server/optimize-metrics.ts`：`withOptimizeMetrics` 收集总耗时 `duration_ms`、各阶段 `stages[{name,duration_ms}]`、每次 Chat 调用的 `chat_calls[{label,duration_ms,ok}]`，并发请求通过 `AsyncLocalStorage` 隔离；无上下文时记录函数无副作用。
- `optimizePromptForMedia` 外包 metrics 收集，内部各阶段（`h3_context_ir`、`subject_manifest`、`shot_plan`、`writer`、`reference_recovery`、`language_guard`、`legacy_chat` 等）用 `withOptimizeStage` 计时；`requestChatOptimizedPrompt` 的每次 Chat（含拒绝/截断后的重试）记录调用次数、耗时与成功/失败。
- 图片/视频生成的 `meta_json` 写入 `optimize_metrics` 与 `optimize_reverted`；长视频分段 payload 写入 `optimizeMetrics`（以及 h3Optimize 返回值中的 `metrics`）；`POST /api/optimize-prompt` 的返回体带 `metrics`。先测量数据，没有在本轮施加计划复用/缓存。

### P2 测试分层（部分完成）

- 新增 `scripts/run-test-tier.mjs`：按文件名自动区分 `tests/*.test.ts` 与 `tests/*.integration.test.ts`，无需维护第二份手工清单。
- `package.json` 新增 `test:unit`（非集成测试）与 `test:integration`（集成测试）；`test` 保留原有全量显式清单与串行顺序，并在开头加入本轮 4 个模块测试文件。
- 本轮未做 H3 计划复用缓存和 `src/components/Composer.tsx` 拆分：前者应先依据本轮耗时观测决定缓存哪一步；后者是较大的前端重构，超出本轮最小改动边界。

## 改动文件

新增：

- `server/storage-scan.ts`
- `server/video-background-sync.ts`
- `server/idempotency.ts`
- `server/optimize-metrics.ts`
- `scripts/run-test-tier.mjs`
- `tests/storage-scan.test.ts`
- `tests/video-background-sync.test.ts`
- `tests/idempotency.test.ts`
- `tests/optimize-metrics.test.ts`
- `docs/optimization-implementation-report.md`（本文件）

修改：

- `server/index.ts`：调度器、递归存储、隔离清理、幂等指纹/迁移、H3 metrics 包装与落盘、请求锁键。
- `server/long-video-jobs.ts`、`shared/long-video.ts`：长视频分段 `optimizeMetrics` 留档。
- `tests/server.integration.test.ts`：mock 增加后台视频任务；新增幂等 409、H3 metrics 返回/落盘、递归存储隔离、视频无浏览器后台续轮询 4 组用例。
- `package.json`：`test:unit`、`test:integration`，并把新模块测试加入 `test` 清单。
- `docs/api.md`、`docs/data-model.md`、`docs/architecture.md`、`docs/testing.md`、`.env.example`。
- `progress.md`：本轮切片记录。

## 实际验证（2026-12-15，本机 Windows）

| 命令 | 结果 |
|---|---|
| `npx tsc -b --pretty false` | 退出码 0，无类型错误 |
| `npx oxlint server/storage-scan.ts server/idempotency.ts server/optimize-metrics.ts server/video-background-sync.ts scripts/run-test-tier.mjs tests/storage-scan.test.ts tests/video-background-sync.test.ts tests/idempotency.test.ts tests/optimize-metrics.test.ts` | 0 warnings / 0 errors（9 files） |
| `npx tsx --test tests/storage-scan.test.ts tests/video-background-sync.test.ts` | 7/7 通过 |
| `npx tsx --test tests/idempotency.test.ts tests/optimize-metrics.test.ts` | 6/6 通过 |
| `npx tsx --test --test-concurrency=1 tests/server.integration.test.ts` | **44/44 通过**，duration ≈29.1s；包含新增的 3 个主套件子测与 1 个独立后台视频测试（后者单独运行 1/1 通过，≈2.4s） |
| `npm run test:unit` | **654/655 通过**，duration ≈80.4s；失败 1 条为既有问题，见下 |

既有失败（未由本轮引入、未顺手修改）：

- `tests/directing-method.test.ts:79`：「`kenji_tanigaki directive should remain compact`」，该 preset 的 directive 长度 6018 字符超过测试上限 6000；`progress.md` 在此前多个日期已记载同一条失败，且本轮未改动 `server/directing-method.ts` 或 catalog。
- 既往已知的 `tests/local-qwen-image.integration.test.ts` 与 `tests/openai-image.integration.test.ts` 断言漂移不属于本次改动范围；本轮未重跑这两个文件，`npm test` 全量亦未重跑。

本轮没有执行付费上游调用；所有集成验证使用临时 SQLite、临时媒体目录、mock 上游与真实本地 ffmpeg 夹具（仅既有视频测试使用）。

## 未完成 / 刻意不做

1. `server/index.ts` 的整体七步搬迁只完成了「把新增逻辑抽成独立模块」这一步；现有视频单次同步、路由、任务查询等仍留在 `index.ts`。
2. P2 的 H3 计划复用/缓存、Composer 拆分未做，原因见上；本轮交付的是后续优化所需的观测数据。
3. 幂等指纹的兼容边界：旧库中 `request_hash IS NULL` 的幂等记录仍只按 key 复用，不能用新指纹约束历史请求；这是为不破坏已发出请求的幂等语义而保留的行为。
4. 后台调度进程内运行：进程退出后调度停止，但原有启动恢复逻辑会继续处理已保存 `request_id` 的 pending 任务；没有改变这一恢复顺序与 ambiguous 提交规则。
