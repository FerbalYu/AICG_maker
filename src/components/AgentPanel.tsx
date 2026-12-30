import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Paperclip,
  Plus,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  assetPosterUrl,
  cancelAgentTurn,
  createAgentSession,
  deleteAgentSession,
  getGeneration,
  getAgentSession,
  listAgentSessions,
  listAgentTools,
  parseAgentMessages,
  runAgentTurn,
  type AgentMessageView,
  type AgentSessionSummary,
  type AgentStepRecord,
  type AgentToolCallView,
  type AgentToolDirectoryEntry,
  type GenerationResponse,
} from '../api';
import { notify, reportFailure } from '../notifications';

interface AgentPanelProps {
  onClose: () => void;
  /** 本轮结束后的画廊同步：agent 的产出就是普通 generation。 */
  onGenerationsChanged: () => void;
  /** 工具卡片上的产出物跳转到既有详情页。 */
  onOpenGeneration: (id: number) => void;
}

const SESSION_STATUS_LABELS: Record<string, string> = {
  active: '空闲',
  running: '执行中',
  failed: '上次失败',
  interrupted: '已中断',
};

const TOOL_LABELS: Record<string, string> = {
  list_generations: '查询历史',
  get_generation: '查看任务',
  generate_image: '生成图片',
  generate_video: '生成视频',
  analyze_storyboard: '图推提示词',
  direct_storyboard: '导演改写',
};

/** 空状态给出的三个典型委托，覆盖查询 / 生成 / 排障三类意图。 */
const EXAMPLES = [
  '列一下最近的生成记录，总结我常用的提示词风格',
  '生成 4 张 16:9 概念图：清晨的江南水乡，薄雾，胶片质感',
  '找出最近失败的任务，说明原因和下一步怎么改',
];

interface ToolMeta {
  durationMs?: number;
  isError?: boolean;
  errorMessage?: string;
  result?: unknown;
}

type RenderItem =
  | { kind: 'user'; key: string; text: string; images: string[] }
  | { kind: 'assistant'; key: string; text: string }
  | {
      kind: 'tool';
      key: string;
      call: AgentToolCallView;
      result?: Extract<AgentMessageView, { role: 'tool_result' }>;
    };

interface AssetLike {
  id: number;
  kind?: string | null;
  status?: string | null;
  result_url?: string | null;
}

interface GenerationLike {
  id: number;
  type?: string | null;
  status?: string | null;
  prompt?: string | null;
  assets?: AssetLike[];
}

function toolLabel(name: string) {
  return TOOL_LABELS[name] || name;
}

function truncate(text: string, limit: number) {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function formatDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m${String(seconds).padStart(2, '0')}s`;
}

function parseArguments(call: AgentToolCallView): Record<string, unknown> {
  try {
    const parsed = JSON.parse(call.arguments) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** 单行参数摘要：只挑用户看得懂的关键字段，不把整段 JSON 摊在卡片上。 */
function argumentSummary(call: AgentToolCallView) {
  const args = parseArguments(call);
  const parts: string[] = [];
  if (typeof args.prompt === 'string' && args.prompt.trim()) parts.push(args.prompt.trim());
  else if (typeof args.script === 'string' && args.script.trim()) parts.push(args.script.trim());
  else if (typeof args.query === 'string' && args.query.trim()) parts.push(`关键词「${args.query.trim()}」`);
  if (args.id != null) parts.push(`#${String(args.id)}`);
  if (Array.isArray(args.image_urls)) parts.push(`${args.image_urls.length} 张参考图`);
  if (typeof args.theme === 'string' && args.theme.trim()) parts.push(`主题：${args.theme.trim()}`);
  if (args.n != null) parts.push(`${String(args.n)} 张`);
  if (typeof args.aspect_ratio === 'string') parts.push(args.aspect_ratio);
  if (args.duration != null) parts.push(`${String(args.duration)}s`);
  if (typeof args.type === 'string') parts.push(args.type === 'image' ? '图片' : args.type === 'video' ? '视频' : args.type);
  if (typeof args.status === 'string') parts.push(args.status);
  if (typeof args.preset === 'string') parts.push(args.preset);
  return parts.length ? parts.join(' · ') : '无参数';
}

function asGeneration(value: unknown): GenerationLike | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'number') return null;
  if (!Array.isArray(record.assets) && typeof record.status !== 'string') return null;
  return {
    id: record.id,
    type: typeof record.type === 'string' ? record.type : null,
    status: typeof record.status === 'string' ? record.status : null,
    prompt: typeof record.prompt === 'string' ? record.prompt : null,
    assets: Array.isArray(record.assets)
      ? (record.assets as unknown[])
          .map((asset): AssetLike | null => {
            if (!asset || typeof asset !== 'object') return null;
            const entry = asset as Record<string, unknown>;
            if (typeof entry.id !== 'number') return null;
            return {
              id: entry.id,
              kind: typeof entry.kind === 'string' ? entry.kind : null,
              status: typeof entry.status === 'string' ? entry.status : null,
              result_url: typeof entry.result_url === 'string' ? entry.result_url : null,
            };
          })
          .filter((asset): asset is AssetLike => asset !== null)
      : [],
  };
}

/** 工具结果里可能是一条任务（generate_* / get_generation）或一页任务（list_generations）。 */
function extractGenerations(value: unknown): GenerationLike[] {
  const single = asGeneration(value);
  if (single) return [single];
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const items = (value as Record<string, unknown>).items;
    if (Array.isArray(items)) {
      return items
        .map((item) => asGeneration(item))
        .filter((item): item is GenerationLike => item !== null);
    }
  }
  return [];
}

function parseResultContent(content?: string): unknown {
  if (!content) return null;
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

/**
 * 工具结果里的任务在提交瞬间通常还没有产物 URL（generate_* 是 fire-and-forget），
 * 所以卡片上的任务要靠后续拉取补全：只读精简投影，终态后停止轮询。
 */
function mergeGenerationWithCache(
  generation: GenerationLike,
  cache: Record<number, GenerationResponse>,
): GenerationLike {
  const fresh = cache[generation.id];
  if (!fresh) return generation;
  return {
    id: fresh.id,
    type: fresh.type,
    status: fresh.status,
    prompt: fresh.prompt || generation.prompt,
    assets: (fresh.assets || []).map((asset) => ({
      id: asset.id,
      kind: asset.kind,
      status: asset.status ?? null,
      result_url: asset.result_url ?? null,
    })),
  };
}

function buildRenderItems(messages: AgentMessageView[]): RenderItem[] {
  const results = new Map<string, Extract<AgentMessageView, { role: 'tool_result' }>>();
  for (const message of messages) {
    if (message.role === 'tool_result') results.set(message.toolCallId, message);
  }
  const items: RenderItem[] = [];
  messages.forEach((message, index) => {
    if (message.role === 'user') {
      items.push({
        kind: 'user',
        key: `user-${index}`,
        text: message.text,
        images: message.images || [],
      });
      return;
    }
    if (message.role === 'assistant') {
      if (message.text.trim()) items.push({ kind: 'assistant', key: `assistant-${index}`, text: message.text });
      for (const call of message.toolCalls) {
        items.push({
          kind: 'tool',
          key: `tool-${index}-${call.id}`,
          call,
          result: results.get(call.id),
        });
      }
    }
  });
  return items;
}

/**
 * 工具结果 step 不带 toolCall id，只能按 `tool_call → tool_result` 的先后顺序配对，
 * 用来补上耗时（消息表里不存耗时）。
 */
function pairStepMeta(steps: AgentStepRecord[]): Record<string, ToolMeta> {
  const meta: Record<string, ToolMeta> = {};
  const pending: string[] = [];
  for (const step of steps) {
    if (step.kind === 'tool_call') {
      if (step.toolCall?.id) pending.push(step.toolCall.id);
      continue;
    }
    if (step.kind !== 'tool_result') continue;
    const id = pending.shift();
    if (!id) continue;
    meta[id] = {
      ...(step.durationMs != null ? { durationMs: step.durationMs } : {}),
      ...(step.isError ? { isError: true } : {}),
      ...(step.errorMessage ? { errorMessage: step.errorMessage } : {}),
      ...(step.result !== undefined ? { result: step.result } : {}),
    };
  }
  return meta;
}

function GenerationResult({
  generation,
  onOpenGeneration,
}: {
  generation: GenerationLike;
  onOpenGeneration: (id: number) => void;
}) {
  const assets = (generation.assets || []).filter((asset) => asset.result_url).slice(0, 4);
  return (
    <div className="agent-result">
      <div className="agent-result-head">
        <span className="agent-result-title">任务 #{generation.id}</span>
        {generation.status ? <span className="agent-result-status">{generation.status}</span> : null}
        <button type="button" className="agent-result-open" onClick={() => onOpenGeneration(generation.id)}>
          查看详情
        </button>
      </div>
      {generation.prompt ? <p className="agent-result-prompt">{truncate(generation.prompt, 120)}</p> : null}
      {assets.length ? (
        <div className="agent-result-thumbs">
          {assets.map((asset) => (
            <button
              key={asset.id}
              type="button"
              className="agent-result-thumb"
              onClick={() => onOpenGeneration(generation.id)}
              aria-label={`打开任务 #${generation.id}`}
            >
              <img
                src={asset.kind === 'video' ? assetPosterUrl(asset.id) : asset.result_url || ''}
                alt=""
                loading="lazy"
              />
            </button>
          ))}
        </div>
      ) : (
        <p className="agent-result-hint">
          {generation.status === 'processing' ? '任务已提交，完成后会出现在画廊。' : '暂无可用产物'}
        </p>
      )}
    </div>
  );
}

function ToolResultBody({
  call,
  result,
  meta,
  generationCache,
  onOpenGeneration,
}: {
  call: AgentToolCallView;
  result?: Extract<AgentMessageView, { role: 'tool_result' }>;
  meta?: ToolMeta;
  generationCache: Record<number, GenerationResponse>;
  onOpenGeneration: (id: number) => void;
}) {
  const payload = meta?.result !== undefined ? meta.result : parseResultContent(result?.content);

  if (meta?.isError || result?.isError) {
    const message = meta?.errorMessage || result?.content || '工具执行失败';
    return <p className="agent-tool-error">{truncate(message, 240)}</p>;
  }

  const generations = extractGenerations(payload).map((generation) =>
    mergeGenerationWithCache(generation, generationCache),
  );
  if (generations.length === 1 && call.name !== 'list_generations') {
    return <GenerationResult generation={generations[0]} onOpenGeneration={onOpenGeneration} />;
  }
  if (generations.length > 1 || call.name === 'list_generations') {
    if (!generations.length) return <p className="agent-result-hint">没有匹配的记录。</p>;
    return (
      <div className="agent-result">
        <div className="agent-result-head">
          <span className="agent-result-title">{generations.length} 条记录</span>
        </div>
        <ul className="agent-result-list">
          {generations.slice(0, 3).map((generation) => (
            <li key={generation.id}>
              <button type="button" onClick={() => onOpenGeneration(generation.id)}>
                <span className="agent-result-index tabular-nums">#{generation.id}</span>
                <span className="agent-result-prompt">{truncate(generation.prompt || '（无提示词）', 60)}</span>
                <span className="agent-result-status">{generation.status || ''}</span>
              </button>
            </li>
          ))}
        </ul>
        {generations.length > 3 ? <p className="agent-result-hint">仅显示前 3 条，完整列表见画廊。</p> : null}
      </div>
    );
  }

  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.shots)) {
      const title = typeof record.title === 'string' ? record.title : '';
      return (
        <p className="agent-result-hint">
          分镜结果：{title ? `${title} · ` : ''}共 {record.shots.length} 个镜头（完整内容见对话文字）
        </p>
      );
    }
  }

  if (!result?.content && meta?.result === undefined) {
    return <p className="agent-result-hint">等待结果…</p>;
  }
  const raw = payload != null ? JSON.stringify(payload, null, 2) : result?.content || '';
  return <pre className="agent-tool-raw">{truncate(raw, 320)}</pre>;
}

function ToolCard({
  call,
  result,
  meta,
  generationCache,
  expanded,
  onToggle,
  onOpenGeneration,
}: {
  call: AgentToolCallView;
  result?: Extract<AgentMessageView, { role: 'tool_result' }>;
  meta?: ToolMeta;
  generationCache: Record<number, GenerationResponse>;
  expanded: boolean;
  onToggle: () => void;
  onOpenGeneration: (id: number) => void;
}) {
  const failed = Boolean(meta?.isError || result?.isError);
  const duration = meta?.durationMs != null ? formatDuration(meta.durationMs) : '';
  const payload = meta?.result !== undefined ? meta.result : parseResultContent(result?.content);
  const detailArguments = useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(call.arguments), null, 2);
    } catch {
      return call.arguments;
    }
  }, [call.arguments]);

  return (
    <article className={`agent-tool-card${failed ? ' is-error' : ''}`} data-tool={call.name}>
      <button type="button" className="agent-tool-head" aria-expanded={expanded} onClick={onToggle}>
        <span className={`agent-tool-status${failed ? ' failed' : ''}`} aria-hidden="true">
          {failed ? <AlertCircle size={13} /> : <CheckCircle2 size={13} />}
        </span>
        <span className="agent-tool-name">{toolLabel(call.name)}</span>
        <span className="agent-tool-summary">{truncate(argumentSummary(call), 72)}</span>
        {duration ? <span className="agent-tool-time tabular-nums">{duration}</span> : null}
        <ChevronRight size={14} className={`agent-tool-chevron${expanded ? ' is-open' : ''}`} />
      </button>

      <ToolResultBody
        call={call}
        result={result}
        meta={meta}
        generationCache={generationCache}
        onOpenGeneration={onOpenGeneration}
      />

      {expanded && (
        <div className="agent-tool-detail">
          <div className="agent-tool-detail-block">
            <span className="agent-tool-detail-label">参数</span>
            <pre>{truncate(detailArguments, 1600)}</pre>
          </div>
          <div className="agent-tool-detail-block">
            <span className="agent-tool-detail-label">结果</span>
            <pre>
              {truncate(
                payload != null ? JSON.stringify(payload, null, 2) : result?.content || '（无）',
                2400,
              )}
            </pre>
          </div>
        </div>
      )}
    </article>
  );
}

export function AgentPanel({ onClose, onGenerationsChanged, onOpenGeneration }: AgentPanelProps) {
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<AgentMessageView[]>([]);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [tools, setTools] = useState<AgentToolDirectoryEntry[]>([]);
  const [toolMeta, setToolMeta] = useState<Record<string, ToolMeta>>({});
  const [generationCache, setGenerationCache] = useState<Record<number, GenerationResponse>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [input, setInput] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [lastUsage, setLastUsage] = useState<{ promptTokens: number; completionTokens: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const startedAt = useRef(0);

  const activeSession = sessions.find((session) => session.id === activeId) || null;

  // 通知里的“重试”按钮要重新拉同一个会话；loadSession 还在声明中，所以经 ref 转发。
  const loadSessionRef = useRef<(sessionId: number) => Promise<void>>(async () => {});
  const createSessionRef = useRef<() => Promise<number | null>>(async () => null);
  const sendRef = useRef<(text?: string) => Promise<void>>(async () => {});
  const stopRef = useRef<() => Promise<void>>(async () => {});
  const bootstrapRef = useRef<() => Promise<void>>(async () => {});

  const loadSession = useCallback(async (sessionId: number) => {
    setSessionLoading(true);
    try {
      const detail = await getAgentSession(sessionId);
      setMessages(parseAgentMessages(detail.messages));
      const summary: AgentSessionSummary = {
        id: detail.id,
        title: detail.title,
        status: detail.status,
        model: detail.model,
        meta_json: detail.meta_json,
        created_at: detail.created_at,
        updated_at: detail.updated_at,
      };
      setSessions((previous) => previous.map((session) => (session.id === detail.id ? summary : session)));
      notify.destroy('agent:session');
    } catch (err) {
      reportFailure(err, {
        key: 'agent:session',
        action: '加载会话',
        btn: { label: '重试', onClick: () => void loadSessionRef.current(sessionId) },
      });
    } finally {
      setSessionLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSessionRef.current = loadSession;
  }, [loadSession]);

  const bootstrap = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const [toolList, sessionList] = await Promise.all([listAgentTools(), listAgentSessions()]);
      setTools(toolList);
      setSessions(sessionList);
      if (sessionList.length) {
        setActiveId(sessionList[0].id);
        await loadSession(sessionList[0].id);
      }
      notify.destroy('agent:bootstrap');
    } catch (err) {
      reportFailure(err, {
        key: 'agent:bootstrap',
        action: '加载 Agent 会话列表',
        btn: { label: '重试', onClick: () => void bootstrapRef.current() },
      });
    } finally {
      setSessionsLoading(false);
    }
  }, [loadSession]);

  useEffect(() => {
    bootstrapRef.current = bootstrap;
  }, [bootstrap]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setElapsedMs(Date.now() - startedAt.current), 1000);
    return () => clearInterval(timer);
  }, [running]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [messages, running]);

  const renderItems = useMemo(() => buildRenderItems(messages), [messages]);

  /** 卡片上出现过的任务号：为它们补齐产物缩略图与最终状态。 */
  const trackedGenerationKey = useMemo(() => {
    const ids = new Set<number>();
    for (const item of renderItems) {
      if (item.kind !== 'tool') continue;
      const payload = toolMeta[item.call.id]?.result ?? parseResultContent(item.result?.content);
      for (const generation of extractGenerations(payload)) ids.add(generation.id);
    }
    return [...ids].join(',');
  }, [renderItems, toolMeta]);

  useEffect(() => {
    const ids = trackedGenerationKey ? trackedGenerationKey.split(',').map(Number) : [];
    if (!ids.length) return;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const tick = async () => {
      const fresh = await Promise.all(
        ids.map((id) => getGeneration(id, { includeInline: false }).catch(() => null)),
      );
      if (cancelled) return;
      const resolved = fresh.filter((item): item is GenerationResponse => item !== null);
      if (resolved.length) {
        setGenerationCache((previous) => {
          const next = { ...previous };
          for (const item of resolved) next[item.id] = item;
          return next;
        });
      }
      // 全部到终态就停轮询；仍在处理中的任务继续跟到完成为止。
      if (!resolved.some((item) => item.status === 'processing') && timer) {
        clearInterval(timer);
        timer = undefined;
      }
    };
    void tick();
    timer = setInterval(() => void tick(), 4000);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [trackedGenerationKey]);

  const createSession = useCallback(async () => {
    try {
      const session = await createAgentSession();
      setSessions((previous) => [session, ...previous]);
      setActiveId(session.id);
      setMessages([]);
      setToolMeta({});
      setExpanded({});
      inputRef.current?.focus();
      return session.id;
    } catch (err) {
      reportFailure(err, {
        key: 'agent:session-new',
        action: '新建会话',
        btn: { label: '重试', onClick: () => void createSessionRef.current() },
      });
      return null;
    }
  }, []);

  useEffect(() => {
    createSessionRef.current = createSession;
  }, [createSession]);

  const selectSession = useCallback(
    async (sessionId: number) => {
      setActiveId(sessionId);
      setToolMeta({});
      setExpanded({});
      setLastUsage(null);
      await loadSession(sessionId);
    },
    [loadSession],
  );

  const removeSession = useCallback(async () => {
    if (!activeId) return;
    const confirmed = window.confirm('删除这个会话及其全部消息？生成出来的图片/视频不受影响。');
    if (!confirmed) return;
    try {
      await deleteAgentSession(activeId);
      const remaining = sessions.filter((session) => session.id !== activeId);
      setSessions(remaining);
      setMessages([]);
      setToolMeta({});
      if (remaining.length) {
        setActiveId(remaining[0].id);
        await loadSession(remaining[0].id);
      } else {
        setActiveId(null);
      }
    } catch (err) {
      reportFailure(err, { key: 'agent:session-delete', action: '删除会话' });
    }
  }, [activeId, loadSession, sessions]);

  const send = useCallback(
    async (textOverride?: string) => {
      if (running) return;
      const text = (textOverride ?? input).trim();
      if (!text) return;
      const pendingImages = images;
      let sessionId = activeId;
      if (!sessionId) {
        sessionId = await createSession();
        if (!sessionId) return;
      }

      setInput('');
      setImages([]);
      notify.destroy('agent:turn');
      setRunning(true);
      startedAt.current = Date.now();
      setElapsedMs(0);
      setMessages((previous) => [
        ...previous,
        { role: 'user', text, ...(pendingImages.length ? { images: pendingImages } : {}) },
      ]);

      try {
        const result = await runAgentTurn(sessionId, { text, images: pendingImages });
        setToolMeta((previous) => ({ ...previous, ...pairStepMeta(result.steps) }));
        setLastUsage({
          promptTokens: result.usage?.promptTokens || 0,
          completionTokens: result.usage?.completionTokens || 0,
        });
        await loadSession(sessionId);
        setSessions((previous) => {
          const index = previous.findIndex((session) => session.id === sessionId);
          const updated: AgentSessionSummary = {
            ...(previous[index] || { id: sessionId, created_at: '', model: null, meta_json: null, updated_at: '' }),
            title: previous[index]?.title || text.slice(0, 60),
            status: result.status === 'failed' ? 'failed' : 'active',
          };
          return [updated, ...previous.filter((session) => session.id !== sessionId)];
        });
        if (result.status === 'cancelled') {
          notify.info({
            key: 'agent:turn-status',
            message: '已取消本次执行',
            description: '已经提交的生成任务不会撤回。',
            duration: 8000,
          });
        } else if (result.status === 'budget_exhausted') {
          notify.warning({
            key: 'agent:turn-status',
            message: '本轮达到工具调用/轮次上限，未继续执行',
            description: '可以换个更聚焦的说法再发一次。',
            duration: 8000,
          });
        } else if (result.status === 'failed') {
          notify.error({
            key: 'agent:turn',
            message: '本轮执行失败，可重试',
            description: result.error_message || '模型没有返回可用的结果。',
            btn: { label: '重试', onClick: () => void sendRef.current(text) },
          });
        }
        // agent 的产出就是普通 generation：刷新画廊并继续复用既有轮询。
        onGenerationsChanged();
      } catch (err) {
        reportFailure(err, {
          key: 'agent:turn',
          action: '本轮执行',
          description:
            err instanceof Error && err.message
              ? `${err.message}；可以直接重发，已经提交的生成不受影响。`
              : '可以直接重发，已经提交的生成不受影响。',
          btn: { label: '重试', onClick: () => void sendRef.current(text) },
        });
      } finally {
        setRunning(false);
      }
    },
    [activeId, createSession, images, input, loadSession, onGenerationsChanged, running],
  );

  // 通知里的“重试”按钮要重发同一条输入，所以经 ref 取最新的 send。
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const stop = useCallback(async () => {
    if (!activeId) return;
    try {
      await cancelAgentTurn(activeId);
    } catch (err) {
      reportFailure(err, {
        key: 'agent:turn-cancel',
        action: '取消执行',
        btn: { label: '重试', onClick: () => void stopRef.current() },
      });
    }
  }, [activeId]);

  useEffect(() => {
    stopRef.current = stop;
  }, [stop]);

  const attachImages = useCallback(async (files: FileList | null) => {
    if (!files?.length) return;
    const readers = Array.from(files)
      .slice(0, 4)
      .map(
        (file) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
            reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`));
            reader.readAsDataURL(file);
          }),
      );
    try {
      const loaded = (await Promise.all(readers)).filter(Boolean);
      setImages((previous) => [...previous, ...loaded].slice(0, 12));
    } catch (err) {
      reportFailure(err, { key: 'agent:images', action: '读取图片' });
    }
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const emptyState = !sessionsLoading && messages.length === 0;

  return (
    <aside className="agent-panel" aria-label="Agent 会话">
      <header className="agent-header">
        <div className="agent-header-title">
          <Sparkles size={15} />
          <span>Agent</span>
        </div>
        <div className="agent-header-actions">
          <button type="button" className="agent-icon-btn" aria-label="新建会话" title="新建会话" onClick={() => void createSession()}>
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="agent-icon-btn"
            aria-label="删除当前会话"
            title="删除当前会话"
            disabled={!activeId}
            onClick={() => void removeSession()}
          >
            <Trash2 size={15} />
          </button>
          <button type="button" className="agent-icon-btn" aria-label="收起 Agent 面板" title="收起" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </header>

      <div className="agent-session-bar">
        <label className="agent-session-select">
          <span className="agent-field-label">会话</span>
          <select
            value={activeId ?? ''}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (value) void selectSession(value);
            }}
            disabled={!sessions.length}
          >
            {!sessions.length && <option value="">暂无会话</option>}
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {(session.title || `会话 #${session.id}`).slice(0, 40)}
                {session.status && session.status !== 'active'
                  ? ` · ${SESSION_STATUS_LABELS[session.status] || session.status}`
                  : ''}
              </option>
            ))}
          </select>
        </label>
        {activeSession?.model ? <span className="agent-session-model">{activeSession.model}</span> : null}
      </div>

      <div className="agent-messages" ref={scrollRef}>
        {sessionsLoading ? (
          <p className="agent-loading">加载会话…</p>
        ) : sessionLoading ? (
          <p className="agent-loading">加载消息…</p>
        ) : emptyState ? (
          <div className="agent-empty">
            <h3>让 Agent 替你动手</h3>
            <p>
              Agent 会用当前绑定好的对话模型来编排 GrokMaker 已有的动作：查历史、生成图片/视频、做分镜。
              生成出来的产物就是普通记录，会直接出现在画廊里。
            </p>
            <div className="agent-empty-examples">
              <span className="agent-field-label">试试这些</span>
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => {
                    setInput(example);
                    inputRef.current?.focus();
                  }}
                >
                  {example}
                </button>
              ))}
            </div>
            {tools.length ? (
              <div className="agent-empty-tools">
                <span className="agent-field-label">可用工具</span>
                <div className="agent-tool-chips">
                  {tools.map((tool) => (
                    <span key={tool.name} className="agent-tool-chip" title={tool.description}>
                      {toolLabel(tool.name)}
                    </span>
                  ))}
                </div>
                <p className="agent-empty-note">Agent 只能调用这些工具，没有删除权限，也不会自行访问外部网址。</p>
              </div>
            ) : null}
          </div>
        ) : (
          renderItems.map((item) => {
            if (item.kind === 'user') {
              return (
                <div className="agent-msg agent-msg-user" key={item.key}>
                  <div className="agent-bubble">{item.text}</div>
                  {item.images.length ? (
                    <div className="agent-bubble-images">
                      {item.images.map((src) => (
                        <img key={src} src={src} alt="附图" loading="lazy" />
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            }
            if (item.kind === 'assistant') {
              return (
                <div className="agent-msg agent-msg-assistant" key={item.key}>
                  <div className="agent-bubble">{item.text}</div>
                </div>
              );
            }
            return (
              <ToolCard
                key={item.key}
                call={item.call}
                result={item.result}
                meta={toolMeta[item.call.id]}
                generationCache={generationCache}
                expanded={Boolean(expanded[item.key])}
                onToggle={() => setExpanded((previous) => ({ ...previous, [item.key]: !previous[item.key] }))}
                onOpenGeneration={onOpenGeneration}
              />
            );
          })
        )}

        {running && (
          <div className="agent-running" role="status">
            <Loader2 size={14} className="agent-spin" />
            <span>
              执行中 · 已用 <span className="tabular-nums">{formatDuration(elapsedMs)}</span> ·
              完成前无法看到中间步骤，请稍候
            </span>
          </div>
        )}
      </div>

      <footer className="agent-composer">
        {images.length ? (
          <div className="agent-attachments">
            {images.map((src, index) => (
              <span className="agent-attachment" key={`${src.slice(0, 24)}-${index}`}>
                <img src={src} alt="待发送附图" />
                <button
                  type="button"
                  aria-label="移除附图"
                  onClick={() => setImages((previous) => previous.filter((_, i) => i !== index))}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <textarea
          ref={inputRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="交给 Agent，例如：把最近失败的视频任务找出来"
          aria-label="给 Agent 的消息"
          rows={2}
          maxLength={16 * 1024}
          disabled={running}
        />
        <div className="agent-composer-actions">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              void attachImages(event.target.files);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className="agent-attach-btn"
            aria-label="添加参考图"
            title="添加参考图（会保存到本地 media/refs）"
            disabled={running}
            onClick={() => fileRef.current?.click()}
          >
            <Paperclip size={14} />
          </button>
          {lastUsage ? (
            <span className="agent-usage tabular-nums">
              本轮 {lastUsage.promptTokens + lastUsage.completionTokens} tokens
            </span>
          ) : (
            <span className="agent-usage" />
          )}
          {running ? (
            <button type="button" className="agent-stop-btn" onClick={() => void stop()}>
              <Square size={13} />
              停止
            </button>
          ) : (
            <button
              type="button"
              className="agent-send-btn"
              disabled={!input.trim()}
              onClick={() => void send()}
              aria-label="发送给 Agent"
            >
              <ArrowUp size={15} />
            </button>
          )}
        </div>
      </footer>
    </aside>
  );
}
