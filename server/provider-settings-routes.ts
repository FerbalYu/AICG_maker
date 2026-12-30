import type { Express, Request, Response } from 'express';
import { AppError } from './errors.js';
import { CHAT_ENDPOINTS, createGrokClient, normalizeChatEndpoint, type ChatEndpoint, type GrokDiagnostics, type GrokProbeResult } from './grok.js';
import { AUTODL_VIDEO_WORKFLOW_CHOICES } from '../shared/autodl-workflows.js';
import { detectProviderFamily } from './adapters.js';
import { isGrokSubscriptionBaseUrl } from './grok-subscription.js';

export type ProviderCapability = 'chat' | 'image' | 'video' | 'video_understanding';

export interface ProviderRow {
  id: number;
  name: string;
  base_url: string;
  api_key: string;
  health_path: string;
  chat_model: string;
  chat_endpoint: string | null;
  is_active: number;
  last_probe_status: string | null;
  last_probe_message: string | null;
  last_probe_latency_ms: number | null;
  last_probed_at: string | null;
  last_models_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface CapabilityRuntimeView {
  capability: ProviderCapability;
  providerId: number | null;
  providerName: string;
  baseUrl: string;
  apiKey: string;
  healthPath: string;
  modelId: string;
  chatEndpoint: ChatEndpoint;
  source: 'binding' | 'env';
}

export interface ProviderSettingsRouteDeps {
  defaultModels: Record<ProviderCapability, string>;
  envChatModel: string;
  envHealthPath: string;
  capabilityRuntime: Record<ProviderCapability, CapabilityRuntimeView>;
  runAsync: (sql: string, params?: unknown[]) => Promise<{ lastID: number }>;
  listProviderRows: () => Promise<ProviderRow[]>;
  getProviderRow: (id: number) => Promise<ProviderRow | undefined>;
  toPublicProvider: (row: ProviderRow) => unknown;
  toPublicBinding: (runtime: CapabilityRuntimeView) => unknown;
  publicBindings: () => unknown;
  respondError: (
    res: Response,
    error: unknown,
    fallback: { code: string; message: string; status?: number; retryable?: boolean },
  ) => unknown;
  normalizeBaseUrl: (value: string) => string;
  isLocalImageBaseUrl: (value: string) => boolean;
  isCapability: (value: unknown) => value is ProviderCapability;
  loadCapabilityBindingsFromDb: () => Promise<void>;
  upsertCapabilityBinding: (input: { capability: ProviderCapability; providerId: number | null; modelId: string }) => Promise<unknown>;
  saveProviderProbe: (id: number, probe: GrokDiagnostics) => Promise<unknown>;
  setHealthCache: (probe: GrokProbeResult) => void;
}

/**
 * Provider accounts + capability bindings + model diagnostics: the settings
 * domain extracted from server/index.ts. Handler logic, error codes, response
 * shapes, DB statements and probe side effects are unchanged.
 */
export function registerProviderSettingsRoutes(app: Express, deps: ProviderSettingsRouteDeps): void {
  const {
    defaultModels: DEFAULT_MODELS,
    envChatModel: ENV_XAI_CHAT_MODEL,
    envHealthPath: ENV_XAI_HEALTH_PATH,
    capabilityRuntime,
    runAsync,
    listProviderRows,
    getProviderRow,
    toPublicProvider,
    toPublicBinding,
    publicBindings,
    respondError,
    normalizeBaseUrl,
    isLocalImageBaseUrl,
    isCapability,
    loadCapabilityBindingsFromDb,
    upsertCapabilityBinding,
    saveProviderProbe,
    setHealthCache,
  } = deps;

  /** 探测与模型目录的语义分类：视频理解走 chat-completions。 */
  const probeKindOf = (capability: ProviderCapability): 'chat' | 'image' | 'video' =>
    capability === 'video_understanding' ? 'chat' : capability;

function parseProviderInput(body: Record<string, unknown>, options: { partial?: boolean } = {}) {
  const partial = Boolean(options.partial);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const baseUrlRaw = typeof body.baseUrl === 'string' ? body.baseUrl : typeof body.base_url === 'string' ? body.base_url : '';
  const baseUrl = normalizeBaseUrl(baseUrlRaw);
  const apiKey =
    typeof body.apiKey === 'string'
      ? body.apiKey.trim()
      : typeof body.api_key === 'string'
        ? body.api_key.trim()
        : '';
  const healthPathRaw =
    typeof body.healthPath === 'string'
      ? body.healthPath.trim()
      : typeof body.health_path === 'string'
        ? body.health_path.trim()
        : '';
  const chatEndpointRaw =
    typeof body.chatEndpoint === 'string'
      ? body.chatEndpoint.trim()
      : typeof body.chat_endpoint === 'string'
        ? body.chat_endpoint.trim()
        : '';
  const hasChatEndpoint = 'chatEndpoint' in body || 'chat_endpoint' in body;
  if (hasChatEndpoint && chatEndpointRaw && !(CHAT_ENDPOINTS as string[]).includes(chatEndpointRaw)) {
    throw new AppError({
      code: 'PROVIDER_CHAT_ENDPOINT_INVALID',
      message: '端点格式无效，只能是 chat_completions、anthropic_messages 或 responses',
      status: 400,
    });
  }

  if (!partial || 'name' in body) {
    if (!name) {
      throw new AppError({ code: 'PROVIDER_NAME_REQUIRED', message: '请填写供应源名称', status: 400 });
    }
    if (name.length > 80) {
      throw new AppError({ code: 'PROVIDER_NAME_TOO_LONG', message: '供应源名称过长', status: 400 });
    }
  }
  if (!partial || 'baseUrl' in body || 'base_url' in body) {
    if (!baseUrl) {
      throw new AppError({ code: 'PROVIDER_BASE_URL_REQUIRED', message: '请填写API Base URL', status: 400 });
    }
    if (!isLocalImageBaseUrl(baseUrl) && !/^https?:\/\//i.test(baseUrl)) {
      throw new AppError({
        code: 'PROVIDER_BASE_URL_INVALID',
        message: 'API Base URL 必须以 http:// 或 https:// 开头',
        status: 400,
      });
    }
  }
  if (healthPathRaw && !healthPathRaw.startsWith('/')) {
    throw new AppError({
      code: 'PROVIDER_HEALTH_PATH_INVALID',
      message: '健康检查路径必须以 / 开头',
      status: 400,
    });
  }

  return {
    name,
    baseUrl,
    apiKey,
    healthPath: healthPathRaw || ENV_XAI_HEALTH_PATH,
    chatEndpoint: normalizeChatEndpoint(chatEndpointRaw),
    hasName: Boolean(name) || 'name' in body,
    hasBaseUrl: Boolean(baseUrl) || 'baseUrl' in body || 'base_url' in body,
    hasApiKey: 'apiKey' in body || 'api_key' in body,
    hasHealthPath: 'healthPath' in body || 'health_path' in body,
    hasChatEndpoint,
  };
}


function readTestModels(body: Record<string, unknown> | null | undefined) {
  const raw = body?.testModels ?? body?.test_models ?? body?.modelId ?? body?.model_id;
  if (Array.isArray(raw)) {
    return raw.map((value) => String(value || '').trim()).filter(Boolean).slice(0, 12);
  }
  if (typeof raw === 'string' && raw.trim()) return [raw.trim()];
  return [] as string[];
}

/** `onlyModel: true` asks the probe to test the resolved model alone. */
function readOnlyModelFlag(body: Record<string, unknown> | null | undefined) {
  const raw = body?.onlyModel ?? body?.only_model;
  return raw === true || raw === 1 || raw === 'true';
}


async function diagnoseProviderConfig(input: {
  baseUrl: string;
  apiKey: string;
  healthPath?: string;
  capability?: ProviderCapability;
  modelId?: string;
  testModels?: string[];
  chatEndpoint?: ChatEndpoint | string | null;
  /** When set, the diagnostics probe only that model instead of the whole catalog. */
  onlyModel?: string | null;
}) {
  const client = createGrokClient({
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    healthPath: input.healthPath || ENV_XAI_HEALTH_PATH,
    // Family from model id too, so relay gateways hosting agnes models still
    // get the built-in catalog fallback during diagnostics.
    family: detectProviderFamily(
      input.baseUrl,
      input.modelId || (input.capability ? DEFAULT_MODELS[input.capability] : undefined),
    ),
    chatEndpoint: normalizeChatEndpoint(input.chatEndpoint),
  });
  const preferred =
    input.modelId ||
    (input.capability ? DEFAULT_MODELS[input.capability] : undefined) ||
    ENV_XAI_CHAT_MODEL;
  const isChat = !input.capability || probeKindOf(input.capability) === 'chat';
  const diagnostics = await client.diagnose({
    chatModel: isChat ? preferred : undefined,
    testModels: isChat ? input.testModels : [],
    maxChatTests: isChat ? 24 : 0,
    onlyModel: isChat ? input.onlyModel : null,
  });

  // Scope UI payload to the selected capability when provided.
  if (!input.capability) return diagnostics;
  const probeKind = probeKindOf(input.capability);
  const focusedModels =
    probeKind === 'chat'
      ? diagnostics.models.filter((model) => model.kind === 'chat' || model.kind === 'unknown')
      : diagnostics.models.filter((model) => model.kind === probeKind);
  let modelTests = diagnostics.modelTests.filter((item) => {
    if (probeKind === 'chat') return item.kind === 'chat' || item.id === preferred;
    return item.kind === probeKind || item.id === preferred;
  });

  // Image/video: catalog confirmation only, never chat-completions.
  if (probeKind !== 'chat' && preferred) {
    const listed = diagnostics.models.some((model) => model.id === preferred);
    modelTests = [
      {
        id: preferred,
        kind: probeKind,
        status: listed ? 'skipped' : 'unavailable',
        message: listed ? '已在模型列表中（未发起付费生成）' : '模型列表中未找到该模型',
      },
      ...diagnostics.models
        .filter((model) => model.kind === probeKind && model.id !== preferred)
        .map((model) => ({
          id: model.id,
          kind: model.kind,
          status: 'skipped' as const,
          message: '已在模型列表中（未发起付费生成）',
        })),
    ];
  }

  const preferredResult = modelTests.find((item) => item.id === preferred);
  const recommended =
    input.capability === 'chat'
      ? diagnostics.recommendedChatModel
      : input.capability === 'image'
        ? diagnostics.recommendedImageModel
        : diagnostics.recommendedVideoModel;
  const status =
    input.capability === 'chat'
      ? diagnostics.status
      : focusedModels.length || preferredResult?.status === 'skipped'
        ? 'available'
        : 'unavailable';

  return {
    ...diagnostics,
    status,
    models: focusedModels.length ? focusedModels : diagnostics.models,
    modelTests,
    message:
      input.onlyModel
        ? diagnostics.message
        : status === 'available'
          ? `${input.capability}：发现 ${focusedModels.length || diagnostics.models.length} 个相关模型；${
              input.capability === 'chat'
                ? `${modelTests.filter((item) => item.status === 'available').length} 个可连`
                : preferredResult?.status === 'skipped'
                  ? `${preferred} 已在目录`
                  : preferred
                    ? `${preferred} 未在目录`
                    : '未指定模型'
            }`
          : diagnostics.message,
    recommendedChatModel: input.capability === 'chat' ? recommended : diagnostics.recommendedChatModel,
    recommendedImageModel: input.capability === 'image' ? recommended : diagnostics.recommendedImageModel,
    recommendedVideoModel: input.capability === 'video' ? recommended : diagnostics.recommendedVideoModel,
  } satisfies GrokDiagnostics;
}



app.get('/api/settings', async (_req: Request, res: Response) => {
  try {
    const rows = await listProviderRows();
    res.json({
      providers: rows.map(toPublicProvider),
      bindings: publicBindings(),
      defaults: DEFAULT_MODELS,
    });
  } catch (error) {
    respondError(res, error, {
      code: 'SETTINGS_READ_FAILED',
      message: '读取接口配置失败',
      status: 500,
    });
  }
});

/**
 * 生成栏「输出规格」里的模型下拉：只暴露真实存在、契约相同的 AutoDL 多图工作流。
 * 客户端据此渲染选项，并把「当前绑定」标出来 ——模型知识留在 shared/，不在前端硬编码。
 */
app.get('/api/autodl/video-workflows', (_req: Request, res: Response) => {
  const boundModelId = capabilityRuntime.video.modelId;
  const family = detectProviderFamily(capabilityRuntime.video.baseUrl, boundModelId);
  res.json({
    family,
    bound: {
      providerId: capabilityRuntime.video.providerId ?? null,
      providerName: capabilityRuntime.video.providerName ?? null,
      modelId: boundModelId,
      // 绑定的是一个不在目录里的工作流（例如文生/ 首尾帧），也照实回报。
      inCatalog: AUTODL_VIDEO_WORKFLOW_CHOICES.some((item) => item.id === boundModelId),
    },
    items: AUTODL_VIDEO_WORKFLOW_CHOICES,
  });
});

app.get('/api/providers', async (_req: Request, res: Response) => {
  try {
    const rows = await listProviderRows();
    res.json({
      items: rows.map(toPublicProvider),
      bindings: publicBindings(),
    });
  } catch (error) {
    respondError(res, error, {
      code: 'PROVIDER_LIST_FAILED',
      message: '读取供应源失败',
      status: 500,
    });
  }
});

app.post('/api/providers', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const input = parseProviderInput(body);
    if (!input.apiKey && !isLocalImageBaseUrl(input.baseUrl) && !isGrokSubscriptionBaseUrl(input.baseUrl)) {
      throw new AppError({ code: 'PROVIDER_API_KEY_REQUIRED', message: '请填写API Key', status: 400 });
    }
    const inserted = await runAsync(
      `INSERT INTO api_providers
        (name, base_url, api_key, health_path, chat_model, chat_endpoint, is_active, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP)`,
      [input.name, input.baseUrl, input.apiKey, input.healthPath, ENV_XAI_CHAT_MODEL, input.chatEndpoint],
    );
    const row = await getProviderRow(inserted.lastID);
    res.status(201).json(row ? toPublicProvider(row) : null);
  } catch (error) {
    respondError(res, error, {
      code: 'PROVIDER_CREATE_FAILED',
      message: '创建供应源失败',
      status: 500,
    });
  }
});

app.patch('/api/providers/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      throw new AppError({ code: 'PROVIDER_NOT_FOUND', message: '供应源不存在', status: 404 });
    }
    const existing = await getProviderRow(id);
    if (!existing) {
      throw new AppError({ code: 'PROVIDER_NOT_FOUND', message: '供应源不存在', status: 404 });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const input = parseProviderInput(body, { partial: true });
    const nextName = input.hasName ? input.name : existing.name;
    const nextBaseUrl = input.hasBaseUrl ? input.baseUrl : normalizeBaseUrl(existing.base_url);
    const nextApiKey = input.hasApiKey ? input.apiKey : existing.api_key;
    const nextHealthPath = input.hasHealthPath ? input.healthPath : existing.health_path || ENV_XAI_HEALTH_PATH;
    const nextChatEndpoint = input.hasChatEndpoint
      ? input.chatEndpoint
      : normalizeChatEndpoint(existing.chat_endpoint);
    if (!nextName) {
      throw new AppError({ code: 'PROVIDER_NAME_REQUIRED', message: '请填写供应源名称', status: 400 });
    }
    if (!nextBaseUrl) {
      throw new AppError({ code: 'PROVIDER_BASE_URL_REQUIRED', message: '请填写API Base URL', status: 400 });
    }
    if (input.hasApiKey && !nextApiKey && !isGrokSubscriptionBaseUrl(nextBaseUrl)) {
      throw new AppError({ code: 'PROVIDER_API_KEY_REQUIRED', message: 'API Key 不能为空', status: 400 });
    }

    await runAsync(
      `UPDATE api_providers
       SET name = ?, base_url = ?, api_key = ?, health_path = ?, chat_endpoint = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [nextName, nextBaseUrl, nextApiKey, nextHealthPath, nextChatEndpoint, id],
    );
    await loadCapabilityBindingsFromDb();
    const row = await getProviderRow(id);
    res.json(row ? toPublicProvider(row) : null);
  } catch (error) {
    respondError(res, error, {
      code: 'PROVIDER_UPDATE_FAILED',
      message: '更新供应源失败',
      status: 500,
    });
  }
});

app.put('/api/settings/bindings/:capability', async (req: Request, res: Response) => {
  try {
    const capability = String(req.params.capability || '');
    if (!isCapability(capability)) {
      throw new AppError({ code: 'CAPABILITY_INVALID', message: '能力类型无效', status: 400 });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const providerIdRaw = body.providerId ?? body.provider_id;
    const providerId =
      providerIdRaw == null || providerIdRaw === ''
        ? null
        : Number(providerIdRaw);
    if (providerId != null && (!Number.isFinite(providerId) || providerId <= 0)) {
      throw new AppError({ code: 'PROVIDER_NOT_FOUND', message: '供应源不存在', status: 404 });
    }
    const modelId =
      typeof body.modelId === 'string'
        ? body.modelId.trim()
        : typeof body.model_id === 'string'
          ? body.model_id.trim()
          : '';
    if (!modelId) {
      throw new AppError({ code: 'MODEL_REQUIRED', message: '请选择模型', status: 400 });
    }
    const binding = await upsertCapabilityBinding({ capability, providerId, modelId });
    res.json({ binding, bindings: publicBindings() });
  } catch (error) {
    respondError(res, error, {
      code: 'BINDING_UPDATE_FAILED',
      message: '保存能力绑定失败',
      status: 500,
    });
  }
});

app.post('/api/settings/bindings/:capability/test', async (req: Request, res: Response) => {
  try {
    const capability = String(req.params.capability || '');
    if (!isCapability(capability)) {
      throw new AppError({ code: 'CAPABILITY_INVALID', message: '能力类型无效', status: 400 });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const runtime = capabilityRuntime[capability];
    const providerIdRaw = body.providerId ?? body.provider_id;
    const providerId =
      providerIdRaw == null || providerIdRaw === ''
        ? runtime.providerId
        : Number(providerIdRaw);
    const provider = providerId != null ? await getProviderRow(providerId) : null;
    const baseUrl = normalizeBaseUrl(
      typeof body.baseUrl === 'string'
        ? body.baseUrl
        : provider?.base_url || runtime.baseUrl || '',
    );
    const apiKey =
      typeof body.apiKey === 'string' && body.apiKey.trim()
        ? body.apiKey.trim()
        : provider?.api_key || runtime.apiKey || '';
    const healthPath =
      typeof body.healthPath === 'string' && body.healthPath.trim()
        ? body.healthPath.trim()
        : provider?.health_path || runtime.healthPath || ENV_XAI_HEALTH_PATH;
    const modelId =
      typeof body.modelId === 'string' && body.modelId.trim()
        ? body.modelId.trim()
        : typeof body.model_id === 'string' && body.model_id.trim()
          ? body.model_id.trim()
          : runtime.modelId || DEFAULT_MODELS[capability];

    if (!baseUrl || (!apiKey && !isLocalImageBaseUrl(baseUrl) && !isGrokSubscriptionBaseUrl(baseUrl))) {
      throw new AppError({
        code: 'PROVIDER_INCOMPLETE',
        message: '请先选择供应源并确保 Base URL / API Key 完整',
        status: 400,
      });
    }

    const chatEndpoint =
      typeof body.chatEndpoint === 'string' && body.chatEndpoint.trim()
        ? body.chatEndpoint.trim()
        : typeof body.chat_endpoint === 'string' && body.chat_endpoint.trim()
          ? body.chat_endpoint.trim()
          : provider?.chat_endpoint || runtime.chatEndpoint;
    const onlyModel = readOnlyModelFlag(body) ? modelId : null;
    const diagnostics = await diagnoseProviderConfig({
      baseUrl,
      apiKey,
      healthPath,
      capability,
      modelId,
      testModels: readTestModels(body),
      chatEndpoint,
      onlyModel,
    });
    const probe: GrokProbeResult = {
      status: diagnostics.status,
      checkedAt: diagnostics.checkedAt,
      message: diagnostics.message,
      latencyMs: diagnostics.latencyMs,
    };
    // A focused single-model run answers one question; it must not overwrite the
    // stored catalog/recommendations or the shared health cache with a narrower view.
    if (provider && !onlyModel) await saveProviderProbe(provider.id, diagnostics);
    if (capability === 'chat' && !onlyModel) setHealthCache(probe);
    res.json({
      capability,
      probe,
      diagnostics,
      binding: toPublicBinding(capabilityRuntime[capability]),
      provider: provider ? toPublicProvider((await getProviderRow(provider.id)) || provider) : null,
    });
  } catch (error) {
    respondError(res, error, {
      code: 'BINDING_TEST_FAILED',
      message: '能力探测失败',
      status: 500,
    });
  }
});

app.post('/api/providers/:id/test', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      throw new AppError({ code: 'PROVIDER_NOT_FOUND', message: '供应源不存在', status: 404 });
    }
    const existing = await getProviderRow(id);
    if (!existing) {
      throw new AppError({ code: 'PROVIDER_NOT_FOUND', message: '供应源不存在', status: 404 });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const capabilityRaw = body.capability;
    const capability = isCapability(capabilityRaw) ? capabilityRaw : undefined;
    const diagnostics = await diagnoseProviderConfig({
      baseUrl: normalizeBaseUrl(existing.base_url),
      apiKey: existing.api_key || '',
      healthPath: existing.health_path || ENV_XAI_HEALTH_PATH,
      capability,
      chatEndpoint: existing.chat_endpoint,
      modelId:
        typeof body.modelId === 'string'
          ? body.modelId
          : capability
            ? capabilityRuntime[capability].modelId
            : DEFAULT_MODELS.chat,
      testModels: readTestModels(body),
    });
    const probe: GrokProbeResult = {
      status: diagnostics.status,
      checkedAt: diagnostics.checkedAt,
      message: diagnostics.message,
      latencyMs: diagnostics.latencyMs,
    };
    await saveProviderProbe(id, diagnostics);
    const row = await getProviderRow(id);
    res.json({
      provider: row ? toPublicProvider(row) : null,
      probe,
      diagnostics,
    });
  } catch (error) {
    respondError(res, error, {
      code: 'PROVIDER_TEST_FAILED',
      message: '测试供应源失败',
      status: 500,
    });
  }
});

app.post('/api/providers/test', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const providerIdRaw = body.providerId ?? body.provider_id;
    const providerId =
      typeof providerIdRaw === 'number'
        ? providerIdRaw
        : typeof providerIdRaw === 'string' && providerIdRaw.trim()
          ? Number(providerIdRaw)
          : null;
    const existing =
      providerId && Number.isFinite(providerId) ? await getProviderRow(providerId) : undefined;

    const baseUrl = normalizeBaseUrl(
      typeof body.baseUrl === 'string'
        ? body.baseUrl
        : typeof body.base_url === 'string'
          ? body.base_url
          : existing?.base_url || '',
    );
    const apiKey =
      typeof body.apiKey === 'string' && body.apiKey.trim()
        ? body.apiKey.trim()
        : typeof body.api_key === 'string' && body.api_key.trim()
          ? body.api_key.trim()
          : existing?.api_key || '';
    const healthPath =
      typeof body.healthPath === 'string' && body.healthPath.trim()
        ? body.healthPath.trim()
        : typeof body.health_path === 'string' && body.health_path.trim()
          ? body.health_path.trim()
          : existing?.health_path || ENV_XAI_HEALTH_PATH;
    const capability = isCapability(body.capability) ? body.capability : undefined;
    const chatEndpoint =
      typeof body.chatEndpoint === 'string' && body.chatEndpoint.trim()
        ? body.chatEndpoint.trim()
        : typeof body.chat_endpoint === 'string' && body.chat_endpoint.trim()
          ? body.chat_endpoint.trim()
          : existing?.chat_endpoint || undefined;
    const modelId =
      typeof body.modelId === 'string' && body.modelId.trim()
        ? body.modelId.trim()
        : typeof body.model_id === 'string' && body.model_id.trim()
          ? body.model_id.trim()
          : capability
            ? DEFAULT_MODELS[capability]
            : DEFAULT_MODELS.chat;

    if (!baseUrl) {
      throw new AppError({ code: 'PROVIDER_BASE_URL_REQUIRED', message: '请填写API Base URL', status: 400 });
    }
    if (!isLocalImageBaseUrl(baseUrl) && !/^https?:\/\//i.test(baseUrl)) {
      throw new AppError({
        code: 'PROVIDER_BASE_URL_INVALID',
        message: 'API Base URL 必须以 http:// 或 https:// 开头',
        status: 400,
      });
    }
    if (!apiKey && !isLocalImageBaseUrl(baseUrl) && !isGrokSubscriptionBaseUrl(baseUrl)) {
      throw new AppError({ code: 'PROVIDER_API_KEY_REQUIRED', message: '请填写API Key', status: 400 });
    }
    if (healthPath && !healthPath.startsWith('/')) {
      throw new AppError({
        code: 'PROVIDER_HEALTH_PATH_INVALID',
        message: '健康检查路径必须以 / 开头',
        status: 400,
      });
    }

    const diagnostics = await diagnoseProviderConfig({
      baseUrl,
      apiKey,
      healthPath,
      capability,
      modelId,
      testModels: readTestModels(body),
      chatEndpoint: chatEndpoint || existing?.chat_endpoint,
    });
    const probe: GrokProbeResult = {
      status: diagnostics.status,
      checkedAt: diagnostics.checkedAt,
      message: diagnostics.message,
      latencyMs: diagnostics.latencyMs,
    };
    if (existing) await saveProviderProbe(existing.id, diagnostics);
    res.json({
      probe,
      diagnostics,
      provider: existing ? toPublicProvider((await getProviderRow(existing.id)) || existing) : null,
    });
  } catch (error) {
    respondError(res, error, {
      code: 'PROVIDER_TEST_FAILED',
      message: '测试供应源失败',
      status: 500,
    });
  }
});

app.delete('/api/providers/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      throw new AppError({ code: 'PROVIDER_NOT_FOUND', message: '供应源不存在', status: 404 });
    }
    const existing = await getProviderRow(id);
    if (!existing) {
      throw new AppError({ code: 'PROVIDER_NOT_FOUND', message: '供应源不存在', status: 404 });
    }
    await runAsync('DELETE FROM api_providers WHERE id = ?', [id]);
    await runAsync('UPDATE api_capability_bindings SET provider_id = NULL WHERE provider_id = ?', [id]);
    await loadCapabilityBindingsFromDb();
    res.json({
      deleted: true,
      providerId: id,
      bindings: publicBindings(),
    });
  } catch (error) {
    respondError(res, error, {
      code: 'PROVIDER_DELETE_FAILED',
      message: '删除供应源失败',
      status: 500,
    });
  }
});


}
