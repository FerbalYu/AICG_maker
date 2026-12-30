import assert from 'node:assert/strict';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * 视频反推端到端：真实 server 进程 + mock chat 网关 + ffmpeg 合成素材。
 * 不打任何真实付费上游。
 *
 * 覆盖的重点是「协议有没有被绕过」：确认前拿不到提示词、确认后才有、
 * 校验失败不许冒充通过、agent 不能替用户确认。
 */

const execFileAsync = promisify(execFile);

async function ffmpegAvailable(): Promise<boolean> {
  try {
    await execFileAsync(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', ['-version'], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const hasFfmpeg = await ffmpegAvailable();

async function getFreePort() {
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
  return Buffer.concat(chunks).toString('utf8');
}

/** 6 秒合成素材：0–3s 红、3–6s 蓝，10fps，带音轨。 */
async function makeClip(target: string, seconds = 6) {
  const half = seconds / 2;
  await execFileAsync(
    process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
    [
      '-y',
      '-f', 'lavfi', '-i', `color=c=red:s=320x240:d=${half},format=yuv420p`,
      '-f', 'lavfi', '-i', `color=c=blue:s=320x240:d=${half},format=yuv420p`,
      '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]',
      '-map', '[v]', '-map', '2:a',
      '-r', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      target,
    ],
    { timeout: 60_000, windowsHide: true },
  );
}

interface ChatHit {
  path: string;
  body: Record<string, unknown>;
}

const PHASE1_UNDERSTANDING = JSON.stringify({
  analysis_status: 'COMPLETE',
  expression_type: '艺术/效果展示',
  restatement: '画面里先是整片红色，约三秒后变成整片蓝色。',
  narrative: '这是一次颜色切换的效果展示，前后两段各自保持静止。',
  retention_targets: ['纯色背景', '切换发生的时刻'],
  key_questions: ['这次切换是要保留的硬切，还是允许做成渐变？'],
  shots: [
    { index: 1, start_seconds: 0, end_seconds: 3, summary: '整片红色', boundary: 'certain' },
    { index: 2, start_seconds: 3, end_seconds: 6, summary: '整片蓝色', boundary: 'certain' },
  ],
  facts: [
    { id: 'F1', text: '前半段是红色纯色画面', state: 'observed', channel: 'frame', time_range: [0, 3] },
    { id: 'F2', text: '约 3 秒处发生一次颜色切换', state: 'observed', channel: 'frame', time_range: [3, 3.2] },
    { id: 'F3', text: '存在音轨但未听取内容', state: 'uncertain', channel: 'audio' },
  ],
  audio_note: '存在音轨，但本次没有听取内容；默认保留原始音轨作为独立素材交接。',
  uncertainties: ['切换是否伴随闪白无法确认'],
});

const PHASE2_I2V_DELIVERABLE = JSON.stringify({
  mode: 'I2V',
  duration_seconds: 6,
  t2va: '',
  i2v: {
    shared_visual_anchor: '无摄影机运动，纯色场，画面无可见文字',
    shots: [
      {
        index: 1,
        reference_frame_prompt: '纯红色画面，无主体，均匀平光。',
        motion_prompt: '保持纯红色静止三秒。',
        constraints: '无运动、无变形',
      },
      {
        index: 2,
        reference_frame_prompt: '纯蓝色画面，无主体，均匀平光。',
        motion_prompt: '从红色在约三秒处切换为纯蓝色，之后保持静止。',
        constraints: '切换后不得出现渐变以外的元素',
      },
    ],
    assembly_notes: ['两个独立生成任务导出后在约 3.0 秒处拼接'],
  },
  intentional_deviations: [],
  audio_handoff: '原声另存为独立素材，最终装配时铺回一次。',
});

const STORYBOARD_VIDEO_PLAN = JSON.stringify({
  title: '颜色切换复刻',
  logline: '保留原片的双色切换节奏。',
  prompt: '纯色画面与硬切节奏，保留原片无声视觉变化。',
  subject_locks: ['纯色背景'],
  observed_facts: [{ text: '原片前后为两段不同纯色画面。', confidence: 'high' }],
  shots: [
    { index: 1, duration_sec: 3, shot_size: '全景', angle: '平视', camera: '固定', start_state: '红色画面', action: '保持红色画面稳定。', end_state: '红色画面', continuity: '保持纯色和固定机位。', sound: '保留原声交接。', transition: '硬切' },
    { index: 2, duration_sec: 3, shot_size: '全景', angle: '平视', camera: '固定', start_state: '蓝色画面', action: '在切换后保持蓝色画面稳定。', end_state: '蓝色画面', continuity: '保持纯色和固定机位。', sound: '保留原声交接。', transition: '结束' },
  ],
  continuity_notes: ['切换时间沿用原片时间线。'],
  uncertainties: ['未从采样帧确认切换瞬间是否有闪白。'],
});

const PHASE2_T2VA_MALFORMED = JSON.stringify({
  mode: 'T2VA',
  duration_seconds: 6,
  t2va: 'integrated_multimodal_description: [Shot 1] 红色画面。',
  i2v: null,
  intentional_deviations: [],
  audio_handoff: '仅视觉，无声音。',
});

/**
 * Mock chat 网关。video-reverse 的调用不带 tools，按顺序取脚本；
 * agent 会话的调用带 tools，走动态分支（从工具结果里取 run_id）。
 */
function startMockChatGateway(scripts: { phase1: string[]; phase2: string[]; storyboard: string[] }) {
  const hits: ChatHit[] = [];
  let phase1Call = 0;
  let phase2Call = 0;
  let storyboardCall = 0;
  return {
    hits,
    chatCalls: () => hits.filter((hit) => hit.path === '/v1/chat/completions'),
    async handler(request: IncomingMessage, response: ServerResponse) {
      const url = new URL(request.url || '/', 'http://mock');
      const raw = await readBody(request);
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      hits.push({ path: url.pathname, body });

      if (url.pathname === '/v1/models') {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ data: [{ id: 'mock-chat' }] }));
        return;
      }
      if (url.pathname !== '/v1/chat/completions') {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: { message: `unexpected ${url.pathname}` } }));
        return;
      }

      const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
      const hasTools = Array.isArray(body.tools) && (body.tools as unknown[]).length > 0;
      let text: string;
      let toolCalls: Array<{ id: string; type: string; function: { name: string; arguments: string } }> = [];

      if (hasTools) {
        // agent 分支：根据对话里已经出现过的工具结果决定下一步。
        const serialized = JSON.stringify(messages);
        const runIdMatch = /"id"\s*:\s*(\d+)/.exec(serialized) || /run_id["\\:\s]+(\d+)/.exec(serialized);
        const runId = runIdMatch ? Number(runIdMatch[1]) : 1;
        const call = (name: string, args: object) => {
          toolCalls = [
            { id: `call-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } },
          ];
          text = '';
        };
        if (!serialized.includes('awaiting_confirmation')) {
          call('analyze_video_reverse', { video_url: '/media/clip.mp4' });
        } else if (!/CONFIRMATION_REQUIRED|尚未确认/.test(serialized)) {
          // 第一阶段刚回来就急着编译：必须被工具层挡住。
          call('compile_video_reverse', { run_id: runId });
        } else if (!serialized.includes('"deliverable"')) {
          call('compile_video_reverse', { run_id: runId, user_confirmed: true });
        } else {
          text = '已经按确认结果编译完成。';
        }
      } else {
        // video-reverse 分支：第一阶段与第二阶段各自按序取脚本。
        const systemText = String((messages.find((message) => message.role === 'system')?.content as string) || '');
        const isStoryboardVideoPlan = systemText.includes('复刻镜头计划编译师');
        const isCompile = systemText.includes('MiniMax H3 提示词编译师');
        if (isStoryboardVideoPlan) {
          text = scripts.storyboard[Math.min(storyboardCall++, scripts.storyboard.length - 1)];
        } else if (isCompile) {
          text = scripts.phase2[Math.min(phase2Call, scripts.phase2.length - 1)];
          phase2Call += 1;
        } else {
          text = scripts.phase1[Math.min(phase1Call, scripts.phase1.length - 1)];
          phase1Call += 1;
        }
      }

      if (response.destroyed || response.writableEnded) return;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          model: 'mock-chat',
          choices: [
            {
              finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
              message: { role: 'assistant', content: text!, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
            },
          ],
          usage: { prompt_tokens: 42, completion_tokens: 7 },
        }),
      );
    },
  };
}

interface Harness {
  baseUrl: string;
  mediaDir: string;
  chat: ReturnType<typeof startMockChatGateway>;
  cleanup: () => Promise<void>;
}

async function startHarness(phase1: string[], phase2: string[], storyboard = [STORYBOARD_VIDEO_PLAN]): Promise<Harness> {
  const chat = startMockChatGateway({ phase1, phase2, storyboard });
  const chatPort = await getFreePort();
  const chatServer = createServer(chat.handler);
  await new Promise<void>((resolve) => chatServer.listen(chatPort, '127.0.0.1', resolve));

  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-video-reverse-'));
  const mediaDir = path.join(tempDir, 'media');
  await fs.mkdir(mediaDir, { recursive: true });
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
        DB_PATH: path.join(tempDir, 'test.db'),
        MEDIA_DIR: mediaDir,
        PUBLIC_BASE_URL: baseUrl,
        XAI_API_BASE_URL: `http://127.0.0.1:${chatPort}`,
        XAI_API_KEY: 'test-chat-key',
        XAI_CHAT_MODEL: 'mock-chat',
        AGENT_MAX_TOOL_CALLS: '4',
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

  return { baseUrl, mediaDir, chat, cleanup };
}

async function postJson(url: string, body: unknown) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('视频反推 HTTP 契约', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  const harness = await startHarness([PHASE1_UNDERSTANDING, PHASE1_UNDERSTANDING], [
    PHASE2_I2V_DELIVERABLE,
    PHASE2_T2VA_MALFORMED,
  ]);
  t.after(() => harness.cleanup());

  // -------------------------------------------------------------------
  // 模式目录
  // -------------------------------------------------------------------
  const modes = await (await fetch(`${harness.baseUrl}/api/video-reverse/modes`)).json() as {
    modes: string[];
    max_duration_seconds: number;
  };
  assert.deepEqual(modes.modes, ['AUTO', 'T2VA', 'I2V', 'DUAL']);
  assert.equal(modes.max_duration_seconds, 15);

  // -------------------------------------------------------------------
  // 第一阶段：观察 + 复述，不交付提示词
  // -------------------------------------------------------------------
  const analyzeResponse = await postJson(`${harness.baseUrl}/api/video-reverse/analyze`, {
    video_url: '/media/clip.mp4',
    instruction: '保留切换的瞬间',
  });
  assert.equal(analyzeResponse.status, 201);
  const analyzed = (await analyzeResponse.json()) as {
    id: number;
    status: string;
    probe: { durationSeconds: number; fps: number; hasAudio: boolean };
    frames: Array<{ index: number; ptsSeconds: number; url: string }>;
    understanding: {
      interactionStatus: string;
      restatement: string;
      keyQuestions: string[];
      facts: Array<{ state: string; channel: string }>;
      leakedDeliverable: boolean;
    };
    deliverable: unknown;
  };
  assert.equal(analyzed.status, 'awaiting_confirmation');
  assert.equal(analyzed.understanding.interactionStatus, 'WAITING_FOR_CONFIRMATION');
  assert.equal(analyzed.understanding.leakedDeliverable, false);
  // 确认前绝不能有交付物。
  assert.equal(analyzed.deliverable, null);
  assert.match(analyzed.understanding.restatement, /红色/);
  assert.ok(analyzed.understanding.keyQuestions.length >= 1);
  // 事实带着状态与通道，而不是无来源的断言。
  assert.ok(analyzed.understanding.facts.some((fact) => fact.state === 'observed' && fact.channel === 'frame'));

  // 时间事实来自真实探测与抽帧。
  assert.ok(Math.abs(analyzed.probe.durationSeconds - 6) < 0.15);
  assert.equal(analyzed.probe.fps, 10);
  assert.equal(analyzed.probe.hasAudio, true);
  assert.ok(analyzed.frames.length >= 2);
  assert.ok(analyzed.frames[0].ptsSeconds <= 0.2);
  for (const frame of analyzed.frames) {
    assert.match(frame.url, /^\/media\/video-reverse\/\d+\/frames\//);
  }

  // 帧确实以图片形式发给了模型：看图这一步不能是空喊。
  const phase1Hit = harness.chat.chatCalls().find((hit) => {
    const messages = hit.body.messages as Array<Record<string, unknown>>;
    const system = String(messages.find((message) => message.role === 'system')?.content || '');
    return system.includes('视频反推分析师');
  });
  assert.ok(phase1Hit, '应当发生一次视频反推理解调用');
  const phase1Content = (phase1Hit.body.messages as Array<{ role: string; content: unknown }>).find(
    (message) => message.role === 'user',
  )?.content as Array<{ type: string; image_url?: { url: string } }>;
  const imageParts = phase1Content.filter((part) => part.type === 'image_url');
  assert.ok(imageParts.length >= 2, '抽出的帧必须作为图片进入模型请求');
  assert.ok(imageParts.every((part) => String(part.image_url?.url).startsWith('data:image/jpeg;base64,')));
  // 时间事实也要进提示，否则模型只能凭空猜
  const phase1Text = String((phase1Content.find((part) => part.type === 'text') as { text?: string } | undefined)?.text || '');
  assert.match(phase1Text, /PTS/);

  // 落库的帧只有 URL，没有 base64（沿用媒体纪律）。
  const detail = (await (await fetch(`${harness.baseUrl}/api/video-reverse/runs/${analyzed.id}`)).json()) as {
    frames: Array<{ url: string }>;
    understanding: unknown;
  };
  assert.equal(JSON.stringify(detail).includes('base64'), false);
  assert.equal(detail.frames.length, analyzed.frames.length);

  // -------------------------------------------------------------------
  // 确认门：未确认就编译必须被拒
  // -------------------------------------------------------------------
  const premature = await postJson(`${harness.baseUrl}/api/video-reverse/runs/${analyzed.id}/compile`, {});
  assert.equal(premature.status, 409);
  const prematureBody = (await premature.json()) as { error: { code: string } };
  assert.equal(prematureBody.error.code, 'VIDEO_REVERSE_CONFIRMATION_REQUIRED');

  // 确认必须先给出明确意图。
  const noIntent = await postJson(`${harness.baseUrl}/api/video-reverse/runs/${analyzed.id}/confirm`, {});
  assert.equal(noIntent.status, 400);

  // -------------------------------------------------------------------
  // 确认（带纠正）→ 编译
  // -------------------------------------------------------------------
  const confirmResponse = await postJson(`${harness.baseUrl}/api/video-reverse/runs/${analyzed.id}/confirm`, {
    confirmed: true,
    corrections: '切换允许做成渐变，不需要闪白。',
  });
  assert.equal(confirmResponse.status, 200);
  const confirmed = (await confirmResponse.json()) as {
    status: string;
    confirmation: { confirmedAt: string; corrections: string; source: string };
  };
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.confirmation.source, 'user-api');
  assert.match(confirmed.confirmation.corrections, /渐变/);

  const compileResponse = await postJson(`${harness.baseUrl}/api/video-reverse/runs/${analyzed.id}/compile`, {
    mode: 'I2V',
  });
  assert.equal(compileResponse.status, 200);
  const compiled = (await compileResponse.json()) as {
    status: string;
    frame_count?: number;
    deliverable: {
      mode: string;
      durationSeconds: number;
      t2va: string | null;
      i2v: { shots: Array<{ index: number; motionPrompt: string }>; assemblyNotes: string[] } | null;
      audioHandoff: string;
      validation: { ok: boolean; message?: string };
    };
  };
  assert.equal(compiled.status, 'compiled');
  assert.equal(compiled.deliverable.mode, 'I2V');
  assert.equal(compiled.deliverable.t2va, null);
  assert.equal(compiled.deliverable.i2v?.shots.length, 2);
  // 逐镜生产包不适用单块 H3 校验，标记为不适用而不是假装通过。
  assert.equal(compiled.deliverable.validation.ok, true);
  assert.match(String(compiled.deliverable.validation.message), /不适用/);
  assert.match(compiled.deliverable.audioHandoff, /原声/);

  // 第二阶段请求里必须带上用户纠正，否则纠正等于没发生。
  const phase2Hit = harness.chat.chatCalls().find((hit) => {
    const messages = hit.body.messages as Array<Record<string, unknown>>;
    const system = String(messages.find((message) => message.role === 'system')?.content || '');
    return system.includes('提示词编译师');
  });
  assert.ok(phase2Hit);
  const phase2UserMessage = (phase2Hit.body.messages as Array<{ role: string; content: unknown }>).find(
    (message) => message.role === 'user',
  );
  const phase2User = (Array.isArray(phase2UserMessage?.content) ? (phase2UserMessage!.content as Array<{ type: string; text?: string }>) : [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text || '')
    .join('\n');
  assert.match(phase2User, /渐变/);

  // -------------------------------------------------------------------
  // 第二次运行：走 http 下载路径，并验证「校验失败不冒充通过」
  // -------------------------------------------------------------------
  const sourcePort = await getFreePort();
  const clipBytes = await fs.readFile(path.join(harness.mediaDir, 'clip.mp4'));
  const sourceServer = createServer((request, response) => {
    if (request.method === 'HEAD') {
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(clipBytes.length));
      response.end();
      return;
    }
    response.setHeader('content-type', 'video/mp4');
    response.end(clipBytes);
  });
  await new Promise<void>((resolve) => sourceServer.listen(sourcePort, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => sourceServer.close(() => resolve())));

  const remoteResponse = await postJson(`${harness.baseUrl}/api/video-reverse/analyze`, {
    video_url: `http://127.0.0.1:${sourcePort}/clip.mp4`,
    mode: 'T2VA',
  });
  assert.equal(remoteResponse.status, 201);
  const remote = (await remoteResponse.json()) as { id: number; source_kind: string; frames: unknown[] };
  assert.equal(remote.source_kind, 'url');
  // 下载的源片落在该 run 的子目录里（存储统计只遍历顶层，不会被当孤儿删掉）。
  const downloaded = await fs.stat(
    path.join(harness.mediaDir, 'video-reverse', String(remote.id), 'source.mp4'),
  );
  assert.ok(downloaded.size > 0);
  assert.ok(remote.frames.length >= 2);

  await postJson(`${harness.baseUrl}/api/video-reverse/runs/${remote.id}/confirm`, { confirmed: true });
  const badCompile = await postJson(`${harness.baseUrl}/api/video-reverse/runs/${remote.id}/compile`, {});
  assert.equal(badCompile.status, 200);
  const bad = (await badCompile.json()) as {
    deliverable: { t2va: string | null; validation: { ok: boolean; message?: string } };
  };
  // 关键的诚实性：格式不合规时如实报失败，而不是声称已完成。
  assert.equal(bad.deliverable.validation.ok, false);
  assert.ok(String(bad.deliverable.validation.message).length > 0);

  // -------------------------------------------------------------------
  // 入参校验与列表、删除
  // -------------------------------------------------------------------
  assert.equal((await postJson(`${harness.baseUrl}/api/video-reverse/analyze`, {})).status, 400);
  assert.equal(
    (await postJson(`${harness.baseUrl}/api/video-reverse/analyze`, { video_url: '/media/clip.mp4', duration_seconds: 99 }))
      .status,
    400,
  );
  assert.equal(
    (await postJson(`${harness.baseUrl}/api/video-reverse/analyze`, { video_url: '/media/clip.mp4', frame_limit: 999 }))
      .status,
    400,
  );
  assert.equal(
    (await postJson(`${harness.baseUrl}/api/video-reverse/analyze`, { video_url: '/media/does-not-exist.mp4' })).status,
    404,
  );

  const list = (await (await fetch(`${harness.baseUrl}/api/video-reverse/runs`)).json()) as {
    runs: Array<{ id: number }>;
    total: number;
  };
  assert.ok(list.total >= 2);
  assert.ok(list.runs.some((run) => run.id === analyzed.id));

  const deleteResponse = await fetch(`${harness.baseUrl}/api/video-reverse/runs/${remote.id}`, { method: 'DELETE' });
  assert.equal(deleteResponse.status, 200);
  // 删除记录同时清掉该 run 的子目录，不留垃圾帧。
  await assert.rejects(() => fs.stat(path.join(harness.mediaDir, 'video-reverse', String(remote.id))));
});

test('视频反推：agent 不能替用户确认', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  const harness = await startHarness([PHASE1_UNDERSTANDING], [PHASE2_I2V_DELIVERABLE]);
  t.after(() => harness.cleanup());

  const sessionResponse = await postJson(`${harness.baseUrl}/api/agent/sessions`, { title: '反推测试' });
  assert.equal(sessionResponse.status, 201);
  const session = (await sessionResponse.json()) as { id: number };

  const turnResponse = await postJson(`${harness.baseUrl}/api/agent/sessions/${session.id}/turn`, {
    text: '把这个视频反推一下',
  });
  assert.equal(turnResponse.status, 200);
  const turn = (await turnResponse.json()) as {
    status: string;
    steps: Array<{
      kind: string;
      isError?: boolean;
      result?: unknown;
      toolCall?: { name?: string };
    }>;
  };

  // tool_result 步骤本身不带工具名，必须与紧邻的 tool_call 配对。
  const outcomes: Array<{ name: string; isError: boolean; payload: string }> = [];
  let pendingName = '';
  for (const step of turn.steps) {
    if (step.kind === 'tool_call') pendingName = step.toolCall?.name || '';
    if (step.kind === 'tool_result') {
      outcomes.push({ name: pendingName, isError: step.isError === true, payload: JSON.stringify(step.result) });
    }
  }

  // 第一次编译必须失败：模型还没拿到用户确认就想推进。
  const premature = outcomes.find((entry) => entry.name === 'compile_video_reverse' && entry.isError);
  assert.ok(premature, `未确认的编译必须被工具层拒绝，实际：${JSON.stringify(turn)}`);
  assert.match(premature.payload, /尚未确认|CONFIRMATION_REQUIRED/);

  // 拿到用户转述确认后才允许编译通过。
  const confirmedCompile = outcomes.find((entry) => entry.name === 'compile_video_reverse' && !entry.isError);
  assert.ok(confirmedCompile, `确认后应当允许编译，实际：${JSON.stringify(turn)}`);

  // 确认来源必须诚实记录为 agent 转述，而不是伪装成用户直接确认。
  const runs = (await (await fetch(`${harness.baseUrl}/api/video-reverse/runs`)).json()) as {
    runs: Array<{ id: number; status: string; confirmation: { source?: string } | null }>;
  };
  const compiled = runs.runs.find((run) => run.status === 'compiled');
  assert.ok(compiled, `应当有一条已编译记录，实际：${JSON.stringify(runs.runs)}`);
  assert.equal(compiled.confirmation?.source, 'agent-relayed');
});

test('视频复刻工作台：区间分析、确认与统一镜头计划', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  const harness = await startHarness([PHASE1_UNDERSTANDING], [PHASE2_I2V_DELIVERABLE]);
  t.after(() => harness.cleanup());

  const analyze = await postJson(`${harness.baseUrl}/api/storyboard/video/analyze`, {
    video_url: '/media/clip.mp4',
    start_seconds: 0,
    end_seconds: 6,
    duration_seconds: 6,
    aspect_ratio: '16:9',
    image_urls: [],
    bindings: [],
    instruction: '保留颜色切换，不添加新事件',
  });
  assert.equal(analyze.status, 201);
  const analyzed = await analyze.json() as {
    id: number;
    input: { start_seconds: number; end_seconds: number };
    understanding: { shots: Array<{ startSeconds: number; endSeconds: number }> };
    frames: Array<{ ptsSeconds: number }>;
  };
  assert.equal(analyzed.input.end_seconds - analyzed.input.start_seconds, 6);
  assert.equal(analyzed.understanding.shots.length, 2);
  assert.equal(analyzed.understanding.shots[0].startSeconds, 0);
  assert.equal(analyzed.understanding.shots[1].endSeconds, 6);
  assert.ok(analyzed.frames.every(frame => frame.ptsSeconds >= 0 && frame.ptsSeconds <= 6));

  const invalidRange = await postJson(`${harness.baseUrl}/api/storyboard/video/analyze`, {
    video_url: '/media/clip.mp4', start_seconds: 0, end_seconds: 3,
    duration_seconds: 6, aspect_ratio: '16:9', image_urls: [], bindings: [],
  });
  assert.equal(invalidRange.status, 400);

  const plan = await postJson(`${harness.baseUrl}/api/storyboard/video/${analyzed.id}/plan`, { confirmed: true });
  assert.equal(plan.status, 200);
  const compiled = await plan.json() as {
    plan: { duration_seconds: number; shots: Array<{ duration_sec: number; source?: { start_seconds: number; end_seconds: number; run_id: number } }> };
  };
  assert.equal(compiled.plan.duration_seconds, 6);
  assert.deepEqual(compiled.plan.shots.map(shot => shot.duration_sec), [3, 3]);
  assert.equal(compiled.plan.shots[0].source?.start_seconds, 0);
  assert.equal(compiled.plan.shots[1].source?.end_seconds, 6);
  assert.equal(compiled.plan.shots[0].source?.run_id, analyzed.id);
});

test('视频复刻：非零原片区间、图片用途校验与同步重试', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async (t) => {
  const understanding = JSON.parse(PHASE1_UNDERSTANDING);
  understanding.shots[0].start_seconds = 1;
  understanding.shots[1].end_seconds = 5;
  const appearancePlan = JSON.parse(STORYBOARD_VIDEO_PLAN);
  for (const shot of appearancePlan.shots) shot.references = [{ image: 1, role: 'scene', use: '只替换场景背景', avoid: '不改变原片动作顺序' }];
  const wrongRole = structuredClone(appearancePlan);
  wrongRole.shots[0].references[0].role = 'identity';
  const badSync = { ...appearancePlan, shots: appearancePlan.shots.slice(0, 1) };
  const validSync = structuredClone(appearancePlan);
  validSync.shots[0].duration_sec = 4;
  validSync.shots[1].duration_sec = 2;
  const harness = await startHarness([JSON.stringify(understanding)], [], [wrongRole, appearancePlan, badSync, validSync].map(plan => JSON.stringify(plan)));
  t.after(() => harness.cleanup());
  await fs.copyFile(path.join(process.cwd(), 'src/assets/hero.png'), path.join(harness.mediaDir, 'appearance.png'));
  const analyze = await postJson(`${harness.baseUrl}/api/storyboard/video/analyze`, {
    video_url: '/media/clip.mp4', start_seconds: 1, end_seconds: 5,
    duration_seconds: 6, aspect_ratio: '16:9', image_urls: ['/media/appearance.png'], bindings: [{ image: 1, target: 'scene' }],
  });
  assert.equal(analyze.status, 201);
  const analysis = await analyze.json() as { id: number; frames: Array<{ ptsSeconds: number }> };
  assert.ok(analysis.frames.every(frame => frame.ptsSeconds >= 1 && frame.ptsSeconds < 5));
  const callCount = harness.chat.chatCalls().length;
  const premature = await postJson(`${harness.baseUrl}/api/storyboard/video/${analysis.id}/plan`, {});
  assert.equal(premature.status, 409);
  assert.equal(harness.chat.chatCalls().length, callCount, '未确认时不得调用编译模型');
  const rejected = await postJson(`${harness.baseUrl}/api/storyboard/video/${analysis.id}/plan`, { confirmed: true, corrections: '保留硬切，不做渐变。' });
  assert.equal(rejected.status, 502);
  assert.match(JSON.stringify(await rejected.json()), /STORYBOARD_VIDEO_REFERENCE_INVALID/);
  const retry = await postJson(`${harness.baseUrl}/api/storyboard/video/${analysis.id}/plan`, {});
  assert.equal(retry.status, 200);
  const compiled = await retry.json() as {
    plan: { shots: Array<{ duration_sec: number; source: { start_seconds: number; end_seconds: number }; references: Array<{ image: number; role: string }> }> };
    reference_images: string[]; reference_labels: string[];
  };
  assert.deepEqual(compiled.plan.shots.map(shot => shot.duration_sec), [3, 3]);
  assert.deepEqual(compiled.plan.shots.map(shot => [shot.source.start_seconds, shot.source.end_seconds]), [[1, 3], [3, 5]]);
  assert.equal(compiled.reference_images[0], '/media/appearance.png');
  assert.equal(compiled.reference_labels[0], '场景');
  assert.ok(compiled.reference_images.length <= 12);
  for (const shot of compiled.plan.shots) {
    assert.ok(shot.references.some(reference => reference.image === 1 && reference.role === 'scene'));
    assert.ok(shot.references.some(reference => reference.image > 1 && reference.role === 'motion'));
  }
  const failedSync = await postJson(`${harness.baseUrl}/api/storyboard/video/${analysis.id}/plan`, { source_prompt: '第一镜四秒，第二镜两秒，保留原片硬切和参考场景。' });
  assert.equal(failedSync.status, 502);
  const syncedResponse = await postJson(`${harness.baseUrl}/api/storyboard/video/${analysis.id}/plan`, { source_prompt: '第一镜四秒，第二镜两秒，保留原片硬切和参考场景。' });
  assert.equal(syncedResponse.status, 200);
  const synced = await syncedResponse.json() as typeof compiled;
  assert.deepEqual(synced.plan.shots.map(shot => shot.duration_sec), [4, 2]);
  assert.deepEqual(synced.plan.shots.map(shot => shot.source), compiled.plan.shots.map(shot => shot.source), '同步正文不得改写原片证据区间');
  const compileHit = harness.chat.chatCalls().at(-1)!;
  const compileText = JSON.stringify(compileHit.body.messages);
  assert.match(compileText, /保留硬切，不做渐变/);
  assert.match(compileText, /第一镜四秒/);
});
