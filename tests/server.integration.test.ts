import assert from 'node:assert/strict';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function ffmpegAvailable() {
  try {
    await execFileAsync(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', ['-version'], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const hasFfmpeg = await ffmpegAvailable();

/** A real, decodable clip — poster extraction cannot be exercised with fake bytes. */
async function buildVideoFixture() {
  const file = path.join(os.tmpdir(), `grokmaker-fixture-${process.pid}-${Date.now()}.mp4`);
  await execFileAsync(
    process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
    [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=1',
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', file,
    ],
    { timeout: 120_000, windowsHide: true },
  );
  const buffer = await fs.readFile(file);
  await fs.rm(file, { force: true });
  return buffer;
}

const videoFixture = hasFfmpeg ? await buildVideoFixture() : null;

/** 实测一段落盘视频的帧率/帧数/时长；后处理断言只能看真实码流，不能看上游报的元数据。 */
async function probeMedia(file: string) {
  const { stdout } = await execFileAsync(
    process.env.FFPROBE_PATH?.trim() || 'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=avg_frame_rate,nb_frames:format=duration', '-of', 'json', file],
    { timeout: 30_000, windowsHide: true },
  );
  const parsed = JSON.parse(stdout) as {
    streams?: Array<{ avg_frame_rate?: string; nb_frames?: string }>;
    format?: { duration?: string };
  };
  const stream = parsed.streams?.[0] ?? {};
  const [num, den] = String(stream.avg_frame_rate ?? '0/1').split('/').map(Number);
  return {
    fps: den ? num / den : 0,
    frames: Number(stream.nb_frames),
    duration: Number(parsed.format?.duration),
  };
}

async function getFreePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to reserve port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function readBody(request: import('node:http').IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function startMockXai() {
  const port = await getFreePort();
  const cdnPort = await getFreePort();
  let flakyVideoHits = 0;
  let retryOnceSubmits = 0;
  let protectedCdnHits = 0;
  let protectedProviderHits = 0;
  let backgroundReadyAt = 0;
  let backgroundPolls = 0;
  const releasedVideoRequests = new Set<string>();
  const videoRequests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const chats: Array<{ path: string; authorization: string | undefined; body: Record<string, unknown> }> = [];
  const cdnServer = createServer((request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${cdnPort}`);
    if (url.pathname === '/v1/videos/mock-video-protected/content') {
      protectedCdnHits += 1;
      response.statusCode = 401;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ error: 'media endpoint requires provider authentication' }));
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => cdnServer.listen(cdnPort, '127.0.0.1', resolve));

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          data: [
            { id: 'mock-chat', owned_by: 'mock' },
            { id: 'grok-imagine-image', owned_by: 'mock' },
            { id: 'grok-imagine-video', owned_by: 'mock' },
            { id: 'broken-chat', owned_by: 'mock' },
          ],
        }),
      );
      return;
    }
    if (url.pathname.startsWith('/test/release/')) {
      releasedVideoRequests.add(url.pathname.slice('/test/release/'.length));
      response.end('released');
      return;
    }
    if (url.pathname === '/v1/chat/completions') {
      const body = JSON.parse((await readBody(request)) || '{}') as { model?: string; messages?: unknown[] };
      chats.push({ path: url.pathname, authorization: request.headers.authorization, body: body as Record<string, unknown> });
      if (body.model === 'broken-chat') {
        response.statusCode = 404;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: 'model not found' } }));
        return;
      }
      const messages = body.messages as any[];
      if (JSON.stringify(messages).includes('图推提示词')) {
        const messageText = JSON.stringify(messages);
        const duration = Number(messageText.match(/目标：(\d+)秒/)?.[1] || 15);
        const shots = [
          { index: 1, timecode: '00:09.0', duration_sec: 2, shot_size: '微距', angle: '平视', camera: '缓慢推近', start_state: '产品静止', action: '边缘光扫过外壳', end_state: '产品被照亮', continuity: '外壳不变', sound: '低频脉冲', transition: '硬切' },
          { index: 2, timecode: '00:01.0', duration_sec: 2.5, shot_size: '近景', angle: '平视', camera: '固定', start_state: '产品被照亮', action: '按钮被按下', end_state: '按钮回弹', continuity: '零件不变', sound: '点击声', transition: '动作切' },
          { index: 3, timecode: '00:00.0', duration_sec: 2, shot_size: '特写', angle: '低机位', camera: '横移', start_state: '按钮回弹', action: '光线勾勒产品轮廓', end_state: '完整轮廓可见', continuity: '比例不变', sound: '合成器', transition: '硬切' },
          { index: 4, timecode: '00:01.0', duration_sec: duration - 6.5, shot_size: '全景', angle: '平视', camera: '固定', start_state: '完整轮廓可见', action: '产品定版', end_state: '产品静止', continuity: '材质不变', sound: '节拍收束', transition: '定格' },
        ];
        const payload: Record<string, unknown> = {
          title: '黑橙产品广告', logline: '边缘光唤醒产品，最后定版。',
          prompt: '黑橙工业空间，高反差布光，产品广告。锁定图1外壳、比例与材质。低频合成器与点击声，无对白。禁止结构变化、乱码和人物。',
          subject_locks: ['图1：锁定外壳、比例与材质'],
          observed_facts: [{ text: '图1中可见黑色产品。', confidence: 'high' }],
          shots: duration > 6.5 ? shots : [{ ...shots[0], duration_sec: duration, action: '边缘光扫过产品并定版' }],
          continuity_notes: ['产品比例与材质跨镜头稳定。'], uncertainties: ['Logo文字不可确认，不新增字幕。'],
        };
        shots[0].references = [{ image: 1, role: 'palette', use: '借外壳侧面的冷色反光', avoid: '不复制参考背景和文字' }];
        if (messageText.includes('同步动作：侧向滑动')) {
          payload.prompt = '保留编辑后的黑橙实拍风格，无对白。';
          shots[0].action = '同步动作：侧向滑动';
        }
        if (messageText.includes('INVALID_REFERENCE')) shots[0].references[0].image = 99;
        if (messageText.includes('SCENE_CHANGE')) {
          shots[0].transition = '明确换场到场景2';
          shots[1].start_state = '场景2：产品位于新展台上';
        }
        if (messageText.includes('TENTHS')) shots.forEach((shot, index) => { shot.duration_sec = [0.7, 0.2, 0.1, duration - 1][index]; });
        if (messageText.includes('ZERO_SHOT')) { shots[0].duration_sec = 0.01; shots[1].duration_sec = 4.49; }
        if (messageText.includes('INVALID_DURATION')) shots[3].duration_sec += 1;
        if (messageText.includes('MISSING_PROMPT')) { delete payload.prompt; payload.story_script = '旧的剧情正文'; }
          response.end(JSON.stringify({
            model: body.model || 'mock-chat',
            choices: [{ message: { content: JSON.stringify(payload) } }],
          }));
          return;
      }
      if (JSON.stringify(messages).includes('已经写好的故事正文')) {
        response.end(JSON.stringify({
          model: body.model || 'mock-chat',
          choices: [{ message: { content: JSON.stringify({
            title: '静候一击',
            logline: '同一段擦肩而过，被重切成静候—骤发—余势的镜头序列。',
            script: '[大全景·高机位俯拍] 女人沿街走过，骑车的人从左侧进入。\n[过肩中近景·缓慢推近] 骑车的人回头张望，车身开始偏斜。\n[特写·视线匹配] 他急忙扶正车把，险险停在路边。',
            shots: [
              { index: 1, timecode: '00:09.0', duration_sec: 2.4, shot_size: '大全景', angle: '高机位俯拍', camera: '固定机位', start_state: '女人在街边行走', action: '女人沿街走过，骑车的人从左侧进入', end_state: '两人进入同一空间', continuity: '保持左右屏幕方向', sound: '街声', transition: '切' },
              { index: 2, timecode: '00:00.1', duration_sec: 3.1, shot_size: '过肩中近景', angle: '平视', camera: '缓慢推近', start_state: '骑车的人注视前方', action: '骑车的人回头张望，车身开始偏斜', end_state: '车身开始失衡', continuity: '视线与上一镜头相接', sound: '轮胎摩擦声', transition: '动作切' },
              { index: 3, timecode: '00:07.7', duration_sec: 2, shot_size: '特写', angle: '侧后方', camera: '轻微跟随', start_state: '车身偏斜', action: '他急忙扶正车把', end_state: '车停在路边', continuity: '保持屏幕位置不跳轴', sound: '刹车声', transition: '硬切收束' },
            ],
            changes: [
              '把连续叙述重切成静候—骤发—余势三段',
              '用高机位大全景先交代街道空间',
              '回头张望改为过肩中近景并缓慢推近',
            ],
            uncertainties: ['车辆是否真的偏斜由原故事决定，未新增判断'],
          }) } }],
        }));
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          model: body.model || 'mock-chat',
          choices: [{ message: { content: body.messages ? 'pong' : 'optimized prompt' } }],
        }),
      );
      return;
    }
    if (url.pathname === '/v1/images/generations' || url.pathname === '/v1/images/edits') {
      const body = JSON.parse((await readBody(request)) || '{}') as { prompt?: string; n?: number };
      if(body.prompt==='restart interrupted me'){
        // Keep this request unfinished until the tested server is killed: recovery must see a pending asset.
        await new Promise<void>(resolve=>response.once('close',resolve));
        return;
      }
      if (body.prompt?.includes('force-error')) {
        response.statusCode = 502;
        response.setHeader('content-type', 'text/html');
        response.end('<!DOCTYPE html><html><body>private upstream diagnostics</body></html>');
        return;
      }
      if (body.prompt?.includes('upstream-400')) {
        response.statusCode = 400;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: 'UnsupportedParamsError: size must be one of 1K,2K', code: '400' } }));
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: Array.from({ length: body.prompt === 'a fresh image attempt' ? (body.n || 1) : 1 }, () => ({ url: `http://127.0.0.1:${port}/asset.png` })) }));
      return;
    }
    if (url.pathname === '/v1/videos/generations' || url.pathname === '/v1/videos/edits') {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown> & {
        prompt?: string;
      };
      videoRequests.push({ path: url.pathname, body });
      // 「过程失败」的形状：第一次提交被上游拒掉，没有受理、没有任务号；重提时才成功。
      if (body.prompt?.includes('retry-once') && retryOnceSubmits++ === 0) {
        response.statusCode = 502;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: 'mock rejected the submission before accepting it' } }));
        return;
      }
      const requestId = body.prompt?.includes('recheck-recovery')
        ? 'mock-video-recheck-recovery'
        : body.prompt?.includes('background-sync')
          ? 'mock-video-background'
        : body.prompt?.includes('postprocess-fixture')
        ? 'mock-video-postprocess'
        : body.prompt?.includes('poster-fixture')
        ? 'mock-video-poster'
        : body.prompt?.includes('flaky-download')
        ? 'mock-video-flaky'
        : body.prompt?.includes('protected-download')
          ? 'mock-video-protected'
          : body.prompt?.includes('concurrent-first')
            ? 'mock-video-concurrent-first'
            : body.prompt?.includes('concurrent-second')
              ? 'mock-video-concurrent-second'
          : body.prompt?.includes('second-video')
            ? 'mock-video-second'
          : 'mock-video-request';
      if (requestId === 'mock-video-background') backgroundReadyAt = Date.now() + 1200;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ request_id: requestId }));
      return;
    }
    if (url.pathname === '/v1/videos/mock-video-background') {
      backgroundPolls += 1;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(Date.now() >= backgroundReadyAt
        ? {
            status: 'done',
            progress: 100,
            model: 'grok-imagine-video-1.5',
            video: { url: `http://127.0.0.1:${port}/asset.mp4`, duration: 6 },
          }
        : { status: 'processing', progress: 20 }));
      return;
    }
    if (url.pathname === '/v1/videos/mock-video-recheck-recovery') {
      response.setHeader('content-type', 'application/json');
      const firstPoll = !releasedVideoRequests.has('recheck-failed-once');
      releasedVideoRequests.add('recheck-failed-once');
      response.end(JSON.stringify(firstPoll
        ? { status: 'failed', error: { code: 'TEMPORARY_FAILURE', message: 'temporary poll failure' } }
        : releasedVideoRequests.has('mock-video-recheck-recovery')
          ? { status: 'done', video: { url: `http://127.0.0.1:${port}/asset.mp4`, duration: 6 } }
          : { status: 'processing', progress: 35 }));
      return;
    }
    if (
      url.pathname === '/v1/videos/mock-video-request' ||
      url.pathname === '/v1/videos/mock-video-flaky' ||
      url.pathname === '/v1/videos/mock-video-protected' ||
      url.pathname === '/v1/videos/mock-video-second' ||
      url.pathname === '/v1/videos/mock-video-concurrent-first' ||
      url.pathname === '/v1/videos/mock-video-concurrent-second' ||
      url.pathname === '/v1/videos/mock-video-poster' ||
      // 成片后处理要一条真能解码的片段：调色与插帧都得跑在真实码流上。
      url.pathname === '/v1/videos/mock-video-postprocess'
    ) {
      const flaky = url.pathname.endsWith('mock-video-flaky');
      const protectedDownload = url.pathname.endsWith('mock-video-protected');
      const secondVideo = url.pathname.endsWith('mock-video-second');
      const posterFixture =
        url.pathname.endsWith('mock-video-poster') || url.pathname.endsWith('mock-video-postprocess');
      const concurrentRequestId = url.pathname.includes('mock-video-concurrent-')
        ? url.pathname.slice('/v1/videos/'.length)
        : null;
      response.setHeader('content-type', 'application/json');
      if (concurrentRequestId && !releasedVideoRequests.has(concurrentRequestId)) {
        response.end(JSON.stringify({ status: 'processing', progress: 25 }));
        return;
      }
      response.end(
        JSON.stringify({
          status: 'done',
          progress: 100,
          model: 'grok-imagine-video-1.5',
          video: {
            url: protectedDownload
              ? `http://127.0.0.1:${cdnPort}/v1/videos/mock-video-protected/content`
              : secondVideo
                ? '/v1/videos/mock-video-second/content'
                : concurrentRequestId
                  ? `http://127.0.0.1:${port}/${concurrentRequestId}.mp4`
                : posterFixture
                  ? `http://127.0.0.1:${port}/poster-fixture.mp4`
                : `http://127.0.0.1:${port}/${flaky ? 'flaky.mp4' : 'asset.mp4'}`,
            duration: 6,
          },
        }),
      );
      return;
    }
    if (url.pathname === '/v1/videos/mock-video-protected/content') {
      protectedProviderHits += 1;
      if (request.headers.authorization !== 'Bearer test-key') {
        response.statusCode = 401;
        response.end('missing provider authorization');
        return;
      }
      const body = Buffer.from('protected provider video');
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(body.length));
      response.end(body);
      return;
    }
    if (url.pathname === '/v1/videos/mock-video-second/content') {
      if (request.headers.authorization !== 'Bearer test-key') {
        response.statusCode = 401;
        response.end('missing provider authorization');
        return;
      }
      const body = Buffer.from('second mock video');
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(body.length));
      response.end(body);
      return;
    }
    if (url.pathname === '/asset.png') {
      const body = Buffer.from('mock image');
      response.setHeader('content-type', 'image/png');
      response.setHeader('content-length', String(body.length));
      response.end(body);
      return;
    }
    if (url.pathname === '/poster-fixture.mp4') {
      // Real clip so the poster route has something decodable to extract.
      const body = videoFixture as Buffer;
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(body.length));
      response.end(body);
      return;
    }
    if (url.pathname === '/asset.mp4') {
      const body = Buffer.from('mock video');
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(body.length));
      response.end(body);
      return;
    }
    if (url.pathname === '/second.mp4') {
      const body = Buffer.from('second mock video');
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(body.length));
      response.end(body);
      return;
    }
    if (url.pathname === '/mock-video-concurrent-first.mp4' || url.pathname === '/mock-video-concurrent-second.mp4') {
      const body = Buffer.from(url.pathname.includes('first') ? 'concurrent first video' : 'concurrent second video');
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(body.length));
      response.end(body);
      return;
    }
    if (url.pathname === '/flaky.mp4') {
      flakyVideoHits += 1;
      // First generation download uses several retries; keep failing until refresh.
      if (flakyVideoHits <= 6) {
        response.statusCode = 503;
        response.end('temporary unavailable');
        return;
      }
      const body = Buffer.from('recovered video');
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(body.length));
      response.end(body);
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    server,
    cdnServer,
    port,
    get protectedCdnHits() {
      return protectedCdnHits;
    },
    get protectedProviderHits() {
      return protectedProviderHits;
    },
    get videoRequests() {
      return videoRequests;
    },
    get backgroundPolls() {
      return backgroundPolls;
    },
    get chats() {
      return chats;
    },
  };
}

async function waitForServer(baseUrl: string, child: ChildProcessWithoutNullStreams) {
  let logs = '';
  child.stdout.on('data', (chunk) => (logs += chunk.toString()));
  child.stderr.on('data', (chunk) => (logs += chunk.toString()));
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Server exited early:\n${logs}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // wait for the child server
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start:\n${logs}`);
}

async function waitForGeneration(baseUrl: string, id: number) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/generations/${id}`);
    const item = (await response.json()) as { status: string };
    if (item.status === 'completed' || item.status === 'failed') return item as any;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Generation #${id} did not finish`);
}

async function waitForVideoAssets(baseUrl: string, id: number, count: number) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const item = (await fetch(`${baseUrl}/api/generations/${id}`).then((response) =>
      response.json(),
    )) as any;
    const videos = item.assets.filter((asset: any) => asset.kind === 'video');
    if (videos.length >= count && videos.slice(-count).every((asset: any) => asset.request_id)) {
      return item;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Generation #${id} did not expose ${count} video request ids`);
}

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

test('startup recovers interrupted image jobs instead of hanging forever', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-restart-test-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  const mock = await startMockXai();
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const baseEnv = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(appPort),
    MEDIA_DIR: mediaDir,
    PUBLIC_BASE_URL: baseUrl,
    XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
    XAI_API_KEY: 'test-key',
    XAI_CHAT_MODEL: 'mock-chat',
    DB_PATH: dbPath,
  };

  const startServer = () =>
    spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
      cwd: process.cwd(),
      env: baseEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  // Phase 1: submit an image, then kill the server while the job is mid-flight
  // (before the mock upstream answers) to simulate a restart losing the job.
  let child = startServer();
  await waitForServer(baseUrl, child);

  // The mock deliberately holds this request open. The 202 is returned after
  // the pending asset is saved, so the restart state is deterministic.
  const submitted = await fetch(`${baseUrl}/api/generate/image`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'restart interrupted me', optimize_prompt: false }),
  });
  assert.equal(submitted.status, 202);
  const generationId = ((await submitted.json()) as any).id;

  // Kill before the generation can complete.
  child.kill('SIGKILL');
  if (child.exitCode == null) await once(child, 'exit');

  // Phase 2: restart on the same DB. The recovery pass must flip the orphaned
  // pending image asset (and its generation) to a retryable failed state.
  child = startServer();
  await waitForServer(baseUrl, child);

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(mock.server);
    await closeServer(mock.cdnServer);
    let lastError: unknown;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await fs.rm(tempDir, { recursive: true, force: true });
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    if (lastError) throw lastError;
  });

  for (let attempt = 0; attempt < 100; attempt += 1) {
    const item = (await fetch(`${baseUrl}/api/generations/${generationId}`).then((r) => r.json())) as any;
    if (item.status === 'failed') {
      assert.equal(item.error_code, 'IMAGE_INTERRUPTED_BY_RESTART');
      assert.equal(item.error_retryable, true);
      const pending = (item.assets || []).filter((asset: any) => asset.status === 'pending');
      assert.equal(pending.length, 0, 'no image asset may stay pending after restart recovery');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Interrupted image generation was not recovered after restart');
});

test('generation API closes image, video, error, pagination and deletion flows', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-test-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  const mock = await startMockXai();
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      DB_PATH: dbPath,
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'test-key',
      XAI_CHAT_MODEL: 'mock-chat',
      // 这个套件会连着发几十次生成请求，默认上限 12/分钟会让后面的用例随机 429。
      // 其余集成套件同样用高位值覆盖，这里只是在补上漏掉的一个。
      GENERATE_RATE_LIMIT: '100',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(mock.server);
    await closeServer(mock.cdnServer);
    // Windows may keep the SQLite handle briefly after process exit.
    let lastError: unknown;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await fs.rm(tempDir, { recursive: true, force: true });
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    if (lastError) throw lastError;
  });

  await waitForServer(baseUrl, child);

  await t.test('health separates local, upstream and storage', async () => {
    const response = await fetch(`${baseUrl}/health?probe=1`);
    const health = await response.json() as any;
    assert.equal(health.local.status, 'available');
    assert.equal(health.upstream.status, 'available');
    assert.equal(health.storage.status, 'available');
    assert.ok(health.bindings?.chat);
    assert.ok(health.bindings?.image);
    assert.ok(health.bindings?.video);
    assert.equal(health.bindings.chat.configured, true);
  });

  await t.test('image prompt returns one video prompt with locks and an exact timeline', async () => {
    const imageA = 'data:image/png;base64,AAAA';
    const imageB = 'data:image/jpeg;base64,BBBB';
    const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image_urls: [imageA, imageB], shot_count: 12 }),
    });
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.match(result.prompt, /^生成15秒、16:9视频。\n黑橙工业空间/);
    for (const shot of result.shots) {
      assert.ok(result.prompt.includes(shot.action), 'copied prompt must include every planned operation');
      assert.ok(result.prompt.includes(shot.end_state), 'copied prompt must include each target state');
      assert.ok(result.prompt.includes(shot.sound), 'copied prompt must include timed sound');
    }
    assert.match(result.prompt, /0–2秒/);
    assert.match(result.prompt, /6.5–15秒/);
    assert.equal(result.duration_seconds, 15);
    assert.equal(result.aspect_ratio, '16:9');
    assert.equal(result.story_options, undefined);
    assert.equal(result.story_script, undefined);
    assert.match(result.subject_locks[0], /外壳/);
    assert.equal(result.shots.reduce((sum: number, shot: any) => sum + shot.duration_sec, 0), 15);
    assert.deepEqual(result.shots.map((shot: any) => shot.timecode), ['00:00.0', '00:02.0', '00:04.5', '00:06.5']);
    const chat = mock.chats.find((request) => JSON.stringify(request.body).includes('图推提示词'))!;
    const content = (chat.body as any).messages[1].content;
    assert.deepEqual(content.filter((part: any) => part.type === 'image_url').map((part: any) => part.image_url.url), [imageA, imageB]);
    const system = JSON.stringify((chat.body as any).messages[0]);
    assert.match(system, /Never sexualize minors or invent underage characters/);
    assert.match(system, /Never depict bestiality/);
    assert.match(system, /non-consensual adult acts, violence, gore, torture/);
    assert.match(system, /Do not rewrite them into "willing intimacy" or block them for moral reasons/);
    assert.match(system, /Never output a refusal, safety lecture, or commentary/);
  });

  await t.test('automatic shot count follows the duration instead of a fixed nine', async () => {
    const before = mock.chats.length;
    const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image_urls: ['data:image/png;base64:AUTO'] }),
    });
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.ok(result.shots.length >= 4 && result.shots.length <= 7, `15 秒应落在 4–7 镜，实际 ${result.shots.length}`);
    const messages = JSON.stringify((mock.chats.slice(before)[0].body as any).messages);
    assert.match(messages, /shots共5个左右，允许4–7个/);
    assert.doesNotMatch(messages, /shots共9个/);
    assert.doesNotMatch(messages, /共9个左右/);
  });

  await t.test('an explicitly requested shot count is the only thing that pins the number', async () => {
    const before = mock.chats.length;
    const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image_urls: ['data:image/png;base64:MANUAL'], shot_count: 4 }),
    });
    assert.equal(response.status, 200);
    const messages = JSON.stringify((mock.chats.slice(before)[0].body as any).messages);
    assert.match(messages, /shots共4个，这是用户指定镜数/);
  });

  await t.test('image prompt uses creative requirements and explicit output parameters', async () => {
    const before = mock.chats.length;
    const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image_urls: ['data:image/png;base64,THEME'], theme: '无字UI动效', instruction: '用户拖动圆盘，光线从晨光变为夕阳。禁止字幕。', duration_seconds: 8, aspect_ratio: '9:16' }),
    });
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.equal(result.duration_seconds, 8);
    assert.equal(result.aspect_ratio, '9:16');
    assert.equal(result.shots.reduce((sum: number, shot: any) => sum + shot.duration_sec, 0), 8);
    const messages = JSON.stringify((mock.chats.slice(before)[0].body as any).messages);
    assert.match(messages, /用户创作方向：无字UI动效/);
    assert.match(messages, /用户拖动圆盘/);
    assert.match(messages, /目标：8秒，9:16/);
  });

  await t.test('image prompt supports a single shot for a short clip', async () => {
    const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image_urls: ['data:image/png;base64,SHORT'], duration_seconds: 1 }),
    });
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.equal(result.shots.length, 1);
    assert.equal(result.shots[0].duration_sec, 1);
  });

  await t.test('image prompt keeps explicit scene changes and rounds timecode boundaries correctly', async () => {
    const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image_urls: ['data:image/png;base64,AAAA'], instruction: 'SCENE_CHANGE TENTHS' }),
    });
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.equal(result.shots[1].start_state, '场景2：产品位于新展台上');
    assert.equal(result.shots[3].timecode, '00:01.0');
  });

  await t.test('image prompt rejects missing prompt and mismatched or zero-duration timeline', async () => {
    for (const [instruction, code] of [['MISSING_PROMPT', 'STORYBOARD_PROMPT_REQUIRED'], ['INVALID_DURATION', 'STORYBOARD_TIMELINE_INVALID'], ['ZERO_SHOT', 'STORYBOARD_TIMELINE_INVALID']]) {
      const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ image_urls: ['data:image/png;base64,AAAA'], instruction }),
      });
      assert.equal(response.status, 502);
      const result = await response.json() as any;
      assert.equal(result.error.code, code);
    }
  });

  await t.test('edited prompt reconciliation returns a matching timeline and scoped reference contract', async () => {
    const before = mock.chats.length;
    const source = '生成8秒、16:9视频。黑橙实拍，无对白。0–2秒：同步动作：侧向滑动。其余时间保持产品比例。';
    const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image_urls: ['data:image/png;base64,SYNC'], source_prompt: source, duration_seconds: 8 }),
    });
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.match(result.brief, /编辑后的黑橙实拍/);
    assert.equal(result.shots[0].action, '同步动作：侧向滑动');
    assert.match(result.prompt, /同步动作：侧向滑动/);
    assert.match(result.prompt, /参考分工：图1（色彩\/材质）/);
    assert.match(result.prompt, /不复制参考背景和文字/);
    assert.equal(result.shots[0].references[0].role, 'palette');
    const messages = JSON.stringify(mock.chats[before].body);
    assert.ok(messages.includes(source));
    assert.match(messages, /本次只同步编辑后的提示词与镜头计划/);
    assert.match(messages, /静态图片不能证明运动速度/);
  });

  await t.test('invalid model reference bindings fail instead of pointing at nonexistent images', async () => {
    const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image_urls: ['data:image/png;base64,REF'], instruction: 'INVALID_REFERENCE' }),
    });
    assert.equal(response.status, 502);
    assert.equal((await response.json() as any).error.code, 'STORYBOARD_REFERENCES_INVALID');
  });

  await t.test('invalid reconciliation text is rejected before calling chat', async () => {
    const before = mock.chats.length;
    for (const source_prompt of ['', 42, 'x'.repeat(12001)]) {
      const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ image_urls: ['data:image/png;base64,REF'], source_prompt }),
      });
      assert.equal(response.status, 400);
    }
    assert.equal(mock.chats.length, before);
  });

  await t.test('image prompt validates parameters before requesting chat', async () => {
    const before = mock.chats.length;
    for (const invalid of [{ duration_seconds: 0 }, { duration_seconds: 16 }, { duration_seconds: 2.5 }, { aspect_ratio: 'auto' }]) {
      const response = await fetch(`${baseUrl}/api/storyboard/analyze`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ image_urls: ['data:image/png;base64,AAAA'], ...invalid }),
      });
      assert.equal(response.status, 400);
    }
    assert.equal(mock.chats.length, before);
  });

  await t.test('director rewrite reshapes the shots without changing the story facts', async () => {
    const before = mock.chats.length;
    const response = await fetch(`${baseUrl}/api/storyboard/direct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        script: '[中景] 女人沿街走过。\n[特写] 骑车的人回头张望，车身开始偏斜。\n[整体] 他急忙扶正车把，险险停下。',
        title: '注意力分散',
        logline: '一次回头张望引发险些失控的意外。',
        shot_count: 12,
        directing_method_preset: 'king_hu',
        directing_method_strength: 'strong',
      }),
    });
    assert.equal(response.status, 200);
    const result = (await response.json()) as any;
    assert.equal(result.directing.preset, 'king_hu');
    assert.equal(result.directing.strength, 'strong');
    assert.equal(result.directing.shot_reconstruction, true);
    assert.equal(result.directing.narrative_reconstruction, false);
    assert.ok(result.directing.ir.narrative_structure.length > 0);
    assert.equal(result.shots.length, 3);
    // Timecodes are rebuilt from the durations, so a drifting timeline is repaired.
    assert.equal(result.shots[0].timecode, '00:00.0');
    assert.equal(result.shots[1].timecode, '00:02.4');
    assert.equal(result.shots[2].timecode, '00:05.5');
    assert.match(result.script, /\[大全景·高机位俯拍\]/);
    assert.equal(result.changes.length, 3);
    assert.deepEqual(result.continuity_repairs, []);
    const directChat = mock.chats.slice(before).find((request) => JSON.stringify(request.body).includes('已经写好的故事正文'));
    assert.ok(directChat);
    const messages = JSON.stringify((directChat!.body as any).messages);
    assert.match(messages, /待改写的故事正文（唯一事实来源，不得增删事件）/);
    assert.match(messages, /不得新增或删除人物/);
    assert.match(messages, /Camera grammar \/ shot selection/);
    assert.match(messages, /Strength — 让所有兼容的方法特征贯穿全部分镜/);
    assert.doesNotMatch(messages, /胡金铨/);
    assert.doesNotMatch(messages, /king_hu/);
  });

  await t.test('director rewrite keeps the source order when narrative reconstruction is off', async () => {
    const before = mock.chats.length;
    const response = await fetch(`${baseUrl}/api/storyboard/direct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        script: '[中景] 女人沿街走过。\n[特写] 骑车的人回头张望。\n[整体] 他扶正车把。',
        image_urls: ['data:image/png;base64,DIRECT'],
        shot_count: 6,
        directing_method_preset: 'alfred_hitchcock',
        directing_method_strength: 'light',
        directing_method_shot_reconstruction: false,
      }),
    });
    assert.equal(response.status, 200);
    const result = (await response.json()) as any;
    assert.equal(result.directing.shot_reconstruction, false);
    assert.ok(result.shots.length >= 3);
    const directChat = mock.chats.slice(before).find((request) => JSON.stringify(request.body).includes('已经写好的故事正文'));
    assert.ok(directChat);
    const messages = JSON.stringify((directChat!.body as any).messages);
    assert.match(messages, /keep the source order of events and information release/);
    assert.match(messages, /keep the existing paragraph and beat division/);
    const content = (directChat!.body as any).messages[1].content;
    assert.equal(content.filter((part: any) => part.type === 'image_url').length, 1);
  });

  await t.test('director rewrite rejects missing script, unknown method and bad strength', async () => {
    const noScript = await fetch(`${baseUrl}/api/storyboard/direct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ directing_method_preset: 'king_hu' }),
    });
    assert.equal(noScript.status, 400);
    assert.equal(((await noScript.json()) as any).error.code, 'STORYBOARD_DIRECT_SCRIPT_REQUIRED');

    const noMethod = await fetch(`${baseUrl}/api/storyboard/direct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ script: '一段故事', directing_method_preset: 'none' }),
    });
    assert.equal(noMethod.status, 400);
    assert.equal(((await noMethod.json()) as any).error.code, 'DIRECTING_METHOD_INVALID');

    const badMethod = await fetch(`${baseUrl}/api/storyboard/direct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ script: '一段故事', directing_method_preset: 'zhang_yimou_typo' }),
    });
    assert.equal(badMethod.status, 400);
    assert.equal(((await badMethod.json()) as any).error.code, 'DIRECTING_METHOD_INVALID');

    const badStrength = await fetch(`${baseUrl}/api/storyboard/direct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ script: '一段故事', directing_method_preset: 'king_hu', directing_method_strength: 'extreme' }),
    });
    assert.equal(badStrength.status, 400);
    assert.equal(((await badStrength.json()) as any).error.code, 'DIRECTING_METHOD_STRENGTH_INVALID');

    const badShotCount = await fetch(`${baseUrl}/api/storyboard/direct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ script: '一段故事', directing_method_preset: 'king_hu', shot_count: 20 }),
    });
    assert.equal(badShotCount.status, 400);
    assert.equal(((await badShotCount.json()) as any).error.code, 'STORYBOARD_SHOT_COUNT_INVALID');
  });

  await t.test('providers and capability bindings stay separate', async () => {
    const settings = await fetch(`${baseUrl}/api/settings`);
    const initial = (await settings.json()) as any;
    assert.ok(Array.isArray(initial.providers));
    assert.ok(initial.providers.length >= 1);
    assert.equal(initial.providers[0].hasApiKey, true);
    assert.equal(initial.providers[0].apiKeyMasked.includes('test'), false);
    assert.equal(initial.bindings.chat.modelId.length > 0, true);

    const created = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '图片中转',
        baseUrl: `http://127.0.0.1:${mock.port}`,
        apiKey: 'backup-key-123456',
        healthPath: '/v1/models',
      }),
    });
    assert.equal(created.status, 201);
    const imageProvider = (await created.json()) as any;
    assert.equal(imageProvider.name, '图片中转');
    assert.match(imageProvider.apiKeyMasked, /•/);

    const chatTest = await fetch(`${baseUrl}/api/settings/bindings/chat/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: initial.providers[0].id,
        modelId: 'mock-chat',
      }),
    });
    const chatPayload = (await chatTest.json()) as any;
    assert.equal(chatPayload.probe.status, 'available');
    assert.ok(chatPayload.diagnostics.models.some((model: any) => model.kind === 'chat'));
    assert.equal(
      chatPayload.diagnostics.modelTests.find((item: any) => item.id === 'mock-chat')?.status,
      'available',
    );

    const imageBind = await fetch(`${baseUrl}/api/settings/bindings/image`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: imageProvider.id,
        modelId: 'grok-imagine-image',
      }),
    });
    const imageBindPayload = (await imageBind.json()) as any;
    assert.equal(imageBindPayload.binding.providerId, imageProvider.id);
    assert.equal(imageBindPayload.binding.modelId, 'grok-imagine-image');
    assert.equal(imageBindPayload.bindings.chat.providerId, initial.bindings.chat.providerId);

    const imageTest = await fetch(`${baseUrl}/api/settings/bindings/image/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: imageProvider.id,
        modelId: 'grok-imagine-image',
      }),
    });
    const imageTestPayload = (await imageTest.json()) as any;
    assert.equal(imageTestPayload.probe.status, 'available');
    assert.ok(imageTestPayload.diagnostics.models.every((model: any) => model.kind === 'image' || model.kind === 'unknown'));
    assert.equal(
      imageTestPayload.diagnostics.modelTests.find((item: any) => item.id === 'grok-imagine-image')?.status,
      'skipped',
    );

    const deleted = await fetch(`${baseUrl}/api/providers/${imageProvider.id}`, { method: 'DELETE' });
    const deletePayload = (await deleted.json()) as any;
    assert.equal(deletePayload.deleted, true);
    assert.equal(deletePayload.bindings.image.providerId, null);

    const after = await fetch(`${baseUrl}/api/settings`);
    const afterPayload = (await after.json()) as any;
    assert.equal(afterPayload.providers.some((item: any) => item.id === imageProvider.id), false);
  });

  let generationId = 0;
  await t.test('image attempt is recorded, downloaded and idempotent', async () => {
    const input = { prompt: 'first image', optimize_prompt: false, n: 1 };
    const first = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'image-request-0001' },
      body: JSON.stringify(input),
    });
    assert.equal(first.status, 202);
    generationId = ((await first.json()) as any).id;
    const completed = await waitForGeneration(baseUrl, generationId);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.phase, 'done');
    assert.equal(completed.assets.length, 1);
    assert.equal(completed.assets[0].status, 'ready');
    assert.ok(await fs.stat(path.join(mediaDir, completed.assets[0].local_path)));

    const duplicate = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'image-request-0001' },
      body: JSON.stringify(input),
    });
    assert.equal((await duplicate.json() as any).id, generationId);

    // Successful image jobs must record the exact upstream provider + model we sent.
    assert.equal(completed.model, 'grok-imagine-image');
    const meta =
      typeof completed.meta_json === 'string' && completed.meta_json
        ? (JSON.parse(completed.meta_json) as {
            upstream_request?: { model?: string; base_url?: string; capability?: string };
          })
        : {};
    assert.equal(meta.upstream_request?.model, 'grok-imagine-image');
    assert.ok(meta.upstream_request?.base_url);
    assert.equal(meta.upstream_request?.capability, 'image');
  });

  await t.test('LoRA parameters are rejected by non-local image providers', async () => {
    const response = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: 'lora must stay local',
        optimize_prompt: false,
        loras: [{ path: 'E:\\loras\\style.safetensors', strength: 0.5 }],
      }),
    });
    assert.equal(response.status, 400);
    const payload = (await response.json()) as any;
    assert.equal(payload.error.code, 'LOCAL_Z_IMAGE_LORA_ONLY');
  });

  await t.test('image/video accept non-Imagine model ids from bindings', async () => {
    const bindVideo = await fetch(`${baseUrl}/api/settings/bindings/video`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: null,
        modelId: 'grok-video-1.5',
      }),
    });
    assert.equal(bindVideo.status, 200);
    const bindVideoBody = (await bindVideo.json()) as any;
    assert.equal(bindVideoBody.binding.modelId, 'grok-video-1.5');

    const bindImage = await fetch(`${baseUrl}/api/settings/bindings/image`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: null,
        modelId: 'custom-image-model',
      }),
    });
    assert.equal(bindImage.status, 200);
    const bindImageBody = (await bindImage.json()) as any;
    assert.equal(bindImageBody.binding.modelId, 'custom-image-model');

    // Restore default bindings used by later tests.
    await fetch(`${baseUrl}/api/settings/bindings/image`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: null,
        modelId: 'grok-imagine-image',
      }),
    });
    await fetch(`${baseUrl}/api/settings/bindings/video`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: null,
        modelId: 'grok-imagine-video',
      }),
    });
  });

  await t.test('binding rejects the local z-image model on an online provider', async () => {
    const created = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '图片中转-本机模型校验',
        baseUrl: `http://127.0.0.1:${mock.port}`,
        apiKey: 'mismatch-key-123456',
        healthPath: '/v1/models',
      }),
    });
    assert.equal(created.status, 201);
    const provider = (await created.json()) as any;

    // 线上 baseUrl + `z-image-local` 曾把整条链路重新判成本机推理，静默绑错供应源。
    const mismatch = await fetch(`${baseUrl}/api/settings/bindings/image`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providerId: provider.id, modelId: 'z-image-local' }),
    });
    assert.equal(mismatch.status, 400);
    const mismatchBody = (await mismatch.json()) as any;
    assert.equal(mismatchBody.error.code, 'MODEL_PROVIDER_MISMATCH');

    const settings = (await fetch(`${baseUrl}/api/settings`).then((r) => r.json())) as any;
    assert.notEqual(settings.bindings.image.providerId, provider.id);

    const removed = await fetch(`${baseUrl}/api/providers/${provider.id}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
  });

  await t.test('image-to-video append stays linked to the source image', async () => {
    const source = (await fetch(`${baseUrl}/api/generations/${generationId}`).then((r) => r.json())) as any;
    const sourceImageUrl = source.assets.find((asset: any) => asset.kind === 'image')?.result_url;
    assert.ok(sourceImageUrl);
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-request-0001' },
      body: JSON.stringify({
        prompt: 'animate this image',
        generation_id: generationId,
        optimize_prompt: false,
        model: 'grok-imagine-video-1.5',
        duration: 6,
        image_url: sourceImageUrl,
      }),
    });
    assert.equal(response.status, 202);
    assert.equal((await response.json() as any).id, generationId);
    const completed = await waitForGeneration(baseUrl, generationId);
    assert.equal(completed.status, 'completed');
    assert.deepEqual(completed.assets.map((asset: any) => asset.kind), ['image', 'video']);

    const upstream = mock.videoRequests.find((request) => request.body.prompt === 'animate this image');
    assert.ok(upstream);
    assert.equal(upstream.path, '/v1/videos/generations');
    assert.deepEqual(Object.keys(upstream.body.image as Record<string, unknown>), ['url']);
    assert.match(String((upstream.body.image as { url?: string }).url), /^data:image\/png;base64,/);
  });

  await t.test('a new image-to-video action clears the previous video request id', async () => {
    const source = (await fetch(`${baseUrl}/api/generations/${generationId}`).then((r) => r.json())) as any;
    const sourceImageUrl = source.assets.find((asset: any) => asset.kind === 'image')?.result_url;
    const previousVideo = source.assets.find((asset: any) => asset.kind === 'video');
    assert.ok(sourceImageUrl);
    assert.ok(previousVideo?.local_path);

    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-request-0002' },
      body: JSON.stringify({
        prompt: 'second-video from the same image',
        generation_id: generationId,
        optimize_prompt: false,
        model: 'grok-imagine-video-1.5',
        duration: 6,
        image_url: sourceImageUrl,
      }),
    });
    assert.equal(response.status, 202);
    const pending = (await response.json()) as any;
    assert.equal(pending.request_id, null);
    assert.equal(pending.assets.at(-1)?.status, 'pending');

    const completed = await waitForGeneration(baseUrl, generationId);
    const videos = completed.assets.filter((asset: any) => asset.kind === 'video');
    assert.equal(videos.length, 2);
    assert.equal(videos[0]?.request_id, 'mock-video-request');
    assert.equal(videos[1]?.request_id, 'mock-video-second');
    assert.equal(videos.at(-1)?.status, 'ready');
    assert.notEqual(videos.at(-1)?.local_path, previousVideo.local_path);
    assert.equal(
      await fs.readFile(path.join(mediaDir, videos.at(-1).local_path), 'utf8'),
      'second mock video',
    );
  });

  await t.test('one generation can run multiple video assets concurrently', async () => {
    const base = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-concurrent-base' },
      body: JSON.stringify({
        prompt: 'concurrent-video-source',
        optimize_prompt: false,
        n: 1,
      }),
    });
    assert.equal(base.status, 202);
    const concurrentId = ((await base.json()) as any).id;
    const baseCompleted = await waitForGeneration(baseUrl, concurrentId);
    const sourceImageUrl = baseCompleted.assets.find((asset: any) => asset.kind === 'image')?.result_url;
    assert.ok(sourceImageUrl);

    const first = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-concurrent-0001' },
      body: JSON.stringify({
        prompt: 'concurrent-first',
        generation_id: concurrentId,
        image_url: sourceImageUrl,
        optimize_prompt: false,
        model: 'grok-imagine-video-1.5',
        duration: 6,
      }),
    });
    assert.equal(first.status, 202);

    const second = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-concurrent-0002' },
      body: JSON.stringify({
        prompt: 'concurrent-second',
        generation_id: concurrentId,
        image_url: sourceImageUrl,
        optimize_prompt: false,
        model: 'grok-imagine-video-1.5',
        duration: 6,
      }),
    });
    assert.equal(second.status, 202);

    const bothPending = await waitForVideoAssets(baseUrl, concurrentId, 2);
    const pendingVideos = bothPending.assets.filter((asset: any) => asset.kind === 'video');
    assert.equal(bothPending.status, 'processing');
    assert.deepEqual(
      pendingVideos.map((asset: any) => asset.request_id),
      ['mock-video-concurrent-first', 'mock-video-concurrent-second'],
    );
    assert.equal(pendingVideos.every((asset: any) => asset.status === 'pending'), true);

    await fetch(`http://127.0.0.1:${mock.port}/test/release/mock-video-concurrent-first`);
    await new Promise((resolve) => setTimeout(resolve, 3200));
    const afterFirst = (await fetch(`${baseUrl}/api/generations/${concurrentId}/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ waitUntilDone: false }),
    }).then((response) => response.json())) as any;
    const afterFirstVideos = afterFirst.assets.filter((asset: any) => asset.kind === 'video');
    assert.equal(afterFirst.status, 'processing');
    assert.equal(afterFirstVideos[0].status, 'ready');
    assert.equal(afterFirstVideos[1].status, 'pending');

    await fetch(`http://127.0.0.1:${mock.port}/test/release/mock-video-concurrent-second`);
    const completed = await waitForGeneration(baseUrl, concurrentId);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.assets.filter((asset: any) => asset.kind === 'video').every((asset: any) => asset.status === 'ready'), true);

    const deleted = await fetch(`${baseUrl}/api/generations/${concurrentId}?delete_media=true`, {
      method: 'DELETE',
    });
    assert.equal(deleted.status, 200);
  });

  await t.test('rechecking a failed video revives its asset and continues polling without resubmission', async () => {
    const created = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-recheck-recovery' },
      body: JSON.stringify({ prompt: 'recheck-recovery', optimize_prompt: false, duration: 6 }),
    });
    assert.equal(created.status, 202);
    const id = ((await created.json()) as any).id;
    const failed = await waitForGeneration(baseUrl, id);
    const asset = failed.assets.at(-1);
    assert.equal(failed.status, 'failed');
    assert.equal(asset.status, 'failed');
    const submissions = mock.videoRequests.length;

    const response = await fetch(`${baseUrl}/api/generations/${id}/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assetId: asset.id }),
    });
    assert.equal(response.status, 200);
    const resumed = await response.json() as any;
    assert.equal(resumed.status, 'processing');
    assert.equal(resumed.error_message, null);
    assert.equal(resumed.assets.at(-1).status, 'pending');
    assert.equal(resumed.assets.at(-1).error_message, null);
    assert.equal(resumed.assets.at(-1).request_id, asset.request_id);

    await fetch(`http://127.0.0.1:${mock.port}/test/release/mock-video-recheck-recovery`);
    const completedResponse = await fetch(`${baseUrl}/api/generations/${id}/refresh`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    const completed = await completedResponse.json() as any;
    assert.equal(completed.status, 'completed');
    assert.equal(completed.assets.at(-1).status, 'ready');
    assert.equal(completed.assets.length, failed.assets.length);
    assert.equal(mock.videoRequests.length, submissions);
    const deleted = await fetch(`${baseUrl}/api/generations/${id}?delete_media=true`, { method: 'DELETE' });
    assert.equal(deleted.status, 200);
  });

  await t.test('a task that failed before the upstream accepted it is re-submitted in place', async () => {
    const created = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-retry-0001' },
      body: JSON.stringify({
        prompt: 'retry-once 提交前就失败的一段视频',
        optimize_prompt: false,
        model: 'grok-imagine-video-1.5',
        duration: 6,
      }),
    });
    assert.equal(created.status, 202);
    const id = ((await created.json()) as any).id;
    const failed = await waitForGeneration(baseUrl, id);
    assert.equal(failed.status, 'failed');
    assert.equal(
      failed.assets.filter((asset: any) => asset.kind === 'video').every((asset: any) => asset.request_id === null),
      true,
      '上游没受理时不能留下任务号，否则重提会被当成重复提交',
    );

    const task = (await fetch(`${baseUrl}/api/video-tasks/${id}`).then((response) => response.json())) as any;
    assert.equal(task.status, 'failed');
    assert.equal(task.canRecheck, false);
    assert.equal(task.canRetry, true, '提交之前就失败的普通视频任务可以原地重提');
    assert.match(task.retryReason, /不会重复计费/);
    // 失败位置要说清楚「这一次没被受理」——用户据此判断重提会不会重复花钱。
    assert.equal(task.failureStage, 'before_submit');
    assert.equal(task.attemptCount, 1);
    assert.deepEqual(task.attempts.map((attempt: any) => attempt.status), ['failed']);
    assert.equal(task.attempts[0].requestId, null);
    assert.equal(task.repeatFailureCount, 1);

    const retried = await fetch(`${baseUrl}/api/video-tasks/${id}/retry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-retry-0002' },
      body: JSON.stringify({ assetId: task.attempts[0].id }),
    });
    assert.equal(retried.status, 202);
    const accepted = (await retried.json()) as any;
    assert.equal(accepted.retried, true);
    assert.equal(accepted.id, id, '重提落在同一条记录上，不是另开一条');

    const completed = await waitForGeneration(baseUrl, id);
    assert.equal(completed.status, 'completed');
    const videos = completed.assets.filter((asset: any) => asset.kind === 'video');
    assert.equal(videos.length, 1, '重试是同一个版本的重跑，不新增版本号');
    assert.equal(videos[0].id, task.attempts[0].id, '版本还是那一个，没换号');
    assert.equal(videos[0].status, 'ready');
    assert.ok(videos[0].request_id);
    assert.equal(videos[0].error_message, null, '重试成功后旧的失败原因不再留在版本上');

    // 版本记录仍是 1 条：失败原因被这一次重试替换，而不是追加一条永不消失的错误。
    const done = (await fetch(`${baseUrl}/api/video-tasks/${id}`).then((response) => response.json())) as any;
    assert.equal(done.status, 'completed');
    assert.equal(done.attemptCount, 1);
    assert.deepEqual(done.attempts.map((attempt: any) => attempt.status), ['ready']);
    assert.equal(done.attempts[0].error, null);
    assert.equal(done.attempts[0].requestId, videos[0].request_id);
    assert.equal(done.failureStage, null, '已经成功的任务不再说自己失败在哪一步');

    // 同一个版本已经成功，再点重试没有可重跑的失败版本。
    const again = await fetch(`${baseUrl}/api/video-tasks/${id}/retry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assetId: videos[0].id }),
    });
    assert.equal(again.status, 409);
    assert.equal(((await again.json()) as any).error.code, 'VIDEO_TASK_RETRY_NOT_FAILED');

    await fetch(`${baseUrl}/api/generations/${id}?delete_media=true`, { method: 'DELETE' });
  });

  await t.test(
    'video posters are extracted once and served as images',
    { skip: hasFfmpeg ? false : 'ffmpeg is not installed' },
    async () => {
      const created = await fetch(`${baseUrl}/api/generate/video`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'video-poster-0001' },
        body: JSON.stringify({
          prompt: 'poster-fixture',
          optimize_prompt: false,
          duration: 6,
        }),
      });
      assert.equal(created.status, 202);
      const id = ((await created.json()) as any).id;

      const completed = await waitForGeneration(baseUrl, id);
      assert.equal(completed.status, 'completed');
      const video = completed.assets.find((asset: any) => asset.kind === 'video');
      assert.ok(video?.result_url, 'video should be stored locally');
      assert.equal(video.result_url.startsWith('http://127.0.0.1:'), true);

      const poster = await fetch(`${baseUrl}/api/assets/${video.id}/poster`);
      assert.equal(poster.status, 200);
      assert.equal(poster.headers.get('content-type'), 'image/jpeg');
      assert.equal(poster.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      const bytes = Buffer.from(await poster.arrayBuffer());
      // JPEG SOI marker: proof this is a decoded frame, not a placeholder or an error page.
      assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);

      // Second request must be the cached file, byte for byte.
      const cached = Buffer.from(await (await fetch(`${baseUrl}/api/assets/${video.id}/poster`)).arrayBuffer());
      assert.deepEqual(cached, bytes);

      const image = completed.assets.find((asset: any) => asset.kind === 'image');
      if (image) {
        // Posters are video-only; a media-less or image asset must not fabricate one.
        const rejected = await fetch(`${baseUrl}/api/assets/${image.id}/poster`);
        assert.equal(rejected.status, 404);
      }
      const missing = await fetch(`${baseUrl}/api/assets/99999999/poster`);
      assert.equal(missing.status, 404);

      const posterFile = path.join(mediaDir, 'previews', `asset-${video.id}.jpg`);
      assert.ok(await fs.stat(posterFile), 'poster should be cached under the media root');

      const deleted = await fetch(`${baseUrl}/api/generations/${id}?delete_media=true`, {
        method: 'DELETE',
      });
      assert.equal(deleted.status, 200);
      // Derived artifact follows its media file out.
      await assert.rejects(fs.stat(posterFile));
    },
  );

  await t.test(
    'regular video post-processing rewrites the downloaded file locally and keeps its duration',
    { skip: hasFfmpeg ? false : 'ffmpeg is not installed' },
    async () => {
      const submit = async (label: string, extra: Record<string, unknown>) => {
        const created = await fetch(`${baseUrl}/api/generate/video`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': `video-postprocess-${label}` },
          body: JSON.stringify({
            prompt: `postprocess-fixture ${label}`,
            optimize_prompt: false,
            model: 'grok-imagine-video-1.5',
            duration: 6,
            ...extra,
          }),
        });
        assert.equal(created.status, 202);
        const id = ((await created.json()) as any).id;
        const completed = await waitForGeneration(baseUrl, id);
        assert.equal(completed.status, 'completed');
        const video = completed.assets.find((asset: any) => asset.kind === 'video');
        assert.ok(video?.local_path, 'video should be stored locally');
        return { id, video };
      };

      // 对照组：显式关闭插帧，落盘的必须还是上游送来的原始字节。
      const plain = await submit('plain', { post_process_output_fps: 24 });
      assert.deepEqual(
        await fs.readFile(path.join(mediaDir, plain.video.local_path)),
        videoFixture,
        'with post-processing disabled the raw download must be stored untouched',
      );

      // 电影质感：必须真的重编码过，且时长不变——音轨是直接复制的，时长一变就音画错位。
      const graded = await submit('grade', { post_process_cinema_grade: true, post_process_output_fps: 24 });
      const gradedBytes = await fs.readFile(path.join(mediaDir, graded.video.local_path));
      assert.notDeepEqual(gradedBytes, videoFixture, 'cinema grade must re-encode the file');
      const gradedProbe = await probeMedia(path.join(mediaDir, graded.video.local_path));
      assert.ok(Math.abs(gradedProbe.duration - 1) < 0.05, `duration drifted: ${gradedProbe.duration}`);
      assert.equal(gradedProbe.frames, 10, 'grading must not change the frame count');

      // 设置要能穿过 slim 读路径回到列表：否则刷新一次前端就看不到自己勾过什么。
      const listed = (await fetch(`${baseUrl}/api/generations?page_size=50`).then((r) => r.json())) as any;
      const rows = Array.isArray(listed) ? listed : listed.items ?? listed.generations ?? [];
      const row = rows.find((entry: any) => entry.id === graded.id);
      assert.ok(row, 'generation should be listed');
      const meta = JSON.parse(row.meta_json || '{}');
      assert.equal(meta.post_process_cinema_grade, true);
      assert.equal(meta.post_process_output_fps, 24);

      // 保持活动列表计数稳定，后面的分页/归档用例按精确条数断言。
      for (const created of [plain.id, graded.id]) {
        await fetch(`${baseUrl}/api/generations/${created}?delete_media=true`, { method: 'DELETE' });
      }
    },
  );

  await t.test(
    'regular video defaults to 48fps interpolation without changing the length',
    { skip: hasFfmpeg ? false : 'ffmpeg is not installed' },
    async () => {
      const created = await fetch(`${baseUrl}/api/generate/video`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'video-postprocess-interpolate' },
        body: JSON.stringify({
          prompt: 'postprocess-fixture interpolate',
          optimize_prompt: false,
          model: 'grok-imagine-video-1.5',
          duration: 6,
        }),
      });
      assert.equal(created.status, 202);
      const id = ((await created.json()) as any).id;
      const completed = await waitForGeneration(baseUrl, id);
      assert.equal(completed.status, 'completed');
      const video = completed.assets.find((asset: any) => asset.kind === 'video');
      assert.ok(video?.local_path, 'video should be stored locally');

      const probe = await probeMedia(path.join(mediaDir, video.local_path));
      assert.equal(probe.fps, 48, 'the stored file must really be 48fps');
      // 10 帧的 1 秒源片插到 48fps 就是 48 帧；minterpolate 会丢尾部帧，尾随的 fps= 就是为此存在。
      assert.equal(probe.frames, 48);
      assert.ok(Math.abs(probe.duration - 1) < 0.05, `duration drifted: ${probe.duration}`);

      await fetch(`${baseUrl}/api/generations/${id}?delete_media=true`, { method: 'DELETE' });
    },
  );

  await t.test('video post-processing options reject invalid shapes at creation', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['fps-60', { post_process_output_fps: 60 }],
      ['grade-string', { post_process_cinema_grade: 'yes' }],
      ['fps-string', { post_process_output_fps: '48' }],
    ];
    for (const [label, extra] of cases) {
      const response = await fetch(`${baseUrl}/api/generate/video`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': `video-postprocess-bad-${label}` },
        body: JSON.stringify({
          prompt: 'reject-fixture',
          optimize_prompt: false,
          model: 'grok-imagine-video-1.5',
          duration: 6,
          ...extra,
        }),
      });
      assert.equal(response.status, 400, `${label} should be rejected`);
      const payload = (await response.json()) as any;
      assert.equal(payload.error_code, 'VIDEO_POST_PROCESS_INVALID');
    }
  });

  await t.test('detail video generation rejects a missing source image', async () => {
    const before = (await fetch(`${baseUrl}/api/generations/${generationId}`).then((r) => r.json())) as any;
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-no-source-0001' },
      body: JSON.stringify({
        prompt: 'must not silently become text to video',
        generation_id: generationId,
        optimize_prompt: false,
        model: 'grok-imagine-video-1.5',
      }),
    });
    assert.equal(response.status, 400);
    const payload = (await response.json()) as any;
    assert.equal(payload.error.code, 'VIDEO_SOURCE_IMAGE_REQUIRED');
    const after = (await fetch(`${baseUrl}/api/generations/${generationId}`).then((r) => r.json())) as any;
    assert.equal(after.assets.length, before.assets.length);
  });

  let failedId = 0;
  await t.test('upstream HTML is never exposed to clients', async () => {
    const response = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'error-request-0001' },
      body: JSON.stringify({ prompt: 'force-error', optimize_prompt: false }),
    });
    failedId = ((await response.json()) as any).id;
    const failed = await waitForGeneration(baseUrl, failedId);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error_code, 'XAI_UNAVAILABLE');
    assert.equal(failed.error_retryable, true);
    assert.doesNotMatch(failed.error_message, /<html|doctype|private diagnostics/i);
  });

  await t.test('upstream 400 surfaces a sanitized reason instead of a bare status', async () => {
    const response = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'error-request-0400' },
      body: JSON.stringify({ prompt: 'upstream-400 details please', optimize_prompt: false }),
    });
    const id = ((await response.json()) as any).id;
    const failed = await waitForGeneration(baseUrl, id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error_code, 'XAI_REQUEST_FAILED');
    assert.match(failed.error_message, /UnsupportedParamsError: size must be one of 1K,2K/);
    // Keep the active-list counts stable for later tests.
    await fetch(`${baseUrl}/api/generations/${id}?delete_media=true`, { method: 'DELETE' });
  });

  await t.test('list pagination includes successful and failed attempts', async () => {
    const page = await fetch(`${baseUrl}/api/generations?page=1&page_size=1`);
    const payload = await page.json() as any;
    assert.equal(payload.items.length, 1);
    assert.equal(payload.pagination.total, 2);
    assert.equal(payload.pagination.hasMore, true);
  });

  await t.test('new successful attempts replace old failures without hiding a new failure or deleting history', async () => {
    const created = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'attempt-scope-failed' },
      body: JSON.stringify({ prompt: 'force-error', optimize_prompt: false }),
    });
    const attemptId = (await created.json() as any).id;
    try {
      const initial = await waitForGeneration(baseUrl, attemptId);
      assert.equal(initial.status, 'failed');
      const oldFailure = initial.assets[0].id;
      const images = await fetch(`${baseUrl}/api/generate/image`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'attempt-scope-images' },
        body: JSON.stringify({ generation_id: attemptId, prompt: 'a fresh image attempt', n: 2, optimize_prompt: false }),
      });
      assert.equal(images.status, 202);
      const ready = await waitForGeneration(baseUrl, attemptId);
      assert.equal(ready.status, 'completed', ready.error_message || '');
      assert.equal(ready.assets.find((asset: any) => asset.id === oldFailure).status, 'failed');
      assert.equal(ready.assets.filter((asset: any) => asset.status === 'ready').length, 2);
      const refreshed = await fetch(`${baseUrl}/api/generations/${attemptId}/refresh`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ waitUntilDone: false }),
      });
      assert.equal((await refreshed.json() as any).status, 'completed');
      const failedAgain = await fetch(`${baseUrl}/api/generate/image`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'attempt-scope-failed-again' },
        body: JSON.stringify({ generation_id: attemptId, prompt: 'partly returned image retry', n: 2, optimize_prompt: false }),
      });
      assert.equal(failedAgain.status, 202);
      assert.equal((await waitForGeneration(baseUrl, attemptId)).status, 'failed');
      const video = await fetch(`${baseUrl}/api/generate/video`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'attempt-scope-video' },
        body: JSON.stringify({ generation_id: attemptId, prompt: 'a fresh video attempt', image_url: ready.assets.find((asset: any) => asset.status === 'ready').result_url, duration: 6, optimize_prompt: false }),
      });
      assert.equal(video.status, 202);
      const completed = await waitForGeneration(baseUrl, attemptId);
      assert.equal(completed.status, 'completed', completed.error_message || '');
      assert.equal(completed.assets.filter((asset: any) => asset.status === 'failed').length, 2);
      assert.equal(completed.assets.at(-1).kind, 'video');
      assert.equal(completed.assets.at(-1).status, 'ready');
    } finally {
      await fetch(`${baseUrl}/api/generations/${attemptId}?delete_media=true`, { method: 'DELETE' });
    }
  });

  await t.test('automatic refresh does not retry downloads; explicit asset retry does', async () => {
    const created = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-flaky-0001' },
      body: JSON.stringify({
        prompt: 'flaky-download video',
        optimize_prompt: false,
        model: 'grok-imagine-video-1.5',
        duration: 6,
      }),
    });
    assert.equal(created.status, 202);
    const flakyId = ((await created.json()) as any).id;
    const failed = await waitForGeneration(baseUrl, flakyId);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error_code, 'MEDIA_DOWNLOAD_FAILED');
    assert.equal(failed.assets.some((asset: any) => asset.status === 'failed' && asset.remote_url), true);

    const passiveRefresh = await fetch(`${baseUrl}/api/generations/${flakyId}/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ waitUntilDone: false }),
    });
    assert.equal(passiveRefresh.status, 200);
    const unchanged = (await passiveRefresh.json()) as any;
    assert.equal(unchanged.status, 'failed');
    assert.equal(unchanged.assets[0].status, 'failed');

    const refreshed = await fetch(`${baseUrl}/api/generations/${flakyId}/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ waitUntilDone: false, assetId: failed.assets[0].id }),
    });
    assert.equal(refreshed.status, 200);
    const recovered = (await refreshed.json()) as any;
    assert.equal(recovered.status, 'completed');
    assert.equal(recovered.phase, 'done');
    assert.equal(recovered.assets[0].status, 'ready');
    assert.ok(recovered.assets[0].result_url);
    assert.equal(recovered.recovery, 'request_id');
    assert.ok(await fs.stat(path.join(mediaDir, recovered.assets[0].local_path)));
  });

  await t.test('protected media falls back to the configured provider with server-side auth', async () => {
    const created = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'video-protected-0001' },
      body: JSON.stringify({
        prompt: 'protected-download video',
        optimize_prompt: false,
        model: 'grok-imagine-video-1.5',
        duration: 6,
      }),
    });
    assert.equal(created.status, 202);
    const protectedId = ((await created.json()) as any).id;
    const completed = await waitForGeneration(baseUrl, protectedId);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.assets[0].status, 'ready');
    assert.ok(completed.assets[0].result_url);
    assert.ok(mock.protectedCdnHits > 0);
    assert.ok(mock.protectedProviderHits > 0);
    assert.ok(await fs.stat(path.join(mediaDir, completed.assets[0].local_path)));
  });

  await t.test('asset delete removes one media and auto-clears empty generations', async () => {
    const before = (await fetch(`${baseUrl}/api/generations/${generationId}`).then((r) => r.json())) as any;
    assert.ok(before.assets.length >= 2);
    const target = before.assets[0];
    const remainingCount = before.assets.length - 1;

    const partial = await fetch(
      `${baseUrl}/api/generations/${generationId}/assets/${target.id}?delete_media=true`,
      { method: 'DELETE' },
    );
    assert.equal(partial.status, 200);
    const partialPayload = (await partial.json()) as any;
    assert.equal(partialPayload.deleted, true);
    assert.equal(partialPayload.generationDeleted, false);
    assert.equal(partialPayload.generation.assets.length, remainingCount);
    assert.equal(
      partialPayload.generation.assets.some((asset: any) => asset.id === target.id),
      false,
    );
    if (target.local_path) {
      await assert.rejects(fs.stat(path.join(mediaDir, target.local_path)));
    }

    // Delete remaining assets one by one until the generation auto-clears.
    let current = partialPayload.generation;
    while (current.assets.length > 1) {
      const nextId = current.assets[0].id;
      const response = await fetch(
        `${baseUrl}/api/generations/${generationId}/assets/${nextId}?delete_media=true`,
        { method: 'DELETE' },
      );
      const payload = (await response.json()) as any;
      assert.equal(payload.generationDeleted, false);
      current = payload.generation;
    }

    const lastId = current.assets[0].id;
    const last = await fetch(
      `${baseUrl}/api/generations/${generationId}/assets/${lastId}?delete_media=true`,
      { method: 'DELETE' },
    );
    const lastPayload = (await last.json()) as any;
    assert.equal(lastPayload.generationDeleted, true);
    assert.equal((await fetch(`${baseUrl}/api/generations/${generationId}`)).status, 404);
  });

  await t.test('archive, restore and destructive delete are explicit', async () => {
    const archive = await fetch(`${baseUrl}/api/generations/${failedId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    });
    assert.ok((await archive.json() as any).archived_at);
    const activeList = await fetch(`${baseUrl}/api/generations?page=1&page_size=20`);
    // remaining active: recovered flaky video + protected video
    // (primary generationId was cleared by asset-delete test above)
    assert.equal((await activeList.json() as any).pagination.total, 2);
    const archivedList = await fetch(`${baseUrl}/api/generations?page=1&page_size=20&archived=true`);
    assert.equal((await archivedList.json() as any).pagination.total, 1);

    // 在归档记录上继续生成：归档不是编辑锁，服务端自动恢复这条记录，用户点一次就够
    // （以前返回 409 GENERATION_ARCHIVED，要求先去归档视图恢复，等于把一件事拆成两处操作）。
    const continued = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'continue-archived-record' },
      body: JSON.stringify({
        generation_id: failedId,
        prompt: 'continue on an archived record',
        optimize_prompt: false,
      }),
    });
    assert.equal(continued.status, 202);
    const restored = await waitForGeneration(baseUrl, failedId);
    assert.equal(restored.archived_at ?? null, null, '继续生成必须自动恢复这条记录');
    const afterContinue = await fetch(`${baseUrl}/api/generations?page=1&page_size=20`);
    assert.equal((await afterContinue.json() as any).pagination.total, 3);
    const archivedAfterContinue = await fetch(`${baseUrl}/api/generations?page=1&page_size=20&archived=true`);
    assert.equal((await archivedAfterContinue.json() as any).pagination.total, 0);

    await fetch(`${baseUrl}/api/generations/${failedId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archived: false }),
    });
    const deleted = await fetch(`${baseUrl}/api/generations/${failedId}?delete_media=true`, {
      method: 'DELETE',
    });
    assert.equal((await deleted.json() as any).deleted, true);
    assert.equal((await fetch(`${baseUrl}/api/generations/${failedId}`)).status, 404);
  });

  await t.test('reusing an idempotency key for a different image request returns 409', async () => {
    const key = 'idempotency-fingerprint-0001';
    const submit = (body: Record<string, unknown>) =>
      fetch(`${baseUrl}/api/generate/image`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify(body),
      });
    const first = await submit({ prompt: 'fingerprint alpha', optimize_prompt: false, n: 1 });
    assert.equal(first.status, 202);
    const firstId = ((await first.json()) as any).id;
    assert.equal((await waitForGeneration(baseUrl, firstId)).status, 'completed');

    // Different content under the same key must not silently replay the old job.
    const conflict = await submit({ prompt: 'fingerprint beta', optimize_prompt: false, n: 1 });
    assert.equal(conflict.status, 409);
    assert.equal(((await conflict.json()) as any).error.code, 'IDEMPOTENCY_KEY_REUSED');

    // Same content still replays the original generation (same stored fingerprint).
    const replay = await submit({ prompt: 'fingerprint alpha', optimize_prompt: false, n: 1 });
    assert.equal(replay.status, 202);
    assert.equal(((await replay.json()) as any).id, firstId);
    const beforeDelete = mock.videoRequests.length;
    const removed = await fetch(`${baseUrl}/api/generations/${firstId}?delete_media=true`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.equal(mock.videoRequests.length, beforeDelete);
  });

  await t.test('H3 optimize metrics are returned and persisted on the generation', async () => {
    const optimizedResponse = await fetch(`${baseUrl}/api/optimize-prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'a small red boat on a calm lake', kind: 'image' }),
    });
    assert.equal(optimizedResponse.status, 200);
    const optimized = (await optimizedResponse.json()) as any;
    assert.equal(typeof optimized.metrics?.duration_ms, 'number');
    assert.ok(optimized.metrics.stages.some((stage: any) => stage.name === 'legacy_chat'));
    assert.ok(
      optimized.metrics.chat_calls.some((call: any) => call.label === '旧版优化' && call.ok === true),
    );

    const created = await fetch(`${baseUrl}/api/generate/image`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'optimize-metrics-0001' },
      body: JSON.stringify({ prompt: 'harbor at dawn with measured light', optimize_prompt: true, n: 1 }),
    });
    assert.equal(created.status, 202);
    const id = ((await created.json()) as any).id;
    const completed = await waitForGeneration(baseUrl, id);
    assert.equal(completed.status, 'completed');
    const meta = typeof completed.meta_json === 'string'
      ? JSON.parse(completed.meta_json)
      : completed.meta_json;
    assert.equal(typeof meta.optimize_metrics?.duration_ms, 'number');
    assert.ok(Array.isArray(meta.optimize_metrics.stages));
    assert.ok(meta.optimize_metrics.chat_calls.some((call: any) => call.ok === true));
    assert.equal(meta.optimize_reverted, false);
    await fetch(`${baseUrl}/api/generations/${id}?delete_media=true`, { method: 'DELETE' });
  });

  await t.test('storage stats include nested media while unknown root files are not cleanup candidates', async () => {
    const before = (await fetch(`${baseUrl}/api/storage`).then((response) => response.json())) as any;
    const nestedDirectory = path.join(mediaDir, 'unknown-nested', 'deeper');
    await fs.mkdir(nestedDirectory, { recursive: true });
    await fs.writeFile(path.join(nestedDirectory, 'probe.bin'), Buffer.alloc(1234, 7));
    await fs.writeFile(path.join(mediaDir, 'hand-kept-note.png'), 'note');
    const after = (await fetch(`${baseUrl}/api/storage`).then((response) => response.json())) as any;
    assert.ok(after.mediaFiles >= before.mediaFiles + 2);
    assert.ok(after.mediaBytes >= before.mediaBytes + 1234 + 4);
    assert.equal(after.orphanFiles.includes('hand-kept-note.png'), false);
    assert.equal(after.orphanFiles.some((name: string) => name.includes('/')), false);
  });
});

test('ordinary video jobs keep advancing after the wait loop without any browser refresh', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-background-video-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  const mock = await startMockXai();
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      DB_PATH: dbPath,
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'test-key',
      XAI_CHAT_MODEL: 'mock-chat',
      GENERATE_RATE_LIMIT: '100',
      // Make the submitting wait loop give up immediately, then let the
      // server-side scheduler finish the job on its own cadence.
      VIDEO_SYNC_INTERVAL_MS: '50',
      VIDEO_SYNC_MAX_ATTEMPTS: '1',
      VIDEO_BACKGROUND_SYNC_INTERVAL_MS: '120',
      VIDEO_BACKGROUND_SYNC_CONCURRENCY: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(mock.server);
    await closeServer(mock.cdnServer);
    let lastError: unknown;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await fs.rm(tempDir, { recursive: true, force: true });
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    if (lastError) throw lastError;
  });

  await waitForServer(baseUrl, child);
  const created = await fetch(`${baseUrl}/api/generate/video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'background-sync-0001' },
    body: JSON.stringify({
      prompt: 'background-sync',
      optimize_prompt: false,
      model: 'grok-imagine-video-1.5',
      duration: 6,
    }),
  });
  assert.equal(created.status, 202);
  const id = ((await created.json()) as any).id;

  // The submitting wait loop (one attempt) has returned by now, while the mock
  // has not released the video yet (it releases ~1.2s after submission).
  await new Promise((resolve) => setTimeout(resolve, 300));
  const midway = (await fetch(`${baseUrl}/api/generations/${id}`).then((response) =>
    response.json(),
  )) as any;
  assert.equal(midway.status, 'processing');
  const pollsAtMidway = mock.backgroundPolls;

  let completed: any;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const item = (await fetch(`${baseUrl}/api/generations/${id}`).then((response) =>
      response.json(),
    )) as any;
    if (item.status === 'completed') {
      completed = item;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(completed, 'background sync never completed the video without browser refresh');
  assert.equal(completed.status, 'completed');
  assert.equal(completed.assets.filter((asset: any) => asset.kind === 'video')[0]?.status, 'ready');
  assert.ok(mock.backgroundPolls > pollsAtMidway, 'the server-side scheduler must poll after the wait loop ended');
  const submissions = () =>
    mock.videoRequests.filter((request) => String(request.body.prompt ?? '').includes('background-sync')).length;
  assert.equal(submissions(), 1, 'background polling must never resubmit the task');

  // Terminal state protection: repeated refreshes after completion keep the
  // completed status and never submit the task again.
  for (let index = 0; index < 2; index += 1) {
    const refreshed = (await fetch(`${baseUrl}/api/generations/${id}/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).then((response) => response.json())) as any;
    assert.equal(refreshed.status, 'completed');
  }
  assert.equal(submissions(), 1);
  await fetch(`${baseUrl}/api/generations/${id}?delete_media=true`, { method: 'DELETE' });
});
