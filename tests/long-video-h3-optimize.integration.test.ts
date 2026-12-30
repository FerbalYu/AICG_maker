import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execute = promisify(execFile);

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

async function waitForServer(baseUrl: string, child: ChildProcessWithoutNullStreams) {
  let logs = '';
  child.stdout.on('data', (chunk) => (logs += chunk.toString()));
  child.stderr.on('data', (chunk) => (logs += chunk.toString()));
  for (let attempt = 0; attempt < 100; attempt += 1) {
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

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

async function waitFor(check: () => boolean, message: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(message);
}

async function waitForJob(baseUrl: string, id: string, wanted: string[]) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/long-video/jobs/${id}`);
    const job = (await response.json()) as any;
    if (wanted.includes(job.status)) return job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Long video ${id} did not reach ${wanted.join('/')}`);
}

const PLAN = {
  title: '夜行',
  visualAnchor: '霓虹雨夜，冷蓝与洋红反光，手持写实',
  segments: [
    { title: '街头', scene: 'street', startScene: 'street', transitionMode: 'continue', prompt: '雨夜里，角色1 沿湿滑街道走向夜店入口，脚步逐渐放慢。', startState: '站在街角', endState: '停在夜店门前' },
    { title: '门前', scene: 'street', startScene: 'street', transitionMode: 'cut', prompt: '角色1 停在门前，抬手推门，门缝里漏出舞池的光。', startState: '停在夜店门前', endState: '推开门站在门内' },
  ],
};

/** The writer runs in manifest mode: definitions/retention are compiled outside this call. */
const H3_DRAFT = [
  'summary:',
  '[reference generation] <Subject 1> 从街角走到夜店门前，停在门口抬手推门。',
  '',
  'detailed_description:',
  '写实手持镜头，霓虹雨夜，冷蓝与洋红反光。',
  '[Shot 1] <Subject 1> 沿湿滑街道向前走，霓虹反光在积水里晃动。',
  '[Shot 2] At 00:07.000，<Subject 1> 停在门前，抬手推门。',
  '',
  'overall_soundscape:',
  '雨声与脚步踩水声。',
  '',
  'non_diegetic_music:',
  'N/A',
].join('\n');

const SHOT_PLAN = '00:00.000 【低机位跟拍】角色1 沿湿街走向夜店，霓虹反光在积水里晃动。\n00:07.000 【固定机位】角色1 停在门前，抬手推门。';

async function startMockGateway(video: Buffer, rejectImages = false) {
  const port = await getFreePort();
  const chats: string[] = [];
  const creates: Array<Record<string, unknown>> = [];
  let taskSeq = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const raw = await readBody(request);
    if (url.pathname === '/docs/comfyui_api/') {
      response.setHeader('content-type', 'text/html');
      response.end('<html>AutoDL ComfyUI API</html>');
      return;
    }
    if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      const serialized = JSON.stringify(body);
      chats.push(serialized);
      if (rejectImages && serialized.includes('"image_url"')) {
        response.statusCode = 400;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: '.messages[1]: Unsupported image_url format' } }));
        return;
      }
      let content = H3_DRAFT;
      if (serialized.includes('你是长视频分段导演')) content = JSON.stringify(PLAN);
      else if (serialized.includes('你是分镜师')) content = SHOT_PLAN;
      else if (serialized.includes('You are the subject binder')) {
        content = JSON.stringify({ subjects: [], attach: [], anchors: [{ picture: 1, note: '上一段实际末帧，仅作起点构图与光线，不定义主体' }] });
      } else if (serialized.includes('盲看片观察员')) {
        content = JSON.stringify({ timeline: [{ start: 0, end: 2, description: '人物沿街向前走并停在门前', movement: 'approach', location: 'street' }], endState: '停在门前' });
      } else if (serialized.includes('你是分镜检查员')) {
        content = JSON.stringify({ verdict: 'pass', summary: '事件向前推进且末帧可用', timeline: [{ start: 0, end: 2, description: '人物沿街向前走并停在门前', movement: 'approach', location: 'street' }], issues: [], endState: '停在门前', nextPrompt: '' });
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ model: 'mock-h3-chat', choices: [{ finish_reason: 'stop', message: { content } }] }));
      return;
    }
    const createMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/(minimax_h3_.+)$/);
    if (request.method === 'POST' && createMatch) {
      creates.push(JSON.parse(raw || '{}') as Record<string, unknown>);
      taskSeq += 1;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ code: 'Success', data: { task_id: `lv-h3-${taskSeq}`, status: 'QUEUED' }, msg: '' }));
      return;
    }
    const pollMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/result\/(lv-h3-.+)$/);
    if (request.method === 'GET' && pollMatch) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ code: 'Success', data: { task_id: pollMatch[1], status: 'SUCCESS', results: [{ url: `http://127.0.0.1:${port}/outputs/${pollMatch[1]}.mp4`, type: 'video', file_type: 'mp4', output_type: 'output' }] }, msg: '' }));
      return;
    }
    if (url.pathname.startsWith('/outputs/')) {
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(video.length));
      response.end(video);
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { server, port, chats, creates };
}

async function runLongVideoChain(t: import('node:test').TestContext, rejectImages: boolean) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-long-h3-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  await fs.mkdir(mediaDir, { recursive: true });
  const clip = path.join(tempDir, 'clip.mp4');
  await execute(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=#203040:s=160x90:r=24:d=2',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip,
  ]);
  const video = await fs.readFile(clip);
  const mock = await startMockGateway(video, rejectImages);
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
      GENERATE_RATE_LIMIT: '100',
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'long-video-h3-token',
      XAI_HEALTH_PATH: '/docs/comfyui_api/',
      XAI_CHAT_MODEL: 'mock-h3-chat',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(mock.server);
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await waitForServer(baseUrl, child);

  const bind = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_zm_u24' }),
  });
  assert.equal(bind.status, 200);

  const wav = Buffer.alloc(44 + 16000);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
  for (let sample = 0; sample < 8000; sample += 1) wav.writeInt16LE(Math.round(Math.sin(sample * 0.2) * 900), 44 + sample * 2);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/QAAAABJRU5ErkJggg==', 'base64');
  const character = await fetch(`${baseUrl}/api/character-profiles`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: '夜行者',
      description: '成年男性，短黑发，深灰风衣，手持黑色折叠伞。',
      imageUrl: `data:image/png;base64,${png.toString('base64')}`,
      audioUrl: `data:audio/wav;base64,${wav.toString('base64')}`,
    }),
  });
  assert.equal(character.status, 200);
  const profile = (await character.json()) as { id: string };

  const created = await fetch(`${baseUrl}/api/long-video/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': `long-video-h3-chain-${rejectImages ? 'text' : 'image'}` },
    body: JSON.stringify({ prompt: '雨夜里，角色1 从街角走到夜店门前，推门进入。', targetSeconds: 30, resolution: '480p', aspectRatio: '9:16', reviewEachSegment: true, characterIds: [profile.id] }),
  });
  assert.equal(created.status, 202);
  const job = (await created.json()) as any;
  const drafted = await waitForJob(baseUrl, job.id, ['draft', 'failed']);
  assert.equal(drafted.segments.length, 2, `${drafted.status} ${drafted.phase} ${drafted.error} chats=${mock.chats.length}`);

  await fetch(`${baseUrl}/api/long-video/jobs/${job.id}/resume`, { method: 'POST' });
  await waitFor(() => mock.creates.length === 1, 'the first segment was never submitted');
  const current = await waitForJob(baseUrl, job.id, ['review', 'failed']);
  assert.equal(current.status, 'review', current.error);

  // The paid request must be the H3 chain output, not the plan prompt.
  const billed = String(mock.creates[0].prompt);
  assert.match(billed, /^subject_definitions:/m);
  assert.match(billed, /<Subject 1>/);
  assert.match(billed, /<Picture 1>/);
  assert.doesNotMatch(billed, /^本段提示词/m);
  assert.ok(mock.chats.some((hit) => hit.includes('你是分镜师')), 'shot plan stage must run');
  assert.ok(mock.chats.some((hit) => hit.includes('official MiniMax H3 prompt-writing contract')), 'H3 style stage must run');
  if (rejectImages) {
    // 纯文本 Chat 先被 image_url 拒一次，随后同一条链自动降级完成，仍按 H3 结构计费。
    assert.match(String(current.segments[0].optimizeWarning || ''), /不支持读图/);
    assert.ok(mock.chats.some((hit) => hit.includes('"image_url"')), 'the first attempt should have carried the reference image');
    assert.equal(mock.creates.length, 1);
    return;
  }

  // Accept segment 1 so segment 2 runs the manifest extraction with the real end frame.
  const accepted = await fetch(`${baseUrl}/api/long-video/jobs/${job.id}/segments/1`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ observedEndState: '人物停在夜店门前，右手抬起准备推门' }),
  });
  assert.equal(accepted.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/long-video/jobs/${job.id}/check-storyboard`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ index: 1 }) })).status, 202);
  let reviewed: any = current;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    reviewed = await (await fetch(`${baseUrl}/api/long-video/jobs/${job.id}`)).json();
    if (reviewed.segments[0].storyboardReview) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(reviewed.segments[0].storyboardReview, 'the storyboard check must finish before accepting');
  const accept = await fetch(`${baseUrl}/api/long-video/jobs/${job.id}/accept`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ index: 1 }) });
  const acceptBody = await accept.text();
  assert.equal(accept.status, 202, acceptBody);

  await fetch(`${baseUrl}/api/long-video/jobs/${job.id}/resume`, { method: 'POST' });
  const chatsBeforeSecond = mock.chats.length;
  const done = await waitForJob(baseUrl, job.id, ['review', 'completed', 'failed']);
  assert.equal(done.status, 'review', done.error);
  assert.equal(mock.creates.length, 2, 'the second segment must also be submitted');
  const secondBilled = String(mock.creates[1].prompt);
  assert.match(secondBilled, /^subject_definitions:/m);
  assert.match(secondBilled, /<Subject 1>/);
  assert.match(secondBilled, /<Picture 2>/);
  const secondChats = mock.chats.slice(chatsBeforeSecond);
  assert.ok(secondChats.some((hit) => hit.includes('You are the subject binder')), 'the material manifest must classify the continuity frame');
  assert.ok(secondChats.some((hit) => hit.includes('你是分镜师')));
  assert.ok(secondChats.some((hit) => hit.includes('official MiniMax H3 prompt-writing contract')));
  assert.ok(done.segments[1].shotPlan, 'the approved shot plan is stored on the segment');
  assert.equal(done.segments[1].optimizeProvider, 'chat_h3_style');
}

test('long-video segments run the H3 chain and bill the optimized prompt', async (t) => {
  await runLongVideoChain(t, false);
});

test('a text-only Chat binding degrades the H3 chain instead of blocking the segment', async (t) => {
  await runLongVideoChain(t, true);
});
