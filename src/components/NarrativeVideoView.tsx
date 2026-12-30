import { useEffect, useState } from 'react';
import { checkHealth, generateImage, generateVideo, listCharacterProfiles, refreshGeneration, type CharacterProfile, type GenerationResponse } from '../api';
import { assembleNarrativeProject, listNarrativeProjects, narrativeMediaUrl, saveNarrativeProject, uploadNarrativeFile } from '../narrative-api';
import { narrativeTimeline, type NarrativeProject, type NarrativeShot } from '../../shared/narrative-video';
import { characterImageUrls } from '../../shared/character-profiles';
import { CharacterPicker } from './CharacterPicker';
import './NarrativeVideoView.css';

const newShot = (): NarrativeShot => ({ id: crypto.randomUUID(), narration: '', prompt: '', scene: '', characters: '', visualType: 'image' });
const newProject = (): NarrativeProject => ({ id: '', title: '未命名讲古漫剧', shots: [newShot()], updatedAt: '' });
const time = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
/**
 * 选中的人物原型按 id 现取：人物库改了描述或参考图，下一次生成就用新值；
 * 原型被删掉时直接报错，不能拿一个空描述把画面画歪。
 */
async function shotCharacters(shot: NarrativeShot): Promise<CharacterProfile[]> {
  const ids = shot.characterIds || [];
  if (!ids.length) return [];
  const { items } = await listCharacterProfiles({ ids });
  if (items.length !== new Set(ids).size) throw new Error('镜头里的人物原型已被删除，请重新选择');
  return items;
}
/** 人物原型的描述拼进提示词：图片和视频都靠这段文字固定外观。 */
function characterAppendix(characters: CharacterProfile[]): string {
  if (!characters.length) return '';
  return '\n\n人物原型（按此固定外观、发型与服装，不要改动长相）：\n' + characters.map(character => `人物“${character.name}”：${character.description}`).join('\n');
}

export function NarrativeVideoView({ onBack }: { onBack: () => void }) {
  const [project, setProject] = useState<NarrativeProject>(newProject);
  const [projects, setProjects] = useState<NarrativeProject[]>([]);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [script, setScript] = useState('');
  const [output, setOutput] = useState<{ videoUrl: string; subtitlesUrl: string } | null>(null);
  // 只有 AutoDL 的视频工作流吃参考图；别的绑定给了也只会在上游被忽略或报错。
  const [videoFamily, setVideoFamily] = useState('');
  const timeline = narrativeTimeline(project.shots);
  const total = timeline.at(-1)?.end || 0;
  const ready = project.shots.filter(s => s.audioUrl && s.duration && s.visualUrl && s.narration.trim()).length;

  useEffect(() => {
    let active = true;
    listNarrativeProjects().then(data => { if (active) setProjects(data.items); }).catch(e => { if (active) setError(String(e.message)); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    checkHealth(false)
      .then(health => { if (active) setVideoFamily(health.bindings?.video?.family || ''); })
      .catch(() => { if (active) setVideoFamily(''); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty) event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function change(next: NarrativeProject) { setProject(next); setDirty(true); setOutput(null); setMessage(''); }
  function patchShot(id: string, patch: Partial<NarrativeShot>) {
    setProject(p => ({ ...p, shots: p.shots.map(s => s.id === id ? { ...s, ...patch } : s) }));
    setDirty(true); setOutput(null); setMessage('');
  }
  function canLeave() { return !dirty || window.confirm('有未保存的修改，确认离开当前项目？'); }
  async function action(label: string, work: () => Promise<void>) {
    setBusy(label); setError(''); setMessage('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(''); }
  }
  async function save() {
    const saved = await saveNarrativeProject(project);
    setProject(saved); setDirty(false);
    setProjects(items => [saved, ...items.filter(p => p.id !== saved.id)]);
    setMessage('项目已保存');
    return saved;
  }
  async function upload(id: string, file: File | undefined, kind: 'audio' | 'visual') {
    if (!file) return;
    await action('正在导入素材', async () => {
      const result = await uploadNarrativeFile(file, kind);
      patchShot(id, kind === 'audio' ? { audioUrl: result.url, duration: result.duration } : { visualUrl: result.url, visualType: result.type, generationId: undefined });
    });
  }
  function applyGeneration(id: string, result: GenerationResponse) {
    const asset = result.assets.find(a => a.result_url && a.kind === result.type);
    patchShot(id, { generationId: result.id, ...(asset?.result_url ? { visualUrl: asset.result_url, visualType: result.type } : {}) });
    if (result.status === 'failed') throw new Error(result.error_message || '生成失败，可重新生成');
    setMessage(asset ? '画面已加入镜头，请保存项目' : `生成任务 #${result.id} 已提交，点击“检查生成”获取结果`);
  }
  function move(index: number, direction: number) {
    const shots = [...project.shots];
    [shots[index], shots[index + direction]] = [shots[index + direction], shots[index]];
    change({ ...project, shots });
  }

  return <main className="narrative-page">
    <header className="narrative-header">
      <button className="ghost-btn" disabled={!!busy} onClick={() => { if (canLeave()) onBack(); }}>← 素材库</button>
      <div><h1>讲古漫剧</h1><p>旁白分镜 → 逐镜配音 → 画面制作 → 按配音时长合成</p></div>
      <button className="ghost-btn" disabled={!!busy} onClick={() => { if (canLeave()) { setProject(newProject()); setDirty(false); setOutput(null); setError(''); setMessage(''); } }}>新建项目</button>
      <button className="ghost-btn" disabled={!!busy} onClick={() => void action('正在保存', async () => { await save(); })}>{dirty ? '保存修改' : '保存项目'}</button>
      <button className="primary-btn" disabled={!!busy || ready !== project.shots.length || !ready} onClick={() => void action('正在合成，请保持页面打开', async () => {
        const saved = await save();
        setOutput(await assembleNarrativeProject(saved.id)); setMessage('成片与字幕已生成');
      })}>合成成片</button>
    </header>
    <div role="status" className="narrative-status">{busy || message || (dirty ? '有未保存的修改' : '配音决定镜头时长；短视频画面会循环，长视频画面会裁切。')}{error && <span role="alert">{error}</span>}</div>
    <div className="narrative-layout">
      <section className="narrative-editor">
        <fieldset disabled={!!busy}>
          <label>项目名称<input value={project.title} maxLength={120} onChange={e => change({ ...project, title: e.target.value })} /></label>
          <details className="narrative-script"><summary>从旁白文本创建镜头（每个非空段落一个镜头）</summary>
            <textarea value={script} onChange={e => setScript(e.target.value)} placeholder="粘贴旁白，在镜头之间留一个空行" rows={5} />
            <button className="ghost-btn" disabled={!script.trim()} onClick={() => {
              const shots = script.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean).map(narration => ({ ...newShot(), narration }));
              if (shots.length > 300) { setError('每个项目最多 300 个镜头'); return; }
              if (project.shots.some(s => s.narration || s.audioUrl || s.visualUrl) && !window.confirm('这会替换当前镜头，确认继续？')) return;
              change({ ...project, shots }); setScript('');
            }}>按段落创建镜头</button>
          </details>
          {timeline.map((shot, index) => <article className="narrative-shot" key={shot.id}>
            <div className="narrative-shot-heading"><h2>镜头 {index + 1}</h2><span>{shot.duration ? `${time(shot.start)} – ${time(shot.end)} · ${shot.duration.toFixed(2)} 秒` : '等待导入配音'}</span>
              <button className="ghost-btn" aria-label={`上移镜头 ${index + 1}`} disabled={!index} onClick={() => move(index, -1)}>↑</button>
              <button className="ghost-btn" aria-label={`下移镜头 ${index + 1}`} disabled={index === timeline.length - 1} onClick={() => move(index, 1)}>↓</button>
              <button className="ghost-btn" disabled={project.shots.length === 1} onClick={() => change({ ...project, shots: project.shots.filter(s => s.id !== shot.id) })}>移除镜头</button>
            </div>
            <div className="narrative-shot-grid"><div>
              <label>旁白 / 字幕<textarea rows={3} value={shot.narration} onChange={e => patchShot(shot.id, { narration: e.target.value })} placeholder="这个镜头讲什么" /></label>
              <div className="narrative-pair"><label>人物<input value={shot.characters} onChange={e => patchShot(shot.id, { characters: e.target.value })} placeholder="人物外观与身份" /></label><label>场景<input value={shot.scene} onChange={e => patchShot(shot.id, { scene: e.target.value })} placeholder="地点、时代、光线" /></label></div>
              {/* 人物原型：和生成栏共用同一个库，选中的外观描述会拼进提示词。 */}
              <div className="narrative-characters">
                <CharacterPicker
                  selected={shot.characterIds || []}
                  onChange={ids => patchShot(shot.id, { characterIds: ids })}
                  disabled={!!busy}
                />
                <p className="narrative-characters-hint">选中的人物会把外观描述写进提示词{videoFamily === 'autodl' ? '，生成视频时还会带上参考图' : ''}；上面的「人物」栏可以再补这个镜头特有的动作或状态。</p>
              </div>
              <label>画面提示词<textarea rows={3} value={shot.prompt} onChange={e => patchShot(shot.id, { prompt: e.target.value })} placeholder="景别、动作、构图、画风；生成时会附上人物与场景" /></label>
              <label>导入逐镜配音（MP3 / WAV / M4A / FLAC / OGG，最大 40 MB）<input type="file" accept="audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/flac,audio/ogg" onChange={e => { void upload(shot.id, e.target.files?.[0], 'audio'); e.target.value = ''; }} /></label>
              {shot.audioUrl && <audio controls preload="metadata" src={narrativeMediaUrl(shot.audioUrl)} />}
            </div><div className="narrative-visual">
              {shot.visualUrl ? shot.visualType === 'video' ? <video controls preload="metadata" src={narrativeMediaUrl(shot.visualUrl)} /> : <img src={narrativeMediaUrl(shot.visualUrl)} alt={`镜头 ${index + 1} 画面`} /> : <div className="narrative-placeholder">添加或生成镜头画面</div>}
              <label>导入图片 / 视频（最大 40 MB）<input type="file" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm" onChange={e => { void upload(shot.id, e.target.files?.[0], 'visual'); e.target.value = ''; }} /></label>
              <div className="narrative-actions">{(['image', 'video'] as const).map(kind => <button key={kind} className="ghost-btn" disabled={!shot.prompt.trim()} onClick={() => void action(kind === 'image' ? '正在提交图片生成' : '正在提交视频生成', async () => {
                const characters = await shotCharacters(shot);
                const prompt = [shot.characters && `人物：${shot.characters}`, shot.scene && `场景：${shot.scene}`, shot.prompt].filter(Boolean).join('\n') + characterAppendix(characters);
                const referenceImages = characters.flatMap(character => characterImageUrls(character));
                const result = kind === 'image'
                  ? await generateImage({ prompt, aspect_ratio: '16:9', n: 1, idempotencyKey: crypto.randomUUID() })
                  : await generateVideo({ prompt, aspect_ratio: '16:9', duration: 5, reference_image_urls: videoFamily === 'autodl' && referenceImages.length ? referenceImages : undefined, idempotencyKey: crypto.randomUUID() });
                applyGeneration(shot.id, result);
              })}>{kind === 'image' ? '生成图片' : '生成 5 秒视频'}</button>)}
              {shot.generationId && <button className="ghost-btn" onClick={() => void action('正在检查生成', async () => applyGeneration(shot.id, await refreshGeneration(shot.generationId!, false, { includeInline: false })))}>检查生成 #{shot.generationId}</button>}</div>
            </div></div>
          </article>)}
          <button className="ghost-btn" disabled={project.shots.length >= 300} onClick={() => change({ ...project, shots: [...project.shots, newShot()] })}>＋ 添加镜头</button>
        </fieldset>
      </section>
      <aside className="narrative-rail"><h2>制作进度</h2><p>{ready} / {project.shots.length} 个镜头可合成</p><strong className="narrative-duration">{time(total)}</strong><p>总时长由真实配音计算</p>
        <ol>{timeline.map((s, i) => <li key={s.id}>镜头 {i + 1} · {s.audioUrl ? '配音 ✓' : '缺配音'} · {s.visualUrl ? '画面 ✓' : '缺画面'}{!s.narration.trim() && ' · 缺旁白'}</li>)}</ol>
        {output && <section><h2>成片预览</h2><video controls src={narrativeMediaUrl(output.videoUrl)} /><a href={narrativeMediaUrl(output.videoUrl)} download target="_blank" rel="noreferrer">打开 / 下载成片</a><a href={narrativeMediaUrl(output.subtitlesUrl)} download>下载 SRT 字幕</a><p>字幕作为独立文件导出。</p></section>}
        <h2>已保存项目</h2>{!projects.length && <p>保存后会出现在这里。</p>}
        {projects.map(p => <button className="narrative-project ghost-btn" disabled={!!busy} key={p.id} onClick={() => { if (canLeave()) { setProject(p); setDirty(false); setOutput(null); setError(''); setMessage(''); } }}>{p.title}<small>{p.shots.length} 个镜头 · {new Date(p.updatedAt).toLocaleString()}</small></button>)}
      </aside>
    </div>
  </main>;
}
