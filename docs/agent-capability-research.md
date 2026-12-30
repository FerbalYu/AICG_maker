# Agent 能力研究：给 GrokMaker 加 Agent 功能

状态：P0（服务端 tool-calling 循环）与 P1（Agent 会话面板）已落地；P2/P3 未做。本文保留设计依据、分层路线、协议选型、数据模型与风险边界。
日期：2026-09-23 成稿（同日完成 xAI 官方文档核对，见附录 A）；2026-09-24 更新落地状态。

## 0. 结论速览

**Agent = Chat 能力升级为“多轮 + 工具调用循环”，把后端已有的生成动作暴露为工具，让 LLM 编排它们。**

GrokMaker 已具备 agent 的全部原材料：

- Chat 能力绑定（3 种线格式：`chat_completions` / `anthropic_messages` / `responses`）。
- 可被编排的原子动作：图片生成/编辑、视频生成（4 条链路）、分镜分析/导演改写、提示词优化、历史查询。
- 完整的任务模型（generation/asset、幂等键、限流、阶段、错误恢复、服务重启恢复）。

唯一缺的是把“用户 → 手动填参数 → 提交”变成“用户 → 一句自然语言 → LLM 自主决定调哪些工具、什么顺序、用哪些参数”。

**推荐路线（最小可用 → 完整形态）**：

| 阶段 | 名称 | 内容 | 改动量 |
|---|---|---|---|
| P0 | 服务端 tool-calling 循环 | `chatComplete` 扩展多轮 + tools；agent runner；4-6 个只读+生成工具 | 中 |
| P1 | Agent 会话 UI | 新增 `agent_sessions` 表 + 抽屉/侧栏聊天界面 | 中 |
| P2 | 长任务编排 | 工具返回任务句柄（generation/asset id），agent 轮询等待 | 大 |
| P3 | 可选增强 | 流式 SSE、MCP 外接、xAI Agent Tools API 接入 | 按需 |

P0 是根，P1/P2 都建立在它之上；不做 P0 的 UI 是“聊天窗”，不是 agent。

---

## 1. 现状盘点（已核实，来自源码）

### 1.1 Chat 能力现状

`server/grok.ts` 的 `chatComplete`（L527-607）是**单轮单次**：

```
system + 单条 user 消息 → 一次请求 → { text, model, finishReason }
```

- 无多轮 `messages` 数组（每个调用点都是单发）。
- 无 `tools` / `tool_choice` 参数；三种线格式（chat_completions / anthropic_messages / responses）都只发 `messages`/`input`，不携带任何工具定义。
- 已有认真处理：截断重试（`requestChatOptimizedPrompt` L1015-1075）、三种协议的 finish_reason 归一化、reasoning 块过滤。
- `server/index.ts` 全文（7085 行）无 `tool_calls`、无 agent loop、无 stream。

### 1.2 可编排的原子动作（即工具的候选集）

| 动作 | 入口 | 同步/异步 | Agent 工具化语义 |
|---|---|---|---|
| 图片生成/编辑 | `POST /api/generate/image` | 202 后后台完成（local-z-image 可带进度） | 提交后返回 generation/asset id，需等待 |
| 视频生成（xAI/agnes/AutoDL/MiniMax） | `POST /api/generate/video` | 异步，request_id 轮询 | 同上 |
| 2K 提升 | `POST /api/generations/:id/video-regeneration` | 异步 | 同上 |
| 图推提示词 | `POST /api/storyboard/analyze` | 同步（Chat 多模态） | 立即返回视频提示词、主体锁定与镜头表 |
| 导演改写分镜 | `POST /api/storyboard/direct` | 同步 | 立即返回改写结果 |
| 提示词优化 | `POST /api/optimize-prompt` | 同步 | 立即返回 |
| 历史查询 | `GET /api/generations` | 同步 | 站内检索 |

### 1.3 已有的安全/成本护栏（agent 必须复用，不能另起炉灶）

- **幂等**：`Idempotency-Key` + `generation_requests` 表 —— agent 工具调用必须带幂等键，防止 LLM 重试风暴造成重复扣费。
- **限流**：`GENERATE_RATE_LIMIT`（默认 12 次/分钟）—— agent 循环天然高频，必须限流。
- **记账**：`meta.upstream_request`（base_url + model + provider）—— agent 发起的每次生成都要落这条取证字段（AGENTS.md 约定 7）。
- **密钥隔离**：Key 只在后端；agent 工具全部在后端执行，前端只见结果。
- **读取路径内存边界**：agent 查历史的工具必须走精简投影（slim payload），不得触碰 `input_json`（见 architecture.md「读取路径与内存边界」）。
- **重叠任务拒绝**：同一 generation 处理中拒绝追加 —— agent 不能绕过。
- **Server 重启恢复**：agent 发起的任务与手动任务无差别恢复。

### 1.4 缺口清单

1. `chatComplete` 无多轮、无 tools（三种线格式都要加）。
2. 无 agent 会话持久化（会话与消息存在哪、怎么续）。
3. 无工具注册表（哪些动作能被 agent 调用、参数 schema、权限边界）。
4. 无 agent 循环（模型请求工具 → 执行 → 回填 → 继续）。
5. 无前端 agent 入口。
6. 加了 agent 后 `docs/api.md` / `data-model.md` / `progress.md` 必须同步（AGENTS.md 约定 8）。

---

## 2. Agent 的两种含义与选型

“给 GrokMaker 加 agent 功能”在此项目语境下有两种合理理解，且不互斥：

**A. 应用内 agent（主推）**：GrokMaker 内置一个对话式助手，能调用本应用的动作（生成图/视频、分镜、查历史）替用户完成多步任务。例如：“把这 4 张参考图做成一个 12 镜头的武侠分镜，每 3 镜生成一张概念图”。→ 走 OpenAI 兼容的 tool calling（`tools` + `tool_calls`）。

**B. 把 GrokMaker 作为工具暴露给外部 agent**（可选、后置）：即把本应用的生成能力通过 MCP server / CLI 暴露出去，让 Claude Code、Cursor 等外部 agent 使用。→ 独立工程，建议放最后。

也有第三条：**C. 接入 xAI 官方的 Agent Tools API**（详见附录 A）。已逐页核对官方文档（docs.x.ai，2026-09-23）：内置工具（Web/X Search、Code Execution、Image Generation、Collections RAG）+ Remote MCP Tools + Multi-Agent 模型（`grok-4.20-multi-agent`）。但与本项目“多中转站、以 Chat 绑定为单一入口”的现实有摩擦：中转站大多只转 chat/completions，不转官方 server-side tools / MCP 端点。**C 作为远期选项记录，不进 P0-P2。**

### 2.1 协议层选型：为什么是 OpenAI 兼容 tool calling

项目现有 Chat 绑定支持三种线格式，tool calling 在三种协议里都有标准表达：

| 线格式 | 请求带工具 | 模型要工具 | 回填结果 |
|---|---|---|---|
| `chat_completions` | `tools: [{type:'function', function:{name, description, parameters}}]` | `choices[0].message.tool_calls[]`（`finish_reason='tool_calls'`） | 追加 `{role:'tool', tool_call_id, content}` |
| `anthropic_messages` | `tools: [{name, description, input_schema}]` | `stop_reason='tool_use'` + `content:[{type:'tool_use', id, name, input}]` | 追加 `{role:'user', content:[{type:'tool_result', tool_use_id, content}]}` |
| `responses` | `tools: [{type:'function', name, description, parameters}]` | `output[].type='function_call'`（`status='completed'`） | 追加 `{type:'function_call_output', call_id, output}` |

**关键风险（必须写进测试）**：本项目大量走中转站，中转站对 tool calling 的支持参差不齐（常见：不透传 `tools`、不返回 `tool_calls`、把 `tool` 角色消息拒收 400）。因此：

1. 默认模型选择上要优先实测支持 tools 的模型（诊断里加一个「tool calling 探测」）。
2. Agent 模式下发现 `tools` 被网关丢弃时，要有明确的降级路径（见 §4.4）。
3. 全部三个协议都要写 mock 端到端测试（复用 `tests/chat-endpoint.integration.test.ts` 的 mock gateway 模式）。

**xAI 官方口径（已核对，2026-09-23）**：xAI 已把 Chat Completions 标为 **Deprecated/Legacy**，Responses API 是推荐入口（有状态会话 `previous_response_id`、服务端 30 天存储、reasoning 加密内容、原生 agentic tools、自动缓存计费）。本项目三种线格式里 `responses` 已实现，agent 的 `agentChat` 应把 **`responses` 作为首选协议路径**、chat_completions 作为中转站兼容路径。另外 xAI 官方**默认开启并行工具调用**（一次回复可含多个 `tool_calls`，可用 `parallel_tool_calls:false` 关闭）——runner 的循环必须按「一批 tool_calls 全部执行完再进下一轮」设计，不能假设一轮只有一个调用。

---

## 3. P0：服务端 tool-calling 循环（核心）

### 3.1 `chatComplete` 扩展（`server/grok.ts`）

新增独立方法，不动现有 `chatComplete`（所有既有调用点是单轮语义，别把它们搅进来）：

```ts
export interface AgentChatMessage {
  role: 'user' | 'assistant' | 'tool_result';  // 协议内归一化
  text: string;
  images?: string[];                            // image_url parts
  // assistant 侧的 tool call 记录（仅 role='assistant'）
  toolCalls?: AgentToolCall[];
  toolCallId?: string;                          // role='tool_result' 时
  isError?: boolean;                            // 工具失败也回填，让模型自行决策
}

export interface AgentToolCall { id: string; name: string; arguments: string }

export interface AgentChatTurn { // 一次模型调用的完整结果
  text: string;
  toolCalls: AgentToolCall[];
  finishReason: string | null;
  usage?: { promptTokens?: number; completionTokens?: number };
}

async function agentChat(input: {
  model: string;
  system: string;
  messages: AgentChatMessage[];   // 完整多轮历史
  tools?: AgentToolSpec[];
  maxTokens: number;
  temperature: number;
  signal?: AbortSignal;
}): Promise<AgentChatTurn>
```

实现要点（对齐现有代码风格）：

- **请求体**：三种协议各自拼 `tools`/`tool_choice` 字段（见上表），assistant 历史里的 `tool_calls` 原样回传（chat_completions 需要回传 `tool_calls` 字段；anthropic 回传 `tool_use` 块；responses 回传 `function_call` item）。工具 schema 根必须是 object（官方契约，见附录 A.2）。
- **响应解析**：新增 `toolCalls` 提取。chat_completions 取 `choices[0].message.tool_calls`；anthropic 取 `content` 中 `type==='tool_use'` 块的 `{id,name,input}`；responses 取 `output[].type==='function_call'` 的 `{call_id,name,arguments}`。**toolCalls 是数组**——并行调用是官方默认行为。
- **截断语义**：`finish_reason='length'` 在 agent 模式里意味着"工具参数 JSON 被截断"——不可重试原样,应整体报错（不同于普通 chat 的扩预算重试，因为截断的 arguments 无法续写）。
- **usage 记账**：三协议 usage 字段都抓（`usage.prompt_tokens/completion_tokens`，responses 另有 `reasoning_tokens` / `cached_prompt_text_tokens` / `prompt_image_tokens`，语义见附录 A.4），写入会话步记录，成本可审计且口径与账单一致（对应 wiki「AI Cost Guardrails」）。
- **不改** `probe`/`listModels`/`diagnose`/`testChatModel` 的既有行为。

### 3.2 工具注册表（新文件 `server/agent-tools.ts`）

```ts
export interface AgentToolSpec {
  name: string;                    // generate_image / generate_video / list_generations / ...
  description: string;             // 面向 LLM 的说明，中文即可
  parameters: JSONSchema;          // JSON Schema（draft-07 级别即可，中转站普遍认）
  // 执行器在后端进程内直接调内部函数，绝不走 HTTP 自环
  execute: (args: unknown, ctx: AgentToolContext) => Promise<AgentToolResult>;
}

export interface AgentToolContext {
  sessionId: number;
  roundBudget: { remaining: number };
  // 让工具共用既有护栏
  runImageGeneration: typeof internalGenerateImage;   // 见 3.3
  runVideoGeneration: typeof internalGenerateVideo;
  listGenerations: typeof internalListGenerations;    // 精简投影
  ...
}
```

P0 工具集（6 个，全部映射既有后端能力，零新上游）：

| 工具 | 说明 | 底层 |
|---|---|---|
| `list_generations` | 查询历史（精简投影、分页、类型/状态筛选） | `GET /api/generations` 的内部函数 |
| `get_generation` | 查单个 generation + 资源概要（不含 inline） | 同上 |
| `generate_image` | 文生图/图编辑 | `POST /api/generate/image` 内部函数 |
| `generate_video` | 视频生成（按当前绑定自动路由 xAI/AutoDL/MiniMax/agnes） | `POST /api/generate/video` 内部函数 |
| `analyze_storyboard` | 多图＋创作要求 → 一份视频提示词 | `POST /api/storyboard/analyze` 内部函数 |
| `direct_storyboard` | 故事正文 → 导演镜头版 | `POST /api/storyboard/direct` 内部函数 |

明确不做（P0）：删除类工具（`delete`/`cleanup`）不做——agent 不应有不可逆破坏权；存储清理不开放；Provider/绑定管理不开放。

### 3.3 关键重构：路由 → 内部函数

`server/index.ts` 的 `POST /api/generate/image`（L5846+）和 `/api/generate/video`（L6252+）目前是 700+ 行的路由处理体，业务逻辑直接长在 route handler 里。要给 agent 用，必须把核心链路抽出为可复用的内部函数：

```ts
// 抽取示意（保持 route handler 行为不变，只是把 body 挪进去）
async function createImageGeneration(input: {
  prompt: string; n?: number; aspect_ratio?: string; resolution?: string;
  image_url?: string; mode?: GenerationMode; loras?: LocalZImageLora[];
  optimize_prompt?: boolean; idempotencyKey: string; rateLimitKey: string;
}): Promise<{ generationId: number; assetIds: number[] }>
```

route handler 退化为「读 HTTP 请求 → 调内部函数 → 回 HTTP 响应」，前端 API 完全不变。这是 P0 里最重的工程（两段各 300-400 行的搬移 + 回归），但收益是 agent 与 HTTP 客户端共用同一护栏（幂等、限流、错误结构化、`meta.upstream_request` 落库）。

**幂等键策略**：agent 每次工具调用生成 `agent-{sessionId}-{round}-{toolCallId}` 形式的幂等键。这样 LLM 重试同一意图不会重复扣费（命中 `generation_requests` 复用原任务），也天然满足「每次生成记录尝试」的约定。

### 参数 schema 与防注入

**工具描述与参数 schema 就是给 LLM 的“API 文档”**，要写清：

- `generate_image` 的 `aspect_ratio` 合法值（`1:1/4:3/3:4/3:2/2:3/16:9/9:16`）；
- `n` 上限 8；
- 视频 `duration` 按绑定供应商约束（xAI 合同 vs AutoDL 15s 工作流 vs MiniMax H3 4-15s）——这些约束已经在 `adapters.ts` 里，schema 层再加一道（校验在前，上游 400 在后）。
- 更重要的：参考图 URL 必须是本机 `/media/` 或合法 http(s)，工具执行时用既有 `resolveImageInputForXai` 校验——防止 LLM 被提示词注入后往 `image_url` 塞任意 URL 导致 SSRF。**SSRF 边界**：媒体下载已有「仅 HTTP(S) 或受保护相对路径」的护栏，agent 工具直接复用，不新增自由 fetch 工具。

### 3.4 Agent runner（新文件 `server/agent-runner.ts`）

```ts
// 单轮 agent 循环（一次用户输入 → 模型+工具到达成目标或预算尽）
async function runAgentTurn(sessionId: number, userText: string, options?: {
  images?: string[];          // 用户随输入附图
  maxRounds?: number;         // 默认 8，上限 16
  maxToolCalls?: number;      // 默认 12，上限 24
}) generator AgentEvent
```

循环语义（业界标准 ReAct 式）：

```
user 消息入历史
loop:
  agentChat(messages, tools)           ← 多轮 + 工具定义
  if 无 toolCalls → assistant 文本即为最终回复，结束
  for each toolCall:
    校验（名字在注册表、参数 schema、预算）
    执行（后端内部函数）
    回填 tool_result（成功与失败都回填，失败标记 isError）
    步记录落库（模型、token、工具、耗时）
  继续下一轮
stop conditions:
  - 模型不再要工具（自然结束）
  - round/toolCall 预算尽（回填告知模型"预算用尽，请总结当前进展"）
  - 用户取消（AbortController）
  - 上游错误（XAI_RATE_LIMITED 等，按 retryable 决定是否中断会话）
```

**预算与停机（对应 wiki「Environment Engineering」的 stop conditions）**：每会话维护 `roundBudget`，工具执行时原子扣减；预算尽不是静默截断，而是回填一条明确的 tool_result 让模型收尾，避免模型以为工具坏了而空转。预算语义对齐官方 `max_turns`：限的是**轮数**（一次模型回复 = 一轮，一轮内可并行多个工具调用），工具调用次数另用 `maxToolCalls` 限制（官方允许一轮并行多个，见附录 A.2/A.4）。

**生成等待语义**：P0 的 `generate_image`/`generate_video` 工具提交即返回 generation id（对齐现有 202 语义），**agent 不等待完成**——工具返回值里带 asset 状态与轮询指引，下一轮模型可调 `get_generation` 主动查。这避免了 P0 就做长任务编排（P2 再做 `wait_generation` 工具）。

### 3.5 会话持久化（新表）

```sql
CREATE TABLE agent_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT,                          -- 首条用户消息截断
  status TEXT NOT NULL DEFAULT 'active', -- active/finished/failed
  model TEXT,                          -- 使用的 chat 模型
  meta_json TEXT,                      -- { provider, chatEndpoint, system prompt hash, total tokens ... }
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE agent_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                  -- user / assistant / tool_call / tool_result
  content_json TEXT NOT NULL,          -- { text } 或 { toolCall } 或 { toolResult }
  meta_json TEXT,                      -- { model, usage, durationMs, error }
  created_at TEXT NOT NULL
);
CREATE INDEX idx_agent_messages_session ON agent_messages(session_id);
CREATE INDEX idx_agent_sessions_updated ON agent_sessions(updated_at);
```

设计理由：

- **消息表而非单列**：复用「读取路径内存边界」的教训——不把历史塞进一行 `meta_json`（当年 1.1GB 内联载荷的教训），会话可无限长。
- **content_json 里绝不存媒体 base64**：图片以 URL（`/media/...` 或 refs）形式存,与 `media_assets` 同构的纪律。
  - 外部图片（用户上传/参考图）在入历史前先经 `materializeInlineMediaFields` 同款落盘逻辑转 URL。
- `meta_json` 只存标量审计字段（token、模型、端点）。
- 续会话 = 读出消息表重建 `AgentChatMessage[]` 再进循环。服务重启后 active 会话标记为 interrupted，不自动续跑（对齐视频任务「不自动重提」的保守原则）。

### 3.6 API 路由

```
POST   /api/agent/sessions                       创建会话（可选 system 覆盖、模型选择）
GET    /api/agent/sessions                       列表（分页）
GET    /api/agent/sessions/:id                   消息历史
POST   /api/agent/sessions/:id/turn              发一条用户消息，跑一轮 agent 循环
POST   /api/agent/sessions/:id/cancel            取消当前循环
DELETE /api/agent/sessions/:id                   删除会话
GET    /api/agent/tools                          工具目录（供 UI 展示能力边界）
```

P0 用**同步 JSON 响应**（`POST /turn` 一直等到循环结束返回全部消息）,流式 SSE 推 P3——P0 先把循环做对，再优化体验。响应体包含本次循环产生的所有 `agent_messages`（含工具调用明细），前端一次性渲染。

### 3.7 测试策略（复用既有 mock 模式）

1. **协议单测**（`tests/agent-chat.test.ts`）：mock 三种线格式，验证 tools 下发、tool_calls 提取、tool_result 回填、usage 提取、截断即报错。
2. **工具层单测**：schema 校验（非法 aspect_ratio、超限 n、SSRF 边界 URL 拒绝）。
3. **端到端集成**（`tests/agent.integration.test.ts`）：复用 `chat-endpoint.integration.test.ts` 的 mock gateway（它已能同时应答三种协议），加 tool_calls 应答逻辑；再 mock 图/视频上游，断言：
   - 完整链路 user → tool_call(generate_image) → tool_result → assistant 总结；
   - 幂等：同一 tool_call_id 重发不重复建 generation；
   - 预算尽:模型被明确告知，回复正常收尾；
   - 工具失败:错误回填为 tool_result(isError)，模型能继续;
   - 生成工具不等待完成，返回 id;
   - 历史查询走精简投影（不触发 inline 载荷读取）。
4. **规则门禁**：`npm test`、`tsc -b`、`npm run build`、`npm run lint` 全过；`server/` 目录目前不在 `tsc -b` 范围内，需单独跑 `tsc --noEmit --strict`（项目既有做法）。

**明确不做**：不调用真实付费上游（conventions.md 明令禁止）。

---

## 4. P1：Agent 会话 UI

> **落地状态（2026-09-24）**：已实现 `src/components/AgentPanel.tsx` + 顶栏「Agent」入口，右侧工作区与常驻生成栏共用同一档位（打开 Agent 时生成栏隐藏但不卸载，草稿保留）。会话列表/消息流/工具卡片/空状态示例/取消与删除确认/移动端全屏都已按本节验收；工具卡片会按任务号续拉状态，等产物就绪后补上缩略图与终态，点击进入既有详情页。
> **尚未做到**：§4.2 的「运行中实时追加每个 tool_call」需要 P3 的 SSE（P0 的 `/turn` 是同步返回，中途拿不到步骤），当前运行中只显示等待态与已用时长。
>

### 4.1 入口与形态

- 主页顶栏加「Agent」按钮，点开右侧抽屉（drawer）或独立视图（复用 `AppView = 'gallery' | 'settings' | 'agent'` 模式）。**抽屉更贴 Grok Imagine 风格**——画廊不被打断,agent 在旁边干活,产出直接出现在画廊里。
- 会话列表 + 消息流。每条消息：
  - user：文本 + 可选缩略图；
  - assistant：文本（markdown 渲染）;
  - tool_call：紧凑卡片（工具名 + 参数摘要 + 状态 + 耗时），点击展开参数与结果 JSON;
  - tool_result：内嵌在 tool_call 卡片里（不单独占一条消息的位置）。
- **工具卡片是 agent UI 的灵魂**：用户要能一眼看到 agent 正在干什么（“正在生成 4 张图 16:9...”）,点开能审计参数。产出物（图片/视频)直接内嵌缩略图,点击跳详情页。

### 4.2 关键交互

- 发送时可附图（作为 agent 输入，如“分析这些图"）。
- 循环进行中显示步骤流（每个 tool_call 实时追加）。
- 产出 generation 直接出现在画廊（无需刷新——agent 完成后前端刷新列表)。
- 空状态：解释 agent 能做什么（工具目录），给出 3 个示例任务。
- 错误状态：工具失败不影响会话（错误已回填模型）；上游断连则整轮失败但消息保留。
- 恢复：会话永久保留，可随时续聊。

### 4.3 与现有 UI 的关系

- **不替代 Composer**：Composer 仍是精确控制的快速路径；agent 是自然语言委托路径。两者共存，产出同入画廊。
- **不替代详情页**：agent 生成的 generation 走同一详情页（分镜、多资产、续作）。
- Settings 不动（agent 用当前 chat/image/video 绑定，不加新绑定项）。

---

## 5. P2：长任务编排

P0 的 `generate_*` 工具是 fire-and-forget。P2 加等待语义：

- 新工具 `wait_for_generation(generation_id, timeout_sec)`：内部轮询（复用既有 refresh 逻辑),返回终态 + 资产 URL。
- 典型用法：agent 生成 4 张概念图 → wait → 挑一张 → 转视频 → wait → 完成。“一句话出片”的核心能力。
- 风险：视频任务分钟级,agent 会话要支持长时间运行不被 HTTP 超时切断（SSE 或轮询分片返回）——这是 P2 的主要工程量。
- 约束：`wait_for_generation` 不得自动重试失败任务（对齐「不自动重下失败资源」原则）；重试由模型显式发起新的 generate 调用（新的幂等键、新的扣费,但用户可见可控）。

## 6. P3：可选增强（按需再做）

- **SSE 流式**：`POST /turn` 改为事件流,assistant 文本逐 token、tool_call 实时出现。体验大升级,但 P0/P1 同步版先保证正确性。
- **MCP server 外部化**（前述 B 路线）：把工具注册表挂成 MCP server,让外部 agent（Claude Code 等）驱动 GrokMaker。工具注册表 P0 已收敛,到时只需一个薄适配层。
- **xAI Agent Tools API**（C 路线，官方文档已核对，见附录 A）：内置工具 + Remote MCP Tools 在 Responses API 上原生可用；仅当用户绑定官方 xAI 端点时可用，中转站场景不可用。另有 `grok-4.20-multi-agent` 多智能体模型（beta，只回 leader 输出、不支持客户端 function calling、不支持 Chat Completions、不支持 `max_tokens`），与本项目“自定义工具在后端执行”的架构不匹配，只作观察记录。2026-09 xAI 推出 Grok Build 0.1（MCP-native agentic coding 模型），若用户有需求可评估接为新的 Provider family，但这是「新供应源接入」工程，与 agent 功能正交。
- **提示词注入防御加强**：agent 处理用户上传图片/分镜产物时，模型可能读到图片内嵌文字指令。P0-P2 依赖工具层硬校验兜底；P3 可加系统提示加固 + 工具结果内容过滤。

---

## 7. 风险与边界（必须写进实现的护栏）

| 风险 | 护栏 |
|---|---|
| 中转站不支持 tool calling | 诊断探测 + 明确报错「当前 Chat 绑定不支持工具调用」；不静默降级 |
| LLM 重试风暴 / 循环失控 | 工具调用幂等键 + round/toolCall 双重预算 + 限流复用 |
| 提示词注入（图片内文字、分镜文本） | 工具层硬校验（URL 白名单、参数范围）+ 不给 agent 删除权 |
| 成本失控 | usage 记账进会话 meta；会话级 token 累计；诊断页可查 |
| SSRF | 无自由 fetch 工具；图片输入复用既有校验 |
| 与既有任务系统冲突（重叠任务拒绝） | agent 工具提交同一 generation 追加时尊重 `inFlightJobs` 约束 |
| 媒体进历史表撑爆库 | 同 media_assets 纪律：URL only,入历史前落盘 |
| 服务重启 | active 会话标记 interrupted,不自动续跑 |

## 8. 交付顺序与验收

```
P0  server 端循环 + 6 工具 + 2 表 + 6 路由 + 全套 mock 测试   ← 一切的地基（已完成 2026-09-23）
P1  侧栏 UI + 工具卡片 + 画廊联动                              ← 已完成 2026-09-24
P2  wait_for_generation + 长任务
P3  按需（SSE / MCP / 官方 Agent Tools）
```

每阶段验收见 §3.7 / §4。总原则：**agent 的每次生成都是一次普通的 generation**（走相同护栏、落相同库、出现在相同画廊），agent 只是新增了一个"怎么决定调它”的大脑。

---

## 附录 A：xAI 官方文档核对（2026-09-23，真浏览器逐页读取）

> 初稿时 web_fetch 因网络策略无法直连 docs.x.ai；改用本机浏览器通道后已逐页核对以下事实。每页均标注官方"Last updated"日期。

### A.1 工具体系（docs.x.ai/developers/tools/overview，updated 2026-07-13）

两类工具：

| 类别 | 说明 | 例子 |
|---|---|---|
| 内置工具（server-side） | xAI 服务器托管、自动执行 | Web Search、X Search、Code Interpreter、Image Generation、Collections Search(RAG) |
| Function Calling | 自定义函数，模型请求、**本地执行**、回填结果 | 数据库查询、API 调用、业务逻辑 |

工具计费 = token 用量 + 工具调用次数（一次请求可能多次调用）。循环模式即本设计的 ReAct 循环：分析 → 决定（调工具 or 作答）→ 执行（内置自动 / function calling 返回给调用方）→ 处理结果继续 → 带引用的最终回复。

### A.2 Function Calling 细节（/developers/tools/function-calling，updated 2026-09-04）

对 P0 实现直接相关的官方契约：

- 工具定义：`name`（唯一，**每请求最多 350 个工具**）+ `description` + `parameters`（JSON Schema，**根必须是 object**；`oneOf/anyOf` 仅当每个分支都是 object 时可用，否则 400 报错并点名工具）。
- `tool_choice`：`auto`（默认）/ `required` / `none` / `{"type":"function","function":{"name":...}}` 强制指定。
- **并行工具调用默认开启**：一次回复的 `tool_calls` 可能是数组，须全部执行完再回填继续；可 `parallel_tool_calls:false` 关闭。
- 流式时工具调用整块返回在单个 chunk 中，不跨 chunk 拆分。
- 内置工具与自定义工具可混用（内置自动执行，自定义暂停返回本地执行）。

### A.3 Responses API 与 Chat Completions 的地位（/model-capabilities/text/comparison）

官方明确：**Responses API 是推荐入口，Chat Completions 已标 Deprecated**：

| 特性 | Responses API | Chat Completions（Deprecated） |
|---|---|---|
| 有状态会话 | `previous_response_id` 内建 | 无状态，须全量重发历史 |
| 服务端存储 | 响应存 30 天（`store` 默认 true） | 无 |
| Agentic tools | 原生（search、code execution、MCP） | 仅 function calling |
| 计费优化 | 会话历史自动缓存 | 每次全量计费 |
| 新特性 | 全部先在这里 | 遗留端点，有限更新 |

参数映射：`messages→input`、`max_tokens→max_output_tokens`。多轮可用 `previous_response_id` 只发增量（也可自管状态：把上一轮 output items 原样放回 `input`）。
**对本项目的含义**：agent 的 `agentChat` 把 `responses` 作首选协议路径；中转站只认 chat_completions 时再走兼容路径。自管消息历史（本项目既有做法）与两种 API 都兼容。

### A.4 内置 agentic 工具（可选增强素材）

- **Image Generation 工具**（/developers/tools/image-generation）：`tools:[{"type":"image_generation","action":"generate|edit|auto"}]`，走 `grok-imagine-image-2.0`，服务端执行、可在**单次请求内链式**「生成→编辑」；产物是 `output[].type==='image_generation_call'` 的 base64（`ie_` 前缀 ID 表示编辑产物）；多轮可继续编辑上一轮图片。适合 C 路线（官方端点）下的对话内生图，与本项目自身生图管线二选一。
- **Remote MCP Tools**（/developers/tools/remote-mcp，updated 2026-09-01）：`tools:[{server_url, server_label, server_description?, allowed_tools?, authorization?, headers?}]`，仅支持 Streaming HTTP / SSE transport；xAI 代管连接。不指定 `allowed_tools` 时**该 server 的全部工具都进模型上下文**——按需白名单既省 context 又降风险（如只开只读工具）。
- **Multi-Agent**（/model-capabilities/text/multi-agent，updated 2026-07-02，beta）：`grok-4.20-multi-agent`，4/16 agents 档位（REST 用 `reasoning.effort` low/medium/high/xhigh 表达）。限制：只回 leader 输出、子代理状态默认加密隐藏（`use_encrypted_content` 才带出）；**不支持客户端 function calling**、不支持 Chat Completions、不支持 `max_tokens`。→ 与 GrokMaker「自定义工具本地执行」的架构不匹配，不采用。
- **tool_calls vs server_side_tool_usage**（/developers/tools/tool-usage-details，updated 2026-09-22）：`tool_calls` 是全部尝试（含失败），`server_side_tool_usage` 是成功执行并计费的集合——**只对成功的计费**。`max_turns` 限制的是 agentic 轮数而非单个工具调用数（一轮可并行多个）。agentic 请求的 `completion_tokens` 只含最终文本，中间推理在 `reasoning_tokens`；`prompt_tokens` 是全链路累计输入（对缓存友好）。这些计量字段与本设计 §3.1 的 usage 记账一一对应。

### A.5 Grok Build（docs.x.ai/build/overview）

2026-09 上线的独立产品（MCP-native agentic coding 模型），有自己的 modes/commands、skills、hooks、subagents、sandbox 等体系。与 API 工具体系正交，属于「新供应源接入」范畴，本文不展开。

### A.6 对本研究的净影响

1. **协议优先级反转**：初稿按“chat_completions 为主”设计；核对后应把 `responses` 提为首选路径（官方主推 + 有状态 + 缓存计费 + 原生 agentic tools），chat_completions 降为兼容路径。P0 的 `agentChat` 两种都要实现，但测试与文档以 `responses` 语义为准。
2. **并行工具调用是默认行为**：runner 循环按批处理（一轮多个 `tool_calls` 并行执行、全部回填后再进下一轮），§3.4 伪代码已按此写；预算按“工具调用次数”计，与 `max_turns` 语义（限轮数）对齐。
3. **工具 schema 根必须是 object**：本设计 6 个工具的 parameters 都天然是 object，合规；未来加工具时不得用标量/数组根。
4. **中转站风险不变且更实**：官方把新能力全押在 Responses 上，中转站若只转 legacy chat/completions，则 C 路线（内置工具/MCP/多智能体）永远走不通——A 路线（自定义 function calling）是中转站场景下唯一可用的 agent 形态，这进一步支持 P0 的选型。
5. **计量字段可直接抄**：`reasoning_tokens` / `cached_prompt_text_tokens` / `prompt_image_tokens` / `server_side_tool_usage` 的语义已在官方文档明确，P0 的 usage 记账照此落库即可，成本审计口径与账单一致。

## 附录 B：初稿遗留的核对说明（已被附录 A 取代）

- 初稿时 docs.x.ai 因网络策略不可直连（web_fetch 报 non-public IP），xAI Agent Tools API 的存在性仅由搜索结果推断。2026-09-23 改用本机浏览器通道逐页核对完毕，结论以附录 A 为准。
