# 模仿 H3：MV 母带音频复用

## 证据（2026-10-29）

- 本地 #893 v3（asset 7247）原提示词 + 3 图 + S01 母带，14 秒、16:9，官方 Context-IR 任务 `457651112333554` 成功；返回原文在 `output/context-ir-893-v3/enhanced-prompt.txt`。它定义 Audio 1 为实际歌曲音轨，summary 使用 `[reference generation + audio reuse]`，retention 使用 `fully_copy`，正文引用 Audio 1。它同时新增环境声、歌词转写与结尾静音，不能把全部输出当作正确答案；本次没有视频生成结果证明质量提升。
- 官方 Ref 指南：https://github.com/MiniMax-AI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md 。本次 GitHub raw 访问失败，通过官方模型仓库的镜像文件读取：https://hf-mirror.com/MiniMaxAI/MiniMax-H3/raw/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md 。第 3、4.2、5.4、6 节明确：完整最终音轨用 fully_copy，音色用 reference；正文可以引用实际音源；只属于复用歌曲的歌词提示不创建额外说话人；配乐章节可以明确复用歌曲，而非强制 N/A。
- 官方音频复用完整案例：https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/README.md 的 case-Ref2VA。复用背景音乐与参考声音分别使用 partially_copy / reference；不是完整歌曲 MV。
- 社区 MV 实例：https://github.com/animede/Minimax-H3-lipsync-mv 。作者 README 声明提供 90 秒、1024×768、24fps 成片，并采用 Audio 1 fully_copy、只让歌手对口型、不猜歌词、最终使用原曲的流程。视频：https://github.com/animede/Minimax-H3-lipsync-mv/blob/main/examples/minimax-h3-lipsync-mv-sample.mp4 。已读取项目说明，未下载试听或验收该成片；其本地 Vocal Lock、分离人声及后期换原曲不等同于 AutoDL 工作流能力，不据此保证本项目保留母带。
- 官方亮点页：https://platform.minimax.cn/docs/guides/video-prompt 。其中“审美 MV”是场景分类，当前展示的小厨房创意视频并不是歌曲对口型案例。飞书详细手册需要登录，未取得其内容。

## 本次落点

只处理用户明确声明的母带歌曲复用；不因有音频输入自动判成 MV。识别本项目 production brief 的 `is the exact master-song slice` 等明确表述；原有 MV 显式 masterSong 标记继续可用。

- 写手收到优先于普通音色规则的 MV 合同：实际音源可在镜头中引用；歌手跟随已有音轨、剧情演员不演唱；没有歌词或实测入点时不得听写猜词或推测时间；不增加环境声、重唱、重复歌词、淡出或结尾静音。
- Subject 装配器为母带输出 Audio 定义、audio reuse 摘要和 fully_copy 保留关系；保留摘要与正文的实际音源标签，不再把它们作为音色批注删掉。完整母带复用的声音章节由装配器固定为无新增环境声、只使用原歌曲。
- 格式校验允许带实际音频输入的 `[reference generation + audio reuse]` / `[reference generation + audio reference]`；没有音频输入不放开音频任务类型。
- 普通人物音色样本路径保持原行为。本次不全面改写它的历史合同，也不接入新的音频理解模型、Vocal Lock 或生成工作流。

## MV 专用提交路径接入（2026-10-29）

`compileMvProductionBrief` 现在把英文视觉 JSON 确定性编译成六段 H3 提示词；现有 MV 提交入口直接使用其返回值。模型继续只写视觉中间稿，不负责生成引用编号、音频合同或六段结构。

- Character / Image / Audio 编号转换为 Subject / Picture / Audio 标签，沿用实际出站参考顺序；选定歌手、非演唱演员、上段尾帧及跨段演唱约束保留。
- 镜头连续时间区间转为 `[Shot N]`，后续镜头使用原切点的毫秒时间戳。没有添加歌词转写或人声入点。
- Audio 1 使用 audio reuse / fully_copy；环境声为 N/A，删除旧模板自动加入 subtle scene ambience 的要求。
- `promptsama-mv-v1` 保留为数据库中的既有 MV 管线标记，重试仍使用保存的原稿，避免再次改写；它不是官方 H3 格式名称。历史任务不会自动重编译，新生成使用六段稿。

真实 #893 v3（asset 7247）的本地转换结果：14 秒、16:9、3 图、1 音轨，切点 0 / 5 / 9 / 14 秒，全部视觉字段除引用标签替换外逐字保留；歌手 Subject 1、演员 Subject 2，六段结构校验通过。复核脚本为 `output/verify-mv-893-h3.mjs`，结果为 `output/context-ir-893-v3/local-six-section-prompt.txt` 和 `local-six-section-check.json`。未发送上游请求。

## 锁定演唱时间轴（2026-10-29）

- 证据：本地 gen 895（MV 任务 1 的 S01，母带《Unexpected Love》）提交给模型的稿子只有一句 `Selected visible singers follow the actual vocals in <Audio 1>. During instrumental passages, no singing mouth movements.`；母带 ASR 显示这一段 11.24s 才开口，写手却在 `[Shot 2] At 00:05.000` 里写了"opens his mouth into lip-sync"。开口早了 6 秒，词也就跟着乱。稿子全文见 `generations.db` 的 `generations.prompt`（id=895）。
- 证据：母带 ASR（`meta.asr`）给出全局词级时间戳；`shared/mv-cues.ts` 的 `buildSegmentCues()` 把它切成每段的 cue sheet（段内秒、逐词时间、器乐窗口）。时间事实本来就有，只是没有进最终提示词。

落点：

- `compileMvVocalSchedule()` 把 cue sheet 编译成 `detailed_description` 里唯一一段声音时间表：逐段写清「哪一秒到哪一秒没有声音」和「哪一秒到哪一秒唱哪一句」，词行只写实测到的词。`overall_soundscape` 仍是 `N/A`，声音时间不写进别的节。
- 写手不再描述演唱：`mvProductionMessages()` 要求制作稿里不得出现 singing / lip-sync / mouth movement 之类的断言，`parseMvProductionProse()` 对这类稿子确定性拒收（`mentionsVocalPerformance()`），避免模型自己编一个开口时刻和母带打架。
- 没有测到时间轴的段落写「no measured vocal timing」，宁可不出声也不猜。
- 验收边界不变：提示词只约束画面里的嘴，成片音轨仍然铺母带（`server/mv-assemble.ts`），片段验收仍按开口时间与器乐段开口判定（`evaluateSegmentClip()`）。

## 验收范围

针对性测试覆盖写手 MV 路由、母带与音色区别、音源标签和摘要保留、声音章节约束、官方格式校验及重复装配幂等；同时运行人物、对白与分镜回归及 TypeScript 编译。未调用新的真实 Chat 或付费视频生成，因此写手实际遵循率、工作流歌曲复制与口型效果仍需独立实测。
