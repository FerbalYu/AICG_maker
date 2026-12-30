import { useEffect, useState, type FormEvent } from 'react';
import { API_BASE_URL, assetPosterUrl, continueCharacterTurnaround, getCharacterVideoTask, getCharacterVideoTasks, recheckCharacterTurnaround, regenerateCharacterTurnaround, reselectCharacterTurnaround, type CharacterVideoTask, type CharacterVideoTaskList } from '../api';
import { CHARACTER_VIDEO_STEPS } from '../../shared/character-video-tasks';

const stageLabel = (stage: string) => CHARACTER_VIDEO_STEPS.find(step => step.key === stage)?.label || (stage === 'completed' ? '处理完成' : '等待处理');
const statusLabel = (task: CharacterVideoTask) => task.status === 'failed' ? '需处理' : task.status === 'processing' ? '进行中' : task.attachOk === 0 ? '待确认' : '已完成';
const mediaUrl = (url: string) => `${API_BASE_URL}${url}`;
function time(value: string | null) {
  if (!value) return '—';
  return new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`).toLocaleString('zh-CN', { hour12: false });
}
function elapsed(value: string) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}
/** 上游已经给出终态的错误码：再说「可能还在正常生成」会误导用户一直点复查。 */
const UPSTREAM_CONFIRMED = new Set([
  'AUTODL_TASK_CANCELLED', 'AUTODL_WORKFLOW_FAILED', 'AUTODL_TASK_STATUS_UNRECOGNIZED',
  'MINIMAX_TASK_CANCELLED', 'MINIMAX_TASK_FAILED', 'APIAW_TASK_FAILED',
]);
/**
 * 失败原因下面那句话必须跟错误码一致：断线要劝复查，上游已取消/已失败则只能重新生成。
 * #750 的取消任务曾经套着「上游可能还在正常生成」的通用提示，用户只能反复点复查。
 */
function failureHint(task: CharacterVideoTask) {
  if (task.errorCode === 'CHARACTER_VIDEO_BLACK') return '重新生成会在原任务上替换原视频与候选帧，并产生新的上游费用。';
  if (task.errorCode === 'AUTODL_TASK_CANCELLED') return '上游已确认这条视频任务被取消，没有结果可以接回，需要重新生成视频。';
  if (task.errorCode === 'AUTODL_TASK_STATUS_UNRECOGNIZED') return '上游返回了无法识别的任务状态，本机已停止轮询。请到供应商后台核对这条任务，再决定是否重新生成。';
  if (task.errorCode && UPSTREAM_CONFIRMED.has(task.errorCode)) return '上游已确认这条视频任务失败，没有结果可以接回，需要重新生成视频。';
  return task.canRecheck ? '这类错误通常只是本机与上游之间断线，上游那条视频可能还在正常生成。点「重新检查任务进程」用已保存的任务号问一次即可接上，不会重复提交或计费。' : '已下载的视频和已有素材保留。';
}

/** 「三视图任务」这一栏：视频素材三视图的生成、选帧、拼图与回填进度。 */
export function TurnaroundTaskPane({ selectedId, onSelect }: { selectedId: number | null; onSelect(id: number): void }) {
  const [data, setData] = useState<CharacterVideoTaskList | null>(null);
  const [selected, setSelected] = useState<CharacterVideoTask | null>(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('all');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
  useEffect(() => { setSelected(null); setActionMessage(''); setActionError(''); }, [selectedId]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    setDetailError('');
    const poll = async () => {
      const [list, detail] = await Promise.allSettled([
        getCharacterVideoTasks({ page, status, query }),
        selectedId ? getCharacterVideoTask(selectedId) : Promise.resolve(null),
      ]);
      if (!alive) return;
      if (list.status === 'fulfilled') { setData(list.value); setError(''); setRefreshedAt(new Date().toISOString()); }
      else setError(list.reason instanceof Error ? list.reason.message : '任务列表暂时无法更新');
      if (detail.status === 'fulfilled') { setSelected(detail.value); setDetailError(''); }
      else setDetailError(detail.reason instanceof Error ? detail.reason.message : '任务详情暂时无法更新');
      setLoading(false);
      timer = setTimeout(() => void poll(), 4000);
    };
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [page, status, query, selectedId, revision]);

  const resume = async () => {
    if (!selected?.canResume || busy) return;
    setBusy(true); setActionError(''); setActionMessage('');
    try {
      await continueCharacterTurnaround(selected.profileId, selected.id);
      setActionMessage(`已继续 #${selected.id}，任务将在后台运行。`);
      setRevision(value => value + 1);
    } catch (failure) { setActionError(failure instanceof Error ? failure.message : '续跑失败，请刷新后重试'); }
    finally { setBusy(false); }
  };
  const recheck = async () => {
    if (!selected?.canRecheck || busy) return;
    setBusy(true); setActionError(''); setActionMessage('');
    try {
      const result = await recheckCharacterTurnaround(selected.profileId, selected.id);
      setActionMessage(result.message);
      setRevision(value => value + 1);
    } catch (failure) { setActionError(failure instanceof Error ? failure.message : '复查失败，请等网络恢复后再试'); }
    finally { setBusy(false); }
  };
  /** 原任务号上重新生成视频：沿用原引擎与当前人物资料，替换上次尝试的原视频与衍生素材，不新增任务号。 */
  const regenerate = async () => {
    if (!selected?.canRegenerate || busy) return;
    setBusy(true); setActionError(''); setActionMessage('');
    try {
      await regenerateCharacterTurnaround(selected.profileId, selected.id);
      setActionMessage(`已在 #${selected.id} 上重新生成视频，任务将在后台运行。`);
      setRevision(value => value + 1);
    } catch (failure) { setActionError(failure instanceof Error ? failure.message : '重新生成视频失败，请稍后重试'); }
    finally { setBusy(false); }
  };
  /**
   * 同一人物允许多条视频三视图并存，只有任务号最大的那条会自动回填参考图；
   * 其余任务的结果留在这里，用「重新选帧」采用它，不再花一次视频费用。
   */
  const reselect = async () => {
    if (!selected || selected.status !== 'completed' || busy) return;
    setBusy(true); setActionError(''); setActionMessage('');
    try {
      await reselectCharacterTurnaround(selected.profileId, selected.id);
      setActionMessage(`已用 #${selected.id} 的原视频重新选帧，不会重新生成视频。`);
      setRevision(value => value + 1);
    } catch (failure) { setActionError(failure instanceof Error ? failure.message : '重新选帧失败，请刷新后重试'); }
    finally { setBusy(false); }
  };
  const search = (event: FormEvent) => { event.preventDefault(); setPage(1); setQuery(draft.trim()); };
  const task = selected;
  const video = task?.assets.find(asset => asset.kind === 'video');
  const sheet = task?.assets.find(asset => asset.role === 'four_view_sheet' && asset.url);
  const frames = task?.assets.filter(asset => ['closeup_frame', 'front_frame', 'side_frame', 'back_frame'].includes(asset.role || '') && asset.url) || [];
  const candidates = task?.assets.filter(asset => asset.role?.startsWith('candidate_frame_') && asset.url) || [];
  const audio = task?.assets.filter(asset => asset.kind === 'audio' && asset.url) || [];
  const viewName: Record<string, string> = { closeup_frame: '近景', front_frame: '正面', side_frame: '侧面', back_frame: '背面' };
  const regeneratePrimary = Boolean(task?.canRegenerate && (task.videoBlack || (!task.canResume && !task.canRecheck)));
  return <>
    <div className="ct-pane-bar">
      <span className="ct-refresh">{error ? '更新中断 · 正在重新连接' : `每 4 秒自动更新${refreshedAt ? ` · ${time(refreshedAt).split(' ').at(-1)}` : ''}`}</span>
      <button type="button" className="ghost-btn" onClick={() => setRevision(value => value + 1)}>刷新进度</button>
    </div>
    <nav className="ct-filters" aria-label="三视图任务状态筛选">
      {(['all', 'processing', 'failed', 'completed'] as const).map(value => <button type="button" key={value} aria-pressed={status === value} className={status === value ? 'active' : ''} onClick={() => { setStatus(value); setPage(1); }}>
        {({ all: '全部任务', processing: '进行中', failed: '需处理', completed: '已完成' })[value]}<b>{data ? data.summary[value === 'all' ? 'total' : value] : '—'}</b>
      </button>)}
    </nav>
    <div className="ct-workspace">
      <section className="ct-list-panel" aria-label="三视图任务列表">
        <form className="ct-search" onSubmit={search}><label htmlFor="ct-query">查找任务</label><div><input id="ct-query" type="search" value={draft} onChange={event => setDraft(event.target.value)} placeholder="任务编号或人物名" /><button type="submit" className="ghost-btn">查找</button></div></form>
        {error && <div role="alert" className="ct-error">{error}。{data ? '保留上次结果，正在自动重连。' : '正在重连，也可以点击刷新进度。'}</div>}
        <div className="ct-list" aria-busy={loading}>
          {loading && !data ? <p className="ct-empty">正在读取后台任务…</p> : !data?.items.length && !error ? <div className="ct-empty"><h3>{query || status !== 'all' ? '没有匹配的任务' : '暂无视频三视图任务'}</h3><p>{query || status !== 'all' ? '换一个编号、人物名或状态再查找。' : '从人物库创建视频素材三视图后，会在这里显示生成与后处理进度。'}</p>{(query || status !== 'all') && <button type="button" className="ghost-btn" onClick={() => { setQuery(''); setDraft(''); setStatus('all'); setPage(1); }}>清除筛选</button>}</div> : data?.items.map(item => <button type="button" key={item.id} className={`ct-row${selectedId === item.id ? ' selected' : ''}`} aria-pressed={selectedId === item.id} aria-label={`查看任务 #${item.id} ${item.profileName}`} onClick={() => onSelect(item.id)}>
            <div className="ct-row-heading"><strong>#{item.id} <span>{item.profileName}</span></strong><span className={`ct-badge ${item.attachOk === 0 ? 'attention' : item.status}`}>{statusLabel(item)}</span></div>
            <div className="ct-row-stage">{item.status === 'failed' ? '停在 ' : ''}{stageLabel(item.stage)}{item.stageInferred ? ' · 按已有成果推断' : ''}</div>
            {item.error && <p className="ct-row-error">{item.error}</p>}
            <small>更新于 {time(item.updatedAt)}</small>
          </button>)}
        </div>
        {data && <footer className="ct-pagination"><span>第 {page} 页 · 共 {data.pagination.total} 条</span><div><button type="button" className="ghost-btn" disabled={page === 1} onClick={() => setPage(value => value - 1)}>上一页</button><button type="button" className="ghost-btn" disabled={!data.pagination.hasMore} onClick={() => setPage(value => value + 1)}>下一页</button></div></footer>}
      </section>
      <section className="ct-detail" aria-label="三视图任务详情">
        {detailError && <div role="alert" className="ct-error">{detailError}。正在重新读取；也可从左侧选择其他任务。</div>}
        {!task ? <div className="ct-empty"><h2>{selectedId ? `${detailError ? '暂时无法读取' : '正在读取'} #${selectedId}` : '选择一条任务'}</h2><p>查看每个步骤、原视频和已保存成果，失败时可续跑同一任务。</p></div> : <>
          <header className="ct-detail-header"><div><div className="ct-eyebrow">视频素材三视图</div><h2>#{task.id} <span>{task.profileName}</span></h2><p>创建于 {time(task.createdAt)}</p></div><span className={`ct-badge ${task.attachOk === 0 ? 'attention' : task.status}`}>{statusLabel(task)}</span></header>
          <div className="ct-stage-heading" role="status"><strong>{task.status === 'failed' ? '已暂停：' : ''}{stageLabel(task.stage)}</strong>{task.status === 'processing' && task.stageSince && <span>当前步骤已进行 {elapsed(task.stageSince)}</span>}</div>
          {task.stageInferred && <p className="ct-muted">未记录可定位的具体失败步骤；下面按已保存成果推断，供恢复时参考。</p>}
          <ol className="ct-steps" aria-label="处理步骤">{task.steps.map((step, index) => <li key={step.key} className={step.state}><span className="ct-step-number">{step.state === 'done' ? '✓' : index + 1}</span><div><strong>{step.label}</strong><small>{({ done: '已完成', current: '正在处理', pending: '等待前序步骤', failed: '失败', skipped: '无音轨，保留原声音', attention: '结果未回填，请确认' })[step.state]}</small></div></li>)}</ol>
          {task.error && <div role="alert" className="ct-error"><strong>本次失败原因</strong><p>{task.error}</p><span>{failureHint(task)}</span></div>}
          {task.status === 'completed' && <div className={task.attachOk === 0 ? 'ct-notice' : 'ct-success'}>{task.attachMessage || '任务处理完成，结果已保存。'}</div>}
          {task.status === 'completed' && video?.url && <div className="ct-resume"><button type="button" className="ct-primary" disabled={busy} onClick={() => void reselect()}>{busy ? '正在提交…' : '用这条任务重新选帧'}</button><p>复用已下载的原视频重跑选帧拼图，不会重新生成视频；采用后它会覆盖人物当前参考图。</p></div>}
          {task.status !== 'completed' && <div className="ct-resume">
            <div className="ct-resume-actions">
              {!task.videoBlack && (task.canRecheck
                ? <><button type="button" className="ct-primary" disabled={busy} onClick={() => void recheck()}>{busy ? '正在复查…' : '重新检查任务进程'}</button><button type="button" className="ghost-btn" disabled={!task.canResume || busy} onClick={() => void resume()}>续跑原任务</button></>
                : <button type="button" className={regeneratePrimary ? 'ghost-btn' : 'ct-primary'} disabled={!task.canResume || busy} onClick={() => void resume()}>{busy ? '正在提交…' : task.active ? '正在后台处理' : '续跑原任务'}</button>)}
              {task.status === 'failed' && <button type="button" className={regeneratePrimary ? 'ct-primary' : 'ghost-btn'} disabled={!task.canRegenerate || busy} title={task.regenerateReason} onClick={() => void regenerate()}>{busy ? '正在提交…' : '重新生成视频'}</button>}
            </div>
            <p>{!task.videoBlack && (task.canRecheck ? task.recheckReason : task.resumeReason)}{!task.videoBlack && task.status === 'failed' && <br />}{task.status === 'failed' && task.regenerateReason}</p>
          </div>}
          {actionMessage && <p className="ct-success" role="status">{actionMessage}</p>}{actionError && <p className="ct-error" role="alert">{actionError}</p>}
          {task.lastError && task.lastError !== task.error && <details className="ct-history"><summary>上次失败信息 · {time(task.lastErrorAt)}</summary><p>{task.lastError}</p></details>}
          <section className="ct-results" aria-label="已保存素材"><h3>已保存成果 <span>{task.assets.filter(asset => asset.url).length} 个</span></h3>
            {video?.url ? <div className="ct-video"><video key={video.id} controls preload="metadata" poster={assetPosterUrl(video.id)} src={mediaUrl(video.url)} aria-label={`任务 ${task.id} 原视频`} /><div><strong>原视频已下载</strong><p>{task.videoBlack ? '画面全黑，无法用于选帧拼图。' : '后处理可复用此视频。'}</p><a href={mediaUrl(video.url)} target="_blank" rel="noreferrer">打开原视频 ↗</a></div></div> : <p className="ct-muted">原视频尚未下载完成。</p>}
            {sheet && <figure className="ct-sheet"><a href={mediaUrl(sheet.url!)} target="_blank" rel="noreferrer"><img src={mediaUrl(sheet.url!)} alt={`${task.profileName} 视频拼图`} /></a><figcaption>视频拼图 · 点击查看原图</figcaption></figure>}
            {!!frames.length && <div className="ct-frame-grid">{frames.map(frame => <figure key={frame.id}><a href={mediaUrl(frame.url!)} target="_blank" rel="noreferrer"><img loading="lazy" src={mediaUrl(frame.url!)} alt={`${task.profileName} ${viewName[frame.role!]}`} /></a><figcaption>{viewName[frame.role!]}</figcaption></figure>)}</div>}
            {!!audio.length && <div className="ct-audio">{audio.map(asset => <label key={asset.id}><span>{asset.role === 'dialogue_audio' ? '近景声音' : '完整音轨'}</span><audio controls preload="none" src={mediaUrl(asset.url!)} /></label>)}</div>}
            {!!candidates.length && <details className="ct-candidates"><summary>查看候选帧（{candidates.length} 张）</summary><div className="ct-frame-grid">{candidates.map((frame, index) => <figure key={frame.id}><a href={mediaUrl(frame.url!)} target="_blank" rel="noreferrer"><img loading="lazy" src={mediaUrl(frame.url!)} alt={`候选帧 ${index + 1}`} /></a><figcaption>候选 {index + 1}</figcaption></figure>)}</div></details>}
          </section>
          {video?.requestId && <details className="ct-history"><summary>任务信息</summary><dl><dt>上游任务号</dt><dd>{video.requestId}</dd><dt>最近更新</dt><dd>{time(task.updatedAt)}</dd></dl></details>}
        </>}
      </section>
    </div>
  </>;
}
