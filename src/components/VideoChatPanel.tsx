import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  Copy,
  Loader2,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  API_BASE_URL,
  cancelVchatTurn,
  createAgentSession,
  deleteAgentSession,
  getAgentSession,
  listAgentSessions,
  parseAgentMessages,
  runVchatTurn,
  uploadVchatVideo,
  type AgentMessageView,
  type AgentSessionSummary,
  type AgentStepRecord,
  type AgentToolCallView,
  type VchatUploadResult,
} from '../api';
import { notify, reportFailure } from '../notifications';

interface VideoChatPanelProps {
  onClose: () => void;
  /** 本轮结束后的画廊同步：vchat 里的 agent 仍可能产出普通 generation。 */
  onGenerationsChanged: () => void;
}

const SESSION_STATUS_LABELS: Record<string, string> = {
  active: '空闲',
  running: '执行中',
  failed: '上次失败',
  interrupted: '已中断',
};

/** vchat 的两个专用工具给出专属卡片，其余工具按紧凑行渲染。 */
const TOOL_LABELS: Record<string, string> = {
  analyze_video_reverse: '视频反推 · 理解',
  compile_video_reverse: '视频反推 · 编译',
  generate_video: '生成视频',
  generate_image: '生成图片',
  list_generations: '查询历史',
  get_generation: '查看任务',
  analyze_storyboard: '图推提示词',
  direct_storyboard: '导演改写',
};

const FACT_STATE_LABELS: Record<string, string> = {
  observed: '实测',
  uncertain: '不确定',
  user_requested: '用户指定',
};

const FACT_CHANNEL_LABELS: Record<string, string> = {
  frame: '画面',
  audio: '声音',
};

/** 「确认无误」发出去的就是这一句普通用户消息，没有专用确认接口。 */
const CONFIRM_MESSAGE = '确认无误，请按这个方法编译提示词。';

/**
 * 服务端会把视频的时间事实块拼进用户消息正文再落库（模型需要时间轴），
 * 展示时在这里切开：气泡只留用户自己打的字，证据块收进折叠区。
 */
const EVIDENCE_MARKER = '【用户上传的视频';

/** 空状态给出的三个典型委托：先理解、再编译、以及逼它承认看不清的地方。 */
const EXAMPLES = [
  '先看一遍我上传的视频，复述你看到的内容，再说说你的理解',
  '把这段视频反推成可以直接提交的 H3 提示词',
  '重点讲清楚镜头是怎么运动的；没看清的地方直接说没看清',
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

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function trimNumber(value: number, digits = 2) {
  if (!Number.isFinite(value)) return '';
  return String(Number(value.toFixed(digits)));
}

/** 本机 /media 地址在 dev 下要指到后端端口，data URI 与 http(s) 原样用。 */
function mediaSrc(url: string) {
  if (!url) return '';
  return url.startsWith('/') ? `${API_BASE_URL}${url}` : url;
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

/** 单行参数摘要：只说人看得懂的关键字段，不把整段 JSON 摊在卡片上。 */
function argumentSummary(call: AgentToolCallView) {
  const args = parseArguments(call);
  const parts: string[] = [];
  if (typeof args.video_url === 'string' && args.video_url.trim()) {
    const name = args.video_url.split('/').pop() || args.video_url;
    parts.push(`视频 ${truncate(name, 24)}`);
  }
  if (typeof args.mode === 'string' && args.mode) parts.push(args.mode);
  if (args.run_id != null) parts.push(`反推记录 #${String(args.run_id)}`);
  if (args.user_confirmed === true) parts.push('用户已确认');
  if (args.user_skipped_confirmation === true) parts.push('用户要求跳过确认');
  if (typeof args.corrections === 'string' && args.corrections.trim()) {
    parts.push(`纠正：${truncate(args.corrections.trim(), 40)}`);
  }
  if (typeof args.instruction === 'string' && args.instruction.trim()) {
    parts.push(truncate(args.instruction.trim(), 40));
  }
  if (typeof args.theme === 'string' && args.theme.trim()) {
    parts.push(`主题：${truncate(args.theme.trim(), 30)}`);
  }
  if (args.duration_seconds != null) parts.push(`${String(args.duration_seconds)}s`);
  if (args.frame_limit != null) parts.push(`${String(args.frame_limit)} 帧`);
  if (typeof args.prompt === 'string' && args.prompt.trim()) parts.push(truncate(args.prompt.trim(), 60));
  if (typeof args.query === 'string' && args.query.trim()) parts.push(`关键词「${truncate(args.query.trim(), 30)}」`);
  return parts.length ? parts.join(' · ') : '无参数';
}

function parseResultContent(content?: string): unknown {
  if (!content) return null;
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readString(source: Record<string, unknown> | null, ...keys: string[]): string {
  if (!source) return '';
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

function readNumber(source: Record<string, unknown> | null, ...keys: string[]): number | null {
  if (!source) return null;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

function readStringList(source: Record<string, unknown> | null, ...keys: string[]): string[] {
  if (!source) return [];
  for (const key of keys) {
    const value: unknown = source[key];
    if (!Array.isArray(value)) continue;
    const items = (value as unknown[]).filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0,
    );
    if (items.length) return items;
  }
  return [];
}

interface ReverseFact {
  text: string;
  state: string;
  channel: string;
}

interface ReverseShot {
  index: number | null;
  summary: string;
  boundary: string;
}

interface DeliverableShot {
  index: number | null;
  referenceFramePrompt: string;
  motionPrompt: string;
  constraints: string;
}

function readFacts(understanding: Record<string, unknown> | null): ReverseFact[] {
  const raw: unknown = understanding?.facts;
  if (!Array.isArray(raw)) return [];
  const facts: ReverseFact[] = [];
  for (const item of raw as unknown[]) {
    if (typeof item === 'string') {
      if (item.trim()) facts.push({ text: item, state: '', channel: '' });
      continue;
    }
    const record = asRecord(item);
    if (!record) continue;
    const text = readString(record, 'text');
    if (!text) continue;
    facts.push({
      text,
      state: readString(record, 'state'),
      channel: readString(record, 'channel'),
    });
  }
  return facts;
}

function readShots(understanding: Record<string, unknown> | null): ReverseShot[] {
  const raw: unknown = understanding?.shots;
  if (!Array.isArray(raw)) return [];
  const shots: ReverseShot[] = [];
  for (const item of raw as unknown[]) {
    const record = asRecord(item);
    if (!record) continue;
    const summary = readString(record, 'summary');
    if (!summary) continue;
    shots.push({
      index: readNumber(record, 'index'),
      summary,
      boundary: readString(record, 'boundary'),
    });
  }
  return shots;
}

function readDeliverableShots(i2v: Record<string, unknown> | null): DeliverableShot[] {
  const raw: unknown = i2v?.shots;
  if (!Array.isArray(raw)) return [];
  const shots: DeliverableShot[] = [];
  for (const item of raw as unknown[]) {
    const record = asRecord(item);
    if (!record) continue;
    shots.push({
      index: readNumber(record, 'index'),
      referenceFramePrompt: readString(record, 'referenceFramePrompt', 'reference_frame_prompt'),
      motionPrompt: readString(record, 'motionPrompt', 'motion_prompt'),
      constraints: readString(record, 'constraints'),
    });
  }
  return shots;
}

/**
 * 工具结果 step 不带 toolCall id，只能按 `tool_call → tool_result` 的先后顺序
 * 配对（与 AgentPanel 同一条纪律），用来补上耗时与完整 result。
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

/** 用户消息里的视频证据块与正文分开，正文进气泡，证据进折叠区。 */
function splitUserText(text: string) {
  const index = text.indexOf(EVIDENCE_MARKER);
  if (index < 0) return { text, evidence: '' };
  return { text: text.slice(0, index).replace(/\s+$/, ''), evidence: text.slice(index).trim() };
}

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 2200);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = () => {
    if (!navigator.clipboard) {
      setState('failed');
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => setState('copied'),
      () => setState('failed'),
    );
  };

  return (
    <button
      type="button"
      className={`vchat-copy${state === 'copied' ? ' is-copied' : ''}${state === 'failed' ? ' is-failed' : ''}`}
      onClick={copy}
      aria-label="复制这段文本"
    >
      <Copy size={11} />
      <span>{state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : '复制'}</span>
    </button>
  );
}

function TextBlock({ title, text }: { title: string; text: string }) {
  return (
    <div className="vchat-block">
      <div className="vchat-block-head">
        <span className="vchat-block-title">{title}</span>
        <CopyButton text={text} />
      </div>
      <pre className="vchat-block-body">{text}</pre>
    </div>
  );
}

function RawFallback({ label, text }: { label: string; text: string }) {
  return (
    <div className="vchat-raw">
      <p className="agent-result-hint">{label}</p>
      <pre className="agent-tool-raw">{truncate(text, 400)}</pre>
    </div>
  );
}

interface ReverseCardProps {
  payload: unknown;
  failed: boolean;
  errorMessage: string;
  /** meta 没带 result 时的兜底原文（历史消息里已截断过）。 */
  rawText: string;
  running: boolean;
  answered: boolean;
  onAsk: (text: string) => Promise<boolean>;
  onAnswered: () => void;
}

function AnalyzeReverseCard({
  payload,
  failed,
  errorMessage,
  rawText,
  running,
  answered,
  onAsk,
  onAnswered,
}: ReverseCardProps) {
  const [correction, setCorrection] = useState('');

  if (failed) {
    return <p className="agent-tool-error">{truncate(errorMessage || '工具执行失败', 240)}</p>;
  }

  const envelope = asRecord(payload);
  const understanding = asRecord(envelope?.understanding);
  const status = readString(envelope, 'status');
  const envelopeError = readString(envelope, 'error');
  const restatement = readString(understanding, 'restatement');
  const narrative = readString(understanding, 'narrative');
  const expressionType = readString(understanding, 'expressionType', 'expression_type');
  const analysisStatus = readString(understanding, 'analysisStatus', 'analysis_status');
  const audioNote = readString(understanding, 'audioNote', 'audio_note');
  const questions = readStringList(understanding, 'keyQuestions', 'key_questions');
  const targets = readStringList(understanding, 'retentionTargets', 'retention_targets');
  const uncertainties = readStringList(understanding, 'uncertainties');
  const facts = readFacts(understanding);
  const shots = readShots(understanding);

  if (!restatement && !narrative && !questions.length) {
    return (
      <RawFallback
        label={
          envelope
            ? `这条结果里没有可读的复述内容（状态：${status || '未知'}）。原始结果：`
            : '结果不是可解析的 JSON（历史记录里的长结果会被截断），以下是原文：'
        }
        text={rawText}
      />
    );
  }

  const askConfirm = () => {
    void (async () => {
      if (await onAsk(CONFIRM_MESSAGE)) onAnswered();
    })();
  };
  const askCorrection = () => {
    const text = correction.trim();
    if (!text) return;
    void (async () => {
      if (await onAsk(text)) {
        setCorrection('');
        onAnswered();
      }
    })();
  };

  return (
    <div className="vchat-card">
      <div className="vchat-chip-row">
        <span className={`vchat-chip${status === 'awaiting_confirmation' ? ' is-warn' : ''}`}>
          {status === 'awaiting_confirmation' ? '等待你确认理解' : status || '已返回'}
        </span>
        {analysisStatus ? (
          <span className="vchat-chip">
            {analysisStatus === 'COMPLETE'
              ? '分析完整'
              : analysisStatus === 'PARTIAL'
                ? '分析不完整'
                : analysisStatus === 'BLOCKED'
                  ? '分析被卡住'
                  : analysisStatus}
          </span>
        ) : null}
        {expressionType ? <span className="vchat-chip">{expressionType}</span> : null}
      </div>

      {restatement ? (
        <section className="vchat-restatement">
          <span className="vchat-card-tag">理解 · 复述（我看见了什么）</span>
          <p>{restatement}</p>
        </section>
      ) : null}

      {narrative ? (
        <section className="vchat-subblock">
          <span className="vchat-card-tag">分析（我怎样理解它）</span>
          <p>{narrative}</p>
        </section>
      ) : null}

      {questions.length ? (
        <section className="vchat-questions">
          <span className="vchat-card-tag">待你确认的疑问</span>
          <ul>
            {questions.map((question, index) => (
              <li key={`${index}-${question}`}>{question}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {envelopeError ? <p className="agent-tool-error">{truncate(envelopeError, 240)}</p> : null}

      {answered ? (
        <p className="agent-result-hint">已把你的回复作为普通消息发出，等待下一阶段。</p>
      ) : (
        <section className="vchat-confirm">
          <div className="vchat-confirm-row">
            <button type="button" className="vchat-primary-btn" disabled={running} onClick={askConfirm}>
              <CheckCircle2 size={13} />
              确认无误
            </button>
            <span className="vchat-confirm-hint">
              点一下就把「{CONFIRM_MESSAGE}」作为普通消息发进同一会话，进入编译阶段。
            </span>
          </div>
          <div className="vchat-correction">
            <textarea
              value={correction}
              onChange={(event) => setCorrection(event.target.value)}
              placeholder="理解有误就直接写在这里，例如：第二段其实在室内，不是街上；主角手里一直有伞"
              rows={2}
              maxLength={2000}
              disabled={running}
              aria-label="纠正对视频的理解"
            />
            <button
              type="button"
              className="vchat-secondary-btn"
              disabled={running || !correction.trim()}
              onClick={askCorrection}
            >
              发送纠正
            </button>
          </div>
          <p className="agent-result-hint">纠正也是普通用户消息，没有专用接口；服务端会把它当作你对理解的修正。</p>
        </section>
      )}

      {targets.length ? (
        <section className="vchat-subblock">
          <span className="vchat-card-tag">目标保留项</span>
          <ul className="vchat-list">
            {targets.map((item, index) => (
              <li key={`${index}-${item}`}>{item}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {facts.length ? (
        <section className="vchat-subblock">
          <span className="vchat-card-tag">事实（{facts.length} 条）</span>
          <ul className="vchat-list">
            {facts.map((fact, index) => (
              <li key={`${index}-${fact.text}`}>
                {fact.state ? (
                  <span className="vchat-fact-tag">{FACT_STATE_LABELS[fact.state] || fact.state}</span>
                ) : null}
                {fact.channel ? (
                  <span className="vchat-fact-tag is-muted">
                    {FACT_CHANNEL_LABELS[fact.channel] || fact.channel}
                  </span>
                ) : null}
                <span className="vchat-list-text">{fact.text}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {shots.length ? (
        <section className="vchat-subblock">
          <span className="vchat-card-tag">镜头划分（{shots.length} 段）</span>
          <ul className="vchat-list">
            {shots.map((shot, index) => (
              <li key={`${index}-${shot.summary}`}>
                <span className="vchat-fact-tag">#{shot.index ?? index + 1}</span>
                {shot.boundary && shot.boundary !== 'certain' ? (
                  <span className="vchat-fact-tag is-muted">边界不确定</span>
                ) : null}
                <span className="vchat-list-text">{shot.summary}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {audioNote ? <p className="agent-result-hint">音轨说明：{audioNote}</p> : null}

      {uncertainties.length ? (
        <section className="vchat-subblock is-muted">
          <span className="vchat-card-tag">它自己承认没把握的地方</span>
          <ul className="vchat-list">
            {uncertainties.map((item, index) => (
              <li key={`${index}-${item}`}>{item}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function CompileReverseCard({ payload, failed, errorMessage, rawText }: ReverseCardProps) {
  if (failed) {
    return <p className="agent-tool-error">{truncate(errorMessage || '工具执行失败', 240)}</p>;
  }

  const envelope = asRecord(payload);
  const deliverable = asRecord(envelope?.deliverable);
  const envelopeError = readString(envelope, 'error');

  if (!deliverable) {
    return (
      <RawFallback
        label={
          envelope
            ? `这条结果里没有交付物（状态：${readString(envelope, 'status') || '未知'}）。原始结果：`
            : '结果不是可解析的 JSON（历史记录里的长结果会被截断），以下是原文：'
        }
        text={rawText}
      />
    );
  }

  const mode = readString(deliverable, 'mode');
  const duration = readNumber(deliverable, 'durationSeconds', 'duration_seconds');
  const t2va = readString(deliverable, 't2va');
  const audioHandoff = readString(deliverable, 'audioHandoff', 'audio_handoff');
  const deviations = readStringList(deliverable, 'intentionalDeviations', 'intentional_deviations');
  const validation = asRecord(deliverable.validation);
  const validationOk = validation?.ok === true;
  const validationMessage = readString(validation, 'message');
  const i2v = asRecord(deliverable.i2v);
  const sharedAnchor = readString(i2v, 'sharedVisualAnchor', 'shared_visual_anchor');
  const assemblyNotes = readStringList(i2v, 'assemblyNotes', 'assembly_notes');
  const shots = readDeliverableShots(i2v);
  const validationLabel = !validationOk
    ? '格式校验未通过'
    : validationMessage
      ? '格式校验不适用'
      : 'H3 格式校验通过';

  return (
    <div className="vchat-card">
      <div className="vchat-chip-row">
        <span className="vchat-chip">交付物 · {mode || '未声明模式'}</span>
        {duration != null ? <span className="vchat-chip">目标 {trimNumber(duration)} 秒</span> : null}
        <span className={`vchat-chip${validationOk ? ' is-ok' : ' is-bad'}`}>{validationLabel}</span>
      </div>

      {!validationOk ? (
        <div className="vchat-validation is-failed" role="alert">
          <AlertCircle size={13} />
          <span>
            确定性校验没有通过{validationMessage ? `：${validationMessage}` : ''}。
            下面这些文本是模型产出的原文，请按「未校验」对待，直接提交可能被上游拒绝。
          </span>
        </div>
      ) : validationMessage ? (
        <p className="agent-result-hint">{validationMessage}</p>
      ) : null}

      {envelopeError ? <p className="agent-tool-error">{truncate(envelopeError, 240)}</p> : null}

      {t2va ? <TextBlock title="H3 提示词（T2VA 六段式）" text={t2va} /> : null}

      {sharedAnchor ? <TextBlock title="逐镜共用视觉锚点" text={sharedAnchor} /> : null}

      {shots.length ? (
        <section className="vchat-subblock">
          <span className="vchat-card-tag">逐镜生产包（{shots.length} 个镜头）</span>
          <div className="vchat-shots">
            {shots.map((shot, index) => (
              <div className="vchat-shot" key={`${index}-${shot.index ?? index + 1}`}>
                <span className="vchat-shot-head">镜头 {shot.index ?? index + 1}</span>
                {shot.referenceFramePrompt ? (
                  <TextBlock title="参考帧提示词" text={shot.referenceFramePrompt} />
                ) : null}
                {shot.motionPrompt ? <TextBlock title="运动提示词" text={shot.motionPrompt} /> : null}
                {shot.constraints ? <TextBlock title="约束" text={shot.constraints} /> : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {assemblyNotes.length ? (
        <section className="vchat-subblock">
          <span className="vchat-card-tag">拼接说明</span>
          <ul className="vchat-list">
            {assemblyNotes.map((item, index) => (
              <li key={`${index}-${item}`}>{item}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {deviations.length ? (
        <section className="vchat-subblock">
          <span className="vchat-card-tag">与源片的事实差异</span>
          <ul className="vchat-list">
            {deviations.map((item, index) => (
              <li key={`${index}-${item}`}>{item}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {audioHandoff ? <TextBlock title="原声交接" text={audioHandoff} /> : null}

      {!t2va && !shots.length ? (
        <p className="agent-result-hint">交付物里既没有 T2VA 文本也没有逐镜内容，无可复制的内容。</p>
      ) : null}
    </div>
  );
}

/** 其余工具只给一行紧凑摘要，完整 JSON 留在展开区里。 */
function genericToolBody(payload: unknown, rawText: string, hasResult: boolean) {
  if (!hasResult) return <p className="agent-result-hint">等待结果…</p>;
  const record = asRecord(payload);
  if (record) {
    if (typeof record.id === 'number' && typeof record.status === 'string') {
      return (
        <p className="agent-result-hint">
          任务 #{record.id} · {record.status}
        </p>
      );
    }
    if (Array.isArray(record.items)) {
      return <p className="agent-result-hint">{(record.items as unknown[]).length} 条记录</p>;
    }
    if (Array.isArray(record.shots)) {
      return <p className="agent-result-hint">分镜结果：共 {(record.shots as unknown[]).length} 个镜头（正文见对话）</p>;
    }
  }
  return <pre className="agent-tool-raw">{truncate(rawText, 320)}</pre>;
}

function VchatToolCard({
  call,
  result,
  meta,
  expanded,
  answered,
  running,
  onToggle,
  onAsk,
  onAnswered,
}: {
  call: AgentToolCallView;
  result?: Extract<AgentMessageView, { role: 'tool_result' }>;
  meta?: ToolMeta;
  expanded: boolean;
  answered: boolean;
  running: boolean;
  onToggle: () => void;
  onAsk: (text: string) => Promise<boolean>;
  onAnswered: () => void;
}) {
  const failed = Boolean(meta?.isError || result?.isError);
  const duration = meta?.durationMs != null ? formatDuration(meta.durationMs) : '';
  const hasResult = meta?.result !== undefined || Boolean(result?.content);
  const payload = meta?.result !== undefined ? meta.result : parseResultContent(result?.content);
  const rawText = payload != null ? JSON.stringify(payload, null, 2) : result?.content || '';
  const errorMessage = meta?.errorMessage || result?.content || '';

  const detailArguments = useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(call.arguments), null, 2);
    } catch {
      return call.arguments;
    }
  }, [call.arguments]);

  const cardProps: ReverseCardProps = {
    payload,
    failed,
    errorMessage,
    rawText,
    running,
    answered,
    onAsk,
    onAnswered,
  };

  let body: ReactNode;
  if (call.name === 'analyze_video_reverse') {
    body = <AnalyzeReverseCard {...cardProps} />;
  } else if (call.name === 'compile_video_reverse') {
    body = <CompileReverseCard {...cardProps} />;
  } else if (failed) {
    body = <p className="agent-tool-error">{truncate(errorMessage || '工具执行失败', 240)}</p>;
  } else {
    body = genericToolBody(payload, rawText, hasResult);
  }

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

      {body}

      {expanded && (
        <div className="agent-tool-detail">
          <div className="agent-tool-detail-block">
            <span className="agent-tool-detail-label">参数</span>
            <pre>{truncate(detailArguments, 1600)}</pre>
          </div>
          <div className="agent-tool-detail-block">
            <span className="agent-tool-detail-label">结果</span>
            <pre>{truncate(payload != null ? JSON.stringify(payload, null, 2) : result?.content || '（无）', 2400)}</pre>
          </div>
        </div>
      )}
    </article>
  );
}

export function VideoChatPanel({ onClose, onGenerationsChanged }: VideoChatPanelProps) {
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<AgentMessageView[]>([]);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [toolMeta, setToolMeta] = useState<Record<string, ToolMeta>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [answeredCalls, setAnsweredCalls] = useState<Record<string, boolean>>({});
  const [input, setInput] = useState('');
  const [video, setVideo] = useState<VchatUploadResult | null>(null);
  const [videoLabel, setVideoLabel] = useState('');
  const [videoSent, setVideoSent] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pendingName, setPendingName] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [lastUsage, setLastUsage] = useState<{ promptTokens: number; completionTokens: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const startedAt = useRef(0);

  const activeSession = sessions.find((session) => session.id === activeId) || null;

  // 通知里的“重试”按钮要重新拉同一个会话 / 重发同一条输入，所以经 ref 转发。
  const loadSessionRef = useRef<(sessionId: number) => Promise<void>>(async () => {});
  const createSessionRef = useRef<() => Promise<number | null>>(async () => null);
  const sendRef = useRef<(text?: string) => Promise<boolean>>(async () => false);
  const bootstrapRef = useRef<() => Promise<void>>(async () => {});
  const stopRef = useRef<() => Promise<void>>(async () => {});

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
      notify.destroy('vchat:session');
    } catch (err) {
      reportFailure(err, {
        key: 'vchat:session',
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
    try {
      const sessionList = await listAgentSessions();
      setSessions(sessionList);
      if (sessionList.length) {
        setActiveId(sessionList[0].id);
        await loadSession(sessionList[0].id);
      }
      notify.destroy('vchat:bootstrap');
    } catch (err) {
      reportFailure(err, {
        key: 'vchat:bootstrap',
        action: '加载反推会话列表',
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

  const attachVideo = useCallback(async (file: File | null | undefined) => {
    if (!file) return;
    setUploading(true);
    setPendingName(file.name);
    notify.destroy('vchat:upload');
    try {
      // 前端不设体积上限：服务端有自己的上限，超了会带着原文消息拒掉。
      const uploaded = await uploadVchatVideo(file);
      setVideo(uploaded);
      setVideoLabel(file.name);
      setVideoSent(false);
      notify.success({
        key: 'vchat:upload',
        message: `已上传 ${file.name}`,
        description: `${formatBytes(uploaded.bytes)}，可以直接提问了。`,
      });
    } catch (err) {
      // 服务端的错误消息原样展示（VCHAT_VIDEO_TOO_LARGE / VIDEO_UNREADABLE …）。
      const tooLarge = err instanceof Error && (err as Error & { code?: string }).code === 'VCHAT_VIDEO_TOO_LARGE';
      notify.error({
        key: 'vchat:upload',
        message: '视频上传失败',
        description:
          err instanceof Error && err.message ? err.message : '可以换一段更短或更小的视频再试。',
        btn: tooLarge
          ? { label: '本地选帧', onClick: () => { window.location.hash = '/keyframes'; } }
          : { label: '重选视频', onClick: () => fileRef.current?.click() },
      });
    } finally {
      setUploading(false);
      setPendingName('');
    }
  }, []);

  const clearVideo = useCallback(() => {
    setVideo(null);
    setVideoLabel('');
    setVideoSent(false);
  }, []);

  const createSession = useCallback(async () => {
    try {
      const session = await createAgentSession();
      setSessions((previous) => [session, ...previous]);
      setActiveId(session.id);
      setMessages([]);
      setToolMeta({});
      setExpanded({});
      setAnsweredCalls({});
      // 新会话没有见过这段视频，标记回「未发送」，下一条消息会重新附带。
      setVideoSent(false);
      inputRef.current?.focus();
      return session.id;
    } catch (err) {
      reportFailure(err, {
        key: 'vchat:session-new',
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
      setAnsweredCalls({});
      setLastUsage(null);
      await loadSession(sessionId);
    },
    [loadSession],
  );

  const removeSession = useCallback(async () => {
    if (!activeId) return;
    const confirmed = window.confirm('删除这个会话及其全部消息？已经生成出来的图片/视频不受影响。');
    if (!confirmed) return;
    try {
      await deleteAgentSession(activeId);
      const remaining = sessions.filter((session) => session.id !== activeId);
      setSessions(remaining);
      setMessages([]);
      setToolMeta({});
      setAnsweredCalls({});
      if (remaining.length) {
        setActiveId(remaining[0].id);
        await loadSession(remaining[0].id);
      } else {
        setActiveId(null);
      }
    } catch (err) {
      reportFailure(err, { key: 'vchat:session-delete', action: '删除会话' });
    }
  }, [activeId, loadSession, sessions]);

  const send = useCallback(
    async (textOverride?: string): Promise<boolean> => {
      if (running) return false;
      const text = (textOverride ?? input).trim();
      if (!text) return false;
      // 视频只在「模型还没见过」时附带：服务端每轮都会重新抽帧，重复附带纯属浪费。
      const pendingVideos = video && !videoSent ? [video.url] : [];
      let sessionId = activeId;
      if (!sessionId) {
        sessionId = await createSession();
        if (!sessionId) return false;
      }

      setInput('');
      notify.destroy('vchat:turn');
      setRunning(true);
      startedAt.current = Date.now();
      setElapsedMs(0);
      setMessages((previous) => [...previous, { role: 'user', text }]);

      try {
        const result = await runVchatTurn(sessionId, {
          text,
          ...(pendingVideos.length ? { videos: pendingVideos } : {}),
        });
        if (pendingVideos.length) setVideoSent(true);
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
            key: 'vchat:turn-status',
            message: '已取消本次执行',
            description: '已经提交的生成任务不会撤回。',
            duration: 8000,
          });
        } else if (result.status === 'budget_exhausted') {
          notify.warning({
            key: 'vchat:turn-status',
            message: '本轮达到工具调用/轮次上限，未继续执行',
            description: '可以换个更聚焦的说法再发一次。',
            duration: 8000,
          });
        } else if (result.status === 'failed') {
          notify.error({
            key: 'vchat:turn',
            message: '本轮执行失败，可重试',
            description: result.error_message || '模型没有返回可用的结果。',
            btn: { label: '重试', onClick: () => void sendRef.current(text) },
          });
        }
        onGenerationsChanged();
        return true;
      } catch (err) {
        reportFailure(err, {
          key: 'vchat:turn',
          action: '本轮执行',
          description:
            err instanceof Error && err.message
              ? `${err.message}；可以直接重发，视频会重新附带。`
              : '可以直接重发，视频会重新附带。',
          btn: { label: '重试', onClick: () => void sendRef.current(text) },
        });
        return false;
      } finally {
        setRunning(false);
      }
    },
    [activeId, createSession, input, loadSession, onGenerationsChanged, running, video, videoSent],
  );

  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const stop = useCallback(async () => {
    if (!activeId) return;
    try {
      await cancelVchatTurn(activeId);
    } catch (err) {
      reportFailure(err, {
        key: 'vchat:turn-cancel',
        action: '取消执行',
        btn: { label: '重试', onClick: () => void stopRef.current() },
      });
    }
  }, [activeId]);

  useEffect(() => {
    stopRef.current = stop;
  }, [stop]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!uploading) setDragActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    // 移进子元素也会触发 dragleave，只有真正离开这个区域才取消高亮。
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (uploading || running) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) void attachVideo(file);
  };

  const emptyState = !sessionsLoading && messages.length === 0;
  const videoNote = videoSent
    ? '这段视频已经交给模型（服务端抽帧成图片 + 实测时间事实）：后续消息不会重复发送，需要再附一次点「重新附带」。'
    : uploading
      ? `正在上传${pendingName ? ` ${pendingName}` : ''}…`
      : '下一条消息会连同这段视频一起发出：服务端抽帧后按图片 + 时间事实交给模型。';

  return (
    <aside className="agent-panel vchat-panel" aria-label="视频反推会话">
      <header className="agent-header">
        <div className="agent-header-title">
          <Video size={15} />
          <span>视频反推</span>
        </div>
        <div className="agent-header-actions">
          <button
            type="button"
            className="agent-icon-btn"
            aria-label="新建会话"
            title="新建会话"
            onClick={() => void createSession()}
          >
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
          <button type="button" className="agent-icon-btn" aria-label="收起视频反推面板" title="收起" onClick={onClose}>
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

      <section
        className={`vchat-upload${dragActive ? ' is-drag' : ''}${video ? ' has-video' : ''}`}
        aria-label="视频上传"
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={fileRef}
          type="file"
          accept="video/*"
          hidden
          onChange={(event) => {
            void attachVideo(event.target.files?.[0]);
            event.target.value = '';
          }}
        />

        {video ? (
          <div className="vchat-video">
            {/* 视频走 /media 绝对地址，dev 下前端端口同样能取到后端文件。 */}
            <video className="vchat-video-player" src={mediaSrc(video.url) || video.absolute_url} controls preload="metadata" />
            <div className="vchat-video-side">
              <div className="vchat-video-head">
                <Video size={13} />
                <span className="vchat-video-name" title={videoLabel || video.url}>
                  {videoLabel || '已附带的视频'}
                </span>
                <span className="vchat-video-size tabular-nums">{formatBytes(video.bytes)}</span>
              </div>
              <dl className="vchat-facts">
                <div>
                  <dt>时长</dt>
                  <dd className="tabular-nums">{trimNumber(video.probe.durationSeconds)} 秒</dd>
                </div>
                <div>
                  <dt>分辨率</dt>
                  <dd className="tabular-nums">
                    {video.probe.width}×{video.probe.height}
                  </dd>
                </div>
                <div>
                  <dt>帧率</dt>
                  <dd className="tabular-nums">
                    {video.probe.fps ? `${trimNumber(video.probe.fps)} fps` : '未读到'}
                  </dd>
                </div>
                <div>
                  <dt>音轨</dt>
                  <dd>
                    {video.audio.status === 'present'
                      ? [
                          '存在',
                          video.audio.codec || '',
                          video.audio.channels ? `${video.audio.channels} 声道` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : '不存在'}
                  </dd>
                </div>
              </dl>
              <div className="vchat-video-actions">
                <button
                  type="button"
                  className="vchat-ghost-btn"
                  disabled={uploading || running}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploading ? <Loader2 size={12} className="agent-spin" /> : <RefreshCw size={12} />}
                  {uploading ? '上传中…' : '更换视频'}
                </button>
                {videoSent ? (
                  <button
                    type="button"
                    className="vchat-ghost-btn"
                    disabled={running}
                    title="下一条消息重新附带这段视频（服务端会再抽一次帧）"
                    onClick={() => setVideoSent(false)}
                  >
                    重新附带
                  </button>
                ) : null}
                <button type="button" className="vchat-ghost-btn" disabled={running} onClick={clearVideo}>
                  <X size={12} />
                  移除
                </button>
              </div>
              <p className="vchat-video-note">{videoNote}</p>
            </div>
          </div>
        ) : (
          <div className="vchat-drop">
            {uploading ? (
              <>
                <Loader2 size={18} className="agent-spin" />
                <span className="vchat-drop-title">上传中…{pendingName ? ` ${pendingName}` : ''}</span>
                <span className="vchat-drop-hint">
                  正在把原始字节写进本机 media/refs，并等 ffprobe 实测时长与音轨。
                </span>
              </>
            ) : (
              <>
                <Upload size={18} />
                <span className="vchat-drop-title">拖入视频，或点下面的按钮选择</span>
                <span className="vchat-drop-hint">
                  原始字节直传本机 media/refs，前端不设体积上限——超限由服务端按自己的上限拒绝并说明原因。
                </span>
                <button
                  type="button"
                  className="vchat-secondary-btn"
                  disabled={running}
                  onClick={() => fileRef.current?.click()}
                >
                  选择视频文件
                </button>
              </>
            )}
          </div>
        )}
      </section>

      <div className="agent-messages" ref={scrollRef}>
        {sessionsLoading ? (
          <p className="agent-loading">加载会话…</p>
        ) : sessionLoading ? (
          <p className="agent-loading">加载消息…</p>
        ) : emptyState ? (
          <div className="agent-empty">
            <h3>上传一段视频，让 Agent 反推</h3>
            <p>
              视频原始字节先落到本机 media/refs，再连同实测的时长、分辨率、帧率与音轨事实交给模型。
              若「接口配置 → 视频理解」绑定了能直读视频的模型（MiMo / MiniMax-M3），它看到的是<b>整段视频</b>；
              没绑、或视频超过直传上限时，服务端会抽帧成图片，它看到的就只是<b>离散采样帧</b>——这种情况会在会话里明确写出来。
            </p>
            <p>
              所以反推分两阶段：第一阶段只给复述与疑问，等你确认或纠正之后，才会编译出可提交的提示词。
              这里和 Agent 面板共用同一套会话存储。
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
          </div>
        ) : (
          renderItems.map((item) => {
            if (item.kind === 'user') {
              const split = splitUserText(item.text);
              return (
                <div className="agent-msg agent-msg-user" key={item.key}>
                  {split.text ? <div className="agent-bubble">{split.text}</div> : null}
                  {item.images.length ? (
                    <div className="agent-bubble-images">
                      {item.images.map((src, index) => (
                        <img key={`${index}-${src}`} src={mediaSrc(src)} alt="服务端抽出的视频帧" loading="lazy" />
                      ))}
                    </div>
                  ) : null}
                  {split.evidence ? (
                    <details className="vchat-evidence">
                      <summary>随消息附带的视频时间事实（{item.images.length} 帧）</summary>
                      <pre>{split.evidence}</pre>
                    </details>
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
              <VchatToolCard
                key={item.key}
                call={item.call}
                result={item.result}
                meta={toolMeta[item.call.id]}
                expanded={Boolean(expanded[item.key])}
                answered={Boolean(answeredCalls[item.key])}
                running={running}
                onToggle={() => setExpanded((previous) => ({ ...previous, [item.key]: !previous[item.key] }))}
                onAsk={send}
                onAnswered={() => setAnsweredCalls((previous) => ({ ...previous, [item.key]: true }))}
              />
            );
          })
        )}

        {running && (
          <div className="agent-running" role="status">
            <Loader2 size={14} className="agent-spin" />
            <span>
              执行中 · 已用 <span className="tabular-nums">{formatDuration(elapsedMs)}</span> · 视频要先抽帧，首轮会慢一些
            </span>
          </div>
        )}
      </div>

      <footer className="agent-composer">
        <textarea
          ref={inputRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="针对这段视频提问，例如：先复述你看到的画面，再说说你的理解"
          aria-label="给视频反推 Agent 的消息"
          rows={2}
          maxLength={16 * 1024}
          disabled={running}
        />
        <div className="agent-composer-actions">
          <button
            type="button"
            className="agent-attach-btn"
            aria-label="附加或更换视频"
            title={video ? '更换视频' : '附加视频（原始字节直传本机 media）'}
            disabled={running || uploading}
            onClick={() => fileRef.current?.click()}
          >
            <Video size={14} />
          </button>
          <span className="vchat-attach-state">
            {video ? `${videoLabel || '已附带视频'}${videoSent ? ' · 已发送' : ' · 待发送'}` : '未附带视频'}
          </span>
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
              aria-label="发送给视频反推 Agent"
            >
              <ArrowUp size={15} />
            </button>
          )}
        </div>
      </footer>
    </aside>
  );
}
