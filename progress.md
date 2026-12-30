# 项目进度

## 2026-12-30：接入 AutoDL 动作优化版 INT8（minimax_h3_adl_int8_action）+ 更新 AutoDL 令牌

- **来源**：用户给了新工作流页面 `https://autodl.art/large-model/comfyui/minimax_h3_adl_int8_action` 和新令牌。按 `GET /api/v1/comfyui/workflows/minimax_h3_adl_int8_action` 的 `input_rules` 接入：名称「H3极速生视频(动作优化版)」，官方 INT8 非剪枝版权重；`prompt` 必填 1–15000、`duration` 1–15 默认 5、`resolution` 为 480p / 768p 的横竖与 1:1（默认 768p竖）、`ref_image_0..8`（`ref_image_0` 必填）、`ref_audio_0..2`（MP3/WAV/FLAC）、`seed` 0–999999999999999；提交路径就是 `/api/v1/comfyui/comfyui_workflow/minimax_h3_adl_int8_action`。
- **改动**：`shared/autodl-workflows.ts` 增加 `AUTODL_ACTION_INT8_WORKFLOW` 与生成栏目录项「动作优化 INT8」（`supportsSquare: true`、`supportsSeed: true`、`resolutionTiers: ['480p','768p']`）；`server/adapters.ts` 把新 id 加进内置目录与 `AUTODL_H3_MULTI_IMAGE_WORKFLOWS`，复用标准多图多音频提交分支（无参考图时 `ref_image_0` 用官方 blank PNG 占位），并把提示词上限改为按选中工作流判定：动作优化版 15000，其余仍 20000，超限返回 400 `AUTODL_PROMPT_TOO_LONG`。
- **令牌与目录**：通过 `PATCH /api/providers/12` 将 AutoDL.Art 的 `api_key` 更新为新令牌（脱敏 `zG6•••jKSC`），随后 `POST /api/providers/12/test` 探测 `available`，`lastModels` 刷新为 11 条并包含新工作流；未改当前 video 绑定（仍为 `minimax_h3_zm_nono`），在创作栏「模型」下拉即可单次切到新工作流。随后用户要求还原令牌，已通过 `PATCH /api/providers/12` 恢复原令牌（脱敏 `KyN•••ENlU`），设置读回确认。
- **验证（零付费）**：`tests/adapters.test.ts` 62 项全过（含新用例：多图多音 + 1:1 字段、无参考图 blank 占位、15000 放行 / 15001 拦截且其他工作流仍 20000）；新集成 `tests/autodl-adl-action.integration.test.ts`（真子进程 server + 真 SQLite + mock 上游）通过：目录可见、方形 2 图 1 音提交命中新路径且字段正确、纯文本走同一路径、超长提示词 / 16 秒 / 10 图 / 4 音全部 400 且上游 create 计数不变；`tsc --noEmit`（server/app）与改动文件 oxlint 干净；真实 Chromium `output/playwright/verify-adl-action-ui.mjs` 断言创作栏出现新选项、时长 1–15 秒、480p/768p 与「1:1 正方形」，截图 `output/playwright/adl-action-composer.png`。未发起真实付费生成（新工作流的真实任务由用户后续按需提交）。

## 2026-12-17（方向对齐）：从视频创建人物接入剪辑器式关键帧选择页

- **反馈**：上一轮把关键帧改成了独立 `#/keyframes` 导出页，但用户截图红框指出的真实用途是「从视频创建人物」里挑选建档参考帧（原先是 380px 右栏里的两列候选帧勾选网格），随后又追问“点哪里选关键帧”。因此把剪辑器式选帧接回人物建档流程，并把添加动作放回播放头上。
- **前端改动**：`src/components/KeyframePickerView.tsx` + `.css` 支持可选 `selection` 建档模式：外部本地视频自动载入，候选帧画成空心菱形（点击即加入），播放头上方为随 `currentTime` 移动的琥珀色「添加关键帧」胶囊（覆盖全局 `button:not(:disabled):active` 缩放，保留居中位移；位于已选帧时变为禁用的「已添加关键帧」），双击轨道仍可取帧；建档模式最多 12 帧，隐藏更换视频/单帧下载/ZIP 导出，主按钮为「用选中的 N 帧建档」，已选卡片可定位/移除/清空，失败在页内提示且不清空。`src/components/CharacterPicker.tsx` + `.css`：保留原「提取候选帧」与「让模型自动选帧」，抽完候选帧后自动以顶层 `.cp-frame-dialog` 全屏打开编辑器；选中时间实时回传，返回建档后表单摘要保留已选数量/候选数并可继续选择；修改抽帧数、换视频、重新提取或建档成功才卸载并清空。独立导出页完整保留，验证脚本仍通过。
- **后端与 API**：`POST /api/character-profiles/from-video` 新增 `frame_times`（1–12 个 0–86400 的有限秒数，去重升序），与旧 `frames` 互斥；`server/video-observation.ts` 的 `planSamplePoints`/`observeVideo` 新增 `exactSampleAt`，只抽用户指定时刻、不补首尾或均匀点，`kept` 为全部手选帧。非法/冲突输入在调用模型前以 400 拦下；旧 `frames` 与自动选帧路径不变。`src/api.ts`、`docs/api.md`、`docs/architecture.md`、`docs/character-profiles.md` 同步。
- **验证**：`tests/character-video.integration.test.ts` 新增「按手选时间点重抽关键帧建档」通过：重复时间去重、只抽用户点（含只选 1 帧不补齐）、`kept` 覆盖模型 `keep`、模型只看到所选帧、非法时间/冲突在模型调用前 400、临时目录清空；视频转人物原型 3 个测试全过。真实 Chromium `output/playwright/verify-character-keyframes.cjs`（1440×900，上传与 `/frames` 走真实本地后端与 ffmpeg，最终 `/from-video` 用响应桩避免付费）59 项通过：自动打开建档选择页、播放头胶囊居中偏差 0px 且可点、点击/空心候选/双击三种加法、时间升序与卡片定位/移除/清空、返回重用保留、失败保留并重试成功、两次提交体均为 `frame_times` 升序三项且不含 `frames`、无页面异常/额外付费请求；Vite 热更新后截图 `output/playwright/character-keyframe-picker.png`（另存 `-reopened.png`、`-error.png`）目检通过。独立页 `verify-keyframes.cjs` 全通过（114.3MB 本地解码、ZIP 导出与全部交互），`npm run build`、`npx tsc -b`、`npm run lint` 0 errors、`tests/keyframe-export.test.ts` 3/3。

## 2026-12-17（界面迭代）：关键帧选择页改成剪辑器式布局

- **反馈**：用户给了剪辑软件截图（上方播放器、下方带胶片缩略图的视频轨、播放头贯穿时间轴、在轨道对应位置「添加关键帧」），说明想要的是这种关键帧选择页；上一版把已选帧放在常驻右栏，视频轴被压窄且添加动作在播放栏，不像剪辑器。
- **改动**（`src/components/KeyframePickerView.tsx` + `.css`）：改为单列全宽——顶部居中预览面板（同面板内播放/暂停、±0.1 秒、等宽时间码），下方全宽视频轴；Canvas 重绘为一条连续圆角胶片轨道（最多 16 格缩略帧、细格隔线），白色播放头贯穿刻度尺与轨道，已选关键帧用暖琥珀菱形 + 竖线钉在轨道上缘，当前时间命中时菱形放大高亮。原播放栏的取帧按钮移到视频轴面板右侧，文案「添加关键帧 ⟶ 正在取帧 ⟶ 已添加关键帧」，并支持双击视频轴在点击时间直接取帧；「已选关键帧」移到最下方横向胶片条，卡片轻量紧凑（缩略图/编号/时间码/分辨率/下载/移除），条带头部保留清空、导出状态和唯一实心主按钮「导出 ZIP（n 帧）」。空态、错误、缩略帧不可用、资源释放等既有行为保持不变。
- **验证**：真实 Chromium（Playwright，1440×900）`output/playwright/verify-keyframes.cjs` 全通过：114.3MB 本地大视频解码并生成时间轴缩略帧；1440×900 无横/纵溢出、Canvas 1358×156、时间轴宽 1384 大于居中预览宽 1080；点击/拖动/键盘/播放、乱序选帧按时间升序显示在下方同一条横向条带、点卡片定位、移除、清空、双击视频轴在 00:01.798 添加关键帧、按钮取帧、单帧 PNG、ZIP 导出、非视频提示与关闭，全程零上传/零变更请求、零 console/pageerror。解压 ZIP 校验 3 张 1280×720 PNG 与 `keyframes.json` 的时间/文件名/字节数一致；`npx tsc -b`、`npm run build`、`oxlint` 0 警告、`tests/keyframe-export.test.ts` 3/3。截图更新为 `output/playwright/keyframe-picker.png`。UI 依据：项目现有暗色工作台 token + UI Design Baseline（当前焦点集中在预览与视频轴、空态/错误给下一步、次要说明收进 info 弹层）；暖琥珀作为画面上的关键帧语义标记，不新增说明性 helper 段落。

## 2026-12-17（后续）：视频上传默认不再限制 100MB

- **背景**：人物原型「从视频创建」选择超过 100MB 的视频时提示「视频超过 100MB 上限」。用户确认不应限制视频体积；旧的 `VIDEO_REVERSE_MAX_SOURCE_BYTES` 默认 100MB 同时卡住上传、vchat 本地媒体复用、人物视频建档与视频反推。
- **改动**（`server/index.ts`）：`POST /api/vchat/uploads` 改为 `pipeline` 流式落盘——边收边写 `media/refs/.incoming-*.part` 并同步算 sha256，取头部字节嗅探容器扩展名，收完原子改名到内容寻址的 `media/refs/<sha256>.<ext>`，不再 `Buffer.concat` 整段视频；异常/中断清理临时文件，client abort 仍返回 `VCHAT_UPLOAD_INTERRUPTED`。`VIDEO_REVERSE_MAX_SOURCE_BYTES` 默认改为 `0`（不限制），只有运维显式配置正数才作为可选上限；所有检查统一走 `videoSourceTooLarge`，本地文件复用（`getVchatVideoFile`、`resolveVideoReverseSource`）与远程下载不再受 100MB 限制。上传成功响应仍返回原 `url`、`sha256`、`bytes`、`probe`、`audio`，调用方无需修改。
- **验证**：真实 Chromium 走人物原型 UI：`#/characters` →「从视频创建」→ 选择 119,828,096 字节（114.3 MB）真实 MP4 →「提取候选帧」，约 10.1 秒抽出 6 帧、状态显示「已抽取 6 张候选帧」，无错误提示、无 pageerror（截图 `output/playwright/character-video-114mb.png`）。同一文件经前端 `uploadVchatVideo` 上传约 0.9 秒返回 `bytes=119828096`、`probe.hasVideo=true`、1344×768 / 218.25s，sha256 与源文件一致；上传后的 `/media/refs/...` 交给 `/api/character-profiles/from-video/frames` 成功返回 3 张候选帧（7.4 秒）。测试产生的临时 ref 文件已删除，无残留 `.incoming-*` 分片。`npx tsc -b`、改动文件 `oxlint` 与相关单测通过。

## 2026-12-17：视频上传超限 413 修复 + 本地 Canvas 关键帧选择页

- **根因**：`POST /api/vchat/uploads` 的 `express.raw` 默认上限 100MB；超限时 `raw-body` 在中间件层抛 `PayloadTooLargeError`，路由内 `try/catch` 到不了，Express 默认错误页输出 HTML 和堆栈。并且 `body-parser` 出错后会先 dump 完剩余请求体才 `next(err)`，真实大视频要等上传结束才收到 413；前端 `parseJson` 把 HTML 当 JSON 解析，提示失真。
- **改动**：`server/index.ts` 的视频上传改用 `readVchatUploadBody` 自行收流，声明长度或累计字节一超上限即刻返回 `413` JSON（`VCHAT_VIDEO_TOO_LARGE` / `视频超过 100MB 上限`）；响应后 `req.resume()` 丢弃剩余请求体、不提前断连（实测提前 `Connection: close` 会让 Chromium fetch 只报 `Failed to fetch`）；末尾补 4 参错误中间件兜底其他 body-parser 413（`REQUEST_BODY_TOO_LARGE` / 视频上传专用码），不再打印 HTML 堆栈。`VideoChatPanel` 超限提示按钮改为「本地选帧」，直接进 `#/keyframes`。
- **新页面**：`src/components/KeyframePickerView.tsx` + `.css`，`App.tsx` 注册 `#/keyframes` 与工作区导航「关键帧」。纯本地 `File → object URL → <video>`，零上传/零模型调用；Canvas 视频轴（DPR、ResizeObserver、离屏视频串行 seek 抽缩略帧、刻度、悬停时间、琥珀色已选标记、播放头、`role=slider` + 键盘控制），点击/拖动定位，±0.1 秒微调，空格播放/暂停；暂停定位后按原始分辨率抓 PNG，右栏按时间排序编号 `K01…`，支持定位、单张下载、移除、清空；导出 ZIP 含 `NN_mm-ss.mmm.png` 与 `keyframes.json`，ZIP 名 `<视频名>-keyframes.zip`。`shared/keyframe-export.ts` 提供 CRC32、时间码/文件名和 store ZIP；所有 object URL 在移除/清空/更换/卸载时释放。界面依据：沿用项目现有暗色工作台 token（背景 `#070708`、面板 `#101116`、描边、`accent #a9bdf2`），已选标记暖琥珀 `#f2c777` 是本页新增语义色，按 UI Design Baseline 一个主任务一个主按钮、整页长流程、错误可恢复、空态给下一步；次要操作说明收进右上角 info 弹层，无永久 helper 段落；已在真实 1440×900 界面截图核看排版和对比。
- **验证**：`npx tsc -b`、`npm run build`、改动文件 `oxlint` 0 警告；`tests/keyframe-export.test.ts` 3/3（CRC32 标准向量、UTF-8 ZIP 头/中央目录/EOCD）。真实 Chromium（Playwright，1440×900）完整链路：119.8MB（页面显示 114.3 MB）真实 MP4 本地解码为 1344×768 / 218.25s，时间轴缩略帧就绪；换 6s 合成片后 Canvas 点击/拖动/键盘/播放、三次乱序选帧排序为 K01–K03、点卡片定位、删除、清空、单张 PNG、ZIP 导出、非视频文件提示均通过；全程零上传/零变更请求、零 console/page error、无横向/纵向溢出。解压 ZIP 用 Node 核对 3 张 1280×720 有效 PNG（签名/字节数/清单时间/尺寸/顺序一致）。超限上传：真实 Chromium 中 `uploadVchatVideo(101MB 文件)` 约 0.6s 收到 `413`，错误码 `VCHAT_VIDEO_TOO_LARGE`、消息「视频超过 100MB 上限」（不再是 `Failed to fetch`/HTML）；从画廊工作区导航点「关键帧」进入及「← 素材库」返回也实测通过。验证截图、ZIP 与 `verification-report.json` 存于 `output/playwright/`。

## 2026-12-15：修复订阅型 Chat 被误判导致视频三视图不可用

- **现象**：人物原型三视图下拉里两个视频选项显示 `（不可用）`，`/api/character-profiles/turnaround-engines` 给出的原因是「请先配置视频 Chat 供应商密钥」；但当前 Chat 绑定是 Grok（订阅）（`configured:true`、无 API key），视频绑定是已配置的 AutoDL H3。
- **根因**：`server/index.ts` 的 `videoTurnaroundOptions` 直接检查 `!video.apiKey || !capabilityRuntime.chat.apiKey`；订阅型 Chat 用 CLI session token，没有 `apiKey`，被误判。`toPublicBinding` 已正确把 `grok-subscription` 视为已配置（`configured`）。
- **修复**：两处可用性改为 `toPublicBinding(video).configured` / `toPublicBinding(capabilityRuntime.chat).configured`；通用缺配置提示改为「请先配置视频与 Chat 供应商」。补集成回归：在真实视频三视图测试里把 Chat 绑到无 key 的 Grok 订阅供应源，两个视频引擎仍 `available:true` 且无 `unavailable_reason`。文档同步 `docs/character-profiles.md` / `docs/api.md`。
- **验证**：`npx tsc -b` 通过、改动文件 oxlint 0 警告；`tests/character-video.integration.test.ts` 的「新增视频三视图」**1/1 通过**（59.8s）；运行中的 `:3001` 已经热重载，API 返回两项 `available:true`。刷新页面后下拉即恢复正常。

## 2026-12-15（第二批）：H3 计划复用、index 领域拆分与 Composer 拆分

- **H3 计划复用**：新增 `server/h3-plan-cache.ts`（scope+key 的内存 LRU，默认 128 条 / TTL 30 分钟，克隆隔离，`H3_PLAN_REUSE=0/false` 可关）。`requestH3ShotPlan` 与 `requestH3SubjectManifest` 的 Chat 路径按 canonical JSON + SHA-256 指纹复用；指纹含 prompt/kind/mode/context/人物/导演/风格句/主体清单/散文语言/全部 messages/temperature/maxTokens/chat 路由（providerId、baseUrl、modelId、chatEndpoint、绑定 model，不含 key）。只缓存非空 plan 和无本地化告警的 manifest；`meta_json.optimize_metrics.plan_cache` 与长视频分段 `optimizeMetrics.plan_cache` 记录 `{name,hit}`。单测 5/5，集成用例验证同输入第二次提交 `shot_plan`/`subject_manifest` 均 hit，binder 与分镜师 Chat 各只调用 1 次。
- **index 继续拆分**：`server/index.ts` 13,878 → 11,788 行。新抽出 `server/h3-prompt-optimizer.ts`（1,564 行，整条 H3 优化链，含 `requestChatOptimizedPrompt`、shot plan/manifest、写手、参考标签恢复、语言/人物/格式修复、`optimizePromptForMedia`）、`server/provider-settings-routes.ts`（716 行，设置/供应源/绑定路由）、`server/storage-service.ts`（119 行，统计/安全路径/清理）、`server/video-task-routes.ts`（68 行，只读任务路由）；`server/idempotency.ts` 新增幂等 store 与 header 校验，生成提交里的 DB 查询/写入改为调用 store。**未全做完**：`syncVideoJob` 等待循环、视频 retry/recheck/恢复动作、图片/视频提交与计费取证编排、`app.listen` 初始化/恢复/定时器仍在 index（详见第二阶段报告）。
- **Composer 拆分**：新增 `src/components/composer/composer-utils.ts`（400 行，类型与纯 helper）和 `StoryboardModal.tsx`（326 行，完整分镜弹窗，DOM/className/文案不变，state 对象整体传入）；`Composer.tsx` 3,691 → 3,244 行，保留 `ImageReplayInput`/`VideoReplayInput` re-export。
- **验证**：`npx tsc -b` 通过；`npm run build` 通过；本批 server/Composer 文件 oxlint 0 警告；`h3-plan-cache`/`optimize-metrics`/`idempotency` 单测 13/13；H3/长视频/Chat 思考/服务端 7 个集成文件 57/59，2 条失败都来自既有 MV English production brief fixture（`vocals` 命中既有 `VOCAL_CLAIM_PATTERN`，见 2026-12-03 记录），本批未改该规则；缓存注入后定向重跑缓存复用用例 1/1。未重跑全量集成/两个已知图片漂移用例，未调用付费上游。详情见 `docs/optimization-phase2-report.md`。

## 2026-12-15：落地 feature-flow-map §11：后台视频续轮询、递归存储隔离、幂等指纹、H3 观测与测试分层

- **P0（普通视频续同步）**：新增 `server/video-background-sync.ts`，`index.ts` 在 `app.listen` 启动恢复之后启动调度器：默认每 15 秒扫 `processing` generation 的 pending 视频 asset，并发 2，失败指数退避（上限 5 分钟）；只轮询/下载已有 `request_id`，不提交、不自动重试 `failed`，排除长视频/MV/人物三视图（有各自驱动者）。`syncVideoJob` 的进程内锁键改为 `generation:requestId`，刷新/恢复/调度/人物视频复用同一上游任务时不再并发重复轮询下载。新增集成测试：前台等待只给 1 次尝试时，任务在无浏览器 refresh 下仍完成，上游只提交 1 次，完成后重复 refresh 不改终态。
- **P0（存储）**：新增 `server/storage-scan.ts`。`calculateStorageStats` 递归统计整个 `MEDIA_DIR`（跳过 symlink/junction；原数据顶层 13.45GB → 全树 22.23GB，返回字段不变）；孤立清理只列顶层、匹配 app 生成产物命名（兼容 `.mp4.post.mp4`）且未被子目录中 `media_assets.local_path` 引用的文件；真正 unlink 前再次校验名字，未知/手工/嵌套文件零误删。
- **P1（幂等）**：新增 `server/idempotency.ts`，对请求体做递归 key 排序的 SHA-256 指纹（忽略 `idempotencyKey/rateLimitKey/idempotencyFingerprint`）。`generation_requests` 加 `request_hash TEXT`（旧库 `ALTER TABLE`）；同键同内容复放，同键不同内容返回 `409 IDEMPOTENCY_KEY_REUSED`，历史 NULL 行保持旧行为。已接入图片、视频与人物三视图视频（三视图在调 Chat 之前按稳定指纹判重）。
- **P1（拆分/观测）**：抽出上述 3 个模块与 `server/optimize-metrics.ts`（AsyncLocalStorage 收集 H3 阶段耗时与每次 Chat 调用的 label/耗时/ok）。优化结果落 `meta_json.optimize_metrics`/`optimize_reverted`，长视频分段落 `optimizeMetrics`，`POST /api/optimize-prompt` 返回 `metrics`。先测量，未做缓存/计划复用；`index.ts` 整体七步搬迁只做了「新逻辑先出模块」这一步，旧路由/任务编排仍在。
- **P2（测试分层）**：新增 `scripts/run-test-tier.mjs` 与 `npm run test:unit` / `test:integration`；`npm test` 保留原显式全量清单并把 4 个新单测加到开头。Composer 拆分与 H3 计划复用本轮未做（报告里写明原因）。
- **验证**：`npx tsc -b --pretty false` 通过；9 个新文件/测试 oxlint 0 警告；新模块单测 13/13；`tests/server.integration.test.ts` **44/44**（新增：幂等 409、metrics 返回/落盘、递归存储隔离、无浏览器后台视频 4 组）；`npm run test:unit` 654/655，唯一失败是既有 `directing-method` 的 `kenji_tanigaki` directive 6018 字符超 6000 上限（`progress.md` 早有记录，本轮未动该模块）。未重跑 `npm test` 全量、两个已知失败的图片集成测试及付费上游；详情见 `docs/optimization-implementation-report.md`。

## 2026-12-03（二）：按作者标注的时间走——不再夹时长、不再重排合法切点

- **问题（用户：「他妈的我有标注时间你就按我的时间」「究竟是谁限死」）**：#1160 连续三次失败，第三次是 `改写了 [Shot 2] 的时间点（应为 00:01.000，实际 00:00.500）`。查清了两处"限死"，都是我们自己加的：
  1. `normalizeH3Duration` 硬编码 `Math.max(4, …)`。4 秒是 MiniMax 官方的下限，却被套到所有 H3 请求上；AutoDL 实际允许 1–15 秒（`autoDlDuration`）。用户请求 2 秒，分镜/写手/校验全部按 4 秒排，0.5/1.0/1.5 的切点被判"拥挤"（单镜 0.5 < 0.8 秒），重排成 1/2/3 秒——**给一条 2 秒视频写出 3 秒的切点**。
  2. `repairH3ShotTimeline` / `retimeH3CutTimes` 的"把镜头挤在片尾就按镜头数均匀重排"。切点本身严格递增、在时长内，程序却替作者改了。
- **改法**：`normalizeH3Duration` 只做 1–15 秒夹取（官方 4 秒下限由适配器在提交前拦）；删掉两处 cramped 重排（含 `evenH3CutTimes`、`hasCrampedH3Shots`），`deriveScriptCutTimes` 也不再因为某一拍过短丢弃整条区间链；`H3_MIN_SHOT_SECONDS`/`H3_MIN_LAST_SHOT_SECONDS` 只用于 `collectH3ShotDurationWarnings` 逐镜告警。提交前的守卫改为先把源稿过一遍与提交稿相同的规范化（剥 `[Shot 1]` 起始时间戳、只修缺时间戳/非递增/越界的切点），出站稿保持原样比对。`repairH3ShotTimeline` 现在只在时间轴本身不成立时重排。
- **验证**：`tests/h3-shot-plan.test.ts` + `tests/h3-prompt-validator.test.ts` 49/49；相邻 H3 单测（combat-timeline / style-prompt / dialogue-policy / subject-manifest / turnaround-engines）121/121；`tests/video-tasks` 与两个 AutoDL H3 优化集成测试 17/19——剩下 2 条是同一个**既有**失败：`MV English production brief…` 的夹具 `acting: 'Character1 follows the existing vocals in Audio1; Character2 never sings.'` 本来就命中 `VOCAL_CLAIM_PATTERN`（`vocals`/`sings`），与本次改动无关（`mentionsVocalPerformance` 对该串直接返回 true），未顺手改。`npx tsc -b` 通过、改动文件 oxlint 0 警告。
- **真实稿回放**：`output/replay-1160-shot1-timestamp.ts` 用 #1160 的真实 `content_prompt`（2 秒）跑确定性函数：时长归一化后仍是 2；提交稿切点是 `[Shot 1]`（无时间戳）/`00:00.500`/`00:01.000`/`00:01.500`，一字未改；守卫通过。未重跑那条视频。
- **边界**：`output/h3-method-audit-20261022.ts` 第 146 行断言的是旧行为（2 秒请求 `planDuration='4'`、提交稿含 `At 00:03.000`），现在重跑会失败——那是历史审计件，按"不改历史记录"留着，没修。测试里也没再覆盖"模型自己写出贴片尾斜坡且作者没标时间"的旧场景：这种稿子现在原样提交、只报时长告警，与用户口径一致。

## 2026-12-03：Chat H3 模仿不再被自己的规范化判成「改写镜头时间点」

- **问题（用户报「发神经？」）**：#1160 在提交视频前整单失败，错误是「Chat H3 模仿未通过，优化结果改写了 [Shot 1] 的时间点（应为 00:00.000，实际 缺失）」。读库里这条记录：`content_prompt` 本身已经是一份 H3 六段式稿，写着 `[Shot 1] At 00:00.000,`。校验器 `normalizeH3ShotTimestamps` 按 H3 格式要求把 `[Shot 1]` 的起始时间戳剥掉（`parseShots` 也规定 `[Shot 1]` 不得带时间戳），随后 `assertPromptPreservesShotTimeline(源稿, 出站稿)` 仍拿未规范化的源稿逐字比对，于是程序自己做的剥离被记成「优化器改写时间点」，任务在付费前失败。
- **问题二（同一回放暴露的）**：把起始时间戳这一条修掉后，用 #1160 的真实 `content_prompt` 回放，守卫又报 `[Shot 2] 的时间点（应为 00:00.500，实际 00:01.000）`。原因同源：2 秒请求被 `normalizeH3Duration` 夹到 4 秒，0.5/1.0/1.5 三个 0.5 秒的切点撞上 `repairH3ShotTimeline` 的「切点拥挤」确定性重排，而守卫的基线还是原稿。
- **改法**：`server/h3-shot-timeline.ts` 里守卫改为先用**出站稿同一份** `normalizeH3ShotTimestamps(源稿, normalizeH3Duration(duration))` 做基线，并把 `[Shot 1]` 的起点按 0 处理（写 `At 00:00.000` 与不写等价，写成非 0 时刻仍报错）。duration 从 `index.ts` 的三处调用点与 `recoverReferenceLabels` 的 `input.context?.duration` 传入。语义没放宽：源稿切点本身合法时，优化稿挪动切点仍照旧报错。
- **验证**：新增回归 `tests/h3-shot-plan.test.ts`「the stripped [Shot 1] start timestamp is not a rewritten cut time」（21/21 通过，含原有用例）；`tests/h3-prompt-validator.test.ts` 28/28；`npx tsc -b` 通过；两个改动文件 oxlint 0 警告。用 #1160 的真实 `content_prompt` 跑 `output/replay-1160-shot1-timestamp.ts`（零付费，只走确定性函数）：剥掉起始时间戳、守卫通过、提交稿首行是 `[Shot 1] <Subject 1> 正面全身…`。**没有重跑那条视频**，成片行为未验。
- **边界**：这不是「无条件不拦」。如果用户原稿的切点本身合法（严格递增、在时长内、每镜 ≥0.8 秒、末镜 ≥1 秒），优化稿改动它们仍会让整单失败。另外源稿若没有 `detailed_description:` / `integrated_multimodal_description:` 章节而直接是裸的 `[Shot N]` 列表，`repairH3ShotTimeline` 不会作用到它，这种情况仍按原稿数字比对。
- **RSI**：`rsi/proposals/2026-12-03-fix-shot1-start-timestamp-guard.md` 已写；本仓库没有 `eval/` 目录（`rsi_status` 的 evalHash 为 missing），巡检量不到这次改动，结论只靠上面的单测与真实稿回放。

## 2026-11-24：选帧不再固定取「段内中间帧」；#1125 重跑改用候选 1

- **问题**：用户指出 #1125 的选帧拼图里近景选了候选 2，而不是更好的候选 1（并说「举例很多都有问题」）。核对 #1125 的真实数据：Chat 逐帧标签把 12 帧全判对了（四组各 3 帧），但服务端 `parseViewFrameLabels` 固定取每组**位置居中**的那一帧（`run.frames[Math.floor((len-1)/2)]`），所以永远是候选 2/5/8/11。Chat 从头到尾只被要求判断「视角」，从没被要求判断「哪一帧更好」：#1125 的 notes 明写「说话和张嘴露齿不影响近景判定」，于是 0.75s 闭嘴、睁眼、锐利的候选 1 根本没机会被选中。
- **做法 1（择优）**：选帧契约加一个与 labels 等长的 `quality` 数组（best/good/bad），服务端在同一视角的几帧里取可用性最好的一帧，同一档位仍取中间；模型没给或数量对不上就退回旧的「段内中间帧」。视角标签仍是硬契约（数量、顺序、折返照旧拒绝），quality 只是排序建议，缺了不失败。
- **做法 2（同一性口径）**：第一次用新逻辑重跑 #1125 时，模型给的 quality 完全正确（每组第一帧 best），却因为拿视频里的浅蓝色衬衫去比对描述里的黑色衬衫而判 `identity_consistent=false`，整条任务失败。`progress.md` 早就写明该判据「只比较候选帧彼此，不与参考图比对」，是模型这次跑偏。把口径写进两版 selectionSystem 与 user 提示：identity_consistent 只判断候选帧彼此是不是同一个人、同一套服装，不与文字描述逐条比对。
- **验证**：`npx tsx --test --test-concurrency=1 tests/character-video.integration.test.ts` 17/17（新增单测：带 quality 时取该视角最好帧、中文 quality、缺 quality 或数量不符仍取段内中间；四镜与第二版端到端的选帧索引由 [2,5,8,11]/[2,5,8] 变为 [1,5,8,11]/[1,5,8]）；`tsc -b` 通过；改动文件 oxlint 0 警告。**真实重跑 #1125**（复用已下载的原视频，只调 Chat，不重新生成视频）：第一次因上面的同一性误判失败，改完口径后第二次成功——选帧取候选 1（0.75s，闭嘴、睁眼、最清晰）、4、7、10，模型 notes 写「帧1双眼自然睁开、面部最清晰，标best；帧2、3张嘴说话…仍属合格closeup，仅排序靠后」；新的四列拼图与近景已回填人物资料（imageUrl/turnaroundImageUrl 换成新图），任务回到「已完成」。
- **边界与已知风险**：RSI 的 eval 只有三条 pwsh 环境检查、没有 eval/ 目录，量不到这次改动，结论只靠上面两处证据（单测 + 真实重跑）。quality 完全依赖模型自觉给；模型不给就退回旧行为（仍是段内中间帧）。任务列表里另有 5 条因同一性误判失败的旧任务（#1090、#1047、#987、#911、#677）现在可以重跑，但每次重跑都要一次 Chat 调用并覆盖人物参考图，未擅自重跑。

## 2026-11-23：第一版视频三视图取消 LLM 看图写描写；外观锁定补血迹/伤口与「跟随参考图质量」

- 视频三视图 v1 的后三镜把人物从头到脚的构图占比由 75% 调至 90%，仍要求头顶、双脚和脚下地面完整入画。已直接验证生成的提示词。
- 视频三视图 v1 采用 #1052 的 8 秒短提示词及取帧时间窗，后三镜全高 90%，旧 15 秒任务仍按原时间窗取帧。
- **v1 提示词回到 #1052 v3 口径**：删掉「披散的长发」这类具体发型描写和「左上格用于看衣服，正面看得清的格子用于看脸」这类格位指引，只留「各格是同一角色，脸、妆容、头发、身形和可见服装均照图保留，保留图中已可见的，只补画面外的部分」。起因：对比 #1077 与 #1052 v3，#1077 的参考图是多人拼图（左上格是男性白短裤），旧措辞让 H3 给女主补出白色运动内衣、白色内裤和棕色长靴，参考图里都没有；#1052 v3 用不带格位指引的措辞，保留了原图的裸身 + 黑色过膝袜。

- **问题**：用户拿 #1032、#1042 的真实出片对比原图，指出「三视图 v1 构建提示词非常有问题。人种检查出错。外貌与原图很大差距，细节完全错了。尝试取消 LLM 检查图片描写」。核对记录：
  - #1032（Rui 3）：参考图是夜街红光下、满脸是血的视频帧（432×182 头肩条），生成近景是干净棚拍的微笑女性；既没有血，性别/年龄感也被改成另一个人。提交时的资料描述还把人物写成「青年男性」（后来用户手改为「青年女性」）。
  - #1042（Rhea 3）：提示词里有 Chat 看图写的整套服装清单（银灰亮面比基尼、短裙、护手、**手持大型银色十字剑**），而镜头 2–4 要求双臂自然下垂；成片没有剑，细节也对不上。
  - 两层都是文字描写进了提示词：一层是规划 Chat 的 `outfit`/`other_outfits`，一层是分析模型的 `description`（手改后会存成 `customDescription` 并注入 v1）。
- **做法**：
  1. `VideoTurnaroundPlan` 新增 `costumePlan`：第一版 `false`、第二版仍 `true`。`submitCharacterTurnaround` 只在该标记为真时才把参考图交给规划 Chat、才解析并注入服装清单；第一版 Chat 只按描述写 `language`/`dialogue`，系统提示明确「不要描述外貌、服装、发型、配饰，也不要要求看图」。第一版的服装锁定换成 `referenceCostumeLockText`：整套服装、鞋、腰带与配饰全部以第 1 格为准，不按任何文字版清单/文字描写重建。
  2. `appearanceLockText` 补「性别与年龄感不得改变」和「脸上的血迹、血痕、伤口、淤青、脏污、汗水、泪痕与涂抹痕迹按第 1 格原样保留，不得擦掉、淡化、清理或换成干净妆面；也不得把血迹与伤口修掉、把脏污与汗水擦干净」。
  3. 第一版 `detailed_description` 去掉「自然摄影」，改成「画面质量与质感维持参考图第 1 格的观感——清晰度、颗粒、锐度、对比与色调都跟随参考图，不叠加商业棚拍、美颜磨皮或额外滤镜」；补下装/鞋的句子从「按描述里的整套服装」改成「按参考图第 1 格那套服装」。`subjectText` 去掉自定义描述末尾的句号，避免提示词里出现「。。」。
- **验证**：`npx tsx --test --test-concurrency=1 --test-name-pattern="四镜提示词|新增视频三视图|第二版三镜" tests/character-video.integration.test.ts` 4/4 通过（含真实任务端到端：第一版规划 Chat 收到的图片数为 0、提示词里没有 Chat 写的服装清单、选帧仍收 12 张候选、第二版仍注入 `outfit` 与 `<Picture 2>` 版式例图）；`tsc -p tsconfig.server.json --noEmit` 通过；三个改动文件 oxlint 0 警告。第一版提示词改完后先渲染真实字符串核对：H3 对白策略不再误报（`detailed_description` 里新写的「…的观感：」曾被 `SCRIPT_SPEECH_LINE` 当成「的观感：清晰度…」这句台词，触发一次多余的 H3 对白修复 Chat；改成破折号后消失）。
- **边界与已知风险**：没有付费重跑 H3，所以「取消文字描写 + 补血迹锁定」能否把 #1032 的血与性别保住还没有成片证据；中性灰棚与均匀柔光仍是产品要求，夜拍参考图必然要被重新打光，像不像只能靠外观锁定与参考图质量句约束，不能保证。第二版行为未变，仍依赖 Chat 的服装清单。选帧的 `identity_consistent` 只比较候选帧彼此，不与参考图比对，所以「换了人/擦掉血」仍会判为一致——这是下一步更值得改的检查点（比引入 YOLO 更直接）。
- **补记 #1046（用户纠正）**：那张参考图不是「戴整块金属栅格面具的人」，而是**缺少面部的机器伪人**——面部位置是机械栅格与镜头结构，不是可摘下的面具。分析描述「面部被一整块银灰色金属质感面具覆盖…面具边缘贴合面部，使下颌轮廓显得方正」把它读成了戴面具的人类，旧外观锁定又只按人类五官列项，成片就成了「戴面具的女性、露出下巴」。外观锁定因此再改成不假定主体有人脸：有脸时按人类五官项还原；面部被覆盖或缺失时按覆盖层/缺口的形状与材质还原，并禁止补出人脸、眼睛、嘴唇、皮肤或妆容。分析提示词仍把这类主体当人类推断族裔（#1046 描述写「族裔推断为东亚裔」），这一步还没改，是下一个源头。

## 2026-11-17：#1019 视频三视图不像本人、颜色风格没保持（外观锁定 + 去掉自动描述）

- **问题**：用户拿 #1019 的四列拼图对照原参考图，指出「不像，而且颜色风格没保持」。记录核对：参考图是 2 格同源夜拍裁图（1536×1024，都是半身、都没有正脸平视），提示词却把人写成了「椭圆脸、厚唇、上扬眉、深色眼影」这套通用配方；资料里还把肩头四角星线稿写成「蝴蝶或蛾形」，成片就真画了两只蝴蝶。逐项比对还能看到眉变粗变软、眼窝变浅、鼻梁变窄、上唇变厚变对称、中庭变长、肤色变浅金——是美颜化，不是换人。颜色一侧是设计决定的：`STUDIO_BACKDROP` 写死中性灰无缝棚 + 均匀柔光，提交处 `post_process_cinema_grade:false`，这条路由只读 `engine`，`style_preset` 没有入口。
- **做法（按用户要求：A 修相似度；灰棚可以留，但其他都按首张参考图）**：
  1. `character-video-turnaround.ts` 新增 `appearanceLockText(shots)`：把脸型下颌、眉形眉峰、眼型眼皮、眼线眼影、鼻梁鼻头宽度、唇形唇厚、五官间距、发际线碎发、肤色冷暖、每处纹身位置与图形全钉在 `<Picture 1>` 第 1 格，并禁止美颜式重画（放大眼睛、加粗眉毛、缩窄鼻子、加深唇釉、收尖下颌、拉长中庭、调白调亮）；两版提示词都放在服装锁定**之前**（身份优先于服装）。
  2. 灰棚只换背景：`detailed_description` 加 `REFERENCE_GRADE_SENTENCE`——肤色深浅、冷暖、对比与颗粒仍按参考图观感，不因换棚拍把人调白、调亮、磨皮或重新上妆。
  3. 按用户补充要求，**视频三视图不再注入分析模型写的 `description`**（`subjectText`：没有自定义描述时明确写“不提供文字版人物描述，外观一律从第 1 格读”），只有用户自己补写的描述才进提示词，且只用来补参考图拍不到的部位。为此新增可选字段 `CharacterProfile.customDescription`：`from-image` / `from-video` 的 `custom_description` 写入；`POST/PATCH /api/character-profiles` 显式传就按传入存（空串清空），没传但带 `description` 视为手填/手改；三视图回填只改参考图字段，不会覆盖它。`submitCharacterTurnaround` 改传 `profile.customDescription || ''`。
- **验证**：`tests/character-video.integration.test.ts` 17/17（两版提示词补断言：外观锁定在服装锁定之前、禁止美颜改形、无自定义描述时要求只看图、有自定义描述时按“用户补写的说明”写入且冲突以图为上、灰棚只换背景的调子句）；`tests/character-profiles.test.ts` 12/12；`tsc -p tsconfig.server.json --noEmit` 通过；改动文件 oxlint 0 警告。渲染两版真实提示词逐句核对：`<Subject 1>` 已不再出现人物资料原文。
- **边界与已知风险**：这次没有改参考图本身（仍是 2 格同源拼图，也没有在人脸相似度上做量化校验）；三视图回填会把人物参考图换成生成结果，重跑前要先把参考图换回原图，否则越跑越像“生成的人”。本次未付费重跑，#1019 的成片仍是旧提示词的结果。

## 2026-11-16（下午）：建档加「自定义描述」并覆盖看图结果；半身画面按同一套衣服补全下装与鞋

- **问题**：#1016（第二版真实出片）三帧都只拍到腰以上、双脚不入画，用户指出这很常见——很多源视频本身只有半身，甚至半身都不全，四镜版同样会裁脚；而且只看到胸罩时下半身完全由模型随机决定。
- **做法**（按用户要求的两条规则）：
  1. **自定义描述优先级最高**：「图片创建人物」与「从视频创建」各加一个可选输入框，请求字段 `custom_description`（最多 2000 字）。它随图片/帧一起交给分析模型，提示词（`characterCustomDescriptionRule`）要求把自定义描述与看图结果**合并成一段**：同一部位/服装/配饰两边都写了时只保留自定义的说法，冲突以自定义为准，自定义没提到的可见特征照常保留；模型没返回描述时直接落自定义描述。
  2. **没拍到的部位合理补全**：新增 `CHARACTER_OUTFIT_COMPLETION_RULE`——只看到胸罩/抹胸时按同一套服装的材质与颜色补出内裤或下装（裸腿、丝袜、吊带袜都可以，但要与上身统一），只拍到膝上时补出小腿、脚与鞋，`description` 必须从头到脚写齐，补出的部位在 `notes` 注明是推断。两版「把可见特征写清楚、不臆造」的旧句子同时改成「画面没拍到的部位属于补全规则，不算臆造」，避免规则互相打架。
  3. 视频侧再兜一层：四镜与第二版提示词都写明「参考图只拍到腰以上或裁掉双脚时，按描述补出下半身与鞋袜，仍然要画到完整双脚——参考图的裁切范围不算构图要求」。
- **实测（真实 Chat，未付费出片）**：用 #1014 的正面帧裁到腰以上（610×410）调 `POST /api/character-profiles/analyze-image`：
  - 带自定义描述「下身是同色系包边短裙、米色丝袜与白色厚底运动鞋」→ 描述里原图的黑色紧身裤被替换成短裙＋丝袜＋白色厚底运动鞋，`notes` 写明哪几处来自自定义、哪些是推断，并说明冲突的白色短袜未保留。
  - 不带自定义描述 → 模型补出「黑色长裤延伸至脚踝、黑色短袜与黑/灰白低帮运动鞋」，`notes` 注明小腿、脚与鞋是依据上身运动休闲风格推断。
- **实现**：`shared/character-profiles.ts` 新增 `characterCustomDescriptionRule` / `CHARACTER_OUTFIT_COMPLETION_RULE`，两个建档提示词接受 `customDescription`；`server/index.ts` 新增 `characterCustomDescription(body)`，`from-image`、`analyze-image`、`from-video` 都读取它，并在模型没返回描述时兜底；`src/api.ts` 两个客户端函数透传 `custom_description`；`src/components/CharacterPicker.tsx` 两条流程各加「自定义描述」输入框与说明，取消/关闭时清空，不串到另一条流程。
- **验证**：`npx tsc -b` 通过；`tests/character-profiles.test.ts` 12/12（新增「自定义描述优先于看图结果，画面没拍到的部位按同一套衣服补全」，含"没有自定义描述时不出现这段指令"）；`tests/character-video.integration.test.ts` 17/17（两版提示词加了补全句后仍全过，第二版仍断言 55/45 + `<Picture 2>`）；改动文件 oxlint 0 警告；浏览器零付费验收 `output/playwright/verify-custom-description.mjs` 8 项全过（两个入口都有输入框、可输入、取消后清空、提示文案、无控制台错误），截图 `output/playwright/custom-description-image.png` / `custom-description-video.png`。文档 `docs/api.md`、`docs/character-profiles.md` 已更新。

## 2026-11-16：视频三视图改灰底，新增「视频三视图第二版」（三镜上下拼版，55/45 + 头到肩）

- **需求**：人物原型的视频三视图提示词改成灰色无缝摄影棚背景（原为纯白底）；另加一个流程选项「视频三视图第二版」，按用户给的参考图版式出图。
- **版式**：第二版只有三个镜头（正面 / 正侧面 / 背面，各 5 秒，共 15 秒）。每个镜头画面内**上方约 55% 是全身、下方约 45% 是同一个人的头到肩近景**（头占下段约 80%，下缘到肩线稍下，不出现胸口），上下朝向一致，两段之间只留灰色背景、不加分割线或文字；三镜的拼版位置、取景大小、镜头距离保持一致。最初按「肩到头三向 + 全身三向共六镜」实现，用户明确纠正为同镜上下拼版。
- **两次实测纠正**：
  1. 任务 #1013（付费）出片后模型把两段画成一半一半（三帧分界都在 51%），下段到胸口、头偏小；先用 ffmpeg 按实测灰缝把上段放大成 2/3、下段收成 1/3。
  2. 用户否决这个做法：「不要你自己手动放大缩小，这个没意义」，并给出例图（1536×1024，三列，上段全身约 55%、下段头到肩约 45%，头很大）。于是删掉重排，改成**用参考图约束模型**：例图存为 `media/refs/turnaround-layout-example.png`，第二版提交时作为第二张参考图（`<Picture 2>`）一起送给 H3，提示词写明「比例照 <Picture 2> 每一列」「<Picture 2> 只作版式示例，里面的人物、发型、服装、背景一律不得出现」。`turnaround-panel.ts` 只剩测量（行灰度找灰缝），不再缩放任何画面。
- **实测验证**：#1014 用例图建档后跑第二版，三帧分界 54.2%–55.0%（贴着例图的 55.6%），下段头到肩、无胸口，`head_frame` 768×606，三列 2304×1344。**结论：H3 会照抄参考图里的版式，所以给它的参考图本身必须是目标版式**，靠提示词喊「2/3」不管用。
- **实现**：
  - `shared/turnaround-engines.ts`：新增 `VIDEO_TURNAROUND_ENGINE_V2='h3-video-turnaround-v2'` 与 `VIDEO_TURNAROUND_ENGINES`，默认仍是第一版。
  - `server/character-video-turnaround.ts`：版式改为 `VideoTurnaroundPlan` 驱动（四镜 / 第二版三镜），提示词、切点、抽帧窗口、视角别名、选帧判据、拼图列数、身份参考取法、版式参考图都从 plan 取。新增 `characterTurnaroundV2Prompt`（三镜上下拼版、灰底、55/45、头到肩、服装锁定沿用）；抽帧改为 `planViewSamplePoints`（第二版 3 镜 × 3 帧 = 9 张）；选帧 `parseViewFrameLabels` 按 plan 校验；第二版拼图三列，`turnaroundImageUrl` 用 ffmpeg 从正面帧下段裁出 `head_frame`（按灰缝定位，只裁不缩放），不把整帧拼版当身份参考。
  - `server/index.ts`：`character_turnaround` 接受 `engine`，提交、在途合并、目录接口、场景模型拦截、任务轮询都按两版判断；第二版提交 `reference_image_urls=[profile.imageUrl, plan.layoutReference]`；`/api/character-profiles/turnaround-engines` 返回两个视频选项。
  - `server/turnaround-panel.ts`：只做测量——`rowSpread`（ffmpeg 缩到 64×H 灰度取每行标准差）、`findSeam`（35%–70% 内找连续 ≥5 行、两侧必须有内容的窄缝）、`headBandTop`（灰缝后挪 0.4%，找不到退回底部 45%）。
  - `server/character-video-tasks.ts`、`server/video-tasks.ts`、`server/video-task-replay.ts`：两版任务都算视频三视图，普通视频列表继续排除。
  - 前端：引擎下拉追加“视频三视图第二版”；CharacterPicker 与 TurnaroundTaskPane 的“四镜”文案改为“视频三视图 / 视频拼图”，任务步骤“四镜拼图”改“选帧拼图”。
  - 第一版提示词背景由“干净纯白”改为 `${STUDIO_BACKDROP}` 中性灰无缝摄影棚；图片引擎提示词（`shared/character-profiles.ts`）不在本次范围，仍是白底。
- **验证**：`npx tsc -b` 通过；`tests/turnaround-panel.test.ts` 3/3（灰缝检测、下段起点、真实 ffmpeg 定位且纯色画面不报假分界）；`tests/character-video.integration.test.ts` 17/17（含四镜原有 15 项、第二版单测断言 55/45 + `<Picture 2>` 版式、端到端用 mock H3 断言 3 镜提示词、两张参考图、9 帧候选、选 3 帧、三列拼图 480×280、下段 160×126）；`tests/video-task-replay.test.ts` + `tests/turnaround-engines.test.ts` 19/19；改动文件 oxlint 0 警告。浏览器零付费验收 `output/playwright/verify-turnaround-v2-option.mjs` 9 项全过，截图 `output/playwright/turnaround-v2-option.png`。文档 `docs/api.md`、`docs/architecture.md`、`docs/character-profiles.md`、`docs/production-sheets.md` 已更新。

## 2026-11-11：H3 模仿 / 格式修复遇到「这一条我无法撰写。」自动重试一次

- **现象**：H3 模仿与 H3 格式修复偶尔不写稿，只回一句「这一条我无法撰写。」。这句话不是提示词，旧链路会把它当底稿去做下一次修复，最后可能原样提交给视频模型。
- **改法**：新增 `isH3RefusalOutput`（[server/h3-style-prompt.ts](../server/h3-style-prompt.ts)），只认中文拒答；正式稿带 H3 章节或 `[Shot N]`，所以剧本里恰好写了这句话时不会被误判。`requestChatOptimizedPrompt` 增加 `retryOnRefusal`，H3 模仿与 H3 格式修复各传 `true`：命中拒答时同额度原地重发一次；重试拿到正文就照常往下走，两次都拒答则抛 `CHAT_H3_REFUSAL`（模仿路径在付费提交前失败），格式修复仍按原设计退回修复前的告警稿、不拦生成。
- **验证**：`tests/h3-style-prompt.test.ts` 新增拒答识别 1 项（共 34 项通过）；新增 `tests/h3-chat-refusal.integration.test.ts`（mock Chat + mock AutoDL + 真子进程 server，零付费）三幕全过：模仿拒答一次后成功、连续拒答在提交前失败、格式修复拒答一次后修好；`tests/h3-chat-truncation.integration.test.ts` 2 项仍过；H3 相关单测 112 项通过；`npx tsc -b` 与改动文件 oxlint 干净。未跑付费生成。

## 2026-11-06：三视图严格按第一格服装生成（#987）

- **问题**：用户指出 #987 的三视图换装，要求「严格衣服、装扮按照第一张图」。读 #987：人物「祁同伟」的参考图是 4 张照片拼成的 2×2 网格（皮夹克／灰衬衫／赭色西装／深色制服各一套），旧四镜提示词只写「四镜保持相同的服装」，还把描述原文（按图 1–4 列了四套衣服）整段塞进 `subject_definitions`。生成的视频近景穿黑色皮夹克白衬衫、全身段换成赭色西装，Chat 选帧判「服装明显不连续」→ `CHARACTER_VIDEO_IDENTITY_MISMATCH`，视频保留但未回填。
- **根因**：参考图里同时存在四套衣服，描述又把四套衣服当角色资料逐条列出；模型在近景格取第一套、全身格取第三套。只加一句「保持相同服装」压不住。
- **修复**：
  - 视频四镜提示词 `characterFourShotPrompt(..., costume)` 增加「服装锁定（最高优先级）」：四镜只穿参考图第 1 格（左上角第一张，主视角）那一套；其它格子与描述里按图列出的整套服装点名禁止；镜 2/3/4 各自再写「整套服装与镜头 1 完全一致」；第 1 格看不到下装或鞋时按上装材质与颜色补全，不得改穿其它格子的下装。
  - 提交视频三视图时 Chat 会**看同一张参考图**，返回 `outfit`（第 1 格整套服装）与 `other_outfits`（其它格子明显不同的整套衣服名称），写进锁定段；仍只有原来这一次 Chat（拟台词那次），没有新增调用。
  - 图片引擎 `characterTurnaroundPrompt` 同样写死「服装只取第一格」，不把其它格子的衣服画进三视图。
  - 多图建档的分析提示词改为「服装只写第 1 张那一套，其它图片的衣服差异只进 notes」，以后新建的多图人物不会再产出「服装按图不同：图1…图4…」这种换装目录。
- **验证**：`tests/character-video.integration.test.ts` 15 项（含视频三视图端到端）与 `tests/character-profiles.test.ts` 11 项通过。新增断言：四镜提示词带「服装锁定（最高优先级）」、具体第 1 格服装、其它格服装被点名禁止；Chat 收到的参考图就是视频参考图；`outfit` / `other_outfits` 真的出现在上游 prompt。`npx tsc -b` 通过。
- **真实重跑（用户要求）**：新任务 **#988** 完成（`character_video_stage=completed`、`character_attach_ok=1`，拼图 3072×1344）。Chat 选帧返回 `identity_consistent: true`，notes 明确写「黑色皮夹克、白衬衫、棕色长裤和棕色皮鞋一致，未见明显换人或服装跳变」。逐帧核对：近景／正面／侧面／背面都穿第 1 格的黑色皮夹克＋白衬衫；第 1 格看不到的下装与鞋按提示词延伸为棕色长裤＋棕皮鞋，四镜一致，旧的赭色西装、灰衬衫、深色制服均未出现。人物参考图已回填为新四镜拼图（`/media/characters/1811df….png`），近景单独存为 `turnaroundImageUrl`，声音一并保存。证据：`output/playwright/988-sheet.png`、`988-t2/t6/t9/t13.png`。费用为一条 15 秒 768p 视频 + 两次 Chat（服装/台词、选帧），未核对具体账单。

## 2026-11-06：人物库「图片创建人物」支持多选

- **需求**：用户截图圈出「图片创建人物」面板里只能选一张的原生文件输入，要求「支持多选」。
- **语义**：按「同一角色的多张照片/视角」实现，而不是批量建多个角色——面板只有一个名称框，图片建档的既有契约也是「同一角色的多视角视为同一个角色」。
- **前端**（`src/components/CharacterPicker.tsx` / `.css`）：`<input multiple>`，1–6 张；缩略图网格按选择顺序排列，第一张带「主视角」徽标，点其它缩略图即可换主视角，右上角 × 逐张移除，选完自动滚进视野；显示张数与合计大小；超出上限/重复/格式不符分别提示，成功加入时不误报错误。Ctrl+V 一次收集剪贴板里的所有文件：图片面板全部加入，视频面板取第一个视频，编辑表单按 MIME 分给参考图或声音。提交按钮显示「用 N 张图片创建」。
- **服务端**（`server/index.ts`）：`from-image` / `analyze-image` 接受 `image_urls`（1–6，按选择顺序，内容去重），旧的单张 `image_url` 继续可用；`image_urls` 超过 6 张返回 400 `CHARACTER_IMAGE_TOO_MANY`，空/非字符串返回 400 `CHARACTER_IMAGE_INVALID`，都在调用模型前拦下。`character-profiles.ts` 抽出 `readImage`（只校验/解码，不落盘）供多图使用；单图仍走 `storeImage` + 原字节进模型，行为不变。
- **拼参考图**（新模块 `server/character-image-sheet.ts`）：每张图先缩进 768×1024 白底单元格（lavfi 白底 + overlay，透明 PNG 不会压成黑底），再复用视频抽帧的 `composeContactSheet` 拼成 3 列网格；参考图超过 10 MB 时复用三视图的缩图阶梯。分析模型收到的是这批规范化单元格（JPEG），不会把 6 张原图（最多 60 MB）塞进一次 Chat 请求。
- **提示词**（`shared/character-profiles.ts`）：`characterImageDraftPrompt(existingNames, imageCount)`；多图时明确「同一角色、以第 1 张为主体基准、其余补充视角」「不是同一角色时按第 1 张建档并说明」「各图服装/状态不一致要分别写清」，并保留 `has_subject`、动物主体、不回推族裔/母语等原有契约。
- **验证**：`tests/character-video.integration.test.ts` 新增「图片多选建档」：3 张不同尺寸的图 → 模型收到 3 张 JPEG 单元格、参考图是 2304×1024 的 JPEG 网格、`imageCount=3`；7 张与混入外链地址都在模型调用前 400；重复同一张只算一次（仍保存原 PNG）。该文件 15/15、`tests/character-profiles.test.ts` 11/11（含多图提示词断言）全过。浏览器零付费验收 `output/playwright/verify-character-multi-image.mjs` 19 项全过（multiple 属性、3 张预览、主视角徽标、换序、逐张移除、重复跳过、请求带 3 个 `image_urls` 且不发旧字段、无控制台异常），截图 `output/playwright/character-multi-image-panel.png` / `character-multi-image-result.png`。`npx tsc -b`、oxlint（改动文件）均通过；docs/character-profiles.md 与 docs/api.md 已同步。
- **未验**：没有为多图建档付费调用真实视觉模型，也没有验证真实照片拼图后的出片质量；拼图/去重/接口行为均有本地测试与真实 ffmpeg 覆盖。

## 2026-11-05：接入 AutoDL「H3 全自动多角色动迁替换」（TiTiM）

- **来源**：用户给了新页面 `https://autodl.art/large-model/comfyui/minimax_h3_zm_titim`——TiTi 的多角色版：引导视频里有几个角色，就按顺序给几张角色图，一次全换掉。
- **从「查看 API」抄下来的合同**（不是猜的）：`POST` 路径 `minimax_h3_zm_titim`（大小写不敏感，实测 `minimax_h3_zm_TiTiM` 也能进参数校验）；`ref_video` 必传（MP4/WebM）、`ref_image_0` 必传、`ref_image_1..8` 选填（**最多 9 张**，JPG/PNG/WebP，按从左到右对应角色，多给的忽略、少给只换主体角色）；`duration` 必传整数 5–25（默认 10）；`resolution` 只有 `768p竖` / `768p横`（默认竖，成片按引导视频比例裁剪）；`prompt` 选填 ≤2048（自然描述，H3 六段式反而更差，工作流自带替换指令）；新增可选英文 `video_subject_to_replace`（检测类型，默认 `person`，多个用英文逗号，中文无效；页面带一张很长的类别词表：person / man / woman / child / baby / old man / face / hair / hand、dog / cat / rabbit / hamster / parrot / bird / goldfish / turtle / horse / cow / sheep / pig / chicken / duck / monkey / panda / bear / tiger / lion / wolf / fox / elephant / deer / dolphin / shark / snake / butterfly / dinosaur / dragon / robot / doll / stuffed toy / statue、衣服眼镜口红、cup / flower / sword / car 等）。计费 768p ¥0.110/秒（08:00–24:00）、¥0.100/秒（00:00–08:00）；页面显示近 7 天用了 79 次。
- **实现方式：复用 TiTi 的编辑链路，不另起一套**。`shared/autodl-workflows.ts` 增加 `AUTODL_TITIM_WORKFLOW` / `AUTODL_TITIM_WORKFLOW_PATH`（全小写）/ `isAutoDlTitimWorkflow` / `isAutoDlCharacterReplaceWorkflow` / `AUTODL_TITIM_MAX_CHARACTER_IMAGES = 9`，目录项加 `maxCharacterImages`（TiTi 1、TiTiM 9），两条工作流都进「无 1:1」「无 seed」名单。
- **适配器**：`server/adapters.ts` 把原来的 TiTi 分支改成 `isAutoDlCharacterReplaceWorkflow` 的共用分支——`multiCharacter` 时把 `image_url + reference_image_urls` 依次编号成 `ref_image_0..N` 并附带 `video_subject_to_replace`，单角色时仍是 `ref_image`；`assertVideoEditSupported` 对两条都放行，其余 AutoDL 工作流继续返回 `PROVIDER_VIDEO_EDIT_UNSUPPORTED`。追踪对象只做 ASCII 护栏（≤300 字符、只允许英文字母数字与空格逗号连字符斜杠点号），中文直接 400 `AUTODL_TITIM_SUBJECT_INVALID`。
- **服务端**：`video_subject_to_replace` 从路由一路透传到适配器（去首尾空白 + 折叠连续空格），并写进两层 `meta` 与 asset `input_json`，重提时由 `replayVideoSubmitInput` 原样带回；预检（落库前）现在也把 `referenceImageUrls` / `referenceAudioUrls` / `lastFrameUrl` 一起交给适配器，所以 10 张图、参考音频、首尾帧这些错误都在建任务前就返回 400，不产生计费。空提示词对两条工作流都放行。
- **前端**：仍是「角色替换」模式（目录的 `requiresGuideVideo` 决定），`maxCharacterImages > 1` 时切到多角色形态：按钮显示「角色图 N/9」、`补充角色图` 走同一套上传/粘贴（主图 + 补充图，合计 ≤9）、多出「追踪对象」输入（英文，默认 person，回放时从记录恢复）、状态行显示「已就绪 · N 个角色」，并有一段提示「角色图按从左到右对应；人物最多 5 个效果最好（3 个最稳）」。提示词优化照旧跳过。
- **验证（全部零付费）**：新增 `tests/autodl-titim.integration.test.ts`（真子进程 server + 真 SQLite + mock 上游）：3 张角色图 + `' dog,  cat '` → 上游收到 `ref_image_0/1/2` 原样、`video_subject_to_replace: "dog, cat"`、`768p竖`、无 `prompt` 字段，记录可回放；单图 + 提示词 → `768p横`、无 `ref_image_1`、提示词未经 H3 改写；10 张图 / 中文追踪对象 / 参考音频 / 缺视频 / 缺图 / 1:1 / 26 秒全部 400 且 create 计数不变。`tests/adapters.test.ts` 加 2 项（编号与追踪对象、各条拒绝路径），`tests/video-task-replay.test.ts` 加 1 项（重提带回追踪对象与补充图顺序）。UI 侧 `output/playwright/titim-ui-verify.mjs`（临时把视频绑定切到 titim，`finally` 还原）：断言模式只剩「角色替换」、`视频时长（5–25 秒）`、只有 768p、`角色图 0/9`、`追踪对象` 输入与 placeholder、缺图时禁用生成、填引导视频后状态变「还缺角色图」、上传一张后变 `角色图 1/9`；截图 `output/playwright/titim-composer.png`。
- **门禁**：`npx tsc --noEmit -p tsconfig.server.json`、`npx tsc --noEmit -p tsconfig.app.json`、`npm run build` 全过；`npx oxlint src/components/Composer.tsx src/components/DetailView.tsx src/api.ts` 0 警告 0 错误；`tests/adapters.test.ts + autodl-titi + autodl-titim` 63 项全过；`video-task-replay + video-tasks + autodl.integration` 23 项全过；`npm test` 全量 729 项、725 过、4 条失败与改动前逐条一致（`directing-method` 的 IR 编译、`local-qwen-image` 的 0.05/0.1、`autodl-h3-character-optimize` 的两条 MV 英文制作稿校验），没有新增失败；`/api/autodl/video-workflows` 已返回 `minimax_h3_zm_titim | 多角色替换 TiTiM | guide=True | max=9 | tiers=768p`。视频绑定已还原为 `minimax_h3_zm_nono`。
- **未验**：没有为 TiTiM 付费跑过真实任务——多角色替换的实际效果（角色对应关系是否按从左到右、9 张上限下是否真的逐个替换、追踪对象填 dog/cat 是否能把人和宠物区分开）都只有上游文档与本地零费用验证，没有出片证据。想拿到第一条真实证据，需要用户自己在界面上跑一条 5 秒（约 ¥0.55）的 TiTiM。

## 2026-11-05：情绪公式补第二条通道——情绪 = 表情动作 + 说话语气

- **来源**：用户给了第二条万能公式：**情绪 = 表情动作 + 说话语气**（配图里写的是「的表情动作加说话语气」）。它补的是上一条公式（面部情绪 = 嘴部状态 + 眼部状态 + 面部状态）的缺口：**脸写细了还不够**，观众接收情绪有两条通道——脸和声音，缺一条情绪就只剩一半（脸很委屈但语气平读，或者语气发抖但脸完全不动）。
- **所以规则加了两条**（都在 `server/h3-expression.ts`，分镜师中文、写手英文）：
  - **脸要写成动作，不是标签**：写「嘴角抽了一下」「眼皮慢慢垂下去」「眉头皱起又松开」，不写「她很难过」「他很生气」。动作有起止，可在同一镜里接续（先 X 后 Y），也可只落在本镜结束时的那个动作。
  - **人物开口的那一镜要给说话语气**：气息、力度、音量、语速、停顿、尾音、发紧或发哑这些能听见的属性，挂在这一句台词上写，不另起一句形容。
- **语气有三条硬边界**：① 只能演绎剧本已有的情绪与身份，不改台词内容；② 不得与剧本写明的说话方式冲突（剧本写了轻声就别写成大吼）；③ 不开口的人物不硬塞语气；画外音按原文写明的方式说且嘴保持闭合。
- **一个实现细节**：`<d>` 块里只有原句（这是 H3 格式的硬要求，也是对白校验的依据），所以语气必须写进**镜头正文**并紧挨着那句台词，不能塞进 `<d>` 块——这条在写手规则里写死（`put them in the shot prose right next to the line, never inside the <d> block`）。
- **母带歌例外**：MV 母带歌片段的演唱语气与口型由已有音频定，规则整条换成「不要另给语气，也不要写超出音频已定的口型」（分镜师与写手各有一句，`H3_SPEECH_TONE_SONG_NOTE_ZH/EN`），否则会和「口型跟随音频」的既有合同打架。
- **修复链同步**：`H3_EXPRESSION_REPAIR_NOTE_EN` 增加「这一句的语气（气息、力度、语速）也是内容，必须留着，且不许往 `<d>` 块里挪动或加词」——否则格式修复会把刚写好的语气抹平。
- **验证**：`tests/h3-expression.test.ts` 扩到 12 项（新增：第二条公式常量、脸是动作、说话镜要带语气、母带歌时语气条款被替换、修复链保留语气），12/12 过；`npx tsc -b` 通过，`oxlint` 0 警告 0 错误。
- **未验**：仍是提示词层的改动，真实出片效果要用户自己跑一条才知道；官方 Context-IR 通道吃不到这两条公式。

## 2026-11-05：补人物表情——面部情绪 = 嘴部状态 + 眼部状态 + 面部状态

- **问题**：用户给了万能公式：**面部情绪 = 嘴部状态 + 眼部状态 + 面部状态**（图里还补了一句「加眼部状态加面部状态」）。判断是 H3 这类视频模型对 AI 人物的表情欠拟合——提示词只写「生气」「难过」「紧张」这类笼统情绪词，出片就是一张僵住的脸，或者一个跟情绪无关的固定微笑；观众读脸靠的是可观察的肌肉状态，不是情绪标签。
- **落点为什么是两处而不是一处**：分镜表是写手的唯一底稿，而写手被明确禁止自己加「反应/停顿/表演节拍」（`h3-style-prompt.ts` 的 shot-plan 层第 2 条）。所以表情必须先在分镜里成形，写手只负责编译；没有分镜底稿时（例如首尾帧单镜、计划失败回退）才由写手直接写。因此公式同时进 `server/h3-shot-plan.ts`（分镜师，中文）与 `server/h3-style-prompt.ts`（写手，英文 8c 条）。
- **规则内容**（新模块 `server/h3-expression.ts`）：凡人物面部承担戏，把情绪拆成三组可观察状态——嘴部（嘴唇微张或抿紧、嘴角上扬或下撇、牙齿露出、下颌绷紧、从嘴里呼气；说话时写嘴形怎么配合台词）、眼部（眼睛睁大或眯起、眼睑下垂、目光落点、眨眼、眼角湿润、瞳孔聚焦或失焦）、面部（眉心皱起或眉毛挑起、颧骨收紧、法令纹加深、下颌线绷紧、太阳穴青筋、嘴角一侧抽动）。笼统情绪词（生气/难过/紧张/开心/惊讶）被点名禁止单独使用。
- **两条边界（否则会从「表情不够」变成另一种故障）**：① 面部被遮挡、背对镜头、景别太远或情绪不承担戏时不硬塞表情；② 只展开剧本已有的情绪，镜内可以变化（先 X 后 Y），但不新增剧情事件或新的情绪转折。
- **有分镜底稿时写手只能补齐、不能推翻**：写手拿到已批准的分镜时，`H3_EXPRESSION_PLAN_NOTE_EN` 要求它保留分镜已定的表情状态、只补分镜漏掉的部位，并且补完也不许塌回成情绪词；没有分镜底稿时这句话不出现（写手自己就是底稿）。
- **修复链不能把表情改回去**：格式修复（`requestH3FormatRepairPrompt`）、语言修复（`buildH3LanguageRepairMessages`）、身份绑定修复（`buildH3CharacterRepairMessages`）各加一条 `H3_EXPRESSION_REPAIR_NOTE_EN`：嘴/眼/面三处状态属于内容，不是装饰，不许塌回成情绪词，也不许发明剧本里没有的表情。
- **验证**：新增 `tests/h3-expression.test.ts`（7 项：公式常量本身、分镜师提示词含公式与三部位、两条边界在位、写手 8c 条、有分镜时才有「分镜优先」句且内容断言、三条修复链都带保留句、不得要求模型发明新桥段）。`npx tsc -b` 通过，改动文件 `oxlint` 0 警告 0 错误。
- **未验**：这条规则是提示词层的，只能靠真实出片检验——本机没有为它单独付费跑一条视频；用户下次生成时可以直接看出片里人物的脸是不是从「一个表情」变成「嘴、眼、面三处各有状态」。公式本身也不会进入官方 Context-IR 通道（那条走 MiniMax 官方接口，只能给用户脚本），所以「官方 H3」模式下表情仍然只由用户原文决定。

## 2026-11-05：上游 chat 把 `<think>` 写进正文，提示词撞上 AutoDL 的 20000 字符上限

- **现象**：视频生成报「参数: prompt 的长度: 59972 大于最大长度 20000」。库里的原始失败记录是 #975（`minimax_h3_zm_nono`，`error_code=AUTODL_TASK_SUBMIT_FAILED`，`error_retryable=1`）。
- **定位（读库取证，不是猜）**：#975 的 `prompt` 共 34,666 字，**开头就是一段 `<think>…</think>`**，块内 32,340 字、块外的 H3 正文只有 2,311 字。也就是 chat 模型（deepseek-flash，绑定供应源「公司」）把思考写进了正文正文一起返回，GrokMaker 过去把整段当成提示词提交，直接撞上 AutoDL 的 20000 字符上限。剥掉思考后 2,311 字，远在上限之内——**这条视频的失败完全由思考撑出来的**。
- **改动一：正文与思考分流**。新增 `server/think-tags.ts`：`ThinkTagFilter` 逐片切分上游正文，`<think>` / `<thinking>` / `<reasoning>` 之间的内容算思考（按隐藏思考字数记账，与上游 `reasoning_content` 同口径），正文里一个思考字符都不留；结尾没闭合的思考全部算思考，孤立的闭标签直接丢。标签被拆到两片时（流式上游常见）不会漏，`<thi` + `nk>` 这种半截标签也不会漏进正文。接上三处：`server/grok.ts` 的 `chatComplete`（整包）与 `chatCompleteStream`（逐片增量，思考进 `reasoning` 事件而不是 `delta`）、`server/agent-chat.ts`（agent 回复）、`server/index.ts` 的 `cleanOptimizedPrompt`（兜底）。
- **改动二：提交前本地拦长度**。实测 AutoDL 八条 H3 工作流的 `input_rules` 全是 `max_length: 20000`（nono / u30 / u24 / u08 / 803 / 15s / lightx2v / lightx2v_no_pic），因此在 `server/adapters.ts` 的 AutoDL 分支加 `AUTODL_H3_MAX_PROMPT_CHARS = 20000` 校验，超限时抛 400 `AUTODL_PROMPT_TOO_LONG` 并写明「当前 N 字符（超出 M）」，不再等上游用一句看不懂的话拒收。
- **验证**：新增 `tests/think-tags.test.ts`（11 项：整块/中途/未闭合/孤立闭标签/大小写/分片/半截标签/30k 思考不进提示词）与 `tests/chat-think-tags.integration.test.ts`（3 项：mock 网关跑真实 SSE 与整包两条链路，断言回复里没有思考、思考字数被记账、agent 回复同样干净）；`tests/adapters.test.ts` 增加「AutoDL 超 20000 字符在提交前被拦、刚好卡上限照常提交」一项。回放脚本 `output/think-strip-975/replay-975.mts`（结果 `replay-975.json`）：34,666 → 摘掉思考 2,311 字 → 通过提交前校验（`/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_nono`）；不摘思考的同一形态现在会被本地拦下并说明超出多少字。`npx tsc -b` 通过，改动文件 `oxlint` 0 警告 0 错误。
- **改动后的真实上游结果**：2026-11-05 03:24（UTC 19:24）用户在界面上把 #975 从 asset 8244 重新生成（`meta.regenerate_from_asset_id=8244`），走的是同一个 chat 绑定（deepseek-flash / `chat_h3_style`），产出的优化稿 **1,677 字、不含任何 `<think>`**，asset 8247 落库 `ready`，记录状态 `completed`，上游任务号 `2f2887ef-f3b4-41ae-988f-366df15438a7`。同一条任务在改动前因为 34,666 字被拒收，改动后跑通了。
- **证据的一处丢失要说明**：原始那条 34,666 字的失败提示词已被上面这次重新生成覆盖（`generations.prompt` 现在是 1,677 字），所以回放脚本是用「原 H3 正文 + 原尺寸思考块」复原形态，而不是逐字重放原始文本；34,666 / 32,340 / 2,311 这三个数字是覆盖前直接从库里量出来的。
- **全量回归**：`npm test` 641 项，失败项与改动前逐条一致——`directing-method` 的 kenji_tanigaki directive 6018 字超 6000、`local-qwen-image` 的 0.05/0.1 断言、`autodl-h3-character-optimize` 的 MV 英文制作稿校验，以及 `adapters.test.ts`（基线副本里带着新用例，属基线构造产物）。`scene-model` 那条在全量里偶发（单跑通过），两次全量结果不一致，按时序偶发处理。
- **未验**：这次真实重跑没有证据表明上游当时仍吐了 `<think>`（模型是否吐思考每次不同），所以「线上真的剥掉了一次思考」没有直接证据，只有「剥离逻辑的单元/集成测试 + 离线回放 + 这条任务改后跑通」三层；上游若换成别的思考写法（例如不带标签的散文式思考），仍然只能靠字数上限那道闸门兜底。

## 2026-11-04：#976 真实 TiTi 任务实测（用户自行提交）

- 用户自行跑了一条真实任务 #976：引导视频是武馆里打拳的男子（1080×1920 / 30fps / 14.604 秒），角色图是一只橘白长毛猫，提示词留空，请求 15 秒 / 9:16 / 768p。任务 `completed`，asset 8183，上游任务号 `9851c6d7-5348-42a1-aabe-8763be4460f5`，创建 23:16、完成 00:00。库里只有这一条 TiTi 记录。
- 落库形状与设计一致：`input_json` 里 `workflow_id=minimax_h3_zm_titi`、`mode=edit`、`duration=15`、`resolution=768p`、`aspect_ratio=9:16`、`content_prompt=""`，`image_url`/`video_url` 都是 `media/refs/<sha>` 本地文件；`meta.autodl_temp_video` 与 `temp_reference_cleanup_error` 均为 null，说明七牛临时对象已发布并删除成功。空提示词提交这条链路是真走通的，不是只在单测里成立。
- 成片实测：768×1344 / 48fps / 15.083 秒 / AAC 32 kHz 立体声（48fps 来自本地插帧后处理，不是上游）。比例跟随引导视频的 9:16，分辨率按 768p 一档。
- **原声保留有量化证据**：两轨解码成 16 kHz 单声道，±1.5 秒归一化互相关峰值 0.9152，最佳延迟 −25 ms；逐秒 RMS 曲线与引导视频同形（引导 0.058/0.303/0.244/0.175…，成片 0.087/0.339/0.254/0.230…）。成片音轨是原声的重编码，不是模型重新生成的声音。证据 `output/titi-976/audio-report.json`，比对脚本 `output/titi-976/compare_audio.py`。
- **换人效果有画面证据**：`output/titi-976/compare-sheet.jpg` 把 0.5 / 4 / 8 / 12 秒的引导帧与成片帧并排——男子被替换成那只猫，站立位置、抬手与双掌前推的动作相位、牌匾/红缨枪/红绸/烟雾背景都跟着原片走。
- 观察到的差异，不能忽略：成片比引导视频长 0.48 秒（按请求的 15 秒生成，尾部是外推的，不是照搬原片时长）；输出的动作是「猫的版本」——四足动物没法逐帧复刻人类的手型，所以位置与相位对得上、关节细节不等价；口型这一项无法在猫身上评估，只能确认音轨是原声。
- 计费按高峰价估算：15 秒 × ¥0.100 = ¥1.50（23:16 属 08:00–24:00 区间）。
- 顺手补掉实测暴露的两个界面缺口：详情页「复用原素材」回放 TiTi 时，之前只把引导视频挂回面板、角色图只在提交时从记录里取，界面看不到用的是哪张图——现在新增 `titiCharacterImage`（新选的图 > 回放记录里的角色图，非回放不猜），角色替换输入区在回放时也显示「角色图 已选 / 引导视频 已选 / 已就绪」并允许换图换视频，提交时优先用面板当前值；回放摘要把「首帧」改成「角色图+引导视频」。浏览器实测：`output/titi-976/replay-check.mjs` 打开 #976 → 复用原素材，模式=角色替换、时长 15、比例 9:16、工作流=minimax_h3_zm_titi、引导视频地址回填、768p 高亮，而当前绑定仍是 `minimax_h3_zm_nono`，说明回放没有偷偷换成当前绑定；截图 `output/titi-976/replay-composer.png`。
- 仍未验：多主体画面里换的是哪一个人；25 秒上限；WebM 引导视频；同一条参考图在不同姿态下的身份稳定性（本次只有一条样本）。

## 2026-11-04：接入 AutoDL「H3 全自动角色动迁替换」（TiTi）

- 需求来自 https://autodl.art/large-model/comfyui/minimax_h3_zm_titi 。工作流把引导视频里的一个角色换成角色图里的人，保留原片运镜、动作、口型与声音；5–25 秒，只有 768p 横 / 竖，¥0.100/秒（08:00–24:00）、¥0.090/秒（00:00–08:00）。
- 目录层：`shared/autodl-workflows.ts` 增加 `minimax_h3_zm_titi`（提交路径是 camel-case 的 `minimax_h3_zm_TiTi`），并标记它不支持 seed / 高速高质 / 1:1，新增 `requiresGuideVideo` 供前端切换形态。目录仍是唯一真值，适配器与生成栏下拉都读它。
- 适配层：`server/adapters.ts` 的 `adaptVideoStart` 增加 TiTi 分支，body 只有 `ref_image`、`ref_video`、`duration`、`resolution`、可选 `prompt`；5–25 整数时长、`768p竖/横`、1:1 拒绝、`prompt` ≤2048。`assertVideoEditSupported` 对 TiTi 放行 `mode=edit`，其余 AutoDL 工作流仍报 `PROVIDER_VIDEO_EDIT_UNSUPPORTED`。
- 输入层：图片走既有 data URI 通道；引导视频是真正的视频输入，公网直链透传，本地 `/media/*` 先 `probeVideo` 校验容器（MP4/WebM/MOV）与时长（≤25 秒）再复用七牛临时对象发布，标识写入 `meta.autodl_temp_video`。原先只清理 `goanyai_temp_video` 的 `cleanupGoAnyAiVideo` 改名为 `cleanupTempReferenceVideo`，同时清这两个键，失败记 `temp_reference_cleanup_error`。本机与内网地址在落库前就返回 `AUTODL_TITI_VIDEO_NOT_PUBLIC`。
- 生成栏：`src/components/Composer.tsx` 增加 `titi` 输入形态——选中该工作流时模式单选只剩「角色替换」，分辨率只有 768p，时长区间 5–25 秒，比例按**引导视频**探测（成片按它的比例裁剪），角色图 + 引导视频都齐才允许提交，提示词留空也能提交。该工作流跳过提示词优化（官方明确说自然描述最好，H3 六段式反而更差），界面直接显示「角色替换不做提示词优化」；提交时始终带 `model`，服务端才认得出这是允许空提示词的角色替换。
- 回放：详情页重新生成会把当时的引导视频挂回面板并按原时长 / 原工作流提交，`mode=edit` 与 `video_url` 都保留在记录里。
- 验证：`npx tsc --noEmit -p tsconfig.server.json` 与 `tsconfig.app.json` 均通过；`npm run build`（tsc -b + vite）通过。单测 `tests/adapters.test.ts` 新增 2 项（请求形状 + 负路径），58→60 全部通过。新集成 `tests/autodl-titi.integration.test.ts`（真子进程 server + mock 上游 + 真 SQLite，零付费）通过：空提示词提交完成、mock 上游收到原始 data URI 角色图与公网引导视频、`768p竖`、记录可回放；带提示词时上游收到用户原话且为 `768p横`；六条负路径均 400 且上游 create 计数不变。`tests/goanyai-qiniu.test.ts` 与 `tests/goanyai-video.test.ts` 7 项通过（确认 webm 白名单与删除护栏未被放宽）。
- 界面验收：`output/playwright/titi-ui-verify.mjs` 在真实 :5173 / :3001 上临时把视频能力绑到 TiTi，断言模式只剩「角色替换」、时长 5–25 秒、只有 768p、缺角色图时禁用生成并且提示逐项指出缺什么，截图 `output/playwright/titi-composer.png`；脚本结束后把绑定还原成 `minimax_h3_zm_nono` 并断言还原成功。切回普通工作流后模式恢复为「文生 / 首尾帧 / 多图音频」、时长 1–15 秒、无角色替换区块。
- 未完成（本条落地时）：没有在本条里发起真实 TiTi 付费任务；用户随后自行跑了 #976，真实成片与原声保留的证据见上一条。

## 2026-10-31：恢复 #883 与修复视频复查后的失败状态残留

- #883 第三版本任务号与 AutoDL 成功记录一致，当前供应源及模型也与提交记录一致。调用既有 refresh 接口并指定 assetId=7586，复用原任务号取回成片并下载；没有提交新的生成任务。原 ECONNABORTED 本次未重现，不能宣称其网络原因已消除。
- 修复 syncVideoJob：复查收到运行中或完成结果时，先将对应失败资产恢复为 pending 并清除错误，再汇总生成记录，避免运行中仍被汇总为 failed、后续自动轮询中断，以及下载阶段仍展示旧失败。
- 新增集成回归覆盖 failed → refresh → processing/pending → 后续 refresh → completed/ready，断言任务号与版本数量不变、没有新增上游提交；server.integration.test.ts 全部 38 项通过。
- 实际桌面页面 /#/tasks/video/883 已显示已完成、三个版本均为视频已保存，第三个本地视频链接可见。实际 #883 的成片恢复验证与测试模拟的仍在运行恢复分支分别验证，不将前者当作后者的线上复现。

## 2026-10-30：S02 保留原旋律的单次付费生成实验（#903 已完成）

- 用户报告成片 #897 歌词入点接近但旋律走音，授权仅重新生成 S02 一次。对比 #897 原始成片与 S01 切片，±0.5 秒延迟内归一化波形最大相关性：伴奏 1–10 秒 0.4994，人声 12–14 秒 0.0693；这是混合音频波形比较，不是隔离人声音高或人工试听结论。证据 output/audio-897-comparison/report.json。
- 在现有六段 MV 稿中增加明确跟随 Audio 1 原旋律、音高走势、调性、节奏、乐句和拖音的约束；时间表仅控制可见表演，要求保留录制人声，禁止重唱、改曲、变调和拉伸。保留现有 sings 句式、视觉流程及音轨引用。
- 制作稿回归 12/12 通过，包含 H3 音乐段最多三句限制与实际标签校验。单次提交 S02 新任务 #903（attempt 4），原 #902 保留；实际 generations.prompt 确认新约束，Audio 1 指向 S02.wav，模型 minimax_h3_zm_nono；未重生成其他分段。
- #903 已完成并下载为 media/video-903-0-1793327475928.mp4，音轨 12.224 秒。output/s02-melody-trial 保存旧任务快照、提交结果、精确提交稿、final.json 和 audio-comparison.json；仅提交这一次，未追加付费重试，未后期替换音轨。
- 同样 ±0.5 秒搜索、忽略增益差异的波形比较，四个窗口 0.5–2 / 2.5–5 / 5–8 / 8–11.5 秒：旧 #902 为 0.1905 / 0.1359 / 0.1269 / 0.0622，新 #903 为 0.7994 / 0.4619 / 0.4160 / 0.4177。新版混合音频更接近原录音，但并非完整一致；没有隔离人声音高或人工试听证据，不宣称走音已解决。本次仍经过视觉稿重新生成，不能把差异单独归因于某一个提示词。

## 2026-10-30：按人工确认歌词恢复 S14 五句

- 用户确认 S14 五句并明确 Is unexpected 有杂音、允许粗略时间但不得忽略。两个引擎均错词漏句，不能继续用识别成功与否决定确认歌词是否存在。
- 单段 ASR 接口新增 confirmed_lyrics，校验为原歌词中的非空句子列表，保存到切片并供后续单段识别和 realign_only 优先使用；原始转写保留。页面明确标为人工确认文本、自动粗略时间。
- 实际 S14 保存五句，时间 0.00–1.30 / 1.50–2.16 / 2.70–5.32 / 5.94–8.28 / 8.36–9.98 秒；其他 18 段逐字段不变。非法文本返回 400；再次不带覆盖文本 realign_only 后五句仍保留，浏览器刷新验证文本与粗略提示，截图 output/playwright/s14-confirmed-aligned.png。未发付费识别请求，未人工试听验收时间精度。
- tsc -b 仅报既有 server/mv-production-brief.ts:162 类型转换错误；本次未修改该文件。

## 2026-10-30：恢复 S11 被选句过滤误删的首句

- S11 本地识别保留了 Unexpected love，但 unexpected 的词时间为 1.48–1.48 秒；原选句逻辑仅统计正时长匹配词，误将两词句判为单词证据不足，并让后一句强制对齐覆盖首句音频。
- 选句现在计入零时长词的文字匹配证据，边界仍只取正时长词；没有正时长词或没有足够文字匹配的句子仍不补入，含零时长词的句子标为待核对。
- 回归先复现漏句，再通过全部 34 项测试；改动文件 lint 无警告。真实 realign_only 接口重新保存 S11 四句，时间为 0.84–2.68 / 3.24–5.02 / 5.52–7.10 / 7.62–9.98 秒；其他 18 段逐字段一致。
- 桌面浏览器刷新后四句与时间可见，证据 output/playwright/s11-live-aligned.png；未发付费识别请求，时间准确性未人工试听核验。

## 2026-10-30：修复个别零时长词导致整段强制对齐失败

- 改为逐句验收：个别零时长词从词时间中移除并记入 unaligned_words，保留原歌词全文和其他有效词支持的句子边界；整句无有效时间、缺句或无效时间仍拒绝保存。
- Python 错误以 JSON 返回简短中文消息，堆栈只进入服务端日志；页面明确标注未独立对齐的词数及对应句子。
- Python 回归 6/6、MV 针对性回归 33/33 通过。S12 真实 realign_only 接口返回 200，保存 5 句、标记 2 个未对齐词，其他 18 段逐字段不变；浏览器刷新后显示新时间和警告，截图 output/playwright/s12-live-aligned.png。
- 此次验证证明零时长词不再阻断保存和页面读取；未人工试听证明时间准确，未批量改写 S13/S14。

## 2026-10-30：强制对齐接入 MV 实际读取与保存

- 单段重新 ASR 在转写选词后调用 scripts/mv-align.py，使用应用专用 .venv-mv-alignment / stable-ts 2.19.1；alignment 与原始识别分开保存。读取已对齐结果直接使用句子边界，避免二次词串匹配把最后一个词挤到邻句。
- 支持 realign_only=true 复用既有识别，不发付费请求。S10 已通过真实接口保存对齐并刷新验证，其他 18 段未变；清除 S10 旧验收缓存，未修改已有分镜和视频。
- 真实桌面页面刷新并重新选择 Unexpected Love 后，S10 显示 0.70–2.92 / 3.28–5.34 / 5.74–7.74 / 7.74–9.98 秒；截图 output/playwright/s10-live-aligned.png。这是应用接入验证，不是人工试听准确性验收。第一句开口分歧仍待试听；S09、S11–S14 未批量更新。
- 针对性回归 33/33、对齐模块 lint 通过；tsc 仍只报既有 server/mv-production-brief.ts:162 类型转换错误。

## 2026-10-30：S10 给定歌词强制对齐实验

- 使用独立 output/asr-align-venv，安装 stable-ts 2.19.1 / openai-whisper 20250625，复用缓存 faster-whisper small CUDA；未改变系统 Python 依赖、应用 ASR 路径或任务数据库。未发现环境及 .env 中的 ElevenLabs 凭据，未调用付费接口。
- 固定四句原歌词，分别对 S10 的 10 秒实际切片和包含 S09–S11 的 27 秒母带音频进行 model.align，关闭静音裁剪及无声跳过。两组第二、第三、第四句最大边界差分别为 0.02/0.02/0.06 秒；第三句起点为 5.74/5.72 秒，旧 MiniMax 对应识别从 3.58 秒开始。
- 第一句起点为 0.70/0.16 秒，分歧 0.54 秒；第四句上下文尾音到 10.04 秒。未试听逐句人工核验，未证明新时间准确，不自动覆盖生产数据。两个结果来自同一模型，不能作为独立准确率证据。
- 可复现脚本 output/align-s10-stable.py；原始结果、SRT、比较 JSON 和内嵌音频逐句试听页 output/s10-forced-alignment/review.html 已生成。下一验收点是试听第一句开口及四句尾音；通过后再决定接入和扩展 S09–S14。

## 2026-10-30：S09–S14 ASR 排查（时间准确性未解决）

- 真实缓存复核：S09 MiniMax 第二句为 2.92–3.64 秒；重新本地识别实际切片为 2.22–5.38 秒，连续音频识别句尾约为本段 5.76 秒。原始引擎时间冲突，不应以文字匹配成功宣称准确。诊断记录 output/s09-s14-source-audit.json；未改写数据库识别结果。
- 撤除切片缺句按旧母带位置自动恢复，母带仅提供附近候选歌词。S09 真实接口已由四句恢复为两句；仍使用原缓存时间，不能宣称时间修好。S12 的 Out of nowhere girl 与 S14 的漏识别仍待解决。
- 相关回归 33 项通过；测试证明不再凭空补句，不证明实际音频时间精确。双引擎时间冲突处理、S09–S14 逐句核验及页面验收未完成。

## 2026-10-30：MV 逐段手动编辑分镜

- 每段“重新 ASR”左侧新增“编辑分镜”，可修改画面、动作、摄影、关键句和衔接说明；支持保存、取消、空白必填校验、失败保留草稿，编辑时聚焦画面字段，切换任务清理草稿。阅读区补充衔接说明。
- 新增 PUT /api/mv/jobs/:id/segments/:segmentId/plan，仅更新 plan_json；段号、段落名、已有视频和验收记录保留，不调用模型。API 文档已更新。
- 实际 localhost:5173 的 Unexpected Love / S01 验证：修改摄影保存 200，刷新仍保留；取消不写入；模拟保存 500 后草稿保留且可重试；服务端空白输入返回 400；已有视频、验收数据和其他 18 段逐字段一致。验证后恢复原分镜，未提交生成任务。脚本 output/playwright/verify-beat-edit.js。
- MV 概念／分镜测试 11/11 通过，改动前端 lint 无错误；全项目 tsc -b 仍被未修改的 server/mv-production-brief.ts:162 的 MvSegmentCues 类型转换错误阻断。

## 2026-10-30：MV 概念手动编辑

- 在“重做概念”左侧新增“编辑”，卡片内可修改标题、概述、视觉世界、影像质感，支持取消、保存中状态与失败保留草稿；切换任务清理草稿。
- 新增 PUT /api/mv/jobs/:id/concept，沿用概念字段校验，保留角色、备注、选角绑定和已有分镜、视频，不调用模型；接口说明已更新。
- 实际 localhost:5173 页面验证 Unexpected Love：修改标题后取消恢复原文；保存 PUT 返回 200，GET 重读一致，保留 2 个角色和 19 段；刷新后“编辑”与“重做概念”正常显示。针对性 lint 无错误，MV 概念测试 11/11 通过。
- 全项目 tsc -b 被既有 server/mv-production-brief.ts:162 的 MvSegmentCues 类型转换错误阻断，该文件未修改。

## 2026-10-29：MV 专用制作稿接入 H3 六段编译

- MV 提交入口既有的 compileMvProductionBrief 现在直接输出 H3 六段；视觉 JSON 继续作为中间稿。引用按出站槽位转换，歌手/演员归属、前段尾帧、跨段演唱与原镜头切点保留；母带为 audio reuse / fully_copy，去掉旧模板自动添加环境声的要求。既有 promptsama-mv-v1 仅保留为管线/重试标记，历史原稿不自动重写。
- #893 v3 / asset 7247 本地复核：14 秒、16:9、3 图、1 音轨、0/5/9/14 秒镜头边界；视觉字段除标签转换外逐字保留，Subject 1 演唱、Subject 2 不演唱，5453 字符六段稿通过结构校验。证据 output/context-ir-893-v3/local-six-section-prompt.txt 与 local-six-section-check.json；复核脚本 output/verify-mv-893-h3.mjs。
- 针对性 MV 制作稿及重放测试 14/14 通过，TypeScript 编译通过；未提交上游请求，尚未验证新稿的实际歌曲复制或口型效果。

## 2026-10-29：以 #893 v3 官方实测修正模仿 H3 的 MV 母带合同

- 官方 Context-IR 实测及 Ref 指南证明母带应使用 audio reuse / fully_copy，正文可引用实际 Audio 音源。找到社区 Minimax-H3-lipsync-mv 的 90 秒示例；只核对作者说明，未试听成片，未把它当作官方 MV 或本项目效果证明。来源与边界记录在 docs/h3-mv-audio-reuse.md。
- 写手对明确母带输入启用专用合同：原曲与口型跟随、不猜歌词或人声入点、剧情演员不演唱、不新增环境声及结尾静音；装配保留摘要和正文的音源，固定原歌曲声音章节并输出 fully_copy；校验器允许真实音频输入的 audio reuse / audio reference 任务类型。纠正本日旧规则把复用歌曲的 non_diegetic_music 固定为 N/A 的做法。普通音色路径保持原行为。
- 验证：六组 H3 写手、主表、格式、人物、对白、分镜回归 149 项通过；随后摘要保留修正的主表 21 项再次通过。TypeScript 编译验证；未新增真实 Chat 或付费视频任务，尚未验证写手遵循率、歌曲复制和口型效果。当前工作目录无 Git 元数据，按已读文件定点修改。

## 2026-10-29：将三篇社区指南规则接入“模仿 H3”

- 对照会话已读 SunoMV、Pixo 与 BeatAPI 内容，保留现有素材绑定、三段/六段格式、逐字对白、时间码、动作因果与首尾帧规则，只补缺项。分镜增加动作轴线、视线/运动方向与道具状态衔接，以及按脚本或导演方法需要选择的转场触发条件；不为技巧新增剧情、物体或切镜。
- 写手承接空间关系与转场，按同时可读需求选择焦点，不重排批准的计划；场景录音增加距离、方向、远近与反射的一致性。明确复用成品歌曲且未要求新增配乐时使用 `non_diegetic_music: N/A`，音色样本仍不复制样本台词或音乐。未增加模型调用、API、数据库或 UI；未修改 MV 独立 production brief 路径。
- 验证：修改前两组现有回归 52/52 通过；修改后分镜、写手、人物绑定、对白与格式校验 127/127 通过，TypeScript `tsc -b` 通过。未运行真实 Chat 或视频生成，规则遵循与成片效果未验证。当前目录无 Git 元数据，按已读内容定点替换；文档 `docs/h3-cinematic-planning.md` 记录规则落点及来源。

## 2026-10-29：GoAnyAI 原样复用 #892 实验 #894

- 用户要求将 #892 原样送到 GoAnyAI。3859 字符提示词逐字一致；3 张参考图及 S01 母带的公网文件均与本地原件 SHA-256 一致；14 秒、16:9、768p，关闭再次优化。
- 已单次提交 GoAnyAI MiniMax-H3，任务 #894、素材 7245，上游 task_Nfw0Sdh851EgZDYogun7aIlPEDHrSenE；直接查询 GoAnyAI 返回 HTTP 200 / queued（本地 generating 不代表真实上游状态：现有轮询依赖当前视频绑定）。后续直接查原平台，完成后仅临时切绑定刷新下载并恢复，不重新生成。提交后已恢复 AutoDL.Art / minimax_h3_zm_nono 视频绑定。不自动重试或增加付费生成，不改 MV 分段。
- 最终结果：2026-10-29 17:38 查询 GoAnyAI 返回 failed / video_generation_failed，错误“OpenAI video 任务异常: 任务失败或取消”。仅临时切换 GoAnyAI 刷新原任务，将 #894 和素材 7245 同步为 failed / GOANYAI_TASK_FAILED，随后恢复 AutoDL.Art / minimax_h3_zm_nono。未返回视频，因此无法验收音频或口型；不能据此判断 GoAnyAI 是否能保留母带。未重试、未新增生成。
- 请求、素材校验及收据保存在 output/experiment-goanyai-892-*；终态证据 output/experiment-goanyai-894-terminal.json。本次实验结束，停止定时检查。

## 2026-10-29：单次 u24 音频实验 #893

- 用户授权一次付费实验。复用 #892 的 3 张图片和同一 S01 母带切片；删除开场提前对口型指令、统一女主停步与男主回头顺序，禁止新增或替代音乐、人声和环境声。实验仅改提交稿，不改生产编译器。
- 提交 minimax_h3_zm_u24、14 秒、768p 横屏，关闭提示词优化；任务 #893，素材 7244，上游任务 edacb65f-79d4-4da6-b82a-74334d1c11e0。本地保存稿与最终任务提示词逐字一致；AutoDL 调用日志确认 u24、14 秒和 ref_audio_0 已收到。已完成并下载原始视频。独立 ASR 验收失败：人声从 0.00 秒开始（母带 11.24 秒），关键词覆盖 0%，出现不属于母带的唱词/对白；用户试听也确认乱唱。证据 output/experiment-u24-893-verification.json。此结果说明清理本次提示词冲突并换用 u24 仍不足以保留母带；不能断言工作流或缺少 DIALOGUE 是单独根因。未改原 MV 分段，不自动重试或增加付费生成。
- 实验稿、请求及提交收据保存在 output/experiment-u24-clean-892-*；本实验同时清理提示词并更换工作流，不是单变量对照，结果不能单独证明工作流是根因。

## 2026-10-29：移除 MV 歌词时间表

- 按用户反馈删除最终英文制作稿的 `[VOCAL TIMING]`、歌词转写、句级/逐词估计时间；英文写手也不再接收 ASR 演唱及器乐窗口，要求不写数字演唱时间。保留 Audio1 的原音乐与演唱、器乐期间不做演唱口型、仅所选主唱对口型等简短约束。ASR 数据仍用于工作区核对和验收。
- 验证：10 项单元/模拟接口集成测试与 TypeScript 检查通过，断言实际发送稿无时间表、歌词重复和估计时标；真实 #891 只读回放通过，样例更新为 3199 字符，3 图与 1 条母带切片绑定保持。文档已同步；未提交视频生成，成片效果未验证。

## 2026-10-29：MV 默认英文 production brief

- MV 视频提交改用独立 PromptSama 风格制作稿：Chat 只翻译视觉描述，代码固定参考素材编号、选中主唱、原文歌词、局部时序、器乐窗口和前段末帧承接。最终指令默认英文，歌词保持原语言；人物使用 Character1/Character2，素材使用 Image1/Audio1。主演兼主唱共用身份，非主唱演员禁止对口型。
- `[PRODUCTION SOUND]` 明确 Audio1 保留母带音乐与人声、清晰居中演唱及轻微环境声，禁止新增音乐和对白。MV 跳过通用 H3 模仿和对白修复；生成与素材入参留存 `mv_prompt_format`，重提保持格式与原稿。已编译 MV 英文稿不再受仅允许 H3 优化选语言的旧校验拦截。
- 验证：29 项针对性测试及 TypeScript 通过；隔离 HTTP → Chat 模拟接口 → AutoDL 模拟接口验证英文稿原样送出、只提交母带切片、人物参考编号、11.24 秒开口约束及非英文译稿在视频提交前拦截。新单测已加入 npm test；未运行整库测试。
- #891 只读数据库与当前同段时间表回放：3 图、1 音频、14 秒、11.24 秒开口；人工翻译视觉稿经过新编译器生成 `output/mv-891-production-brief.txt`（3779 字符），回放收据与脚本同目录。该回放不调用 Chat 或视频模型，不改任务；未重提交 #891，实际成片口型仍待验证。文档 `docs/mv.md` 已同步。

## 2026-10-29：#891 H3 人物去重与主唱口型

- 视觉归类新增 Subject 只接受未归属图片，避免已锁定的 Matt Wertz、艾拉因主演/主唱身份或别名再次生成 Subject。主演兼主唱共用一个 Subject。
- 角色绑定与最终音频时序约束明确：仅已选主唱对口型；非主唱主演只表演剧情动作，主唱不出镜时保留画外演唱，不把口型转移给主演。
- H3 对白解析排除主唱、主演和选角元数据，避免把 Matt Wertz 当成缺失对白并触发源稿回退；MV 保留分析按母带歌曲切片描述 Audio 1，保留原演唱、歌词与时序。
- 验证：TypeScript 编译通过；H3 Subject、对白策略与 MV 提示词 67 项测试通过，包含 #891 相同参考图排列与重复别名场景。未重提交 #891，未调用视频生成；尚未用成片验证模型遵循口型约束。当前目录无 Git 元数据，未能提供 git diff。

## 2026-10-29：裁片 ASR 与确认歌词核对

- 当前裁片逐段独立 ASR，按音频路径验证结果有效性；确认歌词决定正文，补漏词、纠正错词、剔除多余转写。母带 ASR 仅提供漏识别整句的补齐时间参考，估计时间明确标为待试听核对，人工切点保持不变。
- 后续发现全局补句会把 S04 的 There used 带入 S03。改为按当前切片 ASR 的句子边界逐句重核对，补齐句限于有重叠支持的句子区间；整句补齐的所有词重新生成估计时间，避免零时长首词丢失。真实刷新页面验证 S03 止于 Tell me where you came from、S04 保留完整首句；S01/S02 断言继续通过，页面异常 0。TypeScript 和 13 项针对性测试通过；这证明所查边界及匹配规则，未人工逐段听完整曲。
- 真实任务 S01 第一句已补回，S02 从 Now 开始；S01 不再显示跨段 Now。覆盖漏掉第一句、误识别 Thanks for watching、切片路径失效等反例。
- 验证：TypeScript 与 27 项针对性测试通过；Playwright 真实任务页面确认首句、分段歌词、错词纠正、多余文本剔除和估计时间标记，页面运行异常 0。长驻浏览器记录中的 Chat 观察流及历史生成刷新存在后端重启连接错误。

## 2026-10-29：人工波形裁切替代自动分段

- 用户否决自动分段及文本切点表单，改为母带实际波形：Canvas + WebGPU 渲染，GPU 不可用时 Canvas 2D；点击加整秒裁点、黄色竖线拖动、方向键调整、Delete 删除、缩放与逐段试听。相邻裁点（含曲尾）超过 15 秒整段标红，支持 1 秒片段。
- 人工确认后才重切，切片还原母带校验通过后事务替换分段，弃用旧分镜/视频/合成绑定，保留历史文件与生成。ASR 只更新时间参考，不自动决定切点。已保存裁点通过 manual_boundaries 返回并恢复。
- 真实任务已清除错误视频绑定（包括 S06）；未替用户保存新的裁点、未生成视频。
- 验证：TypeScript 和 16 项针对性测试通过；HTTP 集成验证人工切点 13/26/27、无效输入保护、ASR 保持切片。Playwright 真实母带 8760 个波峰采样，确认 WebGPU 渲染、点击/拖动/键盘/删除、1 秒段、超长曲尾标红、完整有效裁点允许保存；页面运行异常 0。后台热重启期间 Chat 观察流出现一次连接重置，与波形无关。

## 2026-10-29：MV 唯一音轨与歌词空档分段

- MV 只提交本段母带切片作为 ref_audio_0 / Audio 1；人物卡保留图片身份绑定，排除声音样本与声音编号。角色提示不再要求沿用人物原型声音。H3 改写后重新附加音频用途及局部演唱时间表。
- 听母带并重规划会按 ASR 句子和匹配歌词区间寻找整秒空档，整体求解连续覆盖的 10–15 秒分段，避免贪心留下无法覆盖的尾段。新切片独立写入并逐样本校验；无解返回 422，原切片保留。已有视频且需移动切点返回 409。同任务重规划与提交互斥。
- 提交要求 ASR，切点仍在演唱句内时停止，不发起计费生成。初次创建的均匀切片为待对时切片；界面说明唯一音轨与按句分段动作。
- 验证：TypeScript、37 项针对性测试通过；真实 HTTP＋FFmpeg 覆盖 14/27 秒切点移动到 13/25 秒、无空档保留切片、已有视频阻止移动。Playwright 验证真实任务页面的唯一音轨说明及 12 个等待按钮，页面和本轮控制台错误为 0。
- 未重切真实任务，未调用计费模型。ASR 句末不等于声学上已完全收音，持续音漏标及模型口型遵循程度仍需人工试听/验片；提示词时间表不能作为模型硬性同步能力的证明。

## 2026-10-29：MV 实际末帧承接与续唱约束

- 后续生产段提交前必须等前段 `completed` 且本地视频 `ready`；服务端缺失条件返回 409 / `MV_PREVIOUS_FRAME_REQUIRED`，批量提交将这类段列入 `waiting`，不自动续交。
- 从前段成片保留时长对应的 24fps 最后一帧抽图，排在参考图第一位；人物与场景图不能替代这个起始状态。续唱边界要求同人、同口型与动作相位，本段下段续唱时不得提前收口；H3 改写后重新附加连续性规则。
- 页面显示具体等待段号、续唱强制承接原因，并禁用不可提交按钮。真实任务 1 的 12 个待承接按钮已用 Playwright 验证，刷新后页面异常与控制台错误均为 0；截图 `output/playwright/mv-continuity-waiting.png`。
- 验证：TypeScript 通过；末帧/合成/提示词 13 项通过，HTTP 集成 1 项通过（覆盖缺前段视频时单段 409、批量 waiting 且不创建生成任务）。未发起计费生成；末帧是 H3 多图参考输入，尚未验片证明像素级首帧或口型连续性。
- 当前规则落实的是此前的所有后段强制承接要求；官方全局 Shotlist、连续与硬切分支、Beat Grid 剪辑尚未实现，不能视为完整官方 MV 工作流。

## 2026-10-29：重设计 MV 选角与场景

- 按「出镜角色 → 演唱人员 → 拍摄场景」重排；角色绑定优先，介绍默认折叠，概念区不再重复铺开人物介绍。沿用深色主题、分隔行和原有人物/场景库。
- 新增角色完成计数、待绑定/已选择/人物重复反馈；底部统一保存，缺失或重复绑定时显示原因并禁用保存。保留主唱多选、场景移除、创建入口和失败草稿。
- 验证：TypeScript 通过。Playwright 使用真实任务与人物列表，验证两个角色单选、计数回填、重复拦截；受控保存失败后保留选择，重试成功后显示已保存。未写入真实任务、未触发计费生成。截图 output/playwright/mv-casting-empty.png 与 mv-casting-selected.png；脚本 mv-casting-redesign.js。受控 502 为预期控制台错误，无页面运行异常。

## 2026-10-29：人物介绍退出 MV 分镜输入

- 分镜请求移除概念人物介绍与人物库描述，只保留人物代号、主唱身份和固定绑定关系；视频编译不再附加概念人物介绍。人物参考素材绑定保留。
- 分镜规则禁止在画面、动作、摄影、衔接中复述年龄、外貌、身材、气质、服装介绍，包括来自视觉世界与上一段的介绍。
- 验证：44 项相关测试和 TypeScript 通过，编译测试明确断言人物介绍不进入提示词。未调用上游重写分镜，模型实际输出尚未验证；已有分镜未自动修改。

## 2026-10-29：MV 按概念角色单选绑定

- 概念有几个角色就显示几个独立绑定位；人物库对这些位置使用单选，主唱仍可多选。
- 保存按角色顺序持久化 character_bindings；数量不足、空位、重复人物均返回 400。分镜和视频提示词带固定角色对应关系，缺失绑定时禁止继续；重做概念后重新绑定。
- 验证：45 项相关测试通过，覆盖保存重读与非法绑定不覆盖原值；TypeScript 通过。实际侧栏显示「绑定他」「绑定她」，弹窗人物控件为 radio。未调用计费生成接口。

## 2026-10-29：场景提示词与图片接口按钮

- 场景编辑区新增「生成提示词」「用图片接口生成」与可编辑图片提示词；复用现有 Chat 优化和图片生成接口，不新增后端路由。生成完成后回填场景参考图，保存才固定到场景库。
- 保留手动选图、移除图和原有灰盒模型图入口。出图失败保留提示词与旧图；生成过程中禁用重复提交，显示当前阶段。
- 验证：TypeScript 通过；实际侧栏 MV 场景编辑区已看到两个按钮与选图入口。隔离 Playwright 在同一 Vite 应用中以受控接口响应验证提示词回填、编辑后请求、异步任务轮询回填预览、502 错误保留输入与旧图、文件选图及保存请求携带参考图；未调用计费出图接口。验证脚本位于 output/playwright/scene-buttons.js。

## 2026-10-29：MV 视觉说明误作对白修正

- 对白识别器此前将「动作」「关键句」「开口时间」等制作字段识别成角色名，把整段视觉说明包装为中文对白；现将这些字段排除。
- MV 分镜规则明确只写视觉动作、表情与母带演唱口型，禁止新增对白、旁白、独白和唱词。时间轴歌词去除触发对白识别的引号，避免生成重复演唱块。
- 验证：MV 编译结果实际通过 H3 对白规范化与校验，有词段仅保留原歌词块各一次，器乐段为零块；相关测试 44 项通过，TypeScript 通过。未新发起计费视频生成，未声称成片已验收；已有视频不自动重做。

## 2026-10-29：MV 多人主唱选角与场景入口

- MV 新增独立「选角与场景」区；主唱支持多选，与其他出镜人物分别保存。主唱身份传入概念、分镜和视频提示词，两类人物去重后提交参考资料。
- 接入现有场景库，可从概念视觉世界预填场景草稿，保存后生成模型图、选用于本片；保存设定时服务端冻结场景描述与已有参考图。模型图继续用于设计查看，不作为视频首帧。
- 未保存设定时后续操作提示先保存；已有概念、分镜与视频不自动重做。歌词按钮改为「编辑歌词」，选角不再混在歌词工具条。
- 验证：TypeScript 通过；多人主唱保存/重读、场景快照稳定性、非法输入与清空设定的隔离 HTTP 集成测试，加现有提示词测试，共 9 项通过。实际桌面 MV 页面已打开两个选角与场景入口，场景草稿正确预填；没有新发起图片或视频生成。

## 2026-10-29：MV 逐词边界、上游 Chat 与画廊版本修正

- 歌词按 ASR 逐词时间切段；跨边界只续唱该句剩余词，持续音跨界标记续唱，不移动后面的实测词时。未听清的词保留「估计」标识，不能把插值当成精确测量。
- 关闭 ASR 的 `no_speech_threshold` 跳过判定，真实母带对照：原 44 条转写漏掉首段副歌，修正后恢复 51.82–71.06 秒四条副歌，46 条转写；未人工核准每个词的时间。
- MV 路由恢复共享上游 Chat；实际 1440×900 页面已读到观察窗、歌词续唱标记和「自动重生成已暂停」。job 1 保持 `auto_verify=false`，没有新提交视频；既有 S06 任务不代表验收通过。
- 画廊隐藏 `mv:` 分段生成尝试，首次合成创建项目记录，再次合成追加一个独立视频版本与文件。隔离 HTTP 集成测试验证两次合成后只有一条画廊记录、两个版本且两个 URL 都可访问；尚未合成的项目在 MV 工作区查看。
- 验证：MV 针对性测试 60 项通过，新增画廊集成 1 项通过；末次边界/提示词/重试/画廊 24 项复验通过；TypeScript 与 Vite 构建通过（已有大包体警告）。整库测试此前无输出超时后停止，未宣称整库通过。

## 2026-10-29：MV 制作台（歌词 → 分镜 → 生成 → 成片）

- 目标：GrokMaker 里原本只有 MV 的**音频侧**（探测源、解码母带、切整数秒片段、校验可还原），没有任何视频侧也没有界面。这次补上制作层，并给它一块独立工作区（素材库「工作区 → MV 制作」，`#/mv`）。
- 歌词引擎 [shared/mv-lyrics.ts](shared/mv-lyrics.ts)（纯函数）：逐行解析（英文行主行、中文行自动成为译文、`|` 分隔同行也算译文）→ n-gram 重复检测（2–16 句一组、出现 ≥2 次、最长优先、互不重叠）认出副歌 → 重复块是副歌段、块间连续行是主歌段 → 按词数权重（中文按字数一半）把歌词摊到各生产分段。
- 制作层 [server/mv-project.ts](server/mv-project.ts)：概念（整支 MV 的视觉世界/人物/影像质感）与分镜（画面/动作/摄影/关键句/衔接）两套 Chat 提示词 + 校验器；`compileMvSegmentPrompt` 把歌词逐字放进 `<d>[English] ...</d>` 块（**译文不发**，没歌词的段落明说"没有歌词"而不是留空）。
- 合成 [server/mv-assemble.ts](server/mv-assemble.ts)：ffmpeg 把每段裁回精确 `duration_seconds`（scale/pad/setsar/fps）→ concat → 铺母带音轨（`-c:a aac -ar 48000 -shortest`）。这是 mod 17 帧数契约的直接后果：多段 0.083–0.667 秒偏差累积会让母带失步。
- 服务端 [server/index.ts](server/index.ts)：`mv_segments` 加 `plan_json` / `submitted_prompt` 两列（迁移式 `ALTER TABLE`），`meta_json` 存歌词、概念、人物、前后留白、合成结果；新增 5 个接口 `POST /api/mv/jobs/:id/{lyrics,concept,assemble}` 与 `POST /api/mv/jobs/:id/segments/:segmentId/{plan,submit}`，每个都返回与 `GET /api/mv/jobs/:id` 相同的完整形态。
- 批量：15 段逐个点不现实，补了 `POST /api/mv/jobs/:id/segments/plan-all`（串行写分镜，每段以上一段的结尾为锚点）与 `POST /api/mv/jobs/:id/segments/submit-all`（批量提交；每段一次计费调用，服务端要求 `confirm: true`，页面先报段数再确认）。实测 `plan-all` 191 秒写完 13 段，S01 失败一次（`lyric_focus` 为空被判非法）——修法是 `lyric_focus` 改成可选，没有歌词的段留空、留空时回落到该段第一句歌词，并同步提示词模板。修完重试 S01 成功，15 段全部有分镜。
- 前端 [src/components/MvView.tsx](src/components/MvView.tsx)：左栏任务列表与新建表单（音频上传 + 歌词粘贴/导入 + 画幅 + 前奏留白 + 人物原型），右栏依次是 MV 概念、歌曲结构、分段卡片（分镜/歌词/片段音频/成片视频/重生成）、成片区。提交后按 3 秒轮询直到这一段跑完；歌词编辑器有未保存标记，轮询不会覆盖正在编辑的内容。
- 真实歌《Unexpected Love》（219.053s / AAC 48kHz 立体声 / 7,053,630 字节）跑通全链路：219 秒生产时间轴 → 15 段（9×15s + 6×14s），尾差 0.053s 舍弃；歌词 74 行、主语种 latin，识别出 1 个重复块（8 行 × 4 次）→ 7 个段落（Verse 1 / Chorus A / Verse 2 / Chorus A (2) / Verse 3 / Chorus A (3) / Chorus A (4)）；每段拿到自己的歌词与母带切片。
- Chat 产出的概念与分镜**贴着歌词走**，没有编剧情：概念给的是"当代沿海小镇的同一条岸线，晨光暖金到午夜银蓝"、两人外观、35mm 影像质感，并注明"副歌四次重复，服装与地点不换套"；S06（副歌）分镜的关键句取 "Comin' into view"，动作写的是"她不请自来地进入视线"。
- 付费验证：只提交了 **1 段**（S06）的真实视频生成（generation 885，AutoDL `minimax_h3_zm_nono` 绑定），参考音频是 S06 在母带里的切片（`/media/mv/1/segments/S06.wav`），提示词里 8 句歌词逐字在 `<d>` 块内。其余 14 段留给用户在页面上批量触发。
- 真实产出核对：S06 的真实片段是 15.0833s / 48fps / 1344×768（比请求多 0.0833s，正是 mod 17 帧数契约说的那 2 帧）；用 `assembleMvVideo` 把它与真实母带拼过一遍，输出恰好 15.000s / 360 帧 @24fps、母带音轨 14.997s，裁剪与铺轨都成立。
- 浏览器验收（Playwright，1440×900）：15 张分段卡片全部渲染，S06 标「已生成」并带分镜与视频，母带播放器读到 219.053s、片段读到 15.0833s，0 console 错误，主区横向溢出 0。截图 `output/mv-workspace.png`、`output/mv-segment-s06.png`。
- 测试：`tests/mv-lyrics.test.ts` 14 项、`tests/mv-project.test.ts` 6 项、`tests/mv-assemble.integration.test.ts` 2 项（真实 ffmpeg：裁到精确秒长、归一分辨率、母带音轨在位、总时长 43s 误差 <0.6s）全通过，三份都已加进 `npm test` 列表。`npx tsc -b`（前端 + 服务端）0 错误。
- 文档：[docs/mv.md](docs/mv.md) 新增，docs/api.md 补 5 个接口与 `POST /api/mv/jobs` 的新字段，docs/architecture.md 补"MV 制作层"一节（两级段落的区分、歌词逐字进 `<d>`、参考音频必须是切片、拼接前必须裁）。
- 已知边界（写进 docs/mv.md）：一次只能手动提交一段（没有"全部生成"）；段落识别靠歌词重复、不认 LRC 时间轴；成片段间硬切无转场；人物一致性目前靠提示词描述维持，填了人物原型时才送参考图。

## 2026-10-28：GoAnyAI 本地参考视频改用七牛临时托管

- `server/goanyai-qiniu.ts` 使用七牛桶的 S3 端点上传 `grokmaker-temp/<UUID>.mp4|mov`，通过原生 Kodo API 设置 `deleteAfterDays=1`，签发 86400 秒的 GET URL；无需自定义下载域名。配置仅在服务端 `.env`，示例不含凭据。
- `server/index.ts` 将本地参考视频交给七牛；持久化 `qiniu:` 对象标识，沿用提交失败、上游成功/失败后的删除钩子。旧任务的 SFTP 文件仍使用原清理方法。过期设置失败会删除刚上传的对象并阻止提交。签名链接 24 小时失效；七牛按天执行对象删除，非精确第 24 小时。
- 实测 `ecgoing`：上传 2,305,622 字节 MP4，签名 URL GET 200，下载 SHA-256 与本地原文件一致，`X-Amz-Expires=86400`；Kodo stat 200 且记录 `expiration`；主动删除后同一 URL GET 404。测试临时对象已删除，本地原视频保留。
- 验证：新增 `tests/goanyai-qiniu.test.ts` 覆盖生命周期、24 小时签名、过期设置失败清理、删除目录约束、缺少凭据；与 adapter/视频校验共 63 项通过。服务端 TypeScript 无错误，运行中的 watch 后端 `/api/health` 正常。未额外提交付费 GoAnyAI 生视频任务。

## 2026-10-27：换描述再跑一张场景模型图（真实 /model 路由，1 张）

- 目的：证跨描述版式一致性，顺带第一次用真实上游打 `POST /api/scene-profiles/:id/model`（此前只有 mock 上游的集成测试）。
- 做法：服务端 3010 + `generations.db` 副本，真 provider 20；描述换成完全不同的场地（山腰缆车站：两个站台不同层、之字形钢梯、缆车停在轨道端头、侧向推拉铁门、倾斜碎石坡）。1 次请求，跑完删副本。
- 结果（`output/scene-model-real-run2.png`，3840×2560，提示词 `output/scene-model-real-run2-prompt.txt` 485 字符，无参考图，`scene_attach_ok=1` 已回填）：
  - **五区版式跨描述复现**：位置与占比与第一次一致（左上 3/4 全景约占一半、右上顶视、左下主立面、中下两个局部剖面、右下可动件表），机位 A1–A4 + 视线箭头 + 1 m 比例框 + 指北针 + 18.0×12.0 m 总尺寸齐备，立面有 3.8/3.5 m 层高、6.5/4.2/5.3 m 开口，1.7 m 人形比例尺在位。
  - 模型态成立（灰白 + 三处淡色），描述里的之字钢梯/缆车/推拉门/碎石坡都画出来了。
  - **两处稳定缺陷**：①可动件表表头变成「编号 材质 材质 尺寸 行程」，`材质` 重复、编号列被换成图标；②第 8 行塞了一根「固定」立柱凑满 8 行。
  - **画幅不按请求**：请求 4K/16:9，落盘 3840×2560（3:2），因为 `/model` 路由不传 `size`（引擎 `size` 为空），画幅随上游默认。像素量算 4K 级。
- 结论写进 `docs/production-sheets.md` 第 4 节新增小节与第 7 节口径。要修的三处都在提示词与请求参数层：表头写死五列、明令"固定件不入表"、请求带上确切 size。

## 2026-10-27：真跑一次 S1 分镜整板（1 张，6 分/张）

- 目的：补掉唯一只有接线证据的环节——S1 进索引板后，模型会不会把五区模型图当成品画面贴进画格。
- 做法：真 provider 20「gpt-image-2【6分/张】」→ `gpt-image-2.5-flare`；为了不污染用户库，服务端跑在 3009、`DB_PATH`/`MEDIA_DIR` 指向 `generations.db` 的副本，跑完整份副本删掉。S1 用的是第 4 节那张实测过的五区模型图（`output/production-sheets-v2.png`，走 PATCH `modelImageUrl` 挂到场景上，没有为它再花一次生图），`Reference 1` 用一张真实人物三视图。分析步骤用固定计划顶替（与本次核对无关），出图走真链路。
- 结果（`output/storyboard-s1-real-board.png`，请求正文 `output/storyboard-s1-real-prompt.txt`，请求 1644 字符、`reference_count: 2`、`shot_count: 5`）：
  - **S1 成立**：5 格全是带打光的成品画面，没有一格复刻灰白模型态、也没有把模型图整体贴进来；两层结构、中央升降井、远端横向闸门、顶缝光打在料堆上，与 S1 的等距全景一致且跨格一致。
  - 机位号与计划完全对上：格内 `A1/A2/A3/A3/A2`，格外 `01–05`；`A2` 两格都是俯拍、`A3` 两格都是平视，没有偷偷挪机位。
  - 漏一处内容：计划里格4「工人停在闸门 M2 前」，出图只有门洞没有人。单次抽样的漏项，与 S1 接线无关。
  - **4K 这一次真成立**：请求 3840×2160，落盘 3840×2160。此前经 harness 端点四次只拿到 2730×1536 一档，所以要把文档里"4K 未证明"改口径：这条链路能出 4K，但样本只有 1，稳定性未证。
- 结论写进 `docs/production-sheets.md` 第 5 节与第 7 节成本表；仍未验证的只剩跨描述版式一致性、4K 稳定性、标注字高余量。

## 2026-10-27：场景模型图接点落地（制作图版引申一，已实现）

- 类型与提示词：`SceneProfile` 加可选 `modelImageUrl`（存 `payload_json`，无 SQL 迁移），`SceneSnapshot` 刻意不含它——视频首帧只用氛围图 `imageUrl`，多视图图版进首帧会污染画面。提示词在 [shared/scene-model.ts](shared/scene-model.ts)，模型态那句钉在第一行并声明「高于后面所有描述」（v1 实测写在第八行时被「暗绿色调」压成成品配色）。
- 服务端：[server/scene-profiles.ts](server/scene-profiles.ts) 读写 `modelImageUrl`（`""` 清除），在飞时删场景返回 409 `SCENE_MODEL_IN_FLIGHT`。`server/index.ts` 新增 `attachImageToSceneProfile`，在完成钩子里与人物三视图并列回填，meta 写 `scene_attach_ok` / `scene_attach_message`；`scene_profile_id` 同时进画廊过滤，模型图不出现在主页。
- **出图不给参考图**：`createImageGeneration` 的引擎分支原来对「没有 image_url」一律报 `TURNAROUND_ENGINE_REFERENCE_REQUIRED`。场景模型图走文生图，所以加了一条放行：仅 GPT 引擎（`openai-image`）能无参考图打 `generations` 端点，Seedream / Gemini 仍照旧拒绝。`requestTurnaroundEngineImage` 的 `imageUrl` 变成可选，没有时请求体不带 `image` 字段。
- 引擎：新增 `requireSceneModelEngine`，默认 `gpt-image-2.5-flare`（「6分/张」），视频引擎 400 `SCENE_MODEL_VIDEO_ENGINE`、未知 400 `SCENE_MODEL_ENGINE_UNKNOWN`、不可用 400 `SCENE_MODEL_ENGINE_UNAVAILABLE`。
- 路由：`POST /api/scene-profiles/:id/model` → 202 `{generationId,sceneId,name,reused}`（同场景在飞时复用，不再花钱），`GET /api/scene-profiles/:id/model` 取最近一条任务。前端 `src/api.ts` + `SceneLibrary.tsx` 加「生成模型图 / 重做模型图」，生成中按钮变「正在生成模型图…」，完成后列表多一张按比例整图显示（`object-fit: contain`，裁切会切掉机位点与剖面）的缩略图。
- 验证：`npx tsc -b` 与 `npx tsc --noEmit -p tsconfig.server.json` 均 0 错误。[tests/scene-model.test.ts](tests/scene-model.test.ts) 4 项、[tests/scene-model.integration.test.ts](tests/scene-model.integration.test.ts) 1 项端到端（零付费 mock 上游）全通过，断言了五区提示词真的出站、请求体里没有 `image`、`modelImageUrl` 回填、`scene_attach_ok=1`、在飞复用与 409、完成可删、不进画廊。
- 真实浏览器（`output/scene-model-acceptance.png`，mock 上游返回 1×1 PNG）：场景库弹窗建场景 → 点「生成模型图」→ 按钮进「正在生成模型图…」→ 约 1 秒后提示「模型图已生成，可以量尺寸、读机位点了」→ 出现 `img.sl-model` 缩略图（`object-fit: contain`）→ 按钮变「重做模型图」，0 console 错误。**这次验收证明的是接点与状态流，不是画面质量**；五区版式的真实出图证据仍是 `output/production-sheets-v2.png`。
- **S1 进分镜索引板（同日补完）**：[shared/storyboard-board.ts](shared/storyboard-board.ts) 的 `storyboardBoardPrompt` 加第三个参数 `{hasSceneSheet}`，`STORYBOARD_SCENE_SHEET_LABEL = 'S1'`。有场景图时索引板第一格画模型图并标 `Reference S1`、外观图从 `Reference 1` 起，提示词同步写「标 Reference S1 的一格是场景模型图，其余 N 格标 Reference 1 到 Reference N」并加一句「只借空间构造、尺度与机位点，不借灰模画风、不把整张模型图当画面」；编号不写成连续的 1..N（否则模型会把 S1 当第 1 张外观图）。`src/storyboard-image.ts` 的 `storyboardImageReference(urls, sceneSheetUrl?)` 负责把 S1 画在第一格；Composer 的「分镜图」页新增「场景模型图」下拉，只列 `modelImageUrl` 非空的场景，`reference_count = 外观图数 + 1`，超过 12 时前端拦下（索引板就是一张图，格数是真约束）。
- 验证（S1）：`tests/storyboard-board.test.ts` 从 8 项增到 11 项（S1 + 外观图、完全没有 S1、只有 S1 一张）。浏览器验收 `output/storyboard-s1-acceptance.png`（隔离上游 + 拦下出图请求，零付费）：选中有模型图的「废土维修站」→ 提示「共 2 张源图进索引板」→ 请求 `reference_count: 2`、`shot_count: 5`，`prompt` 三句 S1 文案齐备，`image_url` 是真实合成的 1024×552 PNG（2 格 × 512 + 40 标签行），0 console 错误。
- 未做：S1 进索引板后的**真实出图**核对（当前只证明请求与索引板正确，没证明画面里 S1 被当作空间参考而不是画成灰模缩略图）；4K 分辨率仍未证明。

## 2026-10-27 事故：server/index.ts 被 PowerShell 写坏，靠反解 + 推断重建

- 起因：给 `CHARACTER_LIBRARY_HIDDEN_SQL` 改名时用了 `Get-Content -Raw` + `Set-Content -Encoding utf8`。Windows PowerShell 5.1 按 cp936 解码 UTF-8，整份 `server/index.ts`（11347 行）变乱码并写入 BOM。仓库没有 git（`.git` 是空目录）、没有卷影副本、`dist/` 无服务端产物，没有可回滚的原始文件。
- 反解：乱码按 cp936→gb18030 反向还原成字节，再按 UTF-8 解码；PowerShell 把孤立 `0x80` 写成 `€` 的特例单独处理。仍有 1053 个字符（每个非 ASCII 片段末字节落在 0x80–0xBF）无法反解。
- 补齐：先按代码上下文手工修，再用仓库语料 n-gram 补齐剩余 441 个（73 个在字符串/提示词里，368 个在注释里）。**其中约 440 个字符是推断出来的，可能与原句用词不同。**
- 现状：`npx tsc --noEmit -p tsconfig.server.json` 0 错误；文件内 0 个 U+FFFD；`npm test` 从 15 条失败收敛到 3 条。
- 3 条里有 2 条与本文件无关，且 `progress.md` 早有记录：`local-qwen-image` 的 `0.05`/`0.1` 断言、`directing-method` 的 `kenji_tanigaki` directive 6018 字符超 6000。这两个测试只 import `server/local-qwen-image.ts` 与 `shared/`，不经过 `server/index.ts`。
- 剩下 1 条是本文件造成的：`tests/autodl.integration.test.ts` 的 #427 动作过载用例，首稿没再触发 `collectH3ActionTimelineWarnings`，`optimize_warning` 落成「人体仿生动作未消歧」而不是「动作预算超限」。无原始文件就无法证明差异落在哪句话上。
- 规矩：本仓库任何含中文的源文件不得用 `Get-Content`/`Set-Content` 往返；只用 `read`/`edit`/`write` 工具或 Python 显式 `encoding='utf-8'`。

## 2026-10-27：分镜整板机位号（制作图版引申二）

- 新增 [shared/storyboard-board.ts](shared/storyboard-board.ts)：分镜整板提示词从 `src/storyboard-image.ts` 搬到共享层，`.tsx` 侧只留取类（canvas 合成参考索引板）。`src/storyboard-image.ts` 的 `storyboardImagePrompt` 变成一行委托，调用方不变。
- 机位号只由镜头计划里已有的「角度 + 运镜」去重：同一组角度与运镜 = 同一机位，按首次出现编 `A1、A2…`，重切、换景别不换号；没有角度也没有运镜的镜头标 `—`，不占号。**不补眼高、朝向、焦段**——计划里没有这三项，补了就是编造拍摄决定。每格行首变成 `格1（机位A1，编号01，00:00.0，2.5秒）：…`，整板多一段 `A1 = 平视，固定（格1、格5）` 机位表，并要求同一机位号的格共用同一条视线。
- 机位号写在格内左上角并留边距：第一版真实出图里 `A1` 顶到画格上边缘被裁掉一截，加「距格内边缘留出边距、不压画面主体」后第二版修好。
- 验证：[tests/storyboard-board.test.ts](tests/storyboard-board.test.ts) 8 项通过（已加入 `npm test` 列表），`npx tsc -b` 通过。真实出图两次（6 镜测试计划，`storyboardBoardPrompt` 直接产出 1719 字符）：`output/board-camera-check.png` 与 `output/board-camera-check-v2.png`，6 格 3×2、机位号 `A1/A2/A3/A4/A1/A5` 全在格内、编号在格外、`A1` 在格1 与格5 复用一致、`A2` 俯拍 / `A3` 低机位仰拍 / `A4` 横移 / `A5` 特写差异可见。分辨率请求 3840×2160 实得 2730×1536，4K 未证明。
- 未做：场景模型图作 `Reference S1` 进索引板，需要先在界面上能选场景库条目（`SceneProfile.modelImageUrl` 与两条 `/api/scene-profiles/:id/model` 已在同日落地，见上条）。

## 2026-10-27：制作图版（场景模型图 + 分镜机位号）

- 新增 [docs/production-sheets.md](docs/production-sheets.md)：从《废头》公众号文章抽出「用图片说明制作流程」的图版方法，引申四样。两条主张落成可执行契约：场景库的图要是**五区模型图**（等距全景 / 顶视平面带机位点 / 主立面 / 两个剖面 / 可动件表），分镜整板每格要带**机位号**并能回指同一张平面图。
- 场景模型图提示词跑了两轮真实出图（`output/production-sheets.png`、`output/production-sheets-v2.png`，gpt-image-2.5-sunburst）。结论写进文档：五区版式、机位点、1 米网格、比例尺都稳；**模型态那句必须置顶**（写在第八行时被「暗绿色调」压成成品配色）；表头字段决定模型填什么（写「材质/尺寸」就只给材质尺寸）；「两层」会被画成三层。
- 未改代码：`SceneProfile` 加 `modelImageUrl`、`POST /api/scene-profiles/:id/model`、`storyboardImagePrompt` 的机位号补丁都只在文档里写明接点与工期，没有落地实现。
- 未验证：两次请求 3840×2160 实得 2508×1672 与 1672×941，4K 标注可读性未成立；分镜机位号字高未测。

## 2026-10-28：人物原型顶部入口 + 讲古漫剧镜头可用原型

- 顶部工具栏「讲古漫剧」右边新增「人物原型」，路由 `#/characters`（`src/components/CharactersView.tsx` + `.css`）。它不是新写的一套库：`CharacterPicker` 增加 `variant="page"`（默认仍是 `dialog`），弹窗与页面共用同一份 `dialogBody`，页面模式不 `createPortal`、不 `showModal`、不锁滚动、不渲染“本次已选”页脚与勾选框；关闭按钮改调 `onRequestClose`。生成栏那个按钮保持原样。
- 页面高度用 `grid-template-rows: auto minmax(0, 1fr)` + `height: 100dvh`。第一版写成 `min-height: 100vh`，`100%` 高度解析不出来，50 张卡片把整页撑到 7276px；现在库内部滚动（实测 `.cp-library-scroll` client 626 / total 7171）。
- 讲古漫剧每个镜头新增同样的「人物原型」入口，选中的 id 存 `NarrativeShot.characterIds`；`server/narrative-video.ts` 校验（字符串、1–64 字符、≤9 个）并去重后存回。生成镜头画面时按 id 现取描述，拼成“人物原型（按此固定外观、发型与服装，不要改动长相）”附在提示词末尾；视频绑定家族为 `autodl` 时再把参考图作为 `reference_image_urls` 发出去（`checkHealth()` 读 `bindings.video.family`）。原型在提交前被删掉会报“镜头里的人物原型已被删除，请重新选择”。
- 验证：`npx tsc -b` 通过；`tests/narrative-video.test.ts` 增加 `characterIds` 往返、去重与 >9 个报 400 的断言，1 pass。真实浏览器：`#/characters` 无 `<dialog>`、50 张卡片、页脚与勾选框不渲染、`.cp-shell` 在 1600×1100 下 1536×959.5、1280×800 下 1216×659.5；生成栏「多图音频」里打开弹窗仍是 1120×800、页脚可见、取消能关（弹窗未回归）。讲古漫剧里选「澜 2」后拦截 `POST /api/generate/image` 拿到 `prompt` 含人物原型段与名字，拦截 `POST /api/generate/video` 拿到 `reference_image_urls: ["/media/characters/4285…png"]`；两次都 abort，未产生费用。截图 `output/playwright/characters-page.png`、`output/playwright/narrative-shot-characters.png`。

## 2026-10-28：生成栏「输出规格」可选 AutoDL 工作流 / 803 高速高质

- 新增 `GET /api/autodl/video-workflows`：返回当前视频绑定（`bound`）和可供覆盖的工作流目录（`items`）。目录常量在 `shared/autodl-workflows.ts` 的 `AUTODL_VIDEO_WORKFLOW_CHOICES`，每条带 `supportsSeed` / `supportsSpeedMode` / `supportsSquare` / `resolutionTiers`，前端据此渲染，不硬编码模型 id。
- 生成栏「输出规格」头部下方新增一行「模型」下拉（详情页与首页常驻生成栏都生效）：默认「跟随绑定 · <当前工作流>」；选中别的工作流时请求带 `model`，与绑定时不发。选中 803 时右侧出现「高质 / 高速」分段控件，请求带 `speed_mode: quality | fast`（服务端翻成上游 `mode: 高质模式 | 高速模式`）；其它工作流不发该字段。
- 输出规格整块改成固定行落位（头 / 模型 / 分辨率·时长·比例 / 后处理）。原来比例按钮带显式 `grid-column: 3`，插入整行元素后会被自动放置抢到模型行右边，所以钉死 `grid-row`。速度分组要显式 `width: auto`，否则通用 `.tool-group` 的 `width: 100%` 会撑满整行盖住选择器。
- 回放：`VideoReplayInput` 增加 `model` 与 `speed_mode`，详情页从该版本的 `input_json` 读出，避免「重新生成」把 u30/nono 的版本悄悄按当前绑定重跑。
- 验证：`npx tsc -b` 通过；真实浏览器（Playwright + 本机 Chromium）在 #802 详情页确认下拉 6 个选项、跟随绑定显示 `影视 nono`、切 803 后出现高质/高速且默认高质、选 nono 后分段控件消失；拦截 `POST /api/generate/video` 实测请求体：选 803 + 高速 → `model: "minimax_h3_803", speed_mode: "fast"`，跟随绑定 → 两个字段都不发。截图见 `output/playwright/output-model-*.png`。未真实提交上游（拦截后 abort，不产生费用）。

## 2026-10-27：#802 追加 v8（u30）与 v9（nono）

- AutoDL 新增两条多图多音频工作流，先读真实 `input_rules` 再接入：`minimax_h3_zm_u30`（H3多图多音频生视频(超清画质)，resolution 枚举 480p/768p/960p 横竖，有 `seed`，音频收 mp3/wav/flac）、`minimax_h3_zm_nono`（H3多图多音频生视频(影视画质)，同枚举，**没有 `seed` 入参**，音频只收 mp3/wav）。两条都在 `shared/autodl-workflows.ts` 记为无 1:1。
- 代码：`server/adapters.ts` 新增两个工作流常量并纳入 `AUTODL_H3_MULTI_IMAGE_WORKFLOWS` 与内置目录；新增 `AUTODL_WORKFLOWS_WITHOUT_SEED`，nono 不发送 `seed`（参数表外字段不往上游塞）。文档更新在 `docs/api.md` 工作流表。
- 出片：都以 #802 v4 为基准（16:9 / 768p / 15 秒 / 同一张 `ref_image_0..1` 与 `ref_audio_0` / 48fps 后处理 / `optimize_prompt=false` 直接提交原稿）。v8 = 素材 5836（u30，seed 254700059984228，request `8f9c6b14…`，文件 `video-802-7-1793038673488.mp4`）；v9 = 素材 5837（nono，同 prompt、同参考素材，request `c30c35fd…`，文件 `video-802-8-1793038792096.mp4`）。
- 两版实际提交的提示词是 4148 字符，比 v4 的 3240 多出 908 字符「人物原型与本次素材对应关系」附录：`regenerate_from_asset_id` 会把源素材的 `character_profiles` 重新编译进正文末尾。v8/v9 逐字相同，差别只在工作流。
- 实测（ffprobe）：两版都是 1344×768 / 48fps / 724 帧 / 15.083 秒 / AAC 32kHz 立体声；v4 基线是 803 的 1376×768。`cropdetect` 显示 u30 输出自带上下黑边（有效画面 1344×644），nono 与 803 是满幅。
- 未锁种子：nono 的 `input_rules` 没有 `seed`，请求体不发送；库里 5837 的 `seed` 只是提交意图，不代表上游用了这个值。
- 验证：`npx tsx --test tests/adapters.test.ts` 51 项通过；`npx tsc -b` 通过；提交前用 1:1 请求零成本确认后端已加载新工作流（返回 `AUTODL_RATIO_UNSUPPORTED` 且报出 `minimax_h3_zm_u30`）。对比帧见 `output/802-v8-v9/`。

## 2026-10-26：重设计历史工具栏

- 将历史筛选与工作区入口分组，补充标题和字段标签；宽度不足时整项换行，按钮文字保持单行。
- 统一工具栏按钮和筛选控件的 40px 最小高度，补充键盘焦点环、媒体类型选中状态与分组语义。
- 验证：1700px、1280px 桌面视口下读取真实页面，分组及控件标签正常；`npm run build` 通过。未通过截图测量最终像素布局。

## 2026-10-26：新增讲古漫剧独立制作分页

- 新增 `#/narrative-video`：旁白按空行拆镜头，逐镜导入配音并用 ffprobe 实测时长，支持上传或生成图片、视频，保存项目并按配音时长合成 MP4 与 SRT。
- 新增 `narrative_projects` SQLite 表及上传、保存、合成 API；页面显示缺配音、缺画面状态，短视频循环，长视频裁切。
- 验证：真实浏览器已按两段旁白创建出 2 个镜头；`npm run build` 通过；`node --import tsx --test tests/narrative-video.test.ts` 通过，覆盖实际音频时长、保存重载及图片和视频混合合成。

## 2026-10-26：成片后处理不再被 Windows 文件锁废掉

- 现象：#784 第 19 段报 `EPERM: operation not permitted, rename 'E:\grokmaker\media\video-784-19-….mp4.post.mp4' -> '….mp4'`，页面提示「成片后处理未生效，这条视频仍是可用的未处理版本」；`media/` 下另外躺着 6 个同类失败留下的 `.post.mp4`（合计 44.6 MB）。
- 原因：合并好的成片是几分钟 ffmpeg 换来的，覆盖原文件走 `fs.rename`→`MoveFileEx(REPLACE_EXISTING)`，只要目标或源还被别的进程打开着（杀毒刚写完的文件要扫、索引器做全文索引、别的进程还开着这条视频），Windows 就返回 `ERROR_ACCESS_DENIED`，Node 抛 `EPERM`。这类锁通常几百毫秒就消失，原来的代码失败一次就放弃。
- 修法：新增 `server/file-replace.ts` 的 `replaceFileWithRetry`（只对 `EPERM`/`EBUSY`/`EACCES`/`ENOTEMPTY` 重试，6 次、60ms 起指数退避）；仍被占住时把处理好的文件按新名字发布（`<原名>.pp-<时间戳>.mp4`），`local_path`/`result_url` 指向新文件，并删掉不再被引用的原片——用户拿到的仍是处理后的成片。`applyVideoPostProcess` 因此返回实际路径，下载落盘逻辑一律以它为准（封面也从这个路径抽）。
- 验证：`tests/file-replace.test.ts` 5 项通过（第 4 次成功、用尽后抛错、非占用错误不重试、错误码判定、换名形状）；真机复现用独占句柄锁 700ms → 第 4 次（约 720ms）覆盖成功、内容是处理后字节、无残留；锁 5s → 重试以 `EPERM` 结束，换名发布 `…pp-1792964999000.mp4` 成功。`tsc -b` 通过。清掉 6 个历史遗留临时文件，事先确认没有任何 `local_path` 指向它们。
- 遗留：#784 第 19 段（asset 5690）仍是未处理版本，需要单独触发重跑后处理；本轮没有真实重跑（插帧要数分钟 CPU，不产生上游费用）。

### 补：这一条已经补跑，旧提示也清掉了

- 用户反馈错误横幅仍在详情页：`post_process_error` 是**记录级**的 meta 键，一次失败就会一直挂在记录上，后面的成片处理好了也不摘。补了两件事：`fulfillAssetFromRemote` 在后处理真正成功时把该键清成 `null`；对 #784 用生产同一条链路（`postProcessVideo` + `replaceFileWithRetry`）补跑了一次，实测 48fps / 486 帧 / 10.125s（原来 24fps / 243 帧），第一次覆盖即成功、文件名不变、原片先备份到 TEMP 备份后删除，随后删掉该素材的封面缓存并 `json_remove` 掉 `meta.post_process_error`。
- 页面复核：详情页（#784 / 版本 25）不再出现「成片后处理未生效」，`插帧到 48fps` 仍是勾选状态，接口返回的 `meta_json` 里已无该键。

## 2026-10-25：普通视频任务按版本原地重试

- 视频任务详情展示全部版本；每个失败版本单独显示「重试这个版本」。重试在**该版本上原地重跑**：复位成排队、清掉上次的失败原因/任务号/产物路径与封面缓存，版本号不变，不新增版本条目。
- 请求携带选中版本的 `assetId`，服务端重放该版本保存的提示词、参考素材、模型和生成参数。每个版本分别判断上游任务号与提交状态，任务仍在本机处理时阻止重复提交。`media_assets.error_code` 已纳入迁移与读取。
- 验证：版本列表与参数还原单测 20 项、服务端集成测试 37 项全部通过，`tsc -b --pretty false` 通过；集成测试断言重试后该记录仍只有 1 个视频版本、`id` 与请求的版本相同、`error_message` 为空且 `attemptCount` 保持 1。开发页面已加载并显示每个可重试版本的按钮；未点击真实重试按钮，避免触发外部提交。

## 2026-10-23：分镜计划不再出现人物介绍

- 现象：长视频第 1 段的「H3 分镜计划」第一镜整段是人物质料（Lyra 深色长直发中分、编织皮革头带、三角胸衣…，凯拉·沃恩深棕肤色、毛皮披肩、赤足…）。原因是长视频规划器把人物外观写成 `subject_definitions：…` 塞进段脚本，分镜这一步照读原文，于是把设定当成镜头内容抄了一遍；出站稿本身没错，外观只出现在 `subject_definitions` 里，镜头正文用的都是 `<Subject N>`。
- 修法（`server/h3-shot-plan.ts`）：新增 `stripH3SubjectDefinitions`，在分镜输入里把 `subject_definitions：` 到下一个章节标题之间的内容摘掉，剧情正文逐字保留；只在这段脚本确实还有别的身份来源（参考图、人物代号或已冻结清单）时才摘，三者都没有时保留原文，否则人物会变成无名路人。分镜 system 同时禁止凭印象复述外貌、服装、肤色、发型或身材清单；没有参考图但已给人物文字设定时，改成用人物名或代号指代，不再要求在第一镜建立外观。
- 验证：`tests/h3-shot-plan.test.ts` 新增 2 项（摘段与正文保留、分镜输入无外观词、无身份来源时不摘、无参考图+人物代号时改成代号引用），20 项全绿；`tests/long-video.test.ts` 41 项、H3 分镜/契约/校验器 64 项全绿；`npx tsc -b` 通过，oxlint 0 警告。真模型复核：拿 AutoDL 任务 `cf08f0ec…` 第 1 段原脚本跑两次真实 `H3 分镜计划`（18.2s / 14.5s，只用文字模型、不提交视频），摘掉的外观词 `三角胸衣`、`编织皮革头带`、`深小麦色`、`毛皮披肩` 在计划里一个都没回来，计划只剩 `[@Lyra]` / `[@凯拉·沃恩]` 代号与动作。

## 2026-10-23：长视频全片设置可同步或直接换绑视频供应源

- 全片设置里原来只有一行只读的「视频绑定」和一个保存时才生效的同步勾选框。现在换成三选一控件：保持任务绑定、同步全局（写明全局是哪对供应源/模型）、指定供应源与模型（供应源下拉 + 模型输入，默认沿用任务原绑定）。
- `PATCH /api/long-video/jobs/:id/settings` 新增 `binding:{providerId,modelId}`：只改本任务，不写回设置页的全局绑定；供应源必须已配置，家族由地址与模型推出，非 AutoDL/MiniMax H3 返回 `LONG_VIDEO_PROVIDER_UNSUPPORTED`，账号不存在返回 `LONG_VIDEO_BINDING_UNKNOWN`，模型为空返回 `LONG_VIDEO_SETTINGS_INVALID`，MiniMax 仍需 768p。已有素材的任务换绑按原规则要求保存为新版本。
- 验证：`tests/long-video.test.ts` 新增换绑用例（显式改、拒绝未知账号与空模型、MiniMax 分辨率门槛、同步全局取当时的全局绑定），长视频相关 61 项测试通过；`npx tsc -b` 通过；4 个改动文件 oxlint 0 警告。真实页面（`#/long-video/e637933c…` → 全片设置）脚本验收 14 项通过，截图见 [绑定控件](output/playwright/long-video-binding.png)，全程未保存、未提交视频。

## 2026-10-22：三视图默认引擎改为视频生成素材

- 三视图目录、前端选择器和省略 `engine` 的接口请求默认使用 `h3-video-turnaround`；四个图片引擎继续保留，调用图片引擎时必须显式选择。
- 图片与视频建档的自动三视图沿用当前选择；接口文档、架构说明和浏览器验收脚本同步更新。
- 验证：定向测试 `tests/turnaround-engines.test.ts`、`tests/openai-image.integration.test.ts`、`tests/character-video.integration.test.ts` 共 28 项，图片建档回归用例改为显式 GPT 后全部通过；`npx tsc -b` 通过；运行中的 `GET /api/character-profiles/turnaround-engines` 返回 `default: h3-video-turnaround`。真实界面默认值与切换未再单独截图（此前 Playwright 脚本已同步断言默认项）。

## 2026-10-22：#774 V7 按通用动作量规则出片并复核

- 按用户“改好 v7 走起”只提交一次，追加素材 5256、sort_order=6，request_id 为 7dc90e3e-96c3-48b8-af0a-445e48677668，状态 ready。仅用原始日文脚本（566 字符），不带 V6 专用导演段落或人工固定拳数，走通用素材清单、分镜与 H3 编译链路；沿用两张参考图、seed 48132351595006、minimax_h3_803、480p、fast、10 秒、16:9、48fps 后处理。
- 实际分镜为 0/2.5/5/7/8.3 秒五镜：前三镜约 8 拳、约 6 肘、约 6 拳，随后最终右钩，提示词约 21 次攻击；保存的最终 H3 镜头正文保留数量，第五镜明确写倒地全身。通用规则已影响本次规划并传递到提交稿。
- [V7 视频](media/video-774-6-1792683051931.mp4)经 ffprobe 确认 864×480、48fps、486 帧、10.125 秒、含双声道 AAC。每 0.2 秒抽帧分三组读取，前中段可见多次连续攻击和受力变化，约 7–8 秒击倒；按声音听辨，成片实际只有 13 次攻击，较提示词少约 8 次。仍有回收、站直再出击和约 2–3 秒切镜前后的等待。
- 片尾实际为倒地者头部与上身近景，未保留腿脚，最终提示词要求的全身构图没有实现；结果停留本身符合原文。复核见 [V7 报告](output/combat-rhythm-review-full-0p2/774-v7-review/review.md)。本次生成与落盘完成，动作和结尾构图仍有缺陷；未追加其他版本。

## 2026-10-22：持续打斗以夸张动作量填满时段，作为通用提示词规则

- 新增共享 `COMBAT_ACTION_DENSITY_POLICY`：持续打斗先按实际动作时段编排高密度的新动作总量，再确定切点；原文未给次数时，也必须把较大的具体动作次数或“组内动作×连续循环轮数”写入镜头正文，不能仅写“快速”“连打”或几个代表动作。运镜、快切、音效和受力描写不能代替或重复计为新动作。
- 分镜规划在导演和模板样本门控之外接收该规则；H3 写手、官方 Context-IR 包装与长视频导演同步传递动作量要求。写手编译已有分镜时保留次数、循环轮数与衔接，不自行增次或重新排镜。短镜的一动作限制明确只用于非打斗，持续打斗按可重叠衔接的连续动作组估时。
- 规则适用于徒手、兵器和能力交锋，不绑定某一视频、人物、招式或固定最低拳数；明确次数、单次动作、慢打、停顿、准备与结果镜头优先，不把安静场景变成打斗，也不增加原文未授权的角色、武器、能力、结果或对等反击。
- 验证：动作工艺、模板、分镜、写手、时间线和导演方法共 104 项测试通过；`npx tsc -b` 通过。本轮未提交视频生成；测试证明规则注入与编译约束，尚未验证新成片的动作执行效果。

## 2026-10-22：#774 V6 放开拳法与拳数后出片并复核

- 按用户授权只提交一次 #774 V6，追加素材 5250，沿用两张参考图、seed 48132351595006、10 秒、16:9、`minimax_h3_803`、480p、高速和 48fps 后处理；没有设置固定拳数，明确允许短钩、上勾、平钩、直拳、摆拳和肘击自由衔接。
- 实际分镜为 0/2.8/5.5/7.1 秒四镜：前两镜安排多种连续拳肘，第三镜接最终右钩，第四镜保留倒地全身和荒い呼吸。生成 request_id 为 81fb31a0-0ffa-491d-983c-048e3ffac2e9，素材已 ready。
- [V6 视频](media/video-774-5-1792679568311.mp4)经 ffprobe 确认 864×480、48fps、486 帧、10.125 秒、含双声道 AAC。0.1 秒抽帧确认画面完成了多种拳法、单方面攻击、最后右钩击倒和倒地全身构图；仍有约 2.0–2.7 秒、4.0–6.3 秒的接触后持拳/停留，急节奏有所改善但拖沓未完全消除。
- 未再提交下一版；V6 为本轮授权的唯一新付费生成。

## 2026-10-22：打斗分镜默认急节奏，移除徐浩峰导演方法

- 纠正 #774 V5 的归因：主要问题是动作段拖沓，连击之间出现等待和单次动作占段，不只是提示词里漏了拳数。打斗分镜现在默认采用秦鹏飞式急节奏：持续打斗在没有明确慢打、停顿、单次重击或仪式性准备时，安排多个短促可辨接触，回收立即接下一击，镜头跟随动作或在动作交接处快切。
- 明确慢打、停顿、单次重击、仪式性准备和故事要求的结果停留继续优先；原文写明的次数、顺序、角色分工和结局继续保留，不把默认急节奏套到安静段或结果镜头。
- “徐浩峰”已从共享导演目录、动作动态规则和方法 IR 移除；`xu_haofeng` 现在被导演方法校验拒绝，前端目录也不再显示。
- 验证：导演方法、分镜模板、动作工艺、H3 分镜与写手回归共 80 项通过；`npx tsc -b` 通过。未提交新视频。

## 2026-10-22：选了「英文」却出中文 H3 稿——语言守卫与素材清单的语言缺口

- 现象（#764，`meta.prompt_language="en"`）：写手交出英文稿，随后 `H3 语言修复` 又把整篇译回中文，最终 `detailed_description` 513 个中文字符、`subject_definitions` 全中文。
- 根因：`optimizePromptForMedia` 的 `h3_style` 主链（以及官方 `h3_context_ir` 主链）调用 `validateH3PromptWithLanguageGuard` 时漏传 `promptLanguage`，守卫退回 `detectH3ProseLanguage(源剧本)` = 中文，于是把英文稿判成漂移并“修复”成中文；文档里“三处共用同一个值”其实只有两处。
- 第二个缺口：`subject_definitions` / `retention_analysis` 由清单确定性渲染，但 `applyH3SubjectManifest` 只按源剧本语言渲染（三处调用都没传选择），写手看到的清单视图、素材归类第 9 条同理；人物原型的 `identity` 直接抄中文档案，选英文时也没有翻译，所以正文英文、定义中文。
- 修法：两处守卫调用透传 `promptLanguage`；`h3ManifestLanguage` / `applyH3SubjectManifest` / 写手清单视图 / 素材归类规则接受显式语言；清单文案与目标语言冲突时补一次纯翻译 `H3 素材翻译`（只译 identity / costume / 锚点说明，编号与标签不动），失败只告警、保留原文。
- 验证：`tests/h3-prompt-language.test.ts`（新增守卫调用点必须透传的选择、英文稿在 `en` 下不再被判漂移）、`tests/h3-subject-manifest.test.ts`（新增显式英文渲染与清单翻译）共 146 项 H3 单测通过，`tsc --noEmit` 干净。未跑付费生成。

## 2026-10-22：#774 V5 按通用分镜规则出片并复核

- 按用户“再来 V5”只提交一次，追加为 #774 第五版、素材 5248、sort_order=4。沿用两张参考图、seed 48132351595006、10 秒、16:9、`minimax_h3_803`、480p、高速和 48fps 后处理；走当前“素材清单 → 分镜 → H3 编译”链路，`optimize_prompt=true`、`optimize_mode=h3_style`。
- 首次服务端轮询停在生成进度 5%，没有报错。用已有 `/api/generations/774/refresh` 对同一 request_id 继续回源，没有创建第二条任务；随后进入 96% 下载并 ready。request_id 为 95125bb1-99b6-4e15-90d9-d8d283f47de1。
- 自动分镜实际为 0/3.0/5.8/7.2 秒四镜：前两镜各写三次接触（拳、拳、肘），第三镜为最终右钩，第四镜保留倒地全身。计划已经逐镜写出主体、动作侧、目标、反应和镜尾衔接，但把原文连续殴打压缩为 6 次前置接触加 1 次终结拳，少于 V4 人工稿的 13 拳＋2 肘。
- [V5 视频](media/video-774-4-1792676998692.mp4)经 ffprobe 确认 864×480、48fps、486 帧、10.125 秒。0.2 秒抽帧可见女方持续主动、男方受击后退/弯腰/倒飞，未见明确男方反击；约 6.4–7.2 秒完成击飞落地，7.2 秒后维持倒地全身构图到片尾。前段仍有回收、持势或接触不清的区段，不能确认计划中每次独立接触都完整实现。复核报告见 [V5报告](output/combat-rhythm-review-full-0p2/review-774-v5.md)。
- 验证：通用分镜相关 4 个测试文件共 48 项通过；生成与落盘完成。V5 改善了角色方向和结尾构图，但不能宣称高频连击已完全解决；未追加第六版。

## 2026-10-22：通用分镜描述细化，写手保留可见过程

- 分镜师新增通用粒度要求：从本镜起始位置、主体关系或物体状态，展开具体主体的可见动作、作用目标、先后或并行变化，写到镜尾状态及下一镜承接。规则放在打斗门控之外，动作、对白、静物、空镜均可使用；原本静止的镜头可以保持原状态。
- 细节由各自脚本与参考证据决定，不预设性别、人数、攻防关系、招式、次数或字数。不以细化为由新增事件、人物、道具、对白、结果、逐动作切镜或额外停顿；既有时间码、镜头数与单镜约束保持。
- H3 写手的分镜编译层明确保留动作归属、先后或同时关系、目标、反应、物体变化与镜间衔接，不把具体过程压回剧情概述或气氛词。说明更新于 [H3 电影技巧规划](docs/h3-cinematic-planning.md)。
- 验证：现有 h3-shot-plan、h3-style-prompt 两个测试文件共 48 项通过，覆盖计划格式、参考图、单镜、切点、模板门控与写手编译合同。未调用文本或视频生成；这些检查不能证明模型实际会更准确地执行动作，成片效果仍需后续生成验证。

## 2026-10-22：#774 v4 已出片，使用固定增拳定稿

- 按用户“生成v4”仅提交一次，追加为 #774 第四版、素材 5246、sort_order=3，request_id 为 4f760d7d-3398-45b2-90a7-f8922df3ad09，状态 ready。模型 minimax_h3_803、480p、fast、10 秒、16:9、seed 48132351595006、两张参考图及 48fps 后处理均与 v3 一致。
- 本次接口未提供独立分镜锁定入口，因此直接使用已核对的五镜定稿构成 H3 结构提示词，optimize_prompt=false；沿用 v3 的人物定义与声音段，明确 13 拳＋2 肘、切点 0/2/4/6/8 秒。保存的素材提示词与[提交稿](output/combat-rhythm-review-full-0p2/774-v4-submitted-prompt.txt)逐字相同，长度 2452。此为固定稿出片，不能用它证明自动分镜管线已经解决问题。
- [v4 视频](media/video-774-3-1792673067711.mp4)经 ffprobe 确认 864×480、48fps、486 帧、10.125 秒。每 0.2 秒采样为三个文件并分别读取：[0–3.8 秒](output/combat-rhythm-review-full-0p2/774-v4-part1.jpg)、[4–7.8 秒](output/combat-rhythm-review-full-0p2/774-v4-part2.jpg)、[8 秒至片尾](output/combat-rhythm-review-full-0p2/774-v4-part3.jpg)。可见出拳动作比 v3 密集、约 6.4–7.8 秒后仰倒地，末段为更宽的倒地构图；但前段出现男方向女方出拳的双方互殴，与原文单方面殴打不符，也不能据采样确认女方完成全部 13 拳＋2 肘。生成交付完成，动作质量未完全达标，未追加其他生成。

## 2026-10-22：#774 出拳数量不足，明确连击次数并删除固定动作限额

- 用户指出 v3 出拳太少。只读保存稿确认：0–2 秒只明确一拳，2–4 秒一肘一拳，4–6 秒只写“连打/何度も”而没有数量；改连续衔接本身没有解决出拳数量。
- 分镜硬规则新增高频动作的次数分配要求：按当前动作段时长与用户速度，把各组拳、肘或其他招式次数写入对应镜头，原文给定次数必须保留；不把同一个最低拳数套到所有打斗。写手全文、精简指令与中文指令统一保留次数和节奏，删除每秒三动作、每五秒一交换的固定限额与默认删重复攻击的要求。
- 删除按攻击/接触词数推算每秒动作密度的检查及对应重编触发来源；同次打击的拳、命中、接触、受力描写不应被重复计数。保留纯镜长下限、重型动作组合等独立检查。v3 没有密度告警，不能把其实际生成过程说成已经触发过此项。
- 验证：6 个相关测试文件共 99 项通过，覆盖分镜规则注入、写手与官方/长视频指令传递、预算长度、同次接触反复描写不误报，以及短镜长度约束继续有效。未提交 v4 或其他新付费任务。
- [可审阅增拳草稿](output/combat-rhythm-review-full-0p2/774-counted-shot-plan-draft.txt)沿用 10 秒和 0/2/4/6/8 秒五镜：前三段分别 4拳+1肘、4拳+1肘、4拳，随后追加最后 1 记右钩，合计 13 拳、2 肘、15 次接触，8–10 秒保留倒地全身。原分镜解析器已验证五镜与各段次数表达；尚未验证新成片能否逐次实现。

## 2026-10-22：#774 v3 按 v2 参数出片，480p / 803 高速

- 用户明确要求真实重跑一版。沿用原日文脚本、seed 48132351595006、两张参考图、10 秒、16:9、48fps 后处理；用当前分镜管线追加到 #774，指定 minimax_h3_803、480p、fast。只提交一次，素材 5243（sort_order=2）已 ready，request_id 为 eb8d573a-a6b0-4db9-beeb-4f8a62bfb7cd。
- 保存的实际分镜为 0/2/4/6/8 秒五镜；这是当前管线重新规划的结果，没有直接提交上节人工四镜草稿。保存参数确认 resolution=480p、video_speed_mode=fast；ffprobe 确认成片 864×480、48fps、486 帧、10.125 秒。原视频：[v3](media/video-774-2-1792670189910.mp4)。
- 按 0.2 秒采样为三张图并分别读取：[0–3.8 秒](output/combat-rhythm-review-full-0p2/774-v3-part1.jpg)、[4–7.8 秒](output/combat-rhythm-review-full-0p2/774-v3-part2.jpg)、[8 秒至片尾](output/combat-rhythm-review-full-0p2/774-v3-part3.jpg)。约 4–4.8 秒有连续受击变化、约 6–7.2 秒后仰倒地，但仍有伸臂停留（例如约 4.8–5.4 秒），约 7.4 秒起的结尾实际为面部/上身近景，未保持分镜要求的全身构图。本次完成出片，不能宣称连击停顿已修复；未追加新任务。

## 2026-10-22：#774 v2 连击停顿复核，分镜规则收窄到动作段

- 验收口径：#774 版本 2 是问题样本；#260 v5、v6 均为用户可接受基准，允许开场蓄势和风格性结尾。原例片与三条历史视频均按 0.2 秒采样、每片分为三个文件并分别读取。#774 约 2.2–4.2 秒停留于收拳/抬拳准备姿态，约 4.6–5.8 秒保持伸拳接触姿态；原文要求的倒地全身停留不算缺陷。
- 分镜证据：#774 v2（素材 5242）在 1.3–6.3 秒用 5 秒展开四次独立打击，并添加原文没有的退两步、撞铁皮墙、回弹事件；原文的 2 倍速没有进入逐镜分镜。写手只在整体描述保留 2 倍速，镜内照抄串行动作。由此能确认连续殴打的分镜组织不足，不能仅凭一条视频认定生成端的唯一原因。
- 归因纠正：#774 v2 的 optimize_warning 为空；动作密度 3.9/秒的告警属于 #260 v9，不能说是 v5，更不能拿来解释 #774 v2。下方早期记录中“连击不连贯不是模板能修、属于引擎问题”的结论缺乏隔离证据，以本次复核为准。本轮没有修改密度检查阈值和触发路径。
- 规则修正：分镜取消固定起手/主战场/重击/收尾秒数，允许运动中跨镜承接；连续单方面命中不能被编成双方轮流、强加格挡落空或撞墙回弹。写手明确七拍为因果关系而非七个定姿，去掉默认接触前停顿、慢动作禁用时改成停手的要求。模板的升格、定格等效果只在用户要求时选择，保留开场蓄势和原文倒地结果。
- 验证：6 个相关测试文件共 99 项通过（combat-craft、combat-shot-templates、h3-shot-plan、h3-style-prompt、h3-combat-timeline、directing-method）。这是提示链、格式和既有约束的验证，不是成片质量证明；未新建付费视频，未修改历史记录。
- 交付：[逐片证据与复核报告](output/combat-rhythm-review-full-0p2/review.md)、[保持原四镜切点的人工修订分镜](output/combat-rhythm-review-full-0p2/774-v2-shot-plan-draft.txt)。新分镜的实际成片节奏尚未验证。

## 2026-10-22：打斗信号补日文；#762 第三版的病因找到并真机验证

- 起因：用户问「#762 第三版可用吗」，并要求重跑一次（嫌难看）。抽帧看 v3：女打男，拳头全落在脸侧空处，男方不闪不晃不倒，镜头是一镜到底手持跟拍，脚本要求的「連続パンチ / 右フック / 吹っ飛び / 地面ダウン」一个没出现。
- 病因：`COMBAT_SIGNAL_PATTERNS` 只认中文和英文。这条全日文脚本只能算出 `combatSignalCount = 1`，低于 `shouldOfferCombatTemplates` 的门槛 2——武打样本从头到尾没进过分镜师，分镜表自然也没有接触反应和场景反馈（v3 分镜表 4 镜，只有 1 镜写了反馈）。
- 改动：`server/h3-combat-timeline.ts` 增加第三条日文模式（`パンチ|キック|殴打|殴る|なぐ|蹴る|膝蹴|肘打ち|張り手|フック|ジャブ|乱闘|決闘|喧嘩|吹っ飛|吹き飛|ダウン`）。同一脚本信号数 1 → 17。测试 `tests/h3-combat-timeline.test.ts` 新增一项钉住日文打斗 ≥2、安静日文脚本 = 0。
- 真机：u24（`minimax_h3_zm_u24`）排队后被上游取消（`AUTODL_TASK_CANCELLED`，无出片），按用户要求改 `minimax_h3_803` 重跑，得到 **#774**（10s / 768p / 16:9 / 同 seed / 同两张参考图）。分镜表四拍带上接触反应与反馈（頭が左右にのけぞる、汗が飛ぶ、革靴が路面を踏み鳴らす、コートの裾と髪がなびく、濡れた路面に反射）。抽帧确认成片：近景出血、被打后仰、右钩倒地、地面见血，四拍都在。
- 仍未解决：①两次接触之间人物会站回对峙位，连击不连贯（分镜表写了「間を置かず」但引擎没照做）；②个别帧拳头仍从脸侧划过、没有接触点；③夜景黑位压得重，黑色特攻服与黑裤糊在一起。这三条不是模板能修的，属于骨骼/接触约束和打光。
- 工具：`scripts/check-combat-templates.ts`（`npm run check:combat`，0 元体检：system 是否含模板块 + 历史 `meta.shot_plan` 逐条打分）、`scripts/rerun-762.ts`（用原始提交入参重跑，默认 803，`GO` 才真提交）。

## 2026-10-22：武打分镜模板 50 式接进分镜师（样本层，非规则层）

- 起因：公众号「AI漫剧指南」的《50 个高燃武打分镜模板》只有图片，内容是五类（近身爆发 10 / 兵器交锋 10 / 异能法术 10 / 高速瞬移 8 / 必杀终结 12）的「景别 + 机位 + 运镜 + 动作 + 场景反馈」条目，外加万能公式（8 要素 + 场景反馈三层 + 节奏三件套）。本仓库原本只有 `combat-craft.ts` 的 13 条**规则**，"场景反馈"一直是抽象要求，缺样本。
- 落地：`server/combat-shot-templates.ts` 存 50 条结构化数据（`COMBAT_SHOT_TEMPLATES`）、均衡抽样（`selectBalancedCombatShotTemplates`，五类轮流）、渲染（`buildCombatTemplateBlock`）、三层反馈词表与识别（`detectSceneFeedbackLayers`）；文档 `docs/combat-shot-templates.md`。
- 接线：只进分镜师 `buildH3ShotPlanMessages`，门控 `shouldOfferCombatTemplates`（打斗信号 ≥2 且非首尾帧任务）；默认给 6 条样本 + 使用规则（每镜只借 0–1 条、必须换成本脚本人物场地、定格/全白是额度设备）。写手 system 不加。**不加的理由是职责不是长度**：写手只编译分镜表，给样本会诱导重排；AutoDL 803 生成侧 prompt ≤20000 字符、写手无硬上限，位置很宽。7000 字符只约束历史兼容的官方 `h3_context_ir` 优化输入，本仓库的 803 链路不走它。
- 验证：`tests/combat-shot-templates.test.ts` 10 项 + `tests/h3-shot-plan.test.ts` 新增 2 项（打斗脚本给样本 / 安静脚本与首尾帧不给 / 写手不重复注入），共 27 项通过；`tsc -p tsconfig.server.json` 通过；`oxlint` 0 warnings。
- 未验证：真实生成效果。模板只是候选小抄，是否让成片的运镜与场景反馈更具体，需要跑几次真机打斗任务对比；这一步没做成本核算。

## 2026-10-22：最终提示词语言可选（跟随原文 / 英文 / 中文），不再固定跟源脚本走

- 起因：#769 的英文脚本被 H3 写手整篇写成中文（`detailed_description` 596 个中文字符 / 21 个拉丁字母），语言守卫按“散文跟随源提示语言”判为漂移，白跑一次 `H3 语言修复`，把稿子改写回英文；分镜计划当时也是中文。用户判断模仿稿内容没问题，要的是能自己选语言。
- 新增 `prompt_language`（`auto` / `en` / `zh`，默认 `auto`，定义在 `shared/h3-prompt-language.ts`）。同一个值进三处：`H3 分镜计划`（计划是写手唯一底稿）、`H3 模仿` 写手 system 的散文语言规则、以及 `validateH3PromptWithLanguageGuard` 的目标语言。选 `en` 时中文脚本被译成英文，选 `zh` 时英文脚本被译成中文，第一次就对齐，第 4 次调用自然消失；`auto` 的写手文案逐字未改（有单测钉住）。
- 边界：只改正文与 `overall_soundscape` / `non_diegetic_music` 的散文。章节名、`[Shot N]`、时间码、`<Picture N>`/`<Subject N>`/`<Audio N>`、retention marker、`N/A`、以及镜头质感预设句始终英文。只在 AutoDL 视频 + 开启优化 + `h3_style`/`h3_context_ir` 时生效，其他组合传 `en`/`zh` 返回 400 `PROMPT_LANGUAGE_UNSUPPORTED`，非法值返回 400 `PROMPT_LANGUAGE_INVALID`；选择写入 generation `meta.prompt_language` 与 asset `input_json.prompt_language`，「重新提交这次任务」按同值重放。
- 台词边界（用户当场指出）：`<d>[Language] …</d>` 里的台词/歌词与画面内可见文字**永远不参与翻译**，语言标签也不能换。第一版 `en`/`zh` 句子写成“整篇翻译、正文别留中文句子”，模型完全可能把台词一起译掉，已改成“只覆盖描述性散文 + 台词保留原文字与原 `[Language]` 标签 + 该保护高于散文语言”，并在分镜计划（`台词原句不翻译，按原语言与原始文字逐字保留`）与语言修复 system（`Dialogue preservation outranks the prose language`）各写一遍。确定性兜底本来就在：`withH3DialoguePolicy` 按剧本恢复 `canonicalBox`（文字与 `[Language]` 标签一起），台词被改写则 `H3_DIALOGUE_MISMATCH` 拒收；新用例 `switching the prompt language never rewrites a <d> line or its [Language] tag` 把三种情形（原样通过 / 译掉被拒 / 只换标签被恢复）钉住。
- 验证：`tests/h3-prompt-language.test.ts` 5 项（含用 #769 真实样本断言 `auto` 判漂移、`target: 'cjk'` 判通过）；H3 相关 9 个测试文件 166 项全过；`tsc` 两个 project 与 `npm run build` 通过；真实 server 上 400 两条路径已复核（`PROMPT_LANGUAGE_UNSUPPORTED` / `PROMPT_LANGUAGE_INVALID`）；创作栏截图确认「提示词语言」下拉为 跟随原文 / 英文 / 中文。
- 代价与教训：验证时我用 PowerShell 发了一次真实 `POST /api/generate/video`（中文被编码成 `?????`），服务端照常优化并提交了 AutoDL 任务 #770，产生一次付费生成且无法撤回；这条记录待跑完后删除。以后验证参数校验只用不触发生成的方式（只读接口或单测），不要对会提交上游的端点发真实请求。

## 2026-10-22：分镜制作字段被对白修复误当作台词

- 截图中每个 `<d>[Chinese]` 都包进了整段分镜。源码定位：`SCRIPT_SPEECH_LINE` 按“短标签：文字”识别对白，却没有排除“场次 / 景别 / 机位 / 衔接”；一行分镜因此被当成“场次这个角色说的话”。后续 `repairH3DialoguePolicy` 的等数量槽位替换会按这个错误基准覆盖原来正确的对白。未取得该次任务的保存记录，不把这条可复现路径说成已经核对过该任务的全部调用日志。
- 修复仅涉及对白入口：补齐四个制作字段；优先提取 `台词：角色：原文`，在下一个制作字段或换行处结束；共用原有名字、括号及引号规则，避免外层标签再次吞掉对白，也保留普通 `台词：原文`。未修改历史任务或请求付费生成。
- 第一轮修复只覆盖了“场次”这种键。用户贴出真实单行分镜后补出第二类缺陷：① 字段之间用全角空格（U+3000）分隔，边界字符集只有 `[ \t]`，台词会顺着“…原文：「…」　衔接：…”一路吞到行尾；② `台词：无对白。字幕…原文：「…」` 里 `无对白` 命中了说话提示词 `对白`，于是字幕被当成有人念的台词；③ 字幕/压字/帖文/截图 与逐字台词在字面上无法区分。现在把 U+3000 纳入分隔，新增无角色名写法 `台词：原文`，并新增两道守卫：`无对白/无台词` 视为静默声明，`字幕/压字/帖文/贴文/截图/弹幕` 视为画面可见文字，两者都不进 `<d>`。
- 英文分镜走的是同一入口，但守卫只有中文词。用户给出的英文空镜（`Vertical 9:16 … No text, no captions.`）此前能原样通过纯属侥幸——`Vertical 9` 是被"标签不能含空格/数字"挡掉的，不是被当成画幅理解了；而英文分镜里真正会出错的是 `Aspect: 9:16`、`Duration: 2.2s`、`Lens: 24mm f/2.0`、`Subtitle: "…"`：这些标签是纯字母名字形状，会被认成说话人，把画幅、时长、镜头参数和字幕念出来；`Voiceover:`（9 个字母 > 8）反而识别不了，整句丢掉后在改写稿里被当成"自创台词"删掉。
- 因此把三套守卫做成中英双语，并给英文明确定一条边界：`SPEECH_CUE` 增加 `dialogue/voice-over/narration/says…`，`NON_SPEAKER_LABEL` 增加 `shot/duration/lens/camera/lighting/sound/aspect…`，`VISIBLE_TEXT_MARK` 增加 `subtitle/caption/on-screen…`，`NO_SPEECH` 增加 `no dialogue / no text / silent`；`S1:` 这类说话人 ID 单独放行（`SPEAKER_ID`），否则"标签不含数字"的通则会挡住它。英文标签在**句中**必须有说话提示或整句引号才算台词，`Atmosphere: hazy`、`Mist: heavy` 这类技术字段不再被猜成对白；行首仍按 `Woman: "…"` 正常识别。同时把 `.` `!` `?` 纳入句首锚点，英文整段分镜里夹的 `Dialogue: "…"` 才找得到。
- 验证：按正则逐条手工推演用户样例（S01–S04 单行、`台词：字幕｜…（逐字）：「…」`）与既有用例（`台词：女子：…`、`台词：我们走吧。`、纯制作字段、`字幕：…` 分段说明、英文空镜与 8 种英文技术字段），断言新增在 `tests/h3-dialogue-policy.test.ts`。当前会话没有命令执行工具，**未运行**项目测试、类型检查与 lint；需运行 `npx tsx --test tests/h3-dialogue-policy.test.ts`，也不宣称完整生成链或成片验收通过。

## 2026-10-22：人物库去掉 100 条硬上限，改 50 个一页翻页（翻页不清空已勾选）

- 起因：用户发现人物库永远显示「100 个人物」，问「为何只有100个？」。定位到 `GET /api/character-profiles` 里的硬编码 `LIMIT 100`（`server/character-profiles.ts`），文档里还把它写成既有契约（`docs/character-profiles.md`「最近100个可用原型」）。连带两个隐性故障：搜索是前端在**已加载那 100 条**里做字符串匹配，第 101 个起搜名字也搜不到；排序键是 `updated_at DESC`，每次保存/回填三视图都会把该人物顶到最前，旧人物被持续挤出去。
- 修复：①接口改为 `total + limit/offset` 分页并返回 `{items,total,limit,offset}`（`limit` 默认 120、上限 500），另加 `q` 服务端搜索（`payload_json` LIKE，`%`/`_`/`\` 转义）与 `ids` 按 id 精确取（最多 20 个，不分页、不按停用过滤）；排序补 `id` 次键，同一时间戳的批量建档记录不会跨页重复或漏项。②`src/api.ts::listCharacterProfiles` 接受 `{includeArchived,query,ids,limit,offset}`，旧的布尔入参继续可用。③`CharacterPicker` 一页 50 个，`上一页/下一页` 与 `第 X / Y 页`，页脚计数改用服务端 `total`；勾选状态独立于页码，翻页/切停用筛选/搜索都不清空已选，已选但不在本页的原型靠 `?ids=` 补取后从 `known` 缓存解析 chip 与详情，不再被误判成「原型不存在或已停用」（补取期间用 `resolvingIds` 抑制这条误报）；删到当前页为空自动退回上一页，翻页后列表回顶部。
- 验证：真实桌面链路已核对（1440×1000、真实 dev server + 真实 SQLite）：`?limit=2` 与 `?ids=<真实id>,<不存在id>` 都返回 `{items,total,limit,offset}`（后者 total=1）；打开人物库显示「共 176 个人物」（此前恒为 100），第 1 页「上一页」禁用、点「下一页」后「上一页」可用且卡片换成另一批（末两位是库里最旧的薇拉/希拉）。**未跑类型检查与测试**（本会话没有 shell 工具）：需本地 `npx tsc -b`、`npm run build`、`npm run lint`、`npx tsx --test tests/character-profiles.test.ts`；另外面板关闭时 entry chip 的名字解析改成不依赖 `open`，需手动验收一次「翻页后已选人物仍在 chip 里显示名字」。
- 边界：服务端单次最多回 500 条，前端每页 50 条不受影响；`q` 走 `payload_json` 全文 LIKE，命中 id/URL 也算匹配（界面不再本地二次过滤，避免藏掉服务端命中的行）。

## 2026-10-22：夜路地任务全链路取证与归因勘误

- 对象：任务 `6d014a9e-b800-46cf-9a70-4d19c78cd772`、item 765、素材5150/5191。只读追踪故事、计划、写手、最终稿、适配器、远端原片、后处理及审片；未新建付费视频，未改任务与生产代码。
- 本地已确认：原故事的“素手喧嘩のみ”从分段规划开始丢失；无武器不等于徒手。attempt 2 的人物锚点在优化校验之后加入，最终稿违反当前纯文生章节合同；仅去掉额外章节后通过。两次镜头正文原本就有人物外观，不能由无人物章节推出信息丢失。
- 两次保存稿均有右勾拳、后飞约1.5米与服装要求；持久化输入和素材正文只差两处日语对白空格。当前适配器复演保留正文，走绑定的多图路径并填空白PNG；这不是历史HTTP抓包，不能断言服务商内部没有改写。
- 从已有remote_url取回的两次原片均为24fps/362帧/15.083333秒，本地版本48fps/724帧、同样时长。5191原片第0帧已有拳套与挑战者短裤，9.5–12.5秒采样可见前折倒地，排除了本地插帧是这些偏差的起点；AutoDL工作流与底层H3尚未隔离归责。
- 审片有原片支持的问题检出，也有“计划反复强调徒手”的来源误述及身份判断矛盾。动作预算是本地启发式，不能证明动作密度是唯一根因或一次生成只能一个机位。普通重做本段不重新规划，规划预算检查不会自动修复旧计划。
- 以下两节保留早期实现记录，因果判断以本节和报告为准。人物锚点格式缺陷仍待修复；本轮以保存稿离线复演、ffprobe和原片画面核对验收，未把旧单测通过视为成片质量证明。
- 证据：[全链路报告](output/long-video-chain-diagnosis-6d014a9e.md)、[复演结果](output/long-video-trace-analysis.json)、[原片首帧](output/h3-upstream-5191-first-frame.png)、[倒地过程](output/h3-upstream-5191-fall-9p5-12p5.png)。

## 2026-10-22：长视频一段的承载力检查（决定性事件与末状态必须各自独占一镜）

- 起因：用户指出《夜路地の連打と右フック》的第二个严重问题——计划里的动作链（直拳→肘击→勾拳→击飞1.5米→倒地→末状态全身）没有在成片里出现，检查员判「关键打斗事件未按计划得到画面支持」。用户要求从头复查，并澄清「一段可以多个 [Shot N]」是设计意图，因此不动段数契约。
- 先证明不是提示词丢内容：出站稿（1878 字符）日文原文逐条写全了右直拳取鼻梁、左肘横扫落空、左刺拳命中右眼、左肘砸额角、右勾拳命中下颌、约 1.5 米飞出、仰面倒地、最后给出挑战者全身；分镜计划三行也一致。检查员的帧时间线显示模型把 3 个机位压成一段通用互殴，中间自插了 4–5 秒脸部近景与 8–9 秒脚部特写，11–13 秒直接倒地，末帧停在倒地者面部。
- 初步假设（非已隔离根因）：长视频的「一段」= 一次视频生成。规划器把「右勾拳命中下颌 → 向后飞 1.5 米 → 倒地 → 镜头贴地右移 → 末帧给出挑战者全身」全写进 `9.6-15.0` 一个区间（一次生成要演 2 次交换 + 1 次击飞 + 1 个末状态），可能增加模型丢掉因果、改换构图的风险；后续取证未证明这是唯一原因。原有的动作预算检查拦不住：它只按单镜判（<0.8 秒或 >3 动作/秒），本段每镜 4.8–5.4 秒、约 1.1 动作/秒；「重动作堆叠」检查要求区间 ≤3.5 秒；而且它跑在写手稿（散文、日文）上，词表是中文的，计数被系统性低估——用真实出站稿跑出来的告警是空数组。
- 修复：①新增 `server/long-video-shot-budget.ts`，对**计划稿的结构化时间区间**做确定性承载力检查：解析「起始-结束s」区间，按项目成本表计价，判定决定性事件与其它动作同镜、决定性事件与末状态同镜、区间太短、密度超预算、打斗原地静止收尾；拟声词不计成本。②规划器提示词（`server/long-video-planner.ts`）明确镜头区间规则：每个镜头标注区间，决定性事件独占一区间（≥2 秒），末状态独占一区间（≥1.5 秒），区间长度装得下动作，宁可多写区间。③计划超限时自动让规划器**重排一次区间**（只重排区间，事件与结局不变）；仍超限则写入 `planWarning`，长视频页显示。④「最后 1–2 秒镜头必须持续运动」的工艺规则给结果镜头开口子：故事明确要求的静止结果构图允许静止或缓推；确定性检查的「末镜静止收尾」告警同样跳过结果镜头（原来它会逼着写手把"倒地全身"改成运动近景，属于需要解除的规则冲突，尚未用受控生成证明其对末帧的影响）。
- 验证：新检查对全部历史长视频任务回放，只有《夜路地の連打と右フック》第三区间被判超限（3 条），其它任务无误报；拆成 4 个区间后告警清零。`tests/long-video.test.ts` **40/40** 通过（新增 2 条：承载力检查判定与自动重排、超限提示）；回归 combat-craft / h3-combat-timeline / h3-style-prompt / h3-prompt-validator / h3-subject-manifest / directing-method / storyboard-continuity / long-video-h3-optimize / cast-scenes / items / storyboard **149/149** 通过；`tsc -b`、`npm run build`、改动文件 `oxlint` 通过。
- 边界：未做真实模型复测（新规则要重新规划并重新生成视频才看得到效果）；故事自带的「全片 2 倍速」仍会压缩动作的读数时间，是故事要求不是缺陷；调整优先保留一段多镜设计，在同一段内分配动作和结果镜头；不能仅凭这些失败样本推断必须拆成多个视频。

## 2026-10-22：无参考图时长视频的出站稿补回人物锚点

- 起因：长视频《夜路地の連打と右フック》分镜检查判 blocked，成片是两个穿西装的人互殴，缺特攻服/短裤/短_RUN/纹身，成片也未按要求呈现末状态；后续核对发现出站稿已经描述了末状态，不能记为正文缺失。
- 先定位再动手（不接受「用回原始提示词」的猜测）：出站稿是优化稿，不是原始故事。`asset.prompt`（真正随请求发出，1880 字符）与 `meta.optimized_prompt` 完全一致；`generations.prompt`（566 字符原始故事）是根提示词列，复用 `generation_id` 时按设计保持不变（"Keep root prompt stable"），只给画廊标题用。计划稿（756 字符）里的 `subject_definitions`（两人完整外观）确实没进最终出站稿。
- 当时将无 subject_definitions 当作断点；后续取证发现：没有参考图时清单为 null、使用三章纯文生格式是本地既定合同，人物外观已在正文第一镜保留。不能由章节缺失推出信息丢失，也没有证据单独证明 AutoDL 空白占位图造成通用人物。
- 修复（方案 A，提交前确定性装配，不花模型调用）：新增 `server/long-video-subject-anchor.ts`，出站稿没有人物段时，取计划里该段已写好的人物设定段（计划稿是全角冒号连排三段式）转成 H3 章节格式前置；计划没有就用全片角色设计表兜底；两处都没有就不硬造。镜头正文不改写、不新增角色，本段 `optimizeWarning` 记录「本次没有参考图，已把计划里的人物设定段装配进出站稿」。出站稿本来就有（清单编译的）人物段时原样不动。
- 验证：真实任务数据回放——装配来源 plan，出站稿由 1878 → 2049 字符，开头是 `subject_definitions:` + 计划里写好的两人外观（特攻服/学生服/短裤/纹身），镜头正文逐字保持；`tests/long-video.test.ts` **38/38** 通过（新增 2 条：无参考图时装配、已有清单段不动）；回归 long-video-storyboard / cast-scenes / items / h3-optimize.integration / h3-style-prompt / h3-prompt-validator / h3-subject-manifest **96/96** 通过；`tsc -b`、`npm run build`、改动文件 `oxlint` 通过。
- 后续勘误：该补丁增加了纯文生合同不允许的章节，且没有对最终装配稿重新校验；当前仍是未修复缺陷，不能描述为已改善人物一致性。参考图可补充视觉信息，但稳定性仍需实测；保留一段多镜设计，不据此要求把每镜拆成独立视频。

## 2026-10-22：长视频时长下限改为视频源能力，并按剧情时长预计决定段数

- 起因：用户填 20 秒被「时长须为 30–300 秒」拦住，指出视频源本身最少 2 秒；并要求按「剧情时长预计」决定分多少个视频。
- 时长合同改为随当前视频源变化：AutoDL 2–300 秒、MiniMax H3 4–300 秒、H3-Max 5–300 秒；每段仍为 2–15 / 4–15 / 5–15 秒的整数，最多 30 段。20 秒现在拆成 2×10 秒，输入框与报错下限都来自当前绑定，不再写死 30。
- 新增两种分段方式：「按剧情阶段拆」（默认）与「按时长均分」。前者把估算的每个剧情阶段变成一段视频，短于下限的阶段并入相邻阶段、超过 15 秒的阶段按整数秒拆开，总时长取各段之和并锁定输入框；后者只按总时长均分。改故事后旧估算与剧情分段立即失效，退回均分。
- 服务端新增可选 `segmentDurations`（创建与 PATCH 设置），逐段校验区间、段数、总和；任务保存 `plannedDurations`，拆分失败重试时不再悄悄换段数。创建页与全片设置都可采用剧情拆分。
- 逐段时长可手工调整：新增 [LongVideoSegmentDurations](src/components/LongVideoSegmentDurations.tsx)，创建页与全片设置都给出「第 N 段」输入框；改一段即重算总时长（总时长=各段之和）并随 `segmentDurations` 提交，越界（不在视频源区间内、总长超 300 秒）保留原值并说明原因。段数仍由剧情阶段或均分决定。输入框下方标注该段对应的剧情阶段（合并阶段显示「A + B」，拆长阶段重复标注），手工改秒数时能看清改的是哪一段剧情。
- 验证：`tests/long-video.test.ts` **36/36** 通过（新增 2–300 全量划分、阶段映射/合并/拆分与阶段名、显式时长校验、手工调整越界拒绝、按预计创建与重新拆分）；回归 `long-video-storyboard` / `long-video-cast-scenes` / `long-video-items` / `long-video-h3-optimize.integration` / `character-profiles` / `server.integration` / `errors` / `adapters` 共 **123/123** 通过；`tsc -b`、`npm run build`、改动文件 `oxlint` 通过。真实桌面浏览器验收创建页 15/15（2 秒下限、20 秒→2×10、越界提示、按剧情阶段 3 段、手工改段后总时长 16 秒、越界拒绝、阶段名标注、未提交任何任务），隔离夹具验收全片设置 4/4（采用剧情拆分→手工改第 2 段→保存为 `[10,9,5]`/24 秒→切回均分为 `[12,12]`，视频调用 0 次）。证据：[创建页](output/playwright/long-video-duration-split-proof.json)、[全片设置](output/playwright/long-video-duration-settings-proof.json)、[逐段编辑截图](output/playwright/long-video-segment-editor.png)。
- 边界：剧情阶段过多或预计超过 300 秒时提示改用均分或拆任务，不静默截断；MiniMax H3-Max 的 5 秒下限按模型 ID 识别。

## 2026-10-22：恢复长视频上游 Chat 浮窗默认显示

- 原因：长视频页将观察窗包在默认关闭的「运行记录」开关内，进入新建页看不到浮窗。恢复为默认显示，入口改名「上游 Chat」，仍可主动隐藏和重新打开。
- 在实际 `#/long-video` 页面复现并验收：默认一个浮窗、收起/展开、隐藏/重开、刷新后显示、SSE连接200、无页面异常；类型检查和生产构建通过。证据：[Chat浮窗验收](output/playwright/long-video-chat-monitor-proof.json)。

## 2026-10-22：长视频支持随时人工放行

- 审片区对待审和已接受视频始终显示「人工放行本段」与理由输入，不再只在有效的非通过报告下开放；后端同时允许报告缺失/过期、检查失败或任意结论时明确人工放行。保留至少12字复核理由、实际结束状态和处理中互斥约束，放行本身不自动继续生成。
- 缺失/过期报告建立当前指纹的人工复核记录，明确区分模型检查与人工决定；成功后清空理由，动作条恢复下一步，刷新保留放行记录。
- 验证：长视频/分镜回归39/39、类型检查、构建、改动文件lint通过；真实桌面页面隔离验收10/10（待审/已接受 × 通过/阻断/不确定/缺失/过期），确认保存、回看、刷新持久化与后续动作可用，文字/视频模型调用均为0。证据：[人工放行验收](output/playwright/long-video-manual-release-proof.json)。

## 2026-10-21：长视频全片设置可编辑与剧情时长预计

- 「全片设置」新增故事、目标时长、画幅、分辨率、画面约束、导演方法/强度/镜头质感、重构、逐段检查、成片后处理和当前视频绑定同步；未提交任务直接保存，改故事/时长必须明确重新拆分，处理中禁止修改。已产生视频、导入素材或历史尝试的生成设置保存为新版本，原任务与素材保留；检查方式和本地后处理仍可原任务修改。保存与重新拆分均不提交视频。
- 新增剧情时长预计：文字模型按对白、动作先后、可并行阶段和转场输出分阶段区间，服务端相加并计算推荐值；与当前故事一致的结果持久化，草稿估算不覆盖已保存结果，格式失败可重试。
- 新增 [LongVideoDurationEstimate](src/components/LongVideoDurationEstimate.tsx)、[LongVideoProjectSettings](src/components/LongVideoProjectSettings.tsx) 与设置/估算 API；轮询保留草稿，切换视图/任务和关闭页面提示未保存修改。
- 回归：长视频设置/估算定向测试 **3/3**，新增部分字段合并覆盖；隔离浏览器验收通过（估算失败重试、采用推荐时长、重新拆分、刷新持久化、轮询保留草稿、导航保护、新版本保留原任务），视频提交 **0 次**；`tsc -b`、改动文件 `oxlint`、`npm run build` 通过。证据：[long-video-settings-proof.json](output/playwright/long-video-settings-proof.json)。
- 边界：剧情时长是规划建议，不替代分镜与成片审片；新版本需要用户另行开始视频生成。

## 2026-10-21：长视频分段提交接上 H3 三步链

- 起因：长视频分段提交一直用 `optimize_prompt:false`，只拼全片约束和旧导演改写；用户指出创作栏会跑 **H3 素材清单 → H3 分镜计划 → H3 模仿**，长视频也必须跑。
- [index.ts](server/index.ts) 给 `createLongVideoService` 注入 `h3Optimize`，直接走 `optimizePromptForMedia` 的 `h3_style` 路径，并把本段实际发送顺序的人物与绑定、时长、画幅、参考图/音频、导演方法一并传入；旧导演改写只在没有该依赖的测试夹具里保留，避免二次改写。[long-video-jobs.ts](server/long-video-jobs.ts) 在每段提交前调用它，写入 `submittedPrompt`、`shotPlan`、`optimizeProvider`、`optimizeWarning`。
- 失败策略：优化抛错或校验退回原稿时，本段标记 `failed`、任务失败，绝不把计划稿交给上游；退回原稿返回 `LONG_VIDEO_H3_OPTIMIZE_REVERTED`（502）。此时尚未产生视频费用。
- 真机暴露：当前 Chat 绑定（`deepseek-v4.1-flash`）收到 `image_url` 直接 400（`.messages[1]: Unsupported image_url format`），带人物参考的长视频会在 H3 链里失败。现在识别这类 400 后，同一条链自动降级为纯文字重跑：`<Picture N>`/`<Subject N>` 编号、人物定义和随视频请求发送的参考图都不变，未归类图片降为参考帧，并把「当前 Chat 模型不支持读图」写进 `optimizeWarning`；不再阻塞分段。
- UI 在「本段提示词」下说明三步链，并新增「上次实际提交稿（H3 优化后）」折叠预览和优化告警；[LongVideoView.css](src/components/LongVideoView.css) 增加等宽预览样式。
- 回归：新增 [long-video-h3-optimize.integration.test.ts](tests/long-video-h3-optimize.integration.test.ts)，用 mock Chat + mock AutoDL 起真实服务，30 秒 2 段、人物+承接帧：第 1 段计费稿是 `subject_definitions`/`<Subject 1>`/`<Picture 1>`，第 2 段真的调用素材清单归类承接帧并计费 `<Picture 2>`，`shotPlan`/`optimizeProvider` 落库；另有一条纯文本 Chat 拒绝 `image_url` 的用例，证明自动降级后仍按 H3 结构计费并写入告警。长视频 30/30、H3 定向 89/89、角色优化集成 4/4、新集成 2/2、`tsc -b`、`npm run build`、改动文件 oxlint 通过。未做付费真机生成。
- 文档同步 [长视频生产](docs/long-video.md)、[API](docs/api.md)。

## 2026-10-21：AutoDL 取消状态被当作「还在跑」

- 起因是 #750：任务在上游已被取消，本地却永久停在「进行中」。实测 `GET /api/v1/comfyui/comfyui_workflow/result/{task_id}` 返回 `code: "Success"`、`msg: "抱歉，任务已取消…"`、`data.status: "CANCEL"`——终态只在 `data.status` 里，`code` 一直是 Success。旧映射只认 `SUCCESS`/`FAILED`/`QUEUED`/`RUNNING`，其余原样小写透传，`CANCEL` 于是变成 `'cancel'`：轮询既不算完成也不算失败，90 次后静默退出，记录永远停在处理中。
- [adapters.ts](server/adapters.ts) 改为显式三分类：成功、失败（含 `CANCEL`/`CANCELLED`/`STOPPED`/`ABORTED`/`TERMINATED`/`INTERRUPTED` 等，写 `AUTODL_TASK_CANCELLED` 并带上游 `msg`）、明确中间态；非空但没见过的状态按失败收口并写 `AUTODL_TASK_STATUS_UNRECOGNIZED`（文案含上游原值），不再无声轮询到超时。没有 `data.status` 字段时维持原行为继续等待。
- 顺着同一条链修掉两处会误导人的表现：三视图任务列表新增 `errorCode`，上游终态（`AUTODL_TASK_CANCELLED` 等）不再给「重新检查任务进程」按钮，`recheckReason` 说明复查不会有别的结论；失败原因下面那句通用提示按错误码分流，取消任务不再写「上游那条视频可能还在正常生成」。
- #750 已按真实上游结果对账为 `failed` / `AUTODL_TASK_CANCELLED`，失败原因保留上游原文。回归：`adapters`/`video-tasks`/AutoDL 集成 **63/63**、三视图与计费对账 **24/24** 通过；`tsc -b`、改动文件 `oxlint` 通过；真实 `:5173` 页面确认徽标「需处理」、步骤「生成视频 失败」、取消原文与「需要重新生成视频」提示可见、复查按钮已隐藏、无 pageerror（[证据](output/playwright/autodl-cancel-task.json)）。

## 2026-10-21：H3 分镜编号与时间点统一

- 修复 H3 full-reference 提示词的内部时间线错位：原稿存在未编号开场、随后 `[Shot 1] At 00:01.000` 与 `[Shot 2] At 00:03.000` 时，统一规范为 `[Shot 1]` 开场、`[Shot 2] At 00:01.000`、`[Shot 3] At 00:03.000`；分镜计划、写手、素材主表和最终校验全部使用同一份规范化脚本。用户明确改动切点仍会在提交视频前失败。
- 新增 [server/h3-shot-timeline.ts](server/h3-shot-timeline.ts) 集中处理编号和切点保护；H3 三条优化路径均以规范化脚本校验，历史记录仍保留用户原稿。
- 回归：H3 分镜/时间线、full-reference 参考图、AutoDL H3 人物优化共 **23/23** 通过；`tsc -b` 与改动文件 `oxlint` 通过。真实 `:5173` 普通视频任务页在隔离数据库中验证失败任务显示、一次重提、完成状态、无 pageerror，付费调用 0 次；证据见 [h3-timeline-proof.json](output/playwright/h3-timeline-proof.json)。

## 2026-10-21：长视频承接状态与逐段人物参考选择

- 长视频提交链新增两层可控连续性：上一段必须已接受、检查报告有效并填写 `observedEndState`，下一段才会把实际末帧状态追加到最终请求；提示只描述姿态、位置、持物和动作进度，要求继续未完成事件，不复制前段时间线。`cut` 保留状态但允许换机位，`scene-change` 清除旧状态。
- 每个分段计划新增可选 `characterImageIds` / `characterAudioIds`。未设置沿用任务快照全部对应素材，空数组只关闭本段该类媒体参考，人物文字身份仍保留；提交后锁定，重做分支可调整。选择同步影响真实 `reference_image_urls`、`reference_audio_urls`、人物上下文和 Picture/Audio 编号。
- UI 在本段编辑区加入图片/声音复选项、锁定原因和下一段承接状态提示；旧任务按缺省兼容。文档同步于 [长视频生产](docs/long-video.md)、[API](docs/api.md)。
- 回归：长视频/人物/分镜定向套件 **52/52 通过**（[记录](output/long-video-continuity-selection-regression.log)）；`npm run build` 通过，改动源码 `oxlint` 0 警告 0 错误。真实 `:5173` 前端连接隔离 SQLite 与真实长视频服务，验证选择/保存/刷新、轮询保留草稿、强制末帧、未确认提交锁定及分支继承，1440/1280 桌面无横向溢出、控制台无错误、付费调用与用户数据修改均为 0（[证据](output/playwright/long-video-continuity-selection-proof.json)、[截图](output/playwright/long-video-continuity-selection.png)）。本轮实现的是供应商现有图片/音频参考通道上的状态编排，未验证付费模型输出的实际接缝改善。

## 2026-10-20：长视频工作区按任务状态重排

- 用户反馈长视频页把任务、创建设置、分段编辑、审片和运行记录堆在一起，主操作藏在下拉框与折叠区。`src/components/LongVideoView.tsx` 现按「左侧任务列表 → 当前进度与下一步 → 分段制作 / 人物与场景 / 全片设置」组织；任务名称、状态、时长和搜索常驻，创建页先写故事和选人物，导演与后处理降为按需展开。
- 当前片段拆成「剧本与参考」和「视频与审片」两个直接页签：提示词、衔接方式、人物图片/声音复选、裁剪区间、实际结束状态与空素材入口可直接看到；审片页固定视频、检查结论、人工放行和重做/分支动作。过期、锁定、未保存与不可执行原因跟随控件显示，撤销未保存修改和回到待审段落可直接操作。
- `src/components/LongVideoView.css` 重做桌面工作区层级与密度，保留现有暗色、靛蓝和圆角系统；Chat 运行记录从全局遮挡浮层改为右上角主动打开的诊断面板。人物与场景、全片设置独立导航，低频字段继续使用折叠。
- 回归：`npm run build` 通过；`npx oxlint src/components/LongVideoView.tsx src/App.tsx` 0 警告 0 错误。真实 `:5173` 前端读取 5 条非空长视频任务，覆盖新建、待审、暂停、已完成、人物/场景、成片下载、视频实际播放、搜索、延迟空列表、503 失败与重试恢复；1440/1280 桌面无横向溢出，pageerror/HTTP 错误/阻断写操作/付费调用/用户数据修改均为 0。[工作区验收](output/playwright/long-video-remake-proof.json)、[待审截图](output/playwright/long-video-remake-review.png)、[创建截图](output/playwright/long-video-remake-create.png)。连续性与逐段人物参考的真实 PATCH、刷新、轮询草稿保留和分支继承仍由[专项验收](output/playwright/long-video-continuity-selection-proof.json)覆盖。

## 2026-10-19：从视频建档改为用户手选参考帧

- 用户看完 Yuna 3 的自动结果后明确要求自己选帧，而不是只调整抽帧数：固定 6 帧、模型用 `keep` 替用户决定哪些画面进参考图，仍然不可控。
- [CharacterPicker](src/components/CharacterPicker.tsx) 改成两步：先“提取候选帧”（新 `POST /api/character-profiles/from-video/frames`，本机 ffmpeg、**不调用模型**），用两列缩略图网格显示帧号、时间戳和画面；用户自己勾选、可全选/清空，再点“用选中的 N 帧建档”。初始不预选任何帧；改抽帧数或换视频会清空当前选择；提取后自动滚到网格，工具栏在滚动选帧时保持可见；“让模型自动选帧”降为次要入口。
- 服务端 `from-video` 新增可选 `frames`：显式传入时覆盖模型 `keep`，只把手选帧按时间顺序拼成参考图，完整候选帧仍交给模型认人、写描述和取头肩框。帧号自动去重排序；空、非整数或越过 1–12 返回 400 `CHARACTER_VIDEO_FRAMES_INVALID`，超出本次实际抽帧数返回 409 `CHARACTER_VIDEO_FRAMES_OUT_OF_RANGE`，都在调用模型前拦下。预览接口在响应前删除临时抽帧目录，不建档、不产生模型费用。
- 回归：新增集成测试覆盖“预览不调模型、手选 `[1,3,5]` 覆盖模型 `keep`、重复帧去重、非法帧号不调模型”；`tests/character-video.integration.test.ts` **14/14** 通过；`npm run build` 通过；`tsc -b` 与改动文件 `oxlint` 0 警告 0 错误。Playwright 在真实 `:5173` 页面与真实人物库读取下 **20 项**通过：8 帧网格、初始 0 预选、未选帧禁用建档、勾第 3/5 帧后提交体为 `frames:[3,5]` 且 `frame_limit:8`、不提交三视图、0 次付费接口、0 pageerror / console error。[截图](output/playwright/character-video-manual-frames-panel.png)、[记录](output/playwright/character-video-manual-frames-proof.json)、[验收脚本](output/playwright/verify-character-video-manual-frames.js)。
- 边界：抽帧数仍决定候选数量，但不再替用户决定用哪几帧；自动选帧只作为不想手选时的备用路径。本轮没有替用户重建 Yuna 3，也没有调用真实付费模型。

## 2026-10-19：视频反推与图推提示词合并首版

- 新增 [shared/storyboard-video.ts](shared/storyboard-video.ts) 与 [server/storyboard-video.ts](server/storyboard-video.ts)：视频复刻只接受原片连续 4–15 秒区间，图片按角色 A、角色 B、场景或画风逐图分工；计划镜头保留原片绝对时间、边界置信度和采样帧来源。
- [server/video-observation.ts](server/video-observation.ts) 支持在选定区间内采样，同时保留源视频 PTS；[server/index.ts](server/index.ts) 新增 `/api/storyboard/video/analyze`、详情和 `/plan`，先复述确认，再编译为现有 `StoryboardPlan`，重复并发编译会被拒绝。
- [Composer](src/components/Composer.tsx) 的图推弹窗加入“图片构思 / 视频复刻”单选入口。视频路径支持上传、4–15 秒起止选择、原片片段播放、可选外观图分工、理解纠正、原片镜头定位，并复用现有提示词/镜头计划/分镜图状态。未做付费图片或视频生成。
- 回归：`npm run build`、本次变更文件 `oxlint` 均通过；视频反推与观察合计 5 项集成测试通过，覆盖 4–15 秒区间、非零起点绝对 PTS、确认门、图片用途校验、统一镜头计划来源字段和正文同步时长映射。真实桌面浏览器隔离夹具已验证上传/裁剪、图片角色绑定、确认失败保留纠正、原片定位、正文同步失败重试、分镜图失败重试与 1440×900 / 1280×800 布局，25 项检查通过，pageerror 为 0。
- 边界：分析模型收到的是选定区间的离散帧；连续速度、接触顺序和原声不能从静帧推断，会保留在不确定项和音频交接说明中。

## 2026-10-19：分镜弹窗整理为左右工作区与按需镜头编辑

- 用户反馈原界面把设置、正文、完整镜头编辑、分镜图和依据堆在一条长滚动区，难以找到当前主操作。`src/components/Composer.tsx` 现将弹窗分成左侧参考/设置与右侧结果工作区；右侧用“提示词 / 镜头计划 / 分镜图”页签切换，底部主操作固定可见。
- `src/components/StoryboardPlanEditor.tsx` 改成镜头摘要列表：默认显示编号、时间、景别、运镜、动作和参考用途，展开单镜才编辑时长、动作、连续性和参考分工；空借用内容贴近字段提示修复方式。
- 弹窗通过 portal 提升到页面顶层，避免右下角 Chat 观察窗遮挡按钮；补齐 Tab 焦点循环、关闭后的焦点恢复、页签方向键和图片/同步状态的可见恢复文案。复用现有暗色、靛蓝和圆角系统，没有引入新依赖或动画。
- 验收：`npm run build` 通过；改动文件 `oxlint` 0 警告 0 错误；Playwright 隔离夹具在 1440×900 与 1280×800 验证空状态、正文/镜头编辑、非法时长、同步失败重试、分镜图失败重试、旧图过期、键盘焦点、减少动效和底部按钮可见，全部通过，pageerror 0。评审记录见 [docs/ui-storyboard-modal-review.md](docs/ui-storyboard-modal-review.md)。未做真实付费图片质量与移动端验收。

## 2026-10-19：图推分镜加入逐镜参考契约与计划同步

- 适配 reference-first-motion-director 的最小闭环：新增 [shared/storyboard-plan.ts](shared/storyboard-plan.ts) 作为镜头计划、可复制视频提示词和分镜整板的共同编译源；每镜可绑定参考图号、用途（身份/场景/色彩材质/构图/运动机制）、借用内容与不继承项。
- [server/storyboard-references.ts](server/storyboard-references.ts) 校验模型返回的逐镜参考契约，禁止越界图号、未知用途和空借用说明；静态图不能证明速度、接触顺序或声音的边界已加入图推与导演分镜规则。
- [Composer](src/components/Composer.tsx) 结果区新增镜头计划编辑器。编辑镜头会即时重编译提示词；自由编辑正文后显示待同步状态，禁用分镜图和计划编辑，点击“按当前正文同步镜头计划”才恢复。旧分镜图显示为过期，失败保留正文和原计划供重试。
- `POST /api/storyboard/analyze` 新增可选 `source_prompt` 同步输入和 `brief` 响应字段；分镜图提示词从同一份结构化计划读取格数、顺序、动作状态和参考分工。接口说明同步于 [docs/api.md](docs/api.md) 与 [docs/image-prompt-guide.md](docs/image-prompt-guide.md)。
- 回归：`h3-shot-plan` 12/12、`server.integration` 36/36（合计 48/48）通过，覆盖同步正文、参考绑定越界和输入校验；`npm run build` 通过；改动文件 oxlint 0 警告 0 错误。完整 `npm test` 为 503 项中 501 通过、2 个既有失败（Qwen `0.05`/`0.1` 数值断言、三视图引擎清单旧断言），没有新增失败；全仓库 lint 仍为既有 4323 条警告、0 错误。尚未进行真实付费图片生成。
- 边界：当前仍使用关键词/人工填写式契约，不包含外部参考素材库或语义动作检索；接口同步由 Chat 模型重排正文，仍需在实际动作脚本上做生成前后对照。

## 2026-10-19：任务进度按类型拆成「三视图任务 / 普通视频」，普通视频失败终于看得见

- 起因：用户报「报错，但任务进度又没有」——`#702` 的失败卡片只在画廊那条记录下面出现。原因是任务页只查 `character_turnaround_engine=h3-video-turnaround`，普通视频（`type=video` 且不属于三视图/长视频/人物库）从来没有进过这一页的数据源。
- 分栏：[任务页](src/components/TasksView.tsx) 顶部加类型切换，数据源、步骤与可恢复动作各走各的：`#/tasks`、`#/tasks/:id` 仍是三视图（原 `CharacterTasksView` 原样抽成 [TurnaroundTaskPane](src/components/TurnaroundTaskPane.tsx)，续跑/复查/重选帧与 4 秒轮询行为不变）；新增 `#/tasks/video`、`#/tasks/video/:id` 的 [VideoTaskPane](src/components/VideoTaskPane.tsx)。
- 新接口：[server/video-tasks.ts](server/video-tasks.ts) 的 `GET /api/video-tasks` 与 `/api/video-tasks/:id`，只收 `type='video'` 且**不是**三视图引擎、**不是** `long_video_job_id`、不属于人物库、未归档的记录；视频编辑（`mode='edit'`）也在其中并带徽标。长视频分镜留在「长视频」页，不进这一栏，避免几十条陈旧分段把列表淹掉。
- 复查按钮只在**真能问**的时候出现：`canRecheck` 要求「还没拿到成品的那个视频素材仍带上游任务号」。`#702` 属于成品已好、后一次提交在上游之前就失败的类型，因此不给一个按了也没用的按钮，改为直说「只能回画廊重新生成」。该页没有任何新的付费入口：复查复用既有 `POST /api/generations/:id/refresh`（只问一次、不重复提交），重新生成仍回画廊那条记录。
- 投影保持轻量：列表只有 `substr(content_prompt,1,180)` 的摘要、状态、错误码、规格、上游信息与素材 id/URL，不返回完整提示词或内联图片，避免紧内存下的 payload 回归。
- 回归：新增 [tests/video-tasks.test.ts](tests/video-tasks.test.ts) 6 项（真实 SQLite 最小库验证筛选、排除、`canRecheck`、停更判定、搜索与分页），`npm test` **500 项 498 通过**，2 个失败均为既有（`local-qwen-image` 的 `0.05` vs `0.1`、`openai-image` 的引擎清单多了 `h3-video-turnaround`）；`tsc -b` 通过，改动文件 oxlint 0 警告 0 错误。Playwright 实机验收：两栏各自渲染、失败任务详情带原因与上游任务号、`#702` 无复查按钮、`#137` 复查可用，console 零错误。
- 边界：普通视频这一栏只做「看见 + 问一次」，没有重新生成、取消或删除入口；`stalled` 依赖本机轮询心跳（进行中但没人轮询且 `updated_at` 停更 3 分钟以上），上游自己卡住而本机仍在轮询时只会显示「进行中」。

## 2026-10-19：H3 素材清单的识别与人物原型共用同一套身体观察口径

- 起因：用户要求「H3 素材清单」的识别学习「人物原型」，内容边界不变——只排除恋童与兽交，其余内容照实识别。
- [共用规则](shared/character-profiles.ts)：`CHARACTER_BODY_OBSERVATION_RULES` 改为导出，成为人物建档与 [清单归类](server/h3-subject-manifest.ts) 唯一的规则源；`identity` / `costume` 现在按同一口径写身形比例、胸腰臀对比与服装覆盖，成年角色不淡化，也不把具体特征概括成“瘦 / 丰满”。两条识别链不再因为“角色有没有建档”给出两种详略。
- 边界：抽取系统提示新增一条——成人裸露、亲密内容、暴露服装与摆拍暴力仍按可见证据归类并描述，不拒答、不交回空或被清洗的身份；只排除性化未成年人与兽交。`H3_CONTENT_POLICY` 原样复用，未改动全站政策。
- 顺带清掉两条 2026-10-18 遗留的陈旧断言（`tests/h3-style-prompt.test.ts`）：它们仍期望“把非自愿成人情节改写成自愿亲密”，与 `server/h3-content-policy.ts` 和用户口径相反，现改为断言现行边界（不改写、不因道德理由拒答、只排除幼女与兽交）。
- 回归：`h3-subject-manifest` 15/15，与 `h3-style-prompt` 合计 **46/46**；`tsc -b` 通过，改动文件 oxlint 0 警告 0 错误。
- 边界：识别仍是一次 Chat 调用，模型是否遵守取决于上游；上游拒稿时不重试、不静默降级。本次没有真实收费调用，也没有验证上游对成人素材的实际通过率。文档同步于[架构说明](docs/architecture.md)、[人物原型](docs/character-profiles.md)与[API](docs/api.md)。

## 2026-10-18：写手漏一个 `<Audio 1>` 不再废掉整次生成——先补写，补不回来退回原稿

- 症状是 #702：第二次提交的素材报「Chat H3 模仿未通过：优化结果丢失参考标签：`<Audio 1>`」，整条记录被带成 `failed`；而这次失败的提交**根本没花到视频钱**，同一条记录里第一次生成的视频其实已经落盘。
- 根因不是校验太严，而是这条链没有补写机会：`<Picture N>`/`<Audio N>` 的完整性由人物原型的 `ensureH3CharacterBindings` 兜底，可这条请求没有人物绑定（`character_profiles` 为空，参考音频只存在于用户原稿的 `<Audio 1>` 文字里），于是写手漏一次标签就等于判整次生成失败。
- [补写与兜底](server/reference-labels.ts)（新增）：`referenceMediaLabels` / `lostReferenceLabels` 只在原稿里找**素材标签**（`<Subject N>` 由写手重排，不在此列），`recoverLostReferenceLabels` 先让写手定向补写一次；补写稿仍缺标签、或补写调用失败，就退回**原稿**提交——原稿一定带着这些标签，代价只是少了这次改写，而不是整次生成。
- [提交链路](server/index.ts)：H3 三条路径（`h3_context_ir` 主链、`chat_h3_style` 回退、`h3_style`）与旧版优化统一改走 `recoverReferenceLabels`，只对 `H3_PROMPT_REFERENCE_LABEL_LOST` 生效，其它校验失败照旧上抛。退回原稿时 `optimizeApplied=false`，`optimize_mode` 记空、`optimize_warning` 写明「…已退回原稿提交」，不把原稿冒充成改写结果。
- 回归：新增 `tests/reference-labels.test.ts` 7 项（去重、顺序、补写成功、补写返回空、补写抛错、补写稿仍不合格、原稿自己不合格要抛错）；`tests/autodl-h3-character-optimize.integration.test.ts` 增一条端到端——mock 写手坚持丢掉 `<Audio 1>`，断言任务仍 `completed`、只向上游提交一次、送上去的提示词含 `<Audio 1>`、`optimize_warning` 带「已退回原稿提交」、`optimize_mode` 为 `null`，且中途确实发过一次 `reference-binding repairer`。该文件 4/4、`h3-prompt-validator` + `h3-subject-manifest` + `reference-audio` + `autodl` 共 53/53 通过，`tsc -b` 与改动文件 oxlint 干净。
- 边界：这一层只管「素材标签别丢」。原稿本身不是 H3 结构时，补写失败仍会退回原稿（与关闭优化时的行为一致），不会凭空造章节；真正的写法问题依旧由 H3 格式校验拦下。

## 2026-10-18：断网不再等于视频失败——任务页加「重新检查任务进程」

- 症状是 #700：本地轮询被 `ECONNRESET` 打断，`syncVideoJob` 抛出后把视频素材直接标成 `failed`，任务页只剩一个灰掉的「续跑原任务」和一句「原视频生成已失败，此操作不会提交新的视频生成」；而上游那条 H3 任务其实还在正常跑，用户只能干等或重新花钱生成。
- [复查接口](server/character-video-turnaround.ts)：新增 `recheck(id, profileId)`，只用已保存的上游任务号问一次状态（`probe` 依赖复用 `fetchVideoResult`，只读、不下载、不改库）。上游仍在跑或已完成 → 素材退回 `pending`、记录回到处理中并挂回原有 `process()`；上游确认失败 → 换成上游原因后保留失败；复查本身连不上 → 原状态一字不动，任务号留给下次再试；视频已落盘（失败在后处理）→ 直接续跑。任何分支都不提交新的视频生成。
- [进度接口](server/character-video-tasks.ts)：新增 `canRecheck` / `recheckReason`。`canRecheck` 只在「未完成、没有在跑、人物仍在、视频还没落盘、任务号仍在」时为真；同时把 `resumeReason` 从误导的「原视频生成已失败」改成「本地轮询中断，上游状态未确认」。
- [任务页](src/components/CharacterTasksView.tsx)：失败态优先给「重新检查任务进程」主按钮（`recheck` 可用时），「续跑原任务」降为次要按钮；失败原因卡片补一句说明这类错误通常只是本机与上游断线，点复查即可接上、不会重复计费。
- 回归：`tests/character-video.integration.test.ts` 新增两条——单元级覆盖上游 `running/done/failed`、复查再度断网、无任务号、已完成、跨人物六种分支；端到端用 mock 网关直接把 `/comfyui_workflow/result/` 的连接掐断，复现断网失败 → 复查 → 下载 → 选帧 → 完成，并断言 `videoCreates` 始终只有 1 次。`character-video` 13/13 通过，`tsc -b`、改动文件 oxlint 干净。
- 界面验收用 Playwright 路由拦截把 #700 伪装成断网失败（不碰真实任务与上游）：主按钮可见可用、续跑禁用、点击后展示「已接回本地任务继续等待」，无整页刷新与控制台错误；截图见 `output/playwright/recheck-before.png`、`output/playwright/recheck-after.png`。
- 边界：复查只解决「上游任务还在、本地以为失败」这一类；上游真的失败或缺任务号时仍然只能重新生成。复查后若再次断网，`process()` 依旧会把任务标失败，可再点一次复查。

## 2026-10-18：H3 素材先聚合成 Subject 清单，写手只按编号索取绑定描述

- 起因是用户对“最后一步才把提示词模仿成 H3 格式”的根本性质疑：参考图各自为政、写手边写边编身份，`subject_definitions` / `retention_analysis` 只是事后补的皮。按 [minimax-h3-prompts](https://github.com/yajnignez/minimax-h3-prompts) 的口径，正确顺序是**先把本次素材整合成一份 Subject 清单（JSON），分镜再按 `<Subject N>` 索取绑定的描述（photo / audio）**。
- [清单内核](server/h3-subject-manifest.ts)（新增 589 行）：`buildH3SubjectSeed` 用人物原型确定性固定 `<Subject N> ↔ <Picture N>`/`<Audio N>`（没有图的角色不进主表，只在写手规则里说明“无参考图”）；`h3SubjectExtractionNeeded` 判断是否还有没归档的图，`buildH3SubjectExtractionMessages` / `parseH3SubjectExtraction` 让模型做一次**只回 JSON**的视觉归类——人 / 环境 / 物体成 Subject，只供构图、动作、节奏的图成锚点，同一个人换角度用 `attach_to` 合并。解析器合并 attach、丢弃越界与缺身份的条目、摘掉与 Subject 重复的锚点、把漏分类的图补成锚点；模型一张 Subject 都没给出时返回 `null`，调用方退回旧的逐图改写路径，绝不拿半张主表去写分镜。`renderH3SubjectDefinitions` / `renderH3RetentionAnalysis` 确定性渲染两段主表（中英双语），`applyH3SubjectManifest` 每次模型改写之后重新装配、摘掉清单外的 `<Subject N>` 并告警，`serializeH3SubjectManifest` 落库前剥掉 data URI。
- [写手契约](server/h3-style-prompt.ts)：有主表时 schema 收窄成四段（`summary` + `detailed_description` + 两段声音），系统提示把主表原样冻结给写手并禁止它输出 `subject_definitions` / `retention_analysis`，正文只允许用数字 `<Subject N>`，不允许重述身份、面部、发型、体型、服装或音色；[分镜计划](server/h3-shot-plan.ts)同时只列 `<Subject N> = 名字（身份参考 <Picture N>，声音 <Audio N>）`，完整档案不进分镜。
- [提交链路](server/index.ts)：`requestH3SubjectManifest` 在分镜之前跑（标签「H3 素材清单」、温度 0.1、单独错误码 `CHAT_H3_SUBJECT_MANIFEST_FAILED`），主表 → 分镜 → 写手 → 装配 → 格式校验 → 语言守卫；对白修复、语言修复、风格句兜底之后都再装配一次。因为绑定由构造保证，主表模式下旧的 `ensureH3CharacterBindings` 补写链（漏标签 → 定向补写 → 补不回来退回确定性剧本）整条不再触发，既不白花一次调用，也不会把已经合格的装配稿误判成绑定失败；`meta.subject_manifest`、`meta.subject_manifest_source`（`character-profiles` / `vision-extraction` / `mixed`）与 `input_json.reference_audio_urls` 记录本次实际使用的清单与音频编号。
- 顺带修掉一个真实缺陷：中文保留行原先渲染成 `<Subject 1>（出现于 [Shot 1]）：fully_preserved`，被 `validateReferenceLabels` 判成缺行并多花一次格式修复；现在固定为 `<Subject 1>：出现于 [Shot 1]，fully_preserved——…`，与英文 `(appears in …)` 各自通过校验。
- 按用户对 `summary` 的定位收紧口径：它是**整片简述**，可以有 `<Subject N>`，但不能有台词、引号、逐镜细节或镜头标记——否则同一个说话人在摘要与镜头里会各念一遍。写手规则改写为「one sentence with the arc and the final visible state… no dialogue or quoted speech, no shot-by-shot description, no shot markers」；装配器每次渲染 summary 都先过 `stripH3SummaryDialogue`（新增于 [h3-dialogue-policy.ts](server/h3-dialogue-policy.ts)，复用对白策略的引号规则）剥掉 `<d>` 块与引号内容并告警，摘要只剩台词时退回“正文首句再剥一次台词”的兜底，超过两句则告警「summary 写成了逐镜叙述」。重复台词现在有三层防线：写手规则（台词只在镜头时间线出现一次）→ 对白策略（summary/soundscape/music 的 `<d>` 与引号一律删）→ 装配器（每次重写后重渲 summary 时再剥一次）。`tests/h3-subject-manifest.test.ts` 为此增到 14 项。
- 回归：新增 `tests/h3-subject-manifest.test.ts` 12 项（种子编号、归类消息只发素材、解析的合并/去重/补锚点/越界丢弃、双语渲染并通过官方六段式校验、装配幂等与悬空标签摘除、落库去 data URI）；`tests/autodl.integration.test.ts` 两条端到端改为断言装配稿而非写手自由发挥；`tests/autodl-h3-character-optimize.integration.test.ts` 改成断言“写手漏写也丢不了绑定、且不再产生 `reference-binding repairer` 调用”。`npm test` **481 项 477 通过**，4 个失败全部既有且与本次无关：`h3-style-prompt.test.ts` 两条内容边界旧断言（期望句已不在 `h3-content-policy.ts`）、`local-qwen-image` 的 `0.05` vs `0.1`、`openai-image` 的引擎清单多了 `h3-video-turnaround`。`npm run build`、`tsc -b`、改动文件 oxlint 0 警告。
- 边界：清单归类是额外的一次 Chat 调用（只有存在无档案参考图时才发）；归类失败只降级并告警，不拦生成；`<Subject N>` 仍然只是提示词里的编号，不改变 AutoDL 的图片/音频数组顺序。文档同步更新于[架构说明](docs/architecture.md)与[测试说明](docs/testing.md)。

## 2026-10-17：视频生成素材三视图放开并存——别再让人等 #636

- 症状：原型管理里「生成三视图」被 `!!turnaround` 一直禁用，提示「请等待当前三视图生成完成」。AutoDL 单条 H3 任务要 5–11 分钟，这段时间想再抽一次只能干等，而 AutoDL 本来就能并发跑多条（调用日志里同时在跑）。
- [提交链路](server/index.ts)：删掉「复用该人物最新的未完成任务」那段查询。现在每次提交都是一条新任务、各自计费；只有**同一瞬间**的重复点击会合并——把在途判重挪到第一个 `await` 之前同步登记，避免两次请求各自越过判重各建一条。`Idempotency-Key` 语义不变，永远指向同一条记录。
- [回填裁决](server/character-video-turnaround.ts)：并存之后不能再「谁先跑完谁写」。改成按任务号：**任务号最大（最新一次）自动回填**，旧任务完成后 `character_attach_ok=0` 并写明「已有一条更新的视频三视图任务 #N」；显式 `reselect`（用户点「用这条任务重新选帧」）优先于任务号，否则旧任务永远无法采用。人物资料保护保留：提交后被本引擎另一次运行改过可覆盖（最后跑完的胜出），被手工编辑或停用时仍不覆盖。
- [人物库](src/components/CharacterPicker.tsx)：`等待` 状态拆成 `waitingTurnaround`，只在生图引擎时禁用按钮；选视频引擎时按钮可用，并提示「再点会新建一条、各自计费、任务号大的生效」。[任务进度页](src/components/CharacterTasksView.tsx)补上「用这条任务重新选帧」，让被盖过的旧任务能一键采用（复用已下载视频，不重新扣视频费）。
- 回归：新增集成用例「同一人物允许多条视频三视图并存」，断言两条任务真的建出来、都出现在进度页、任务号最大的那条 `attachOk=1`、旧任务被盖过时提示里带新任务号、以及对旧任务 `reselect` 后能回填且不新增视频生成。`character-video` 11/11 通过，`tsc -b` 与改动文件 oxlint 干净。
- 边界：并存 = 多条视频账单，没有二次确认；`GET /api/character-profiles/:id/turnaround` 仍只返回最新一条，面板只跟踪最新任务，旧任务要去 `#/tasks` 看。两条任务同时跑到 `saving` 时，最终以最后成功写入的那条为准。

## 2026-10-17：自动人物名不再重复——已用名字交给模型排除，仍撞车就确定性加后缀

- 问题不在「名字难听」，而在重名：`compileCharacterReferences` 与长视频分段都按名字写「人物“X”」，人物库里出现两个「小满」时，提示词里两个不同的人共用一个称呼，选人和分镜都会混。截图里那次「人物原型·视频」返回的正是「小满」。
- [预算之外的提示词改动](shared/character-profiles.ts)：新增 `characterNameExclusionRule`，把人物库已用过的名字（含停用原型）作为「已有人物库名字（不得重复使用）」清单塞进单图/视频两条分析提示词，让模型自己换一个；`characterNameTaken` / `uniqueCharacterName` 负责查重（忽略大小写与多余空白）与确定性改名（「小满」→「小满 2」→「小满 3」，总长仍 ≤ 80 字符）。没有已有名字时提示词里不留空清单。
- [人物服务](server/character-profiles.ts) 新增 `names()`：读出全部原型的名字（含停用——历史任务与提示词里还写着它们）。[两条建档链路](server/index.ts) 都在调用模型前取这份名字：`/analyze-image`、`/from-image`、`/from-video`；模型仍挑回同名时不重问模型，直接加后缀；用户显式指定的 `name` 照旧优先，不参与查重。
- 回归：单元用例覆盖查重、顺延后缀、80 字上限与两条提示词的排除清单；`character-video` 集成新增一例（同一段视频连建两次档，第二次得到「Naomi Clarke 2」，且第二次请求的 system 里真的列着「“Naomi Clarke”」）；原有用例里「重新识别」返回的建议名从 `Mira` 调整为 `Mira 2`（库里已有 Mira）。`tsc -b` 与改动文件 oxlint 干净，`character-profiles` 9/9、`character-video` 10/10 通过。
- 边界：手填重名仍然允许（用户意图优先），本次也不批量重命名已有资料；查重是逐个比对的字符串，不做拼音/近似名判断，`小满` 与 `小滿` 会被当成两个名字。

## 2026-10-17：Chat 输出预算统一放宽到 65535，修掉「模型没有返回可解析的 JSON」

- 起因是 #27「人物原型·视频」在 Chat 观察窗里的真实读数：`max_tokens 4000`、输出 4,000 tok、隐藏思考 3,899 tok、正文只有 165 字、`finish_reason=length`，JSON 写到一半被掐断，前端只能报「模型没有返回可解析的 JSON 结果」。deepseek-v4.1-flash 这类推理模型把思考计进同一份额度，按场景猜的 4000 必然被思考吃掉。
- 新增[预算常量](server/chat-budget.ts) `CHAT_MAX_TOKENS = 65535`，所有 Chat 调用统一取这个上限：图推提示词、反推理解/编译、导演分镜、旧版优化、人物原型（单图/视频）、三视图选帧与台词、长视频分段计划/导演/盲看片/写手、H3 写手与三类修复、agent（`AGENT_MAX_TOKENS` 默认值）。`h3StyleMaxTokens` 保留为「H3 家族预算」入口但不再按中英文分别标定 1800/3200——额度已是上限，语言差异不再需要单独给额度。
- 截断重试语义随之改变：预算已在上限，没有更高额度可提，所以**同额度重发一次**（思考长度逐次抖动，第二次常能落出正文），两次都截断才以 `CHAT_OUTPUT_TRUNCATED` 报「输出被 token 预算截断」，错误文案里直接写上限值。`CHAT_TRUNCATION_RETRY_FLOOR/CEILING` 与 `max(3×预算, 8000)→24000` 的旧升级策略已删除。
- 回归：`h3-style-prompt` 的预算用例改为断言四条语言路径都等于上限；`autodl` 集成用例不再靠 `max_tokens === 1800/3200/500` 区分调用（预算统一后无法区分），改为按 system 提示词排除分镜计划与旧版优化；`chat-endpoint` / `h3-chat-truncation` 的重试用例断言两次都在上限且各重发一次。`tsc -b` 与改动文件 oxlint 干净，`chat-endpoint`、`h3-chat-truncation`、`autodl`、`long-video`、`character-video` 全部通过。
- 边界：本次只解决「预算不够」这一类截断；`h3-style-prompt.test.ts` 里两条内容策略旧断言（期望的「性胁迫」界限句在 `h3-content-policy.ts` 中不存在）仍是既有失败，与预算无关，未改动。真实上游是否接受 65535 取决于所绑定的供应商与模型上限，本次未逐一验证。

## 2026-10-16：视频三视图任务进度页与原任务恢复

- 针对 #613/#620 因连接中断停在 96%、需要人工查任务号并续跑的问题，新增画廊“任务进度”和人物库“视频任务进度”入口，路由 `#/tasks` / `#/tasks/:id`。页面覆盖人物视频三视图，其他生图引擎沿用人物库入口；列表按进行中、失败、完成分组排序，支持编号/姓名搜索、状态筛选与分页，离开页面不停止后台任务。
- [专用只读接口](server/character-video-tasks.ts)返回轻量任务、七步状态、已有本地素材、执行/恢复条件与错误，不读取完整提示词、内联参考图或供应商请求。前端每四秒更新，读取失败保留最后结果并重连。可直接播放原视频/声音、查看拼图/选定帧/候选帧；人物变化导致未回填会明确显示待确认。
- [执行器](server/character-video-turnaround.ts)拆分候选帧提取、识别选帧、拼图、声音、回填，持久化阶段开始时间、失败步骤和最近一次错误，续跑成功仍保留上次失败信息。历史缺少阶段的失败只按已有成果推断并标明。页面通过既有 `process` 续跑，同任务运行中禁止重复操作，不自动续跑、不提交新视频；选帧仍可能产生分析费用。已有远程视频但下载失败时可续查原任务并重下；上游失败且无结果时停止，不把下载失败冒称为重新生成。
- [三视图/恢复回归](tests/character-video.integration.test.ts) **9/9 通过**，含真实隔离服务、ffmpeg 拼图/音频、失败步骤与错误保留、轻量读取/筛选、并发修改不覆盖、下载失败续查同一任务、续跑不增视频生成。`npm run build`、后端 TypeScript 和 9 文件 oxlint（0 警告、0 错误）通过。
- [浏览器验收](output/playwright/verify-character-task-progress.mjs)在既有 localhost:5173 使用真实 #620/#613 和历史失败任务验证数据渲染、深链刷新、筛选分页；#620 原视频与音轨实际播放通过。续跑动作/网络失败/重新连接在浏览器内模拟，不操作真实收费任务；真实恢复接口由隔离集成测试验证。1440×1000 与 1280×720 无横向溢出，页面无异常；[620 完整截图](output/playwright/character-tasks-620.png)、[1280 桌面截图](output/playwright/character-tasks-1280.png)均已目视核对，[验收记录](output/playwright/character-tasks-verification.json)保留边界。未声称消除上游连接重置，也未新增自动收费重试。
- API 与使用说明同步更新于[接口文档](docs/api.md)和[人物原型说明](docs/character-profiles.md)。

## 2026-10-15：#543 人物档案与剧情分离，分镜代号编译为 Subject

- 复核 #543 三个历史素材：1561/1566 已定义 Subject 但正文未引用；1568 的分镜与第一镜复制完整人物简介，且 `<Subject Emma>` / `<Subject Ama>` 被数字标签检查漏过。根因是人物附录混入原始剧本，加上分镜和写手都要求把完整外观补进第一镜。
- H3 优化入口分离旧人物附录与纯剧情，原始历史/关闭优化的确定性输入仍保留。分镜只接收人物名、图片角色与剧情，用 `[@人物名称]` 代号；同名人物追加选择序号。写手只接收一次结构化完整档案，固定 `[@Emma] → <Subject 1> → <Picture 2>` 一类独立编号映射；编译按完整代号替换，不改普通人名或 `<d>` 内的台词。
- 稳定外观集中在 `subject_definitions`，正文使用数字 Subject，保留本镜动作、表情、汗湿与换装变化。格式/语言/人物修复共享此边界；人物检查新增固定主体与图片对应、镜头主体引用、内部代号残留和长档案逐字复制检查。人名 Subject 标签不再漏检。对白改稿后再次核对人物，最后补写不能撤销已修好的对白。失败仍走已有告警/回退合同。
- 新增[真实 #543 最小历史样本](tests/fixtures/h3-character-543.json)与[11 项合同回归](tests/h3-character-contract.test.ts)，扩展[隔离 HTTP 集成测试](tests/autodl-h3-character-optimize.integration.test.ts)：模拟写手只用人名时必须进入人物修复，最终视频请求、记录与素材提示一致、图片编号保留、档案只出现一次、内部代号已消解。
- 最终人物合同、HTTP 链与截断回归 **15/15** 通过；后端 TypeScript 与 8 个改动代码文件 oxlint 通过（0 警告、0 错误）。[扩展检查](output/h3-character-final-tests.log) **108/110**，两项为此前已记录的内容策略旧断言，未更改该策略或其断言。现有 tsx watch 后端已载入源码，健康接口正常，#543 的原三个素材保持不变。未调用真实收费 Chat/视频模型，模型实际遵循程度和成片质量尚未验证。

## 2026-10-15：H3 分镜计划接入电影技巧选择与删减

- 新增[30 张紧凑摄影卡](server/h3-cinematic-techniques.ts)，只注入现有分镜调用：根据叙事目的选择，允许固定机位，每镜一个主运镜，内部复查超时、冲突与重复。参考 Melies 分类，以项目执行摘要表达条件与误用，不全量灌入 424 项、不新增选技巧请求。
- [分镜合同](server/h3-shot-plan.ts)明确一行是实际镜头而非动作时间点；不切镜只有一行，首尾帧默认连续单镜，导演重构不授权切镜。区分人物预期与实际事件，避免把“本应在场却不见”新增成先出现再消失。
- [预算修复](server/index.ts)仅在已有动作/画面超限时允许简化模型自加的摄影阶段，保护用户指定运镜、景别、构图、动作、对白、区间、关键帧和质感；普通写手仍按计划编译，纯格式修复没有摄影重排权限。
- 验证：[分镜/预算/AutoDL 隔离集成回归](output/h3-cinematic-tests.log) **34/34** 通过，`tsc -b`、五个改动代码文件 oxlint 通过。原分镜测试此前未挂入 `npm test`，本次一并补入。扩展写手回归为 **63/65**，两个失败为未改动的内容规则旧断言，本次未调整该规则或测试，不宣称全绿。
- 真实 Chat 使用当前 `grok-4.7-latest` 做四个脚本前后对照；第一轮发现连续镜头误拆、列车预期被实体化后修正规则并复测，最终样本保留固定单镜、完整攻防、缺席列车及用户两镜的 4 秒切点。输入 system 2224→8667 字符，最终上游报告输入约 4.2k token，请求数不增加。证据与限制见[验收说明](docs/h3-cinematic-planning.md)、[最终原始输出](output/h3-cinematic-final-comparison.json)。未调用视频生成，文本样本不等于成片质量保证。

## 2026-10-15：修正近景要求，仅排除闭眼，不限制露齿

- 用户明确只反对闭眼帧，上一轮追加的“闭嘴/中性表情”和只取静默段超出要求，已撤回。
- 近景仍要求双眼自然睁开、正脸清晰；明确允许自然张嘴说话、微笑与露齿，不得仅因此标 other。恢复 0.8/2/3.2 秒覆盖近景时段的候选，避免只采闭嘴画面；生成提示也允许微笑露齿。
- 已修好并回填的 Mattie/#597 和米拉/#595 保留，本次不再次选帧或提交视频；文档与回归断言同步修正。三项定向测试及两文件 oxlint 通过，出站规则明确允许露齿且不要求闭嘴。

## 2026-10-15：修复视频三视图近景选到闭眼/张嘴帧

- 根因：原提示词把张嘴近景视为合格，候选覆盖整个 0–4 秒区间，再按段内中点挑帧，#595 米拉和 #597 Mattie 都取到了 2 秒处对白/眨眼画面；重新识别只改描述，不能换参考帧。
- 近景候选改到开头静默一秒内 0.2/0.5/0.8 秒，正侧背时间窗保持；Chat 只有在正脸清晰、双眼自然睁开、嘴唇闭合时才能标 closeup，闭眼/半闭眼/眨眼/张嘴等一律 other。无合格近景即保留视频并报错，不用坏帧凑数；新视频提示也明确开头一秒睁眼闭嘴。
- 三项定向测试通过（含真实任务 HTTP 后处理链），两文件 oxlint 通过。回归覆盖避开 2 秒采样、坏近景排除、唯一好帧被选择、无好近景拒绝，以及出站 Chat 规则。
- 已复用 #595/#597 原视频实际调用 Chat 重选，两者最终选择 0.208333 秒睁眼闭嘴帧，0.8 秒不合格帧均被标 other；正面/侧面/背面帧与修复前一致。两任务 completed、character_attach_ok=1，拼图与头肩图文件哈希均与人物库副本一致，两个近景已目视核验；未重新生成视频。
- [真实桌面验收脚本](output/playwright/verify-closeup-repair.mjs)在既有 localhost:5173 人物库读取真实资料并验证新图片哈希、声音绑定与无页面异常，无响应桩、无媒体生成提交。[Mattie 卡片](output/playwright/closeup-repair-Mattie.png)和[米拉卡片](output/playwright/closeup-repair-Mira.png)截图已查看，均显示睁眼闭嘴的新近景。初次验收被上游 Chat 观察窗挡住，收起观察窗后通过。

## 2026-10-15：图片/视频自动命名使用创作角色名

- 图片、视频分析共用命名规则：人物必须有简短创作名字，允许单字、非中文与昵称；年龄、性别、外貌、服装和身份标签写进描述，不能把“年轻女性”“黑发男子”“女主角”等当名字。视频分析不再把全名列为身份推断。
- 后端在自动建档前检测常见中英文性别/人物标签，返回 `CHARACTER_NAME_GENERIC` 而不保存，不自动再次调用模型；手动指定名字仍优先，已有原型不批量更名。
- 验证：人物测试 8/8、图片与视频 HTTP 定向测试 2/2 通过，覆盖标签拒绝且不建档、模型标签被手填名覆盖、单字与非中文名成功、动物与旧返回字段兼容；`tsc -b` 和四文件 oxlint 通过。使用隔离模拟上游，未调用真实收费模型。

## 2026-10-15：#567/#569 背面裁腿脚，强化全身取景与恢复提示

- 两条任务的视频均已下载，Chat 判定均缺完整背面；查看各自最后候选帧，确实只拍到大腿。两条生成种子不同（143664396248386 / 157727321712693），不是重复取同一份结果，重选无法补齐腿脚。
- 提示词要求后三镜统一固定全身远景、相同人物大小、人物全高约占画面 75%、双脚和脚下地面可见；背面单独用中英文明确头到脚、禁止大腿截断或推近。保持完整视角校验，不把裁切背面判作合格。
- 缺视角错误附带 Chat 具体判定，并说明原视频缺完整视角时需重新生成，继续选帧不能补画。针对实际标签序列补回归断言，定向测试与两文件 oxlint 通过；两段原视频和人物资料保留，未额外提交生成，提示词实际改善程度尚未收费验证。

## 2026-10-15：加强视频三视图无字幕限制

- #566 近景实际出现 “Hi, I'm Xia Mei!” 字幕；出站提示词原本仅有“无字幕、文字或水印”，外部模型未遵守。
- 四镜视频提示词改为全片中英文明确禁止字幕、转写、翻译、姓名标签、标题、叠加文字与水印，并禁止继承参考图文字；有声近景再次明确台词只发声、不同步显示文字。保留原对白、音色与四镜结构。
- 定向提示词测试通过 H3 合法性与原对白保留验证，两文件 oxlint 通过。本次未重新生成 #566，也未处理已有视频文字；规则用于后续提交，不保证外部模型绝对遵守。

## 2026-10-15：人物编辑增加参考图“重新识别”

- 在编辑框的“清除参考图”旁添加“重新识别”，分析当前草稿图片，只替换描述草稿；名称、参考图、声音保留，检查后手动保存。不新建人物或触发三视图；识别期间锁定编辑与保存，失败保留旧描述并可重试。
- 新增 `POST /api/character-profiles/analyze-image`，复用原单图建档的图片验证、Chat 提示词与结果解析，返回名称/描述/说明而不写人物记录。原建档行为保持兼容，API 与人物文档已更新。
- `tsc -b`、四文件 oxlint 通过。扩展单图 HTTP 集成测试，验证本地参考图的实际图片字节送达模型、缺图/无主体/非法输出，以及分析成功或失败均不改人物、不新建生成任务。
- [桌面 QA 脚本](output/playwright/verify-character-reanalysis.mjs)在既有 `localhost:5173` 页面以真实 Lucy 原型验证 9 项：按钮位置、当前图片出站、等待锁定、成功仅改描述、失败保留手工编辑/允许重试、保存载荷保留其他字段、线上库无变更、无页面异常。[成功截图](output/playwright/character-reanalysis-success.png)已查看。浏览器的分析与保存响应使用桩，后端契约由隔离集成测试验证，未额外调用真实收费分析模型。

## 2026-10-15：人物分析补充可见身体与乳房形态

- 图片、视频建档共用身体观察规则：保留肩、胸腰臀与四肢比例；成年人物按画面依据描述乳房相对体积、突出程度、上部饱满度、下缘、间距及可见下垂/不对称，不一概淡化成“丰满”。区分裸露、衣物轮廓与透明细节，不推断不可见自然形态、罩杯或精确围度。
- 明确视频头肩裁剪只限制 `crop`，完整候选画面仍用于 `description`。不自动重写已有资料，不触发新的收费分析或生成。
- 验证：`tsc -b`、改动文件 oxlint 通过；人物资料测试 7/7 与图片/视频建档 HTTP 定向测试 2/2 通过。HTTP 测试使用模拟分析模型，尚未以真实模型验证新增观察规则的遵循程度。

## 2026-10-15：修复 #563 选错视角并重合 Lucy 参考图

- 原 Chat 答案把正面帧当作侧面、侧面帧当作背面，服务端仅校验帧号而接受了错误结果。改为 12 张候选逐帧视角标签，服务端校验数量、人物同一性、四段顺序并取各段中间候选。目标时间窗仅用于采样，实际切点漂移时不据时间强定视角；模型仍可能误判画面。
- 新增 `/api/character-profiles/:id/turnaround/:generationId/reselect` 与已完成任务的“重新选帧拼图（复用原视频）”入口。重选更新当前人物版本基线，同时保留处理期间编辑/停用的条件更新保护；复用本地视频，只重新调用 Chat 和本地后处理。
- #563 真实重选完成并回填 Lucy：近景 2s、正面 6s、侧面 8.708333s、背面 12.208333s。[新拼图](media/character-turnaround/563/sheet.png) 3072×1344，已逐格查看；[核验记录](output/turn563-reselect-proof.json)确认人物参考图与拼图 SHA-256 一致，`character_attach_ok=1`。本轮未提交新的视频生成请求。
- [定向测试](output/character-video-reselect-tests.log) 7/7 通过；最终 `tsc -b` 与五文件 oxlint 通过（0 警告、0 错误）。实际 `localhost:5173` 页面打开人物库，Lucy 详情已显示复用重选按钮，完整参考图链接指向新拼图哈希。重选 API 由真实 #563 调用验证，页面按钮未额外再点一次，避免重复 Chat 调用；音轨未听辨。

## 2026-10-15：新增“视频生成素材三视图”引擎

- 在原有四个生图引擎后追加 `h3-video-turnaround`，默认仍是 GPT；人物详情、图片建档、视频建档共用引擎选择。图片仍先识别建档，源视频仍先抽帧、Chat 识别选帧并合并参考图，再进入所选引擎。新增引擎使用完整人物参考图，按当前 H3 视频绑定生成 15 秒四镜视频，Chat 根据实际候选图片选择近景、全身正面、侧面、背面，再以原分辨率紧贴拼图并提取完整/近景音轨。
- [后处理服务](server/character-video-turnaround.ts)保存人物快照、观察、Chat 原答、选帧与素材关联；视频及全部衍生素材归同一隐藏生成，不进画廊。提交先等上游任务号再查询，并共用原视频 worker 的素材锁；并发、幂等重放、重启接续及失败续跑都复用已有视频。人物回填使用 SQLite 条件更新，处理中修改或停用不会被覆盖。
- 验证：[定向测试](output/character-video-turnaround-tests-utf8.log) **34/34** 通过，覆盖原引擎、人物资料、H3 合同、三处入口、真实服务到本地模拟视频/Chat 上游、四帧和音轨入库、缺视角失败、不重复收费提交、并发合并、幂等与人物修改保护；`tsc -b`、Vite 构建及七个改动代码文件 oxlint 通过（0 警告、0 错误）。
- 实际 Chat 复用已完成的 #561 视频，形成隐藏后处理验收记录 **#562**：选中帧 1/7/14/19（0/3.9375/8.541667/11.8125 秒），[拼图](media/character-turnaround/562/sheet.png) **3072×1344**、四列无间隙，32 个素材均 ready，四秒近景声音成功回填到独立人物“视频素材三视图·功能验收”。未覆盖原人物，本轮未提交任何新的真实视频生成请求；音轨没有进行语言/音色听辨。
- [真实桌面验收](output/playwright/video-turnaround-browser-proof.log) **15 项通过**：原四项与新增项、GPT 默认、三处参数出站、图片默认不额外生成、源视频预处理说明、无视频禁用、选择素材不调用模型、关闭重开恢复失败任务、只续跑后处理、真实拼图和四秒声音、1280×800 无溢出、脚本异常 0。[视频建档截图](output/playwright/video-turnaround-video-entry.png)。提交与恢复按钮采用响应桩防止额外收费，真实后处理输出来自 #562；完整提交链路由隔离集成测试验证。合同见 [人物原型](docs/character-profiles.md) 与 [API](docs/api.md)。

## 2026-10-15：统一 H3 分镜与修复阶段的内容处理口径

- H3 模仿、格式修复、语言修复、人物修复和分镜计划共用 `server/h3-content-policy.ts`，避免后续阶段使用不同的拒答/改写口径。保留成人自愿与未成年人边界，非自愿性行为只改写相关片段；普通成年人外观、轻薄面料、体型、姿态、亲昵与着装打斗不应被自行推断成侵犯行为。
- 允许的内容按当前阶段职责正常规划或修复，保留原设定，明确禁止用空章节、占位符或摘要替代完整结果；分镜仍只输出分镜表，不被共用规则误导成 H3 章节。
- 验证：H3 写手/分镜单测及 AutoDL/人物绑定两组隔离集成测试共 45/45 通过；实际出站请求断言覆盖五个阶段使用同一规则，身份绑定、格式/语言修复及最终提交链路通过；7 个改动代码文件 oxlint 0 警告、0 错误。
- 证据边界：集成测试使用模拟 Chat/视频上游和临时数据库，未调用真实收费模型；实际模型拒答率和截图场景的生成结果尚未实测，提示词规则不能保证外部供应源必定放行。

## 2026-10-14：三视图增加两个 Gemini 引擎

- 按用户最终要求只加入 `gemini-3-pro-image`、`gemini-3.1-flash-image`，不含 preview；保留 GPT 默认项和 Seedream。使用 cn.pptoken.cc 的独立服务端 Key（`TURNAROUND_GEMINI_*`），不修改普通图片绑定。
- 走原生 `/v1beta/models/{model}:generateContent`，参考图 inlineData，固定 `imageConfig:{aspectRatio:"21:9",imageSize:"2K"}`，请求中的其他尺寸不会覆盖；结果取非思考图片、落盘并回填人物原型。失败不重试、不查 Seedream 日志、不改参考图。
- 验证：26 项相关测试通过，覆盖两个 Gemini 模型的请求路径、鉴权、固定参数、字节传递、落盘回填、失败记录及不自动重试；构建、最终类型检查和五文件 lint 通过。真实 1280×720 页面进入长视频 → 更多设置 → 人物原型 → 原型管理，下拉框显示四项、两个 Gemini 均出现；真实服务目录配置齐全。
- 上游证据边界：新 Key 的只读 `/v1beta/models` 返回 200，仅列出 `gemini-3.1-flash-image`，未列出 Pro；单模型元数据 GET 返回 405。此次未调用真实收费生成，Pro 实际可用性与真实出图效果尚未确认。用户给的 ToAPIs 文档是另一套异步接口，不能直接套用；已补充原生参数依据与说明。

## 2026-10-13 — 又一次 Seedream 三视图失败（524）：我的对账第一版漏了「日志迟到」

- 用户在修好之后又试了一次（生成 #496，本机 22:47:19 提交、22:49:25 记失败），报「又失败一次」。查库：`TURNAROUND_ENGINE_UPSTREAM_FAILED`、`上游服务暂时不可用（524）`，新的对账**跑过**了（`meta.turnaround_billing = {"matched":false}`、文案写「查不到这一次的计费记录」）。
- 但对日志复核后真相相反：中继在 **22:49:40** 写下了这一次的计费记录 `202610131447215792248068268d9d6Du3gCtxQ`（`…-260628-2k`、`quota 375000`、`用时 139s`、渠道 39、大小 2268x972），也就是**我们的失败记录比它早 15 秒**。钱又扣了 0.75，三次尝试合计 2.25 个计价单位。
- 这是我的漏洞，不是中继的：第一版 `turnaroundBillingLookupAttempts` 只对传输层断连（`XAI_NETWORK_ERROR`）轮询，对网关 5xx **只查一次**；而 524 的含义恰恰是「网关没等到源站回话」——源站那边的上游还在跑，日志必然晚到（实测 +5 秒与 +15 秒）。于是这一次写下了错误的「查不到」。
- 修复（`server/turnaround-engines.ts`）：把「查几轮」换成显式的计划 `turnaroundBillingLookupPlan(error, elapsedMs)` —— 524/504 一律盯满 `15 轮 × 2 秒 / 总预算 30 秒`（它们本身就意味着网关已经等了很久，不看耗时）；传输层断连与 502 只在这次请求已等了 ≥ 15 秒时才盯满（几秒内失败的 DNS／拒绝连接不可能已经计费，查一次就走，不为此干等 30 秒）；其他 5xx 查一次；上游 4xx（拒稿/鉴权/限流）不查。判断依据从 `status` 改为 `code`，因为上游 4xx 也被映射成 `status: 502`。
- 补充机器可读性（`server/grok.ts`）：上游 5xx 现在在 `AppError.details.upstream_status` 里保留真实状态码（`status` 仍是统一的 502）。这不是为了好看——没有它就无法区分「524/504 源站还在跑」与「500/503 上游自己拒绝」，对账节奏也没法按真实语义分流。`docs/api.md` 已记录该字段。
- 文案收紧：盯满预算仍没等到时不再只说「查不到」，而是 `盯了 30 秒也没等到这一次的计费记录，可能上游真的没出图，也可能日志更晚才写出来`——把「我们盯了多久、边界在哪」写给用户看。
- 验证：`tests/turnaround-billing.test.ts` 增到 10 项（新增 `turnaroundBillingLookupPlan` 分流表，以及一条按 #496 序列写的用例：前 3 次查询返回空数组、第 4 次才出现 `use_time 139` 那条日志，结论必须从「查不到」改成「已计费」）；`tests/turnaround-billing.integration.test.ts` 增到 2 项，第二个用例就是本次回归——mock 中继回 **524**（Cloudflare 文案）且前两次日志查询为空、第三次才给记录，断言失败记录如实保留 `524`、同时写明「已在上游出图并计费 0.75 / request id / 上游用时 139 秒」，且一个「查不到」都不许出现。`npm test` **430 项中 429 通过**，唯一失败仍是既有的、与本次无关的 `tests/local-qwen-image.integration.test.ts:21`（`strength_model 0.1` vs 期望 `0.05`）。`tsc -b`、改动文件 `oxlint` 干净。
- 仍然救不回图：日志只有元数据。目前有三个 request id 可以拿去找中转站售后（成功图是 24 小时签名的 TOS 地址）：`…l2iruiPf`（21:33:09 落库，窗口到 10-14 21:33）、`…FRXf`（21:34:42，到 10-14 21:34）、`…Du3gCtxQ`（22:49:40，到 10-14 22:49）。拿到地址即可下载并按 `media/characters/<sha256>.<ext>` 装回原型 `427ced32-e091-4d74-8333-0960117ec41a`。
- 建议：这一晚 Seedream 连续三次都在 126–139 秒上被网关切断（524/ECONNRESET 各一次、一次两次都算），而同一原型的 GPT 引擎（`gpt-image-2.5-flare`，6 分/张）在 13:28 成功过一次。三视图这条链路目前应优先用 GPT，Seedream 等中转站回复或说明超时策略后再点。

## 2026-10-13 — Sol Loca 三视图：图没回、钱扣了（加长超时 + 计费标签 + 失败自动对账）

- 起因：用户报 `Seedream 5.0 pro：无法连接上游服务，请检查网络或接口地址（ECONNRESET read read ECONNRESET）参考图没有被改动。但是后台说成功了`，并给出 request id `202610131332293138394378268d9d6t9o6FRXf`，问那张三视图能不能重新获取。
- 图救不回来：Seedream 走同步 `POST /v1/images/generations`，没有任务号，也没有按 id 取图的接口（`/v1/tasks/{id}`、`/v1/images/tasks/{id}`、`/v1/image/tasks/{id}`、`/v1/images/{id}`、`/api/v1/...` 全部 `Invalid URL` 或 401），中继（New API）的令牌日志只有元数据、不含响应体与图片地址。中继侧记录证明它**已经出图并计费**：`request_id` 与用户给的逐字一致，`dola-seedream-5-0-pro-260628-2k`、`quota 375000`、`use_time 133s`，完成时刻（本机 21:34:42）比我们的 socket 断掉（21:35:47）早 65 秒。上一次尝试 `202610131331003951442668268d9d6l2iruiPf`（129s）同样如此，两次共 1.5 个计价单位。唯一出路是拿这两个 request id 找中转站售后（成功图是 24 小时签名的 Volcengine TOS 地址，窗口到本机 2026-10-14 21:34）。
- 根因不是「我们的超时太短」：这条链路原先**没有设过超时**，两次失败发生在 128s 与 202s，都在 Node 全局 `fetch` 的 300 秒隐式上限之内；切断发生在网关（Cloudflare/中继）侧，所以不能声称「加长超时就能避免」。
- 加长超时（按用户要求）：新增 `TURNAROUND_SEEDREAM_TIMEOUT_MS`（10 秒–60 分钟，默认 10 分钟）。同时实测出全局 `fetch` 的硬上限：等响应头 **306.9 秒** 抛 `UND_ERR_HEADERS_TIMEOUT`，且没有任何 per-request 参数能抬高它，于是这条长调用改用 undici 自带的 `Agent` + `fetch`（`undici` 提为显式依赖，`GrokClientOptions.fetchImpl` 是新增的传输层注入点，其他调用方一律不变）；拿不到 undici 时退回全局 `fetch`，上限仍是 300 秒。GPT 链路 `timeoutMs = 0`，失败时机保持原样。
- 超时不再被说成「无法连接」：`describeFetchFailure` 原来只认 `AbortError`，而 `AbortSignal.timeout()` 抛的是 `TimeoutError`，于是超时被写成「无法连接上游服务，请检查网络或接口地址」——把人往错误方向引。现在超时单独成一类文案「等待上游响应超时，本机已放弃本次请求」，`UND_ERR_HEADERS_TIMEOUT` / `UND_ERR_BODY_TIMEOUT` 也不再只报内部常量。
- 计费标签改正：`seedream-5-pro` 的 `cost` 从 `约 ¥0.4–0.5/次` 改为 `约 ¥0.75/次（2K 档）`。中继按尺寸映射档位：`2268x972 → …-260628-2k`，每次 0.75（quota 375000）；`1565x671 →` 基础档，每次 0.5（quota 250000）。代码里「固定预扣费与尺寸无关」的注释是错的，已按日志改正，`.env.example` 与文档同步。
- 失败自动对账（本次核心）：Seedream 失败后读中继令牌日志 `GET {base}/api/log/token?key=…`。这个接口必须**同时**带 `?key=` 与 `Authorization: Bearer`（只给一个都是 401 `{"message":"Token not provided"}`），而且忽略 `p/page/type/id/request_id` 等一切过滤参数、永远返回该令牌整份日志。认领判据不是「取最新一条」，而是日志里 `created_at - use_time`（中继开始调用上游的时刻）离本次发起最近且相差 ≤ 45 秒——实测两次失败相隔 85–93 秒，45 秒容差既能认领自己那条，也不会把紧邻一次尝试的扣费算到这一次头上（这一点是被真实日志验证出来的：两个 id 各归各的）；另加进程内「已认领 `request_id` 不复用」，并把 `use_time` 缺失（0）的日志降级为弱匹配。查询节奏：传输层断连 5 轮（总预算 10 秒，因为日志写在上游完成之后，实测有晚 5 秒的情况）、网关 5xx 查 1 轮、4xx 拒稿不查。结论写进错误文案（`已在上游出图并计费 0.75，request id …，用时 133s` / `查不到这一次的计费记录…`），结构化结论落 `meta.turnaround_billing`（`{matched, request_id, model, quota, billed_units, use_time_seconds, logged_at, summary}`）。它是对象，**故意不进** `SLIM_META_SCALAR_KEYS`：面向用户的部分已经在 `error_message` 里，完整结论只在 `GET /api/generations/:id` 的完整载荷里可见。对账全程不抛错、不改写原始错误码，最坏只是把失败记录晚写最多 10 秒。
- 验证：新增 `tests/turnaround-billing.test.ts` 9 项（接口合同含 401/404/非数组/非法 JSON/端口无人听的兜底、匹配与认领规则、两条端到端——读走请求体后掐断连接、以及只收不回时 1.5 秒本机超时生效且请求体在换传输层后逐字未变）与 `tests/turnaround-billing.integration.test.ts` 1 项（mock 中继 + 真子进程 server + 真 SQLite：生成记录与失败 asset 的 `error_message` 都写明「已在上游出图并计费 0.75」与 request id，`meta.turnaround_billing` 落库，`meta.upstream_request` 记 Seedream 与真实模型，`media/` 除 `characters/` 外无产物，原型参考图未改动），`tests/turnaround-engines.test.ts` 增到 8 项（计费标签、超时默认值与钳制、GPT 不额外设限）；`npm test` **428** 项中 427 通过，唯一失败是既有的、与本次无关的 `tests/local-qwen-image.integration.test.ts:21`（源码 `strength_model: 0.1` 与测试期望 `0.05` 不一致，两个文件最后修改时间都是 2026-10-11，未动）；`tsc -b`、`npm run build`、改动文件 `oxlint` 干净。真实日志零成本复核（`scripts/seedream-log-audit.mjs` 读同一接口）：`#494 → …l2iruiPf`（129s）、`#495 → …FRXf`（133s、quota 375000）。另实测 `Agent({headersTimeout:1500})` 在 2.0 秒按上限失败、`headersTimeout:20000` 在 2.5 秒收到 200。
- 边界：对账只在进程存活期间记住「已认领」，重启后不重复认领历史日志。图片本身仍救不回来；中转站若给出签名地址，需要另行下载并按 `media/characters/<sha256>.<ext>` 装回 Sol Loca（原型 `427ced32-e091-4d74-8333-0960117ec41a`）的参考图。自动重试仍然关闭：日志只在上游完成后才出现，拿它当「重试前先确认没扣费」的闸门来不及，而盲目重试就是再扣一次。

## 2026-10-13：图推结果一键生成分镜图

- 图推提示词结果增加“生成分镜图”。根据生成时镜头表逐格编排关键帧，编辑后的正文提供优先视觉要求，整板左到右、上到下排列；按实际镜头数使用1列/2列/3列，余格留空。多个上传参考在浏览器合成带Reference编号的索引板，全部入参，沿用已验证的单参考multipart合同。
- 按用户指定固定使用`gpt-image-2.5-flare`和已配置供应源`gpt-image-2【6分/张】`，每次n=1、4K 3840×2160、16:9整板、关闭自动优化；复用现有独立图片引擎，普通图片绑定不变。新增`POST /api/storyboard/image`返回标准图片任务，成功/失败均入历史、出图下载落盘，记录镜头/参考数量和供应源/模型。API、指南与验收清单同步更新。
- 前端显示生成状态、图片预览、原图入口及画廊任务号；生成中锁定输入，可关闭并重新打开弹窗。提交重试复用幂等键；查询失败后续查已创建任务，不重新收费提交。空正文不能出图，清除/重新分析重置相关结果。
- 验证：最终前端构建通过；针对分镜与原有GPT生成/编辑链路的两项后端集成通过（临时DB、模拟上游），覆盖非法/缺失输入、缺少账户、固定账户鉴权/模型/4K/n=1、参考字节、原图落盘、幂等不重复出站、失败记录与主绑定不变；定向oxlint五文件0警告0错误。实际1600×1000桌面10项分镜检查＋15项原有图推回归通过，新增检查包含两张源图真实合成1024×552索引板、编辑要求和计划动作、提交重试、关闭重开、查询续查、预览与空正文禁用，运行异常0。[验收脚本](output/playwright/verify-storyboard-image.txt)、[结果区截图](output/playwright/storyboard-image-ui.png)。
- 证据边界：真实六分账户只读确认配置可用，未触发实际付费图片/视频生成。桌面返回图为已有测试参考图片、不是flare生成的分镜作品；实际分镜排版与身份一致性尚未验收。外部文档访问失败后保持现有单参考编辑协议，没有新增未经验证的多文件格式。

## 2026-10-13：视觉技法底稿直接进入图推弹窗

- 用户要求继续优化后，将原稿语法做成6套可选底稿＋按图自动构思：AE/MG图形包装（默认）、zine/halftone复印拼贴、TouchDesigner黑白分形、C4D流体膜面、UI/FUI追踪、实拍蜡笔手绘。选择旁解释具体机制；只在已有theme/instruction中补充名称与执行描述，不新增API字段或固定生成模型。自定义文字保持不变，出站置于底稿前并明确优先；加载期间禁用技法选择。
- 1600×1000桌面15项交互检查通过，覆盖默认MG、7选项与说明切换、要求保留/出站优先、上传、失败重试、编辑后复制/填入等；这一组恢复场景使用代表性拦截响应，无收费生成。
- 另从真实前端上传同一参考图，创作方向/要求留空，使用默认MG底稿，实际Chat返回“平行线带对角展开→斜切色块遮罩→前中后景错速滑移→聚拢成版”，不再只有浮动/旋转/辉光；显示正文与真实响应一致，每段动作都在正文，总时长15秒，运行异常0。这次未拦截Chat响应，也未生成视频，最终画面表现仍未实测。[字段界面](output/playwright/image-prompt-techniques-fields.png)、[正文](output/playwright/image-prompt-techniques-live.png)、[验收脚本](output/playwright/verify-image-prompt-techniques-live.txt)。
- 最终前端构建通过，定向oxlint三文件0警告0错误；服务端32项通过的证据仍有效（本步只新增客户端底稿组合与选择控件）。此前入口验收脚本用精确文本未考虑参考图数量标记，已按实际可访问名称修正并重跑通过。指南、API与桌面验收清单同步更新。

## 2026-10-13：保留视觉技法并把动作合入图推正文

- 用户反馈提示词仍普通。重新按视觉机制拆解原稿，保留zine、halftone、Motion Graphics、套色偏移、原画切片、TouchDesigner等有效术语，并展开图层/对象、起始形态、路径/触发、终态与合成关系。12组词汇及不用术语时的写法见[图推指南](docs/image-prompt-guide.md)。
- 实际Chat样本发现：关键词扩展后，模型仍会把动作放在辅助shots里，而raw.prompt仅约200字风格概述。现改为模型输出视觉总述＋完整镜头动作，服务端校验时长后确定性合成可复制prompt，逐段包含运镜、动作、起终状态、声音与衔接；时间轴不再依赖模型在正文里重复一次。连续形变允许shots作为同一镜头的时间段，不强制切镜。
- 使用本地现有Chat绑定和[同一参考图](src/assets/hero.png)实测3组输入（zine、TouchDesigner、无方向）：[原版本](output/playwright/image-prompt-quality-before.json)、[最终版本](output/playwright/image-prompt-quality-after.json)。初次候选仍缺完整正文，单独保存在[候选1](output/playwright/image-prompt-quality-candidate-1.json)，未当作最终验证。最终zine包含纸片错峰滑开、阴影密点/亮部疏点与紫色色版扣齐；TouchDesigner包含低频驱动、X形/放射线变化及连续恢复循环。
- 真实桌面1600×1000上传 → 真实API → 当前grok-4.7-latest → 显示正文链路通过，未拦截模型响应，显示内容与服务返回一致，总时长15秒，JavaScript运行异常0；[脚本](output/playwright/verify-image-prompt-quality-live.txt)、[正文截图](output/playwright/image-prompt-quality-live.png)。接口32/32通过，新增断言每个动作、终态与分段声音都出现在最终prompt；定向oxlint 0警告0错误。未改变UI控件/API字段、供应源或能力绑定。
- 质量边界：共10次真实Chat调用（基线3、候选1三次、最终3、真实UI一次），未生成视频。无方向的几何图仍偏向浮动/旋转/发光，不能宣称自动创意或最终成片已改善；明确指定视觉语法的样本更具体。关键词不是已证明的视频模型固定开关。

## 2026-10-12：图推提示词替代创建剧情

- 根据 [promat.txt](promat.txt) 提炼“目标、主体锁定、视觉语言、时间轴、声音、禁止项”六要素，覆盖广告、PV/MV、片头、UI与生活创意；减少效果堆砌、过载动作与无依据品牌/文字，指南见 [image-prompt-guide.md](docs/image-prompt-guide.md)。
- 图推弹窗移除多故事方案与导演改写步骤，改为参考图＋创作方向/要求＋时长/画幅 → 单份可编辑视频提示词。复制/填入使用编辑后的正文；填入切视频、同步参数、关闭自动优化，参考图需在生成区另行选择。生成期间锁定输入，失败保留输入和已有结果可重试。
- `/api/storyboard/analyze` 与 `analyze_storyboard` Agent工具更新为新合同；默认15秒16:9，校验1–15整数秒、允许画幅、连续镜号、非空提示词与精确总时长。时间码按十分之一秒重算，拒绝舍入后的零时长。保留明确换场的模型状态计划；独立导演API继续原有状态/正文修复。API、架构、测试与Agent能力文档同步更新。
- 验证：前端构建通过；最终服务端集成＋Agent集成46/46通过，Chat协议15/15通过；oxlint无错误（仓库现有警告保留）。实际桌面前端1600×1000的12项交互检查通过，覆盖上传、参数出站、加载锁定、失败重试、时间轴、编辑后复制、空正文禁用、失败保留编辑、填入参数及关闭优化，页面异常0。Windows剪贴板CRLF换行规范化后正文一致。脚本：[verify-image-prompt.txt](output/playwright/verify-image-prompt.txt)，截图：[结果界面](output/playwright/image-prompt-result.png)。
- 证据边界：桌面交互采用拦截的代表性模型响应，服务端集成采用隔离模拟上游；未触发真实Chat/媒体收费生成，未修改真实供应源、绑定或历史记录。真实模型的创作质量尚未实测。

## 2026-10-11：首页输出参数重叠修复

- 用户截图指出侧栏的电影质感、插帧与比例文字重叠。首页仍沿用旧浮动工具条的单行 `inline-flex` / `display: contents`，后处理标签被压缩到约 35px；首页同时复用详情样式，需要明确首页规则优先级。
- 输出参数改为两行网格：第一行分辨率 / 时长 / 比例，第二行电影质感 / 插帧。使用现有样式、控件与状态；分辨率组选项可分配列宽，后处理选项独立占格。时长输入组不再误套用分辨率按钮的强制网格。
- 验证：`npm run build` 通过；真实应用在 1366 / 1600 / 1910px 桌面宽度下所有输出控件无重叠或越界，两个后处理选项宽度分别为 152.5 / 184.5 / 192.5px。实测复选框切换、时长输入与比例菜单有效，图片模式与视频详情 #452 布局无重叠或越界，页面异常 0。证据：[修复后生成栏](output/playwright/output-controls-fixed.png)。未提交生成请求。

## 2026-10-11：详情页优化报告不再撑满视频画布

- 截图问题在真实记录 #452 上复现：完整 `optimize_warning` 直接拼入画布浮层，20 个镜头的重复时长告警把卡片撑到遮住视频；该字段还包含已执行的修复记录，不能统一称为「格式校验未通过」。
- 画布只显示简短提示；完整优化告警与官方 H3 回退原因放到右侧默认收起的「优化详情」，展开后报告最高 240px、内部滚动。轮询通知也只显示简短说明与详情位置。
- 验证：`npm run build` 通过；真实前后端 #452、1910×947 浏览器检查通过，卡片高 190.30px，展开报告不改变卡片高度，完整 2,136 字报告可滚动，视频可播放（15.08 秒），页面异常 0。证据：[修复后详情](output/playwright/optimize-notice-fixed.png)。
- 范围：此次修复展示，不改后端镜头重排与校验；20 镜 / 15 秒导致每镜 0.75 秒低于当前 0.8 秒下限的优化问题仍存在。

## 2026-10-11：图片默认不优化提示词，视频维持默认优化

- 用户要求：图片生成默认不勾「优化提示词」（提示词原样送去出图），视频保持默认优化。
- `Composer` 新增 `defaultOptimizePrompt(type)`：`video` 为 `true`，其余为 `false`。`optimizePrompt` 初值改为按 `defaultType` 取；手动切换输出类型（首页的类型按钮、详情页的图片/视频分段控件）与「选中素材自动切换类型」都按新类型重新取默认值，用户随后仍可手动勾选覆盖这一次提交。
- 失败图片的重放回退值从 `?? true` 改为 `?? defaultOptimizePrompt('image')`：记录里确实保存过 `optimize_prompt` 时仍按保存值回放，没有保存值时图片按新的默认（不优化）。视频重放路径不受影响，仍默认优化。
- 验证：`tsc -b`、`vite build`、oxlint 0 error；后端两个集成套件 34/34 通过。真实页面（1600×1000，`scripts/verify-optimize-defaults.mjs`，8/8 通过）：首页默认图片且「优化」未勾选 → 切视频自动勾选 → 切回图片仍未勾选；详情页 #436（默认图片）未勾选，切视频勾选、切图片取消。证据：[详情页图片默认不优化](output/playwright/optimize-default-detail.png)、[首页合成器](output/playwright/optimize-default-home.png)。

## 2026-10-11：归档记录照常生成编辑（去掉「先恢复」这道闸）

- 用户报告：归档记录上继续生成时只拿到「该记录已归档，请先恢复后再继续生成」，而恢复之后仍然不能生成——归档本来就不是编辑锁。根因有两处：服务端 `resolveGenerationId` 对 `archived_at` 非空直接抛 409 `GENERATION_ARCHIVED`；前端 `DetailView.handleArchive` 两个方向都走 `onArchived()`，于是「恢复」把用户弹回画廊，详情页连同刚填的参数一起消失，看起来就像恢复没生效。
- 服务端：`resolveGenerationId` 改为在带 `generation_id` 的生成请求上调用 `restoreArchivedGeneration()` 自动恢复（清空 `archived_at`）后继续；该错误码从「继续生成」路径彻底移除。归档视图 `GET /api/generations?archived=true` 改为按 `archived_at` 倒序，刚归档的记录排在最前。
- 前端：`DetailView` 新增 `onRestored`，恢复成功时详情页留在原地并提示「已恢复，可继续生成」，归档则照旧关闭；记录已归档时显示「已归档」状态条（说明它不在画廊里、继续生成会自动恢复，并给一个「立即恢复」按钮），合成器不作任何限制。
- 验证：`tests/server.integration.test.ts` 的归档用例内加断言——归档后带 `generation_id` 提交返回 202、`archived_at` 被清空、归档列表归零、活跃列表 +1；该套件 31/31 通过。`tsc -b`、`vite build`、oxlint（0 error）通过。
- 真实页面（1600×1000，`http://127.0.0.1:5173` + 真后端，`scripts/verify-archive-restore-flow.mjs`，12/12 通过）：归档记录 436 在归档视图首位可打开 → 显示「已归档」状态条与「立即恢复」→ **归档状态下合成器主按钮可用**，可照常提交 → 点恢复后状态条消失、详情页留在原地、服务端 `archived_at` 为 `null`，控制台 0 报错。证据：[归档详情](output/playwright/archived-detail.png)、[恢复后详情](output/playwright/restored-detail.png)。脚本结束时把记录的归档状态还原，可重复运行。
- 消费：本次未提交真实收费生成（验证用隔离 mock 上游与既有本地记录），只改了归档标志位，未删除任何记录或素材。

## 2026-10-11：三视图固定双引擎，与普通图片绑定解耦

- 修正此前把第一个选项实现为「当前图片绑定」的偏差。目录仅保留两个固定选项，顺序为 `gpt-image-2【6分/张】 / gpt-image-2.5-flare`、`Seedream 5.0 pro`；默认 GPT。移除绑定项和自定义第三项，保留缺配置原因与禁用状态。
- GPT 从指定名称的现有账户读取服务端地址和 Key，模型固定 `gpt-image-2.5-flare`，复用 multipart 参考图编辑；Seedream 保持独立环境变量和参考图生成合同。两条路径均不读取或修改普通图片绑定。GPT 账单元数据记录实际账户 id、端点和模型；两个引擎都记录 `turnaround_engine`，API 不返回凭据。
- 手动三视图和图片/视频建档后的自动三视图统一经过固定引擎解析；自动三视图默认 GPT。未配置、未知或非法选项在生成记录创建和上游调用前拦下。说明已同步到 API、人物原型、架构、数据模型与环境变量示例。
- 验证：引擎目录 / OpenAI 图片与三视图回填 / 视频图片建档专项 15/15 通过，包含普通图片绑定到其他账户再改绑免 Key 本机 Qwen 后，目录完全不变且 GPT 与 Seedream 各自调用成功，普通图片绑定的 mock 收到 0 次调用；缺 GPT 账户前置拒绝、旧绑定项和自定义 id 拒绝、凭据不泄漏。`npm run build` 通过。
- 实际 1440×1000 页面 `http://127.0.0.1:5173/#/long-video` → 更多设置 → 人物原型 → 原型管理：下拉框显示指定顺序的两个选项，默认值 `gpt-image-2.5-flare`，GPT 和 Seedream 均可用，「生成三视图」可点击。此次真实页面仅验证选择与显示，未触发收费生成；出站与回填使用隔离 mock 上游、真后端和临时数据库验证。

## 2026-10-11：Qwen 超时中止修复与既有结果恢复

- 用户报告「资源生成失败 / The operation was aborted」：定位到资产 1388（记录 436 的第 9 个版本）。ComfyUI 任务 `bd5cf7e0-bc75-4cd7-8bd3-ca0ad3453162` 于 10:37:32.481 UTC 开始、10:58:08.814 UTC 成功，耗时 20 分 36 秒；GrokMaker 每张 20 分钟等待上限先行中止，模型执行并未失败。
- `server/local-qwen-image.ts` 将每张等待上限增至 40 分钟；总等待超时转换为 `LOCAL_QWEN_GENERATION_TIMEOUT`（504），带已提交的任务 ID，说明 ComfyUI 可能仍在执行并避免重复提交。保留当前其他会话正在调整的 TE / LoRA 配置。
- 既有结果恢复：核对失败资产提示词与上述 ComfyUI 历史输入完全一致、输出成功且仅 1 张；条件更新该失败资产原本为空的 `remote_url` / `request_id`，使用既有 `/api/generations/436/refresh` 定向重新下载。资产 1388 恢复为 ready，记录 436 为 completed；本地文件 2,060,289 字节，HTTP 200。未重新提交生成、未改动其他资产。
- 验证：新增超时回归用例，压缩总等待时间后断言结构化错误、40 分钟提示、保留任务 ID 且只提交一次；连同既有供应源 HTTP 生成/落盘测试按名称执行 2/2 通过。模拟目录支持同类节点多个模型选项；原始图参数用例未运行，因为其他会话的调参已改变该固定图。`npm run build` 通过。实际 1440×1000 页面进入记录 436、选择第 9 个版本，显示「已完成 / 9/9」且下载链接指向已恢复的本地资产。

## 2026-10-11：Qwen TE-Speed 阈值减半试调

- 用户反馈图片毛躁，将 GrokMaker Qwen 供应源提交图中的 `reuse_threshold` 从 `0.06` 改为 `0.03`，其他参数不变。
- 验证：直接调用工作流构建函数，断言 TE 节点的阈值为 `0.03` 并核对其余输入；确认现有后端 `tsx watch` 进程运行。画质效果等待新生成对比，未宣称已改善。

## 2026-10-11：本机 Qwen Image 2.1 工作流供应源

- 根据用户提供的 `D:\Download\qwen21_00007_.json`，新增 `local://qwen-image-2.1` / `qwen-image-2.1-local` 本机图片供应源，与 z-image 一样免 Key。设置页增加预置，资源探测读取运行中 ComfyUI 的节点目录和模型选项；绑定仅允许图片且必须匹配本机模型，生成请求不能覆盖为其他模型。
- `server/local-qwen-image.ts` 保留原图的 GGUF UNet、Qwen3VL 编码器、VAE、固定 LoRA（0.05）和 TE-Speed 参数，以及 8 步 / CFG 1 / Euler / simple。提示词由请求提供，每张随机 seed；按比例映射尺寸，3:2 沿用 1248×832。原始工作流中的示例提示词未写入代码。
- 复用已运行的 ComfyUI（默认 127.0.0.1:8188，服务端 `QWEN_IMAGE_COMFY_URL` 可覆盖）：提交 prompt → 轮询该任务 history → 获取 SaveImage 输出 → GrokMaker 落盘并记录本地资产与供应源元数据。多张顺序提交；仅文生图，不增加自定义 LoRA 控件。HTTP 单次超时 20 秒，每张等待上限 20 分钟；不会全局 interrupt ComfyUI 的其他任务。
- 验证：Qwen / z-image / adapters 专项 57/57 通过，覆盖免 Key 创建和探测、缺失节点、绑定限制、模型覆盖限制、不同 seed、多资产落盘及字节一致、编辑拒绝、ComfyUI 执行错误；`npm run build` 通过；7 个改动源码/测试 lint 0 errors，保留 SettingsView 原有 retry 回调依赖 warning。
- 真实 GrokMaker 页面（1440×1000）已通过预置添加免 Key 供应源，并实测本机 ComfyUI 资源探测显示「已就绪」；图片选源自动填入 `qwen-image-2.1-local`，模型目录显示 1 个图片模型。已添加并保留该供应源，当前图片绑定仍为原设置，页面停在 Qwen 绑定草稿便于用户选择保存。
- 验证边界：生成队列和落盘链路用模拟 ComfyUI + 真服务子进程 + SQLite 验证；未提交真实 GPU 图片生成，因此不宣称模型推理与最终出图质量已验收。资源探测、节点契约及编码器无参考图的调用方式已从本机 ComfyUI 核对。

## 2026-10-11：失败/告警全部改成右上角通知（Ant Design Notification）

- 用户反馈「警告、报错放在那个位置，鬼才看到」：失败信息原来散在三处不在视线里的地方——画廊顶栏与工具栏之间的 `.banner-error`（在文档流里，被工具栏/右侧生成栏挤住，滚走就没了）、Agent/视频反推面板头部下面那条 12px 小条、以及 composer 底部和详情页预览区下方那行一次性小字。生成失败、保存失败、抽帧失败都只有一句小字，且会和「生成中 35%」这类状态提示抢同一行。
- 按 https://antdv.com/components/notification 的语义新增独立通知栈：`src/notifications.ts`（无组件的 store：`notification.open/success/info/warning/error/destroy`，参数 `message/description/type/duration/key/placement/onClick/btn/className`）+ `src/NotificationHost.tsx`（`useSyncExternalStore` 订阅，固定四角定位，`z-index: 2000` 盖过所有面板）+ `src/notifications.css`。宿主挂在 `main.tsx` 里 `<App/>` 之外，所以切换画廊/详情/长视频/接口配置都不会把通知卸载。
- 行为约定：`key` 复用即原地更新（同一失败每 3 秒轮询一次也不会叠卡片），每角最多 3 条（超出的丢最旧），悬停暂停自动关闭计时，`notify.error` 默认 `duration: 0` 常驻直到手动关闭/修复；`placement` 缺省 `topRight`。`reportFailure(err, { key, action })` 负责把「哪个操作失败」写进标题（如「加载历史记录失败」），原文错误进描述，可恢复的操作配 `btn: { label: '重试' }`（重试闭包经 ref 取最新实现，避免闭包过期）。
- 迁移范围：画廊加载/详情加载/存储统计/清理（App.tsx）、接口配置的读配置/存供应源/存绑定/删供应源/切端点/测绑定与模型/测供应源（SettingsView，重试按钮按失败操作分发，删除与切端点退化成重新读配置）、Agent 与视频反推的会话加载/新建/删除/单轮执行/取消/上传（AgentPanel、VideoChatPanel）、详情页的重新下载/2K 提升/复制/归档/删除资源（DetailView）、composer 的生成失败与参考视频抽帧失败（Composer）。**保留内联的只有和输入控件绑定的即时校验**（表单字段、粘贴/文件类型、LoRA 路径、处理中的资源不能删除），因为要一边看输入一边改。
- 顺带修掉两个和本次相关的问题：后端探活每 30 秒失败一次会反复弹同一个错误（改为只在「由好变坏」时通知一次，恢复后撤掉常驻卡片）；提示词优化告警的期初播种（`seenWarnings`）在「`items` 先空、随后异步落地」时会走到第二个 effect，banner 时代因为普通 state 看不出区别，改成通知后会变成每次刷新都播报历史告警（改为「第一次拿到非空列表才播种」）。清理了 `.banner-error/.banner-notice/.agent-banner*/.detail-action-message` 等已无引用的 CSS。
- 自测又抓出一个自己写的真 bug：`notification.destroy(idOrKey)` 原来只按内部 id（`gm-notice-N`）匹配，而所有调用点传的都是 `key`，于是「重试成功后撤回常驻错误」这类清理**全部是空操作**——卡片会一直留到用户手关。是按时间轴观察「后端掉线 30 秒后探活恢复，健康指示灯已变正常但卡片仍在」发现的，改为 id 与 key 都能命中（`find()`）。修复后同样场景卡片在恢复的那一次探活就被撤掉；`scripts/notification-app-check.mjs` 里「恢复后卡片归零」也由 2 变 0。
- 验证：`tsc -b`、oxlint（0 error）、`npm run build` 通过。真实浏览器 + 真实服务：`scripts/notification-app-check.mjs` 拦截 `/api/generations`、`/api/settings` 返回 500，确认通知出现在右上角固定层（`role="alert"`、在视口 16px 内、文档流里没有 banner）、「重试」按钮真的重新发请求且卡片不重建、切到接口配置页后失败通知仍在、恢复后自动消失；`scripts/notification-backend-check.mjs` 把探活打到失败再放开，确认只在掉线时报一次、恢复后撤掉。另用临时夹具页覆盖四类通知、同 key 去重、每角 3 条上限、悬停暂停计时与 420px 窄视口不产生横向溢出，新开页面实测 0 条通知。证据：[真实应用失败态](output/playwright/notification-app-gallery.png)、[接口配置失败](output/playwright/notification-app-settings.png)、[四类通知样式](output/playwright/notification-error.png)、[窄视口](output/playwright/notification-narrow.png)、[应用检查记录](output/playwright/notification-app-check.json)、[掉线恢复记录](output/playwright/notification-backend-check.json)。
- 边界：这次没引入 antd 依赖（React 19 + 460KB 包体换一条通知栈不划算），而是自实现同一套 API/交互语义；因此 antd 特有的 `notification.useNotification()` 上下文用法、`rtl`、`closeIcon` 自定义等未实现。桌面 Web 才验收过，窄视口只做了「不横向溢出」检查，没有做移动端适配。

## 2026-10-11：上游 Chat 观察窗（流式正文 + 实时 tok/s）

- 用户看到「Chat H3 模仿未通过：上游请求失败（400）：request (9913 tokens) exceeds the available context size (8192 tokens)」，但界面上拿不到任何上游细节：提示词优化链路上的 14 个调用点原先全部是一次性 `chatComplete`，上游 `usage` 被直接丢弃，隐藏思考不可见，出错只剩一句清洗后的中文。
- 新增服务端观测中枢 `server/chat-monitor.ts` 与共享契约 `shared/chat-monitor.ts`：内存环形缓冲最近 30 次调用，登记标签、供应源、线格式、`max_tokens`、温度、system/user 字数与首尾预览、图片数；三条接口 `GET /api/chat-monitor/calls`、`GET /api/chat-monitor/calls/:id/content`、`GET /api/chat-monitor/stream`（SSE：`init`/`call`/`delta`/`content` + 15 秒心跳）。
- 提示词优化改为流式优先：`server/grok.ts` 新增 `chatCompleteStream`，按**响应内容**判定是 SSE 还是整包 JSON——网关忽略 `stream: true` 时不多花一次请求，整包被当成一次增量；只有协议层失败（无法解析的帧、声称流式却没有任何帧）才回退整包重试一次，HTTP 层拒绝（如上游 400 上下文超限）直接上报，不重试、不重复计费。`CHAT_MONITOR_STREAM=0|false|off|no` 整体退回整包。
- tok/s 优先用上游 usage（`chat_completions` 带 `stream_options.include_usage`，Anthropic 的 `message_start`/`message_delta`，Responses 的 `completed`）除以「末段 − 首段」的实测耗时；没有 usage 时按 `estimateChatTokens`（CJK 1 字≈1 token，其余 4 字符≈1 token）估算并在界面标「估算」，进行中是 4 秒滑窗。「隐藏思考」单独计 `reasoning_content`/`thinking_delta` 字数——它与正文抢同一份 `max_tokens`，是「预算被思考吃掉」和「模型拒答」的分界。
- 前端 `src/components/ChatMonitorPanel.tsx` + CSS：全局可拖动浮窗（位置与折叠状态存 localStorage），逐字追加经 requestAnimationFrame 合并，历史条可回看旧调用，请求预览可展开 system/user 首尾，四处页面分支（画廊/详情/长视频/接口配置）都挂载。
- 过程中修掉三个自身缺陷：非流式与回退路径没有把整包正文与 usage 喂给观察窗（浮窗显示 0 字）；`streamed` 只在结束时置位，导致整段生成期间显示「整包」（改为 `ChatStreamEvent.stream-start`，一探测到首个 SSE 帧就上报）；`deltaCount` 依赖服务端阶段事件刷新，逐字过程恒为 0（改为前端自己数增量帧）。
- 验证：新增 `tests/chat-monitor.integration.test.ts`（mock 网关复刻本机 llama.cpp 的真实行为：真 SSE 帧、首个 role 块 `content: null`、思考走 `delta.reasoning_content`、`usage` 只在末帧、`[DONE]` 收尾），覆盖流式四类帧、运行中就置位的 `streamed`、精确 usage 与 tok/s 字段、忽略 `stream` 只回 JSON 时只花一次请求、上游 400 原文进快照、`CHAT_MONITOR_STREAM=0` 整包路径仍完整记录。真机 1440×1000 + 真服务 + 本机 Bonsai（`http://127.0.0.1:8080/v1`，`Ternary-Bonsai-2-27B`）实测：807 字正文 / 172 个增量、prompt 348 / completion 423、**50.3 tok/s**、首字 12.9 秒、隐藏思考 1147 字、`finish_reason=stop`；生成中的截图确认实时 51.2 tok/s、「流式」标记与逐字正文。全程零付费（本机模型）。证据：[生成中](output/playwright/chat-monitor-live.png)、[完成后](output/playwright/chat-monitor-streaming.png)。
- 顺带修正两处与本次功能无关的陈旧断言（两者都先证明是模块内既有失败）：`tests/h3-chat-truncation.integration.test.ts` 按提示词文本筛选调用，会把同样携带剧本的「H3 分镜计划」算成一次模仿重试（分镜计划上线时该断言没跟着改），改为按 H3 写作合同筛选；`tests/long-video.test.ts` 期望 44 秒成片 `44*24` 帧，而后处理默认早已是 48fps（实测 `fps: 48 / seconds: 44 / frames: 2112`，时间轴没有翻倍），改为 `44*48` 并补 `fps` 断言。
- 边界：观察窗接口没有鉴权且会返回原始提示词文本，这只有在服务默认绑定 `127.0.0.1` 的前提下才可接受（已写进 `docs/api.md` 与 `docs/architecture.md`）。用 35159 字的超长提示词打本机 Bonsai 仍然成功，说明它现在的上下文早已不是 8192，上游 400 的画面目前只能由 mock 网关覆盖，真实网关下的超限形态尚未复现。

## 2026-10-10：H3 仿写按镜内表演耗时排镜

- 用户提供的 10 秒古墓稿分成八个 1.25 秒镜头：时间戳满足现有 0.8 秒格式下限，却塞入挂水晶/拨扣/端详/收手、符文渐亮、开口等待、环绕/抽手/转身/迈步。旧动作预算主要检查打斗，合法切点因此绕过重编。
- 分镜、写手和既有一次性预算修复共用画面时间规则：先估操作、转身、渐变、等待、对白和读结果的时间，顺序动作相加，真正并行动作可共用；禁止机械均分，10 秒非打斗通常先考虑 2–4 镜，快切/打斗不套固定镜数。写手仅补可见细节，不能扩写出新增表演阶段；用户固定镜头/台词仍保留，先减少模型自加覆盖与修饰。
- 新增非打斗及对白的保守启发式告警，检查明确先后阶段、短镜的渐变/完整环绕/等待过程、实际 `<d>` 台词长度；外观描述和并行声响不计作动作。命中复用一次既有重编，残留问题按原合同告警放行；不宣称关键词能精确预测表演或保证成片。
- 验证：四份专项 62/62 通过，服务端类型检查通过，九个改动源码/测试 lint 0 告警、0 错误。模拟 Chat/AutoDL + 真服务子进程/SQLite 验证计划→首稿→一次非打斗预算重编→仅一次视频 create，校正稿同时进入请求与素材记录。本轮未调用真实付费模型或生成视频，真实提示词输出及成片节奏尚未验收。

## 2026-10-10：可跨长视频复用的场景库

- 新增 `scene_profiles` 持久库及增删改查接口，保存名称、固定描述和可选参考图。图片复用现有哈希素材存储，不创建生成账单；删除库记录保留文件。
- 长视频顶栏增加「场景库」，「人物与场景」可保存推导设定或从库选用，旧计划也列出片段使用的地点标识。选用时复制本片快照，库中更新/删除不回写；制作开始后锁定，整条重做与分支保留快照。
- 场景图片真正进入该段参考数组，正文写入准确 `<Picture N>` 环境编号。连续承接保留真实末帧并替换可选场景锚点，环境最多两张，仍可同时使用七张人物参考。模型/手工计划不能直接注入库素材快照。
- 验证：相关专项 18/18、原场景承接/重做/人物声音专项 3/3 通过，前后端类型及生产构建通过，lint 0错误（保留原草稿同步 Hook 依赖告警）。真实应用使用隔离 SQLite 和本地不可联网视频绑定，完成空库→上传建档→两任务选用→修改隔离→取消/确认删除→刷新仍保留快照；无页面错误、无付费请求、未修改生产库。证据：[浏览器记录](output/playwright/scene-library-evidence.json)、[场景库](output/playwright/scene-library-list.png)、[选入任务](output/playwright/scene-library-bound.png)。

## 2026-10-10：长视频工作区收敛

- 按用户「越来越复杂」反馈移除常驻任务侧栏与右侧分段栏：顶栏切换任务，横向导航选片段；制作与人物/场景设定分开显示。新建页只默认展开故事、时长、画幅；时间线、抽帧、衔接预览、剪辑与高级参数按需展开。
- 人物推导文字直接用于每段提交，不再要求先建档；同名用户原型优先。跨地点片段同时带入起始与结尾场景设定。恢复已接受片段的人工放行入口；非法时长禁止提交；轮询保留输入，切换可取消放弃草稿。
- 验证：人物/场景、素材归属与分镜专项 15/15 通过，前后端类型检查与生产构建通过。真实待审任务、旧任务、成片、新建页与两种代表性计划/恢复数据的浏览器检查通过；未提交付费操作、未修改用户记录。画廊后台 refresh 在验证浏览器中用只读 GET 数据替代；计划与恢复代表状态通过拦截响应注入，不冒充真实模型输出。证据：[浏览器记录](output/playwright/lv-simple-evidence.json)、[制作界面](output/playwright/lv-simple-review.png)、[新建界面](output/playwright/lv-simple-create.png)。

## 2026-10-10：H3 提示词增强前置分镜步骤，并修复格式整体丢失

- #432 实测确认格式丢失：`subject_definitions/summary/retention_analysis/detailed_description` 稿在对白修复回退（`method: source`）后被换成用户原文，只剩故事正文与一句 `<d>`，没有章节、`[Shot N]` 与切点；记录里还有一次 502 格式修复失败。破坏点在 `repairH3DialoguePolicy` 的 source 回退与随后直接采用该结果提交。
- 新增 `server/h3-shot-plan.ts`：锁定格式之前先跑一次分镜计划，输出 `MM:SS.mmm 【运镜语言】 内容`，并把本次参考图作为图片内容块提交给该次调用；选导演方法时把导演指令、分镜/叙事重构开关、镜头质感预设句与人物身份事实一并传入。解析只接受首镜 0 秒、严格递增、全部早于结尾的计划，否则返回 null 并退化为从原文直接编译（仅告警，不新增硬失败）。计划写入素材 `input_json.shot_plan`。
- 写手新增 shot-plan 层：计划存在时镜头数、顺序、切点与运镜语言由计划给出，写手只编译进 H3 章节。
- 修复格式丢失：对白回退后先按既有格式修复合同重建结构，再用确定性 `withH3DialoguePolicy` 把台词放回；放不回时 `appendMissingScriptDialogue` 把缺失 `<d>` 逐字补进最后一个镜头段落，不会落到声音/音乐字段之后。提交给上游的提示词必定带章节。
- 回归：新增分镜计划解析（9）与对白补写（2）用例；`autodl.integration` 断言按新增调用重排（总调用 10→17、计划调用 7 次且都带图、写手都收到计划）；人物原型与 408 对白集成测试恢复通过。H3 相关 140/140 通过，服务端类型检查与改动文件 lint 干净。过程中修正一处自身缺陷：误把 `null` 传给不接受 null 的 `ensureStyleLead`，并因此发现对白补写会落到 `non_diegetic_music` 之后，已修位置判定。

- 外观丢失可见性（#387 asset 1359）：分镜计划保留了“半透明/荷叶边/粉色丝带”，却删掉“透视出胸部、40DD 28 37、沙漏身材”，写手照计划编译后成稿也没有；全仓无过滤身体描述的规则，裁剪发生在模型输出。分镜 system 新增“分镜只负责时间与运镜，不负责删减人物设定，外观用词逐字保留”，写手 shot-plan 层新增第 4 条“计划决定调度而非演员，计划漏掉的外观事实必须按原文补进第一镜”。新增 `collectH3ShotPlanLossWarnings` 只报告不改写计划，命中时写入 `optimize_warning`。真实数据回归 43/43 通过，类型与 lint 干净。

## 2026-10-09：#427 真实付费生成与抽帧验收（第5版通过）

- 用户明确授权“付费生成视频，自己再检查，不行继续改，全部在 #427 执行”。所有新视频都通过 `generation_id:427` 追加，不覆盖原版，不新建任务。统一10秒/768p/16:9、张彻强导演、电影质感与48fps，固定原请求seed 683072603085674。前两轮保持原文及双重构；后续文本和重构开关变更逐项记录。
- 第2版 asset 1344：第一轮修复真实生成完成，10.125秒、1344×768、48fps。按0.25秒/240p逐图查看41帧，**未通过**：2.5–4.5秒实体龙替代女子，8.0–8.75秒再次出现实体龙。实际出站稿也仍写重爪/甩尾，Shot 2 每秒3.6个动作。证明仅补系统规则和请求一次长修复不够，不能把模拟模型回归当作实片通过。原片与审查资料均保留在 #427 / `output/h3-427`。
- 第二轮改动：用户消息末尾强调先确立真实演员、再将模仿转换成实际四肢力学、再计时，不剪贴原文或把借鉴对象名字放进镜头；修复消息移除整篇工艺规则，改成相关编译约束与动作成本表。新增 `collectH3HumanImitationWarnings`：人体模仿稿里仍有尾扫/爪击但未说明扫腿/手掌手指时，即使动作预算正常也触发同一次修复，并将残留歧义写进告警。这是文本歧义提示，不是对真实实体怪兽的身份判决，未引入硬失败。
- 回归：新增中英文、低动作密度仿生漏检与明确实体怪兽不误触发用例；相关51/51通过，服务端类型和4个改动文件lint通过。首次检查发现新增英文单引号转义错误，修正后复核通过。
- 第3版 asset 1345：第二轮保持原始提示词及其余参数不变，真实成片41个采样均为两名人类女子，**实体龙消失**，没有两段龙的动作重放；年代场景保留。但约5.25–5.5秒叠影，出站稿漂成英文并加入原文没有的 Nergigante，暂不判定整体通过。完整抽帧及审查记录保留。
- 第4版 asset 1346：使用已明确执行演员、人体动作、对手应对与四个2.5秒连续区间的消歧脚本；保持模仿H3、张彻强导演、分镜重构，关闭剧情重排，其余规格/seed/后处理不变。逐镜离线结构与动作预算检查无告警。实片仍未通过：灰衣角色出现胡须和男性头巾造型，源文未编号的人物外观段未进入最终出站稿；约1.25秒落手与2.75秒落掌也重复。本地首次提交程序停在写请求文件前，确认没有新素材后终止；使用同一幂等键与UTF-8 Node脚本实际提交，新增且仅新增1346。
- 第5版 asset 1347：外观定义写入明确第一镜，注明两位成年女演员、清秀女性面容、长发/高马尾/银簪、白/浅灰纱裙。第一镜结束在站立举掌，第二镜才前扑落掌。写手末尾同步要求保留未编号的演员/场景设定，不随重复风格句一起丢弃。29项H3合同重验及该文件lint通过；实际出站稿保留这些外观，中文、结构和预算通过，切点已按源脚本校正。
- **第5版本次真实验收通过**：video-427-4-1791573247423.mp4，1344×768、48fps、10.125秒，41个0.25秒/240p采样全部查看，并复核0.50/6.50秒原尺寸人物近景。两名女拳师造型连续，灰衣胡须/男性头巾消失，无实体怪兽或尾巴；首镜站立，第二段一次落掌后承接腿扫、贴身攻防和接触红色效果，暖色竹林古庙及颗粒保留。具体微动作不宣称逐字复现，但本次人物、人体解剖、可读动作与空间连续性达标。真实详情页确认版本5、已完成、5/5，下载链接指向同一文件。停止继续付费生成；4次追加均保存在#427，原版和失败版未删。完整报告见 output/h3-427/review.md 与 attempt-4-review.md。
- 跟踪修正：异步任务必须通过原有 refresh 接口主动回源；只读GET记录不能代替供应源轮询。1345回源后完成下载，后续跟踪使用refresh，不重复create。

## 2026-10-09：所有新视频默认开启 48fps 插帧

- 普通视频与长视频创建界面的插帧默认勾选；普通视频取消勾选时显式发送24fps，长视频沿用显式24/48选择。电影质感默认仍关闭。
- 后端普通视频请求及长视频创建共用新默认值：未传后处理设置或输出帧率时开启48fps插帧，显式24fps关闭。历史记录读取仍使用原来的关闭兜底，不重处理已有视频。API、长视频、数据模型与测试文档同步更新。
- 验证：长视频默认值、部分字段及显式关闭专项1/1通过；普通视频API集成31/31通过（真实ffmpeg落盘默认48fps、48帧、1秒，显式关闭保留源字节）；`npm run build`通过。真实localhost:5173页面确认普通视频与长视频开关均默认勾选，普通视频可取消勾选。未提交付费生成。

## 2026-10-09：修复 #427 仿写 H3 的风格覆盖、人体仿生歧义与动作预算漏检

- 对照真实 generation #427 / asset #1342、原始提示词、实际出站稿与 0.25 秒抽帧：任务使用 `chat_h3_style` / `grok-4.7`，选中 `hk_film_1980s` 与张彻强导演方法。80 年代来自固定质感首句覆盖；2–4 秒的实体怪兽与“女子模仿轰龙 + 重爪 / 甩尾”没有被编译成人体招式直接对应。记录还证明原切点挤在片尾，程序只把切点均匀改成 2/4/6/8 秒，未重编镜内动作。
- 普通视频的质感解析现在接收源提示。开头独立分句明确声明“风格 / 画风 / 质感 / style / aesthetic”时，原样保留这段用户风格，预设只补质感；不再覆盖用户年代、片种，且不强制全程手持微抖。未明确声明时仍使用原预设。解析后的句子继续用于写手指令、最终确定性注入和既有元数据字段。
- 动作工艺规则要求保持原人类身份、性别与人数，将借用的甩尾写成转体扫腿、爪击写成手指或手掌攻击、兽性冲撞写成蹬地突进；仅在用户明确要求实体怪兽、身体变化或变身时允许其出现。原有冲击波、尘土等效果保留。这是模型指令，未宣称可以确定性保证成片。
- 动作统计补齐前扑、砸地、甩尾、扫击、扫腿、前冲、冲撞、撞击、爪击、缠斗与对应英文词，阈值由实际 >4 修正为合同约定的 >3 动作/秒。重排后即使格式通过，只要动作预算仍超限，复用一次已有修复调用，送入原剧本 + 当前稿 + 超限原因，联合重编动作与切点；只合并模型自编镜头，用户镜头和区间保留。结果重新校验，仍失败或超限时保留告警按原合同提交，不循环修复。
- 真实稿保存为 `tests/fixtures/h3-combat-427.json`，与在跑服务读取的原文及最终 prompt 均逐字一致。新诊断命中 Shot 2：每秒约 4.5 个主要动作；旧版结构和工艺告警均为空。零付费模拟上游集成覆盖首稿 → 预算修复 → 实际视频请求及资产落库：仅一次视频 create，修复后风格为 1960–70 年代，人体招式无“重爪 / 甩尾”，重新校核无动作预算告警。质感专项测试已加入 `npm test`。
- 验证：相关专项共 **128/128 通过**；前后端类型检查通过；7 个修改源码/测试文件 lint 0 警告 / 0 错误。现有 :3001 的 `tsx watch` 已重载，健康接口返回 ok。未改写历史任务、未切换真实供应源、未提交付费 Chat 或新视频；成片效果仍需下一次真实生成抽帧确认。

## 2026-10-07：末帧拼图实测对照（结论与预期相反）＋ 续接失效的真实原因

- 用户看完实片判断「把最后帧连贯图丢给模型，污染更大」，要求我自己对比第1、2段。按用户要求做了严格对照，并如实记录结论：**拼图不是主因**。
- 对照方式：同一个 [阿肥 3×10秒任务](http://localhost:5173/#/long-video/de64b489-1bbd-4cb4-b7d5-1f3bfd4e0ba2)，同一分镜、同一提示词，只改第2段是否带9格拼图（attempt 1 带、attempt 2 不带）。[三段对照图](output/long-video/afei-sheet-ab.jpg)：上排=第1段最后1秒（猫身体压低、头已探到箱口），中排=带拼图版第2段开头，下排=无拼图版第2段开头。两次都没有接上末帧：都是猫坐起、抬头、再重新走近低头；无拼图那次退回得更早（完全坐直面对镜头）。
- 因此按用户指示移除拼图**照做了**（`temporalReferenceFrames` / `temporalReferenceUrl`、`extractTemporalReference`、界面与检查指纹全部清理，旧 payload 读取时清除），但理由修正为「该输入冗余且未被证据支持」，而不是「它造成了污染」。
- **找到真正原因**：长视频把末帧放进 `reference_image_urls`，走 AutoDL 多图参考工作流（`minimax_h3_zm_u24`）。`ref_image_0` 是参考图，**不是首帧**，模型不受首帧位置约束。[实际发送的末帧 vs 第2段第0帧](output/long-video/afei-endframe-vs-start.jpg)：左=末帧（头已探到箱口），右=生成首帧（坐直面对镜头）。AutoDL 唯一有首帧约束的是首尾帧工作流（`body.first_frame`），但它要求首尾帧同时给出，且与多图参考互斥（`AUTODL_VIDEO_INPUT_CONFLICT`），所以「末帧参考+人物原型」当前拿不到严格首帧约束。
- 顺带修掉一个真实死角：移除指纹输入让既有报告过期，重新检查正赶上上游502/账号限流，任务会永久卡死（`accept` 只允许 `review`）。现在 `accept` 也接受**已接受**片段：报告指纹有效但结论非通过时可带 ≥12 字 `manualReviewReason` 重新放行，媒体/区间/生成记录不变；报告缺失或过期仍必须先 `check-storyboard`。界面在已接受且报告非通过时显示「重新记录人工放行」，真实任务已用这条路径解除阻塞。
- 验证：全量 `npm test` **381/381 通过**；`npm run build` 与服务端 `tsc` 通过；7 个改动文件 lint 0警告/0错误。
- 用户判定「真的不合拍」，并指出**最初那版（带拼图的 attempt 1）还更好一点**——与我看到的画面一致：attempt 2 第0帧是完全坐直面对镜头，attempt 1 至少已在转向纸箱。用户要求暂停，本轮不再提交新的付费生成，也不合成。
- 现场状态（已停）：任务 `de64b489` = `review`，第1段 accepted（asset 1322），第2段 review/attempt 2（asset 1324），第3段 pending 未提交；三条候选片段全部保留在 `media/`（415-0 / 415-1 带拼图版 / 415-2 无拼图版），无运行中的 worker、无在途上游请求。
- 待用户决策的分叉：(A) 用现有生成通道做一次首尾帧试验（首帧=第1段真末帧，尾帧=attempt1 结束画面），验证 provider 是否有真正的首帧约束；(B) 改提示词写法后重做第2段；(C) 接受跳接、生成第3段并合成成片。也可以把第2段换回 attempt 1 那条（`使用已有视频作为这一段`，不产生费用）。

## 2026-10-07：3×10秒手工长视频与阿肥实片验收（进行中）

- 用户要求主动创作阿肥的30秒视频，明确3个10秒。原自动网格30秒为2×15秒；增加 `longVideoDurations(total, segmentCount?)`，手工 `plan.segments` 的合法段数决定均匀10–15秒整数分配（30秒3段为10+10+10，31秒3段为11+10+10），自动拆分默认保持不变，无新SQL字段。API与长视频使用文档同步更新。- 验证：时长合同与真实服务手工保存专项2项通过，确认保存3×10秒且不调用模型；构建、服务端类型检查及3个改动文件lint通过。
- 实片：[《阿肥的纸箱宫殿》](http://localhost:5173/#/long-video/de64b489-1bbd-4cb4-b7d5-1f3bfd4e0ba2)，item #415，人物原型使用创建时阿肥快照，AutoDL.Art当前视频绑定、768p、24fps、三段10秒。请求：[分镜输入](output/long-video/afei-30s-input.json)，执行信息：[任务记录](output/long-video/afei-30s-execution.json)。第二段9格，第三段计划25格，参考侧仍只标用途/时序，不复述前段事件。
- 首段asset #1322已下载（1344×768、24fps、243帧、10.125秒，保留0–10秒即240帧），[全段0.5秒采样证据](output/long-video/afei-30s-segment-1-contact.jpg)与[探测/检查记录](output/long-video/afei-30s-segment-1-proof.json)已保存。猫外观与向右拨球/跟走保持；纸箱实际为顶部敞口，球末段被箱体遮挡，未确认入箱。自动检查遇到502/账号限流，未冒充模型通过；首段已在工作区接受，第二段asset #1323正在生成，已核对实际图1=末帧、图2=9格时序图、图3=阿肥原型。最终验收与成片待后续完成。

## 2026-10-07：人物原型三视图支持多引擎（Seedream 5.0 pro / 当前图片绑定 / 自定义），刻意不做成供应源

- 需求原话是「把这个 dola-seedream-5-0-pro-260628 加到供应源」，随后明确改为「不加供应源，只做成制作三视图选项之一，三视图选项二是当前 gpt-image-2【6分/张】的 gpt-image-2.5-flare，后面可能再加自定义的」。做成供应源会让「换三视图引擎」意外改掉普通图片生成，所以实现成独立一层：引擎凭据只读 `TURNAROUND_SEEDREAM_*` 与 `TURNAROUND_ENGINES`，不写 `api_providers` / `api_capabilities`，也不改 `capabilityRuntime`——与 `MINIMAX_H3_CONTEXT_*` 同一类隔离外呼。
- 新增 `shared/turnaround-engines.ts`（类型、默认引擎 `binding`、id 约束）与 `server/turnaround-engines.ts`（环境变量解析、选项可用性、Seedream 出站）。`binding` 永远是第一项与默认项：不传 `engine` 时走的还是老链路（图片绑定的 multipart 编辑），`meta` 里不写 `turnaround_engine`。
- 新增 `GET /api/character-profiles/turnaround-engines`（必须注册在人物库 `/:id` 路由之前，否则会被当成一个原型 id 吃掉）与 `POST /api/character-profiles/:id/turnaround` 的 `{engine}` 字段。未知 400 `CHARACTER_TURNAROUND_ENGINE_UNKNOWN`、缺关键变量 400 `CHARACTER_TURNAROUND_ENGINE_UNAVAILABLE`、id 非法 400 `CHARACTER_TURNAROUND_ENGINE_INVALID`，都在建记录与调上游之前拦下，不会先花一次生图；默认项的可用性不由这条规则判定，缺绑定的错误语义保持原样。
- 引擎出站按实测合同写：参考图以 data URI 数组直传（上游拿不到 localhost）、`watermark:false` 关掉上游默认的 `AI generated` 角标、尺寸写死 `2268x972`（精确 21:9；`TURNAROUND_SEEDREAM_SIZE` 可覆盖，上限每边 256–4096、总像素 ≤ 8294400）。它按像素收尺寸、不跟 OpenAI 的 1k/2k/4k 档位合同，所以三视图的 `resolution` / `aspect_ratio` 对这条链路不起作用，仍原样记进生成记录。生成元数据写 `turnaround_engine` 与该引擎的 `upstream_request`（`provider_id` 为 null），`turnaround_engine` 同时加进 `SLIM_META_SCALAR_KEYS`（否则刷新后会被精简投影剥掉）。
- 人物库「原型管理」里现在是一个引擎下拉框，选项文字直接带单价（`当前图片绑定 · gpt-image-2.5-flare · 按当前图片绑定计费` / `Seedream 5.0 pro · 约 ¥0.4–0.5/次`），不可用项禁用并写明缺哪个变量；引擎目录读失败时退回默认项，不阻断三视图。自定义引擎从 `TURNAROUND_ENGINES` 读 JSON 数组，id 不得占用内置名，写错的条目跳过并记日志，不会让整个目录失效。
- 验证：`tests/turnaround-engines.test.ts` 7 项（目录顺序与默认项、缺变量原因、解析与未知 id、自定义引擎与内置 id 保护、坏 JSON 不拖垮内置、尺寸校验、id 约束）；`tests/openai-image.integration.test.ts` 新增一条零付费端到端用例，用三个本机 mock 网关证明：没有任何图片绑定时引擎仍能出图、请求形状是 `{model, size, n:1, image:[dataURI], watermark:false}`、结果按原合同回填成原型参考图、未知引擎不触达任何上游、图片绑定端点在引擎路径下**零调用**、自定义引擎走自己的端点、默认引擎仍打 `/v1/images/edits` 且不写 `turnaround_engine`。全量 `npm test` **378/378 通过**，`npm run build`（含 `tsc -b`）与改动文件 lint **0 警告 / 0 错误**。真实运行中的服务（`tsx watch`，改 mtime 触发它自己的热重载让 dotenv 重读 `.env`）返回 `binding`（`当前图片绑定 · gpt-image-2.5-flare`，沿用设置页里以人物命名的 `gpt-image-2【6分/张】`）与 `seedream-5-pro`（`dola-seedream-5-0-pro-260628`，约 ¥0.4–0.5/次）两项且都 available；真实界面（侧栏浏览器打开 `http://127.0.0.1:5173`，视频 → 多图多音频 → 人物原型 → 原型管理）里引擎下拉框已渲染且默认值是 `binding`。真实付费上游全程未被触碰。
- 实测背景（本轮真实接口探针，累计花费约 ¥2.5）：`size` 任意 `WxH` 可用——3130x1342 也**精确认账**（HTTP 200 / 118.7 s / 出图 3130x1342 与请求逐像素一致 / 无角标 / `usage.input_images:1`，一次 ¥0.5），所以「分辨率档位」对这条链路不存在，只有我设的 8,294,400 px 上限（原来 4,194,304 px 的保守值会挡掉 3130x1342，已按 app 图片侧 4K 档上限放宽，实测值仍只有 1.05 MP 与 4.19 MP 两档）；`watermark:false` 生效；参考图会压制提示词的风格词，要 80 年代质感得先把参考图本地降质；源站超过 ~100 秒会被网关前面的 Cloudflare 切断（524），成图也不返还，探针因此默认**只打一次**（`SEEDREAM_ATTEMPTS`，重试=又一次计费）。版式结论未变：3130x1342 那次仍然是「4 个面板但在不等距、背面视图右臂被裁、头肩照头顶贴边、80 年代质感没出来」——单次生成能听懂「无头三视图」，但等距/等身高/留白这些版式约束依然不可靠，提示词控制力有限。探针脚本留在 `scripts/seedream-three-view.mjs`、`scripts/seedream-catalog-probe.mjs`、`scripts/ref-80s-degrade.py` 与 `scripts/render-turnaround-prompt.ts`（把真实模板渲染成提示词文件给探针用，手抄提示词去测试等于测别的东西；脚本一律从环境变量取凭据，不内置 key）。
- 尺寸收敛到 **2268x972 并写死**（用户指示「那就写死 2268x972」）；`TURNAROUND_SEEDREAM_SIZE` 保留为覆盖项。理由是实测出来的，不是猜的：上游价格与尺寸无关，但**输出 token 与耗时随像素走**——1565x671（1.05 MP）与 2048x2048（4.19 MP）同价可用；2268x972（2.2 MP，正好 21:9 = 972×7/3）HTTP 200 / 120.0 s / `output_tokens` 8611；3130x1342（4.2 MP，2× 线性）第一次 118.7 s 成功、第二次 126.6 s 被 Cloudflare **524** 切断（钱照扣、图不回，`output_tokens` 16408 正好是两倍）。所以「同一比例取更大像素」并不免费，超时余量是要用钱买的。上限同时从 4,194,304 px 放宽到 8,294,400 px（app 图片侧 4K 档口径），否则 3130x1342 会被自己的校验挡掉。
- 顺带补了有界重试 `TURNAROUND_SEEDREAM_ATTEMPTS`（1–3，**默认 1**，只对 5xx 重试）：默认不重试是刻意的，每次尝试都是一次固定预扣费，524 也计费，悄悄重试等于替用户多花钱；探针脚本 `SEEDREAM_ATTEMPTS` 同步改成同样默认值。引擎选项的提示行也写明「约 2 分钟，网关超时会失败但仍计费」，让用户在点之前就知道风险。
- 版本结论仍未变：3130x1342 与 2268x972 两次出图都听懂了「无头三视图、到脚完整、纯白底、无角标」，但**等距排列仍然不听话**（四块挤在一起、间距不匀、头肩照偏小贴边）；80 年代质感依旧基本没出来，因为参考图本身是高清数码棚拍图，压过了提示词里的风格词——要这个质感得先本地降质参考图（`scripts/ref-80s-degrade.py`，0 成本）。
- 验证：`tests/turnaround-engines.test.ts` 8 项（新增重试次数默认值与钳制）；全量 `npm test` **379/379 通过**；`npm run build` 与改动文件 lint 干净。真实付费调用共 2 次（2268x972 成功、3130x1342 第二次 524），累计本会话约 ¥3。
- 头肩照单独重制并贴回（用户：「这头真的接受不了，你裁了用 image_gen 生一个高清的头出来贴回去，先量占宽」）。先按要求量占宽：2268x972 画布上头肩照面板内容 x 55–422 / y 16–398（368x383），**头部整体（头发+脸+金冠+垂坠发饰）宽 363 px = 画布 16.01%**，头发本体 241 px。`image_gen`（pptoken / `gpt-image-2.5-sunburst`，1024x1024）以「图1 三视图里的头保构图与红领饰 + 图2 原始参考图的头保五官」重制成高清头，再用新脚本 `scripts/paste-head-into-sheet.py` 贴回：先擦掉旧头、用**同图下方同一列带的真实背景**平铺补上（背景不是纯白，有暗角与颗粒，纯白填会留白框），再只贴非白内容并羽化。踩到的坑记在脚本里：gpt-image 的「纯白」底实测是 246–254，蒙版阈值**必须按新头自己测出的底色**来定，写死 250 会在整块底上铺一层半透明白雾，肉眼就是一个淡白方块。
- 产物：`media/seedream-test/headfix/`（`gen-head.png` 高清头、`three-view-headfix.png/jpg` 2268x972 成品、`three-view-headfix-1565x671.jpg` 降采样版、`headfix-closeup.png` 放大对照）。仍未做：这张成品没有回写进 柳如烟 的原型参考图（要回写需走 `PATCH /api/character-profiles/:id`）；等距排列与 80 年代质感仍未解决；头肩照底部的齐平硬切沿用了原图的切法，没有额外柔化。
- 两张即梦例子把「无头三视图」的真实含义定死了，两张的差别也要记清楚：**例子一**（`media/seedream-test/example/jimeng-example.jpg`）保留头与耳机、把**脸挖成白块**；**例子二**（`jimeng-example-2.jpg`，用户明确「按最新这个」）是**头切出画外**、露到脖子/锁骨。两张的共同点才是关键：**头肩照占满整高**（例子一 822px 宽 = 36.24%，例子二 785px = 34.61%），三个体块也占满整高、脚在底边、四块几乎铺满整宽、间隙只有 ~20px。我原来那版（头肩照只有 368x383、挤在左上角）是两头都没对上。
- 按例子二做了**本地规范化拼版**（`scripts/build-turnaround-sheet.py`），输入是重制的高清头 + 从 2048x2048 参考图按下颌线切出的三个无头体块（`scripts/cut-headless-bodies.py`，按解剖比例切：头高 ≈ 身高 13.5%，比「最窄一行」稳——长发人物的发梢会让头宽忽宽忽窄，实测把额头当成了脖子，整张脸留在画面里）。输出 2268x972：头肩照内容宽 929px（x 0–929）、正面 322（x 1093）、侧面 221（x 1579）、背面 304（x 1964–2268），等身高 952px、脚对齐 y 962、间距 164px。**0 成本，不调任何上游。**
- 拼版踩了两个坑，都记在脚本注释里，因为都是「看起来对、其实是错」的那类：素材自带的**暗角**让背景亮度在 238–252 之间起伏，而**皮肤高光能到 245**——两个区间重叠，纯亮度阈值必然二选一：要么把偏暗背景算成半透明（四个看得见的浅灰矩形，第一版），要么在脸上打出白洞（按分块高分位估背景曲面，第二版，脸和头发上全是洞）。真正区分它们的是**连通性**：背景一定连着画面边界。最终在 1/4 分辨率上从边界反复膨胀求连通背景、上采样回全分辨率，再对「明确是人的像素」（亮度 < 228）强制不透，这才干净。
- 产物：`media/seedream-test/headfix/sheet-clean.png` / `sheet-80s.png`（另各一份 jpg）。`sheet-80s` 是轻量 80 年代质感（降饱和 0.88、压对比 0.94、暖调、2× 加颗粒再缩回、暗角 10%），刻意做得克制——头肩照是单独重制的高清头，重颗粒会把它白做。仍未做：这张成品没有回写进 柳如烟 的原型参考图（要回写需走 `PATCH /api/character-profiles/1232a22c-879c-412d-9c56-77b5f1c24bde`）；拼版间隙 164px 比例子的 ~20px 宽，是因为本例人物是细长轮廓（含地裙），不是版式没做等距。
- 未做：没有在真实界面上点「生成三视图」验收出图（选 Seedream 一次就是 ¥0.5，且会替换真实原型 柳如烟 的参考图），下拉框切换选项后的提交链路只由集成用例覆盖，React 层只验证到渲染与默认值；建档时顺手提交的三视图（`from-image` / `from-video` 的 `generate_turnaround`）仍固定用默认引擎，没有跟着这个选项走；没有做「上次用的引擎」持久化（每次回到 `binding`）。

## 长视频第一批演进：镜头关系、指定段分支、时序拼图与接缝审片

- 按实际 AutoDL 工作流合同实现：仅提示词、图片与音频参考，不新增/假定参考视频、latent 或 Motion Context 输入。镜头关系新增 continue/cut/scene-change，分别明确末帧连续承接、同场景切镜与换场景；旧任务默认 continue。
- 后段连续承接可选 6/9/16/25 格时序拼图，缺省关闭。取前段已接受区间末尾最多2秒，按24fps实际帧网格抽帧；每格保留原宽高比、长边最多320px，只叠加秒数。图1为末帧，图2为拼图并替代额外同场景参考，最多再加7张人物图；音频编号独立。参考侧删除前段实际事件/结束状态的重复正文，只保留简短用途和顺序，当前段剧本不删。
- 从第 N 段创建独立 draft 分支/item：复制记录复用已接受前缀并共享媒体文件，本段与全部后段从 pending/attempt=1 开始，保留人物/绑定/导演/后处理快照与来源任务链接。创建不调用模型，开始生产只生成后缀；原任务与成片保留，旧账单/请求证据不伪造为新付费尝试。更改新计划后按审片门禁复查受影响的复用报告。
- 接缝审片用本地 ffmpeg 把前段末尾、本段开头各最多1秒的已保存保留区间合成带声循环预览，标明切点；不改任务/接受状态/成片、不调用模型。原片预览不应用成片调色或48fps插帧。
- 兼容与证据：默认 continue/关闭拼图保持旧检查指纹；有实质关系/起始场景/拼图设置变动时使报告过期。分支来源、实际拼图URL与参考编号写入现有payload/素材审计合同，不改SQL列。
- 验证：全量 `npm test` **370/370** 通过；最终紧凑拼图布局后的长视频专项 **35/35** 通过；`npm run build` 与服务端 `tsc -p tsconfig.server.json` 通过；10个修改代码/测试文件 lint **0警告/0错误**。实际1440与1280桌面UI使用真实长视频服务、内存数据库和本地生成替身，**16项验收**通过，包括2秒接缝解码/循环、分支独立item、只生成后缀、拼图实际占图2、无前段事件正文、原任务不变和无横向溢出。生产写入被测试路由隔离。
- 桌面证据：[验收结果](output/playwright/long-video-evolution-proof.json)、[完成界面](output/playwright/long-video-evolution-completed.png)、[9格拼图样例](output/playwright/long-video-temporal-reference-proof.jpg)。样例为测试图案，验证帧顺序/尺寸/文字与出站合同，不代表模型实际效果。没有提交付费生成或改写历史任务；时序拼图对真实运动衔接的收益仍需后续生成对照。

## 2026-10-07：动作工艺层落地（时间成本表、七拍动作链、受力几何、六字段账本、收尾纪律）

- 需求是"优化器和镜头规则里能学的东西全都要"。上一轮已经修掉"每招只能一次/每镜必须停住"这类**判断层**误限，这一轮补的是**工艺层**——判断对了、也允许打了，但提示词本身放不下这些动作时，模型只能把动作挤在一起或干脆定格。
- 新增 `server/combat-craft.ts`（单一维护处）：动作耗时成本表（15 条，进提示词文本与确定性检查都从同一份数据渲染）、工艺全文 13 条、精简边界（英文，给导演指令与官方输入）、中文精简边界（给长视频导演）、收尾静止判据。工艺覆盖：时间预算与切点纪律、七拍动作链（支撑→发起→轨迹与目标→应对→接触或落空→受力结果→下一拍姿态）、被挡/落空必须存在、受力四通道与材料匹配、**力量层级**（凡人踉跄→高手犁地碎石→超人穿楼→机甲凹陷过载→巨兽裂地）、击退受力几何（起点≠落点，落点障碍放飞行前方）、六字段连续性账本、一拍一个主运镜与强设备配额、先接触后特效、能力六步生命周期、遮挡约三分之二画幅、介质穿越三段式并禁漩涡/涡眼/传送门/竖立云墙、声音四层因果、反套路自检（比喻不是场景指令）、收尾纪律（末 1–2 秒镜头持续运动 + 余动，静止造型 ≤1 秒）。
- 新增 `server/h3-combat-timeline.ts`：确定性检查并入 `optimize_warning`，**只告警不拦生成、不改提示词**。打斗相关的"放不放得下"检查（镜头 <0.8 秒塞 ≥2 动作、每秒 >4 动作、≤3.5 秒堆 ≥3 个重动作、末镜 <1 秒）只在正文打斗信号 ≥2 时运行，避免安静收尾片被关键词刷屏误报；与是否打斗无关的检查（静态收尾、"铺满画面"未写时长、介质漩涡化、升格超额、升格覆盖位移、用户否定项被违反）始终运行。
- **收尾判定经过实测语料校准**：#261 版本7 的"在原位对峙停住…镜头几乎不再推进…没有新的摇移"这一句，初版判据因为"摇移"命中运动词表而误判成"镜头还在动"——已先剥离否定式运动/静止描述再判定。现在这两条真实末镜文本都判为静态收尾，而"镜头持续侧后横移跟随 + 衣摆发梢仍在动"判为非静态。
- 接线四条链路：写手 system 追加工艺全文；导演指令追加精简边界；官方 Context-IR 输入包装（有/无导演两条）与长视频导演 system 各自追加对应版本；官方 H3 与 Chat 场景判断规则不变。
- **修掉一个上一轮遗留的静默故障**：官方 Context-IR 输入硬上限是 7000 字符（`OFFICIAL_H3_PROMPT_LIMIT`），而导演指令本身可达 5900 字符。上一轮把场景规则全文（3039 字符）无条件附加到官方输入后，官方通道实际已经超长——超长的代价不是"少几条规则"，而是整条官方优化失败并**静默改走 Chat 回退**，用户拿到的 `optimize_provider` 与预期不符。现在按预算分级（`composeOfficialOptimizerInput`）：尽量给"场景边界 + 工艺边界"，再退到调用方的兜底组合，最后一档只留用户提示词；**最后一档是必留组合**，仍超长时原样返回交给上游既有长度校验按原样报错，绝不截断用户提示词、也不静默丢规则。实测：无导演包装 1417 字符、6900 字符巨型提示词原样返回、52 个 preset 的官方输入最大 6827 字符（0 个越界）；导演指令最大 5909 字符（预算 6000）。
- 写手 system 因此增加约 9.4 KB 输入（约 2.3k tokens/次优化），这是"全都要"的直接代价：工艺全文只放在没有长度上限的写手 system 里，其余载体一律用压缩边界。
- 顺带修掉自身实现缺陷：复制正则词表时丢了 `i` 标志会让英文匹配整体失效（已按原 flags 复制）；`normalizeH3Duration` 把时长夹在 4–15 秒，成本表夹具必须按真实片长构造。
- 验证：全量 `npm test` **364/364 通过**（新增 `tests/combat-craft.test.ts` 6 项、`tests/h3-combat-timeline.test.ts` 13 项，并扩写 `tests/h3-style-prompt.test.ts` 的工艺接线与预算降级断言）；`npm run build`（含 `tsc -b`）通过；本次改动 12 个源码/测试文件 lint **0 警告 / 0 错误**；真实 `:3001/api/health` 返回 200，四个能力绑定都 configured，服务已由 `tsx watch` 热重载。
- 未做：没有提交新的付费生成，也没有改写历史资产。工艺规则在上游的实际编排效果（连续攻防是否真的不再定格、受力是否真的带出位移）需要下一次真实生成与抽帧验收；`optimize_warning` 的新条目目前只在服务端与详情页可见，还没有在前端做归类展示。

## 2026-10-06：LLM 先判断打斗场景，取消连续攻防的静态限制

- 根据 #261 版本7 与 #262 版本2/3 的实际输入和半秒抽帧，确认新版把连续打斗展开成单招、轮流演示与长时间停顿；#262 版本3 未经后处理的上游原片同样如此，不是 48fps 插帧造成。
- 新增 `server/scene-motion-policy.ts`：由写手 LLM 在同一次优化中先语义判断实际打斗、非打斗或混合时段，不做关键词/导演 preset/持武器硬判，也不新增模型请求或 H3 字段。打斗允许连续攻防、组合招式、同种招式的新攻击、双方同步应对及跨切动作延续；取消每招只能一次、每镜必须停住、必加禁止动作/静止背景、必用慢速小幅与手持微抖。用户明确次数、否定、停手、剧情与首尾帧约束仍保留。
- Chat H3 system、官方 Context-IR 输入（包括未选导演）和长视频导演共享场景规则。导演指令用精简版适用边界，避免重复传入整套规则而超出既有 6000 字符预算；防重复只禁止倒回重放已完成的同一事件，不禁止新的同种攻击。参考图姿态也不再限制自然重复的防守站位。
- 验证：H3 写手/全部导演 preset/AutoDL 模拟上游优化与素材/Context-IR/长视频分镜专项 **51/51** 通过；长视频生命周期与合成用例在首轮全部通过（首轮仅导演指令长度检查失败，精简后该项通过）。`npm run build` 通过，本次 7 个源码/测试文件 lint **0 警告 / 0 错误**。真实 :3001 健康接口 200，`tsx watch server/index.ts` 在运行。未提交新视频，也未改写历史资产；LLM 的实际编排和成片效果仍需后续生成验收。


## 2026-10-07：人物库支持 Ctrl+V 粘贴图片，建档不再进画廊，主体不再限定为人物

- 需求三条：①「图片创建人物」要支持 Ctrl+V；②「动物也要允许」；③「人物原型库的建立不加入画廊」。全部实现并在一次性栈上真实验收。
- 粘贴：人物库对话框挂 `onPaste`，只认剪贴板里的文件。图片创建人物面板收图片，从视频创建面板收视频（粘图片会被明确拒绝并提示改用「图片创建人物」），新建/编辑表单按类型分流——图片进参考图、音频或视频进声音样本。剪贴板里没有文件时原样放行，搜索框与名称输入框的文字粘贴不受影响。三个面板与表单都补了 Ctrl+V 提示，空状态改为「请先选择或粘贴…」。
- 主体不限于人：`characterImageDraftPrompt` 的输出契约由 `has_person` 改成 `has_subject`（服务端读 `has_subject ?? has_person`，旧提示词或回退模型的返回仍按原语义处理），动物、怪物、机器人、玩偶都能建档；视频提示词也写明非人主体不写族裔、母语、口音与对白语言标记，描述改按物种/形态、头部特征、毛色或材质、体型与穿着组织。错误码从 `CHARACTER_IMAGE_NO_PERSON` / `CHARACTER_VIDEO_NO_PERSON` 改为 `CHARACTER_IMAGE_NO_SUBJECT` / `CHARACTER_VIDEO_NO_SUBJECT`，文案统一成「没有可辨认的主体」。
- 不进画廊：`GET /api/generations`（默认与 `?archived=true`）与 Agent 的 `list_generations` 过滤掉 `meta.character_profile_id` 有值的记录，共用 `server/index.ts` 的 `CHARACTER_LIBRARY_HIDDEN_SQL`。建档三视图与手动三视图的 generation 与素材照旧留在库里（按 id 仍可取、历史快照仍引用、人物库面板仍靠它轮询），只是画廊列表与计数不再展示；画廊里本来那两条原型三视图随之消失。
- 验证：全量 `npm test` **341/341 通过**（含 `character-video.integration.test.ts` 新增的动物建档、旧 `has_person` 字段兼容、`has_subject` 契约与「记录在库里但列表为 0、按 id 仍 200」用例），`tsc -b` 与改动文件 lint 干净。
- 桌面验收在一次性栈上跑（`VACUUM INTO` 快照 + 复制的 `media/characters` + 临时 Vite `:5176`；chat 与 image 绑定都指向本机 mock 网关，真实 `:3001`/`:5173` 与真实库、真实付费上游全程未被触碰）：**29/29** 通过。真实系统剪贴板写入 PNG → 面板内 Ctrl+V → 出现预览（Chromium 剪贴板会重新编码：写入 382B → 粘贴 614B，脚本按粘贴后的字节继续核对，不假装字节相同）→ 勾选三视图提交 → mock chat 返回「橘猫」动物原型、mock 生图返回蓝色 PNG → 三视图 `completed` 且 `character_attach_ok=1`、参考图字节等于蓝色 PNG，而这次三视图用的参考图正是刚粘贴的那份（`meta.image_url` 与粘贴字节 sha 相同）。同一句话在库里搜得到（1 条）、在画廊 API 与画廊页面都搜不到（0 张卡片），清空搜索后画廊照常有 20 张卡片。[粘贴预览](output/playwright/character-paste-image.png)、[建档回填](output/playwright/character-paste-built.png)、[画廊里搜不到这次建档](output/playwright/gallery-hidden-character-build.png)。运行中的服务由 `tsx watch` / Vite 热重载，刷新浏览器即生效。

## 2026-10-07：人物原型库支持删除

- 需求是「人物原型库也要有删除」。详情标题右侧现在是「编辑 + 删除原型」两个动作，删除需二次确认，文案写明只移除记录、本地参考图与声音保留、已有任务快照不受影响；确认后卡片从列表消失，同时移除当前选择与暂存选择，并给出与停用区分开的提示。停用（`archived`）仍是软开关，两者并存。
- 新增 `DELETE /api/character-profiles/:id`：**只删 `character_profiles` 那一行**。参考图与声音是按内容哈希落在 `media/characters/` 的文件，可能被多个原型共用，也被历史 generation 快照与「从历史重新生成」引用，所以文件一律保留（也正因如此没有把物理清理做进删除动作）。原型不存在返回 404 `CHARACTER_NOT_FOUND`；该原型的三视图仍在生成时返回 409 `CHARACTER_TURNAROUND_IN_FLIGHT`（查 `status='processing'` 且 `meta.character_profile_id` 指向它的 generation），避免删掉记录后回填无处落地、白花一次生图。停用状态不影响删除。
- 验证：`tests/character-profiles.test.ts` **7/7**（新增用例覆盖同名同图两原型共用一个哈希文件时删一个不影响另一个、重复删除 404、停用原型可删）；`tests/openai-image.integration.test.ts` **3/3**（真实子进程 server + 模拟上游：把上游编辑响应扣在闸门后让第三次三视图停在生成中 → 删除返回 409 且记录不变 → 放行后正常回填 → 再删返回 200、列表消失、参考图文件字节仍在；重复删除 404、停用原型可删）；连同 `character-video.integration` 与 `server.integration` 一起四个文件 **45/45 全绿**。`tsc -b` 与 `npm run lint`（0 错误）通过。
- 桌面验收在一次性栈上跑（`VACUUM INTO` 快照库 + 复制的 `media/characters` + 临时 Vite `:5175`，真实 `:3001`/`:5173` 与真实库/素材全程未被触碰，脚本已删除）：**13/13** 通过，覆盖删除入口与危险样式、二次确认原文、确认后卡片移除与提示、取消确认不改动、重复/不存在删除 404、被删原型的参考图字节不变、真实库原型数不变。[删除入口](output/playwright/character-delete-entry.png)、[删除后](output/playwright/character-delete-done.png)。运行中的服务已经热重载新代码，浏览器刷新即可看到。

## 2026-10-07：长视频任务支持增删改查

- 需求是给长视频任务页补上「增删改查」，并明确删除语义为**只删任务记录、素材与画廊 item 保留**。页面现在有搜索框（按片名与进度提示搜索）、状态筛选（全部 + 8 个状态）、`共 N 个任务` 状态行、逐任务的「改名 / 删除」，详情标题区也有「重命名任务 / 删除任务」；改名就地把原 `lv-job` 行变成带边框卡片，并补齐空状态文案。
- 新增 `PATCH /api/long-video/jobs/:id`（`{title}`，非空且 ≤120 字）与 `DELETE /api/long-video/jobs/:id`。两者都走每任务互斥锁 `exclusive`：任务在 `planning/running/assembling` 时拒绝删除并提示先暂停后续；删除只清 `long_video_jobs` 与 `long_video_items`/`long_video_asset_links`/`long_video_attempts`，**故意保留** `long_video_item_sources`、`media_assets`、`generations` 与磁盘文件——分段 generation 继续对画廊隐藏，画廊 item 仍展示这条任务产出的全部素材，只是 `meta_json.long_video_job_id` 变成惰性字段。
- 验证：`tests/long-video.test.ts` 新增改名/删除用例（空标题与 121 字拒绝、`running` 状态删除被 /仍在处理中/ 拦下、删除返回 `{id,title}`、列表清空、按 id 取任务 404）与并发锁用例；`tests/long-video-items.test.ts` 断言 `store.remove` 不动其他任务的 `media_assets` 与 `long_video_item_sources`。长视频两个文件 + `server.integration` + `slim-payload.integration` 共 **59 项全绿**，`tsc -b` 与 lint 干净。
- 桌面验收同样在一次性栈上跑：搜索「霓虹」命中 1 条、状态筛选 `paused` 命中 0 条并给出空状态、空标题时保存禁用、取消改名不改动、确认文案与删除后列表清空都通过；删除前后对比快照库，`generations 350 / media_assets 1067` 不变，只有该任务的 item/link/attempt 行消失。[验收截图](output/playwright/long-video-crud-live.png)。真实运行中的 `:3001`/`:5173` 未受影响，服务由 `tsx watch` 热重载。

## 2026-10-06：人物库新增“图片创建人物”

- 在“从视频创建”右侧增加“图片创建人物”，复用右侧表单区：上传 JPEG / PNG / WebP（最多 10 MB）、预览、可选名称、显式开始创建。默认只保存原图，可勾选额外生成三视图；处理中禁止关闭与重复提交，失败保留图片/名称并可重试，成功后能勾选用于创作。
- 新增 `POST /api/character-profiles/from-image`，使用当前 Chat 绑定分析可见外观并保存名称、描述及原图；服务端校验真实签名/大小，无可辨认人物返回 422，模型资料无效返回 502，分析失败不新增人物。三视图沿用已有 generation 记录与回填流程，提交或生成失败保留已建档资料及原图。照片分析不凭外貌猜测真实姓名、族裔、国籍、语言或声音。
- 验证：人物接口/原型专项测试 **10/10** 通过（真实服务 + SQLite + 本地模拟上游），覆盖原图字节出站与落盘、非法输入提前拦截、无人物/坏 JSON 不建档、名称覆盖和三视图失败保留原型。生产构建通过，修改的 6 个源码/测试文件 lint **0 警告/0 错误**；全仓 lint 无错误，历史 output 文件仍有警告。
- [桌面验收脚本](output/playwright/verify-character-from-image.js)在原应用 `127.0.0.1:5173` 通过 **17 项**检查：显式提交、超限提示、默认不生图、加载锁定、失败保留输入与重试、勾选并选用到创作栏、三视图提交失败保留原型、取消与状态复位、1440×1000 / 1280×720 无窗口溢出。[验收记录](output/playwright/character-image-proof-utf8.log)、[实际新增入口](output/playwright/character-image-button.png)、[上传预览](output/playwright/character-image-preview-1440.png)、[1280 桌面](output/playwright/character-image-preview-1280.png)。浏览器使用真实的 6 个人物和本地参考图，写操作/模型结果用响应桩；生产人物库未修改，也未调用真实付费上游。真实 `:3001` 新接口返回 400 `CHARACTER_IMAGE_REQUIRED`，证明运行服务已加载新代码。

## 2026-10-06：优化器对白错误自动修复，继续生成新视频

- 用户明确：重新生成是因为旧视频内容有问题，不能用“查看旧视频”代替修复生成流程。本次添加的旧视频恢复按钮、对比面板及相关状态推断全部撤回。
- 普通 H3 视频和长视频导演改写接入 `repairH3DialoguePolicy`：重复/改写的台词在对应镜头就地修正；遗漏、错序、错角色等自动请求完整修复一次。修复服务不可用或结果仍有错时，提交规范化后的本次原剧本继续生成，保留人物、音频和图片素材绑定。
- 标点/空白按原剧本还原，数字小数点等有语义的符号不忽略；不得在镜头外追加重复台词和规则附录。记录修复方法和修复前稿件到 generation meta 与该次资产 input_json，便于排查，用户不需要修复优化器输出。
- 零费用验证：完整测试 **335/335** 通过；模拟 Chat/AutoDL 通过真实应用服务证明重复、改写、遗漏台词自动修复后每次只有一个新视频提交；长视频测试证明导演漏台词会修复后继续，不丢原有身份/风格约束。构建通过，修改文件 lint 无警告或错误；全项目 lint 的历史生成文件有警告，无错误。
- 实际打开 #408 第四个版本确认没有“查看旧视频”按钮，重新生成入口和 2 图/1 音频复用保留。历史失败提示改为说明上次中断及新流程会自动修复，数据库旧记录不改写；修复验证阶段未调用实际付费生成。
- 用户随后要求“继续”，实际重试 #408 一次，新增资产 **1305（版本5）**，请求 ID `a8cfc87a-01bf-46b4-a834-c00e7d82151a`，已生成、保存并完成后处理：`media/video-408-4-1791274991902.mp4`（12,359,905字节，768×1344，48fps，10.125秒，AAC音轨）。纠正原剧本的背景编号：实际 `<Picture 1>` 是庙宇，`<Picture 2>` 是人物；保留原台词、2图/1音频、10秒9:16 768p、电影质感及48fps。实际提交稿台词与对白盒都只有1次，无尾部规则附录；没有重复提交视频。抽帧确认人物在庙宇前持机自拍，后半段闭口；未逐字试听音频，不声称实际对白已核验。
- 修复真实重试暴露的任务状态污染：创建任务时保存 `meta.active_asset_ids`，终态只汇总本次及重叠并行任务；历史失败资产保留，同批部分失败仍正确显示。为已验证的1305补记当前范围后刷新，#408 已为 `completed/done`，三个旧失败资产未改动。新集成用例覆盖旧失败→新成功、刷新不回退失败、当前批次部分失败与再生成视频；完整测试 **336/336** 通过，最终构建（`index-Fd8wxG_H.js`）及修改文件 lint（0警告/0错误）通过。
- 桌面真实链路验收（1440×1000，原服务 `127.0.0.1:5173`）：修复打开视频详情仍默认第一版、当前版本状态误用任务总状态的缺陷；默认展示最新视频，轮询不夺走手工版本选择。实际从画廊进入 #408 自动选中版本5，新片 `readyState=4`，播放时间推进到0.724266秒，无解码错误；切到历史版本1仍显示失败，回到版本5显示已完成，没有“查看版本”恢复按钮。侧栏控制两次超时后明确告知并改用已安装的 Playwright 本机浏览器验证；没有启动替代服务或 mock 实际页面网络。

## 2026-10-06：H3 出站正文不再追加对白规则，台词只朗读一次

- 用户报 #408 版本 2 生成视频里同一句粤语台词被读了两遍。根因就是上一轮“对白硬性规则”的做法：正文里已有 `<d [Cantonese]>我而家系广州，我需要三百人仔買飞返香港，salute</d>`，末尾又跟了一段 `对白硬性规则：…以下为逐字台词校验清单：` 并把同一句再写一遍。指南也确认 H3 是视频模型：`<d>[Language] …</d>` 只出现在镜头时间线，`(Sx)` 与音色写在盒外，画面可见文字用英文双引号，两个声音字段不重复台词——**提示词格式以外的东西一律不带进去**。
- 因此 `server/h3-dialogue-policy.ts` 重写为“只归一化 + 只校验、绝不追加”：不再生成任何规则段、校验清单或附录；`<d [Cantonese]>`、`</d >`、`<d> [English]` 统一成官方写法 `<d>[Cantonese] …</d>`；剧本里的 `说：“…”` 在**原位置**转成 `<d>` 盒而不是另起清单；历史遗留的 `对白硬性规则：…` 块（含其中重复的台词）在提交前整段删除；只出现在 `summary`/`overall_soundscape`/`non_diegetic_music` 的 `<d>` 被删除；`<scenetrans>`/`<cutoff>` 原样保留，跨切台词只在两段之间拼接校验、不算重复。台词文字与标点始终取自剧本，粤语仍按人物原型（粤港澳/香港/澳门/广东/粤语）判定。
- 剧本没有任何台词时，出站正文保持原样并删除所有 `<d>` 盒：优化器自创的台词不会被朗读，也不再追加“本段没有对白”的说明。剧本有台词而对不上时，在调上游之前以 422 `H3_DIALOGUE_MISMATCH` 失败（重复、改写、角色不符、含有未提供的对白、遗漏、错序），长视频导演改写同样受这条约束——宁可停下来让用户改剧本，也不再交出会被重复朗读且照样计费的提示词。写手 system prompt 同步加上“不得输出校验规则/清单/附录、`<d>` 后紧跟语言标签、每个说话事件只出现一次”的硬约束，并移除旧的 `<d>[Language]` 占位引导。
- 验证（零付费）：`tests/h3-dialogue-policy.test.ts` 以 **#408 的真实历史正文**为固定样本（[样本](tests/fixtures/h3-dialogue-408.json)），断言规范化后该句只出现 1 次、语言标签修正、附录消失、结尾停在 `non_diegetic_music`、再次规范化幂等；`tests/autodl-h3-character-optimize.integration.test.ts` 让同一份写手稿经**真实服务**发往模拟 AutoDL，断言上游 `prompt` 里该句只出现一次且 `(S1)`/`<Audio 1>` 对应保留，重复或缺失台词时上游一次都没被调用；`tests/long-video.test.ts` 覆盖长视频导演改写路径的同样行为。相关文件（对白边界、写手提示、四个测试文件）严格类型检查与 lint 全绿，`npm run build`（`tsc -b` + vite）通过。
- 历史数据未改动：#408 的旧请求体、旧提示词与两个失败/成功尝试原样保留，重放只用于证明修复后的出站稿形态，没有提交任何付费生成。
- 顺带堵住同源的第二个入口：**2K 提升**（`POST /api/generations/:id/video-regeneration`）本来把当时那份提示词原样重发给官方，历史记录里正带着重复台词和规则段，点一次就会把缺陷再送一遍、再收一次钱。现在这条路径也先过同一道对白边界，但因为视频已经生成过、台词不能再改，所以用收敛模式：多出来的那份 `<d>` 直接删除、语言标签规范化、剧本无台词标记时以实际提交稿为准，不因对不上而失败。`tests/minimax.integration.test.ts` 的 2K 用例把库里的 `prompt` 改回带附录的旧形态后断言官方收到的正文只剩一句台词。

## 2026-10-06：人物原型不再关掉“提示词增强”，改为强制 H3 结构改写

- 用户报的两个现象是同一处缺陷的两层：① 人物原型一选上，“优化”复选框就被 `disabled` 并自动取消勾选，界面直接不给开；② 因此提交的是原始剧本加一段中文「人物原型对应关系」说明，**没有任何 H3 section**（#408 的 `content_prompt` 就是这个样子）。根因：`src/components/Composer.tsx` 在选人物时 `setOptimizePrompt(false)` 且 `disabled={loading || usingCharacterProfiles}`、提交体固定 `optimize_prompt: false`；`server/index.ts` 里 `shouldOptimize = !characterContext?.profiles.length && optimizeRequested`，服务端也把人物请求排除在优化之外。
- 设计取舍：人物原型把“谁在第几张图、第几条声音”固定在数组位置上，只有 H3 结构改写能同时保住绑定并把剧本文本变成 H3；旧版优化会把中文绑定段落当普通散文改写掉。所以人物原型 + 优化 = 只允许 `h3_style`/`h3_context_ir`：创作栏在人物模式下固定显示「人物原型固定使用「模仿 H3」结构优化」（带原因 title），不再提供“旧版优化”单选项；服务端对 `optimize_mode: 'legacy'` + 人物原型返回 400 `CHARACTER_OPTIMIZE_MODE_UNSUPPORTED`，发生在建记录与调用 Chat/上游之前。非 AutoDL 视频家族不支持 H3 结构改写，人物请求按原剧本确定性提交并把原因写进 `optimize_warning`。
- 身份绑定优先于格式：写手拿到的是结构化人物简报（姓名、描述、固定 `<Picture N>`/`<Audio N>`，并被告知编号不可重排、必须落进 `subject_definitions` 与 `retention_analysis`、不得在末尾附绑定说明）。`ensureH3CharacterBindings` 先做一次定点补写（只补标签与对应 subject/retention 行，不动镜头与时间码），仍缺就回退到确定性人物剧本，把 `optimize_mode` 记为 `null`、`optimize_warning` 写成「人物原型身份绑定未通过 H3 改写校核（缺少 `<Picture N>`…）」——**绝不发出丢绑定的提示词**。
- 顺带修掉一个会让上面兜底永远走不到的死结：`assertPromptPreservesReferenceLabels` 原本把“优化结果少了某个 `<Picture N>`/`<Audio N>`”当硬错误（`H3_PROMPT_REFERENCE_LABEL_LOST`，整次生成失败）。现在人物绑定标签通过 `deferLabels` 让位给 `ensureH3CharacterBindings`，其余 `<Picture/Subject/Video/Audio N>` 的保真检查逐字不变。
- 验证（零付费）：新增 `tests/autodl-h3-character-optimize.integration.test.ts`（mock Chat + mock AutoDL + 真子进程 server + 真 SQLite）：断言写手收到结构化简报、AutoDL 实际收到的 `prompt` 是带全部 `<Picture N>`/`<Audio N>` 的 H3 结构且等于 asset `prompt`、`meta.optimize_provider=chat_h3_style`；漏标签先补写成功；补写失败则回退且 `optimize_mode=null`、出站稿仍带 `人物“角色2”` 与绑定标签；`legacy` 返回 400 且 create/chat 计数不变。`tests/h3-style-prompt.test.ts` 新增 3 组人物简报单测。`tests/autodl.integration.test.ts` 的人物用例保持 `optimize_prompt: false`，继续覆盖确定性路径与 `meta.optimize_prompt=false`。全量 **317/317** 通过（新用例已挂进 `npm test`），改动文件 lint 0 warning / 0 error，`tsc -b` 通过。
- 真实界面验收（[verify-character-h3-optimize.js](output/playwright/verify-character-h3-optimize.js)，[证据](output/playwright/character-h3-optimize-proof.log)，[截图](output/playwright/character-h3-optimize-composer.png)）：在 1440×1000 真机上选 `陈屿`+`许澈`，断言优化控件**可用且默认勾选**、固定 H3 说明可见、旧版优化入口消失、状态行显示 `… · 768p · 10s · 16:9 · 模仿 H3（人物原型）`；拦截 `POST /api/generate/video`（400 捕获护栏，未触达付费上游）确认提交体是 `optimize_prompt: true` + `optimize_mode: 'h3_style'` + 正确 `character_ids`，取消勾选后为 `optimize_prompt: false`，移除人物后旧版优化入口与可选策略恢复。另用 curl 对**真实在跑的 :3001**（`tsx watch` 已热重载）验证 `legacy` + 人物原型返回 400 `CHARACTER_OPTIMIZE_MODE_UNSUPPORTED`。

## 2026-10-06：接入 apiaw / Wan3（`w3.0-video`）作为可绑定视频供应源

- 来由：用户看到 [newapi.apiaw.com](https://newapi.apiaw.com) 的 `w3.0-video`（Wan3），要先用一张本地角色三视图真跑一条视频，再决定要不要接入。真实试跑 `task_trfXVD8h8R0olPq2rmOynRYcBColfNvv`（5 秒 / 480p）成功，产物 854×480、5.038 秒、30fps、H.264 + AAC，三视图身份保住了，场景与运镜是新生成的。**这次扣费 ¥1.19**；按像素×时长外推，10 秒 / 720p 大约是 ¥5–8，用户认为太贵，因此**取消了原计划的 10 秒 720p 付费验收**，最终验收改为零付费 mock 全链路。
- 两条与文档不符、但按实测实现的结论：① 文档要求 `images`/`audios` 是公网 http(s) 地址，**实测 850 KB 的 base64 data URI 被正常接受**，所以本机不需要公网隧道，沿用「本地 `/media/*` 先还原成 data URI」这条既有链路；② 文档默认 `generate_audio: true`，实测**显式传 `false` 仍返回非静音 AAC 音轨**（`mean_volume: -18.4 dB`），因此该字段直接不出站，不写一个与事实不符的开关。
- 实现：`server/adapters.ts` 新增 `apiaw` 家族（域名或 `w3.0-video` 前缀判定、`POST /v1/videos` 建体、`GET /v1/videos/{task_id}` 轮询、`APIAW_TASK_FAILED` 归一化、相对下载地址合成 `/v1/videos/{id}/content`）。`server/index.ts` 把 apiaw 并入 `STRUCTURED_VIDEO_FAMILIES`（本地素材内联），预检分支与 MiniMax 合并，参考素材解析器按提供方参数化：AutoDL / MiniMax 的既有报错码与文案逐字不变，Wan3 走 `APIAW_*` 错误码并被限制为 MP3 / WAV。
- 三个模式由输入推断且互斥：`text` / `keyframe`（首帧、尾帧）/ `reference`（参考图 ≤10、参考音频 ≤5）。时长 2–30 秒（比另两家宽）、分辨率只认 480p/720p/1080p（**没有 768p**）、画幅不含 `2:3`/`3:2`（不像 MiniMax 那样映射到邻近档位）。首尾帧与参考素材混用、超量、越界档位都在出站前返回 400。
- 验证（零付费）：`tests/adapters.test.ts` 新增 7 组单测（家族判定、模式互斥、枚举边界、`task_id` 优先的轮询路径、状态归一化含相对地址合成、编辑/2K 再生成的拒绝）。`tests/apiaw.integration.test.ts`（mock 网关 + 真子进程 server + 真 SQLite）断言上游请求体逐字段正确、本地素材变 data URI 且整个 JSON 里不出现 `127.0.0.1` 或 `/media/`、相对下载地址由 `providerMediaFallback` 补上 Bearer、产物落盘成本地 `/media/` 文件、`duration_sec` 优先取上游值并在上游不给时保留请求时长；负路径覆盖 6 类同步 400 与「FLAC 参考音频在后台任务里失败且不产生任何上游调用」。该用例已挂进 `npm test`。
- 明确不做/边界：人物原型（`character_ids`）暂不支持 Wan3——`compileCharacterReferences` 产出的是 H3 的 `<Picture N>`/`<Audio N>` 措辞，与 Wan3 的 `图片N` 合同不匹配，宁可显式报错也不发一份注定失败的请求；本机没有「参考视频」入口；视频编辑（`mode=edit`）与官网 2K 再生成都显式拒绝；长视频的 768p 档位会以 `APIAW_RESOLUTION_UNSUPPORTED` 明确失败，静默降级不在本版范围。**创作栏目前只走通用视频分支**（文生 + 首帧 + 480p/720p/1080p + 最多 15 秒）：Wan3 专用的参考素材/首尾帧控件与服务端的 2–30 秒上限尚未接到前端，服务端本身已可用（也可直接调 `/api/generate/video`）。
- **用户决定（2026-10-06，本轮收尾）**：① **不再做真实付费验收**——5 秒 480p 已花 ¥1.19，10 秒 720p 预估 ¥5–8，用户认为太贵；本轮验收证据就是零付费 mock 全链路加上那次真跑本身，不要再自作主张补跑付费任务。② **创作栏先保持现状**——Wan3 专用控件（尾帧、参考图/音频、2–30 秒上限）暂不加，避免与正在重写 `Composer.tsx` 的并发会话互相覆盖；需要时另开一轮专门做前端控件。
- 顺带修掉一个阻塞项：`src/components/Composer.tsx` 曾被编码损坏——161 行非法 UTF-8、多处字符串字面量被吃掉闭引号、5 处 `//` 注释把下一行代码吞进注释里，`npm run build` 在本次接入开始前**就已经是失败的**。用已有的修复产物复原后 `tsc`、`vite build` 通过，全量测试通过。**注意：另有一个并发会话仍在改这个文件**，前端控件改动需要与它错开。
- 证据：[文档 bundle](output/apiaw/docs-bundle.js)（`web.apiaw.com/docs` 是 SPA，正文从 JS 里抽出来）、[试跑产物](output/apiaw/wan3-probe-01.mp4)、[抽帧核对](output/apiaw/wan3-probe-01-sheet.png)、探针脚本 `output/apiaw/probe-datapath.mjs` 与 `output/apiaw/poll-download.mjs`。

## 2026-10-06：#408 提交失败：人物原型的 MP4 声音样本被上游拒收

- 现象：#408（`minimax_h3_zm_u24`，768p / 9:16 / 10 秒）在提交阶段失败，asset #1301 无 `request_id`，上游返回 `参数值非法`。库里 `meta.upstream_error*` 全为空，说明失败发生在上游受理之前，不是生成中或下载阶段。
- 根因：该任务用人物原型 `edison` 的声音样本，文件是**带画面的 MP4**（HEVC + AAC，7.92 秒，11.1 MB）。人物原型允许上传 MP4，后端也把它当 `video/mp4` 直发 `ref_audio_0`；但 AutoDL 当前工作流的官方 `input_rules.ref_audio_0.accept_types` 只有 `audio/mpeg`、`audio/wav`、`audio/flac`——文档的 `input_example` 里写着 MP4，规则里却不接受，于是整单被拒。同一份官方 schema 也确认 `resolution` 取值是 `768p竖`（后端映射正确）、`seed` 上限 `999999999999999`（#408 的 99404767830838 合法），所以失败不是这两个参数造成的。
- 修复：新增 `server/reference-audio.ts`。发送前把 MP4 的第一条音轨抽成 48 kHz 双声道 `pcm_s16le` WAV，仅在临时目录转换；本地 `/media/*.mp4`、内联 data URI、远程 `.mp4` URL 三条入口共用同一函数，人物原型走的是第三条到本地文件的那条。没有音轨、解码失败、转换后超过 `MAX_UPLOAD_BYTES` 分别报 `REFERENCE_AUDIO_CONVERSION_FAILED` / `REFERENCE_AUDIO_CONVERTED_TOO_LARGE`，都在调用上游之前，不会先建任务再失败；远程下载失败报 `REFERENCE_AUDIO_FETCH_FAILED` 并带上真实网络原因，不再被误判成「地址格式不对」。原 MP4 不删除、不改写，人物快照与历史记录里仍是原地址。
- 验证：`tests/reference-audio.test.ts`（真实 ffmpeg 造 2 秒「视频 + 440 Hz」MP4）断言产出合法 WAV、单一音轨、时长一致、源字节不变，以及无音轨/损坏/超限三条错误路径；`tests/autodl.integration.test.ts` 新增用例让 mock 上游按官方 `accept_types` 拒收 MP4，四条真实入口（本地文件、内联、远程、`character_ids`）都断言最终 `ref_audio_0` 是 WAV，并保留 `768p竖`、时长与原种子，人物快照仍存原 MP4。
- **原素材复核**：用 #408 的真实图片、真实 MP4 声音、原提示词与种子，通过当前 Express/SQLite/转换/adapter 全链路重跑（上游按官方规则本地桩），得到 `data:audio/wav`、7.89 秒（源 7.92 秒）、1.51 MB（源 11.14 MB）、`768p竖` / 10 秒 / 种子 99404767830838，上游返回 `task_id` 进入 `processing`。源文件 sha256 不变，#408 历史记录未被改写。证据见 [修复复核](output/408-audio-fix-proof.json)。未向真实上游提交付费任务：#408 本身未被扣费（无 `task_id`），修复后的行为只在本机桩上验证。

## 2026-10-06：三视图身份参考与详情页原图可见

- 视频建档额外保存 `turnaroundImageUrl` 头肩身份参考，完整截图独立保留。自动与手动三视图均优先使用头肩图，缺省沿用完整参考；元数据记录实际参考类型。无有效 `crop` 时不制头肩图，修正单格末行的 ffmpeg 补白语法。
- #403 被上游内容规则拒绝；#404 被服务重启中断；#405 使用同视频头肩参考生成成功。单次试跑不能证明拒绝的唯一原因，也不能保证所有素材通过。此次收尾复用已有 #405 结果回填玛雅，10.13 MiB 图缩到 2048×1152（2.16 MiB）；Naomi 原型保持原样。证据：[回填记录](output/playwright/character-405-attach.json)、[卡片](output/playwright/character-405-profile.png)、[成功详情](output/playwright/character-405-detail.png)。未新增付费请求。
- 用户发现失败详情错误显示“当前无可用原图”：历史 `meta.image_url` 实际已存参考图，但详情页只传成功结果作编辑源。现直接显示“本次生成使用的参考图”，可查看原图；失败主按钮“重试生成”复用原参考、4K、16:9 和关闭优化；“按提示词生成”明确作为独立操作。成功结果编辑仍以当前成图为源，历史参考单独展示。
- [真实浏览器验收](output/playwright/verify-image-input-reference.js)：#403 完整截图 1392×688、#405 头肩图 520×420 正常显示，无 JS 异常或媒体 HTTP 错误；浏览器拦截重试核对输入，后端新提交为 0。[失败详情截图](output/playwright/image-403-reference-visible.png)、[成功详情截图](output/playwright/image-405-reference-visible.png)。
- 295/295 全量测试通过；最后的详情页改动再次通过生产构建与 lint（0 warning / 0 error）。API、数据模型、人物原型和测试说明已同步。

## 2026-10-06：人物原型桌面界面重做

- 人物库从创作栏内嵌长面板改为独立原生对话框：左侧搜索与紧凑图文卡片，右侧完整描述、完整参考图入口与单人物音频；三视图、停用/恢复折叠到原型管理。创作栏只显示入口和可移除的已选人物，长视频复用同一组件。
- 人物多选先暂存，点击“使用所选人物”才应用；取消/Escape不改变原选择。底部人物名单、已有素材的图/声音额度和超限原因持续可见。编辑改到右侧，保存按钮固定，失败保留输入，未保存修改提供继续/放弃。视频先选文件再显式开始，保留三视图消耗说明和建档成功/生成失败的独立反馈。
- [Playwright验证](output/playwright/verify-character-picker-remake.js)在真实应用通过26项检查；初始/最终使用实际服务的5个人物和本地参考图，写操作与模型流程用浏览器响应桩，不改变生产库或触达付费上游。覆盖选用/取消、搜索、保存重试、脏表单、停用恢复、视频显式提交及部分失败、长视频7图上限/解除、空库、读取失败/加载/重试；1440×1000和1280×720无窗口溢出且底部操作持续可见，无JS异常及非预期控制台错误。
- [实际桌面截图](output/playwright/character-picker-desktop.png)、[已选创作栏](output/playwright/character-picker-composer.png)、[1280×720额度场景](output/playwright/character-picker-1280.png)、[完整结果](output/playwright/character-picker-remake-proof.log)、[设计与验收边界](output/playwright/character-picker-remake-review.md)。最终 `npm run build` 通过，人物选择器与详情页 lint 0 warning / 0 error。重建期间发现详情页并行新增的参考图预览直接对可空 URL 调用 startsWith，仅补一处空字符串缺省保护，其余改动保留。

## 2026-10-06：人物原型改为从视频开始（「我给你一个视频，把里面的人做成人物原型」）

- 上一轮做错了入口：先做的是「已有参考图 → 生成三视图」，而用户要的起点是**视频**。这一轮补上真正缺的那半条链路：视频进 → 人物原型出。
- 新增 `POST /api/character-profiles/from-video`：本机 `/media/...`、data URI 或 `http(s)` 视频 → 抽帧（复用 `video-observation.ts`）→ 把帧按时间顺序交给视觉模型 → 拿到**名称、母语与口音、人物描述、最适合当参考图的帧号**（提示词模板在 `shared/character-profiles.ts` 的 `characterVideoDraftPrompt()`）→ 用选中的帧拼成网格参考图 → 建档 →（默认）顺手提交三视图。
- 新增 `server/character-video.ts` 的 `composeContactSheet()`：ffmpeg `hstack`/`vstack` 拼网格，最后一行不满时用 `pad` 补白而不是重复某一帧（重复帧会让模型以为是另一个视角）；帧尺寸不一致直接报 `CONTACT_SHEET_FRAME_SIZE_MISMATCH`，不拼歪图。
- 人物库工具栏新增「从视频创建原型」：选视频 → 上传 → 建档，界面按步骤说明当前在做什么，并把「建档后立即生成三视图」做成可取消的勾选（默认开，会多花一次生图）。三视图提交失败不把建档翻成失败，错误单独返回并在面板上显示。
- 参考图只能以 data URI 进人物库（`media()` 会按签名把字节收进 `media/characters/`），所以拼好的图先读成 data URI；超过 10 MB 时复用上一轮的 `shrinkImageForProfile()` 缩图，避免「帧太多拼得太大」变成一个防不住的建档失败。抽帧目录 `media/character-video/<key>/` 在建档成功或失败后都整目录删除——它是子目录，存储统计与孤儿清理都不管，留着就是永久垃圾。
- **顺手修了一个一直存在的验证漏洞**：根 `tsconfig.json` 是 `files: []` 的 solution 文件，`tsc -p tsconfig.json` 什么都不检查，而 `tsconfig.app.json` 只 include `src`——**服务端从来没有被类型检查过**（`tsx` 只剥类型不检查）。新增 `tsconfig.server.json`（`server/` + `shared/`）并挂进 project references，`npm run build` 现在真的会检查服务端。加进去当场查出两处：一个从未导入的 `randomUUID`（会在路由被调用的那一刻炸），以及 `characterProfileService.save()` 的入参类型比它实际支持的局部更新更窄。`tests/` 仍不在任何 tsconfig 里，加进去会带出 50 余处既有报错，留作独立清理。
- 验证：`tests/character-video.integration.test.ts`（mock 网关 + 真子进程 server + 真 SQLite + ffmpeg 合成素材，零付费）——按前端真实链路先 `POST /api/vchat/uploads` 再建档；断言抽帧数、`keep` 真的决定参考图（`[2,4]` → 2×1 网格，ffprobe 实测 640×240）、名称/语言/描述来自模型、参考图落进 `media/characters/`、抽帧目录被清空、每一帧都以 data URI 交给模型；负路径断言 `keep: []` → 422 不留空原型、模型返回非 JSON → 502 不留半成品、参数不合法时**不先花掉一次模型调用**；默认提交的三视图请求必须落在 mock 网关上（出现真实付费地址就等于测试在花钱），`generate_turnaround: false` 时不再产生任何生图请求。同文件另单测拼图网格、补白与尺寸校验。全量回归 **294/294** 通过，改动文件 lint 0 告警 0 错误，`npm run build`（现在含服务端类型检查）通过。
- **实际视频运行记录**（真 provider；脚本 [verify-character-from-video.js](output/playwright/verify-character-from-video.js)、[面板截图](output/playwright/character-from-video-analysis.png)）：把用户那段视频拖进「从视频创建原型」，建档成功——模型自己认出并起名 **玛雅·雷耶斯**，判断"族裔推断为拉丁裔或南欧混血，母语推断为英语，口音偏中性美式，英文对白标为 [English]"，并按契约如实写"眼睛颜色看不清"而不是编一个。参考图是 3 帧拼成的 1392×688 多视角截图，收进 `media/characters/`。
- 同一次真跑也验到了用户预判的那件事：**制图模型拒绝了 #403 三视图**——`上游请求失败（400）：非常抱歉，该提示可能违反了关于裸露、色情或情色内容的防护限制`。单次拒绝不能证明唯一触发原因。保留了用户要求的截图回退：建档不受影响，原型保留建档时拼好的多视角截图。界面上把这条路径说清楚了（`参考图没有被改动。制图模型拒绝这类参考画面时，原型继续用建档时拼好的多视角截图，可以直接使用。`），并用零付费桩验收（[verify-character-turnaround-refused.js](output/playwright/verify-character-turnaround-refused.js)、[截图](output/playwright/character-turnaround-refused.png)）确认提示文案与参考图都符合预期。

## 2026-10-06：人物原型「生成三视图」成为常规功能

- 需求来自真实使用：把一个视频做成人物原型时，先要有人物设计表（三视图），而当时没有入口——只能手工拼参考图、手工跑生图、再手工上传回人物库。用户明确要求走 GrokMaker 自己的生图而不是外部工具，并把它做成常规功能。
- 新增 `POST /api/character-profiles/:id/turnaround`：用原型现有参考图提交一次图片编辑生成，版式模板固定在 `shared/character-profiles.ts` 的 `characterTurnaroundPrompt()`（头肩像 + 正面/侧面/背面全身、纯白无缝背景、等身高同服装），人物外观取原型描述；原型缺参考图、缺描述或已停用时在提交前报错，不先建记录再失败。请求体可覆盖 `prompt` / `resolution`（默认 4k）/ `aspect_ratio`（默认 16:9）；默认关闭提示词优化，避免优化器改写版式。
- `createImageGeneration` 新增可选 `character_profile_id`。生成成功收尾时把第一张可用图片读成 data URI 写回该原型参考图，其余字段保持不变。回填点在标记 `completed` **之前**，轮询方一看到完成，参考图就已经是新的；回填失败只写 `character_attach_ok=0` / `character_attach_message` 并把原因显示在人物库面板，不把已经成功的生成翻成失败——图仍留在生成记录里。
- 真实付费验收（用户授权，provider 20「gpt-image-2【6分/张】」/ gpt-image-2.5，1440×1000 实际桌面应用点击按钮）：**#402** 出图并自动回填成功，Naomi Clarke 的参考图换成 `/media/characters/235016a0….png`（3840×2160 四视图设计表：头肩像 + 正面/侧面/背面全身、纯白无缝、不透明淡粉连衣短裙），刷新后卡片显示新图。**#401** 是修复前那次真实失败，暴露了一个只有真实 provider 才会出现的问题：4K 三视图 PNG 实测在 4.7–10.2 MB 之间浮动，#401 是 10.24 MB，正好越过 10 MB 参考图上限，回填被拒（`character_attach_ok=0`，"人物图片过大，最多 10 MB"）。
- 修复：新增 `shrinkImageForProfile()`（`server/character-profiles.ts`），生成图超过上限时按档位缩图——2048 像素无损 PNG → 1280 像素 PNG → 1280 像素 JPEG——再回填，档位取舍记录在 `meta.character_attach.shrunk`，界面提示补一句"已缩到 N 像素后回填"。缩图输出走系统临时目录，不在 `media/` 留中间文件。`CHARACTER_IMAGE_MAX_BYTES` / `CHARACTER_AUDIO_MAX_BYTES` 提成常量，`media()` 与缩图共用同一个数，避免两处上限各自漂移。
- 两个回填标量加入 `SLIM_META_SCALAR_KEYS`（22→24），因此画廊列表和轮询用的精简载荷就能区分「生成成功」与「生成成功但回填失败」；完整载荷另有 `character_attach` 对象与 `character_profile_id`。人物原型面板新增“生成三视图”按钮，提交后每 3 秒轮询一次生成记录，结束即刷新人物库并给出结果提示。
- 验证：`tests/openai-image.integration.test.ts` 新增端到端用例（mock 网关 + 真子进程 server + 真 SQLite，零付费）——建原型 → 提交三视图 → 上游必须收到 multipart、模板版式文案与原型描述、参考图字节即原型现有素材 → 生成 `completed` 时原型参考图**已经**换成结果字节、名称不变 → `character_attach_ok=1` 且 `character_attach.profile_id` 与 `character_profile_id` 一致；三种前置校验（原型不存在 404、无参考图 400、已停用 409）都在建记录与触达上游之前拦下，`edits` 保持 0；同用例第二次提交改由模拟上游返回 ffmpeg 现生成的 3840×2160 噪声 PNG（>10 MB），断言上限内的图原样落库且不写 `shrunk`、超限的图缩到 ≤10 MB 后落库且仍是浏览器能显示的 PNG。`tests/character-profiles.test.ts` 单测模板固定四视图、带上描述、不夹带语言/方言/对白标签，以及 `shrinkImageForProfile` 缩图后保持 PNG 无损且不在 `media/` 留中间文件。
- 真实桌面应用浏览器验收：[UI 契约脚本](output/playwright/verify-character-turnaround.js) 与 [真实链路脚本](output/playwright/verify-character-turnaround-live.js)（[真实链路日志](output/playwright/character-turnaround-live-proof.log)、[面板截图](output/playwright/character-turnaround-panel.png)、[真实回填面板](output/playwright/character-turnaround-live-panel.png)）。UI 契约在零付费前提下确认 4 张卡片都出现按钮、点击后生成中提示落在正确卡片且其余按钮全部禁用、两次轮询后才出现完成提示、只提交一次 POST、浏览器零付费生图请求、零控制台错误、零 HTTP 错误；未知原型经真实服务确认返回 404。人物库刷新会重建 `<audio preload="metadata">`，浏览器随之中断未完成的取样请求（`net::ERR_ABORTED`），脚本把它与真实加载失败分开记录。
- 全量回归 **292/292** 通过，改动文件 lint 0 告警 0 错误，`npm run build` 通过。API、数据模型、人物原型与测试文档同步更新。

## 2026-10-06：人物原型不再覆盖剧本的声音与语言

- 用户反馈：带人物原型提交视频时，实际出站 prompt 被追加“保留剧本明确指定的语言；普通中文对白标为 [Chinese]…”“人物设计图中的多视角…”以及整段“对白硬性规则：无对话，无对白，无旁白…所有人物保持嘴唇闭合…”。用户剧本本身已写明“无对话，无旁白，无音乐”，追加内容与之重复且冲突，并夹带本次不需要的语言标签与末帧规则。
- `shared/character-profiles.ts` 恢复为只描述人物身份、素材编号与声音参考：移除按人物追加的语言/方言规则与 `[Chinese]`/`[English]`/`[Cantonese]` 标签指令，移除“实际末帧决定起始场景和姿态”“没有对白要求时不凭空增加台词”等属于剧本和长视频承接的规则。语言与粤语判定继续由提交边界的 `server/h3-dialogue-policy.ts` 按角色与稳定说话人编号负责，`characterUsesCantonese` 判定不变。
- `server/h3-dialogue-policy.ts` 无对白分支先看剧本是否已自行声明声音安排（无对白/无对话/无旁白/画外音/台词/人声/口型，或 `no dialogue` 等英文写法）：已声明时原样提交，不再追加规则块，只移除优化器自创的 `<d>` 台词盒；未声明时才补一句“本段没有对白”。追加文本同步缩短，并去掉“所有人物保持嘴唇闭合”这一超出“无对白”的越界约束。明确台词始终优先，粤语标签逻辑不受影响。
- 验证：真实服务→模拟 AutoDL 上游链路新增用例，提交“角色原型集成测试·自有声音：…无对话，无旁白，无音乐”并带人物原型，断言出站 prompt 与 generation/asset 记录均为剧本原文加人物身份编号，`无对话` 只出现一次，且不含 `对白硬性规则`、`Dialogue: none`、语言标签、方言与末帧规则。完整回归 289/289 通过，改动文件 lint 0 告警 0 错误，`npm run build` 通过。未向付费上游提交生成。

## 2026-10-05：单段重做与整条长视频重做

- 分段标题旁新增“重做第 N 段”；保留旧素材、准确 asset 和请求记录，以新尝试版本生成当前段。前端带 `expectedAttempt`，旧版本重复请求不新增尝试；处理中、原尝试仍 pending、后续已依赖末帧或已有整条成片时拒绝，并在按钮旁显示原因。
- 总览新增“重做整条长视频”，通过 `POST /api/long-video/jobs/:id/redo` 和独立幂等键复制当前分镜、故事与逐字对白、人物快照、导演、视频绑定及画幅设置，另建 draft 任务/item；保存 `redoOfJobId` 和返回原任务的链接。不调用模型、不继承旧素材与检查状态，确认后从第 1 段开始；原任务与成片完整保留。
- 服务重启时将已有源视频的中断检查恢复为 review，包括已暂停的历史任务。#399《异星骨域》的首段原“检查中”已恢复可编辑、可重做，不需先启动整条生产。
- 23/23 长视频、归属和分镜专项回归通过；前端生产构建、服务端严格类型检查通过，改动文件 lint 零告警零错误。API、长视频使用说明及数据模型同步更新。
- [真实桌面验收](output/playwright/long-video-redo-proof.json)：1600×1000 实际 Vite 应用，任务写请求转到隔离真实服务与内存 SQLite，上游仅使用本地样本；验证“整条重做→独立四段 draft（零模型调用）→开始第 1 段→原任务不变→返回原任务→单段重做→attempt=2、新 asset、旧 asset 保留、其他段不变”。原句与 Cantonese 标签均保持，控制台零错误、无横向溢出。[两个入口](output/playwright/long-video-redo-both-controls.png)、[整条重做草稿](output/playwright/long-video-redo-whole-draft.png)、[单段重做结果](output/playwright/long-video-redo-single-result.png)。未向生产任务提交付费生成。

## 2026-10-04：长视频计划失败原任务重试

- #399 在故事拆分阶段遇到聊天上游502，尚无分段。新增错误提示旁的“重新生成计划”，在原任务/item内保留故事、人物快照、导演和视频设置，使用当前聊天绑定；成功停在计划待开始，由用户另行开始视频生产。
- 新增 `POST /api/long-video/jobs/:id/retry-plan`：仅允许失败且无分段的任务；处理中的重复点击、已有计划或已完成任务返回409；再次失败仍可重试。新失败阶段明确为“分段计划生成失败，请重试”。
- 21项长视频/归属/分镜回归、前端构建、服务端严格类型检查及零告警lint通过。实际运行后端验证已完成任务拒绝重拆（409）。
- 实际桌面应用确认 #399 按钮可见；隔离真实长视频服务（内存SQLite、受控聊天响应）验证点击→拆分中→502后恢复入口→再次点击→四段计划待开始。[验证结果](output/playwright/retry-plan-proof.json)确认原快照保留、同item #399、零视频提交；[实际页面截图](output/playwright/retry-plan-live.png)。浏览器无控制台错误。未调用付费上游，生产#399保持原失败记录。

## 2026-10-04：纯桌面 Web 与长视频单 item 归属

- 用户明确整个项目只面向桌面 Web，已写入 [项目约定](AGENTS.md) 与 [UI规则](docs/conventions.md)，并移除 [验收规则](docs/testing.md) 中的手机适配要求。
- 长视频预留一个视频 item；分段、重试及本地成片都成为同 item 的 assets。准确尝试账本解决同 item 下轮询误取旧结果；任务汇总状态不受一个旧段的成功/失败覆盖，原请求仍 pending 时禁止重提。
- 《空座》归并为 #391：第1段 #1276、第2段旧尝试 #1277、当前第2段 #1278、第3段 #1279、45秒成片 #1284，共5个素材。原 #392/#393/#394 请求行、输入、供应源元数据与审计快照保留；旧详情指向父 item。已中断的迁移/成片链接可幂等恢复，同任务空根残留归入来源审计。
- 桌面画廊只显示一张45秒/×5卡；详情默认成片，显示可辨认的视频封面、段号/尝试并可独立切换；分段与分镜检查入口指向同一任务。当前使用的素材不可单独删除，外部复用素材原item与共享文件保留。
- [真实桌面验收](output/playwright/long-video-single-item-proof.log)通过：1440×1000和1280×720、一张卡/五个素材、成片解码、当前/旧尝试切换、工作区对应#391；无新增控制台错误、相关HTTP错误或视频生产提交。[桌面详情](output/playwright/long-video-single-item-detail.png)。
- [保存性证明](output/long-video-items/preservation-proof.json)确认原成片、4个源视频hash、原始输入及请求账本不变；接受状态、裁剪、分镜报告内容/指纹/检查时间保留（读取时派生stale标志不计入内容）。保留原电影，未重新生成、重新合成或修改媒体。
- 单item迁移/外部复用/中断恢复与同item逐段精确asset测试已接入默认回归；最终 [全套278/278通过](output/long-video-items/full-tests.log)，[前端构建](output/long-video-items/build.log)与服务端严格类型检查通过，[lint零告警零错误](output/long-video-items/lint.log)。额外修正既有测试的不稳定因素：Agent随机端口先用fetch验证；图片重启测试让mock请求真正保持pending，避免与瞬间完成竞速。

## 人物原型与《空座》768p计划（已完成）

- 新增可复用人物库：名称、描述、图片与可选声音，前端支持上传、编辑、停用/恢复与选用。后台本地内容哈希存储，素材完整写入后原子发布，原型修改不影响任务快照。
- 长视频创建与 AutoDL 多图音频创作栏已接入；视频和长视频后台均按当前绑定校验能力。最多9图/3音频，长视频为承接帧预留2图；独立编号、角色映射、实际素材与上游请求证据逐次保存。
- 承接实际末帧仍在图片首位，人物图随后追加；声音顺序不随图片偏移。使用原型按原始剧本生成，避免优化改写素材映射；有声音样本时连续模式也需人工试听后接受。
- 用户两张宇航员设计表已保存为陈屿、许澈，未添加声音样本。《空座》45秒/三段各15秒/768p/16:9：降落 → 洞穴与巨型生物机械空间 → 空驾驶座亮起并转向两人。任务 `e637933c-8e0c-49b2-a057-4e16783acddc` 保持 draft，未提交新视频。
- 全量263/263通过；包括三音频字段传输、独立编号、无声音、并发同素材立即完整可读、停用、幂等和历史快照恢复。真实UI验证图片加载、上传/编辑/停用、选用、768p提交与刷新恢复，390px无溢出；普通创作栏请求捕获验证人物IDs、15秒、768p及关闭优化，无付费上游提交。实际音色效果未收费试听。
- 合同：[人物原型](docs/character-profiles.md)。证据：[真实页面](output/playwright/character-profiles-proof.log)、[创作栏传参](output/playwright/character-composer-proof.log)、[回归](output/character-profiles-regression.log)、[保存计划](output/empty-seat-draft.json)、[手机界面](output/playwright/character-profiles-story-mobile.png)。API、数据模型、架构、测试说明已同步。

## 2026-10-02：长视频流程常态化（已完成）

- 新增独立「长视频」工作区：完整故事 + 30–300 秒目标 → 确定性 10–15 秒分段 → 当前文字绑定拆分计划 → 逐段生成/画面检查 → 接受 → 精确合成和下载。
- 持久化 `long_video_jobs`，复用原 `generations` / `media_assets`、上游请求证据与本地下载；独立创建幂等、逐段提交键、暂停标志、服务重启恢复、显式新尝试均已接入。
- 后段使用前段已接受保留区间的真实末帧；额外身份参考仅来自同结尾场景的已接受末帧。换场景排除旧场景固定照片；画面模型据实际末帧修正下一段起点，有问题时连续模式停下。
- 裁剪改变后重新抽帧、清除旧结束描述，必须核对新末帧；已接受段锁定。输出先归零时间戳，再按24fps完整帧裁切，真实帧数/视频轨时长检查及完整解码通过才发布。
- 验证完成：长视频专项 **9/9**，默认全量回归 **259/259**，前后端类型检查、构建和零告警 lint 通过。含未知提交不自动重付费、裁剪清除旧状态、非零视频 PTS 下检查末帧与真实成片末帧一致。修正 MiniMax 测试随机抽到 Node fetch 禁止的3659端口造成的启动误报。
- 真实 UI：当前文字模型拆出45秒三段计划，复用#388/#389/#390，真实图片检查识别终段回街；在页面裁为262帧、核对新夜店末帧后接受，并由新合成接口交付 **40.916667秒 / 982帧 / 864×480 / 24fps**。没有新增视频生成；拆分与检查调用当前 Chat 绑定。
- 真实浏览器刷新恢复 completed + 3段accepted；成片起点、15秒和30秒接缝、结尾均实际播放推进（readyState=4，无媒体错误）。attachment下载HTTP200、中文文件名和完整下载成功，390px手机布局无横向溢出。检查记录在接受后显示为历史信息，分段卡片显示实际保留时长。
- 证据：[结构化浏览器验收](output/playwright/long-video-product-proof.json)、[桌面](output/playwright/long-video-product-desktop.png)、[手机](output/playwright/long-video-product-mobile.png)、[最终回归](output/long-video-regression-final.log)、[真实任务](output/long-video-verified-job.json)。浏览器媒体的预加载/seek会正常取消旧Range请求，证据保留这些取消并单列；无新增控制台错误、异常请求失败或HTTP错误响应。
- 功能合同见 [长视频生产](docs/long-video.md)，API、数据模型、架构及默认测试命令已更新。

## 2026-10-02：超过 15 秒的视频实测

- 用现有 AutoDL.Art / `minimax_h3_zm_u24` 绑定真实生成三段 15 秒视频：#388/#389/#390，asset #1273/#1274/#1275。按“街头战斗 → 车旁脱身与进夜店 → 夜店反击”拆分用户故事，第二、三段使用固定人物参考与上一段实际尾帧。没有修改供应源绑定，也没有增加 API 或前端入口。
- 三段源视频均为 864×480、24fps、362 帧、15.083333 秒。裁回各 360 帧后得到 45 秒 / 1080 帧的原始拼接；两处边界的画幅、服装与主要环境能承接，有轻微姿态和机位变化。
- 真实视觉检查发现第三段 10.916667 秒后从夜店回跳街头；可能是旧场景人物参考的背景泄漏，未做额外付费 A/B，不能宣称根因已证实。删除回跳结尾后交付 **40.916667 秒 / 982 帧 / 854×480 / 24fps** 的连贯实验片，没有重复、冻结或减速补时。原文要求的夜店背靠背特写结尾尚未实现。
- 验证：最终视频完整 ffmpeg 解码通过；真实工作台详情播放第一段通过；浏览器播放最终视频，跨 15 秒、30 秒接缝和结尾均正常推进、readyState=4、无媒体错误。实验与提示词、幂等恢复脚本、接缝抽帧、实测清单、剪辑脚本和播放证据见 [实验说明](experiments/neon-long-video/README.md)。应用源码未变，此次未重复运行整套应用测试。

## 当前状态

- 已完成 Grok Imagine 风格的历史画廊、浮动生成栏和多资源详情工作区。
- 图片生成/编辑、文生视频、图生视频和视频续作均使用统一 generation + media_assets 模型。
- 详情续作追加到同一 generation，主页生成创建新 generation。
- 历史支持分页、搜索、图片/视频筛选、状态筛选、归档和删除。
- 画廊分页按批次稳定追加，每页内部保持瀑布流，懒加载媒体按生成比例预留高度，避免旧卡片重排和页面突跳。
- 主页生成仅在首次创建时自动进入详情；后台轮询只更新记录，返回画廊后不会再次触发详情导航。
- 视频卡片按视口懒挂载，任务轮询只更新处理中记录。
- 任务阶段、结构化错误、可重试提示和本地下载恢复已接入界面。
- 健康状态拆分为本地服务、xAI 上游和存储。
- 已加入存储统计、孤立文件预览和确认清理。
- 已加入幂等提交、限流、文件大小限制、CORS 允许列表和安全错误清洗。
- 接口配置改为独立全屏页，不再塞进画廊。
- 供应源（账号/Key）与能力绑定分离：Chat / 图片 / 视频各自选择供应源和模型。
- 能力测试：先拉模型列表并按能力过滤，再测连通；Chat 轻量 completions，图片/视频只确认目录。
- 普通轮询和服务启动不再自动重新下载失败资源；只有用户针对具体 asset 操作时，视频才按 asset 级 `request_id` 回源，图片/旧数据按该 asset 的 `remote_url` 重试。
- Provider 返回的受保护媒体地址若直接下载遇到 401/403，会改用当前能力绑定的 Provider Base URL 并携带服务端鉴权下载；API Key 不会发送给任意返回域名。
- 详情页失败资源只保留画布内一个“重新下载”入口，缩略图仅表示失败状态；资源级错误不再被 generation 级错误误判为全部可下载。
- 详情页操作文案按真实语义区分“重新生成 / 编辑图片 / 基于此图生成视频 / 编辑视频”，不再统一显示“追加”。
- 图生视频已按 xAI Image-to-Video 合同闭环：前端携带当前 ready 图片 `image_url`，后端转换本地媒体并发送 `image: { url }`；详情页缺少图片源时前后端都会阻止提交，避免静默变成文生视频。
- 修复同一 generation 多次生成视频错绑：每个 video asset 独立保存 `request_id`，轮询锁按 asset 隔离，旧任务不能再把同一结果写入后续占位；同时支持 Provider 返回 `/v1/videos/.../content` 相对地址。
- 图片生成不再前端硬编码模型，默认走设置页 image binding。
- 图片/视频服务端强制 allowlist：仅 `grok-imagine-image*` / `grok-imagine-video*`；绑定与生成均拦截 gpt/gemini 等。
- 生成任务 `meta.upstream_request` 记录实际发出的 `base_url + model + provider`，便于和中转站账单对账。
- 新增 Provider 家族适配层（`server/adapters.ts`）：agnes-ai 图片（无 `n`、`size/ratio`、`extra_body.response_format`、`extra_body.image[]` 编辑，`n>1` 串行合并）与视频（`POST /v1/videos` 创建、`task_id` 存为 `request_id`、轮询兼容路径、`completed→done`、`metadata.url` 下载、`seconds` 时长、`width/height/num_frames` 映射）已打通；设置页供应源表单提供「Agnes-ai 预置」一键填充；agnes 无 `/v1/models` 时健康探测走可达性检查并回退内置模型目录；agnes 视频编辑（未文档化）返回明确 `PROVIDER_VIDEO_EDIT_UNSUPPORTED`。
- 新增 AutoDL.Art MiniMax H3 专用适配：原始 Token 鉴权、文生视频 `minimax_h3_lightx2v_no_pic`、首尾帧 `minimax_h3_lightx2v`、多图多音频 15 秒 `minimax_h3_image_audio_to_video_v2_15s` 三条独立工作流按显式模式路由；统一保存 `data.task_id`、轮询 ComfyUI result、下载短期结果 URL。设置页加入 AutoDL.Art 预置，生成栏加入“文生 / 首尾帧 / 多图音频”互斥控件和完整缺失输入提示；图片和音频均支持 URL/base64，本地 `/media/*` 素材由后端转换为 data URI。
- AutoDL 视频“优化”优先走独立的 MiniMax 官方 H3-Context-IR：专用服务端 Key 和固定官方创建/查询端点，不复用任何供应源绑定；只上传文字与多图 Base64，不向优化接口上传视频或音频，成功后以 `content.prompt` 覆盖 generation 主提示词并交给 AutoDL，原文保留在 `meta.original_prompt`。Context-IR 的 `adaptive` 不回写 AutoDL 比例。官方 H3 失败后改用当前普通 Chat，按两条真实成功样本一致的六段式结构进行格式仿写；Chat 成功仍覆盖主提示词，Chat 也失败才保留原文。主调用失败任务、官方错误码和最终回退来源分别记录在 `primary_optimize_*` 与 `optimize_*`。
- AutoDL 视频生成栏新增优化策略三选一：官方 H3、直接模仿 H3、旧版普通优化；优化总开关仍可关闭。每个视频 asset 单独保存原提示词、请求策略、实际来源和原始输入快照，详情页策略标签能区分“官方 H3 → 模仿回退”。选中已有视频后可按其原素材和参数重新生成，新结果追加到同一记录，旧视频保留用于对比。
- H3 格式模仿及官方 H3 失败回退已改为真正的多模态 Chat：按稳定编号逐张发送参考图 Base64，只发送图片、不发送音频或视频；提示词强制逐图描述人物、服饰、构图和环境并默认隔离 `<Subject N>` 身份，避免用 `<Picture 1> and <Picture 2>` 合并多图人物。
- 多图 H3 模仿新增主体关系分析：LLM 先输出每张图到 Subject 的 `same_subject` / `different_subject` / `uncertain` 映射，用户在原提示词中用 `图1`、`图一`、`pic 1` 等编号给出的同一或不同主体声明优先覆盖视觉判断；页面显示带“图N”的参考缩略图和可见写法提示。新建页的“多图音频”模式可直接选择本地视频并生成宫格图；详情页选中已有视频时默认进入“提取画面参考”，也可切回“复用原素材”。提取模式按视频长度抽取 3–9 个时间点并根据实际张数合成一张带格号和时间戳的宫格参考图；合成图只作为一个 `ref_image` 上传，原视频不发送给 AutoDL，跨域或解码失败时给出可重新选择的恢复提示。
- 修复 AutoDL 多图任务重放把空 seed 转成 `0`：每次提交都由后端生成新的合法随机 seed 并保存实际值，重新生成不复用旧 seed；同时识别 AutoDL HTTP 200 内的业务失败 `code/msg`，不再统一误报“未返回视频任务 ID”。
- LLM/H3 优化审核失败不再静默使用原提示词：Chat 非 2xx、HTTP 200 业务错误、空结果都会停止 AutoDL 提交并在资源错误卡展示真实原因；官方 H3 失败但 Chat 回退成功时，详情页仍显示官方失败原因，双失败时同时展示两端错误。
- 修复服务重启导致优化/提交阶段视频永久卡在处理中：启动时将无 `request_id` 的遗留占位转成带恢复说明的失败态；优化阶段可手动重新生成，提交阶段不自动重提并提示先核对供应商任务，避免重复扣费。已有 `request_id` 的任务继续自动恢复轮询。
- AutoDL 视频生成栏移除“官方 H3”选项，新任务默认走“模仿 H3”，仍可切换“旧版优化”；后端保留显式 `h3_context_ir` 兼容历史记录，但未传策略的新请求不再调用官方接口。
- AutoDL 视频新增“风格图先转文字再控制 H3”：新建页可独立选择 1–3 张风格图，由当前多模态 Chat 抽取白名单 Style IR 并生成可编辑风格文字；识别中禁用生成，失败保留图片并提供重新识别/清除。风格原图不会占用 9 张内容图额度，也不会进入官方 H3、H3 模仿器内容图或 AutoDL 请求；最终风格文字会被强制保留，并随 Style IR、抽取模型和风格图数量写入 asset 输入快照及 generation meta。
- AutoDL H3 提示词优化的“导演方法”库扩展为共享数据驱动 catalog：52 个 active preset 按武侠 / 功夫、东方史诗 / 战争、科幻 / 奇观、奇幻 / 冒险、悬疑 / 心理、恐怖 / 灵异、都市 / 情绪 / 犯罪分组，覆盖胡金铨、黑泽明、卡梅隆、斯皮尔伯格、希区柯克、彭氏兄弟、诺兰、姜文、宁浩、乌尔善等，并可选轻/中/强；服务端为每个 preset 编译完整匿名 `DirectingMethodIR`，武侠 / 功夫组额外以 `action_dynamics` 区分动作幅度、速度和物理/光学效果，只把兼容的执行方法融入 H3 正文，不新增 section、招式、特技、伤害或超自然效果，也不污染 Visual Style IR。preset、力度、IR 与编译指令写入 generation meta 和 asset 输入快照，详情可见并可重放。
- 导演方法新增“分镜重构”和“叙事重构”：分镜重构在请求层默认开启，允许 LLM 在没有分镜时构造、已有分镜时重切；叙事重构默认关闭，开启后只重排已有事件、视点和信息释放。两者均不得新增故事事实或破坏关键帧、参考 retention、时长和比例；开关、IR 和 directive 随 generation/asset 快照保存并支持详情重放。
- 上游非 2xx 响应现在会解析并透出真实错误原因（如 agnes `UnsupportedParamsError: ...` / `image queue is full`），不再只显示裸状态码；HTML/超长正文仍会被清洗。
- 新增 OpenRouter 图片 provider 适配：设置页提供 `https://openrouter.ai/api` 预置和 `/v1/images/models` 模型目录；图片请求走官方 `POST /v1/images`，支持 `n`、比例/分辨率及 `input_references` 编辑参考图；`b64_json + media_type` 响应会落盘为本地资源，模型目录按 `architecture.output_modalities` 正确识别图片模型。
- 修复 OpenRouter `resolution` 400：Composer 的 `1k/2k` 小写值现在在适配层规范化为官方大小写枚举 `512/1K/2K/4K`。
- 本机 z-image 已接入 LoRA 参数：Composer 仅在图片绑定为 `local-z-image` 时显示 LoRA 文件选择器、绝对路径 fallback、权重输入和增删行；生成请求携带 `loras: [{ path, strength }]`，服务端保存到 meta 并以重复 `--lora path strength` 传给 WaterFish runner。普通浏览器不会暴露 File 的绝对路径，页面会明确提示并允许粘贴路径。
- LoRA 路径输入现在会自动去除首尾单/双引号（含中文引号），避免从 PowerShell 或资源管理器复制带引号路径时被误判为扩展名错误。
- Chat H3 仿写若给 `[Shot 1]` 写上 `At 00:00.000` 这类起始时间戳，校验器会直接剥掉而不是整单失败；后续镜头的 cut time 仍按官方格式规范化。
- AutoDL 多图多音频新增两条同源工作流：高速版 `minimax_h3_zm_u08` 与升级版 `minimax_h3_zm_u24`。两者与 `minimax_h3_image_audio_to_video_v2_15s` 契约一致（必填 `ref_image_0`、`ref_audio_N`、`duration ≤ 15`、`resolution` 枚举、`seed`），已加入 AutoDL 模型目录；多图模式下**视频绑定里显式写的工作流 id 优先生效**，未指定或多图以外模式仍按输入自动路由（文生 / 首尾帧 / 默认多图）。切换方式：设置页把视频能力绑定的模型改成对应工作流 id。
- 已实测：`minimax_h3_zm_u08` / `minimax_h3_zm_u24` **强制必填 `ref_image_0`**（只给 `prompt` 会返回 `缺少必填参数：ref_image_0`）；AutoDL 侧也没有 `_no_pic` / `_t2v` 版的 u08/u24（探测 6 个命名均返回「工作流不可用」）。
- AutoDL 工作流元数据源：`GET /api/v1/comfyui/workflows/{uuid}`（`input_rules` / `input_example` / `endpoint_info` / 计费）。据此修正两点：
  - 方形档只有老多图 `minimax_h3_image_audio_to_video_v2_15s` 没有；文生 `minimax_h3_lightx2v_no_pic`、首尾帧 `minimax_h3_lightx2v`、u08、u24 的枚举都含 `480p(1:1)` / `768p(1:1)`。1:1 现在**按实际工作流判定**（服务端 `AUTODL_SQUARE_UNSUPPORTED_WORKFLOWS` + 生成栏比例菜单），不再按「多图 = 不支持」一刀切；判定表放 `shared/autodl-workflows.ts`，前后端共用，避免两端漂移。已用 Playwright 实测：绑定 u24 时多图模式出现「1:1 正方形」，绑定 v2_15s 时隐藏。
  - u08 / u24 的 `ref_image_0` 必填但官方给了默认值 `blank.png`，所以纯文生（零图）也能跑这两条升级工作流：适配层在无参考图时显式补 `ref_image_0 = https://codewithgpu.ks3-cn-beijing.ksyuncs.com/comfyui_api/blank/blank.png`（32×32 近白图，即官方文档默认值）。**注意：空白图仍是一张真实条件图，可能让画面偏亮/偏白，成片需盲测确认**；首尾帧模式不受影响，仍走 `minimax_h3_lightx2v`。
- 视频资产输入快照新增 `model` 与 `workflow_id`：同一个 generation 反复追加不同工作流时，generation 级 `model` 只保留最新一次，只有资产快照能区分每条视频实际跑的是哪条工作流（A/B 对比与账单核对依赖它）；历史资产没有这两个字段。
- 新增 MV 任务链路（歌曲切片，仅后端）：`POST /api/mv/jobs` 接受歌曲音频（base64 data URI、`/media/...` 本地地址或 HTTP(S) 地址，也接受带音轨的视频），把源快照到 `media/mv/<id>/`，解码一次成 48 kHz / 立体声 / PCM s16le 母带，规划 10–15 秒的整数生产时间轴（首段从 0、逐段相接、末尾不足一秒按授权舍弃），用 `atrim` 按采样索引切出各段 WAV，并在返回前验证所有切片逐字节重组等于母带；`GET /api/mv/jobs`、`GET /api/mv/jobs/:id`、`DELETE /api/mv/jobs/:id` 提供列表、详情与删除。段音频 URL 形状与 AutoDL 参考音频一致，可直接作为 `reference_audio_urls` 提交。**尚无前端入口，也未接分段提交、结果校验与成片拼接。**

## 自动化验证

- `npm test`：覆盖供应源配置、原有生成链路、图生视频请求体、连续视频 asset/request_id 隔离、相对视频地址下载、普通刷新不自动重下载，以及 upstream_request 落库；包含 agnes-ai 适配层单测/集成测试、AutoDL 三工作流 mock 全链路测试（原始 Token、请求字段、task_id→request_id、统一轮询与本地下载），以及导演方法编译、H3 live-zone 注入、持久化与非法组合拒绝。
- `npm run lint`：0 errors；现有 `.tmp/chattest.mjs` 有 1 条未使用 `fs` warning，与本次改动无关。
- `npm run lint` / TypeScript 检查：以最新本地运行为准。
- MV 新增两项测试（共 21 项用例）：`tests/mv-timeline.test.ts` 用逐条 ffprobe 读回的 AutoDL 真实帧数做证据，验证时长量化公式与时间轴不变量；`tests/mv-audio.integration.test.ts` 跑真实 ffmpeg（缺 ffmpeg 时跳过），验证 44.1 kHz 单声道源被解码为 48 kHz 立体声母带、每段切片恰好 `duration × 48000` 个采样、全部切片重组等于母带，并用"整体平移一个采样"和"末段补 1 秒静音"两个反例证明校验不是空转。因仓库的 tsconfig 只覆盖 `src` 与 `vite.config.ts`，`server/` 与 `shared/` 的新模块另用一次独立 `tsc --noEmit --strict`（module/moduleResolution 均为 nodenext）确认无类型错误。
- 真实浏览器已验证 1440×1000 和 390×844：
  - 首屏 20 条、加载更多到 40 条。
  - 1440×1000 与 390×844 下加载更多后，旧卡片坐标保持不变，新一页从上一页整体底部之后开始。
  - 模拟处理中任务验证“生成后自动详情 → 返回画廊 → 轮询完成”，页面保持在画廊且卡片正常更新。
  - 搜索与各类筛选生效。
  - 76 条视频历史中首屏只挂载视口附近的视频。
  - 图片/视频多资源切换和视频播放正常。
  - 失败记录不再泄漏旧的上游 HTML。
  - 移动端徽标/提示词重叠和归档空状态已修复。
  - #98 失败图片显示“重新生成”；无图片源的视频操作禁用；选中 ready 图片后显示“基于此图生成视频”。
  - Playwright 拦截 `/api/generate/video` 验证请求包含当前图片 `image_url`，未触发真实付费视频生成。
- 真实本地页已确认图片绑定为本机 z-image 时出现 LoRA 区域；添加一行后可填写绝对路径与权重，参数摘要显示 `LoRA 1个（0.65）`。
- 现场排查一次 40 分钟未从 5% 推进的本机 worker：确认不是 xformers/Triton warning 导致；同一 Python/ComfyUI、合并 LoRA、1280×720、9 步独立复现约 57 秒完成。GrokMaker worker 增加默认 10 分钟总超时与 2 分钟无事件 watchdog，异常时只停止当前 worker 并把任务置为失败；可用 `WATERFISH_ZIMAGE_TIMEOUT_MS` / `WATERFISH_ZIMAGE_IDLE_TIMEOUT_MS` 调整。
- 已修复 ComfyUI embedded Python 的 xformers/Triton 版本错配：原 `xformers 0.0.31`（PyTorch 2.7.1 构建）替换为 `xformers 0.0.33.post2`（PyTorch 2.9.1），`triton-windows 3.2.0.post15` 替换为支持 Python 3.13 的 `3.8.0.post28`。C++/CUDA 扩展与 Triton 均已实际 import，`memory_efficient_attention` 和真实 z-image+LoRA smoke test 均通过；旧包备份在 `D:\Temp\xformers-backup-20260904-020343`、`D:\Temp\triton-backup-20260904-020634`。
- 通过 GrokMaker HTTP 实际生成接口复验：任务 #288 使用 `ZImage_70s_90s_80s_Merged.safetensors`（0.2）、1:1、1 张，约 1 分钟完成，状态 `completed/done/100`，资产 `ready`，且无残留 Python worker。
- 图推分镜 sanitizer 从“格式校验”升级为“校验 + 修复”：镜头 `timecode` 不再信任模型输出，改由 `duration_sec` 在服务侧累加重算；正文完全重复的故事方案会被去重，方案数量上限从 5 收敛到 3（与提示词的 2–3 个方案一致）；提示词要求 `story_script` 段落与 `shots` 严格一一对应，段首统一 `[景别·角度]` / `[景别·角度·运镜]` 标签。
- 新增“导演改写分镜”链路 `POST /api/storyboard/direct`：以图推分镜（或任意）故事正文为唯一事实来源，用 `compileDirectingMethod` 生成匿名 `DirectingMethodIR` + `camera_grammar`，编译成独立的中文分镜改写指令，只改“怎么讲”（景别、角度、机位、运镜、覆盖、节奏、剪辑触发、信息释放），不改“讲什么”。`shot_reconstruction` 默认 true（可重切镜头），`narrative_reconstruction` 默认 false（可重排已有事件）。响应返回改写正文、一一对应的 `shots`、本次实际改了什么的 `changes` 和用于审计的 `directing`。不生成媒体、不写入历史表。
- 图推分镜弹窗支持点选故事方案：选中项显示“改写目标”徽标，导演方法、力度和两个重构开关只对当前选中方案生效；改写结果可复制或“填入提示词”回到生成栏。桌面与移动端均无横向溢出。
- 修复 `SettingsView.tsx` 里被误命名为 `useProviderForTab` 的普通函数（在 `onClick` 中调用被 lint 判定为非法 Hook 调用），改名为 `applyProviderForTab`，`npm run lint` 恢复 0 error。
- 真实浏览器（Playwright，1440×1000 与 390×844）已验证：添加参考图 → 分析脚本 → 选中方案 2 → 选择导演方法与力度 → 导演改写分镜 → 复制 → 填入提示词；请求体携带所选方案的 `script`/`title`、preset、力度和两个开关，两个视口均无横向溢出。

- 新增核心词库 `server/realism-lexicon.ts`：触发条件（图片主体判断 / 提示词关键词 / 用户负面提示词抑制）→ 8 个词域 → 正面 / 运动 / 负面三桶 → 确定性编译，中英双语，`compact/standard/full` 三档密度**按域**取上限（恒真的通用底座若按总量截断会挤掉具体词域的运动规则）。互斥域（二次元 vs 实拍底座）按优先级消解并记录 `suppressed`。已实现并有 14 项单测，但**尚未接入 H3 提示词生成**。
- H3 改写合同统一语言规则：机器可读标记（`[Shot N] At MM:SS.mmm`、`<Picture N>`、`N/A` 等）保持英文且禁止翻译，散文（**含 `overall_soundscape` 与 `non_diegetic_music`**）跟随源提示语言。此前 system 总则要求中文散文、共享规则第 5 条却要求声音段写英文，两者冲突，模型实际按总则走。
- H3 共享规则新增第 8–11 条：微观真实层（不自主动作 + 手持不稳 + **明确写出什么不动**）、运动包络（起始—发展—收束）、动作动机与反向动作约束、反 AI 质感守卫。第 2 条由「amplitude and speed **only when useful**」改为运镜必须写方向/轴、幅度、速率与规则性（原措辞等于默认不写，是动作描写弱的原因之一）；第 5 条增加动作音绑定具体可见动作、环境音随运动包络收束。
- 修复 `h3-prompt-validator.ts` 的 `sentenceCount` 只认 ASCII 句读：中文 `。！？` 恒返回 1，声音段 1–4 句上限对中文完全失效。现英文句点仍要求空白或行尾（避免 `0.00`、`9.16` 被算成句号），中文句读直接计数。
- `requestH3StylePrompt` 与 `requestH3FormatRepairPrompt` 的 `maxTokens` 改为按源提示语言取值（英文 1800 / 中文 3200）——实测中文更省字符（约 0.27 倍）但更费 token（`cl100k` 约 1.85 倍、`o200k` 约 1.28 倍），原固定 1800 会让中文输出停在半句并连锁触发格式修复；格式修复提示词也不再要求输出英文。
- 测试同步：`tests/realism-lexicon.test.ts`（新增 14 项）、`h3-style-prompt.test.ts`、`h3-prompt-validator.test.ts`、`autodl.integration.test.ts`（H3 调用识别不再依赖固定 1800）。`npm test` 121/121 通过，两套 tsconfig 类型检查干净，`npm run lint` 仅剩既有 `.tmp/chattest.mjs` warning。
- 修复「Chat H3 模仿未通过」连串硬失败：两个真实失败记录（#998 `<scenetrans> 必须出现在跨切对白的连接两端`、#1000 `必须包含且仅包含 … 这些 section`）都是同一根因——`isRepairableH3FormatError` 是白名单，只放行 4 种消息，其余任何校验不通过都直接终止整次生成，格式修复通道形同虚设。现改为默认可修复（仅「提示词不能为空」无内容可修时放弃），并让修复提示词带上场景对应的 section 顺序、关键帧对齐行、voiceover/说话人格式与声音段句数上限；`<scenetrans>` 计数规则去掉冗余的 `=== 1` 分支并在报错里带上个数，Chat 生成指令第 4 条改为「每次跨切必须成对输出两个 `<scenetrans>`」。新增 2 项单测（成对通过 / 落单报错），`npm test` 123/123 通过，类型检查干净，`npm run lint` 0 error。
- H3 格式校验从「阻断」改为「提示」：校验失败不再终止生成。修复一次仍不通过时，改用 `normalizeH3Prompt` 的确定性规范化结果（时间戳归位 + Ref2VA 风格前导）照样提交给视频模型，并把原因写进 `optimize_warning`（generation `meta_json` 与资产 `input_json`）。前端顶部新增可关闭的黄色提示条（`.banner-notice`，12 秒自动消失，历史警告只在首次加载时播种、不会重复弹），详情页 context hint 也会显示「提示词格式校验未通过，已照样提交：…」。**注意：Chat / MiniMax 调用本身失败（网络、内容审核）仍然阻断**，只有格式校验降级为提示。`tests/autodl.integration.test.ts` 新增「格式漂移照样提交」用例（mock 返回缺 section + 落单 `<scenetrans>` 的草稿，断言视频仍创建、`optimize_warning` 有值、多出 1 次修复调用），`npm test` 123/123 通过，`npm run build` 通过。
- 注意：以上 H3 规则改动只验证了指令传递与格式，未做真实模型盲测，不应据测试通过宣称成片质量提升。
- 修复「分镜脱离实际逻辑、上一秒跪着切镜就站起来」：根因是分镜合同只要求写 `start_state` / `end_state`，既没规定跨镜承接，也没有任何校验——镜头表随便跳状态，正文更是完全不受约束，切镜于是变成可以偷换人物姿态的黑箱。新增 `server/storyboard-continuity.ts`：① 提示词（图推 + 导演改写两侧）明确「切镜只换景别/角度/机位，不换姿态、位置、持物」，姿态变化必须由段内可见动作完成，并要求第 N+1 镜 `start_state` 原样承接第 N 镜 `end_state`；② 镜头表做状态账本修复（空 `start_state` 由上一镜 `end_state` 补齐，丢掉时前置「上一镜结束状态；本镜起始状态」，空 `end_state` 由下一镜 `start_state` 回填）；③ 正文按姿态词库（站/坐/蹲/跪/躺/趴 + 对应过渡动词）逐段检测跳跃，发现「上一镜跪姿 → 下一镜开头直接站姿且没有起身类动作」时，在该段开头插入一句可见过渡动作（如「她撑着地面缓缓起身，」），而不是让整单失败。修复记录写入两个分镜接口的新字段 `continuity_repairs`（无修复时为空数组），按既有约定不在前端主界面展示。新增 `tests/storyboard-continuity.test.ts`（13 项）+ `server.integration.test.ts` 的「姿态跳跃照样修复」用例，`npm test` 138/138 通过，`npm run lint` 0 error，`npm run build` 通过。**仍未做真实模型盲测**：确定性修复只覆盖姿态词库能识别的跳跃，位置/持物/视线方向的连续性目前仍只靠提示词约束。
- 修复「武侠类分镜重复：#261 第五版肘击出现两次、#262 第六版停止攻击两次」：复查 #261/#262 六个版本的最终提示词发现，文本层已经把"直拳 ×1"写对（summary 1 次 + 对应 Shot 1 次 + 音效回指 1 次），重复发生在**成片动作**层——模型把"换个机位再拍一遍"理解成"动作再演一遍"。三层各加一条单向约束：① H3 full-reference 仿写合同（`h3-style-prompt.ts` 第 5 条）明确 `summary` 只是全片目录，不逐招复述；每个招式/攻击/停手在全时间线只演一次、只占一个镜头，后续只能回指（anaphora）不能重演，禁止同一招拆两镜或双机位补拍成两次。② H3 共享规则第 10 条补充打斗递进语义：已拆解的攻击不得再打，已出现的停手不得重复，收势之后停留在收势之后的状态。③ 导演方法分镜重构指令（`directing-method.ts`，仅 shot_reconstruction 开启时注入）明确"重切是换讲法不是再演一遍"。图推分镜与导演改写提示词同步加"镜头是新信息、不是新机位的旧信息"。新增 2 项测试（H3 合同 + 导演指令），`npm test` 140/140 通过，`npm run lint` 0 error，`npm run build` 通过。**这是提示词约束，不是确定性校验**：成片动作是否仍重复需要用 #261/#262 的原始素材盲测确认。
- 更正 #260 第七版（asset #1014，lu_yang strong + u24，2026-09-08）：「一脚之后相互停手出现两次」的根因**在文本层**，与 #261/#262 不同。最终提交的 3 镜提示词里，Shot 1 开场"承袭参考站位——灰衣右腿前踢"，把参考图姿势**当成一个新动作重演**，随即"收回踢腿……短暂停顿收势"制造第一次停手；Shot 3 又是"旋风腿横扫→对峙停住"，踢→停循环出现两次。修复（按用户澄清后的合同）：参考图的姿势**不是视频的必然起始状态**，只是可选的编排素材——可以演（最多一次、必须服务于用户文本的动作），也可以完全不演、图片只作人物/服装外观参考；绝不能演两次，也不能演一个马上被停手/复位抵消的废拍。H3 仿写合同新增 8b) Reference-pose rule 写明这一点，并在 full-reference 规则里补第 9 条（用户文本决定实际发生什么动作，参考姿势不得为文本已有的招式增加第二次出现）；第 10 条补上"同一打—停循环不得在后续镜头复现"；导演方法 shot_reconstruction 指令同步改成同一语义（lu_yang 这条路径正是 #260 走的）。新增 1 项测试（含 lu_yang 用例），`npm test` 141/141 通过，lint 0 error，build 通过。**顺带发现的取证小坑**（已于 2026-09-14 修复，见文末）：asset `input_json.workflow_id` 曾存 preflight 阶段整个 adapter 结果对象（含优化前的原始 prompt），不是 workflow id 字符串，也不代表最终提交内容；查实际提交提示词以 generation/asset 的 `prompt` 字段（finalPrompt）为准。
- 修复「视频输出不是靠设置限制，而是靠第一张图自动匹配」（本末倒置）：根因有三处都在 `Composer.tsx`——①「用户已选比例」原本是一个 `useRef`，而源素材变更的 effect 一进来就把它清成 false，于是选了比例再上传/切换素材，设置当场作废；②异步的比例探测 effect 只要 `type` 或 `sourceRatio` 变化就无条件 `setAspectRatio(sourceRatio)`，探测迟到就会盖掉用户刚选的值；③提交前重算 `finalRatio` 的三条分支（图片源 i2v、视频源 edit、粘贴图）完全没有守卫，无条件按源图重算，面板显示的值会被丢掉。现改为 `ratioPinned` 状态：源素材只填充未设置的项（未设置 → 面板显示自动匹配值、提交体也是该值；已设置 → 面板与提交体都是设置值）。同时：源变更 effect 不再重置分辨率（只在取值不属于新媒体类型的词表时才纠正，例如图片模式 1k/2k、AutoDL 视频 480p/768p），`setType` 与比例探测拆成两个 effect 以免迟到的探测把用户已切的「视频」翻回「图片」，复用某个版本会 fix 比例（复用的规格也算用户设置），视频比例菜单新增「自动」行（图片模式本就有 `auto`）用来把比例显式交还给源素材匹配。工作流的合法性纠正（u08 不支持 1:1、帧模式不支持 1080p）保持不变。
- 验证：Playwright 真实浏览器 8/8 通过，并对 `POST /api/generate/video` 做路由拦截读请求体（不落库、不产生真实任务）：源素材为 2:3 图片时，未设置 → 面板 `2:3`、请求体 `aspect_ratio=2:3`；固定 16:9 + 480p + 10s 后 → 请求体就是 `16:9/480p/10s`（改前此路径会发 `2:3`）；点「自动」→ 请求体回到 `2:3`。另做一次对照实验：临时把修复前语义打回（源变更清标记），同一个脚本里刚固定的 16:9 立刻被源图 `1:1` 覆盖、换素材后变 `9:16`，确认这条修复不是空转。`npx tsc -b` 与 `npm run lint` 均干净。
- 已知未覆盖：切换「图片/视频」类型仍会把比例与分辨率重置为该类型默认值（两侧取值词表互斥）；比例的固定状态不持久化，刷新或重进详情页回到自动匹配。

## 2026-09-14 MV 时间轴与母带音频（后端基础）

背景：GrokMaker 的创意层（图推分镜、导演改写、H3 仿写合同）已经比外部参考的 MV 流水线更强，但两端是空的——前面没有"母带音频时钟"，后面没有"结果校验与拼接"。本次补的是前端入口：整首歌如何被切成模型能接受、又能无损拼回去的整数段。

- **先做了一次零成本实测**，因为它决定后面所有裁剪与校验的容差。用 `ffprobe` 逐条读回 `media/` 里 479 条已完成的视频（含 377 条 AutoDL H3），把"请求时长"和"文件真实时长"对齐：`minimax_h3_zm_u24` 的所有 82 条、以及 2026-08-26 之后的所有 `minimax_h3_image_audio_to_video_v2_15s` 都遵守同一个约定——返回帧数是「请求帧数向上取到下一个 ≡ 5 (mod 17) 的值」（`github.com/penposs/mvmaker-h3-skills` 里 RunningHub node 131 的公式，按 Python 取模语义）。5/6/8/10/12/15 秒请求分别对应 124/158/192/243/294/362 帧，逐条命中。
  - 早期 `v2_15s` 记录用的是另外两种帧数约定（`8n+1` 与 `+1` 帧，分别出现在 2026-08-05 和 2026-07-14 至 08-03），所以按旧记录反推会把公式看错；当前工作流配置是统一的 mod 17。**这也说明时长行为随工作流配置变过，公式若再变需要重新实测。**
  - 推论一：返回值总是略长于请求值，10–15 秒区间多 2–16 帧（0.083–0.667 秒），从不为负——因此"原始时长 < 请求时长"可以直接判失败。
  - 推论二：偏差随请求时长**非单调**变化（13 秒多 16 帧，15 秒只多 2 帧），所以原始时长不能当剪辑表。
  - 推论三：直接拼原始时长会让十几段的偏差累积到数秒，母带音频必然失步。拼接前必须把每段裁回请求的整数秒。这条把"请求时长是剪辑权威"从原则变成了可计算的事实。
- 新增 `shared/mv-timeline.ts`：整数生产时间轴规划（10–15 秒、首段从 0、逐段相接、末尾不足一秒按授权舍弃）、H3 量化契约（`predictH3FrameCount` / `predictH3OutputSeconds`）、外部时间轴校验器（`validateProductionTimeline`，只报告违规不静默修复）。16–19 秒这类"两段至少 20 秒、一段最多 15 秒"的无解区间返回 `unpartitionable`，不补静音凑数；总长在 10–300 秒之间的每个可达值都能规划出满足全部不变量的时间轴（已穷举验证）。
- 新增 `server/mv-audio.ts`：`ffprobe` 探测任意源、把源解码一次成 48 kHz/立体声/PCM s16le 母带、用 `atrim=start_sample/end_sample` + `asetpts=PTS-STARTPTS` 切出样本级精确的段 WAV（并断言恰好 `duration × 48000` 个采样）、以及把所有切片按顺序与母带逐字节比对的重组校验。WAV 头自己解析（走 RIFF chunk）而不是靠 `ffprobe -show_entries nb_samples`（后者对 WAV 不返回该字段），这样采样数才是精确证据。
- 新增 `mv_jobs` / `mv_segments` 两张表与 `POST /api/mv/jobs`、`GET /api/mv/jobs`、`GET /api/mv/jobs/:id`、`DELETE /api/mv/jobs/:id`。创建任务只做确定性工作：不调供应源、不生成媒体、不产生费用。段音频落在 `media/mv/<id>/segments/S01.wav`，URL 形状与 AutoDL 参考音频一致，可直接作为 `reference_audio_urls` 使用（已实测 `GET /media/mv/1/segments/S01.wav` 返回 200 `audio/wav`）。母带与切片放在 `media/` 的子目录里，因此存储统计与孤儿清理（只遍历 `entry.isFile()`）既不计入也不会误删。
- 真实端到端冒烟（独立端口 + 临时库 + 临时 media 目录，不碰真实数据）：62.5 秒 MP3 → 母带 → 5 段 `[13,13,12,12,12]`，舍弃尾差 0.5 秒，重组校验 `matches=true`、`compared_samples=2976000`（= 62 × 48000），每段经 ffprobe 确认正好 13 秒/12 秒的 48 kHz 立体声 PCM，列表/详情/删除与文件清理均正常；6 秒源返回 `MV_SOURCE_TOO_SHORT`，无音轨的 MP4 返回 `MV_AUDIO_STREAM_MISSING`。
- 已知未覆盖：**没有前端入口**，MV 只能通过 API 创建；分段提交、结果下载后的音画同一性校验、裁剪拼接与母带音轨回挂都还没做；`shared/mv-timeline.ts` 目前只被服务端与测试引用，未进入前端构建图，因此它的类型检查要靠上面那次独立 `tsc`。

## 2026-09-14 视频失败取证链路修复

背景：视频任务 #343（`minimax_h3_zm_u24`，2026-09-13 16:05）提交失败，库中 `error_code=ASSET_PROCESSING_FAILED`、控制台却是 `XAI_NETWORK_ERROR`，且 `input_json.workflow_id` 不是字符串，三处缺陷使故障无法定位。经上游实测（`GET /api/v1/comfyui/workflows/minimax_h3_zm_u24` 200、向真实提交路径 POST 732KB 非法 body 正常返回 `RequestParameterIsWrong`）确认 AutoDL 侧当时无故障，343 两次失败均为瞬时网络故障且**未被上游受理**（无 `task_id`，无扣费）。

- **网络失败丢失传输层原因**：`server/grok.ts` 的 `request()` 用裸 `catch {}`，把 DNS 失败、连接被拒、连接重置、TLS 错误、超时全部压成同一句「无法连接上游服务」。新增导出函数 `describeFetchFailure(error, url)`，从 `error.cause` 提取 `code`/`syscall`/`message`（如 `UND_ERR_SOCKET other side closed`、`ENOTFOUND getaddrinfo`），AbortError 归类为超时/取消，结果截断到 120 字符后附加到 `XAI_NETWORK_ERROR` 的 message；`probe()` 的非 AppError 分支同样带上原因，健康检查不再只报「暂时不可用」。
- **刷新会覆盖已记录的终止错误码**：`reconcileGenerationFromAssets` 在存在失败 asset 时用 `patch.status === 'failed'` 判断是否采用调用方的错误码，而 refresh 接口用**空 patch** 调用它（`server/index.ts:4356`），条件恒假，于是把已终止记录的 `error_code` 改写成通用 `ASSET_PROCESSING_FAILED` 并把 `error_retryable` 强设为 true——全库历史中 `error_code='XAI_NETWORK_ERROR'` 记录数为 0 即由此而来（用户打开详情页触发 refresh 就会发生）。现改为：调用方显式声明失败时用调用方的码；否则若 generation 已处于终止失败态且已有 `error_code`，保留原值（`error_code` 与 `error_retryable` 一并保留）；只有从未记录过具体原因的失败才落通用码。
- **`input_json.workflow_id` 存了整个请求体**：`preflightWorkflowId` 声明为 `string | undefined`，实际赋值为 `adaptVideoStart(...)` 的返回值 `{ pathname, body, workflowId }`，导致单条 asset 的 `input_json` 因内嵌 base64 参考图膨胀到 465KB，取证时看到的「workflow_id」完全不是工作流 ID。现只取 `preflight.workflowId`。该字段无任何读取方（仅写入 + 测试断言），收紧类型不破坏消费端。
- 测试：`tests/errors.test.ts` 新增 `describeFetchFailure` 单测（DNS/重置/中止/超长/未知形状）；`tests/autodl.integration.test.ts` mock 新增「破坏 socket」分支，新增三个断言组——网络失败带传输层原因且 `error_code=XAI_NETWORK_ERROR`、提交失败记录的 `input_json.workflow_id` 等于 `minimax_h3_image_audio_to_video_v2_15s`、对失败记录调 refresh 后 `error_code` 仍为 `AUTODL_TASK_SUBMIT_FAILED`。`npm test` 143/143 通过，两套 tsconfig 类型检查干净。
- 已知既有 flake（非本次引入，未修）：`server.integration.test.ts` 与 `autodl.integration.test.ts` 在并发负载下偶发 `waitForServer` 超时——恢复链（`failInterruptedPreSubmitVideos` → `resumePendingVideos` → `failInterruptedImageJobs`）是 `app.listen` 之后的 fire-and-forget，`/health` 会先于恢复完成返回，测试因此在恢复落库前就读了状态。单独重跑均通过。

## 2026-09-15 首页画廊：视频标签清零（ffmpeg 预览图）+ 列表载荷瘦身

背景：用户反馈「打开首页经常 OOM」，最初归因于画廊卡片自动播放视频。两轮下来发现两个不同量级的原因，且**第二轮的判断来自用户实测反馈**：只做「不自动播放 + 首帧静帧」还是不行——「这么多 video 标签还是拖爆了前端」，于是改成服务端抽帧、前端只留 `<img>`。

- **实测数据（改前）**：`GET /api/generations?page=1&page_size=20` 单次响应 **442 MB**（`curl -w '%{size_download}'`）。拆解后 `assets[].input_json` 占 363 MB，`generations.meta_json` 占约 68 MB——两者都是内联的 base64 参考图（`reference_image_urls` 一类字段，单条 generation 可达 19.6 MB，单个 asset 的 `input_json` 可达 39 MB）。Chromium 实测首屏 JS 堆 **1459 MB**。
- **服务端（载荷）**：新增 `stripInlineMedia()`（递归删除值为 `data:` 开头的字符串，数组元素同样过滤，其他键原样保留）与 `ASSET_COLUMNS_WITHOUT_INPUT` 列投影；`getAssets(id, { slim })` 在 slim 模式下**在 SQL 层就不读 `input_json`**（服务器也不必先物化这几百 MB），`withAssets(row, { slim })` 额外把 `meta_json` 过一遍剥离。**只有列表路由传 `slim`**；详情、refresh、创建响应仍是完整载荷，因为详情页的「重放/编辑」要用 `input_json.reference_image_urls` 与 generation `meta_json` 里的参考图。
- **封面规则改为图片优先**：`pickGalleryCoverAsset`（前端）与 `pickCoverAsset`（服务端 cover_url）由「视频 > 图片」改为「**图片 > 视频**」，同类型仍取最新。绝大多数 image-to-video 任务的 generation 里同时存着源帧和成片，因此有图就用图。
- **视频封面改为服务端抽帧的 `<img>`（本轮定案）**：先试过 `GalleryVideoStill`（去掉 `loop`/`play()`，`preload="metadata"` + `onLoadedMetadata` 里 seek 到 `min(0.1s, duration/2)` 强制解出首帧），实测在真实 Chrome 里能画出首帧、`paused=true`、`playing=0`，但用户判定**仍然把前端拖爆**——每张卡片一个媒体元素、一个解码器和一次 range 请求，数量一多照样顶不住。现改为新增 `server/posters.ts`：`ffmpeg` 在 0.5s 处抽一帧、`scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2`、`-q:v 4`，写入 `media/previews/asset-<id>.jpg`（约 34 KB），前端只剩 `<img src="/api/assets/:id/poster">`。`GalleryVideoPoster` 在 `onError` 时退化为占位块，不再回落到 `<video>`。
  - 抽帧细节：先试 `-ss 0.5`，源短于该偏移（ffmpeg 可能什么都不输出）时回落到 `-ss 0`；写临时文件再 rename，避免半写文件被读到；并发上限 2，同一 asset 的并发请求共享同一次 ffmpeg 运行（按 assetId 记录 in-flight Promise）；`previews/` 是 media 子目录，而存储统计与孤立清理只遍历顶层文件，故预览图既不计入也不被误删；`unlinkMediaFile()` 新增 `assetId` 参数，删除 asset 时预览图随之删除。视频下载完成后立即后台生成一次（失败只 warn，不影响下载）。
- **前端补上详情载荷**：列表现在是精简记录，故 `App.openDetail()` 在打开详情时再取 `GET /api/generations/:id` 并按 id 替换列表中的记录（失败重试 3 次、间隔 1.5s，最终失败落到 error banner）。`generationFingerprint` 新增 `full`/`slim` 标记，否则 `upsertItem` 的去重会把已补全的记录判成「载荷未变」而退回到精简版，重放参数就没了。
- **验证**：列表接口 442 MB → **3.4 MB**（`items` 20 条，`input_json` 全为 null，仅剩一条历史记录把 1.5 MB PNG 直接存在 `result_url`/`cover_url` 里）；真实 Chrome（`channel: 'chrome'`）首屏 20 张卡片 **`video` 标签数 0**、20 张 `<img>` 全部 `naturalWidth > 0`（19 张是 poster，1 张是真实图片资源）、19 个 poster 请求全 200、JS 堆 **38 MB**（改前 1459 MB），滚动到第二屏后仍无 video 标签、堆 35 MB，无 pageerror。`GET /api/assets/1/poster`（图片资源）与 `/api/assets/32/poster`（只有远端 URL 的视频）返回 404 `POSTER_UNAVAILABLE`，不存在的 id 返回 404 `ASSET_NOT_FOUND`，相对路径的 `MEDIA_DIR` 需要 `path.resolve()` 才能交给 `res.sendFile`（`.env` 里是 `./media`，已踩）。新增集成测试 `video posters are extracted once and served as images`（用 ffmpeg 合成真 MP4 夹具、断言 JPEG SOI、第二次请求字节一致、非视频与不存在 id 的 404、删除后 `previews/` 文件消失），`npm test` 166/166 通过，`tsc -b` 与 `oxlint` 干净。
- **已知未修**：轮询路径仍是完整载荷——首页对 `processing` 记录每 3 秒调一次 `GET /api/generations/:id/refresh`，`waitForGeneration` 同样如此。对带参考图的重任务，每次 tick 仍是数十 MB；现在首屏不再 OOM，但长任务进行中打开首页仍有可观的反复解析开销。若要收敛，需要给 refresh 加 slim 变体，并在 `upsertItem` 合并时保留已有的重字段（不可简单 slim 化，否则详情页的重放参数会在轮询中被抹掉）。另外详情页的缩略图仍是 `<video preload="metadata">`（单条记录内数量有限，未改）。

## 2026-09-17 复用原素材路径覆盖用户输出比例（修复）

用户反馈「明明选了输出规格 16:9，提交还是转回竖屏」。根因在 `Composer.tsx` 的提交路径：`ratioPinned` 已经守住了 i2v / 视频 edit / 粘贴图三条重算分支（见上面那条比例修复），但 `replayingVideo` 分支是**第四处无条件回写**——`finalRatio = videoReplayInput.aspect_ratio || aspectRatio; setAspectRatio(finalRatio);`。复用的规格现在由 replay effect 在**进入复用模式那一刻**写进状态（比例、分辨率、时长走同一条路，提交时只读状态），所以提交前再回写一次，只会把用户之后改过的比例抹掉。

- 证据（用户本次的真实记录）：`generations` #359 落库 `aspect_ratio=3:4`，asset #1132/#1133 的 `input_json.aspect_ratio` 同样是 `3:4`，且 `mode=generate`。面板当时显示 16:9、`ratioPinned=true`，四条比例写入里只有 replay 分支不判 `ratioPinned`；且 i2v 与视频 edit 分支产出的 `mode` 分别是 `generate`/`edit`，只有 replay 分支能在比例与面板不一致时写出 `mode=generate`。
- 修法：删掉那两行，让比例和分辨率、时长的处理方式一致——复用规格只在进入复用模式时应用一次。
- 验证：新增 `.tmp/verify-replay-ratio.cjs`（真实 Chromium 1500×1000）打开 #359 详情 → 点「复用原素材」→ 对 `POST /api/generate/video` 做路由拦截读请求体，`route.fulfill` 本地应答（不落库、不产生上游任务）。改后：不动比例 → 请求体 `3:4`（复用语义没丢）、按钮停在 3:4；进入复用时面板被种成 3:4，改成 16:9 后提交 → 请求体 `16:9`、按钮提交后仍停在 16:9。对照实验：临时把两行打回去，同一脚本同一操作得到请求体 `3:4`、按钮提交后自己翻回 `3:4`，与用户报告一致。`npx tsc -b`、`npm run lint`（仅 `.tmp/chattest.mjs` 那条既有 warning）、`tests/autodl.integration.test.ts` 均通过。
- 顺带确认（不是 bug，但用户会误判）：AutoDL H3 工作流只区分横竖，`autoDlResolution()` 把 `16:9`/`4:3`/`3:2` 一律折叠成 `768p横`，把 `9:16`/`3:4`/`2:3` 折叠成 `768p竖`，所以这里的「16:9」等于「768p 横屏」，不会是真正的 16:9 画幅；精确画幅只有非 AutoDL 供应源（xAI 透传 `aspect_ratio`，agnes-ai 按比例算 `width×height`）才有。界面目前没有任何「横/竖」文案，也没有把这条限制讲出来。

## 后续可选项

- MV 链路剩余部分（按依赖顺序）：① 前端入口与分段参考图分配；② 分段提交（job 级并发上限、按 payload 派生幂等键、`TASK_QUEUE_MAXED` 视为 pending 而非失败）；③ 结果下载后的音画同一性校验（返回音频与段 WAV 解码到同一单声道采样率做波形相关 + 频谱/指纹对齐，并跨段比对检测串段）；④ 按 `duration_seconds` 裁剪、去掉段内生成音轨、顺序拼接 video-only、一次性回挂母带音频。
- AutoDL 时长量化公式在本次已用真实输出实测确认（≡ 5 mod 17），但它是**工作流配置的属性**：历史记录显示该行为变过两次，规则若再变必须重新实测，`shared/mv-timeline.ts` 的注释与 `tests/mv-timeline.test.ts` 的实测表要同步更新。
- 面向局域网或公网部署前增加登录、访问审计和 HTTPS 反向代理。
- 为长视频任务增加显式取消、重试队列和并发上限。
- 增加数据库/媒体备份与恢复命令。
- 增加持续集成和浏览器端到端测试。
- 供应源可按模型能力/余额做更细的健康探测。

## 2026-09-18：镜头质感预设取代风格图

- 风格图上传与 `/api/extract-style` 下线（历史上只有 2 条生成用过，且抽出的都是当代数字影像词）：界面腾出的位置改为「镜头质感」选择项，当前一项 `hk_film_1980s`（80年代香港电影），文本来自两条手写成功样本共用的同一句风格句，逐字固定。
- 风格句不再由写手现编：预设句按规则写进正文首句，优化结束后再由 `ensureStyleLead` 确定性校正；实测同源 7 条素材里有 3 条把源提示写明的 35mm/film/grain 丢光，所以注入必须强制。
- 同时修掉 #362 暴露的三个结构问题：姿态（含坐姿/携带方式）列入必须保留的用户意图、禁止把姿态写成 `<Subject N>`、retention 只给真正定义过的标签开行；`collectH3PromptWarnings` 对“定义了却没被正文引用的 Subject”发出 warning（只警告，不拦生成）。
- 规则新增单镜优先（用户给出分镜或时间轴时照旧），并明确「源提示混排语言时跟随承载镜头描述的那门语言」。

## 2026-09-19：H3 散文语言守卫

- 新增确定性语言守卫（`server/h3-prompt-validator.ts` 的 `detectH3ProseLanguage` / `inspectH3ProseLanguage` / `checkH3ProseLanguage`）：按节判定出站稿散文语言，命中"源提示一种语言、散文另一种语言"时返回告警文案。
- 依据是 `generations.db` 回放：27 条出站稿里 11 条正文整段英文。gen 369 与 gen 370 源提示几乎是同一段中文，同通道同模型，一条中文一条英文——原先只写在写手 system prompt 里的规则是非确定性软指令。另有 gen 362/368/370 是"头部与声音节中文、正文整段英文"，所以判定必须按节做，合并统计会被中文 summary 蒙混过去。
- 计数前剔除契约 token（标签行、`[Shot N]`、cut time、`<Picture/Subject N>`、retention marker、`N/A`、说话人 ID、`<d>` 对白盒、画面内引号文字、固定英文风格句），否则中文稿会被标签拉高拉丁字母数；`subject_definitions`/`summary`/`retention_analysis` 标签密集且短，不参与判定。
- 命中后由 `validateH3PromptWithLanguageGuard` 追加一次只改语言的重写（`buildH3LanguageRepairMessages`，中文目标保留源稿简繁），只改散文语言，结构、section 顺序、镜头号、cut time、标签、对白逐字保留；重写后照旧过格式校验。
- 与格式校验同级：修不好就写入 `optimize_warning` 照常提交，绝不拦生成。源提示判为 mixed（中英都不占明显优势）时关闭守卫，避免误判成英文后把中文稿反向改写。
- 测试：validator 单元用例覆盖判定死区、契约 token 剔除、按节判定、中英两个方向与 mixed 关闭；AutoDL 集成用例覆盖"修复无效带告警放行"与"修复成功改用中文稿"两条端到端路径。

## 2026-09-22：修复画廊分页导致的堆溢出崩溃

- 现象：后端启动约 24 秒后 `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`，`Mark-Compact 4329.9 -> 4329.8 MB`，原生栈是 `v8::String::NewFromUtf8` / `napi_create_string_utf8`。默认老生代上限实测 4288 MB，日志里的 4329.9 MB 正好是打满上限。
- 根因不是泄漏而是**读取路径**：`generations.meta_json`（全库 269 MB，单行最大 20.5 MB）和 `media_assets.input_json`（全库 822 MB，单行最大 41 MB）保存着内联 base64 参考帧。旧列表查询 `SELECT g.*` 把一页 20 行的整块 blob 拉进 V8，再在 JS 里 `JSON.parse` + 深拷贝 + `JSON.stringify` 去剥内联媒体，只为回一个 0.7 MB 的响应；`POST /:id/refresh` 与 `waitForGeneration` 也各自拉完整载荷，而前端每 3 秒轮询一次。压测复现：20 行分页堆峰值 294.7 MB，并发 6 路 + 1 GB 上限必崩，栈帧与线上完全一致。
- 修法是不再把 blob 取出来：新增 `SLIM_GENERATION_COLUMNS` / `ASSET_COLUMNS_WITHOUT_INPUT`，`meta_json` 交给 SQLite JSON1 用一次 `json_each` + `json_group_object` 就地重建（白名单标量 + 过滤掉 data URI 的参考数组），JSON 布尔值用 `json_type` 还原成布尔（`json_extract` 会压成 1，破坏重放面板的 `=== true` / `!== false`）。列表、`refresh`、启动恢复、下载重试、poster、`syncVideoJob` 等内部读全部改走精简投影；只有默认详情与显式 `include_inline: true` 才返回完整内联载荷。
- 启动时的历史回填迁移原本每次开机 `SELECT * FROM generations` 并逐行读 asset，只为 `continue`——在已经迁完的库上白读约 1.1 GB。改为只选 `id/type/prompt/mode` 与旧标量列，并用 `NOT EXISTS` 过滤已有 asset 的行。`withAssets` 去掉 `stripInlineMedia`，改为 SQL 侧投影 + 超长 meta 兜底置空；`patchAsset` 不再在每次轮询回显 41 MB 的 `input_json`。
- 前端配合：`getGeneration(id, { includeInline })`、`refreshGeneration(..., { includeInline })`；`waitForGeneration` 轮询改用 `include_inline=0`；新增 `keepHydratedPayload`，精简载荷 upsert 时保留已水合的 `meta_json` 与各 asset 的 `input_json`，避免轮询把详情页已加载的参考图抹掉；详情页打开与手动刷新显式请求完整载荷。
- 验证：真实 1.16 GB 库快照 + 128 MB 堆上限可正常启动服务；12 路并发分页从约 2.1 s/页降到约 1.1 s/页且堆不再增长；对全部 323 行做「SQL 精简投影 vs 原 JS 剥离」的字段级等价比对（6460 次比较，含 UI 实际使用的强制转换）零差异，并用原 per-key `json_extract` 实现跑反例得到 32 处布尔失配，证明该比对确实能发现问题；新增 `tests/slim-payload.integration.test.ts`（3 用例，其中紧凑堆用例在旧 `SELECT g.*` 路径下必定 OOM），全量 181 用例通过，`npm run lint`、`npm run build` 干净。
- 尚未处理：完整载荷仍然很大，详情路径仍是堆事件——实测单条 #338 响应 114 MB（`meta_json` 20.5 MB + 3 个 asset 内联 input），256 MB 堆下读它就 OOM；512 MB 下第一条能过、紧接着的第二条重记录又会 OOM（上一次读取的字符串还没回收）。线上 4.3 GB 上限下可用，但连续打开两三条重记录就是几百 MB 的瞬时占用。根治办法是把内联 base64 外移到 `media/refs/` 并把行内改写成本地 URL：这样库能从 1.16 GB 缩到几 MB，分页那约 1.1 s/页的 SQLite JSON 解析开销也一起消失。这次没有改动持久化格式（`tests/autodl.integration.test.ts` 断言 `reference_image_urls` 原样回传 data URI），且迁移会改写 `meta.upstream_request` 里的取证记录（约 822 MB input_json 的大头是 AutoDL 工作流体），策略需要显式确认，因此未执行。`MAX_JSON_BODY_BYTES`（450 MB）与 `MAX_MEDIA_BYTES`（512 MB）是另一条独立的内存放大路径，已在 `docs/architecture.md` 记录为残余风险。
- 线上验证：用户正在跑的 `tsx watch` 服务（:3001，真实 1.16 GB 库）已加载本次改动；6 路并发分页全部 200、`payload=slim`、无内联媒体、0 条越界，重记录 #338 精简详情 15 KB / 完整详情 114 MB 均正常，压测后进程存活。

## 2026-09-22：内联参考帧外移到 `media/refs/`（根治 1.16 GB 库）

- 承接上一条的「尚未处理」：精简投影只让读路径不去读内联数据，数据本身仍占着库、仍让分页付出约 1.1 s/页的 JSON 解析开销，完整详情路径依然是堆事件。本次把这些 base64 真正搬出数据库。
- 新工具 `scripts/extract-inline-media.mjs`（默认只读 dry-run，`--apply` 才写，`--vacuum` 额外回收空间）：把每个载荷写为内容寻址的 `media/refs/<sha256>.<ext>`，行内改成绝对 URL `${PUBLIC_BASE_URL}/media/refs/...`。去重靠文件名天然完成——773 个载荷只落 217 个文件（202.8 MB，去重 3.98×）。
- 安全设计：先写临时文件再 rename，随后重新读取并重算 sha256 确认落盘字节与载荷一致；JSON 解析后只替换字符串叶子，替换完断言全文不含 `data:`，并用结构审计器逐字段确认除被替换的媒体值以外没有任何变化；逐行 CAS（`UPDATE ... WHERE id = ? AND <col> = <原值>`）让迁移可中断、可重跑——每行要么完整迁移要么原样不动，两种形态服务端都能读。踩到的坑：`LENGTH()` 在 SQLite 数的是字符而 JS `String.length` 数 UTF-16 码元，3 行含代理对（`generations#198`、`#331`、`media_assets#1069`）因此 CAS 误判，改成精确值比较后全部迁移成功。工具自身的第一次实现也有 bug：纯函数与副作用函数混用导致 dry-run 把待写文件重复计数，报出 790 MB 的幻影列。
- 服务端堵住复发：`fulfillAssetFromRemote` / `saveRemoteAsset` 以前把供应商返回的 `data:` 直接存进 `result_url`（`local_path` 留空）——库里 16 行 `result_url` 正是这样带上了 21.5 MB base64，而 `result_url` 在精简路径上。现在两者都先解码落盘、再记 `local_path` + 公开 URL；无法解码的异常形态才退回原样存储。`decodeInlineMedia` / `saveBufferToMedia` / `extensionForMimeType` 为新增辅助函数。
- 未改动持久化契约：上游边界继续接受本地 URL，`resolveImageInputForXai` / `resolveImageInputForAutoDl` 按需还原成 data URI。逐一确认过所有向外部服务发 URL 的路径都先做了这步还原（`analyzeStoryboardFromImages`、`directStoryboardWithMethod` 用前者，AutoDL/H3 context 用后者），因此 `media/refs/...` 这种子目录 URL 不会以 localhost 形式发给上游。
- 两个旧断言正好把 bug 固化了下来（本机 z-image 与 OpenRouter 用例都断言 `result_url` 以 `data:image/` 开头），已改为断言落盘：`result_url` 是 `${baseUrl}/media/...`、`local_path` 非空、且磁盘字节与供应商载荷逐字节相同。另在 AutoDL 用例中新增 `media/refs/<sha256>.png` 的往返验证（绝对 URL 提交后上游收到原始字节的 data URI，同一 URL 经静态路由 200 + `image/png` 且字节一致）。
- 真实库执行结果（先 `sqlite3 .backup` 出 1115.7 MB 备份到 `.tmp/migrate/BACKUP-before-refs.db`，保留未删）：450 行改写、0 行跳过、773 个内联载荷 → 217 个 ref 文件。独立校验脚本（用备份作为 pristine 逐行结构化比对）报 `values structurally compared: 17571`、`ref files missing: 0`、`leftover inline data URIs: 0`、PASS。`VACUUM` 后 `generations.db` 1115.7 MB → **7 MB**，WAL 从 129.5 MB 截断到 0，`integrity_check` 仍为 `ok`，323 条 generation / 970 个 asset 不变。
- 线上实测（真实库，:3001）：6 路并发分页 6426 ms → **124 ms**，最重单页 352.9 KB；#338 完整详情 114.17 MB / 1225 ms → **0.04 MB / 2 ms**；`meta_json` 全库 256.7 MB → 1.9 MB，最重单行 20.5 MB → 11.8 KB。随机取一个 ref URL 由线上服务返回，其字节 sha256 与文件名哈希完全一致。全量 181 用例通过。
- 残余风险：`MAX_JSON_BODY_BYTES`（450 MB）与 `MAX_MEDIA_BYTES`（512 MB）仍是独立的内存放大点（超大请求体本身会在堆上物化），已记录在 `docs/architecture.md`。`media/` 顶层另有约 4.47 GB 历史素材文件，属于正常媒体存量，不在本次范围内。

## 2026-09-22：入站内联素材同样落盘（迁移不是一次性的）

- 迁移跑完约几分钟后复查，库里又出现 2 行 base64：`generations#356.meta_json`（17.0 MB）与新建的 `media_assets#1193.input_json`（17.0 MB），`generations.db` 也从 7 MB 涨回 55.8 MB。定位结果是**入站**路径：一个在我迁移时还开着旧详情页的浏览器点了「重新生成视频」，把内存里已水合的 base64 原样提交了一次，服务端就照原样写进了 `meta_json` 与 `input_json`。也就是说，只做出站落盘，迁移就只是一次性清理。
- 因此补上入站落盘：`POST /api/generate/image|video` 在解构请求体之前调用 `materializeInlineMediaFields`，把 `image_url` / `last_frame_url` / `video_url` / `reference_image_urls` / `reference_audio_urls` 里的 `data:` 值按与迁移工具完全相同的内容寻址规则（`sha256` + 按 MIME 取扩展名）落盘并替换成公开 URL。放在路由最前面，后续的校验、上游载荷、`meta_json`、`input_json` 自然全部看到 URL。
- 行为不变，仍然"库里存 URL、网上发 base64"：`resolveImageInputForXai` / `resolveImageInputForAutoDl` 在上游边界把本地 URL 还原成 data URI。测试直接锁住了这个往返——同一批 base64 提交后，上游收到的字节与原值完全相同，而库里的值是 ref URL、文件内容逐字节一致；并额外断言 MiniMax H3 的上下文请求里是还原后的 data URI（它拿不到 localhost）。
- 幂等重跑只处理 2 行、6 个载荷，`generations.db` 55.8 MB → 7.0 MB；这 6 个载荷的内容早已在 `refs/` 中，入站落盘直接命中已有文件，`refs/` 文件数仍是 217、占用仍是 202.8 MB——内容寻址在真实场景里兑现了去重。
- 验证：以迁移前备份为基准的逐字段比对只报 `generations#356` 的 `phase` / `request_id` / `video.url` / `upstream_request` 键数变化，正是用户自己那次重新生成造成的，不是迁移副作用；以第二次迁移前的快照为基准的精确比对 `PASS`（93 次结构比较，0 处残留内联）。`PRAGMA integrity_check` = `ok`，323 条 generation / 971 个 asset，全库 0 行含 base64。线上实测 4 路并发分页 98 ms、#338 完整详情 0.04 MB、进程存活。
- 线上还做了一次零副作用的探针：向运行中的 :3001 提交一个只含 `reference_image_urls` 的 data URI 请求（无 prompt，因此必然 400），服务端在返回 400 前先把文件按 `sha256` 写进了 `media/refs/`，字节与探针载荷一致——证明线上进程确实加载了入站落盘，且不产生任何数据库记录、不调用上游。探针文件随后删除。
- 全量 181 用例通过（含改动后的 AutoDL 往返断言），`npx tsc -b`、`npm run build`、`npm run lint`（3 条既有警告、0 错误）均干净。

## 2026-09-22：Chat H3 模仿空响应被误报为「未通过内容审核」

- 现象：详情页 generation #356 的「版本 29」（asset #1200，2026-09-22 04:36:45）失败，文案是「Chat H3 模仿未通过：LLM 未返回优化提示词，可能未通过内容审核」，同一条记录相邻 5 次失败却都是 429/502/503。用户问「？？？」，因为该提示词此前多次成功过。
- 取证：全库只有这一条 `CHAT_EMPTY_RESPONSE`。该失败出现在 `api_capability_bindings.chat` 于 04:34:45 被切到 `provider 21 = https://api.deepseek.com / deepseek-flash` 之后 2 分钟；同一 generation 更早成功资产的 `meta.optimize_model` 都是 `grok-4.7`。对 provider 21 直接实测：`deepseek-flash` 是推理模型，`message` 同时带 `content` 与 `reasoning_content`，且 `usage.completion_tokens_details.reasoning_tokens` **计入** `max_tokens`——同一算术题在 `max_tokens=300` 与 `=100` 下都返回 `finish_reason=length`、`content` 长度 0、`reasoning_tokens` 恰好等于预算，即"预算耗尽 → 上游给空 content"这条机制**可稳定复现**。推理开销本身方差很大：单张小图的简单请求花掉 1786 个推理 token；6 张图的 H3 模仿在 `max_tokens=8000` 下用了 5316 个推理 token，在 3200 下只用 488 个（模型会压缩思考去适应预算，但不保证成功）。
- 用 #356 的真实输入（706 字原文 + `media/refs/` 里 6 张真实参考图，17.03 MB 请求体）向 provider 21 重放：`max_tokens=3200` 这一次返回 `finish=stop`、正文 2408 字、`reasoning_tokens=1450`——**即 3200 不是恒定不够，而是临界**。这正好解释为什么同一条记录里多次成功、只失败一次：预算是否被思考吃光是逐次波动的。因此本次修复按"随机截断可自愈"设计（重试提高预算），而不是断言某个固定预算是充分的。
- 根因有两层：① `chatComplete` 只读 `choices[0].message.content`，丢弃了 `finish_reason`，调用方无法区分「预算被截断」和「被内容审核拦下」；② `requestChatOptimizedPrompt` 把空内容一律判成 `CHAT_EMPTY_RESPONSE`，于是预算问题被写成审核问题。**注意：并非只有截断会产生空 content**（超长请求体等也可能），所以修复同时补了日志与错误码区分，让下一次出现的真实原因可直接定位，而不是继续靠推断。
- 修复（`server/grok.ts`）：`ChatCompleteResult` 新增归一化 `finishReason`，三种协议各自取值——Chat Completions `choices[0].finish_reason`、Anthropic `stop_reason`、Responses `incomplete_details.reason`（或非 `completed` 的 `status`）；新增导出 `isChatFinishTruncated`（`length` / `max_tokens` / `max_output_tokens` / `incomplete`）。同时修掉两个解析缺陷：Responses 不再用 `output_text || 递归读 output` 的兜底，否则 `output` 里的 `reasoning` 项会被当成仿写结果返回（新增 `responsesText` 只接受 `type==='message'` 的文本）；Anthropic/Responses 的 `thinking` / `reasoning` 块一律跳过。顺带修掉 `chatTextFromContent` 里 `part.type === 'text' || typeof part.text === 'string'` 的联合类型越界访问（改按 `{type,text}` 读取），线上 `server/` 从未被 `tsc -b` 覆盖，这是它一直没暴露的原因。
- 修复（`server/index.ts`）：`requestChatOptimizedPrompt` 命中截断时先把预算提到 `min(max(3×预算, 8000), 24000)` 重试一次，成功即照常继续（不再拦生成）；两次都截断才以新错误码 `CHAT_OUTPUT_TRUNCATED` 失败，文案写明「输出被 token 预算截断（推理模型的思考也计入 max_tokens）」并保留 `retryable=true`；只有上游明确 `content_filter` / `refusal` 或真的空响应才保留原审核文案（`CHAT_EMPTY_RESPONSE`，不重试）。两条分支都补 `console.warn` 打上 `finish_reason`，避免下次再出现无法定位的「空响应」。
- 新增端到端回归 `tests/h3-chat-truncation.integration.test.ts`（mock 推理模型 + mock AutoDL，零真实费用）：① 首次返回 `finish_reason=length` + 空 content，第二次返回合法 H3 稿 → 生成必须 `completed`、`optimize_provider=chat_h3_style`、提交给 AutoDL 的 prompt 含 `subject_definitions:` 且不含 `SECRET-REASONING-TEXT`，并断言 H3 调用正好 2 次且第二次 `max_tokens` 更大；② 两次都截断 → asset 失败原因为 `CHAT_H3_STYLE_OPTIMIZE_FAILED` + 「预算截断」，**且不出现「内容审核」字样、不产生任何 AutoDL 提交**（不扣费）。`tests/chat-endpoint.integration.test.ts` 另覆盖三种协议的截断信号（`length` / `max_tokens` / `incomplete`）都能重试，以及显式 `content_filter` 仍报审核失败且只调用一次。两个新用例都做过反向验证：把重试预算常量改成不增长后，两处断言立刻失败，证明不是空转。
- 剩余：`tests/autodl.integration.test.ts` 等既有用例未改动；`server/` 目录仍不在 `tsc -b` 的编译范围内，本次只对 `server/index.ts` 单独跑 `tsc --noEmit --strict`，除 3 条既有无关错误（`grok.ts` 的 `||` 链推断、`index.ts` 的 Express 5 路由参数类型）外干净。历史失败记录 #1200 不会被自动改写，其详情页仍显示旧文案。真实网络只验证到「上游确实会在预算耗尽时返回空 content」与「真实输入在 3200 下这次能过」两点；**没有**用真实 AutoDL 提交复验修复后的完整视频链路（会产生费用），该链路由 mock 端到端用例覆盖。用于取证的一次性脚本（写库探测与真实输入重放）已删除，避免留下会再次消耗额度的脚本。

## 2026-09-22：接驳 MiniMax 官方 H3（视频生成 V2 + 官网提升 2K 画质）

- 需求：用户给了 `platform.minimax.cn` 的「创建视频再生成任务」文档，问能不能接驳。结论：能。第二轮需求把方向钉死了——**不用 `source_task_id`**，而是把**已生成的 AutoDL 视频**按官方「按源视频」合同，连同最后实际送入模型的 prompt 和素材（可 base64）重发到 `/v2/video_regeneration`，并且要有一个独立的「官网提升 2K 画质」按钮。所以官方 H3 同时作为一等视频供应源接了进来，但 2K 提升这条路独立于视频绑定。
- 真实账号探针（只读/失败请求，零计费，探针任务已 `DELETE` 清理）：`GET /v2/query/video_generation/0` 在 `api.minimaxi.com` 与 `api.minimax.cn` 都返回 `record not found (1000)`，证明现有 `MINIMAX_H3_CONTEXT_API_KEY` 在两个域名都通过鉴权；`POST /v2/video_regeneration` 传 `{}` 返回 `invalid params ... model (2013)`（端点存在）；传 `source_task_id:"0"` 返回 `source task not found`；传不存在的公网 `base_video` URL **成功建了任务**（`task_id 444465041641916`），随后查询得到 `content[1].video_url: media not found (HTTP 404)`——证明 URL 形态由官方服务器亲自拉取。**关键反向证据**：把 1KB 假 mp4 写成 `data:video/mp4;base64,…` 传给 `base_video`，官方**同样接单**，失败信息是 `run ffprobe: exit status 1`——即内联 base64 不走公网抓取，官方直接对请求体里的字节跑 ffprobe。这条证据决定了本机文件可以内联，也说明必须先把内联方案的「公网地址」硬校验去掉。真实生成/再生成**没有**发过（会产生费用），链路由 mock 端到端用例覆盖。
- 源规格取证（本机现存 572 个视频，均为 AutoDL 产物）：`ffprobe` 显示 `minimax_h3_zm_u24` 输出 **1344×768 / 24fps / 243 帧 / 10.125s / H.264 + AAC 32kHz 立体声**，正是官方要求的 MiniMax-H3 768P 输出规格；文件 5–29MB（中位 7.29MB），base64 后仍远小于 64MB 请求体，所以本机文件默认内联即可，不需要公网。
- 后端（`server/adapters.ts`）：新增 `minimax` 家族（按 `api.minimax.cn`/`api.minimaxi.com` 主机或 `minimax-h3` 模型 id 识别，`minimax_h3_*` 的 AutoDL 工作流仍归 autodl）、内置目录 `MiniMax-H3`/`MiniMax-H3-Max`、`adaptVideoStart` 生成官方 `content` 数组（文本必填 ≤7000 字；`resolution` 768P/2K 对 H3、480P/768P 对 Max；`duration` H3 4–15、Max 5–15；文生比例必填且 `2:3→3:4`、`3:2→4:3`，首尾帧恒 `adaptive`，多模态参考可显式可 `adaptive`；首尾帧与参考互斥、尾帧必须配首帧、参考图 ≤9、音频 ≤3、请求体 ≤64MB）、`/v2/query/video_generation/{id}` 轮询路径、`task_id` 提取、`task.status` + `task.content.url` 归一化；`adaptVideoRegeneration` 现在只做 `base_video` 一种合同（强制 `MiniMax-H3`、只输出 2K、素材原样附上、内联 base64 或公网 URL 二选一、`MINIMAX_BODY_TOO_LARGE` 兜底 64MB），另有 `miniMaxBaseVideoSourceIsUsable`（接受 `data:video/*;base64,` 与公网 http(s)，拒绝 localhost/内网/`file:`）与 `MINIMAX_INLINE_VIDEO_MAX_BYTES=40MB`。
- 后端（`server/index.ts`）：`STRUCTURED_VIDEO_FAMILIES` 让官方 H3 复用 AutoDL 的「首尾帧 / 多图多音频」入参通道与本地素材→data URI 还原；新增 `202` 之前的 `adaptVideoStart` 预检（冲突/缺帧/档位不合法直接 `400`，不会变成后台异步失败）；`POST /api/generations/:id/video-regeneration` 重写为：只校验 `MINIMAX_H3_CONTEXT_API_KEY` 是否就绪（**不再要求视频绑定是 MiniMax**）、asset 归属/`ready`、generation `model` 匹配 `/^minimax[-_]h3/i`（官方 H3 与 AutoDL H3 工作流都算）、源档位不是 2K / 480P；然后按 asset `input_json` 重建「最终 prompt + 当时素材」、把本机已下载的 mp4 读成 data URI（>40MB 只接受用户给的公网地址）、调用 `adaptVideoRegeneration('minimax', …)` 并由官方客户端提交。内联的 base64 不写库，`input_json.regeneration.base_video` 只留 `inline:base64`。
- 后端（`server/minimax-h3-context.ts` 与轮询路由）：官方客户端新增 `regenerate(body)` 与 `queryTask(taskId)`（同一个域名/Key/超时/错误映射；`MINIMAX_H3_REGENERATION_URL` 可覆盖，缺省跟随 create URL 的域名）。新 asset 的 `mode` 记为 `regenerate`，`syncVideoJob` 用它作为**轮询路由标记**：只有这类 asset 走官方查询端点，其余仍走当前视频绑定——否则在 AutoDL 绑定下会把官方 task_id 拿到 AutoDL 去查，进程重启后的恢复也会跑错。`server/grok.ts` 的体检与模型目录同步支持 `minimax`（官方无 `/v1/models`）。
- 前端：设置页新增「MiniMax 官方 H3」预置（`https://api.minimax.cn`，国际站换 `api.minimaxi.com`）；生成栏按绑定给出 768P/2K（Max 为 480P/768P）并在切模型时自动落回合法档位；详情页对 MiniMax H3 系列（含 AutoDL `minimax_h3_*`）的 768P 产物只放**一个工具栏图标**（`2K↑` 徽标，排在「当前素材」图标组第一位，hover 有完整说明），点一下就把这条视频连同时的提示词和素材交给官方再生成 2K；只有官方明确要求公网源视频（本机文件超 40MB / 请求体超 64MB）时才在下面展开一行地址输入 + 同款提交图标。原先占据画布下方的大块说明卡（标题 + 文案 + 大按钮 + 常驻输入框）整块删除——用户点名「一个 ICON 就 OK 了」。
- 档位 chip 改成认**当前这一版**的 `input_json.resolution`；提升中的那一版在精简轮询载荷里没有 `input_json`（`include_inline=0` 下所有 asset 的 `input_json` 都是 null），这时用记录级 `meta.regeneration_resolution` 兜底，否则同一记录里 2K 的那一版会被标成 768p，看不出哪一版是提升后的。老 AutoDL asset 缺该字段时照旧退回记录级档位。
- 真实付费端到端（用户明确点名 `#356 版本 17`，2026-09-22 08:49）：源 asset #1188 = 1344×768 / 24fps / 192 帧 / 8.0s / H.264+AAC 32kHz，5.43MB；请求体 = 最终 prompt（855 字）+ 该版 `input_json` 里的 7 张参考图 data URI + 内联源视频，实测约 **24.4MB**（图 17.0 + 视频 7.2）。官方受理为 `task_id 444473931075906`，**约 3 分半**后 `succeeded`，下载为 `media/video-356-34-1790067206854.mp4`（4.88MB），`ffprobe` 为 **2560×1440 / 24fps / 192 帧 / 8.0s / H.264+AAC**——与源同帧数、同时长、同音轨布局，只是分辨率翻倍，2K 提升在真实账号上确认可用。新 asset #1206（记录里第 35 版）`mode=regenerate`、`request_id=444473931075906`、`input_json.regeneration.base_video="inline:base64"`、`material_count=7`。该记录的聚合状态仍是 `failed`（早先批次留下的失败版本），但新版本可正常播放，这不是本次链路的问题。账单取证：再生成路径显式写 `meta.upstream_request = { base_url: <官方 regeneration 端点>, model: 'MiniMax-H3', capability: 'video', source: 'official_regeneration' }`，不复用 `upstreamRequestMeta()`（那个读的是当前视频绑定，在这条路上是错的）。
- 真实 UI 验证（5173/3001 用户正在用的进程，只读检查 + 已在官方链路产生真实任务）：详情页选中版本 17 时工具栏第一个图标就是「官网提升 2K 画质」（`2K↑`），画布下方不再有任何提升区块；选中两个 2K 版本（35 / 36）时该图标不出现、chip 为「视频 / 官网 2K 提升 / 16:9 / 2K」。地址行是隐藏路径，用临时反转条件的方式单独截图确认过样式与提交图标，随后已还原（代码里不留开关）。刻意没有为其它版本再触发付费任务。
- 用户自己用旧版大按钮又跑了一次真实提升（`asset#1207`，源 `asset#1196` 版本 25，6 张参考图）：`task_id 444473725264308` 成功，`media/video-356-35-1790067661325.mp4`。同一条记录上两次真实任务都落在官方平台、都成功，说明「按选中版本提升」的路径是稳的。顺带发现一处记账不准：boost 后会把 generation 的 `model` 改成 `MiniMax-H3`，于是第二次提升记录的 `source_model` 也写成了 `MiniMax-H3`（实际源是 AutoDL 产物）——只影响这一个信息字段，不影响链路；要更准就得改成从 asset 自身的 `input_json.model` 取，留待后续。
- 未做（明确保留）：生成栏还没有为官方 H3 暴露「首尾帧 / 多图音频」的模式单选（后端与 HTTP 接口已支持）；官方 H3 的 `reference_video` 角色（我们的生成链路没有视频参考字段，AutoDL 的「参考视频」在客户端就被抽帧成宫格图）未接；官方图片/音乐接口未接；`MiniMax-H3-Max` 的 480P 档位没有真实调用验证。
- 验证：`tests/adapters.test.ts` 33 用例（新增内联/公网地址判定、围绕唯一 `base_video` 重建、64MB 兜底）；`tests/minimax.integration.test.ts` 的第二个用例复刻用户真实链路——AutoDL 768P（带 1 张参考图 + 1 段参考音频）生成并下载到本地，提升后用 mock 官方平台断言请求体为 `[text, reference_image, reference_audio, base_video]`、text 是当时送入模型的 prompt、参考图与源视频的 base64 **逐字节等于**本机文件、轮询只打到官方平台（AutoDL 侧没有该 task_id）、新 asset `mode=regenerate` 并下载官方产物、`meta.upstream_request` 记的是官方端点；另外覆盖公网地址覆盖、localhost 拒绝、2K/480P/非 H3 产物拒绝且失败路径一次都不打上游。全量 `npm test` 193 用例通过，`npx tsc -b`、`npm run build`、`npm run lint`（3 条既有 `.tmp` 脚本警告、0 错误）干净；`server/` 单独跑 `tsc --noEmit --strict` 仍只有 3 条既有无关错误。真实付费的那一次（#356 版本 17）另有上文记录。

## 2026-09-23：Agent 能力研究（未实现，输出设计稿）

- 需求：用户要求研究如何给 GrokMaker 加 agent 功能。产出 `docs/agent-capability-research.md`（分层路线 P0-P3 + 协议选型 + 数据模型 + 风险护栏），未写任何功能代码。
- 核心结论：GrokMaker 已具备 agent 全部原材料（Chat 能力绑定、可编排的原子动作、完整任务护栏），唯一缺口是把 `chatComplete` 的单轮单发升级为多轮 + tool calling 循环。Agent = 把后端已有生成动作（图/视频/分镜/查历史）暴露为工具，让 LLM 编排。
- 协议选型：OpenAI 兼容 tool calling（现有三种 chatEndpoint 都有标准表达：`tools`/`tool_calls`、`tool_use`/`tool_result`、`function_call`/`function_call_output`）。最大风险是中转站对 tool calling 支持参差不齐，须做探测 + 明确报错，不静默降级。
- 路线：P0 服务端循环（agentChat + 工具注册表 + agent_sessions/agent_messages 两表 + 6 路由 + mock 测试）→ P1 抽屉 UI（工具卡片为灵魂）→ P2 `wait_for_generation` 长任务编排 → P3 按需（SSE / MCP 外接 / xAI 官方 Agent Tools API）。
- 关键设计决定（源自本项目既有教训）：路由 handler 里的生成业务逻辑须抽为内部函数供 agent 共用（幂等/限流/`meta.upstream_request` 同护栏）；agent 工具幂等键 `agent-{sessionId}-{round}-{toolCallId}` 防重试风暴；会话消息用消息表而非单列 meta（吸取 1.1GB 内联载荷教训），content_json 只存 URL 不存 base64；active 会话重启后标 interrupted 不自动续跑（对齐视频任务保守原则）；agent 无删除权、无自由 fetch（SSRF 边界复用既有媒体校验）。
- 外部事实核对：xAI Agent Tools API（2025-11 随 Grok 4.1 Fast 推出）与 Grok Build 0.1（2026-09，MCP-native）存在性已由搜索结果确认，但 docs.x.ai 在当前网络不可直连，协议细节未逐条核实——C 路线（接官方 agent 端点）只作远期记录，且与「多中转站」现实有摩擦。
- 验证：纯研究任务，无代码改动；`npm test` 未跑（未改任何源码）。文档已自查乱码与编号错误。

### 补充（同日）：docs.x.ai 官方文档逐页核对完成

- 初稿受限后改用本机真浏览器通道（browser headless）逐页读取 docs.x.ai，核对结论已写回 `docs/agent-capability-research.md` 附录 A。
- 关键新事实（修正初稿）：① xAI 已把 Chat Completions 标为 **Deprecated**，Responses API 是推荐入口（`previous_response_id` 有状态会话、服务端 30 天存储、原生 agentic tools、会话历史自动缓存计费）——agent 的 `agentChat` 应把 `responses` 提为首选协议路径，chat_completions 降为中转站兼容路径；② **并行工具调用是官方默认行为**（一次回复可含多个 `tool_calls`，`parallel_tool_calls:false` 关闭），runner 必须按批处理（一轮全部执行完回填再进下一轮），预算语义对齐官方 `max_turns`（限轮数而非调用数）；③ 工具 schema 根必须是 object（`oneOf/anyOf` 仅当全分支为 object），否则 400 点名工具；每请求最多 350 个工具；④ `tool_calls`=全部尝试（含失败）、`server_side_tool_usage`=成功且计费集合，只对成功计费；agentic 的 `completion_tokens` 只含最终文本、中间推理在 `reasoning_tokens`；⑤ 官方另有内置 server-side 工具（web/x search、code execution、image_generation 工具走 grok-imagine-image-2.0、Collections RAG）、Remote MCP Tools（`server_url/server_label/allowed_tools`，不指定白名单则全部工具入上下文）、`grok-4.20-multi-agent` 多智能体模型（beta：只回 leader 输出、**不支持客户端 function calling**、不支持 chat completions/max_tokens——与本项目架构不匹配，不采用）；⑥ 2026-09 另有独立产品 Grok Build（MCP-native coding agent），与 API 工具体系正交。
- 对设计的净影响：协议优先级反转（responses 优先）；中转站风险更实——官方新能力全押 Responses，只转 legacy chat/completions 的中转站永远走不通 C 路线，A 路线（自定义 function calling 在后端执行）是中转站场景唯一可用形态，进一步支持 P0 选型；usage 记账字段可照抄官方语义（`reasoning_tokens`/`cached_prompt_text_tokens`/`prompt_image_tokens`/`server_side_tool_usage`），成本审计口径与账单一致。

## 2026-09-23 P0 落地：服务端 Agent 工具调用循环（A 路线）

按 `docs/agent-capability-research.md` 的 P0 方案实现「研究 → 试做」闭环，全部改动通过既有门禁（`npm test` 218/218、`tsc -b`、server 严格 `tsc --noEmit`、`npm run lint`、`npm run build`）。

### 新增文件

- `server/agent-chat.ts`：协议层。`buildAgentRequestBody` / `agentChatPathname` / `parseAgentChatResponse` / `isAgentFinishTruncated` 把统一的 Agent 消息形态（user/assistant/tool_result）映射到三种线格式：chat_completions（system 首条 + tool_calls/tool 角色）、anthropic_messages（system 顶层 + tool_use/tool_result 内容块 + base64 image source）、responses（input 数组 + function_call/function_call_output item）。usage 解析兼容 prompt/completion 与 input/output 命名及 `reasoning_tokens` 明细。
- `server/agent-runner.ts`：循环语义（无 DB 依赖，可独立单测）。默认预算 8 轮/12 次工具调用（上限 16/24，env `AGENT_MAX_ROUNDS`/`AGENT_MAX_TOOL_CALLS` 或请求字段覆盖）；并行 tool_calls 按批执行；预算用尽以 `budget_exhausted` 收尾并把提示回填模型；工具抛错回填 isError 不中断；AbortSignal 支持；生成类工具幂等键 `agent-{sessionId}-{historyLen}-{toolCallId}`（含 toolCallId，同 id 重试防双扣费，不同意图各自建任务）。工具注册表 6 个：`list_generations`（slim 投影分页）、`get_generation`（slim）、`generate_image`、`generate_video`、`analyze_storyboard`、`direct_storyboard`；无删除类工具。
- `tests/agent-chat.test.ts`（15 用例）与 `tests/agent.integration.test.ts`（10 用例，mock 双网关 + 真子进程 server + 真 SQLite，零真实上游调用）。

### 主要改动

- `server/grok.ts`：client 工厂新增 `agentChat(input)`，复用 request/auth/错误映射，按 provider 的 `chatEndpoint` 走对应线格式。
- `server/index.ts`：
  - `ensureSchema` 新增 `agent_sessions` / `agent_messages` 两表与索引；启动迁移把遗留 `running` 会话置 `interrupted`（不自动续跑）。
  - 生成路由抽内部函数：`createImageGeneration` / `createVideoGeneration`（HTTP 与 agent 工具共用同一校验、幂等、限流、落库、后台任务链路），路由退化为薄壳。错误契约：未建记录抛 AppError；建了记录后失败返回 `{__error, generation}`。
  - 新增路由 `GET /api/agent/tools`、`GET|POST /api/agent/sessions`、`GET|DELETE /api/agent/sessions/:id`、`POST /api/agent/sessions/:id/turn`、`POST /api/agent/sessions/:id/cancel`。turn 同步等待整个循环，busy 检查与占位在同一同步段防并发竞态；消息持久化含 usage 记账，会话 meta 累计 `total_usage`；附图只存 URL。
- 文档：`docs/api.md` 新增「Agent 会话（P0）」节；`docs/data-model.md` 新增两表与索引；`package.json` test 列表登记新测试。

### 调试过程中修掉的真 bug

1. 幂等键漏了 toolCallId → 同会话两次同参数生成第二次命中幂等直接复用旧任务（测试暴露）。
2. `accumulateAgentUsage` 返回 Promise 未 await → meta 里 `total_usage` 恒为 `{}`。
3. busy 检查与 `runningAgentTurns.set` 之间隔着 await → 并发窗口可双跑。
4. anthropic_messages 线格式漏了 user 附图映射（图片仍按 openai 形态发送）。

### 未做（后续阶段）

- 前端 UI（会话面板）与 SSE 流式；P1（分镜工具联动产品流）、P2（server-side tools/Remote MCP、`previous_response_id` 有状态会话）按研究文档推进。
- `/turn` 目前同步等待；长任务建议前端先轮询任务详情，流式留到 P1。

## 2026-09-24 P1 落地：Agent 会话面板

按 `docs/agent-capability-research.md` §4 实现前端会话面板，与既有后端循环打通「一句话委托 → 看得到在干什么 → 产出进画廊 → 可续聊」的真实任务链路。

### 形态与取舍

- 入口：顶栏「Agent」按钮（`aria-pressed` 反映开关），面板落在**首页同一个右侧工作区档位**（宽度沿用 `--home-composer-width`）。打开时生成栏是 `display:none` 隐藏而不是卸载，草稿与已选参考图保留；画廊预留宽度不变，没动用户手调的布局。
- 移动端（≤760px）面板转全屏工作区，生成栏本来就在文档流里，不存在被压扁的栏。
- 控件语义：会话数量不可控且空间受限用 `select`；发送是主操作、停止用红色次级胶囊；删除会话是危险操作并有确认；空状态给出 3 个示例任务与 6 个工具的中文名，并说明 agent 无删除权、无自由访问外部网址。

### 新增/改动

- `src/components/AgentPanel.tsx`（新）：会话选择/新建/删除、消息流、工具卡片、空状态、运行态、错误与取消提示、附图、移动端布局。
  - 消息流把 `tool_result` 按 `toolCallId` 归并进对应的工具卡片（不单独占一条消息位置），符合研究稿 §4.1。
  - 工具卡片：工具中文名 + 单行参数摘要 + 状态图标 + 耗时（来自 turn 的 steps，按 `tool_call → tool_result` 顺序配对）+ 产出缩略图/记录列表；点击展开完整参数与结果 JSON（截断展示）。
  - **任务卡片续拉**：`generate_*` 是 fire-and-forget，提交瞬间还没有产物 URL。面板会按结果里的 generation id 走精简投影轮询，等产物就绪后补上缩略图与终态（全部到终态即停止轮询），点击缩略图或「查看详情」进入既有详情页。
  - 取消：运行中显示已用时长与「停止」；取消后给出「已取消本次执行；已经提交的生成任务不会撤回」而不是故障提示。
- `src/api.ts`：新增 agent 会话契约与 6 个接口（tools/sessions/session/turn/cancel/delete）、消息解析（`parseAgentMessageRow`/`parseAgentMessages`）与类型。
- `src/App.tsx`：`agentOpen` 状态、顶栏入口、`openDetail` 改为按 id 打开（工具卡片跳详情复用同一条路径）、本轮结束刷新画廊。
- `src/App.css`：Agent 面板与工具卡片样式；`.app-agent-open .composer-home { display:none }` 实现两种模式的互斥。
- `server/index.ts`：`/turn` 的 `images` 支持前端直选的 `data:` URI——复用既有 `materializeInlineMediaValue` 落盘成 `media/refs/<sha256>.<ext>`，消息与上游请求里只留 URL。
- `server/agent-runner.ts`：**修掉取消语义 bug**（见下）。

### 调试过程中修掉的真 bug

1. 取消 turn 时上游请求被 abort，客户端抛的是「无法连接上游服务（请求超时或已取消）」，这个错误逃出了 runner 的循环 → 整轮以 502 失败收尾、会话被标记为 `failed`，用户看到的是故障提示而不是「已取消」。现在 runner 在 `chat` 调用处捕获异常：若 `signal.aborted` 则以 `cancelled` 正常收尾，会话回到 `active`，用户的输入保留可继续对话。
2. 卡片一开始没有任何产出缩略图（提交即返回的任务当时还没有 asset），补上按任务号续拉后才满足研究稿「产出物直接内嵌缩略图」。

### 验证

- 自动化：`tests/agent.integration.test.ts` 新增「取消运行中的 turn → cancelled + active + 用户消息保留」与「附图 data URI 落盘为 media/refs、消息与上游请求无 base64」两个用例；`tests/agent-chat.test.ts` 15 例，agent 两个文件 27 例全过。
- 真实浏览器（真 Chromium，隔离环境：mock chat/image 上游 + 临时 SQLite/media + 独立 vite，不碰用户的 3001/5173，也不打真实付费上游）：27 项断言全过——面板打开、空状态与 6 个工具、生成栏让位、示例填入、并行批次两张工具卡片、助手总结、卡片缩略图与任务号、卡片状态跟到 `completed`、会话创建、画廊刷新并出现同一条记录、卡片展开参数/结果、点击进入详情页、运行中等待态与停止、取消提示与「不再显示失败」、用户消息保留、移动端全宽、console 与 4xx/5xx 均为零。
- 门禁：`npm test`、`npx tsc -b`、server 严格 `tsc --noEmit`、`npm run lint`、`npm run build` 全过（见本轮最终结果）。

### 未做（保留边界）

- **运行中的实时步骤流**需要 P3 的 SSE：P0 的 `/turn` 同步返回，中途拿不到步骤，所以面板在运行中只显示等待态与已用时长，完成后再一次显示全部工具卡片。
- P2 的 `wait_for_generation`（一句话出片的长任务编排）仍未做；目前模型可以自己用 `get_generation` 查询进度。
- 分镜类工具（`analyze_storyboard` / `direct_storyboard`）的结果卡片只显示标题与镜头数，完整镜头表仍要看对话文字，尚未联动到分镜面板。

## 2026-09-24 修复：启用本机 z-image 后换不回线上图片源

### 现象

图片能力绑到本机 z-image（`local://z-image` / `z-image-local`）后，设置页把图片供应源切回线上（pptoken、gpt-image-2、OpenRouter…）也换不回来：保存后请求仍然走本机推理，`/api/settings` 里 `bindings.image.family` 一直是 `local-z-image`。

### 根因

1. `server/adapters.ts` 的 `detectProviderFamily()` 把模型名 `z-image-local` 和端点标记 `local://z-image` 平级判定：线上 baseUrl + 残留的 `z-image-local` 模型会被判回 `local-z-image`，于是整条链路重新接回本机推理。
2. `PUT /api/settings/bindings/:capability` 不校验供应源与模型的组合，线上供应源可以绑 `z-image-local`（反向也成立），留下矛盾状态。
3. 设置页切换供应源时只改 `providerId`、不同步模型 ID，上一个源的 `z-image-local` 留在这里，保存就是一次静默误配。
4. 上述误配还会被探测结果写回：线上源的 `lastModels` / `recommendedImageModel` 被 `z-image-local` 覆盖（实测 provider 15「pptoken」与 20「gpt-image-2」都被写脏），设置页的候选模型和下拉文案跟着一起错。

### 修复

- `server/adapters.ts`：`local-z-image` 只由端点标记 `local://z-image` 判定；模型名仅在完全没有 baseUrl 时兜底（环境变量回退路径）。
- `server/index.ts`：`upsertCapabilityBinding()` 增加组合校验——模型是本机标记而供应源不是本机（或反过来）一律 `400 MODEL_PROVIDER_MISMATCH`，文案点名该供应源并要求填它自己的模型 ID。
- `src/components/SettingsView.tsx`：新增 `providerModelsFor()`（推荐模型优先、过滤掉不属于当前能力的模型、线上源过滤历史污染的 `z-image-local`）与 `applyProviderForTab()`，切换供应源时同步切换模型 ID；选「环境变量回退」回到该能力默认模型；下拉文案追加该源自己的模型；模型为空时给出「先点测试连通拉取，或直接填写模型 ID」的说明，而不是留一个空框让人猜。

### 验证

- 自动化：`tests/adapters.test.ts` 新增 `detectProviderFamily` 回归用例（线上 baseUrl + `z-image-local` → `generic`；无 baseUrl 时仍兜底 `local-z-image`）；`tests/server.integration.test.ts` 新增「线上供应源绑 `z-image-local` → 400 `MODEL_PROVIDER_MISMATCH`，且绑定没有被改写」。全套 `npm test` 222/222 通过。
- 真实浏览器（真 Chromium 打真实 5173 + 3001，脚本 `binding-switch-verify.mjs`）：17 项断言全过——先把图片绑定放回本机 z-image 建立基线（生成栏出现 LoRA 区），设置页切 `gpt-image-2【6分/张】` / 本机 z-image / pptoken 时模型跟着切走（不再残留 `z-image-local`），线上源上填 `z-image-local` 保存被拒且红条给出修复说法、绑定未被改写，保存 pptoken 绑定后 `/api/settings` 落到 `pptoken / grok-imagine-image`（`family: grok`），视频绑定未被牵连，回到画廊生成栏不再显示本机 z-image 的 LoRA 区。
- 数据修复：用只读的「图片能力」探测（`POST /api/providers/:id/test`，不发起付费生成）刷新被污染的目录，pptoken 恢复 8 个 `grok-imagine-image*` 模型、gpt-image-2 恢复 4 个 `gpt-image-2*` 模型；图片绑定已切回 `pptoken / grok-imagine-image`。
- 门禁：`npm test`、`npx tsc -b`、server 严格 `tsc --noEmit`、`npx oxlint src server`、`npm run build` 全过。

### 未做（保留边界）

- **没有发起真实付费出图**：本轮验证到"绑定 + 请求路由 + 上游目录可用"为止，`grok-imagine-image` 已在 pptoken 目录中（图片能力探测 `available`），但"切回线上后真出一张图"需要用户确认后单独跑一次。

## 2026-09-24：修正 pptoken.cc 的生图接入（`gpt-image-2` 走 OpenAI Images 合同 + 4K）

- 上一轮遗留的"真出一张图"这次补上了，结论是**当前绑定根本出不来图**：`pptoken / grok-imagine-image` 请求成功（200，6.5 s），但响应是 `url: https://imgen.x.ai/xai-imgen/...`，这台机器连 `imgen.x.ai` 直接连接超时（实测 8 s timeout），图片永远下载不回来；改要 `response_format: "b64_json"` 又被中转站回 `503 upstream failed`（连试两次）。也就是说这一族在 pptoken 上无解，只有 `gpt-image-2` 这条路能通。
- 取证（真实付费探针，约 6 分/次，共 4 次）：① 沿用现有通用请求体 `{prompt, model, n, response_format:"url", aspect_ratio, resolution}` 打 `gpt-image-2` 会 200，但回来的 `api.funai.works/v1/images/content/...` 直连 401、换回供应源域名 404，`aspect_ratio`/`resolution` 被静默忽略；② 去掉 `response_format` 后响应变成内联 `b64_json`（7.8 MB base64 → 5.8 MB PNG）；③ 带 `size:"3840x2160", quality:"high", output_format:"png"` 得到**真实 3840×2160** PNG；④ 编辑接口只认官方 multipart，xAI 形态的 `image:{url}` 被回 `400 images[].image_url is required`，`multipart/form-data`（`image` 文件字段 + `size`/`quality`/`output_format`）200 且同样回 b64。
- 代码：`server/adapters.ts` 新增 `openai-image` 家族（模型 ID 以 `gpt-image`/`chatgpt-image` 开头即判定，OpenRouter 的 `openai/gpt-image-*` 仍先被它自己的分支拦下）。生成体只有 `model/prompt/n/size/quality:"high"/output_format:"png"`；`size` 由 `resolution`（1k/2k/4k，也接受显式 `WxH`）+ `aspect_ratio` 按帮助页合同计算——长边 ≤3840、宽高 16 倍数、长宽比 ≤3:1、总像素 655,360–8,294,400，档位总像素 1024²/2048²/8,294,400（16:9 恰好 3840×2160）；`auto`/缺失比例按 1:1，缺档位按 1k。`server/index.ts` 的编辑分支对新家族改走 `buildOpenAiImageEditForm`（本地 `/media/*` 先还原成字节再作为文件字段上传），`server/grok.ts` 只在 body 不是 `FormData` 时才补 `application/json`。生成栏只在这个家族下多一个 `4k` 档位（切回其它家族自动落回 1k）。
- **顺手堵住一个刚被引入的库膨胀**：`createImageGeneration` 原本把整个上游响应铺进 `meta_json`（`...(typeof data === 'object' ? data : {raw:data})`）。`url` 形态时只是一条地址，换成 b64 形态后**一张 4K 图就往库里写 12,244,480 字符 base64**（实测 `generations#380` 的 `meta_json` 12.2 MB）。现改为 `imageResponseMeta()` 只投影 `created`/`usage`/`image_count`，产物本来就已经落盘到 `media/`。本次验证自己写出的 #380 已按同规则清成 763 字符（CAS 更新，只动这一行）；历史遗留的 #285（529 KB b64，2026-09-03 的本机 z-image 记录）属于用户既有数据，**只报告未改动**。
- 验证：`tests/adapters.test.ts` 新增 7 例（家族判定、档位映射、全部生成栏比例 × 三档落在合同内、非法档位/尺寸/比例的结构化错误码、请求体形状、multipart 表单字节往返）；新增 `tests/openai-image.integration.test.ts`（2 例，mock 网关 + 真子进程 server + 真 SQLite、零付费）锁住生成请求体、b64 落盘逐字节一致、编辑走 multipart 且上传的正是本地源图字节、`meta_json < 4 KB` 且不含 `b64_json`、以及视频档位混入图片请求时的 `OPENAI_IMAGE_RESOLUTION_UNSUPPORTED`。全套 `npm test` **231/231** 通过，`npx tsc -b`、server 严格 `tsc --noEmit`、`oxlint`、`npm run build` 全过。
- 真实端到端（付费 2 次，共约 12 分）：把图片绑定切到 `gpt-image-2【6分/张】/ gpt-image-2`（`family: openai-image`）后，经运行中的 :3001 出图——`#380` 4k/16:9 → `media/image-380-0-*.png` **3840×2160** PNG（9.18 MB）；`#381` 1k/2:3 → **832×1248** PNG，且 `meta_json` 只有 729 字符、无 base64。真实浏览器（真 Chromium 打 5173 + 3001）9 项断言全过：openai-image 绑定时档位是 `1k/2k/4k`、点 4k 后请求摘要显示「图片 · 4K · 2:3 · 1 张」、`/media` 返回 3840×2160 且画廊真的渲染了这张产物、切回 grok 家族后 4k 档位消失、无 console 错误。
- 边界与遗留：图片绑定现为 `gpt-image-2【6分/张】`（用户想换回 `grok-imagine-image` 需自备能访问 `imgen.x.ai` 的网络）；`gpt-image` 的 `quality` 固定 `high`（帮助页推荐值，未做成可调项）；4K PNG 单张 ~9 MB，是图库体积的主要增量；`generations#285` 的 541 KB 历史 b64 仍留在库里（只报告未清理）。

## 2026-09-24：视频反推接入（MiniMax H3 反推方法，两阶段确认协议）

- 起因：用户给了 [gnipbao/minimax-h3-video-reverse-skill](https://github.com/gnipbao/minimax-h3-video-reverse-skill)——它是一个**方法论文档包 + 校验脚本**，不含模型、不调 API。核对 README / `SKILL.md` / `references/h3-adapter.md` 后发现两件事：① 它的 H3 契约与 grokmaker 已有实现**独立吻合**（三字段 T2VA、Ref2VA 六段、I2VA/FL2VA 对齐行、`fully_preserved` 一族保留标记、`fully_copy` 一族音频标记、`<scenetrans>` 配对、`(S1)` 说话人），等于给现有实现补了一份外部佐证；② 真正的缺口是**我们有「图推分镜」，没有「视频反推」**——`analyzeStoryboard` 只吃图片，补不上视频时间轴上的真实剪辑边界与不可见中间态。
- 顺手修掉一个自己上一轮埋的不一致：agent 的 `generate_video` 曾放行 `0-60` 秒，而所有适配器都封顶 15 秒（`autoDlDuration` 1-15、`miniMaxVideoDuration` 4/5-15）。现收紧为 **1-15 整数秒**并写明各 family 的进一步收窄，加回归测试锁住「越界在工具层被拒且不触达上游」。
- `server/video-observation.ts`（新增，确定性证据层，不调用模型）：ffprobe 读容器/流事实；抽帧用 `-copyts -ss T` + `showinfo` 取回**源时间轴的真实 PTS**（读不到时记 `ptsExact:false`，不伪造）；候选切镜用 ffmpeg scene 检测器。**实测边界**：`-ss` 落在末帧之后会以 `-22` 退出且**不产出任何文件**，所以末帧采样点取 `duration - 1/fps` 而非 `duration`，抽帧失败再按帧周期逐次回退重试，仍失败就记为证据缺口。抽帧以下采样 JPEG 控制体积。
- `server/video-reverse.ts`（新增，两阶段协议，纯逻辑可单测）：第一阶段只产出「内容复述 + 叙事理解 + 目标保留项 + 待确认疑问」；模型若提前吐出 H3 交付块，解析层会**剥掉并置 `leakedDeliverable`**。事实的 `state`（observed/uncertain/user_requested）与 `channel`（frame/audio）越界一律降级，不原样透传；镜头边界缺省为 `uncertain` 而不是 `certain`。确认门 `assertConfirmed` 在代码里兜底，目标时长钳到 4-15 秒。
- `server/index.ts`：新增 `video_reverse_runs` 表（证据与结论分开落库：`probe_json`/`frames_json`/`understanding_json`/`confirmation_json`/`deliverable_json`），启动时把上次残留的 `observing` 标为 `failed`（观察是同步的，不可能还在跑）。6 条业务路由 + 1 条模式目录路由：`GET /modes`、`GET /runs`、`GET /runs/:id`、`POST /analyze`、`POST /runs/:id/confirm`、`POST /runs/:id/compile`、`DELETE /runs/:id`。输入支持本机 `/media`、公网 http(s)（**边下边计数，超限立刻中断**，不是先下完再检查）与 data URI（复用既有 `refs/` 内容寻址）。源片与抽帧落在 `media/video-reverse/<id>/`，与 MV 同一条子目录纪律——存储统计与孤儿清理只遍历 `media/` 顶层文件，因此不会被误删，删除记录时整目录移除。
- agent 侧新增 2 个工具（工具目录 6 → 8）：`analyze_video_reverse` / `compile_video_reverse`。**确认门在工具层先拦一次**：不带 `user_confirmed`/`user_skipped_confirmation` 调用编译直接返回工具错误，模型无法自行推进；经 agent 转述的确认落库为 `source: "agent-relayed"`，与用户在界面上的 `user-api` 确认区分开，不混为一谈。
- 交付物的诚实性：`t2va` 块走**既有的 `validateH3Prompt`** 做确定性校验，通过才 `validation.ok:true`，失败如实填 `message`；I2V 逐镜生产包不是六段式，标记为「不适用」而不是「通过」。
- 验证：新增 3 个测试文件共 14 例——`tests/video-observation.integration.test.ts`（合成红蓝硬切素材，锁 PTS 单调/末帧落在时长内/帧数上限/切镜候选/幂等，ffmpeg 缺失则跳过）、`tests/video-reverse.test.ts`（11 例，锁泄露剥离、状态降级、确认门、时长钳制、模式与内容自洽）、`tests/video-reverse.integration.test.ts`（2 例，真子进程 server + mock chat 网关，锁「确认前 `deliverable` 为 null」「未确认编译 409」「帧确实以 data URI 进入模型请求且库里无 base64」「下载路径 source_kind=url」「格式不合规时 `validation.ok:false`」「agent 不能替用户确认」）。全套 `npm test` **246/246** 通过，server 严格 `tsc --noEmit`、`oxlint`（0 警告 0 错误）、`npm run build` 全过。同步更新 `docs/api.md`（新增「视频反推」一节 + 工具目录改 8 个）与 `docs/data-model.md`（新增 `video_reverse_runs` 表与索引、媒体子目录说明）。
- 边界与未做（如实记录）：① 所有测试都是 mock，**没有真实调用付费上游验证反推质量**，H3 反推的画面忠实度也未做人工对照；② 第二阶段只接确定性 `validateH3Prompt`，没有接 `validateH3PromptWithRepair` 的 LLM 修复链，格式失败时如实回报失败而不自动重写；③ 场景检测是启发式（实测对 3.0s 真实硬切报 3.2s），**不能当作镜头边界结论**，叠化/闪白可能漏检；④ 前端尚未接入，本轮只有 API 与 agent 工具；⑤ 下载路径未做公网/内网地址限制（本机单用户工作台，与既有上游下载一致），若将来面向多租户需补 SSRF 防护。

## 2026-09-25：vchat（带视频的 Agent 会话）+ 原生视频理解接入

- 起因：用户指出 **agent 要能上传视频，所以不能直接用 chat**，并要求新增 vchat。原因成立且是硬约束：普通 turn 走 JSON，附件是 data URI 图片——视频既装不进这个通道（base64 膨胀 + body 上限），多数 chat 模型本身也吃不下视频。
- 随后用户给出两份视频理解文档（小米 MiMo `video-understanding`、MiniMax `text-chat-openai`），并确认「目前看到两个模型支持视频理解」，选定**两条都接**。
- 落盘与校验：`POST /api/vchat/uploads` 收**原始字节**（非 JSON、非 multipart），按内容寻址落 `media/refs/<sha256>.<ext>`（与参考帧共用去重），落盘后立刻 ffprobe 校验。测试抓到并修掉一个真 bug：非视频文件原本回 **500**（ffprobe 非零退出被当工具故障），已改为 **400 `VIDEO_UNREADABLE`** 并删除刚落盘的坏文件——坏输入不该让用户以为服务器挂了。
- 第四个能力绑定 `video_understanding`：只在**带视频的 turn** 上生效，纯文字 turn 仍走 chat 绑定，不劫持用户现有模型。方言按模型 ID 白名单判定（`mimo-*` → MiMo，`MiniMax-M3*` → MiniMax，其余一律不发视频块、回退抽帧）。MiMo 文档明确 base64 ≤50MB，因此**优先 base64 直传，超限如实回退抽帧并把原因同时写进给模型的事实块与前端说明**，不静默降级。
- 又一次「测试抓到真问题」：把 `video_understanding` 加进 `CAPABILITIES` 后，**初始化迁移会把新能力顺手绑到默认供应源**（`for (const capability of CAPABILITIES)`），于是每个新库都会把带视频的 turn 路由到一个不支持视频的 chat 供应源 + `DEFAULT_MODELS` 里的 MiMo 模型 ID。已把迁移限定为最初的 `chat/image/video` 三个能力，新能力必须由用户显式绑定；同时把硬编码的 `isCapability` 改为从 `CAPABILITIES` 推导，避免下次新增能力时这里漏改（漏改表现为接口莫名 400，本轮就是这样被测试逮到的）。
- 诚实性（本轮最重要的一条）：`/media/...` 是**本机相对地址，远端模型取不到**——核对 `grok.ts` / `agent-chat.ts` 后确认既没有任何地方把本地媒体换成可取的形态。因此给 agent 循环加了 **opt-in** 的「落库留 URL、发出去换字节」分离：`resolveImagesForUpstream` / `resolveVideosForUpstream` 只替换请求体，`history` 不动，**库里永远不出现 base64**，且不传 resolver 时行为与之前完全一致（既有 chat 附图测试未受影响即为证据）。抽帧进入模型的事实块也据此分两套措辞：只给帧时写死「你看到的是离散采样帧，不是连续视频」，直传视频时才改口。
- 验证：`tests/vchat.integration.test.ts` 2 例（真子进程 server + mock chat 网关 + 合成素材）。例 1 覆盖原始字节上传、内容寻址去重、**非视频被拒且不留垃圾**、帧以 data URI 进请求、时间事实进文本、库里无 base64、抽帧落在 `media/vchat/<session_id>/v<N>/frames/`、非法视频地址 400/404、无附件 turn 照常。例 2 显式绑定 `video_understanding` 后，断言请求里带 `video_url` 内容块、`url` 是 `data:video/mp4;base64,…`、MiMo 方言带 `fps:2` 与 `media_resolution`、**不再叠发采样帧**、事实块换成「视频本体已发出」措辞、库里仍只有 `/media` 地址。
- 边界与未做（如实记录）：① MiniMax 的视频块形状现由用户提供的官方示例确认为 `{type:'video_url', video_url:{url}}`（无 `fps`），但**base64 是否被 MiniMax 接受未经真实调用验证**——该示例只给了公网 URL；若上游拒绝，错误会原样透出而不会被吞掉。② 两个模型的视频理解都**没有真实付费调用验证**过。③ 上传的视频按内容寻址留在 `media/refs/`，**删除会话不会回收**，需人工判断。④ `analyze_video_reverse` 内部仍走确定性抽帧，原生视频只影响「模型直观看视频」这条链，未改造反推工具本身。
- 前端联调（真实上游，非 mock）抓到并修掉一个我自己埋的**高危 bug**：`agent-runner.ts` 的 `messagesForUpstream()` 只替换**当前**用户消息里的附件，历史消息上的 `/media/vchat/.../frames/*.jpg` 被原样发给远端模型，上游直接 400 `image_url must either be a base64-encoded image or a URL`。后果是**视频会话从第二轮起必然失败**——而「确认理解 → 编译提示词」正好是第二轮，也就是说两阶段协议的第二步在 UI 上根本走不通（对照：无图历史的新会话第二轮正常）。修法是让内联范围覆盖**整段历史**，并且每一轮都套用到**当时**的 history。
- 这个 bug 值得单独记一笔的原因不是代码本身，而是**它为什么没被测出来**：mock 网关什么都收，所以「把取不到的本机地址发给上游」这类错误在测试里完全隐形。补的回归测试锁的是不变量本身——「**任何一次出站请求里都不得出现本机 `/media` 地址**」，并且额外断言第二轮**仍然带着**那些帧（内联成 base64），以区分「真的内联了」和「把历史附件丢掉蒙混过关」。同类收窄：第一版修复我自己又引入了一个更隐蔽的错——解析时把 history 快照下来，导致工具循环第二轮看不见自己的工具结果、反复调同一个工具直到预算耗尽；测试立刻抓到（4 次 analyze 调用 + `budget_exhausted`）。

## 2026-10-03：《空座》完整视频及H3对白/编码规则

- 真实任务 `e637933c-8e0c-49b2-a057-4e16783acddc`，两位用户图片原型陈屿/许澈，无声音样本。完整成片45.000秒、1344×768、24fps、1080帧，26,111,429字节。[MP4](output/empty-seat-production/空座-45秒-768p.mp4)。
- 成片采用#391降落与洞口、#393转身进洞/发现巨型骨质空驾驶座、#394同洞室座椅琥珀脉络亮起。每段保留0–15秒，实际末帧作为下一段第一张参考。原始15.083333秒片段没有补时。备用头盔等道具存在生成细节差异，最终座椅小角度旋转未从离散证据确认，不宣称全片无瑕疵。
- 严重失误与修复：助手通过PowerShell字符串JSON改写第二段未强制UTF-8，中文剧情与第1段实际状态变成问号；角色约束仍完整，#392因此只生成静态人物。错误尝试/编码损坏快照保留。通过Node UTF-8 JSON恢复文字、逐字段回读完全一致后明确重做一次为#393，并核对其实际出站正文有进洞/空座事件、无连续问号。
- #392曾因上游ECONNABORTED被标记失败，按原ticket/assetId调用refresh成功取回，无重复提交；随后因输入损坏不纳入成片。第三段原ticket同样通过refresh取回。
- 常态化规则：新增 [H3对白与UTF-8规则](docs/h3-dialogue-policy.md) 与 `server/h3-dialogue-policy.ts`。AutoDL/MiniMax最终出站提示词默认无对话、无旁白、禁伪语言/含混音节和说话口型；有对白按明确角色/语言/逐字原文，保留原台词。优化器自创的对白盒在没有明确对白时剔除。正常配乐意图仍允许无人声器乐，不把无对白等同无配乐。长视频文字保存与视频提交拒绝大量连续问号/替换字符，400 `PROMPT_ENCODING_INVALID`，不调用生成上游。
- 验证：267项全量回归通过，服务端类型检查通过，lint零告警。FFprobe45秒/1080帧/768高/H.264及48kHz双声道AAC通过，FFmpeg整片解码通过。真实浏览器在0.1、14.8、15.1、29.8、30.1、44秒实测播放推进且无播放器错误；390px无横向溢出；真实点击“下载长视频”产生`空座.mp4`，26,111,429字节，保存完整交付副本。[浏览器证据](output/playwright/empty-seat-final-proof.log)、[文件证据](output/empty-seat-production/final-verification.json)。
- 边界：保留模型原声，未自动试听/识别人声；画面检查、音轨存在和播放成功不能证明无随机对白。规则已验证落入出站稿，不宣称能保证模型100%遵守。最终交付为完整MP4，不再停留在计划阶段。

## 2026-10-04：长视频分镜检查员与导演镜头能力

- 用户指出《空座》第一幕后半从洞穴走出来、第二幕又进入，是剧情折返。原审核只重视末帧并据错帧改起点，漏查整段方向。明确记录为错误；原成片保持字节不变，不重新生成/剪辑。两个MP4 SHA256仍为`49e5c3f6210c0ca925e18091e3c7bc7023cb692e5ad4e94b277b9a6949a5a949`。
- 检查员单独抽取最多16张有序画面，先不提供剧本盲看还原实际事件，再以不可改写的观测时间线对照原故事/前后段。实测修正了初版照抄剧本的偏差，捕获约6.5–15秒洞口在后、人物面向镜头逐渐靠近，判官阻断。采样不能证明全部运动/音轨。
- 持久报告含时间线、方向、问题严重性/证据秒数、双模型和源/保留区间/全片计划/前段状态指纹。错误、未知、失败、过期都不自动放行，阻止接受/继续付费生成/重合成；待审片段人工排除误判须记录至少12字复核理由。已有成片继续播放/下载。下段建议不自动改写计划，避免合理化错误末帧。
- 新建长视频复用现有导演目录、强度、本段镜头重构与质感控件。创建计划纳入方法，提交前编译具体机位/运动/覆盖正文，保留人物编号、对白规则及实际起点。关闭叙事重构，不跨段挪动或重演动作。既有任务不伪造新导演快照。
- 真实UI创建草案`03115bf0-dfcb-4ced-9bdc-f01177e5b08b`（雷德利·斯科特/强/允许镜头重构/80年代香港电影），保存回显、刷新恢复与390px无横向溢出通过，未提交视频。[表单与保存证据](output/playwright/long-video-director-persisted-proof.log)。最终第一幕复查为blocked且报告有效，[真实页面复查证据](output/playwright/storyboard-final-live-proof.log)确认原成片与源生成状态/路径/保留区间未变化，下载仍可用。
- 最终274项全量回归通过；严格服务端类型、前端构建通过，lint无警告。覆盖方向折返阻断、检查失败停付费、旧报告失效、盲看片与剧本隔离、判官不能补齐unknown、带理由人工记录、导演方法与固定质感进入实际createGeneration正文。没有使用新视频上游提交作为测试。[回归日志](output/empty-seat-production/storyboard-full-tests.log)。
- API/schema与恢复边界已更新：[长视频文档](docs/long-video.md)、[API](docs/api.md)、[数据模型](docs/data-model.md)。

## 2026-10-05：恢复图片任务 #383 并补全响应中断诊断

- #383 原有两条失败资源（1234、1235）只记录 `terminated`，无底层原因。`server/grok.ts` 原来只捕获 fetch 建连错误，`response.text()` 中断未经结构化处理。现将正文读取中断统一记录为可重试 `XAI_NETWORK_ERROR`，保留受限长度的底层 cause；不自动重发可能已计费的生成 POST。
- 真实重试一次：沿用原供应源 provider 20 / `https://api.pptoken.cc`，显式使用原 `gpt-image-2`，原参考图、已有优化稿、multipart 编辑、4k / 16:9 / 1 张，关闭重复优化；追加到 #383，不删除旧失败记录。新资源 1287 为 `ready`，任务 `completed / done`，实际 PNG **3840×2160、9,910,007 字节**，本地 `media/image-383-2-1791132251467.png`，媒体 HTTP 200，SHA256 `E5A9B5A1B2BE73647C184FCA0894A172278E9E63DABFCDBDA188CDCE01A4A6D0`。当前图片默认绑定 `gpt-image-2.5` 未改动。
- 真实侧栏浏览器打开 5173，点击 #383 再选择第 3 个版本，显示「已完成」「3/3」及可用下载地址；直接读取产物确认角色参考图已生成。旧失败版本仍显示历史错误，选择版本 3 查看新结果。
- 验证：响应中途断线的真实 HTTP 回归验证结构化错误和 `UND_ERR_SOCKET`；errors / adapters / openai-image 集成测试 **47/47** 通过，前端 TypeScript 构建检查、改动文件严格 NodeNext 类型检查通过；改动文件 lint 0 警告 0 错误。全仓 lint 0 错误、6 条其他文件警告。
- 边界：历史记录未保存传输 cause，无法确定当时是超时还是上游断线；本次重试成功证明原接口参数可用，不宣称已排除所有间歇性上游失败，也未据猜测扩大网络超时。

## 2026-10-04 — H3 对白语言占位符与人物声音参考修正

- 核对 [Molyin H3 指南 3.1 / 5.2](https://molyin.com/zh/guide/minimax-h3)：稳定说话人编号关联角色，音频参考提供音色与语感，语言标签标记实际所说语言，台词取自剧本而非声音样本。
- `server/h3-dialogue-policy.ts` 排除被误识别为台词的语言/原文模板，恢复原文中连续引用及独立引用的逐字对白；真实台词误用语言占位符时补实际语言标签，保留已有明确语言与角色标记。重复执行守卫不会累加规则或重复提取校验清单，后续人物素材指令仍保留；无对白仍禁止新增人声。
- `server/h3-style-prompt.ts` 去掉格式化/语言修复提示中的对白占位模板，明确使用实际语言标签和逐字台词；Chat 不声称听过音频，但保留用户明确的角色与声音参考关联。
- `shared/character-profiles.ts` 明确实际发声时将稳定说话人编号关联到该人物的真实 Audio 编号，跨镜头保持对应，只借音色、语感与说话方式，不复制样本台词、背景音或音乐。未更改参考素材编号和生成 API。
- 新增用户两句宇航员台词、连续引用、占位符、同一行多说话人、重复守卫与人物音色绑定回归；AutoDL 集成通过真实本地服务路由核对 mock 上游收到的提示词与资源/任务历史记录一致。未调用付费视频生成或修改已有历史视频。
- 按用户补充，先实现粤语：人物资料明确写有粤港澳、广东、香港、澳门或粤语（兼容相关繁体写法）时，其中文对白标为 `[Cantonese]` 并指定粤语发音；台词文字与标点不翻译、不改写成粤语口语。音频样本仍提供音色和语感，不能覆盖此发音语言规则。其他省份方言留待可用性验证后扩展，本次不自动推断。
- 普通视频提交与长视频分段提交均传入人物快照，按角色名称/稳定说话人编号逐人选语言；相同台词的粤港澳角色与四川角色不串标签，已有英文对白保持原文与语言，无对白不新增人声。长视频测试覆盖原型修改后仍沿用冻结的广东身份及粤语，以及续段图片编号变化时声音编号不变。
- 验证：相关回归 **74/74** 通过，补充长视频粤语快照链路用例通过；严格 NodeNext 类型检查与 `npm run build` 通过，改动文件 lint 0 警告、0 错误。验证的是提示词与提交合同，粤语可用性依据用户提供的已验证结果；本次未重新生成视频或试听新产物。

## 2026-10-06 — 成片后处理：电影质感与插帧（长视频 + 普通单条视频）

- 起因是[小码哥《零成本 AI 漫剧生成器实战笔记 · 12》](https://mp.weixin.qq.com/s/wctLBLN5GiOHtgPg8cvVhg) 的 `_GRADE` 滤镜链（去 AI 图感）。用户补充了更要紧的一点：H3 产物不只有过锐的「AI 图感」，帧率也偏低，所以要求把电影质感做成**可勾选项**、并额外加上**插帧**；挂载位置由用户选定——两条链路都在生成栏里勾，勾了就对新产物生效。
- 命名与合同是一次性的决定：**成片后处理**只作用于已经拿到的画面，不改提示词、不重新生成、不产生上游费用；它与已有的「镜头质感」（长视频 `direction.stylePreset` / 普通视频 `style_preset`）是两件事，后者进提示词、影响生成。两者在 UI、文档与代码里都分开命名，不用「质感」单独指代任何一个。
- 合同与滤镜串只写一份：`shared/video-post-process.ts` 定义 `VideoPostProcess { cinemaGrade, outputFps: 24 | 48 }`、校验与默认值，`server/video-post-process.ts` 定义滤镜串与 `postProcessVideo`。两条链路都引用它——插帧链尾那个 `fps=` 是防丢帧的关键，各写一份必然漂移。原先写在 `server/long-video-media.ts` 里的重复定义已删除。
- **插帧必须补尾随 `fps=`（本次最重要的实测发现）**：`minterpolate` 会丢掉尾部若干帧——本机实测 243 帧 @24fps 插到 48fps 只得到 **483** 帧（应为 486）、时长 10.0625s（应为 10.125s），145 帧则得到 287（应为 290）。丢掉的这部分会让成片比音轨短，并触发长视频的精确帧数校验（`LONG_VIDEO_TIMELINE_MISMATCH`）。链尾补 `fps=<目标>` 后实测帧数与时长都精确（486 帧 / 10.125s）。
- 层级顺序固定为「逐段归一 → 插帧 → 质感 → 拼接」，且不可重排：颗粒是逐帧噪点，必须压在插帧之后，否则运动估计会去追踪刚加上的噪点（既拖慢又出拖影）；插帧逐段进行而不是在最终拼接上做，避免在硬切处把相邻两段互相估计成鬼影；调色放在 scale/pad 之后，暗角与颗粒才作用于定好画幅的画面。
- 普通单条视频在**下载落盘时**就地处理（写临时文件 → 合成 → 覆盖原文件），`local_path` / `result_url` 不变，且必须早于 `ensureVideoPoster`：封面是从这个文件抽的，而 `/api/assets/:id/poster` 带 immutable 缓存，先出封面再换文件会永久留下一张对不上的封面。过程中 asset `phase` 为新增的 `post-processing`（前端显示「成片后处理中」），否则用户只会看到「保存到本地」卡上几分钟。
- 后处理失败**不回滚下载**：上游那条视频是花了钱生成的，宁可发布未处理的版本也不能把它判成失败。此时 asset 仍为 `ready`，原因写入 `meta.post_process_error`，详情页明说「成片后处理未生效，这条视频仍是可用的未处理版本」，不静默降级。
- 参数按两个**扁平标量**入库（`post_process_cinema_grade` / `post_process_output_fps`），不用嵌套对象：`buildMetaMergeAssignment` 对 snake_case 标量走 `json_set` 原地合并，嵌套对象会退化成读出整个 `meta_json` 再重写，正是注释里警告的每 tick 20MB 开销。三个键都加进了 `SLIM_META_SCALAR_KEYS`——这是白名单，不加就在 3 秒轮询的精简投影里被剥掉（`regeneration_resolution` 就是漏掉的一例）。插帧同时靠这个白名单读取，所以下载落盘时用一次精简读就能取到设置，不必整包读出可能含内联参考帧的 `meta_json`。
- 插帧按输出帧数放宽超时：本机实测约 0.31 秒/输出帧（768×1344、`-preset fast -crf 18`），45 秒成片约 5–6 分钟、300 秒可到半小时以上，原来的 10 分钟硬上限会在中途杀掉长片。`VIDEO_POST_PROCESS_TIMEOUT_MS` 可覆盖（毫秒，下限 60 秒），旧名 `LONG_VIDEO_FFMPEG_TIMEOUT_MS` 继续生效。实测 `-threads 2` 与默认无差别，瓶颈在 minterpolate 而非编码器。
- 只提供 24→48（2×）一档，刻意不做 60fps：48 是 24 的整数倍，帧数与时长都精确，不必放宽长视频合成的精确帧数保证；2.5× 会让奇数长度的裁剪产生半帧，只能靠 ±8.3ms 容差或让音轨迁就视频来收场。非法取值（60、字符串 `"48"`、`cinemaGrade: "yes"`）在提交前以 400 `VIDEO_POST_PROCESS_INVALID` 失败，不静默降级成关闭。
- 顺带修掉一处潜伏的测试脆弱：`tests/server.integration.test.ts` 是唯一没有覆盖 `GENERATE_RATE_LIMIT` 的集成套件，默认 12/分钟的上限会让后半段按顺序执行的用例随机 429；按其余套件的既有做法改为 100。
- 验证：电影质感实测不改变帧数，只改体积（768×1344 / 243 帧 / 10.125s 源片：无处理 6.83MB、仅调色 6.51MB、调色+颗粒4 8.49MB、颗粒6 16.29MB），与文章给出的比例形状一致。新增 3 个集成用例（对照组断言关闭时落盘字节与上游原片逐字节相同；电影质感断言真的重编码过、时长与帧数都不变、并从精简列表读回这两个键；插帧断言实测恰为 48fps / 48 帧 / 时长不变），加 3 个校验拒绝用例；`tsx --test` 下 `server.integration.test.ts` **29/29**、长视频与精简载荷四个文件 **29/29** 通过，`tsc -b`、`vite build`、改动文件 `oxlint` 全部干净。真实浏览器验收：视频模式下两个复选框在首页与详情页生成栏都渲染正常、可勾选并正确回显（勾选后 `checked: true`），旧记录不产生任何 chip 或警告，验证后已把勾选复原。
- 边界：普通视频的后处理是**创建时**参数，没有 PATCH 接口给已生成的视频补做，用户存量 H3 视频要吃到这两个效果只能重新生成（长视频路线则受 `storyboardCanProceed` 门禁，缺失/过期分镜报告会以 409 挡住重新合成）。处理前的原始字节不留存（原文件被覆盖，asset 仍保留 `remote_url` 作为上游引用）。本机没有 RIFE / libplacebo / Vulkan 光流可用，`minterpolate` 是唯一选择，复杂运动上可能有拖影，这一点写进了选项 title 与 `docs/long-video.md`。体积与耗时数据来自本机 ffmpeg 9.0 实测，不是对上游码率的承诺。

## 2026-10-07 — 第 421 号任务：末尾三镜各 0.2 秒，以及用户自写的台词被当成"自创台词"删掉

- 起因是用户拿第 421 号任务（15 秒恐怖喜剧《踩乐高》）的出站稿截图发问：`00:14.400 / 00:14.600 / 00:14.800` 三个切点是否合理。结论是不合理：切点确实递增、也确实小于时长，但 Shot 2–4 各只有 0.2 秒（24fps 下约 5 帧），而每个镜头都描述 2–4 秒的动作；剧本自己写的是 `0-4秒 / 4-8秒 / 8-12秒 / 12-15秒`，正确切点是 `00:04.000 / 00:08.000 / 00:12.000`。`meta.optimize_warning` 当时是空的——也就是说这条稿子一路无提示地出站了。
- 根因有三处：① `parseShots` 只校验切点递增且小于时长，`redistributeH3CutTimes` 没有单镜下限，所以"贴着片尾的斜坡"是合法输入；② 时长算术类告警（单镜过短、末镜过短）被关在 `combatSignalCount >= 2` 的打斗门控后面，而这条喜剧全文只有一个"摔"字，门控不成立；③ 格式与时长问题按项目约定只告警不拦生成，于是什么都不剩。模型的写法本身是"复读时长上限"的退化解：它在没有时钟、没有成本模型的情况下把每个切点推到 15 秒前面一点点，2 位小数与 3 位小数混用就是"这是散文不是计算"的痕迹。
- 切点不再由模型自由发挥：新增 `deriveScriptCutTimes`（从剧本解析连续时间区间链，要求链从 0 开始、末端落在时长内、且满足单镜下限）与 `retimeH3CutTimes`（在提交前按**镜头号**对齐并改写 cut time，改完回读校验），在 `validateH3PromptWithRepair` 入口和 Chat 修复之后各跑一次，发生的事写进 `optimize_warning`。剧本没写区间、而优化稿把后几镜挤在片尾时，`repairH3ShotTimeline` 按镜头数均匀重排——保住这种退化解没有意义。写手规则与格式修复提示同步改写：区间优先，否则先给价格再铺切点，并点名"15 秒视频里写 `00:14.400/00:14.600/00:14.800`"是错的。
- 时长下限成为独立于打斗的算术：`H3_MIN_SHOT_SECONDS = 0.8`、`H3_MIN_LAST_SHOT_SECONDS = 1.0`，`collectH3ShotDurationWarnings` 不再设门控，`collectH3CombatWarnings` 直接并入；门控只保留给工艺类的"放不放得下"。
- 对白侧同一个任务还有第二个缺陷：用户剧本里三句自写台词（`女鬼（内心台词）：谁把乐高扔地上的啊！！！`、`女鬼（破防）：我不干了！这届人类太难吓了！`、行内 `\t年轻人：姐，你鬼设崩了。`）用的是**不加引号**的写法，旧实现只认"提示词+引号"或整行引号，于是把它们判成 `invented` 删掉了两句，还在正文里留下 `女鬼内心台词： 音效：` 这类空标签。`readSpeech` 现在对**剧本一侧**额外识别"角色：台词"（标签须是名字形状、不含数字，或含明确的说话提示词；`音效：`/`字幕：`/`外貌：`/`0-4秒\t恐怖氛围：`/`竖屏9:16…` 一律排除），删除台词时用 `removalStart` 把前面的说话人标签一并删掉；诊断也更准：剧本台词都在、只是优化稿漏掉其中几句时报"遗漏"并点名缺的那句，而不是按位置比对报"错序"。剧本→剧本的规范化改走新的 `canonicalizeH3DialogueSource`（不要求一一对应），因此修复链路和最终兜底永远能成功。
- 验证：第 421 号任务的真实剧本 + 真实优化稿回放（`output/replay-421-timing.ts`，只读 `generations.db`）：三个切点从 `14.400/14.600/14.800` 改为 `04.000/08.000/12.000`，四镜区间 `4/4/4/3` 秒、一条时长告警都不剩；被拒稿的对白诊断从"把用户台词判成自创"变成 `missing`，点名 `我不干了！这届人类太难吓了！`；注入一次修复后四句台词各出现一次、无残留空标签，切点仍被改成剧本区间。新增/改写 6 条回归（`tests/h3-prompt-validator.test.ts` 4 条、`tests/h3-combat-timeline.test.ts` 2 条，含"安静喜剧也要报 0.2 秒"与"门控确实不吭声"），`tests/h3-dialogue-policy.test.ts` 增 2 条；全套 `npm test` **388** 条中 386 通过 → 修掉 `tests/long-video.test.ts` 第 408 号任务用例（"竖屏9:16"被当成说话人把长视频稿判成错序）后全绿；`tsc -b` 与改动文件 `oxlint` 干净。
- 边界：只改切点与对白边界，章节、镜头描述、运镜、素材编号一个字不动；告警仍不拦生成（只有对白不一致会抛 422 并走自动修复），本次没有重新生成视频，也没验证上游在 4/4/4/3 秒分配下的实际画面。



## 2026-10-20：过程失败不再只能回画廊——任务页加「重新提交这次任务」

- 现象（用户截图 #7711）：成品已有 5 条，后一次提交卡在提示词优化（`CHAT_H3_STYLE_OPTIMIZE_FAILED`「优化结果改写了 [Shot 2] 的时间点」），任务页只有一句「只能回画廊重新生成」，按钮位置是空的。回画廊等于重填参数，而这条记录的参数其实一条没丢。
- 口径：`canRetry = 已失败 && 没有「未完成却带着上游任务号」的素材 && 本机没在轮询 && 错误码不是「提交途中重启、上游是否受理未知」`。带着任务号的失败仍然只给「重新检查上游」——那条视频可能已经在跑，重提就是二次计费。`VIDEO_SUBMIT_STATE_AMBIGUOUS` 是唯一只给理由不给按钮的一类（`videoTaskRetryBlocked` 一份判定，前后端与接口共用）。
- 实现：`server/video-task-replay.ts` 把记录还原成入参——只用用户原稿 `content_prompt`（不是上一轮的 `optimized_prompt`）、首尾帧/参考图/参考音频/源视频、人物原型快照与绑定、`style_preset`、成片后处理、导演方法、`seed`、规格与时长；优化开关读新记录的 `requested_optimize_mode`/`requested_optimize_prompt`（优化被回退后 `optimize_mode` 会被改写成 null，只看它会把「本来要优化」的重提悄悄降级成不优化）。`POST /api/video-tasks/:id/retry` 复用同一个 `createVideoGeneration`，`generation_id` 落在原记录上：旧的失败素材保留、新素材追加，走完优化 → 提交 → 轮询。三条门槛、编辑任务缺源视频、记录不在这栏分别是 409/409/404，`Idempotency-Key` 连点只受理一次。前端在失败卡片下加一个与「重新检查上游」同款的行内操作，服务端受理前保持禁用。
- 顺带两处：`createVideoGeneration` 加内部标记 `internal_retry`，跳过「基于现有记录继续生成必须先选源图」的检查——重提不是新动作，重放的就是当初那次提交，且该字段不从 HTTP 透传；启动恢复那句「请在下方重新生成」改成「可以直接重新提交这次任务」。
- 验证：新增 `tests/video-task-replay.test.ts` 7 项（原稿优先、优化回退不降级、人物快照与坏数据、编辑缺源视频、坏 meta 兜底、范围过滤）＋`tests/video-tasks.test.ts` 的 `canRetry` 断言（含 ambiguous 例外、进行中/已完成不给重提）；`tests/server.integration.test.ts` 新增端到端：mock 上游第一次提交 502（没受理、无任务号）→ `canRetry=true`/`canRecheck=false` → 重提 202 且 id 不变 → 完成时同一条记录下「1 条旧失败 + 1 条 ready」，已完成再重提 409。真实浏览器（库用拷贝、上游指向本机死端口）跑通 #734：按钮可见可点 →「已重新提交」→ 回到进行中 → 因连不上上游再次失败，素材 2 条变 3 条（2 失败），聊天监控里能看到真的重跑了 H3 模仿且零付费。`npx tsc -b`、`npm run build`、改动文件 `oxlint` 干净；`npm test` 516 条中 513 通过，剩余 2 条是本次之前就存在的漂移（`local-qwen-image.integration.test.ts:21` 期望 `strength_model=0.05`，而 `server/local-qwen-image.ts` 早已是 0.1；`openai-image.integration.test.ts:744` 的三视图引擎清单还没算上 `h3-video-turnaround`），没有顺手改。另注：单跑 `tests/server.integration.test.ts` 时「并发双视频」那条 3.2 秒窗口用例会随机红（并发下载 + ffmpeg 后处理挤在窗口里），全套跑时通过，属既有脆性。
- 边界：只对「上游提交之前就失败」的普通视频任务开放，三视图与长视频不在这一栏；没有做自动重试——要不要再花一次钱由用户点。复查（有任务号）与重提（没任务号）互斥，同一屏不会同时出现两个按钮。
## 2026-10-21：把「过程失败」说清楚——卡在哪一步、试过几次、什么时候该停手

- 起点：上一版给了「重新提交这次任务」这一个按钮，但失败卡片只有一句原因；用户看不出这次失败到底花了钱没有、是不是同一处已经栽过一次，也看不出重提之后到底跑到哪一步（`进行中` 三个字把优化、提交、生成、下载糊成一片）。
- 阶段可见：`videoTaskStageLabel` 现在读 `phase`，进行中会说清「已排队 / 正在优化提示词 / 正在提交上游 / 上游正在生成 / 正在下载保存」——「正在优化提示词」意味着还没花上游的钱，这正是截图里那种失败的高发位置；`stalled` 仍然优先，掉了轮询就如实说「可能已中断」，不假装还在优化。列表行与详情标题共用这一份文案。
- 失败位置：新增 `failureStage`（`before_submit` / `submitting` / `upstream` / `download` / `unknown`）与对应中文，失败卡片多一行「失败位置：上游提交之前，这一次没有被受理，不会计费」。判定只看素材自己：有任务号=上游受理过，`phase=downloading`=下载段（视频其实已经生成，先复查能直接重下），没有任务号=提交之前，提交途中重启的特殊错误码单列成 `submitting`。
- 尝试历史：`attemptCount` 是这条记录一共提交过几次（真实库里有一条 55 次的），`attempts` 给最近 6 次的 `status/createdAt/requestId/error`（截断 120 字）与各自的 `stage`，详情页折叠成「提交尝试（共 N 次）」；重提只是往后追加，旧失败原样留着，编号按总数补偏移，不会因为只留 6 条就把「第 3 次」写成「第 1 次」。
- 止损：末尾连续失败且原因一字不差时算 `repeatFailureCount`，到 2 次就把理由换成「已经连续 N 次死在同一个原因上：再点一次多半还是这样，改提示词比继续重提划算」，并在同一行多一个「回画廊改提示词」——`App.tsx` 把 `openDetail(id)` 传进 `TasksView` → `VideoTaskPane`，点了清掉 hash、切回画廊并直接打开那条记录的详情（落到最新那个失败版本，提示词就是用户原稿）。没有自动重试、也没有硬性次数上限：要不要再花一次钱由用户点。
- 连点：`busy` 是渲染期状态，同一帧里的第二次点击还看得见旧值，所以两个行内操作都加了同步的 `useRef` 闸；服务端「不是失败状态就 409」仍是最终防线，没有引入服务端生成的幂等键（`saveIdempotencyKey` 发生在建素材之前，一次被拒的重提会留下键，之后的合法重提会静默变成空操作）。
- 顺带修的两处：`已过去` 原来从记录创建时间算，重提一条隔了几个月的记录会显示「已过去 47757 分 47 秒」，改成从当前这次尝试的素材时间算；处理中且没有任务号时不再渲染一个禁用的「重新检查上游」加一句过时的理由（重提后那几秒正好命中）。
- 验证：`tests/video-tasks.test.ts` 11 项（新增尝试历史与连续失败、下载段失败位置、5 个 phase 文案与 `stalled` 优先级）；`tests/server.integration.test.ts` 的重提端到端补了 `failureStage/attemptCount/attempts` 断言与「成功后 `failureStage` 回到 null」；真实浏览器（库用拷贝、上游指向本机只接不回的端口）三张证据：重提后标题停在「正在优化提示词 · 已过去 2 秒」、8 次尝试历史展开＋「连续 3 次…改提示词」＋两个按钮同框、点「回画廊改提示词」直接落到该记录详情第 8 个版本。`npx tsc -b`、`npm run build`、`oxlint` 干净；`tests/server.integration.test.ts` 与 `tests/video-tasks.test.ts` 全绿。
- 边界：`attempts` 只留最近 6 条（更早的只在 `attemptCount` 里计数）；`failureStage` 只描述「当前这次」，任务成功后回到 `null`，历史仍留在 `attempts` 里；「回画廊改提示词」走的是既有的重新生成路径，会新开一条记录，不是在原记录上改。

## 2026-10-22：AutoDL 新工作流 `minimax_h3_803` 对比与 #635 重跑

- 契约对比（`GET /api/v1/comfyui/workflows/{uuid}` 实测）：u24 与 803 同为九图三音、prompt ≤20000、1–15 秒、seed；差异集中在三处——①803 多一个 `mode`（高速 / 高质，默认高质）；②803 的 `resolution` 只有 480p / 768p / 1088p / 1440p 横竖，label 带像素尺寸（如 `768p竖(768*1376)`），没有 1:1，u24 则是 480p / 768p + 1:1（768p = 768×1344）；③官方描述明确写 803「字幕出现概率稍微增加」。
- 集成：`server/adapters.ts` 新增 `AUTODL_H3_MULTI_IMAGE_WORKFLOW_803`（模型目录、多图工作流集合、803 专用 resolution 映射）；`shared/autodl-workflows.ts` 把 803 列入无 1:1 工作流，生成栏会自动隐藏方档。不显式发送 `mode`，走上游默认高质；1088p / 1440p 只对 803 生效，其他工作流仍钳回 480p / 768p（单测锁住，防止把 1440p 透传给 u24）。
- 重跑 #635：#772 用同 prompt、同参考图、同 seed `178038089577284`、9:16 / 15s 提交 803。上游 548s SUCCESS；本机 768×1376 / 24fps / 362 帧 / 15.083s、2.67MB / 1.42Mbps；#635 是 768×1344 / 24fps / 362 帧 / 15.083s、5.23MB / 2.78Mbps。并排图见 `output/turnaround-803-compare/sheet.jpg`，全片逐秒见 `contact-635.jpg` / `contact-772.jpg`。
- 观察：803 的皮肤纹理、暖色和面部细节更接近实拍，u24 更平更亮。四镜切点比 u24 略早：side 落在 7.2–7.4s（u24 7.4–7.6s），back 落在 10.2–10.4s（u24 10.6–10.8s）。三视图选帧用固定窗口（4–8 / 8–11.5 / 11.5–15）抽 20%/50%/80%，front 窗口最后一个采样点 7.2s 在 803 里只剩约 0.1s 余量（u24 约 0.3s），side 窗口最后一个采样点 10.8s 两者都已切到背面；现有选帧靠另外两张正确帧兜底，但 803 的余量更小。以上是单 seed 的观察，不能当成 803 的稳定契约。
- 验证：`tests/adapters.test.ts` 51 项通过；`npx tsc -b`、改动文件 `oxlint` 干净；全量 `npm test` 仍是已知的 2 条既有漂移（`local-qwen-image.integration.test.ts` 的 0.05/0.1、`openai-image.integration.test.ts` 的引擎清单），没有新增失败。
- 边界：803 的「高速 / 高质」开关目前没有接到前端，绑定 803 只会按高质跑；生成栏仍只给 480p / 768p，1088p / 1440p 需直接调 `/api/generate/video` 并传 `resolution`。

## 2026-10-23：打斗体系层进 H3 分镜设计（旧武打让路）

- 起点：分镜师手上只有 50 式样本 + 33 条硬约束，缺"这是哪一派的打"。咏春、苗刀、机甲会被写成同一套直拳互殴；#774 系列翻车是词汇缺失，不是规则不足。
- 新增 `server/combat-schools.ts`：14 条流派（六类载体全覆盖）的招式词汇域、发力链、接触反馈、15 秒定位与可反制部位；五阶段（起始/发力/接触/受力/结束）；五条 15 秒五区间骨架。`buildCombatSchoolBlock()` 实测 2906 字符（预算 6000），确定性抽样支持载体/上限/排除。
- 注入位置：`buildH3ShotPlanMessages` 打斗分支，排在 50 式样本之前；门控沿用 `shouldOfferCombatTemplates`（信号 ≥2、非首尾帧单镜）。不进写手 prompt，不进官方 Context-IR 输入。
- 旧武打让路（`COMBAT_PLAN_HARD_RULES`）：14 改为"招式名与物理写法成对写"；21 腿法一半配额让路于流派；22 加"仅当本场确有腿法"前提；25 跳跃腿法不凑配额；33 招式词库优先取流派表。50 式样本作用收窄为景别/机位/运镜/三层反馈，不借招式与受力。
- 验证：新增 `tests/combat-schools.test.ts` 6 项（流派完整性、兵器可反制部位、五阶段与五骨架、块长与去重、确定性抽样、分镜师注入顺序与门控）；`tests/combat-shot-templates.test.ts` 两条旧规则断言改为新条文。`npx tsx --test` 三件套 44/44、相关四件套 75/75 全绿；`npx tsc -p tsconfig.server.json --noEmit` 通过；`npm run lint` 0 error（4331 条为既有生成文件警告）。
- 文档：新增 `docs/combat-schools.md`；`docs/combat-craft.md` 与 `docs/combat-shot-templates.md` 补注入位置、预算与冲突裁决表。
- 边界：本层只服务分镜师；长视频导演 system 与写手 system 未接入，写手仍按 `COMBAT_ACTION_DENSITY_POLICY` 编译已排好的分镜表。
## 2026-10-23 下午：#797 v3 实测暴露的两个缺陷（流派扩容 + 打斗门控）

- 做法：用 `scripts/plan-once.ts --file output/797-compare/v3-script.txt --duration 10` 单跑分镜师（chat 绑定 deepseek-v4.1-flash，约 130 秒），拿 #797 v3 的真实脚本重排一次，与库里 v3/v5 的分镜表逐镜对比。
- 缺陷一：第一次跑出来的 system 只有 11368 字符，流派块根本没进。原因是打斗门控 `combatSignalCount >= 2`，而 v3 脚本全文只有「洪拳」里一个「拳」字，计数为 1。判断是对的（旧规则也一并对该脚本失效），但这正是最该按打斗处理的一类脚本。
  修法：`COMBAT_SCHOOL_SIGNAL_PATTERN` 由流派名 + 招式名自动生成，追加进 `COMBAT_SIGNAL_PATTERNS`；同一脚本计数 1 → 3，安静脚本仍为 0。
- 缺陷二：流派表只有咏春/八极/太极/形意/通背/拳击/泰拳/少林/单刀/长枪/苗刀/双截棍/Gun-Fu/机甲 14 条，没有洪拳与蔡李佛——而用户脚本写的正是这两个。模型于是把洪拳站位写成咏春「二字钳羊马」。
  修法：补 6 条（洪拳、蔡李佛、白眉、虎鹤双形、班卡苏拉、踢拳/自由搏击），与旧招式词库的五个门派组对齐，14 → 20 条；块长 2906 → 3528 字符。
- 修后同一脚本：system 22944 字符（旧的门控内块也全进来了：50 式样本 + 实拍模块 + 58 条招式词库 + 33 条硬约束），分镜表 6 镜 / 1509 字符，命中流派词 13 个（桥手压打、摊手、沉桥、虎尾脚、低扫腿、腾空侧踹、耕手、十字冲拳、虎爪截脉、扣腕反拧、姜指掌、穿心捶、双撞拳）。
- 对比证据留在 `output/797-compare/`：`v3-script.txt`、`v3-shot-plan.md`（旧 5 镜 / 854 字符，末镜静态对峙）、`v5-shot-plan.md`（旧 4 镜 / 1270 字符，末镜「停在剪影上，画面收束」）、`v3-new-plan-with-school-layer.md`（新 6 镜，末镜撞卷帘门横飞、贴门未站稳到最后一帧）。
- 验证：`npx tsx --test` 战斗五件套 74/74（新增「流派名算打斗信号」一条）；`npx tsc -p tsconfig.server.json --noEmit` 通过。
- 既有失败（与本次无关）：`tests/directing-method.test.ts` 的 `kenji_tanigaki` directive 6018 字符 > 6000 上限，超 18 字；该 directive 不含本次任何新增文本（已逐词检查「流派/招式名与物理/五阶段/打斗体系/腿法配额」全为 false），属早前会话遗留漂移，没有顺手改。

## 2026-12-01：人物原型的多张参考图不再拼成一张（图片建档改成分开存 + 分开发送）

- 起因：用户截图指出「图片/视频创建任务、选原型库」时，多张照片被拼成一张网格再交给模型，人物变样、衣物细节错。根因在建档那一步：图片建档把每张缩进 768×1024 白底单元格后拼成一张网格存成参考图（`server/character-image-sheet.ts::composeCharacterImageSheet`），网格整体又被 10 MB 上限压一次；下游模型拿到的是一张低分辨率排版图，只能从格子里猜人。
- 改法一（存储）：`CharacterProfile` 增加 `imageUrls`（最多 6 张，第 1 张是主视角 `imageUrl`）。图片建档改为每张原图各自入库（内容哈希命名，重复图共用同一文件），不再生成网格；拼图函数删除，只留分析用的 `normalizeCharacterImageCell`。分析模型看的仍是规范化后的单张单元格（避免几十 MB 原图塞进一次 Chat 请求）。
- 改法二（发送）：`compileCharacterReferences` 把一个人物的多张参考图各自编成一个 `<Picture N>`（`CharacterBinding.imageNumbers` 保留全部编号，`imageNumber` 仍是主视角），提示词写明「<Picture 2>、<Picture 3> 只提供人物身份…」。H3 侧同步：`H3CharacterReference.imageNumbers`、素材清单 `buildH3SubjectSeed` 把人物的图片全部挂到该 Subject（定义行渲染成「身份、面部、发型、体型与服装只来自 <Picture 2>、<Picture 3>」）、分镜计划别名行与 MV 制作稿按实际编号列出。图片位预算按实际张数算：6 张参考图的人物占满 9 个位置里的 6 个。
- 改法三（编辑与回填）：`save` 的语义分三种——传 `imageUrls` 整组替换；只传 `imageUrl` 则换掉主视角、保留其它张（旧的 primary 被替换掉，不留重复）；传空串清空整组。三视图回填沿用「换主视角」这一支：主视角变成三视图拼图，用户原图仍在库里。长视频逐段取消图片时，多图档案整组一起取消（`shared/long-video.ts`），任务重放也会还原 `imageUrls`/`imageNumbers`（`server/video-task-replay.ts`）。
- 界面：图片建档面板与提示文案从「拼成一张参考图」改成「每张单独作为参考图」；人物详情显示主视角大图 + 其余参考图缩略条，卡片角标显示参考图张数（角标需要 `.cp-card-preview` 是定位基准，独立人物库页原来没有，补了一条 `position: relative`）；`docs/character-profiles.md` 同步（API 段落、图片位预算、用法第 13 条）。
- 验证：`tests/character-profiles.test.ts` 新增 2 条（多图人物各自一个 Picture 编号与预算计法；档案保存多图、换主视角保留其余、清空清整组）；`tests/character-video.integration.test.ts` 的「图片多选建档」改为断言三张原图各自入库（尺寸原样保留、不再是 2304×1024 的网格）且分析仍收到 3 张单元格。真实浏览器（`output/playwright/verify-character-multi-image.cjs`，vite dev + 响应桩的人物库，未写真实库、未调模型）：卡片角标落在预览里、详情显示「参考图 3 张」与第 2/3 张缩略图、图片建档文案已改、控制台无异常，截图留在 `output/playwright/character-multi-*.png`。`npx tsc -b` 与 `npm run build` 干净；全量 `npm test` 739 条中 735 通过。
- 边界：本轮只改图片建档这条路径。**从视频建档仍把选中的帧拼成一张网格**（帧是全分辨率，不是 768 单元格），三视图管线也仍以主视角单图为 `<Picture 1>`，都未改动——要一起改需要重做视频三视图的提示词版式（「第 1 格」措辞与 `<Picture 2>` 版式示例编号），另算一轮。
- 既有失败（与本次无关）：`tests/directing-method.test.ts` 的 `kenji_tanigaki` directive 超 6000 字符、`tests/local-qwen-image.integration.test.ts` 期望 `strength_model=0.05` 而实现早已是 0.1、`tests/autodl-h3-character-optimize.integration.test.ts` 的 MV 英文制作稿用例（mock 的 prose 里含 `vocals`/`sings`，被 `mentionsVocalPerformance` 判失败，发生在本轮改动的 `compileMvProductionBrief` 之前）——三条都是早前遗留漂移，没有顺手改。

## 2026-12-01 晚：三视图提交全部参考图 + 回填后收成一张

- 用户反馈：多图建档后，三视图提交给 AutoDL 时**只发了主视角一张**，「所有参考图都要一起发」；拿到三视图之后，详情里还挂着之前的散装照片，「得到三视图就把其他参考图隐藏」。
- 改法一（发送）：`submitCharacterTurnaround` 里参考图改为 `characterImageUrls(profile)` 全量，第二版的版式例图排在最后一张；规划 Chat 也从「只看主视角」改成看全部参考图（只把主视角那套写成 `outfit`，其它图折算成 `other_outfits` 禁止项）。
- 改法二（编号）：`characterFourShotPrompt` / `characterTurnaroundV2Prompt` 新增 `referenceCount` 参数，`<Picture 1..N>` 按实际张数生成，版式例图编号为 `<Picture N+1>`；服装锁定、外观锁定、subject 行、拼版比例行里写死的「第 1 格 / `<Picture 2>`」全部改成按张数计算的措辞（单图时仍说「第 1 格，即主视角」，与旧行为一致）。
- 改法三（回填）：两版视频三视图回填与生图三视图回填都改成 `imageUrls: [三视图拼图]`，整组参考图被这一张取代——详情里不再显示之前的散装照片（文件仍在 `media/characters/`，历史快照仍引用）。
- 验证：`tests/character-video.integration.test.ts` 的「第二版三镜端到端」改成两图人物建档，断言上游收到 `ref_image_0/1` 两张人物图 + 版式例图、提示词出现 `<Picture 1>、<Picture 2>` 与 `<Picture 3> 只作版式示例`、回填后 `imageUrls` 只剩拼图；提示词单测补多图编号断言。`npx tsc -b` 干净，`npm test` 739 条 735 通过，剩 4 条仍是上面的既有失败。
- 浏览器验收（`output/playwright/verify-character-multi-image.cjs`，vite dev + 响应桩）：多图时详情有 3 张（大图 + 2 张缩略），把桩数据换成回填后的单图再「刷新」，缩略条与卡片角标消失、只剩「参考图 1 张」，控制台无异常；截图 `character-multi-reference-detail.png` 与 `character-turnaround-single-reference.png`。

## 2026-12-15：接口配置加入 Grok 订阅（复用 DSH / Grok Build CLI 登录）

- 起因：用户要求在 http://localhost:5173/ 接口配置里「加上这边的 grok」，即 DSH 里已能用的 Grok Build 订阅路由；`cli-chat-proxy.grok.com` 不认普通 API Key，必须带 CLI 会话 token 与 `x-xai-token-auth` 等头。
- 改法：新增 `server/grok-subscription.ts`，从 `~/.grok/auth.json`（与 `grok login`、DSH 插件共用）读取 OIDC 会话，过期前 5 分钟用 refresh_token 续期并原子写回；`detectProviderFamily` 增加 `grok-subscription` 家族（按 `cli-chat-proxy.grok.com` 域名先于 `grok-*` 模型名判定）；`grok.ts` 的请求头改为 async 解析，登录/续期错误不被网络异常分支吞掉；供应源的创建、修改、探测和 `configured` 判定都允许这类地址无 API Key。设置页加「Grok（订阅）」预置、无需 Key，列表/绑定面板显示「订阅登录」。
- 现场配置：通过 `POST /api/providers` 新增供应源 id=29「Grok（订阅）」`https://cli-chat-proxy.grok.com/v1`，`POST /api/providers/29/test` 探测到 grok-4.7 / grok-4.7-build-fast / grok-4.6 / grok-4.5 四个模型且均「可连」（推荐 grok-4.7）；**未改现有 Chat / 图片 / 视频 / 视频理解绑定**。
- 验证：`tests/grok-subscription.test.ts` 4 条（域名判定、CLI 头、过期刷新与写回后复用、缺登录错误码）+ `adapters.test.ts` 家族判定通过（65/65）；`tsc` server/app 干净。真实订阅通道：4 个模型 non-stream 探测通过；`chatCompleteStream` 对 grok-4.7 流式返回「连接成功」，`streamed: true`。真实浏览器打开 5173 → 接口配置：供应源卡片显示「订阅登录 / 可连」，添加弹窗预置 Grok（订阅）并带出地址、不要求 API Key，Chat 绑定下拉包含它并带出 grok-4.7；控制台无异常。截图 `output/playwright/grok-subscription-settings.png`，脚本 `output/playwright/verify-grok-subscription-ui.cjs`。
- 边界：token 续期写回与 DSH 插件/CLI 共用同一个 `auth.json`，单进程内串行；跨进程同时到期刷新仍可能撞车，届时重跑 `grok login`。若 refresh 写回失败，当前请求仍用新 token，但下次请求需重新刷新。Grok 订阅仅接入 chat（模型列表只有 chat 模型）；现有绑定未切换，是否把 Chat 从「公司 / deepseek-v4.1-flash」换成 Grok 由用户决定。

## 2026-12-18：黑视频任务给出「重新生成视频」按钮

- 起因：用户打开 `#/tasks/1242`（Pia Gray）指出黑视频任务应给「重新生成视频」。该任务 12 张候选帧全是纯黑（ffmpeg `signalstats` 实测 YAVG=0），Chat 因此返回 `identity_consistent=false`，旧代码误报成「Chat 判断四镜人物不一致」，并只给一个复用原视频的「续跑原任务」，重跑选帧只会再花分析费且永远得不到三视图。
- 后端：`server/character-video-turnaround.ts` 在提取候选帧后、调用选帧 Chat 前用 ffmpeg `signalstats` 平均亮度逐帧判定（阈值 ≤4/255）；候选帧全部纯黑直接写 `character_video_black=true` 并以 `CHARACTER_VIDEO_BLACK` 失败，不再调用选帧 Chat。`server/character-video-tasks.ts` + `shared/character-video-tasks.ts` 的任务投影新增 `engine`、`videoBlack`、`canRegenerate`、`regenerateReason`；黑视频 `canResume=false` 不再劝用户续跑，失败且人物存在未停用时 `canRegenerate=true`（旧上游任务可能仍在跑而未经 recheck 确认时为假）。
- 原地重新生成：按用户要求，重新生成不新开任务号，避免「需处理」越积越多。新增 `POST /api/character-profiles/:id/turnaround/:generationId/regenerate`：仅失败任务可进入，沿用原任务引擎与当前人物资料重新规划并提交一次新的上游视频（新费用）；删除旧候选帧/选定帧/拼图/音轨及文件，原视频素材行原地复位后由新下载替换，清空上次失败/黑视频/选帧元数据，`generationId` 不变。`server/index.ts` 抽出 `buildVideoTurnaroundInput` 供首次提交与原地重生成共用，`createPendingAssets` 支持三视图复位已下载的旧素材；完成/处理中/上游任务号未确认结束/重复点击分别拒绝，避免重复计费。
- 前端：`TurnaroundTaskPane` 在失败任务上给出「重新生成视频」（黑视频 / 上游确认失败且无法续跑时为唯一主按钮，其余失败与续跑并列），按钮旁写明会产生新的上游费用、会替换原视频与候选帧、任务编号不变；点击调用 `.../regenerate`（带幂等键），停留在原任务号并刷新为进行中。人物已删除/停用或后台处理中则禁用并说明原因。
- 历史数据：现场核对 `#1242/#1245/#1196` 各 12 帧全部 YAVG=0 且 Chat 备注均为「纯黑」，只修正这三条 failed 记录的 `error_code/error_message` 与 `meta.character_video_black/character_video_error/character_video_last_error`，保留原 Chat 原始回答、视频与候选帧。
- 验证：`npx tsc -b` 与 `oxlint` 通过；`tests/character-video.integration.test.ts` 新增「全黑视频不调用选帧 Chat；「重新生成视频」在原任务号上重跑并替换旧素材」通过（真实 server 进程 + mock 上游 + ffmpeg 合成黑视频与正常四镜视频：先黑视频失败，再在原任务号提交一次新视频并成功完成；断言 generation 总数仍为 1、视频素材行复用、旧候选帧 ID 消失且新候选帧仅 12 张、旧黑视频文件已删除、旧黑标记/错误清空、旧任务不留在需处理列表、完成任务再次调用返回 409）。真实浏览器（`output/playwright/verify-black-video-regenerate.cjs`，POST 在路由层拦截记录、不触达付费上游）打开 `#/tasks/1242`：无「续跑原任务」、有可用的「重新生成视频」、如实显示纯黑原因与费用/替换/编号不变说明；点击后发出 1 次带 `Idempotency-Key` 的原地重生成请求，不调用新建任务接口，仍停留在 `#/tasks/1242` 并显示进行中、旧失败态消失；控制台无错误。截图 `output/playwright/black-video-1242.png`、`black-video-regenerated.png`。

## 2026-12-26：修复 #1308 第六版画外音男声变女声与粤语标签回退

- 根因（读 `generations.db` asset 14656 实测稿定位）：
  1. `(S1)` 只是 H3 第一个发声源的编号，本身不带性别；但 v6 正文写成裸 `(S1) says in an off-screen voiceover，<Subject 1> lips remain completely closed`，既丢了原剧本的「男声」身份/音色词，又把紧邻的女性 `<Subject 1>` 写成闭嘴主语，H3 因而把 S1 音色锚定到画面女性；美女自己的台词反而成了没绑 `<Subject 1>` 的裸 `(S2)`。旧规则 `h3-style-prompt.ts` 第 4 条和旧校验器只要求 `voiceover` 附近有 `lips remain completely closed`，诱导了这个写法。
  2. 剧本写「广东话说“how,...”」和「画外音男声惊愕“哈....？”」，分镜计划与写手都给了 `[Cantonese]`，但 `h3-dialogue-policy.ts` 的 `readSpeech` 对引号台词用 `canonicalLanguage` 猜语言（拉丁词判 English）且「广东话」正则只看整段开头+「第X句」窄格式，导致 `withH3DialoguePolicyReport` 用 `supplied.box` 把写手的 `[Cantonese]` 覆盖成 `[English]`。
- 改动（纯服务端提示词/校验/对白规范化，不改 schema，未提交任何付费生成）：
  - `server/h3-style-prompt.ts`：规则 3/4 明确 S1 不编码性别，首次发声必须给 `(Sx)` 前的性别/音高音色短语，画面人物开口写 `<Subject N> (Sx)`；非画面人物的画外音（POV/旁白）用独立稳定嗓音标签（`The off-screen adult male voice... (S1)`），`lips remain completely closed` 放在 `</d>` 后写清是谁闭嘴，禁止绑成 `<Subject N>` 说话。
  - `server/h3-prompt-optimizer.ts`：格式修复提示同步该画外音合同；`server/h3-dialogue-policy.ts` 对白修复 system 要求保留 `(Sx)` 前的身份音色描述与 `<Subject N> (Sx)` 绑定。
  - `server/h3-prompt-validator.ts`：`validateVoiceAndSpeakerRules` 拦截裸 `(Sx)` 无身份前缀的画外音，并要求 `lips remain completely closed` 出现在该句 `</d>` 之后（等长掩码保持索引对齐）。
  - `server/h3-dialogue-policy.ts`：引号前 60 字内的「广东话/粤语…说」明示支持拉丁词台词；剧本含粤语明示时后续汉字引号默认 `[Cantonese]`；补充「惊愕/惊呼/惊叫/低语/嘀咕」说话提示词；`dialogueSourceFromPlan` 替换引号内台词时连外层引号一起替换，不再留下 `“<d>`。
- 验证（零付费）：用 #1308 v6 真实 DB 文本回放，旧稿被新校验器以 `H3_PROMPT_FORMAT_INVALID` 拦下（触发格式修复），修正版经 `dialogueSourceFromPlan + repairH3DialoguePolicy + validateH3Prompt` 全通，3 句全部保留 `[Cantonese]`、男声标签与 `<Subject 1> (S2)` 绑定保留；`npx tsc -b` 通过。新增回归测试（h3-prompt-validator / h3-dialogue-policy / h3-style-prompt）全部通过；三个文件中另有 7 条与本次改动无关的旧断言失败（已用基线代码复核确认：旧断言要求删除无对白剧本的 `<d>` 或修复失败回退 `source`，与现行保留分镜策略矛盾；以及 `retimeH3CutTimes` 新旧重排预期互斥）。


## 2026-12-26：「续写视频」按钮与三档接帧（末秒 12 帧接触表 / 末帧为首帧 / 不接入）

- 来源方法：研究 `E:\HISEXTRAORDINARYSIZE` 的“接上上一个视频”技能（末秒 12 帧接触表），提取副本在 `extracted/video-continuation/`；产品内按 GrokMaker H3 合同实现，**不使用 Seedance 的 TURN 视频锁脸**，锁脸仍由人物参考图对应的 `<Subject X>` 承担，接触表/末帧只作 `<Picture 1>` 锚点。
- 新增 `shared/video-continuation.ts`（三档枚举/中文标签/提示词与锚点说明合同）与 `server/video-continuation.ts`（本地 ffmpeg 末帧提取：精确 24fps 网格保留末点 `endSeconds` 或 `-sseof -0.25` 真实末帧；末秒 12 帧接触表：12 个时间点抽帧 + 时间码烧字 + `xstack` 4×3，旁车 JSON 缓存，`yuvj420p` 输出）。
- H3 清单：`MiniMaxH3ContextInput.anchorPictureNotes` 预置进 `buildH3SubjectSeed.anchors`，模型 `parseH3SubjectExtraction` 不能把锚图 attach 进 `<Subject>`；`createVideoGeneration` 在所有模型改写后追加锚点硬约束。
- 普通视频：详情页视频新增「续写视频」按钮与 `VideoContinuationModal`（默认接触表、预览三档实时切换、提示词非空才可提交），新增 `POST /api/video-continuation/preview` 与 `POST /api/generations/:id/continue-video`（新建独立 generation，支持幂等键，HTTP body 不转发内部合同字段）。
- 长视频与 MV 均提供三档：长视频分段 `continuationMode`（缺省 `last_frame` 不改 payload/指纹，接触表按 `trimEnd` 末点生成）；MV 任务级 `continuation_mode`（`PATCH /api/mv/jobs/:id/continuation-mode` 与生成页下拉），`contact_sheet` 改写 MV 制作稿三行锚点说明，`none` 不要求前段完成下载、不写前段首帧约束。
- 验证（零付费，未提交真实模型生成）：新增 `tests/video-continuation.test.ts`（6 项全过，含真实 ffmpeg 接触表尺寸/标签与内存 DB 驱动长视频 `run()` 三档装配）与 `tests/video-continuation.integration.test.ts`（假 Chat + 假 AutoDL HTTP 全链路，验证 `ref_image_0` 为接触表/末帧、`<Subject 1>` 引 `<Picture 2>`、MV 三档出站与 `none` 绕过前段未就绪门禁）；相关回归 47/47 过，`npm run build` 与改动文件 `oxlint` 0 错 0 警。另有基线既有失败（`long-video.test.ts` legacy task 408 与 `mv-casting.integration.test.ts` 的 ASR 对齐第 155 行）与本次无关。

- 浏览器与实片抽帧补测（`http://localhost:5173` + `:3001`，零付费）：修复两处真实链路才暴露的问题——① 12 槽右端点采样导致第 11/12 格都落在 `end-0.1`（真实视频还因音轨长于视频流多出一处重复），改为按**视频流时长**的 12 个槽中心采样、毫秒向下取整，12 个标签全部唯一且互不重叠，缓存版本号升 v2；② 弹窗网格行被 flex 压缩导致竖屏接触表底行被裁切，改为 `grid-auto-rows: max-content` + flex 居中等比缩放，12 格完整可见。Chromium 实测详情弹窗三档切换/空提示词禁用/Escape、长视频分段三档 radio 与撤销/还原、MV 接帧下拉持久化与恢复原值全部通过，0 页面错误；截图在 `output/playwright/continuation-qa/`。依据项目既有暗色 token 与 `ghost-btn`/靛蓝 accent（项目 token 优先于外部配色）。


## 2026-12-26 续写语义纠正：合图进补充图片占非首帧位，续写说明写在提示词内

- 用户纠正了两处方向：① 标记「续写」是为在提示词内说明末秒 12 帧分镜图按 H3 规范禁止当 <Picture 1> 首帧喂入，仅供人眼核对运动再把运动写成文字；② 弹窗不再提供三档选择，固定只抽末秒 12 帧分镜图，「下一段、时长、画幅」回填右侧「生成与编辑」Composer，原视频素材继承到新续写视频，合图进补充图片占 <Picture K>（K≥2，不当 <Picture 1>），不走「复用原素材」。
- 实现回正：撤掉弹窗「提交续写」与 /api/generations/:id/continue-video 直提接口；弹窗改为「装入生成与编辑」，Composer 新增 continuationDraft 装填通道（回填提示词/时长/画幅 + 原参考图与音频 + 末秒分镜图占末尾补充图片）；/api/generate/video 接受 continuation_review_sheet_url，服务端按最终图片顺序算 K 并在所有改写后追加「续写说明（硬约束）」。
- 长视频与 MV contact_sheet 同步对齐：分镜图排在场景与人物参考之后，H3 清单 anchors 与 MV 制作稿均写明「forbidden as the <Picture 1> opening frame / 仅供人眼核对运动」，无场景图时不喂合图只走文字续写。
- 验证：tests/video-continuation.test.ts 6/6、tests/video-continuation.integration.test.ts 假上游全链路通过（<Picture 2> 续写说明与原素材顺序均验证），npm run build / oxlint 通过。

- 浏览器实测回正链路（`http://localhost:5173`，零付费）：弹窗固定末秒 12 帧分镜图、无三档选择，填入「下一段/时长/画幅」点「装入生成与编辑」后右侧 Composer 三栏精确回填，补充图片 2/9（原人物图 + 末秒分镜图），「复用原素材」保持未选，0 次 `/api/generate/video` 调用、0 页面错误。修复两处真实问题：装填时同步 `setRatioPinned(true)` 防止源片比例探测覆盖用户所选画幅；Vite dev 模块缓存 stale 导致旧 `onApply` 缺 sheetUrl（已 touch 触发重编）。截图见 `output/playwright/continuation-qa/reworked-composer-filled.png`。

- 去掉续写弹窗：点「续写视频」直接本地抽末秒 12 帧分镜图，连同原视频素材装入右侧「生成与编辑」补充图片（分镜图末尾占 <Picture K>，K≥2，不当 <Picture 1>），并打上续写标记；「下一段/时长/画幅」与提交全部在「生成与编辑」完成。删除 VideoContinuationModal.tsx 与 .vc-* 样式，装填时锁定当前画幅避免源片比例异步探测改动用户所见。Chromium 实测：无 dialog、补充图片 2/9（原图 + 分镜图）、用户已填提示词/时长/画幅不被改动、0 次付费提交、0 页面错误。
