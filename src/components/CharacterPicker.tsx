import { useCallback, useEffect, useId, useRef, useState, type ClipboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronLeft, ImageIcon, Plus, Search, Users, X } from 'lucide-react';
import { API_BASE_URL, analyzeCharacterProfileImage, createCharacterProfileFromImage, createCharacterProfileFromVideo, deleteCharacterProfile, extractCharacterVideoFrames, generateCharacterTurnaround, getCharacterTurnaround, continueCharacterTurnaround, reselectCharacterTurnaround, getGeneration, listCharacterProfileNames, listCharacterProfiles, listTurnaroundEngines, saveCharacterProfile, uploadVchatVideo, type CharacterProfile, type CharacterVideoFrameCandidate } from '../api';
import { characterReferenceError, characterImageUrls, randomCharacterName, type CharacterNameStyle, type CharacterSnapshot } from '../../shared/character-profiles';
import { DEFAULT_TURNAROUND_ENGINE, type TurnaroundEngineOption } from '../../shared/turnaround-engines';
import { CHARACTER_VIDEO_STEPS } from '../../shared/character-video-tasks';
import { KeyframePickerView, type KeyframePickerSelection } from './KeyframePickerView';
import './CharacterPicker.css';
const mediaUrl = (url: string) => url.startsWith('/media/') ? `${API_BASE_URL}${url}` : url;
interface Props { selected: string[]; onChange(ids: string[]): void; onValidityChange?(message: string): void; images?: string[]; audios?: string[]; imageLimit?: number; disabled?: boolean;
  /**
   * `dialog`（默认）是生成栏里的弹窗；`page` 把同一套人物库铺进独立页面，
   * 不做遮罩、不锁滚动、不显示「本次已选」页脚，关闭按钮改成离开页面。
   */
  variant?: 'dialog' | 'page';
  label?: string;
  single?: boolean;
  onRequestClose?(): void;
}
const empty = { id: '', name: '', description: '', imageUrl: '', audioUrl: '' };
/** 人物图片允许的 MIME。剪贴板里的截图没有可靠文件名，粘贴按类型判断，选择文件仍看扩展名。 */
const characterImageTypes = ['image/jpeg', 'image/png', 'image/webp'];
/** 图片建档一次最多选几张：同一角色的多张照片会一起分析，按选择顺序拼成一张参考图。 */
const CHARACTER_IMAGE_LIMIT = 6;
/** 图片的本地唯一键：同名同大小同修改时间视为同一张，避免重复选择拼出两格一样的视角。 */
const imageFileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;
/** 从视频建档可选的抽帧数：服务端接受 2–12，默认 6；太少会漏掉短暂入镜。 */
const characterVideoFrameCounts = Array.from({ length: 11 }, (_, index) => index + 2);
/** 人物库一页的条数：翻页换掉整页内容，不累加。 */
const CHARACTER_PAGE_SIZE = 50;
/** 三视图生成的回填结果由服务端写进 meta；精简载荷只保留这两个标量，轮询据此判断回填成败。 */
function attachState(raw?: string | null) {
  try {
    const meta = JSON.parse(raw || '{}') as { character_attach_ok?: unknown; character_attach_message?: unknown };
    if (meta.character_attach_ok === undefined || meta.character_attach_ok === null) return null;
    return { ok: Number(meta.character_attach_ok) === 1, message: typeof meta.character_attach_message === 'string' ? meta.character_attach_message : '' };
  } catch { return null; }
}
export function CharacterSnapshots({ characters }: { characters: CharacterSnapshot[] }) {
  if (!characters.length) return null;
  return <details className="cp-snapshots"><summary>本任务人物原型快照 · {characters.length} 人</summary><p className="cp-hint">创建计划时固定；人物库后续改动不会修改本任务。声音未绑定时只固定外观。</p><div className="cp-list">{characters.map(character => <article key={character.id} className="cp-item"><strong>{character.name}</strong>{character.imageUrl && <img src={mediaUrl(character.imageUrl)} alt={`${character.name}的原型快照`} />}<p>{character.description}</p>{character.audioUrl ? <audio controls preload="metadata" src={mediaUrl(character.audioUrl)} aria-label={`${character.name}的声音快照`} /> : <small>未绑定声音样本</small>}</article>)}</div></details>;
}
export function CharacterPicker({ selected, onChange, onValidityChange, images = [], audios = [], imageLimit = 9, disabled = false, variant = 'dialog', onRequestClose, label = '人物原型', single = false }: Props) {
  const pageMode = variant === 'page';
  const [open, setOpen] = useState(pageMode);
  const [items, setItems] = useState<CharacterProfile[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  /** 服务端给出的总数；null 表示还没读到，只在首屏之前出现。 */
  const [total, setTotal] = useState<number | null>(null);
  /** 0 基页码：一页 CHARACTER_PAGE_SIZE 个，翻页只换这一页的内容，不动已勾选。 */
  const [page, setPage] = useState(0);
  /** 正在按 id 补取已勾选的人物；这期间不能把「还没取到」当成「原型不存在」。 */
  const [resolvingIds, setResolvingIds] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [error, setError] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [draft, setDraft] = useState<typeof empty | null>(null);
  const [turnaround, setTurnaround] = useState<{ id: string; name: string; generationId: number } | null>(null);
  const [turnaroundNote, setTurnaroundNote] = useState('');
  const [turnaroundPhase, setTurnaroundPhase] = useState('正在生成三视图');
  const [retryTurnaround, setRetryTurnaround] = useState<{ id: string; name: string; generationId: number } | null>(null);
  /** 已完成但选帧结果不对时，用同一段视频重跑后处理（不重新生成视频）。 */
  const [reselectTask, setReselectTask] = useState<{ id: string; name: string; generationId: number } | null>(null);
  const [engines, setEngines] = useState<TurnaroundEngineOption[]>([]);
  const [engineId, setEngineId] = useState<string>(DEFAULT_TURNAROUND_ENGINE);
  const [engineNote, setEngineNote] = useState('');
  const [videoOpen, setVideoOpen] = useState(false);
  const [videoBusy, setVideoBusy] = useState(false);
  const [videoNote, setVideoNote] = useState('');
  const [videoWithTurnaround, setVideoWithTurnaround] = useState(true);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoFrameLimit, setVideoFrameLimit] = useState(6);
  const [videoUploadUrl, setVideoUploadUrl] = useState('');
  const [videoFrames, setVideoFrames] = useState<CharacterVideoFrameCandidate[] | null>(null);
  const [videoSelectedTimes, setVideoSelectedTimes] = useState<number[]>([]);
  const [frameEditorOpen, setFrameEditorOpen] = useState(false);
  const [videoDurationSeconds, setVideoDurationSeconds] = useState(0);  const [imageOpen, setImageOpen] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageFiles, setImageFiles] = useState<File[]>([]);
  const [imageDatas, setImageDatas] = useState<string[]>([]);
  const [imageName, setImageName] = useState('');
  const [imageWithTurnaround, setImageWithTurnaround] = useState(false);
  // 建档时的自定义描述：优先级最高，冲突处覆盖模型看图写出来的描述。
  const [customDescription, setCustomDescription] = useState('');
  const [query, setQuery] = useState('');
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const [focusId, setFocusId] = useState('');
  const [notice, setNotice] = useState('');
  const [draftBaseline, setDraftBaseline] = useState('');
  const [discardTarget, setDiscardTarget] = useState<'close' | 'detail' | null>(null);
  /** 随机姓名的风格；「随机姓名」按钮按它生成，避开库里（含停用）已用的名字。 */
  const [nameStyle, setNameStyle] = useState<CharacterNameStyle>('mixed');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const requestVersion = useRef(0);
  const detailScrollRef = useRef<HTMLDivElement>(null);
  const imageGridRef = useRef<HTMLDivElement>(null);
  const libraryScrollRef = useRef<HTMLDivElement>(null);
  const frameDialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  /**
   * 人物库一次只取一页（CHARACTER_PAGE_SIZE 个）。翻页不清空已勾选的人：
   * 已选但不在本页的原型靠 known 缓存解析名称与停用状态，不被报成「原型不存在」。
   */
  const [known, setKnown] = useState<Map<string, CharacterProfile>>(() => new Map());
  const remember = useCallback((list: CharacterProfile[]) => {
    if (!list.length) return;
    setKnown(previous => { const next = new Map(previous); for (const profile of list) next.set(profile.id, profile); return next; });
  }, []);
  const pageRef = useRef(0);
  pageRef.current = page;
  const queryRef = useRef('');
  queryRef.current = query;
  const load = useCallback(async (target: number): Promise<void> => {
    const version = ++requestVersion.current;
    const wanted = Math.max(target, 0);
    const offset = wanted * CHARACTER_PAGE_SIZE;
    setLoading(true); setError('');
    try {
      const result = await listCharacterProfiles({ includeArchived, query: queryRef.current, limit: CHARACTER_PAGE_SIZE, offset });
      if (version !== requestVersion.current) return;
      remember(result.items);
      // 删到本页空了（offset 已越过总数）就退回上一页，别让人停在一张空页上。
      if (!result.items.length && offset > 0) {
        const back = wanted - 1;
        const previous = await listCharacterProfiles({ includeArchived, query: queryRef.current, limit: CHARACTER_PAGE_SIZE, offset: back * CHARACTER_PAGE_SIZE });
        if (version !== requestVersion.current) return;
        remember(previous.items);
        setItems(previous.items);
        setTotal(previous.total);
        setPage(back);
        setLoaded(true);
        return;
      }
      setItems(result.items);
      setTotal(result.total);
      setPage(wanted);
      setLoaded(true);
    } catch (cause) { if (version === requestVersion.current) setError(cause instanceof Error ? cause.message : '人物库读取失败'); }
    finally { if (version === requestVersion.current) setLoading(false); }
  }, [includeArchived, remember]);
  const refresh = useCallback(() => load(pageRef.current), [load]);
  useEffect(() => { if (open) void load(0); }, [open, includeArchived, load]);
  /**
   * 搜索交给服务端：以前只在已加载的那一页里做字符串匹配，
   * 超出首批条数的人物搜名字也搜不出来。输入停顿 250ms 再请求，结果从第 1 页开始。
   */
  const lastQuery = useRef('');
  useEffect(() => {
    if (!open) { lastQuery.current = query; return; }
    const term = query.trim();
    if (term === lastQuery.current.trim()) return;
    lastQuery.current = query;
    const timer = setTimeout(() => void load(0), term ? 250 : 0);
    return () => clearTimeout(timer);
  }, [open, query, load]);
  /**
   * 勾选过、但当前页（或当前搜索结果）里没有的人物：按 id 补一次。
   * 面板关着时也要跑——入口 chip 上的名字靠它解析，否则翻页/换页后会显示成「已选人物」。
   */
  useEffect(() => {
    const missing = [...new Set([...selected, ...pendingIds])].filter(id => !items.some(profile => profile.id === id) && !known.has(id));
    if (!missing.length) return;
    setResolvingIds(true);
    void listCharacterProfiles({ ids: missing })
      .then(result => remember(result.items))
      .catch(() => undefined)
      .finally(() => setResolvingIds(false));
  }, [selected, pendingIds, items, known, remember]);
  /**
   * 三视图引擎目录：只在打开人物库时读一次。读失败就保留视频生成素材默认值，不阻断三视图。
   * 选中的引擎在当前列表里不可用（例如换了环境变量）时自动落到默认项或第一个可用项。
   */
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const result = await listTurnaroundEngines();
        if (cancelled) return;
        setEngines(result.engines);
        setEngineNote('');
        setEngineId(current => {
          const usable = result.engines.filter(engine => engine.available);
          if (usable.some(engine => engine.id === current)) return current;
          if (usable.some(engine => engine.id === result.default)) return result.default;
          return usable[0]?.id || '';
        });
      } catch (cause) {
        if (!cancelled) setEngineNote(cause instanceof Error ? cause.message : '三视图引擎列表读取失败，将使用默认视频生成素材引擎');
      }
    })();
    return () => { cancelled = true; };
  }, [open]);
  useEffect(() => { if (!open && selected.length && !loaded) void refresh(); }, [open, refresh, selected.length, loaded]);
  /** 翻页后回到列表顶部，否则停在上一页的滚动位置。 */
  useEffect(() => { if (libraryScrollRef.current) libraryScrollRef.current.scrollTop = 0; }, [page]);
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { dialog.close(); document.body.style.overflow = previousOverflow; };
  }, [open]);
  /** 已勾选的人也按缓存解析：翻页或搜索把它们挤出当前结果时，不能报成「原型不存在」。 */
  const knownProfile = (id: string) => items.find(profile => profile.id === id) || known.get(id);
  const picked = selected.flatMap(id => { const item = knownProfile(id); return item ? [item] : []; });
  const validation = selected.length && loaded && !resolvingIds && (picked.length !== selected.length || picked.some(item => item.archived)) ? '选中的原型不存在或已停用，请刷新并重新选择' : characterReferenceError(picked, images, audios, imageLimit);
  useEffect(() => { onValidityChange?.(validation); }, [validation, onValidityChange]);
  const pendingItems = pendingIds.flatMap(id => { const item = knownProfile(id); return item ? [item] : []; });
  const pendingValidation = pendingIds.length && loaded && !resolvingIds && (pendingItems.length !== pendingIds.length || pendingItems.some(item => item.archived)) ? '部分人物不存在或已停用，请移除后重新选择。' : characterReferenceError(pendingItems, images, audios, imageLimit);
  const imageCount = new Set([...images, ...pendingItems.flatMap(item => item.imageUrl ? [item.imageUrl] : [])]).size;
  const imageTotalMb = imageFiles.reduce((sum, file) => sum + file.size, 0) / 1024 / 1024;
  const audioCount = new Set([...audios, ...pendingItems.flatMap(item => item.audioUrl ? [item.audioUrl] : [])]).size;
  /** 过滤已经在服务端按 q 做过，本地不再二次筛选：本地只认 name/description，会把服务端命中的行藏掉。 */
  const visibleItems = items;
  /** 计数显示服务端总数：只报「本页条数」会把「还有更多页」藏起来。 */
  const pageCount = Math.max(1, Math.ceil((total ?? items.length) / CHARACTER_PAGE_SIZE));
  const libraryCount = loading && !loaded ? '读取人物库…'
    : query.trim() ? `匹配 ${total ?? items.length} 个人物`
    : `共 ${total ?? items.length} 个人物`;
  const focused = items.find(item => item.id === focusId) || items.find(item => pendingIds.includes(item.id)) || items[0];
  /** 多图档案的参考图列表：第 1 张是主视角。 */
  const focusedImages = focused ? characterImageUrls(focused) : [];
  const editorId = draft?.id;
  useEffect(() => {
    if (!videoFrames?.length && detailScrollRef.current) detailScrollRef.current.scrollTop = 0;
    if (editorId !== undefined) detailScrollRef.current?.querySelector<HTMLInputElement>('input:not([type="file"])')?.focus();
  }, [focusId, editorId, videoOpen, imageOpen, videoFrames]);
  useEffect(() => {
    const dialog = frameDialogRef.current;
    if (!dialog) return;
    if (videoFrames && videoFile && frameEditorOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [videoFrames, videoFile, frameEditorOpen]);
  // 图片多选后把缩略图滚进视野：网格在文件控件下方，不滚只能看到上半截。
  useEffect(() => {
    if (!imageDatas.length) return;
    const frame = requestAnimationFrame(() => imageGridRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [imageDatas.length]);
  const locked = busy || recognizing || videoBusy || imageBusy || disabled;
  const editing = !!draft || videoOpen || imageOpen;
  // 目录读取失败时由服务端解析固定的视频生成素材默认引擎，不回退到普通图片绑定。
  const selectedEngine = engines.find(engine => engine.id === engineId) || null;
  const engineBlocked = engines.length > 0 && (!selectedEngine || !selectedEngine.available);
  const videoEngine = selectedEngine?.driver === 'video';
  // 视频引擎允许多条并存（AutoDL 能同时跑），生图引擎仍然一次只跑一条。
  const waitingTurnaround = !!turnaround && !videoEngine;
  const engineChooser = <>{engines.length > 0 && <label className="cp-engine">三视图引擎<select value={engineId} onChange={event => setEngineId(event.target.value)} disabled={locked || waitingTurnaround}>{engines.map(engine => <option key={engine.id} value={engine.id} disabled={!engine.available}>{engine.driver === 'openai-image' ? engine.model : engine.label}{` · ${engine.cost}`}{engine.available ? '' : '（不可用）'}</option>)}</select></label>}{selectedEngine && <p className="cp-hint">{selectedEngine.unavailable_reason || selectedEngine.detail}{selectedEngine.model ? ` · 模型 ${selectedEngine.model}` : ''}</p>}{engineNote && <p className="cp-hint" role="status">{engineNote}</p>}</>;
  useEffect(() => {
    if (!open || !focused?.id || turnaround) return;
    let cancelled = false;
    setRetryTurnaround(null); setReselectTask(null);
    void getCharacterTurnaround(focused.id).then(({ generation }) => {
      if (cancelled || !generation) return;
      const meta = JSON.parse(generation.meta_json || '{}') as { character_video_stage?: string };
      const task = { id: focused.id, name: focused.name, generationId: generation.id };
      if (generation.status === 'processing') setTurnaround(task);
      else if (generation.status === 'failed' && meta.character_video_stage === 'failed' && generation.assets.some(asset => asset.kind === 'video' && (asset.status === 'ready' || (asset.status === 'pending' && asset.request_id)))) {
        setRetryTurnaround(task);
        setTurnaroundNote(`${focused.name}：${generation.error_message || '视频已保留，可继续选帧拼图'}`);
      }
      // 已完成的视频任务也允许复用原视频重选。
      else if (generation.status === 'completed' && meta.character_video_stage === 'completed') setReselectTask(task);
    }).catch(() => { /* The next library visit can restore the persisted job. */ });
    return () => { cancelled = true; };
  }, [open, focused?.id, focused?.name, turnaround]);
  const continueTurnaround = async () => {
    if (!retryTurnaround) return;
    setBusy(true); setError('');
    try {
      await continueCharacterTurnaround(retryTurnaround.id, retryTurnaround.generationId);
      setTurnaround(retryTurnaround); setRetryTurnaround(null); setTurnaroundNote('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '继续处理失败'); }
    finally { setBusy(false); }
  };
  const reselectTurnaround = async () => {
    if (!reselectTask) return;
    setBusy(true); setError('');
    try {
      await reselectCharacterTurnaround(reselectTask.id, reselectTask.generationId);
      setTurnaround(reselectTask); setReselectTask(null); setTurnaroundNote(`${reselectTask.name} 正在用同一段视频重新选帧拼图，不会重新生成视频。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '重新选帧失败'); }
    finally { setBusy(false); }
  };
  const resetImage = () => { setImageOpen(false); setImageFiles([]); setImageDatas([]); setImageName(''); setImageWithTurnaround(false); setCustomDescription(''); };
  /** 只清掉选帧结果；换抽帧数时保留已上传的视频地址，避免重复上传。 */
  const resetVideoFrames = () => { setVideoFrames(null); setVideoSelectedTimes([]); setVideoDurationSeconds(0); setFrameEditorOpen(false); };
  /** 换视频时连上传缓存一起清掉。 */
  const resetVideoPreview = () => { resetVideoFrames(); setVideoUploadUrl(''); };
  const resetVideo = () => { setVideoOpen(false); setVideoFile(null); resetVideoPreview(); setVideoNote(''); setCustomDescription(''); };
  const beginEdit = (profile?: CharacterProfile) => {
    const next = profile ? { id: profile.id, name: profile.name, description: profile.description, imageUrl: profile.imageUrl || '', audioUrl: profile.audioUrl || '' } : { ...empty };
    setDraft(next); setDraftBaseline(JSON.stringify(next)); resetVideo(); resetImage(); setError(''); setNotice(''); setDiscardTarget(null);
  };
  const close = () => { setDraft(null); resetVideo(); resetImage(); setDiscardTarget(null); if (pageMode) onRequestClose?.(); else setOpen(false); };
  /** 随机姓名：取服务端全量已用名（含停用、含其它页），按所选风格生成一个没用的「姓 + 名」填进草稿；失败时提示而不打断编辑。 */
  const fillRandomName = async () => {
    if (!draft || locked) return;
    try {
      const { names } = await listCharacterProfileNames();
      const name = randomCharacterName(names, Math.random, nameStyle);
      if (!name) { setError('随机姓名暂时没有可用候选，请手动填写。'); return; }
      setDraft({ ...draft, name });
    } catch (error) {
      setError(`随机姓名失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const leave = (target: 'close' | 'detail') => {
    if (locked) return;
    if (draft && JSON.stringify(draft) !== draftBaseline) { setDiscardTarget(target); return; }
    if (target === 'close') close();
    else { setDraft(null); resetVideo(); resetImage(); setError(''); }
  };
  const change = (id: string, checked: boolean) => setPendingIds(previous => checked ? (single ? [id] : [...new Set([...previous, id])]) : previous.filter(value => value !== id));
  const readFile = async (file: File | undefined, kind: 'imageUrl' | 'audioUrl') => {
    if (!file || !draft) return;
    const maximum = (kind === 'imageUrl' ? 10 : 20) * 1024 * 1024;
    if (file.size > maximum) { setError(`文件最多 ${maximum / 1024 / 1024} MB`); return; }
    setBusy(true); setError('');
    try {
      const value = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('读取文件失败')); reader.readAsDataURL(file); });
      setDraft(previous => previous ? { ...previous, [kind]: value } : previous);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '读取文件失败'); }
    finally { setBusy(false); }
  };
  const recognizeImage = async () => {
    if (!draft?.imageUrl || locked) return;
    setRecognizing(true); setError(''); setNotice('');
    try {
      const result = await analyzeCharacterProfileImage(draft.imageUrl);
      setDraft(previous => previous ? { ...previous, description: result.description } : previous);
      setNotice(`已重新识别，人物描述已填入草稿。检查后点击“保存人物原型”生效。${result.notes ? `分析说明：${result.notes}` : ''}`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '参考图识别失败，请重试'); }
    finally { setRecognizing(false); }
  };
  const save = async () => {
    if (!draft) return;
    setBusy(true); setError('');
    try {
      const saved = await saveCharacterProfile(draft, draft.id || undefined);
      setItems(previous => [saved, ...previous.filter(item => item.id !== saved.id)]); setLoaded(true); setDraft(null); setFocusId(saved.id); setQuery(''); setDiscardTarget(null); setNotice(`${saved.name} 已保存，可勾选用于本次创作。`);
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存原型失败'); }
    finally { setBusy(false); }
  };
  const archive = async (profile: CharacterProfile) => {
    setBusy(true); setError('');
    try {
      const saved = await saveCharacterProfile({ archived: !profile.archived }, profile.id);
      setItems(previous => previous.map(item => item.id === saved.id ? saved : item).filter(item => includeArchived || !item.archived));
      if (saved.archived) {
        setPendingIds(previous => previous.filter(id => id !== saved.id));
        if (selected.includes(saved.id)) onChange(selected.filter(id => id !== saved.id));
      }
      setNotice(`${saved.name} 已${saved.archived ? '停用，可在“显示停用原型”中恢复；已有任务快照不受影响' : '恢复，可以重新选择'}。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '更新原型状态失败'); }
    finally { setBusy(false); }
  };
  /**
   * 删除原型记录。参考图与声音是按内容哈希落在 media/characters 下的，
   * 可能被别的原型共用，也被历史任务与 generation 快照引用，所以文件一律保留。
   */
  const removeProfile = async (profile: CharacterProfile) => {
    if (!window.confirm(`删除人物原型「${profile.name}」？记录会从人物库移除，本地参考图与声音文件保留，已有任务的人物快照不受影响。`)) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const removed = await deleteCharacterProfile(profile.id);
      setItems(previous => previous.filter(item => item.id !== removed.id));
      setPendingIds(previous => previous.filter(id => id !== removed.id));
      if (selected.includes(removed.id)) onChange(selected.filter(id => id !== removed.id));
      if (draft?.id === removed.id) setDraft(null);
      setNotice(`${removed.name} 已从人物库删除；已有任务快照与本地素材保留。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '删除人物原型失败'); }
    finally { setBusy(false); }
  };
  /**
   * 视频 → 人物原型。分两步：
   * 1. `extractVideoFrames` 只上传并抽帧，不调用模型；
   * 2. 用户勾完帧后 `createFromSelectedFrames` 带着帧号建档，模型只负责名称、语言和描述。
   * 保留 `createFromVideo` 的自动选帧路径，方便不想手选的人一键走完。
   */
  const uploadVideoIfNeeded = async (file?: File) => {
    if (videoUploadUrl) return videoUploadUrl;
    if (!file) throw new Error('请先选择视频文件');
    const uploaded = await uploadVchatVideo(file);
    setVideoUploadUrl(uploaded.url);
    return uploaded.url;
  };
  const applyVideoProfile = async (result: Awaited<ReturnType<typeof createCharacterProfileFromVideo>>) => {
    const picked = result.kept.length || result.frames;
    const message = `${result.profile.name} 已建档：用选中的 ${picked} 个关键帧拼成参考图${result.language ? `，母语${result.language}` : ''}。${result.notes ? `推断说明：${result.notes}` : ''}`;
    if (result.generationId) setTurnaround({ id: result.profile.id, name: result.profile.name, generationId: result.generationId });
    else if (result.turnaround_error) setTurnaroundNote(`${result.profile.name} 已建档，但三视图提交失败：${result.turnaround_error.message}`);
    await refresh();
    setFocusId(result.profile.id); setQuery('');
    resetVideo();
    setVideoNote(message);
  };
  const extractVideoFrames = async () => {
    if (!videoFile && !videoUploadUrl) return;
    resetVideoFrames();
    setVideoBusy(true); setError(''); setVideoNote('正在上传视频并抽取候选帧…');
    try {
      const url = await uploadVideoIfNeeded(videoFile || undefined);
      const result = await extractCharacterVideoFrames({ videoUrl: url, frameLimit: videoFrameLimit }, crypto.randomUUID());
      if (!result.frames.length) throw new Error('这段视频没有抽出可用的帧，请换一段视频或调整抽帧数');
      setVideoFrames(result.frames); setVideoSelectedTimes([]); setVideoDurationSeconds(result.durationSeconds); setFrameEditorOpen(true);
      setVideoNote('');
    } catch (cause) { setVideoNote(''); setError(cause instanceof Error ? cause.message : '候选帧提取失败，请重试'); }
    finally { setVideoBusy(false); }
  };
  const createFromSelectedFrames = async (times = videoSelectedTimes) => {
    if (!videoUploadUrl || !times.length || videoBusy) return;
    if (videoWithTurnaround && engineBlocked) { setError(selectedEngine?.unavailable_reason || '选中的三视图引擎当前不可用，请换一个。'); return; }
    setVideoBusy(true); setError(''); setVideoNote(`正在用选中的 ${times.length} 个关键帧建档…`);
    try {
      const result = await createCharacterProfileFromVideo({
        videoUrl: videoUploadUrl,
        frameLimit: videoFrameLimit,
        frameTimes: times,
        customDescription: customDescription.trim() || undefined,
        generateTurnaround: videoWithTurnaround,
        engine: engineId || undefined,
      }, crypto.randomUUID());
      await applyVideoProfile(result);
    } catch (cause) { setVideoNote(''); setError(cause instanceof Error ? cause.message : '从视频建立人物原型失败'); }
    finally { setVideoBusy(false); }
  };
  const createFromVideo = async (file: File | undefined) => {
    if (!file && !videoUploadUrl) return;
    setVideoBusy(true); setError(''); setVideoNote('正在上传视频…');
    try {
      const url = await uploadVideoIfNeeded(file);
      setVideoNote(`正在按 ${videoFrameLimit} 帧抽帧、认人、写人物描述…（通常十几秒，长视频更久）`);
      const result = await createCharacterProfileFromVideo(
        { videoUrl: url, frameLimit: videoFrameLimit, customDescription: customDescription.trim() || undefined, generateTurnaround: videoWithTurnaround, engine: engineId || undefined },
        crypto.randomUUID(),
      );
      await applyVideoProfile(result);
    } catch (cause) { setVideoNote(''); setError(cause instanceof Error ? cause.message : '从视频建立人物原型失败'); }
    finally { setVideoBusy(false); }
  };
  const readImageFile = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`读取图片失败：${file.name || '未知文件'}`));
    reader.readAsDataURL(file);
  });
  /**
   * 图片建档支持多选：同一角色的多张照片一起交给分析模型，每张按原分辨率单独存成参考图。
   * 单张仍走原样保存的路径；这里只负责筛选、去重、限额与读取预览。
   */
  const addImages = async (files: File[], pasted = false) => {
    if (!files.length) return;
    const rejected: string[] = [];
    const usable: File[] = [];
    for (const file of files) {
      const label = file.name || (pasted ? '剪贴板图片' : '图片');
      if (file.size > 10 * 1024 * 1024) { rejected.push(`${label} 超过 10 MB`); continue; }
      if (!(characterImageTypes.includes(file.type.toLowerCase()) || /\.(jpe?g|png|webp)$/i.test(file.name))) { rejected.push(`${label} 不是 JPEG / PNG / WebP`); continue; }
      usable.push(file);
    }
    const known = new Set(imageFiles.map(imageFileKey));
    const fresh = usable.filter(file => !known.has(imageFileKey(file)));
    const duplicates = usable.length - fresh.length;
    const room = Math.max(CHARACTER_IMAGE_LIMIT - imageFiles.length, 0);
    const accepted = fresh.slice(0, room);
    const overflow = fresh.length - accepted.length;
    if (!accepted.length) {
      const reason = rejected[0] || (duplicates ? '这些图片已经选过了' : `最多只能选 ${CHARACTER_IMAGE_LIMIT} 张图片`);
      setError(`${pasted ? '没有加入粘贴的图片' : '没有加入新图片'}：${reason}。`);
      return;
    }
    setBusy(true); setError('');
    try {
      const values = await Promise.all(accepted.map(readImageFile));
      setImageFiles(previous => [...previous, ...accepted]);
      setImageDatas(previous => [...previous, ...values]);
      const skipped: string[] = [];
      if (rejected.length) skipped.push(rejected.join('；'));
      if (duplicates) skipped.push(`${duplicates} 张重复图片已跳过`);
      if (overflow) skipped.push(`最多 ${CHARACTER_IMAGE_LIMIT} 张，多出的 ${overflow} 张未加入`);
      if (skipped.length) setNotice(skipped.join('；'));
      else setNotice('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '读取图片失败'); }
    finally { setBusy(false); }
  };
  const removeImage = (index: number) => {
    setImageFiles(previous => previous.filter((_, position) => position !== index));
    setImageDatas(previous => previous.filter((_, position) => position !== index));
  };
  /** 第一张是主视角；想换主视角就把那张移到最前。 */
  const promoteImage = (index: number) => {
    if (index <= 0) return;
    setImageFiles(previous => { const next = [...previous]; const [picked] = next.splice(index, 1); return [picked, ...next]; });
    setImageDatas(previous => { const next = [...previous]; const [picked] = next.splice(index, 1); return [picked, ...next]; });
  };
  /**
   * 剪贴板里的文件按当前面板落到对应的输入上：图片面板收图片，视频面板收视频，
   * 新建/编辑表单按 MIME 分派到参考图或声音样本。纯文本粘贴不会走到这里。
   */
  const applyClipboardFiles = async (files: File[]) => {
    if (imageOpen) { await addImages(files, true); return; }
    if (videoOpen) {
      const video = files.find(file => file.type.startsWith('video/'));
      if (!video) { setError('“从视频创建”只收视频文件；图片请用“图片创建人物”。'); return; }
      setError(''); setVideoFile(video); resetVideoPreview(); setVideoNote('');
      return;
    }
    if (!draft) return;
    const image = files.find(file => file.type.startsWith('image/'));
    if (image) { await readFile(image, 'imageUrl'); return; }
    const audio = files.find(file => file.type.startsWith('audio/') || file.type.startsWith('video/'));
    if (audio) { await readFile(audio, 'audioUrl'); return; }
    setError('只能粘贴图片、声音或视频文件');
  };
  const handlePaste = (event: ClipboardEvent<HTMLDialogElement | HTMLDivElement>) => {
    if (locked) return;
    // 详情/列表里没有可粘贴的目标，把事件留给浏览器，避免顺手吃掉文本粘贴。
    if (!imageOpen && !videoOpen && !draft) return;
    const items = event.clipboardData?.items;
    if (!items?.length) return;
    const files: File[] = [];
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    void applyClipboardFiles(files);
  };
  const createFromImage = async () => {
    if (!imageDatas.length || imageBusy) return;
    setImageBusy(true); setError(''); setNotice(''); setTurnaroundNote('');
    try {
      const result = await createCharacterProfileFromImage({ imageUrls: imageDatas, name: imageName.trim(), customDescription: customDescription.trim() || undefined, generateTurnaround: imageWithTurnaround, engine: engineId || undefined }, crypto.randomUUID());
      setItems(previous => [result.profile, ...previous.filter(item => item.id !== result.profile.id)]);
      setLoaded(true); setFocusId(result.profile.id); setQuery(''); resetImage();
      const saved = (result.imageCount || 1) > 1 ? `${result.imageCount} 张图片已按顺序各自存成参考图` : '原图已保存';
      setNotice(`${result.profile.name} 已建档，${saved}，可勾选用于本次创作。${result.notes ? `分析说明：${result.notes}` : ''}`);
      if (result.generationId) setTurnaround({ id: result.profile.id, name: result.profile.name, generationId: result.generationId });
      else if (result.turnaround_error) setTurnaroundNote(`${result.profile.name} 已建档，但三视图提交失败：${result.turnaround_error.message}。参考图仍可使用。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '从图片建立人物原型失败'); }
    finally { setImageBusy(false); }
  };
  const startTurnaround = async (profile: CharacterProfile) => {
    setBusy(true); setError(''); setTurnaroundNote(''); setRetryTurnaround(null);
    setTurnaroundPhase(videoEngine ? '正在生成视频三视图' : '正在生成三视图');
    try {
      // 引擎由服务端权威校验；这里传的只是用户在「原型管理」里选的那一项。
      const created = await generateCharacterTurnaround(profile.id, crypto.randomUUID(), engineId || undefined);
      setTurnaround({ id: profile.id, name: profile.name, generationId: created.generationId });
    } catch (cause) { setError(cause instanceof Error ? cause.message : '三视图提交失败'); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (!turnaround) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let settled = false;
      try {
        const generation = await getGeneration(turnaround.generationId, { includeInline: false });
        const meta = JSON.parse(generation.meta_json || '{}') as { character_video_stage?: string };
        const step = CHARACTER_VIDEO_STEPS.find(item => item.key === meta.character_video_stage);
        setTurnaroundPhase(step ? `正在${step.label}` : meta.character_video_stage ? '正在等待视频生成' : '正在生成三视图');
        if (generation.status === 'completed' || generation.status === 'failed') {
          settled = true;
          const attach = attachState(generation.meta_json);
          // 制图模型拒这类参考画面是预期内的事（源视频里的穿着/裸露判定最容易触发），
          // 这时要说清楚原型并没有变成没图的半成品：建档时拼好的多视角截图还在。
          if (generation.status === 'failed') {
            if (meta.character_video_stage === 'failed' && generation.assets.some(asset => asset.kind === 'video' && (asset.status === 'ready' || (asset.status === 'pending' && asset.request_id)))) setRetryTurnaround(turnaround);
            const refused = /防护限制|裸露|色情|情色|violat|safety|policy/i.test(generation.error_message || '');
            setTurnaroundNote(`${turnaround.name} 三视图生成失败：${generation.error_message || '上游没有返回图片'}参考图没有被改动。${refused ? '制图模型拒绝这类参考画面时，原型继续用建档时保存的参考图，可以直接使用。' : ''}`);
          }
          else if (attach && !attach.ok) setTurnaroundNote(`${turnaround.name} 三视图已生成，但回填参考图失败：${attach.message || '未知原因'}。这张图仍保留在生成记录里。`);
          else setTurnaroundNote(`${turnaround.name} 三视图已生成，并回填为该原型的参考图。${attach?.message ? `（${attach.message}）` : ''}`);
          setTurnaround(null);
          await refresh();
        }
      } catch { /* 轮询偶发失败，等下一轮 */ }
      if (!cancelled && !settled) timer = setTimeout(() => void tick(), 3000);
    };
    timer = setTimeout(() => void tick(), 3000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [turnaround, refresh]);
  /** 弹窗和独立页面共用这一份库 / 详情 / 编辑界面，只有外层容器和页脚不同。 */
  const dialogBody = <div className="cp-shell">
        <header className="cp-header"><div><h2 id={titleId}>{pageMode || label === '人物原型' ? '人物原型库' : label}</h2><p>{pageMode ? '新建、编辑、停用人物原型；外观与声音在这里统一维护。' : '选择本次出场的人物，复用外观与声音。'} <a href="#/tasks" target="_blank" rel="noreferrer" className="cp-text-button">视频任务进度 ↗</a></p></div><button type="button" className="cp-icon-button" aria-label={pageMode ? '返回素材库' : '关闭人物库'} disabled={locked} onClick={() => leave('close')}><X size={20} /></button></header>
        <div className="cp-workspace">
          <section className="cp-library" aria-label="选择人物">
            <div className="cp-library-tools"><label className="cp-search"><Search size={17} /><input autoFocus type="search" aria-label="搜索人物" placeholder="搜索名称或人物特征" value={query} onChange={event => setQuery(event.target.value)} disabled={locked || editing} /></label><div className="cp-toolbar"><button type="button" onClick={() => beginEdit()} disabled={locked || editing}><Plus size={15} />新建人物</button><button type="button" onClick={() => { setVideoOpen(true); setError(''); setNotice(''); }} disabled={locked || editing}>从视频创建</button><button type="button" onClick={() => { resetImage(); setImageOpen(true); setError(''); setNotice(''); setVideoNote(''); }} disabled={locked || editing}>图片创建人物</button></div></div>
            <div className="cp-library-filter"><span>{libraryCount}</span><div><label><input type="checkbox" checked={includeArchived} onChange={event => setIncludeArchived(event.target.checked)} disabled={locked || editing} />显示停用原型</label><button type="button" onClick={() => void refresh()} disabled={loading || locked || editing}>刷新</button></div></div>
            <div className="cp-library-scroll" aria-busy={loading} ref={libraryScrollRef}>
              {loading && !loaded && <p className="cp-empty" role="status">正在读取人物库…</p>}
              {!loading && !error && loaded && !visibleItems.length && <div className="cp-empty"><Users size={28} /><h3>{query ? '没有匹配的人物' : '还没有人物原型'}</h3><p>{query ? '试试其他名字或特征，或清除搜索查看全部人物。' : '从图片或视频创建，或手动填写描述。人物、动物、虚构角色都可以；声音样本可以留空，只用外观约束。'}</p>{query && <button type="button" disabled={locked || editing} onClick={() => setQuery('')}>清除搜索</button>}</div>}
              <div className="cp-grid">{visibleItems.map(item => <article key={item.id} className={`cp-card${pendingIds.includes(item.id) ? ' cp-card-selected' : ''}${focused?.id === item.id ? ' cp-card-focused' : ''}`}>
                <button type="button" className="cp-card-preview" aria-label={`查看${item.name}`} aria-pressed={focused?.id === item.id} disabled={locked || editing} onClick={() => setFocusId(item.id)}>{item.imageUrl ? <img src={mediaUrl(item.imageUrl)} alt={`${item.name}的参考图`} loading="lazy" /> : <span className="cp-no-image"><ImageIcon size={28} />仅人物描述</span>}{characterImageUrls(item).length > 1 && <span className="cp-image-badge">{characterImageUrls(item).length} 张参考图</span>}{pendingIds.includes(item.id) && <span className="cp-check"><Check size={14} />已选</span>}{item.archived && <span className="cp-archived-badge">已停用</span>}</button>
                <div className="cp-card-info"><label>{!pageMode && <input type={single ? 'radio' : 'checkbox'} name={single ? `character-role-${label}` : undefined} checked={pendingIds.includes(item.id)} onChange={event => change(item.id, event.target.checked)} disabled={locked || editing || item.archived} />}<strong>{item.name}</strong></label><small>{item.archived ? '恢复后可选择' : item.audioUrl ? '已绑定声音' : '未绑定声音'}</small><p>{item.description}</p><button type="button" className="cp-text-button" disabled={locked || editing} onClick={() => setFocusId(item.id)}>查看详情</button></div>
              </article>)}</div>
            </div>
            {pageCount > 1 && <div className="cp-more"><button type="button" onClick={() => void load(page - 1)} disabled={loading || page <= 0 || locked || editing}>上一页</button><span>第 {page + 1} / {pageCount} 页 · 每页 {CHARACTER_PAGE_SIZE} 个{query.trim() ? '（搜索结果）' : ''}</span><button type="button" onClick={() => void load(page + 1)} disabled={loading || page >= pageCount - 1 || locked || editing}>下一页</button></div>}
          </section>
          <aside className="cp-detail" aria-label={draft ? '人物原型编辑' : imageOpen ? '图片创建人物原型' : videoOpen ? '从视频创建人物原型' : '人物详情'}>
            {discardTarget && <div className="cp-discard" role="alert"><strong>人物修改尚未保存</strong><p>可以继续编辑，或放弃本次修改。</p><div className="cp-toolbar"><button type="button" onClick={() => setDiscardTarget(null)}>继续编辑</button><button type="button" onClick={() => { const target = discardTarget; setDiscardTarget(null); setDraft(null); setError(''); if (target === 'close') close(); }}>放弃修改</button></div></div>}
            {(error || notice || videoNote || turnaroundNote || turnaround || retryTurnaround || reselectTask) && <div className="cp-feedback">{error && <div className="cp-error" role="alert">{error}<span>请调整材料或重试；已填写内容会保留。</span>{!editing && <button type="button" disabled={loading || locked} onClick={() => void refresh()}>重新读取人物库</button>}</div>}{notice && <p className="cp-notice" role="status">{notice}</p>}{videoNote && <p className="cp-hint" role="status">{videoNote}</p>}{turnaroundNote && <p className="cp-hint" role="status">{turnaroundNote}</p>}{retryTurnaround && (!focused || retryTurnaround.id === focused.id) && <button type="button" disabled={locked || waitingTurnaround} onClick={() => void continueTurnaround()}>继续选帧拼图（不重新生成视频）</button>}{reselectTask && (!focused || reselectTask.id === focused.id) && <button type="button" disabled={locked || waitingTurnaround} onClick={() => void reselectTurnaround()}>重新选帧拼图（复用原视频）</button>}{turnaround && <p className="cp-notice" role="status">{turnaround.name} {turnaroundPhase}（记录 #{turnaround.generationId}），完成后更新参考图。可以关闭人物库继续创作。</p>}</div>}
            <div className="cp-detail-scroll" ref={detailScrollRef}>
              {draft ? <section className="cp-editor"><button type="button" className="cp-text-button" disabled={locked} onClick={() => leave('detail')}><ChevronLeft size={15} />返回详情</button><h3>{draft.id ? '编辑人物原型' : '新建人物原型'}</h3><p className="cp-hint">名称与描述必填。保存后可在左侧勾选。</p>
                <div className="cp-name-field"><span className="cp-name-label">人物名称 <small>必填 · 最多 80 字</small></span><input value={draft.name} maxLength={80} onChange={event => setDraft({ ...draft, name: event.target.value })} disabled={locked} aria-label="人物名称" /><div className="cp-name-tools"><select value={nameStyle} onChange={event => setNameStyle(event.target.value as CharacterNameStyle)} disabled={locked} aria-label="随机姓名风格"><option value="mixed">混合风格</option><option value="chinese">中文</option><option value="japanese">日系</option><option value="western">西文</option></select><button type="button" className="cp-name-random" onClick={() => void fillRandomName()} disabled={locked} title="生成一个库里没用过的「姓 + 名」">随机姓名</button></div></div>
                <label>人物描述 <span>必填 · {draft.description.length}/2000 字</span><textarea value={draft.description} maxLength={2000} rows={6} onChange={event => setDraft({ ...draft, description: event.target.value })} disabled={locked} placeholder="身份、面部、发型、服装与固定特征。" /></label>
                <label>人物参考图 <span>可选 · JPEG / PNG / WebP，最多 10 MB</span><input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" onChange={event => { void readFile(event.target.files?.[0], 'imageUrl'); event.target.value = ''; }} disabled={locked} /></label>
                {draft.imageUrl && <><img className="cp-preview" src={mediaUrl(draft.imageUrl)} alt="人物参考图预览" /><div className="cp-toolbar"><button type="button" onClick={() => setDraft({ ...draft, imageUrl: '' })} disabled={locked}>清除参考图</button><button type="button" onClick={() => void recognizeImage()} disabled={locked}>{recognizing ? '正在识别…' : '重新识别'}</button></div><p className="cp-hint">调用分析模型识别当前参考图，仅替换人物描述草稿；检查后保存生效。</p>{recognizing && <p className="cp-notice" role="status">正在识别参考图，请保持窗口打开。原描述在成功前保留。</p>}</>}
                <label>人物声音样本 <span>可选 · MP3 / WAV / FLAC / MP4，最多 20 MB</span><input type="file" accept="audio/mpeg,audio/wav,audio/x-wav,audio/flac,audio/mp4,video/mp4,.mp3,.wav,.flac,.mp4" onChange={event => { void readFile(event.target.files?.[0], 'audioUrl'); event.target.value = ''; }} disabled={locked} /></label>
                {draft.audioUrl && <><audio controls src={mediaUrl(draft.audioUrl)} aria-label="声音样本预览" /><button type="button" onClick={() => setDraft({ ...draft, audioUrl: '' })} disabled={locked}>清除声音样本</button></>}
                <p className="cp-hint">声音仅参考音色与说话方式，台词来自剧本。保存改动用于新任务，已有任务保持原快照。参考图与声音都可以直接 Ctrl+V 粘贴：图片进参考图，音频或视频进声音样本。</p>
              </section> : imageOpen ? <section className="cp-editor">
                <button type="button" className="cp-text-button" disabled={locked} onClick={() => leave('detail')}><ChevronLeft size={15} />返回详情</button>
                <h3>图片创建人物</h3><p className="cp-hint">上传照片、插画或截图，自动分析画面里主要角色的外观并保存名称、描述与参考图。人物、动物、拟人角色都可以；画面里有多个主体时会选择最主要的一个。一次可选多张同一角色的图片，每张按原分辨率单独存成参考图，不拼成一张。</p>
                <label>人物图片 <span>JPEG / PNG / WebP，每张最多 10 MB，一次最多 {CHARACTER_IMAGE_LIMIT} 张</span><input type="file" multiple accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" onChange={event => { void addImages(Array.from(event.target.files || [])); event.target.value = ''; }} disabled={locked} /></label>
                <p className="cp-hint">也可以直接按 Ctrl+V 把截图或剪贴板里的图片粘进来。多张图请上传同一角色，第一张作为主视角；点缩略图可换主视角。</p>
                {imageDatas.length > 0 && <>
                  <div className="cp-image-grid" role="group" aria-label="已选人物图片" ref={imageGridRef}>
                    {imageDatas.map((value, index) => <figure className="cp-image-cell" key={`${imageFiles[index] ? imageFileKey(imageFiles[index]) : 'image'}-${index}`}>
                      <button type="button" className="cp-image-pick" title={index === 0 ? '当前主视角' : '设为主视角'} aria-label={index === 0 ? `第 1 张图片，已是主视角` : `把第 ${index + 1} 张设为主视角`} onClick={() => { if (index > 0) promoteImage(index); }} disabled={locked}>
                        <img src={value} alt={`第 ${index + 1} 张人物图片预览`} />
                        <span className="cp-image-badge">{index === 0 ? (imageDatas.length > 1 ? '主视角' : '参考图') : `第 ${index + 1} 张`}</span>
                      </button>
                      <button type="button" className="cp-image-remove" aria-label={`移除第 ${index + 1} 张图片`} onClick={() => removeImage(index)} disabled={locked}><X size={13} /></button>
                    </figure>)}
                  </div>
                  <p className="cp-file-name">共 {imageDatas.length} 张 · {imageTotalMb.toFixed(1)} MB{imageDatas.length > 1 ? ' · 每张单独作为参考图' : ''}</p>
                </>}
                <label>人物名称 <span>可选 · 留空时自动命名</span><input value={imageName} maxLength={80} onChange={event => setImageName(event.target.value)} disabled={locked} /></label>
                <label>自定义描述 <span>可选 · 优先于看图结果；冲突处由这里覆盖</span><textarea value={customDescription} maxLength={2000} rows={4} onChange={event => setCustomDescription(event.target.value)} disabled={locked} placeholder="例：下身是同色系包臀短裙、黑色丝袜与尖头高跟；看不到脚时按这套补全。" /></label>
                <p className="cp-hint">画面只拍到半身时，模型会按同一套衣服的材质与颜色补全下装和鞋，并在备注里注明是推断；把确定的部分写在这里最稳。</p>
                <label className="cp-option"><input type="checkbox" checked={imageWithTurnaround} onChange={event => setImageWithTurnaround(event.target.checked)} disabled={locked} /><span>建档后生成三视图<small>{videoEngine ? '额外生成视频三视图，自动选帧拼图并保存声音。' : '额外消耗一次生图；不勾选时直接使用上传的原图。'}</small></span></label>{imageWithTurnaround && engineChooser}
                <p className="cp-hint">点击“开始创建”后会调用人物分析模型。视频引擎会保存生成的声音；其余引擎可在建档后上传声音样本。三视图失败时，原图和人物资料仍可使用。</p>
                {imageBusy && <p className="cp-notice" role="status">正在分析图片并创建人物，请保持窗口打开。</p>}
              </section> : videoOpen ? <section className="cp-editor">
                <button type="button" className="cp-text-button" disabled={locked} onClick={() => leave('detail')}><ChevronLeft size={15} />返回详情</button>
                <h3>从视频创建人物</h3>
                <p className="cp-hint">选择能清楚看到主体的视频（人物、动物或虚构角色都行）。提取候选帧后打开关键帧选择页，在视频轴上挑选要拼进参考图的画面。</p>
                <label>视频文件<input type="file" accept="video/*" onChange={event => { setVideoFile(event.target.files?.[0] || null); resetVideoPreview(); setVideoNote(''); setError(''); event.target.value = ''; }} disabled={locked} /></label>
                {videoFile && <p className="cp-file-name">{videoFile.name} · {(videoFile.size / 1024 / 1024).toFixed(1)} MB</p>}
                <p className="cp-hint">也可以按 Ctrl+V 粘贴剪贴板里的视频文件。</p>
                <label>抽帧数 <span>2–12 帧，默认 6</span><select value={videoFrameLimit} onChange={event => { setVideoFrameLimit(Number(event.target.value)); resetVideoFrames(); setVideoNote(''); }} disabled={locked}>{characterVideoFrameCounts.map(count => <option key={count} value={count}>{count} 帧{count === 6 ? '（默认）' : ''}</option>)}</select></label>
                <p className="cp-hint">抽帧只在本机跑，不调用模型。默认 6 帧；帧越多候选画面越密，但提取也更慢。</p>
                {videoFrames && <div className="cp-frame-summary">
                  <div><strong>已选 {videoSelectedTimes.length} 个关键帧</strong><span>候选 {videoFrames.length} 个{videoDurationSeconds > 0 ? ` · ${videoDurationSeconds.toFixed(1)} 秒视频` : ''}</span></div>
                  <button type="button" disabled={locked} onClick={() => setFrameEditorOpen(true)}>{videoSelectedTimes.length ? '继续选择关键帧' : '选择关键帧'}</button>
                </div>}
                <label className="cp-option"><input type="checkbox" checked={videoWithTurnaround} onChange={event => setVideoWithTurnaround(event.target.checked)} disabled={locked} /><span>建档后生成三视图<small>{videoEngine ? '先保留源视频抽帧识别和合并参考图，再生成视频三视图、选帧拼图并提取声音。' : '额外消耗一次生图；不勾选时直接使用你选中的视频截图。'}</small></span></label>
                <label>自定义描述 <span>可选 · 优先于看图结果；冲突处由这里覆盖</span><textarea value={customDescription} maxLength={2000} rows={4} onChange={event => setCustomDescription(event.target.value)} disabled={locked} placeholder="例：下身是同色系包臀短裙、黑色丝袜与尖头高跟；视频只拍上半身时按这套补全。" /></label>
                <p className="cp-hint">视频常常只拍半身。看不到下装和鞋时，模型会按同一套衣服的材质与颜色补全，并在备注里注明是推断——把确定的部分写在这里最稳。</p>
                {videoWithTurnaround && engineChooser}
                <p className="cp-hint">提取候选帧与选关键帧都在本机完成；点“用选中的 N 帧建档”才会调用人物分析模型。改抽帧数或换视频会清空当前选择。</p>
                {videoBusy && <p className="cp-notice" role="status">处理中，请保持窗口打开。</p>}
              </section> : focused ? <section className="cp-profile"><div className="cp-profile-heading"><div><h3>{focused.name}</h3><span className="cp-hint">{focused.archived ? '已停用 · 恢复后可用于新任务' : focused.audioUrl ? '外观与声音参考' : '外观参考 · 无声音样本'}</span></div><div className="cp-heading-actions"><button type="button" onClick={() => beginEdit(focused)} disabled={locked}>编辑</button><button type="button" className="cp-danger" disabled={locked} onClick={() => void removeProfile(focused)}>删除原型</button></div></div>{focusedImages.length ? <><a className="cp-full-image" href={mediaUrl(focusedImages[0])} target="_blank" rel="noreferrer" aria-label={`打开${focused.name}的完整参考图`}><img src={mediaUrl(focusedImages[0])} alt={`${focused.name}的完整参考图`} /><span>打开完整参考图 ↗</span></a>{focusedImages.length > 1 && <div className="cp-reference-strip">{focusedImages.slice(1).map((url, index) => <a key={url} href={mediaUrl(url)} target="_blank" rel="noreferrer" aria-label={`打开${focused.name}的第 ${index + 2} 张参考图`}><img src={mediaUrl(url)} alt={`${focused.name}的第 ${index + 2} 张参考图`} /></a>)}</div>}<p className="cp-file-name">参考图 {focusedImages.length} 张</p></> : <p className="cp-hint">尚未绑定参考图，可以编辑上传。</p>}<h4>人物描述</h4><p className="cp-description">{focused.description}</p><h4>声音样本</h4>
{focused.audioUrl ? <audio key={focused.audioUrl} controls preload="metadata" src={mediaUrl(focused.audioUrl)} aria-label={`${focused.name}的声音样本`} /> : <p className="cp-hint">未绑定声音，仍可用描述和参考图固定外观。</p>}<details className="cp-manage"><summary>原型管理</summary><p className="cp-hint">三视图按所选引擎计费，完成后更新人物参考图；视频引擎还会保存生成的声音，且可以同时跑多条。已有任务保留原快照。</p>{engineChooser}<button type="button" onClick={() => void startTurnaround(focused)} disabled={locked || waitingTurnaround || focused.archived || !focused.imageUrl || engineBlocked}>生成三视图</button>{(!focused.imageUrl || focused.archived || waitingTurnaround || engineBlocked) && <p className="cp-hint">{focused.archived ? '请先恢复此原型。' : !focused.imageUrl ? '请先编辑并上传参考图。' : engineBlocked ? (selectedEngine?.unavailable_reason || '选中的三视图引擎当前不可用，请换一个。') : '请等待当前三视图生成完成。'}</p>}{turnaround && videoEngine && <p className="cp-hint">任务 #{turnaround.generationId} 还在处理。再点一次会新建一条视频三视图，各自计费；任务号最大的那条最终生效，旧任务可在“任务进度”里重新选帧采用。</p>}<div className="cp-archive-action"><button type="button" onClick={() => void archive(focused)} disabled={locked}>{focused.archived ? '恢复此人物' : '停用此人物'}</button><p className="cp-hint">停用后从新任务候选中移除，可通过“显示停用原型”恢复。已有任务与素材保留。</p></div></details></section> : <div className="cp-empty"><Users size={30} /><h3>建立可复用的人物</h3><p>从视频创建，或新建人物并填写描述。选中后查看完整参考图和声音。</p></div>}
            </div>
            {draft && <div className="cp-editor-actions">{(!draft.name.trim() || !draft.description.trim()) && <p className="cp-hint">填写人物名称和描述后即可保存。</p>}<div className="cp-toolbar"><button type="button" className="cp-primary" disabled={locked || !draft.name.trim() || !draft.description.trim()} onClick={() => void save()}>{busy ? '保存中…' : '保存人物原型'}</button><button type="button" disabled={locked} onClick={() => leave('detail')}>取消编辑</button></div></div>}
            {imageOpen && <div className="cp-editor-actions">{!imageDatas.length && <p className="cp-hint">请先选择或粘贴人物图片。</p>}<div className="cp-toolbar"><button type="button" className="cp-primary" disabled={locked || !imageDatas.length || (imageWithTurnaround && engineBlocked)} onClick={() => void createFromImage()}>{imageBusy ? '正在创建…' : imageDatas.length > 1 ? `用 ${imageDatas.length} 张图片创建` : '开始创建'}</button><button type="button" disabled={locked} onClick={() => leave('detail')}>取消创建</button></div></div>}
            {videoOpen && <div className="cp-editor-actions">
              {!videoFile && !videoFrames && <p className="cp-hint">请先选择或粘贴视频文件。</p>}
              {videoFrames ? <div className="cp-toolbar">
                <button type="button" className="cp-primary" disabled={locked || (videoSelectedTimes.length > 0 && videoWithTurnaround && engineBlocked)} onClick={() => { if (videoSelectedTimes.length) void createFromSelectedFrames(); else setFrameEditorOpen(true); }}>{videoBusy ? '正在建档…' : videoSelectedTimes.length ? `用选中的 ${videoSelectedTimes.length} 帧建档` : '选择关键帧'}</button>
                <button type="button" disabled={locked} onClick={() => void extractVideoFrames()}>{videoBusy ? '正在提取…' : '重新提取'}</button>
                <button type="button" disabled={locked} onClick={() => void createFromVideo(videoFile || undefined)}>让模型自动选帧</button>
              </div> : <div className="cp-toolbar">
                <button type="button" className="cp-primary" disabled={locked || !videoFile} onClick={() => void extractVideoFrames()}>{videoBusy ? '正在提取…' : '提取候选帧'}</button>
                <button type="button" disabled={locked || !videoFile} onClick={() => void createFromVideo(videoFile || undefined)}>让模型自动选帧</button>
              </div>}
            </div>}
          </aside>
        </div>
        {!pageMode && <footer className="cp-footer"><div className="cp-selection"><strong>本次已选 {pendingIds.length} 人</strong><div className="cp-selection-names">{pendingIds.length ? pendingIds.map(id => { const item = items.find(profile => profile.id === id); return <button type="button" key={id} className="cp-selection-chip" disabled={locked || editing} aria-label={`取消选择${item?.name || '已失效人物'}`} onClick={() => change(id, false)}>{item?.name || '已失效人物'}<X size={12} /></button>; }) : <span className="cp-hint">勾选左侧人物加入本次创作</span>}</div><p className={pendingValidation ? 'cp-limit-error' : 'cp-hint'} role={pendingValidation ? 'alert' : undefined}>{pendingValidation || (editing ? '先保存或取消右侧编辑，再应用人物选择。' : `含已有素材：参考图 ${imageCount}/${imageLimit} · 声音 ${audioCount}/3${imageLimit === 7 ? ' · 已为承接画面预留 2 图' : ''}`)}</p></div><div className="cp-footer-actions"><button type="button" disabled={locked} onClick={() => leave('close')}>取消</button><button type="button" className="cp-primary" disabled={locked || loading || !!pendingValidation || editing || (!loaded && !!pendingIds.length)} onClick={() => { onChange(pendingIds); close(); }}>{pendingIds.length ? `使用所选人物（${pendingIds.length}）` : '不使用人物原型'}</button></div></footer>}
      </div>;

  const frameSelection: KeyframePickerSelection | null = videoFrames && videoFile ? {
    file: videoFile,
    active: frameEditorOpen,
    busy: videoBusy,
    error: error || undefined,
    candidates: videoFrames.map(frame => ({ ptsSeconds: frame.ptsSeconds })),
    maxFrames: 12,
    onSubmit: times => { void createFromSelectedFrames(times); },
    onExit: () => { if (!videoBusy) setFrameEditorOpen(false); },
    onSelectionChange: times => setVideoSelectedTimes(previous => previous.length === times.length && previous.every((value, index) => value === times[index]) ? previous : times),
  } : null;
  const frameDialog = frameSelection && videoFile ? createPortal(
    <dialog
      ref={frameDialogRef}
      className="cp-frame-dialog"
      aria-label="选择建档关键帧"
      onCancel={event => { event.preventDefault(); if (!videoBusy) setFrameEditorOpen(false); }}
    >
      <KeyframePickerView onBack={() => undefined} selection={frameSelection} />
    </dialog>,
    document.body,
  ) : null;

  if (pageMode) {
    return <><div className="cp-picker cp-picker-page" onPaste={handlePaste}>{dialogBody}</div>{frameDialog}</>;
  }
  return <div className="cp-picker">
    <div className="cp-entry">
      <button type="button" className="cp-trigger" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setPendingIds([...selected]); setOpen(true); }} disabled={disabled}><Users size={16} />{label}{selected.length ? ` · ${selected.length} 人` : ''}</button>
      {!selected.length && <span className="cp-entry-hint">复用人物外观与声音</span>}
      {selected.map(id => { const item = knownProfile(id); return <span className="cp-chip" key={id}>{item?.imageUrl && <img src={mediaUrl(item.imageUrl)} alt="" />}<span>{item?.name || '已选人物'}</span><button type="button" aria-label={`移除${item?.name || '人物'}`} disabled={disabled} onClick={() => onChange(selected.filter(value => value !== id))}><X size={13} /></button></span>; })}
    </div>
    {validation && <p className="cp-error" role="alert">{validation}</p>}
    {open && createPortal(<dialog ref={dialogRef} className="cp-dialog" aria-labelledby={titleId} onPaste={handlePaste} onCancel={event => { event.preventDefault(); leave('close'); }}>{dialogBody}</dialog>, document.body)}
    {frameDialog}
  </div>;
}
