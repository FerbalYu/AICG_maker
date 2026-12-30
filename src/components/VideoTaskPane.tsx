import { useEffect, useRef, useState, type FormEvent } from 'react';
import { API_BASE_URL, assetPosterUrl, getVideoTask, getVideoTasks, refreshGeneration, retryVideoTask, type VideoTask, type VideoTaskList } from '../api';
import { videoTaskFailureStageLabel, videoTaskStageLabel } from '../../shared/video-tasks';

const mediaUrl = (url: string) => `${API_BASE_URL}${url}`;
const statusLabel = (task: VideoTask) => task.status === 'failed' ? '需处理' : task.status === 'processing' ? (task.stalled ? '可能中断' : '进行中') : '已完成';
function time(value: string | null) {
  if (!value) return '—';
  return new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`).toLocaleString('zh-CN', { hour12: false });
}
function elapsed(value: string) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`).getTime()) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}
const modeLabel = (mode: string) => mode === 'edit' ? '视频编辑' : '视频生成';

/**
 * 「普通视频」这一栏：画廊里每一条视频生成/编辑任务的状态。
 * 做三件事——让你看见它、让失败在上游提交之前的任务原地重提、
 * 让还带着上游任务号的失败用那个任务号再问一次（不重复提交、不重复计费）。
 */
export function VideoTaskPane({ selectedId, onSelect, onOpenGeneration }: {
  selectedId: number | null;
  onSelect(id: number): void;
  /** 回到画廊打开同一条记录：连续同一原因失败时，改提示词比重提划算。 */
  onOpenGeneration?(id: number): void;
}) {
  const [data, setData] = useState<VideoTaskList | null>(null);
  const [selected, setSelected] = useState<VideoTask | null>(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('all');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retryingAttemptId, setRetryingAttemptId] = useState<number | null>(null);
  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
  // 同步的重入闸：`busy` 是渲染期状态，同一帧里的第二次点击还看得见旧值，
  // 而重提一次就是一次真实提交，不能靠 React 的批处理去挡。
  const busyRef = useRef(false);
  useEffect(() => { setSelected(null); setRetryingAttemptId(null); setActionMessage(''); setActionError(''); }, [selectedId]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    setDetailError('');
    const poll = async () => {
      const [list, detail] = await Promise.allSettled([
        getVideoTasks({ page, status, query }),
        selectedId ? getVideoTask(selectedId) : Promise.resolve(null),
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

  /** 只拿已保存的任务号问一次上游：不提交新任务、不重复计费。 */
  const recheckUpstream = async () => {
    if (!selected?.canRecheck || busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setActionError(''); setActionMessage('');
    try {
      const result = await refreshGeneration(selected.id, false);
      const state = String(result.status || '');
      setActionMessage(state === 'completed'
        ? '上游视频已取回，任务完成。'
        : state === 'failed'
          ? `上游确认失败：${result.error_message || '原因未提供'}`
          : '上游仍在生成；本机已重新接上轮询，会自动更新。');
      setRevision(value => value + 1);
    } catch (failure) { setActionError(failure instanceof Error ? failure.message : '复查失败，请等网络恢复后再试'); }
    finally { busyRef.current = false; setBusy(false); }
  };
  /**
   * 对可重试的失败版本开放：服务端用选中版本保存的原稿与参数原地重跑一遍，
   * 版本号不变，上一次的失败原因被这次重试替换。按钮在服务端确认受理之前保持禁用，
   * 避免连点提交两次。
   */
  const retrySubmission = async (attemptId: number) => {
    if (!selected || !selected.attempts.find(attempt => attempt.id === attemptId)?.canRetry || busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setRetryingAttemptId(attemptId); setActionError(''); setActionMessage('');
    try {
      const result = await retryVideoTask(selected.id, attemptId);
      setActionMessage(result.message || '已按这个版本重新提交；进度会自动更新。');
      setRevision(value => value + 1);
    } catch (failure) { setActionError(failure instanceof Error ? failure.message : '重新提交失败，请稍后再试'); }
    finally { busyRef.current = false; setBusy(false); setRetryingAttemptId(null); }
  };
  const search = (event: FormEvent) => { event.preventDefault(); setPage(1); setQuery(draft.trim()); };
  const task = selected;
  const videos = task?.assets.filter(asset => asset.kind === 'video' && asset.url) || [];
  const images = task?.assets.filter(asset => asset.kind === 'image' && asset.url) || [];
  const pendingTaskId = task?.assets.find(asset => asset.kind === 'video' && asset.requestId && asset.status !== 'ready')?.requestId || null;
  const readyTaskId = task?.assets.find(asset => asset.kind === 'video' && asset.requestId)?.requestId || null;
  return <>
    <div className="ct-pane-bar">
      <span className="ct-refresh">{error ? '更新中断 · 正在重新连接' : `每 4 秒自动更新${refreshedAt ? ` · ${time(refreshedAt).split(' ').at(-1)}` : ''}`}</span>
      <button type="button" className="ghost-btn" onClick={() => setRevision(value => value + 1)}>刷新进度</button>
    </div>
    <nav className="ct-filters" aria-label="普通视频任务状态筛选">
      {(['all', 'processing', 'failed', 'completed'] as const).map(value => <button type="button" key={value} aria-pressed={status === value} className={status === value ? 'active' : ''} onClick={() => { setStatus(value); setPage(1); }}>
        {({ all: '全部任务', processing: '进行中', failed: '需处理', completed: '已完成' })[value]}<b>{data ? data.summary[value === 'all' ? 'total' : value] : '—'}</b>
      </button>)}
    </nav>
    <div className="ct-workspace">
      <section className="ct-list-panel" aria-label="普通视频任务列表">
        <form className="ct-search" onSubmit={search}><label htmlFor="vt-query">查找任务</label><div><input id="vt-query" type="search" value={draft} onChange={event => setDraft(event.target.value)} placeholder="任务编号或提示词关键词" /><button type="submit" className="ghost-btn">查找</button></div></form>
        {error && <div role="alert" className="ct-error">{error}。{data ? '保留上次结果，正在自动重连。' : '正在重连，也可以点击刷新进度。'}</div>}
        <div className="ct-list" aria-busy={loading}>
          {loading && !data ? <p className="ct-empty">正在读取后台任务…</p> : !data?.items.length && !error ? <div className="ct-empty"><h3>{query || status !== 'all' ? '没有匹配的任务' : '暂无普通视频任务'}</h3><p>{query || status !== 'all' ? '换一个编号、关键词或状态再查找。' : '从底栏生成视频后，会在这里显示生成、下载与失败原因。长视频按任务管理，去「长视频」页查看。'}</p>{(query || status !== 'all') && <button type="button" className="ghost-btn" onClick={() => { setQuery(''); setDraft(''); setStatus('all'); setPage(1); }}>清除筛选</button>}</div> : data?.items.map(item => <button type="button" key={item.id} className={`ct-row${selectedId === item.id ? ' selected' : ''}`} aria-pressed={selectedId === item.id} aria-label={`查看视频任务 #${item.id}`} onClick={() => onSelect(item.id)}>
            <div className="ct-row-heading"><strong>#{item.id}{item.mode === 'edit' && <span className="ct-badge mode">编辑</span>}</strong><span className={`ct-badge ${item.status === 'processing' && item.stalled ? 'attention' : item.status}`}>{statusLabel(item)}</span></div>
            <div className="ct-row-stage">{videoTaskStageLabel(item)}{item.videoCount > 1 ? ` · ${item.videoCount} 条视频` : ''}</div>
            {item.title && <p className="ct-row-title">{item.title}</p>}
            {item.error && <p className="ct-row-error">{item.error}</p>}
            <small>更新于 {time(item.updatedAt)}</small>
          </button>)}
        </div>
        {data && <footer className="ct-pagination"><span>第 {page} 页 · 共 {data.pagination.total} 条</span><div><button type="button" className="ghost-btn" disabled={page === 1} onClick={() => setPage(value => value - 1)}>上一页</button><button type="button" className="ghost-btn" disabled={!data.pagination.hasMore} onClick={() => setPage(value => value + 1)}>下一页</button></div></footer>}
      </section>
      <section className="ct-detail" aria-label="普通视频任务详情">
        {detailError && <div role="alert" className="ct-error">{detailError}。正在重新读取；也可从左侧选择其他任务。</div>}
        {!task ? <div className="ct-empty"><h2>{selectedId ? `${detailError ? '暂时无法读取' : '正在读取'} #${selectedId}` : '选择一条任务'}</h2><p>查看这条视频的提交状态、上游与失败原因；卡住时可以用任务号问一次上游，提交之前就失败的任务可以直接重提。</p></div> : <>
          <header className="ct-detail-header">
            <div><div className="ct-eyebrow">{modeLabel(task.mode)}</div><h2>#{task.id}</h2><p>创建于 {time(task.createdAt)} · 更新于 {time(task.updatedAt)}</p></div>
            <span className={`ct-badge ${task.status === 'processing' && task.stalled ? 'attention' : task.status}`}>{statusLabel(task)}</span>
          </header>
          <div className="ct-stage-heading" role="status"><strong>{videoTaskStageLabel(task)}</strong>{task.status === 'processing' && <span>已过去 {elapsed(task.attempts.at(-1)?.createdAt || task.createdAt)}</span>}</div>
          {task.title && <p className="ct-prompt">{task.title}</p>}
          {task.status === 'failed' && <div role="alert" className="ct-error">
            <strong>本次失败原因{task.attemptCount > 1 ? `（第 ${task.attemptCount} 次提交）` : ''}</strong>
            <p>{task.error || '上游没有给出原因'}</p>
            <span>失败位置：{videoTaskFailureStageLabel(task.failureStage)}</span><br />
            <span>{task.canRecheck ? '上游任务号还在：可以先点「重新检查上游」问一次，能接上就不用重新花钱生成。' : task.canRetry ? '在下方版本记录中点击对应版本的「重试这个版本」。' : task.active ? '本机还在处理这条任务，结束后再决定要不要重提。' : '这次失败卡在提交途中，连上游有没有受理都不知道；先核对上游任务记录再决定要不要重提。'}{task.errorCode ? ` · ${task.errorCode}` : ''}</span>
          </div>}
          {task.status === 'processing' && task.stalled && <div className="ct-notice">这条任务停在进行中，但本机三分钟以上没有更新，轮询可能已经断了。点「重新检查上游」用任务号问一次即可。</div>}
          {task.status === 'failed' && !task.canRecheck && task.repeatFailureCount >= 2 && onOpenGeneration && <div className="ct-resume">
            <div className="ct-resume-actions"><button type="button" className="ghost-btn" onClick={() => onOpenGeneration(task.id)}>回画廊改提示词</button></div>
            <p>{task.retryReason}</p>
          </div>}
          {task.status !== 'completed' && (task.canRecheck || (task.status === 'processing' && task.stalled)) && <div className="ct-resume">
            <div className="ct-resume-actions">
              <button type="button" className="ct-primary" disabled={!task.canRecheck || busy} onClick={() => void recheckUpstream()}>{busy ? '正在复查…' : '重新检查上游'}</button>
            </div>
            <p>{task.recheckReason}</p>
          </div>}
          {actionMessage && <p className="ct-success" role="status">{actionMessage}</p>}{actionError && <p className="ct-error" role="alert">{actionError}</p>}
          {task.attemptCount > 0 && <details className="ct-history" open>
            <summary>版本记录（共 {task.attemptCount} 个版本{task.repeatFailureCount >= 2 ? `，最近 ${task.repeatFailureCount} 次是同一个原因` : ''}）</summary>
            <ol className="ct-attempts">
              {task.attempts.map((attempt, index) => <li key={attempt.id} className={attempt.status}>
                <strong>版本 {index + 1}</strong>
                <small>{time(attempt.createdAt)}</small>
                <span>{attempt.status === 'ready' ? '视频已保存' : attempt.status === 'pending' ? '还在进行中' : videoTaskFailureStageLabel(attempt.stage)}</span>
                {attempt.error && <p>{attempt.error}</p>}
                {attempt.status === 'failed' && <button type="button" className="ghost-btn ct-attempt-retry" disabled={!attempt.canRetry || busy} title={attempt.retryReason} onClick={() => void retrySubmission(attempt.id)}>{retryingAttemptId === attempt.id ? '正在重试…' : '重试这个版本'}</button>}
                {attempt.status === 'failed' && !attempt.canRetry && <p>{attempt.retryReason}</p>}
              </li>)}
            </ol>
            <p>点击对应版本的「重试这个版本」，按该版本保存的提示词和参数原地重跑；版本号不变，上次的失败原因会被这次结果替换。</p>
          </details>}
          <dl className="ct-meta">
            <dt>模式</dt><dd>{modeLabel(task.mode)}</dd>
            <dt>规格</dt><dd>{[task.duration ? `${task.duration} 秒` : null, task.resolution, task.aspectRatio].filter(Boolean).join(' · ') || '—'}</dd>
            <dt>提示词</dt><dd>列表只保留前 180 字摘要；完整提示词在画廊那条记录里。</dd>
            {task.upstream && <><dt>上游</dt><dd>{[task.upstream.provider, task.upstream.model].filter(Boolean).join(' · ') || '—'}{task.upstream.baseUrl ? <><br /><small className="ct-muted">{task.upstream.baseUrl}</small></> : null}</dd></>}
            <dt>上游任务号</dt><dd>{pendingTaskId ? pendingTaskId : readyTaskId ? `${readyTaskId}（属于已完成的视频）` : '未保存'}</dd>
          </dl>
          <section className="ct-results" aria-label="已保存素材">
            <h3>已保存素材 <span>{task.assets.filter(asset => asset.url).length} 个{task.failedCount ? ` · ${task.failedCount} 个失败` : ''}</span></h3>
            {videos.length || images.length ? <div className="ct-asset-grid">
              {videos.map(asset => <figure key={asset.id}><video controls preload="metadata" poster={assetPosterUrl(asset.id)} src={mediaUrl(asset.url!)} aria-label={`任务 ${task.id} 视频`} /><figcaption><span>视频 {asset.id}</span><a href={mediaUrl(asset.url!)} target="_blank" rel="noreferrer">打开 ↗</a></figcaption></figure>)}
              {images.map(asset => <figure key={asset.id}><a href={mediaUrl(asset.url!)} target="_blank" rel="noreferrer"><img loading="lazy" src={mediaUrl(asset.url!)} alt={`任务 ${task.id} 图片 ${asset.id}`} /></a><figcaption><span>图片 {asset.id}</span><a href={mediaUrl(asset.url!)} target="_blank" rel="noreferrer">打开 ↗</a></figcaption></figure>)}
            </div> : <p className="ct-muted">这条任务还没有已保存的素材。</p>}
            <p className="ct-muted">要改提示词或参数请回画廊找到 #{task.id} 这条记录：参数和参考素材都在那儿，改完再提交。</p>
          </section>
        </>}
      </section>
    </div>
  </>;
}
