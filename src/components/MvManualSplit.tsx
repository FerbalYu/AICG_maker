import { useEffect, useRef, useState } from 'react';
import type { MvJob } from '../api';
import { MvWaveformCanvas } from './MvWaveformCanvas';

export function MvManualSplit({ job, busy, onSave }: { job: MvJob; busy: boolean; onSave(cuts: number[]): Promise<unknown> }) {
  const audio = useRef<HTMLAudioElement>(null);
  const stopAt = useRef<number | null>(null);
  const [cuts, setCuts] = useState<number[]>(() => job.manual_boundaries || []);
  const [current, setCurrent] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [waveError, setWaveError] = useState('');
  const [scale, setScale] = useState(40);
  const [selected, setSelected] = useState<number | null>(null);
  const dragMoved = useRef(false);
  const total = job.timeline.production_timeline_seconds;
  const width = total * scale;
  const points = [0, ...cuts, total];
  const longCount = points.slice(1).filter((end, index) => end - points[index] > 15).length;
  useEffect(() => {
    const controller = new AbortController();
    const context = new AudioContext();
    setPeaks([]); setWaveError('');
    void (async () => {
      try {
        if (!job.master.url) throw new Error('母带地址为空');
        const response = await fetch(job.master.url, { signal: controller.signal });
        if (!response.ok) throw new Error(`母带读取失败（${response.status}）`);
        const buffer = await context.decodeAudioData(await response.arrayBuffer());
        const count = Math.ceil(total * 40);
        const result = new Array<number>(count).fill(0);
        for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
          const samples = buffer.getChannelData(channel);
          for (let i = 0; i < count; i++) {
            const start = Math.floor(i / count * total * buffer.sampleRate);
            const end = Math.min(samples.length, Math.floor((i + 1) / count * total * buffer.sampleRate));
            for (let j = start; j < end; j++) result[i] = Math.max(result[i], Math.abs(samples[j]));
          }
        }
        if (!controller.signal.aborted) setPeaks(result);
      } catch (error) {
        if (!controller.signal.aborted) setWaveError((error as Error).message);
      } finally { void context.close(); }
    })();
    return () => { controller.abort(); };
  }, [job.master.url, total]);
  function update(next: number[]) { setCuts(next.sort((a, b) => a - b)); setConfirmed(false); }
  function addCut(value: number) {
    const second = Math.round(value);
    if (busy || second <= 0 || second >= total || cuts.includes(second)) return;
    update([...cuts, second]); setSelected(second);
  }
  function seek(value: number) {
    if (audio.current) { stopAt.current = null; audio.current.currentTime = Math.max(0, Math.min(total, value)); setCurrent(audio.current.currentTime); }
  }
  function audition(start: number, end: number) {
    if (!audio.current) return;
    audio.current.currentTime = start; stopAt.current = end;
    void audio.current.play().catch(() => { stopAt.current = null; });
  }
  function moveCut(index: number, value: number) {
    const next = Math.max((cuts[index - 1] ?? 0) + 1, Math.min((cuts[index + 1] ?? total) - 1, Math.round(value)));
    if (next !== cuts[index]) { update(cuts.map((cut, i) => i === index ? next : cut)); setSelected(next); }
  }
  return <section className="mv-card" aria-label="人工分割母带">
    <h2>人工分割母带</h2>
    <p className="mv-muted">点击波形添加整秒裁点；拖动黄色竖线调整，选中后可删除。相邻裁点超过 15 秒的区间标红，1 秒片段也可以。</p>
    <audio ref={audio} controls preload="metadata" src={job.master.url || undefined} aria-label="人工分割试听" onTimeUpdate={() => {
      const player = audio.current;
      if (!player) return;
      setCurrent(player.currentTime);
      if (stopAt.current != null && player.currentTime >= stopAt.current) { player.pause(); player.currentTime = stopAt.current; stopAt.current = null; }
    }} style={{ width: '100%' }} />
    <div className="mv-actions" style={{ gap: 12, margin: '12px 0' }}>
      <span>播放位置 {current.toFixed(2)} 秒</span>
      <button type="button" className="ghost-btn" onClick={() => seek(current - 1)}>后退 1 秒</button>
      <button type="button" className="ghost-btn" onClick={() => seek(current + 1)}>前进 1 秒</button>
      <button type="button" className="ghost-btn" disabled={busy || Math.round(current) <= 0 || Math.round(current) >= total} onClick={() => addCut(current)}>在 {Math.round(current)} 秒裁断</button>
      <label>缩放 <select aria-label="波形缩放" value={scale} onChange={event => setScale(Number(event.target.value))}><option value={6}>全曲概览</option><option value={40}>标准</option><option value={80}>精细</option></select></label>
      {selected != null && <button type="button" className="ghost-btn" disabled={busy} onClick={() => { update(cuts.filter(cut => cut !== selected)); setSelected(null); }}>删除 {selected} 秒裁点</button>}
    </div>
    {waveError ? <p role="alert">波形加载失败：{waveError}。刷新页面重试。</p> : !peaks.length && <p role="status">正在读取母带波形…</p>}
    <div style={{ overflowX: 'auto', border: '1px solid #3f4b60', borderRadius: 8, background: '#101722' }}>
      <div role="group" aria-label="母带波形裁切时间轴" style={{ position: 'relative', width, height: 230, cursor: busy ? 'wait' : 'crosshair', touchAction: 'none', userSelect: 'none' }} onClick={event => {
        if (dragMoved.current) { dragMoved.current = false; return; }
        const rect = event.currentTarget.getBoundingClientRect(); addCut((event.clientX - rect.left) / scale);
      }}>
        {points.slice(1).map((end, index) => <div key={`segment-${index}`} data-overlong={end - points[index] > 15 ? 'true' : 'false'} style={{ position: 'absolute', left: points[index] * scale, top: 30, width: (end - points[index]) * scale, height: 170, overflow: 'hidden', background: end - points[index] > 15 ? '#7f25358c' : '#164e498c', pointerEvents: 'none' }}>
          <span style={{ position: 'absolute', top: 5, left: 6, whiteSpace: 'nowrap', fontSize: 12, color: end - points[index] > 15 ? '#ff9ca9' : '#a1e9d5' }}>S{String(index + 1).padStart(2, '0')} · {end - points[index]}s{end - points[index] > 15 ? ' 超过15秒' : ''}</span>
        </div>)}
        {Array.from({ length: total + 1 }, (_, second) => <div key={`tick-${second}`} style={{ position: 'absolute', left: second * scale, top: 0, height: 30, borderLeft: '1px solid #718198', pointerEvents: 'none' }}>{(scale >= 40 || second % 5 === 0) && <span style={{ paddingLeft: 3, fontSize: 11, color: '#bac8dc' }}>{second}s</span>}</div>)}
        <MvWaveformCanvas peaks={peaks} width={width} />
        {[0, total].map(second => <div key={`edge-${second}`} style={{ position: 'absolute', left: second * scale - (second === total ? 3 : 0), top: 30, height: 170, borderLeft: '3px solid #f8c85a', pointerEvents: 'none' }} />)}
        {cuts.map((cut, index) => <div key={`cut-${index}`} role="slider" tabIndex={busy ? -1 : 0} aria-label={`裁点 ${index + 1}`} aria-valuemin={(cuts[index - 1] ?? 0) + 1} aria-valuemax={(cuts[index + 1] ?? total) - 1} aria-valuenow={cut} style={{ position: 'absolute', left: cut * scale - 8, top: 28, width: 16, height: 198, cursor: 'ew-resize', zIndex: 2 }} onClick={event => { event.stopPropagation(); dragMoved.current = false; setSelected(cut); }} onKeyDown={event => {
          if (busy) return;
          if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); update(cuts.filter((_, i) => i !== index)); setSelected(null); }
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); moveCut(index, cut + (event.key === 'ArrowLeft' ? -1 : 1)); }
        }} onPointerDown={event => { if (busy) return; event.stopPropagation(); dragMoved.current = false; event.currentTarget.setPointerCapture(event.pointerId); setSelected(cut); }} onPointerMove={event => {
          if (busy || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const rect = event.currentTarget.parentElement!.getBoundingClientRect();
          const value = Math.round((event.clientX - rect.left) / scale);
          if (value !== cut) dragMoved.current = true;
          moveCut(index, value);
        }} onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}>
          <div style={{ position: 'absolute', left: 6, height: 174, width: selected === cut ? 4 : 3, background: selected === cut ? '#fff0a3' : '#ffca42', boxShadow: '0 0 5px #000' }} />
          <div style={{ position: 'absolute', left: 2, width: 12, height: 12, background: '#ffca42', clipPath: 'polygon(0 0,100% 0,50% 100%)' }} />
          <span style={{ position: 'absolute', top: 177, left: 8, transform: 'translateX(-50%)', fontSize: 12, color: '#ffdb77' }}>{cut}s</span>
        </div>)}
        <div style={{ position: 'absolute', left: current * scale, top: 30, height: 170, width: 2, background: '#fff', pointerEvents: 'none' }} />
      </div>
    </div>
    <p role="status" style={{ color: longCount ? '#ff909f' : '#86dac1' }}>{longCount ? `${longCount} 段超过 15 秒，请在红色区间继续添加裁点。` : `共 ${points.length - 1} 段，所有区间均在 15 秒内。`}</p>
    <div className="mv-actions" style={{ gap: 8, flexWrap: 'wrap', maxHeight: 150, overflow: 'auto' }}>
      {points.slice(1).map((end, index) => <button key={index} type="button" className="ghost-btn" style={{ color: end - points[index] > 15 ? '#ff909f' : undefined }} onClick={() => audition(points[index], end)}>S{String(index + 1).padStart(2, '0')} · {points[index]}–{end}s · 试听</button>)}
    </div>
    <p className="mv-muted">确认后替换全部切片，弃用旧分镜和视频绑定；历史素材保留。</p>
    <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />确认使用这些裁点</label>
    <div className="mv-actions"><button type="button" className="primary-btn" disabled={busy || longCount > 0 || !confirmed} onClick={() => void onSave(cuts)}>{busy ? '正在切分并校验母带…' : `保存 ${points.length - 1} 段裁切`}</button></div>
  </section>;
}
