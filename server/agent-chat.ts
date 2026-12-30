import { AppError, safeStoredMessage } from './errors.js';
import type { ChatEndpoint, ChatMessageContent, ChatContentPart } from './grok.js';
import { stripThinkBlocks } from './think-tags.js';

/**
 * Agent 协议层：把「多轮 + 工具调用」循环映射到三种 Chat 线格式。
 *
 * 与 `chatComplete` 的分工：`chatComplete` 服务单轮提示词优化（system + 单条
 * user，已有调用点语义不能动）；本模块服务 agent runner，历史是完整多轮，
 * 请求携带 tools，响应要提取 tool_calls（可能一批多个——并行工具调用是
 * xAI 官方默认行为）。
 */

export interface AgentToolCall {
  id: string;
  name: string;
  /** 参数的 JSON 字符串（chat_completions / responses 原样是字符串；anthropic 是对象，统一序列化）。 */
  arguments: string;
}

export interface AgentToolDefinition {
  name: string;
  description: string;
  /** JSON Schema，根必须是 object（官方契约，否则上游 400 点名工具）。 */
  parameters: Record<string, unknown>;
}

export type AgentMessage =
  | { role: 'user'; text: string; images?: string[]; videos?: string[] }
  | { role: 'assistant'; text: string; toolCalls: AgentToolCall[] }
  | { role: 'tool_result'; toolCallId: string; name: string; content: string; isError?: boolean };

/**
 * 视频内容块的方言。`none` 表示当前模型不认视频块——此时绝不能发，
 * 由调用方回退到确定性抽帧，而不是发一个必然 400 的 payload。
 */
export type VideoPartDialect = 'mimo' | 'minimax' | 'none';

/**
 * 视频以 base64 直传时的体积上限（各家不同，取最保守的 50MB，与 MiMo 文档一致）。
 * 可用 `VIDEO_INLINE_MAX_BYTES` 调小——测试靠它验证「超限回退抽帧并如实告知」，
 * 不必真的造一个 50MB 的素材。
 */
export const VIDEO_INLINE_MAX_BYTES = Math.max(
  1,
  Number(process.env.VIDEO_INLINE_MAX_BYTES || 50 * 1024 ** 2),
);

/**
 * 判断某个「视频理解」绑定到底收不收视频块，以及用哪种方言。
 *
 * 这个表是白名单而不是黑名单：识别不出来就返回 `none`，调用方回退到确定性抽帧。
 * 宁可少传视频，也不要给一个不支持视频的模型发必然 400 的 payload。
 *
 * 依据（已核对官方文档）：
 * - 小米 MiMo：`mimo-v2.6-flash / pro / pro-ultraspeed / mimo-v2.5` 支持视频理解。
 * - MiniMax：只有 `MiniMax-M3.1-Flash-Preview` 与 `MiniMax-M3` 支持视频内容块，
 *   M2.x 不支持——所以这里必须卡 M3。
 */
export function resolveVideoDialect(model: string, baseUrl?: string): VideoPartDialect {
  const id = (model || '').trim().toLowerCase();
  const base = (baseUrl || '').trim().toLowerCase();
  if (id.startsWith('mimo-') || id.startsWith('mimo/')) return 'mimo';
  if (base.includes('xiaomimimo')) return 'mimo';
  if (/^minimax-m3(\.|$|-)/.test(id)) return 'minimax';
  if (base.includes('minimax') && id.startsWith('minimax-')) return 'minimax';
  return 'none';
}

export interface AgentChatUsage {
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
}

export interface AgentChatTurn {
  text: string;
  toolCalls: AgentToolCall[];
  finishReason: string | null;
  usage: AgentChatUsage | null;
  model: string;
}

export interface AgentChatInput {
  model: string;
  system: string;
  messages: AgentMessage[];
  tools: AgentToolDefinition[];
  maxTokens: number;
  temperature: number;
  signal?: AbortSignal;
  /** 视频块方言；缺省 none，即不发视频块（调用方应已回退抽帧）。 */
  videoDialect?: VideoPartDialect;
}

// ---------------------------------------------------------------------------
// 请求体组装
// ---------------------------------------------------------------------------

/**
 * 组装视频内容块。形状来自各自官方文档：
 * - mimo：`{ type:'video_url', video_url:{url}, fps, media_resolution }`（小米 MiMo 文档）
 * - minimax：`{ type:'video_url', video_url:{url} }`（MiniMax 官方 OpenAI Chat Completions
 *   示例，只有 `url`，不带 fps/media_resolution）
 * 未识别的方言返回 null，让调用方回退抽帧，而不是猜一个 key 去撞 400。
 */
function videoPart(dialect: VideoPartDialect, url: string): ChatContentPart | null {
  if (dialect === 'mimo') {
    return { type: 'video_url', video_url: { url }, fps: 2, media_resolution: 'default' };
  }
  if (dialect === 'minimax') {
    return { type: 'video_url', video_url: { url } };
  }
  return null;
}

function textWithImages(
  text: string,
  images?: string[],
  videos?: string[],
  dialect: VideoPartDialect = 'none',
): ChatMessageContent {
  const videoParts = dialect === 'none' ? [] : (videos || []).map((url) => videoPart(dialect, url)).filter(Boolean);
  if ((!images || !images.length) && !videoParts.length) return text;
  const parts: ChatContentPart[] = [{ type: 'text', text }];
  for (const url of images || []) parts.push({ type: 'image_url', image_url: { url } });
  for (const part of videoParts) if (part) parts.push(part);
  return parts;
}

/** Split a `data:` URL into the parts Anthropic's base64 image source needs. */
function anthropicImageBlock(url: string): Record<string, unknown> {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/is.exec(url);
  if (match && match[2]) {
    return {
      type: 'image',
      source: { type: 'base64', media_type: match[1] || 'image/png', data: match[3] || '' },
    };
  }
  return { type: 'image', source: { type: 'url', url } };
}

function chatCompletionsMessages(input: AgentChatInput) {
  const out: Array<Record<string, unknown>> = [];
  for (const message of input.messages) {
    if (message.role === 'user') {
      out.push({
        role: 'user',
        content: textWithImages(message.text, message.images, message.videos, input.videoDialect),
      });
    } else if (message.role === 'assistant') {
      const record: Record<string, unknown> = { role: 'assistant', content: message.text || null };
      if (message.toolCalls.length) {
        // tool_calls 必须原样回传，否则下一轮模型看不到自己发过的调用。
        record.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        }));
      }
      out.push(record);
    } else {
      out.push({
        role: 'tool',
        tool_call_id: message.toolCallId,
        content: message.content,
      });
    }
  }
  return out;
}

function anthropicMessages(input: AgentChatInput) {
  const out: Array<Record<string, unknown>> = [];
  for (const message of input.messages) {
    if (message.role === 'user') {
      const parts: Array<Record<string, unknown>> = [];
      if (message.text) parts.push({ type: 'text', text: message.text });
      for (const url of message.images || []) parts.push(anthropicImageBlock(url));
      out.push({ role: 'user', content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts });
    } else if (message.role === 'assistant') {
      const content: Array<Record<string, unknown>> = [];
      if (message.text) content.push({ type: 'text', text: message.text });
      for (const call of message.toolCalls) {
        // Anthropic 的 tool_use 入参是对象；arguments 统一存 JSON 字符串，这里还原。
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(call.arguments) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
        content.push({ type: 'tool_use', id: call.id, name: call.name, input: parsed });
      }
      out.push({ role: 'assistant', content });
    } else {
      // Anthropic 的 tool_result 作为 user 消息的 content 块回填。
      out.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: message.toolCallId,
            content: message.content,
            ...(message.isError ? { is_error: true } : {}),
          },
        ],
      });
    }
  }
  return out;
}

function responsesInput(input: AgentChatInput) {
  const out: Array<Record<string, unknown>> = [];
  for (const message of input.messages) {
    if (message.role === 'user') {
      const parts: Array<Record<string, unknown>> = [{ type: 'input_text', text: message.text }];
      for (const url of message.images || []) parts.push({ type: 'input_image', image_url: url });
      out.push({ role: 'user', content: parts });
    } else if (message.role === 'assistant') {
      if (message.text) out.push({ role: 'assistant', content: [{ type: 'output_text', text: message.text }] });
      for (const call of message.toolCalls) {
        // function_call item 原样回传，call_id 是续接键。
        out.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments });
      }
    } else {
      out.push({ type: 'function_call_output', call_id: message.toolCallId, output: message.content });
    }
  }
  return out;
}

/** 把工具定义映射到当前线格式。 */
export function buildAgentRequestBody(endpoint: ChatEndpoint, input: AgentChatInput) {
  if (endpoint === 'anthropic_messages') {
    return {
      model: input.model,
      max_tokens: input.maxTokens,
      temperature: input.temperature,
      ...(input.system.trim() ? { system: input.system } : {}),
      messages: anthropicMessages(input),
      tools: input.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      })),
    };
  }
  if (endpoint === 'responses') {
    return {
      model: input.model,
      input: [
        ...(input.system.trim() ? [{ role: 'system', content: input.system }] : []),
        ...responsesInput(input),
      ],
      max_output_tokens: input.maxTokens,
      temperature: input.temperature,
      tools: input.tools.map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
    };
  }
  return {
    model: input.model,
    temperature: input.temperature,
    max_tokens: input.maxTokens,
    tools: input.tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    })),
    messages: [
      ...(input.system.trim() ? [{ role: 'system', content: input.system }] : []),
      ...chatCompletionsMessages(input),
    ],
  };
}

export function agentChatPathname(endpoint: ChatEndpoint) {
  if (endpoint === 'anthropic_messages') return '/v1/messages';
  if (endpoint === 'responses') return '/v1/responses';
  return '/v1/chat/completions';
}

// ---------------------------------------------------------------------------
// 响应解析
// ---------------------------------------------------------------------------

function chatCompletionsToolCalls(payload: Record<string, unknown>): AgentToolCall[] {
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const message = (choices[0] as { message?: { tool_calls?: unknown } } | undefined)?.message;
  const raw = Array.isArray(message?.tool_calls) ? (message!.tool_calls as Array<Record<string, unknown>>) : [];
  return raw
    .map((call) => {
      const fn = (call.function && typeof call.function === 'object'
        ? call.function
        : {}) as { name?: unknown; arguments?: unknown };
      const id = typeof call.id === 'string' && call.id ? call.id : '';
      const name = typeof fn.name === 'string' && fn.name ? fn.name : '';
      if (!id || !name) return null;
      return { id, name, arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}) };
    })
    .filter((call): call is AgentToolCall => call !== null);
}

function anthropicToolCalls(payload: Record<string, unknown>): AgentToolCall[] {
  const content = Array.isArray(payload.content) ? (payload.content as Array<Record<string, unknown>>) : [];
  return content
    .map((block) => {
      if (block.type !== 'tool_use') return null;
      const id = typeof block.id === 'string' && block.id ? block.id : '';
      const name = typeof block.name === 'string' && block.name ? block.name : '';
      if (!id || !name) return null;
      const input = block.input && typeof block.input === 'object' ? block.input : {};
      return { id, name, arguments: JSON.stringify(input) };
    })
    .filter((call): call is AgentToolCall => call !== null);
}

function responsesToolCalls(payload: Record<string, unknown>): AgentToolCall[] {
  const output = Array.isArray(payload.output) ? (payload.output as Array<Record<string, unknown>>) : [];
  return output
    .map((item) => {
      if (item.type !== 'function_call') return null;
      const id = typeof item.call_id === 'string' && item.call_id ? item.call_id : '';
      const name = typeof item.name === 'string' && item.name ? item.name : '';
      if (!id || !name) return null;
      return { id, name, arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}) };
    })
    .filter((call): call is AgentToolCall => call !== null);
}

/** 提取回复文本（只认 assistant 正文，reasoning/thinking 块一律跳过）。 */
function blocksText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .map((block) => {
      const item = block as { type?: unknown; text?: unknown; content?: unknown };
      if (typeof item.type === 'string' && /^(thinking|reasoning)/i.test(item.type)) return '';
      if (typeof item.text === 'string') return item.text;
      return blocksText(item.content);
    })
    .join('');
}

function chatCompletionsText(payload: Record<string, unknown>): string {
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const message = (choices[0] as { message?: { content?: unknown } } | undefined)?.message;
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return (content as Array<{ type?: unknown; text?: unknown }>)
      .map((part) => (part.type === 'image_url' || typeof part.text !== 'string' ? '' : part.text))
      .join('');
  }
  return '';
}

function responsesText(payload: Record<string, unknown>): string {
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) return payload.output_text;
  const output = Array.isArray(payload.output) ? (payload.output as Array<Record<string, unknown>>) : [];
  return output
    .map((item) => (typeof item.type === 'string' && item.type !== 'message' ? '' : blocksText(item.content)))
    .join('');
}

function agentFinishReason(payload: Record<string, unknown>, endpoint: ChatEndpoint): string | null {
  if (endpoint === 'anthropic_messages') {
    return typeof payload.stop_reason === 'string' && payload.stop_reason ? payload.stop_reason : null;
  }
  if (endpoint === 'responses') {
    const details = payload.incomplete_details;
    if (details && typeof details === 'object') {
      const reason = (details as { reason?: unknown }).reason;
      if (typeof reason === 'string' && reason) return reason;
    }
    return typeof payload.status === 'string' && payload.status && payload.status !== 'completed'
      ? payload.status
      : null;
  }
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const reason = (choices[0] as { finish_reason?: unknown } | undefined)?.finish_reason;
  return typeof reason === 'string' && reason ? reason : null;
}

function agentUsage(payload: Record<string, unknown>): AgentChatUsage | null {
  const usage = payload.usage;
  if (!usage || typeof usage !== 'object') return null;
  const row = usage as Record<string, unknown>;
  const num = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const detail =
    row.output_tokens_details && typeof row.output_tokens_details === 'object'
      ? (row.output_tokens_details as { reasoning_tokens?: unknown })
      : {};
  return {
    promptTokens: num(row.prompt_tokens) ?? num(row.input_tokens),
    completionTokens: num(row.completion_tokens) ?? num(row.output_tokens),
    reasoningTokens: num(row.reasoning_tokens) ?? num(detail.reasoning_tokens),
    totalTokens: num(row.total_tokens),
  };
}

const TRUNCATION_REASONS = new Set(['length', 'max_tokens', 'max_output_tokens', 'incomplete']);

export function isAgentFinishTruncated(reason: string | null | undefined) {
  return typeof reason === 'string' && TRUNCATION_REASONS.has(reason.trim().toLowerCase());
}

/** 解析一次 agent 模型回复。上游业务错误（HTTP 200 + error 字段）在这里统一抛出。 */
export function parseAgentChatResponse(
  endpoint: ChatEndpoint,
  payload: Record<string, unknown>,
  fallbackModel: string,
): AgentChatTurn {
  const responseError: string =
    (typeof payload.error === 'string' ? payload.error.trim() : '') ||
    (payload.error &&
      typeof payload.error === 'object' &&
      typeof (payload.error as { message?: unknown }).message === 'string'
      ? ((payload.error as { message: string }).message || '').trim()
      : '') ||
    (typeof payload.message === 'string' ? payload.message.trim() : '') ||
    '';
  if (responseError) {
    throw new AppError({
      code: 'AGENT_CHAT_UPSTREAM_REJECTED',
      message: safeStoredMessage(responseError, 'Agent 模型拒绝了本次请求'),
      status: 502,
      retryable: false,
    });
  }

  const toolCalls =
    endpoint === 'anthropic_messages'
      ? anthropicToolCalls(payload)
      : endpoint === 'responses'
        ? responsesToolCalls(payload)
        : chatCompletionsToolCalls(payload);

  const text =
    endpoint === 'anthropic_messages'
      ? blocksText(payload.content)
      : endpoint === 'responses'
        ? responsesText(payload)
        : chatCompletionsText(payload);

  // 上游把思考写在正文里时（`<think>…</think>`），那些字符不是回复内容：
  // 留着会让聊天界面显示思考块，也会让这段文字流进后续的提示词。
  const split = stripThinkBlocks(typeof text === 'string' ? text : '');

  return {
    text: split.text,
    toolCalls,
    finishReason: agentFinishReason(payload, endpoint),
    usage: agentUsage(payload),
    model: typeof payload.model === 'string' && payload.model ? payload.model : fallbackModel,
  };
}
