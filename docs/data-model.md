# 数据模型

核心关系是：一条 `generations` 任务可以拥有多条 `media_assets` 资源。

## `character_profiles`

`id TEXT PRIMARY KEY`、`payload_json TEXT NOT NULL`、`archived INTEGER NOT NULL DEFAULT 0`、`created_at` / `updated_at TEXT NOT NULL`。JSON包含名称、描述、可选图片/音频本地URL；素材按内容哈希存到 `media/characters/`，完整写入后原子发布。编辑不覆盖旧素材，停用不删除文件。

可选 JSON 字段 `turnaroundImageUrl` 保存从视频另制的头肩身份参考，素材也在 `media/characters/`。自动与手动三视图优先使用它，缺省用 `imageUrl`；它不进入视频任务快照或图片槽位。完整截图作为初始 `imageUrl`，三视图成功才回填，失败不覆盖。三视图 generation 元数据 `character_reference` 记录实际使用 `image` 或 `turnaround_image`，无需迁移 SQL 列。

长视频 `payload_json.characters` 保存创建时人物快照；分段保存 `referenceAudioUrls`、`characterBindings`。普通视频的 generation 元数据和 asset `input_json` 保存 `character_profiles` / `character_bindings`。历史恢复读原快照，当前库修改或停用不会改变已有任务。详情见 [人物原型](character-profiles.md)。

## `scene_profiles`

`id TEXT PRIMARY KEY`、`payload_json TEXT NOT NULL`、`created_at` / `updated_at TEXT NOT NULL`。JSON 保存 `name`、`description`、可选 `imageUrl`、可选 `modelImageUrl` 和时间戳。两张图分工不同：`imageUrl` 是氛围与配色参考，`modelImageUrl` 是五区场景模型图（等距全景 / 顶视平面带机位点 / 主立面 / 两个剖面 / 可动件表），用来量尺寸和读机位点。视频任务只带 `imageUrl`（`SceneSnapshot` 不含 `modelImageUrl`），多视图模型图当首帧会污染画面。两张图都复用已有的内容哈希图片存储，落在 `media/characters/`；文件完整写入后原子发布。删除或更新库记录不删除旧图片，因为任务快照可能继续引用它。

模型图的 generation 在自己 meta 里写 `scene_profile_id`；完成钩子回填 `modelImageUrl`，并写 `scene_attach_ok`（1/0）与 `scene_attach_message`（失败原因，成功时为 null）。`scene_profile_id` 同时是画廊过滤条件的一部分：带这个标记的 generation 不进主页，只在场景库里可见。回填失败不改 generation 状态，图仍在库里可以手动挑。

长视频 `payload_json.scenes[]` 保存任务场景标识与固定描述；选用库中场景后，`library` 保存 `{id,name,description,imageUrl?,updatedAt}` 快照。库中修改、改名或删除不回写任务，重做和分支按原快照复制。模型/手工计划不能直接注入参考素材快照，必须通过选用接口由服务器解析。生成时场景图写入该段实际 `referenceUrls`，对应编号写进 `submittedPrompt`，既有生成请求账本继续记录完整提交。

## `long_video_jobs`

故事级持久任务，对应一个 `generations` 视频 item。分段、重试和最终成片属于此 item 的多个 `media_assets`；任务级 `generationId` 是当前归属，分段的 `assetId` 是具体尝试。迁移任务的分段 `generationId` 保留原请求来源以稳定历史审计与检查指纹。

| 字段 | 说明 |
| --- | --- |
| `id` | UUID 文本主键，详情页稳定地址 |
| `idempotency_key` | 创建请求幂等键，非空且唯一 |
| `status` | planning / draft / running / review / paused / assembling / completed / failed |
| `payload_json` | 故事、角色锚点、绑定快照、分段合同与状态、生成/素材 ID、尝试历史、实际提交提示词、参考 URL、保留区间、抽帧证据、实际末帧描述、检查问题、成片结果、后处理设置 |
| `pause_requested` | 独立整数布尔列；进度更新不会覆盖暂停请求 |
| `created_at` / `updated_at` | ISO 时间 |

`payload_json.durationEstimate`（可选）保存与当前 `sourcePrompt` 逐字匹配的剧情时长区间、推荐值、阶段依据、模型和估算时间；故事草稿变化后清除，目标时长变化不会改写这份独立估算。

生成设置在已有尝试后通过新任务/item保存，`payload_json.redoOfJobId` 指向原任务；原任务的素材、尝试和成片不改写。复制原故事、分镜、人物与绑定快照及设置；新段从 pending/attempt=1 开始，不复制素材、报告、成片或旧尝试。幂等键按原任务与独立重做请求键关联，原记录和媒体保留。

指定段分支创建新的任务/item，`payload_json.branchOfJobId` / `branchFromSegment` 保存来源。已接受前缀复制素材行并共享文件，保留来源 generation/asset 的原输入与请求证据，不伪造新的付费尝试；本段及后缀从 pending/attempt=1 开始。更改新计划后复用报告可能过期，需要复查，但不因此重生成前缀。

分段 JSON 新增 `transitionMode`（continue/cut/scene-change，旧任务缺省continue）与 `startScene`（缺省按原scene）。检查指纹仅在这些设置有实质区别时追加关系信息，默认值保留旧指纹；媒体、区间、剧情、前段末帧或镜头关系改变都会令旧报告过期，需要重新检查。**已否决旧字段**：`temporalReferenceFrames` / `temporalReferenceUrl`（早期未声明规则的末帧+多帧时序拼图）已从合同移除，读取旧 payload 时仍会清除这些旧键。

分段另支持可选 `continuationMode`（`shared/video-continuation.ts`）：`last_frame`（缺省，末帧指明为首帧，**落盘时不写该键或存值均不改变旧指纹与默认参考组装**）、`none`（不接入前段画面，仅按文字起点状态、人物 `<Subject X>` 与场景参考继续）、`contact_sheet`（按保留区间 `trimEnd` 前最后 1 秒抽 12 帧组成 4×3 末秒分镜图，缓存于 `media/long-video/<jobId>/continuity/…-sheet12.jpg`，排在场景参考之后占 `<Picture K>`（K≥2，按 H3 规范不当首帧），仅供人眼核对运动、接续写成文字；无场景参考时不喂合图，只走文字续写）。非默认值写入 `continuationMode` 时计入本段 `storyboardFingerprint` 并使本段旧报告过期。MV 任务在 `mv_jobs.meta_json.continuation_mode` 保存同一三档（缺省 `'last_frame'`，`GET /api/mv/jobs/:id` 恒返回解析后的 `continuation_mode`）；普通视频续写由前端装填「生成与编辑」并在 `/api/generate/video` 传 `continuation_review_sheet_url` 标记，最终提示词内写明 `<Picture K>` 的 H3 规范边界。

接缝预览为本地缓存媒体和 JSON manifest，位于 `media/long-video/<id>/seams/<fingerprint>/`；不注册成片asset或付费请求，不改任务payload。`accept` 允许对待审或已接受视频随时人工放行（12–2000字理由），包括报告缺失/过期和检查失败。有效报告保留原检查结论并写入 `manualOverride:{reason,at}`；缺失/过期时建立绑定当前输入指纹、`verdict:uncertain`、空模型/时间线的人工复核记录，不冒充模型检查通过。后续输入变化仍会使该放行记录失效，需重新复核。

服务重启后暂停运行中任务，继续时复用原生成 ID；已有源视频的中断检查恢复为 review。后续已依赖或已有成片的已接受段锁定。派生媒体位于 `media/long-video/<id>/`。摘要列表不返回提示词全文或内联媒体。`payload_json.direction`保存导演方法/强度/本段镜头重构/质感。`payload_json.postProcess`保存成片后处理（`cinemaGrade`电影质感、`outputFps`插帧输出帧率24/48），新建任务缺省开启48fps插帧、电影质感关闭，旧任务缺失设置时仍按关闭读取；它只作用于本地 ffmpeg 合成，不改提示词也不重新生成，与进提示词的`direction.stylePreset`（镜头质感）是两件事。成片`output.fps`记录实测输出帧率。分段新增`directedPrompt`、`suggestedNextPrompt`、独立密集`storyboardFrames`及`storyboardReview`（有序事件、运动方向、问题/证据时间、双模型、输入指纹、人工放行记录）。读取时计算`stale`，没有有效报告不能继续使用接受状态生成后段或重合成。分镜报告保存在原payload_json，归属与尝试账本使用下述独立表；旧成片仍可读/下载。接口和生命周期见 [长视频生产](long-video.md)。

## 长视频归属与尝试账本

- `long_video_items(job_id PRIMARY KEY, generation_id UNIQUE, migrated)`：一个任务对应一个视频 item。迁移完成标记在所有旧请求资产归并之后写入，中断后可继续。
- `long_video_item_sources(generation_id PRIMARY KEY, parent_id, job_id, snapshot_json)`：原生成行的审计快照。只归并由幂等请求或同任务根标记证明归属的记录。旧子项保留行和请求，但从画廊列表/计数排除，详情解析到 parent。
- 人物库同样从画廊列表排除：`generations.meta_json.character_profile_id` 有值的记录（建档三视图、手动三视图）只服务原型，列表与计数过滤掉，按 id 仍可取、素材仍在 `media/characters/`。判断条件写在 `server/index.ts` 的 `CHARACTER_LIBRARY_HIDDEN_SQL`，`GET /api/generations` 与 Agent 的 `list_generations` 共用。
- `long_video_asset_links(asset_id PRIMARY KEY, job_id, role, segment_index, attempt, source_generation_id, source_asset_id)`：`segment` 或 `final`，保存段/尝试和来源。成片是本地生成的 ready asset，不伪造上游请求 ID。
- `long_video_attempts(idempotency_key PRIMARY KEY, job_id, generation_id, asset_id, segment_index, attempt)`：准确定位幂等请求的 asset，防止同 item 的旧素材被当作新段结果。

这些表由启动初始化创建。原 asset ID、输入与请求 ID、文件路径保持，归属/排序改变；选入外部 item 的 asset 复制记录、共享文件，删除文件前检查剩余引用。父 item 的状态/阶段取长视频任务状态，不由一个完成或失败的旧段决定。任务当前引用的 asset 不允许单独删除；删除整个已完成 item 时同时清理任务与映射，来源快照继续保留。

## `generations`

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `type` | 根任务类型：`image` / `video` |
| `mode` | `generate` / `edit` |
| `prompt` | 根提示词 |
| `status` | `processing` / `completed` / `failed` |
| `phase` | `queued`、`optimizing`、`submitting`、`generating`、`downloading`、`done`、`failed` |
| `request_id` | xAI 异步视频任务 ID |
| `progress` | 0-100 |
| `model` | 使用的模型 |
| `aspect_ratio` / `resolution` / `duration` / `n` | 请求参数 |
| `pending_prompt` / `pending_mode` | 正在追加的任务上下文 |
| `error_code` | 结构化错误代码 |
| `error_message` | 已清洗的用户可读错误 |
| `error_retryable` | 是否建议重试 |
| `meta_json` | 任务元信息；不得依赖其中的原始上游错误直接展示。图片任务只放记账投影（`upstream_request` + 上游的 `created`/`usage`/`image_count`），上游 `data[]`（`url` 或 `b64_json` 本体）不入库 |
| `archived_at` | 非空表示已归档 |
| `created_at` / `updated_at` | 时间戳 |

`meta_json.active_asset_ids` 保存当前尝试及与其重叠的待完成任务的资产 ID。新任务创建时确定范围，终态按该范围汇总：旧失败保留在资产历史，但不会污染成功重试；同次多资产中的部分失败仍报告失败。所有资产中任一个仍 `pending` 时任务保持 `processing`。老数据尚无该字段时保留原汇总方式，运行中的旧任务会记录当前 pending 范围；长视频仍由其持久任务状态决定。视频详情默认打开最新版本；当前素材的状态标记来自选中的资产，任务总状态不覆盖历史资产自己的失败/完成状态。

## `media_assets`

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `generation_id` | 外键，指向 `generations.id` |
| `kind` | `image` / `video` |
| `prompt` | 生成当前资源时使用的提示词 |
| `mode` | 当前资源的 `generate` / `edit` |
| `request_id` | 当前视频资源自己的 xAI 异步任务 ID；同一 generation 的多次视频任务彼此隔离 |
| `status` | `pending` / `ready` / `failed` |
| `progress` | 0-100；仅在上游能把进度归因到当前资源时使用，多图同一上游请求可能保持 0 |
| `phase` | 当前资源阶段：`queued` / `generating` / `downloading` / `done` / `failed` |
| `remote_url` | 上游临时地址；内联供应商输出落盘后为 `null` |
| `local_path` | `media/` 下的本地文件路径 |
| `result_url` | 前端使用的本地公开 URL；**永远是 URL，不承载 base64**（供应商返回 `data:` 时先落盘再记 URL） |
| `mime_type` | 媒体类型 |
| `duration_sec` | 视频时长 |
| `sort_order` | 详情缩略图顺序 |
| `error_message` | 单个资源下载或生成错误 |
| `original_prompt` | 生成当前资源前的原始提示词，用于重新生成和效果对比 |
| `optimize_mode` | 请求的优化策略：`h3_context_ir` / `h3_style` / `legacy` |
| `optimize_provider` | 实际产出提示词的来源；可区分官方 H3、直接模仿及 H3 失败后的模仿回退 |
| `input_json` | 当前视频自己的原始生成输入快照（`workflow_id`、内容素材、比例、时长、seed、`content_prompt`、`style_preset` 与解析后的 `style_prompt` 句子、成片后处理开关 `post_process_cinema_grade` / `post_process_output_fps`、导演方法 preset/力度/分镜重构/叙事重构/IR/编译指令等），用于精确重新生成。旧记录的 `style_ir`、风格图数量与抽取模型作为只读审计字段保留，不再写入 |
| `created_at` | 时间戳 |

## `mv_jobs`

一首歌一条记录：母带音频 + 整数秒生产时间轴。母带是唯一时钟，段时长在这里记录一次，下游各阶段只能复制、不得重算。

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `title` | 可选标题 |
| `status` | `segmenting`（创建中）/ `segmented`（切片完成）/ `failed`；后续阶段预留 `submitted` / `validated` / `assembled` |
| `source_filename` | 母带目录下快照的源文件名字（如 `source.mp3`） |
| `source_duration_seconds` | 源音频精确时长（可含小数，属于音乐事实） |
| `production_timeline_seconds` | 生产时间轴总长，整数秒，等于末段终点 |
| `discarded_tail_seconds` | 被舍弃的末尾不足一秒余量 |
| `tail_discard_authorized` | 是否已授权舍弃尾差；未授权时创建失败并返回 `MV_TAIL_DISCARD_UNAUTHORIZED` |
| `master_path` | `media/` 下相对路径，指向 48kHz/立体声/PCM s16le 母带 |
| `aspect_ratio` / `resolution` | 下游视频规格，创建时记录 |
| `error_code` / `error_message` | 创建阶段的结构化失败原因 |
| `meta_json` | `source_probe`（源采样率/声道/编码/容器/字节数）、`reassembly`（重组校验结果）、`master_duration_seconds` |
| `created_at` / `updated_at` | 时间戳 |

## `mv_segments`

一个 `mv_job` 的连续整数段。音频来自母带的样本级切片，时长与预测帧数在创建时写死，供切片、提交、裁剪、拼接共用同一个数。

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `job_id` | 外键，指向 `mv_jobs.id`，任务删除时级联删除 |
| `segment_id` | 稳定编号 `S01`、`S02`…（补零以正确排序） |
| `position` | 1 起的位置，决定拼接顺序 |
| `start_seconds` / `end_seconds` | 全局整数起止；首段从 0，后段起点等于前段终点 |
| `duration_seconds` | 整数时长，必在 10–15 之间；是切片、提交与裁剪的唯一权威 |
| `local_range` | 本地 `mm:ss-mm:ss`，下游提示词与工作流时长参数都按本地 `0–duration` 计 |
| `audio_path` | `media/` 下相对路径，指向该段 WAV 切片（`mv/<job_id>/segments/S01.wav`） |
| `predicted_frame_count` | H3 实际返回帧数（见 [architecture.md](architecture.md) 的时长量化契约） |
| `predicted_output_seconds` | 上述帧数对应的原始时长；裁剪回 `duration_seconds` 的偏差即由此而来 |
| `status` | `pending`（尚未出片），后续阶段预留提交/校验状态 |
| `generation_id` | 关联到该段实际提交的视频任务 |
| `created_at` | 时间戳 |

## `generation_requests`

| 字段 | 说明 |
|---|---|
| `idempotency_key` | 客户端提交的唯一幂等键，主键 |
| `generation_id` | 对应任务 ID，任务删除时级联删除 |
| `request_hash` | 请求内容指纹（SHA-256），新记录写入；历史记录为 NULL |
| `created_at` | 时间戳 |

同一个幂等键再次提交同一份内容时返回原任务，避免网络重试造成重复扣费和重复记录；内容不同返回 409 `IDEMPOTENCY_KEY_REUSED`，不会静默复用旧任务。`request_hash` 为 NULL 的历史行没有指纹、保持只按键复用的旧语义。Agent 工具触发的生成同样落这张表，幂等键形如 `agent-{sessionId}-{historyLen}-{toolCallId}`。人物三视图视频在调用 Chat 生成服装/台词计划之前就先按 `{profile_id, turnaround_engine}` 指纹判重，避免重放时重复调用模型。

## `agent_sessions`

Agent 会话（一次多轮工具调用对话的容器）。

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `title` | 标题；留空时取首条用户输入前 60 字 |
| `status` | `active` / `running` / `failed` / `interrupted`；服务启动时把遗留 `running` 置为 `interrupted`，不自动续跑 |
| `model` | 创建时的 chat 绑定模型（审计用，实际每次 turn 取当前绑定） |
| `meta_json` | `last_turn`（状态与 token 用量）与 `total_usage` 累计 |
| `created_at` / `updated_at` | 时间戳 |

## `agent_messages`

会话消息，按 `id` 顺序即对话顺序。

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `session_id` | 所属会话，删除会话级联删除 |
| `role` | `user` / `assistant` / `tool_result` |
| `content_json` | role 对应载荷：`{text, images?}` / `{text, toolCalls}` / `{toolCallId, name, content, isError}` |
| `meta_json` | assistant 消息的 `usage`（token 记账）与 `model` |
| `created_at` | 时间戳 |

附图只存 URL（`/media/` 或 http(s)），base64 永不落库；重建历史时再按线格式转换。

## `video_reverse_runs`

视频反推：一次「看视频 → 复述待确认 → 编译提示词」的完整留痕。之所以把证据落库而不是留在内存，是因为「当时看到的是哪几帧、用户确认了什么」是之后复查结论是否可信的唯一依据。

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `source_url` | 用户给的视频地址（`/media` 路径、http(s) 或 data URI） |
| `source_kind` | `media` / `url` / `inline` |
| `local_path` | 相对媒体根目录的本地路径（下载或落盘后的源片） |
| `mode` | `AUTO` / `T2VA` / `I2V` / `DUAL` |
| `status` | `observing`（观察中）/ `awaiting_confirmation`（等待确认）/ `confirmed` / `compiled` / `failed` |
| `probe_json` | ffprobe 实测事实：时长、分辨率、帧率、编码、音轨 |
| `frames_json` | 抽帧证据数组：`index`、`requestedSeconds`、`ptsSeconds`、`ptsExact`、`url`、`sha256` |
| `understanding_json` | 第一阶段结论：复述、叙事、保留项、疑问、分镜、`facts`（带 `state`/`channel`）、`leakedDeliverable` |
| `confirmation_json` | 确认留痕：`confirmedAt`、`corrections`、`skipped`，以及 `source`（`user-api` 或 `agent-relayed`） |
| `deliverable_json` | 第二阶段交付物 + 确定性校验结果 `validation` |
| `error` | 失败原因 |
| `created_at` / `updated_at` | 时间戳 |

启动时把上次进程里仍为 `observing` 的行标为 `failed`（观察是同步的，不可能还在跑），不假装成功。

## `storyboard_video_runs`

视频复刻工作台对 `video_reverse_runs` 的窄关联表：保存用户选定的原片区间、图片用途声明，以及确认后编译出的统一 `StoryboardPlan`。采样帧和第一阶段理解仍归属于 `video_reverse_runs`，这里不复制媒体字节。

| 字段 | 说明 |
|---|---|
| `run_id` | 主键，同时外键指向 `video_reverse_runs.id`；删除反推记录时级联删除 |
| `input_json` | `StoryboardVideoInput`：本机视频 URL、4–15 秒原片区间、目标时长/画幅、最多 8 张外观图及逐图 `actor_a`/`actor_b`/`scene`/`style` 分工 |
| `plan_json` | 确认后生成的统一 `StoryboardPlan`；每个镜头带不可变 `source`（run、原片起止秒、边界置信度、采样帧编号），失败时保持为空或保留上一次成功计划 |

原片时间与输出时间分开保存：修改目标时长只重新分配输出镜头的十分之一秒时长，不改写 `source.start_seconds` / `source.end_seconds`。图片用途由服务端在编译阶段再次校验，不能由模型改变。

## `api_providers`

上游供应源账号（中转站 / 官方网关）。只表示“一套 Base URL + Key”，不直接等于当前生成链路。

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `name` | 显示名称 |
| `base_url` | API Base URL（不带尾斜杠） |
| `api_key` | 服务端保存的完整 Key；对外仅返回掩码 |
| `health_path` | 模型列表/探测路径，默认 `/v1/models` |
| `chat_endpoint` | Chat 请求的线格式：`chat_completions`（默认）/ `anthropic_messages` / `responses` |
| `last_probe_*` | 最近一次连通性测试结果摘要 |
| `last_models_json` | 最近一次探测的模型目录与连通明细（JSON） |
| `created_at` / `updated_at` | 时间戳 |

## `api_capability_bindings`

Chat / 图片 / 视频各自绑定一个供应源和模型。

| 字段 | 说明 |
|---|---|
| `capability` | 主键：`chat` / `image` / `video` |
| `provider_id` | 可空；空则回退环境变量 |
| `model_id` | 该能力使用的模型 ID |
| `updated_at` | 时间戳 |

首次启动若表为空，会用默认供应源（或环境变量）写入三条绑定。

## 索引与 SQLite 设置

- `idx_generations_created_at`：按创建时间分页。
- `idx_generations_status`：状态和归档筛选。
- `idx_assets_generation`：按任务和顺序读取资源。
- `idx_mv_jobs_created_at`：MV 任务按创建时间分页。
- `idx_mv_segments_job`：按任务和位置读取 MV 分段。
- `idx_agent_messages_session`：按会话顺序重建 Agent 历史。
- `idx_agent_sessions_updated`：会话列表按更新时间倒序。
- `idx_video_reverse_runs_created`：反推列表按创建时间倒序。
- 运行时启用 foreign keys、WAL 和 5 秒 busy timeout。

MV 的母带与切片放在 `media/mv/<job_id>/` 子目录下。存储统计与孤儿清理只遍历 `media/` 下的文件（`entry.isFile()`），因此子目录既不计入统计也不会被当作孤儿删除；删除 MV 任务时由 `DELETE /api/mv/jobs/:id` 连同该目录一起移除。

视频反推同理：下载的源片与抽帧放在 `media/video-reverse/<run_id>/` 下（源片为 `source.<ext>`，帧在 `frames/` 子目录）。它们同样不会被存储统计与孤儿清理碰到，删除反推记录时由 `DELETE /api/video-reverse/runs/:id` 整目录移除。

vchat 的上传与抽帧分两处：上传的视频按内容寻址落在 `media/refs/<sha256>.<ext>`（与参考帧共用同一套去重，因此同一段视频传两次只存一份）；从 URL 拉取的源片与抽帧落在 `media/vchat/<session_id>/v<N>/`（帧在 `frames/` 子目录，`v<N>` 对应本条消息里的第 N 个视频，避免多视频抽帧互相覆盖）。两者都是子目录或共享文件，不会被存储统计与孤儿清理误删；代价是**删除会话不会自动回收这些文件**，需要人工按 storage 面板判断。

## API 聚合形态

```json
{
  "id": 12,
  "type": "image",
  "status": "completed",
  "phase": "done",
  "prompt": "...",
  "assets": [
    { "id": 101, "kind": "image", "status": "ready", "result_url": "http://localhost:3001/media/..." },
    { "id": 102, "kind": "video", "status": "ready", "result_url": "http://localhost:3001/media/..." }
  ],
  "cover_url": "http://localhost:3001/media/...",
  "asset_count": 2
}
```

画廊使用 `cover_url`（规则：**图片优先于视频**；同类型取 **最新**，按更高 `id` / `sort_order`），详情页按 `assets` 展示全部资源。追加编辑只增加资源，不增加 generation 总数。

`GET /api/generations`（列表）返回**精简记录**：asset 的 `input_json` 置空，`meta_json` 只保留 28 个标量键与 `reference_image_urls` / `reference_audio_urls`（其中内联 base64 值被丢弃），`result_url` 等展示字段保持不变。需要重放/编辑参数时必须另取 `GET /api/generations/:id`（`include_inline` 默认 1 返回完整载荷，传 0 显式取精简版）。人物原型三视图的两个回填标量 `character_attach_ok` / `character_attach_message` 在精简载荷里可见，前端据此区分「生成成功」与「生成成功但回填失败」；三视图引擎 id（`turnaround_engine`）也在白名单里，刷新后仍能看出这张设计表是哪个引擎出的——新的 GPT / Seedream 三视图记录均写入这个键。完整载荷另有 `character_attach` 对象（含 `profile_id` / `asset_id`）和 `character_profile_id`。成片后处理的 `post_process_cinema_grade` / `post_process_output_fps` / `post_process_error` 也在精简白名单内：既让前端刷新后仍能看到这条视频勾了什么，也让后端在下载落盘时用一次精简读就能取到设置，不必整包读出可能含内联参考帧的 `meta_json`。**新增任何要在轮询里可见的 meta 键，都必须同时加入 `SLIM_META_SCALAR_KEYS`**，否则它会在精简投影里被悄悄剥掉（`regeneration_resolution` 就是漏掉的一例）。

`meta.turnaround_billing` 是**故意不进精简白名单**的例外：它是对象（`{matched, request_id, model, quota, billed_units, use_time_seconds, logged_at, summary}`），而精简投影只保留标量与两个 URL 数组。三视图失败时它的结论已经写进 `error_message`（面向用户的部分都在那句话里），结构化字段只服务事后对账与售后取证，所以只在 `GET /api/generations/:id` 的完整载荷里可见。Seedream 传输层失败（本机没拿到响应）会去查中继令牌日志：命中判据是日志里 `created_at - use_time` 离本次发起最近且相差 ≤ 45 秒，并按进程内「已认领的 request_id」去重，避免把紧邻一次尝试的扣费算到这一次头上。

参考帧与内联供应商输出统一由 `scripts/extract-inline-media.mjs` 外移到 `media/refs/<sha256>.<ext>`，库中只留绝对 URL（详见 `docs/architecture.md` 的「参考帧存储」）。`refs/` 与 `previews/` 一样是子目录，因此共享的 ref 文件既不计入存储统计，也不会被孤立清理误删；多个 asset 可能引用同一文件，迁移因此不为这些行写 `local_path`，删除单条 asset 也不会删掉共享文件。

视频封面使用派生预览图 `GET /api/assets/:id/poster`（`ffmpeg` 抽首帧，缓存在 `media/previews/`，见 `docs/api.md`）。`previews/` 是 media 根目录下的子目录，而存储统计与孤立文件清理只遍历顶层文件，因此预览图既不计入也不被误删；asset 被删除时预览图随本地媒体文件一起删除。`media_assets` 不记录预览图路径，URL 由 asset id 直接推导。

从视频建立人物原型时抽出的帧落在 `media/character-video/<key>/frames/`，拼好的参考图落在同目录的 `sheet.png`。这个目录是**临时**的，与 `refs/`、`previews/` 不同：参考图以 data URI 交给 `POST /api/character-profiles`，被按内容哈希收进 `media/characters/` 之后，`character-video/<key>/` 立刻整目录删除（建档失败时也删）。之所以不能留着，是因为存储统计与孤儿清理只遍历顶层文件，子目录里的抽帧既不计入也永远不会被回收，跑一次视频建档就永久留下一份没人认领的帧。
