import { normalizeError, safeStoredMessage } from './errors.js';
import {
  CHAT_MONITOR_HISTORY,
  estimateChatTokens,
  type ChatCallSnapshot,
  type ChatCallUsage,
} from '../shared/chat-monitor.js';

/**
 * 上游 Chat 观察窗的服务端中枢。
 *
 * 提示词优化链路上每一次上游调用都会在这里登记：开一个 handle，把流式增量推给所有
 * 订阅者（浏览器端的浮窗），结束后留一条环形缓冲记录供回看。它只做观测——不参与
 * 重试、不改写请求，也不允许自己的异常冒泡回业务调用（观测坏掉不能弄停生成）。
 *
 * 正文只在内存里保留最近 N 次；单条超过 MAX_CONTENT_CHARS 时截断，避免长视频脚本
 * 反复重写把进程内存拖爆。
 */

const MAX_CONTENT_CHARS = 500_000;
const HEARTBEAT_MS = 15_000;

/** 只要能被 `res.write` 的 SSE 客户端，避免把 express 类型拖进这个模块。 */
export interface ChatMonitorClient {
  write(chunk: string): void;
}

export interface ChatCallMeta {
  label: string;
  providerName: string;
  baseUrl: string;
  model: string;
  endpoint: string;
  maxTokens: number;
  temperature: number;
  systemChars: number;
  userChars: number;
  userImages: number;
  systemPreview: string;
  userPreview: string;
}

export interface ChatCallFinishInput {
  finishReason: string | null;
  usage?: ChatCallUsage | null;
  /** 上游真的按 SSE 逐字回答；false 表示落在普通 JSON 响应上。 */
  streamed: boolean;
}

export interface ChatCallHandle {
  readonly id: string;
  /**
   * 上游确认按 SSE 逐帧回答。探测到就要立刻置位：只在 finish 时才置位的话，整段
   * 生成期间浮窗都会显示「整包」，而这恰恰是用户最想看的那几秒。
   */
  markStreamed(): void;
  /** 追加一段正文增量；空串会被忽略。 */
  pushDelta(text: string): void;
  /** 累计隐藏思考的字数（reasoning_content / thinking_delta）。 */
  pushReasoning(chars: number): void;
  /** 上游回报的 usage，可以中途到达（anthropic 的 message_start 就有输入 token）。 */
  pushUsage(usage: ChatCallUsage | null): void;
  finish(input: ChatCallFinishInput): void;
  fail(error: unknown): void;
}

export interface ChatMonitor {
  begin(meta: ChatCallMeta): ChatCallHandle;
  subscribe(client: ChatMonitorClient): () => void;
  /** 最近的调用，最新在前。 */
  snapshot(): ChatCallSnapshot[];
  /** 某次调用的完整正文；快照刻意不带正文，历史正文按需来取。 */
  content(id: string): string | null;
}

/** 流式开关：`CHAT_MONITOR_STREAM=0` 时退回一次性 JSON 请求（观察窗照常记录）。 */
export function chatStreamEnabled() {
  const raw = (process.env.CHAT_MONITOR_STREAM || '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

function frame(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createChatMonitor(): ChatMonitor {
  const calls: ChatCallSnapshot[] = [];
  const contents = new Map<string, string>();
  const clients = new Set<ChatMonitorClient>();
  let heartbeat: NodeJS.Timeout | null = null;
  let seq = 0;

  function broadcast(event: string, data: unknown) {
    if (!clients.size) return;
    const payload = frame(event, data);
    for (const client of [...clients]) {
      try {
        client.write(payload);
      } catch {
        // 断开的连接由路由的 close 事件摘掉；这里不能再抛，否则会打断业务调用。
        clients.delete(client);
      }
    }
  }

  function publish(snapshot: ChatCallSnapshot) {
    broadcast('call', snapshot);
  }

  function begin(meta: ChatCallMeta): ChatCallHandle {
    seq += 1;
    const id = `chat-${seq}-${Date.now().toString(36)}`;
    const snapshot: ChatCallSnapshot = {
      id,
      seq,
      label: meta.label,
      providerName: meta.providerName,
      baseUrl: meta.baseUrl,
      model: meta.model,
      endpoint: meta.endpoint,
      maxTokens: meta.maxTokens,
      temperature: meta.temperature,
      systemChars: meta.systemChars,
      userChars: meta.userChars,
      userImages: meta.userImages,
      systemPreview: meta.systemPreview,
      userPreview: meta.userPreview,
      startedAt: Date.now(),
      endedAt: null,
      status: 'running',
      streamed: false,
      contentChars: 0,
      reasoningChars: 0,
      deltaCount: 0,
      firstDeltaAt: null,
      lastDeltaAt: null,
      usage: null,
      estimatedTokens: 0,
      finishReason: null,
      errorCode: null,
      errorMessage: null,
    };
    calls.unshift(snapshot);
    contents.set(id, '');
    while (calls.length > CHAT_MONITOR_HISTORY) {
      const dropped = calls.pop();
      if (dropped) contents.delete(dropped.id);
    }
    publish(snapshot);
    return {
      id,
      markStreamed() {
        if (snapshot.streamed) return;
        snapshot.streamed = true;
        publish(snapshot);
      },
      pushDelta(text: string) {
        if (!text) return;
        const current = contents.get(id);
        if (current === undefined) return;
        const next = current.length >= MAX_CONTENT_CHARS ? current : current + text;
        contents.set(id, next);
        const at = Date.now();
        snapshot.contentChars = next.length;
        snapshot.deltaCount += 1;
        snapshot.firstDeltaAt = snapshot.firstDeltaAt ?? at;
        snapshot.lastDeltaAt = at;
        snapshot.estimatedTokens = estimateChatTokens(next);
        // 增量只推正文，快照里的元数据靠节流后的 call 事件刷新——每来一个 token
        // 就广播一次完整快照会把大提示词的 SSE 流量放大成 O(n²)。
        broadcast('delta', { id, text, reasoningChars: snapshot.reasoningChars });
      },
      pushReasoning(chars: number) {
        if (!chars) return;
        snapshot.reasoningChars += chars;
      },
      pushUsage(usage: ChatCallUsage | null) {
        if (!usage) return;
        snapshot.usage = { ...snapshot.usage, ...usage };
        publish(snapshot);
      },
      finish(input: ChatCallFinishInput) {
        if (snapshot.status !== 'running') return;
        snapshot.status = 'done';
        snapshot.endedAt = Date.now();
        snapshot.streamed = input.streamed;
        snapshot.finishReason = input.finishReason;
        if (input.usage) snapshot.usage = { ...snapshot.usage, ...input.usage };
        const content = contents.get(id) || '';
        snapshot.contentChars = content.length;
        snapshot.estimatedTokens = estimateChatTokens(content);
        publish(snapshot);
        // 正文单独发一次：浮窗在断线重连后也能补齐完整文本。
        broadcast('content', { id, text: content });
      },
      fail(error: unknown) {
        if (snapshot.status !== 'running') return;
        const normalized = normalizeError(error, {
          code: 'CHAT_MONITOR_UNKNOWN',
          message: '上游 Chat 调用失败',
          status: 500,
        });
        snapshot.status = 'error';
        snapshot.endedAt = Date.now();
        snapshot.errorCode = normalized.code;
        snapshot.errorMessage = safeStoredMessage(normalized.message, '上游 Chat 调用失败');
        publish(snapshot);
      },
    };
  }

  function subscribe(client: ChatMonitorClient) {
    clients.add(client);
    if (!heartbeat) {
      // 心跳只是为了让代理/浏览器别把空闲连接掐掉；unref 保证它不阻止进程退出。
      heartbeat = setInterval(() => {
        for (const item of [...clients]) {
          try {
            item.write(': ping\n\n');
          } catch {
            clients.delete(item);
          }
        }
      }, HEARTBEAT_MS);
      heartbeat.unref?.();
    }
    return () => {
      clients.delete(client);
      if (!clients.size && heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
    };
  }

  return {
    begin,
    subscribe,
    snapshot: () => calls.map((call) => ({ ...call })),
    content: (id: string) => contents.get(id) ?? null,
  };
}
