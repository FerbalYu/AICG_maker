import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  checkHealth,
  cleanupStorage,
  getGeneration,
  getGenerations,
  getStorageStats,
  refreshGeneration,
  type GenerationResponse,
  type GenerationStatus,
  type GenerationType,
  type HealthResponse,
  type StorageStats,
} from './api';
import { Composer } from './components/Composer';
import { AgentPanel } from './components/AgentPanel';
import { VideoChatPanel } from './components/VideoChatPanel';
import { DetailView } from './components/DetailView';
import { Gallery } from './components/Gallery';
import { SettingsView } from './components/SettingsView';
import { LongVideoView } from './components/LongVideoView';
import { MvView } from './components/MvView';
import { CharactersView } from './components/CharactersView';
import { NarrativeVideoView } from './components/NarrativeVideoView';
import { KeyframePickerView } from './components/KeyframePickerView';
import { ChatMonitorPanel } from './components/ChatMonitorPanel';
import { TasksView } from './components/TasksView';
import { notify, reportFailure } from './notifications';
import './App.css';

type TypeFilter = GenerationType | 'all';
type StatusFilter = GenerationStatus | 'all';
type AppView = 'gallery' | 'settings' | 'long-video' | 'narrative-video' | 'characters' | 'tasks' | 'mv' | 'keyframes';
const viewFromHash = (): AppView => window.location.hash.startsWith('#/tasks') ? 'tasks' : window.location.hash.startsWith('#/long-video') ? 'long-video' : window.location.hash.startsWith('#/narrative-video') ? 'narrative-video' : window.location.hash.startsWith('#/characters') ? 'characters' : window.location.hash.startsWith('#/mv') ? 'mv' : window.location.hash.startsWith('#/keyframes') ? 'keyframes' : 'gallery';

function parseMeta(raw?: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function optimizeWarnings(items: GenerationResponse[]) {
  return items
    .map((item) => ({
      key: `${item.id}`,
      text: parseMeta(item.meta_json).optimize_warning,
    }))
    .filter((entry): entry is { key: string; text: string } => typeof entry.text === 'string' && entry.text.length > 0);
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/**
 * Cheap render-relevant fingerprint. Polling returns brand-new objects every tick;
 * replacing state on an unchanged payload is what made the detail inspector's
 * props churn. `updated_at` covers generation-level writes, the asset tail covers
 * asset-level writes (`fulfillAssetFromRemote` never touches the generation row).
 */
function generationFingerprint(item: GenerationResponse) {
  const assets = (item.assets || [])
    .map(
      (asset) =>
        `${asset.id}:${asset.status}:${asset.progress ?? ''}:${asset.phase ?? ''}:${
          asset.result_url ?? ''
        }:${asset.error_message ?? ''}:${asset.duration_sec ?? ''}`,
    )
    .join('|');
  return [
    item.updated_at ?? '',
    item.status,
    item.progress ?? '',
    item.phase ?? '',
    item.request_id ?? '',
    item.error_message ?? '',
    item.error_code ?? '',
    item.error_retryable ? 1 : 0,
    item.archived_at ?? '',
    item.cover_url ?? '',
    item.asset_count ?? '',
    // List responses arrive without inline reference media; mark the payload so a
    // hydrated record is never deduped against — and reverted to — its slim twin.
    isPayloadHydrated(item) ? 'full' : 'slim',
    assets,
  ].join('\u0001');
}

/**
 * True once a record carries the detail-only payload (inline reference media).
 * The server marks slim readings explicitly, so prefer that marker: an image record
 * can legitimately hydrate with inline `meta_json` while every asset `input_json` is
 * null, and the per-asset heuristic would misjudge it as slim.
 */
function isPayloadHydrated(item: GenerationResponse) {
  if (item.payload) return item.payload !== 'slim';
  return Boolean(item.meta_json && (item.assets || []).some((asset) => asset.input_json));
}

/**
 * List and poll responses are slim, but a record the user has opened is hydrated with
 * its inline reference media so it can be replayed. A poll that lands afterwards must
 * not strip that media back out, so carry the hydrated fields across.
 */
function keepHydratedPayload(
  previous: GenerationResponse,
  next: GenerationResponse,
): GenerationResponse {
  if (next.payload !== 'slim' || !isPayloadHydrated(previous)) return next;
  const previousAssets = new Map((previous.assets || []).map((asset) => [asset.id, asset]));
  return {
    ...next,
    meta_json: previous.meta_json,
    assets: (next.assets || []).map((asset) => {
      const carried = previousAssets.get(asset.id)?.input_json;
      return carried ? { ...asset, input_json: carried } : asset;
    }),
  };
}

function App() {
  const [view, setView] = useState<AppView>(viewFromHash);
  useEffect(() => {
    const navigate = () => setView(viewFromHash());
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  const [items, setItems] = useState<GenerationResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const [queryDraft, setQueryDraft] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [videoChatOpen, setVideoChatOpen] = useState(false);
  const seenWarnings = useRef<Set<string> | null>(null);
  // 后端掉线只在“由好变坏”时报一次；每 30 秒一次的探活不该反复弹同一个错误。
  const backendOnline = useRef(true);

  const checkBackendHealth = useCallback(async (force = false) => {
    try {
      const next = await checkHealth(force);
      setHealth(next);
      if (!backendOnline.current) {
        backendOnline.current = true;
        // 恢复后把常驻的掉线通知撤掉，否则它要一直留到用户手动关闭。
        notify.destroy('app:backend');
      }
    } catch (err) {
      setHealth(null);
      if (backendOnline.current) {
        backendOnline.current = false;
        reportFailure(err, {
          key: 'app:backend',
          action: '连接本地服务',
          description:
            err instanceof Error && err.message
              ? `${err.message}（后端可能没启动：npm run dev:server）`
              : '本地服务不可用，请确认后端已启动（npm run dev:server）。',
        });
      }
    }
  }, []);

  // 通知里的“重试”按钮要能重新调用 load，而 load 本身还在声明中，所以走 ref。
  const loadRef = useRef<(targetPage?: number, append?: boolean) => Promise<void>>(async () => {});

  const load = useCallback(
    async (targetPage = 1, append = false) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const data = await getGenerations({
          page: targetPage,
          pageSize: 20,
          type: typeFilter,
          status: statusFilter,
          query,
          archived: showArchived,
        });
        setItems((previous) => (append ? [...previous, ...data.items] : data.items));
        setPage(data.pagination.page);
        setHasMore(data.pagination.hasMore);
        setTotal(data.pagination.total);
        notify.destroy('app:load');
      } catch (err) {
        reportFailure(err, {
          key: 'app:load',
          action: '加载历史记录',
          btn: { label: '重试', onClick: () => void loadRef.current(targetPage, append) },
        });
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [query, showArchived, statusFilter, typeFilter],
  );

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    void checkBackendHealth(true);
  }, [checkBackendHealth]);

  useEffect(() => {
    void load(1, false);
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => void checkBackendHealth(false), 30_000);
    return () => clearInterval(timer);
  }, [checkBackendHealth]);

  const upsertItem = useCallback((item: GenerationResponse) => {
    setItems((previous) => {
      const index = previous.findIndex((candidate) => candidate.id === item.id);
      if (index < 0) return [item, ...previous];
      const existing = previous[index];

      // A slow response must never overwrite newer state. SQLite timestamps are
      // second-resolution, so equal values are treated as "same write".
      if (existing.updated_at && item.updated_at && item.updated_at < existing.updated_at) {
        return previous;
      }

      // Never un-finish a finished record unless it genuinely gained new assets
      // (that is the append flow, which adds pending slots).
      const gainedAssets = (item.assets?.length || 0) > (existing.assets?.length || 0);
      if (
        (existing.status === 'completed' || existing.status === 'failed') &&
        item.status === 'processing' &&
        !gainedAssets
      ) {
        return previous;
      }

      // Unchanged payload: keep the previous reference so identity-keyed effects
      // and memos downstream stay put instead of re-running every poll.
      if (generationFingerprint(existing) === generationFingerprint(item)) return previous;

      const next = previous.slice();
      next[index] = keepHydratedPayload(existing, item);
      return next;
    });
  }, []);

  const openDetail = useCallback(
    async (id: number) => {
      setSelectedId(id);
      // List responses arrive without the inline reference media (a page of them weighed
      // ~440 MB), so the opened record is re-fetched in full before it can be replayed.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          upsertItem(await getGeneration(id, { includeInline: true }));
          notify.destroy('app:detail');
          return;
        } catch (err) {
          if (attempt === 2) {
            reportFailure(err, {
              key: 'app:detail',
              action: '加载记录详情',
              description:
                err instanceof Error && err.message
                  ? `${err.message}；列表里的记录仍可继续浏览。`
                  : '这条记录读不出来，列表里的记录仍可继续浏览。',
            });
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      }
    },
    [upsertItem],
  );

  const processingIds = useMemo(
    () => items.filter((item) => item.status === 'processing').map((item) => item.id),
    [items],
  );
  const processingKey = processingIds.join(',');

  useEffect(() => {
    if (!processingKey) return;
    const ids = processingKey.split(',').map(Number);
    const tick = async () => {
      await Promise.all(
        ids.map((id) =>
          refreshGeneration(id, false)
            .then((next) => upsertItem(next))
            .catch(() => undefined),
        ),
      );
    };
    void tick();
    const timer = setInterval(() => void tick(), 3000);
    return () => clearInterval(timer);
  }, [processingKey, upsertItem]);

  // Optimizer runs after the generation is already accepted, so a formatting
  // notice only shows up once polling brings it back. Historical warnings are
  // seeded on the first load that actually has items (the list starts empty and
  // lands asynchronously) and never re-pop afterwards.
  useEffect(() => {
    if (seenWarnings.current === null) {
      if (!items.length) return;
      seenWarnings.current = new Set(optimizeWarnings(items).map((entry) => `${entry.key}:${entry.text}`));
      return;
    }
    const seeded = seenWarnings.current;
    const fresh = optimizeWarnings(items).filter((entry) => !seeded.has(`${entry.key}:${entry.text}`));
    if (!fresh.length) return;
    for (const entry of fresh) seeded.add(`${entry.key}:${entry.text}`);
    notify.warning({
      // 一次轮询可能带回多条，用最后一条的 key 做去重键，避免叠成一摞。
      key: `app:optimize:${fresh[fresh.length - 1].key}`,
      message: '提示词优化有提示，生成已继续',
      description: '打开对应素材，在右侧「优化详情」查看完整记录。',
      duration: 12_000,
    });
  }, [items]);

  const selected = selectedId == null ? null : items.find((item) => item.id === selectedId) || null;

  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    setQuery(queryDraft.trim());
  };

  const refreshStorage = async () => {
    setStorageBusy(true);
    try {
      setStorage(await getStorageStats());
      notify.destroy('app:storage');
    } catch (err) {
      reportFailure(err, {
        key: 'app:storage',
        action: '读取存储统计',
        btn: { label: '重试', onClick: () => void refreshStorage() },
      });
    } finally {
      setStorageBusy(false);
    }
  };

  const toggleStorage = () => {
    setStorageOpen((open) => !open);
    if (!storage) void refreshStorage();
  };

  const handleCleanup = async () => {
    setStorageBusy(true);
    try {
      const preview = await cleanupStorage(false);
      if (!preview.orphanCount) {
        notify.destroy('app:cleanup');
        notify.success({ message: '没有孤立媒体文件需要清理', duration: 4000 });
        setStorage(await getStorageStats());
        return;
      }
      const confirmed = window.confirm(`确认删除 ${preview.orphanCount} 个孤立媒体文件？此操作不可撤销。`);
      if (!confirmed) return;
      const result = await cleanupStorage(true);
      const stats = await getStorageStats();
      setStorage(stats);
      notify.success({
        key: 'app:cleanup',
        message: '孤立媒体文件已清理',
        description: `已删除 ${result.deletedCount ?? preview.orphanCount} 个文件，当前占用 ${formatBytes(
          stats.mediaBytes,
        )}。`,
      });
      await checkBackendHealth(false);
    } catch (err) {
      reportFailure(err, {
        key: 'app:cleanup',
        action: '清理孤立文件',
        btn: { label: '重试', onClick: () => void handleCleanup() },
      });
    } finally {
      setStorageBusy(false);
    }
  };

  if (view === 'tasks') {
    return <div className="app dark"><TasksView
      onBack={() => { window.location.hash = ''; setView('gallery'); void load(1, false); }}
      onOpenGeneration={(id) => { window.location.hash = ''; setView('gallery'); void openDetail(id); }}
    /><ChatMonitorPanel /></div>;
  }

  if (view === 'narrative-video') {
    return <div className="app dark"><NarrativeVideoView onBack={() => { window.location.hash = ''; setView('gallery'); void load(1, false); }} /></div>;
  }

  if (view === 'characters') {
    return <div className="app dark"><CharactersView onBack={() => { window.location.hash = ''; setView('gallery'); void load(1, false); }} /></div>;
  }

  if (view === 'long-video') {
    return (
      <div className="app dark">
        <LongVideoView onBack={() => { window.location.hash = ''; setView('gallery'); void load(1, false); }} />
      </div>
    );
  }

  if (view === 'mv') {
    return (
      <div className="app dark">
        <MvView onBack={() => { window.location.hash = ''; setView('gallery'); void load(1, false); }} />
        <ChatMonitorPanel />
      </div>
    );
  }

  if (view === 'keyframes') {
    return (
      <div className="app dark">
        <KeyframePickerView onBack={() => { window.location.hash = ''; setView('gallery'); void load(1, false); }} />
      </div>
    );
  }

  if (view === 'settings') {
    return (
      <div className="app dark">
        <SettingsView
          onBack={() => {
            setView('gallery');
            void checkBackendHealth(true);
          }}
          onChanged={() => void checkBackendHealth(true)}
        />
        <ChatMonitorPanel />
      </div>
    );
  }

  if (selected) {
    return (
      <div className="app dark">
        <DetailView
          item={selected}
          onBack={() => {
            setSelectedId(null);
            void load(1, false);
          }}
          onUpdated={upsertItem}
          onArchived={() => {
            setItems((previous) => previous.filter((item) => item.id !== selected.id));
            setSelectedId(null);
            setTotal((value) => Math.max(0, value - 1));
          }}
          // 恢复不关详情页：用户恢复一条记录就是为了在它上面接着生成，弹回画廊反而
          // 要重新找到它。计数只在归档视图（恢复 = 从当前列表离开）里调整。
          onRestored={(restored) => {
            upsertItem(restored);
            if (showArchived) setTotal((value) => Math.max(0, value - 1));
          }}
          onDeleted={() => {
            setItems((previous) => previous.filter((item) => item.id !== selected.id));
            setSelectedId(null);
            setTotal((value) => Math.max(0, value - 1));
          }}
        />
        <ChatMonitorPanel />
      </div>
    );
  }

  const upstreamStatus = health?.upstream.status || 'checking';
  const bindingsConfigured = health?.bindingsConfigured ?? 0;
  const bindingSummary = health?.bindings
    ? ['chat', 'image', 'video']
        .map((key) => {
          const binding = health.bindings?.[key as 'chat' | 'image' | 'video'];
          if (!binding) return null;
          return `${key === 'chat' ? 'C' : key === 'image' ? 'I' : 'V'}:${binding.configured ? '✓' : '·'}`;
        })
        .filter(Boolean)
        .join(' ')
    : '';

  // The right rail is one workspace with three modes: the persistent composer, the
  // Agent panel, or the video-reverse (vchat) panel. Opening Agent hides (never
  // unmounts) the composer so its draft and selected references survive, and the
  // gallery keeps the same reserved width. The two panels share one geometry, so
  // they are mutually exclusive instead of stacking on top of each other.
  const railVisible = !showArchived || agentOpen || videoChatOpen;

  return (
    <div
      className={`app dark${railVisible ? ' app-with-home-composer' : ''}${
        agentOpen ? ' app-agent-open' : ''
      }${videoChatOpen ? ' app-vchat-open' : ''}`}
    >
      <header className="topbar">
        <div>
          <div className="brand">GrokMaker</div>
          <div className="topbar-summary">
            共 <span className="tabular-nums">{total}</span> 条
            {processingIds.length > 0 ? (
              <>
                {' '}
                · <span className="tabular-nums">{processingIds.length}</span> 个任务处理中
              </>
            ) : null}
            {bindingSummary ? ` · ${bindingSummary}` : ''}
          </div>
        </div>
        <div className="topbar-right">
          <div className="health-stack" aria-label="服务状态">
            <span className={`health-indicator ${health ? 'healthy' : 'unhealthy'}`}>
              {health ? '本地正常' : '本地异常'}
            </span>
            <span
              className={`health-indicator upstream-${upstreamStatus}`}
              title={
                [
                  health?.bindings?.chat &&
                    `Chat ${health.bindings.chat.providerName}/${health.bindings.chat.modelId}`,
                  health?.bindings?.image &&
                    `图片 ${health.bindings.image.providerName}/${health.bindings.image.modelId}`,
                  health?.bindings?.video &&
                    `视频 ${health.bindings.video.providerName}/${health.bindings.video.modelId}`,
                  health?.upstream.message,
                ]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
            >
              {upstreamStatus === 'available'
                ? bindingsConfigured
                  ? `接口 ${bindingsConfigured}/3`
                  : '上游可用'
                : upstreamStatus === 'unconfigured'
                  ? '接口未配置'
                  : upstreamStatus === 'unavailable'
                    ? '上游异常'
                    : '检查中'}
            </span>
          </div>
          <button type="button" className="ghost-btn" onClick={() => void load(1, false)}>
            刷新
          </button>
        </div>
      </header>

      <section className="gallery-toolbar" aria-label="历史与工作区">
        <div className="gallery-toolbar-heading">
          <h2>历史记录</h2>
          <span>浏览与管理生成内容</span>
        </div>
        <div className="gallery-filters" role="group" aria-label="历史筛选">
        <form className="gallery-search" onSubmit={handleSearch}>
          <label className="gallery-search-label" htmlFor="gallery-query">搜索提示词</label>
          <div className="gallery-search-controls">
          <input
            id="gallery-query"
            value={queryDraft}
            onChange={(event) => setQueryDraft(event.target.value)}
            placeholder="搜索提示词"
            aria-label="搜索提示词"
          />
          <button type="submit">搜索</button>
          {query && (
            <button
              type="button"
              className="toolbar-clear"
              onClick={() => {
                setQueryDraft('');
                setQuery('');
              }}
            >
              清除
            </button>
          )}
          </div>
        </form>

        <div className="gallery-type-filter">
          <span className="gallery-field-label">媒体类型</span>
          <div className="filter-segment" role="group" aria-label="媒体类型">
          {(['all', 'image', 'video'] as TypeFilter[]).map((value) => (
            <button
              key={value}
              type="button"
              className={typeFilter === value ? 'active' : ''}
              aria-pressed={typeFilter === value}
              onClick={() => setTypeFilter(value)}
            >
              {value === 'all' ? '全部' : value === 'image' ? '图片' : '视频'}
            </button>
          ))}
          </div>
        </div>

        <label className="toolbar-select">
          <span>状态</span>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}>
            <option value="all">全部状态</option>
            <option value="processing">处理中</option>
            <option value="completed">已完成</option>
            <option value="failed">失败</option>
          </select>
        </label>

        <label className="archive-toggle">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(event) => setShowArchived(event.target.checked)}
          />
          查看归档
        </label>
        </div>

        <nav className="gallery-workspace-nav" aria-label="工作区">
          <span className="gallery-nav-label">工作区</span>
          <div className="gallery-nav-group" role="group" aria-label="创作工具">
        <button
          type="button"
          className={`ghost-btn${agentOpen ? ' is-active' : ''}`}
          aria-pressed={agentOpen}
          onClick={() => {
            // 两个面板几何完全一致（同一个右侧固定栏），同时打开会互相盖住。
            setAgentOpen((open) => !open);
            setVideoChatOpen(false);
          }}
        >
          Agent
        </button>
        <button
          type="button"
          className={`ghost-btn${videoChatOpen ? ' is-active' : ''}`}
          aria-pressed={videoChatOpen}
          onClick={() => {
            setVideoChatOpen((open) => !open);
            setAgentOpen(false);
          }}
        >
          视频反推
        </button>
        <button type="button" className="ghost-btn" onClick={() => { window.location.hash = '/tasks'; setView('tasks'); }}>任务进度</button>
        <button type="button" className="ghost-btn" onClick={() => { window.location.hash = '/long-video'; setView('long-video'); }}>
          长视频
        </button>
        <button type="button" className="ghost-btn" onClick={() => { window.location.hash = '/mv'; setView('mv'); }}>
          MV 制作
        </button>
        <button type="button" className="ghost-btn" onClick={() => { window.location.hash = '/keyframes'; setView('keyframes'); }}>关键帧</button>
        <button type="button" className="ghost-btn" onClick={() => { window.location.hash = '/narrative-video'; setView('narrative-video'); }}>讲古漫剧</button>
        <button type="button" className="ghost-btn" onClick={() => { window.location.hash = '/characters'; setView('characters'); }}>人物原型</button>
        {/* 与生成栏里那个「人物原型」按钮同一个库；这里只是把库铺成一页。 */}
          </div>
          <div className="gallery-nav-group gallery-nav-utilities" role="group" aria-label="管理工具">
        <button type="button" className="ghost-btn" onClick={() => setView('settings')}>
          接口
        </button>
        <button type="button" className="ghost-btn" onClick={toggleStorage}>
          存储
        </button>
          </div>
        </nav>
      </section>

      {storageOpen && (
        <section className="storage-panel" aria-label="存储管理">
          <div>
            <strong>本地存储</strong>
            <span>
              媒体 {storage ? formatBytes(storage.mediaBytes) : '读取中'} · {storage?.mediaFiles || 0} 个文件 ·
              数据库 {storage ? formatBytes(storage.databaseBytes) : '—'}
            </span>
          </div>
          <div className="storage-actions">
            <span>{storage?.orphanCount || 0} 个孤立文件</span>
            <button type="button" disabled={storageBusy} onClick={() => void refreshStorage()}>
              重新统计
            </button>
            <button
              type="button"
              className="danger-subtle"
              disabled={storageBusy || !storage?.orphanCount}
              onClick={() => void handleCleanup()}
            >
              清理孤立文件
            </button>
          </div>
        </section>
      )}

      <main className={`gallery-wrap${!showArchived ? ' gallery-wrap-with-composer' : ''}`}>
        <Gallery
          items={items}
          loading={loading}
          emptyTitle={showArchived ? '暂无归档记录' : undefined}
          emptyDescription={showArchived ? '关闭“查看归档”即可返回全部历史记录。' : undefined}
          onOpen={(item) => void openDetail(item.id)}
        />
        {hasMore && (
          <div className="load-more-wrap">
            <button type="button" className="load-more" disabled={loadingMore} onClick={() => void load(page + 1, true)}>
              {loadingMore ? '加载中...' : '加载更多'}
            </button>
          </div>
        )}
      </main>

      {!showArchived && (
        <Composer
          onCreated={(item) => {
            upsertItem(item);
            // Stay on gallery for rapid multi-create; open detail by clicking the card.
            setTotal((value) => value + 1);
          }}
          onUpdated={(item) => {
            upsertItem(item);
          }}
        />
      )}

      {agentOpen && (
        <AgentPanel
          onClose={() => setAgentOpen(false)}
          onGenerationsChanged={() => void load(1, false)}
          onOpenGeneration={(id) => {
            void openDetail(id);
          }}
        />
      )}

      {videoChatOpen && (
        <VideoChatPanel
          onClose={() => setVideoChatOpen(false)}
          onGenerationsChanged={() => void load(1, false)}
        />
      )}

      <ChatMonitorPanel />
    </div>
  );
}

export default App;
