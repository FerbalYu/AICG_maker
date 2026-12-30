import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  CHAT_ENDPOINT_OPTIONS,
  createProvider,
  deleteProvider,
  getSettings,
  saveCapabilityBinding,
  testCapabilityBinding,
  testProviderDraft,
  updateProvider,
  type ApiProvider,
  type Capability,
  type CapabilityBinding,
  type ChatEndpoint,
  type ModelKind,
  type ProviderDiagnostics,
  type ProviderModelInfo,
  type UpstreamProbe,
} from '../api';
import { notify } from '../notifications';

interface SettingsViewProps {
  onBack: () => void;
  onChanged?: () => void;
}

type CapTab = Capability;
type BusyKey =
  | 'idle'
  | 'load'
  | 'save-provider'
  | 'delete-provider'
  | 'save-binding'
  | 'test-binding'
  | 'test-model'
  | 'chat-endpoint'
  | 'test-provider';

const CAP_TABS: Array<{ id: CapTab; label: string }> = [
  { id: 'chat', label: 'Chat' },
  { id: 'image', label: '图片' },
  { id: 'video', label: '视频' },
  // 只在带视频的 vchat turn 上生效；不绑就回退确定性抽帧（见下方提示）。
  { id: 'video_understanding', label: '视频理解' },
];

const PROVIDER_PRESETS = [
  {
    id: 'grok-subscription',
    name: 'Grok（订阅）',
    baseUrl: 'https://cli-chat-proxy.grok.com/v1',
    healthPath: '/v1/models',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter 图片',
    baseUrl: 'https://openrouter.ai/api',
    healthPath: '/v1/images/models',
  },
  {
    id: 'autodl',
    name: 'AutoDL.Art',
    baseUrl: 'https://autodl.art',
    healthPath: '/docs/comfyui_api/',
  },
  {
    id: 'agnes',
    name: 'Agnes-ai',
    baseUrl: 'https://apihub.agnes-ai.com',
    healthPath: '/v1/models',
  },
  {
    // 官方文档站是 platform.minimax.cn；国际站把域名换成 api.minimaxi.com 即可。
    id: 'minimax',
    name: 'MiniMax 官方 H3',
    baseUrl: 'https://api.minimax.cn',
    healthPath: '/v2/query/video_generation',
  },
  {
    // GoAnyAI 聚合平台：OpenAI 兼容，视频走 POST /v1/videos + GET /v1/videos/{id}。
    id: 'goanyai',
    name: 'GoAnyAI',
    baseUrl: 'https://goanyai.com',
    healthPath: '/v1/models',
  },
  {
    id: 'z-image',
    name: '本机 z-image（WaterFish）',
    baseUrl: 'local://z-image',
    healthPath: '/local/health',
  },
  {
    id: 'qwen-image-2.1',
    name: '本机 Qwen Image 2.1',
    baseUrl: 'local://qwen-image-2.1',
    healthPath: '/local/health',
  },
] as const;

const EMPTY_PROVIDER_FORM = {
  id: null as number | null,
  name: '',
  baseUrl: '',
  apiKey: '',
  healthPath: '/v1/models',
};

function kindLabel(kind?: string | null) {
  if (kind === 'chat') return 'Chat';
  if (kind === 'video_understanding') return '视频理解';
  if (kind === 'image') return '图片';
  if (kind === 'video') return '视频';
  return '其他';
}

/**
 * 「视频理解」用的是 chat-completions 模型：供应源目录里它们的 `kind` 是 `chat`。
 * 若按 capability 原样过滤会得到空列表、模型下拉框变空，所以这里映射到 chat。
 */
function modelKindForCapability(capability: Capability): ModelKind {
  return capability === 'video_understanding' ? 'chat' : (capability as ModelKind);
}

function filterModels(models: ProviderModelInfo[], capability: Capability) {
  const kind = modelKindForCapability(capability);
  const matched = models.filter((model) => model.kind === kind);
  return matched.length
    ? matched
    : models.filter((model) => model.kind === 'unknown' || model.kind === kind);
}

function isLocalImage(url: string) {
  return ['local://z-image', 'local://qwen-image-2.1'].includes(url.trim().toLowerCase());
}

function isGrokSubscription(url: string) {
  try {
    return new URL(url).hostname.toLowerCase() === 'cli-chat-proxy.grok.com';
  } catch {
    return false;
  }
}

function isLocalZImageModel(modelId: string) {
  const id = modelId.trim().toLowerCase();
  return id === 'z-image-local' || id.startsWith('z-image-local');
}

/**
 * 某个供应源自己已知的模型（推荐优先），用于切换供应源时把模型 ID 同步过去。
 * 本机 z-image 以 `local://z-image` 端点为唯一判据：线上源上残留的 `z-image-local`
 * 记录是历史探测污染，不能拿来当它的模型。
 */
function providerModelsFor(provider: ApiProvider | null, capability: Capability): ProviderModelInfo[] {
  if (!provider) return [];
  const local = isLocalImage(provider.baseUrl);
  const recommended =
    capability === 'chat' || capability === 'video_understanding'
      ? provider.recommendedChatModel
      : capability === 'image'
        ? provider.recommendedImageModel
        : provider.recommendedVideoModel;
  const kind = modelKindForCapability(capability);
  const candidates: ProviderModelInfo[] = [];
  if (recommended) candidates.push({ id: recommended, kind });
  for (const model of provider.lastModels || []) {
    if (!candidates.some((entry) => entry.id === model.id)) candidates.push(model);
  }
  return candidates.filter((model) => {
    if (model.kind !== kind && model.kind !== 'unknown') return false;
    if (provider.baseUrl.trim().toLowerCase() === 'local://qwen-image-2.1') return model.id === 'qwen-image-2.1-local';
    return local ? isLocalZImageModel(model.id) : !isLocalZImageModel(model.id) && model.id !== 'qwen-image-2.1-local';
  });
}

function bindingSummary(binding?: CapabilityBinding | null) {
  if (!binding) return '未读取';
  if (!binding.configured) return '未配置';
  return `${binding.providerName || '环境变量'} / ${binding.modelId}`;
}

export function SettingsView({ onBack, onChanged }: SettingsViewProps) {
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [bindings, setBindings] = useState<Record<Capability, CapabilityBinding> | null>(null);
  const [defaults, setDefaults] = useState<Record<Capability, string> | null>(null);
  const [tab, setTab] = useState<CapTab>('chat');
  const [busy, setBusy] = useState<BusyKey>('idle');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [providerQuery, setProviderQuery] = useState('');
  const [providerEditorOpen, setProviderEditorOpen] = useState(false);
  const [providerProbe, setProviderProbe] = useState<UpstreamProbe | null>(null);
  // 最近一次失败的操作，决定通知里的「重试」按钮重放哪一步；
  // 删除/切换端点没有可重放的参数，所以允许为 null（退化成重新读取配置）。
  const [retryAction, setRetryAction] = useState<
    'load' | 'test-binding' | 'test-model' | 'test-provider' | 'save-binding' | 'save-provider' | null
  >('load');
  // 通知里的“重试”按钮活在 React 之外，所以它读一个 ref，指向按当前失败操作
  // 分发出来的重试入口。通知因此只在错误文案变化时重建，不随 busy 抖动。
  const retryEntryRef = useRef<() => void>(() => {});

  const [providerForm, setProviderForm] = useState(EMPTY_PROVIDER_FORM);
  const [drafts, setDrafts] = useState<Record<Capability, { providerId: number | ''; modelId: string }>>({
    chat: { providerId: '', modelId: '' },
    image: { providerId: '', modelId: '' },
    video: { providerId: '', modelId: '' },
    video_understanding: { providerId: '', modelId: '' },
  });
  const [diagnosticsByCap, setDiagnosticsByCap] = useState<Partial<Record<Capability, ProviderDiagnostics>>>({});

  const loading = busy === 'load' && !bindings;
  const blocked = busy !== 'idle';

  const load = useCallback(async () => {
    setBusy('load');
    try {
      const data = await getSettings();
      setProviders(data.providers);
      setBindings(data.bindings);
      setDefaults(data.defaults);
      setDrafts({
        chat: {
          providerId: data.bindings.chat.providerId ?? '',
          modelId: data.bindings.chat.modelId || data.defaults.chat,
        },
        image: {
          providerId: data.bindings.image.providerId ?? '',
          modelId: data.bindings.image.modelId || data.defaults.image,
        },
        video: {
          providerId: data.bindings.video.providerId ?? '',
          modelId: data.bindings.video.modelId || data.defaults.video,
        },
        video_understanding: {
          providerId: data.bindings.video_understanding?.providerId ?? '',
          modelId: data.bindings.video_understanding?.modelId || data.defaults.video_understanding,
        },
      });
      setError('');
    } catch (err) {
      setRetryAction('load');
      setError(err instanceof Error ? err.message : '读取配置失败');
    } finally {
      setBusy('idle');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!message || error) return;
    const timer = window.setTimeout(() => setMessage(''), 2800);
    return () => window.clearTimeout(timer);
  }, [message, error]);

  // 失败提示走右上角通知，不再挤在顶栏和配置表单之间那一行：
  // 那里既会被表单挡住，也会因为内容太短而看不出是哪个操作失败了。
  const errorNoticeKey = useRef<string | null>(null);
  useEffect(() => {
    if (!error) {
      if (errorNoticeKey.current) {
        notify.destroy(errorNoticeKey.current);
        errorNoticeKey.current = null;
      }
      return;
    }
    // key 只跟错误文案绑定：同一个失败重复触发时原地刷新，不再叠卡片。
    errorNoticeKey.current = `settings:error:${error}`;
    notify.error({
      key: errorNoticeKey.current,
      message: '接口配置操作失败',
      description: error,
      btn: { label: '重试', onClick: () => retryEntryRef.current() },
    });
  }, [error]);

  useEffect(
    () => () => {
      if (errorNoticeKey.current) notify.destroy(errorNoticeKey.current);
    },
    [],
  );

  const currentDraft = drafts[tab];
  const currentBinding = bindings?.[tab];
  const currentDiagnostics = diagnosticsByCap[tab];
  const modelsForTab = useMemo(
    () => filterModels(currentDiagnostics?.models || [], tab),
    [currentDiagnostics?.models, tab],
  );
  const recommendedModel =
    tab === 'chat'
      ? currentDiagnostics?.recommendedChatModel
      : tab === 'image'
        ? currentDiagnostics?.recommendedImageModel
        : currentDiagnostics?.recommendedVideoModel;

  const selectedProvider =
    currentDraft.providerId === ''
      ? null
      : providers.find((provider) => provider.id === currentDraft.providerId) || null;

  /** 该供应源自己的模型目录 + 本次探测结果，去重后作为模型 ID 的候选。 */
  const modelSuggestions = useMemo(() => {
    const merged = new Map<string, ProviderModelInfo>();
    for (const model of providerModelsFor(selectedProvider, tab)) merged.set(model.id, model);
    for (const model of modelsForTab) if (!merged.has(model.id)) merged.set(model.id, model);
    return [...merged.values()];
  }, [modelsForTab, selectedProvider, tab]);

  const visibleProviders = useMemo(() => {
    const query = providerQuery.trim().toLowerCase();
    if (!query) return providers;
    return providers.filter((provider) => {
      const haystack = `${provider.name} ${provider.baseUrl}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [providerQuery, providers]);

  const savedProviderId = currentBinding?.providerId ?? '';
  const savedModelId = currentBinding?.modelId || defaults?.[tab] || '';
  const bindingDirty =
    currentDraft.providerId !== savedProviderId || currentDraft.modelId.trim() !== savedModelId;
  const canSaveBinding = Boolean(currentDraft.modelId.trim());
  const healthPathAdvanced = providerForm.healthPath.trim() !== '/v1/models';

  const resetProviderForm = useCallback(() => {
    setProviderForm(EMPTY_PROVIDER_FORM);
    setProviderProbe(null);
    setProviderEditorOpen(false);
  }, []);

  const openCreateProvider = () => {
    setProviderForm(EMPTY_PROVIDER_FORM);
    setProviderProbe(null);
    setProviderEditorOpen(true);
  };

  const applyPreset = (preset: (typeof PROVIDER_PRESETS)[number]) => {
    setProviderForm({
      id: null,
      name: preset.name,
      baseUrl: preset.baseUrl,
      apiKey: '',
      healthPath: preset.healthPath,
    });
    setProviderProbe(null);
    setMessage(`已填入 ${preset.name}`);
  };

  const beginEditProvider = (provider: ApiProvider) => {
    setProviderForm({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      apiKey: '',
      healthPath: provider.healthPath || '/v1/models',
    });
    setProviderProbe(null);
    setProviderEditorOpen(true);
  };

  const applyProviderForTab = (provider: ApiProvider) => {
    // 换供应源必须同时换模型：上一个源的模型 ID 留在这里，轻则绑错，
    // 重则（`z-image-local`）把线上源重新判成本机推理，看起来“换不回去”。
    const candidate = providerModelsFor(provider, tab)[0]?.id ?? '';
    setDrafts((previous) => ({
      ...previous,
      [tab]: { providerId: provider.id, modelId: candidate },
    }));
  };

  useEffect(() => {
    if (!providerEditorOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || busy !== 'idle') return;
      event.preventDefault();
      resetProviderForm();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, providerEditorOpen, resetProviderForm]);

  const handleSaveProvider = async (event: FormEvent) => {
    event.preventDefault();
    setBusy('save-provider');
    setError('');
    try {
      if (providerForm.id == null) {
        await createProvider({
          name: providerForm.name.trim(),
          baseUrl: providerForm.baseUrl.trim(),
          apiKey: providerForm.apiKey.trim(),
          healthPath: providerForm.healthPath.trim() || '/v1/models',
        });
        setMessage('供应源已添加');
      } else {
        await updateProvider(providerForm.id, {
          name: providerForm.name.trim(),
          baseUrl: providerForm.baseUrl.trim(),
          ...(providerForm.apiKey.trim() ? { apiKey: providerForm.apiKey.trim() } : {}),
          healthPath: providerForm.healthPath.trim() || '/v1/models',
        });
        setMessage('供应源已更新');
      }
      resetProviderForm();
      await load();
      onChanged?.();
    } catch (err) {
      setRetryAction('save-provider');
      setError(err instanceof Error ? err.message : '保存供应源失败');
    } finally {
      setBusy('idle');
    }
  };

  const handleDeleteProvider = async (provider: ApiProvider) => {
    const confirmed = window.confirm(`删除供应源「${provider.name}」？已绑定的能力会回到未指定供应源。`);
    if (!confirmed) return;
    setBusy('delete-provider');
    setError('');
    try {
      await deleteProvider(provider.id);
      if (providerForm.id === provider.id) resetProviderForm();
      setMessage(`已删除「${provider.name}」`);
      await load();
      onChanged?.();
    } catch (err) {
      setRetryAction('load');
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy('idle');
    }
  };

  const handleSaveBinding = async () => {
    if (!canSaveBinding) return;
    setBusy('save-binding');
    setError('');
    try {
      const providerId = currentDraft.providerId === '' ? null : Number(currentDraft.providerId);
      const result = await saveCapabilityBinding(tab, {
        providerId,
        modelId: currentDraft.modelId.trim(),
      });
      setBindings(result.bindings);
      setMessage(`${CAP_TABS.find((item) => item.id === tab)?.label} 绑定已保存`);
      onChanged?.();
    } catch (err) {
      setRetryAction('save-binding');
      setError(err instanceof Error ? err.message : '保存绑定失败');
    } finally {
      setBusy('idle');
    }
  };

  const handleChangeChatEndpoint = async (chatEndpoint: ChatEndpoint) => {
    if (!selectedProvider) return;
    setBusy('chat-endpoint');
    setError('');
    try {
      const updated = await updateProvider(selectedProvider.id, { chatEndpoint });
      setProviders((previous) => previous.map((item) => (item.id === updated.id ? updated : item)));
      setMessage(`端点格式已切换为 ${CHAT_ENDPOINT_OPTIONS.find((item) => item.value === chatEndpoint)?.label || chatEndpoint}`);
      onChanged?.();
    } catch (err) {
      setRetryAction('load');
      setError(err instanceof Error ? err.message : '切换端点格式失败');
    } finally {
      setBusy('idle');
    }
  };

  const runBindingTest = async (options: { onlyModel?: boolean } = {}) => {
    const onlyModel = Boolean(options.onlyModel);
    setBusy(onlyModel ? 'test-model' : 'test-binding');
    setError('');
    try {
      const providerId = currentDraft.providerId === '' ? null : Number(currentDraft.providerId);
      const result = await testCapabilityBinding(tab, {
        providerId,
        modelId: currentDraft.modelId.trim(),
        ...(onlyModel ? { onlyModel: true } : {}),
      });
      setDiagnosticsByCap((previous) => ({ ...previous, [tab]: result.diagnostics }));
      if (result.provider) {
        setProviders((previous) =>
          previous.map((item) => (item.id === result.provider?.id ? result.provider! : item)),
        );
      }
      if (!onlyModel) {
        const preferred =
          tab === 'chat'
            ? result.diagnostics.recommendedChatModel
            : tab === 'image'
              ? result.diagnostics.recommendedImageModel
              : result.diagnostics.recommendedVideoModel;
        if (preferred && !currentDraft.modelId.trim()) {
          setDrafts((previous) => ({
            ...previous,
            [tab]: { ...previous[tab], modelId: preferred },
          }));
        }
      }
      setMessage(result.probe.message);
      if (result.probe.status === 'unavailable') {
        setRetryAction(onlyModel ? 'test-model' : 'test-binding');
        setError(result.probe.message);
      }
    } catch (err) {
      setRetryAction(onlyModel ? 'test-model' : 'test-binding');
      setError(err instanceof Error ? err.message : '测试失败');
    } finally {
      setBusy('idle');
    }
  };

  const handleTestBinding = () => runBindingTest();
  const handleTestCurrentModel = () => runBindingTest({ onlyModel: true });

  const handleTestProvider = async () => {
    setBusy('test-provider');
    setError('');
    try {
      const result = await testProviderDraft({
        ...(providerForm.id != null ? { providerId: providerForm.id } : {}),
        baseUrl: providerForm.baseUrl.trim(),
        apiKey: providerForm.apiKey.trim() || undefined,
        healthPath: providerForm.healthPath.trim() || undefined,
      });
      setProviderProbe(result.probe);
      if (result.provider) {
        setProviders((previous) =>
          previous.map((item) => (item.id === result.provider?.id ? result.provider! : item)),
        );
      }
      setMessage(result.probe.status === 'unavailable' ? '' : result.probe.message);
      if (result.probe.status === 'unavailable') setRetryAction('test-provider');
    } catch (err) {
      setProviderProbe(null);
      setRetryAction('test-provider');
      setError(err instanceof Error ? err.message : '测试失败');
    } finally {
      setBusy('idle');
    }
  };

  const useRecommendedModel = () => {
    if (!recommendedModel) return;
    setDrafts((previous) => ({
      ...previous,
      [tab]: { ...previous[tab], modelId: recommendedModel },
    }));
  };

  const retryFailed = useCallback(() => {
    if (retryAction === 'test-binding') return void handleTestBinding();
    if (retryAction === 'test-model') return void handleTestCurrentModel();
    if (retryAction === 'test-provider') return void handleTestProvider();
    if (retryAction === 'save-binding') return void handleSaveBinding();
    if (retryAction === 'save-provider') {
      const form = document.querySelector<HTMLFormElement>('#settings-provider-form');
      form?.requestSubmit();
      return;
    }
    // `null`（删除 / 切换端点）没有可复用的参数，重试退化成重新读取配置：
    // 比假装重放诚实，也能立刻把界面拉回服务端的真实状态。
    return void load();
  }, [retryAction]);
  retryEntryRef.current = retryFailed;

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button type="button" className="ghost-btn" onClick={onBack}>
          ← 返回画廊
        </button>
        <div>
          <div className="brand">接口配置</div>
        </div>
        <button
          type="button"
          className="ghost-btn"
          disabled={blocked}
          onClick={() => void load()}
        >
          {busy === 'load' ? '刷新中' : '刷新'}
        </button>
      </header>

      {message && !error && (
        <div className="banner-message" role="status">
          <span>{message}</span>
          <button
            type="button"
            className="banner-dismiss"
            aria-label="关闭提示"
            onClick={() => setMessage('')}
          >
            ×
          </button>
        </div>
      )}

      {loading || !bindings || !defaults ? (
        <div className="settings-shell">
          {error ? (
            <div className="settings-empty">
              配置读取失败
              <button type="button" className="settings-btn-primary" disabled={blocked} onClick={() => retryFailed()}>
                重新读取
              </button>
            </div>
          ) : (
            <div className="settings-empty">读取配置...</div>
          )}
        </div>
      ) : (
        <div className="settings-shell">
          <nav className="settings-caps" role="tablist" aria-label="能力">
            {CAP_TABS.map((item) => {
              const binding = bindings[item.id];
              const selected = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`settings-cap${selected ? ' is-active' : ''}${binding.configured ? '' : ' is-missing'}`}
                  onClick={() => setTab(item.id)}
                >
                  <span className={`settings-overview-dot ${binding.configured ? 'is-ready' : 'is-missing'}`} />
                  <span className="settings-cap-copy">
                    <strong>{item.label}</strong>
                    <small>{bindingSummary(binding)}</small>
                  </span>
                </button>
              );
            })}
          </nav>

          <div className="settings-workspace">
            <section className="settings-card settings-route" aria-label={`${CAP_TABS.find((item) => item.id === tab)?.label} 绑定`}>
              <div className="settings-card-head">
                <h2>{CAP_TABS.find((item) => item.id === tab)?.label} 绑定</h2>
                <div className="settings-route-flags">
                  <span className={`settings-pill ${currentBinding?.configured ? 'settings-pill-ok' : 'settings-pill-warn'}`}>
                    {currentBinding?.configured ? '已配置' : '未完整'}
                  </span>
                  {bindingDirty && <span className="settings-pill settings-pill-warn">未保存</span>}
                </div>
              </div>

              {selectedProvider && (
                <div className="settings-selected-account">
                  <code>{selectedProvider.baseUrl}</code>
                  <span
                    className={`settings-pill ${
                      selectedProvider.hasApiKey || isGrokSubscription(selectedProvider.baseUrl)
                        ? 'settings-pill-ok'
                        : 'settings-pill-warn'
                    }`}
                  >
                    {selectedProvider.hasApiKey
                      ? `Key ${selectedProvider.apiKeyMasked}`
                      : isGrokSubscription(selectedProvider.baseUrl)
                        ? '订阅登录'
                        : 'Key 未设置'}
                  </span>
                </div>
              )}

              <div className="settings-form-grid">
                <label>
                  <span>供应源</span>
                  <select
                    value={currentDraft.providerId}
                    onChange={(event) => {
                      const raw = event.target.value;
                      if (!raw) {
                        // 环境变量回退：模型跟回该能力的默认值，避免留着别的源的模型。
                        setDrafts((previous) => ({
                          ...previous,
                          [tab]: { providerId: '', modelId: defaults[tab] || '' },
                        }));
                        return;
                      }
                      const provider = providers.find((item) => item.id === Number(raw));
                      if (provider) {
                        applyProviderForTab(provider);
                        return;
                      }
                      setDrafts((previous) => ({
                        ...previous,
                        [tab]: { ...previous[tab], providerId: Number(raw) },
                      }));
                    }}
                  >
                    <option value="">环境变量回退</option>
                    {providers.map((provider) => {
                      const owned = providerModelsFor(provider, tab);
                      return (
                        <option key={provider.id} value={provider.id}>
                          {provider.name}
                          {owned.length ? ` · ${owned[0].id}` : ''}
                        </option>
                      );
                    })}
                  </select>
                </label>
                <label>
                  <span>模型 ID</span>
                  <input
                    value={currentDraft.modelId}
                    onChange={(event) =>
                      setDrafts((previous) => ({
                        ...previous,
                        [tab]: { ...previous[tab], modelId: event.target.value },
                      }))
                    }
                    placeholder={defaults[tab]}
                    list={`models-${tab}`}
                    spellCheck={false}
                  />
                  <datalist id={`models-${tab}`}>
                    {modelSuggestions.map((model) => (
                      <option key={model.id} value={model.id} />
                    ))}
                  </datalist>
                  {!currentDraft.modelId.trim() ? (
                    <small className="settings-muted">
                      {selectedProvider
                        ? `「${selectedProvider.name}」还没有已知的${kindLabel(tab)}模型：先点“测试连通”拉取，或直接填写模型 ID`
                        : `未指定供应源时使用默认模型；这里可以改成本机或中转站支持的模型 ID`}
                    </small>
                  ) : null}
                </label>
              </div>

              <div className="settings-row-actions">
                <button type="button" disabled={blocked} onClick={() => void handleTestBinding()}>
                  {busy === 'test-binding' ? '测试中...' : '测试连通'}
                </button>
                <button
                  type="button"
                  disabled={blocked || !currentDraft.modelId.trim()}
                  title={!currentDraft.modelId.trim() ? '先填写模型 ID' : '只测试当前模型 ID'}
                  onClick={() => void handleTestCurrentModel()}
                >
                  {busy === 'test-model' ? '测试中...' : '测试当前模型'}
                </button>
                <button
                  type="button"
                  className="settings-btn-primary"
                  disabled={blocked || !canSaveBinding}
                  title={!canSaveBinding ? '填写模型 ID 后再保存' : undefined}
                  onClick={() => void handleSaveBinding()}
                >
                  {busy === 'save-binding' ? '保存中...' : '保存'}
                </button>
                {recommendedModel ? (
                  <button type="button" className="ghost-btn" disabled={blocked} onClick={useRecommendedModel}>
                    填入推荐模型
                  </button>
                ) : null}
                {tab === 'chat' && selectedProvider ? (
                  <label className="settings-inline-field">
                    <span>端点格式</span>
                    <select
                      value={selectedProvider.chatEndpoint}
                      disabled={blocked}
                      onChange={(event) => void handleChangeChatEndpoint(event.target.value as ChatEndpoint)}
                    >
                      {CHAT_ENDPOINT_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>

              {currentDiagnostics && (
                <div className="settings-diagnostics">
                  <div className="settings-diag-summary">{currentDiagnostics.message}</div>
                  <div className="settings-model-title">
                    模型
                    <span className="tabular-nums">（{modelsForTab.length}）</span>
                  </div>
                  <div className="provider-model-chips">
                    {modelsForTab.map((model) => (
                      <button
                        key={model.id}
                        type="button"
                        className={`provider-model-chip kind-${model.kind}${currentDraft.modelId === model.id ? ' is-selected' : ''}`}
                        onClick={() =>
                          setDrafts((previous) => ({
                            ...previous,
                            [tab]: { ...previous[tab], modelId: model.id },
                          }))
                        }
                      >
                        <em>{kindLabel(model.kind)}</em>
                        {model.id}
                      </button>
                    ))}
                    {!modelsForTab.length && <span className="settings-muted">没有可匹配模型</span>}
                  </div>
                  {!!currentDiagnostics.modelTests.length && (
                    <>
                      <div className="settings-model-title">连通结果</div>
                      <ul className="provider-model-tests">
                        {currentDiagnostics.modelTests.map((item) => (
                          <li key={`${item.id}-${item.status}`} className={`test-${item.status}`}>
                            <strong>{item.id}</strong>
                            <span>{kindLabel(item.kind)}</span>
                            <span>
                              {item.status === 'available' ? '可连' : item.status === 'skipped' ? '已列出' : '失败'}
                            </span>
                            <span>
                              {item.message}
                              {item.latencyMs != null ? (
                                <span className="settings-test-latency">{` · ${item.latencyMs}ms`}</span>
                              ) : null}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
            </section>

            <section className="settings-card settings-accounts" aria-label="供应源">
              <div className="settings-card-head">
                <div>
                  <h2>供应源</h2>
                  <span className="settings-count tabular-nums">{providers.length}</span>
                </div>
                <button type="button" className="ghost-btn" disabled={blocked} onClick={openCreateProvider}>
                  添加
                </button>
              </div>

              {providers.length > 0 && (
                <label className="settings-search">
                  <span className="sr-only">搜索供应源</span>
                  <input
                    value={providerQuery}
                    onChange={(event) => setProviderQuery(event.target.value)}
                    placeholder="搜索名称或地址"
                  />
                </label>
              )}

              <ul className="settings-provider-list">
                {providers.length === 0 && (
                  <li className="settings-empty-row">
                    还没有供应源
                    {!providerEditorOpen && (
                      <button type="button" className="settings-btn-primary" onClick={openCreateProvider}>
                        添加供应源
                      </button>
                    )}
                  </li>
                )}
                {providers.length > 0 && visibleProviders.length === 0 && (
                  <li className="settings-empty-row">没有匹配的供应源</li>
                )}
                {visibleProviders.map((provider) => {
                  const selected = currentDraft.providerId === provider.id;
                  const probeStatus = String(provider.lastProbeStatus || '');
                  return (
                    <li key={provider.id} className={selected ? 'is-selected' : undefined}>
                      <button
                        type="button"
                        className="settings-provider-main"
                        disabled={blocked}
                        onClick={() => applyProviderForTab(provider)}
                      >
                        <strong>{provider.name}</strong>
                        <div className="settings-muted">{provider.baseUrl}</div>
                        <div className="settings-provider-meta">
                          <span
                            className={`settings-pill ${
                              provider.hasApiKey || isGrokSubscription(provider.baseUrl)
                                ? 'settings-pill-ok'
                                : 'settings-pill-warn'
                            }`}
                          >
                            {provider.hasApiKey
                              ? `Key ${provider.apiKeyMasked}`
                              : isGrokSubscription(provider.baseUrl)
                                ? '订阅登录'
                                : 'Key 未设置'}
                          </span>
                          {provider.usedBy?.length ? (
                            provider.usedBy.map((cap) => (
                              <span key={cap} className={`settings-pill settings-pill-cap-${cap}`}>
                                {kindLabel(cap)}
                              </span>
                            ))
                          ) : (
                            <span className="settings-pill settings-pill-idle">未绑定</span>
                          )}
                          {probeStatus === 'unavailable' && <span className="settings-pill settings-pill-warn">探测失败</span>}
                          {probeStatus === 'available' && <span className="settings-pill settings-pill-ok">可连</span>}
                        </div>
                      </button>
                      <div className="settings-row-actions">
                        <button type="button" disabled={blocked} onClick={() => beginEditProvider(provider)}>
                          编辑
                        </button>
                        <button
                          type="button"
                          className="danger-subtle"
                          disabled={blocked}
                          onClick={() => void handleDeleteProvider(provider)}
                        >
                          {busy === 'delete-provider' && providerForm.id === provider.id ? '删除中...' : '删除'}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>
        </div>
      )}

      {providerEditorOpen && (
        <div
          className="settings-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && busy === 'idle') resetProviderForm();
          }}
        >
          <section
            className="settings-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-provider-title"
          >
            <div className="settings-modal-header">
              <strong id="settings-provider-title">
                {providerForm.id == null ? '添加供应源' : `编辑 ${providerForm.name || `#${providerForm.id}`}`}
              </strong>
              <button
                type="button"
                className="banner-dismiss"
                disabled={blocked}
                aria-label="关闭"
                onClick={resetProviderForm}
              >
                ×
              </button>
            </div>
            <form id="settings-provider-form" className="settings-form" onSubmit={(event) => void handleSaveProvider(event)}>
              {providerForm.id == null && (
                <div className="settings-preset-row" aria-label="预置">
                  {PROVIDER_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="settings-preset"
                      disabled={blocked}
                      onClick={() => applyPreset(preset)}
                    >
                      {preset.id === 'z-image' ? 'z-image' : preset.id === 'openrouter' ? 'OpenRouter' : preset.name}
                    </button>
                  ))}
                </div>
              )}
              <div className="settings-form-grid">
                <label>
                  <span>名称</span>
                  <input
                    value={providerForm.name}
                    onChange={(event) => setProviderForm((prev) => ({ ...prev, name: event.target.value }))}
                    placeholder="例如：中转A"
                    required
                  />
                </label>
                <label>
                  <span>Base URL</span>
                  <input
                    value={providerForm.baseUrl}
                    onChange={(event) => setProviderForm((prev) => ({ ...prev, baseUrl: event.target.value }))}
                    placeholder="https://..."
                    required
                  />
                </label>
                <label>
                  <span>API Key{providerForm.id != null ? '（留空不改）' : ''}</span>
                  <input
                    type="password"
                    value={providerForm.apiKey}
                    onChange={(event) => setProviderForm((prev) => ({ ...prev, apiKey: event.target.value }))}
                    placeholder={providerForm.id == null ? 'sk-...' : '••••'}
                    required={
                      providerForm.id == null &&
                      !isLocalImage(providerForm.baseUrl) &&
                      !isGrokSubscription(providerForm.baseUrl)
                    }
                    autoComplete="off"
                  />
                </label>
              </div>
              <details className="settings-advanced" open={healthPathAdvanced}>
                <summary>模型列表路径</summary>
                <label>
                  <span className="sr-only">模型列表路径</span>
                  <input
                    value={providerForm.healthPath}
                    onChange={(event) => setProviderForm((prev) => ({ ...prev, healthPath: event.target.value }))}
                    placeholder="/v1/models"
                  />
                </label>
              </details>
              {providerProbe && (
                <div className={`settings-probe is-${providerProbe.status}`}>{providerProbe.message}</div>
              )}
              <div className="settings-row-actions">
                <button type="button" disabled={blocked || !providerForm.baseUrl.trim()} onClick={() => void handleTestProvider()}>
                  {busy === 'test-provider' ? '测试中...' : '测试账号'}
                </button>
                <button type="submit" disabled={blocked}>
                  {busy === 'save-provider' ? '保存中...' : providerForm.id == null ? '添加' : '保存'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
