# 后端 API

默认 Base URL：`http://127.0.0.1:3001`。前端可通过 `VITE_API_URL` 覆盖。

MV 的 `POST /api/mv/jobs/:id/asr` 分别识别母带及当前实际切片。每个切片的转写按 `segment_id` 和 `audio_path` 保存在任务内部 `asr.clips`。确认歌词决定正文，切片 ASR 提供主要时间；漏词补齐、错词纠正、多余转写剔除，漏识别整句使用母带匹配时间参考并标为待核对。音乐符号不作为歌词；空转写不等于确认无人声，需人工试听。重新切片后清除旧 ASR，需重新识别。

## MV 单段双引擎 ASR

单段“重新 ASR”在转写并匹配原歌词后，使用 stable-ts 强制对齐本段音频，再保存 `clips[segmentId].alignment`（lines / words / model / unaligned_words）；零时长词不生成虚构词时长，记录在 unaligned_words，句子边界取其余有效词并提示试听；整句无有效时间或缺句仍拒绝保存。页面和分镜读取此时间，不再次通过词串匹配重算边界。原始转写及双引擎候选独立保留。强制对齐失败时返回错误，不写入新结果。

`POST /api/mv/jobs/:id/segments/:segmentId/asr` 可传 `{ "realign_only": true }`：使用已有直接切片识别选择原歌词，仅重新对齐时间，不请求付费转写。对齐更新后清除本段旧验收缓存，不修改既有分镜和视频。

同一单段接口可传 `confirmed_lyrics: string[]`，表示人工确认本段应唱的原歌词（非空列表，各句必须逐字存在于原歌词，否则返回 400）。与 `realign_only: true` 一起使用时无需付费转写。确认文本保存到本段 `confirmed_lyrics`，后续单段重新识别或对齐均优先使用；时间仍由切片对齐计算，页面标为粗略参考。对齐失败不保存新确认文本或时间；重新切片清除识别时也清除该确认。

本地依赖：`.venv-mv-alignment` 内安装 `stable-ts==2.19.1`，复用已缓存 faster-whisper 模型和 CUDA。可用 `MV_ALIGNMENT_PYTHON` 指定解释器；模型使用 `MV_ASR_MODEL`，默认 small。自动对齐仍需试听验证，尤其是开口、拖音和漏句。

`POST /api/mv/jobs/:id/segments/:segmentId/asr` 同时调用本地与 MiniMax 引擎。选择依据是原歌词在该切片母带位置附近的有序匹配覆盖率、识别词与原词的对应比例、句子覆盖率和高置信母带时间锚点的一致性；不再奖励单词持续时间长，也不使用全歌常见词命中率作为主要依据。一家失败时可使用另一家成功结果。

正文取原歌词；ASR 提供匹配与时间证据。切片候选范围包含母带位置前后 10 秒及相邻歌词，母带位置不作为强制归属或时间恢复值。没有足够切片匹配证据的句子不自动补入，也不生成估计时间。`cues.asr_warning` 明确时间尚需试听核验；原始引擎时间本身仍可能错误，匹配成功不表示时间准确。`cues.asr_text` 保留实际选中引擎的原文。

## MV 分镜编辑

`PUT /api/mv/jobs/:id/segments/:segmentId/plan` 手动保存已有分镜，接收 `visual`（必填，最多 2000 字）、`action`（必填，2000 字）、`camera`（必填，1000 字）、`continuity`（必填，1000 字）和 `lyric_focus`（可选，400 字，可留空），返回更新后的完整 MV 任务。段号与段落名保持不变。必填字段无效返回 400 `MV_SEGMENT_PLAN_INVALID`，无分镜返回 400 `MV_SEGMENT_PLAN_REQUIRED`，不存在的片段返回 404 `MV_SEGMENT_NOT_FOUND`。只更新分镜，不调用模型、不重新生成或删除已有视频；后续手动生成时使用保存后的内容。原 `POST` 接口仍用于写／重写分镜。

## MV 概念编辑

`PUT /api/mv/jobs/:id/concept` 手动保存已生成的概念，接收必填字符串 `title`（最多 200 字）、`logline`（600 字）、`visual_world`（4000 字）、`style_lead`（600 字），返回更新后的完整 MV 任务。空白或无效字段返回 400 `MV_CONCEPT_INVALID`，尚无概念返回 400 `MV_CONCEPT_REQUIRED`。保留角色、备注与选角绑定；不调用模型，不自动重做已有分镜或视频。原 `POST` 接口仍用于生成／重做概念。

## GoAnyAI 视频参考

设置中可选择 GoAnyAI（`https://goanyai.com`），视频模型由能力绑定提供。该域名优先判定为 `goanyai`，避免 `MiniMax-H3` 被送到 MiniMax 官方接口。

`POST /api/generate/video` 接受 `video_url` 字符串；GoAnyAI 将其作为参考视频传给 `POST /v1/videos`，轮询 `GET /v1/videos/:id`，成功后下载到本地。上游请求使用 `ratio`、`resolution`（480p/768p）、`seconds`（4–30 秒），并支持 `image_url`、`audio_url`、`video_url`。真实成功响应可在顶层 `video_url` 返回下载地址。

该渠道已实测拒绝图片与视频的 data URI；上游参考素材统一要求公网 HTTP(S) 地址。原始字节的本地视频上传复用 `POST /api/vchat/uploads`，返回 `url`、`absolute_url`、`probe` 等。提交 GoAnyAI 任务时，本地 `/media/*` 视频校验后上传到七牛 Kodo 的 `grokmaker-temp/<UUID>.mp4|mov`，通过 S3 签发有效期 86400 秒（24 小时）的 HTTPS 下载链接传入 `video_url`，不需要额外绑定下载域名。服务端配置 `QINIU_ACCESS_KEY/SECRET_KEY/BUCKET/S3_REGION/S3_ENDPOINT`（凭据不能放入 `VITE_`）；region 与 endpoint 必须匹配桶所在区域。未配置时任务以 `GOANYAI_QINIU_NOT_CONFIGURED` 失败。上传后必须成功设置 `deleteAfterDays=1` 才会提交任务，设置失败则删除该临时对象并报错。

临时对象标识 `qiniu:grokmaker-temp/<UUID>.mp4|mov` 持久化到任务 meta 的 `goanyai_temp_video`。上游明确返回成功或失败后删除，成功时在下载、插帧前清理；提交失败也清理。轮询超时或断线不代表上游结束，因此不立即删除；后续恢复轮询得到终态再删除，七牛另按 `deleteAfterDays=1` 自动清理。24 小时是签名链接的有效期，七牛按天执行的对象过期清理不是精确 24 小时删除，最终时间以对象 `expiration` 为准。删除仅允许该前缀下的 UUID 命名 MP4/MOV，本地原视频和生成结果保留。旧任务中的 SFTP 路径仍沿用原清理方法。删除失败不影响成片，meta 写入 `goanyai_temp_cleanup_error`。公网输入直链不上传、不删除。图片、音频的本地素材仍要求 `PUBLIC_BASE_URL` 提供公网媒体入口。

首页视频 composer 的「视频」附件入口支持本地上传、预览、移除，以及粘贴公网视频直链；提交时携带 `video_url` 与 `mode: edit`。当前入口支持一段参考视频。本地参考视频检查 MP4/MOV、H.264/HEVC、AAC/MP3（有音轨时）、≤50MB、2–15秒、宽高256–5760、宽高比0.4–2.5、帧率23.976–60；远程直链的媒体参数由上游校验。

## 讲古漫剧

`GET /api/narrative-projects` 返回 `{items: NarrativeProject[]}`；`POST /api/narrative-projects` 创建，`PUT /api/narrative-projects/:id` 更新。项目包含 `title` 和 `shots`，每镜保存旁白、画面提示、人物、场景、配音地址及画面地址。保存时用 `ffprobe` 重新读取配音真实时长。

`shots[]` 可选 `characterIds: string[]`：该镜头使用的「人物原型」id，服务端去重后存回，最多 9 个；元素必须是 1–64 字符的字符串，否则 400 `NARRATIVE_INVALID`。生成镜头画面时前端按这些 id 现取人物描述拼进提示词；id 已被删除时拒绝生成。

`POST /api/narrative-uploads` 接收 `{data:<data URI>,kind:"audio"|"visual"}`，文件上限 40 MB。支持 MP3/WAV/M4A/FLAC/OGG、PNG/JPEG/WebP、MP4/WebM；返回本地 `url` 和画面 `type`，音频另返回实测 `duration`。

`POST /api/narrative-projects/:id/assemble` 要求所有镜头都有配音与画面，返回 `{videoUrl,subtitlesUrl}`。使用 `ffmpeg` 按配音时长合成 1280×720 MP4 与 SRT；图片保持到配音结束，短视频循环，长视频裁切。运行环境需提供 `ffmpeg` 与 `ffprobe`。

## 场景库

`GET /api/scene-profiles` 返回 `{items: SceneProfile[]}`；`POST /api/scene-profiles` 创建，`PATCH /api/scene-profiles/:id` 更新，`DELETE /api/scene-profiles/:id` 删除记录。创建输入 `{name,description,imageUrl?,modelImageUrl?}`：名称 1–80 字符，描述 1–2000 字符，图片为 JPEG/PNG/WebP data URI（最多 10 MB）或已有的本地哈希素材 URL，禁止外部图片地址。更新未提供的字段沿用原值，`imageUrl:""` 移除库中图片，`modelImageUrl:""` 移除模型图；旧文件仍保留。响应包含 UUID、名称、描述、可选 `imageUrl` 与 `modelImageUrl`、`createdAt`、`updatedAt`。这两个字段分工不同：`imageUrl` 是氛围与配色参考，`modelImageUrl` 是五区模型图（量尺寸、读机位点），后者不进视频首帧。

`POST /api/scene-profiles/:id/model` 提交一张五区场景模型图，返回 202 `{generationId,sceneId,name,reused}`。出图只用描述文字，不把 `imageUrl` 当参考——实测参考图会把成品配色与打光带回来，量不了尺寸。引擎固定走「6分/张」那条图片引擎链（`gpt-image-2.5-flare` 默认，可用 `{engine}` 覆盖），视频引擎返回 400 `SCENE_MODEL_VIDEO_ENGINE`，未知引擎 400 `SCENE_MODEL_ENGINE_UNKNOWN`，引擎不可用 400 `SCENE_MODEL_ENGINE_UNAVAILABLE`。同一场景已有 `processing` 任务时不再提交新的，直接返回那条 `generationId` 并标 `reused:true`。生成完成后服务端把第一张可用图片回填成 `modelImageUrl`，并在该 generation 的 meta 写 `scene_profile_id`、`scene_attach_ok`、`scene_attach_message`。

`GET /api/scene-profiles/:id/model` 返回该场景最近一条模型图任务 `{generation|null}`，用于刷新后恢复进度。模型图 generation 带 `scene_profile_id`，被画廊过滤，不出现在主页。

`POST /api/storyboard/image {prompt,image_url,shot_count,reference_count}` 出分镜整板。`shot_count` 1–12，`reference_count` 1–12，都是索引板/画格的实际格数：选了场景模型图时它也算一张源图（标 `Reference S1`），外观图从 `Reference 1` 开始，`reference_count = 外观图数 + 1`。服务端只把这两个数写进 `meta.storyboard_image` 并校验上限，编号与分工由提示词约定。

`PATCH /api/long-video/jobs/:id/scenes {sceneId,profileId}` 将场景库条目复制为该任务 `scenes[]` 的固定描述及 `library` 快照。`sceneId` 必须用于某段 `scene` / `startScene`，重复选用替换该标识，不产生重复条目。处理中或已有任何提交/素材时返回 409 `LONG_VIDEO_SCENE_LOCKED`。库中的编辑或删除不会改变任务快照，重做与分支保留快照。库中场景缺失返回 404 `SCENE_NOT_FOUND`。删除场景时若该场景的模型图还在生成，返回 409 `SCENE_MODEL_IN_FLIGHT`：回填无处落地，且会白花一次生图。

## 长视频持久任务

`PATCH /api/long-video/jobs/:id/settings` 接收可选 `sourcePrompt`、`targetSeconds`（当前视频源区间内的整数，AutoDL 2–300、MiniMax H3 4–300、H3-Max 5–300）、`segmentDurations`（逐段整数秒，2–15 / 4–15 / 5–15，最多 30 段，总和必须等于 `targetSeconds`）、`resolution`（480p/768p）、`aspectRatio`（16:9/9:16）、`visualAnchor`、`direction`、`reviewEachSegment`、`postProcess`、`refreshBinding`、`binding`。绑定有两种改法：`refreshBinding:true` 把任务绑定换成当前全局视频绑定；`binding:{providerId,modelId}` 只改本任务、不写回全局设置。`binding` 只接受已配置供应源，家族由地址与模型推出，非 AutoDL/MiniMax H3 返回 400 `LONG_VIDEO_PROVIDER_UNSUPPORTED`，供应源不存在返回 400 `LONG_VIDEO_BINDING_UNKNOWN`，模型为空返回 400 `LONG_VIDEO_SETTINGS_INVALID`；MiniMax H3 需 `resolution:"768p"`。改故事、目标时长或分段时长必须传 `replan:true`，否则返回 409 `LONG_VIDEO_REPLAN_REQUIRED`。尚未产生片段或历史尝试的任务直接保存；已有视频、导入素材或历史尝试时，修改生成设置（含绑定）需 `newVersion:true` 与 `Idempotency-Key`，返回另建的 `redoOfJobId` 任务，原任务和素材保留，同一键幂等。缺少版本声明返回 409 `LONG_VIDEO_SETTINGS_LOCKED`；处理中返回 409；只改检查方式与后处理可原任务保存。重新拆分异步进行，仍需明确开始视频生成。

`POST /api/long-video/estimate-duration {prompt,jobId?}` 调用当前 Chat 估算自然表演耗时，返回 `{minSeconds,maxSeconds,recommendedSeconds,summary,beats:[{label,minSeconds,maxSeconds}],model,estimatedAt}`。阶段区间相加得到总区间，推荐值按区间中点取近 5 秒且不越界；不按任务目标倒推，也不按字数机械换算。给定任务且原故事逐字一致时保存 `durationEstimate`；不同的草稿只返回结果。估算格式无效返回 502 `LONG_VIDEO_ESTIMATE_INVALID`，不写入坏结果、不提交视频。

计划与任务可包含可选 `cast:[{name,role,appearance,voice?,firstSegment?}]` 和 `scenes:[{id,description,firstSegment?}]`；手工 `plan` 同样支持。人物文字自动进入提交，同名已绑定原型优先；场景按 `scene` / `startScene` 标识匹配固定描述。旧任务没有这些字段时沿用原行为。重做与分支保留设定。

`PATCH /api/long-video/jobs/:id/characters {characterId}` 在尚未提交片段时追加人物快照，同 ID 幂等；已提交时返回 409 `LONG_VIDEO_CHARACTER_LOCKED`。人物库参考是可选输入，不是使用人物文字设定的前置条件。

手工创建传 `plan.segments` 时，其段数决定整数秒网格：`targetSeconds:30` + 三段分镜保存为 `[10,10,10]`，31秒三段为 `[11,10,10]`；段数无法满足总时长时400 `LONG_VIDEO_DURATION_INVALID`。创建也可直接传 `segmentDurations`（如按「剧情时长预计」的剧情阶段得到 `[10,7,5]`，须同时传 `targetSeconds:22`），服务端逐段校验区间、段数与总和，不做静默取整；不传时按总时长均分。估算返回的 `beats` 由前端映射成 `segmentDurations`，服务端不重复估算；用户手工改某一段后前端重算总和并连同 `targetSeconds` 一起提交，因此总和永远与逐段秒数一致。手工保存计划不调用文字或视频模型，后续明确 `resume` 才提交视频。

新增 `/api/long-video/jobs` 创建/摘要列表，以及详情、分段编辑、恢复、暂停后续、接受、显式重新生成、选入已有素材和合成接口。创建请求使用 `Idempotency-Key`；计划拆分异步返回 HTTP 202，不自动提交视频。创建可传`direction:{preset,strength,shotReconstruction,stylePreset}`，随任务保存，并作为每段提交前 H3 链（素材清单→分镜计划→模仿）的导演与质感输入。创建还可传`postProcess:{cinemaGrade,outputFps}`（本地 ffmpeg 后处理：电影质感与 24→48 插帧），它只改合成、不改提示词也不重新生成，与影响生成的`stylePreset`（镜头质感）是两件事；非法值返回400 `LONG_VIDEO_POSTPROCESS_INVALID`。`POST .../:id/check-storyboard {index}`盲看片+剧情判错；`accept`按自动检查接受时要求有效通过报告；人工复核可随时用`manualReviewReason`（≥12字）放行并留痕，不要求有效自动报告。未通过且没有人工放行时409，不继续生成或重合成；历史成片保留。完整请求合同、状态与恢复语义见 [长视频生产](long-video.md)。

长视频详情新增任务级 `generationId`、`output.assetId` 与分段 `previousAssetIds`。`GET /api/generations` 返回一个父 item，附 `long_video:{id,title,status,phase,seconds}`；其 assets 附 `long_video_job_id`、`long_video_role`（segment/final）、`long_video_segment`、`long_video_attempt`、`source_generation_id`、`long_video_selected`。成片排在首位并作为封面。旧子项详情 ID 解析为父 item；旧请求和提交证据仍保留。

长视频内部提交可附加到预留的 `generation_id`，准确记录每段幂等键到 asset；外部普通视频请求不能伪造内部任务/段/尝试标记。仍 pending 的该段尝试禁止重复提交，返回 `LONG_VIDEO_ATTEMPT_PENDING`（409）。详情单独删除当前使用的段/成片返回 `LONG_VIDEO_ASSET_IN_USE`（409）；整个 item 删除会清理对应的完成任务映射。

`POST /api/long-video/jobs/:id/retry-plan` 在原任务内重新拆分故事，返回 HTTP 202。仅允许 `failed` 且 `segments` 为空的任务；保留任务/item ID、原故事、人物快照、导演与视频设置，使用当前 Chat 绑定。处理中或已有计划时返回409，防止重复调用或覆盖已有片段。成功停在 `draft`，仍须明确开始视频生产；再次失败可继续重试。

`POST /api/long-video/jobs/:id/redo` 使用独立 `Idempotency-Key`，返回 HTTP 202 及新的 `draft` 任务。复制原分段计划、逐字提示词、人物快照、导演、时长/画幅/分辨率和视频绑定，设置 `redoOfJobId`；不复制原素材、尝试记录、检查报告或成片，不调用文字或视频模型。原任务和媒体保持原样，确认新任务后通过 `resume` 开始生成。相同原任务与请求键复用同一重做任务。

`POST /api/long-video/jobs/:id/branch` 接收 `{index}`（1-based整数），要求 `Idempotency-Key`，返回202新draft任务。前段均已接受且有源视频时复用前缀，设置 `branchOfJobId` / `branchFromSegment`；本段及后缀清空尝试/媒体/检查，原任务和成片保留。相同原任务、段号和键复用一个分支；创建不调用模型，确认后 `resume` 只生产后缀。处理中、段号无效或前段未接受时400/409。

`PATCH .../:id/segments/:index` 新增 `startScene`、`transitionMode: continue|cut|scene-change`、可选 `characterImageIds` / `characterAudioIds`（任务人物快照 ID 数组）。未设置数组时沿用全部对应素材；传空数组表示本段不使用该类媒体参考，但文字人物身份仍保留。只允许选择快照中已有对应图片/声音的 ID；已经提交的片段返回409 `LONG_VIDEO_CHARACTER_SELECTION_LOCKED`。旧任务按 continue 读取；非法值返回400 `LONG_VIDEO_TRANSITION_INVALID`。连续承接只使用上一段真实末帧加人物原型，**不再支持**任何多帧时序拼图：该输入实测会让模型重演上一段已完成的动作，字段已从合同移除，历史 payload 里的 `temporalReferenceFrames` / `temporalReferenceUrl` 在读取时清除。上一段被接受且有有效实际结束状态时，服务端会把该状态作为下一段的起点约束追加到最终请求；`scene-change` 不带旧状态。参考侧不重复拼接前段事件文字。详见 [长视频生产](long-video.md)。

`accept {index,manualReviewReason}` 支持对待审或已接受的视频随时人工放行：理由为12–2000字，不受自动检查结论、失败、报告缺失或过期限制。缺失/过期报告会建立绑定当前输入指纹的人工复核记录（`verdict:uncertain`、空模型/时间线、`manualOverride:{reason,at}`），有效报告保留原检查结论并追加人工放行。待审段仍需填写实际结束状态，任务处理中和没有源视频时不能放行。放行不调用模型，不提交后续视频；后续仍需显式 `resume`/`assemble`。

`POST /api/long-video/jobs/:id/seam-preview {index}` 返回200 `{url,seconds,joinSeconds,frames,hasAudio,fingerprint,segmentIndex}`。本地提取已接受前段保留末尾和本段保留开头各最多1秒，按24fps网格合成原片预览。需要两段源视频且前段已接受；任务锁保护处理中并发，非法索引/缺素材返回400/409。缓存不进入成片或上游账单，不改任务/接受状态，不应用成片调色与插帧。

`POST .../:id/retry` 可附 `{index,expectedAttempt}`；旧版本的重复请求返回当前任务，不开启额外尝试。已有视频且检查被服务重启中断的片段恢复为 `review`；无后续依赖、无成片的已接受段也可显式重做。任务运行中、原 asset 仍 pending、后续已生成或已有整条成片时拒绝单段重做，后两种情况可从指定段创建分支复用前缀，或使用整条重做入口。

`PATCH /api/long-video/jobs/:id` 只改任务名称（body `{title}`，1–120 字符），写回 payload 并同步到 item 的 `meta_json.long_video_title`；`DELETE /api/long-video/jobs/:id` 只删任务记录（`long_video_jobs` 以及该任务的 item 归属、素材链接与尝试账本），已产生的素材、本地文件与有请求账本的 item 保留，item 退回普通视频条目；无素材且无请求的空预留条目一并移除。保留的 item 若仍为 processing，则改为 failed，避免永久卡住且无法删除。两者都走同一把任务锁：后台仍在处理时返回409，状态仍为 `planning`/`running`/`assembling` 的残留任务同样拒绝删除，避免删掉仍在写入的任务。

## 人物原型

`GET/POST /api/character-profiles` 和 `PATCH /api/character-profiles/:id` 提供人物描述、图片、可选声音的持久库与停用/恢复；列表分页返回 `{items,total,limit,offset}`（`limit` 默认 120、上限 500，`q` 服务端搜索名称与描述，`ids` 按 id 精确取，`archived=true` 含停用），不再有 100 条硬上限；`GET /api/character-profiles/names` 返回 `{names}`：库里全部已用名字（含停用），供前端「随机姓名」避开重名，与自动建档的 `uniqueCharacterName` 用同一份数据；`DELETE /api/character-profiles/:id` 删除原型记录（`media/characters/` 下的参考图与声音是内容哈希文件，可能被其他原型共用或被历史快照引用，一律保留），不存在 404，三视图仍在生成中返回 409 `CHARACTER_TURNAROUND_IN_FLIGHT`。`POST /api/character-profiles/:id/turnaround` 用现有参考图按所选引擎提交三视图生成，返回 `202 {generationId, profileId, name}`，完成后服务端把结果回填成该原型的参考图。建档与三视图生成都不进画廊列表（记录保留，按 id 仍可取）。普通视频提交 `character_ids`，长视频创建提交 `characterIds`；服务端生成不可变任务快照与实际图片/声音编号，图片最多9张、音频最多3个，长视频人物图预留后最多7张。上传格式、快照和历史恢复合同见 [人物原型](character-profiles.md)。

`POST /api/character-profiles/from-image` 接收 `{image_urls, name?, custom_description?, generate_turnaround?, engine?}`（兼容旧的单张 `{image_url, ...}`）：`image_urls` 为 1–6 张，按用户选择顺序，每张支持 JPEG / PNG / WebP data URI（最多 10 MB）或已有 `/media/characters/...`，不接受外部地址；完全相同的内容只算一次。使用当前 Chat 绑定分析同一角色的可见外观并建档（主体可以是人物、动物或虚构角色）。单张直接保存原图；多张时服务端先把每张按比例缩进 768×1024 白底单元格（透明 PNG 铺白底），再拼成 3 列网格参考图保存为 `profile.imageUrl`，分析请求只发送这批规范化后的 JPEG 单元格，不把几十 MB 原图塞进一次请求。返回 `201 {profile, notes, imageCount, generationId, turnaround_error}`，`imageCount` 是去重后实际参与分析的张数。默认不生成三视图，显式 `generate_turnaround:true` 才额外提交。`image_urls` 超过 6 张返回 400 `CHARACTER_IMAGE_TOO_MANY`，空或非字符串条目返回 400 `CHARACTER_IMAGE_INVALID`，缺图/非法图片/超限返回 400，画面里没有可辨认主体 422 `CHARACTER_IMAGE_NO_SUBJECT`，模型资料无效 502。分析契约字段是 `has_subject`，同时兼容旧的 `has_person`。图片、视频自动命名须使用创作角色名，允许单字和非中文；检测到“年轻女性”“黑发男子”等常见性别标签时返回 502 `CHARACTER_NAME_GENERIC`，不建档或自动重试。请求中显式指定的 `name` 优先，不受自动命名检测限制。`custom_description`（可选，最多 2000 字）作为最高优先级事实来源与看图结果合并：同一部位两边都写了时只保留自定义的说法，冲突处以自定义为准，自定义没提到的可见特征照常保留；分析模型没返回描述时直接采用它。分析提示词同时要求把画面没拍到的部位（只看到上半身时的下装与鞋）按同一套服装的材质颜色补全，并注明是推断。分析失败不新增原型，三视图失败保留已建档原型和参考图。

`POST /api/character-profiles/analyze-image` 接收 `{image_urls}`（1–6 张）或单张 `{image_url}`，复用 `from-image` 的分析与图片校验规则，返回 `200 {name,description,notes}`；只调用当前 Chat 分析模型，不创建/更新人物记录，不提交三视图或视频生成。data URI 输入会按现有图片存储规则落盘（多张时落盘的是拼好的参考图）。缺图/非法图片/超限返回 400，无可辨认主体返回 422 `CHARACTER_IMAGE_NO_SUBJECT`，模型返回无效资料返回 502 `CHARACTER_IMAGE_OUTPUT_INVALID`。人物编辑中的“重新识别”仍只传当前这一张参考图，仅取 `description` 填入草稿，保存后才生效，保留原名称、图片和声音；失败不清空原描述。

`POST /api/character-profiles/from-video` 接收 `{video_url, frame_limit?, frames?, frame_times?, name?, custom_description?, generate_turnaround?, engine?}`：抽帧数默认 6（2–12），可覆盖名称，默认提交一次三视图。`frames` 是用户手选的 1-based 帧号数组（每项 1–12，自动去重排序，至少 1 个）；`frame_times` 是用户在关键帧选择页手选的时间点数组（秒，每项必须是 0–86400 的有限数值，去重升序，1–12 个），与 `frames` 互斥。两者显式传入时都**覆盖模型返回的 `keep`**，只把用户选的帧按时间顺序拼成参考图，完整候选帧仍交给模型认人、写描述和取头肩框。`frame_times` 走精确采样，只抽这些时刻、不补首尾或均匀点（只选 1 个时间点也只抽 1 帧）；`kept` 为全部实际抽出的用户帧。帧号超出本次实际抽帧数返回 409 `CHARACTER_VIDEO_FRAMES_OUT_OF_RANGE`；为空、非整数或越过 1–12 返回 400 `CHARACTER_VIDEO_FRAMES_INVALID`；时间点为空、含非数字/负数/超过 86400 或超过 12 个返回 400 `CHARACTER_VIDEO_FRAME_TIMES_INVALID`；同时传 `frames` 与 `frame_times` 返回 400 `CHARACTER_VIDEO_FRAME_SOURCE_CONFLICT`。这些校验都在调用模型前拦下。返回 `201 {profile, source, frames, kept, language, notes, sheet, turnaround_sheet, observation_notes, generationId, turnaround_error}`。先上传视频可用 `POST /api/vchat/uploads`，传原始视频字节取得 `/media/...` 地址。主体同样不限于人，动物/怪物等不写族裔与语言推断。`custom_description` 与 `from-image` 语义相同：作为最高优先级事实与看图结果合并，冲突处以它为准，模型没返回描述时直接采用它；提示词同时要求把视频没拍到的下装与鞋按同一套服装补全并注明推断。视频常常只拍半身（#1016 第二版三帧只到腰），补全正是为了避免生图阶段的下半身由模型随机决定。无可辨认主体返回 422 `CHARACTER_VIDEO_NO_SUBJECT`，模型输出非 JSON 返回 502；失败会清理临时抽帧目录。

`POST /api/character-profiles/from-video/frames` 接收 `{video_url, frame_limit?}`，只抽候选帧，不调用模型、不建档；返回 `200 {frames, durationSeconds, width, height, notes}`，`frames[]` 含 1-based `index`、`ptsSeconds`、`ptsExact` 与 JPEG `dataUrl`（预览用，长边 768）。临时抽帧目录在响应前删除，非法视频/抽帧数沿用 `from-video` 的 400。界面先用它抽出候选帧，随后在本地关键帧选择页以空心菱形标出这些候选并允许任意选帧，提交时把 `frame_times` 交给 `from-video`；旧的 `frames` 帧号路径与不传选帧参数的自动选帧路径仍兼容。

模型输出 `crop:[x,y,w,h]`（归一化头肩框）时，额外保存 `profile.turnaroundImageUrl`，并返回 `turnaround_sheet` 的框与尺寸；无有效框时该字段为空。原有生图引擎优先使用这张头肩身份参考，缺省用 `imageUrl`；新增视频引擎始终使用完整 `imageUrl`。`POST/PATCH /api/character-profiles` 可保存或用空字符串清除 `turnaroundImageUrl`，素材仍走人物图片签名与 10 MB 校验。下游视频快照只使用 `imageUrl`；三视图生成失败时完整截图参考保留，成功时才回填。生成元数据 `character_reference` 记录 `turnaround_image` 或 `image`。

`GET /api/character-profiles/:id/turnaround` 返回 `{generation: GenerationResponse|null}`，读取该人物最近一次隐藏三视图任务，用于重新打开人物库后的状态恢复。`POST /api/character-profiles/:id/turnaround/:generationId/process` 返回 `202 {generationId,profileId,name}`，只继续该人物已有视频的选帧/拼图/音频处理，不创建视频生成请求；任务与人物不匹配时拒绝。

**`customDescription`（人物原型新增可选字段）**：用户自己写的描述单独存一份，不覆盖 `description`。`from-image` / `from-video` 的 `custom_description` 会写入它；`POST/PATCH /api/character-profiles` 建档时显式传 `customDescription` 按传入值存（空串表示没有）；更新时描述确实改了（手改或重新识别后保存）就把新描述记成自定义描述，只改名/换图则沿用原值。视频三视图（两版）只把 `customDescription` 放进提示词让模型补参考图拍不到的部位；分析模型生成的 `description` 不进视频提示词，外观一律从 `<Picture 1>` 第 1 格读（#1019）。灰度回填三视图时只改参考图字段，`customDescription` 保持不变。

`POST /api/character-profiles/:id/turnaround/:generationId/reselect` 返回同样的 202 响应，复用已下载视频重新选帧、拼图、提取声音并回填，支持已完成任务。任务与人物不匹配返回 404 `CHARACTER_VIDEO_TASK_MISMATCH`，正在处理返回 409 `CHARACTER_VIDEO_RESELECT_BUSY`，视频未就绪返回 409 `CHARACTER_VIDEO_STILL_PENDING`。以调用时当前人物版本作为回填基线，保留处理期间编辑/停用的条件更新保护。会重新调用 Chat，不重新提交视频生成。候选按目标窗口各取 3 帧，Chat 返回一一对应的视角标签数组，并逐帧给出可用性数组（`best|good|bad`）；服务端验证数量、同一性和四段顺序，跳过 other，并在同一视角的几帧里取可用性最好的一帧（模型没给可用性或数量对不上时取段内中间候选）。

`POST /api/character-profiles/:id/turnaround/:generationId/regenerate` 是失败任务的「重新生成视频」：返回 `202 {generationId, profileId, name}`，**任务编号不变**。沿用任务保存的原视频引擎（`h3-video-turnaround` / `h3-video-turnaround-v2`）与当前人物资料重新规划提示词并提交一次新的上游视频（会产生新的视频与台词 Chat 费用）；旧的候选帧、选定帧、拼图、音轨与文件清除，原视频素材行原地复位后由新下载替换，上次尝试的失败标记/黑视频标记/选帧答案一并清空，不新增 generation 记录或需处理任务。只有失败任务可进入（409 `CHARACTER_VIDEO_REGENERATE_NOT_FAILED`），在途或正在后台处理返回 409 `CHARACTER_VIDEO_REGENERATE_BUSY`；若旧视频任务号仍在且没有被确认结束（非上游终态），返回 409 `CHARACTER_VIDEO_REGENERATE_NEEDS_RECHECK`，需先用 `recheck` 确认旧任务已结束，避免重复计费；人物已停用/删除分别返回既有 `CHARACTER_ARCHIVED` / 404。规划提示词或提交上游失败时任务仍为该任务号上的失败记录，旧视频文件仅在提交完成复位素材行后清理。

`engine:"h3-video-turnaround"`：先沿用原图片/源视频建档预处理，再以完整人物参考图生成 15 秒四镜 H3 视频，候选帧交给 Chat 实际选择近景、全身正面、侧面和背面，随后按原帧分辨率四列无缝拼图，保存完整音轨及近景音轨并回填资料。提交视频前同一次 Chat 还会看参考图，返回第 1 格（左上角第一张，主视角）的整套服装 `outfit` 与其它格子的不同服装 `other_outfits`，四镜提示词据此写「服装锁定（最高优先级）」：四镜只穿第 1 格那一套，点名禁止其它格子的服装（#987 四格四套衣服导致近景皮夹克、全身赭色西装，被判 `CHARACTER_VIDEO_IDENTITY_MISMATCH`）；第 1 格看不到下装或鞋时按上装材质补全。缺视角或身份不一致时明确失败、保留视频；所有视频与衍生素材归同一隐藏记录，不进画廊。进度 `character_video_stage` 为 `waiting|generating|downloading|extracting|selecting|composing|audio|saving|completed|failed`，运行 phase 为对应的 `character-*`（完成为 `done`、失败为 `failed`）；完整元数据含人物快照、观察、Chat 原答、选择及素材 id。上游失败、后处理失败或资料已改变分别保留真实状态，回填使用 SQLite 条件更新。视频与 Chat 密钥缺失或视频绑定不是受支持 H3 家族时，在调用视频前返回 `CHARACTER_VIDEO_ENGINE_UNAVAILABLE`。

`engine:"h3-video-turnaround-v2"`（第二版）：同样 15 秒 H3 视频，但只有三个固定镜头（正面、正侧面、背面）。每个镜头画面内**上段约 55% 为全身、下段约 45% 为头到肩近景（头占下段约 80%，下缘到肩线稍下，不出现胸口），上下朝向一致**。两版都使用中性灰无缝摄影棚背景（四镜版此前的纯白底已改为灰底）。第二版提交时额外带一张版式例图作为 `<Picture 2>`（`/media/refs/turnaround-layout-example.png`）：**只约束上下比例，例图里的人物、发型、服装与背景都不得进入成片**；实测 H3 会照抄参考图的版式，提示词里写比例不如给图。候选帧按三镜时间窗各取 3 张共 9 张，Chat 只按人物朝向返回 `front|side|back|other`，并逐帧给出可用性（`best|good|bad`）用于同一朝向内择优；选定三帧直接按原分辨率拼成三列（不再缩放画面），`turnaroundImageUrl` 用行灰度找上下分界后从正面帧下段裁出头到肩（`head_frame`），不把整帧上下拼版当身份参考。任务阶段与四镜版相同，任务进度页同时列出两版任务。

同一人物**允许同时存在多条视频三视图任务**（AutoDL 可并发跑 H3）：提交时不再返回「该人物最新的未完成任务」，每次提交都新建一条并按视频计费，只有同一瞬间的重复提交会合并（同步登记的在途提交），同一 `Idempotency-Key` 始终指向同一条记录。回填按任务号裁决：任务号最大的那条会自动写回人物资料，其余任务完成后 `character_attach_ok=0` 并在 `character_attach_message` 里注明是哪条任务生效；显式调用 `reselect` 的优先级高于任务号，可把任意一条已完成任务的结果重新采用（不重新提交视频）。人物资料自提交后被本引擎其他运行改过时允许最新一条覆盖；被用户手工编辑或已停用时仍保留结果不覆盖。

### 视频三视图任务进度

`GET /api/character-video-tasks?page=1&status=all&q=` 返回 `{items,summary,pagination}`。仅查询 `character_turnaround_engine` 为 `h3-video-turnaround` 或 `h3-video-turnaround-v2` 的记录，包含历史隐藏任务；每页 20 条，进行中优先、失败其次、完成最后，同组按编号倒序。`status` 可选 `processing|failed|completed`，`q` 按人物快照名称包含匹配或任务编号精确匹配（支持 `#620`，通配符按普通字符处理）。`summary` 是全部视频三视图任务的状态数量，`pagination.total` 是当前筛选数量。

`GET /api/character-video-tasks/:id` 返回单个任务，不受当前列表筛选与分页影响。无此类任务返回 404 `CHARACTER_TASK_NOT_FOUND`，非法页码或编号返回 400 `CHARACTER_TASK_QUERY_INVALID`。两接口均只读，不触发上游查询、生成或重选，不返回提示词、完整人物快照、内联参考图或供应商请求信息。

任务字段包含 `id/profileId/profileName/status`、有效 `stage`、`stageInferred`、`stageSince`、创建/更新时间、`error/errorCode/lastError/lastErrorAt`、`attachOk/attachMessage`、`hasAudio`、`engine`、`videoBlack`、`active/canResume/resumeReason`、`canRecheck/recheckReason`、`canRegenerate/regenerateReason`、素材 `assets` 和七步 `steps`。`errorCode` 是归一化后的失败原因（例如 `AUTODL_TASK_CANCELLED` 表示上游已确认取消）：`AUTODL_TASK_CANCELLED`、`AUTODL_WORKFLOW_FAILED`、`MINIMAX_TASK_CANCELLED`、`MINIMAX_TASK_FAILED`、`APIAW_TASK_FAILED` 属于上游终态，此时 `canRecheck` 为假、`recheckReason` 说明复查不会再得到别的结论——这种失败只能重新生成，避免用户反复点复查。`CHARACTER_VIDEO_BLACK` 表示候选帧全部为纯黑画面（用 ffmpeg `signalstats` 平均亮度判定，在调用选帧 Chat 之前失败并保存 `character_video_black=true`）；此时 `videoBlack=true`、`canResume=false`，不再提供无用的续跑选帧。`canRegenerate=true` 表示任务失败、人物仍存在且未停用、本机也不在处理、旧上游任务已确认结束（不是仍带未确认任务号的断线态）：任务页的「重新生成视频」沿用 `engine` 调用 `.../regenerate` 在**原任务号**上重新生成并替换原视频与上次尝试的衍生素材（会产生新的上游视频费用，不新增任务号）；人物已删除、已停用、原视频可能仍在上游运行或后台处理中时为假，`regenerateReason` 给出原因。`steps.state` 为 `done|current|pending|failed|skipped|attention`：无音轨时跳过声音步骤；完成但因人物资料改变未回填时，回填步骤为 `attention`。素材仅暴露 id、角色、状态、本地 `/media/` URL、视频任务号等轻量字段。下载步骤根据原视频素材的下载状态/远程结果推断；历史失败未保存具体阶段时按已有素材推断并置 `stageInferred=true`，不假定该推断是实际失败点。`canRecheck=true` 表示原视频还没落盘、但上游任务号仍在：这种失败（例如本地轮询被 `ECONNRESET` 打断）可以用 `recheck` 复查，而不是重新花钱生成；`canResume` 仍只覆盖「已有可复用视频/远程结果」的续跑。

`POST /api/character-profiles/:id/turnaround/:generationId/recheck` 是任务页「重新检查任务进程」：只用已保存的上游任务号问一次状态，**不提交新任务、不重复计费**。返回 `200 {generationId, profileId, name, state, message}`，`state` 为 `pending`（上游仍在生成，已接回等待）、`completed-upstream`（上游已完成，已接回下载与选帧）、`confirmed-failed`（上游确认失败，改写失败原因后仍需重新生成）或 `downloaded`（视频已落盘，失败在后处理，直接续跑）。仍在跑或已完成时会把素材状态退回 `pending`、记录重新置为处理中，并挂回原有 `process()`；复查本身连不上上游时返回 502，任务号留在原处供下次再试，不改动已有状态。任务不存在或不属于该人物返回 404 `CHARACTER_VIDEO_TASK_MISMATCH`，正在处理返回 409 `CHARACTER_VIDEO_RECHECK_BUSY`，已完成返回 409 `CHARACTER_VIDEO_ALREADY_DONE`，没有任务号返回 409 `CHARACTER_VIDEO_REQUEST_ID_MISSING`。

新后处理任务在每次阶段切换记录 `character_video_stage_started_at`，失败记录 `character_video_failed_stage`、`character_video_last_error`、`character_video_last_error_at`；成功续跑仅清除本次错误，保留最近一次失败信息。进度页 `#/tasks` / `#/tasks/:id` 每 4 秒只读更新；失败且仍有上游任务号时给出「重新检查任务进程」（`recheck`），其余情况用既有 `.../process` 续跑，运行中则禁用并解释原因；失败任务还会给出「重新生成视频」（黑视频不再显示续跑），在原任务号上重新生成并替换原视频与候选帧，按钮旁写明会产生新的上游费用；同一任务上不再叠加新的需处理记录。已生成但下载失败、仍保留远程结果与原任务号时可续查并重下；上游明确失败且无结果时不继续查询。不会自动重试或提交新的视频；重新生成与选帧调用 Chat、提交上游视频仍可能计费。`active` 是当前服务进程的执行状态，重启后的恢复仍使用原有任务与素材。

### 普通视频任务

任务进度页按类型分成「三视图任务」与「普通视频」两栏，各有独立路由与数据源：`#/tasks`、`#/tasks/:id` 是三视图；`#/tasks/video`、`#/tasks/video/:id` 是普通视频。

`GET /api/video-tasks?page=1&status=all&q=` 返回 `{items,summary,pagination}`，只收 `type='video'` 且**不是**三视图任务（`character_turnaround_engine`）、**不是**长视频分镜（`long_video_job_id`）、不属于人物库（`character_profile_id`）且未归档的记录；视频编辑任务（`mode='edit'`）也在其中并用 `mode` 标出。每页 20 条，进行中优先、失败其次、完成最后，同组按编号倒序；`q` 按任务编号精确匹配（支持 `#702`）或 `content_prompt`/`prompt` 包含匹配。`summary` 是这一类任务的全部状态数量。

`GET /api/video-tasks/:id` 返回单条任务；没有该任务返回 404 `VIDEO_TASK_NOT_FOUND`，非法页码或编号返回 400 `VIDEO_TASK_QUERY_INVALID`。列表只投影 `substr(content_prompt,1,180)` 作为 `title`，不返回完整提示词、内联图片或供应商密钥。

任务字段包含 `id/title/status/mode/phase`、创建与更新时间、`error/errorCode/errorRetryable`、`duration/resolution/aspectRatio`、`upstream{provider,model,baseUrl}`、素材 `assets`、`videoCount/failedCount`、`attemptCount/attempts`、`failureStage`、`repeatFailureCount`、`active`（本机是否还有这一条的轮询在跑）、`stalled`（进行中但本机没轮询且停更 3 分钟以上）、`canRecheck/recheckReason`、`canRetry/retryReason`。

进行中的任务按 `phase` 说清停在哪一步（已排队 / 正在优化提示词 / 正在提交上游 / 上游正在生成 / 正在下载保存）——「正在优化提示词」意味着还没花上游的钱。`stalled` 优先于 `phase`：掉了轮询就如实说「可能已中断」，不假装还在优化。

`attemptCount` 是这条记录下的版本数（一个视频素材就是一个版本，重试不会增加它），`attempts` 是全部版本的明细（最旧在前）：每个版本给 `id`、`canRetry/retryReason`、`status`、`createdAt`、`requestId`（有就说明上游受理过）、失败原因（截断到 120 字）与该版本失败时的 `stage`。`failureStage` 只描述**当前这次**失败停在哪一步，成功任务为 `null`：`before_submit`（上游提交之前，没被受理、不会计费）、`submitting`（提交途中，是否受理未知）、`upstream`（已有任务号，上游执行阶段）、`download`（视频可能已在供应商那边生成，先复查能直接重下）、`unknown`。`repeatFailureCount` 是末尾连续几次失败原因一字不差；到 2 次时 `retryReason` 会改成「改提示词比继续重提划算」，任务页同时给出「回画廊改提示词」的入口。

`canRecheck` 只在「还没拿到成品的那个视频素材仍带着上游任务号」时为真——例如本地轮询被 `ECONNRESET` 打断。失败发生在上游提交之前（成品已好、后一次提交没拿到任务号）时为假，`recheckReason` 会说明这次没有可复查的任务号。复查复用既有的 `POST /api/generations/:id/refresh`（只问一次上游，不提交新任务、不重复计费）。

`POST /api/video-tasks/:id/retry` 按指定失败视频版本原地重试，请求体为 `{"assetId":123}`；省略 `assetId` 时兼容选择最近一个失败视频版本。服务端读取该版本保存的 `input_json`，重放当时的原稿、参考素材、模型和生成参数，**在这个版本上**重跑：该素材复位成排队（清掉上次的失败原因、任务号与产物路径），版本号不变，不新增版本。返回体与 `POST /api/generate/video` 同形并带 `retried:true`、`message`。原稿使用 `content_prompt`，优化开关使用 `requested_optimize_mode`；人物快照与绑定、`style_preset`、成片后处理、导演方法、`seed`、规格与时长均沿用选中版本。以下情况在提交前返回 409：选中版本不存在或不是失败状态（`VIDEO_TASK_RETRY_NOT_FAILED`）、本机仍在处理该任务（`VIDEO_TASK_RETRY_BUSY`）、选中版本带有上游任务号（`VIDEO_TASK_RETRY_NEEDS_RECHECK`，先复查）、选中版本的提交状态不明确（`VIDEO_TASK_RETRY_STATE_AMBIGUOUS`，先到供应商后台核对）、编辑版本缺少源视频地址（`VIDEO_TASK_RETRY_SOURCE_MISSING`）。任务不存在或不属于这一栏时返回 404 `VIDEO_TASK_NOT_FOUND`。支持 `Idempotency-Key`，连点两次只受理一次。

### 三视图引擎

`GET /api/character-profiles/turnaround-engines` 返回 `{default, engines:[{id, label, driver, model, cost, detail, available, unavailable_reason}]}`。保留 `gpt-image-2.5-flare`、`seedream-5-pro`、`gemini-3-pro-image`、`gemini-3.1-flash-image` 四个图片选项，追加 `h3-video-turnaround`（“视频生成素材三视图”）与 `h3-video-turnaround-v2`（“视频三视图第二版”，driver 均为 `video`），默认使用 `h3-video-turnaround`。两个视频选项读取同一套当前 H3 视频和 Chat 绑定，只有版式不同；可用性按绑定的 `configured` 判定，Grok 订阅型 Chat 不需要 API key。其余四个图片选项继续使用独立配置。GPT 从名为 `gpt-image-2【6分/张】` 的供应源账户读取服务端地址和 Key，模型固定为 `gpt-image-2.5-flare`；Seedream / Gemini 分别读取独立环境变量。均不读取或改变设置页「图片」能力绑定；缺配置时保留选项并标注不可用原因。Gemini driver 为 `gemini`，两个模型共用 `TURNAROUND_GEMINI_BASE_URL` / `TURNAROUND_GEMINI_API_KEY`，available 只表示本地配置齐全。

`POST /api/character-profiles/:id/turnaround` 的请求体可选 `{engine}`，省略时使用视频生成素材三视图；要走图片引擎必须显式传入其 id。GPT 按现有 OpenAI 图片编辑合同提交 multipart 参考图，默认 4K / 16:9，可由 `resolution` / `aspect_ratio` 覆盖；Seedream 提交 data URI 参考图数组、`watermark:false`，尺寸固定 `2268x972`（`TURNAROUND_SEEDREAM_SIZE` 可覆盖），不使用这两个档位参数。未知 id（含旧 `binding` 与自定义 id）返回 400 `CHARACTER_TURNAROUND_ENGINE_UNKNOWN`，缺配置返回 400 `CHARACTER_TURNAROUND_ENGINE_UNAVAILABLE`，非法 id 返回 400 `CHARACTER_TURNAROUND_ENGINE_INVALID`，均在建记录和调用上游之前拦下。Gemini 调用原生 `POST /v1beta/models/{model}:generateContent`，参考图为 inlineData，固定 21:9 / 2K（忽略请求尺寸覆盖），只提交一次，响应图片落盘并回填。所有引擎都写 `turnaround_engine` 与实际 `upstream_request`；GPT 的 `provider_id` 为指定账户 id，Seedream / Gemini 为 null。图片/视频建档请求同样支持显式 `engine`；界面传所选引擎，省略时也使用默认视频生成素材引擎。配置见 [人物原型](character-profiles.md)。

Seedream 失败时（`TURNAROUND_ENGINE_UPSTREAM_FAILED`）错误文案会带上中继令牌日志的对账结论，例如 `…（中继日志：这次已在上游出图并计费 0.75，request id 202610131332293138394378268d9d6t9o6FRXf，上游用时 133 秒，中继记于 2026-10-13 21:34:42；图片没有送达本机，重跑会再扣一次）`；盯满预算仍没等到时写 `…（中继日志：盯了 30 秒也没等到这一次的计费记录，可能上游真的没出图，也可能日志更晚才写出来）`。同一结论以 `meta.turnaround_billing` 落库（`{matched, request_id, model, quota, billed_units, use_time_seconds, logged_at, summary}`），只出现在 `GET /api/generations/:id` 的完整载荷里。传输层失败写 `等待上游响应超时，本机已放弃本次请求（…）` 而不是「无法连接上游服务」，因为那两种情况的排查方向不同。上游 5xx 的 `AppError` 另外带 `details.upstream_status`（真实状态码；`status` 仍是统一的 502），524/504 与 500/503 由此区分：前者意味着源站还在跑、可能已经计费。

## 通用错误格式

非成功响应使用结构化错误：

```json
{
  "error": {
    "code": "UPSTREAM_UNAVAILABLE",
    "message": "上游服务暂时不可用，请稍后重试",
    "retryable": true
  }
}
```

上游 HTML 和超长错误会被清洗，不应直接展示给用户。

网络层失败（DNS、连接被拒、连接重置、TLS、超时）统一为 `XAI_NETWORK_ERROR`，`message` 会在固定文案后附带传输层原因，便于区分偶发故障与错误的接口地址：

```json
{
  "error": {
    "code": "XAI_NETWORK_ERROR",
    "message": "无法连接上游服务，请检查网络或接口地址（UND_ERR_SOCKET other side closed）",
    "retryable": true
  }
}
```

已进入终止态（`status=failed`）的记录，刷新时保留其已记录的 `error_code` / `error_retryable`，不会被通用代码覆盖。

## 健康检查

### `GET /health`

### `GET /api/health`

返回 `local`、`upstream`、`storage` 三部分状态，并附带当前 `activeProvider` 摘要。加 `?probe=1` 可强制刷新上游探测缓存。

## 接口配置（供应源 + 能力绑定）

配置页与画廊分离。模型是：

- **供应源**：一个中转站 / 一套 Base URL + Key
- **能力绑定**：Chat / 图片 / 视频各自选择供应源 + 模型

密钥只保存在后端 SQLite，列表接口只返回掩码。

### `GET /api/settings`

返回：

```json
{
  "providers": [],
  "bindings": {
    "chat": { "providerId": 1, "modelId": "grok-4.5", "configured": true },
    "image": { "providerId": 1, "modelId": "grok-imagine-image", "configured": true },
    "video": { "providerId": 2, "modelId": "grok-imagine-video-1.5", "configured": true }
  },
  "defaults": {
    "chat": "grok-4.3",
    "image": "grok-imagine-image",
    "video": "grok-imagine-video-1.5"
  }
}
```

### `GET /api/autodl/video-workflows`

生成栏「输出规格 → 模型」下拉的数据源。返回当前视频绑定和可供本次提交覆盖的 AutoDL 工作流目录（真值来自 shared/autodl-workflows.ts，不是前端硬编码）：

```json
{
  "family": "autodl",
  "bound": { "providerId": 2, "providerName": "AutoDL", "modelId": "minimax_h3_803", "inCatalog": true },
  "items": [
    {
      "id": "minimax_h3_803",
      "label": "画质 803",
      "detail": "九图三音画质增强；只有 16:9 与 9:16，可切高速 / 高质",
      "supportsSeed": true,
      "supportsSpeedMode": true,
      "supportsSquare": false,
      "resolutionTiers": ["480p", "768p", "1088p", "1440p"]
    }
  ]
}
```

`supportsSpeedMode` 为真的条目才能在请求里带 `speed_mode`；`supportsSquare` 为假的条目在 1:1 下会被服务端拒绝；`requiresGuideVideo` 为真的条目（角色替换 TiTi / 多角色替换 TiTiM）要求本次提交必须带 `video_url`，前端会切到「角色替换」模式；`maxCharacterImages` 给出可替换的角色数（TiTi 1、TiTiM 9）；`bound.inCatalog` 为假说明绑定的是目录外的工作流（例如文生 / 首尾帧），下拉里不会出现对应选项。

### `GET /api/providers` / `POST /api/providers` / `PATCH /api/providers/:id` / `DELETE /api/providers/:id`

管理供应源账号本身，不直接决定生成走哪条链路。

供应源带一个 `chatEndpoint` 字段，决定 Chat 能力用哪种线格式发请求，取值只有三个：

| 值 | 路径 | 鉴权 | 请求/响应形状 |
|---|---|---|---|
| `chat_completions`（默认） | `/v1/chat/completions` | `Authorization: Bearer` | `messages` / `max_tokens`；回复取 `choices[0].message.content` |
| `anthropic_messages` | `/v1/messages` | `x-api-key` + `anthropic-version` | `system` 独立字段 / `max_tokens`；回复取 `content[].text` |
| `responses` | `/v1/responses` | `Authorization: Bearer` | `input` / `max_output_tokens`；回复取 `output[].content[].text` |

`POST` 与 `PATCH /api/providers/:id` 都接受 `chatEndpoint`（或 `chat_endpoint`），非法值返回 `400 PROVIDER_CHAT_ENDPOINT_INVALID`。设置页在 Chat 标签的绑定面板里提供下拉切换；该字段属于供应源，因此影响所有绑到它的 Chat 请求（提示词优化、图推提示词等），不影响图片/视频。

`base_url` 的约定是**不带** `/v1`（版本段由后端路径自带）。但中转文档和别的客户端常把它写成 `https://host/v1`，两种情况都会拼成同一个地址：`composeUpstreamUrl()` 在 base 以 `/v1` 结尾、而请求路径本身也以 `/v1` 开头时折叠重复段，因此 `https://host/v1` 不会再变成 `https://host/v1/v1/models`。该规则同时用于聊天、健康检查和上游媒体的重取路径。

Base URL 主机为 `cli-chat-proxy.grok.com` 的供应源是 Grok Build 订阅通道：创建、修改与探测都不要求 API Key（`hasApiKey` 仍为 false，设置页显示「订阅登录」）。请求头由后端从 `~/.grok/auth.json`（`GROK_HOME` 可覆盖）解析 CLI 会话 token 并自动续期，同时附加 `x-xai-token-auth: xai-grok-cli`、`x-grok-client-version`、`x-grok-client-identifier: grok-shell`、`x-grok-model-override: grok-build`；不要把它当普通 Bearer 中转填静态 Key。设置页「添加供应源」可用「Grok（订阅）」预置（`https://cli-chat-proxy.grok.com/v1`），未运行过 `grok login` 时探测返回 `GROK_AUTH_MISSING`。

### `PUT /api/settings/bindings/:capability`

`capability` 为 `chat` | `image` | `video` | `video_understanding`。

```json
{ "providerId": 1, "modelId": "grok-imagine-image" }
```

`providerId` 可为 `null`，表示回退环境变量。  
图片/视频 `modelId` 可为任意非空字符串（例如 `grok-video-1.5`、`grok-imagine-image`）。

`video_understanding` 是「原生视频理解」专用绑定，**只在带视频的 vchat turn 上生效**，不会影响普通 chat 会话。它没有默认值也不参与初始化迁移：不显式绑定就一直回退到确定性抽帧（见「vchat」一节）。绑定后模型 ID 决定视频块方言：

| 模型 ID | 方言 | 说明 |
| --- | --- | --- |
| `mimo-*` | `mimo` | 小米 MiMo，视频块额外带 `fps: 2` 与 `media_resolution: "default"` |
| `MiniMax-M3*` | `minimax` | 只有 `MiniMax-M3.1-Flash-Preview` 与 `MiniMax-M3` 支持视频内容块 |
| 其他 | 不发视频块 | 直接回退抽帧，不会给不支持的模型发必然 400 的 payload |

`video_understanding` 的探测按 chat 语义走（它用的是 chat-completions 接口），不会被当成图片/视频生成去只做目录确认。

本机供应源的模型标记必须配对：`qwen-image-2.1-local` 只属于 `local://qwen-image-2.1`，仅支持图片能力。z-image 的约束同样保留：`z-image-local` 只属于 `local://z-image` 供应源。把 `z-image-local` 绑到线上供应源（或把线上模型绑到本机供应源）会返回 `400 MODEL_PROVIDER_MISMATCH`，错误文案会点名该供应源并要求填写它自己的模型 ID。原因是模型 ID 参与供应源家族判定，这种组合会让整条链路按本机推理路由，"换回线上源"看起来永远不生效。

### `POST /api/settings/bindings/:capability/test`

按能力探测：

1. 拉取模型列表并按能力过滤
2. Chat：列出后对目录内 Chat 模型做轻量连通（并行，最多 24 个），按该供应源的 `chatEndpoint` 发请求
3. 图片/视频：确认模型在目录中（不发起付费生成）

请求体可附带 `onlyModel: true`，此时第 2 步只测 `modelId` 指定的那一个模型（设置页「测试当前模型」按钮）。适合精确回答"我要用的这个模型到底通不通"，避免单个模型的失败埋在一整列目录结果里；返回的 `diagnostics.modelTests` 因此只有一行，`probe.message` 也是「当前模型 X 可连通 / 不可连通：<原因>」。

聚焦模式与拉取模型列表**互不依赖**：列表读不到（健康检查路径写错、网关没有 `/v1/models`）不再让单模型测试失败，仍会照常发那一个请求；反过来，聚焦运行也不会写入供应源的探测缓存（`last_probe_*` / `last_models_json`）和共享健康缓存，避免用一次窄查询覆盖掉整目录结果与推荐模型。目录能读到时仍会随响应返回，供设置页展示。

### `POST /api/providers/:id/test` / `POST /api/providers/test`

仍可用于对单个供应源或草稿凭据做探测；可附带 `capability`、`modelId`。

## Provider 适配（本机 z-image）

设置页「添加供应源」可点「本机 z-image 预置」。该供应源使用 `local://z-image`，不需要 API Key，图片能力模型固定填写 `z-image-local`。后端直接调用 `E:\waterfish\scripts\zimage_runner.py`，复用 `E:\ComfyUI_windows_portable` 的内置 Python、z-image GGUF、Qwen3 文本编码器、VAE 与 ComfyUI-GGUF 节点；不会启动 ComfyUI HTTP 服务，也不会把图片请求发往网络。

本机供应源只支持文生图，按比例使用严格小于 1,024,576 总像素的 16 倍数尺寸：16:9 为最大档 1280×720（921,600 像素），9:16 为 720×1280，1:1 为 1008×1008，4:3/3:4 为 1152×864/864×1152，3:2/2:3 为 1200×800/800×1200。`n>1` 时串行生成。图片编辑、视频和 Chat 绑定到该供应源会被明确拒绝；缺失本地资源时，设置页探测会显示具体缺失文件。可通过 `WATERFISH_COMFY_ROOT`、`WATERFISH_PYTHON_PATH`、`WATERFISH_ZIMAGE_RUNNER` 覆盖默认路径。worker 默认 10 分钟总超时、连续 2 分钟无事件超时；如机器较慢可用 `WATERFISH_ZIMAGE_TIMEOUT_MS` 和 `WATERFISH_ZIMAGE_IDLE_TIMEOUT_MS` 调整，超时会自动停止当前 worker 并把任务标记为失败。

当前 `E:\ComfyUI_windows_portable\python_embeded` 已核对为 Python 3.13 + PyTorch 2.9.1/cu130，需使用 `xformers 0.0.33.post2` 和 `triton-windows 3.8.0.post28`。xformers 的 C++/CUDA 扩展及 Triton 必须通过实际 import 验证，不能只看 pip 的安装元数据。

本机 z-image 图片还支持在生成请求中传入模型 LoRA（只作用于 UNet，不传给 CLIP）：

```json
{
  "prompt": "a 1970s horror movie still",
  "loras": [
    { "path": "E:\\ComfyUI_windows_portable\\loras\\70sHorrorZBase.safetensors", "strength": 0.65 },
    { "path": "E:\\ComfyUI_windows_portable\\loras\\90sIndieZBase.safetensors", "strength": 0.35 }
  ]
}
```

`loras` 最多 8 项，权重范围为 `-100..100`，支持 `.safetensors`、`.pt`、`.ckpt`。前端在本机 z-image 图片绑定下显示文件选择器和权重输入；后端实际需要的是运行 GrokMaker 的机器上的绝对路径。普通 Chrome/Edge 会出于安全原因隐藏绝对路径（只提供 `C:\\fakepath`），此时请在同一行粘贴绝对路径，或使用能提供 `File.path` 的桌面壳。非 `local-z-image` 图片供应源携带 `loras` 会返回 `400 LOCAL_Z_IMAGE_LORA_ONLY`。

## Provider 适配（本机 Qwen Image 2.1）

设置页「添加供应源」提供「本机 Qwen Image 2.1」预置：Base URL 为 `local://qwen-image-2.1`，无需 Key，图片模型固定为 `qwen-image-2.1-local`。该模型与供应源必须配对，且只允许绑定图片能力；不匹配返回 `400 MODEL_PROVIDER_MISMATCH`，绑定其他能力返回 `400 LOCAL_QWEN_IMAGE_ONLY`。

后端将 `qwen21_00007_` 的图转换成 ComfyUI API 图，向已运行的 ComfyUI 提交 `/prompt`，轮询该任务的 `/history/:prompt_id`，再通过 `/view` 获取 PNG 并复用 GrokMaker 本地媒体落盘。默认 ComfyUI 地址为 `http://127.0.0.1:8188`，可用服务端环境变量 `QWEN_IMAGE_COMFY_URL` 覆盖；`local://` 是 GrokMaker 的供应源标记。不会自动启动 ComfyUI。

保留工作流的主模型 `qwen_image_2.1_turbo_Q6_K.gguf`、编码器 `qwen3vl_8b_heretic-Q6_K.gguf`（类型 `qwen_image`）、VAE `qwen_image_2.1_vae_bf16.safetensors`、LoRA `qwen21\\qwen_image_2.1_turbo_lora_avg_rank_178_bf16.safetensors`（权重 0.05），以及 TE-Speed 的 default / te_predictor 模式。`reuse_threshold` 当前为 `0.03`（从原工作流的 `0.06` 减半），其余 TE-Speed 参数沿用原工作流。采样固定 8 步、CFG 1、Euler/simple、denoise 1；每张独立随机 seed，提示词由用户输入覆盖，负面提示词沿用原工作流。资源探测通过 `/object_info` 检查节点和模型选项，不执行图片生成。

当前仅支持文生图；编辑任务记录后失败为 `LOCAL_QWEN_IMAGE_EDIT_UNSUPPORTED`，不提交 ComfyUI。自定义 `loras` 仍只供 z-image 使用，Qwen 使用上述固定工作流 LoRA。`n>1` 顺序提交；比例尺寸为 16:9=1280×720、9:16=720×1280、1:1=1024×1024、4:3=1152×864、3:4=864×1152、3:2=1248×832、2:3=832×1248，未指定使用原工作流 3:2；不使用 `resolution` 放大。每张最多等待 40 分钟，每次 HTTP 请求最多 20 秒。整次生成等待超时记录为 `LOCAL_QWEN_GENERATION_TIMEOUT`，提示中保留 ComfyUI 任务 ID（若已提交），提醒先检查队列并避免重复提交。超时会标记 GrokMaker 任务失败，ComfyUI 已接收的任务需在 ComfyUI 中管理，不调用全局 interrupt 影响其他任务。界面进度显示等待和保存阶段，不虚构采样步进度。

## Provider 适配（OpenRouter 图片）

设置页「添加供应源」可点「OpenRouter 图片预置」，Base URL 为
`https://openrouter.ai/api`，模型目录路径为 `/v1/images/models`。粘贴 OpenRouter
API Key 后，在「图片」能力绑定里选择模型（例如 `openai/gpt-image-1`、
`bytedance-seed/seedream-4.5` 或 `google/gemini-2.5-flash-image`）。后端按官方
Image API 调用 `POST /v1/images`，请求发送 `model`、`prompt`、`n`、
`resolution`、`aspect_ratio`（`1k/2k/4k` 会规范化为官方大小写枚举）；编辑时将本地参考图转换为
`input_references: [{ type: "image_url", image_url: { url } }]`。OpenRouter 返回的
`data[].b64_json`（以及可选 `media_type`）会直接转换为本地媒体资源，不要求上游
提供可下载 URL。模型探测会读取 `architecture.output_modalities`，因此即使模型 ID
不含 `image` 关键字也能正确归类。

OpenRouter 图片请求支持的具体参数随模型和 provider endpoint 变化；请以官方
[Image Generation 文档](https://openrouter.ai/docs/guides/overview/multimodal/image-generation)
和模型 endpoint 能力为准。该 provider 仅接入图片能力，视频仍需绑定其他供应源。

## Provider 适配（OpenAI 图片 / gpt-image，如 pptoken 的 `gpt-image-2`）

绑定到 OpenAI 系图片模型（模型 ID 以 `gpt-image` 或 `chatgpt-image` 开头，例如
`gpt-image-2`、`gpt-image-2.5-flare`）时，后端自动切到 OpenAI Images 合同，不再发 xAI 的
`resolution`/`aspect_ratio`（那套参数会被上游静默忽略，出来永远是默认尺寸）：

| 能力 | 差异 |
|---|---|
| 文生图 | `POST /v1/images/generations`，请求体只有 `model`、`prompt`、`n`、`size`、`quality: "high"`、`output_format: "png"`。档位 `1k/2k/4k` + `aspect_ratio` 映射成 `size`（也接受显式 `WxH`）。**不传 `response_format`**：默认就是内联 `b64_json` |
| 图生图 | `POST /v1/images/edits`，按官方合同发 `multipart/form-data`（`image` 文件字段 + `model`/`prompt`/`n`/`size`/`quality`/`output_format`）；本地 `/media/*` 素材先还原成字节再上传 |

`size` 按 pptoken 帮助页（[gpt-image-2 生成 4K 图片](https://www.pptoken.cc/pphelp/#gpt-image-2-4k)）的 4K 尺寸约束计算：
长边 ≤ 3840、宽高都是 16 的倍数、长宽比 ≤ 3:1、总像素在 655,360–8,294,400 之间。
档位总像素目标为 `1k` = 1024²、`2k` = 2048²、`4k` = 8,294,400（16:9 恰好 3840×2160）。
`aspect_ratio: "auto"` 按 1:1 处理（OpenAI 没有 auto 尺寸），缺档位按 `1k`；非法档位
（例如把视频的 `720p` 混进来）返回 `400 OPENAI_IMAGE_RESOLUTION_UNSUPPORTED`，
非法尺寸返回 `400 OPENAI_IMAGE_SIZE_INVALID`，长宽比超限返回
`400 OPENAI_IMAGE_RATIO_UNSUPPORTED`。生成栏只在这个家族下多出 `4k` 档位。

为什么必须走 base64：中转站把 `url` 响应回成自家/上游 CDN 地址时本机取不回来——实测
pptoken 的 `gpt-image-2` 返回 `api.funai.works/v1/images/content/...` 直连 401、换回供应源域名
404；`grok-imagine-image` 返回的 `imgen.x.ai` 地址在当前网络直接连不通。走 `b64_json`
后图片由服务端解码落盘到 `media/`，不依赖任何外部 CDN。

`meta.upstream_request` 照旧落 `base_url` + `model` + provider；上游响应只把
`created` / `usage` / `image_count` 这类记账字段并进 `meta_json`，`data[]`（图片本体）不入库——
这条对 b64 家族尤其重要：一张 4K 图的 `b64_json` 有 12 MB，铺进 meta 就是把库重新撑回 GB 级。

## Provider 适配（agnes-ai）

GrokMaker 内置 Provider 家族适配层（`server/adapters.ts`）。当供应源的 Base URL 含
`agnes-ai.com`，或绑定的模型 ID 以 `agnes-` 开头时，生成请求自动按 agnes-ai 方言转换：

| 能力 | agnes-ai 模型 | 差异 |
|---|---|---|
| 图片 | `agnes-image-2.1-flash` | 同步接口，**无 `n` 参数**（一次一张，`n>1` 时后端串行请求并合并）；`resolution` → `size`（`1k`→`1K`）；`aspect_ratio` → `ratio`（`auto` 省略）；`response_format` 移到 `extra_body.response_format`；图生图参考图放 `extra_body.image[]`（本地 `/media/*` 自动转 base64 data URI） |
| 视频 | `agnes-video-v2.0` | 异步任务创建走 `POST /v1/videos`（返回 `task_id`，存为 `request_id`，轮询沿用兼容路径 `GET /v1/videos/{task_id}`）；`aspect_ratio` + `resolution` 映射为 `width`/`height`（默认 16:9 → 1152×768，按 480p/720p/1080p 缩放）；`duration` 换算 `num_frames`（24fps，≤441 且取 `8n+1`）；图生视频 `image` 传字符串 URL/data URI；轮询结果 `completed → done`、文件地址取 `metadata.url`、时长取 `seconds` |

不支持事项：

- agnes-ai 未文档化视频编辑接口，绑定 agnes 模型发起视频编辑（`video_url`）时返回
  `400 PROVIDER_VIDEO_EDIT_UNSUPPORTED`。
- agnes-ai 未文档化 `/v1/models` 模型列表接口。健康探测改为「可达性探测」（任何 HTTP 响应
  均视为可达）；设置页探测失败时自动回退内置模型目录（`agnes-image-2.1-flash`、
  `agnes-video-v2.0`），仍可正常绑定。
- agnes-ai 无 Chat 能力：提示词优化会回退为原始提示词。

配置示例：设置页「添加供应源」可点「Agnes-ai 预置」自动填入
`https://apihub.agnes-ai.com`，粘贴 API Key 后，在图片/视频能力绑定里选择对应模型即可。

## Provider 适配（AutoDL.Art MiniMax H3）

设置页「添加供应源」可点「AutoDL.Art 预置」，Base URL 为 `https://autodl.art`，模型列表路径为 `/docs/comfyui_api/`。粘贴在 AutoDL「令牌管理」中创建的 **ComfyUI 分组 Token**，再把视频能力绑定到任一内置 H3 工作流。后端按本次输入选择真实工作流：

| 模式 | 工作流 ID | 请求差异 |
|---|---|---|
| 文生视频 | `minimax_h3_lightx2v_no_pic` | `prompt`、1–15 秒 `duration`、480p/768p 横竖；文生额外支持 1:1 |
| 首尾帧 | `minimax_h3_lightx2v` | 同时必传 `first_frame`、`last_frame`；不支持 1:1 |
| 多图多音频 | `minimax_h3_image_audio_to_video_v2_15s` | `ref_image_0..8`（最多 9 张）、`ref_audio_0..2`（最多 3 个）、可选整数 `seed`，1–15 秒；不支持 1:1 |
| 多图多音频（画质增强） | `minimax_h3_803` | 同上；`resolution` 是带像素尺寸的枚举（480p/768p/1088p/1440p，仅横竖），另有 `mode`（高速/高质，默认高质）；不支持 1:1 |
| 多图多音频（超清画质） | `minimax_h3_zm_u30` | 同 u24 契约；`resolution` 枚举为 480p/768p/960p 横竖，支持整数 `seed`；不支持 1:1 |
| 多图多音频（影视画质） | `minimax_h3_zm_nono` | 同上，但 `input_rules` **没有 `seed`**：种子由工作流内部决定，后端因此不发送 `seed`；参考音频只收 mp3/wav，不收 flac |
| 多图多音频（动作优化 INT8） | `minimax_h3_adl_int8_action` | 标准多图多音频契约；`resolution` 为 480p / 768p 横竖与 1:1，支持整数 `seed`；`prompt` 上限 15000（其余 H3 工作流为 20000）；见下节 |
| 角色替换（动迁） | `minimax_h3_zm_titi` | 一张角色图 + 一段引导视频：`ref_image`、`ref_video` 必传，5–25 秒整数 `duration`（默认 10），`resolution` 只有 `768p竖` / `768p横`，`prompt` 选填；见下节 |
| 多角色替换（动迁） | `minimax_h3_zm_titim` | 最多 9 张角色图 `ref_image_0..8` + 一段引导视频：`ref_video` 必传，可选英文 `video_subject_to_replace`（默认 `person`），5–25 秒，`resolution` 只有 `768p竖` / `768p横`；见下节 |

共同合同：

- 原始 Token 鉴权：`Authorization: <Token>`（不加 `Bearer`）。
- 多图多音频任务由后端在每次实际提交时生成新的合法随机 `seed`（满足官方 `1..999999999999999` 约束），客户端旧值不会复用；实际值同时写入 asset `input_json` 便于追溯。
- AutoDL 即使以 HTTP 200 返回业务失败，后端也会检查 `code`；`code != Success` 时透出经清洗的 `msg`，不会再误报为“上游未返回视频任务 ID”。
- 提交返回 `data.task_id`，资产级保存为 `request_id`。
- 查询统一走 `GET /api/v1/comfyui/comfyui_workflow/result/{task_id}`。
- `SUCCESS` 或 `completed` 归一化为完成，立即下载短期 `results[].url`。
- 终态以 `data.status` 为准，`code` 不能作为依据：取消任务同样返回 `code: "Success"`、`msg: "抱歉，任务已取消，结果未生成…"`，只有 `data.status: "CANCEL"` 才说明它已经结束。`CANCEL`/`CANCELED`/`CANCELLED`/`STOPPED`/`ABORTED`/`TERMINATED`/`INTERRUPTED` 归一化为失败并写 `AUTODL_TASK_CANCELLED`，失败原因取上游 `msg`；`QUEUED`/`RUNNING`/`PENDING`/`PROCESSING`/`IN_PROGRESS` 等中间态才继续轮询；其余非空但没见过的状态按失败收口并写 `AUTODL_TASK_STATUS_UNRECOGNIZED`（错误文案带上游原值），不再静默轮询到超时后把任务永远留在「进行中」。没有 `data.status` 字段时维持原行为，继续等待上游给出终态。见 #750。
- `minimax_h3_803` 与 `minimax_h3_zm_u24` 不是同一张画面：803 的 768p 枚举写作 `768*1376`（u24 实际输出 768×1344），并支持 1088p / 1440p。803 的 `mode` 是它自己的内部开关（不传时默认「高质模式」），**不等于独立的「高速版」工作流 `minimax_h3_zm_u08`**；当前 GrokMaker 不发送 `mode`，803 只按高质提交。生成栏仍只提供 480p / 768p 两档，1088p / 1440p 需直接调接口。
- AutoDL 没有 OpenAI `/v1/models`；探测使用可达性检查和内置工作流目录，不触发付费生成。
- **`prompt` 上限按工作流取真值**：动作优化版 `minimax_h3_adl_int8_action` 的 `input_rules` 是 `max_length: 15000`，其余 H3 工作流（nono / u30 / u24 / u08 / 803 / 15s / lightx2v / lightx2v_no_pic）是 20000（实测 `GET /api/v1/comfyui/workflows/{uuid}`）。超限时上游拒收并回 `参数: prompt 的长度: N 大于最大长度 …`，后端因此在提交前按本次选中的工作流本地拦截，返回 400 `AUTODL_PROMPT_TOO_LONG` 并写明上限、当前字数与超出字数（角色替换 TiTi / TiTiM 的独立上限仍是 2048 字符，见下节）。上游 chat 若把思考写进正文，思考会先被摘掉再提交，见 architecture.md「上游 Chat 观察窗与流式链路」。
- 首帧、尾帧、`ref_image_0..8` 和 `ref_audio_0..2` 均可直接使用 HTTP(S) URL 或 base64 data URI。
- **`ref_audio_N` 只接受 MP3 / WAV / FLAC**（官方 `input_rules` 的 `accept_types`）。人物原型里的 MP4 声音样本（带画面的视频）在发送前由后端用 ffmpeg 抽出第一条音轨并转成 48 kHz 双声道 PCM WAV（`REFERENCE_AUDIO_*` 错误码），原始 MP4 不删除、人物快照仍保存原地址；无音轨、解码失败或转换后超过 `MAX_UPLOAD_BYTES` 会在调用上游前报错。见 #408。
- 本地 `/media/*` 图片和音频由后端转换成对应 MIME 的 data URI 后提交，不依赖公网 `PUBLIC_BASE_URL`；`/media/refs/<sha256>.<ext>` 这类子目录路径同样被接受。
- 单项素材受 `MAX_UPLOAD_BYTES` 限制；整个 JSON 请求体受 `MAX_JSON_BODY_BYTES` 限制。
- 新建视频时，在“多图音频”模式可直接选择一个本地视频；前端通过临时 Object URL 解码，按视频长度抽取 3–9 个均匀时间点并合成一张带格号和时间戳的宫格参考图。详情页选中已有视频时，也可明确选择“提取画面参考”（默认）或“复用原素材”，并生成首尾帧或同样的宫格图。合成图只占一个 `ref_image` 槽位，并以 `mode=generate` 提交；原视频只作为浏览器抽帧来源，不会作为 `video_url` 发送给 AutoDL。跨域远程视频若禁止 Canvas 读取，或本地视频无法解码，会显示明确错误并允许重新选择。

### 角色替换（TiTi，`minimax_h3_zm_titi`）

「H3 全自动角色动迁替换」：把引导视频里的一个角色换成角色参考图里的人，**保留原片的运镜、动作、口型与声音**。它是本仓库唯一支持 `mode=edit` 的 AutoDL 工作流，其余 AutoDL 工作流仍返回 `PROVIDER_VIDEO_EDIT_UNSUPPORTED`。

- 提交路径是 camel-case 的 `/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_TiTi`（工作流目录 ID 仍是小写 `minimax_h3_zm_titi`）。
- 请求体只有 `ref_image`、`ref_video`、`duration`、`resolution` 和可选 `prompt` 五个字段：`{ "duration": 12, "ref_image": "...", "ref_video": "...", "resolution": "768p竖", "prompt": "保留手里的话筒" }`。
- `ref_image`：JPG / PNG / WebP，1 张；`/media/*` 与 base64 由后端转换成 data URI，不依赖公网入口。
- `ref_video`：MP4 / WebM，最长 25 秒。公网 HTTP(S) 直链直接透传；本地 `/media/*` 先探测容器与时长，再上传七牛临时对象并把签名地址传给上游（与 GoAnyAI 参考视频同一条通道），临时对象标识写入 `meta.autodl_temp_video`，任务终态或提交失败后删除，失败记 `temp_reference_cleanup_error`。本机与内网地址在上游前返回 `400 AUTODL_TITI_VIDEO_NOT_PUBLIC`。
- `duration`：5–25 的整数，默认 10；越界返回 `AUTODL_TITI_DURATION_INVALID`。
- `resolution`：只接受 `768p竖` / `768p横`，由提交时的横竖比例决定，1:1 返回 `AUTODL_RATIO_UNSUPPORTED`；成片按**引导视频**的比例裁剪，所以前端会用引导视频而不是角色图的宽高来定比例。
- `prompt` 选填，≤2048 字。官方明确要求自然描述、**不要**写 H3 的六段式结构（写了反而更差），因此该工作流跳过提示词优化（`optimize_prompt` 不生效）。
- 缺少角色图返回 `AUTODL_TITI_IMAGE_REQUIRED`；缺少引导视频返回 `AUTODL_TITI_VIDEO_REQUIRED`；同时带 `last_frame_url` 或额外参考图/音频返回 `AUTODL_TITI_INPUT_CONFLICT`。
- 计费：¥0.100/秒（08:00–24:00），¥0.090/秒（00:00–08:00）；5 秒约 ¥0.45–0.50，25 秒约 ¥2.25–2.50。

### 多角色替换（TiTiM，`minimax_h3_zm_titim`）

「H3 全自动多角色动迁替换」：引导视频里有几个角色，就按顺序给几张角色图，一次全换掉，**运镜、动作、口型与声音仍由引导视频决定**。契约与 TiTi 同源，差别只在角色图数量、编号方式和多一个检测类型。

- 提交路径 `/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_titim`；大小写不敏感（`minimax_h3_zm_TiTiM` 同样可用），文档按小写写。
- 请求体：`{ "duration": 8, "ref_video": "...", "ref_image_0": "...", "ref_image_1": "...", "ref_image_2": "...", "resolution": "768p竖", "video_subject_to_replace": "dog, cat" }`。`ref_image_0` 必传，`ref_image_1..8` 选填。
- 角色图最多 9 张（`ref_image_0` … `ref_image_8`，JPG / PNG / WebP），按**从左到右**的顺序对应引导视频里的角色；多给的图会被上游忽略，少给只替换主体 / 中间的几个角色。超过 9 张在本地就返回 `400 AUTODL_TITIM_IMAGE_LIMIT`，不触达上游。
- `video_subject_to_replace`：可选英文检测类型，默认 `person`。官方要求必须英文、多个用英文逗号隔开（如 `person, cell phone`、`dog, cat`），中文或全角字符返回 `400 AUTODL_TITIM_SUBJECT_INVALID`；服务端只做去空白与长度（≤300 字符）护栏，类别词表由官方页面维护。
- `duration` / `resolution` / `prompt` / 引导视频发布规则与 TiTi 完全一致（5–25 秒整数、只有 `768p竖` / `768p横`、`prompt` ≤2048 且跳过 H3 优化、本地视频走七牛临时对象并在终态清理）。
- 缺少角色图返回 `AUTODL_TITIM_IMAGE_REQUIRED`；带 `last_frame_url` 或参考音频返回 `AUTODL_TITIM_INPUT_CONFLICT`；缺引导视频仍复用 `AUTODL_TITI_VIDEO_REQUIRED`。
- 计费：¥0.110/秒（08:00–24:00），¥0.100/秒（00:00–08:00）；5 秒约 ¥0.50–0.55，25 秒约 ¥2.50–2.75。

### 动作优化版（`minimax_h3_adl_int8_action`）

「H3极速生视频(动作优化版)」：官方 INT8 非剪枝版权重，面向打斗、舞蹈、奔跑、翻滚等大动作镜头。它在提交形态上就是标准多图多音频工作流（`mode=generate`），不是编辑型工作流。

- 提交路径 `/api/v1/comfyui/comfyui_workflow/minimax_h3_adl_int8_action`；查询与下载规则同其余 AutoDL 工作流。
- 请求体：`prompt`（必填，1–15000 字）、`duration`（1–15 秒整数，默认 5）、`resolution`（`480p竖/横/(1:1)` 或 `768p竖/横/(1:1)`，默认 `768p竖`）、`ref_image_0..8`（最多 9 张，`ref_image_0` 必填）、`ref_audio_0..2`（最多 3 段，MP3 / WAV / FLAC）、可选整数 `seed`（0–999999999999999，后端每次提交自动生成新种子并写入资产输入快照）。
- 纯文本提示词没有参考图时，`ref_image_0` 用 AutoDL 官方 blank PNG 占位（与其他多图工作流一致），因此文生也能走这条工作流。
- **支持 1:1 方形**：480p 与 768p 都提供 1:1 枚举，生成栏会显示「1:1 正方形」；1088p / 1440p 只属于 803，仍会被钳回 768p。
- **提示词上限 15000**（不是 20000）：由 `server/adapters.ts` 按本次选中的工作流判定，超限在提交前返回 400 `AUTODL_PROMPT_TOO_LONG`。
- 与其余多图工作流一样，开启优化时提示词会经 H3 优化链改写后再提交；`optimize_prompt: false` 时按原文提交。`mode=edit` 仍返回 `PROVIDER_VIDEO_EDIT_UNSUPPORTED`。
- 生成栏「模型」下拉里显示为「动作优化 INT8」；设置页的 AutoDL 模型目录也已包含该工作流。

## Provider 适配（MiniMax 官方 H3）

设置页「添加供应源」可点「MiniMax 官方 H3 预置」，Base URL 默认 `https://api.minimax.cn`（国际站改为 `https://api.minimaxi.com`，同一个 Key 两边都通）。鉴权是标准 `Authorization: Bearer <API Key>`。官方没有 OpenAI 兼容的 `/v1/models`，因此供应商体检走可达性检查，模型目录用内置的 `MiniMax-H3`、`MiniMax-H3-Max`。

| 能力 | 上游合同 |
|---|---|
| 视频生成 | `POST /v2/video_generation` → `task_id`，`GET /v2/query/video_generation/{task_id}` 轮询，`task.status=succeeded` 后从 `task.content.url` 下载 |
| 官网提升 2K | `POST /v2/video_regeneration`（768P → 2K），复用同一个查询接口，`task_type=regeneration`；见下文「`POST /api/generations/:id/video-regeneration`」 |

生成请求体是官方多模态 `content` 数组：

- 必带一个非空 `text`（≤7000 字符）。`MiniMax-H3` 支持 768P / 2K、4–15 秒；`MiniMax-H3-Max` 支持 480P / 768P、5–15 秒，不接受 2K 与 4 秒。
- 文生视频必须显式给 `ratio` 且不能是 `adaptive`，可用 `21:9`/`16:9`/`4:3`/`1:1`/`3:4`/`9:16`；`2:3` 映射为 `3:4`、`3:2` 映射为 `4:3`。
- 首帧 / 尾帧走 `role=first_frame` / `last_frame`，此时 `ratio` 恒为 `adaptive`；尾帧必须与首帧成对。
- 多模态参考走 `role=reference_image`（≤9）/ `reference_audio`（≤3），`ratio` 缺省为 `adaptive`。
- 首尾帧与多模态参考互斥（`MINIMAX_VIDEO_INPUT_CONFLICT`）。
- 官方没有视频编辑接口，`video_url` / `mode=edit` 返回 `PROVIDER_VIDEO_EDIT_UNSUPPORTED`。
- JSON 请求体上限 64MB；本地 `/media/*` 素材由后端还原成 data URI 后提交，官方拿不到 localhost。

「官网提升 2K 画质」固定使用 `MINIMAX_H3_CONTEXT_*` 这一套官方凭据（与 H3 提示词优化同一个账号、同一个域名），**与设置页的视频能力绑定无关**：源视频本来就是 AutoDL 等别的供应源生成的。`MINIMAX_H3_REGENERATION_URL` 可覆盖再生成端点，缺省跟随 `MINIMAX_H3_CONTEXT_CREATE_URL` 的域名。

## Provider 适配（apiaw / Wan3 `w3.0-video`）

设置页「添加供应源」填 apiaw 的中转地址（`https://newapi.apiaw.com` 或 `https://api.apiaw.com`），
粘贴 API Key 后把**视频**能力绑定到 `w3.0-video`。家族判定：Base URL 含 `apiaw.com`，或绑定的
模型 ID 以 `w3.0-video` 开头（同厂换过域名，模型名本身就足以判定）。

| 步骤 | 上游合同 |
|---|---|
| 创建 | `POST /v1/videos`，`Authorization: Bearer <API Key>` → `{ id, task_id }`，两者同值，`task_id` 存为 asset 的 `request_id` |
| 轮询 | `GET /v1/videos/{task_id}`；`queued`/`pending` → `queued`，`in_progress`/`processing`/`running` → `in_progress`，`completed`/`succeeded`/`success` → `done`，`failed`/`error`/`cancelled` → `failed`（`APIAW_TASK_FAILED`，带上游原因） |
| 下载 | `GET /v1/videos/{task_id}/content`，同样要 Bearer；完成的响应常常只给这个相对地址，由 `providerMediaFallback` 补上供应源 Base URL 和鉴权头 |

请求体字段：`model`、`prompt`、`seconds`（字符串）、`duration`（同一数值的整数）、`aspect_ratio`、
`resolution`、`images`、`videos`、`audios`、`metadata.mode`。三个模式互斥，由本次输入推断：

| 模式 | 触发条件 | `images` / `audios` |
|---|---|---|
| `text` | 没有任何参考素材 | `[]` / `[]` |
| `keyframe` | 只给了首帧和/或尾帧 | 首帧、尾帧按序放在 `images` / `[]` |
| `reference` | 只给了参考图/参考音频 | 参考图 ≤10 张 / 参考音频 ≤5 个 |

档位与错误码：

- `duration` 是 **2–30 秒**的整数（缺省 5），越界返回 `400 APIAW_DURATION_INVALID`。
- `resolution` 只认 **480p / 720p / 1080p**（缺省 720p），AutoDL/MiniMax 的 `768p`、`2k` 与 `4k`
  返回 `400 APIAW_RESOLUTION_UNSUPPORTED`，不静默改档。
- `aspect_ratio` 只认 **16:9 / 4:3 / 1:1 / 3:4 / 9:16**（缺省 16:9）；`2:3`、`3:2` 返回
  `400 APIAW_RATIO_UNSUPPORTED`（不同于 MiniMax 的邻近映射）。
- 首尾帧与参考素材同时提交返回 `400 APIAW_VIDEO_INPUT_CONFLICT`；参考图/音频超限返回
  `400 APIAW_REFERENCE_IMAGE_LIMIT` / `400 APIAW_REFERENCE_AUDIO_LIMIT`；空提示词返回
  `400 PROMPT_REQUIRED`。这些都发生在出站之前，不会产生费用。

已实测（2026-10-06，真实付费任务 `task_trfXVD8h8R0olPq2rmOynRYcBColfNvv`，5 秒 / 480p）与文档
不一致、但已按实测实现的两点：

- **本地素材用 data URI 是可行的**。文档要求 `images`/`audios` 是公网 http(s) 地址，实测
  850 KB 的 base64 data URI 被正常接受，因此本机不需要公网隧道，`/media/*` 与 `refs/` 下的文件
  照旧由后端还原成 data URI 出站（与 AutoDL/MiniMax 同一条链路）。
- **`generate_audio` 不传**。文档默认 `true`，本机没有对应开关；实测显式传 `false` 仍返回非静音
  音轨（AAC，`mean_volume: -18.4 dB`），所以不传该字段，避免记录与事实不符。

其它行为：

- 参考音频只收 **MP3 / WAV**（MP4 会先由 ffmpeg 抽出音轨转 WAV）；FLAC 等格式在出站前返回
  `APIAW_AUDIO_FORMAT_UNSUPPORTED`。素材是在后台任务里还原的，所以这类错误表现为「任务失败」
  而不是同步 400——但同样发生在任何上游调用之前。
- `duration_sec` 优先取上游 `metadata.duration`（或顶层 `duration`）；上游不给（实测完成的响应
  通常不给）时保留请求时长，不用编造的测量值。
- 提示词里的素材引用要写在句子里（`图片1`、`音频1`），文档明确反对只在结尾堆编号；GrokMaker
  不替用户改写提示词。参考模式建议在创作栏关掉「提示词优化」，避免改写打乱编号与措辞。
- 绑定 Wan3 时发起视频编辑（`video_url` / `mode=edit`）返回 `400 PROVIDER_VIDEO_EDIT_UNSUPPORTED`；
  官网 2K 再生成只认 MiniMax H3 源视频，Wan3 产物会被 `MINIMAX_REGENERATION_SOURCE_UNSUPPORTED` 拒绝。
- 人物原型（`character_ids`）暂不支持 Wan3：`compileCharacterReferences` 生成的是 H3 的
  `<Picture N>`/`<Audio N>` 措辞，与 Wan3 的 `图片N` 合同不匹配，宁可显式报错也不发一份注定失败的请求。
- 长视频（`LongVideoView`）的 768p 档位不适用于 Wan3，会以
  `APIAW_RESOLUTION_UNSUPPORTED` 明确失败，静默降级不在本版范围内。

## 历史记录

### `GET /api/generations`

查询参数：

| 参数 | 说明 |
|---|---|
| `page` | 页码，默认 1 |
| `page_size` | 每页数量，默认 20，不超过 `MAX_PAGE_SIZE` |
| `type` | `image` / `video` |
| `status` | `processing` / `completed` / `failed` |
| `query` | 搜索 generation 或资源提示词，最长 120 字符 |
| `archived` | `true` 时只返回归档记录 |

响应包含 `items` 和 `pagination`（`page`、`pageSize`、`total`、`totalPages`、`hasMore`）。列表里的记录是**精简载荷**（`payload: "slim"`）：asset 的 `input_json` 为 `null`，generation 的 `meta_json` 只保留 UI 需要的小字段，内联 base64 data URI（`reference_image_urls`、`reference_audio_urls` 等）在 SQLite 内部就地剥离。重放/编辑所需的参考图只在详情载荷里。

列表过滤两类非创作产物（记录与素材照旧保留，按 id 仍可取）：长视频分段（`long_video_item_sources`，`parent_id<>generation_id`）与**人物库的建档/三视图生成**（`meta.character_profile_id` 存在）。归档视图 `?archived=true` 走同一套过滤。Agent 的 `list_generations` 工具同样过滤人物库生成。

列表查询只投影明确列出的列，`meta_json` 由 SQLite 的 JSON1 函数（`json_each`/`json_group_object`）重建：多兆的内联载荷**不会进入 Node 堆**。精简 `meta_json` 保留 `optimize_warning`、`original_prompt`、`mode`、`action`、`seed`、`aspect_ratio`、`resolution`、`duration`、`style_preset`、`directing_method_*`、`phase` 等标量，以及过滤掉 data URI 后的参考数组；JSON 布尔值仍是布尔值。新增 UI 依赖的 meta 字段时，要同步加入 `SLIM_META_SCALAR_KEYS`。

`result_url` 与 `local_path` 由服务端保证是本地文件/公开 URL：供应商直接返回 `data:`（本机 `z-image`、OpenRouter `b64_json`）时，后端先写盘再记录 URL，因此列表里不会再出现多兆的 base64。

### `GET /api/generations/:id`

查询参数：

| 参数 | 说明 |
|---|---|
| `include_inline` | 默认 `1`（完整载荷）。`0`/`false`/`no`/`off`/`slim` 返回精简载荷：`input_json` 为 `null`，`meta_json` 为精简投影。所有轮询都应传 `0`。 |

读取单条记录及其全部 `assets`，默认包含完整 `input_json` 与 `meta_json`（含内联参考图，`payload: "full"`）。每个 asset 都返回独立的 `status`、`phase` 和 `progress`：

- `phase` 用于表达该版本当前处于 `queued`、`generating`、`downloading`、`done` 或 `failed` 阶段。
- `progress` 为 0-100；只有上游能把进度归因到当前版本时才有独立百分比。一次 xAI 图片请求的 `n>1` 个版本共享一次上游响应，因此这类版本使用独立阶段而不伪造百分比。

> 完整载荷的体量取决于历史数据：迁移前参考库里单条记录实测 114 MB（`meta_json` 20 MB，单个 asset 的 `input_json` 最高 41 MB）。内联 base64 外移到 `media/refs/` 之后，同一批记录的最重一条完整详情为 0.04 MB。仍应只在用户真正打开记录时才请求完整载荷，轮询一律用 `include_inline=0`。

### `POST /api/generations/:id/refresh`

刷新异步视频状态。普通轮询不会自动重新下载失败资源。

```json
{ "waitUntilDone": false }
```

前端每 3 秒轮询一次该接口，因此它**默认返回精简载荷**（`payload: "slim"`），不会把内联参考图重新灌进堆。需要重新水合记录（拿回内联参考图用于重放/编辑）时显式传 `include_inline: true`；详情页的用户手动刷新走这条路径。

显式重新下载某个资源时必须传 `assetId`：

```json
{ "waitUntilDone": false, "assetId": 12 }
```

- 视频 asset 有自己的 `request_id` 时，只回源该 asset 对应的异步任务。
- 图片或旧数据没有 asset 级 `request_id` 时，只重试该 asset 保存的 `remote_url`。
- 不传 `assetId` 时轮询该 generation 下所有带 `request_id` 的 pending 视频；不扫描或重试失败资源。

响应额外字段：

- `recovery`: `"request_id"` | `"remote_url"`（仅显式重新下载时返回）
- `download_retry`: `{ recovered, attempted, errors }`（仅 remote_url 重试路径统计）

### `GET /api/assets/:assetId/poster`

视频资源的静态预览图，返回 `image/jpeg`，并带 `Cache-Control: public, max-age=31536000, immutable`。

- 首次请求用 `ffmpeg` 抽取一帧（跳过 0.5 秒处的淡入黑帧），缩放至最长边 640 px，缓存到 `media/previews/asset-<assetId>.jpg`；之后的请求直接返回该文件。
- 需要 asset 是 `kind='video'` 且已有本地文件（已下载完成）。本地文件缺失、asset 不是视频 → 404 `POSTER_UNAVAILABLE`；asset 不存在 → 404 `ASSET_NOT_FOUND`；ffmpeg 缺失或抽帧失败 → 500 `POSTER_FFMPEG_MISSING` / `POSTER_FFMPEG_FAILED`。
- 画廊用它替代 `<video>` 封面：每张卡片一个 `<img>`，浏览器按普通图片懒加载，不再为每张卡片保留媒体元素与解码器。删除 asset（含 `delete_media`）时预览图一并删除。
- 并发抽帧上限为 2，同一 asset 的并发请求共享同一次 ffmpeg 运行（首次打开画廊只生成视口内可见的卡片）。

### `PATCH /api/generations/:id`

归档或恢复：

```json
{ "archived": true }
```

- 恢复（`{"archived": false}`）后记录回到活跃画廊；前端详情页**留在原地**，用户可以直接接着生成或编辑（以前恢复会被弹回画廊，还要重新找到这条记录）。
- 归档**不是编辑锁**：详情页显示「已归档」状态条说明它不在画廊里，合成器照常可用。在归档记录上提交生成（带 `generation_id` 的 `POST /api/generate/image|video`）会由服务端自动恢复，不再返回 409 `GENERATION_ARCHIVED`（该错误码已从「继续生成」路径移除）。
- 归档视图 `GET /api/generations?archived=true` 按 `archived_at` 倒序返回：刚归档的记录排在最前面。

### `DELETE /api/generations/:id/assets/:assetId?delete_media=true`

只删除当前图片/视频资源（默认同时删本地文件）。

- 资源仍在 `pending` / 任务处理中时返回 `409 ASSET_BUSY`
- 若删除后该 generation 已无任何资源，**自动删除整条 generation**（含幂等映射）
- 响应：

```json
{
  "deleted": true,
  "assetId": 12,
  "generationId": 34,
  "generationDeleted": false,
  "deletedFiles": 1,
  "generation": { "...": "剩余资源时返回更新后的 generation" }
}
```

`generationDeleted=true` 时没有 `generation` 字段。

### `DELETE /api/generations/:id?delete_media=true`

删除整条任务、全部资源和幂等映射。`delete_media=true` 时同时删除本地媒体文件；处理中任务不能删除。

## 图推提示词

### `POST /api/storyboard/analyze`

把 1–12 张参考图交给当前 Chat 多模态模型，生成一份可用于视频生成的中文提示词。原来的创建剧情流程已替换，不再返回 `story_script`、`story_options` 或 `inferred_story`。仅调用 Chat，不生成媒体，不写入 `generations` 或 `media_assets`。

```json
{
  "image_urls": ["data:image/png;base64,..."],
  "source_prompt": "可选：按当前编辑正文同步镜头计划（1–12000字）",
  "theme": "可选创作方向，如产品广告、角色PV、无字UI动效",
  "instruction": "可选动作、视觉、声音、精确文字与禁止项，最多2000字",
  "duration_seconds": 15,
  "aspect_ratio": "16:9",
  "shot_count": "可选：不传则按目标时长自动定镜数"
}
```

`duration_seconds` 默认15，范围1–15整数秒；`aspect_ratio` 默认16:9，支持16:9、9:16、1:1、2:3、3:2、4:3、3:4。两者优先于自由文本中的冲突参数。

`shot_count` 不传时由 [shared/storyboard-pacing.ts](../shared/storyboard-pacing.ts) 按目标时长算出镜数：单镜至少约1.5秒，按平均3秒一镜给目标值（15秒为5镜、允许4–7镜，8秒为3镜，1秒只放1镜），提示词明确要求“不凑满上限”。传 1–12 的整数表示用户明确指定该镜数，服务端按其校验；越界或非整数在调用Chat前返回400。15秒固定切9镜（平均1.7秒一镜）是旧默认值，已移除。

传入 `source_prompt` 时进入同步模式：它是当前编辑正文的唯一创作依据，服务端只将其重新整理为视觉总述和镜头表，不新增事件，镜数以正文里的明确切点为准（最多12个），不按节奏预算收窄；空串、非字符串或超过12000字在调用Chat前返回400。参数无效在调用Chat前返回400。

响应：`title`、`logline`、`brief`、`prompt`、`duration_seconds`、`aspect_ratio`、`subject_locks`、`observed_facts`、`shots`、`continuity_notes`、`uncertainties`。每个 `shots[*]` 可带 `references`：`{image,role,use,avoid}`，其中 `image` 是本次请求的 1-based 图号，`role` 为 `identity`、`scene`、`palette`、`composition` 或 `motion`；`use` 和 `avoid` 明确本镜借用及不继承内容。`prompt`包含目标时长画幅、媒介/核心技法、主体锁定、视觉语言、分时段动作、声音与禁止项；参考图中无法确认的Logo、身份和文字不得编成事实。按图片与用户要求选择用途，不强制扩展冲突剧情。

服务端校验非空提示词、镜号连续、正时长和镜头总时长；总时长精确到0.1秒必须等于目标，错误返回502 `STORYBOARD_TIMELINE_INVALID`；缺少提示词返回502 `STORYBOARD_PROMPT_REQUIRED`；自动模式下镜数超过该时长可读范围返回502 `STORYBOARD_ANALYSIS_SHOTS_INVALID`。`timecode`由时长累加重算；镜头状态保留模型计划，以支持明确换场，同场景连续性由生成指令约束。模型分别输出视觉总述和结构化镜头动作，服务端将两者合为最终`prompt`：按校验后的时长逐段写入运镜、起始状态、具体动作、终态、声音和衔接，保证复制正文包含每段机制，不只返回风格概述。不会额外调用模型重写；创意质量、语义连贯与最终成片效果仍需实测。

桌面界面支持上传/粘贴、视觉技法、创作方向、创作要求、时长、画幅、镜头数，以及结果编辑、复制与填入。镜头数默认“自动（约N镜）”，按目标时长推算并写明区间与平均每镜秒数（15秒为“约5镜”、提示4–7镜）；只有用户主动选固定镜数时才按指定值下发。默认使用AE/MG图形包装底稿，可切换zine/halftone拼贴、TouchDesigner分形、C4D流体、UI/FUI、实拍手绘或按图片自动构思；底稿通过现有`theme`/`instruction`传入，不新增API字段，用户具体要求先写且优先，底稿只补充未说明处。结果区可编辑镜头计划、时长、起终状态、连续性、声音、衔接及逐镜参考分工；计划编辑会同步生成提示词。自由编辑正文后标记计划待同步，保留正文并禁用分镜图和计划编辑，点击“同步镜头计划”后才恢复。填入同步视频类型、时长、画幅并关闭自动优化；参考图需在生成区另行选择。生成失败保留输入和已有结果供重试，生成期间禁用输入、清除和移除。辅助区显示主体锁定、时间轴、事实、不确定项和当前计划状态。

### `POST /api/storyboard/video/analyze`

视频复刻工作台的第一阶段。它只观察选定原片区间并返回可核对的动作理解，不生成图片或视频。`video_url` 必须是已上传的本机 `/media/...` 地址；原片区间为 4–15 秒，超长视频不会静默截断。`image_urls` 是可选外观参考图（最多 8 张），每张必须在 `bindings` 中指定为 `actor_a`、`actor_b`、`scene` 或 `style`。

```json
{
  "video_url": "/media/refs/<sha256>.mp4",
  "start_seconds": 2.0,
  "end_seconds": 10.0,
  "duration_seconds": 8,
  "aspect_ratio": "16:9",
  "image_urls": ["data:image/png;base64,..."],
  "bindings": [{"image": 1, "target": "actor_a"}],
  "instruction": "可选：保留原片动作，不添加新招式"
}
```

返回 `201 {id,input,understanding,frames}`。理解中的 `shots` 使用原片绝对秒数，连续覆盖所选区间；`frames` 只保留带 `ptsSeconds` 的媒体 URL。图片在这一阶段不会送入模型，只作为后续编译的用途声明。

### `GET /api/storyboard/video/:id`

读取视频复刻分析及其带时间戳的采样帧。分析结束后状态仍需用户确认，模型不能自行进入计划编译。

### `POST /api/storyboard/video/:id/plan`

确认并把视频动作、镜头节奏与图片分工合成现有 `StoryboardPlan`。首次调用必须带 `{ "confirmed": true, "corrections": "可选纠正" }`；后续正文同步传 `{ "source_prompt": "当前编辑正文" }`。响应为 `{plan,reference_images,reference_labels}`。计划镜头带 `source`：`run_id`、原片 `start_seconds/end_seconds`、边界置信度和采样帧编号，目标时长变化只映射输出时长，不改写原片证据。失败会保留理解与正文，允许重试；服务端拒绝重复并发编译。

图片用途在服务端再次校验：角色图只进 `identity`，场景图只进 `scene`，画风图只进 `palette`，原片采样帧只作为 `motion` 参考。静态采样帧不能证明连续速度、接触顺序或原声内容，这些会留在 `uncertainties` / `audioNote` 中。

### `POST /api/storyboard/image`

生成一张分镜整板，固定使用供应源`gpt-image-2【6分/张】`的`gpt-image-2.5-flare`，沿用独立图片引擎的multipart编辑链路，不修改普通图片能力绑定。缺少该供应源地址/Key时返回400 `STORYBOARD_IMAGE_ENGINE_UNAVAILABLE`，不会改用其他账户。

```json
{
  "prompt": "包含版式、逐格动作、主体锁定和编辑后视觉要求的分镜图提示词",
  "image_url": "data:image/png;base64,...",
  "shot_count": 9,
  "reference_count": 2
}
```

`prompt`与`image_url`必须非空；`shot_count`/`reference_count`必须为1–12整数。客户端以当前同一份镜头计划构建逐格提示词，单格只表达一个关键时刻，并把该镜头的参考用途和不继承项写入对应画格；多图先合成带Reference编号的索引板作为一张参考输入，每张源图保留。整板16:9，每格按视频画幅构图，按左到右、上到下排列，空余格留空。自由正文编辑后必须先同步计划；旧分镜图显示为过期，计划或正文未同步时不提交新图。

返回202标准`GenerationResponse`，每次`n=1`、`resolution=4k`（3840×2160）、关闭自动优化。记录`meta.storyboard_image`的镜头/参考数量和`meta.upstream_request`的账户/模型；图片下载落盘，成功或失败记录均进入画廊。携带`Idempotency-Key`可重试同次提交；已有任务用`GET /api/generations/:id`查询，不再次提交收费生成。6分/张是已配置引擎的费用提示，实际计费由供应源执行。

### `POST /api/storyboard/direct`

把调用者提供的一段已有故事正文交给当前 Chat 能力绑定的模型，按选定导演方法改写成同一故事的导演分镜版。只改“怎么讲”（景别、角度、机位、运镜、镜头顺序与覆盖、节奏、剪辑触发、反应镜头、声音重点、信息释放时机），不改“讲什么”：不得新增或删除人物、身份、关系、对白、道具、地点、结局和关键动作，也不得补写前史、动机、超自然现象、招式、伤害或新事件。

```json
{
  "script": "待改写的故事正文（必填，唯一事实来源）",
  "title": "可选原标题",
  "logline": "可选原概述",
  "theme": "可选主题；非空时改写继续围绕该主题",
  "image_urls": ["可选，最多 12 张原始参考图，只用于核对画面依据"],
  "shot_count": 12,
  "directing_method_preset": "king_hu",
  "directing_method_strength": "medium",
  "directing_method_shot_reconstruction": true,
  "directing_method_narrative_reconstruction": false
}
```

- `directing_method_preset` 必须是 active preset，`none` 返回 `DIRECTING_METHOD_INVALID`；`directing_method_strength` 默认 `medium`，非法值返回 `DIRECTING_METHOD_STRENGTH_INVALID`。
- `directing_method_shot_reconstruction` 默认 `true`：允许合并、拆分、重排、重定时长并重设机位、景别和运镜；为 `false` 时保持原有段落和节拍划分，只改镜头语言。
- `directing_method_narrative_reconstruction` 默认 `false`：开启后只允许重排、交错、延迟或压缩已有事件与信息，不新增故事事实。
- 导演方法仍通过匿名 `DirectingMethodIR` 编译（`narrative_structure`、`temporal_rhythm`、`staging`、`camera_language`、`transitions`、`sound_strategy`，武侠组另有 `action_dynamics`，重点 preset 另有 `camera_grammar`）。指令里不出现导演姓名、流派名或 preset id，`preset` 也不会写进给模型的消息。

响应包含改写后的 `title`、`logline`、`script`、与正文一一对应的 `shots`、说明本次实际改了什么的 `changes`、正文连续性修复记录 `continuity_repairs`、`uncertainties`，以及用于审计的 `directing`（preset、力度、两个重构开关和完整 IR）。和 `/analyze` 一样，`shots` 的 `timecode` 由时长重算，切点同样不得制造人物姿态跳跃（发现跳跃时按上述规则补齐过渡动作）。该接口只返回文本，不生成媒体，也不写入 `generations` 或 `media_assets`。

### 镜头质感预设

普通视频的镜头质感提供开启/关闭开关。开启时提交 `auto`，由 LLM 根据剧本判断主要媒介、时代或胶片类型，以及地点、时间等场景信息：

```json
{ "style_preset": "auto" }
```

服务端先让 LLM 从剧本提取主要风格及场景，再调用图片接口生成无人物背景图；这会产生额外的 LLM 与图片生成费用。用户明确指定的年代、片种或胶片型号优先；缺少具体信息时不强行套用固定年代。旧记录的预设 id 仍按历史方式处理。可传 `style_background_reference_index` 指定 `reference_image_urls` 中从 0 开始的背景图位置，图片接口会基于该图重绘并替换该位置；不传则新生成背景并追加到参考图。其他参考图顺序不变。背景生成失败时不提交视频；原始参考图和背景索引保存在输入快照中供重试。镜头质感不能与首尾帧混用，追加背景时须留出一个参考图位置。写手仍按规则把风格句写成正文首句，优化结束后由 `ensureStyleLead` 校正。风格图抽取接口 `/api/extract-style` 仍已下线。

### `POST /api/optimize-prompt`

```json
{
  "prompt": "...",
  "kind": "image",
  "mode": "generate"
}
```

图片和非 AutoDL 视频仍通过当前 Chat 绑定生成更自然的英文视觉提示词。

AutoDL 视频的生成界面在 `optimize_prompt=true` 时提供两种互斥策略，默认使用 `h3_style`：

- `h3_style`：跳过官方 H3，直接由当前 Chat 按输入场景生成 H3 结构；纯文本为三段式，关键帧为对齐指令加三段式，reference image 为 full-reference 六段式。
- `legacy`：使用改造前的普通 Chat 英文视觉提示词优化。

后端仍兼容旧客户端显式提交 `h3_context_ir`，用于读取和重放历史请求，但新界面不再提供“官方 H3”入口，未传 `optimize_mode` 的 AutoDL 请求也不会调用官方接口。

`prompt_language` 选择最终提示词的**散文语言**，取值 `auto`（默认，跟随源提示词语言）、`en`、`zh`：

- 只影响正文与 `overall_soundscape` / `non_diegetic_music` 的散文。章节名、`[Shot N]`、`At MM:SS.mmm`、`<Picture N>`/`<Subject N>`/`<Audio N>`、retention marker 与 `N/A` 始终英文，镜头质感预设句也始终英文。
- **`<d>[Language] …</d>` 里的台词与歌词永远不翻译**，语言标签也不能换：选 `en` 时中文台词照样是中文原文，选 `zh` 时英文台词照样是英文原文，画面内可见文字（英文双引号内）同理。这条保护在写手 system、分镜计划与语言修复三处都写明“高于散文语言”；确定性一侧由 `withH3DialoguePolicy` 兜底——台词按剧本恢复成 `canonicalBox`（文字 + `[Language]` 标签一起），被改写的台词直接按 `H3_DIALOGUE_MISMATCH` 拒收。
- 三处共用同一个值：`H3 分镜计划`、`H3 模仿` 写手 system、以及提交前的确定性语言守卫（`checkH3ProseLanguage`，调用点必须透传 `promptLanguage`，否则按源剧本判定）。因此选 `en` 时中文脚本会被译成英文，选 `zh` 时英文脚本会被译成中文，而且第一次就写对——不再出现“模仿稿写完才发现语言不对、再多花一次 `H3 语言修复` 调用”。
- `subject_definitions` / `retention_analysis` 的措辞同样跟它走：装配器（`applyH3SubjectManifest`）与写手看到的清单视图都按选定语言渲染；人物原型的 `identity` 来自用户档案，语言不一致时补一次 `H3 素材翻译`（只译 identity / costume / 锚点说明，`<Subject N>`、`<Picture N>`、retention marker 逐字保留），翻译失败只写入 `optimize_warning` 并保留原文。
- `auto` 仍是原行为：源提示语言判不出明确偏向（`mixed`）时关闭守卫，不做任何语言重写。
- 只在 AutoDL 视频生成 + 开启优化 + `h3_style`（或历史 `h3_context_ir`）时生效。其他组合传 `en`/`zh` 返回 400 `PROMPT_LANGUAGE_UNSUPPORTED`（在建记录和调用 Chat/上游之前拦下），取值不在枚举内返回 400 `PROMPT_LANGUAGE_INVALID`。
- 选择写入 generation `meta.prompt_language` 与当前 asset `input_json.prompt_language`；「重新提交这次任务」按同一个值重放。定义见 `shared/h3-prompt-language.ts`。

人物原型（`character_ids`）开启优化时只用 H3 结构改写。提交后先聚合一份冻结的 **Subject 清单**，再排分镜、再写正文：人物原型确定性固定 `<Subject N>` ↔ `<Picture N>`/`<Audio N>`；其余没有档案的参考图（`reference_image_urls`、首尾帧）会先做一次只回 JSON 的多模态归类（人 / 环境 / 物体，或只作构图、动作、节奏的锚点），失败时以 `CHAT_H3_SUBJECT_MANIFEST_FAILED` 写入 `optimize_warning` 并退回逐图改写路径，不会拿半张主表写分镜。写手只收到冻结的主表与四段 schema（`summary` + `detailed_description` + `overall_soundscape` + `non_diegetic_music`），正文只能用数字 `<Subject N>` 指代主体；`subject_definitions` 与 `retention_analysis` 由服务端 `applyH3SubjectManifest` 确定性渲染，写手被明确禁止输出这两段。`<Audio N>` 只写在 `retention_analysis`：被主表认领的声音并入该 `<Subject N>` 的保留行（“声音只来自 `<Audio N>` 的音色与发声方式，实际发声内容只来自本剧本”），没有被认领的参考音频单开一行 `<Audio N>（作为声音参考）：fully_preserved`；`subject_definitions` 与镜头正文都不再出现音频标签，镜头里只留 `(S1)`/`(S2)` 说话人编号。写手仍会在每镜后面补 `（<Audio 2>，S2；仅提供发声音色与发声方式…）`，装配器按“括号组 → 整句 → 分句”确定性摘掉（带 `<d>` 台词或镜号的句子只摘分句）并写入 `optimize_warning`；`dropUndefinedRetentionLines` 也不再按定义表删纯 `<Audio N>` 行。每次模型改写（对白修复、语言修复、风格句兜底）之后都会重新装配，清单外的 `<Subject N>` 会被摘掉并告警，因此手工/模型改写都无法增删或重排绑定，也不再需要“缺标签 → 定点补写 → 补不回来退回确定性剧本”这条链。清单本身写入 `meta.subject_manifest`（已剥掉 data URI），来源记在 `meta.subject_manifest_source`（`character-profiles` / `vision-extraction` / `mixed`），本次发送的音频顺序记在 `input_json.reference_audio_urls`。无档案参考图的 `identity` / `costume` 沿用人物原型分析的身体观察规则（`CHARACTER_BODY_OBSERVATION_RULES`）：成年角色按可见证据写身形、胸腰臀与服装覆盖，不淡化；内容边界只排除恋童与兽交，其余内容照实识别，不拒答、不交回空身份。上游是否遵守取决于模型，拒稿时不重试、不静默降级。

- `optimize_prompt=false`：沿用确定性剧本路径，`meta.optimize_prompt=false`，人物绑定与编号照旧写入 `input_json.character_bindings`。
- AutoDL 视频生成 + 人物原型 + `optimize_prompt=true`：只接受 `h3_style`（`h3_context_ir` 同样可用），传 `legacy` 返回 400 `CHARACTER_OPTIMIZE_MODE_UNSUPPORTED`（「人物原型需要把身份绑定编进 H3 结构，旧版优化会改写掉人物对应关系，请选择模仿 H3」），在建记录和调用 Chat/上游之前拦下。
- 非 AutoDL 视频生成 + 人物原型 + `optimize_prompt=true`：不支持 H3 结构改写，按原剧本确定性提交，并在 `optimize_warning` 里记「人物原型需要 H3 结构优化；当前视频模式按原剧本提交，人物身份绑定不经过改写」。

`h3_context_ir` 的官方调用链为：

1. `POST https://api.minimaxi.com/v2/h3_context_ir` 创建多模态提示词增强任务；
2. `GET https://api.minimaxi.com/v2/query/video_generation/{task_id}` 轮询；
3. 成功后读取 `task.content.prompt` 并提交 AutoDL。

鉴权仅使用服务端 `MINIMAX_H3_CONTEXT_API_KEY`，不读取当前供应源或 Chat/图片/视频能力绑定的 Key。Context-IR 请求只包含文本和图片，不上传视频或音频；本地 `/media/*` 图片先转换为 Base64。多图模式给 Context-IR 传 `ratio=adaptive`，AutoDL 请求继续保留用户选择的 `aspect_ratio`。增强成功后以 `task.content.prompt` 覆盖 generation 的 `prompt` 字段，原文保留在 `meta.original_prompt`。

Context-IR 失败后会调用当前 Chat 能力绑定进行场景化 H3 格式仿写；`h3_style` 直接走同一条仿写链路。Chat 会按顺序接收文字和每张图片的 `image_url` 多模态内容（支持 `data:image/...;base64,...`），但不接收音频或视频，也不会声称已经分析这些模态。系统按输入角色选择 text、keyframe 或 full-reference schema；reference image 场景中 `<Picture N>` 只表示来源，`<Subject N>` 表示可复用可见内容，不强制一图一主体。原提示词中的明确身份声明拥有最高优先级，支持用 `图1`、`图一`、`pic 1`（也兼容 `picture 1`）引用图片并统一归一化为 `<Picture 1>`；没有用户声明且视觉证据不确定时保持主体分离，禁止猜测后混合外观。写手在同一次优化中先用语义判断各场景/时段是否为实际打斗、非打斗或混合场景，不凭关键词、武器、参考图姿态或导演 preset 硬判；判断不输出为新字段，也不新增模型调用。打斗允许连续攻防、组合招式、同种招式的新攻击、双方同步应对和跨镜头动作延续，取消每招只能一次、每镜必须收停、强制禁止动作、背景静止及慢速小幅/手持微抖运镜。克制运镜、微动作、静止约束与收停仅在适合的非打斗时段应用，用户明确要求的次数、停手、否定、首尾帧与剧情边界始终保留。`summary` 仍只讲全片弧线和落点；防重复只禁止重放已经完成的同一事件，不禁止再次使用同种招式。官方 Context-IR 输入与长视频导演也携带同一场景规则。判断之后还有一层**动作工艺**（`server/combat-craft.ts`）：动作耗时成本表与切点纪律、七拍动作链、受力通道与力量层级、击退受力几何、六字段连续性账本、先接触后特效、能力六步生命周期、遮挡与介质穿越三段式、反套路自检，以及"末 1–2 秒镜头持续运动并保留余动"的收尾纪律。工艺全文只进写手 system（无长度上限）；导演指令与官方 Context-IR 输入各有硬上限（6000 / 7000 字符），只放压缩后的边界，官方输入按 `composeOfficialOptimizerInput` 逐级降级，绝不截断用户提示词。工艺与时间轴的确定性检查（`server/h3-combat-timeline.ts`）结果并入 `optimize_warning`：镜头时长与动作数量不匹配、重动作堆叠、单镜不足 0.8 秒、末镜不足 1 秒、静态收尾、"铺满画面"未写时长、介质漩涡化、升格超额或覆盖位移、以及用户明确否定（不要慢动作/不要蓄力/无对白）被违反——**只告警、不拦生成**；其中镜头时长与末镜过短是纯时长算术，不受打斗门控限制，工艺类的"放不放得下"才只在正文打斗信号足够多时运行。详见 [打斗与动作工艺](combat-craft.md)。与这些告警不同，**cut time 会被确定性改写**：剧本写的时间区间（`0-4秒 / 4-8秒 / 8-12秒 / 12-15秒`）优先，`retimeH3CutTimes` 按镜头号把优化稿的 cut time 改成剧本区间起点；剧本没写区间而优化稿把镜头挤在片尾时按镜头数均匀重排。两者都会写进 `optimize_warning`，正文其余部分（章节、镜头描述、运镜、对白、素材编号）不动。仿写成功时 `meta.optimize_provider=chat_h3_style_fallback`，增强结果继续覆盖 generation 主提示词。官方 H3 的失败证据写入 generation meta 和当前 asset `input_json`；详情页会显示“官方 H3 未通过”的真实原因。若 Chat/LLM 自身未通过内容审核、返回业务错误或没有返回提示词，当前资源立即失败并展示清洗后的上游错误，且不会继续调用 AutoDL；官方 H3 与 Chat 双失败时同时展示两段原因。

**表情公式（面部情绪 = 嘴部状态 + 眼部状态 + 面部状态）**：H3 这类视频模型对「AI 人物的表情」是欠拟合的——提示词只写「生气」「难过」「紧张」这类笼统情绪词，出片常常是一个僵住的脸，或者一个与情绪无关的固定微笑。观众读脸靠的是可观察的肌肉状态，不是情绪标签本身，所以提示词必须把情绪拆成三个部位写出来。分镜师（`server/h3-shot-plan.ts`）与 H3 写手（`server/h3-style-prompt.ts`）带的是同一条规则（`server/h3-expression.ts`）：凡是这一镜里人物面部承担戏，就把情绪落成三组可观察状态——**嘴部**（嘴唇微张或抿紧、嘴角上扬或下撇、牙齿露出、下颌绷紧、从嘴里呼气；说话时写嘴形怎么配合台词）、**眼部**（眼睛睁大或眯起、眼睑下垂、目光落点、眨眼、眼角湿润、瞳孔聚焦或失焦）、**面部**（眉心皱起或眉毛挑起、颧骨收紧、法令纹加深、下颌线绷紧、太阳穴青筋、嘴角一侧抽动）。

**情绪公式（情绪 = 表情动作 + 说话语气）**：只把脸写细仍然不够——观众接收情绪有两条通道，一条是脸，一条是声音，缺一条情绪就只剩一半（脸很委屈但语气平读，或者语气发抖但脸完全不动）。所以规则再加两条：**脸要写成动作**（写「嘴角抽了一下」「眼皮慢慢垂下去」「眉头皱起又松开」，不写「她很难过」；动作有起止，可在同一镜里接续，先 X 后 Y），**人物开口的那一镜要给说话语气**（气息、力度、音量、语速、停顿、尾音、发紧或发哑这些能听见的属性，挂在这一句台词上写，不另起一句形容）。语气有三条硬边界：只能演绎剧本已有的情绪与身份，不得改台词内容，不得与剧本写明的说话方式冲突（剧本写了轻声就别写成大吼），不开口的人物不硬塞语气。

三道总边界：① 面部被遮挡、背对镜头、景别太远或情绪不承担戏时不硬塞表情；② 只展开剧本已有的情绪，镜内可以变化，但不新增剧情事件或新的情绪转折；③ 语气写进**镜头正文**并紧挨着那句台词，`<d>` 块里只有原句。因为分镜表是写手的唯一底稿、而写手被禁止自己加「反应」，公式必须先进分镜；写手在有分镜底稿时只能补齐分镜漏掉的部位与语气，不得推翻分镜已定的表演。母带歌片段例外：演唱的语气与口型跟随已有音频，规则改为「不要另给语气」。格式修复、语言修复与身份绑定修复另带一条「别把已经写好的表情与语气塌回成情绪词」的约束（`H3_EXPRESSION_REPAIR_NOTE_EN`）。官方 Context-IR 通道（设置里选「官方 H3」）吃不到这两条公式——那条只把用户脚本交给 MiniMax 官方接口。

Chat 返回空内容时按上游停止原因区分原因，不再一律归因于内容审核。推理模型（如 `deepseek-flash`、`deepseek-v4*`）的思考 token 计入同一 `max_tokens` 预算：参考图多、提示词长时预算会被思考耗尽（实测一次「人物原型·视频」调用 4,000 的额度里 3,899 花在思考上，正文只写出 165 字就被掐断），上游以 `finish_reason=length`（Anthropic 为 `stop_reason=max_tokens`，Responses 为 `status=incomplete` / `incomplete_details.reason=max_output_tokens`）返回空 `content` 或半截内容。因此**所有 Chat 调用的输出预算统一取 `CHAT_MAX_TOKENS`（65535，见 `server/chat-budget.ts`）**，不再按语言、场景或单次请求体量分级；预算已经在上限，截断后只能同额度重发一次（思考长度逐次抖动，第二次常能落出正文），两次都截断才以 `CHAT_OUTPUT_TRUNCATED` 失败并提示“输出被 token 预算截断”。只有上游明确返回 `content_filter` / `refusal` 或真的返回空内容时，才报“LLM 未返回优化提示词，可能未通过内容审核”（`CHAT_EMPTY_RESPONSE`），且不做重试。Responses 与 Anthropic 返回中的推理块（`reasoning` / `thinking`）永远不会被当成仿写结果。

H3 计划与素材清单复用：`h3_context_ir` / `h3_style` 优化在进程内按完整请求指纹（prompt、kind、mode、context、人物/导演/风格/主体/散文语言、全部 Chat messages、temperature、maxTokens、chat providerId/baseUrl/modelId/chatEndpoint/model）缓存 `shot_plan` 与 Chat 提取的 `subject_manifest`。只有成功的 plan 与无本地化告警的 manifest 会写入；默认 LRU 128 条、TTL 30 分钟，`H3_PLAN_REUSE=0`（或 `false`）可关闭，`H3_PLAN_CACHE_TTL_MS`、`H3_PLAN_CACHE_MAX_ENTRIES` 可调。每次优化在 `meta_json.optimize_metrics.plan_cache`（长视频分段在 `optimizeMetrics.plan_cache`）记录 `{name, hit}`；缓存仅省去对应 Chat 调用，不改变生成幂等或计费记录。脚本与报告见 [第二批实施报告](optimization-phase2-report.md)。

H3 优化还可显式选择导演方法。`directing_method_preset` 当前提供 52 个 active preset（枚举总数为 53，另含 `none`），按方法语义分为武侠 / 功夫、东方史诗 / 战争、科幻 / 奇观、奇幻 / 冒险、悬疑 / 心理、恐怖 / 灵异、都市 / 情绪 / 犯罪；完整且唯一的枚举、中文标签、分组和方法摘要见 `shared/directing-method-catalog.ts`。这些镜头语法只作为 live-zone 指令编译进 `integrated_multimodal_description` 或 `detailed_description`，不得新增 H3 section，也不得自动增加剧情、人物、关系、台词、道具、地点或参考图内容。服务端会把选择确定性编译成匿名 `DirectingMethodIR`，其中包含叙事、节奏、调度、基础镜头语言、转场、声音策略，以及重点 preset 的可选 `camera_grammar`。`camera_grammar` 不是泛化的风格形容词，而是按景别选择、运镜触发、运镜模式、轴线与空间、镜头距离、揭示策略、剪辑触发、反应镜头和反模式编排条件化镜头决策；编译器还加入通用电影感纪律，要求运镜服务于已有动作、注意力、空间信息或情绪压力，禁止无动机的推拉摇移、环绕、航拍、手持抖动、甩镜和慢动作。武侠 / 功夫 preset 额外编译独立 `action_dynamics`，分别约束人物动作的 `amplitude`（幅度）、`speed`（速度）和 `effects`（物理或光学效果）；效果只能来自已给定环境或动作的物理结果，不得借导演方法新增招式、特技、伤害或超自然元素。开启分镜重构时，指令禁止倒回并重放已完成的同一事件；打斗中的进行中动作可以跨镜头延续，同种招式可以再次用于新的攻击或防御，不再施加全片单次招式限制。指令里还带一段压缩后的场景判断与动作工艺边界，整体保持在 6000 字符预算内（`tests/directing-method.test.ts` 强约束）；官方 Context-IR 通道上，指令可能本身就占 5000+ 字符，所以 `composePromptWithDirectingMethod` 按预算依次降级为"场景边界 + 工艺边界"/"只留场景边界"/"只留用户提示词与指令"，最后那一档是必留组合，仍超长时交给上游 7000 字符上限按原样报错并回退 Chat，不会静默丢掉导演指令。该能力只适用于 AutoDL 的 H3 优化，关闭优化或选择 `legacy` 时提交会被拒绝。

如果服务在优化或提交阶段重启，启动恢复会把没有 `request_id` 的遗留视频占位改为失败并展示中断原因。优化阶段明确表示尚未提交视频，可手动重新生成；提交阶段可能已被上游受理但任务 ID 尚未落库，因此系统不会自动重提，用户应先检查供应商任务记录，避免重复扣费。已有 `request_id` 的处理中任务仍会自动恢复轮询。

## 上游 Chat 观察窗（调试）

提示词优化链路上的每一次上游 Chat 调用都会登记到服务端内存中枢（最近 30 次，最新在前），前端右下的可拖动浮窗消费同一份数据。它只做观测：不参与重试、不改写请求，自己的异常也不会冒泡回业务调用。

### `GET /api/chat-monitor/calls`

```json
{
  "calls": [
    {
      "id": "chat-2-lx3k9",
      "seq": 2,
      "label": "H3 模仿",
      "providerName": "Bonsai",
      "baseUrl": "http://127.0.0.1:8080/v1",
      "model": "Ternary-Bonsai-2-27B",
      "endpoint": "chat_completions",
      "maxTokens": 500,
      "temperature": 0.35,
      "systemChars": 638,
      "userChars": 267,
      "userImages": 0,
      "systemPreview": "You rewrite prompts for …",
      "userPreview": "Media type: image …",
      "startedAt": 1791681386769,
      "endedAt": 1791681396724,
      "status": "done",
      "streamed": true,
      "contentChars": 807,
      "reasoningChars": 1147,
      "deltaCount": 172,
      "firstDeltaAt": 1791681393771,
      "lastDeltaAt": 1791681396678,
      "usage": { "promptTokens": 348, "completionTokens": 423, "totalTokens": null, "reasoningTokens": null },
      "estimatedTokens": 202,
      "finishReason": "stop",
      "errorCode": null,
      "errorMessage": null
    }
  ],
  "streamingEnabled": true
}
```

`usage` 优先来自上游：`chat_completions` 在流式请求里带 `stream_options.include_usage`，`anthropic_messages` 的输入 token 在 `message_start`、输出在 `message_delta`，`responses` 在 `completed`/`incomplete` 事件里。上游没给（或落回整包 JSON 且响应里没有）时用 `estimateChatTokens` 估算，界面会标「估算」。`reasoningChars` 统计 `reasoning_content` / `thinking_delta` 的隐藏思考字数——推理模型把这部分也计入同一个 `max_tokens`，所以它是「预算被思考吃掉」与「模型拒答」的分水岭。正文不在快照里，按需取。

### `GET /api/chat-monitor/calls/:id/content`

```json
{ "id": "chat-2-lx3k9", "content": "A young woman with long straight black hair …" }
```

被环形缓冲淘汰后返回 404 `CHAT_MONITOR_CALL_UNKNOWN`。

### `GET /api/chat-monitor/stream`

SSE（`text/event-stream`，`no-transform`，15 秒 `: ping` 心跳）：

- `init`：连上就发当前 `{ calls, streamingEnabled, at }`，浮窗不用先轮询；
- `call`：某次调用的状态或 usage 变化后的完整快照（开始、探测到流式、拿到 usage、结束、失败）；
- `delta`：`{ id, text, reasoningChars }`，逐段正文；
- `content`：`{ id, text }`，调用结束时整篇，断线重连后也能补齐。

`CHAT_MONITOR_STREAM=0|false|off|no` 时不再发 `stream: true`，退回一次性 JSON 请求（观察窗照常记录，只是失去逐字画面）；`streamingEnabled: false` 会如实透出。

**安全边界**：快照与正文包含原始提示词文本，这些接口没有任何鉴权，仅因为服务默认绑定 `127.0.0.1` 才可接受。把服务暴露到公网前必须先处理它们。

## 图片生成/编辑

### `POST /api/generate/image`

建议每次提交带唯一请求头：

```http
Idempotency-Key: <uuid>
```

请求体常用字段：

```json
{
  "prompt": "...",
  "mode": "generate",
  "model": "grok-imagine-image",
  "aspect_ratio": "2:3",
  "resolution": "1k",
  "n": 1,
  "image_url": "data:image/...",
  "generation_id": 12,
  "optimize_prompt": true,
  "loras": [
    { "path": "E:\\ComfyUI_windows_portable\\loras\\70sHorrorZBase.safetensors", "strength": 0.65 }
  ],
  "optimize_mode": "h3_style",
  "regenerate_from_asset_id": 37
}
```

- 不传 `generation_id`：创建新记录。
- 传 `generation_id`：把结果追加到现有记录。**若这条记录已归档，服务端先自动恢复它（清空 `archived_at`）再追加**：归档只决定记录出现在哪个画廊视图，不是编辑锁，所以已归档记录照常可以生成/编辑，一次提交即可，不再返回 409 `GENERATION_ARCHIVED`。恢复后详情页保持打开，见 `PATCH /api/generations/:id`。
- `image_url` 用于编辑参考图。
- 不传 `model` 时使用图片能力绑定；传入任意非空模型 ID 均可。
- 任务 `meta.upstream_request` 记录实际上游 `base_url`、`model`、`provider_id/name`，便于对账。
- 幂等键同时绑定请求内容指纹（SHA-256；对请求体的对象键排序并忽略 `idempotencyKey`/`rateLimitKey`）。同键同内容返回原任务；同键但内容不同返回 `409 IDEMPOTENCY_KEY_REUSED`，不会静默复用旧任务。无指纹的历史记录保持旧语义。视频生成、人物三视图视频与三视图图片走同一规则。
- 接口返回 `202`，前端继续轮询任务详情。

## 视频生成/编辑

### `POST /api/generate/video`

同样建议发送唯一 `Idempotency-Key`。

```json
{
  "prompt": "...",
  "mode": "generate",
  "model": "grok-imagine-video",
  "aspect_ratio": "2:3",
  "resolution": "720p",
  "duration": 6,
  "image_url": "http://...",
  "last_frame_url": "http://...",
  "reference_image_urls": ["http://...", "http://..."],
  "reference_audio_urls": ["http://..."],
  "style_preset": "hk_film_1980s",
  "post_process_cinema_grade": true,
  "post_process_output_fps": 48,
  "directing_method_preset": "king_hu",
  "directing_method_strength": "medium",
  "directing_method_shot_reconstruction": true,
  "directing_method_narrative_reconstruction": false,
  "seed": 42,
  "video_url": "http://...",
  "video_subject_to_replace": "dog, cat",
  "generation_id": 12,
  "optimize_prompt": true
}
```

后端同时把 xAI `request_id` 保存到 generation 当前任务和对应 video asset，后台只轮询该 asset 的 `GET /v1/videos/{request_id}`，完成后下载到本地。

同一 `generation_id` 允许追加多个并行视频任务。每个 pending video asset 独立保存 `request_id`；任一 asset 仍在处理中时 generation 保持 `processing`，全部结束后按本次尝试及与其重叠的并行任务聚合为 `completed` 或 `failed`。`meta.active_asset_ids` 记录该范围；历史失败资产原样保留，但不再让后来的成功重试永久显示失败。本次批量任务内的部分失败仍显示 `failed`。

- 不传 `model` 时使用视频能力绑定；传入任意非空模型 ID 均可（例如 `grok-video-1.5`）。
- `speed_mode`（`fast` | `quality`）只对绑定或 `model` 选到的 `minimax_h3_803` 生效，服务端把它翻成上游的 `mode: 高速模式 | 高质模式`；其它工作流直接忽略该字段，不传则用上游默认（高质）。
- 生成栏「输出规格 → 模型」下拉把 `model` 当成本次提交的工作流覆盖：选项来自 `GET /api/autodl/video-workflows`，与设置页绑定的 ID 相同时前端不发这个字段（角色替换 TiTi / TiTiM 例外：必须发 `model`，服务端才知道这次允许空提示词）。换工作流不改提示词、参考图和时长；不支持 1:1 的工作流（`minimax_h3_803` / `minimax_h3_zm_u30` / `minimax_h3_zm_nono` / `minimax_h3_image_audio_to_video_v2_15s` / `minimax_h3_zm_titi` / `minimax_h3_zm_titim`）仍按原规则返回 `400 AUTODL_RATIO_UNSUPPORTED`。
- 同样写入 `meta.upstream_request`（`base_url` / `model` / `provider_*`）。
- 主页不传 `generation_id` 时，允许文生视频；传 `image_url` 时走图生视频。
- 详情页传 `generation_id` 且 `mode=generate` 时必须同时传 `image_url`；明确传入属于该 generation 的 `regenerate_from_asset_id` 时除外，此时允许按该视频资产保存的原始输入重新生成并追加新资产。
- `optimize_mode` 仅在 `optimize_prompt=true` 时生效；`h3_context_ir` 和 `h3_style` 仅支持 AutoDL 视频生成，其他视频供应源使用 `legacy`。
- 每个新视频 asset 保存自己的 `original_prompt`、`optimize_mode`、`optimize_provider` 和 `input_json`，详情页可准确显示实际策略并复用该视频自己的原素材/比例/时长/seed；旧视频仍可回退读取 generation meta。
- 后端解析本地 `/media/*` 图片后，按 xAI Image-to-Video 合同发送 `image: { "url": "..." }`；本地图片会转换为 xAI 支持的 base64 data URI。
- AutoDL 首尾帧使用 `image_url + last_frame_url`；多图多音频使用 `reference_image_urls + reference_audio_urls`。两组输入互斥，其他 Provider 收到这些专用字段会返回 `PROVIDER_VIDEO_INPUT_UNSUPPORTED`。
- MiniMax 官方 H3 把同一批字段翻译成官方 `content` 数组（首帧 / 尾帧 / `reference_image` / `reference_audio`），入参在 `202` 之前先做一次预检，冲突或缺项直接返回 `400` 而不是异步失败。
- `style_preset` 是镜头质感预设 id，仅支持 AutoDL H3 视频生成，且必须开启优化并选择模仿 H3；不传或传空串表示不预设。未知 id 返回 `STYLE_PRESET_UNKNOWN`，用在不支持的链路上返回 `STYLE_PRESET_UNSUPPORTED`。启用后先生成背景图并作为参考图提交；可用 `style_background_reference_index` 指定要重绘和替换的参考图位置。
- `post_process_cinema_grade` / `post_process_output_fps` 是**成片后处理**，与上一行的「镜头质感」是两件事：镜头质感进提示词、影响生成，成片后处理只作用于已经下载到本机的画面，不重新生成、不产生上游费用，且对所有视频供应源生效（含 MiniMax 官方 H3 与 AutoDL H3）。`post_process_cinema_grade`（默认 `false`）加轻对比提饱和 + 柔和暗角 + 逐帧胶片颗粒，用来削弱 AI 图感；`post_process_output_fps` 只接受 `24`（原生、不插帧，需显式传入）或 `48`（默认，24×2 运动补偿插帧，更顺滑）。类型不对或取值超出这两个值（例如 `60`、字符串 `"48"`）在提交前就以 400 `VIDEO_POST_PROCESS_INVALID` 失败，不静默降级成关闭——否则用户勾了插帧却拿到一条没插帧的视频。两项都关时不跑 ffmpeg，落盘的就是上游原始字节。定义与滤镜串见 `shared/video-post-process.ts` 与 `server/video-post-process.ts`，与长视频 `postProcess` 共用同一份合同。
- 成片后处理在**下载落盘时**就地执行：写临时文件 → 合成 → 覆盖原文件，`local_path` / `result_url` 不变；因此视频封面（`/api/assets/:id/poster`）一定是从处理后的文件里抽的。过程中 asset 的 `phase` 为 `post-processing`（前端显示「成片后处理中」）。插帧是运动估计，本机实测约 0.3 秒/输出帧（768×1344）：45 秒成片约 5–6 分钟、300 秒可到半小时以上，所以超时按输出帧数放宽，可用 `VIDEO_POST_PROCESS_TIMEOUT_MS` 覆盖（毫秒，下限 60 秒；旧名 `LONG_VIDEO_FFMPEG_TIMEOUT_MS` 继续生效）。时长必须与源一致（音轨是直接复制的），偏离超过 0.05 秒、或请求插帧但实测帧率不符，都判定失败而不发布一条音画对不上的成片。
- 「覆盖原文件」这一步在 Windows 上会被临时占用顶回来（`EPERM`/`EBUSY`：杀毒软件刚写完的文件要扫一遍、索引器在做全文索引、别的进程还开着这条视频），实测隔几天就撞一次。因此覆盖按退避重试（最多 6 次，60ms 起指数退避）；仍被占住时**把处理好的文件按新名字发布**（`<原名>.pp-<时间戳>.mp4`）并让 `local_path`/`result_url` 指向它，同时删掉未被引用的原片——用户要的后处理不会因为一次文件锁丢失。实现见 `server/file-replace.ts`。
- 后处理失败**不回滚下载**：上游那条视频是花了钱生成的，宁可发布未处理的版本也不能把它判成失败。此时 asset 仍为 `ready`，原因写入 generation `meta_json` 的 `post_process_error`（该键在 slim 白名单内，轮询即可读到）。它是**记录级状态**：后续任何一次后处理真的生效，服务端会把这个键清成 `null`，否则详情页会一直挂着「成片后处理未生效」，让用户以为新出来的成片也没处理。
- `directing_method_preset` 是显式导演方法选择；`directing_method_strength` 默认为 `medium`。力度会同步裁剪基础方法字段、camera grammar 和武侠 action dynamics：`light` 只注入少量镜头触发与动作幅度，`medium` 增加节奏/空间/剪辑约束，`strong` 才注入完整镜头语法、反模式和物理效果。选择导演方法后，`directing_method_shot_reconstruction` 默认为 `true`，负责在没有分镜时构造分镜、已有分镜时按方法重切；`directing_method_narrative_reconstruction` 默认为 `false`，开启后只重排已有事件、视点和信息释放。两者都不得新增故事事实或破坏 H3 的关键帧/参考图约束。服务端保存 preset、力度、重构开关、完整 `DirectingMethodIR` 和实际编译指令，详情页显示选择并在重新生成时复用同一方法。
- H3 优化结果还会经过参考标签保真检查：原始提示词中明确出现的 `<Picture N>`、`<Video N>`、`<Audio N>` 或 `<Subject N>` 不得被优化器删除；缺失时进入可重试的结构化失败流程，避免重构悄悄丢失素材关系。有 Subject 清单时这条检查天然成立：`subject_definitions` 与 `retention_analysis` 每次都由清单重新渲染，`<Picture N>`/`<Audio N>` 只会来自清单本身，清单里没有的 `<Subject N>` 会被摘掉并把原因写进 `optimize_warning`。
- H3 输出还会拒绝回显内部导演编译标记（例如 `Camera-movement discipline`）；这表示模型未完成正式提示词编译，任务会以可重试错误结束。
- 原始提示词中已有的 `[Shot N]` 及后续镜头时间点也必须保留；优化结果若丢失镜头或改写既有时间轴，会以可重试错误结束。
- AutoDL / MiniMax H3 视频在提交前自动修复对白（[H3对白与UTF-8规则](h3-dialogue-policy.md)）：就地还原改写台词、删掉重复；遗漏、错序或错角色时自动补写一次，仍不正确则按本次原剧本提交，继续生成新视频，不再以 `H3_DIALOGUE_MISMATCH` 要求用户手动重试。最终台词只在镜头正文的 `<d>[Language] …</d>` 出现，尾部规则/清单与时间线外对白删除。资产 `input_json` 与 generation meta 保存 `dialogue_repair: { method, diagnosis }` 和修复前的 `optimize_rejected_prompt`；回退原剧本时 `optimize_mode` 为 `null`。

### `POST /api/generations/:id/video-regeneration`

MiniMax 官方 H3 的 **768P → 2K 提升**（详情页「官网提升 2K 画质」）。把这条已经下载到本地的 768P 视频，连同当时实际送入模型的提示词和素材，按官方「按源视频」合同重发给 `POST /v2/video_regeneration`；同一个 generation 下追加一条新的 video asset，旧视频保持不变。

开放条件：generation 的 `model` 是 MiniMax H3 系列（官方 `MiniMax-H3` 或 AutoDL 的 `minimax_h3_*`）、该 asset `kind=video` 且 `status=ready`、源档位不是 2K 也不是 480P。**不看当前视频能力绑定**（源视频通常就是 AutoDL 生成的）；调用用的是 `MINIMAX_H3_CONTEXT_*` 官方凭据，未配置时返回 503 `MINIMAX_H3_API_KEY_MISSING`。

重发前这条提示词会过一遍同一条对白边界（[H3对白与UTF-8规则](h3-dialogue-policy.md)）：删掉历史遗留的 `对白硬性规则：…` 段、丢掉时间线外的 `<d>` 盒、每个说话事件只留一份并规范化语言标签。这里不再重新决定台词，因此不一致时收敛而不是失败——避免把已经暴露过重复台词的旧提示词原样再送一次。

```json
{
  "asset_id": 42,
  "base_video_url": "https://cdn.example.com/h3-768p.mp4"
}
```

| 字段 | 说明 |
|---|---|
| `asset_id` | 必填，该 generation 下 `status=ready` 的 video asset |
| `base_video_url` | 可选。只有本机文件超过内联上限（40MB）时才需要：给一个 MiniMax 服务器能拉到的公网 HTTP(S) 地址。给了就以它为准，不再内联 |

- 源视频默认取本机已下载的那份文件，内联成 `data:video/mp4;base64,…`（实测官方接受内联字节并直接对它跑 ffprobe）。`localhost` / 内网地址官方拉不到，所以不会被当作 URL 提交：显式传入这类地址返回 `MINIMAX_BASE_VIDEO_NOT_PUBLIC`。
- 请求体是官方 `content` 数组：`text` 用该 asset 保存的最终 prompt，随后按当时实际送入模型的内容重建 `first_frame` / `last_frame` / `reference_image` / `reference_audio`（本机素材重新还原成 data URI），最后追加唯一一个 `role=base_video` 的源视频项。整包上限 64MB，超限返回 `MINIMAX_BODY_TOO_LARGE`，本机文件超 40MB 返回 `MINIMAX_BASE_VIDEO_TOO_LARGE`。
- 拒绝：2K 产物 `MINIMAX_SOURCE_ALREADY_2K`、480P 产物 `MINIMAX_SOURCE_RESOLUTION_TOO_LOW`（不符合官方 768P 源规格）、非 H3 系列产物 `MINIMAX_REGENERATION_SOURCE_UNSUPPORTED`、`MiniMax-H3-Max` `MINIMAX_REGENERATION_MODEL_UNSUPPORTED`。
- 失败路径在提交前就返回 `4xx`，不会打上游；成功返回 `202` 与 `{ regeneration: { mode: "base_video", source_asset_id, task_id, base_video } }`（`base_video` 为 `inline:base64` 或该公网地址）。
- 新 asset 的 `mode` 记为 `regenerate` 并保存同一个 `task_id`。`mode=regenerate` 同时是**轮询路由标记**：后台只对这类 asset 走官方平台查询，其余仍走当前视频绑定，因此进程重启后的自动恢复也不会跑错供应源。内联的 base64 不写库，`input_json.regeneration.base_video` 只留 `inline:base64` 标记。

## MV 任务（歌曲切片）

一首歌远长于单次生成能接受的片段，所以整首覆盖由一串独立提交的段组成。创建 MV 任务只做确定性工作：探测源音频、规划整数时间轴、从母带切出样本级精确的 WAV、并验证切片能原样还原母带。它不生成任何媒体、不调用任何供应源、不产生费用。

### `POST /api/mv/jobs`

```json
{
  "title": "可选标题",
  "audio_url": "data:audio/mpeg;base64,...",
  "lyrics": "可选歌词全文，一行一句",
  "character_ids": ["可选其他出镜人物 id，最多 8 个"],
  "lead_singer_ids": ["可选主唱人物 id，支持多人，最多 8 个"],
  "intro_offset_seconds": 24,
  "aspect_ratio": "16:9",
  "resolution": "768p",
  "authorize_tail_discard": true
}
```

- `audio_url` 接受 base64 data URI、`/media/...` 本地地址或 HTTP(S) 地址；支持 MP3、WAV、M4A、AAC、FLAC、OGG、OPUS 以及带音轨的 MP4/MOV/MKV/WebM。源音频会被快照到 `media/mv/<id>/`，画廊条目之后被删除也不影响任务复现。
- 源须含音轨，否则返回 `MV_AUDIO_STREAM_MISSING`；超过 `MV_MAX_SOURCE_BYTES`（默认 200MB）返回 `MV_AUDIO_TOO_LARGE`。
- 时长上限由 `MV_MAX_SOURCE_SECONDS` 控制（默认 30 分钟）。
- `authorize_tail_discard` 默认为 `true`：末尾不足一秒的余量会被舍弃而不是补静音或拉伸，实际舍弃量在 `timeline.discarded_tail_seconds` 中返回。显式传 `false` 且源音频不是整秒时返回 `MV_TAIL_DISCARD_UNAUTHORIZED`，由调用方决定。
- 源短于单段最小长度返回 `MV_SOURCE_TOO_SHORT`；有效时长落在 16–19 秒这类无法用 10–15 秒整数段覆盖的区间返回 `MV_TIMELINE_UNPARTITIONABLE`。两种情况都不会补静音凑数。
- 切片无法还原母带时返回 `MV_REASSEMBLY_MISMATCH`，任务置为 `failed`。
- 未安装 ffmpeg 时返回 `MV_FFMPEG_MISSING`；可用 `FFMPEG_PATH` / `FFPROBE_PATH` 指定二进制。
- `lyrics` 超过 200000 字符会被截断。歌词不参与音频解码，只用于切分段落与写分镜。
- `intro_offset_seconds` 是前奏留白秒数（0–600），歌词分配时从这首歌的第 N 秒开始算。

成功返回 `201`：

```json
{
  "id": 1,
  "status": "segmented",
  "source": { "filename": "source.mp3", "duration_seconds": 226.632, "codec": "mp3", "sample_rate": 44100, "channels": 1 },
  "master": { "path": "mv/1/master.wav", "url": "http://localhost:3001/media/mv/1/master.wav", "sample_rate": 48000, "channels": 2 },
  "timeline": { "production_timeline_seconds": 226, "discarded_tail_seconds": 0.632, "tail_discard_authorized": true, "segment_count": 16 },
  "reassembly": { "matches": true, "compared_samples": 10848000, "coverage_seconds": 226 },
  "segments": [
    {
      "segment_id": "S01",
      "position": 1,
      "start_seconds": 0,
      "end_seconds": 15,
      "duration_seconds": 15,
      "local_range": "00:00-00:15",
      "audio_path": "mv/1/segments/S01.wav",
      "audio_url": "http://localhost:3001/media/mv/1/segments/S01.wav",
      "predicted_frame_count": 362,
      "predicted_output_seconds": 15.0833,
      "status": "pending",
      "generation_id": null
    }
  ],
  "created_at": "2026-09-14 16:40:00"
}
```

时间轴不变量：首段从 0 秒开始，每段起点等于前一段终点，段长为 10–15 的整数秒，末段终点等于 `production_timeline_seconds`。段长只在这里计算一次，下游切片、提交与裁剪都必须复制 `duration_seconds`，不得重新舍入。

`predicted_output_seconds` 是 H3 实际会返回的原始时长；它总是略长于 `duration_seconds`（10–15 秒区间内多 2–16 帧，即 0.083–0.667 秒），且偏差随请求时长非单调变化。原始时长不能当作剪辑表——拼接前必须裁回 `duration_seconds`，否则偏差会累积并让母带音频失步。公式与实测证据见 [architecture.md](architecture.md)。

### `GET /api/mv/jobs`

返回最近 100 条任务的摘要：`id`、`title`、`status`、源时长、生产时间轴、舍弃尾差、`segment_count`、`master_url`、错误信息与创建时间。

### `GET /api/mv/jobs/:id`

返回单个任务的完整形态，含所有分段与各自的 `audio_url`。段 WAV 的 URL 形状与 AutoDL 参考音频一致（`/media/mv/<id>/segments/S01.wav`），可直接作为 `reference_audio_urls` 提交。

### `DELETE /api/mv/jobs/:id`

删除任务、其分段记录，以及 `media/mv/<id>/` 下的母带与切片。源素材与其它任务不受影响。

## MV 制作层（概念 → 分镜 → 生成 → 合成）

这一层把"切好的音频"变成"一支成片"。每个接口都返回与 `GET /api/mv/jobs/:id` 相同的完整任务形态，页面刷新一次即可。实现细节见 [mv.md](mv.md)。

### `POST /api/video-continuation/preview`

本地抽取末秒 12 帧分镜图（ffmpeg，不调用模型、不产生费用）。请求体 `{ "asset_id": number, "continuation_mode": "contact_sheet" }`（接口也兼容 `last_frame` / `none`）。要求素材已下载到本地（否则 409 `CONTINUATION_SOURCE_NOT_LOCAL`），结果缓存于 `media/continuations/asset-<id>-<mode>.jpg`，返回 `{ mode, url: '/media/...', width, height, stamped, labels }`。非法模式返回 400 `CONTINUATION_MODE_INVALID`。

### 续写视频的提交链路

详情页「续写视频」按钮**不弹窗、不直接提交付费生成**：点击后直接抽出末秒 12 帧分镜图，并把原视频的素材（人物/场景参考图与音频）一并装进右侧「生成与编辑」（Composer）的补充图片；分镜图放在补充图片末尾占 `<Picture K>`（K≥2，按 H3 规范禁止作为 `<Picture 1>` 首帧喂入）。「下一段、时长、画幅」与提交都在「生成与编辑」里完成，提交 `POST /api/generate/video` 时可附带：

```json
{ "continuation_review_sheet_url": "/media/continuations/asset-123-contact_sheet.jpg" }
```

服务端按该 URL 在 `reference_image_urls` 中的位置确定性计算 K，并在所有 H3 改写之后追加「续写说明（硬约束）」：写明 `<Picture K>` 是末秒 12 帧分镜图、按 H3 规范禁止当 `<Picture 1>` 首帧喂入、仅供人眼核对运动方向与相位、运动接续以提示词文字为准、不重演 12 格、不画网格/白线/时间码、人物外观只由 `<Subject X>` 保持。未提供 `continuation_review_sheet_url` 时走普通生成，不追加续写说明。

### `POST /api/mv/jobs/:id/lyrics`

```json
{ "lyrics": "歌词全文", "character_bindings": ["概念第一个角色的人物 id", "概念第二个角色的人物 id"], "lead_singer_ids": ["主唱 A id", "主唱 B id"], "scene_ids": ["场景库 id"], "intro_offset_seconds": 24, "outro_offset_seconds": 0 }
```

更新歌词、主唱、角色绑定、固定场景与前后留白。`character_bindings` 按 `concept.characters` 顺序一一对应，数量必须一致，每项为非空人物 id，且不能重复；派生 `character_ids` 用于参考素材。返回相同顺序的绑定，未绑定的位置为 null。重做概念清空绑定；缺失绑定时禁止写分镜和提交视频。已有概念时不能直接修改 `character_ids`。主唱支持多人；两类人物去重后合计最多 9 人，提交时仍受图片与音频参考数量限制。`scene_ids` 最多 8 个，首次选用时由服务端从场景库生成快照；保留已选 id 不会刷新快照，移除后重新选用才读取库的新设定。返回任务含 `lead_singer_ids` 和 `scenes`（id、名称、描述、可选参考图），旧任务默认空数组。选角和场景描述参与概念、分镜及视频提示词；场景参考图参与视频参考，模型图仍是场景库的设计资料。歌词会被重新解析：重复块 → 副歌段 → 段落结构 → 按段落重新分配到各片段。返回完整任务。

### `PATCH /api/mv/jobs/:id/continuation-mode`

请求体 `{ "continuation_mode": "last_frame" | "none" | "contact_sheet" }`，保存任务级分段接帧方式并返回完整 MV 任务（`loadMvJob` 含 `continuation_mode`，缺省为 `'last_frame'`）。非法值返回 400 `MV_CONTINUATION_MODE_INVALID`（经 `CONTINUATION_MODE_INVALID` 校验），任务正忙返回 409 `MV_TIMELINE_BUSY`。三种取值语义：

- `last_frame`（默认，旧行为）：除首段外强制提取前段保留区间末帧并作为参考图锚点，前段成片就绪后才能提交。
- `contact_sheet`：提取前段保留区间最后 1 秒的 12 帧（4×3）分镜图，排在场景与人物参考之后占补充图片 `<Picture K>`（K≥2，不当首帧），按 H3 规范仅供人眼核对运动、运动接续写成文字，要求前段成片就绪。
- `none`：不接入前段末帧或分镜图，也不因前段未就绪而阻断提交，只按人物原型 `<Subject X>`、场景与本段分镜继续。

### `POST /api/mv/jobs/:id/concept`

从歌词的段落结构生成整支 MV 的视觉世界、人物与影像质感（走当前 `chat` 能力绑定）。概念写进 `meta_json.concept`，所有片段共用。没有歌词时返回 `MV_LYRICS_REQUIRED`。

返回的 `concept` 形如：

```json
{
  "title": "Unexpected Love",
  "logline": "一句话概述",
  "visual_world": "人物、地点、光线、时间的总体设定",
  "characters": [{ "name": "他", "description": "外观与状态" }],
  "style_lead": "影像质感",
  "notes": ["给分镜的提醒"]
}
```

### `POST /api/mv/jobs/:id/segments/:segmentId/plan`

给一个片段写分镜：画面、动作、摄影、关键句、衔接。请求带上这一段分配到的歌词与上一段的结尾（上一段还没有分镜时，只有时间位置）。结果写进 `mv_segments.plan_json`，可以随时重写。没有概念时返回 `MV_CONCEPT_REQUIRED`。

### `POST /api/mv/jobs/:id/segments/:segmentId/submit`

编译提示词并提交视频生成：

- 提示词 = 概念 + 分镜 + 逐字歌词（`<d>[English] ...</d>` 块），译文不发。
- `reference_audio_urls` 只含本段母带切片，对应唯一的 `ref_audio_0` / `<Audio 1>`；人物卡声音不加入。全曲母带在最终合成时铺一次。H3 改写后重新附加音频与局部演唱时间约束；提示词不能保证模型逐帧遵循，仍须验片。
- 提交前必须确认人工分段，否则返回 `MV_MANUAL_SPLIT_REQUIRED`。人工切点由用户试听决定，ASR 只提供时间参考，不否决已确认切点。
- 首段之后，服务端要求前段生成状态为 `completed` 且本地视频为 `ready`，否则返回 HTTP 409 / `MV_PREVIOUS_FRAME_REQUIRED`，不提交上游。按最终合成的 24fps 保留区间抽取最后一帧，放在参考图数组第一位（`<Picture 1>`）；不使用模型生成超出计划时长的尾部。视频太短无法取帧时返回 `MV_END_FRAME_MISSING`。
- 续唱边界要求同一演唱者、连续口型与动作，禁止切镜、重新起唱和重复歌词；标注“下段续唱”的本段末尾不得提前收口或结束动作。连续性约束会在 H3 提示词改写后重新附加。
- 填了人物原型时，只加入原型图和身份绑定，图片编号排在实际末帧及场景参考之后。人物卡音频及其声音编号不进入 MV 提示词。末帧以 H3 多图参考输入。
- `optimize_mode: 'h3_style'`，`idempotency_key` 为 `mv:<job>:<segment>:<attempt>`：同一段重复提交会递增 attempt，不会覆盖上一条。
- 没有分镜时返回 `MV_SEGMENT_PLAN_REQUIRED`；人物原型只支持 autodl / minimax 视频族。

提交后这一段的 `generation_id` 指向一条普通的 `generations` 记录，视频在 `media_assets` 里，可以在素材库看到。

### `POST /api/mv/jobs/:id/segments/plan-all`

给所有还没有分镜的段依次写分镜。**串行**执行：每一段的分镜都以上一段的结尾为锚点，并行写就会互相看不见。返回完整任务，外加 `batch: { planned, failed: [{ segment_id, message }] }`。失败的那几段可以单独重试。

### `POST /api/mv/jobs/:id/segments/submit-all`

给所有已写分镜、但还没有视频的段提交生成。**每一段都是一次计费的上游调用**，所以请求体必须带 `confirm: true`，否则返回 `MV_SUBMIT_ALL_CONFIRM_REQUIRED`（消息里带待提交段数）。只提交当前前段已就绪的片段，不自动等待或续交。返回完整任务，外加 `batch: { submitted, failed: [{ segment_id, message }], waiting: [{ segment_id, message }] }`；等待前段末帧的段归入 `waiting`，不计为失败或已提交。

### `POST /api/mv/jobs/:id/asr`

让本机 ASR 逐段识别当前已裁好的音频文件，把每段的局部词级时间戳及 `audio_path` 存进 `mv_jobs.meta_json.asr.clips`；切片全局时间戳由局部结果加起点得到。确认歌词决定显示正文，切片 ASR 提供主要时间，纠正错词并剔除多余转写；漏识别的确认歌词使用母带 ASR 匹配时间补齐，并标记估计时间待试听核对。母带转写仅作补齐时间参考。人工分段要求切片识别结果与当前 `audio_path` 一致；缺失或失效时不显示旧结果或按比例分配的歌词。纯音乐符号不作为歌词。默认只更新时间参考，不改变人工切点或分镜。请求体 `replan: true` 仅在已确认人工分段后重写分镜；未确认时返回 `MV_MANUAL_SPLIT_REQUIRED`。不再根据 ASR 自动切分。返回完整任务，外加 `batch: { transcribed, replanned }`。引擎是本机 `faster-whisper`；不可用时返回 `MV_ASR_UNAVAILABLE`。

### `POST /api/mv/jobs/:id/segments/:segmentId/asr`

重新识别指定片段，需要已确认人工切点、已有完整 ASR 参考和 MiniMax ASR 密钥。本地和 MiniMax 同时识别该切片，根据歌词词汇匹配和每词时长启发式选取结果；MiniMax 可能产生费用。只替换该段切片转写并清除该段旧验收，保留切点、分镜和视频；页面按歌词表原文分行，时间来自选中引擎匹配到的词；未完全识别的句子标记待核对，原始转写单独保留。自动评分不能保证准确，仍需试听核对。MiniMax 失败时保留本地识别结果并在页面提示；本地识别失败时返回错误并保留原结果。

### `POST /api/mv/jobs/:id/split`

人工重切请求：`{ "cuts": [13, 26, 27, ...], "discard_previous": true }`。只传内部整秒切点，0 与生产时间轴终点自动补齐。切点必须严格递增，每段支持 1–15 秒，无 10 秒下限。非法切点返回 `MV_MANUAL_CUTS_INVALID`，原分段保留。新切片独立写入、逐样本还原母带校验通过后，事务替换全部分段，清除旧分镜、视频绑定、验收与合成指针；历史生成及素材文件保留。该操作不调用 ASR、分镜模型或视频模型。

### `POST /api/mv/jobs/:id/discard-videos`

请求 `{ "confirm": true }`，弃用当前任务全部分段视频绑定及验收信息，关闭自动验收重试；保留切点、分镜、历史生成和素材文件。返回完整任务。

任务读取返回 `manual_boundaries: number[] | null`，用于恢复已保存裁点。前端从母带实际采样绘制 Canvas 波形，优先使用 WebGPU，缺少可用 GPU 时使用 Canvas 2D。点击波形添加整秒裁点，黄色竖线可拖动或使用方向键调整，Delete 删除；相邻裁点及末裁点至曲尾超过 15 秒的区间标红，全部有效后才能保存。

### `POST /api/mv/jobs/:id/verify`

验收：把已经生成的片段再听一遍，和母带时间轴对表。请求体可带 `regenerate: false` 只检查不重生成。默认行为是**验收不过就自动重新提交这一段**（同一份提示词、同一份时间轴），每段最多 `max_verify_attempts`（默认 3）次。返回完整任务，外加 `batch: { verified, failed }`。

### `POST /api/mv/jobs/:id/segments/:segmentId/verify`

只验收一段，行为同上，返回完整任务外加 `verification`（这次验收的结论）。

### `POST /api/mv/jobs/:id/assemble`

把各段的视频裁回精确秒长、归一分辨率后拼接，铺上母带音轨，产出 `media/mv/<id>/final-<uuid>.mp4`。同一 MV 项目共用一条画廊记录，每次成功合成追加一个 `media_assets` 视频版本，旧版本保留；分段生成尝试不出现在画廊列表。任一段没有生成完返回 `MV_SEGMENT_VIDEO_NOT_READY`（或 `MV_SEGMENT_VIDEO_MISSING`）。结果写进 `meta_json.assembly`。

## Agent 会话（P0）

服务端工具调用循环：用户输入 → 模型决定是否调用工具 → 服务端执行工具 → 结果回填模型 → 循环直至总结或预算用尽。聊天走当前 `chat` 能力绑定（自动适配 `chat_completions` / `anthropic_messages` / `responses` 三种线格式），生成类工具走 `image` / `video` 能力绑定。

### `GET /api/agent/tools`

返回工具目录（名称、描述、JSON Schema 参数）。当前 8 个：`list_generations`、`get_generation`、`generate_image`、`generate_video`、`analyze_storyboard`、`direct_storyboard`、`analyze_video_reverse`、`compile_video_reverse`。只有读与创建，无删除类工具。

`analyze_video_reverse` / `compile_video_reverse` 是视频反推的两阶段工具，确认门在工具层就生效：未带 `user_confirmed: true`（或 `user_skipped_confirmation: true`）调用 `compile_video_reverse` 会直接返回工具错误，模型无法自行推进到提示词阶段。经 agent 转述的确认在库里记为 `source: "agent-relayed"`，与用户在界面上的直接确认区分开。详见「视频反推」一节。

### `GET /api/agent/sessions`

会话列表，按 `updated_at` 倒序，`?limit=`（1-100，默认 50）。

### `POST /api/agent/sessions`

```json
{ "title": "可选，留空时取首条用户输入前 60 字" }
```

返回 201 + 会话行（`id`、`status`、`model`、`meta_json`…）。

### `GET /api/agent/sessions/:id`

会话详情 + `messages` 数组（`role` ∈ `user` / `assistant` / `tool_result`，`content_json` 含文本、`toolCalls` 或工具输出）。消息里只存 URL，base64 永不入库。

### `POST /api/agent/sessions/:id/turn`

```json
{ "text": "用户输入（必填，≤16K 字符）", "images": ["/media/... 或 data URI，可选附图"], "max_rounds": 8, "max_tool_calls": 12 }
```

同步等待整个循环完成后返回：

```json
{
  "session_id": 1,
  "status": "completed | budget_exhausted | cancelled | failed",
  "messages": [ /* 本次 turn 新增的全部消息（含 user/assistant/tool_result） */ ],
  "steps": [ /* 模型调用与工具执行的逐步记录（耗时、usage） */ ],
  "usage": { "promptTokens": 84, "completionTokens": 14, "reasoningTokens": 0 }
}
```

语义要点：

- **同会话互斥**：运行中再发 turn 返回 409 `AGENT_SESSION_BUSY`。
- **并行工具调用**：一批 `tool_calls` 全部执行完才进入下一轮模型调用。
- **幂等防重放**：生成类工具的幂等键为 `agent-{sessionId}-{historyLen}-{toolCallId}`，网络重试同一 tool_call 不会重复扣费；不同意图各自创建任务。
- **预算**：默认 8 轮 / 12 次工具调用（上限 16/24），可通过 env `AGENT_MAX_ROUNDS` / `AGENT_MAX_TOOL_CALLS` 或请求字段覆盖。用尽时以 `budget_exhausted` 收尾，并把预算提示回填给模型。
- **工具失败不中断**：错误以 `isError` 的 `tool_result` 回填，模型自行决定重试或解释。
- **生成不等待**：`generate_image` / `generate_video` 提交即返回任务（对齐 202 语义），模型可用 `get_generation` 查询进度。
- **限流**：走与 HTTP 生成路由同一 `GENERATE_RATE_LIMIT` 桶（会话键）。
- **附图**：`images` 最多 12 张，接受本机 `/media/` 地址、`http(s)` URL，以及前端直选的 `data:` URI；data URI 会先落盘成 `media/refs/<sha256>.<ext>`，会话消息、会话 meta 与上游请求里都只保留 URL（base64 永不入库）。
- **取消语义**：`/cancel` 中止本地循环；被取消的 turn 以 HTTP 200 + `status: "cancelled"` 收尾，会话回到 `active`，用户的输入保留在会话里（不是 502 故障）。

### `POST /api/agent/sessions/:id/cancel`

中止运行中的 turn（`AbortController`），返回 `{ cancelled, running }`。已提交到上游的生成任务不撤回，仅停止本地循环。

### `DELETE /api/agent/sessions/:id`

删除会话与全部消息（`ON DELETE CASCADE`）。若 turn 在跑会先取消。

## 视频反推（MiniMax H3 反推方法）

把一段**已经拍成的视频**反推成可提交的 H3 提示词。整条链路刻意分成三段，关键是**确认这一步无法被跳过**：

1. `POST /api/video-reverse/analyze`：观察 + 理解，只交付「内容复述 + 叙事理解 + 目标保留项 + 待确认疑问」，**不交付提示词**，结束后停在 `awaiting_confirmation`。
2. `POST /api/video-reverse/runs/:id/confirm`：记录用户确认，可附带纠正（纠正会覆盖第一阶段的相应结论）。
3. `POST /api/video-reverse/runs/:id/compile`：才产出提示词。未确认就调用返回 409 `VIDEO_REVERSE_CONFIRMATION_REQUIRED`。

### `GET /api/video-reverse/modes`

返回 `AUTO` / `T2VA` / `I2V` / `DUAL` 四种交付模式与 4–15 秒的时长边界。

### `POST /api/video-reverse/analyze`

```json
{
  "video_url": "/media/clip.mp4 或 http(s) 地址或 data URI（必填）",
  "mode": "AUTO | T2VA | I2V | DUAL，默认 AUTO",
  "theme": "可选：用户指定主题",
  "instruction": "可选：补充要求",
  "duration_seconds": "可选：目标生成时长，4-15 整数",
  "frame_limit": "可选：抽样帧数 2-24，默认 12",
  "sample_at": "可选：指定采样时刻数组（秒），最多 24 个"
}
```

返回 201 + 反推记录：`id`、`status`、`probe`（时长/分辨率/帧率/音轨实测事实）、`frames`（每帧的 `ptsSeconds`、`ptsExact`、`url`）、`understanding`（`restatement`、`narrative`、`retentionTargets`、`keyQuestions`、`shots`、`facts`）。此时 `deliverable` 为 `null`。

证据纪律（实现里硬约束，不依赖模型自觉）：

- `facts[].state` ∈ `observed` / `uncertain` / `user_requested`，`facts[].channel` ∈ `frame` / `audio`；越界值一律降级，不原样透传。
- 帧是**离散采样点**，不是连续视频；`ptsSeconds` 是 ffprobe/ffmpeg 实测的源时间轴时刻，读不到精确值时 `ptsExact: false`，绝不伪造。
- 候选切镜来自 ffmpeg scene 检测器，属于启发式：对真实硬切会晚报 1–2 帧，也可能漏掉叠化/闪白切镜。它会尽量占用一个采样点，但**不是**镜头边界的结论。
- 模型若在第一阶段就吐出 H3 交付块，解析层会把它剥掉并置 `understanding.leakedDeliverable: true`。
- 抽帧以下采样 JPEG 的 data URI 形式进入模型请求；库里只存 `/media/video-reverse/<id>/frames/*.jpg`，base64 永不落库。

### `POST /api/video-reverse/runs/:id/confirm`

```json
{ "confirmed": true, "corrections": "可选：用户对理解的纠正" }
```

或用户明确表示不用确认时：`{ "skipped": true }`。两者都不给返回 400。确认来源记为 `user-api`。

### `POST /api/video-reverse/runs/:id/compile`

```json
{ "mode": "可选：T2VA | I2V | DUAL，覆盖记录上的模式", "duration_seconds": "可选：4-15" }
```

返回 `deliverable`：`mode`、`durationSeconds`、`t2va`（H3 三字段块，I2V 模式为 `null`）、`i2v`（逐镜生产包：`sharedVisualAnchor`、`shots[].referenceFramePrompt/motionPrompt/constraints`、`assemblyNotes`）、`intentionalDeviations`、`audioHandoff`、`validation`。

`validation` 是**确定性校验的结果，不是模型的自我评价**：`t2va` 由 `validateH3Prompt` 走一遍既有 H3 校验器，通过才 `ok: true`，失败如实填 `message`。I2V 逐镜包不是六段式，标记为「不适用」而不是「通过」。源片超过 15 秒时按官方单次上限截断，并在交付里要求拆成多个任务。

### `GET /api/video-reverse/runs` / `GET /api/video-reverse/runs/:id` / `DELETE /api/video-reverse/runs/:id`

列表（`?limit=` 1-50、`?offset=`）、详情、删除。删除会连带清掉 `media/video-reverse/<id>/` 下的源片与抽帧。

## vchat（带视频的 Agent 会话）

普通 Agent 会话的 turn 是 JSON，附件是 data URI 图片——视频**装不进这个通道**（base64 膨胀 + body 上限），而且多数 chat 模型本身也吃不下视频。vchat 因此有自己的一条路：**原始字节上传**，再在附件阶段决定「直传视频」还是「抽帧」。

会话本身复用 `agent_sessions` / `agent_messages`（与普通会话同一个库、同一条工具循环），所以列表/详情/删除仍用 `/api/agent/sessions*`。

### `POST /api/vchat/uploads`

**不是 JSON**：请求体就是视频原始字节，`Content-Type` 用文件真实类型（`video/mp4` 等；`application/octet-stream` 也接受，会按容器头部嗅探）。

- 落盘为内容寻址的 `media/refs/<sha256>.<ext>`：同一份字节重复上传不会多占空间。
- 落盘后立刻用 ffprobe 校验；**不是真视频（读不出视频流）会删掉文件并返回 `400 VIDEO_UNREADABLE`**，不会留下一个后续才炸的坏文件。
- **默认不限视频体积**：服务端边收边写临时文件并同步计算 sha256，收完校验后再改名到内容寻址的 `media/refs/<sha256>.<ext>`，不把整段视频缓存在内存里；同一份字节重复上传只留一份。空 body → `400 VCHAT_UPLOAD_EMPTY`。仅当运维显式设置正数 `VIDEO_REVERSE_MAX_SOURCE_BYTES` 时才启用可选上限：`Content-Length` 或累计字节超限立即返回 `413 VCHAT_VIDEO_TOO_LARGE` JSON，响应后丢弃剩余请求体、不提前断开连接。前端上传失败的「本地选帧」直接进入不经过此接口的 `#/keyframes` 页面。

```json
{
  "url": "/media/refs/<sha256>.mp4",
  "absolute_url": "http://127.0.0.1:3001/media/refs/<sha256>.mp4",
  "sha256": "…", "bytes": 58188,
  "probe": { "durationSeconds": 6.02, "width": 320, "height": 240, "fps": 10,
             "hasVideo": true, "hasAudio": true, "videoCodec": "h264",
             "audioCodec": "aac", "audioChannels": 1 },
  "audio": { "status": "present", "codec": "aac", "channels": 1 }
}
```

### `POST /api/vchat/sessions/:id/turn`

```json
{ "text": "反推一下这段视频", "videos": ["/media/refs/<sha256>.mp4"] }
```

`videos` 最多 3 个，只接受本机 `/media` 地址、`http(s)` 地址或内联 data URI。响应与 `/api/agent/sessions/:id/turn` 完全一致。

附件处理与诚实性约束：

1. **配了 `video_understanding` 绑定且视频不超过 50MB** → 把视频本体以 `data:video/mp4;base64,…` 直传给该模型。此时**不再叠加采样帧**，并且事实块改写成「视频本体已随本条消息发出」，不会再说自己在看离散帧。
2. **没配绑定，或视频超限** → 退回确定性抽帧：按源时间轴抽帧（默认 8 帧）作为图片 + 实测时间事实（时长/帧率/音轨/候选切镜）。超限时会把原因同时写进给模型的事实块和返回给前端的说明里——**不静默降级**。
3. 无论哪条路，**库里只存 `/media` 地址，永远不落 base64**。发出去的那一份才内联成字节，这个替换只作用于请求体。
4. 用哪条路、以及模型实际收到了什么，在事实块里对模型明说：只给帧时必须写死「你看到的是离散采样帧，不是连续视频」，否则模型会把补出来的结局讲得跟看见了一样。

### `POST /api/vchat/sessions/:id/cancel`

与 `/api/agent/sessions/:id/cancel` 同义（同一个运行中控制器）。

## 存储管理

### `GET /api/storage`

返回媒体大小、文件数、数据库大小、孤立文件清单和数量。`mediaBytes`/`mediaFiles` 递归统计整个 `MEDIA_DIR`（含 characters、refs、MV、long-video、previews 等子目录），跳过符号链接与目录联接。`orphanFiles` 只包含顶层、符合本应用生成产物命名（`image|video|audio|file-<generation>-<index>-<timestamp>...`，含 `.post` 变体）且没有被任何 `media_assets.local_path` 引用的文件；手工文件、未知命名和嵌套文件不计入，也不会被清理。

### `POST /api/storage/cleanup`

默认预览：

```json
{ "confirm": false }
```

确认删除：

```json
{ "confirm": true }
```

确认清理时会强制重新扫描，只删除上一条定义的候选清单；未知命名文件与嵌套目录（如 `refs/`、`long-video/`）不在清理范围内。生产或重要数据环境中应先检查预览结果，再确认清理。
