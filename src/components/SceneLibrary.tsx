import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL, deleteSceneProfile, generateImage, generateScenePrompt, generateSceneModel, listSceneProfiles, saveSceneProfile, waitForGeneration, type SceneProfile } from '../api';
import './SceneLibrary.css';

interface Props {
  onClose: () => void;
  onUse?: (profile: SceneProfile) => Promise<void>;
  seed?: { name: string; description: string };
  target?: string;
}
const mediaUrl = (url: string) => url.startsWith('/') ? `${API_BASE_URL}${url}` : url;
export function SceneLibrary({ onClose, onUse, seed, target }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<SceneProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(Boolean(seed));
  const [editId, setEditId] = useState<string>();
  const [name, setName] = useState(seed?.name || '');
  const [description, setDescription] = useState(seed?.description || '');
  const [imageUrl, setImageUrl] = useState('');
  const [imagePrompt, setImagePrompt] = useState('');
  const [imageStage, setImageStage] = useState<'prompt' | 'image' | null>(null);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  /** 正在生成模型图的场景 id：生成一张要几分钟，按钮与轮询都挂在它上面。 */
  const [modelBusyId, setModelBusyId] = useState<string>();
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setItems((await listSceneProfiles()).items); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '场景库读取失败'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const node = dialog.current!; node.showModal(); return () => node.close(); }, []);
  const edit = (profile?: SceneProfile) => {
    setEditId(profile?.id); setName(profile?.name || ''); setDescription(profile?.description || '');
    setImageUrl(profile?.imageUrl || ''); setImagePrompt(''); setEditing(true); setError(''); setNotice('');
  };
  const upload = async (file?: File) => {
    if (!file) return;
    setError('');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) { setError('参考图支持 JPEG、PNG、WebP，最大 10 MB。'); return; }
    setBusy(true);
    try {
      const result = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('图片读取失败，请重新选择')); reader.readAsDataURL(file); });
      setImageUrl(result);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '图片读取失败'); }
    finally { setBusy(false); }
  };
  const createPrompt = async () => {
    if (busy || !name.trim() || !description.trim()) return;
    setBusy(true); setImageStage('prompt'); setError(''); setNotice('');
    try {
      setImagePrompt(await generateScenePrompt(name, description));
      setNotice('场景提示词已生成，可以编辑后再生成图片。');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '提示词生成失败，请重试'); }
    finally { setBusy(false); setImageStage(null); }
  };
  const createImage = async () => {
    if (busy || !imagePrompt.trim()) return;
    setBusy(true); setImageStage('image'); setError(''); setNotice('');
    try {
      const started = await generateImage({ prompt: imagePrompt.trim(), mode: 'generate', aspect_ratio: '16:9', n: 1,
        optimize_prompt: false, idempotencyKey: `scene-image-${Date.now()}` });
      const done = started.status === 'completed' ? started : await waitForGeneration(started.id, { intervalMs: 4000, timeoutMs: 12 * 60 * 1000 });
      if (done.status !== 'completed') throw new Error(done.error_message || '场景图片生成失败，请重试');
      const image = done.assets.find(asset => asset.kind === 'image' && asset.result_url);
      if (!image?.result_url) throw new Error('图片任务已完成，但没有可用图片，请到素材库查看。');
      setImageUrl(image.result_url);
      setNotice('图片已生成并填入参考图；点击“保存场景”保留。');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '场景图片生成失败，请重试'); }
    finally { setBusy(false); setImageStage(null); }
  };
  const save = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const profile = await saveSceneProfile({ name, description, imageUrl }, editId);
      setItems(previous => [profile, ...previous.filter(item => item.id !== profile.id)]);
      setEditing(false); setQuery(''); setNotice(`已保存「${profile.name}」，其他长视频也可以选用。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '场景保存失败'); }
    finally { setBusy(false); }
  };
  const remove = async (profile: SceneProfile) => {
    if (!window.confirm(`删除场景「${profile.name}」？已选用它的长视频与参考文件会保留。`)) return;
    setBusy(true); setError('');
    try { await deleteSceneProfile(profile.id); setItems(previous => previous.filter(item => item.id !== profile.id)); setNotice(`已删除「${profile.name}」，已有任务不受影响。`); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '场景删除失败'); }
    finally { setBusy(false); }
  };
  const choose = async (profile: SceneProfile) => {
    if (!onUse || busy) return;
    setBusy(true); setError('');
    try { await onUse(profile); onClose(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '场景选用失败，请重试'); }
    finally { setBusy(false); }
  };
  /**
   * 模型图是设计参考，不是又一张氛围图：五区版式给出尺度、机位点和可动件，
   * 生成完由服务端回填 `modelImageUrl`，这里只轮询到完成再刷新列表。
   */
  const generateModel = async (profile: SceneProfile) => {
    if (busy || modelBusyId) return;
    setModelBusyId(profile.id); setError(''); setNotice('');
    try {
      const started = await generateSceneModel(profile.id, `${profile.id}-model-${Date.now()}`);
      const done = await waitForGeneration(started.generationId, { intervalMs: 4000, timeoutMs: 12 * 60 * 1000 });
      if (done.status !== 'completed') throw new Error(done.error_message || '模型图生成失败，请重试');
      await load();
      setNotice(`「${profile.name}」的模型图已生成，可以量尺寸、读机位点了。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '模型图生成失败，请重试');
      await load().catch(() => undefined);
    } finally { setModelBusyId(undefined); }
  };
  const visible = items.filter(item => `${item.name} ${item.description}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <dialog ref={dialog} className="sl-dialog" aria-labelledby="scene-library-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className="sl-header"><div><h2 id="scene-library-title">场景库</h2><p>{target ? `为本片的「${target}」选择固定场景` : '保存地点、布局、光线与陈设，在不同长视频中复用。'}</p></div><button type="button" disabled={busy} onClick={onClose} aria-label="关闭场景库">关闭</button></header>
    {busy && <p className="sl-hint" role="status">{imageStage === 'prompt' ? '正在生成场景提示词…' : imageStage === 'image' ? '正在生成场景图片，请保持窗口打开；生成记录也会保存在素材库。' : '正在处理，请稍候…'}</p>}
    {error && <p className="sl-error" role="alert">{error}</p>}
    {notice && <p className="sl-notice" role="status">{notice}</p>}
    {editing ? <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <label>场景名称<input autoFocus value={name} maxLength={80} required disabled={busy} onChange={event => setName(event.target.value)} placeholder="例如：黄昏客厅" /></label>
      <label>固定描述<textarea value={description} maxLength={2000} required rows={5} disabled={busy} onChange={event => setDescription(event.target.value)} placeholder="固定空间布局、材质、光线方向、天气和关键陈设；人物动作放在片段故事中。" /></label>
      <div className="sl-actions"><button type="button" disabled={busy || !name.trim() || !description.trim()} onClick={() => void createPrompt()}>{imageStage === 'prompt' ? '正在生成提示词…' : '生成提示词'}</button><button type="button" disabled={busy || !imagePrompt.trim()} onClick={() => void createImage()}>{imageStage === 'image' ? '正在生成图片…' : '用图片接口生成'}</button></div>
      <p className="sl-hint">填写场景名称和固定描述后生成提示词，再调用当前配置的图片接口出图。生成图片会产生接口费用。</p>
      <label>图片提示词<textarea value={imagePrompt} rows={5} disabled={busy} onChange={event => setImagePrompt(event.target.value)} placeholder="点击“生成提示词”，或直接填写图片提示词。" /></label>
      <label>参考图（可选）<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} /></label>
      <p className="sl-hint">上传已有场景图，最大 10 MB。保存不会调用模型或生成图片。</p>
      {imageUrl && <div className="sl-image"><img src={mediaUrl(imageUrl)} alt="场景参考图预览" /><button type="button" disabled={busy} onClick={() => setImageUrl('')}>移除参考图</button></div>}
      <div className="sl-actions"><button type="button" disabled={busy} onClick={() => { setEditing(false); setError(''); }}>取消编辑</button><button type="submit" className="sl-primary" disabled={busy || !name.trim() || !description.trim()}>{busy ? '处理中…' : '保存场景'}</button></div>
    </form> : <>
      <div className="sl-toolbar"><input type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label="搜索场景" placeholder="搜索场景名称或描述" /><button type="button" disabled={busy} onClick={() => edit()}>新建场景</button></div>
      {loading ? <p className="sl-hint" role="status">正在读取场景库…</p> : error ? <button type="button" disabled={busy} onClick={() => void load()}>重新读取场景库</button> : !items.length ? <p className="sl-empty">还没有场景。新建一个，或把长视频里推导出的场景保存进来。</p> : !visible.length ? <p className="sl-empty">没有匹配的场景，试试其他名称。</p> : <ul className="sl-list">{visible.map(profile => <li key={profile.id}>
        {profile.imageUrl && <img className="sl-thumbnail" src={mediaUrl(profile.imageUrl)} alt={`${profile.name}参考图`} loading="lazy" />}
        {profile.modelImageUrl && <img className="sl-thumbnail sl-model" src={mediaUrl(profile.modelImageUrl)} alt={`${profile.name}模型图`} loading="lazy" />}
        <div className="sl-content"><h3>{profile.name}</h3><p>{profile.description}</p><div className="sl-actions">
          <button type="button" disabled={busy} onClick={() => edit(profile)}>编辑</button><button type="button" className="sl-danger" disabled={busy} onClick={() => void remove(profile)}>删除</button>
          <button type="button" disabled={busy || Boolean(modelBusyId)} onClick={() => void generateModel(profile)}>{modelBusyId === profile.id ? '正在生成模型图…' : profile.modelImageUrl ? '重做模型图' : '生成模型图'}</button>
          {onUse && <button type="button" className="sl-primary" disabled={busy} onClick={() => void choose(profile)}>用于本片</button>}
        </div></div>
      </li>)}</ul>}
      {onUse && <p className="sl-hint">选用后保存到本片。编辑或删除库里的场景，不会修改本片已固定的设定。</p>}
    </>}
  </dialog>;
}
