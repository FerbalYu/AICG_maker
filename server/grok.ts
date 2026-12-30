import { AppError, safeStoredMessage } from './errors.js';
import {
  AGNES_MODEL_CATALOG,
  AUTODL_MODEL_CATALOG,
  LOCAL_Z_IMAGE_MODEL,
  MINIMAX_MODEL_CATALOG,
  detectProviderFamily,
  type ProviderFamily,
} from './adapters.js';
import { probeLocalZImage, LOCAL_Z_IMAGE_BASE_URL } from './local-z-image.js';
import { probeLocalQwenImage, LOCAL_QWEN_IMAGE_MODEL } from './local-qwen-image.js';
import { grokSubscriptionHeaders } from './grok-subscription.js';
import {
  agentChatPathname,
  buildAgentRequestBody,
  parseAgentChatResponse,
  type AgentChatInput,
  type AgentChatTurn,
} from './agent-chat.js';
import { ThinkTagFilter, stripThinkBlocks } from './think-tags.js';

interface GrokClientOptions {
  baseUrl: string;
  apiKey: string;
  healthPath?: string;
  /** Provider family; defaults to detection from `baseUrl`. */
  family?: ProviderFamily;
  /** Wire format for chat requests; defaults to `chat_completions`. */
  chatEndpoint?: ChatEndpoint;
  /**
   * Transport override for calls that outlive Node's global `fetch` ceiling
   * (measured: waiting for response headers throws `UND_ERR_HEADERS_TIMEOUT` at
   * 306.9s, and there is no per-request option that raises it). Defaults to the
   * global `fetch`, so every existing caller keeps its exact behaviour.
   */
  fetchImpl?: typeof fetch;
}

/**
 * Chat wire formats. Relays that only speak one of these are common enough
 * that the protocol is a per-provider setting rather than a per-family rule.
 */
export type ChatEndpoint = 'chat_completions' | 'anthropic_messages' | 'responses';

export const CHAT_ENDPOINTS: ChatEndpoint[] = ['chat_completions', 'anthropic_messages', 'responses'];

export function normalizeChatEndpoint(value: unknown): ChatEndpoint {
  return typeof value === 'string' && (CHAT_ENDPOINTS as string[]).includes(value)
    ? (value as ChatEndpoint)
    : 'chat_completions';
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  /**
   * 原生视频理解的内容块（OpenAI 兼容方言）。只有明确声明支持视频的模型才允许出现，
   * 形状按各家文档：MiMo 额外带 `fps` 与 `media_resolution`。
   */
  | {
      type: 'video_url';
      video_url: { url: string };
      fps?: number;
      media_resolution?: string;
    };

export type ChatMessageContent = string | ChatContentPart[];

export interface ChatCompleteInput {
  model: string;
  /** Omitted when empty, so single-turn probes stay single-message. */
  system?: string;
  user: ChatMessageContent;
  maxTokens: number;
  temperature: number;
  signal?: AbortSignal;
}

export interface ChatCompleteResult {
  text: string;
  model: string;
  /**
   * Normalized stop reason (`stop`, `length`/`max_tokens`, `content_filter`, ...).
   * Reasoning models bill their thinking to the same output budget as the reply,
   * so `length` with empty `text` means the budget ran out, not that the prompt
   * was filtered — the caller must not conflate the two.
   */
  finishReason: string | null;
}

/** Token accounting, normalized across the three wire formats. */
export interface ChatStreamUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
}

/** What a streaming call reports while it runs; the监控浮窗 draws these. */
export type ChatStreamEvent =
  /** 上游确认按 SSE 逐帧回答（已解析出第一个事件帧）。 */
  | { type: 'stream-start' }
  | { type: 'delta'; text: string }
  | { type: 'reasoning'; chars: number }
  | { type: 'usage'; usage: ChatStreamUsage };

export interface ChatCompleteStreamResult extends ChatCompleteResult {
  usage: ChatStreamUsage | null;
  /** True when the upstream really answered in SSE frames; false when it fell back to whole-body JSON. */
  streamed: boolean;
  /** Length of hidden reasoning (`reasoning_content` / `thinking_delta`), which is billed to the same budget. */
  reasoningChars: number;
}

/**
 * Join a provider base URL with a request path. Relays are frequently documented
 * — and other clients frequently configured — with the version segment already on
 * the base URL (`https://host/v1`), while ours always carry it in the path, so
 * collapse the duplicate instead of asking for `/v1/v1/...`.
 */
export function composeUpstreamUrl(baseUrl: string, pathname: string) {
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
  if (/\/v1$/i.test(baseUrl) && /^\/v1(\/|$)/i.test(path)) return `${baseUrl}${path.slice('/v1'.length)}`;
  return `${baseUrl}${path}`;
}

/** Human-readable provider name for probe/diagnostic copy. */
function providerLabel(family: ProviderFamily): string {
  if (family === 'grok-subscription') return 'Grok 订阅';
  if (family === 'autodl') return 'AutoDL.Art';
  if (family === 'minimax') return 'MiniMax 官方 H3';
  if (family === 'agnes') return 'agnes-ai';
  if (family === 'openai-image') return 'OpenAI 图片（gpt-image）';
  return 'xAI';
}

/** Split a `data:` URL into the base64 payload and media type Anthropic needs. */
function parseDataUrl(url: string) {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/is.exec(url);
  if (!match) return null;
  return { mediaType: match[1] || 'image/png', base64: Boolean(match[2]), data: match[3] || '' };
}

function anthropicContent(content: ChatMessageContent) {
  if (typeof content === 'string') return content;
  return content.map((part) => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    if (part.type === 'video_url') {
      // 视频块只存在于 chat_completions 方言。走到这里说明路由判断错了：
      // 宁可明确失败，也不要把视频当成图片发上去、让模型假装看过。
      throw new Error('video_url 内容块不支持 anthropic messages 方言');
    }
    const parsed = parseDataUrl(part.image_url.url);
    if (!parsed) return { type: 'image', source: { type: 'url', url: part.image_url.url } };
    if (!parsed.base64) return { type: 'image', source: { type: 'url', url: part.image_url.url } };
    return {
      type: 'image',
      source: { type: 'base64', media_type: parsed.mediaType, data: parsed.data },
    };
  });
}

function responsesContent(content: ChatMessageContent) {
  if (typeof content === 'string') return content;
  return content.map((part) => {
    if (part.type === 'text') return { type: 'input_text', text: part.text };
    if (part.type === 'video_url') {
      throw new Error('video_url 内容块不支持 responses 方言');
    }
    return { type: 'input_image', image_url: part.image_url.url };
  });
}

function chatCompletionText(data: Record<string, unknown>) {
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const message = (choices[0] as { message?: { content?: ChatMessageContent } } | undefined)?.message;
  return message?.content === undefined ? '' : chatTextFromContent(message.content);
}

function chatTextFromContent(content: ChatMessageContent | undefined) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      // Relays vary: some always set `type`, some only send `{ text }`. Image
      // parts never carry reply text, so they are dropped either way.
      const record = part as { type?: unknown; text?: unknown };
      if (record.type === 'image_url') return '';
      return typeof record.text === 'string' ? record.text : '';
    })
    .join('');
}

/** Anthropic returns `content: [{type:'text',text}]`; Responses returns `output[].content[].text`. */
function chatTextFromBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .map((block) => {
      const item = block as { type?: unknown; text?: unknown; content?: unknown };
      // Extended thinking arrives as its own block type; the model's private
      // reasoning must never be mistaken for the reply.
      if (typeof item.type === 'string' && /^(thinking|reasoning)/i.test(item.type)) return '';
      if (typeof item.text === 'string') return item.text;
      return chatTextFromBlocks(item.content);
    })
    .join('');
}

/**
 * The Responses API mixes reasoning items into `output`, so only assistant message
 * text may become the caller's result. Falling back to a blanket recursive read
 * would hand a reasoning summary back as if the model had answered.
 */
function responsesText(payload: Record<string, unknown>): string {
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) return payload.output_text;
  const output = Array.isArray(payload.output) ? payload.output : [];
  return output
    .map((item) => {
      const record = item as { type?: unknown; content?: unknown };
      if (typeof record.type === 'string' && record.type !== 'message') return '';
      return chatTextFromBlocks(record.content);
    })
    .join('');
}

/**
 * Stop reason in the provider's own vocabulary. Anthropic reports `stop_reason`,
 * Responses reports `incomplete_details.reason` (or a non-completed `status`), and
 * Chat Completions reports `choices[0].finish_reason`.
 */
function chatFinishReason(payload: Record<string, unknown>, endpoint: ChatEndpoint) {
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

const CHAT_TRUNCATION_REASONS = new Set(['length', 'max_tokens', 'max_output_tokens', 'incomplete']);

/** True when the upstream ran out of output budget instead of finishing its reply. */
export function isChatFinishTruncated(reason: string | null | undefined) {
  return typeof reason === 'string' && CHAT_TRUNCATION_REASONS.has(reason.trim().toLowerCase());
}

/**
 * Response-level error in whichever envelope the provider used: `{ error: string }`,
 * `{ error: { message } }` or a bare `{ message }`.
 */
function chatPayloadError(payload: Record<string, unknown>): string {
  return (
    (typeof payload.error === 'string' ? payload.error.trim() : '') ||
    (payload.error &&
    typeof payload.error === 'object' &&
    typeof (payload.error as { message?: unknown }).message === 'string'
      ? ((payload.error as { message: string }).message || '').trim()
      : '') ||
    (typeof payload.message === 'string' ? payload.message.trim() : '') ||
    ''
  );
}

/**
 * Normalize the three protocols' token accounting into one shape. A number the
 * upstream did not report stays `null` rather than 0: "not reported" and "really
 * zero" must not become the same figure in the monitor.
 */
function readChatUsage(payload: Record<string, unknown>, endpoint: ChatEndpoint): ChatStreamUsage | null {
  const usage = payload.usage;
  if (!usage || typeof usage !== 'object') return null;
  const row = usage as Record<string, unknown>;
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const detailCount = (value: unknown, key: string) => {
    if (!value || typeof value !== 'object') return null;
    return count((value as Record<string, unknown>)[key]);
  };
  if (endpoint === 'anthropic_messages') {
    // Extended thinking is billed inside output_tokens, so there is no separate count.
    return { promptTokens: count(row.input_tokens), completionTokens: count(row.output_tokens), reasoningTokens: null };
  }
  if (endpoint === 'responses') {
    return {
      promptTokens: count(row.input_tokens),
      completionTokens: count(row.output_tokens),
      reasoningTokens: detailCount(row.output_tokens_details, 'reasoning_tokens'),
    };
  }
  return {
    promptTokens: count(row.prompt_tokens),
    completionTokens: count(row.completion_tokens),
    reasoningTokens: detailCount(row.completion_tokens_details, 'reasoning_tokens'),
  };
}

/**
 * Hidden-reasoning length. Reasoning is billed to the same `max_tokens` budget as
 * the reply, and "budget spent on thinking, so the rewrite came back empty" is the
 * single most common way a prompt-optimization call fails — so the monitor has to
 * be able to show it next to the reply.
 */
function chatReasoningChars(payload: Record<string, unknown>, endpoint: ChatEndpoint): number {
  const lengthOf = (value: unknown) => (typeof value === 'string' ? value.length : 0);
  if (endpoint === 'anthropic_messages') {
    const blocks = Array.isArray(payload.content) ? payload.content : [];
    return blocks.reduce((sum, block) => {
      const item = block as { type?: unknown; thinking?: unknown };
      return /thinking/i.test(String(item.type || '')) ? sum + lengthOf(item.thinking) : sum;
    }, 0);
  }
  if (endpoint === 'responses') {
    const output = Array.isArray(payload.output) ? payload.output : [];
    return output.reduce((sum, item) => {
      const record = item as { type?: unknown; content?: unknown };
      if (!/^reasoning/i.test(String(record.type || ''))) return sum;
      const blocks = Array.isArray(record.content) ? record.content : [];
      return sum + blocks.reduce((inner: number, block) => inner + lengthOf((block as { text?: unknown }).text), 0);
    }, 0);
  }
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const message = (choices[0] as { message?: Record<string, unknown> } | undefined)?.message;
  return lengthOf(message?.reasoning_content) + lengthOf(message?.reasoning);
}

/** Read the reply out of a complete (non-streaming) payload of any protocol. */
function parseChatPayload(
  payload: Record<string, unknown>,
  endpoint: ChatEndpoint,
  fallbackModel: string,
): { text: string; model: string; finishReason: string | null; usage: ChatStreamUsage | null; reasoningChars: number } {
  const text =
    endpoint === 'anthropic_messages'
      ? chatTextFromBlocks(payload.content)
      : endpoint === 'responses'
        ? responsesText(payload)
        : chatCompletionText(payload);
  // 有些中转把思考直接写在正文里（`<think>…</think>`），这类思考不是答案，
  // 也不能混进提示词——记录 #975 就是这么把 34,666 字的提示词顶到上限之外的。
  const split = stripThinkBlocks(typeof text === 'string' ? text : '');
  return {
    text: split.text,
    model: typeof payload.model === 'string' && payload.model ? payload.model : fallbackModel,
    finishReason: chatFinishReason(payload, endpoint),
    usage: readChatUsage(payload, endpoint),
    reasoningChars: chatReasoningChars(payload, endpoint) + split.reasoningChars,
  };
}

/** Request path, body and auth style for one chat turn, with streaming on or off. */
function buildChatRequestBody(
  endpoint: ChatEndpoint,
  input: ChatCompleteInput,
  options: { stream: boolean },
) {
  const system = (input.system || '').trim();
  if (endpoint === 'anthropic_messages') {
    return {
      pathname: '/v1/messages',
      auth: 'anthropic' as const,
      body: {
        model: input.model,
        max_tokens: input.maxTokens,
        temperature: input.temperature,
        ...(system ? { system } : {}),
        messages: [{ role: 'user', content: anthropicContent(input.user) }],
        ...(options.stream ? { stream: true } : {}),
      },
    };
  }
  if (endpoint === 'responses') {
    return {
      pathname: '/v1/responses',
      auth: 'bearer' as const,
      body: {
        model: input.model,
        input: [
          ...(system ? [{ role: 'system', content: system }] : []),
          { role: 'user', content: responsesContent(input.user) },
        ],
        max_output_tokens: input.maxTokens,
        temperature: input.temperature,
        ...(options.stream ? { stream: true } : {}),
      },
    };
  }
  return {
    pathname: '/v1/chat/completions',
    auth: 'bearer' as const,
    body: {
      model: input.model,
      temperature: input.temperature,
      max_tokens: input.maxTokens,
      // Reasoning models can think for 100s+ and the upstream drops the connection
      // before any content is emitted; low effort keeps the round trip under the limit.
      reasoning_effort: 'low',
      messages: [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: input.user },
      ],
      // `include_usage` is what makes the final chunk carry exact token counts;
      // without it a streaming call cannot report a real tok/s.
      ...(options.stream ? { stream: true, stream_options: { include_usage: true } } : {}),
    },
  };
}

/**
 * Consume a chat response that was requested with `stream: true`.
 *
 * Gateways are not uniform here: some answer in SSE frames, some ignore `stream`
 * and return the whole completion as JSON anyway, and some speak SSE with a
 * non-SSE content type. So the body decides: the first decisive bytes select SSE
 * or JSON mode, and JSON mode is handled exactly like the non-streaming call —
 * which keeps the cost at one request per attempt instead of two.
 */
async function consumeChatStream(
  response: Response,
  endpoint: ChatEndpoint,
  fallbackModel: string,
  onEvent?: (event: ChatStreamEvent) => void,
): Promise<ChatCompleteStreamResult> {
  const contentType = response.headers.get('content-type') || '';
  let buffer = '';
  let mode: 'unknown' | 'sse' | 'json' = 'unknown';
  let text = '';
  let model = fallbackModel;
  let finishReason: string | null = null;
  let usage: ChatStreamUsage | null = null;
  let reasoningChars = 0;
  let sawSseFrame = false;

  /**
   * 一确认是 SSE 就立刻上报，而不是等结果出来再补：浮窗在整段生成期间都要显示
   * 「流式」，完成后才知道的话，用户看到的永远是「整包」。
   */
  const enterSse = () => {
    if (mode === 'sse') return;
    mode = 'sse';
    onEvent?.({ type: 'stream-start' });
  };
  if (/event-stream/i.test(contentType)) enterSse();

  const applyUsage = (next: ChatStreamUsage | null) => {
    if (!next) return;
    // Anthropic reports input tokens on `message_start` and output tokens on
    // `message_delta`, so partial reports merge instead of replacing.
    usage = { ...usage, ...next };
    onEvent?.({ type: 'usage', usage });
  };

  const appendReasoning = (chars: number) => {
    if (!chars) return;
    reasoningChars += chars;
    onEvent?.({ type: 'reasoning', chars });
  };

  /**
   * 正文与思考分流器。
   *
   * 上游把思考写在正文里时（`<think>…</think>`），流式增量里那些字符必须算
   * 思考、不能算答案：否则它们会一路进到提示词，把提示词顶爆。
   */
  const thinkFilter = new ThinkTagFilter();

  const appendText = (piece: string) => {
    if (!piece) return;
    const split = thinkFilter.push(piece);
    if (split.text) {
      text += split.text;
      onEvent?.({ type: 'delta', text: split.text });
    }
    appendReasoning(split.reasoningChars);
  };

  /** 流结束：把没闭合的思考与半截标签结算掉。 */
  const flushThink = () => {
    const split = thinkFilter.flush();
    if (split.text) {
      text += split.text;
      onEvent?.({ type: 'delta', text: split.text });
    }
    appendReasoning(split.reasoningChars);
  };

  const rejected = (message: string) =>
    new AppError({
      code: 'CHAT_UPSTREAM_REJECTED',
      message: safeStoredMessage(message, 'LLM 拒绝了本次提示词优化请求'),
      status: 502,
      retryable: false,
    });

  const handleFrame = (frame: string) => {
    const dataLines: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      // `:` starts an SSE comment; everything else that is not `data:` (event,
      // id, retry) is redundant here because the payload carries its own `type`.
      if (!line || line.startsWith(':')) continue;
      const match = /^data:\s?(.*)$/.exec(line);
      if (match) dataLines.push(match[1]);
    }
    if (!dataLines.length) return;
    const data = dataLines.join('\n').trim();
    if (!data || data === '[DONE]') return;
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(data) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      payload = parsed as Record<string, unknown>;
    } catch {
      throw new AppError({
        code: 'CHAT_STREAM_UNSUPPORTED',
        message: '上游流式响应包含无法解析的数据帧',
        status: 502,
        retryable: true,
      });
    }
    sawSseFrame = true;
    const payloadError = chatPayloadError(payload);
    if (payloadError) throw rejected(payloadError);
    if (typeof payload.model === 'string' && payload.model) model = payload.model;
    applyUsage(readChatUsage(payload, endpoint));

    if (endpoint === 'anthropic_messages') {
      const type = String(payload.type || '');
      if (type === 'message_start') {
        const message = payload.message as Record<string, unknown> | undefined;
        if (message && typeof message.model === 'string' && message.model) model = message.model;
        applyUsage(message ? readChatUsage(message, 'anthropic_messages') : null);
        return;
      }
      if (type === 'content_block_delta') {
        const delta = payload.delta as Record<string, unknown> | undefined;
        if (delta?.type === 'text_delta') appendText(typeof delta.text === 'string' ? delta.text : '');
        else if (delta?.type === 'thinking_delta') {
          appendReasoning(typeof delta.thinking === 'string' ? delta.thinking.length : 0);
        }
        return;
      }
      if (type === 'message_delta') {
        const delta = payload.delta as Record<string, unknown> | undefined;
        if (typeof delta?.stop_reason === 'string' && delta.stop_reason) finishReason = delta.stop_reason;
        return;
      }
      return;
    }

    if (endpoint === 'responses') {
      const type = String(payload.type || '');
      if (type === 'response.output_text.delta') {
        appendText(typeof payload.delta === 'string' ? payload.delta : '');
        return;
      }
      if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
        appendReasoning(typeof payload.delta === 'string' ? payload.delta.length : 0);
        return;
      }
      if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') {
        const body = payload.response as Record<string, unknown> | undefined;
        if (body) {
          if (typeof body.model === 'string' && body.model) model = body.model;
          applyUsage(readChatUsage(body, 'responses'));
          finishReason = chatFinishReason(body, 'responses');
          if (type === 'response.failed') {
            const failure = body.error as { message?: unknown } | undefined;
            const message = failure && typeof failure.message === 'string' ? failure.message : '';
            throw rejected(message || '上游流式响应以 failed 结束');
          }
        }
        return;
      }
      return;
    }

    const choices = Array.isArray(payload.choices) ? payload.choices : [];
    const choice = choices[0] as
      | { delta?: Record<string, unknown>; message?: Record<string, unknown>; text?: unknown; finish_reason?: unknown }
      | undefined;
    // `delta` is the spec; a few relays stream whole `message` objects instead,
    // and some send a bare `text` — all three are the same reply text here.
    const piece =
      chatTextFromContent(choice?.delta?.content as ChatMessageContent | undefined) ||
      chatTextFromContent(choice?.message?.content as ChatMessageContent | undefined) ||
      (typeof choice?.text === 'string' ? choice.text : '');
    appendText(piece);
    const reasoning = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
    if (typeof reasoning === 'string') appendReasoning(reasoning.length);
    if (typeof choice?.finish_reason === 'string' && choice.finish_reason) finishReason = choice.finish_reason;
  };

  const drain = (flush = false) => {
    const frames = buffer.split(/\r?\n\r?\n/);
    const tail = frames.pop() ?? '';
    for (const item of frames) handleFrame(item);
    if (flush) {
      if (tail.trim()) handleFrame(tail);
      buffer = '';
      return;
    }
    buffer = tail;
  };

  const absorb = (chunk: string) => {
    if (!chunk) return;
    buffer += chunk;
    if (mode === 'unknown') {
      const probe = buffer.replace(/^[\s\ufeff]+/, '');
      if (/^(data:|event:|id:|retry:|:)/.test(probe)) enterSse();
      else if (/^[[{]/.test(probe)) mode = 'json';
      else return; // Not decisive yet — keep buffering.
    }
    if (mode === 'sse') drain();
  };

  const reader = response.body?.getReader();
  if (!reader) {
    throw new AppError({
      code: 'CHAT_STREAM_UNSUPPORTED',
      message: '上游流式响应没有响应体',
      status: 502,
      retryable: true,
    });
  }
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    absorb(decoder.decode(value, { stream: true }));
  }
  absorb(decoder.decode());
  // `mode` 只会在 enterSse 这个闭包里变成 'sse'，TS 的控制流分析看不到这一点，
  // 会把这里的比较判成永远不成立，所以经由谓词读它。
  const isSse = () => mode === 'sse';
  if (isSse()) drain(true);

  if (isSse()) {
    if (!sawSseFrame) {
      throw new AppError({
        code: 'CHAT_STREAM_UNSUPPORTED',
        message: '上游声称流式响应，但没有返回任何数据帧',
        status: 502,
        retryable: true,
      });
    }
    flushThink();
    return { text, model, finishReason, usage, streamed: true, reasoningChars };
  }

  // Not SSE: the upstream ignored `stream` (or answered JSON with an SSE content
  // type). Parse it as one complete payload rather than spending a second request.
  let payload: Record<string, unknown> = {};
  const trimmed = buffer.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      payload = parsed as Record<string, unknown>;
    } catch {
      throw new AppError({
        code: 'CHAT_STREAM_UNSUPPORTED',
        message: '上游响应既不是流式数据帧，也不是可解析的 JSON',
        status: 502,
        retryable: true,
      });
    }
  }
  const payloadError = chatPayloadError(payload);
  if (payloadError) throw rejected(payloadError);
  const parsed = parseChatPayload(payload, endpoint, fallbackModel);
  // Emit the whole reply as a single delta so the monitor shows it even though
  // nothing streamed. `parsed.text` already has the inline thinking removed.
  appendText(parsed.text);
  flushThink();
  return { ...parsed, streamed: false };
}

export interface GrokProbeResult {
  status: 'available' | 'unavailable' | 'unconfigured';
  checkedAt: string;
  message: string;
  latencyMs?: number;
}

export type ModelKind = 'chat' | 'image' | 'video' | 'unknown';

export interface GrokModelInfo {
  id: string;
  kind: ModelKind;
  ownedBy?: string | null;
}

export interface GrokModelConnectResult {
  id: string;
  kind: ModelKind;
  status: 'available' | 'unavailable' | 'skipped';
  message: string;
  latencyMs?: number;
}

export interface GrokDiagnostics extends GrokProbeResult {
  models: GrokModelInfo[];
  modelTests: GrokModelConnectResult[];
  recommendedChatModel?: string | null;
  recommendedImageModel?: string | null;
  recommendedVideoModel?: string | null;
}

const LOCAL_Z_IMAGE_CATALOG: GrokModelInfo[] = [{ id: LOCAL_Z_IMAGE_MODEL, kind: 'image', ownedBy: 'waterfish-local' }];

const MAX_DIAGNOSTIC_LENGTH = 120;

/**
 * Summarize a failed `fetch` into one short, log-safe clause.
 *
 * A bare `catch {}` collapses DNS failures, refused connections, resets, TLS
 * errors and timeouts into the same sentence, which made transient upstream
 * outages impossible to tell apart from a misconfigured base URL. Node reports
 * the real reason on `error.cause`, so surface it next to the friendly message.
 */
export function describeFetchFailure(error: unknown, host: string) {
  const target = host ? ` ${host}` : '';
  // `AbortSignal.timeout()` 抛的是 name 为 TimeoutError 的 DOMException，不是 AbortError；
  // 两者都是「我们自己不等了」，但必须区别于「连不上」，否则会把人引向错误的排查方向。
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return `请求超时或已取消${target}`.trim();
  }
  const cause = (error as { cause?: unknown } | null)?.cause;
  if (cause && typeof cause === 'object') {
    const row = cause as { code?: unknown; syscall?: unknown; message?: unknown };
    const code = typeof row.code === 'string' ? row.code.trim() : '';
    const syscall = typeof row.syscall === 'string' ? row.syscall.trim() : '';
    const message = typeof row.message === 'string' ? row.message.trim() : '';
    // Node 的 fetch 自带等待上限（实测等响应头 300 秒就抛 UND_ERR_HEADERS_TIMEOUT，
    // 且没有 per-request 参数可调），报「等超时了」比报一串内部常量有用。
    if (code === 'UND_ERR_HEADERS_TIMEOUT') return `等待上游响应超过本机上限${target}`.trim();
    if (code === 'UND_ERR_BODY_TIMEOUT') return `读取上游响应超过本机上限${target}`.trim();
    if (code === 'UND_ERR_ABORTED') return `请求超时或已取消${target}`.trim();
    const detail = [code, syscall, message].filter(Boolean).join(' ').trim();
    if (detail) return detail.slice(0, MAX_DIAGNOSTIC_LENGTH);
  }
  if (error instanceof Error && error.message) {
    return `${error.name}: ${error.message}`.slice(0, MAX_DIAGNOSTIC_LENGTH);
  }
  return `无法建立连接${target}`.trim();
}

async function mapPool<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  if (!items.length) return [];
  const limit = Math.max(1, concurrency);
  const results: R[] = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

function upstreamError(status: number, detail?: string) {
  const suffix = detail && detail !== status.toString() ? `：${detail}` : '';
  if (status === 401 || status === 403) {
    return new AppError({
      code: 'XAI_AUTH_FAILED',
      message: `上游鉴权失败，请检查 API Key${suffix}`,
      status: 502,
      retryable: false,
    });
  }
  if (status === 429) {
    return new AppError({
      code: 'XAI_RATE_LIMITED',
      message: `上游请求过于频繁，请稍后重试${suffix}`,
      status: 429,
      retryable: true,
    });
  }
  if (status >= 500) {
    return new AppError({
      code: 'XAI_UNAVAILABLE',
      message: `上游服务暂时不可用（${status}）${suffix ? `：${detail}` : '，请稍后重试'}`,
      status: 502,
      retryable: true,
      // 上游真实状态码不能只留在文案里：524/504 是「网关放弃等待源站」，意味着源站那边的
      // 上游**还在跑**、可能已经出图并计费；500/503 则是上游自己拒绝。两者的处理方式不同，
      // 所以调用方需要能机器可读地拿到它（例如三视图失败后的中继计费对账）。
      details: { upstream_status: status },
    });
  }
  return new AppError({
    code: 'XAI_REQUEST_FAILED',
    message: `上游请求失败（${status}）${suffix ? `：${detail}` : '，请检查参数后重试'}`,
    status: 502,
    retryable: status >= 408,
  });
}

/**
 * Pull a short, sanitized error message out of an upstream error payload so
 * the UI can show the real reason (e.g. agnes UnsupportedParamsError) instead
 * of a bare status code. Accepts { error: { message } }, { error: string },
 * { message }, or a plain JSON string.
 */
function extractUpstreamErrorDetail(text: string, status: number): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  try {
    const payload = JSON.parse(trimmed) as Record<string, unknown>;
    const errorValue = payload.error;
    if (typeof errorValue === 'string' && errorValue.trim()) return errorValue.trim();
    if (errorValue && typeof errorValue === 'object') {
      const message = (errorValue as { message?: unknown }).message;
      if (typeof message === 'string' && message.trim()) return message.trim();
    }
    if (typeof payload.message === 'string' && payload.message.trim()) return payload.message.trim();
  } catch {
    // Non-JSON bodies (HTML etc.) stay hidden below.
  }
  return String(status);
}

export function classifyModelKind(modelId: string): ModelKind {
  const id = (modelId || '').toLowerCase();
  if (!id) return 'unknown';
  if (id.startsWith('minimax_h3_')) return 'video';
  // `MiniMax-H3` 是视频模型（官方平台与 GoAnyAI 都用它）；不单列的话它会因为
  // 名字里带 "mini" 被当成对话模型，视频模型列表里就永远选不到它。
  if (id.startsWith('minimax-h3')) return 'video';
  if (
    id.includes('imagine-video') ||
    id.includes('video-') ||
    id.includes('-video') ||
    /(^|[^a-z])video([^a-z]|$)/.test(id)
  ) {
    return 'video';
  }
  if (
    id.includes('imagine-image') ||
    id.includes('image-') ||
    id.includes('-image') ||
    id.includes('flux') ||
    id.includes('dall-e') ||
    id.includes('stable-diffusion') ||
    /(^|[^a-z])image([^a-z]|$)/.test(id)
  ) {
    return 'image';
  }
  if (
    id.includes('grok') ||
    id.includes('gpt') ||
    id.includes('claude') ||
    id.includes('chat') ||
    id.includes('llm') ||
    id.includes('instruct') ||
    id.includes('mini') ||
    id.includes('sonnet') ||
    id.includes('opus') ||
    id.includes('haiku')
  ) {
    return 'chat';
  }
  return 'unknown';
}

function classifyModelRow(id: string, row: Record<string, unknown>): ModelKind {
  const architecture = row.architecture && typeof row.architecture === 'object'
    ? (row.architecture as Record<string, unknown>)
    : null;
  const outputs = Array.isArray(architecture?.output_modalities)
    ? architecture.output_modalities.map((value) => String(value).toLowerCase())
    : [];
  if (outputs.includes('image')) return 'image';
  if (outputs.includes('video')) return 'video';
  return classifyModelKind(id);
}

function extractModelIds(payload: unknown): GrokModelInfo[] {
  const rows: unknown[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown[] }).data)
      ? ((payload as { data: unknown[] }).data)
      : payload && typeof payload === 'object' && Array.isArray((payload as { models?: unknown[] }).models)
        ? ((payload as { models: unknown[] }).models)
        : [];

  const seen = new Set<string>();
  const models: GrokModelInfo[] = [];
  for (const row of rows) {
    if (typeof row === 'string') {
      const id = row.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({ id, kind: classifyModelKind(id) });
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown> & { id?: unknown; name?: unknown; owned_by?: unknown; ownedBy?: unknown };
    const id = String(item.id || item.name || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      kind: classifyModelRow(id, item),
      ownedBy: typeof item.owned_by === 'string' ? item.owned_by : typeof item.ownedBy === 'string' ? item.ownedBy : null,
    });
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

function pickRecommended(models: GrokModelInfo[], kind: ModelKind, preferred?: string | null) {
  if (preferred && models.some((model) => model.id === preferred)) return preferred;
  // Prefer common Grok media ids when present; otherwise first same-kind model.
  if (kind === 'image') {
    const grokImage = models.find((model) => {
      const id = model.id.toLowerCase();
      return id.startsWith('grok-imagine-image') || id.includes('grok-image') || id.includes('imagine-image');
    });
    if (grokImage) return grokImage.id;
  }
  if (kind === 'video') {
    const grokVideo = models.find((model) => {
      const id = model.id.toLowerCase();
      return (
        id.startsWith('grok-imagine-video') ||
        id.startsWith('grok-video') ||
        id.includes('imagine-video') ||
        id.includes('grok-video')
      );
    });
    if (grokVideo) return grokVideo.id;
  }
  const exact = models.find((model) => model.kind === kind);
  if (exact) return exact.id;
  if (preferred) return preferred;
  return models[0]?.id || null;
}

export function createGrokClient(options: GrokClientOptions) {
  const rawBaseUrl = options.baseUrl.replace(/\/$/, '');
  const family: ProviderFamily = options.family || detectProviderFamily(rawBaseUrl, null);
  // OpenRouter documents the API under https://openrouter.ai/api. Accept the
  // host root as a convenience and normalize it before composing `/v1/*` paths.
  const baseUrl = family === 'openrouter' && /^https?:\/\/openrouter\.ai$/i.test(rawBaseUrl)
    ? `${rawBaseUrl}/api`
    : rawBaseUrl;
  const healthPath = options.healthPath || '/v1/models';

  function requireConfig() {
    if (family === 'local-z-image' || family === 'local-qwen-image') return;
    if (!baseUrl) {
      throw new AppError({
        code: 'XAI_BASE_URL_MISSING',
        message: '尚未配置 XAI_API_BASE_URL',
        status: 503,
      });
    }
    if (!options.apiKey && family !== 'grok-subscription') {
      throw new AppError({
        code: 'XAI_API_KEY_MISSING',
        message: '尚未配置 XAI_API_KEY',
        status: 503,
      });
    }
  }

  /** Auth + content type for one upstream call, shared by buffered and streaming requests. */
  async function upstreamHeaders(init: RequestInit, call: { auth?: 'bearer' | 'anthropic' }) {
    const headers = new Headers(init.headers);
    if (family === 'grok-subscription') {
      // 订阅代理不吃普通 API Key：token 与 CLI 标识头都从本机 `grok login`
      // 的会话文件解析（与 DSH 的 Grok 订阅路由共用，快过期时自动续期）。
      for (const [name, value] of Object.entries(await grokSubscriptionHeaders())) {
        headers.set(name, value);
      }
    } else if (call.auth === 'anthropic') {
      // Anthropic Messages authenticates on x-api-key, not on a bearer token.
      headers.set('x-api-key', options.apiKey);
      headers.set('anthropic-version', '2023-06-01');
    } else {
      headers.set('Authorization', family === 'autodl' ? options.apiKey : `Bearer ${options.apiKey}`);
    }
    // FormData sets its own multipart boundary — overriding it breaks the upload.
    if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return headers;
  }

  /**
   * Open an upstream response without reading it, so a streaming caller can keep
   * the body live. Transport failures are mapped here because a bare catch
   * collapses DNS failures, refused connections, resets, TLS errors and timeouts
   * into the same sentence — the transport-level reason has to survive.
   */
  async function openUpstream(
    pathname: string,
    init: RequestInit = {},
    call: { auth?: 'bearer' | 'anthropic' } = {},
  ) {
    requireConfig();
    const url = composeUpstreamUrl(baseUrl, pathname);
    // 在 try 之外解析请求头：Grok 订阅登录缺失/续期失败时要保留它自己的错误码，
    // 不能被下面的网络异常分支改写成“无法连接上游服务”。
    const headers = await upstreamHeaders(init, call);
    try {
      return await (options.fetchImpl ?? fetch)(url, { ...init, headers });
    } catch (error) {
      const detail = describeFetchFailure(error, url);
      // 等超时与连不上不是一回事：前者是「上游在跑但没回话」，后者才要查网络与地址。
      // 把它们混成一句话，会让人拿着正常的中转地址去排查自己的网络。
      const causeCode = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
      const timedOut = (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
        || causeCode === 'UND_ERR_HEADERS_TIMEOUT'
        || causeCode === 'UND_ERR_BODY_TIMEOUT'
        || causeCode === 'UND_ERR_ABORTED';
      throw new AppError({
        code: 'XAI_NETWORK_ERROR',
        message: timedOut
          ? `等待上游响应超时，本机已放弃本次请求（${detail}）`
          : `无法连接上游服务，请检查网络或接口地址（${detail}）`,
        status: 502,
        retryable: true,
      });
    }
  }

  async function request(
    pathname: string,
    init: RequestInit = {},
    call: { auth?: 'bearer' | 'anthropic' } = {},
  ) {
    const url = composeUpstreamUrl(baseUrl, pathname);
    const response = await openUpstream(pathname, init, call);

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new AppError({
        code: 'XAI_NETWORK_ERROR',
        message: `上游响应读取中断（${describeFetchFailure(error, new URL(url).host)}）`,
        status: 502,
        retryable: true,
      });
    }
    if (!response.ok) throw upstreamError(response.status, extractUpstreamErrorDetail(text, response.status));
    if (!text) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AppError({
        code: 'XAI_INVALID_RESPONSE',
        message: '上游返回了无法识别的响应，请稍后重试',
        status: 502,
        retryable: true,
      });
    }
  }

  /**
   * Single-turn chat completion in whichever wire format the provider speaks.
   * Gateways differ on path, auth header, body field names and response shape,
   * so callers get `{ text, model }` and never touch the protocol details.
   *
   * Returns the same rich shape as `chatCompleteStream` (with `streamed: false`)
   * so a buffered reply still carries its token counts and hidden-reasoning
   * length — the monitor must not go blind just because streaming was not used.
   */
  async function chatComplete(input: ChatCompleteInput): Promise<ChatCompleteStreamResult> {
    const endpoint = options.chatEndpoint || 'chat_completions';
    const { pathname, body, auth } = buildChatRequestBody(endpoint, input, { stream: false });

    const data = (await request(
      pathname,
      { method: 'POST', body: JSON.stringify(body), signal: input.signal },
      { auth },
    )) as Record<string, unknown> | null;
    const payload = data || {};
    const responseError = chatPayloadError(payload);
    if (responseError) {
      throw new AppError({
        code: 'CHAT_UPSTREAM_REJECTED',
        message: safeStoredMessage(responseError, 'LLM 拒绝了本次提示词优化请求'),
        status: 502,
        retryable: false,
      });
    }

    return { ...parseChatPayload(payload, endpoint, input.model), streamed: false };
  }

  /**
   * Same turn as `chatComplete`, but asked for in streaming form: each increment
   * of the reply is handed to `onEvent` as it arrives, so the UI can show the
   * model writing and a live tokens/s figure instead of a spinner.
   *
   * A gateway that ignores `stream` (or refuses the flag) is handled without a
   * second request: a whole-body JSON answer is parsed as a normal completion. Only
   * a genuine streaming-protocol failure surfaces `CHAT_STREAM_UNSUPPORTED`, and
   * the caller decides whether to retry the turn without streaming.
   */
  async function chatCompleteStream(
    input: ChatCompleteInput,
    onEvent?: (event: ChatStreamEvent) => void,
  ): Promise<ChatCompleteStreamResult> {
    const endpoint = options.chatEndpoint || 'chat_completions';
    const { pathname, body, auth } = buildChatRequestBody(endpoint, input, { stream: true });
    const url = composeUpstreamUrl(baseUrl, pathname);
    const response = await openUpstream(
      pathname,
      { method: 'POST', body: JSON.stringify(body), signal: input.signal, headers: { accept: 'text/event-stream' } },
      { auth },
    );
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw upstreamError(response.status, extractUpstreamErrorDetail(detail, response.status));
    }
    try {
      return await consumeChatStream(response, endpoint, input.model, onEvent);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError({
        code: 'XAI_NETWORK_ERROR',
        message: `上游流式响应中断（${describeFetchFailure(error, url)}）`,
        status: 502,
        retryable: true,
      });
    }
  }

  /**
   * Multi-turn agent completion with tool calling. Shares the wire-format
   * plumbing (`request`, auth, error mapping) with `chatComplete` but keeps the
   * single-turn callers untouched: agent history is a full message list, the
   * request carries tool definitions, and the reply may contain a batch of
   * tool calls (parallel calling is the upstream default).
   */
  async function agentChat(input: AgentChatInput): Promise<AgentChatTurn> {
    const endpoint = options.chatEndpoint || 'chat_completions';
    const pathname = agentChatPathname(endpoint);
    const body = buildAgentRequestBody(endpoint, input);
    const data = (await request(pathname, {
      method: 'POST',
      body: JSON.stringify(body),
      signal: input.signal,
    })) as Record<string, unknown> | null;
    return parseAgentChatResponse(endpoint, data || {}, input.model);
  }

  async function probe(timeoutMs = 3500): Promise<GrokProbeResult> {
    const checkedAt = new Date().toISOString();
    if (family === 'local-qwen-image') return probeLocalQwenImage();
    if (family === 'local-z-image' || baseUrl === LOCAL_Z_IMAGE_BASE_URL) return probeLocalZImage();
    if (!baseUrl || (!options.apiKey && family !== 'grok-subscription')) {
      return {
        status: 'unconfigured',
        checkedAt,
        message: family === 'agnes'
          ? 'agnes-ai 尚未配置'
          : family === 'autodl'
            ? 'AutoDL.Art 尚未配置'
            : family === 'minimax'
              ? 'MiniMax 官方 H3 尚未配置'
              : 'xAI 尚未配置',
      };
    }

    const started = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (family === 'agnes' || family === 'autodl' || family === 'minimax') {
        // These providers expose no OpenAI-compatible model list. Any ordinary
        // HTTP response proves the host/auth path is reachable; diagnostics use
        // a maintained built-in catalog without triggering paid generation.
        const url = composeUpstreamUrl(baseUrl, healthPath);
        const response = await fetch(url, {
          method: 'GET',
          signal: controller.signal,
          headers: {
            Authorization: family === 'autodl' ? options.apiKey : `Bearer ${options.apiKey}`,
          },
        });
        const reachable =
          response.status === 200 ||
          response.status === 401 ||
          response.status === 403 ||
          response.status === 404 ||
          response.status === 405;
        await response.body?.cancel().catch(() => undefined);
        const label = providerLabel(family);
        return {
          status: reachable ? 'available' : 'unavailable',
          checkedAt,
          message: reachable
            ? `${label} 上游可达（无模型列表接口，已使用内置目录）`
            : `${label} 上游响应异常（${response.status}）`,
          latencyMs: Date.now() - started,
        };
      }
      await request(healthPath, { method: 'GET', signal: controller.signal });
      return {
        status: 'available',
        checkedAt,
        message: 'xAI 上游可用',
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      const message =
        error instanceof AppError
          ? error.message
          : `xAI 上游暂时不可用（${describeFetchFailure(error, baseUrl)}）`;
      return {
        status: 'unavailable',
        checkedAt,
        message,
        latencyMs: Date.now() - started,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function listModels(timeoutMs = 8000): Promise<{ models: GrokModelInfo[]; latencyMs: number }> {
    requireConfig();
    if (family === 'local-qwen-image') return { models: [{ id: LOCAL_QWEN_IMAGE_MODEL, kind: 'image' as const, ownedBy: 'comfyui-local' }], latencyMs: 0 };
    if (family === 'local-z-image') return { models: LOCAL_Z_IMAGE_CATALOG, latencyMs: 0 };
    const started = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const payload = await request(healthPath, { method: 'GET', signal: controller.signal });
      return {
        models: extractModelIds(payload),
        latencyMs: Date.now() - started,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function testChatModel(modelId: string, timeoutMs = 12000): Promise<GrokModelConnectResult> {
    const id = modelId.trim();
    const kind = classifyModelKind(id);
    if (!id) {
      return { id: '', kind: 'unknown', status: 'skipped', message: '未指定模型' };
    }
    const started = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      await chatComplete({
        model: id,
        user: 'ping',
        maxTokens: 1,
        temperature: 0,
        signal: controller.signal,
      });
      return {
        id,
        kind,
        status: 'available',
        message: 'Chat 模型可连通',
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      const message = error instanceof AppError ? error.message : 'Chat 模型不可用';
      return {
        id,
        kind,
        status: 'unavailable',
        message,
        latencyMs: Date.now() - started,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Two-step diagnostics for messy gateways:
   * 1) list models
   * 2) lightly probe selected chat models for real connectivity
   * Image/video models are reported from the catalog without paid generation calls.
   */
  async function diagnose(input: {
    chatModel?: string | null;
    testModels?: string[];
    maxChatTests?: number;
    /** When set, connectivity is tested for this model alone. */
    onlyModel?: string | null;
  } = {}): Promise<GrokDiagnostics> {
    const checkedAt = new Date().toISOString();
    if (family === 'local-z-image' || family === 'local-qwen-image') {
      const qwen = family === 'local-qwen-image';
      const probe = await (qwen ? probeLocalQwenImage() : probeLocalZImage());
      const model = qwen ? LOCAL_QWEN_IMAGE_MODEL : LOCAL_Z_IMAGE_MODEL;
      return {
        ...probe,
        models: qwen ? [{ id: model, kind: 'image', ownedBy: 'comfyui-local' }] : LOCAL_Z_IMAGE_CATALOG,
        modelTests: [{ id: model, kind: 'image', status: probe.status === 'available' ? 'skipped' : 'unavailable', message: probe.message }],
        recommendedChatModel: null,
        recommendedImageModel: model,
        recommendedVideoModel: null,
      };
    }
    if (!baseUrl || (!options.apiKey && family !== 'grok-subscription')) {
      return {
        status: 'unconfigured',
        checkedAt,
        message: 'xAI 尚未配置',
        models: [],
        modelTests: [],
        recommendedChatModel: input.chatModel || null,
        recommendedImageModel: null,
        recommendedVideoModel: null,
      };
    }

    const started = Date.now();
    const onlyModel = (input.onlyModel || '').trim();
    let models: GrokModelInfo[] = [];
    let listLatency = 0;
    let catalogFallback = false;
    let listError: string | null = null;
    try {
      const listed = await listModels();
      models = listed.models;
      listLatency = listed.latencyMs;
    } catch (error) {
      if (family === 'agnes' || family === 'autodl' || family === 'minimax') {
        // No /v1/models endpoint — use the provider-specific catalog so the
        // settings page can bind capabilities without a paid generation probe.
        const catalog =
          family === 'autodl'
            ? AUTODL_MODEL_CATALOG
            : family === 'minimax'
              ? MINIMAX_MODEL_CATALOG
              : AGNES_MODEL_CATALOG;
        models = catalog.map((model) => ({
          id: model.id,
          kind: model.kind,
          ownedBy: model.ownedBy,
        }));
        catalogFallback = true;
      } else if (onlyModel) {
        // A focused run answers "is this one model reachable". The catalog is a
        // separate concern: when it is unreachable (wrong health path, gateway
        // without /v1/models) the single model still deserves a straight answer.
        listError = error instanceof AppError ? error.message : '无法读取模型列表';
      } else {
        const message = error instanceof AppError ? error.message : '无法读取模型列表';
        return {
          status: 'unavailable',
          checkedAt,
          message,
          latencyMs: Date.now() - started,
          models: [],
          modelTests: [],
          recommendedChatModel: input.chatModel || null,
          recommendedImageModel: null,
          recommendedVideoModel: null,
        };
      }
    }

    const preferredChat = (input.chatModel || '').trim() || null;
    const recommendedChatModel = pickRecommended(models, 'chat', preferredChat);
    const recommendedImageModel = pickRecommended(models, 'image');
    const recommendedVideoModel = pickRecommended(models, 'video');

    const explicit = (input.testModels || []).map((value) => value.trim()).filter(Boolean);
    const chatCandidates: string[] = [];
    const pushUnique = (id?: string | null) => {
      const value = (id || '').trim();
      if (!value || chatCandidates.includes(value)) return;
      chatCandidates.push(value);
    };

    for (const model of models) {
      if (model.kind === 'chat' || model.kind === 'unknown') pushUnique(model.id);
    }
    pushUnique(preferredChat);
    pushUnique(recommendedChatModel);
    for (const id of explicit) {
      if (classifyModelKind(id) === 'chat' || classifyModelKind(id) === 'unknown') pushUnique(id);
    }

    // A focused run tests just the requested model, so one bad id cannot hide in
    // a long list of catalog-wide failures.
    const candidates = onlyModel ? [onlyModel] : chatCandidates;
    const maxChatTests = Math.max(0, input.maxChatTests ?? 24);
    const modelTests: GrokModelConnectResult[] = await mapPool(
      candidates.slice(0, onlyModel ? 1 : maxChatTests),
      4,
      (modelId) => testChatModel(modelId),
    );
    for (const id of chatCandidates.slice(maxChatTests)) {
      modelTests.push({
        id,
        kind: classifyModelKind(id),
        status: 'skipped',
        message: '已列出，未做连通探测',
      });
    }

    // Catalog-only entries for media models — avoid paid generate calls during diagnostics.
    for (const model of models) {
      if (model.kind !== 'image' && model.kind !== 'video') continue;
      if (modelTests.some((item) => item.id === model.id)) continue;
      modelTests.push({
        id: model.id,
        kind: model.kind,
        status: 'skipped',
        message: '已在模型列表中（未发起付费生成）',
      });
    }

    for (const id of explicit) {
      if (modelTests.some((item) => item.id === id)) continue;
      const kind = classifyModelKind(id);
      if (kind === 'image' || kind === 'video') {
        modelTests.push({
          id,
          kind,
          status: models.some((model) => model.id === id) ? 'skipped' : 'unavailable',
          message: models.some((model) => model.id === id)
            ? '已在模型列表中（未发起付费生成）'
            : '模型列表中未找到该模型',
        });
      }
    }

    const chatAvailable = modelTests.some((item) => item.kind === 'chat' && item.status === 'available');
    const anyChatFailed = modelTests.some((item) => item.kind === 'chat' && item.status === 'unavailable');
    const status: GrokDiagnostics['status'] =
      models.length === 0 && !chatAvailable
        ? 'unavailable'
        : chatAvailable || models.length > 0
          ? anyChatFailed && !chatAvailable
            ? 'unavailable'
            : 'available'
          : 'unavailable';

    const chatSummary = modelTests
      .filter((item) => item.kind === 'chat' || item.status !== 'skipped')
      .map((item) => `${item.id}:${item.status === 'available' ? '通' : item.status === 'skipped' ? '列' : '断'}`)
      .join(', ');

    const focused = onlyModel ? modelTests.find((item) => item.id === onlyModel) : null;
    const focusedMessage = onlyModel
      ? focused
        ? focused.status === 'available'
          ? `当前模型 ${onlyModel} 可连通`
          : `当前模型 ${onlyModel} 不可连通：${focused.message}`
        : `当前模型 ${onlyModel} 未取得结果${listError ? `（模型列表：${listError}）` : ''}`
      : null;

    return {
      status,
      checkedAt,
      message:
        focusedMessage ??
        (catalogFallback
          ? `${providerLabel(family)} 无模型列表接口，已使用内置目录（${models.length} 个工作流/模型）`
          : status === 'available'
            ? `已发现 ${models.length} 个模型${chatSummary ? `；连通 ${chatSummary}` : ''}`
            : `模型探测失败${chatSummary ? `（${chatSummary}）` : ''}`),
      latencyMs: Date.now() - started || listLatency,
      models,
      modelTests,
      recommendedChatModel,
      recommendedImageModel,
      recommendedVideoModel,
    };
  }

  return { request, probe, listModels, testChatModel, diagnose, chatComplete, chatCompleteStream, agentChat };
}
