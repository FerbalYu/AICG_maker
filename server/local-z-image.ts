import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LOCAL_Z_IMAGE_BASE_URL = 'local://z-image';
export const LOCAL_Z_IMAGE_MODEL = 'z-image-local';

const comfyRoot = process.env.WATERFISH_COMFY_ROOT || 'E:\\ComfyUI_windows_portable\\ComfyUI';
const pythonPath = process.env.WATERFISH_PYTHON_PATH || 'E:\\ComfyUI_windows_portable\\python_embeded\\python.exe';
const runnerPath = process.env.WATERFISH_ZIMAGE_RUNNER || 'E:\\waterfish\\scripts\\zimage_runner.py';

// 本地推理是独立 worker，必须有边界，避免 CUDA/换页异常时任务永久占住 GPU。
// 默认 10 分钟足够覆盖当前 8GB 显存机器的冷启动 + 1280×720 预览；可按机器
// 情况通过环境变量放宽。worker 自己会每 10 秒发一次 heartbeat，因此无事件
// watchdog 也能区分“仍在加载”与“真正失联”。
function durationEnv(name: string, fallback: number, minimum: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.max(minimum, value) : fallback;
}

const WORKER_TIMEOUT_MS = durationEnv('WATERFISH_ZIMAGE_TIMEOUT_MS', 10 * 60 * 1000, 60_000);
const WORKER_IDLE_TIMEOUT_MS = durationEnv('WATERFISH_ZIMAGE_IDLE_TIMEOUT_MS', 2 * 60 * 1000, 30_000);

// z-image 预览尺寸：总像素必须严格小于 1,024,576，且宽高保持 16 的倍数。
// 16:9 的最大档明确为 1280×720（921,600 像素）。
const MAX_IMAGE_PIXELS = 1_024_576;

export interface LocalZImageProbe {
  status: 'available' | 'unavailable' | 'unconfigured';
  checkedAt: string;
  message: string;
  latencyMs?: number;
}

async function readable(filePath: string) {
  try {
    await access(filePath, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export async function probeLocalZImage(): Promise<LocalZImageProbe> {
  const checkedAt = new Date().toISOString();
  const started = Date.now();
  const required = [
    path.join(comfyRoot, 'nodes.py'),
    path.join(comfyRoot, 'models', 'text_encoders', 'Qwen3-4B-Q8_0.gguf'),
    path.join(comfyRoot, 'models', 'vae', 'ae.safetensors'),
    path.join(comfyRoot, 'custom_nodes', 'ComfyUI-GGUF', '__init__.py'),
    pythonPath,
    runnerPath,
  ];
  const missing: string[] = [];
  for (const filePath of required) {
    if (!(await readable(filePath))) missing.push(filePath);
  }
  const modelReady = await readable(path.join(comfyRoot, 'models', 'unet', 'z_image_turbo-Q8_0.gguf'))
    || await readable(path.join(comfyRoot, 'models', 'unet', 'z-image-Q8_0.gguf'));
  if (!modelReady) missing.push(path.join(comfyRoot, 'models', 'unet', 'z_image_turbo-Q8_0.gguf'));
  return {
    status: missing.length ? 'unavailable' : 'available',
    checkedAt,
    latencyMs: Date.now() - started,
    message: missing.length
      ? `本机 z-image 资源不完整，缺少：${missing.map((item) => path.basename(item)).join('、')}`
      : '本机 z-image 已就绪（WaterFish ComfyUI/GGUF 直推）',
  };
}

function dimensions(aspectRatio?: string | null) {
  const ratio = (aspectRatio || '9:16').replace(/\s+/g, '');
  // Choose the largest 16-aligned dimensions under the strict pixel budget.
  const presets: Record<string, { width: number; height: number }> = {
    '16:9': { width: 1280, height: 720 },
    '9:16': { width: 720, height: 1280 },
    '1:1': { width: 1008, height: 1008 },
    '4:3': { width: 1152, height: 864 },
    '3:4': { width: 864, height: 1152 },
    '3:2': { width: 1200, height: 800 },
    '2:3': { width: 800, height: 1200 },
  };
  const size = presets[ratio] || presets['9:16'];
  if (size.width * size.height >= MAX_IMAGE_PIXELS) {
    throw new Error(`本机 z-image 图片尺寸超过像素上限：${size.width}×${size.height}`);
  }
  return size;
}

export type LocalZImageProgress = (info: {
  stage: 'loading' | 'sampling' | 'decoding' | 'saving';
  /** 0–100 within the current stage; sampling = value/total steps. */
  percent: number;
  message: string;
  /** Zero-based slot index of the image currently being generated. */
  index?: number;
  /** Total number of images requested. */
  total?: number;
}) => void;

export interface LocalZImageLora {
  path: string;
  strength: number;
}

// 本机 z-image 每个任务都会重新加载完整模型（峰值提交内存 10GB+）。
// 并发启动多个 worker 会耗尽系统提交内存（RAM+页面文件），导致原生 DLL
// 加载失败或 0xC0000005 访问冲突崩溃。这里全局串行化，保证同一时刻
// 最多只有一个本地推理 worker；后来的任务排队等待，不失败。
let zImageWorkerQueue: Promise<void> = Promise.resolve();
function enqueueZImageWorker<T>(task: () => Promise<T>): Promise<T> {
  const result = zImageWorkerQueue.then(task, task);
  zImageWorkerQueue = result.then(() => undefined, () => undefined);
  return result;
}

// Windows NTSTATUS 0xC0000005 = 3221225477：原生代码访问冲突。
const NATIVE_ACCESS_VIOLATION_EXIT = 3_221_225_477;

function normalizeLoraPath(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('“') && trimmed.endsWith('”')) ||
    (trimmed.startsWith('‘') && trimmed.endsWith('’'))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function normalizeLocalZImageLoras(input: unknown): LocalZImageLora[] {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new Error('z-image LoRA 参数必须是数组');
  if (input.length > 8) throw new Error('z-image 最多同时加载 8 个 LoRA');
  return input.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`z-image LoRA #${index + 1} 参数无效`);
    const record = item as Record<string, unknown>;
    const loraPath = typeof record.path === 'string' ? normalizeLoraPath(record.path) : '';
    const strength = Number(record.strength);
    if (!loraPath) throw new Error(`z-image LoRA #${index + 1} 缺少文件路径`);
    if (!Number.isFinite(strength) || strength < -100 || strength > 100) {
      throw new Error(`z-image LoRA #${index + 1} 权重必须在 -100 到 100 之间`);
    }
    if (!/\.(safetensors|pt|ckpt)$/i.test(loraPath)) {
      throw new Error(`z-image LoRA #${index + 1} 只支持 .safetensors、.pt 或 .ckpt`);
    }
    return { path: loraPath, strength };
  });
}

function runOne(
  prompt: string,
  outputPath: string,
  aspectRatio: string | null | undefined,
  loras: LocalZImageLora[],
  onProgress?: LocalZImageProgress,
): Promise<void> {
  const size = dimensions(aspectRatio);
  return new Promise((resolve, reject) => {
    const child = spawn(pythonPath, [
      runnerPath,
      '--comfy-root', comfyRoot,
      '--prompt', prompt,
      '--output', outputPath,
      '--width', String(size.width),
      '--height', String(size.height),
      // 与 ComfyUI z-image 工作流保持一致；可通过环境变量覆盖。
      '--steps', process.env.WATERFISH_ZIMAGE_STEPS || '10',
      '--cfg', process.env.WATERFISH_ZIMAGE_CFG || '1',
      '--shift', process.env.WATERFISH_ZIMAGE_SHIFT || '1.96',
      // 随机种子：runner 默认 seed=0 会让同提示词的多张图/多次生成完全相同。
      '--seed', String(randomInt(1, 2_147_483_647)),
      ...loras.flatMap((lora) => ['--lora', lora.path, String(lora.strength)]),
    ], {
      cwd: comfyRoot,
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', HF_HUB_DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' },
    });
    let stderr = '';
    let workerEventError = '';
    let settled = false;
    let lastEventAt = Date.now();
    let idleTimer: NodeJS.Timeout | undefined;
    let totalTimer: NodeJS.Timeout | undefined;

    const stopWorker = (message: string) => {
      if (settled) return;
      // child.kill() is intentionally used instead of a broad taskkill: only this
      // request's worker is terminated, while the user's ComfyUI/other processes
      // remain untouched.
      child.kill();
      finish(new Error(message));
    };

    const clearWatchdogs = () => {
      if (idleTimer) clearInterval(idleTimer);
      if (totalTimer) clearTimeout(totalTimer);
    };

    totalTimer = setTimeout(() => {
      stopWorker(`z-image worker 超时（${Math.round(WORKER_TIMEOUT_MS / 60_000)} 分钟），已停止本次任务`);
    }, WORKER_TIMEOUT_MS);
    idleTimer = setInterval(() => {
      if (Date.now() - lastEventAt < WORKER_IDLE_TIMEOUT_MS) return;
      stopWorker(`z-image worker 超过 ${Math.round(WORKER_IDLE_TIMEOUT_MS / 60_000)} 分钟没有进度，已停止本次任务`);
    }, Math.min(30_000, WORKER_IDLE_TIMEOUT_MS));

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    // 逐行解析 worker 的 WATERFISH_EVENT 事件，转发加载/采样进度。
    createInterface({ input: child.stdout }).on('line', (line: string) => {
      if (!line.startsWith('WATERFISH_EVENT ')) return;
      lastEventAt = Date.now();
      try {
        const event = JSON.parse(line.slice('WATERFISH_EVENT '.length)) as Record<string, unknown>;
        const stage = event.stage === 'sampling'
          ? 'sampling'
          : event.stage === 'decoding'
            ? 'decoding'
            : event.stage === 'saving'
              ? 'saving'
              : 'loading';
        const percent = Number(event.percent);
        if (event.event === 'progress') {
          onProgress?.({
            stage,
            percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0,
            message: `正在采样 ${event.value ?? '--'}/${event.total ?? '--'} 步`,
          });
        } else if (event.event === 'runtime') {
          const runtimePercent = Number(event.percent);
          onProgress?.({
            stage,
            percent: Number.isFinite(runtimePercent) ? Math.max(0, Math.min(100, runtimePercent)) : 0,
            message: String(event.message ?? '正在准备本地模型'),
          });
        } else if (event.event === 'failed' || event.event === 'cancelled') {
          workerEventError = String(event.message ?? 'z-image worker 未完成');
        }
      } catch {
        // 第三方依赖日志行不带前缀，忽略即可。
      }
    });
    function finish(error?: Error) {
      if (settled) return;
      settled = true;
      clearWatchdogs();
      if (error) reject(error);
      else resolve();
    }
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (code === 0) {
        finish();
      } else {
        // xformers/Triton warnings are expected on this embedded Python and do
        // not explain a failed job. Prefer the runner's structured error event;
        // otherwise fall back to stderr only when it contains a real exception.
        const hasUsefulFailure = /(?:CUDA out of memory|FileNotFoundError|RuntimeError:|ValueError:|ModuleNotFoundError|No such file|无法|失败|不足|不存在|out of memory|WinError)/i.test(stderr);
        const warningOnly = /xformers|triton/i.test(stderr) && !hasUsefulFailure;
        const diagnostic = !warningOnly && /(?:Traceback|Error:|Exception|无法|失败|不足|不存在|not found|out of memory|WinError)/i.test(stderr)
          ? stderr.trim()
          : '';
        if (workerEventError || diagnostic) {
          finish(new Error(workerEventError || diagnostic));
        } else if (code === NATIVE_ACCESS_VIOLATION_EXIT) {
          finish(new Error(
            'z-image worker 原生崩溃（0xC0000005 访问冲突）。通常是系统内存或页面文件不足：'
            + '请关闭占用内存较多的程序，或增大 Windows 虚拟内存后重试。',
          ));
        } else if (/WinError\s*1455/i.test(stderr)) {
          finish(new Error(
            '系统提交内存不足（WinError 1455 页面文件太小），无法加载本地推理依赖。'
            + '请增大 Windows 虚拟内存，或关闭其他大内存程序后重试。',
          ));
        } else {
          finish(new Error(`z-image worker exited with code ${code ?? 'unknown'}`));
        }
      }
    });
  });
}

/**
 * Generate one or more PNG data URIs through the WaterFish local worker.
 * Progress is reported per image: sampling percent maps onto the item's slice.
 */
export async function generateLocalZImage(input: {
  prompt: string;
  count: number;
  aspectRatio?: string | null;
  loras?: unknown;
  onProgress?: LocalZImageProgress;
}): Promise<string[]> {
  const probe = await probeLocalZImage();
  if (probe.status !== 'available') throw new Error(probe.message);
  const loras = normalizeLocalZImageLoras(input.loras);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'grokmaker-z-image-'));
  const outputs: string[] = [];
  const total = Math.max(1, Math.min(input.count, 8));
  try {
    for (let index = 0; index < total; index += 1) {
      const outputPath = path.join(dir, `${index}.png`);
      const label = total > 1 ? `（第 ${index + 1}/${total} 张）` : '';
      // 全局队列串行执行，避免与其他请求的 worker 并发争抢提交内存。
      await enqueueZImageWorker(() => runOne(input.prompt, outputPath, input.aspectRatio, loras, (info) => {
        input.onProgress?.({
          ...info,
          message: `${label}${info.message}`,
          index,
          total,
        });
      }));
      const buffer = await readFile(outputPath);
      if (!buffer.length) throw new Error('z-image worker returned an empty PNG');
      outputs.push(`data:image/png;base64,${buffer.toString('base64')}`);
    }
    return outputs;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
