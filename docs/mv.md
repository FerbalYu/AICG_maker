# MV 制作台

一支音乐视频在 GrokMaker 里的完整链路：歌曲 → 整数秒片段 → 每段一条分镜 → 每段一次视频生成 → 合成成片。

入口：素材库右上「工作区 → MV 制作」（`#/mv`）。

「选角与场景」按出镜角色、演唱人员、拍摄场景排列，优先完成角色绑定。角色逐行显示待绑定/已选择/重复状态和总进度；角色设定与场景长描述默认折叠，人物名称与参考图缩略图在选择后回显。底部统一保存，缺少或重复绑定时禁用保存并显示修复方式。主唱支持多人；概念建立几个角色，就显示几个独立的单选绑定位，每个角色必须绑定一位不同的人物原型。绑定保存后用于分镜和视频；缺失绑定时拦截写分镜与视频提交，重做概念后须重新绑定。主唱身份随设定传入概念、分镜和视频提示词，轮唱或共同出镜跟随母带已有声部。场景复用现有场景库，可从 MV 视觉世界预填草稿，保存后点击「生成模型图」，再「用于本片」。最后点击「保存设定」才固定到 MV；场景快照不随库后续编辑变化。已有参考图随视频请求提交，场景模型图用于设计查看。未保存时执行后续操作会提示先保存，已生成的概念、分镜与视频不自动重做。

场景编辑区提供「生成提示词」和「用图片接口生成」：先按名称与固定描述生成可编辑的空场景图片提示词，再用当前图片接口出一张 16:9 参考图，成功后回填预览。也可直接填写提示词，或保留原有选图上传。点击「保存场景」才保留参考图；生成失败保留当前提示词与旧图。图片提示词是本次编辑草稿，图片生成记录保存在素材库；原有灰盒场景模型图功能继续保留。

## 为什么是这个结构

模型生成不了三分钟的连续画面，只能生成十几秒的一条。所以 MV 的难点不在"生成"，在**对齐**：三分钟的母带要怎么切、每一段该拍什么、切出来的画面怎么和声音对得上、每段的时长怎么和整首歌对得上。这个页面把这四件事拆成四个可单独重做的阶段。

## 阶段

| 阶段 | 接口 | 做什么 |
| --- | --- | --- |
| 建任务 | `POST /api/mv/jobs` | 上传音频，解码成 48kHz 立体声 PCM 母带，按整数秒切段（10–15s/段） |
| 听母带 | `POST /api/mv/jobs/:id/asr` | 本机 ASR 听一遍母带，拿到词级时间戳；`replan: true` 会按新时间轴重写全部分镜 |
| 定概念 | `POST /api/mv/jobs/:id/concept` | 从歌词的重复结构推出整支 MV 的视觉世界、人物与影像质感 |
| 写分镜 | `POST /api/mv/jobs/:id/segments/:segmentId/plan` | 给这一段写画面/动作/摄影/关键句，并接上一段的结尾 |
| 批量写分镜 | `POST /api/mv/jobs/:id/segments/plan-all` | 依次给所有没分镜的段写（串行，上一段是下一段的锚点） |
| 生成 | `POST /api/mv/jobs/:id/segments/:segmentId/submit` | 编译成 H3 提示词提交生成，参考音频是这一段在母带里的切片 |
| 批量生成 | `POST /api/mv/jobs/:id/segments/submit-all` | 提交所有已分镜但没视频的段（每段一次计费调用，需 `confirm: true`） |
| 验收 | `POST /api/mv/jobs/:id/verify` | 把生成的片段再听一遍，和母带时间轴对表；不过就自动重生成 |
| 合成 | `POST /api/mv/jobs/:id/assemble` | 每段裁回精确秒长后拼接，铺上母带音轨 |

人物介绍不进入分镜正文：分镜请求和视频提示词仅列人物代号、选角身份与绑定关系，不拼接概念人物介绍或人物库描述；分镜规则禁止复述年龄、外貌、身材、气质、服装介绍，外观由绑定参考素材固定。已有分镜不会自动改写。

分镜中的画面、动作、摄影、衔接和关键句均为视觉说明，不生成对白、旁白或独白。提交视频时默认使用英文 production brief，演唱与歌词直接跟随 Audio1，不再插入歌词转写、逐词估计表或 `[VOCAL TIMING]`。只保留简短约束：器乐期间不做演唱口型，仅主唱跟随原音频。规则更新不会自动重做已有视频，重新提交 MV 片段时采用新规则。

## 母带是唯一时钟：为什么必须听一遍

成片铺的是母带音轨，模型自己唱的那条音轨会被丢掉。所以画面里的嘴必须对齐**母带**，而不是对齐模型生成的那条音轨。

按字数把歌词摊到片段上只能得到"大概在第几秒"。实测《Unexpected Love》：14 个有歌词的片段**全部**错位超过 2 秒，平均错位 39 秒，最大 118 秒。具体例子：

- S06（75–90s）按字数摊到了副歌，而母带这一段是第二段主歌开头（79.96s 才开口）；
- S14/S15 按字数摊到了副歌歌词，母带 189.5s 之后是尾奏，根本没有人声；
- 第一句人声真实在 11.24s，而按歌词表猜的前奏是 24s。

听一遍母带之后，这些都变成了事实。

### ASR 引擎

**默认：MiniMax 官方语音识别**（`server/minimax-speech.ts`）。`POST https://api.minimax.cn/v1/speech_to_text`，Bearer 鉴权，`timestamp_level=word` 返回词级时间戳——是强制对齐的结果，不是从文本里猜的，所以唱出来的人声也能对上时间。

- 关键配置：`MINIMAX_ASR_API_KEY`、`MINIMAX_ASR_BASE_URL`、`MINIMAX_ASR_MODEL`（默认 `asr-1.0`）。不配置 `MINIMAX_ASR_API_KEY` 时自动退回本地引擎。
- **只解母带一次，切片从母带切出来**（`sliceTranscriptToWindows()`）。原因：官方 ASR 拒绝短切片（`422 No clear speaker was detected`，器乐段没有人声），本地 faster-whisper 在切片上又会幻觉——同一段 14 秒母带切片连跑三次给出"🎵🎵🎵"、"This is the end of this video."、"Outro" 三个互相矛盾的结果。
- **喂 16 kHz 单声道**（`extractAudio()` 的产物）。官方文档也是这个建议；实测 48 kHz 立体声原文件解出来的词更少、时间更乱。
- **母带分块解**（`splitAudioIntoChunks()`，默认 120 秒一块、重叠 6 秒，`MINIMAX_ASR_CHUNK_SECONDS` / `MINIMAX_ASR_CHUNK_OVERLAP_SECONDS`）。整首一次性解会漏掉整段，分块后同一首歌的歌词覆盖率从 0.72 升到 0.93–0.96。
- **官方引擎会随机漏整段**：同一配置连跑两次，一次 333 词、一次 179 词，漏的时候第一句直接消失。所以：
  1. 解完用歌词表对账（`findUnheardRegions()`）：歌词表里有、引擎没听到、又塞得下的空档 = 引擎漏掉的整段。
  2. 只重跑盖住那些空档的块，最多 3 轮（`MINIMAX_ASR_CHUNK_ROUNDS`），同一块里词最多的那次算数。
  3. 整首覆盖率（`mvSheetCoverage()`）仍低于 90% 时再整首重跑，最多 3 次，留最好的那次（`meta.asr.sheet_coverage` 记录了最终覆盖率）。
- **词挂错句要拉回来**：引擎有时把空拍后的第一个词挂到下一句上（实测 `nowhere` 挂到 14.08s，而 `of` 停在 12.66s）。`repairMisattributedWords()` 把这类离同句邻居太远的词降级成估计词并放回句内，否则第一句会被裁片切点劈成两半。
- 单次上限 500 秒 / 50 MB；分块后每次请求只有几十秒，母带多长都不受限。
- 余额不足时接口返回 `402 insufficient_balance_error`，服务端映射成 `MV_ASR_BALANCE_INSUFFICIENT`，不重试。

**本地引擎**（`scripts/mv-asr-daemon.py`）：`faster-whisper`（GPU），`MV_ASR_PROVIDER=local` 强制使用。

- 常驻进程：模型加载一次，之后每条 JSON 请求转写一个文件。
- **`vad_filter` 必须关掉**：Silero VAD 在人声被伴奏盖住的歌曲上会把人声当噪声滤掉。实测 219 秒母带在 VAD 开启时只出 1 个词，关掉是 357 个词。
- **语言要显式给**（`en`）：自动检测在实测里漏掉了整整一段副歌（44 句 vs 50 句），漏掉的副歌就是漏掉的时间轴。
- 219 秒母带：模型加载 43s + 转写 14s（RTX 4060）。之后每个片段约 2 秒。

### 时间从哪来

`shared/mv-cues.ts`（纯函数）：

1. `alignLyricsToTimeline()` 用 Needleman–Wunsch 把歌词表的词和听到的词逐词对齐。歌词表是**文字**的权威，ASR 是**时间**的权威。
2. `buildSegmentCues()` 按片段边界切开，得到每段的时间轴：哪几秒有人声、哪几秒是器乐、第一句在第几秒。
3. `evaluateSegmentClip()` 验收：生成片段的开口时间必须和母带一致（±0.8s），不许在母带的器乐段开口。

对齐里有两处补时间，规则不同：只漏了半句（这一行还有词被听到）时，估计词放在这句 ASR 句子的开头，**不往前奏或空拍里填**；整行都没听到时（引擎漏掉的整段），用前后两句之间的空档补上——否则那一句会从锁定时间轴里消失，主唱该张嘴的地方就闭着嘴。

工作区保留 ASR 时间表供试听核对与生成后验收，估计词时明确标注为估计。这些数字同时会编译进最终视频提示词（见下面「锁定演唱时间轴」）：只告诉模型「跟着歌唱」时，它会提前开口、把词唱成 gibberish；把每一秒写清楚，嘴才有得对。视频中主唱跟随 Audio1 原有演唱，器乐期间不做演唱口型。

### 验收不过就自动重生成

`server/mv-verify.ts` + 服务端的 15 秒 tick（不依赖浏览器开着）：

1. 片段生成完 → 把它自己的音轨也 ASR 一遍。
2. 和母带时间轴对表：开口时间差 > 0.8s、或者在母带的器乐段开口、或者唱的词完全对不上 → 不过。
3. 不过就自动重新提交这一段（同一份提示词、同一份时间轴），最多 3 次（`max_verify_attempts`）。
4. 每段的结果写在 `mv_segments.asr_check_json`，页面上一眼能看见"过了/不过、开口差多少、为什么"。

## 歌词怎么变成段落

`shared/mv-lyrics.ts` 是纯函数，不碰网络与数据库。

1. `parseLyrics(raw)` → 逐行歌词。英文行是主行，中文行跟在后面自动成为译文；`|` 分隔的同行也算译文。
2. `findRecurringGroups(lines)` → n-gram 重复检测（2–16 句一组，出现 ≥2 次），最长的重复块优先、互不重叠地取，所以副歌会被认出来。
3. `deriveSections(lines, groups)` → 重复块是副歌段，块之间的连续行是主歌段，得到 `Verse 1 / Chorus A / Verse 2 / Chorus A (2) / …`。
4. `allocateLyricsToSegments(lyrics, segments)` → 按权重把歌词行摊到各个时间段上。权重按词数（中文按字数的一半）算，所以唱得快的那句不会挤到别的段里。

实测《Unexpected Love》：74 行歌词，识别出 1 个重复块（8 行 × 4 次），7 个段落，15 个片段各自拿到自己的歌词。

## 提示词怎么编译

`server/mv-production-brief.ts` 按 [PromptSama H3 production brief](https://www.promptsama.ai/models/minimax-h3.html#architecture) 编译 MV 的最终提交稿。概念与中文分镜可保留在工作区，送给视频模型的制作指令默认全部英文，歌词保持原语言。

1. Chat 只负责把视觉世界、动作、空间、光线和摄影写成英文 JSON，人物使用固定的 `Character1`、`Character2`。镜头时间必须连续覆盖整段；跨段续唱只允许一个连续镜头。无效译稿在提交视频前报错。**写手不碰演唱**：制作稿里出现 singing / lip-sync / mouth movement 之类的断言一律拒收（`mentionsVocalPerformance()`），口型时间由母带说了算，模型自己编的时刻只会和母带打架。
2. 服务端按实际参考数组装配 `Image1`、`Image2`、`Audio1`，输出 H3 六段：`subject_definitions`、`summary`、`retention_analysis`、`detailed_description`、`overall_soundscape`、`non_diegetic_music`。
3. `Audio1` 是本段母带切片，也是唯一音乐与演唱来源；人物声音样本不提交。`overall_soundscape` 固定 `N/A`，`non_diegetic_music` 固定「Audio1 整段复用、不重唱、不淡出、不加环境声」。主演兼主唱共用同一身份；非主唱演员不对口型，主唱不出镜时保留画外演唱。
4. **锁定演唱时间轴**：`compileMvVocalSchedule()` 把 cue sheet 编译成 `detailed_description` 里唯一一段声音时间表，逐秒写清「哪一秒到哪一秒没有声音」和「哪一秒到哪一秒唱哪一句」。实测 S01（母带 11.24s 才开口）：

```
Locked vocal schedule (segment-local time, measured on the master recording; audible only, never on screen). ...
00:00.000–00:11.240  no voice, no lip-sync.
00:11.240–00:12.960  voice: "Babe, you came out of nowhere"
  00:11.240–00:11.900  "Babe,"; 00:11.900–00:12.960  "you came out of nowhere,"
```

   词行只写实测到的词（`matched`），估读词不写时间。时间轴没测到的段落一律写「no measured vocal timing」，宁可不出声也不猜。
5. 分段接帧方式由任务级 `continuation_mode` 控制（`PATCH /api/mv/jobs/:id/continuation-mode` 或「生成」页签顶部「接帧方式」下拉，缺省 `last_frame`）：
   - `last_frame`（默认，保持旧行为）：后段的 `Image1` 为前段实际保留末帧，场景与人物参考依次后移，前段就绪前阻断提交。
   - `contact_sheet`：前段保留区间最后 1 秒的 4×3（12 帧）分镜图排在场景与人物参考之后占 `<Picture K>`（即 `ImageK`，K≥2）；按 H3 规范合图禁止作为 `<Picture 1>` 首帧喂入，仅供人眼核对运动方向与相位、运动接续写成文字，不把 12 格当顺序重演、不画网格与时间码。人物身份仍由参考图 `<Subject N>` 定义，`ImageK` 不定义 Subject。
   - `none`：不传前段末帧或分镜图、省略末帧三行约束，也不要求前段成片已下载完成即可提交；人物仍走 `<Subject N>`，音频 `<Audio 1>` 不变。
   最终稿跳过通用 H3 模仿和对白修复，避免再次改写身份、歌词和声音用途。生成及素材入参记录 `mv_prompt_format: 'promptsama-mv-v1'`，重提同版本时沿用该格式和英文原稿。

时间轴写死不等于模型一定照做：提示词约束及测试通过不代表模型已经实现准确口型，仍须验片。

## 时长与拼接

- 段长是整数秒（10–15s），母带尾巴不足一秒的部分丢弃并记录在 `discarded_tail_seconds`。
- 模型返回的片段会**超出**请求时长（AutoDL H3 常见 2–16 帧）。合成时 `server/mv-assemble.ts` 用 ffmpeg 把每段裁到精确秒长、归一到同一分辨率，再按 concat 拼接，最后铺母带音轨（`-shortest` 以画面为准）。
- 参考音频必须用这一段在母带里的切片（`/media/mv/<job>/segments/S01.wav`），不是整首歌——否则生成出来的画面节奏和母带对不上。

## 数据

- `mv_jobs`：母带、时间轴、画幅、`meta_json`（歌词、概念、人物、母带 ASR 时间轴、自动验收开关、合成结果）。
- `mv_segments`：每段的起止秒、音频切片路径、状态、`plan_json`（分镜）、`submitted_prompt`、`asr_check_json`（验收结果）、`attempt`（生成过几次）、`generation_id`。
- 媒体在 `media/mv/<job_id>/`：`master.wav`、`segments/S01.wav`、`asr/`（ASR 抽出来的音轨）、`assembly/`（中间片段）、`final-<uuid>.mp4`（每次合成独立保留）。
- 每次分段尝试仍保存在 `generations` / `media_assets`，但画廊通过 `generation_requests` 的 `mv:` 标识隐藏这些内部尝试。首次合成后，项目只占一条画廊记录（`meta.mv_project_id`）；再次合成给同一记录追加一个视频版本，保留旧文件。尚未合成的项目在 MV 工作区查看。
- MV 路由挂载共享的上游 Chat 观察窗；自动重生成关闭时显示「自动重生成已暂停」。
- 跨片段歌词按词级时间拆成片段，保留 `original_text`、续唱标记和逐词 `estimated` 状态。持续音跨边界时，两段分别保留该词在本段的时间，不移动后面的词。

## 已知边界

- 听母带默认走 MiniMax 官方 ASR（需要 `MINIMAX_ASR_API_KEY`）；不配置时退回本机 faster-whisper（有 GPU 的话 219 秒的歌约 1 分钟）。本地引擎没装时 `/asr` 会返回 `MV_ASR_UNAVAILABLE`，其余流程不受影响，只是时间轴退回按字数摊。
- 官方 ASR 偶尔会漏掉整段（实测同一母带 333 词 / 267 词交替）。对账重试最多 3 次；三次都覆盖不足时，仍然会用覆盖最高的那次，并在 `meta.asr.sheet_coverage` 里留下覆盖率（界面上能看到这次母带被听成了多少）。
- 批量写分镜是串行的：一支三分钟的歌有 15 段，逐段写大约要 3 分钟（每段一次 Chat 调用）。
- 批量生成会一次性提交 N 段，每段是一次计费的上游调用。页面上的「全部生成视频」会先报出段数再确认，服务端也要求 `confirm: true`。
- 自动重生成每段最多 3 次（`max_verify_attempts`），超过就停在"不过"等人来看。
- 验收判的是**时间**和**开口**，不是画面好不好看；模型唱得和原唱不一样（换词、跑调）不会被判不过，只要词对得上、开口对得上。
- 段落识别靠歌词重复，不认 LRC 时间轴；有 LRC 时应该按时间轴切。
- 成片没有转场，段与段之间是硬切。
- 一段的视频只参考了母带切片，没有参考图片；人物一致性目前靠提示词里的描述维持（填了人物原型时会把原型图作为参考图一起送上去）。
