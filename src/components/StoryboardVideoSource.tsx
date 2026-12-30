import { useRef, type RefObject } from 'react';
import { uploadVchatVideo, type VchatUploadResult } from '../api';

export interface StoryboardVideoSelection { upload: VchatUploadResult; name: string; start: number; end: number }
interface Props {
  value: StoryboardVideoSelection | null;
  disabled: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  onChange: (value: StoryboardVideoSelection | null) => void;
  onUploading: (uploading: boolean) => void;
  onError: (message: string) => void;
}

export function StoryboardVideoSource({ value, disabled, videoRef, onChange, onUploading, onError }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const attach = async (file?: File) => {
    if (!file || disabled) return;
    onUploading(true);
    onError('');
    try {
      const upload = await uploadVchatVideo(file);
      onChange({ upload, name: file.name, start: 0, end: Math.floor(Math.min(15, upload.probe.durationSeconds) * 10) / 10 });
    } catch (error) { onError(error instanceof Error ? error.message : '视频上传失败，请重新选择。'); }
    finally { onUploading(false); }
  };
  return <section className="storyboard-video-source" aria-label="视频复刻素材" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void attach(event.dataTransfer.files[0]); }}>
    <input ref={fileRef} type="file" accept="video/*" hidden onChange={event => { void attach(event.target.files?.[0]); event.target.value = ''; }} />
    <div className="storyboard-section-heading"><h3>动作参考视频</h3><button type="button" className="storyboard-text-button" disabled={disabled} onClick={() => fileRef.current?.click()}>{value ? '更换视频' : '上传视频'}</button></div>
    {value ? <>
      <video ref={videoRef} src={value.upload.absolute_url} controls preload="metadata" onTimeUpdate={event => {
        const player = event.currentTarget;
        const stop = Number(player.dataset.previewEnd);
        if (Number.isFinite(stop) && stop > 0 && player.currentTime >= stop) { player.pause(); delete player.dataset.previewEnd; }
      }} />
      <p className="storyboard-video-filename" title={value.name}>{value.name} · {value.upload.probe.durationSeconds.toFixed(1)} 秒</p>
      <div className="storyboard-output-fields">
        <label><span>原片起点（秒）</span><input aria-label="原片起点（秒）" type="number" min={0} max={value.upload.probe.durationSeconds} step={0.1} disabled={disabled} value={value.start} onChange={event => onChange({ ...value, start: Number(event.target.value) })} /></label>
        <label><span>原片终点（秒）</span><input aria-label="原片终点（秒）" type="number" min={0} max={value.upload.probe.durationSeconds} step={0.1} disabled={disabled} value={value.end} onChange={event => onChange({ ...value, end: Number(event.target.value) })} /></label>
      </div>
      <p className="storyboard-panel-description">分析区间：{value.start}–{value.end} 秒，共 {(value.end - value.start).toFixed(1)} 秒。仅复刻这一段。</p>
      <button type="button" className="storyboard-text-button" onClick={() => { const player = videoRef.current; if (player) { player.currentTime = value.start; player.dataset.previewEnd = String(value.end); void player.play().catch(() => onError('请在播放器中点击播放查看片段。')); } }}>播放选定片段</button>
    </> : <div className="storyboard-modal-empty">上传或拖入一段打斗视频<br /><small>先选 4–15 秒，分析后再确认</small></div>}
    <p className="storyboard-plan-note">本入口使用带时间戳的采样帧；看不清的速度、接触顺序和声音会保留为疑问。</p>
  </section>;
}
