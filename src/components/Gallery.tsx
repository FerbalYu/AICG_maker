import { useEffect, useMemo, useState } from 'react';
import { assetPosterUrl, type GenerationResponse } from '../api';

interface GalleryProps {
  items: GenerationResponse[];
  loading?: boolean;
  pageSize?: number;
  emptyTitle?: string;
  emptyDescription?: string;
  onOpen: (item: GenerationResponse) => void;
}

function formatDuration(sec?: number | null) {
  if (!sec || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function progressLabel(item: GenerationResponse) {
  if(item.long_video)return item.long_video.phase;
  const pct = Math.max(0, Math.min(100, Math.round(item.progress ?? 0)));
  const labels: Record<string, string> = {
    queued: '等待处理',
    optimizing: '优化提示词',
    submitting: '提交任务',
    generating: '生成中',
    downloading: '保存到本地',
    'post-processing': '成片后处理中',
  };
  return `${labels[item.phase || ''] || '处理中'} ${pct}%`;
}

function getGalleryColumnCount() {
  if (typeof window === 'undefined') return 2;
  if (window.matchMedia('(min-width: 1500px)').matches) return 5;
  if (window.matchMedia('(min-width: 1100px)').matches) return 4;
  if (window.matchMedia('(min-width: 720px)').matches) return 3;
  return 2;
}

function useGalleryColumnCount() {
  const [columnCount, setColumnCount] = useState(getGalleryColumnCount);

  useEffect(() => {
    const queries = [720, 1100, 1500].map((width) => window.matchMedia(`(min-width: ${width}px)`));
    const update = () => setColumnCount(getGalleryColumnCount());
    queries.forEach((query) => query.addEventListener('change', update));
    return () => queries.forEach((query) => query.removeEventListener('change', update));
  }, []);

  return columnCount;
}

function getCardAspectRatio(item: GenerationResponse) {
  const match = item.aspect_ratio?.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  if (match) {
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (width > 0 && height > 0) return { height: height / width, css: `${width} / ${height}` };
  }
  return item.type === 'video'
    ? { height: 9 / 16, css: '16 / 9' }
    : { height: 3 / 2, css: '2 / 3' };
}

/** Gallery cover: image > video; within the same kind, newest wins (id, then sort_order, then created_at). */
function pickGalleryCoverAsset(item: GenerationResponse) {
  const assets = item.assets || [];
  const recency = (asset: (typeof assets)[number]) => {
    const created = asset.created_at ? Date.parse(asset.created_at) : NaN;
    const createdScore = Number.isFinite(created) ? created : 0;
    // id is the strongest creation signal; sort_order/created_at break ties.
    return asset.id * 1e13 + (asset.sort_order ?? 0) * 1e10 + createdScore;
  };
  const pickNewest = (kind: 'video' | 'image') => {
    const candidates = assets.filter((asset) => asset.kind === kind && asset.result_url && asset.mode !== 'style-background');
    if (!candidates.length) return null;
    const ready = candidates.filter((asset) => asset.status === 'ready' || !asset.status);
    const pool = ready.length ? ready : candidates;
    return pool.reduce((best, asset) => (recency(asset) >= recency(best) ? asset : best));
  };

  // A still image is the cheapest possible cover; most image-to-video jobs carry
  // their source frame alongside the rendered video, so this hits more often than not.
  const final=assets.filter(a=>a.long_video_role==='final'&&a.result_url&&a.status==='ready').sort((a,b)=>recency(b)-recency(a))[0];
  return final || pickNewest('image') || pickNewest('video') || null;
}

/**
 * Cover for video-only jobs: a server-extracted still frame, never a media element.
 * Every card holding a <video> — autoplaying or not — cost a decoder plus a range
 * request, and a full gallery of them OOM'd the tab; an `<img>` lazy-loads like any
 * other image. Falls back to a flat placeholder when ffmpeg could not produce a frame.
 */
function GalleryVideoPoster({ src, aspectRatio }: { src: string; aspectRatio: string }) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className="gallery-video-idle" style={{ aspectRatio }} aria-label="视频预览图不可用">
        视频
      </div>
    );
  }

  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      style={{ aspectRatio }}
      onError={() => setFailed(true)}
    />
  );
}

export function Gallery({
  items,
  loading,
  pageSize = 20,
  emptyTitle = '开始想象',
  emptyDescription = '在底部输入提示词，生成图片或视频',
  onOpen,
}: GalleryProps) {
  const columnCount = useGalleryColumnCount();
  const batches = useMemo(() => {
    const nextBatches: GenerationResponse[][][] = [];

    for (let offset = 0; offset < items.length; offset += pageSize) {
      const columns: GenerationResponse[][] = Array.from({ length: columnCount }, () => []);
      const heights = Array.from({ length: columnCount }, () => 0);

      items.slice(offset, offset + pageSize).forEach((item) => {
        let shortestColumn = 0;
        for (let index = 1; index < heights.length; index += 1) {
          if (heights[index] < heights[shortestColumn]) shortestColumn = index;
        }
        columns[shortestColumn].push(item);
        heights[shortestColumn] += getCardAspectRatio(item).height + 0.04;
      });

      nextBatches.push(columns);
    }

    return nextBatches;
  }, [columnCount, items, pageSize]);

  if (loading && items.length === 0) {
    return <div className="gallery-empty">加载画廊...</div>;
  }

  if (items.length === 0) {
    return (
      <div className="gallery-empty">
        <h2>{emptyTitle}</h2>
        <p>{emptyDescription}</p>
      </div>
    );
  }

  return (
    <div className="gallery-grid">
      {batches.map((columns, batchIndex) => (
        <div
          className="gallery-batch"
          key={batchIndex}
          style={{ gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))` }}
        >
          {columns.map((column, columnIndex) => (
            <div className="gallery-column" key={columnIndex}>
          {column.map((item) => {
        // A long video's assembled film is primary; other items prefer the newest image/video.
        // Ignore server cover_url here — always derive from full assets list.
        const coverAsset = pickGalleryCoverAsset(item);
        const cover = coverAsset?.result_url || null;
        const isVideo = coverAsset?.kind === 'video';
        const duration = coverAsset?.duration_sec ?? item.duration;
        const multi = (item.asset_count || item.assets?.length || 0) > 1;
        const processing = item.status === 'processing';
        const hasBadges = (isVideo && !processing) || multi || item.status === 'failed';
        const pct = Math.max(0, Math.min(100, Math.round(item.progress ?? 0)));
        // Prefer generation aspect_ratio; if missing, fall back using cover media kind.
        const aspectRatio = getCardAspectRatio({
          ...item,
          type: coverAsset?.kind || item.type,
        }).css;

        return (
          <button
            key={item.id}
            type="button"
            data-generation-id={item.id}
            className={`gallery-card status-${item.status}${isVideo ? ' is-video' : ''}${hasBadges ? ' has-badges' : ''}`}
            onClick={() => onOpen(item)}
          >
            {cover ? (
              isVideo ? (
                <GalleryVideoPoster
                  src={assetPosterUrl(coverAsset.id)}
                  aspectRatio={aspectRatio}
                />
              ) : (
                <img src={cover} alt={item.prompt} loading="lazy" style={{ aspectRatio }} />
              )
            ) : (
              <div className="gallery-placeholder" style={{ aspectRatio }}>
                {processing ? '' : 'No media'}
              </div>
            )}

            {processing && (
              <div className="gallery-progress-overlay" aria-live="polite">
                <div className="gallery-progress-label">{progressLabel(item)}</div>
                <div className="gallery-progress-track">
                  <div className="gallery-progress-fill" style={{ width: `${pct}%` }} />
                </div>
              </div>
            )}

            <div className="gallery-badges">
              {isVideo && !processing && <span className="badge">{formatDuration(duration)}</span>}
              {multi && <span className="badge">×{item.asset_count || item.assets.length}</span>}
              {item.status === 'failed' && <span className="badge badge-failed">失败</span>}
            </div>
            <div className="gallery-card-info">
              <span className="gallery-card-prompt">{item.prompt}</span>
              <span>#{item.id}</span>
            </div>
          </button>
        );
            })}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
