import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError } from './errors.js';
import type { LocalZImageProgress, LocalZImageProbe } from './local-z-image.js';

export const LOCAL_QWEN_IMAGE_BASE_URL = 'local://qwen-image-2.1';
export const LOCAL_QWEN_IMAGE_MODEL = 'qwen-image-2.1-local';
const comfyUrl = (process.env.QWEN_IMAGE_COMFY_URL || 'http://127.0.0.1:8188').replace(/\/$/, '');
const TIMEOUT_MS = 40 * 60 * 1000;

type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

// 来自 qwen21_00007_ 工作流。提示词与随机种子由每次请求提供。
export function buildLocalQwenWorkflow(prompt: string, aspectRatio?: string | null): Workflow {
  const sizes: Record<string, [number, number]> = {
    '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1024, 1024],
    '4:3': [1152, 864], '3:4': [864, 1152], '3:2': [1248, 832], '2:3': [832, 1248],
  };
  const [width, height] = sizes[aspectRatio || '3:2'] || sizes['3:2'];
  return {
    '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'qwen_image_2.1_turbo_Q6_K.gguf' } },
    '3': { class_type: 'CLIPLoaderGGUF', inputs: { clip_name: 'qwen3vl_8b_heretic-Q6_K.gguf', type: 'qwen_image' } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' } },
    '5': { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['3', 0], prompt, negative_prompt: '', resolution: 1024 } },
    '6': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    '7': { class_type: 'KSampler', inputs: { model: ['11', 0], positive: ['5', 0], negative: ['5', 1], latent_image: ['6', 0], seed: randomInt(1, 2_147_483_647), steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['4', 0] } },
    '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: `grokmaker/qwen21_${randomUUID()}` } },
    '11': { class_type: 'TESpeedQwenImage21', inputs: { model: ['13', 0], attention: 'default', step_cache: 'te_predictor', reuse_threshold: 0.04, start_percent: 0, end_percent: 0, predictor_error_limit: 0.08, verbose: false } },
    '12': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'qwen21\\Qwen-Image-2.1-viggle-turbo-v0.3-6step-lora-r128', strength_model: 0.1 } },
    '13': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['12', 0], lora_name: 'qwen21\\V2_Qwen_image_2.1_B.safetensors', strength_model: 1 } },
  };
}

async function comfyFetch(pathname: string, options: RequestInit = {}) {
  const response = await fetch(`${comfyUrl}${pathname}`, {
    ...options,
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new AppError({ code: 'LOCAL_QWEN_COMFY_ERROR', message: `本机 Qwen ComfyUI 请求失败（${response.status}）：${body?.error?.message || response.statusText}`, status: 502 });
  }
  return response;
}

type NodeInfo = { input?: { required?: Record<string, unknown[]> } };

export async function probeLocalQwenImage(): Promise<LocalZImageProbe> {
  const checkedAt = new Date().toISOString();
  const started = Date.now();
  try {
    const info = await (await comfyFetch('/object_info')).json() as Record<string, NodeInfo>;
    const missing: string[] = [];
    for (const node of Object.values(buildLocalQwenWorkflow(''))) {
      if (!info[node.class_type]) {
        missing.push(node.class_type);
        continue;
      }
      for (const key of ['unet_name', 'clip_name', 'vae_name', 'lora_name']) {
        const name = node.inputs[key];
        const choices = info[node.class_type].input?.required?.[key]?.[0];
        if (name && (!Array.isArray(choices) || !choices.includes(name))) missing.push(String(name));
      }
    }
    return {
      status: missing.length ? 'unavailable' : 'available', checkedAt, latencyMs: Date.now() - started,
      message: missing.length ? `本机 Qwen 资源不完整，缺少：${missing.join('、')}` : '本机 Qwen Image 2.1 已就绪（ComfyUI / Turbo GGUF）',
    };
  } catch (error) {
    return { status: 'unavailable', checkedAt, latencyMs: Date.now() - started, message: `无法连接本机 Qwen ComfyUI（${comfyUrl}）：${error instanceof Error ? error.message : String(error)}` };
  }
}

type HistoryItem = {
  status?: { completed?: boolean; status_str?: string; messages?: [string, { exception_message?: string }][] };
  outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }>;
};

export async function generateLocalQwenImage(input: {
  prompt: string; count: number; aspectRatio?: string | null; onProgress?: LocalZImageProgress;
}): Promise<string[]> {
  const probe = await probeLocalQwenImage();
  if (probe.status !== 'available') throw new AppError({ code: 'LOCAL_QWEN_UNAVAILABLE', message: probe.message, status: 503 });
  const images: string[] = [];
  const total = Math.max(1, Math.min(input.count, 8));
  for (let index = 0; index < total; index += 1) {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let requestId: string | undefined;
    try {
      input.onProgress?.({ stage: 'loading', percent: 0, message: '等待本机 ComfyUI 生成', index, total });
      const created = await (await comfyFetch('/prompt', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ prompt: buildLocalQwenWorkflow(input.prompt, input.aspectRatio), client_id: randomUUID() }),
      })).json() as { prompt_id?: string; node_errors?: Record<string, unknown> };
      if (!created.prompt_id || Object.keys(created.node_errors || {}).length) {
        throw new AppError({ code: 'LOCAL_QWEN_WORKFLOW_INVALID', message: '本机 Qwen 工作流校验失败，请检查 ComfyUI 节点和模型', status: 502 });
      }
      requestId = created.prompt_id;
      const promptId = encodeURIComponent(requestId);
      let result: HistoryItem | undefined;
      while (!result?.status?.completed) {
        const history = await (await comfyFetch(`/history/${promptId}`, { signal })).json() as Record<string, HistoryItem>;
        result = history[requestId];
        if (result?.status?.status_str === 'error') {
          const failure = result.status.messages?.find(([kind]) => kind === 'execution_error')?.[1];
          throw new AppError({ code: 'LOCAL_QWEN_GENERATION_FAILED', message: `本机 Qwen 生成失败：${failure?.exception_message || '请查看 ComfyUI 执行日志'}`, status: 502 });
        }
        if (!result?.status?.completed) await delay(1000, undefined, { signal });
      }
      const files = result.outputs?.['9']?.images;
      if (!files?.length) throw new AppError({ code: 'LOCAL_QWEN_OUTPUT_EMPTY', message: '本机 Qwen 未返回图片', status: 502 });
      input.onProgress?.({ stage: 'saving', percent: 98, message: '正在保存 Qwen 图片', index, total });
      const file = files[0];
      const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type });
      const bytes = Buffer.from(await (await comfyFetch(`/view?${query}`, { signal })).arrayBuffer());
      if (!bytes.length) throw new AppError({ code: 'LOCAL_QWEN_OUTPUT_EMPTY', message: '本机 Qwen 返回了空图片', status: 502 });
      images.push(`data:image/png;base64,${bytes.toString('base64')}`);
    } catch (error) {
      if (signal.aborted) {
        throw new AppError({
          code: 'LOCAL_QWEN_GENERATION_TIMEOUT', status: 504, retryable: false,
          message: `本机 Qwen 生成等待超过 ${TIMEOUT_MS / 60_000} 分钟，ComfyUI 任务可能仍在执行${requestId ? `（任务 ID：${requestId}）` : ''}。请先查看 ComfyUI 队列，避免重复提交。`,
        });
      }
      throw error;
    }
  }
  return images;
}
