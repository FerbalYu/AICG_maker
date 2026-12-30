/**
 * 「上游 Chat 观察窗」的共享契约。
 *
 * 只服务于提示词优化这一条链路（`requestChatOptimizedPrompt` 漏斗）：每一次
 * 发给 Chat 绑定的上游调用都会在服务端留一条记录，前端浮窗按 SSE 事件把它画出来。
 * 这里是服务端与前端唯一的共同形状，改字段必须同时改两边。
 */

/** 上游 usage 归一到三个字段；上游没给就是 null（不是 0，0 与「未知」必须能区分）。 */
export interface ChatCallUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
}

export type ChatCallStatus = 'running' | 'done' | 'error';

/** 一次上游 Chat 调用的快照（不含正文，正文走 delta/content 事件）。 */
export interface ChatCallSnapshot {
  id: string;
  /** 递增序号，浮窗里显示成 #12 这种短标签。 */
  seq: number;
  /** 这次调用在业务上干什么，例如「H3 模仿」「H3 分镜计划」。 */
  label: string;
  providerName: string;
  baseUrl: string;
  model: string;
  /** 线上协议：chat_completions / anthropic_messages / responses。 */
  endpoint: string;
  maxTokens: number;
  temperature: number;
  systemChars: number;
  userChars: number;
  userImages: number;
  /** 请求头尾预览，用来诊断「9913 tokens > 8192 ctx」这类长度问题。 */
  systemPreview: string;
  userPreview: string;
  startedAt: number;
  endedAt: number | null;
  status: ChatCallStatus;
  /** 这次调用真的走了 SSE 流式；false 表示上游按普通 JSON 回答（或流式被关掉）。 */
  streamed: boolean;
  contentChars: number;
  reasoningChars: number;
  deltaCount: number;
  firstDeltaAt: number | null;
  lastDeltaAt: number | null;
  /** 上游精确 usage；流式下通常只有最后一帧或 message_delta 才带。 */
  usage: ChatCallUsage | null;
  /** 按字符估算的输出 token 数，用于上游不报 usage 时的 tok/s。 */
  estimatedTokens: number;
  finishReason: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export type ChatMonitorFrame =
  | { event: 'init'; data: { calls: ChatCallSnapshot[]; streamingEnabled: boolean; at: number } }
  | { event: 'call'; data: ChatCallSnapshot }
  | { event: 'delta'; data: { id: string; text: string; reasoningChars: number } }
  | { event: 'content'; data: { id: string; text: string } };

/** 浮窗里一屏能放下的历史条数；与 server/chat-monitor.ts 的环形缓冲一致。 */
export const CHAT_MONITOR_HISTORY = 30;

/** 正文预览截断长度：够看出「system 是不是被塞爆了」，又不至于让 SSE 帧过大。 */
export const CHAT_MONITOR_PREVIEW_CHARS = 2400;

/**
 * 估算一段文本的 token 数。
 *
 * 中日韩字符在主流 BPE 词表里基本一字符一 token，其余按 4 字符一 token 估。
 * 这是个估算值，只用来算上游不报 usage 时的 tok/s，永远不要把估算值当成计费数据。
 */
export function estimateChatTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (isCjkCodePoint(code)) cjk += 1;
    else other += 1;
  }
  return Math.round(cjk + other / 4);
}

function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x2e80 && code <= 0x303f) || // CJK 部首与标点
    (code >= 0x3040 && code <= 0x30ff) || // 假名
    (code >= 0x3400 && code <= 0x4dbf) || // 扩展 A
    (code >= 0x4e00 && code <= 0x9fff) || // 基本区
    (code >= 0xf900 && code <= 0xfaff) || // 兼容表意
    (code >= 0xff00 && code <= 0xffef) || // 全角字符
    (code >= 0x20000 && code <= 0x3ffff) // 扩展 B 及以后
  );
}

/** 掐头去尾预览：长请求只保留两端，中间用省略号说明丢了多少字。 */
export function clipChatPreview(text: string, limit = CHAT_MONITOR_PREVIEW_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const head = Math.floor(limit * 0.75);
  const tail = limit - head;
  return `${trimmed.slice(0, head)}\n……（省略 ${trimmed.length - limit} 字）……\n${trimmed.slice(-tail)}`;
}

/** 上游精确 usage 存在时优先用它算平均 tok/s，否则退回字符估算。 */
export function chatCallOutputTokens(call: ChatCallSnapshot): number {
  const exact = call.usage?.completionTokens;
  if (typeof exact === 'number' && exact > 0) return exact;
  return call.estimatedTokens;
}

/**
 * 平均生成速度：从「首字」到「末字」之间每秒产出多少 token。
 * 刻意排除首字延迟（排队 + 预填充），否则长提示词会把速度摊得毫无参考价值。
 */
export function chatCallTokensPerSecond(call: ChatCallSnapshot): number | null {
  const tokens = chatCallOutputTokens(call);
  if (!tokens) return null;
  const start = call.firstDeltaAt;
  if (start == null) return null;
  const end = call.lastDeltaAt ?? call.endedAt ?? start;
  const seconds = (end - start) / 1000;
  if (seconds <= 0) return null;
  return tokens / seconds;
}
