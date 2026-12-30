import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { chatMonitorStreamUrl, getChatMonitorContent } from '../api';
import {
  chatCallTokensPerSecond,
  estimateChatTokens,
  type ChatCallSnapshot,
} from '../../shared/chat-monitor';
import './ChatMonitorPanel.css';

/**
 * 上游 Chat 观察窗。
 *
 * 提示词优化是唯一一条「先把剧本交给模型改写，再花真钱生成」的链路：改写的模型是谁、
 * 线上协议是什么、现在跑多快、正文写到哪里、上游到底为什么拒绝——这些以前只能从失败
 * 结果的错误文案里猜。这个浮窗把服务的 SSE 推送直接画出来，可拖动、可收起、位置留在
 * 本地，切页面也不会丢。
 *
 * 速度刻意显示两个数：生成中显示 4 秒滑动窗口的估算值（上游此时通常还没回报 usage），
 * 结束后显示按上游 usage 折算的平均值，并标出「估算」以免把估算当成计费数据。
 */

const STORAGE_KEY = 'grokmaker.chat-monitor.v1';
const PANEL_WIDTH = 384;
/** 实时速度的滑动窗口：太短会被单个长 token 带飞，太长就压掉了首字附近的抖动。 */
const RATE_WINDOW_MS = 4000;
/** 认为「还贴在底部」的容差，超过就不再自动跟随。 */
const STICK_TOLERANCE = 32;

interface StoredPrefs {
  collapsed?: boolean;
  x?: number | null;
  y?: number | null;
}

function readPrefs(): StoredPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredPrefs;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePrefs(patch: StoredPrefs) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readPrefs(), ...patch }));
  } catch {
    // 隐私模式下 localStorage 会抛，位置记不住不值得打断观测。
  }
}

function formatSeconds(ms: number | null) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatCount(value: number | null | undefined) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US');
}

function hostOf(baseUrl: string) {
  if (!baseUrl) return '未配置';
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

interface RateSample {
  at: number;
  tokens: number;
}

/** 4 秒窗口内的平均速度；窗口样本不足时返回 null，宁可不显示也不给假数字。 */
function liveRate(samples: RateSample[] | undefined, now: number): number | null {
  if (!samples || samples.length < 2) return null;
  const window = samples.filter((sample) => now - sample.at <= RATE_WINDOW_MS);
  if (window.length < 2) return null;
  const first = window[0];
  const last = window[window.length - 1];
  const seconds = (last.at - first.at) / 1000;
  const tokens = last.tokens - first.tokens;
  if (seconds < 0.4 || tokens <= 0) return null;
  return tokens / seconds;
}

export function ChatMonitorPanel() {
  const [calls, setCalls] = useState<ChatCallSnapshot[]>([]);
  const [contents, setContents] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 用户没有手动挑历史时跟随最新一次调用，挑了就不再被新调用抢走画面。 */
  const followRef = useRef(true);
  const [connected, setConnected] = useState(false);
  const [streamingEnabled, setStreamingEnabled] = useState(true);
  const [collapsed, setCollapsed] = useState(() => readPrefs().collapsed ?? false);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(() => {
    const prefs = readPrefs();
    return typeof prefs.x === 'number' && typeof prefs.y === 'number' ? { x: prefs.x, y: prefs.y } : null;
  });
  const [now, setNow] = useState(() => Date.now());
  const [stick, setStick] = useState(true);

  const panelRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  /** 一帧内到达的增量合并成一次 state 更新：逐 token setState 会把 React 压垮。 */
  const pendingRef = useRef(new Map<string, string>());
  const rafRef = useRef<number | null>(null);
  /** 每个调用的累计输出 token 估算与滑窗样本，只用于实时速度。 */
  const tokensRef = useRef(new Map<string, number>());
  const samplesRef = useRef(new Map<string, RateSample[]>());
  /** 本窗口收到的增量帧数。快照里的 deltaCount 只在阶段事件里刷新，不能用来实时显示。 */
  const deltasRef = useRef(new Map<string, number>());
  const fetchedRef = useRef(new Set<string>());

  const flush = useCallback(() => {
    rafRef.current = null;
    const pending = pendingRef.current;
    if (!pending.size) return;
    pendingRef.current = new Map();
    const nowMs = Date.now();
    setContents((previous) => {
      const next = { ...previous };
      for (const [id, text] of pending) {
        next[id] = (next[id] || '') + text;
        const tokens = (tokensRef.current.get(id) || 0) + estimateChatTokens(text);
        tokensRef.current.set(id, tokens);
        const samples = samplesRef.current.get(id) || [];
        samples.push({ at: nowMs, tokens });
        // 只留窗口内的样本，长跑不会无限增长。
        samplesRef.current.set(
          id,
          samples.filter((sample) => nowMs - sample.at <= RATE_WINDOW_MS * 2),
        );
      }
      return next;
    });
    setNow(nowMs);
  }, []);

  const queueDelta = useCallback(
    (id: string, text: string) => {
      if (!text) return;
      deltasRef.current.set(id, (deltasRef.current.get(id) || 0) + 1);
      const pending = pendingRef.current;
      pending.set(id, (pending.get(id) || '') + text);
      if (rafRef.current == null) rafRef.current = window.requestAnimationFrame(flush);
    },
    [flush],
  );

  const upsertCall = useCallback((snapshot: ChatCallSnapshot) => {
    setCalls((previous) => {
      const index = previous.findIndex((item) => item.id === snapshot.id);
      if (index === -1) return [snapshot, ...previous];
      const next = [...previous];
      next[index] = snapshot;
      return next;
    });
    // 新调用开跑且用户还在跟随最新一次：把画面切过去。读 ref 而不是把 setState
    // 塞进另一个 updater 里——StrictMode 下 updater 会被调用两次。
    if (snapshot.status === 'running' && followRef.current) setSelectedId(snapshot.id);
  }, []);

  const applyFullContent = useCallback((id: string, text: string) => {
    pendingRef.current.delete(id);
    tokensRef.current.set(id, estimateChatTokens(text));
    setContents((previous) => ({ ...previous, [id]: text }));
  }, []);

  useEffect(() => {
    const source = new EventSource(chatMonitorStreamUrl());
    const onOpen = () => setConnected(true);
    const onError = () => setConnected(false);
    const onInit = (event: Event) => {
      setConnected(true);
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          calls?: ChatCallSnapshot[];
          streamingEnabled?: boolean;
        };
        if (Array.isArray(payload.calls)) setCalls(payload.calls);
        if (typeof payload.streamingEnabled === 'boolean') setStreamingEnabled(payload.streamingEnabled);
      } catch {
        // 初始化帧坏掉时保持空列表，后续的 call/delta 事件照样能画。
      }
    };
    const onCall = (event: Event) => {
      try {
        upsertCall(JSON.parse((event as MessageEvent).data) as ChatCallSnapshot);
      } catch {
        // 忽略单帧解析失败。
      }
    };
    const onDelta = (event: Event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as { id?: string; text?: string };
        if (typeof payload.id === 'string') queueDelta(payload.id, typeof payload.text === 'string' ? payload.text : '');
      } catch {
        // 同上：观测数据坏一帧不影响别帧。
      }
    };
    const onContent = (event: Event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as { id?: string; text?: string };
        if (typeof payload.id === 'string') applyFullContent(payload.id, typeof payload.text === 'string' ? payload.text : '');
      } catch {
        // 同上。
      }
    };
    source.addEventListener('open', onOpen);
    source.addEventListener('error', onError);
    source.addEventListener('init', onInit);
    source.addEventListener('call', onCall);
    source.addEventListener('delta', onDelta);
    source.addEventListener('content', onContent);
    return () => {
      source.removeEventListener('open', onOpen);
      source.removeEventListener('error', onError);
      source.removeEventListener('init', onInit);
      source.removeEventListener('call', onCall);
      source.removeEventListener('delta', onDelta);
      source.removeEventListener('content', onContent);
      source.close();
      if (rafRef.current != null) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      pendingRef.current = new Map();
    };
  }, [applyFullContent, queueDelta, upsertCall]);

  const active = useMemo(() => {
    if (selectedId) {
      const match = calls.find((call) => call.id === selectedId);
      if (match) return match;
    }
    return calls[0] || null;
  }, [calls, selectedId]);

  const running = calls.some((call) => call.status === 'running');

  // 只在真的有调用在跑时走时钟，空闲时不留无意义的定时器。
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [running]);

  // 历史正文不进快照：选中一次没见过的调用时按需补一次。
  useEffect(() => {
    if (!active) return;
    const id = active.id;
    if (contents[id] !== undefined || fetchedRef.current.has(id) || active.contentChars === 0) return;
    fetchedRef.current.add(id);
    void getChatMonitorContent(id)
      .then((text) => applyFullContent(id, text))
      .catch(() => undefined);
  }, [active, contents, applyFullContent]);

  const text = active ? contents[active.id] || '' : '';
  useEffect(() => {
    if (!stick) return;
    const node = contentRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [text, stick, active?.id]);

  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('button')) return;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = panelRef.current?.getBoundingClientRect();
    const width = rect?.width ?? PANEL_WIDTH;
    const x = Math.min(Math.max(8, event.clientX - drag.dx), Math.max(8, window.innerWidth - width - 8));
    // 纵向只保证标题栏留在视口里，面板可以合法地探出下边缘。
    const y = Math.min(Math.max(8, event.clientY - drag.dy), Math.max(8, window.innerHeight - 48));
    setPosition({ x, y });
  };

  const onPointerUp = (event: React.PointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    setPosition((current) => {
      if (current) writePrefs({ x: current.x, y: current.y });
      return current;
    });
  };

  const toggleCollapsed = () => {
    setCollapsed((value) => {
      writePrefs({ collapsed: !value });
      return !value;
    });
  };

  const elapsedMs = active
    ? (active.endedAt ?? now) - active.startedAt
    : 0;
  const firstTokenMs = active?.firstDeltaAt ? active.firstDeltaAt - active.startedAt : null;
  const exactTokens = active?.usage?.completionTokens ?? null;
  const estimated = active ? tokensRef.current.get(active.id) ?? active.estimatedTokens : 0;
  const outputTokens = active ? (exactTokens ?? estimated) : 0;
  const generating = active?.status === 'running';
  const finalRate = active && !generating ? chatCallTokensPerSecond(active) : null;
  const rate = generating ? liveRate(samplesRef.current.get(active?.id || ''), now) : finalRate;
  const approx = !generating && exactTokens == null;
  const receivedDeltas = active ? deltasRef.current.get(active.id) ?? 0 : 0;
  const deltaCount = Math.max(receivedDeltas, active?.deltaCount ?? 0);
  // 服务端一解析出首个 SSE 帧就上报「流式」，所以生成期间它已经可信；收到多个增量
  // 也说明确实是逐帧来的（整包回退只会产生一个增量）。
  const isStreamed = Boolean(active?.streamed) || receivedDeltas > 1;

  const headline = !active
    ? '还没有调用'
    : generating
      ? `生成中 · ${formatSeconds(elapsedMs)}`
      : active.status === 'error'
        ? '失败'
        : `完成 · ${formatSeconds(elapsedMs)}`;

  const statusClass = !active ? 'idle' : generating ? 'running' : active.status === 'error' ? 'error' : 'done';

  return (
    <section
      className={`chat-monitor${collapsed ? ' is-collapsed' : ''}${position ? ' is-positioned' : ''}`}
      style={position ? { left: position.x, top: position.y } : undefined}
      ref={panelRef}
      aria-label="上游 Chat 观察窗"
    >
      <header
        className="chat-monitor-head"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <span className={`chat-monitor-dot is-${connected ? statusClass : 'offline'}`} aria-hidden="true" />
        <strong className="chat-monitor-title">上游 Chat</strong>
        <span className="chat-monitor-headline">{connected ? headline : '未连接'}</span>
        {rate != null && <span className="chat-monitor-rate">{rate.toFixed(1)} tok/s</span>}
        <button
          type="button"
          className="chat-monitor-icon"
          onClick={toggleCollapsed}
          aria-label={collapsed ? '展开上游 Chat 观察窗' : '收起上游 Chat 观察窗'}
          title={collapsed ? '展开' : '收起'}
        >
          {collapsed ? '▴' : '▾'}
        </button>
      </header>

      {!collapsed && (
        <div className="chat-monitor-body">
          {!active ? (
            <p className="chat-monitor-empty">
              还没有提示词优化调用。生成一次图片或视频（开启「优化」）后，这里会实时显示上游模型的正文、tok/s
              和失败原因。
            </p>
          ) : (
            <>
              <div className="chat-monitor-meta">
                <span className="chat-monitor-model" title={active.baseUrl}>
                  {active.model || '未配置模型'}
                </span>
                <span className="chat-monitor-chip">{active.label}</span>
                <span className="chat-monitor-chip">{active.endpoint}</span>
                {isStreamed ? (
                  <span className="chat-monitor-chip is-stream">流式</span>
                ) : (
                  <span className="chat-monitor-chip">整包</span>
                )}
              </div>
              <div className="chat-monitor-sub">
                {active.providerName} · {hostOf(active.baseUrl)}
                {!streamingEnabled && ' · 流式已被 CHAT_MONITOR_STREAM=0 关闭'}
              </div>

              <dl className="chat-monitor-metrics">
                <div>
                  <dt>速度</dt>
                  <dd>
                    {rate != null ? `${rate.toFixed(1)} tok/s` : '—'}
                    {rate != null && (generating || approx) && <i>估算</i>}
                  </dd>
                </div>
                <div>
                  <dt>输出</dt>
                  <dd>
                    {formatCount(outputTokens)}
                    {(generating || approx) && <i>tok</i>}
                  </dd>
                </div>
                <div>
                  <dt>提示</dt>
                  <dd>{formatCount(active.usage?.promptTokens ?? null)}</dd>
                </div>
                <div title="第一个正文增量到达的时间；推理模型常常先把预算花在隐藏思考上，所以这个数会明显偏大">
                  <dt>首字</dt>
                  <dd>{formatSeconds(firstTokenMs)}</dd>
                </div>
                <div>
                  <dt>总耗时</dt>
                  <dd>{formatSeconds(elapsedMs)}</dd>
                </div>
                <div>
                  <dt>max_tokens</dt>
                  <dd>{formatCount(active.maxTokens)}</dd>
                </div>
                {active.reasoningChars > 0 && (
                  <div>
                    <dt>隐藏思考</dt>
                    <dd>{formatCount(active.reasoningChars)} 字</dd>
                  </div>
                )}
                {active.usage?.reasoningTokens != null && (
                  <div>
                    <dt>思考 tok</dt>
                    <dd>{formatCount(active.usage.reasoningTokens)}</dd>
                  </div>
                )}
              </dl>

              {active.errorMessage && (
                <div className="chat-monitor-error" role="alert">
                  <strong>{active.errorCode || '调用失败'}</strong>
                  <p>{active.errorMessage}</p>
                </div>
              )}

              <div
                className="chat-monitor-content"
                ref={contentRef}
                onScroll={(event) => {
                  const node = event.currentTarget;
                  setStick(node.scrollHeight - node.scrollTop - node.clientHeight <= STICK_TOLERANCE);
                }}
              >
                {text || (generating ? '等待上游第一个字…' : '（无正文）')}
              </div>
              <div className="chat-monitor-content-foot">
                <span>
                  {formatCount(text.length)} 字 · {formatCount(deltaCount)} 个增量
                  {active.finishReason ? ` · finish_reason=${active.finishReason}` : ''}
                </span>
                {!stick && (
                  <button
                    type="button"
                    className="chat-monitor-jump"
                    onClick={() => {
                      setStick(true);
                      const node = contentRef.current;
                      if (node) node.scrollTop = node.scrollHeight;
                    }}
                  >
                    跳到最新
                  </button>
                )}
              </div>

              <details className="chat-monitor-request">
                <summary>
                  请求 · system {formatCount(active.systemChars)} 字 · user {formatCount(active.userChars)} 字
                  {active.userImages ? ` · 图 ${active.userImages} 张` : ''}
                </summary>
                <div className="chat-monitor-request-body">
                  <span>system</span>
                  <pre>{active.systemPreview || '（空）'}</pre>
                  <span>user</span>
                  <pre>{active.userPreview || '（空）'}</pre>
                </div>
              </details>
            </>
          )}

          {calls.length > 1 && (
            <div className="chat-monitor-history">
              {calls.slice(0, 12).map((call) => {
                const callRate = chatCallTokensPerSecond(call);
                return (
                  <button
                    key={call.id}
                    type="button"
                    className={`chat-monitor-history-item is-${call.status}${
                      call.id === active?.id ? ' is-active' : ''
                    }`}
                    onClick={() => {
                      setSelectedId(call.id);
                      followRef.current = call.id === calls[0]?.id;
                      setStick(true);
                    }}
                    title={`${call.label} · ${call.model}`}
                  >
                    <span>#{call.seq}</span>
                    <span>{call.label}</span>
                    <span>{callRate != null ? `${callRate.toFixed(0)}/s` : '—'}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
