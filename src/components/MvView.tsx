import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  assembleMvJob,
  splitMvJob,
  createMvConcept,
  createMvJob,
  deleteMvJob,
  getMvJob,
  listMvJobs,
  planAllMvSegments,
  planMvSegment,
  submitAllMvSegments,
  submitMvSegment,
  transcribeMvMaster,
  transcribeMvSegment,
  updateMvJobLyrics,
  updateMvConcept,
  updateMvSegmentBeat,
  updateMvContinuationMode,
  type MvConceptDraft,
  type MvSegmentBeatDraft,
  verifyMvJob,
  type MvJob,
  type MvJobSummary,
} from '../api';
import { VIDEO_CONTINUATION_OPTIONS, type VideoContinuationMode } from '../../shared/video-continuation';
import { MvManualSplit } from './MvManualSplit';
import { CharacterPicker } from './CharacterPicker';
import { SceneLibrary } from './SceneLibrary';
import { notify, reportFailure } from '../notifications';
import './MvView.css';

const clock = (seconds: number) => {
  const safe = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
};

const ASPECTS = ['16:9', '9:16', '1:1', '4:3', '21:9', '2.39:1'];

async function readFileAsDataUri(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return `data:${file.type || 'audio/mpeg'};base64,${btoa(binary)}`;
}

function mvPreviousReady(previous: MvJob['segments'][number] | undefined) {
  return !previous || Boolean(previous.video_url && previous.video_status === 'ready' && previous.generation?.status === 'completed');
}

function segmentState(segment: MvJob['segments'][number]) {
  if (!segment.generation_id) return { label: '未生成', tone: 'idle' };
  const status = segment.generation?.status;
  if (status === 'completed') return { label: '已生成', tone: 'done' };
  if (status === 'failed') return { label: '失败', tone: 'bad' };
  if (status === 'processing') return { label: '生成中', tone: 'busy' };
  return { label: '排队中', tone: 'busy' };
}

/**
 * MV 制作台：一首歌变成一串整数秒片段，每段一条分镜、一次视频生成，最后拼成成片。
 *
 * 三个阶段各自独立：概念（整支 MV 的视觉世界）→ 分镜（每段发生什么）→ 生成（每段一条
 * 视频任务，参考音频是这一段在母带里的切片）。任一步都能单独重做。
 */
export function MvView({ onBack }: { onBack(): void }) {
  const [jobs, setJobs] = useState<MvJobSummary[]>([]);
  const [jobId, setJobId] = useState<number | null>(null);
  const [job, setJob] = useState<MvJob | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [showLyrics, setShowLyrics] = useState(false);
  const [conceptDraft, setConceptDraft] = useState<MvConceptDraft | null>(null);
  const [conceptError, setConceptError] = useState('');
  const [beatEditor, setBeatEditor] = useState<{ segmentId: string; draft: MvSegmentBeatDraft } | null>(null);
  const [beatError, setBeatError] = useState('');

  const [title, setTitle] = useState('');
  const [aspect, setAspect] = useState('16:9');
  const [lyrics, setLyrics] = useState('');
  const [audio, setAudio] = useState<{ name: string; dataUri: string } | null>(null);
  const [newIntroOffset, setNewIntroOffset] = useState(0);
  const [characterBindings, setCharacterBindings] = useState<(string | null)[]>([]);
  const [newLeadSingerIds, setNewLeadSingerIds] = useState<string[]>([]);
  const [leadSingerIds, setLeadSingerIds] = useState<string[]>([]);
  const [scenes, setScenes] = useState<MvJob['scenes']>([]);
  const [showScenes, setShowScenes] = useState(false);
  const [introOffset, setIntroOffset] = useState(0);
  const [lyricsDraft, setLyricsDraft] = useState('');
  /** Unsaved edits in the lyrics editor: a poll must not overwrite them. */
  const [dirty, setDirty] = useState(false);

  const chapterTargets = useMemo(() => {
    const targets = new Map<string, MvJob['segments'][number]>();
    for (const segment of job?.segments || []) {
      for (const label of segment.lyrics?.section_labels || []) {
        if (!targets.has(label)) targets.set(label, segment);
      }
    }
    return [...targets].map(([label, segment]) => ({ label, segment }));
  }, [job?.segments]);

  function jumpToSegment(segmentId: string) {
    const target = document.getElementById(`mv-${jobId}-${segmentId}`);
    target?.scrollIntoView({ block: 'start' });
    target?.focus({ preventScroll: true });
  }

  const readySegments = (job?.segments || []).filter((segment, index) =>
    segment.beat && !segment.generation_id
      && (job?.continuation_mode === 'none' || mvPreviousReady(job?.segments[index - 1])),
  );
  const roles = job?.concept?.characters || [];
  const boundCount = roles.filter((_, index) => Boolean(characterBindings[index])).length;
  const selectedRoleIds = roles.map((_, index) => characterBindings[index]).filter(Boolean);
  const duplicateBindings = new Set(selectedRoleIds).size !== selectedRoleIds.length;
  const castingIssue = boundCount < roles.length
    ? `还差 ${roles.length - boundCount} 个角色，请逐一选择人物。`
    : duplicateBindings ? '同一人物不能绑定多个角色，请更换重复的人物。' : '';

  const refreshJobs = useCallback(async () => {
    try {
      setJobs(await listMvJobs());
    } catch (err) {
      reportFailure(err, { key: 'mv:jobs', action: '读取 MV 任务列表' });
    }
  }, []);

  const loadJob = useCallback(async (id: number, keepDraft = false) => {
    try {
      const next = await getMvJob(id);
      setJob(next);
      // The editor's three fields are the source of truth while they are dirty.
      if (!keepDraft) {
        setLyricsDraft(next.lyrics.raw);
        setIntroOffset(next.intro_offset_seconds);
        setCharacterBindings(next.character_bindings);
        setLeadSingerIds(next.lead_singer_ids);
        setScenes(next.scenes);
        setShowScenes(false);
        setDirty(false);
      }
      setError('');
      return next;
    } catch (err) {
      reportFailure(err, { key: 'mv:load', action: '读取 MV 任务' });
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshJobs();
  }, [refreshJobs]);

  useEffect(() => {
    setConceptDraft(null);
    setConceptError('');
    setBeatEditor(null);
    setBeatError('');
    if (jobId == null) {
      setJob(null);
      return;
    }
    void loadJob(jobId);
  }, [jobId, loadJob]);

  const generating = useMemo(
    () => (job?.segments || []).some((segment) => segment.generation?.status === 'processing'),
    [job],
  );

  useEffect(() => {
    if (jobId == null || !generating) return;
    const timer = setInterval(() => void loadJob(jobId, true), 3000);
    return () => clearInterval(timer);
  }, [jobId, generating, loadJob]);

  const run = useCallback(
    async (key: string, task: () => Promise<MvJob | null>) => {
      if (beatEditor) {
        setError('先保存或取消正在编辑的分镜，再执行其他操作。');
        return null;
      }
      if (dirty && key !== 'lyrics' && key !== 'create') {
        setError('先保存选角、场景和歌词设定，再执行后续操作。');
        return null;
      }
      setBusy(key);
      setError('');
      try {
        const next = await task();
        if (next) setJob(next);
        return next;
      } catch (err) {
        const message = err instanceof Error ? err.message : '操作失败';
        setError(message);
        reportFailure(err, { key: `mv:${key}`, action: 'MV 操作' });
        return null;
      } finally {
        setBusy('');
      }
    },
    [dirty, beatEditor],
  );

  const handleCreate = async () => {
    if (!audio) {
      setError('先选一首歌的音频文件');
      return;
    }
    const created = await run('create', () =>
      createMvJob({
        title: title.trim(),
        audio_url: audio.dataUri,
        lyrics,
        aspect_ratio: aspect,
        lead_singer_ids: newLeadSingerIds,
        intro_offset_seconds: newIntroOffset,
      }),
    );
    if (!created) return;
    setJobId(created.id);
    setCreating(false);
    setTitle('');
    setLyrics('');
    setAudio(null);
    setNewLeadSingerIds([]);
    setNewIntroOffset(0);
    await refreshJobs();
    notify.success({ message: 'MV 任务已建立' });
  };

  const handleSaveConcept = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!conceptDraft || jobId == null || busy) return;
    setBusy('concept-save');
    setConceptError('');
    try {
      const next = await updateMvConcept(jobId, conceptDraft);
      setJob(next);
      setConceptDraft(null);
      notify.success({ message: 'MV 概念已保存' });
    } catch (err) {
      setConceptError(err instanceof Error ? err.message : '保存失败，请重试');
    } finally {
      setBusy('');
    }
  };

  const handleSaveLyrics = () =>
    run('lyrics', async () => {
      const next = await updateMvJobLyrics(jobId!, {
        lyrics: lyricsDraft,
        character_bindings: (job?.concept?.characters || []).map((_, index) => characterBindings[index] || null),
        lead_singer_ids: leadSingerIds,
        scene_ids: scenes.map(scene => scene.id),
        intro_offset_seconds: introOffset,
      });
      setDirty(false);
      await refreshJobs();
      return next;
    });

  const handleConcept = () => run('concept', async () => {
    const next = await createMvConcept(jobId!);
    setCharacterBindings(next.character_bindings);
    return next;
  });
  const handleSaveBeat = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!beatEditor || jobId == null || busy) return;
    const { segmentId, draft } = beatEditor;
    setBusy(`beat-save:${segmentId}`);
    setBeatError('');
    try {
      const next = await updateMvSegmentBeat(jobId, segmentId, draft);
      setJob(current => current?.id === next.id ? next : current);
      setBeatEditor(null);
      notify.success({ message: `${segmentId} 分镜已保存` });
    } catch (err) {
      setBeatError(err instanceof Error ? err.message : '保存失败，请重试');
    } finally {
      setBusy('');
    }
  };

  const handlePlan = (segmentId: string) => run(`plan:${segmentId}`, () => planMvSegment(jobId!, segmentId));
  const handleSubmit = (segmentId: string) =>
    run(`submit:${segmentId}`, () => submitMvSegment(jobId!, segmentId));
  const handleContinuationMode = (mode: VideoContinuationMode) => {
    if (!job || busy) return;
    void run('continuation', () => updateMvContinuationMode(job.id, mode));
  };
  const handleAssemble = () => run('assemble', () => assembleMvJob(jobId!));

  const handlePlanAll = () =>
    run('plan-all', async () => {
      const next = await planAllMvSegments(jobId!);
      if (next.batch?.failed.length) {
        setError(
          `${next.batch.failed.map((entry) => entry.segment_id).join('、')} 的分镜没写出来：${next.batch.failed[0].message}`,
        );
      }
      return next;
    });

  /** 识别当前裁片，仅更新各片段歌词与局部时间参考。 */
  const handleTranscribe = () => {
    if (
      !window.confirm(
        '逐段识别当前裁好的音频，并与确认歌词核对、补齐漏词及剔除多余词？人工切点保持不变。',
      )
    ) {
      return;
    }
    void run('asr', async () => {
      const next = await transcribeMvMaster(jobId!, { replan: false });
      notify.success({
        message: '当前切片歌词已识别，人工切点保持不变',
      });
      return next;
    });
  };

  const handleTranscribeSegment = (segmentId: string) => {
    if (!window.confirm(`重新识别 ${segmentId} 的歌词时间？本地和 MiniMax 同时识别本段，自动选择结果并清除本段旧验收，保留切点、分镜和视频。需要 MiniMax ASR 密钥且可能产生费用；结果仍需试听核对。`)) return;
    void run(`asr:${segmentId}`, async () => {
      const next = await transcribeMvSegment(jobId!, segmentId);
      notify.success({ message: `${segmentId} 识别完成，请试听核对时间` });
      return next;
    });
  };

  const handleVerifyAll = () =>
    run('verify', async () => {
      const next = await verifyMvJob(jobId!);
      if (next.batch?.failed.length) {
        setError(
          `${next.batch.failed.map((entry) => entry.segment_id).join('、')} 验收失败：${next.batch.failed[0].message}`,
        );
      } else {
        notify.success({ message: `已验收 ${next.batch?.verified ?? 0} 段` });
      }
      return next;
    });

  const handleSubmitAll = () => {
    const pending = readySegments;
    if (!pending.length) return;
    if (
      !window.confirm(
        `本次生成 ${pending.length} 个已具备承接条件的片段，各产生一次视频生成费用。其余片段等待前段视频完成后，再次点击生成；不会自动提交。确定继续？`,
      )
    ) {
      return;
    }
    void run('submit-all', async () => {
      const next = await submitAllMvSegments(jobId!);
      notify.info({ message: `已提交 ${next.batch?.submitted ?? 0} 段，${next.batch?.waiting.length ?? 0} 段等待前段完成；不会自动提交。` });
      if (next.batch?.failed.length) {
        setError(
          `${next.batch.failed.map((entry) => entry.segment_id).join('、')} 提交失败：${next.batch.failed[0].message}`,
        );
      }
      return next;
    });
  };

  const openJob = (id: number) => {
    if (dirty && !window.confirm('歌词有未保存的改动，切换任务会丢掉它们。继续？')) return;
    setJobId(id);
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm('删除这个 MV 任务？母带、分段与已生成的片段都会一起删掉。')) return;
    try {
      await deleteMvJob(id);
      if (jobId === id) setJobId(null);
      await refreshJobs();
      notify.success({ message: '已删除' });
    } catch (err) {
      reportFailure(err, { key: 'mv:delete', action: '删除 MV 任务' });
    }
  };

  return (
    <main className="mv-page">
      <header className="mv-header">
        <button type="button" className="ghost-btn" onClick={onBack}>← 素材库</button>
        <div>
          <h1>MV 制作</h1>
          <p>一首歌 → 整数秒片段 → 每段一条分镜与一次视频生成 → 合成成片。母带是唯一时钟。</p>
        </div>
        <button type="button" className="primary-btn" onClick={() => setCreating((value) => !value)}>
          {creating ? '收起' : '新建 MV'}
        </button>
      </header>

      <div className="mv-layout">
        <aside className="mv-side">
          <h2>任务</h2>
          <div className="mv-job-list">
            {jobs.length === 0 && <p className="mv-muted">还没有 MV 任务。</p>}
            {jobs.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`mv-job-item${entry.id === jobId ? ' is-active' : ''}`}
                onClick={() => openJob(entry.id)}
              >
                <strong>{entry.title || entry.source_filename || `MV #${entry.id}`}</strong>
                <span>
                  {clock(entry.source_duration_seconds)} · {entry.segment_count} 段
                </span>
                {entry.error_message && <em className="mv-bad">{entry.error_message}</em>}
              </button>
            ))}
          </div>

          {creating && (
            <section className="mv-card">
              <h3>新建 MV</h3>
              <label className="mv-field">
                <span>歌曲标题</span>
                <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Unexpected Love" />
              </label>
              <label className="mv-field">
                <span>歌曲音频</span>
                <input
                  type="file"
                  accept="audio/*,.mp3,.wav,.m4a,.flac"
                  onChange={async (event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    setAudio({ name: file.name, dataUri: await readFileAsDataUri(file) });
                  }}
                />
              </label>
              {audio && <p className="mv-muted">{audio.name}</p>}
              <label className="mv-field">
                <span>歌词（可从 .md 导入）</span>
                <textarea
                  rows={8}
                  value={lyrics}
                  onChange={(event) => setLyrics(event.target.value)}
                  placeholder="一行一句；中文翻译写下一行会自动当成译文。"
                />
              </label>
              <label className="mv-field">
                <span>导入歌词文件</span>
                <input
                  type="file"
                  accept=".md,.txt,.lrc"
                  onChange={async (event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    setLyrics(await file.text());
                  }}
                />
              </label>
              <label className="mv-field">
                <span>画幅</span>
                <select value={aspect} onChange={(event) => setAspect(event.target.value)}>
                  {ASPECTS.map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label className="mv-field">
                <span>前奏留白（秒）</span>
                <input
                  type="number"
                  min={0}
                  max={600}
                  value={newIntroOffset}
                  onChange={(event) => setNewIntroOffset(Math.max(0, Number(event.target.value) || 0))}
                />
              </label>
              <div className="mv-field">
                <span>选角</span>
                <CharacterPicker label="主唱选角" selected={newLeadSingerIds} onChange={setNewLeadSingerIds} />
                <small>主唱可多选；生成概念后，再按概念中的角色逐一绑定出镜人物。</small>
              </div>
              <button type="button" className="primary-btn" disabled={busy === 'create'} onClick={handleCreate}>
                {busy === 'create' ? '正在建立…' : '建立任务'}
              </button>
            </section>
          )}
        </aside>

        <section className="mv-main">
          {!job && (
            <p className="mv-muted">
              左侧选一个任务，或新建一个。顺序：填歌词 → 生成 MV 概念 → 逐段写分镜 → 逐段生成视频 → 合成成片。
            </p>
          )}

          {job && (
            <>
              <MvManualSplit key={job.id} job={job} busy={Boolean(busy)} onSave={cuts => run('split', async () => {
                const next = await splitMvJob(job.id, cuts);
                await refreshJobs();
                notify.success({ message: `已按人工切点重切 ${next.segments.length} 段，旧分镜与视频已弃用` });
                return next;
              })} />
              <section className="mv-card mv-song">
                <div className="mv-song-head">
                  <div>
                    <h2>{job.title || job.source.filename || `MV #${job.id}`}</h2>
                    <p className="mv-muted">
                      {job.source.filename} · 原曲 {clock(job.source.duration_seconds)} · 生产时间轴{' '}
                      {clock(job.timeline.production_timeline_seconds)} · {job.timeline.segment_count} 段 ·{' '}
                      {job.aspect_ratio || '16:9'}
                    </p>
                  </div>
                  {job.master.url && <audio controls preload="metadata" src={job.master.url} aria-label="母带音频" />}
                </div>
                <div className="mv-song-meta">
                  <span>母带 48kHz / 立体声</span>
                  {job.timeline.discarded_tail_seconds > 0 && (
                    <span>末尾舍弃 {job.timeline.discarded_tail_seconds.toFixed(2)} 秒</span>
                  )}
                  <button type="button" className="ghost-btn" onClick={() => void handleDelete(job.id)}>删除任务</button>
                </div>
              </section>

              {error && <p className="mv-error" role="alert">{error}</p>}

              <section className="mv-card">
                <div className="mv-card-head">
                  <h3>MV 概念</h3>
                  {!conceptDraft && <div className="mv-concept-actions">
                    {job.concept && <button type="button" className="ghost-btn" disabled={Boolean(busy)} onClick={() => {
                      const { title, logline, visual_world, style_lead } = job.concept!;
                      setConceptDraft({ title, logline, visual_world, style_lead });
                      setConceptError('');
                    }}>编辑</button>}
                    <button type="button" className="ghost-btn" disabled={Boolean(busy)} onClick={handleConcept}>
                      {busy === 'concept' ? '正在生成…' : job.concept ? '重做概念' : '生成概念'}
                    </button>
                  </div>}
                </div>
                {conceptDraft ? (
                  <form className="mv-concept-editor" onSubmit={handleSaveConcept}>
                    <fieldset disabled={Boolean(busy)}>
                      <label>MV 标题<input required maxLength={200} value={conceptDraft.title} onChange={event => setConceptDraft({ ...conceptDraft, title: event.target.value })} /></label>
                      <label>一句话概述<textarea required maxLength={600} rows={2} value={conceptDraft.logline} onChange={event => setConceptDraft({ ...conceptDraft, logline: event.target.value })} /></label>
                      <label>视觉世界<textarea required maxLength={4000} rows={5} value={conceptDraft.visual_world} onChange={event => setConceptDraft({ ...conceptDraft, visual_world: event.target.value })} /></label>
                      <label>影像质感<textarea required maxLength={600} rows={2} value={conceptDraft.style_lead} onChange={event => setConceptDraft({ ...conceptDraft, style_lead: event.target.value })} /></label>
                    </fieldset>
                    <p className="mv-muted">保存后用于后续分镜；已有分镜和视频不会自动重做。角色与选角绑定保持不变。</p>
                    {conceptError && <p className="mv-error" role="alert">{conceptError}</p>}
                    <div className="mv-concept-actions">
                      <button type="button" className="ghost-btn" disabled={busy === 'concept-save'} onClick={() => { setConceptDraft(null); setConceptError(''); }}>取消</button>
                      <button type="submit" className="primary-btn" disabled={Boolean(busy) || Object.values(conceptDraft).some(value => !value.trim())}>{busy === 'concept-save' ? '保存中…' : '保存概念'}</button>
                    </div>
                  </form>
                ) : job.concept ? (
                  <div className="mv-concept">
                    <p className="mv-concept-title">{job.concept.title}</p>
                    <p>{job.concept.logline}</p>
                    <p>{job.concept.visual_world}</p>
                    <p className="mv-muted">影像质感：{job.concept.style_lead}</p>
                    {job.concept.characters.length > 0 && <p className="mv-muted">出镜角色：{job.concept.characters.map(entry => entry.name).join('、')} · 在下方完成选角</p>}
                  </div>
                ) : (
                  <p className="mv-muted">还没有概念。概念决定这支 MV 的人物、地点与影像质感，所有段落共用它。</p>
                )}
              </section>

              <section className="mv-card mv-casting" aria-labelledby="mv-casting-title">
                <div className="mv-card-head">
                  <div><h3 id="mv-casting-title">选角与场景</h3><p className="mv-muted">先固定谁来演，再决定谁来唱、在哪里拍。</p></div>
                  <span className={`mv-casting-status ${castingIssue ? 'is-pending' : ''}`}>{roles.length ? `角色绑定 ${boundCount} / ${roles.length}` : '等待概念'}</span>
                </div>
                <div className="mv-casting-section">
                  <div className="mv-casting-heading"><h4>出镜角色</h4><span>一角一人 · 单选</span></div>
                  {roles.length ? <div className="mv-role-list">{roles.map((role, index) => {
                    const bound = characterBindings[index];
                    const duplicate = Boolean(bound && selectedRoleIds.filter(id => id === bound).length > 1);
                    return <div className={`mv-role-row ${duplicate ? 'has-error' : ''}`} key={`${index}-${role.name}`}>
                      <div className="mv-role-identity"><span className="mv-role-number">{String(index + 1).padStart(2, '0')}</span><div><div className="mv-role-title"><strong>{role.name}</strong><span className={duplicate ? 'mv-bad' : bound ? 'mv-role-ready' : 'mv-role-pending'}>{duplicate ? '人物重复' : bound ? '已选择' : '待绑定'}</span></div><details className="mv-reference-details"><summary>角色设定</summary><p>{role.description}</p><small>仅供选角参考，不写入分镜正文。</small></details></div></div>
                      <CharacterPicker single label={`${bound ? '更换' : '选择'}${role.name}的人物`} selected={bound ? [bound] : []} disabled={Boolean(busy)} onChange={ids => {
                        setCharacterBindings(previous => { const next = [...previous]; next[index] = ids[0] || null; return next; });
                        setDirty(true);
                      }} />
                    </div>;
                  })}</div> : <p className="mv-casting-empty">先在上方生成概念，角色确定后会在这里显示固定绑定位。</p>}
                </div>
                <div className="mv-casting-section mv-casting-support">
                  <div><div className="mv-casting-heading"><h4>演唱人员</h4><span>可多选</span></div><p className="mv-muted">选中的人物跟随母带演唱；同一人也可绑定出镜角色。</p></div>
                  <CharacterPicker label="选择主唱" selected={leadSingerIds} disabled={Boolean(busy)} onChange={ids => { setLeadSingerIds(ids); setDirty(true); }} />
                </div>
                <div className="mv-casting-section">
                  <div className="mv-casting-heading"><div><h4>拍摄场景 <span>{scenes.length} / 8</span></h4><p className="mv-muted">选择已有场景，或进入场景库创建参考图。</p></div><button type="button" className="ghost-btn" disabled={Boolean(busy) || scenes.length >= 8} onClick={() => setShowScenes(true)}>添加场景</button></div>
                  {scenes.length ? <div className="mv-scene-list">{scenes.map(scene => <div className="mv-scene-row" key={scene.id}><details className="mv-reference-details"><summary>{scene.name}</summary><p>{scene.description}</p></details><button type="button" className="ghost-btn" aria-label={`移除场景${scene.name}`} disabled={Boolean(busy)} onClick={() => { setScenes(previous => previous.filter(item => item.id !== scene.id)); setDirty(true); }}>移除</button></div>)}</div> : <p className="mv-casting-empty">尚未选择场景，可添加后固定画面环境。</p>}
                  {scenes.length >= 8 && <p className="mv-muted">已选满 8 个场景，移除一个后可继续添加。</p>}
                </div>
                <div className="mv-casting-footer">
                  <p className={castingIssue ? 'mv-casting-warning' : 'mv-muted'} role="status">{busy === 'lyrics' ? '正在保存选角与场景…' : castingIssue || (!job.concept ? '先生成概念以确定角色；主唱和场景可提前选择并保存。' : dirty ? '有未保存的修改，保存后用于后续分镜与视频。' : '当前设定已保存。修改不会自动重做已有分镜与视频。')}</p>
                  <button type="button" className="primary-btn" disabled={!dirty || Boolean(busy) || Boolean(castingIssue)} onClick={handleSaveLyrics}>{busy === 'lyrics' ? '保存中…' : '保存设定'}</button>
                </div>
                {busy && busy !== 'lyrics' && <p className="mv-muted">当前任务执行中，完成后可修改选角与场景。</p>}
                {showScenes && <SceneLibrary target={job.title || 'MV'} seed={job.concept ? { name: `${job.concept.title} · 场景`, description: job.concept.visual_world } : undefined} onClose={() => setShowScenes(false)} onUse={async profile => { setScenes(previous => [...previous.filter(scene => scene.id !== profile.id), { id: profile.id, name: profile.name, description: profile.description, imageUrl: profile.imageUrl }]); setDirty(true); }} />}
              </section>

              <section className="mv-card">
                <div className="mv-card-head">
                  <h3>歌曲结构</h3>
                  <span className="mv-muted">
                    {job.lyrics.line_count} 行歌词 · {job.lyrics.sections.length} 段 · {job.lyrics.groups.length} 个重复段
                  </span>
                </div>
                {job.lyrics.sections.length ? (
                  <ol className="mv-sections">
                    {job.lyrics.sections.map((section) => (
                      <li key={section.id}>
                        <strong>{section.label}</strong>
                        <span>第 {section.lineStart}–{section.lineEnd} 行 · {section.lineCount} 句</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="mv-muted">没有歌词。填入歌词后会自动识别副歌与段落。</p>
                )}
                <div className="mv-lyrics-tools">
                  <button type="button" className="ghost-btn" onClick={() => setShowLyrics((value) => !value)}>
                    {showLyrics ? '收起歌词' : '编辑歌词'}
                  </button>
                  <label className="mv-inline">
                    <span>前奏留白（秒）</span>
                    <input
                      type="number"
                      min={0}
                      max={600}
                      value={introOffset}
                      onChange={(event) => {
                        setIntroOffset(Math.max(0, Number(event.target.value) || 0));
                        setDirty(true);
                      }}
                    />
                  </label>

                </div>
                {showLyrics && (
                  <div className="mv-lyrics-editor">
                    <textarea
                      rows={12}
                      value={lyricsDraft}
                      onChange={(event) => {
                        setLyricsDraft(event.target.value);
                        setDirty(true);
                      }}
                    />
                    <button type="button" className="primary-btn" disabled={busy === 'lyrics'} onClick={handleSaveLyrics}>
                      {busy === 'lyrics' ? '保存中…' : dirty ? '保存歌词（未保存）' : '保存歌词'}
                    </button>
                  </div>
                )}
              </section>

              <section className="mv-card">
                <div className="mv-card-head">
                  <h3>分段与生成</h3>
                  <div className="mv-batch">
                    <span className="mv-muted">先在页面上方试听并确认人工切点；唯一音轨 ref_audio_0 为本段切片，人物卡声音不参与</span>
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={busy === 'asr'}
                      title="逐段识别实际切好的音频，按本段听到的歌词显示时间参考"
                      onClick={handleTranscribe}
                    >
                      {busy === 'asr' ? '正在逐段识别…' : job.asr ? '更新 ASR 时间参考' : '识别切片歌词'}
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={busy === 'plan-all' || !job.concept}
                      title={job.concept ? '' : '先定下 MV 概念'}
                      onClick={handlePlanAll}
                    >
                      {busy === 'plan-all' ? '正在写分镜…' : '全部写分镜'}
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={busy === 'submit-all' || readySegments.length === 0}
                      onClick={handleSubmitAll}
                    >
                      {busy === 'submit-all' ? '正在提交…' : `生成可承接片段（${readySegments.length}）`}
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={busy === 'verify' || !job.asr}
                      title={job.asr ? '' : '先听母带，才有验收依据'}
                      onClick={handleVerifyAll}
                    >
                      {busy === 'verify' ? '正在验收…' : '验收全部'}
                    </button>
                  </div>
                </div>
                <label className="mv-inline">
                  <span>接帧方式</span>
                  <select
                    aria-label="接帧方式"
                    value={job.continuation_mode || 'last_frame'}
                    disabled={Boolean(busy)}
                    onChange={event => handleContinuationMode(event.target.value as VideoContinuationMode)}
                  >
                    {VIDEO_CONTINUATION_OPTIONS.map(option => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
                {job.asr ? (
                  <p className="mv-muted">
                    音频识别参考：{job.asr.line_count} 句 · {job.asr.model} · {clock(job.asr.duration)}
                    {job.auto_verify ? ' · 验收不过会自动重生成（每段最多 ' + job.max_verify_attempts + ' 次）' : ' · 自动重生成已暂停'}
                  </p>
                ) : (
                  <p className="mv-muted">
                    还没有听母带：现在的歌词时间是按字数摊的，画面开口会和母带错开。先点「听母带对时」。
                  </p>
                )}
                {job.segments.length > 0 && (
                  <nav className="mv-segment-nav" aria-label="分段快速定位">
                    <strong>快速定位</strong>
                    {chapterTargets.length > 0 && (
                      <label className="mv-inline">
                        <span>章节</span>
                        <select value="" onChange={(event) => jumpToSegment(event.target.value)}>
                          <option value="" disabled>选择章节 · {chapterTargets.length} 章</option>
                          {chapterTargets.map(({ label, segment }) => (
                            <option key={label} value={segment.segment_id}>
                              {label} · {clock(segment.start_seconds)} · {segment.segment_id}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="mv-inline">
                      <span>片段</span>
                      <select value="" onChange={(event) => jumpToSegment(event.target.value)}>
                        <option value="" disabled>选择片段 · {job.segments.length} 段</option>
                        {job.segments.map((segment) => (
                          <option key={segment.segment_id} value={segment.segment_id}>
                            {segment.segment_id} · {clock(segment.start_seconds)}–{clock(segment.end_seconds)} · {segmentState(segment).label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </nav>
                )}
                <div className="mv-segments">
                  {job.segments.map((segment, index) => {
                    const state = segmentState(segment);
                    const previous = job.segments[index - 1];
                    const continuation = Boolean(previous?.cues?.lines.some((line) => line.continues_to_next) || segment.cues?.lines.some((line) => line.continues_from_previous));
                    const mode = job.continuation_mode || 'last_frame';
                    const blocked = Boolean(previous && mode !== 'none' && !mvPreviousReady(previous));
                    return (
                      <article key={segment.segment_id} id={`mv-${job.id}-${segment.segment_id}`} className="mv-segment" tabIndex={-1} aria-label={`${segment.segment_id} 分镜`}>
                        <header>
                          <div>
                            <strong>{segment.segment_id}</strong>
                            <span className="mv-muted">
                              {clock(segment.start_seconds)}–{clock(segment.end_seconds)} · {segment.duration_seconds}s
                              {segment.lyrics?.section_labels.length
                                ? ` · ${segment.lyrics.section_labels.join('、')}`
                                : ''}
                            </span>
                          </div>
                          <span className={`mv-state is-${state.tone}`}>{state.label}</span>
                        </header>
                        {!previous ? null : mode === 'none' ? (
                          <p className="mv-continuity">
                            <b>不接入画面</b>
                            {`不接 ${previous.segment_id} 的末帧或接触表，按人物原型、场景与本段分镜生成。`}
                            {continuation && ' 跨段续唱按母带切片对齐口型。'}
                          </p>
                        ) : (
                          <p className={`mv-continuity${blocked ? ' is-waiting' : ''}`}>
                            <b>{mode === 'contact_sheet' ? (continuation ? '续唱 + 分镜图' : '末秒分镜图') : (continuation ? '续唱强制承接' : '末帧指明为首帧')}</b>
                            {blocked
                              ? `等待 ${previous.segment_id} 生成并下载完成，才能提取其${mode === 'contact_sheet' ? '末秒 12 帧分镜图' : '成片末帧'}并生成本段。`
                              : mode === 'contact_sheet'
                                ? `生成时附带 ${previous.segment_id} 末秒 12 帧分镜图作补充图片（按 H3 规范不当首帧），核对运动后以文字接续。`
                                : `生成时自动提取 ${previous.segment_id} 成片保留区间的最后一帧作为参考图并指明为开场首帧。`}
                            {continuation && ' 同一演唱者、口型与动作连续，禁止切镜或重新起唱。'}
                          </p>
                        )}
                        {!segment.cues && job.manual_boundaries && <p className="mv-muted">当前切片尚未识别歌词，请点击「更新 ASR 时间参考」。</p>}
                        {segment.cues && (
                          <div className="mv-cues">
                            <p className="mv-muted">
                              本段音频识别参考（时间请试听核对）：
                              {segment.cues.first_vocal_seconds == null
                                ? segment.cues.lines.length ? '歌词已补齐，切片时间待试听核对' : '未识别出歌词，请试听核对'
                                : `第 ${segment.cues.first_vocal_seconds.toFixed(2)}s 开口${segment.cues.lines[0]?.words?.every(word => !word.matched) ? '（补齐参考，待核对）' : ''}`}
                            </p>
                            {segment.cues.asr_warning && <p className="mv-muted">⚠ {segment.cues.asr_warning}</p>}
          {segment.cues.lines.map((line, index) => (
                              <p key={index} className="mv-cue-line">
                                <span>
                                  {line.start.toFixed(2)}–{line.end.toFixed(2)}s
                                </span>
                                <span title={line.original_text}>
                                  {line.continues_from_previous && <small>接上段 · </small>}
                                  {line.text || line.asr_text}
                                  {line.continues_to_next && <small> · 下段续唱</small>}
                                  {line.words?.some((word) => word.estimated) && <small>{line.words.every(word => !word.matched) ? ' · 漏识别补齐，时间待核对' : ' · 部分识别或时间估计，待核对'}</small>}
                                </span>
                              </p>
                            ))}
                          </div>
                        )}
                        {segment.lyrics?.text && <pre className="mv-lyric">{segment.lyrics.text}</pre>}
                        {beatEditor?.segmentId === segment.segment_id ? (
                          <form className="mv-concept-editor" aria-label={`${segment.segment_id} 分镜编辑`} onSubmit={handleSaveBeat}>
                            <fieldset disabled={Boolean(busy)}>
                              {([
                                ['visual', '画面', 2000, 4],
                                ['action', '动作', 2000, 4],
                                ['camera', '摄影', 1000, 3],
                                ['lyric_focus', '关键句（可选，逐字引用本段歌词）', 400, 2],
                                ['continuity', '衔接说明', 1000, 3],
                              ] as const).map(([key, label, maxLength, rows]) => <label key={key}>{label}<textarea autoFocus={key === 'visual'} required={key !== 'lyric_focus'} maxLength={maxLength} rows={rows} value={beatEditor.draft[key]} onChange={event => setBeatEditor({ ...beatEditor, draft: { ...beatEditor.draft, [key]: event.target.value } })} /></label>)}
                            </fieldset>
                            <p className="mv-muted">保存后用于下次生成本段及后续分镜；已有视频不会自动重新生成。请先保存或取消，再编辑其他段。</p>
                            {beatError && <p className="mv-error" role="alert">{beatError}</p>}
                            <div className="mv-concept-actions">
                              <button type="button" className="ghost-btn" disabled={Boolean(busy)} onClick={() => { setBeatEditor(null); setBeatError(''); }}>取消</button>
                              <button type="submit" className="primary-btn" disabled={Boolean(busy) || (['visual', 'action', 'camera', 'continuity'] as const).some(key => !beatEditor.draft[key].trim())}>{busy === `beat-save:${segment.segment_id}` ? '保存中…' : '保存分镜'}</button>
                            </div>
                          </form>
                        ) : segment.beat && (
                          <div className="mv-beat">
                            <p><b>画面</b><span>{segment.beat.visual}</span></p>
                            <p><b>动作</b><span>{segment.beat.action}</span></p>
                            <p><b>摄影</b><span>{segment.beat.camera}</span></p>
                            {segment.beat.lyric_focus && <p><b>关键句</b><span>{segment.beat.lyric_focus}</span></p>}
                            <p><b>衔接</b><span>{segment.beat.continuity}</span></p>
                          </div>
                        )}
                        {segment.video_url && <video controls preload="metadata" src={segment.video_url} />}
                        {segment.generation?.error_message && (
                          <p className="mv-bad">{segment.generation.error_message}</p>
                        )}
                        <div className="mv-segment-actions">
                          {segment.audio_url && (
                            <audio controls preload="metadata" src={segment.audio_url} aria-label={`${segment.segment_id} 音频`} />
                          )}
                          <div className="mv-segment-buttons">
                          {segment.beat && <button type="button" className="ghost-btn" disabled={Boolean(busy) || Boolean(beatEditor)} onClick={() => {
                            const { visual, action, camera, lyric_focus, continuity } = segment.beat!;
                            setBeatEditor({ segmentId: segment.segment_id, draft: { visual, action, camera, lyric_focus, continuity } });
                            setBeatError('');
                          }}>编辑分镜</button>}
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={!job.asr || !job.manual_boundaries || !segment.audio_url || Boolean(busy)}
                            title={!job.asr || !job.manual_boundaries ? '先确认人工切点并识别全部切片' : ''}
                            onClick={() => handleTranscribeSegment(segment.segment_id)}
                          >
                            {busy === `asr:${segment.segment_id}` ? '识别中…' : '重新 ASR'}
                          </button>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy === `plan:${segment.segment_id}`}
                            onClick={() => void handlePlan(segment.segment_id)}
                          >
                            {busy === `plan:${segment.segment_id}` ? '写分镜中…' : segment.beat ? '重写分镜' : '写分镜'}
                          </button>
                          <button
                            type="button"
                            className="primary-btn"
                            disabled={!segment.beat || blocked || busy === `submit:${segment.segment_id}`}
                            title={blocked ? `先完成并下载 ${previous?.segment_id}，用于提取接帧画面` : segment.beat ? '' : '先写分镜'}
                            onClick={() => void handleSubmit(segment.segment_id)}
                          >
                            {busy === `submit:${segment.segment_id}` ? '提交中…' : segment.generation_id ? '重新生成' : '生成这段'}
                          </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>

              <section className="mv-card">
                <div className="mv-card-head">
                  <h3>成片</h3>
                  <button type="button" className="primary-btn" disabled={busy === 'assemble'} onClick={handleAssemble}>
                    {busy === 'assemble' ? '合成中…' : '合成成片'}
                  </button>
                </div>
                {job.assembly ? (
                  <>
                    <p className="mv-muted">
                      {job.assembly.segment_count} 段 · {clock(job.assembly.duration_seconds)} · 母带音频已对轴
                    </p>
                    <video controls src={job.assembly.url} />
                  </>
                ) : (
                  <p className="mv-muted">所有段落生成完成后，在这里把片段按秒长裁回、拼接并铺上母带音频。</p>
                )}
              </section>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
