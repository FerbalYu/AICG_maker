import { useEffect, useRef, useState } from 'react';
import { API_BASE_URL, previewLongVideoSeam, type LongVideoSegment, type LongVideoSeamPreview } from '../api';

export function LongVideoSeamPreviewPlayer({ jobId, previous, current, disabled }: {
  jobId: string;
  previous?: LongVideoSegment;
  current: LongVideoSegment;
  disabled: boolean;
}) {
  const [preview, setPreview] = useState<LongVideoSeamPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const request = useRef({ version: 0 });
  const evidenceKey = JSON.stringify([jobId, previous?.assetId, previous?.sourcePath, previous?.trimStart, previous?.trimEnd, current.assetId, current.sourcePath, current.trimStart, current.trimEnd]);
  useEffect(() => {
    const counter = request.current;
    counter.version++;
    setPreview(null); setError(''); setLoading(false);
    return () => { counter.version++; };
  }, [evidenceKey]);
  if (!previous) return null;
  const available = previous.status === 'accepted' && Boolean(previous.sourcePath && current.sourcePath);
  const load = async () => {
    const version = ++request.current.version;
    setLoading(true); setError('');
    try {
      const result = await previewLongVideoSeam(jobId, current.index);
      if (request.current.version === version) setPreview(result);
    } catch (cause) {
      if (request.current.version === version) setError(cause instanceof Error ? cause.message : '接缝预览失败，请重试');
    } finally { if (request.current.version === version) setLoading(false); }
  };
  return <section className="lv-seam" aria-label="跨段接缝审片">
    <div className="lv-section-title"><h3>跨段接缝审片</h3><button type="button" disabled={disabled || loading || !available} onClick={() => void load()}>{loading ? '准备接缝预览…' : preview ? '重新读取接缝预览' : '播放前段末尾与本段开头'}</button></div>
    <p className="lv-muted">循环查看第 {previous.index} 段末尾与第 {current.index} 段开头各最多 1 秒，按已保存的保留区间拼接并保留声音。原片预览未应用成片调色或插帧；不重新生成视频。</p>
    {!available && <p className="lv-muted">上一段接受且本段视频下载完成后可用。</p>}
    {error && <p className="lv-error" role="alert">{error}</p>}
    {preview && <><video key={preview.url} className="lv-video" src={preview.url.startsWith('/') ? `${API_BASE_URL}${preview.url}` : preview.url} controls loop preload="auto" aria-label="接缝循环视频" /><p className="lv-muted">切点 {preview.joinSeconds.toFixed(3)}s · 共 {preview.seconds.toFixed(3)}s · {preview.hasAudio ? '含原声，请试听' : '两段均无音轨'}。请播放核对运动、人物与声音。</p></>}
  </section>;
}
