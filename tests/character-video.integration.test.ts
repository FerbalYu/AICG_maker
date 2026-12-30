import assert from 'node:assert/strict';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sqlite3 from 'sqlite3';
import { composeContactSheet, contactSheetColumns } from '../server/character-video.js';
import { parseHeadShoulderCrop } from '../shared/character-profiles.js';
import { createCharacterVideoTurnaround, characterFourShotPrompt, characterTurnaroundV2Prompt, parseFourViewFrameLabels, parseViewFrameLabels, planFourViewSamplePoints, planViewSamplePoints, videoTurnaroundPlan, FOUR_VIEWS, VIDEO_TURNAROUND_ENGINE, VIDEO_TURNAROUND_ENGINE_V2 } from '../server/character-video-turnaround.js';
import { validateH3Prompt } from '../server/h3-prompt-validator.js';

/**
 * 视频 → 人物原型端到端：真实 server 进程 + mock chat 网关 + ffmpeg 合成素材。
 * 不打任何真实付费上游。
 *
 * 覆盖重点是这条链路最容易假装成功的地方：帧有没有真的交给模型、
 * keep 选出来的帧有没有真的决定参考图、认不出人时会不会拿空镜硬建档。
 */

const execFileAsync = promisify(execFile);
const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const ffprobeBinary = () => process.env.FFPROBE_PATH?.trim() || 'ffprobe';

/**
 * 建档名字不再来自模型：断言拿到的是本地姓名库的随机名——非空、不是模型返回的那个、
 * 不带「名字 N」后缀、形态是「姓 名」（日系/西文）或 2–5 字中文（含复姓与三字名）。
 */
function isLocalRandomName(name: unknown, modelName: string): boolean {
  if (typeof name !== 'string' || !name.trim() || name === modelName) return false;
  if (/\s\d+$/.test(name)) return false;
  return /^[\u4e00-\u9fff]{2,5}$/.test(name) || /^[A-Za-z][A-Za-z .'-]* [A-Za-z][A-Za-z .'-]*$/.test(name) || /^[\u4e00-\u9fff]+ [\u4e00-\u9fff]+$/.test(name);
}

const ffmpegReady = await (async () => {
  try {
    await execFileAsync(ffmpegBinary(), ['-version'], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
})();

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to reserve port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** 10 秒 320x240 合成素材：0–5s 红、5–10s 蓝。 */
async function makeClip(target: string, seconds = 10) {
  const half = seconds / 2;
  await execFileAsync(
    ffmpegBinary(),
    [
      '-y',
      '-f', 'lavfi', '-i', `color=c=red:s=320x240:d=${half},format=yuv420p`,
      '-f', 'lavfi', '-i', `color=c=blue:s=320x240:d=${half},format=yuv420p`,
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]',
      '-map', '[v]', '-r', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      target,
    ],
    { timeout: 60_000, windowsHide: true },
  );
}

async function imageSize(file: string) {
  const { stdout } = await execFileAsync(
    ffprobeBinary(),
    ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file],
    { timeout: 30_000, windowsHide: true },
  );
  return String(stdout).trim();
}

interface ChatCall {
  system: string;
  text: string;
  images: string[];
}

/** mock chat：按队列返回脚本，同时把每次调用的文本与图片部分记下来。 */
function startMockChat(scripts: string[]) {
  const calls: ChatCall[] = [];
  /** 网关收到的**所有**路径。生图请求也必须出现在这里，否则就是打到了付费上游。 */
  const paths: string[] = [];
  /** 生图请求的原始字节，用来断言三视图到底拿了哪张参考图。 */
  const imageBodies: Buffer[] = [];
  let index = 0;
  let videoPayload: Buffer | null = null;
  /** 让前 N 次“查询视频结果”直接断连，模拟真实断网把本地轮询打断。 */
  let failedResultPolls = 0;
  const videoCreates: Record<string, unknown>[] = [];
  return {
    videoCreates,
    setVideoPayload(payload: Buffer) { videoPayload = payload; },
    setResultFailures(count: number) { failedResultPolls = count; },
    calls,
    paths,
    imageBodies,
    async handler(request: IncomingMessage, response: ServerResponse) {
      const url = new URL(request.url || '/', 'http://mock');
      paths.push(url.pathname);
      if (/\/images\//.test(url.pathname)) imageBodies.push(await readBody(request));
      if (url.pathname === '/v1/models') {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ data: [{ id: 'mock-chat' }] }));
        return;
      }
      if (videoPayload && request.method === 'POST' && /^\/api\/v1\/comfyui\/comfyui_workflow\/minimax_h3_/.test(url.pathname)) {
        videoCreates.push(JSON.parse((await readBody(request)).toString('utf8')));
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ code: 'Success', data: { task_id: `autodl-turnaround-${videoCreates.length}`, status: 'QUEUED' } }));
        return;
      }
      if (videoPayload && url.pathname.includes('/comfyui_workflow/result/')) {
        if (failedResultPolls > 0) {
          failedResultPolls -= 1;
          request.socket.destroy();
          return;
        }
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ code: 'Success', data: { status: 'SUCCESS', results: [{ url: `http://${request.headers.host}/outputs/turnaround.mp4`, type: 'video', file_type: 'mp4', output_type: 'output' }] } }));
        return;
      }
      if (videoPayload && url.pathname === '/outputs/turnaround.mp4') {
        response.setHeader('content-type', 'video/mp4'); response.end(videoPayload); return;
      }
      if (url.pathname !== '/v1/chat/completions') {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: { message: `unexpected ${url.pathname}` } }));
        return;
      }
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}') as Record<string, unknown>;
      const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
      const system = String(messages.find((message) => message.role === 'system')?.content || '');
      const content = messages.find((message) => message.role === 'user')?.content;
      const parts = Array.isArray(content) ? (content as Array<Record<string, any>>) : [];
      calls.push({
        system,
        text: parts.filter((part) => part.type === 'text').map((part) => String(part.text || '')).join(''),
        images: parts.filter((part) => part.type === 'image_url').map((part) => String(part.image_url?.url || '')),
      });
      const answer = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        model: 'mock-chat',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: answer } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }));
    },
  };
}

interface Harness {
  baseUrl: string;
  upstreamUrl: string;
  mediaDir: string;
  dbPath: string;
  chat: ReturnType<typeof startMockChat>;
  cleanup: () => Promise<void>;
}

/** 直接读库确认记录还在：画廊列表为空必须是「过滤掉」，不能是「没建档」。 */
async function countGenerations(dbPath: string) {
  const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY);
  const row = await new Promise<{ total: number }>((resolve, reject) => {
    db.get('SELECT COUNT(*) AS total FROM generations', (error, value) => error ? reject(error) : resolve(value as { total: number }));
  });
  await new Promise<void>((resolve) => db.close(() => resolve()));
  return Number(row.total);
}

async function startHarness(scripts: string[]): Promise<Harness> {
  const chat = startMockChat(scripts);
  const chatPort = await freePort();
  const chatServer = createServer(chat.handler);
  await new Promise<void>((resolve) => chatServer.listen(chatPort, '127.0.0.1', resolve));

  const appPort = await freePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-character-video-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  await fs.mkdir(mediaDir, { recursive: true });
  // 第二版会额外提交一张版式例图，路径按 MEDIA_DIR 解析；夹具里跟着复制一份。
  await fs.mkdir(path.join(mediaDir, 'refs'), { recursive: true });
  await fs.copyFile(path.join(process.cwd(), 'media', 'refs', 'turnaround-layout-example.png'), path.join(mediaDir, 'refs', 'turnaround-layout-example.png'));
  await makeClip(path.join(mediaDir, 'clip.mp4'));

  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(appPort),
        DB_PATH: dbPath,
        MEDIA_DIR: mediaDir,
        PUBLIC_BASE_URL: baseUrl,
        XAI_API_BASE_URL: `http://127.0.0.1:${chatPort}`,
        XAI_API_KEY: 'test-chat-key',
        XAI_CHAT_MODEL: 'mock-chat',
        GENERATE_RATE_LIMIT: '60',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let logs = '';
  child.stdout.on('data', (chunk) => (logs += chunk.toString()));
  child.stderr.on('data', (chunk) => (logs += chunk.toString()));

  const cleanup = async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await new Promise<void>((resolve) => chatServer.close(() => resolve()));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await fs.rm(tempDir, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  };

  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Server exited early:\n${logs}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) break;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (attempt === 79) throw new Error(`Server did not start:\n${logs}`);
  }

  // 使用与真实验收相同的 openai-image 家族，断言 multipart 内的参考图字节。
  const providerResponse = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'gpt-image-2【6分/张】', baseUrl: `http://127.0.0.1:${chatPort}`, apiKey: 'test-image-key' }),
  });
  assert.equal(providerResponse.status, 201);
  const provider = await providerResponse.json() as { id: number };
  const binding = await fetch(`${baseUrl}/api/settings/bindings/image`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: provider.id, modelId: 'gpt-image-2' }),
  });
  assert.equal(binding.status, 200);
  return { baseUrl, upstreamUrl: `http://127.0.0.1:${chatPort}`, mediaDir, dbPath, chat, cleanup };
}

const draft = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  name: 'Naomi Clarke',
  language: '母语英语并带加勒比口音',
  description: '成年女性，全名 Naomi Clarke。加勒比（牙买加）裔，母语英语并带加勒比口音，英文对白标为 [English]。',
  keep: [2, 4],
  crop: [0.2, 0.05, 0.5, 0.35],
  notes: '族裔与母语是推断，画面里看不清眼睛颜色。',
  ...overrides,
});

test('四镜提示词合法，缺视角、错序和身份不一致不能伪装成完整三视图', () => {
  // v1 sends the sample format directly with optimize_prompt disabled.
  const prompt = characterFourShotPrompt('', 'Japanese', 'こんにちは。', false);
  assert.ok(prompt.startsWith('@@@@@\n\nsubject_definitions:'));
  assert.deepEqual([...prompt.matchAll(/\[Shot \d+\] At (00:\d\d\.000)/g)].map(match => match[1]), ['00:00.000', '00:02.000', '00:04.000', '00:06.000']);
  assert.match(prompt, /后三镜构图一致，人物从头顶到鞋底约占画面高度的 90%，头顶、双脚和脚下地面完整入画/);
  assert.doesNotMatch(prompt, /75%|上装：|外观锁定/);
  assert.match(prompt, /全片无字幕/);
  assert.match(prompt, /<d>\[Japanese\] こんにちは。<\/d>/);
  assert.match(prompt, /<Picture 1> 中的角色。各格是同一角色。脸、妆容、头发、身形和可见服装均照图保留/);
  assert.doesNotMatch(prompt, /左上格用于看|正面清楚的格子用于看脸|披散的长发|四镜穿同一套/);
  assert.match(prompt, /四镜保持同一张脸、发型、身形、衣着/);
  assert.match(prompt, /\[Shot 1\][^\n]*头顶和双肩完整入画/);
  assert.doesNotMatch(prompt, /<Audio 1>|用户补充/);
  const withNotes = characterFourShotPrompt('下身是同色系包边短裙。', 'Japanese', 'こんにちは。', true);
  assert.match(withNotes, /画面外的部位可参考用户补充（下身是同色系包边短裙）/);
  assert.match(withNotes, /问候音色参考 <Audio 1>/);
  // #563 的真实抽帧结果：第三张“侧面组”帧其实已经切到背面，正好是要覆盖的漂移场景。
  const frames = [0.833, 2, 3.208, 4.833, 6, 7.208, 8.708, 9.75, 10.833, 12.208, 13.25, 14.333]
    .map((ptsSeconds, position) => ({ index: position + 1, ptsSeconds }));
  const answer = (labels: string | string[], extra: Record<string, unknown> = {}) => ({ identity_consistent: true, labels, ...extra });
  // 逐帧标签 → 服务端切段并取中点；边界差一帧也不会把整段视角搞错。
  assert.deepEqual(parseFourViewFrameLabels(answer('c c c f f f s s b b b b'), frames), [
    { view: 'closeup', index: 2 }, { view: 'front', index: 5 }, { view: 'side', index: 7 }, { view: 'back', index: 10 },
  ]);
  assert.deepEqual(parseFourViewFrameLabels(answer('closeup closeup closeup front front front side side back back back back'), frames), parseFourViewFrameLabels(answer(['closeup', 'closeup', 'closeup', 'front', 'front', 'front', 'side', 'side', 'back', 'back', 'back', 'back']), frames));
  // 中文标签与数组写法同样接受；转场帧标 other 会被跳过，不打断四段顺序。
  assert.deepEqual(parseFourViewFrameLabels(answer(['近景', '近景', '正面', 'other', '正面', '侧面', '侧面', '背面', '背面', '背面', '背面', '背面']), frames), [
    { view: 'closeup', index: 1 }, { view: 'front', index: 3 }, { view: 'side', index: 6 }, { view: 'back', index: 10 },
  ]);
  // #595/#597：眨眼/闭眼近景标 other 后必须选睁眼帧；张嘴或露齿本身不影响合格。
  assert.deepEqual(parseFourViewFrameLabels(answer('c x c f f f s s s b b b'), frames)[0], { view: 'closeup', index: 1 });
  assert.deepEqual(parseFourViewFrameLabels(answer('x x c f f f s s s b b b'), frames)[0], { view: 'closeup', index: 3 });
  assert.throws(() => parseFourViewFrameLabels(answer('x x x f f f s s s b b b'), frames), (error: Error & { code?: string }) => error.code === 'CHARACTER_VIDEO_VIEWS_MISSING');
  // 缺一段 / 顺序错 / 中途折返，全部拒绝：宁可报错也不能拼一张视角错的参考图。
  for (const labels of ['c c c f f f f f f b b b', 'c c c s s s f f f b b b', 'c c c f f f s s b s b b', 'c c c f f f f b b b b b']) {
    assert.throws(() => parseFourViewFrameLabels(answer(labels), frames), (error: Error & { code?: string }) => error.code === 'CHARACTER_VIDEO_VIEWS_MISSING', labels);
  }
  // #567/#569：背面对但腿脚被裁切，不能放宽为合格背面，也不能引导无效重选。
  assert.throws(() => parseFourViewFrameLabels(answer('c c c f f f s s x x x x', { notes: '背面在大腿处裁切，不见小腿与脚。' }), frames), (error: Error & { code?: string }) => {
    assert.equal(error.code, 'CHARACTER_VIDEO_VIEWS_MISSING');
    assert.match(error.message, /背面在大腿处裁切/);
    assert.match(error.message, /继续选帧不能补画缺失内容/);
    return true;
  });
  // 标签数量对不上候选帧数：不能默默按前 N 张对齐。
  assert.throws(() => parseFourViewFrameLabels(answer('c c f s b'), frames), (error: Error & { code?: string }) => error.code === 'CHARACTER_VIDEO_OUTPUT_INVALID');
  assert.throws(() => parseFourViewFrameLabels({ identity_consistent: false, labels: 'c c c f f f s s b b b b' }, frames), (error: Error & { code?: string }) => error.code === 'CHARACTER_VIDEO_IDENTITY_MISMATCH');
  // #1125：位置居中不等于画面最好。同视角的几帧画质不同时必须取最好的一帧，
  // 否则闭嘴锐利的候选 1 会被正在说话的候选 2 顶掉。
  assert.deepEqual(parseFourViewFrameLabels(answer('c c c f f f s s s b b b', { quality: 'best good good good good good good good good good good good' }), frames)[0], { view: 'closeup', index: 1 });
  assert.deepEqual(parseFourViewFrameLabels(answer('c c c f f f s s s b b b', { quality: ['最好', '可用', '可用', '可用', '可用', '可用', '可用', '可用', '可用', '可用', '可用', '可用'] }), frames).map(item => item.index), [1, 5, 8, 11]);
  // 没有 quality、或数量对不上：保持段内中间帧的旧行为，排序建议不该变成硬失败。
  assert.deepEqual(parseFourViewFrameLabels(answer('c c c f f f s s s b b b'), frames).map(item => item.index), [2, 5, 8, 11]);
  assert.deepEqual(parseFourViewFrameLabels(answer('c c c f f f s s s b b b', { quality: 'best good' }), frames)[0], { view: 'closeup', index: 2 });
});

test('四镜抽帧按目标视角的时间窗规划，避开切点', () => {
  assert.deepEqual(planFourViewSamplePoints(8).map(point => point.seconds), [0.75, 1, 1.25, 2.75, 3, 3.25, 4.75, 5, 5.25, 6.75, 7, 7.25]);
  const plan = planFourViewSamplePoints(15.083);
  assert.equal(plan.length, 12);
  assert.deepEqual([...new Set(plan.map(point => point.view))], [...FOUR_VIEWS]);
  // 每个采样点必须落在自己那一组的窗口里，且离两端各留两成，避免抽到转场帧。
  const windows = { closeup: [0, 4], front: [4, 8], side: [8, 11.5], back: [11.5, 15.083] } as const;
  assert.deepEqual(plan.filter(point => point.view === 'closeup').map(point => point.seconds), [0.8, 2, 3.2], '近景保留说话和微笑时的候选，不强制从闭嘴静默段取图');
  for (const view of FOUR_VIEWS) {
    const [start, end] = windows[view];
    const seconds = plan.filter(point => point.view === view).map(point => point.seconds);
    assert.equal(seconds.length, 3);
    assert.ok(seconds.every(value => value >= start + (end - start) * 0.19 && value <= end - (end - start) * 0.19), `${view} 组采样点越界：${seconds}`);
    assert.deepEqual(seconds, [...seconds].sort((a, b) => a - b), `${view} 组采样点必须按时间升序`);
  }
  // 上游把视频截短时不能规划出超出时长的采样点。
  assert.ok(planFourViewSamplePoints(12).every(point => point.seconds <= 12));
  assert.ok(planFourViewSamplePoints(6).every(point => point.seconds < 6));
});

test('第二版三镜：每个镜头内上约 55% 全身、下约 45% 头到肩，三列拼图只按朝向选帧', () => {
  const prompt = characterTurnaroundV2Prompt('', 'Japanese', 'こんにちは。', false);
  const validated = validateH3Prompt(prompt, { prompt, duration: 15, ratio: '9:16', referenceImageUrls: ['ref.png'] });
  assert.deepEqual([...validated.matchAll(/\[Shot (\d+)\]/g)].map(match => Number(match[1])), [1, 2, 3]);
  assert.ok(prompt.startsWith('@@@@@\n\nsubject_definitions:'));
  // 用户给的版式：灰色棚拍，同一镜头上下两段，上下朝向一致。
  assert.match(validated, /中性灰无缝摄影棚/);
  assert.doesNotMatch(validated, /纯白|白底/);
  // 第二版共用同一套外观锁定：头部与面部结构、妆容、肤色与纹身都以 <Picture 1> 第 1 格为准。
  assert.match(validated, /外观锁定（优先级高于服装锁定）：三镜是同一个角色、同一种头部与身体结构/);
  assert.match(validated, /肤色深浅、冷暖、对比与颗粒感仍按 <Picture 1> 第 1 格的观感/);
  assert.match(validated, /不提供文字版人物描述/);
  assert.match(validated, /画面上方约 55% 高度是人物全身/);
  assert.match(validated, /画面下方约 45% 高度是同一个人的头到肩近景/);
  assert.match(validated, /上下两段不要画成一半一半/);
  assert.match(validated, /不出现胸口和手臂/);
  // 版式靠例图约束：第二张参考图只给比例，不取里面的人物。
  assert.match(validated, /比例照 <Picture 2> 每一列/);
  assert.match(validated, /<Picture 2> 只作版式示例/);
  assert.match(validated, /上下朝向完全一致/);
  assert.match(validated, /全片三镜禁止添加任何语言的字幕/);
  assert.match(validated, /\[Shot 3\][^\n]*后脑到肩部近景/);
  // 服装锁定沿用四镜版，只是把镜数换成三镜。
  const locked = characterTurnaroundV2Prompt('成年角色', 'Japanese', 'こんにちは。', false, { primary: '黑色皮质夹克', others: ['赭色西装'] });
  assert.match(locked, /三镜只穿参考图第 1 格/);
  assert.match(locked, /服装锁定（最高优先级）：三镜的整套服装/);
  assert.match(locked, /赭色西装/);
  assert.match(locked, /三镜里禁止出现/);
  // 多张参考图时：全部人物图按 <Picture 1..N> 列出，版式例图顺延到最后一张。
  const multiPrompt = characterTurnaroundV2Prompt('', 'Japanese', 'こんにちは。', false, { primary: '浅蓝蕾丝连体衣' }, 3);
  assert.match(multiPrompt, /<Picture 1>、<Picture 2>、<Picture 3> 中的同一位角色/);
  assert.match(multiPrompt, /<Picture 4> 只作版式示例/);
  assert.match(multiPrompt, /比例照 <Picture 4> 每一列/);
  assert.match(multiPrompt, /只取<Picture 1>（主视角/);
  // 三镜各 3 帧；选帧只按人物朝向，不要求一帧里只有全身或只有近景。
  const composite = videoTurnaroundPlan(VIDEO_TURNAROUND_ENGINE_V2)!;
  const planned = planViewSamplePoints(composite, 15.083);
  assert.equal(planned.length, 9);
  assert.deepEqual([...new Set(planned.map(point => point.view))], ['front', 'side', 'back']);
  assert.deepEqual(planned.filter(point => point.view === 'front').map(point => point.seconds), [1, 2.5, 4]);
  const frames = Array.from({ length: 9 }, (_, position) => ({ index: position + 1, ptsSeconds: position }));
  assert.deepEqual(parseViewFrameLabels({ identity_consistent: true, labels: 'f f f s s s b b b' }, frames, composite), [
    { view: 'front', index: 2 }, { view: 'side', index: 5 }, { view: 'back', index: 8 },
  ]);
  assert.deepEqual(parseViewFrameLabels({ identity_consistent: true, labels: '正面 正面 正面 侧面 侧面 侧面 背面 背面 背面' }, frames, composite).map(item => item.view), ['front', 'side', 'back']);
  // 缺一镜、折返或标签数不符时必须拒绝，不能拼一张方向错位的参考图。
  for (const labels of ['f f f s s s s s s', 'f f f b b b s s s', 's s s f f f b b b']) {
    assert.throws(() => parseViewFrameLabels({ identity_consistent: true, labels }, frames, composite), (error: Error & { code?: string }) => error.code === 'CHARACTER_VIDEO_VIEWS_MISSING', labels);
  }
  assert.throws(() => parseViewFrameLabels({ identity_consistent: true, labels: 'f f f' }, frames, composite), (error: Error & { code?: string }) => error.code === 'CHARACTER_VIDEO_OUTPUT_INVALID');
});

for (const hasRemoteVideo of [true, false]) {
  test(hasRemoteVideo ? '下载失败的原视频可续查同一个任务，失败准确归入下载阶段' : '上游已明确失败且没有结果时不继续查询或调用 Chat', { timeout: 2000 }, async () => {
    const row = { id: 620, status: 'failed', error_message: '先前下载中断', meta_json: JSON.stringify({ character_profile_id: 'p1', character_turnaround_engine: VIDEO_TURNAROUND_ENGINE, character_video_stage: 'failed', character_video_profile_snapshot: { id: 'p1' } }) };
    const video = { id: 2730, status: 'failed', phase: 'failed', local_path: null, request_id: 'original-video-request', remote_url: hasRemoteVideo ? 'https://upstream.invalid/existing.mp4' : null, error_message: '下载中断' };
    const queries: unknown[][] = [];
    const stages: string[] = [];
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const unexpected = async (): Promise<never> => { throw new Error('不应新建媒体、调用 Chat 或修改人物'); };
    const deps: Parameters<typeof createCharacterVideoTurnaround>[0] = {
      mediaRoot: os.tmpdir(),
      get: async <T>(sql: string) => (sql.includes('FROM generations') ? row : video) as T,
      all: async () => [], run: unexpected, chat: unexpected, profile: unexpected, save: unexpected,
      patch: async (_id, patch) => {
        if (patch.status) row.status = patch.status;
        if (patch.meta) row.meta_json = JSON.stringify({ ...JSON.parse(row.meta_json), ...patch.meta });
        if (patch.phase) stages.push(patch.phase);
        if (patch.status === 'failed') finish();
      },
      sync: async (...args) => { queries.push(args); throw new Error('测试：下载连接再次中断'); },
    };
    const worker = createCharacterVideoTurnaround(deps);
    await worker.retry(620, 'p1');
    await finished;
    const meta = JSON.parse(row.meta_json);
    assert.equal(meta.character_video_failed_stage, hasRemoteVideo ? 'downloading' : 'generating');
    assert.equal(typeof meta.character_video_last_error_at, 'string');
    assert.equal(row.status, 'failed');
    if (hasRemoteVideo) {
      assert.deepEqual(queries, [[620, 2730, 'original-video-request']]);
      assert.ok(stages.includes('character-downloading'));
    } else assert.deepEqual(queries, []);
  });
}

test('断网打断轮询后复查上游：还在跑或已完成就接回原任务，确认失败才停', async () => {
  const build = (probe: () => Promise<{ state: string; message?: string }>) => {
    const row: Record<string, any> = {
      id: 701, status: 'failed', error_message: '无法连接上游服务，请检查网络或接口地址（ECONNRESET）',
      meta_json: JSON.stringify({ character_profile_id: 'p1', character_turnaround_engine: VIDEO_TURNAROUND_ENGINE, character_video_stage: 'failed', character_video_failed_stage: 'generating', character_video_profile_snapshot: { id: 'p1' } }),
    };
    const video: Record<string, any> = { id: 2731, status: 'failed', phase: 'failed', local_path: null, request_id: 'req-701', remote_url: null, error_message: 'ECONNRESET' };
    const patches: Record<string, any>[] = [];
    const assetPatches: [number, Record<string, any>][] = [];
    const probes: unknown[][] = [];
    const syncs: unknown[][] = [];
    const deps: Parameters<typeof createCharacterVideoTurnaround>[0] = {
      mediaRoot: os.tmpdir(),
      get: async <T>(sql: string) => (sql.includes('FROM generations') ? row : video) as T,
      all: async () => [], run: async () => ({}),
      chat: async () => { throw new Error('复查不得调用 Chat'); },
      profile: async () => { throw new Error('复查不得读取人物资料'); },
      save: async () => { throw new Error('复查不得回填人物'); },
      patch: async (_id, patch) => {
        patches.push(patch);
        if (patch.status) row.status = patch.status;
        if (patch.meta) row.meta_json = JSON.stringify({ ...JSON.parse(row.meta_json), ...patch.meta });
      },
      patchAsset: async (id, patch) => {
        assetPatches.push([id, patch]);
        if (patch.status) video.status = patch.status;
        if (patch.error_message !== undefined) video.error_message = patch.error_message;
      },
      // 复查把任务接回 process() 之后，这里直接结束，避免测试里跑满 45 分钟的轮询。
      sync: async (...args) => { syncs.push(args); throw new Error('测试：连接再次中断'); },
      probe: async (...args) => { probes.push(args); return probe(); },
    };
    return { worker: createCharacterVideoTurnaround(deps), row, video, patches, assetPatches, probes, syncs };
  };

  // 上游仍在生成：本地失败标记必须退回 pending，并只问一次上游，绝不重新提交视频。
  const running = build(async () => ({ state: 'running' }));
  const resumed = await running.worker.recheck(701, 'p1');
  assert.equal(resumed.state, 'pending');
  assert.match(resumed.message, /不会重复生成|不会重复提交/);
  assert.deepEqual(running.probes, [[701, 2731, 'req-701']]);
  assert.deepEqual(running.assetPatches[0], [2731, { status: 'pending', phase: 'generating', progress: 0, error_message: null }]);
  assert.equal(running.patches[0].status, 'processing');
  assert.equal(JSON.parse(running.row.meta_json).character_video_stage, 'generating');

  // 上游已完成：同样接回本地流程，由 process() 去下载，不需要用户重新生成。
  const finished = build(async () => ({ state: 'done' }));
  const downloaded = await finished.worker.recheck(701, 'p1');
  assert.equal(downloaded.state, 'completed-upstream');
  assert.match(downloaded.message, /不会重复生成或计费/);
  assert.equal(finished.assetPatches[0][1].status, 'pending');

  // 上游确认失败：保留失败，但把原因换成上游给的，且不再走 process()。
  const broken = build(async () => ({ state: 'failed', message: '工作流执行超时' }));
  const confirmed = await broken.worker.recheck(701, 'p1');
  assert.equal(confirmed.state, 'confirmed-failed');
  assert.match(confirmed.message, /工作流执行超时/);
  assert.equal(broken.video.status, 'failed');
  assert.equal(broken.video.error_message, '工作流执行超时');
  assert.equal(broken.syncs.length, 0, '上游已确认失败时不得再进后面那条流程');

  // 仍然断网：只报错，不能把本地状态改成别的，任务号要留着让用户再试。
  const offline = build(async () => { throw new Error('read ECONNRESET'); });
  await assert.rejects(offline.worker.recheck(701, 'p1'), (error: any) => {
    assert.equal(error.status, 502);
    assert.match(error.message, /req-701/);
    assert.match(error.message, /ECONNRESET/);
    return true;
  });
  assert.equal(offline.video.status, 'failed');
  assert.equal(offline.video.error_message, 'ECONNRESET');
  assert.equal(offline.patches.length, 0, '复查失败不得改动任务状态');

  // 没有任务号：只能重新生成，不能假装复查。
  const noRequest = build(async () => ({ state: 'done' }));
  noRequest.video.request_id = null;
  await assert.rejects(noRequest.worker.recheck(701, 'p1'), (error: any) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /没有保存上游任务号/);
    return true;
  });
  assert.equal(noRequest.probes.length, 0, '没有任务号时不得访问上游');

  // 已完成的任务不需要复查。
  const done = build(async () => ({ state: 'done' }));
  done.row.status = 'completed';
  await assert.rejects(done.worker.recheck(701, 'p1'), (error: any) => error.status === 409 && /已经完成/.test(error.message));

  // 别的人物的任务不能拿来复查。
  await assert.rejects(running.worker.recheck(701, 'p2'), (error: any) => error.status === 404);
  // 让复查挂上去的 process() 跑完它那一轮，不要在测试结束时还挂着。
  await new Promise(resolve => setTimeout(resolve, 50));
});

test('新增视频三视图：真实任务、Chat 决定抽帧、紧贴拼图和音频回填、失败只重做后处理', { skip: ffmpegReady ? false : 'ffmpeg is not installed', timeout: 180_000 }, async t => {
  const plan = JSON.stringify({ language: 'Japanese', dialogue: 'こんにちは。', outfit: '黑色皮质夹克，内搭白色翻领衬衫', other_outfits: ['浅灰色衬衫', '赭色西装'] });
  const selection = JSON.stringify({ identity_consistent: true, labels: 'c c c f f f s s s b b b', quality: 'best good good good good good good good good good good good', notes: '四段视角依次出现' });
  const missingSide = JSON.stringify({ identity_consistent: true, labels: 'c c c f f f s s s b b s', notes: '最后一张又变回侧面，视角顺序折返' });
  const harness = await startHarness([plan, selection, plan, missingSide, selection, draft({ has_subject: true }), plan, selection, draft({ has_subject: true }), plan, selection]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, chat } = harness;
  const output = path.join(mediaDir, 'four-shot.mp4');
  await execFileAsync(ffmpegBinary(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x280:rate=4:duration=15', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', output], { timeout: 30_000 });
  chat.setVideoPayload(await fs.readFile(output));
  const imageFile = path.join(mediaDir, 'reference.png');
  await execFileAsync(ffmpegBinary(), ['-y', '-i', output, '-frames:v', '1', imageFile], { timeout: 15_000 });
  const image = `data:image/png;base64,${(await fs.readFile(imageFile)).toString('base64')}`;
  const post = async (route: string, body: unknown, key = crypto.randomUUID()) => {
    const response = await fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
    const value = await response.json() as any;
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  };
  const provider = await post('/api/providers', { name: 'AutoDL video turnaround fixture', baseUrl: harness.upstreamUrl, apiKey: 'test-only-key' });
  const binding = await fetch(`${baseUrl}/api/settings/bindings/video`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId: provider.id, modelId: 'minimax_h3_zm_u24' }) });
  assert.equal(binding.status, 200);
  const engines = await (await fetch(`${baseUrl}/api/character-profiles/turnaround-engines`)).json() as any;
  assert.equal(engines.default, VIDEO_TURNAROUND_ENGINE);
  assert.equal(engines.engines.length, 6);
  assert.equal(engines.engines.find((engine: any) => engine.id === VIDEO_TURNAROUND_ENGINE).available, true);
  assert.equal(engines.engines.find((engine: any) => engine.id === VIDEO_TURNAROUND_ENGINE_V2).available, true);
  const finish = async (id: number, expected = 'completed') => {
    let latest: unknown;
    for (let attempt = 0; attempt < 700; attempt++) {
      const row = await (await fetch(`${baseUrl}/api/generations/${id}`)).json() as any;
      latest = { status: row.status, phase: row.phase, error: row.error_message, meta: JSON.parse(row.meta_json || '{}').character_video_stage, assets: row.assets.map((asset: any) => ({ kind: asset.kind, status: asset.status, phase: asset.phase, local_path: asset.local_path, error: asset.error_message })), chatCalls: chat.calls.length, upstreamPaths: chat.paths.slice(-8) };
      if (row.status === 'completed' || row.status === 'failed') {
        assert.equal(row.status, expected, row.error_message || ''); return row;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Video turnaround timed out: ${JSON.stringify(latest)}`);
  };
  const profile = await post('/api/character-profiles', { name: '新增视频引擎验收', description: '成年女性，日语母语，英文语言标记为 [Japanese]。', imageUrl: image });
  const key = crypto.randomUUID();
  const concurrentKey = crypto.randomUUID();
  const [started, concurrent] = await Promise.all([post(`/api/character-profiles/${profile.id}/turnaround`, {}, key), post(`/api/character-profiles/${profile.id}/turnaround`, { engine: VIDEO_TURNAROUND_ENGINE }, concurrentKey)]);
  assert.equal(concurrent.generationId, started.generationId, '同一人物并发提交应合并为一个视频任务');
  const completed = await finish(started.generationId);
  assert.equal(completed.type, 'video');
  assert.equal(Number(completed.duration), 8);
  const meta = JSON.parse(completed.meta_json);
  assert.equal(meta.character_video_stage, 'completed');
  assert.equal(meta.character_attach_ok, 1);
  assert.ok(meta.upstream_request);
  const completedTask = await (await fetch(`${baseUrl}/api/character-video-tasks/${started.generationId}`)).json() as any;
  assert.equal(completedTask.profileName, profile.name);
  assert.equal(completedTask.stage, 'completed');
  assert.equal(completedTask.canResume, false);
  assert.equal(completedTask.assets.length, 20);
  assert.ok(completedTask.steps.every((step: any) => step.state === 'done'));
  assert.ok(completedTask.assets.some((asset: any) => asset.role === 'four_view_sheet' && asset.url.startsWith('/media/')));
  assert.ok(completedTask.stageSince && completedTask.hasAudio);
  assert.equal(completedTask.meta_json, undefined, '监控接口不能读取完整人物快照和上游请求');
  assert.doesNotMatch(JSON.stringify(completedTask), /data:image|apiKey|api_key|original_prompt/);
  const taskList = await (await fetch(`${baseUrl}/api/character-video-tasks?status=completed&q=${encodeURIComponent(profile.name)}`)).json() as any;
  assert.deepEqual(taskList.items.map((item: any) => item.id), [started.generationId]);
  assert.equal(taskList.summary.completed, 1);
  assert.equal(taskList.pagination.total, 1);
  assert.equal((await fetch(`${baseUrl}/api/character-video-tasks?page=0`)).status, 400);
  assert.equal((await fetch(`${baseUrl}/api/character-video-tasks/999999`)).status, 404);
  const literalSearch = await (await fetch(`${baseUrl}/api/character-video-tasks?q=%25`)).json() as any;
  assert.equal(literalSearch.items.length, 0, '搜索中的百分号不能变成全量匹配');
  assert.deepEqual(meta.character_video_selection.map((item: any) => item.index), [1, 5, 8, 11]);
  assert.deepEqual(meta.character_video_selection.map((item: any) => item.view), ['closeup', 'front', 'side', 'back']);
  const sheet = completed.assets.find((asset: any) => asset.id === meta.character_video_sheet_asset_id);
  assert.equal(await imageSize(path.join(mediaDir, sheet.local_path)), '640,280');
  assert.equal(completed.assets.filter((asset: any) => asset.kind === 'audio').length, 2);
  const saved = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items.find((item: any) => item.id === profile.id);
  assert.notEqual(saved.imageUrl, profile.imageUrl);
  assert.ok(saved.audioUrl && saved.turnaroundImageUrl);
  assert.equal((await fetch(`${baseUrl}${saved.audioUrl}`)).status, 200);
  const callsBeforeReplay = chat.calls.length;
  assert.equal((await post(`/api/character-profiles/${profile.id}/turnaround`, { engine: VIDEO_TURNAROUND_ENGINE }, key)).generationId, started.generationId);
  assert.equal((await post(`/api/character-profiles/${profile.id}/turnaround`, { engine: VIDEO_TURNAROUND_ENGINE }, concurrentKey)).generationId, started.generationId);
  assert.equal(chat.calls.length, callsBeforeReplay, '普通及并发合并的幂等键重放都不应重新调用 Chat 或视频');
  assert.equal(chat.videoCreates.length, 1);
  assert.equal(chat.videoCreates[0].ref_image_0, image, '视频引擎必须保留完整身形参考');
  assert.equal((String(chat.videoCreates[0].prompt).match(/\[Shot /g) || []).length, 4);
  // #987：Chat 先看同一张参考图，读出第 1 格服装与其它格子的服装，再写进四镜提示词。
  assert.deepEqual(chat.calls[0].images, [], '第一版不再让 Chat 看参考图写服装清单');
  assert.doesNotMatch(chat.calls[0].system, /outfit|other_outfits/, '第一版的台词规划不要求服装字段');
  assert.match(String(chat.videoCreates[0].prompt), /人物从头顶到鞋底约占画面高度的 90%/);
  assert.match(String(chat.videoCreates[0].prompt), /脸、妆容、头发、身形和可见服装均照图保留/);
  assert.doesNotMatch(String(chat.videoCreates[0].prompt), /左上格用于看|正面清楚的格子用于看脸/);
  assert.doesNotMatch(String(chat.videoCreates[0].prompt), /黑色皮质夹克/, 'Chat 写的服装清单不得再进提示词');
  assert.doesNotMatch(String(chat.videoCreates[0].prompt), /四镜里禁止出现|浅灰色衬衫；赭色西装/, '其它格子的服装禁止项也来自 Chat 清单，第一版不再注入');
  const failedStart = await post(`/api/character-profiles/${profile.id}/turnaround`, { engine: VIDEO_TURNAROUND_ENGINE });
  const failed = await finish(failedStart.generationId, 'failed');
  assert.match(failed.error_message, /Chat|视角/);
  const failedTask = await (await fetch(`${baseUrl}/api/character-video-tasks/${failedStart.generationId}`)).json() as any;
  assert.equal(failedTask.stage, 'selecting');
  assert.equal(failedTask.stageInferred, false);
  assert.equal(failedTask.canResume, true);
  assert.equal(failedTask.active, false);
  assert.equal(failedTask.steps.find((step: any) => step.key === 'selecting').state, 'failed');
  assert.equal(failedTask.steps.find((step: any) => step.key === 'downloading').state, 'done');
  assert.equal(failedTask.lastError, failed.error_message);
  assert.ok(failedTask.lastErrorAt);
  assert.ok(failed.assets.some((asset: any) => asset.kind === 'video' && asset.status === 'ready'));
  const afterFailure = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items.find((item: any) => item.id === profile.id);
  assert.equal(afterFailure.imageUrl, saved.imageUrl);
  await post(`/api/character-profiles/${profile.id}/turnaround/${failedStart.generationId}/process`, {});
  await finish(failedStart.generationId);
  const recoveredTask = await (await fetch(`${baseUrl}/api/character-video-tasks/${failedStart.generationId}`)).json() as any;
  assert.equal(recoveredTask.status, 'completed');
  assert.equal(recoveredTask.error, null);
  assert.equal(recoveredTask.lastError, failed.error_message, '续跑成功后仍须保留上次错误');
  assert.equal(recoveredTask.canResume, false);
  assert.equal(chat.videoCreates.length, 2, '后处理失败重试不能提交第三次视频');
  const fromImage = await post('/api/character-profiles/from-image', { image_url: image, generate_turnaround: true, engine: VIDEO_TURNAROUND_ENGINE });
  const changed = await fetch(`${baseUrl}/api/character-profiles/${fromImage.profile.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ description: '用户在四镜生成期间修改的新描述，必须保留。' }) });
  assert.equal(changed.status, 200);
  const changedResult = await finish(fromImage.generationId);
  assert.equal(JSON.parse(changedResult.meta_json).character_attach_ok, 0);
  const unappliedTask = await (await fetch(`${baseUrl}/api/character-video-tasks/${fromImage.generationId}`)).json() as any;
  assert.equal(unappliedTask.steps.find((step: any) => step.key === 'saving').state, 'attention');
  assert.match(unappliedTask.attachMessage, /更新|覆盖/);
  assert.equal(unappliedTask.canResume, false, '人物并发修改后不能用普通续跑强制覆盖');
  const currentProfiles = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items;
  const changedProfile = currentProfiles.find((item: any) => item.id === fromImage.profile.id);
  assert.equal(changedProfile.imageUrl, fromImage.profile.imageUrl);
  assert.match(changedProfile.description, /必须保留/);
  const fromVideo = await post('/api/character-profiles/from-video', { video_url: '/media/clip.mp4', generate_turnaround: true, engine: VIDEO_TURNAROUND_ENGINE });
  const fromVideoJob = await finish(fromVideo.generationId);
  assert.ok(fromVideo.kept.length > 0 && fromVideo.sheet.width > 0, '源视频仍须先抽帧识别并合并参考图');
  assert.equal(JSON.parse(fromVideoJob.meta_json).character_video_profile_snapshot.imageUrl, fromVideo.profile.imageUrl);
  const selections = chat.calls.filter(call => call.system.includes('选帧员'));
  assert.equal(selections.length, 5);
  assert.ok(selections.every(call => call.images.length === 12), '每次选帧都必须把实际候选图片交给 Chat');
  // 选帧契约里不再出现帧号：模型逐帧打标，服务端切段取帧，避免多图计数整体错位。
  assert.ok(selections.every(call => !/帧号或null/.test(call.text) && !/"closeup":\s*帧号/.test(call.text)));
  assert.match(selections[0].text, /逐张判断画面内容/);
  assert.match(selections[0].text, /labels 数组.*共 12 项/);
  assert.match(selections[0].text, /双眼自然睁开/);
  assert.match(selections[0].text, /允许自然张嘴说话、微笑或露齿，不要求闭嘴/);
  assert.match(selections[0].text, /闭眼、半闭眼、眨眼/);
  assert.doesNotMatch(selections[0].text, /嘴唇闭合|睁眼闭嘴/);
  assert.equal(chat.imageBodies.length, 0, '新引擎不能再调用图片生成');
  const gallery = await (await fetch(`${baseUrl}/api/generations`)).json() as any;
  assert.equal(gallery.items.length, 0, '包括失败视频、候选帧和音轨在内的全部任务均须隐藏画廊');

  // -------------------------------------------------------------------
  // 已完成但选帧不对：复用同一段视频重跑后处理，不重新提交视频生成
  // -------------------------------------------------------------------
  const videoCreatesBeforeReselect = chat.videoCreates.length;
  const before = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items.find((item: any) => item.id === profile.id);
  const reselected = await post(`/api/character-profiles/${profile.id}/turnaround/${started.generationId}/reselect`, {});
  assert.equal(reselected.generationId, started.generationId);
  const afterReselect = await finish(started.generationId);
  assert.equal(JSON.parse(afterReselect.meta_json).character_video_stage, 'completed');
  assert.equal(JSON.parse(afterReselect.meta_json).character_attach_ok, 1, '重选必须真的把拼图回填进人物资料');
  assert.equal(chat.videoCreates.length, videoCreatesBeforeReselect, '重新选帧不得再提交一次视频生成');
  const after = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items.find((item: any) => item.id === profile.id);
  assert.notEqual(after.updatedAt, before.updatedAt, '重选后人物资料应被重新回填一次');
  const otherProfile = await fetch(`${baseUrl}/api/character-profiles/${fromImage.profile.id}/turnaround/${started.generationId}/reselect`, { method: 'POST' });
  assert.equal(otherProfile.status, 404, '不能拿别的人物任务触发重选');

  // 订阅型 Chat（例如当前 Grok 订阅绑定）没有 API key，但依然是已配置的 Chat；
  // 视频三视图可用性必须按绑定是否已配置判断，不能退回原始的 apiKey 非空判断。
  const subscription = await post('/api/providers', { name: 'Grok（订阅）测试夹具', baseUrl: 'https://cli-chat-proxy.grok.com/v1', apiKey: '' });
  const subscriptionBinding = await fetch(`${baseUrl}/api/settings/bindings/chat`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: subscription.id, modelId: 'grok-4.7' }),
  });
  assert.equal(subscriptionBinding.status, 200);
  const withSubscriptionChat = await (await fetch(`${baseUrl}/api/character-profiles/turnaround-engines`)).json() as any;
  for (const engineId of [VIDEO_TURNAROUND_ENGINE, VIDEO_TURNAROUND_ENGINE_V2]) {
    const option = withSubscriptionChat.engines.find((engine: any) => engine.id === engineId);
    assert.equal(option.available, true, `${engineId} 不能因为订阅 Chat 没有 API key 而被禁用`);
    assert.equal(option.unavailable_reason, null);
  }
});

test('第二版三镜端到端：灰底上下拼版提示词、9 帧选 3 帧、三列拼图与底部头肩回填', { skip: ffmpegReady ? false : 'ffmpeg is not installed', timeout: 180_000 }, async t => {
  const planScript = JSON.stringify({ language: 'Japanese', dialogue: 'こんにちは。', outfit: '灰色针织抹胸与黑色紧身裤', other_outfits: ['赭色西装'] });
  const selectionScript = JSON.stringify({ identity_consistent: true, labels: 'f f f s s s b b b', quality: 'best good good good good good good good good', notes: '正面、正侧面、背面依次出现' });
  const harness = await startHarness([planScript, selectionScript]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, chat } = harness;
  const output = path.join(mediaDir, 'composite-shot.mp4');
  await execFileAsync(ffmpegBinary(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x280:rate=4:duration=15', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', output], { timeout: 30_000 });
  chat.setVideoPayload(await fs.readFile(output));
  const imageFile = path.join(mediaDir, 'reference.png');
  await execFileAsync(ffmpegBinary(), ['-y', '-i', output, '-frames:v', '1', imageFile], { timeout: 15_000 });
  const image = `data:image/png;base64,${(await fs.readFile(imageFile)).toString('base64')}`;
  const post = async (route: string, body: unknown, key = crypto.randomUUID()) => {
    const response = await fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
    const value = await response.json() as any;
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  };
  const provider = await post('/api/providers', { name: 'Composite video turnaround fixture', baseUrl: harness.upstreamUrl, apiKey: 'test-only-key' });
  const binding = await fetch(`${baseUrl}/api/settings/bindings/video`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId: provider.id, modelId: 'minimax_h3_zm_u24' }) });
  assert.equal(binding.status, 200);
  const engines = await (await fetch(`${baseUrl}/api/character-profiles/turnaround-engines`)).json() as any;
  assert.equal(engines.engines.length, 6);
  const compositeOption = engines.engines.find((engine: any) => engine.id === VIDEO_TURNAROUND_ENGINE_V2);
  assert.equal(compositeOption.available, true);
  assert.equal(compositeOption.label, '视频三视图第二版');
  assert.match(compositeOption.detail, /上 2\/3 全身、下 1\/3 头到颈/);
  const image2File = path.join(mediaDir, 'reference-2.png');
  await execFileAsync(ffmpegBinary(), ['-y', '-f', 'lavfi', '-i', 'color=blue:s=160x280', '-frames:v', '1', image2File], { timeout: 15_000 });
  const image2 = `data:image/png;base64,${(await fs.readFile(image2File)).toString('base64')}`;
  const profile = await post('/api/character-profiles', { name: '第二版三镜验收', description: '成年女性，日语母语，英文语言标记为 [Japanese]。', imageUrls: [image, image2] });
  assert.equal(profile.imageUrls.length, 2);
  const started = await post(`/api/character-profiles/${profile.id}/turnaround`, { engine: VIDEO_TURNAROUND_ENGINE_V2 });
  let completed: any;
  for (let attempt = 0; attempt < 700; attempt++) {
    const row = await (await fetch(`${baseUrl}/api/generations/${started.generationId}`)).json() as any;
    if (row.status === 'completed' || row.status === 'failed') { completed = row; break; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(completed, '第二版任务必须落终态');
  assert.equal(completed.status, 'completed', completed?.error_message || '');
  const meta = JSON.parse(completed.meta_json);
  assert.equal(meta.character_turnaround_engine, VIDEO_TURNAROUND_ENGINE_V2);
  assert.equal(meta.character_video_stage, 'completed');
  assert.equal(meta.character_attach_ok, 1);
  assert.deepEqual(meta.character_video_selection.map((item: any) => item.view), ['front', 'side', 'back']);
  assert.deepEqual(meta.character_video_selection.map((item: any) => item.index), [1, 5, 8]);
  // 上游真的收到三镜上下拼版提示词与同一个视频参考图，没走图片引擎。
  assert.equal(chat.videoCreates.length, 1);
  const upstreamPrompt = String(chat.videoCreates[0].prompt);
  assert.equal((upstreamPrompt.match(/\[Shot /g) || []).length, 3);
  assert.match(upstreamPrompt, /画面上方约 55% 高度是人物全身/);
  assert.match(upstreamPrompt, /画面下方约 45% 高度是同一个人的头到肩近景/);
  assert.match(upstreamPrompt, /中性灰无缝摄影棚/);
  assert.doesNotMatch(upstreamPrompt, /纯白|白底/);
  // 第二版多图人物：全部人物参考图都发给 AutoDL，版式例图排在最后一张。
  assert.match(String(chat.videoCreates[0].ref_image_0), /^data:image\/png;base64,/);
  assert.match(String(chat.videoCreates[0].ref_image_1), /^data:image\/png;base64,/);
  assert.ok(String(chat.videoCreates[0].ref_image_2), '版式例图必须一起提交');
  assert.match(upstreamPrompt, /<Picture 1>、<Picture 2> 中的同一位角色/);
  assert.match(upstreamPrompt, /<Picture 3> 只作版式示例/);
  assert.match(upstreamPrompt, /服装锁定（最高优先级）：三镜的整套服装/);
  assert.match(upstreamPrompt, /灰色针织抹胸与黑色紧身裤/);
  assert.match(upstreamPrompt, /赭色西装/);
  assert.equal(chat.imageBodies.length, 0, '视频三视图不调用图片生成');
  // 选帧 Chat 看到 9 张候选（每镜 3 帧），只按人物朝向回填。
  const selectionCalls = chat.calls.filter(call => call.system.includes('选帧员'));
  assert.equal(selectionCalls.length, 1);
  assert.equal(selectionCalls[0].images.length, 9);
  assert.match(selectionCalls[0].text, /共 9 项/);
  assert.match(selectionCalls[0].text, /front＝同一帧内上段全身正面/);
  assert.match(selectionCalls[0].system, /每个候选帧都是同一角色的上下两段拼版/);
  // 拼图就是三列参考图；身份参考取正面镜头底部 1/3 的头肩带。
  const task = await (await fetch(`${baseUrl}/api/character-video-tasks/${started.generationId}`)).json() as any;
  assert.equal(task.profileName, profile.name);
  assert.ok(task.assets.some((asset: any) => asset.role === 'head_frame' && asset.url?.startsWith('/media/')));
  const sheet = task.assets.find((asset: any) => asset.role === 'four_view_sheet');
  assert.equal(await imageSize(path.join(mediaDir, sheet.url.slice('/media/'.length))), '480,280');
  const saved = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items.find((item: any) => item.id === profile.id);
  assert.equal(await imageSize(path.join(mediaDir, saved.turnaroundImageUrl.slice('/media/'.length))), '160,126');
  // 三视图回填后只保留三视图拼图，之前的散装参考图收起不再保留。
  assert.deepEqual(saved.imageUrls, [saved.imageUrl]);
  // 任务进度页必须把第二版任务也算进来。
  const listed = (await (await fetch(`${baseUrl}/api/character-video-tasks?q=${encodeURIComponent(profile.name)}`)).json() as any);
  assert.deepEqual(listed.items.map((item: any) => item.id), [started.generationId]);
});

test('同一人物允许多条视频三视图并存：任务号最大的自动回填，旧任务显式重新选帧也能采用', { skip: ffmpegReady ? false : 'ffmpeg is not installed', timeout: 240_000 }, async t => {
  const plan = JSON.stringify({ language: 'Japanese', dialogue: 'こんにちは。' });
  const selection = JSON.stringify({ identity_consistent: true, labels: 'c c c f f f s s s b b b', notes: '四段视角依次出现' });
  const harness = await startHarness([plan, selection, plan, selection, selection]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, chat } = harness;
  const output = path.join(mediaDir, 'four-shot.mp4');
  await execFileAsync(ffmpegBinary(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x280:rate=4:duration=15', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', output], { timeout: 30_000 });
  chat.setVideoPayload(await fs.readFile(output));
  const imageFile = path.join(mediaDir, 'reference.png');
  await execFileAsync(ffmpegBinary(), ['-y', '-i', output, '-frames:v', '1', imageFile], { timeout: 15_000 });
  const image = `data:image/png;base64,${(await fs.readFile(imageFile)).toString('base64')}`;
  const post = async (route: string, body: unknown, key = crypto.randomUUID()) => {
    const response = await fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
    const value = await response.json() as any;
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  };
  const provider = await post('/api/providers', { name: 'AutoDL coexistence fixture', baseUrl: harness.upstreamUrl, apiKey: 'test-only-key' });
  const binding = await fetch(`${baseUrl}/api/settings/bindings/video`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId: provider.id, modelId: 'minimax_h3_zm_u24' }) });
  assert.equal(binding.status, 200);
  const profile = await post('/api/character-profiles', { name: '并存验收', description: '成年女性，日语母语，英文语言标记为 [Japanese]。', imageUrl: image });
  const detail = async (id: number) => (await (await fetch(`${baseUrl}/api/character-video-tasks/${id}`)).json()) as any;
  const waitFor = async (check: () => Promise<boolean>, label: string) => {
    for (let attempt = 0; attempt < 600; attempt++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`等待超时：${label}`);
  };

  const first = await post(`/api/character-profiles/${profile.id}/turnaround`, { engine: VIDEO_TURNAROUND_ENGINE });
  // 等第一条走完“拟台词 + 选帧”两次 Chat 再提交第二条：mock 按调用顺序发脚本，
  // 同时发起会让第二条的拟台词拿到选帧脚本（断言的是并存，不是脚本队列）。
  await waitFor(async () => chat.calls.length >= 2, '第一条任务完成台词与选帧');
  // 第一条还在跑的时候再点一次：这是一次新的运行，不能被「该人物已有未完成任务」吞掉。
  const second = await post(`/api/character-profiles/${profile.id}/turnaround`, { engine: VIDEO_TURNAROUND_ENGINE });
  assert.notEqual(second.generationId, first.generationId, '并存模式下必须真的创建第二条任务');
  assert.ok(second.generationId > first.generationId, '任务号递增，最新一次运行就是最大的 id');
  await waitFor(async () => (await detail(first.generationId)).status === 'completed', '第一条任务完成');
  await waitFor(async () => (await detail(second.generationId)).status === 'completed', '第二条任务完成');
  const listed = (await (await fetch(`${baseUrl}/api/character-video-tasks?q=${encodeURIComponent(profile.name)}`)).json()) as any;
  assert.deepEqual(listed.items.map((item: any) => item.id).sort((a: number, b: number) => a - b), [first.generationId, second.generationId].sort((a: number, b: number) => a - b), '两条任务都能在进度页里找到');
  assert.equal(chat.videoCreates.length, 2, '两条任务各自占用一次视频生成');

  // 谁先跑完都无所谓：任务号最大的那条最终一定在人物资料上。
  assert.equal((await detail(second.generationId)).attachOk, 1, '最新一次运行必须自动回填');
  const older = await detail(first.generationId);
  if (older.attachOk === 0) assert.match(older.attachMessage, new RegExp(`#${second.generationId}`), '被后来的任务盖过时要说明是哪一条生效');

  // 旧任务的结果仍然可用：显式重新选帧，不再花一次视频费用。
  const createsBefore = chat.videoCreates.length;
  const reselected = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround/${first.generationId}/reselect`, { method: 'POST' });
  assert.equal(reselected.status, 202, JSON.stringify(await reselected.clone().json()));
  await waitFor(async () => (await detail(first.generationId)).attachOk === 1, '旧任务重新选帧后回填');
  assert.equal(chat.videoCreates.length, createsBefore, '重新选帧不得再提交视频生成');
});

test('视频转人物原型 HTTP 契约', { skip: ffmpegReady ? false : 'ffmpeg is not installed' }, async (t) => {
  const harness = await startHarness([
    draft(),
    draft({ keep: [], notes: '画面里没有可辨认的主体。' }),
    '这不是 JSON',
    draft({ name: '黑发男子', crop: null }),
    draft({ name: '长发女性' }),
  ]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, dbPath, chat } = harness;

  // 前端真实链路：视频先按原始字节上传落盘，再把它的 /media 地址交给建档接口。
  const clip = await fs.readFile(path.join(mediaDir, 'clip.mp4'));
  const uploaded = await fetch(`${baseUrl}/api/vchat/uploads`, {
    method: 'POST',
    headers: { 'content-type': 'video/mp4' },
    body: clip,
  });
  assert.equal(uploaded.status, 201);
  const uploadedUrl = ((await uploaded.json()) as { url: string }).url;
  assert.match(uploadedUrl, /^\/media\//);

  const listed = async () => ((await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any).items as any[];

  // -------------------------------------------------------------------
  // 建档：名称、语言、描述来自模型，参考图来自选中的帧
  // -------------------------------------------------------------------
  const created = await fetch(`${baseUrl}/api/character-profiles/from-video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ video_url: uploadedUrl, frame_limit: 4, engine: 'gpt-image-2.5-flare' }),
  });
  assert.equal(created.status, 201, JSON.stringify(await created.clone().json()));
  const result = (await created.json()) as any;
  assert.equal(result.frames, 4, '抽帧数必须等于请求的 frame_limit');
  assert.deepEqual(result.kept, [2, 4], 'keep 必须被当成帧号解析');
  assert.equal(result.language, '母语英语并带加勒比口音');
  assert.ok(isLocalRandomName(result.profile.name, 'Naomi Clarke'), `名字应来自本地随机库，实际：${result.profile.name}`);
  assert.match(result.profile.description, /加勒比（牙买加）裔/);
  assert.equal(result.profile.archived, false);
  // 参考图存进人物库的素材目录，而不是指向临时的抽帧目录。
  assert.match(result.profile.imageUrl, /^\/media\/characters\/[a-f0-9]{64}\.png$/);

  // 两帧拼一行：320x240 各一帧。
  assert.equal(result.sheet.columns, 2);
  assert.equal(result.sheet.rows, 1);
  assert.equal(result.sheet.width, 640);
  assert.equal(result.sheet.height, 240);
  assert.equal(
    await imageSize(path.join(mediaDir, result.profile.imageUrl.slice('/media/'.length))),
    '640,240',
  );

  // 抽帧目录只服务于建档过程，建完必须自己清掉，不给存储统计留碎文件。
  assert.deepEqual(await fs.readdir(path.join(mediaDir, 'character-video')).catch(() => []), []);

  // 头肩身份参考独立保存，不覆盖完整截图拼图。
  assert.deepEqual(result.turnaround_sheet.crop, { x: 0.2, y: 0.05, w: 0.5, h: 0.35 });
  assert.equal(result.turnaround_sheet.columns, 2);
  assert.equal(result.turnaround_sheet.width, 320);
  assert.equal(result.turnaround_sheet.height, 84);
  assert.match(result.profile.turnaroundImageUrl, /^\/media\/characters\/[a-f0-9]{64}\.png$/);
  assert.notEqual(result.profile.turnaroundImageUrl, result.profile.imageUrl, '头肩参考图必须是另一张图');
  assert.equal(
    await imageSize(path.join(mediaDir, result.profile.turnaroundImageUrl.slice('/media/'.length))),
    '320,84',
  );

  // 模型必须真的看到帧，而且帧是上游能读的 data URI。
  assert.equal(chat.calls.length, 1);
  assert.equal(chat.calls[0].images.length, 4, '抽出的每一帧都要交给模型');
  assert.ok(chat.calls[0].images.every((url) => url.startsWith('data:image/')), '本地帧要转成 data URI');
  assert.match(chat.calls[0].system, /"keep"/, '输出契约必须包含选帧字段');
  assert.match(chat.calls[0].system, /"crop"/, '输出契约必须包含取景框字段');
  assert.match(chat.calls[0].system, /绝不要包含胸部及以下/);
  assert.match(chat.calls[0].system, /对白语言标记/);
  assert.match(chat.calls[0].text, /4 张帧/);

  // 显式 GPT 会顺手提交三视图。这个 harness 把环境变量供应源指向了 mock 网关，
  // 所以生图请求也必须落在 mock 上——出现真实的付费上游地址就说明测试在花钱。
  assert.equal(typeof result.generationId, 'number');
  assert.ok(
    chat.paths.some((pathname) => /\/images\//.test(pathname)),
    `三视图提交必须打到 mock 网关，实际收到：${chat.paths.join('、')}`,
  );
  // 检查实际发送素材，避免仅在返回值中记录了头肩图却没有使用。
  const faceBytes = await fs.readFile(path.join(mediaDir, result.profile.turnaroundImageUrl.slice('/media/'.length)));
  const sheetBytes = await fs.readFile(path.join(mediaDir, result.profile.imageUrl.slice('/media/'.length)));
  assert.ok(chat.imageBodies.some((body) => body.includes(faceBytes)), '三视图的参考图字节必须是头肩拼图');
  assert.ok(chat.imageBodies.every((body) => !body.includes(sheetBytes)), '三视图不能再用整帧拼图当参考图');
  assert.equal((await listed()).length, 1);
  // 手动按钮也应复用已存的头肩图；失败记录必须如实保留。
  const manual = await fetch(`${baseUrl}/api/character-profiles/${result.profile.id}/turnaround`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ engine: 'gpt-image-2.5-flare' }),
  });
  assert.equal(manual.status, 202);
  const manualBody = await manual.json() as { generationId: number };
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const generation = await (await fetch(`${baseUrl}/api/generations/${manualBody.generationId}`)).json() as any;
    if (generation.status === 'failed') {
      assert.equal(JSON.parse(generation.meta_json).character_reference, 'turnaround_image');
      break;
    }
    assert.ok(attempt < 99, 'mock 三视图请求未收尾');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(chat.imageBodies.length, 2);
  assert.ok(chat.imageBodies[1].includes(faceBytes), '手动三视图也必须使用头肩拼图');

  // -------------------------------------------------------------------
  // 建档与三视图属于人物库的内部产物：记录留在库里，但不进画廊
  // -------------------------------------------------------------------
  const gallery = (await (await fetch(`${baseUrl}/api/generations`)).json()) as any;
  assert.equal(gallery.pagination.total, 0, '人物库的建档与三视图不许出现在画廊列表');
  assert.equal(gallery.items.length, 0);
  const archivedGallery = (await (await fetch(`${baseUrl}/api/generations?archived=true`)).json()) as any;
  assert.equal(archivedGallery.pagination.total, 0, '归档视图同样过滤，避免从另一个入口漏出去');
  assert.ok((await countGenerations(dbPath)) >= 2, '记录必须仍在库里，只是列表不展示');
  for (const generationId of [result.generationId, manualBody.generationId]) {
    const single = await fetch(`${baseUrl}/api/generations/${generationId}`);
    assert.equal(single.status, 200, `生成记录 #${generationId} 仍应能按 id 读取（人物库面板靠它轮询）`);
    assert.equal(((await single.json()) as any).id, generationId);
  }

  // -------------------------------------------------------------------
  // keep 显式为空 = 画面里认不出主体：报错，且不许建档
  // -------------------------------------------------------------------
  const noPerson = await fetch(`${baseUrl}/api/character-profiles/from-video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ video_url: uploadedUrl, frame_limit: 4 }),
  });
  assert.equal(noPerson.status, 422);
  const noPersonBody = (await noPerson.json()) as any;
  assert.equal(noPersonBody.error.code, 'CHARACTER_VIDEO_NO_SUBJECT');
  assert.match(noPersonBody.error.message, /画面里没有可辨认的主体/);
  assert.equal((await listed()).length, 1, '认不出主体时不许留下一个空原型');
  assert.deepEqual(await fs.readdir(path.join(mediaDir, 'character-video')).catch(() => []), []);

  // -------------------------------------------------------------------
  // 模型不返回可用 JSON：502，且不留半成品
  // -------------------------------------------------------------------
  const malformed = await fetch(`${baseUrl}/api/character-profiles/from-video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ video_url: uploadedUrl, frame_limit: 4 }),
  });
  assert.equal(malformed.status, 502);
  assert.equal(((await malformed.json()) as any).error.code, 'CHARACTER_VIDEO_OUTPUT_INVALID');
  assert.equal((await listed()).length, 1);
  assert.deepEqual(await fs.readdir(path.join(mediaDir, 'character-video')).catch(() => []), []);

  // -------------------------------------------------------------------
  // 显式 name 覆盖模型想出来的名字；关掉三视图时不再尝试提交生图
  // -------------------------------------------------------------------
  const imageCallsBefore = chat.paths.filter((pathname) => /\/images\//.test(pathname)).length;
  const overridden = await fetch(`${baseUrl}/api/character-profiles/from-video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ video_url: uploadedUrl, frame_limit: 4, name: '指定名字', generate_turnaround: false }),
  });
  assert.equal(overridden.status, 201);
  const overriddenBody = (await overridden.json()) as any;
  assert.equal(overriddenBody.profile.name, '指定名字');
  assert.equal(overriddenBody.turnaround_sheet, null);
  assert.equal(overriddenBody.profile.turnaroundImageUrl, undefined);
  assert.equal(overriddenBody.generationId, null);
  assert.equal(overriddenBody.turnaround_error, null, '关掉三视图就不该再有提交错误');
  assert.equal(
    chat.paths.filter((pathname) => /\/images\//.test(pathname)).length,
    imageCallsBefore,
    '关掉三视图后不该再发生图请求',
  );
  assert.equal(chat.calls.length, 4);
  const namesBefore = (await listed()).length;
  // 模型用性别标签当名字不再导致 502：名字由本地姓名库生成，建档照常成功。
  const generic = await fetch(`${baseUrl}/api/character-profiles/from-video`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ video_url: uploadedUrl, frame_limit: 4, generate_turnaround: false }),
  });
  assert.equal(generic.status, 201, JSON.stringify(await generic.clone().json()));
  const genericName = ((await generic.json()) as any).profile.name as string;
  assert.ok(genericName && genericName !== '年轻女性' && !/ \d+$/.test(genericName), `性别标签不能成为名字，实际：${genericName}`);
  assert.equal((await listed()).length, namesBefore + 1, '建档成功，存的是本地随机名而不是模型的性别标签');

  // -------------------------------------------------------------------
  // 前置校验在抽帧与模型调用之前拦下
  // -------------------------------------------------------------------
  const before = chat.calls.length;
  const missing = await fetch(`${baseUrl}/api/character-profiles/from-video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(missing.status, 400);
  assert.equal(((await missing.json()) as any).error.code, 'CHARACTER_VIDEO_REQUIRED');
  const badLimit = await fetch(`${baseUrl}/api/character-profiles/from-video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ video_url: uploadedUrl, frame_limit: 99 }),
  });
  assert.equal(badLimit.status, 400);
  assert.equal(((await badLimit.json()) as any).error.code, 'CHARACTER_VIDEO_FRAME_LIMIT_INVALID');
  assert.equal(chat.calls.length, before, '参数不合法时不许先花一次模型调用');
});

test('视频转人物原型：先抽候选帧，手选帧覆盖模型 keep，不合法帧号在调用模型前拦下', { skip: ffmpegReady ? false : 'ffmpeg is not installed' }, async (t) => {
  const harness = await startHarness([draft({ keep: [2, 4] }), draft({ keep: [2, 4] })]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, chat } = harness;
  const clip = await fs.readFile(path.join(mediaDir, 'clip.mp4'));
  const uploaded = await fetch(`${baseUrl}/api/vchat/uploads`, { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: clip });
  const uploadedUrl = ((await uploaded.json()) as { url: string }).url;
  const post = (route: string, body: unknown) => fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  // 第一步只抽帧：不调用模型、不建档，返回可直接展示的 data URI。
  const preview = await post('/api/character-profiles/from-video/frames', { video_url: uploadedUrl, frame_limit: 6 });
  assert.equal(preview.status, 200, JSON.stringify(await preview.clone().json()));
  const previewBody = (await preview.json()) as any;
  assert.equal(previewBody.frames.length, 6);
  assert.deepEqual(previewBody.frames.map((frame: any) => frame.index), [1, 2, 3, 4, 5, 6]);
  assert.ok(previewBody.frames.every((frame: any) => frame.dataUrl.startsWith('data:image/jpeg;base64,')));
  assert.ok(previewBody.durationSeconds > 9 && previewBody.durationSeconds < 11, '预览须返回真实视频时长');
  assert.equal(chat.calls.length, 0, '抽候选帧不得调用模型');
  assert.deepEqual(await fs.readdir(path.join(mediaDir, 'character-video')).catch(() => []), [], '预览的临时抽帧目录必须清掉');

  // 第二步按手选帧建档：模型仍给 keep [2,4]，但最终拼图只能用 [1,3,5]。
  const created = await post('/api/character-profiles/from-video', {
    video_url: uploadedUrl, frame_limit: 6, frames: [1, 3, 5], generate_turnaround: false,
  });
  assert.equal(created.status, 201, JSON.stringify(await created.clone().json()));
  const body = (await created.json()) as any;
  assert.equal(body.frames, 6);
  assert.deepEqual(body.kept, [1, 3, 5], '用户手选的帧号必须覆盖模型 keep');
  assert.equal(body.sheet.columns, 3);
  assert.equal(body.sheet.rows, 1);
  assert.equal(body.sheet.width, 960);
  assert.equal(body.sheet.height, 240);
  assert.equal(await imageSize(path.join(mediaDir, body.profile.imageUrl.slice('/media/'.length))), '960,240');
  assert.equal(chat.calls.length, 1);
  assert.equal(chat.calls[0].images.length, 6, '模型仍须看到全部候选帧');
  assert.deepEqual(await fs.readdir(path.join(mediaDir, 'character-video')).catch(() => []), []);

  // 重复帧号去重后按时间排序，不按点击顺序。
  const deduped = await post('/api/character-profiles/from-video', {
    video_url: uploadedUrl, frame_limit: 6, frames: [5, 3, 5, 1], generate_turnaround: false,
  });
  assert.equal(deduped.status, 201);
  const dedupedBody = (await deduped.json()) as any;
  assert.deepEqual(dedupedBody.kept, [1, 3, 5]);
  assert.equal(dedupedBody.sheet.columns, 3);

  // 空选择、非整数、越界都在模型调用前拒绝。
  const callsBeforeInvalid = chat.calls.length;
  for (const frames of [[], [0], [1.5], [13]]) {
    const invalid = await post('/api/character-profiles/from-video', { video_url: uploadedUrl, frame_limit: 6, frames, generate_turnaround: false });
    assert.equal(invalid.status, 400, JSON.stringify({ frames, body: await invalid.clone().json() }));
    assert.equal(((await invalid.json()) as any).error.code, 'CHARACTER_VIDEO_FRAMES_INVALID');
  }
  const outOfRange = await post('/api/character-profiles/from-video', { video_url: uploadedUrl, frame_limit: 4, frames: [5], generate_turnaround: false });
  assert.equal(outOfRange.status, 409);
  assert.equal(((await outOfRange.json()) as any).error.code, 'CHARACTER_VIDEO_FRAMES_OUT_OF_RANGE');
  assert.equal(chat.calls.length, callsBeforeInvalid, '帧号不合法时不得先花一次模型调用');
});

test('视频转人物原型：按手选时间点重抽关键帧建档，只取用户点、非法时间在调用模型前拦下', { skip: ffmpegReady ? false : 'ffmpeg is not installed' }, async (t) => {
  const harness = await startHarness([draft({ keep: [2, 4] }), draft({ keep: [1] })]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, chat } = harness;
  const clip = await fs.readFile(path.join(mediaDir, 'clip.mp4'));
  const uploaded = await fetch(`${baseUrl}/api/vchat/uploads`, { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: clip });
  const uploadedUrl = ((await uploaded.json()) as { url: string }).url;
  const post = (route: string, body: unknown) => fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const created = await post('/api/character-profiles/from-video', {
    video_url: uploadedUrl, frame_times: [3.5, 1.25, 3.5], generate_turnaround: false,
  });
  assert.equal(created.status, 201, JSON.stringify(await created.clone().json()));
  const body = (await created.json()) as any;
  assert.equal(body.frames, 2, '重复时间点去重后只抽两帧');
  assert.deepEqual(body.kept, [1, 2], '用户点选的全部关键帧都进参考图，不采用模型 keep');
  assert.equal(body.sheet.columns, 2);
  assert.equal(body.sheet.rows, 1);
  assert.equal(body.sheet.width, 640);
  assert.equal(body.sheet.height, 240);
  assert.equal(await imageSize(path.join(mediaDir, body.profile.imageUrl.slice('/media/'.length))), '640,240');
  assert.equal(chat.calls.length, 1);
  assert.equal(chat.calls[0].images.length, 2, '模型只看到用户选的这两帧');
  assert.deepEqual(await fs.readdir(path.join(mediaDir, 'character-video')).catch(() => []), []);

  const single = await post('/api/character-profiles/from-video', {
    video_url: uploadedUrl, frame_times: [4.25], generate_turnaround: false,
  });
  assert.equal(single.status, 201, JSON.stringify(await single.clone().json()));
  const singleBody = (await single.json()) as any;
  assert.equal(singleBody.frames, 1, '只选一个时间点时不补首尾帧');
  assert.deepEqual(singleBody.kept, [1]);
  assert.equal(singleBody.sheet.columns, 1);
  assert.equal(singleBody.sheet.width, 320);
  assert.equal(chat.calls.length, 2);
  assert.equal(chat.calls[1].images.length, 1);

  const callsBeforeInvalid = chat.calls.length;
  for (const frameTimes of [[], [-0.1], [1.25, 'abc'], [null], Array.from({ length: 13 }, (_, index) => index)]) {
    const invalid = await post('/api/character-profiles/from-video', { video_url: uploadedUrl, frame_times: frameTimes, generate_turnaround: false });
    assert.equal(invalid.status, 400, JSON.stringify({ frameTimes, body: await invalid.clone().json() }));
    assert.equal(((await invalid.json()) as any).error.code, 'CHARACTER_VIDEO_FRAME_TIMES_INVALID');
  }
  const conflict = await post('/api/character-profiles/from-video', { video_url: uploadedUrl, frames: [1], frame_times: [1], generate_turnaround: false });
  assert.equal(conflict.status, 400);
  assert.equal(((await conflict.json()) as any).error.code, 'CHARACTER_VIDEO_FRAME_SOURCE_CONFLICT');
  assert.equal(chat.calls.length, callsBeforeInvalid, '时间点不合法时不得先花一次模型调用');
});

test('图片转人物：原图交给分析模型并落盘、动物也能建档、无主体不建档、三视图失败保留原型', { skip: ffmpegReady ? false : 'ffmpeg is not installed' }, async (t) => {
  const imageDraft = JSON.stringify({ has_subject: true, name: 'Mira', description: '成年人物，短发、深色外套，面部清晰。', notes: '眼睛颜色看不清。' });
  // 旧提示词/旧模型仍会回 has_person：必须继续认，不能让老返回突然全拒。
  const legacyAbsent = JSON.stringify({ has_person: false, notes: '图中没有人物。' });
  const noSubject = JSON.stringify({ has_subject: false, notes: '这张图里没有任何可辨认的主体。' });
  const animalDraft = JSON.stringify({ has_subject: true, name: '橘猫', description: '白橘相间的成年猫，短毛圆脸、绿眼睛，画面里趴着不动。', notes: '品种属于推断。' });
  const legacyPersonDraft = JSON.stringify({ has_person: true, name: 'Kai', description: '旧提示词返回的人物描述。' });
  const genericDraft = JSON.stringify({ has_subject: true, name: '年轻女性', description: '成年人物，短发、深色外套。' });
  const singleCharacterDraft = JSON.stringify({ has_subject: true, name: '岚', description: '成年人物，短发、深色外套。' });
  const harness = await startHarness([imageDraft, legacyAbsent, noSubject, 'not JSON', animalDraft, legacyPersonDraft, imageDraft, imageDraft, noSubject, 'not JSON', genericDraft, genericDraft, singleCharacterDraft]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, dbPath, chat } = harness;
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=', 'base64');
  const image = `data:image/png;base64,${bytes.toString('base64')}`;
  const post = (body: unknown) => fetch(`${baseUrl}/api/character-profiles/from-image`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const listed = async () => ((await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any).items as any[];
  for (const body of [{}, { image_url: 'https://example.com/person.png' }, { image_url: 'data:image/png;base64,aGVsbG8=' }, { image_url: `data:image/png;base64,${Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64')}` }]) {
    assert.equal((await post(body)).status, 400);
  }
  assert.equal(chat.calls.length, 0, '非法图片在模型调用前拦下');
  const response = await post({ image_url: image });
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  const created = await response.json() as any;
  // 名字不由模型起：模型返回的「Mira」被忽略，填的是本地姓名库的随机名。
  assert.ok(isLocalRandomName(created.profile.name, 'Mira'), `名字应来自本地随机库，实际：${created.profile.name}`);
  assert.equal(created.profile.audioUrl, undefined);
  assert.equal(created.generationId, null);
  assert.equal(created.turnaround_error, null);
  assert.match(created.profile.imageUrl, /^\/media\/characters\/[a-f0-9]{64}\.png$/);
  assert.deepEqual(await fs.readFile(path.join(mediaDir, created.profile.imageUrl.slice('/media/'.length))), bytes);
  assert.deepEqual(chat.calls[0].images, [image], '模型必须收到原图字节');
  assert.match(chat.calls[0].system, /不要凭外貌推断/);
  assert.match(chat.calls[0].system, /动物/, '提示词必须允许动物等非人主体');
  assert.match(chat.calls[0].system, /"has_subject"/);
  assert.equal(chat.imageBodies.length, 0, '默认仅分析建档，不调用生图');
  assert.equal((await listed()).length, 1);
  // 旧字段 has_person:false 仍然按「没有主体」处理，错误码统一为 NO_SUBJECT。
  const absent = await post({ image_url: image });
  assert.equal(absent.status, 422);
  assert.equal((await absent.json() as any).error.code, 'CHARACTER_IMAGE_NO_SUBJECT');
  const empty = await post({ image_url: image });
  assert.equal(empty.status, 422);
  const emptyBody = (await empty.json()) as any;
  assert.equal(emptyBody.error.code, 'CHARACTER_IMAGE_NO_SUBJECT');
  assert.match(emptyBody.error.message, /没有任何可辨认的主体/);
  const invalid = await post({ image_url: image });
  assert.equal(invalid.status, 502);
  assert.equal((await invalid.json() as any).error.code, 'CHARACTER_IMAGE_OUTPUT_INVALID');
  assert.equal((await listed()).length, 1, '分析失败不能留下空角色');
  // 动物同样可以建档：描述原样入库，名字同样来自本地库（不再用模型给的「橘猫」当名字）。
  const animal = await post({ image_url: image });
  assert.equal(animal.status, 201, JSON.stringify(await animal.clone().json()));
  const animalBody = (await animal.json()) as any;
  assert.ok(isLocalRandomName(animalBody.profile.name, '橘猫'), `名字应来自本地随机库，实际：${animalBody.profile.name}`);
  assert.match(animalBody.profile.description, /白橘相间/);
  assert.equal((await listed()).length, 2, '动物原型必须真的建出来');
  // 旧提示词回 has_person:true 也必须照常建档，不能因为换了字段名就拒收。
  const legacy = await post({ image_url: image });
  assert.equal(legacy.status, 201);
  assert.ok(isLocalRandomName(((await legacy.json()) as any).profile.name, 'Kai'), '旧字段同样拿到本地随机名');
  const partial = await post({ image_url: image, name: '自定义人物', generate_turnaround: true, engine: 'gpt-image-2.5-flare' });
  assert.equal(partial.status, 201, JSON.stringify(await partial.clone().json()));
  const result = await partial.json() as any;
  assert.equal(result.profile.name, '自定义人物');
  assert.equal(typeof result.generationId, 'number', '三视图应提交为独立生成记录');
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const generation = await (await fetch(`${baseUrl}/api/generations/${result.generationId}`)).json() as any;
    if (generation.status === 'failed') break;
    assert.ok(attempt < 99, 'mock 三视图请求未收尾');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(result.profile.imageUrl, created.profile.imageUrl);
  const saved = await listed();
  assert.equal(saved.length, 4, '三视图失败仍保留已经建档的角色');
  assert.equal(saved.find(item => item.id === result.profile.id)?.imageUrl, created.profile.imageUrl);
  assert.equal(chat.imageBodies.length, 1);
  assert.ok(chat.imageBodies[0].includes(bytes), '三视图使用上传原图的实际字节');
  // 建档（含三视图）不属于画廊内容：记录在库里，但列表看不到。
  const gallery = (await (await fetch(`${baseUrl}/api/generations`)).json()) as any;
  assert.equal(gallery.pagination.total, 0, '人物库建档与三视图不许进入画廊');
  assert.ok((await countGenerations(dbPath)) >= 1, '记录仍保留在库里');
  assert.equal((await fetch(`${baseUrl}/api/generations/${result.generationId}`)).status, 200);

  // 重新识别只返回分析结果，不新建/更新人物，不触发生图或视频任务。
  const profilesBefore = await listed();
  const generationsBefore = await countGenerations(dbPath);
  const callsBefore = chat.calls.length;
  const analyze = (body: unknown) => fetch(`${baseUrl}/api/character-profiles/analyze-image`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await analyze({})).status, 400);
  assert.equal(chat.calls.length, callsBefore);
  const analyzed = await analyze({ image_url: created.profile.imageUrl, generate_turnaround: true });
  assert.equal(analyzed.status, 200, JSON.stringify(await analyzed.clone().json()));
  // 库里已有 Mira，模型也返回了 Mira：名字不由模型起，服务端从本地姓名库随机取一个没用过的。
  const analyzedName = ((await analyzed.json()) as any).name as string;
  assert.ok(analyzedName && analyzedName !== 'Mira' && !/^Mira( \d+)?$/.test(analyzedName), `重新识别应换成本地随机名，实际：${analyzedName}`);
  assert.equal(chat.calls.at(-1)?.images.length, 1, '本地参考图也必须实际发送给模型');
  assert.match(chat.calls.at(-1)!.system, /成年人物的乳房形态/);
  const noSubjectAnalysis = await analyze({ image_url: image });
  assert.equal(noSubjectAnalysis.status, 422);
  assert.equal((await noSubjectAnalysis.json() as any).error.code, 'CHARACTER_IMAGE_NO_SUBJECT');
  const invalidAnalysis = await analyze({ image_url: image });
  assert.equal(invalidAnalysis.status, 502);
  assert.equal((await invalidAnalysis.json() as any).error.code, 'CHARACTER_IMAGE_OUTPUT_INVALID');
  assert.deepEqual(await listed(), profilesBefore, '成功或失败的识别均不改动现有人物');
  assert.equal(await countGenerations(dbPath), generationsBefore);
  assert.equal(chat.imageBodies.length, 1, '仅原建档流程曾提交一次三视图');
  // 模型用性别标签当名字不再报错：名字根本不从模型取，建档照常成功且拿到本地随机名。
  const generic = await post({ image_url: image });
  assert.equal(generic.status, 201, JSON.stringify(await generic.clone().json()));
  const genericName = ((await generic.json()) as any).profile.name as string;
  assert.ok(genericName && genericName !== '年轻女性', `性别标签不能成为名字，实际：${genericName}`);
  assert.equal((await listed()).length, profilesBefore.length + 1);
  const customName = await post({ image_url: image, name: 'Sol' });
  assert.equal(customName.status, 201);
  assert.equal(((await customName.json()) as any).profile.name, 'Sol', '用户填写的名称优先于本地随机名');
  const singleCharacter = await post({ image_url: image });
  assert.equal(singleCharacter.status, 201);
  const randomName = ((await singleCharacter.json()) as any).profile.name as string;
  assert.ok(randomName && randomName !== '岚' && !/ \d+$/.test(randomName), `模型返回的单字名应被忽略并换成随机名，实际：${randomName}`);
});

/**
 * 多选建档：同一角色一次选多张图。三件事必须真的发生：
 * 1. 每张图都按顺序交给分析模型（不是只发第一张）；
 * 2. 参考图是拼好的多视角图，而不是随手留第一张；
 * 3. 超过上限或混入非法图时，在花钱调用模型之前失败。
 */
test('图片多选建档：多张图一起分析，各自存成独立参考图', { skip: ffmpegReady ? false : 'ffmpeg is not installed' }, async (t) => {
  const answer = JSON.stringify({ has_subject: true, name: '岚', description: '成年人物，短发、深色外套。', notes: '' });
  const harness = await startHarness([answer]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, chat } = harness;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-character-multi-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const makeImage = async (name: string, color: string, size: string) => {
    const file = path.join(directory, name);
    await execFileAsync(
      ffmpegBinary(),
      ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=${size}`, '-frames:v', '1', '-y', file],
      { timeout: 30_000, windowsHide: true },
    );
    return `data:image/png;base64,${(await fs.readFile(file)).toString('base64')}`;
  };
  // 三张不同尺寸/比例的图：分析时各自缩进 768x1024 单元格，库里保留原图。
  const images = [
    await makeImage('a.png', 'red', '320x240'),
    await makeImage('b.png', 'blue', '240x320'),
    await makeImage('c.png', 'green', '300x300'),
  ];
  const post = (body: unknown) => fetch(`${baseUrl}/api/character-profiles/from-image`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  const tooMany = await post({ image_urls: Array.from({ length: 7 }, () => images[0]) });
  assert.equal(tooMany.status, 400);
  assert.equal(((await tooMany.json()) as any).error.code, 'CHARACTER_IMAGE_TOO_MANY');
  const mixed = await post({ image_urls: [images[0], 'https://example.com/person.png'] });
  assert.equal(mixed.status, 400);
  assert.equal(chat.calls.length, 0, '非法输入不得先花一次模型调用');

  const response = await post({ image_urls: images });
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  const created = await response.json() as any;
  assert.ok(isLocalRandomName(created.profile.name, '岚'), `名字应来自本地随机库，实际：${created.profile.name}`);
  assert.equal(created.imageCount, 3);
  // 每张原图各自入库：不再拼成一张网格，第 1 张是主视角。
  assert.equal(created.profile.imageUrls.length, 3);
  assert.equal(created.profile.imageUrl, created.profile.imageUrls[0]);
  assert.match(created.profile.imageUrl, /^\/media\/characters\/[a-f0-9]{64}\.png$/);
  const firstPath = path.join(mediaDir, created.profile.imageUrls[0].slice('/media/'.length));
  assert.equal(await imageSize(firstPath), '320,240', '参考图按原分辨率保存，不缩进单元格');
  assert.equal(await imageSize(path.join(mediaDir, created.profile.imageUrls[2].slice('/media/'.length))), '300,300');
  assert.equal(chat.calls.length, 1);
  assert.equal(chat.calls[0].images.length, 3, '三张图都要交给分析模型');
  assert.ok(chat.calls[0].images.every((url) => url.startsWith('data:image/jpeg;base64,')), '分析用规范化后的单元格，不把几十 MB 原图塞进一次请求');
  assert.match(chat.calls[0].system, /3 张同一角色的参考图片/);
  assert.match(chat.calls[0].system, /以第 1 张图片的主体为基准/);
  const listed = (await (await fetch(`${baseUrl}/api/character-profiles`)).json()) as any;
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].imageUrl, created.profile.imageUrl);
  assert.deepEqual(listed.items[0].imageUrls, created.profile.imageUrls);

  // 同一张图重复提交只算一次，不会在参考图里拼出两格一样的视角。
  const duplicate = await post({ image_urls: [images[0], images[0]] });
  assert.equal(duplicate.status, 201, JSON.stringify(await duplicate.clone().json()));
  const duplicateBody = await duplicate.json() as any;
  assert.equal(duplicateBody.imageCount, 1);
  assert.match(duplicateBody.profile.imageUrl, /\.png$/, '去重后只剩一张，仍保留原图格式');
});

/**
Naomi“Naomi Clarke”」，
 * 分不清谁是谁）。
 */
test('自动起名避开人物库里已有的名字，仍撞车时加后缀而不是存重名', { skip: ffmpegReady ? false : 'ffmpeg is not installed' }, async (t) => {
  const harness = await startHarness([draft(), draft()]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, chat } = harness;
  const clip = await fs.readFile(path.join(mediaDir, 'clip.mp4'));
  const uploaded = await fetch(`${baseUrl}/api/vchat/uploads`, {
    method: 'POST', headers: { 'content-type': 'video/mp4' }, body: clip,
  });
  assert.equal(uploaded.status, 201);
  const videoUrl = ((await uploaded.json()) as { url: string }).url;
  const create = () => fetch(`${baseUrl}/api/character-profiles/from-video`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ video_url: videoUrl, frame_limit: 4, generate_turnaround: false }),
  });

  const first = await create();
  assert.equal(first.status, 201, JSON.stringify(await first.clone().json()));
  const firstName = ((await first.json()) as any).profile.name as string;
  assert.ok(isLocalRandomName(firstName, 'Naomi Clarke'), `名字应来自本地随机库，实际：${firstName}`);
  assert.doesNotMatch(chat.calls[0].system, /已有人物库名字|创作角色名|必须起一个简短名字/, '提示词里不再有起名要求与排除清单');

  // 同一段视频再建一次档：模型仍旧给「Naomi Clarke」，第二次仍从本地库取名，且与第一次不同、不加数字后缀。
  const second = await create();
  assert.equal(second.status, 201, JSON.stringify(await second.clone().json()));
  const secondName = ((await second.json()) as any).profile.name as string;
  assert.ok(isLocalRandomName(secondName, 'Naomi Clarke') && secondName !== firstName, `第二次应换一个本地随机名，实际：${secondName}`);
  assert.doesNotMatch(chat.calls[1].system, /已有人物库名字/, '提示词里不再有名字排除清单');
  assert.equal(chat.calls.length, 2);
});

test('头肩框校验：非法值不生成参考，轻微越界可收回画面内', () => {
  assert.deepEqual(parseHeadShoulderCrop([0.2, 0.01, 0.6, 0.34]), { x: 0.2, y: 0.01, w: 0.6, h: 0.34 });
  assert.deepEqual(parseHeadShoulderCrop([-0.01, 0.01, 0.6, 0.34]), { x: 0, y: 0.01, w: 0.6, h: 0.34 });
  for (const invalid of [null, [], [0, 0, 1, 1], [null, 0, 0.5, 0.4], ['0', 0, 0.5, 0.4], [0, 0, NaN, 0.4], [0, 0, 0.01, 0.4], [2, 0, 0.5, 0.4]]) {
    assert.equal(parseHeadShoulderCrop(invalid), null);
  }
});

test('抽帧拼图：网格、补白与尺寸校验', { skip: ffmpegReady ? false : 'ffmpeg is not installed' }, async () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((count) => contactSheetColumns(count)), [1, 2, 3, 2, 3, 3]);

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-sheet-'));
  try {
    const colors = ['red', 'green', 'blue', 'yellow', 'magenta'];
    const files: string[] = [];
    for (const [index, color] of colors.entries()) {
      const file = path.join(directory, `f${index + 1}.png`);
      await execFileAsync(
        ffmpegBinary(),
        ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=40x30`, '-frames:v', '1', '-y', file],
        { timeout: 30_000, windowsHide: true },
      );
      files.push(file);
    }

    // 5 帧排 3 列：第二行只有 2 帧，缺的那格补白而不是重复某一帧。
    const sheet = await composeContactSheet({ files, outputFile: path.join(directory, 'sheet.png') });
    assert.equal(sheet.columns, 3);
    assert.equal(sheet.rows, 2);
    assert.equal(sheet.width, 120);
    assert.equal(sheet.height, 60);
    assert.equal(sheet.blankCells, 1);
    assert.equal(await imageSize(path.join(directory, 'sheet.png')), '120,60');

    // 6 帧刚好排满，不需要补白。
    const full = await composeContactSheet({ files: files.concat([files[0]]), outputFile: path.join(directory, 'full.png') });
    assert.equal(full.blankCells, 0);
    assert.equal(full.width, 120);
    assert.equal(full.height, 60);

    // 最后一行只剩一格时仍应正确补白（4 帧强制排 3 列）。
    const partial = await composeContactSheet({ files: files.slice(0, 4), columns: 3, outputFile: path.join(directory, 'partial.png') });
    assert.equal(partial.blankCells, 2);
    assert.equal(await imageSize(path.join(directory, 'partial.png')), '120,60');

    const cropped = await composeContactSheet({ files, crop: { x: 0.25, y: 0, w: 0.5, h: 0.5 }, outputFile: path.join(directory, 'crop.png') });
    assert.equal(cropped.width, 60);
    assert.equal(cropped.height, 32);
    assert.equal(await imageSize(path.join(directory, 'crop.png')), '60,32');

    // 尺寸不一致的帧拼出来会错位：必须报错而不是拼一张歪图。
    const other = path.join(directory, 'other.png');
    await execFileAsync(
      ffmpegBinary(),
      ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=64x30', '-frames:v', '1', '-y', other],
      { timeout: 30_000, windowsHide: true },
    );
    await assert.rejects(
      () => composeContactSheet({ files: [files[0], other], outputFile: path.join(directory, 'bad.png') }),
      (error: Error & { code?: string }) => error.code === 'CONTACT_SHEET_FRAME_SIZE_MISMATCH',
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('断网打断视频轮询后，任务页的「重新检查任务进程」能接回原任务而不是重新生成', { skip: ffmpegReady ? false : 'ffmpeg is not installed', timeout: 240_000 }, async t => {
  const plan = JSON.stringify({ language: 'Japanese', dialogue: 'こんにちは。' });
  const selection = JSON.stringify({ identity_consistent: true, labels: 'c c c f f f s s s b b b', notes: '四段视角依次出现' });
  const harness = await startHarness([plan, selection]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, chat } = harness;
  const output = path.join(mediaDir, 'four-shot.mp4');
  await execFileAsync(ffmpegBinary(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x280:rate=4:duration=15', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', output], { timeout: 30_000 });
  chat.setVideoPayload(await fs.readFile(output));
  const imageFile = path.join(mediaDir, 'reference.png');
  await execFileAsync(ffmpegBinary(), ['-y', '-i', output, '-frames:v', '1', imageFile], { timeout: 15_000 });
  const image = `data:image/png;base64,${(await fs.readFile(imageFile)).toString('base64')}`;
  const post = async (route: string, body: unknown, key = crypto.randomUUID()) => {
    const response = await fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
    const value = await response.json() as any;
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  };
  const provider = await post('/api/providers', { name: '断网复查 fixture', baseUrl: harness.upstreamUrl, apiKey: 'test-only-key' });
  assert.equal((await fetch(`${baseUrl}/api/settings/bindings/video`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId: provider.id, modelId: 'minimax_h3_zm_u24' }) })).status, 200);
  const finish = async (id: number, expected = 'completed') => {
    let latest: unknown;
    for (let attempt = 0; attempt < 700; attempt++) {
      const row = await (await fetch(`${baseUrl}/api/generations/${id}`)).json() as any;
      latest = { status: row.status, error: row.error_message, assets: row.assets.map((asset: any) => ({ kind: asset.kind, status: asset.status, phase: asset.phase })) };
      if (row.status === 'completed' || row.status === 'failed') {
        assert.equal(row.status, expected, row.error_message || ''); return row;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`断网复查用例超时：${JSON.stringify(latest)}`);
  };
  const profile = await post('/api/character-profiles', { name: '复查任务验收', description: '成年女性，日语母语，英文语言标记为 [Japanese]。', imageUrl: image });
  // 提交后本地每一次查询结果都断连：真实断网时就是这个形态——上游在跑，本地把任务标成失败。
  chat.setResultFailures(10_000);
  const started = await post(`/api/character-profiles/${profile.id}/turnaround`, { engine: VIDEO_TURNAROUND_ENGINE });
  const failed = await finish(started.generationId, 'failed');
  assert.match(failed.error_message, /ECONNRESET|无法连接上游|socket/i);
  assert.equal(chat.videoCreates.length, 1, '断网只打断查询，不能重复提交视频');

  // 任务页必须明确给出「重新检查任务进程」，而不是把用户挡在禁用的续跑按钮前。
  // 记录级失败可能先于后处理协程落库，等它退出 active 才是用户真正看到的稳定状态。
  let task: any;
  for (let attempt = 0; attempt < 300; attempt++) {
    task = await (await fetch(`${baseUrl}/api/character-video-tasks/${started.generationId}`)).json();
    if (task.status === 'failed' && !task.active) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(task.status, 'failed');
  assert.equal(task.active, false, JSON.stringify(task));
  assert.equal(task.stage, 'generating');
  assert.equal(task.canRecheck, true, JSON.stringify(task));
  assert.equal(task.canResume, false);
  assert.match(task.recheckReason, /任务号/);
  assert.match(task.resumeReason, /重新检查任务进程/);

  // 网络恢复：复查只问一次上游，然后由原任务继续下载和处理。
  chat.setResultFailures(0);
  const rechecked = await post(`/api/character-profiles/${profile.id}/turnaround/${started.generationId}/recheck`, {});
  assert.equal(rechecked.generationId, started.generationId);
  assert.ok(['pending', 'completed-upstream'].includes(rechecked.state), rechecked.state);
  assert.match(rechecked.message, /不会重复生成/);
  const completed = await finish(started.generationId);
  assert.equal(JSON.parse(completed.meta_json).character_video_stage, 'completed');
  assert.equal(chat.videoCreates.length, 1, '复查必须复用原任务号，不能提交第二次视频生成');
  const after = await (await fetch(`${baseUrl}/api/character-video-tasks/${started.generationId}`)).json() as any;
  assert.equal(after.status, 'completed');
  assert.equal(after.canRecheck, false);
  // 复查不是万能钥匙：别的人物的任务号不能借来用。
  assert.equal((await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround/999999/recheck`, { method: 'POST' })).status, 404);
});

test('全黑视频不调用选帧 Chat；「重新生成视频」在原任务号上重跑并替换旧素材', { skip: ffmpegReady ? false : 'ffmpeg is not installed', timeout: 180_000 }, async t => {
  const plan = JSON.stringify({ language: 'Chinese', dialogue: '你好。' });
  const selection = JSON.stringify({ identity_consistent: true, labels: 'c c c f f f s s s b b b', quality: 'best good good good good good good good good good good good', notes: '四段视角依次出现' });
  const harness = await startHarness([plan, plan, selection]);
  t.after(() => harness.cleanup());
  const { baseUrl, mediaDir, dbPath, chat } = harness;
  const black = path.join(mediaDir, 'black.mp4');
  await execFileAsync(ffmpegBinary(), ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x280:rate=4:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', black], { timeout: 30_000 });
  const output = path.join(mediaDir, 'four-shot.mp4');
  await execFileAsync(ffmpegBinary(), ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x280:rate=4:duration=15', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', output], { timeout: 30_000 });
  chat.setVideoPayload(await fs.readFile(black));
  const imageFile = path.join(mediaDir, 'reference.png');
  await execFileAsync(ffmpegBinary(), ['-y', '-i', output, '-frames:v', '1', imageFile], { timeout: 15_000 });
  const image = `data:image/png;base64,${(await fs.readFile(imageFile)).toString('base64')}`;
  const post = async (route: string, body: unknown, key = crypto.randomUUID()) => {
    const response = await fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
    const value = await response.json() as any;
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  };
  const provider = await post('/api/providers', { name: '黑视频验收 fixture', baseUrl: harness.upstreamUrl, apiKey: 'test-only-key' });
  assert.equal((await fetch(`${baseUrl}/api/settings/bindings/video`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId: provider.id, modelId: 'minimax_h3_zm_u24' }) })).status, 200);
  const finish = async (id: number, expected: 'completed' | 'failed') => {
    let latest: unknown;
    for (let attempt = 0; attempt < 700; attempt++) {
      const row = await (await fetch(`${baseUrl}/api/generations/${id}`)).json() as any;
      latest = { status: row.status, error: row.error_message, meta: JSON.parse(row.meta_json || '{}').character_video_stage };
      if (row.status === 'completed' || row.status === 'failed') {
        assert.equal(row.status, expected, row.error_message || '');
        return row;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`视频三视图任务超时：${JSON.stringify(latest)}`);
  };
  const profile = await post('/api/character-profiles', { name: '黑视频验收', description: '成年女性，中文母语。', imageUrl: image });
  const started = await post(`/api/character-profiles/${profile.id}/turnaround`, { engine: VIDEO_TURNAROUND_ENGINE });
  const generationId = started.generationId;
  const failed = await finish(generationId, 'failed');
  assert.match(failed.error_message, /纯黑/);
  assert.equal(JSON.parse(failed.meta_json).character_video_black, true);
  const task = await (await fetch(`${baseUrl}/api/character-video-tasks/${generationId}`)).json() as any;
  assert.equal(task.errorCode, 'CHARACTER_VIDEO_BLACK');
  assert.equal(task.engine, VIDEO_TURNAROUND_ENGINE);
  assert.equal(task.videoBlack, true);
  assert.equal(task.canResume, false, '黑视频不再提供续跑选帧');
  assert.match(task.resumeReason, /纯黑/);
  assert.equal(task.canRecheck, false);
  assert.equal(task.canRegenerate, true);
  assert.match(task.regenerateReason, /新的上游费用/);
  assert.match(task.regenerateReason, /任务编号不变/);
  assert.equal(chat.calls.length, 1, '全黑视频必须在调用选帧 Chat 之前判定，不能再花分析费用');
  assert.equal(chat.videoCreates.length, 1);
  assert.ok(task.assets.some((asset: any) => asset.kind === 'video' && asset.url), '失败后原视频仍保留供查看');
  assert.ok(task.assets.some((asset: any) => asset.role === 'candidate_frame_1' && asset.url), '失败后候选帧仍保留供查看');
  const oldAssets = task.assets as any[];
  const oldVideo = oldAssets.find(asset => asset.kind === 'video');
  const oldVideoRow = failed.assets.find((asset: any) => asset.kind === 'video');
  const oldVideoFile = path.join(mediaDir, oldVideoRow.local_path);

  // 任务页「重新生成视频」：在同一个任务号上换一段新视频重跑，不新增任务。
  chat.setVideoPayload(await fs.readFile(output));
  const regenerated = await post(`/api/character-profiles/${profile.id}/turnaround/${generationId}/regenerate`, {});
  assert.equal(regenerated.generationId, generationId, '重新生成必须复用原来的任务号');
  const completed = await finish(generationId, 'completed');
  const completedMeta = JSON.parse(completed.meta_json);
  assert.equal(completedMeta.character_video_stage, 'completed');
  assert.equal(completedMeta.character_attach_ok, 1, '重新生成得到的拼图必须真的回填人物资料');
  assert.notEqual(completedMeta.character_video_black, true, '旧的黑视频标记不能留到新结果');
  assert.equal(completedMeta.character_video_error, null);
  assert.equal(completedMeta.character_video_last_error, null);
  assert.ok(completedMeta.character_video_selection_answer, '新视频必须重新选帧，不能沿用旧答案');
  assert.equal(chat.videoCreates.length, 2, '重新生成只提交一次新的上游视频');
  assert.equal(chat.calls.length, 3, '重新生成会重新规划台词并给新视频选帧一次');
  assert.equal((String(chat.videoCreates[1].prompt).match(/\[Shot /g) || []).length, 4, '沿用原任务引擎的提示词');
  assert.equal(await countGenerations(dbPath), 1, '原地重新生成不能新增 generation 记录');
  const taskList = await (await fetch(`${baseUrl}/api/character-video-tasks?q=${encodeURIComponent(profile.name)}`)).json() as any;
  assert.deepEqual(taskList.items.map((item: any) => item.id), [generationId], '任务列表里仍只有原来的任务号');
  assert.equal(taskList.summary.failed, 0, '重新生成成功后不应留下一个需处理任务');
  const doneTask = await (await fetch(`${baseUrl}/api/character-video-tasks/${generationId}`)).json() as any;
  assert.equal(doneTask.status, 'completed');
  assert.equal(doneTask.videoBlack, false);
  assert.equal(doneTask.error, null);
  assert.equal(doneTask.lastError, null);
  assert.equal(doneTask.canRegenerate, false);
  const videoAssets = doneTask.assets.filter((asset: any) => asset.kind === 'video');
  assert.deepEqual(videoAssets.map((asset: any) => asset.id), [oldVideo.id], '视频素材行原地复用，不新增版本');
  const newVideoRow = completed.assets.find((asset: any) => asset.kind === 'video');
  assert.notEqual(newVideoRow.local_path, oldVideoRow.local_path, '新下载的视频替换了旧黑视频');
  await assert.rejects(fs.access(oldVideoFile), '旧黑视频文件应被清理');
  assert.equal(doneTask.assets.filter((asset: any) => asset.role?.startsWith('candidate_frame_')).length, 12, '候选帧只有新视频的 12 张，不能与旧的叠加');
  assert.equal(doneTask.assets.filter((asset: any) => asset.role === 'four_view_sheet').length, 1);
  assert.equal(doneTask.assets.filter((asset: any) => asset.kind === 'audio').length, 2);
  const newAssetIds = new Set(doneTask.assets.map((asset: any) => asset.id));
  assert.ok(oldAssets.filter(asset => asset.id !== oldVideo.id).every(asset => !newAssetIds.has(asset.id)), '上次尝试的候选帧、选定帧、拼图与音轨不能残留');
  const again = await fetch(`${baseUrl}/api/character-profiles/${profile.id}/turnaround/${generationId}/regenerate`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() }, body: '{}' });
  assert.equal(again.status, 409, '已完成的任务不能重复重新生成');
  assert.equal(chat.videoCreates.length, 2);
});
