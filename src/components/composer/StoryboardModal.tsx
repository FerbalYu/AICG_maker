import { type ClipboardEvent, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { Copy } from 'lucide-react';
import { StoryboardPlanEditor } from '../StoryboardPlanEditor';
import { StoryboardVideoReview } from '../StoryboardVideoReview';
import { StoryboardVideoSource, type StoryboardVideoSelection } from '../StoryboardVideoSource';
import {
  STORYBOARD_VIDEO_TARGETS,
  type StoryboardVideoAnalysis,
  type StoryboardVideoTarget,
} from '../../../shared/storyboard-video';
import { storyboardShotHint, type StoryboardShotBudget } from '../../../shared/storyboard-pacing';
import {
  API_BASE_URL,
  type GenerationResponse,
  type MediaAsset,
  type SceneProfile,
  type StoryboardAnalysisResponse,
} from '../../api';
import {
  STORYBOARD_TECHNIQUES,
  VIDEO_RATIOS,
  assetUrl,
  clampVideoDuration,
} from './composer-utils';

export interface StoryboardModalState {
  applyStoryboardToPrompt: () => void;
  clearStoryboard: () => void;
  copyStoryboard: () => Promise<void>;
  handleStoryboardPaste: (event: ClipboardEvent) => void;
  removeStoryboardImage: (index: number) => void;
  resetStoryboardResult: () => void;
  runStoryboardAnalysis: (sync?: boolean) => Promise<void>;
  runStoryboardImage: () => Promise<void>;
  runStoryboardVideoCompile: (confirmed: boolean) => Promise<void>;
  selectedStoryboardTechnique: { value: string; label: string; summary: string; instruction: string; };
  setShowStoryboardModal: Dispatch<SetStateAction<boolean>>;
  setStoryboardDuration: Dispatch<SetStateAction<number>>;
  setStoryboardError: Dispatch<SetStateAction<string>>;
  setStoryboardInstruction: Dispatch<SetStateAction<string>>;
  setStoryboardNotice: Dispatch<SetStateAction<string>>;
  setStoryboardPrompt: Dispatch<SetStateAction<string>>;
  setStoryboardRatio: Dispatch<SetStateAction<string>>;
  setStoryboardSceneId: Dispatch<SetStateAction<string>>;
  setStoryboardShots: Dispatch<SetStateAction<number | 'auto'>>;
  setStoryboardSource: Dispatch<SetStateAction<"images" | "video">>;
  setStoryboardTargets: Dispatch<SetStateAction<StoryboardVideoTarget[]>>;
  setStoryboardTechnique: Dispatch<SetStateAction<string>>;
  setStoryboardTheme: Dispatch<SetStateAction<string>>;
  setStoryboardVideo: Dispatch<SetStateAction<StoryboardVideoSelection | null>>;
  setStoryboardVideoCorrections: Dispatch<SetStateAction<string>>;
  setStoryboardVideoUploading: Dispatch<SetStateAction<boolean>>;
  setStoryboardView: Dispatch<SetStateAction<"prompt" | "plan" | "image">>;
  storyboard: StoryboardAnalysisResponse | null;
  storyboardActiveBudget: StoryboardShotBudget;
  storyboardAutoBudget: StoryboardShotBudget;
  storyboardBusy: boolean;
  storyboardDuration: number;
  storyboardError: string;
  storyboardFileInputRef: RefObject<HTMLInputElement | null>;
  storyboardImage: GenerationResponse | null;
  storyboardImageAsset: MediaAsset | undefined;
  storyboardImageError: string;
  storyboardImageKeyRef: RefObject<string | null>;
  storyboardImageLimit: 8 | 12;
  storyboardImageLoading: boolean;
  storyboardImages: string[];
  storyboardImageStale: boolean;
  storyboardInstruction: string;
  storyboardLoading: boolean;
  storyboardNotice: string;
  storyboardPlanImageLabels: string[];
  storyboardPlanStale: boolean;
  storyboardPlanValidation: string;
  storyboardPrompt: string;
  storyboardRatio: string;
  storyboardReferenceImages: string[];
  storyboardReferenceTotal: number;
  storyboardSceneId: string;
  storyboardScenes: SceneProfile[];
  storyboardScenesLoading: boolean;
  storyboardShots: number | 'auto';
  storyboardSource: "images" | "video";
  storyboardTarget: (index: number) => StoryboardVideoTarget;
  storyboardTechnique: string;
  storyboardTheme: string;
  storyboardVideo: StoryboardVideoSelection | null;
  storyboardVideoAnalysis: StoryboardVideoAnalysis | null;
  storyboardVideoCorrections: string;
  storyboardVideoRangeError: string;
  storyboardVideoRef: RefObject<HTMLVideoElement | null>;
  storyboardView: "prompt" | "plan" | "image";
  updateStoryboardPlan: (plan: StoryboardAnalysisResponse) => void;
}

/**
 * Storyboard analysis/plan modal. Extracted from Composer.tsx with its DOM,
 * class names, labels and event handlers unchanged; all state still lives in
 * Composer and is passed in through one typed state object.
 */
export function StoryboardModal({ state }: { state: StoryboardModalState }) {
  const {
    applyStoryboardToPrompt,
    clearStoryboard,
    copyStoryboard,
    handleStoryboardPaste,
    removeStoryboardImage,
    resetStoryboardResult,
    runStoryboardAnalysis,
    runStoryboardImage,
    runStoryboardVideoCompile,
    selectedStoryboardTechnique,
    setShowStoryboardModal,
    setStoryboardDuration,
    setStoryboardError,
    setStoryboardInstruction,
    setStoryboardNotice,
    setStoryboardPrompt,
    setStoryboardRatio,
    setStoryboardSceneId,
    setStoryboardShots,
    setStoryboardSource,
    setStoryboardTargets,
    setStoryboardTechnique,
    setStoryboardTheme,
    setStoryboardVideo,
    setStoryboardVideoCorrections,
    setStoryboardVideoUploading,
    setStoryboardView,
    storyboard,
    storyboardActiveBudget,
    storyboardAutoBudget,
    storyboardBusy,
    storyboardDuration,
    storyboardError,
    storyboardFileInputRef,
    storyboardImage,
    storyboardImageAsset,
    storyboardImageError,
    storyboardImageKeyRef,
    storyboardImageLimit,
    storyboardImageLoading,
    storyboardImages,
    storyboardImageStale,
    storyboardInstruction,
    storyboardLoading,
    storyboardNotice,
    storyboardPlanImageLabels,
    storyboardPlanStale,
    storyboardPlanValidation,
    storyboardPrompt,
    storyboardRatio,
    storyboardReferenceImages,
    storyboardReferenceTotal,
    storyboardSceneId,
    storyboardScenes,
    storyboardScenesLoading,
    storyboardShots,
    storyboardSource,
    storyboardTarget,
    storyboardTechnique,
    storyboardTheme,
    storyboardVideo,
    storyboardVideoAnalysis,
    storyboardVideoCorrections,
    storyboardVideoRangeError,
    storyboardVideoRef,
    storyboardView,
    updateStoryboardPlan,
  } = state;

  return createPortal(
    <div className="storyboard-modal-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !storyboardLoading) setShowStoryboardModal(false);
        }}>
          <section className="storyboard-modal" role="dialog" aria-modal="true" aria-labelledby="storyboard-modal-title" onPaste={handleStoryboardPaste}>
            <header className="storyboard-modal-header">
              <div><strong id="storyboard-modal-title">图推提示词 · 视频复刻</strong><span>{storyboardSource === 'video' ? '视频定动作与镜头，图片换人物、场景和画风。' : '从参考图到视频提示词，再细化镜头与分镜图。'}</span></div>
              <button type="button" onClick={() => setShowStoryboardModal(false)} disabled={storyboardLoading} aria-label="关闭图推提示词">×</button>
            </header>
            <div className="storyboard-workspace">
              <aside className="storyboard-settings" aria-label="参考与创作设置">
                <div className="storyboard-settings-scroll">
                  <fieldset className="storyboard-source-choice" disabled={storyboardBusy}><legend className="visually-hidden">创作来源</legend>{([['images', '图片构思'], ['video', '视频复刻']] as const).map(([source, label]) => <label key={source}><input type="radio" name="storyboard-source" value={source} checked={storyboardSource === source} onChange={() => { setStoryboardSource(source); resetStoryboardResult(); }} /><span>{label}</span></label>)}</fieldset>
                  {storyboardSource === 'video' && <StoryboardVideoSource value={storyboardVideo} disabled={storyboardBusy} videoRef={storyboardVideoRef} onChange={value => { setStoryboardVideo(value); resetStoryboardResult(); if (value) { setStoryboardDuration(Math.max(4, Math.min(15, Math.round(value.end - value.start)))); } }} onUploading={setStoryboardVideoUploading} onError={setStoryboardError} />}
                  <section className="storyboard-reference-input" aria-label="输入参考图">
                    <div className="storyboard-section-heading"><h3>{storyboardSource === 'video' ? '外观参考 · 可选' : '参考图'} <small>{storyboardImages.length} / {storyboardImageLimit}</small></h3><button type="button" className="storyboard-text-button" onClick={() => storyboardFileInputRef.current?.click()} disabled={storyboardBusy || storyboardImages.length >= storyboardImageLimit}>添加参考图</button></div>
                    {storyboardImages.length > 0 ? (
                      <div className={`storyboard-images${storyboardSource === 'video' ? ' storyboard-appearance-images' : ''}`} aria-label="参考图">
                        {storyboardImages.map((url, index) => <div className="storyboard-appearance-item" key={`${index}-${url.slice(-18)}`}>
                          <div className="storyboard-image-thumb"><img src={url} alt={`参考图${index + 1}`} /><span>图{index + 1}</span><button type="button" onClick={() => removeStoryboardImage(index)} disabled={storyboardBusy} aria-label={`移除参考图${index + 1}`}>×</button></div>
                          {storyboardSource === 'video' && <label><span className="visually-hidden">图{index + 1}替换对象</span><select aria-label={`图${index + 1}替换对象`} value={storyboardTarget(index)} disabled={storyboardBusy} onChange={event => { setStoryboardTargets(storyboardImages.map((_url, itemIndex) => itemIndex === index ? event.target.value as StoryboardVideoTarget : storyboardTarget(itemIndex))); resetStoryboardResult(); }}>{Object.entries(STORYBOARD_VIDEO_TARGETS).map(([target, label]) => <option key={target} value={target}>{label}</option>)}</select></label>}
                        </div>)}
                      </div>
                    ) : <div className="storyboard-modal-empty">{storyboardSource === 'video' ? '不加图片也能复刻' : '添加 1–12 张图片'}<br /><small>{storyboardSource === 'video' ? '可选：替换人物、场景或画风' : '支持上传或 Ctrl+V 粘贴'}</small></div>}
                  </section>
                  <section className="storyboard-creative-settings" aria-label="创作设置">
                    <h3>创作设置</h3>
                    {storyboardSource === 'images' && <label className="storyboard-theme-field">
                      <span>视觉技法</span>
                      <select value={storyboardTechnique} disabled={storyboardBusy} aria-label="视觉技法" aria-describedby="storyboard-technique-help"
                        onChange={(event) => { setStoryboardTechnique(event.target.value); resetStoryboardResult(); setStoryboardError(''); setStoryboardNotice(''); }}>
                        {STORYBOARD_TECHNIQUES.map((technique) => <option key={technique.value} value={technique.value}>{technique.label}</option>)}
                      </select>
                      <small id="storyboard-technique-help">{selectedStoryboardTechnique.summary}</small>
                    </label>}
                    <div className="storyboard-output-fields">
                      <label><span>目标时长（秒）</span><input aria-label="视频时长（秒）" type="number" min={storyboardSource === 'video' ? 4 : 1} max={15} value={storyboardDuration} disabled={storyboardBusy}
                        onChange={(event) => { setStoryboardDuration(Math.max(storyboardSource === 'video' ? 4 : 1, clampVideoDuration(event.target.value, 15))); resetStoryboardResult(); setStoryboardError(''); setStoryboardNotice(''); }} /></label>
                      <label><span>画幅</span><select value={storyboardRatio} disabled={storyboardBusy}
                        onChange={(event) => { setStoryboardRatio(event.target.value); resetStoryboardResult(); setStoryboardError(''); setStoryboardNotice(''); }}>
                        {VIDEO_RATIOS.map((ratio) => <option key={ratio.value} value={ratio.value}>{ratio.label}</option>)}
                      </select></label>
                    </div>
                    {storyboardSource === 'images' && <div className="storyboard-output-fields storyboard-shot-count-row">
                      <label className="storyboard-shot-count-field"><span>镜头数</span>
                        <select aria-label="镜头数" aria-describedby="storyboard-shot-count-help" value={storyboardShots === 'auto' ? 'auto' : String(storyboardShots)} disabled={storyboardBusy}
                          onChange={(event) => {
                            setStoryboardShots(event.target.value === 'auto' ? 'auto' : Number(event.target.value));
                            resetStoryboardResult();
                            setStoryboardError('');
                            setStoryboardNotice('');
                          }}>
                          <option value="auto">自动（约 {storyboardAutoBudget.target} 镜）</option>
                          {Array.from({ length: 12 }, (_, index) => index + 1).map((count) => <option key={count} value={count}>{count} 镜</option>)}
                        </select>
                        <small id="storyboard-shot-count-help">{storyboardShots === 'auto'
                          ? storyboardShotHint(storyboardAutoBudget, storyboardDuration)
                          : `${storyboardDuration} 秒切 ${storyboardActiveBudget.target} 镜，平均每镜约 ${storyboardActiveBudget.averageSeconds} 秒；单镜少于 1.5 秒就读不出动作。`}</small>
                      </label>
                    </div>}
                    {storyboardSource === 'video' && <p className="storyboard-panel-description">动作与切镜跟原片。目标时长不同时，镜头按比例映射。</p>}
                    {storyboardSource === 'images' && <label className="storyboard-theme-field">
                      <span>创作方向 <em>可选</em></span>
                      <input type="text" value={storyboardTheme} maxLength={200} disabled={storyboardBusy}
                        onChange={(event) => { setStoryboardTheme(event.target.value); resetStoryboardResult(); setStoryboardError(''); setStoryboardNotice(''); }}
                        placeholder="例如：产品广告、角色 PV" />
                    </label>}
                    <label className="storyboard-prompt-field">
                      <span>创作要求 <small>可选</small></span>
                      <textarea value={storyboardInstruction} maxLength={2000} rows={4} disabled={storyboardBusy}
                        onChange={(event) => { setStoryboardInstruction(event.target.value); resetStoryboardResult(); setStoryboardError(''); setStoryboardNotice(''); }}
                        placeholder={storyboardSource === 'video' ? '例如：A是左侧持刀者；保留侧闪和格挡，不加新招式。' : '描述动作、质感、声音或禁止项。具体要求优先于视觉技法。'} />
                    </label>
                  </section>
                </div>
                <div className="storyboard-settings-actions">
                  <button type="button" className={storyboard || storyboardVideoAnalysis ? 'storyboard-secondary-button' : 'storyboard-primary-button'} onClick={() => void runStoryboardAnalysis()} disabled={storyboardBusy || (storyboardSource === 'video' ? Boolean(storyboardVideoRangeError) || storyboardImages.length > 8 : !storyboardImages.length)}>{storyboardLoading ? '正在整理…' : storyboardSource === 'video' ? storyboardVideoAnalysis ? '重新分析视频' : '分析复刻方案' : storyboard ? '重新生成提示词' : '生成提示词'}</button>
                  <small>{storyboardSource === 'video' ? storyboardImages.length > 8 ? '视频复刻最多 8 张外观图，请移除多余图片。' : storyboardVideoRangeError || (storyboardVideoAnalysis ? '重新分析后需要再次确认，将替换当前方案。' : '先分析动作，再确认编译；使用当前 Chat 模型。') : storyboard ? '重新生成会替换当前正文与镜头计划。' : storyboardImages.length ? '使用当前 Chat 模型，仅生成文本。' : '先添加参考图，即可生成。'}</small>
                  {(storyboardImages.length > 0 || storyboardVideo) && <button type="button" className="storyboard-text-button" onClick={clearStoryboard} disabled={storyboardBusy}>清除参考与结果</button>}
                </div>
              </aside>
              <section className="storyboard-result-workspace" aria-label="图推提示词结果" aria-busy={storyboardBusy}>
                {storyboardVideoAnalysis && !storyboard ? <StoryboardVideoReview analysis={storyboardVideoAnalysis} corrections={storyboardVideoCorrections} disabled={storyboardBusy} error={storyboardError} notice={storyboardNotice} onCorrections={setStoryboardVideoCorrections} onConfirm={() => void runStoryboardVideoCompile(true)} /> : storyboard ? <>
                  <div className="storyboard-result-heading"><div><h3>{storyboard.title}</h3>{storyboard.logline && <p>{storyboard.logline}</p>}</div><span className="storyboard-result-meta">{storyboard.duration_seconds} 秒 · {storyboard.aspect_ratio} · {storyboard.shots.length} 镜</span></div>
                  <div className="storyboard-view-tabs" role="tablist" aria-label="查看分镜结果">
                    {([['prompt', '提示词'], ['plan', '镜头计划'], ['image', '分镜图']] as const).map(([view, label], index) => <button key={view} type="button" role="tab" id={`storyboard-tab-${view}`} aria-controls={`storyboard-view-${view}`} aria-selected={storyboardView === view} tabIndex={storyboardView === view ? 0 : -1} onClick={() => setStoryboardView(view)} onKeyDown={event => {
                      const views = ['prompt', 'plan', 'image'] as const;
                      const next = event.key === 'ArrowRight' ? (index + 1) % 3 : event.key === 'ArrowLeft' ? (index + 2) % 3 : event.key === 'Home' ? 0 : event.key === 'End' ? 2 : null;
                      if (next != null) { event.preventDefault(); setStoryboardView(views[next]); document.getElementById(`storyboard-tab-${views[next]}`)?.focus(); }
                    }}>{label}{view === 'plan' && <span>{storyboard.shots.length}</span>}{view === 'image' && storyboardImageStale && <span>已过期</span>}</button>)}
                  </div>
                  <div className="storyboard-result-scroll">
                    {(storyboardNotice || storyboardError) && <div className={`storyboard-status${storyboardError ? ' is-error' : ''}`} role={storyboardError ? 'alert' : 'status'}>{storyboardError || storyboardNotice}</div>}
                    {storyboardPlanStale && <div className="storyboard-sync-banner"><div><strong>正文已修改，镜头计划待同步</strong><p>同步后可继续编辑镜头、生成分镜图；失败会保留当前正文。</p></div><button type="button" className="storyboard-secondary-button" onClick={() => void runStoryboardAnalysis(true)} disabled={storyboardBusy || !storyboardPrompt.trim()}>{storyboardLoading ? '同步中…' : '同步镜头计划'}</button></div>}
                    {storyboardPlanValidation && <p className="storyboard-status is-error" role="alert">{storyboardPlanValidation}</p>}
                    <div role="tabpanel" id="storyboard-view-prompt" aria-labelledby="storyboard-tab-prompt" hidden={storyboardView !== 'prompt'}>
                      <label className="storyboard-prompt-field storyboard-main-prompt"><span>视频提示词 <small>可直接编辑；修改后同步镜头计划</small></span><textarea value={storyboardPrompt} maxLength={12000} onChange={(event) => { setStoryboardPrompt(event.target.value); setStoryboardNotice(''); storyboardImageKeyRef.current = null; }} rows={14} disabled={storyboardBusy} /></label>
                      <details className="storyboard-evidence"><summary>主体约束与画面依据</summary>
                        {storyboard.subject_locks.length > 0 && <div><b>主体约束</b>{storyboard.subject_locks.map(item => <p key={item}>{item}</p>)}</div>}
                        {storyboard.continuity_notes.length > 0 && <div><b>连续性</b>{storyboard.continuity_notes.map(item => <p key={item}>{item}</p>)}</div>}
                        {storyboard.observed_facts.length > 0 && <div><b>画面中明确看到</b>{storyboard.observed_facts.map(fact => <p key={fact.text}>{fact.text}</p>)}</div>}
                        {storyboard.uncertainties.length > 0 && <div><b>仍未确认</b>{storyboard.uncertainties.map(item => <p key={item}>{item}</p>)}</div>}
                      </details>
                    </div>
                    <div role="tabpanel" id="storyboard-view-plan" aria-labelledby="storyboard-tab-plan" hidden={storyboardView !== 'plan'}>
                      {storyboardSource === 'video' && <details className="storyboard-evidence storyboard-plan-materials"><summary>参考图索引：外观图与原片动作帧</summary><div>{storyboardReferenceImages.map((url, index) => <figure key={index}><img src={url.startsWith('/media/') ? `${API_BASE_URL}${url}` : url} alt={`计划参考图${index + 1}`} /><figcaption>图{index + 1} · {storyboardPlanImageLabels[index]}</figcaption></figure>)}</div></details>}
                      <StoryboardPlanEditor plan={storyboard} referenceCount={storyboardReferenceImages.length} disabled={storyboardBusy || storyboardPlanStale} onChange={updateStoryboardPlan} onSeekSource={storyboardSource === 'video' ? (start, end) => { const player = storyboardVideoRef.current; if (player) { player.currentTime = start; player.dataset.previewEnd = String(end); player.scrollIntoView({ block: 'nearest' }); void player.play().catch(() => setStoryboardNotice('已定位到原片镜头，请点击播放器播放。')); } } : undefined} />
                    </div>
                    <div role="tabpanel" id="storyboard-view-image" aria-labelledby="storyboard-tab-image" hidden={storyboardView !== 'image'}>
                      <section className="storyboard-image-panel" aria-label="分镜图预览">
                        <div className="storyboard-image-heading"><h3>分镜整板</h3><span>{storyboard.shots.length} 格 · 4K</span></div>
                        <p className="storyboard-panel-description">每镜对应一格，沿用当前镜头动作和参考分工。</p>
                        <div className="storyboard-scene-picker">
                          <label htmlFor="storyboard-scene-sheet">场景模型图 <small>可选 · 占索引板 Reference S1</small></label>
                          <select
                            id="storyboard-scene-sheet"
                            value={storyboardSceneId}
                            disabled={storyboardBusy || storyboardScenesLoading}
                            onChange={(event) => {
                              setStoryboardSceneId(event.target.value);
                              // 参考板变了，已出过的整板随之过期，重生成要换新的幂等键。
                              storyboardImageKeyRef.current = null;
                            }}
                          >
                            <option value="">{storyboardScenesLoading ? '正在读取场景库…' : '不用场景模型图'}</option>
                            {storyboardScenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
                          </select>
                          <small>{storyboardScenes.length ? `分镜格按所选场景平面图上的机位点摆位；共 ${storyboardReferenceTotal} 张源图进索引板。` : '场景库里还没有模型图。到长视频 → 场景库，给场景点「生成模型图」。'}</small>
                        </div>
                        {storyboardImageStale && <p className="storyboard-status">计划已更新，当前分镜图已过期。请按新计划重新生成。</p>}
                        {(storyboardImageLoading || storyboardImage?.status === 'processing') && <div className="storyboard-status" role="status">{storyboardImage?.status === 'processing' ? `分镜图 #${storyboardImage.id} 生成中 ${storyboardImage.progress ?? 0}%` : '正在提交分镜图…'}。关闭窗口后任务仍继续，结果保存到画廊。</div>}
                        {storyboardImageError && <div className="storyboard-status is-error" role="alert">{storyboardImageError}</div>}
                        {storyboardImageAsset ? <figure><a href={assetUrl(storyboardImageAsset)} target="_blank" rel="noreferrer"><img src={assetUrl(storyboardImageAsset)} alt="生成的分镜图" /></a><figcaption><a href={assetUrl(storyboardImageAsset)} target="_blank" rel="noreferrer">打开原图</a> · 已保存到画廊 #{storyboardImage?.id}</figcaption></figure> : !storyboardImageLoading && storyboardImage?.status !== 'processing' && <div className="storyboard-image-empty"><strong>还没有分镜图</strong><p>确认镜头计划后，点击下方“生成分镜图”。</p><small>gpt-image-2.5-flare · 6分/张 · 每次生成一张整板</small></div>}
                      </section>
                    </div>
                  </div>
                  <footer className="storyboard-result-actions">
                    <p>{storyboardView === 'image' ? 'gpt-image-2.5-flare · 6分/张 · 4K' : '填入后同步时长和画幅，不会立即生成视频。'}</p>
                    <div>{storyboardView === 'image' ? <button type="button" className="storyboard-primary-button" onClick={() => void runStoryboardImage()} disabled={storyboardBusy || !storyboardPrompt.trim() || storyboardPlanStale || Boolean(storyboardPlanValidation)}>{storyboardImageLoading ? '分镜图生成中…' : storyboardImage?.status === 'processing' ? '查询分镜图状态' : storyboardImage ? '重新生成分镜图' : '生成分镜图'}</button> : <>
                      <button type="button" className="storyboard-secondary-button" onClick={() => void copyStoryboard()} disabled={storyboardBusy || !storyboardPrompt.trim() || Boolean(storyboardPlanValidation)}><Copy size={14} aria-hidden="true" />复制提示词</button>
                      <button type="button" className="storyboard-primary-button" onClick={applyStoryboardToPrompt} disabled={storyboardBusy || !storyboardPrompt.trim() || Boolean(storyboardPlanValidation)}>填入视频提示词</button>
                    </>}</div>
                  </footer>
                </> : <>
                  {(storyboardNotice || storyboardError) && <div className={`storyboard-status${storyboardError ? ' is-error' : ''}`} role={storyboardError ? 'alert' : 'status'}>{storyboardError || storyboardNotice}</div>}
                  <div className="storyboard-result-empty"><span className="storyboard-empty-kicker">{storyboardSource === 'video' ? '选片段 → 核对理解 → 复刻方案' : '参考 → 提示词 → 分镜'}</span><h3>{storyboardLoading ? '正在整理你的创作…' : storyboardSource === 'video' ? '先核对动作，再生成复刻方案' : '先生成提示词，再细化镜头'}</h3><p>{storyboardLoading ? storyboardSource === 'video' ? '正在读取所选片段的采样帧，整理动作与镜头时间线。请稍候。' : '正在读取参考图、整理视觉方向和动作。请稍候。' : storyboardSource === 'video' ? '在左侧上传视频，选定 4–15 秒。可添加图片替换人物、场景或画风；分析后先由你确认。' : '在左侧添加参考图，选择技法并写下要求。生成后可编辑正文、逐镜调整或查看分镜图。'}</p></div>
                </>}
              </section>
            </div>
          </section>
        </div>,
    document.body,
  );
}
