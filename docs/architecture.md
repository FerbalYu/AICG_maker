# 系统架构

长视频作为独立持久任务工作区，通过现有视频生成入口复用账单证据、异步轮询和本地下载；任务编排与媒体合成分离，详情使用稳定 hash 地址。镜头关系区分末帧连续承接、同场景切镜与换场景；可从指定段创建独立分支并复用已接受前缀。本地媒体层生成接缝循环预览和可选时序拼图，AutoDL继续只接收实际开放的图片/音频输入，不假定视频参考或latent接口；参考侧不重复前段事件正文。合同与恢复边界见 [长视频生产](long-video.md)。

人物原型使用共享材料编译器独立计算图片/音频编号，人物库负责持久上传、编辑与停用；长视频与普通视频复用相同编译器并记录原型快照。承接末帧先于人物图，音频不随图片编号偏移。前端在长视频创建页和 AutoDL 多图音频创作栏共用人物选择/编辑组件。合同见 [人物原型](character-profiles.md)。

人物原型的「生成三视图」包含四个图片引擎与两版视频引擎：GPT、Seedream 5.0 pro、gemini-3-pro-image、gemini-3.1-flash-image，以及默认的 `h3-video-turnaround` 与第二版 `h3-video-turnaround-v2`。GPT 从指定的 `gpt-image-2【6分/张】` 账户读取服务端地址和 Key，模型固定 `gpt-image-2.5-flare`；Seedream 读取 `TURNAROUND_SEEDREAM_*` 环境变量，Gemini 读取独立的 `TURNAROUND_GEMINI_*` 环境变量并用原生 generateContent + inlineData，固定 21:9 / 2K；视频引擎读取当前视频与 Chat 绑定。两版视频都使用中性灰无缝摄影棚背景（不再是纯白）；四镜版每个视角独立一镜，第二版每个镜头内上约 55% 全身、下约 45% 头到肩近景且上下朝向一致，并额外提交一张版式例图（`<Picture 2>`）来约束比例——实测 H3 照抄参考图版式而不听提示词里的「2/3」，所以不再用 ffmpeg 二次缩放画面，选帧后分别按原样拼成四列或三列，身份参考取下段头到肩。所有引擎均不读取普通图片绑定，也不修改 `api_capabilities` 或 `capabilityRuntime`。图片/视频建档后的自动三视图沿用当前所选引擎，省略时使用视频生成素材默认项。

## 组件边界

```text
React 工作台
  ├─ 历史画廊：分页、搜索、筛选、归档视图
  ├─ 浮动生成栏：图片/视频参数与参考文件
  ├─ 图推提示词：多图参考＋创作要求 → 主体锁定与动态设计 → 可编辑的视频提示词
  ├─ 关键帧选择页：独立入口导出 PNG + keyframes.json ZIP；人物建档复用同一编辑器选参考关键帧（本地解码，零上传）
  ├─ 长视频工作区：故事分段、实际末帧检查、恢复、裁剪与成片下载
  ├─ 上游 Chat 观察窗：可拖动浮窗，实时显示提示词优化调用
  └─ 详情工作区：多资源切换、下载、续作、归档、删除
          │
          ▼
Express API（仅本机监听）
  ├─ Grok 客户端与上游错误归一化
  ├─ Provider 家族适配（xAI/Grok、OpenRouter Image API、agnes-ai、AutoDL.Art ComfyUI 工作流、MiniMax 官方 H3 视频生成/再生成）
  ├─ MiniMax 官方 H3-Context-IR（AutoDL 视频的独立多模态提示词优化）
  ├─ 接口配置页：供应源账号 + Chat/图片/视频分能力绑定
  ├─ 三视图引擎（独立于普通图片绑定）：视频生成素材 / gpt-image-2.5-flare / Seedream 5.0 pro / Gemini Pro / Gemini Flash
  ├─ 任务状态、幂等、限流与媒体下载
  ├─ 上游 Chat 观察窗中枢（内存环形缓冲 + SSE 广播）
  ├─ MV 时间轴：母带解码、整数秒分段、样本级切片与重组校验（ffmpeg）
  ├─ 健康检查和存储管理
  └─ SQLite 持久化
          │
          ├─ generations.db
          └─ media/
              └─ mv/<job_id>/  母带与分段 WAV
```

### 2026-12-15 第二批模块边界

`server/index.ts` 继续承担 HTTP 路由注册、生成提交与计费取证、普通视频同步/恢复和启动装配；以下领域已抽为独立模块，通过依赖对象注入运行时状态：`server/h3-prompt-optimizer.ts`（H3 计划/素材/写手/修复与 `optimizePromptForMedia` 整链）、`server/h3-plan-cache.ts`（shot_plan / subject_manifest 进程内 LRU）、`server/provider-settings-routes.ts`（设置/供应源/绑定路由）、`server/storage-service.ts`（统计、路径与清理）、`server/video-task-routes.ts`（视频任务只读查询）以及 `server/idempotency.ts` 中的幂等键存储。前端 `src/components/Composer.tsx` 的类型与纯 helper 在 `src/components/composer/composer-utils.ts`，完整分镜弹窗在 `src/components/composer/StoryboardModal.tsx`（props 为一个带类型的 state 对象，DOM/文案不变）。

## 前端工作流

主页面采用暗色瀑布流画廊。首次只读取 20 条记录，点击“加载更多”再追加下一页。视频卡片仅在接近视口时挂载媒体地址，离开视口后暂停，避免一次加载全部历史视频。

### 本地关键帧选择页（`#/keyframes`）与人物建档选帧

桌面工作区导航「关键帧」及视频上传失败提示里的「本地选帧」都进入 `src/components/KeyframePickerView.tsx`；人物库「从视频创建」也复用同一个组件，通过可选的 `selection`（`KeyframePickerSelection`）进入建档选帧模式。独立页是纯前端链路：`File` → `URL.createObjectURL` → `<video>` 本地解码，不把视频上传到 `:3001`，也不调用生成模型；视频上传路由的上限只影响需要服务端转写/抽帧的上传流程。视频在移除、清空、更换与页面卸载时释放 object URL。人物建档选帧模式由外部传入本地 `File` 自动载入，添加/移除关键帧只在内存中保留缩略图与时间点，提交建档时才把 `frame_times` 交给后端重抽参考帧。

- **预览与视频轴**：剪辑器式单列布局——上方居中预览面板（播放/暂停、±0.1 秒、等宽时间码），下方全宽时间轴。`<canvas>` 做 DPR 适配，`ResizeObserver` 适配容器宽度；独立离屏 `<video>` 串行 `seeked` 后画 240×135 缩略帧，按整条连续胶片轨道绘制（最多 16 格）；白色播放头贯穿刻度尺与胶片轨道，已选关键帧以暖琥珀菱形钉在轨道上缘并带竖线。缩略帧失败时仍显示刻度、播放头与已选标记。Canvas 暴露 `role="slider"` 与 `aria-value*`；点击/拖动映射到时间，`←/→` 微调 0.1 秒（`Shift` 为 1 秒），`Home/End` 首尾，空格播放/暂停。
- **添加关键帧与已选条带**：琥珀色「添加关键帧」胶囊锚定在播放头上方（随 `currentTime` 水平移动；按压缩放保留 `translateX(-50%)` 居中，固定在轨道内安全范围），点击即在播放头位置取帧；双击视频轴也可在点击时间取帧。主视频暂停并定位后按 `videoWidth × videoHeight` 画入 Canvas，`toBlob('image/png')`；下方「已选关键帧」横向胶片条按时间升序编号 `K01…`，可点击定位、移除、清空，独立页另有下载单张 PNG 与导出 ZIP。同一时刻（±0.025 秒）不可重复选入；更换视频会清空已选帧，已有选帧时先确认。
- **导出**：`shared/keyframe-export.ts` 生成 store 模式 ZIP（PNG 已压缩，不再 deflate），含 `NN_mm-ss.mmm.png` 与 `keyframes.json`（`version`、`exportedAt`、`source`、`frames` 的时间/文件名/尺寸/字节数）；ZIP 名 `<视频去扩展名>-keyframes.zip`。单测见 `tests/keyframe-export.test.ts`。
- **人物建档选帧**：`CharacterPicker` 的「提取候选帧」仍调用 `POST /api/character-profiles/from-video/frames`（只抽帧不调模型），成功后以第二个原生 `<dialog class="cp-frame-dialog">` 叠在人物库上打开全屏 `KeyframePickerView`。候选帧在轨道上画成空心菱形，直接点击即加入；选中帧是实心琥珀菱形并带竖线。建档模式下标题为「选择建档关键帧」，最多选 12 帧，隐藏更换视频/单帧下载/导出 ZIP，主按钮为「用选中的 N 帧建档」，`onSelectionChange` 把升序秒数回传表单。点「返回建档」关闭弹窗但不卸载编辑器，已选帧与缩略图保留，表单摘要显示「已选 N 个关键帧 · 候选 M 个」，底部按钮可用或再次打开继续选择；失败时错误显示在选择页/表单内且不清空已选帧，成功后才卸载。独立导出页行为不变。
- **手选时间点建档**：`POST /api/character-profiles/from-video` 新增 `frame_times?: number[]`（与旧 `frames` 互斥），最多 12 个 0–86400 的秒数，去重升序。`planSamplePoints` 在 `exactSampleAt` 下只取用户指定时刻、不补首尾/均匀点；`kept` 为全部实际抽出的用户帧，模型仍用这些帧认人、写描述与头肩框，其 `keep` 不覆盖手选。旧 `frames` 帧号路径和自动选帧路径保持不变。
- **上传流式落盘与可选上限**：`POST /api/vchat/uploads` 默认不限视频体积，通过 `pipeline` 边收边写 `media/refs/.incoming-*.part` 并计算 sha256，收完后嗅探容器扩展名、原子改名为内容寻址的 `media/refs/<sha256>.<ext>`，再交 `ffprobe` 校验；不把大视频整段放进内存，异常/中断会清理临时文件。`VIDEO_REVERSE_MAX_SOURCE_BYTES` 默认 `0`（不限制），只有显式配置正数才作为可选上限：上传中途即返回 `413 VCHAT_VIDEO_TOO_LARGE`，外部 URL 下载与本地 `media` 复用（vchat、人物视频建档、视频反推）统一用 `videoSourceTooLarge` 判断。可选上限触发时响应后丢弃剩余请求体、不提前断连，保证浏览器 fetch 能读到 JSON 而不是 `Failed to fetch`；全局错误中间件也把其他 body-parser 的 413 归一成 JSON。`VideoChatPanel` 收到此错误码时把提示按钮改为「本地选帧」。

点击卡片进入详情工作区：

- 左侧缩略图对应同一 generation 下的全部资源。
- 中央舞台显示当前图片或视频。
- 底部显示提示词、任务阶段、错误恢复说明和续作生成栏。
- 图片资源可继续编辑或转视频；视频资源可继续编辑视频。
- 失败图片的主操作明确显示“重新生成”，不再笼统显示“追加”。
- 详情页图生视频必须先选中一张 ready 图片；没有图片源时按钮禁用并提示用户选择，不能静默退化为文生视频。

## 生成数据流

### 图片

```text
提交请求（Idempotency-Key）
  → 创建/复用 generation
  → 创建 pending media_assets
  → 可选提示词优化
  → 调用 xAI 图片接口
  → 下载每个结果到 media/
  → 更新资源与任务状态
```

当图片能力绑定 OpenRouter 时，适配层将上游路径切换为
`POST /v1/images`；编辑参考图使用 `input_references`。OpenRouter 以
`b64_json` 返回图片，后端按 `media_type` 组装 data URI 后直接写入
`media_assets`，因此该链路不依赖临时 CDN 地址。

本机 z-image 绑定时，Composer 读取 `/health` 的图片能力 family，仅在
`local-z-image` 下显示 LoRA 控件。文件选择器在桌面壳可用时读取 `File.path`；普通浏览器
无法暴露绝对路径，界面保留绝对路径输入作为明确 fallback。提交时每个 LoRA 以重复的
`--lora <path> <strength>` 参数传给 `E:\waterfish\scripts\zimage_runner.py`，runner 在
加载 UNet 后调用 ComfyUI 原生 `comfy.sd.load_lora_for_models`，只修改模型分支，不传给
CLIP。最多 8 个 LoRA，权重由服务端再次校验。

### 视频

```text
选中 ready 图片（详情页图生视频）
  → 前端提交 image_url（Idempotency-Key）
  → 创建/复用 generation
  → 创建 pending 视频资源
  → 本地图片解析为 base64 data URI
  → 调用 POST /v1/videos/generations，发送 image: { url }
  → 将 request_id 同时绑定到 generation 当前任务和本次 pending video asset
  → 后台轮询 GET /v1/videos/{request_id}
  → 下载完成文件到 media/
  → 更新资源与任务状态
```

AutoDL.Art 视频绑定走专用工作流适配：

```text
文生视频 → minimax_h3_lightx2v_no_pic
首帧 + 尾帧 → minimax_h3_lightx2v
1–9 张参考图 + 0–3 个参考音频 → minimax_h3_image_audio_to_video_v2_15s
    （显式选择动作优化版时 → minimax_h3_adl_int8_action，同一多图多音频契约，prompt 上限 15000、含 1:1）
1 张角色图 + 1 段引导视频（mode=edit） → minimax_h3_zm_TiTi（角色替换）
1–9 张角色图 + 1 段引导视频（mode=edit） → minimax_h3_zm_titim（多角色替换）
  → POST /api/v1/comfyui/comfyui_workflow/{workflow_id}
  → 保存 data.task_id 到当前 video asset.request_id
  → GET /api/v1/comfyui/comfyui_workflow/result/{task_id}
  → SUCCESS / completed 后立即下载短期结果 URL
```

AutoDL 使用原始 `Authorization: <Token>`，不是 Bearer。首帧、尾帧、参考图和参考音频均按工作流原生合同接受 URL 或 base64 data URI；本地 `/media/*` 素材由后端读取并转换成对应 MIME 的 data URI。三种模式由前端 radio 明确选择，不能把首尾帧和多图输入混在一次请求里。

角色替换（`minimax_h3_zm_titi`，提交路径 `minimax_h3_zm_TiTi`）是这条链路里第一个编辑型工作流：前端切到「角色替换」模式，提交 `mode=edit` 且必须同时给出角色图与引导视频。引导视频是**视频**输入，不能像参考图那样转成 data URI 塞进 JSON：公网直链直接透传，本地 `/media/*` 先 `probeVideo` 校验容器（MP4/WebM/MOV）与时长（≤25 秒），再复用 GoAnyAI 的七牛临时对象通道发布成 24 小时签名地址，标识写进 `meta.autodl_temp_video`；`cleanupTempReferenceVideo` 在任务终态或提交失败后同时清理 `goanyai_temp_video` 与 `autodl_temp_video`。该工作流跳过提示词优化（官方要求自然描述，H3 六段式反而更差），时长 5–25 秒、分辨率只有 768p 横/竖，成片比例跟随引导视频而不是角色图。

多角色替换（`minimax_h3_zm_titim`）复用同一套编辑链路与前端模式：差别是角色图从单张 `ref_image` 变成 `ref_image_0..8`（最多 9 张，按从左到右对应引导视频里的角色，主图 + 补充图按顺序编号），并多一个可选英文 `video_subject_to_replace`（检测类型，默认 `person`，中文在本地就被拒）。两条工作流共用 `autodl_temp_video` 的发布与清理、5–25 秒时长、768p 横竖与跳过优化；目录里的 `requiresGuideVideo` / `maxCharacterImages` 决定前端是单角色还是多角色形态。

多图多音频工作流的 seed 由后端在每次出站任务中重新生成，保证为 AutoDL 合同允许的正整数，并把真实出站值同步写入 asset 输入快照；重新生成不会沿用旧 seed。AutoDL HTTP 200 响应仍须通过业务层 `code=Success` 才能进入 task_id 轮询，失败时保留其安全 `msg`。

动作优化版（`minimax_h3_adl_int8_action`）复用标准多图多音频提交分支：目录里的 `supportsSquare: true` 让它保留 1:1 选项，`ref_image_0` 必填在无参考图时由官方 blank PNG 占位；与其余多图工作流唯一的参数差异是 `prompt` 上限 15000（在 `adaptVideoStart` 里按最终选中的 `workflowId` 判定）。

AutoDL 视频开启“优化”且配置了 `MINIMAX_H3_CONTEXT_API_KEY` 时，后端只把文本和参考图片提交到 MiniMax 官方 `POST /v2/h3_context_ir`，不会向该接口上传视频或音频；随后通过 `GET /v2/query/video_generation/{task_id}` 获取 `content.prompt`，将增强提示词覆盖写入 `generations.prompt` 并提交 AutoDL，原始提示词保留在 `meta.original_prompt`。该客户端只读取 `MINIMAX_H3_CONTEXT_*` 环境变量，与设置页 Chat/图片/视频供应源及其 Key 完全隔离。多图优化固定使用 `ratio=adaptive`，不会覆盖 AutoDL 最终的 `aspect_ratio`（例如 2:3）。

MiniMax 官方 H3 也可以直接作为视频供应源（`minimax` 家族，预置 Base URL `https://api.minimax.cn`）：

```text
文本 / 首尾帧 / 多图多音频
  → POST /v2/video_generation（多模态 content 数组，可选 480P/768P/2K）
  → 保存 task_id 到该 video asset.request_id
  → GET /v2/query/video_generation/{task_id}
  → succeeded 后从 task.content.url 下载到 media/
```

与 xAI 合同的两点关键差异：官方入参是 `content` 数组而不是 `image: {url}`，比例在文生视频里必填且不能是 `adaptive`、在首尾帧里恒为 `adaptive`；官方同样拿不到 localhost，所以本地图片/音频先还原成 base64 data URI。入参校验在返回 `202` 之前先跑一遍预检（`adaptVideoStart`），冲突、缺尾帧首帧、2K 用在 H3-Max 等情况直接给 `400`，不会变成后台异步失败。

**官网提升 2K 画质。** `POST /api/generations/:id/video-regeneration` 把一条 MiniMax H3 系列的 768P 产物（官方 `MiniMax-H3` 生成，或 **AutoDL 的 `minimax_h3_*` 工作流生成**——实测后者输出 1344×768 / 24fps / 带 AAC 音轨，正好符合官方 768P 源规格）提升到 2K，追加新 asset、旧视频保留。

这条路固定走官方「按源视频」合同：把本机已下载的 768P 文件内联成 `data:video/mp4;base64,…`（实测官方接受内联字节并直接对它跑 ffprobe），连同当时实际送入模型的最终提示词与素材（`first_frame` / `last_frame` / `reference_image` / `reference_audio`，本机素材重新还原成 data URI）一起重发。官方只用 `base_video`，不再用 `source_task_id`（那条路需要账号白名单，且只认官方自己生成的任务）。

凭据来自 `MINIMAX_H3_CONTEXT_*`（与 H3 提示词优化同一个官方账号），**与设置页的视频能力绑定无关**——源视频本来就是 AutoDL 生成的，AutoDL 的 token 和域名在官方平台上不存在。同理，轮询也必须回官方平台：新 asset 的 `mode` 记为 `regenerate`，后台只对这类 asset 走官方查询端点，其余仍走当前绑定，于是进程重启后的自动恢复也不会跑错供应源。

硬约束仍然只有一条：官方拿不到 localhost。内联（≤40MB 源文件 / 64MB 请求体）走请求体本身，不受影响；超过内联上限才需要用户给一个公网地址，此时若给的是内网地址会在提交前被拦下（实测官方拉不到时会回 `content[1].video_url: media not found (HTTP 404)`）。

apiaw 的 `w3.0-video`（Wan3）是第三个结构化视频家族（`apiaw`）：

```text
文生 / 首尾帧 / 参考素材（图片 ≤10、音频 ≤5）
  → POST /v1/videos（model + prompt + seconds 字符串 + duration 整数
                    + aspect_ratio + resolution + images + audios + metadata.mode）
  → 保存 task_id 到该 video asset.request_id
  → GET /v1/videos/{task_id}
  → completed 后从 metadata.url（或相对地址 /v1/videos/{id}/content）带 Bearer 下载到 media/
```

它与另外两家共享的只有「本地素材先还原成 base64 data URI」和「预检前置」两条：比例枚举不接受
`2:3`/`3:2`（不像 MiniMax 那样映射到邻近档位），分辨率只有 480p/720p/1080p（不含 AutoDL 的
768p），时长 2–30 秒比两家都宽。三个模式由输入推断并互斥，首尾帧与参考素材混用会在出站前报
`APIAW_VIDEO_INPUT_CONFLICT`。鉴权是标准 Bearer，相对下载地址由 `providerMediaFallback` 补齐域名
与鉴权头，因此不需要单独的下载链路。`generate_audio` 故意不出站：文档默认 `true`，本机没有对应
开关，且实测显式传 `false` 仍返回非静音音轨。

AutoDL 视频生成界面提供 `h3_style`（默认）和 `legacy` 两种优化策略：前者使用当前 Chat 按 MiniMax 官方 Prompt Guide 仿写，后者使用原有普通 Chat 优化。后端继续兼容旧客户端显式提交 `h3_context_ir`，以便历史任务仍可解释和重放，但新界面及未传策略的新请求不会再调用官方 H3。H3 模仿按真实输入路由结构：纯文本使用三段式，首帧/首尾帧使用对齐指令加三段式，reference image 使用 `subject_definitions`、`summary`、`retention_analysis`、`detailed_description`、`overall_soundscape`、`non_diegetic_music` 六段式。文字和按唯一编号排序的每张图片作为 Chat 多模态 content 发送，图片支持 Base64 data URI；音频和视频不进入 Chat，也不得被仿写器伪装成已分析。`<Picture N>` 表示来源图片，`<Subject N>` 表示目标视频中的可见内容单元，两者不是一一映射。用户通过 `图1`、`图一`、`pic 1` 或 `<Picture 1>` 给出的同一/不同主体声明覆盖视觉推断，不确定关系保持分离。详情页中的已有视频可以只在浏览器本地转换为首尾帧或多张参考图，随后仍走 AutoDL 图片合同，原视频不会发给 AutoDL。最终来源记录在 `optimize_*`；历史官方 H3 的任务与失败信息仍保留在 `primary_optimize_*`。

人物原型与参考图不再让写手“最后一步模仿成 H3 格式”，而是先把本次素材聚合成一份冻结的 Subject 清单（`server/h3-subject-manifest.ts`）。清单是唯一事实源：人物原型确定性给出 `<Subject N>` ↔ `<Picture N>`/`<Audio N>` 的绑定（`source: character-profiles`）；没有档案的参考图先做一次多模态 JSON 归类（人 / 环境 / 物体，或只作构图、动作、节奏参考的锚点），成功记为 `mixed` / `vision-extraction`，失败就以 `CHAT_H3_SUBJECT_MANIFEST_FAILED` 告警并退回逐图改写路径——绝不拿半张主表去写分镜。分镜计划与写手只拿到清单摘要，必须用 `<Subject N>` 指代主体；`subject_definitions` 与 `retention_analysis` 由装配器 `applyH3SubjectManifest` 确定性渲染，写手只写 `summary` + 正文 + 两段声音，且被明确禁止输出这两段。`<Audio N>` 只活在 `retention_analysis`：主表认领的声音写进该 `<Subject N>` 的保留行（“声音只来自 `<Audio N>` 的音色与发声方式，实际发声内容只来自本剧本”），没人认领的参考音频单开 `<Audio N>（作为声音参考）：fully_preserved`；定义行与镜头正文都不写音频标签，镜头里只留 `(S1)`/`(S2)`。写手仍会在每镜后面补一句 `（<Audio 2>，S2；仅提供发声音色与发声方式…）`，`applyH3SubjectManifest` 按“括号组 → 整句 → 分句”摘除（含 `<d>` 或镜号的句子只摘分句）并写进 `optimize_warning`；`dropUndefinedRetentionLines` 对纯 `<Audio N>` 行不做定义表白名单过滤。`summary` 是**整片简述**：一句话给出弧线与最终可见落点，可以引用 `<Subject N>`，但不含台词、引号、逐镜细节或镜头标记——装配器每次渲染 summary 都会剥掉 `<d>` 块与引号内容（只剩台词时退回“正文首句剥台词”的兜底），台词只允许在镜头时间线里出现一次，避免同一个说话人在摘要与镜头里被念两遍。每次模型改写（对白修复、语言修复、风格句、装配后兜底）之后都重新装配一次，模型无法通过改写正文来增删或重排绑定；清单里不存在的 `<Subject N>` 会被摘掉并写入 `optimize_warning`，漏分类的图片自动补成锚点。无档案参考图的 `identity` / `costume` 与人物原型分析共用同一份身体观察规则（`shared/character-profiles.ts::CHARACTER_BODY_OBSERVATION_RULES`）：按可见证据写身形比例、胸腰臀对比与服装覆盖，成年角色不淡化、也不替换成“瘦 / 丰满”这类概括；内容边界与其他 H3 阶段同一条——只排除恋童与兽交，其余成人内容照实识别，不得拒答或交回空的身份。识别是否照做仍取决于上游模型，被上游拒稿时不重试、不静默降级。因为绑定由构造保证，主表模式下旧的 `ensureH3CharacterBindings` 补写链（漏标签 → 定向补写 → 补不回来退回确定性剧本）不再触发。落库时 `meta.subject_manifest` 保存去掉 data URI 的结构（`serializeH3SubjectManifest`）、`meta.subject_manifest_source` 记录来源，`input_json.reference_audio_urls` 保留本次实际发送的音频编号顺序。人物原型仍固定 H3 策略（界面固定“模仿 H3”，`legacy` 以 400 `CHARACTER_OPTIMIZE_MODE_UNSUPPORTED` 拦下）；非 AutoDL 视频家族不支持 H3 结构改写，按原剧本提交并记录 `optimize_warning`。

导演方法是独立于 Visual Style IR 的创作控制层。`shared/directing-method-catalog.ts` 是前端、详情页和 API 类型共享的唯一 catalog；当前 52 个 active preset（枚举总数为 53，另含 `none`）按武侠 / 功夫、东方史诗 / 战争、科幻 / 奇观、奇幻 / 冒险、悬疑 / 心理、恐怖 / 灵异、都市 / 情绪 / 犯罪分组，不按导演国籍分组。Composer 使用分组 select，选中后再以 radio 选择轻、中、强，并提供两个重构开关：分镜重构默认开启，负责无分镜时构造、有分镜时重切；叙事重构默认关闭，开启后只重排已有事件、视点和信息释放。两者都不得新增故事事实或破坏关键帧、参考 retention、时长和比例。服务端从 preset 确定性生成匿名 `DirectingMethodIR`（叙事结构、主观时间 / 节奏、调度、基础镜头语言、转场、声音策略，以及重点 preset 可选的 `camera_grammar`）。`camera_grammar` 不是泛化的风格形容词，而是按景别选择、运镜触发、运镜模式、轴线与空间、镜头距离、揭示策略、剪辑触发、反应镜头和反模式编排条件化镜头决策；通用电影感纪律要求每次运镜服务于已有动作、注意力、空间信息或情绪压力，禁止无动机的推拉摇移、环绕、航拍、手持抖动、甩镜和慢动作。武侠 / 功夫组另有显式 `action_dynamics`，分别记录动作幅度、速度和物理 / 光学效果。分镜重构明确"重切是换讲法、不是再演一遍"：每个招式、攻击、停手 / 收势节拍在成片时间线里只发生一次，换角度补拍同一拍不得写成动作第二次发生（该约束只在 shot reconstruction 开启时注入指令）。H3 builder 把它作为 live zone 指令，只允许编译进 `integrated_multimodal_description` 或 `detailed_description`，不能产生自定义 section，也不能覆盖用户事件、身份、关系、台词、构图、关键帧、素材 retention、时长或比例，更不能凭导演方法新增招式、特技、伤害或超自然效果。preset、力度、重构开关、IR 和最终编译文字写入 generation meta 与 asset `input_json`，详情页可见并可重放。

图推提示词（`POST /api/storyboard/analyze`）已替代创建剧情：参考图与创作要求经当前多模态Chat模型直接生成一份视频提示词，包含目标、主体锁定、视觉、分时段动作、声音和禁止项。镜数由 [shared/storyboard-pacing.ts](../shared/storyboard-pacing.ts) 按目标时长推算（单镜至少约1.5秒、平均3秒一镜，15秒为5镜并允许4–7镜），客户端默认“自动”，只有用户选定固定镜数时才覆盖；服务端按同一预算校验，避免再次出现“15秒固定9镜”的模板节奏。模型输出附带主体锁定、视觉总述与镜头表；服务端校验总时长、镜号及逐镜参考契约，统一从 [shared/storyboard-plan.ts](../shared/storyboard-plan.ts) 编译可复制提示词和分镜整板输入。每镜参考可声明身份、场景、色彩材质、构图或运动机制，并写明借用与不继承内容。`source_prompt` 同步模式把当前编辑正文作为唯一创作依据，避免正文与镜头计划各自漂移，此时镜数以正文切点为准、不被节奏预算收窄；界面支持编辑计划、复制和填入。提炼原则见[图推提示词指南](image-prompt-guide.md)。

视频复刻工作台（`POST /api/storyboard/video/analyze` → `POST /api/storyboard/video/:id/plan`）与图推共用 `StoryboardPlan`，但证据边界不同：视频阶段只把选定 4–15 秒区间的带 PTS 采样帧交给理解模型，先停在用户确认；可选图片在确认前只登记替换目标，确认后才按角色 A/B、场景或画风进入编译。视频负责动作阶段、攻防顺序、摄影和切镜，图片只负责指定外观层。计划镜头保存原片 `source` 时间区间，目标时长编辑只改变输出时间码。确认失败、同步失败和分镜图失败都保留当前理解/正文/计划，允许沿原状态重试；静态采样帧无法证明连续速度、接触顺序或原声内容，这些保持为不确定项。

同一个 catalog 与 IR 仍服务于独立的“导演改写分镜”API/Agent工具（`POST /api/storyboard/direct`，不依赖 AutoDL 或 H3），图推弹窗不再提供这个步骤：调用者提供的已有故事正文是唯一事实来源，服务端用 `compileDirectingMethod` 生成匿名 IR，再编译成独立的中文分镜改写指令（叙事结构、节奏、调度、镜头语言、转场、声音策略、camera grammar、运镜动机纪律和两个重构开关），重写为段落与镜头一一对应的导演镜头版。改写只改变讲述方式，不得增删人物、事件、因果、结局、对白或道具；`changes` 记录本次实际改了什么，`directing` 保存 preset、力度、开关和完整 IR 供审计。所有分镜接口的镜头 `timecode` 都由 `duration_sec` 在服务侧重算，模型给出的时间轴只作为输入，不作为可信输出。

图推提示词由生成指令约束同场景动作、持物与主体外观连续，同一动作不换机位重演；镜头表保留模型状态计划，允许转场说明明确换场。计划编辑器会确定性重算 timecode，并把起始/动作/终态/连续性/声音/衔接和参考分工同时写进视频提示词与分镜整板。自由编辑完整正文后，界面明确标记计划过期并要求同步；同步失败保留正文和旧计划，不提交旧计划分镜图。完整正文按视频创作简报处理，不再按故事段落插入姿态修复句。独立导演改写仍使用 `server/storyboard-continuity.ts` 承接镜头状态、修复故事正文的姿态跳跃，并返回 `continuity_repairs` 审计记录。

普通视频的镜头质感提供开启/关闭开关。开启时 LLM 从剧本判断主要影像风格、媒介及场景地点和时间，再用分析结果生成背景图；明确指定的年代或胶片优先，不强行套用固定预设。分析必须把风格写成可执行的成像条件——细节丢失到什么程度、边缘是否发虚、黑位与高光的状态、颗粒强度——并附一条针对竞争美学的 Avoid；禁止用 visible/subtle/mild/restrained 这类弱化词，实测那样写模型只加暖色滤镜、锐度和对比完全不动。构图另有一条硬约束：像电影截帧而不是明信片，不许对称展示性构图或广角主视觉。若指定背景参考图则基于原图重绘并替换其参考图位置，否则追加新图；中转站不保证每种图片模型都开了编辑口，重绘被拒或没返回图片时自动退回按场景描述重新生成，并把上游原因记进 `meta.style_background_edit_error`、`meta.style_background_edit_fallback`，不让整条视频因此失败。生成背景作为场景参考进入 H3 与 AutoDL，其他图片顺序不变；分析或图片生成失败时不提交视频。优化结束后由 `ensureStyleLead` 把分析出的风格句注入正文，原始参考图与背景索引保存在输入快照供重试。历史预设 id 和长视频现有预设仍使用 `shared/style-presets.ts` 的固定句；旧的风格图与 Style IR 抽取链仍已下线。

提示词优化失败不再静默降级为原提示词：Chat 非 2xx、HTTP 200 业务错误、空结果及审核拒绝都会形成结构化失败，先写入 generation/asset 错误再停止，AutoDL 不会收到这次请求。官方 H3 失败但 Chat 回退成功时继续生成，同时把官方失败原因写入当前 asset 输入快照供详情页显示；官方与 Chat 双失败时合并展示两段真实原因。

打斗提示词在优化链路上分两层，避免互相抵消：`server/scene-motion-policy.ts` 由写手 LLM 在同一次优化里先做内部语义判断（是否实际打斗），据此决定哪些运动/镜头边界生效，判断不新增字段也不新增调用；`server/combat-craft.ts` 是与判断无关的动作工艺——动作耗时成本表与切点纪律、七拍动作链、受力通道与力量层级、击退受力几何、六字段连续性账本、先接触后特效、能力六步生命周期、遮挡与介质穿越三段式、反套路自检与收尾纪律。三层载体的长度预算不同：写手 system 无硬上限、拿工艺全文；导演指令 <6000 字符（测试强约束）；官方 Context-IR 输入 ≤7000 字符（`OFFICIAL_H3_PROMPT_LIMIT`）。`composeOfficialOptimizerInput` 因此按档位取第一个放得下的组合（场景+工艺边界 → 调用方兜底组合 → 只留用户提示词），最后一档是必留组合。这个分级不是洁癖：只加重规则不看预算，官方通道会因超长整条失败并静默改走 Chat，反而丢掉官方优化。时间轴与工艺的确定性检查（`server/h3-combat-timeline.ts`）并入 `optimize_warning`，只告警不拦生成；**镜头时长算术不再受打斗门控**——单镜 <0.8 秒、末镜 <1 秒是时长分配问题，安静喜剧同样要报（第 421 号任务只有一个“摔”字，打斗信号不足，旧实现因此一条告警都没留）；打斗门控只管工艺类的“放不放得下”。动作密度检测包含前扑、砸地、甩尾、扫击、前冲、撞击、爪击、缠斗，阈值与写手合同统一为每秒最多 3 个。重排切点后即使格式合法，只要动作预算仍超限，也复用一次格式修复调用：同时提供原剧本、当前稿与超限原因，要求按人体动作解释仿生招式、一起重编动作和切点；只允许合并模型自行编排的镜头，用户明确镜头与时间区间仍须保留。修复后重新校验，失败或仍超限时继续沿用带告警提交的既有合同，不循环修复。人体“模仿怪兽”仅借用动作力学，写手不能据此新增实体怪兽、尾巴或变身。`collectH3HumanImitationWarnings` 还独立检查人体模仿稿中的尾扫/爪击是否说明扫腿或手掌/手指，即使动作预算正常也触发同一次修复；这是文本歧义提示，不推断原文里真正实体怪兽的解剖。写手用户消息末尾明确要求“编译而不是剪贴原文”，未编号的原文人物/场景设定（人数、性别、年龄、面容、头发、服装、地点）仍须进入第一镜，不能随重复风格句丢弃；纯文生视频以可见描述承载，不虚构参考标签段。修复消息只保留相关编译约束和动作耗时表，不重复塞入整篇工艺规则。真实生成仍需抽帧确认。

H3 提示词优化在锁定格式之前还有一步**分镜计划**（`server/h3-shot-plan.ts`）：一次独立的 Chat 调用把用户脚本排成“一行一镜”的 `MM:SS.mmm 【运镜语言】 内容` 表，同时把本次的参考图作为图片内容块一起提交，让排镜阶段先读一次人物与场景证据；选定了导演方法时，导演指令、镜头质感预设句与人物身份事实一并进入这一步。计划解析只接受首镜 0 秒、严格递增且全部早于结尾的输出，否则返回 null 并退化为“从原文直接编译”，不新增硬失败。计划成立时，写手的切点、镜头数与运镜全部由计划给出，写手只负责编译进章节（见 `buildH3StyleMessages` 的 shot-plan 层），通过的计划原文写入素材 `input_json.shot_plan` 便于事后核对。人物外观永远不属于这一步：脚本里若带 `subject_definitions：…` 人物段（长视频规划器会写），`stripH3SubjectDefinitions` 在进入分镜之前把它摘掉，系统提示同时禁止凭印象复述外貌、服装、肤色、发型或身材清单——外观只由出站稿的人物段承载，否则计划表第一镜就会变成一段人物介绍。没有参考图但已给出人物文字设定时同理，分镜只允许用人物名或代号指代。

分镜阶段还接收 `server/h3-cinematic-techniques.ts` 的 30 张紧凑摄影技巧卡（运镜、景别、构图、灯光、焦点），在同一次调用内先判断叙事目的，再选技巧并复查时间与连续性；没有收益时保留固定机位，不为技巧新增故事事实。每一行代表实际镜头而非动作时间点，用户要求不切镜时只输出一行；首尾帧默认连续单镜，导演重构开关不是增加切镜的授权。技巧库不注入普通写手，也不进入最终 H3 稿。若现有动作/画面预算检查触发修复，修复者可简化模型自加的运镜、移焦与装饰阶段，但须保留用户指定摄影、动作、台词、镜头区间、关键帧和视觉基调；纯格式修复没有这项权限。不新增 API 字段、模型调用或视频生成请求。接入细节与质量验收见 [H3 电影技巧规划](h3-cinematic-planning.md)。

对白修复回退到原剧本时带回的是用户故事而不是 H3 结构（#432 实测会因此丢掉全部章节、镜头标签与切点）。因此 `method: 'source'` 之后必须先按既有格式修复合同把正文拉回结构，再用确定性的 `withH3DialoguePolicy` 把原剧本台词放回时间线；放不回时由 `appendMissingScriptDialogue` 把缺失的 `<d>` 逐字补进最后一个镜头段落（绝不落到声音/音乐字段之后）。最终提交的提示词一定会带 H3 章节。细节见 [打斗与动作工艺](combat-craft.md)。

镜头切点以作者写的时间为准。剧本里的时间区间（`0-4秒 / 4-8秒 / 8-12秒 / 12-15秒`）由 `deriveScriptCutTimes` 解析成连续区间链，`retimeH3CutTimes` 在提交前按镜头号改写 cut time 并把这件事写进 `optimize_warning`；没有区间时，优化稿里已经写好、且严格递增在时长内的 cut time **一律原样保留**——哪怕某一镜短到 0.2 秒，那是作者的时间，`H3_MIN_SHOT_SECONDS`（0.8 秒）与 `H3_MIN_LAST_SHOT_SECONDS`（1 秒）只用来产出 `collectH3ShotDurationWarnings` 告警，不再触发重排。`repairH3ShotTimeline` 仅在时间轴本身不成立（缺时间戳、非递增、越界）时重排。时长也不再加下限：`normalizeH3Duration` 只做 1–15 秒的夹取，MiniMax 官方的 4 秒下限由适配器在提交前拦，2–3 秒的 AutoDL 请求按真实时长排切点。此前硬编码 4 秒下限，把 2 秒请求当成 4 秒，0.5/1.0/1.5 的切点被“均匀重排”成 1/2/3 秒——给一条 2 秒视频写出 3 秒的切点（#1160），并让提交前的守卫把它判成“优化器改写时间点”。

H3 散文语言有确定性守卫：契约是“机器可读标签一律英文、散文跟随源提示语言”，但这条规则原本只写在写手 system prompt 里。按 `generations.db` 回放 27 条出站稿，11 条正文被整段写成英文（gen 369 与 gen 370 源提示几乎是同一段中文，同通道、同模型，一条中文一条英文）。`checkH3ProseLanguage` 现在按节判定语言（正文节 + 两个声音节；`subject_definitions`、`summary`、`retention_analysis` 标签密集、篇幅短，不参与判定），计数前先剔除契约 token：标签行、`[Shot N]`、cut time、`<Picture/Subject/Video/Audio N>`、retention marker、`N/A`、说话人 ID、`<d>[Language] …</d>` 对白盒、画面内可见文字的引号内容，以及契约规定用英文的风格句。`validateH3PromptWithLanguageGuard` 命中后追加一次只改散文语言的重写（结构、标签、时间码、对白逐字保留），仍不一致时与格式问题同级：写入 `optimize_warning` 后照常提交，绝不拦生成。源提示语言判为 mixed 时关闭守卫，避免误判后把中文稿反向改写成英文。创作栏的 `prompt_language`（`auto` / `en` / `zh`）覆盖这条判定：显式选择时同一个值进入分镜计划、写手 system、素材清单与守卫的目标语言，所以第 769 号任务那种「英文脚本 + 中文模仿稿 + 再花一次 `H3 语言修复`」在第一次就对齐；`auto` 保持上述原行为。守卫的目标语言必须由调用方显式传入（`validateH3PromptWithLanguageGuard({ promptLanguage })`）：#764 的三条 H3 路径里有两条漏传，守卫退回按源剧本判定，于是写手的英文稿被“修复”成中文——选英文时最终稿反而全中文。

`subject_definitions` 与 `retention_analysis` 由清单确定性渲染，它们的措辞同样跟 `prompt_language` 走：`applyH3SubjectManifest({ proseLanguage })`、写手看到的清单视图、素材归类第 9 条（identity / costume 用哪种语言写）都读同一个值。人物原型的 `identity` 直接抄用户档案，档案语言与目标语言冲突时补一次只回 JSON 的 `H3 素材翻译`（只译 identity / costume / 锚点说明，编号、标签、retention marker 逐字保留），失败只写 `optimize_warning` 并保留原文，不会让装配退化成半中半英。

服务启动时会区分可恢复与不可安全恢复的视频任务：已保存 `request_id` 的任务继续按对应 asset 轮询；仍处于优化/提交阶段且没有 `request_id` 的任务说明进程在上游任务 ID 落库前被中断，会转为明确失败态。优化阶段中断会说明视频尚未提交并允许手动重新生成；提交阶段中断因无法确认上游是否已受理，不会自动重提，避免重复扣费。

普通视频还有进程内的后台续轮询：`server/video-background-sync.ts` 默认每 15 秒扫描 `status=processing` 且仍有 pending 视频 asset 的 generation（并发 2），逐个按 asset 的 `request_id` 调 `syncVideoJob({ waitUntilDone:false })`。它只轮询，不提交、不自动重试失败任务，并排除长视频、MV、人物视频三视图这些有自己驱动者的 generation。因此浏览器关闭或超过 90×3 秒的前台等待窗口后任务仍会完成；启动后的旧任务恢复仍按原顺序执行。调度失败的 asset 采用指数退避（上限 5 分钟）并在下一轮成功后清除。

主页仍允许不带图片的新建文生视频；详情页普通续作视频由前后端共同强制绑定来源图片。详情页对已有视频执行“重新生成”时，前端从该 asset 的 `input_json` 恢复原素材和参数，后端用 `regenerate_from_asset_id` 验证目标资产后向同一 generation 追加新视频，旧视频不覆盖。旧数据没有 asset 输入快照时才回退 generation meta。视频编辑继续使用独立的 `/v1/videos/edits` 链路。

任务阶段统一为 `queued`、`optimizing`、`submitting`、`generating`、`downloading`、`done`、`failed`。

### MV 时间轴与母带音频

一首歌远长于单次生成能接受的片段，整首覆盖由一串独立提交的段组成。这里刻意分成两层：**创作段落**按真实音乐与歌词事件切分（毫秒精度，属于音乐事实），**生产分段**是 10–15 秒的整数容器（模型能接受的运输单位）。生产网格只是运输，不能反过来改写歌曲结构；段内的歌词、拍点和呼吸仍保留精确触发点。

单一时钟是母带：源音频只解码一次成 48 kHz / 立体声 / PCM s16le，之后所有切片都从这个解码结果上取，不再二次解码源文件——重复解压压缩源会累积编码与舍入误差。每个切片必须恰好含 `duration_seconds × 48000` 个采样（`atrim` 按采样索引切、`asetpts` 重置 PTS），并且所有切片按时间轴顺序拼接后必须与母带在有效范围内逐字节相等；`POST /api/mv/jobs` 在返回前就跑完这项校验（`reassembly.matches`），不相等直接判失败。补静音、拉伸、重复都不允许：源音频末尾不足一秒的余量只有"按授权舍弃"一条出路。

时间轴不变量：首段从 0 秒开始、每段起点等于前一段终点、段长为 10–15 整数秒、末段终点等于生产总时长。有效时长为 16–19 秒时不存在任何合法切法（两段至少要 20 秒，一段最多 15 秒），这时返回 `MV_TIMELINE_UNPARTITIONABLE` 而不是补静音凑数。段长只在创建时算一次并写库，切片、提交、裁剪都复制同一个数。

**H3 时长量化契约。**实测本机 AutoDL 输出（`minimax_h3_zm_u24` 全部 82 条，以及 2026-08-26 之后的所有 `minimax_h3_image_audio_to_video_v2_15s`）后确认：返回帧数是「请求帧数向上取到下一个 ≡ 5 (mod 17) 的值」，`frames = ceilTo5Mod17(max(5, round(duration × 24)))`，原始时长 = `frames / 24`。该结论由 ffprobe 逐条读回真实帧数验证，并与 `minimax_h3_zm_u24` 的 5/6/10/12/15 秒请求逐一对上。

它带来三个必须遵守的推论：

- 返回值**总是略长于**请求值。10–15 秒区间内多 2–16 帧，即 0.083–0.667 秒；越界情况不存在，因此"原始时长 < 请求时长"可以直接判为失败。
- 偏差**随请求时长非单调变化**：13 秒多 16 帧（0.667 秒），15 秒只多 2 帧（0.083 秒）。所以原始时长不能当剪辑表。
- 拼接前必须把每段裁回 `duration_seconds`。若直接拼原始时长，十几段的偏差会累积到数秒，母带音频必然失步。

`mv_segments.predicted_frame_count` / `predicted_output_seconds` 就是这张表在创建时落库的结果，前端和后续拼接阶段都不再重算。公式与实测证据在 `shared/mv-timeline.ts` 的注释里，回归用例在 `tests/mv-timeline.test.ts`。

历史注记：`v2_15s` 工作流在 2026-08-26 之前用过另外两种帧数约定（`8n+1` 与 `+1` 帧），因此按旧记录反推会把公式看错；当前工作流配置是统一的 mod 17。

### MV 制作层：歌词 → 段落 → 分镜 → 成片

音频侧（上一节）停在"歌被切成整数秒的段"。制作侧补上另一半：**每段该拍什么**、**每段生成一次视频**、**最后怎么拼回去**。四个阶段各自独立、随时可重做。

**歌词是结构的第一来源。** `shared/mv-lyrics.ts` 是纯函数：逐行解析（英文行是主行，中文行自动成为译文）→ n-gram 重复检测找出副歌（2–16 句一组、出现 ≥2 次、最长优先、互不重叠）→ 重复块是副歌段、块之间的连续行是主歌段 → 按词数权重把歌词行摊到各时间段上。这一层不碰网络与数据库，所以能被单测钉死（`tests/mv-lyrics.test.ts`）。

**两级"段落"不要混。** 创作段落（Verse / Chorus，来自歌词）是音乐事实；生产分段（10–15 秒整数段）是运输单位。歌词权重摊到生产分段上时会跨创作段落边界，一段里可能同时有 `Verse 1` 和 `Chorus A`——这是正常的，标签数组就是干这个的。

**分镜是显式状态，不是提示词缓存。** `mv_segments.plan_json` 存的是结构化分镜（画面/动作/摄影/关键句/衔接），编译成提示词时才展开。上一段的分镜会喂给下一段的规划请求，让人物状态、服装、时间与光线连续。概念（`meta_json.concept`）是整支 MV 的共用上下文：视觉世界、人物、影像质感。

**歌词逐字进 `<d>` 块。** H3 的演唱契约要求唱出来的词与 `<d>[English] ...</d>` 里的文本一致，所以编译时逐字复制，**译文不发给模型**（发过去只会干扰它）。没有歌词的段落明确写"这一段没有歌词"，而不是留空让模型自己编词。

**参考音频必须是这一段的切片。** 提交时 `reference_audio_urls` 用 `/media/mv/<id>/segments/S01.wav`（母带切片），不是整首歌；否则生成出的画面节奏和母带对不上。AutoDL 适配器会把本地 WAV 转成 data URI 再送出。

**拼接前必须裁。** `server/mv-assemble.ts` 用 ffmpeg 把每段裁到精确 `duration_seconds`（`scale`/`pad`/`setsar`/`fps` 归一），concat 后铺母带音轨（`-c:a aac -ar 48000 -shortest`）。这一步是上面 mod 17 帧数契约的直接后果：多段 0.083–0.667 秒的偏差累积起来会让母带失步。集成测试用真实 ffmpeg 验证（`tests/mv-assemble.integration.test.ts`）。

**生成段是普通 generation。** 每次提交都是一条 `generations` 记录 + `media_assets` 视频，所以成片之前也能在素材库里看到这一段；`idempotency_key` 为 `mv:<job>:<segment>:<attempt>`，重做同一段会递增 attempt 而不是覆盖。

流程图与字段说明见 [mv.md](mv.md)。

## 可靠性与安全边界

- xAI Base URL 与 API Key 仅存在于后端（环境变量或 SQLite `api_providers`），前端只看到掩码。
- 供应源与能力绑定分离：一个 Key 可被 Chat/图片/视频分别选用，互不混用。
- Grok Build 订阅通道（Base URL 主机为 `cli-chat-proxy.grok.com`，预置名「Grok（订阅）」）：不保存 API Key，复用 `grok login` / DSH 插件共用的 `~/.grok/auth.json`（`GROK_HOME` 可覆盖）；token 距过期不足 5 分钟时按同一 OIDC public client 刷新并原子写回。每次请求由后端附加 `x-xai-token-auth: xai-grok-cli`、`x-grok-client-version`（读 `~/.grok/version.json`）、`x-grok-client-identifier: grok-shell`、`x-grok-model-override: grok-build`。模型目录来自代理的 `/v1/models`（grok-4.7 / grok-4.7-build-fast / grok-4.6 / grok-4.5）；未登录或续期失败直接报 `GROK_AUTH_MISSING` / `GROK_AUTH_EXPIRED`，不伪装成网络错误。
- 图片能力可绑定本机 z-image（`local://z-image` / `z-image-local`）：后端通过 WaterFish 的本地 worker 直推 ComfyUI/GGUF，Key 为空也可配置；该供应源只支持文生图，编辑、视频和 Chat 会快速失败并给出明确原因。
- 图片能力绑定 OpenAI 系模型（`gpt-image-*`）时按 OpenAI Images 合同发送：`size` 由 `resolution`（1k/2k/4k）+ `aspect_ratio` 按「长边 ≤3840、宽高为 16 倍数、长宽比 ≤3:1、总像素 655,360–8,294,400」计算，并且**不请求 `url` 响应**。中转站回 `url` 时图片落在本机拿不到的地址上（实测 pptoken 的 `api.funai.works/v1/images/content/...` 直连 401、换回供应源域名 404；`grok-imagine-image` 的 `imgen.x.ai` 直接连不通），只有内联 `b64_json` 能可靠解码落盘。图生图走官方 multipart，不再发 xAI 的 `image: {url}`（中转站会回 `images[].image_url is required`）。
- 接口配置使用独立全屏页，不占用历史画廊主界面。
- 后端默认绑定 `127.0.0.1`；CORS 使用允许列表。
- 生成请求按客户端限流，并通过 `Idempotency-Key` 避免重复创建；新记录同时保存请求内容指纹，同键不同内容返回 409 `IDEMPOTENCY_KEY_REUSED`，历史无指纹行保持旧语义。
- 同一 generation 正在处理时拒绝重叠追加。
- 详情页普通生成视频但缺少 `image_url` 时返回 `VIDEO_SOURCE_IMAGE_REQUIRED`；只有携带并验证 `regenerate_from_asset_id` 的重新生成允许复用文生或其他原始输入。
- 同一 generation 可同时追加多个视频动作；每个 video asset 独立保存自己的 `request_id` 并分别轮询。进程内轮询锁按「generation + 上游 request_id」共享，刷新（带或不带 assetId）、启动恢复、后台调度、人物三视图拿到同一个 request_id 时不会并发重复下载；generation 级 `request_id` 只指向一个仍在处理的 asset，不能作为唯一任务归属。
- 普通状态轮询和服务启动恢复不会自动重新下载失败资源；只有用户对具体 asset 执行“重新下载”时才会重试。后台调度只处理 `processing` 的普通视频，终态后不再轮询。
- 参考图和下载媒体都有大小上限；媒体下载仅允许 HTTP(S) 或当前 Provider 返回的受保护相对路径。受保护的 `/v1/videos`、`/v1/media`、`/v1/images` 地址会改投当前能力绑定的 Provider Base URL 并附加服务端鉴权，不向任意 CDN 域名泄漏 API Key。
- **参考音频的格式归一化。**人物原型允许上传 MP4 声音样本（有时只有一段带人声的视频），但 AutoDL H3 的 `ref_audio_N` 只接受 MP3/WAV/FLAC。后端在提交前用 ffmpeg 抽出第一条音轨转成 48 kHz 双声道 PCM WAV（`server/reference-audio.ts`），本地文件、上传 data URI 与远程 `.mp4` URL 走同一条归一化；失败在调用上游之前就带明确错误码返回。原始素材与人物快照保持原地址不变，转换只在临时目录进行。见 #408 的失败案例。
- AutoDL 素材在任务提交前校验 MIME、data URI 格式和单项原始字节数；本地素材转换为 base64，远程 HTTP(S) URL 原样交给工作流。多图和音频请求体由 `MAX_JSON_BODY_BYTES` 限制。
- MiniMax H3-Context-IR 请求体另受官方 64MB 总大小限制；当前产品只发送最多 9 张、单张不超过 30MB 的图片，音频和视频始终不进入该优化请求。新建页选择的本地视频或详情页已有视频作为参考时，多图模式会按视频长度抽取 3–9 个时间点，并根据实际张数在浏览器内合成一张宫格参考图，只占一个 `ref_image` 槽位；本地视频的临时 Object URL 会在抽帧结束后释放。
- 上游 HTML、超长错误和敏感响应不会直接铺到界面，只返回结构化安全错误。
- 出站记账投影：图片生成只把上游响应里的 `created` / `usage` / `image_count` 落进 `meta_json`，`data[]`（`url` 或几 MB 的 `b64_json`）一律不入库——产物已经落盘成 `media/` 文件，把整个响应铺进 meta 会让每张 4K 图往库里写十几 MB base64，等于把 2026-09-22 清掉的 1.1 GB 库重新造一遍。
- SQLite 启用 WAL、外键、busy timeout 和查询索引。
- 存储统计递归覆盖全部 `MEDIA_DIR`；清理默认只预览，只有 `confirm: true` 才执行删除，且候选仅限顶层、由本应用生成命名、未被 `media_assets.local_path` 引用的文件。未知/手工/嵌套文件永远不会列入清理清单。

### 上游 Chat 观察窗与流式链路

提示词优化链路上有 14 个调用点（分镜分析、反推理解/编译、导演分镜、H3 计划/模仿/各类修复、旧版优化、人物原型、长视频写手），它们都走同一个 `requestChatOptimizedPrompt` 漏斗，因此观测只需要挂在这一处。`server/chat-monitor.ts` 维护一个只有内存的环形缓冲（最近 30 次调用 + 正文，单条正文上限 500 000 字符），并向订阅者广播 SSE 帧；`shared/chat-monitor.ts` 是与前端共享的字段与换算契约。前端浮窗（`src/components/ChatMonitorPanel.tsx`）只消费 `init`/`call`/`delta`/`content` 四类帧，逐 token 的 `setState` 被 requestAnimationFrame 合并成一次，实时速度是 4 秒滑窗。

**观测不允许弄停生成**：中枢的写入都包在 `try/catch` 里，订阅者写失败只摘连接，`fail()` 只落状态。快照里的 `streamed` 在探测到首个 SSE 帧时就置位（`ChatStreamEvent.stream-start`），而不是等结束才补，否则整个生成过程都会显示成「整包」。

流式传输（`server/grok.ts` 的 `chatCompleteStream`）按响应内容判定而不是按请求：内容类型或首个字节确认是 SSE 就逐帧解析，是 JSON 就把整包当作一次增量——**网关忽略 `stream: true` 时不会多花一次请求**。只有真正的协议层失败（无法解析的帧、声称流式却没有任何帧）才抛 `CHAT_STREAM_UNSUPPORTED`，漏斗随即以整包方式重试同一次调用；HTTP 层的拒绝（例如上游的 400 上下文超限）直接上报，不重试、不重复计费。`CHAT_MONITOR_STREAM=0` 是总开关，用来在某个网关的流式实现有问题时整体退回整包。隐藏思考（`reasoning_content` / `thinking_delta`）单独计字，因为它与正文争同一份 `max_tokens` 预算。

**上游把思考写进正文时，正文与思考必须分流**：有的中转不把思考放进 `reasoning_content`，而是直接写进正文（`<think>…</think>`）。这些字符如果原样进入提示词，会把提示词顶爆——记录 #975 就是这么炸的：chat 模型返回 34,666 字，其中 32,340 字是思考、真正的 H3 正文只有 2,311 字，AutoDL 以 `参数: prompt 的长度: 34666 大于最大长度 20000` 拒收。`server/think-tags.ts` 负责分流：流式增量逐片切分（标签被拆到两片时也不漏、半截闭标签不外泄），思考按隐藏思考字数记账（与 `reasoning_content` 同一条口径），正文里一个思考字符都不留；结尾没有闭标签时，剩下的全部算思考。`server/grok.ts`（`chatComplete` / `chatCompleteStream`）与 `server/agent-chat.ts`（agent 回复）都在解析处接上它，`server/index.ts` 的 `cleanOptimizedPrompt` 再兜一次，保证任何来源的优化稿都不带思考。

观察窗接口暴露原始提示词文本，且没有鉴权；这只有在服务默认绑定 `127.0.0.1` 的前提下才成立（见下节）。

### 读取路径与内存边界

内联 base64 参考帧曾同时存在于 `generations.meta_json` 与 `media_assets.input_json`（当时合计约 1.1 GB，单行 meta 最大 20 MB、单行 input 最大 41 MB），另有 16 行把整张图直接写进了 `media_assets.result_url`。这些列一旦被 `SELECT` 出来就会经 `napi_create_string_utf8` 变成 V8 字符串，因此**读取路径必须永不触碰它们**，而不是"取出来再精简"：

- 列表、轮询、启动恢复、下载重试等内部读一律走精简投影：`meta_json` 由 SQLite JSON1 就地重建，`input_json` 根本不进投影。
- 只有 `GET /api/generations/:id`（默认 `include_inline=1`）和显式 `refresh` 才返回完整内联载荷，用于重放/编辑。
- `POST /api/generations/:id/refresh` 被前端每 3 秒轮询，默认精简。
- 启动时的历史回填迁移只选择 `id/type/prompt/mode` 和旧标量列，并用 `NOT EXISTS` 过滤已有 asset 的行，不再逐行读取整表。

经验数据：把一个 20 行分页的旧路径压进 1 GB 堆会稳定 OOM（`FATAL ERROR: Reached heap limit`），堆峰值约为原始 blob 字节数的 1.75 倍；改成 SQL 侧投影后，同一分页在 128 MB 堆下也能跑完（见 `tests/slim-payload.integration.test.ts`）。

### 参考帧存储：`media/refs/`

精简投影只让读路径"不去读"内联数据，这些数据仍占着库、仍让分页付出约 1.1 s 的解析开销。`scripts/extract-inline-media.mjs` 把它们外移到内容寻址的文件：

- 每个 base64 载荷写为 `media/refs/<sha256>.<ext>`，URL 一律是绝对地址 `${PUBLIC_BASE_URL}/media/refs/...`；同名即同内容，可安全共享（实际去重 3.98×）。
- 写盘先落临时文件再 rename，随后重新读取并重算 sha256，确认落盘字节与载荷一致。
- JSON 解析后只替换字符串叶子，替换完再断言"全文不含 `data:`"，并用结构审计器逐字段确认除被替换的媒体值以外没有任何结构变化。
- 逐行 CAS（`UPDATE ... WHERE id = ? AND <col> = <原值>`）让迁移可中断、可重跑：每行要么完整迁移，要么原样不动，而两种形态服务端都能读。
- 迁移只改存储形态，不改 `meta.upstream_request` 的结构与标量值（取证字段仍在，仅其中的内联参考图变成 URL）。

`media/refs/` 与 `media/previews/` 一样是子目录，而 `calculateStorageStats` 只扫描 `media/` 顶层的文件，所以共享的 ref 文件永远不会被孤立文件清理误删。

服务端同时从源头堵住复发，因为迁移本身只是一次性的：

- **出站**：`fulfillAssetFromRemote` / `saveRemoteAsset` 收到 `data:` 形态的供应商输出（`local-z-image`、OpenRouter `b64_json`）时，先写盘再记 `local_path` + 公开 URL，`result_url` 不再承载 base64。
- **入站**：`POST /api/generate/image|video` 在解构请求体之前调用 `materializeInlineMediaFields`，把 `image_url` / `last_frame_url` / `video_url` / `reference_image_urls` / `reference_audio_urls` 里的 `data:` 值按同样的内容寻址规则落盘并替换成 URL。这条不是防御性冗余：迁移跑完当天，一个还开着旧详情页的浏览器点「重新生成视频」，把内存里的 base64 原样又提交了一次，17 MB 立刻回到 `meta_json` 与 `input_json`，所以入站不做，迁移就是一次性的。因为替换发生在路由最前面，校验、上游载荷、`meta_json`、`input_json` 看到的都是 URL。

上游边界仍然接受本地 `/media/` URL：`resolveImageInputForXai` / `resolveImageInputForAutoDl` 会按需还原成 data URI，`media/refs/` 这类子路径同样被接受。这保证了「库里存 URL、网上发 base64」的分离——MiniMax H3 之类的上游拿不到 localhost，必须收到还原后的 data URI。

实测（真实库 323 条 generation / 970 个 asset，773 个内联载荷 → 217 个文件 202.8 MB）：

| 指标 | 迁移前 | 迁移后 |
| --- | --- | --- |
| `generations.db` | 1115.7 MB（另有 129.5 MB WAL） | 7 MB（WAL 已截断为 0） |
| `meta_json` 总计 / 最重单行 | 256.7 MB / 20.5 MB | 1.9 MB / 11.8 KB（精简投影） |
| 6 个并发分页 | 6426 ms | 124 ms |
| #338 完整详情 | 114.17 MB / 1225 ms | 0.04 MB / 2 ms |

迁移后用户仍在使用：一个还持有旧内联载荷的页面把 17 MB 写了回来，第二次迁移（同样的工具，幂等）只处理 2 行、6 个新载荷即恢复，`generations.db` 55.8 MB → 7.0 MB；那 6 个载荷的内容早已在 `refs/` 里，入站落盘直接命中已有文件，文件数仍是 217 —— 内容寻址在真实场景里兑现了去重。

残余风险：`MAX_JSON_BODY_BYTES`（默认 450 MB）与 `MAX_MEDIA_BYTES`（512 MB）仍是独立的内存放大点——超大请求体本身就会在堆上物化，若长期依赖超大参考图应改为流式上传。迁移工具对无法解码的 `data:` 形态会退回"原样存 `result_url`"，这条兜底只覆盖异常输入；服务端只在迁移确实跑过、且没有新内联写入的前提下才不再需要它。

## 健康与恢复

健康检查分别报告：

- `local`：Express 与数据库可用性。
- `upstream`：xAI 探测结果及延迟。
- `storage`：媒体、数据库占用和孤立文件数量。

失败记录会保留提示词、错误代码、可重试标记和已成功资源。详情页允许复制提示词、刷新任务或重新追加生成。
