import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CHAT_MAX_TOKENS } from '../server/chat-budget.js';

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
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/generations/${id}`);
    const item = (await response.json()) as any;
    if (item.status === 'completed' || item.status === 'failed') return item;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Generation #${id} did not finish`);
}

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

/** A valid full-reference H3 draft, so the only thing under test is the budget retry. */
const h3StyleContent = [
  'subject_definitions:',
  '<Subject 1> is the woman in a red coat beside a window in <Picture 1>.',
  '<Subject 2> is the man in a blue jacket on a station platform in <Picture 2>.',
  '',
  'summary:',
  '[reference generation] The target video stages the two distinct subjects without mixing their identities.',
  '',
  'retention_analysis:',
  '<Subject 1> (appears in [Shot 1]): fully_preserved - maintain the woman and red coat supplied by <Picture 1>.',
  '<Subject 2> (appears in [Shot 2]): fully_preserved - maintain the man and blue jacket supplied by <Picture 2>.',
  '',
  'detailed_description:',
  'The target video is live-action and cinematic with restrained natural lighting.',
  '[Shot 1] Begin with <Subject 1> from <Picture 1> beside the window with controlled cinematic motion.',
  '',
  '[Shot 2] At 00:03.000, cut to <Subject 2> from <Picture 2> on the station platform without transferring visual traits.',
  '',
  'overall_soundscape:',
  'A restrained environmental ambience synchronized with the movement.',
  '',
  'non_diegetic_music:',
  'A subtle cinematic score that supports the visual progression.',
].join('\n');

const timelineSource = '时间线回归。人物保持当前画面状态，镜头聚焦面部。[Shot 1] At 00:01.000往后一步，全身入画。[Shot 2] At 00:03.000, 全身正面，原地旋转一圈。';
const timelinePlan = [
  '00:00.000 【固定机位】 人物保持当前画面状态，面部近景。',
  '00:01.000 【固定机位】 人物往后一步，全身入画。',
  '00:03.000 【固定机位】 人物全身正面，原地旋转一圈。',
].join('\n');
const timelineContent = [
  'subject_definitions:',
  '<Subject 1> 是 <Picture 1> 中的人物，保持身份与服装一致。',
  '',
  'summary:',
  '[reference generation] 人物从面部近景发展到全身正面并完成原地旋转。',
  '',
  'retention_analysis:',
  '<Subject 1>：出现于 [Shot 1]、[Shot 2]、[Shot 3]，fully_preserved。',
  '',
  'detailed_description:',
  '竖屏写实室内视频，固定机位，保留自然皮肤与服装细节。',
  '[Shot 1] 固定机位，<Subject 1>保持当前画面状态，镜头聚焦面部。',
  '[Shot 2] At 00:01.000, 固定机位，<Subject 1>往后一步，全身入画。',
  '[Shot 3] At 00:03.000, 固定机位，<Subject 1>全身正面，原地旋转一圈。',
  '',
  'overall_soundscape:', '安静的室内底噪与轻微脚步声。',
  '',
  'non_diegetic_music:', 'N/A',
].join('\n');

/**
 * One gateway that plays both roles: the chat model that imitates the H3 format
 * (a reasoning model whose thinking is billed to `max_tokens`) and the AutoDL H3
 * workflow it hands the optimized prompt to.
 */
async function startMockGateway() {
  const port = await getFreePort();
  const chats: Array<{ path: string; body: Record<string, unknown> }> = [];
  const creates: Array<{ path: string; authorization: string; body: Record<string, unknown> }> = [];
  const h3ChatCalls: Record<string, number> = {};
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
      chats.push({ path: url.pathname, body });
      const serialized = JSON.stringify(body);
      response.setHeader('content-type', 'application/json');
      if (serialized.includes('时间线回归')) {
        const content = serialized.includes('subject binder for MiniMax H3 reference generation')
          ? JSON.stringify({ subjects: [{ name: '参考人物', kind: 'character', pictures: [1], identity: '参考图中的成年人物', retention: 'fully_preserved' }] })
          : serialized.includes('你是分镜师')
            ? timelinePlan
            : serialized.includes('实际改时')
              ? timelineContent.replace('00:03.000', '00:04.000')
              : timelineContent;
        response.end(JSON.stringify({ model: 'mock-chat', choices: [{ finish_reason: 'stop', message: { content } }] }));
        return;
      }
      // Only the H3-format imitation call is shaped like a reasoning model; the
      // legacy optimizer is not part of this scenario.
      if (!serialized.includes('official MiniMax H3 prompt-writing contract')) {
        response.end(
          JSON.stringify({
            model: 'mock-reasoning-chat',
            choices: [{ finish_reason: 'stop', message: { content: 'legacy optimized prompt' } }],
          }),
        );
        return;
      }
      const marker = serialized.includes('force h3 double truncation')
        ? 'double'
        : serialized.includes('force h3 truncate once')
          ? 'once'
          : null;
      if (marker) {
        const seen = (h3ChatCalls[marker] || 0) + 1;
        h3ChatCalls[marker] = seen;
        // The real shape of the failure: `length` with content '' because every
        // completion token went to `reasoning_content`.
        if (marker === 'double' || seen === 1) {
          response.end(
            JSON.stringify({
              model: 'mock-reasoning-chat',
              choices: [
                {
                  finish_reason: 'length',
                  message: { content: '', reasoning_content: 'SECRET-REASONING-TEXT' },
                },
              ],
            }),
          );
          return;
        }
      }
      response.end(
        JSON.stringify({
          model: 'mock-reasoning-chat',
          choices: [{ finish_reason: 'stop', message: { content: h3StyleContent } }],
        }),
      );
      return;
    }

    const createMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/(minimax_h3_.+)$/);
    if (request.method === 'POST' && createMatch) {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      creates.push({ path: url.pathname, authorization: String(request.headers.authorization || ''), body });
      taskSeq += 1;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: { task_id: `autodl-truncation-${taskSeq}`, status: 'QUEUED' },
          msg: '',
        }),
      );
      return;
    }

    const pollMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/result\/(autodl-.+)$/);
    if (request.method === 'GET' && pollMatch) {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: {
            task_id: pollMatch[1],
            status: 'SUCCESS',
            results: [
              {
                url: `http://127.0.0.1:${port}/outputs/${pollMatch[1]}.mp4`,
                type: 'video',
                file_type: 'mp4',
                output_type: 'output',
              },
            ],
          },
          msg: '',
        }),
      );
      return;
    }

    if (url.pathname.startsWith('/outputs/')) {
      const payload = Buffer.from(`mock video ${url.pathname}`);
      response.setHeader('content-type', 'video/mp4');
      response.setHeader('content-length', String(payload.length));
      response.end(payload);
      return;
    }

    response.statusCode = 404;
    response.end('not found');
  });

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { server, port, chats, creates };
}

/**
 * Regression for the reported "Chat H3 模仿未通过：LLM 未返回优化提示词，可能未通过内容审核"
 * failure: the Chat binding had been switched to a reasoning model (deepseek-flash)
 * whose hidden reasoning is billed to the same `max_tokens` budget as the rewrite.
 * With six reference images the budget ran out before any prose was emitted, the
 * upstream answered `finish_reason=length` with empty content, and GrokMaker blamed
 * content moderation. 预算现在一开口就是上限（`CHAT_MAX_TOKENS`），重试不再抬高额度，
 * 而是同额度再发一次——思考长度逐次抖动，第二次常常能落出正文；两次都截断才如实
 * 报预算截断。
 */
test('H3 timeline normalization reaches planning, compilation and the submitted video prompt', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-h3-timeline-'));
  const mock = await startMockGateway();
  const baseUrl = `http://127.0.0.1:${await getFreePort()}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: new URL(baseUrl).port,
      DB_PATH: path.join(tempDir, 'test.db'), MEDIA_DIR: path.join(tempDir, 'media'),
      PUBLIC_BASE_URL: baseUrl, GENERATE_RATE_LIMIT: '100', CHAT_MONITOR_STREAM: '0',
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`, XAI_API_KEY: 'test-token',
      XAI_HEALTH_PATH: '/docs/comfyui_api/', XAI_CHAT_MODEL: 'mock-chat',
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
  const binding = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_lightx2v_no_pic' }),
  });
  assert.equal(binding.status, 200);
  const submit = async (prompt: string) => {
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt,
        optimize_prompt: true,
        optimize_mode: 'h3_style',
        duration: 10,
        resolution: '768p',
        reference_image_urls: ['data:image/png;base64,dGltZWxpbmUtcmVm'],
      }),
    });
    assert.equal(response.status, 202);
    return waitForGeneration(baseUrl, ((await response.json()) as any).id);
  };
  const result = await submit(timelineSource);
  assert.equal(result.status, 'completed', result.error_message || '');
  const meta = JSON.parse(result.meta_json);
  assert.equal(meta.original_prompt, timelineSource, 'history retains the user script');
  assert.equal(meta.shot_plan, timelinePlan);
  const planner = mock.chats.find(hit => JSON.stringify(hit.body).includes('你是分镜师'));
  const writer = mock.chats.find(hit => JSON.stringify(hit.body).includes('official MiniMax H3 prompt-writing contract'));
  for (const call of [planner, writer]) {
    assert.ok(call);
    const request = JSON.stringify(call.body);
    assert.ok(request.includes('[Shot 1] 时间线回归。'));
    assert.ok(request.includes('[Shot 2] At 00:01.000往后一步'));
    assert.ok(request.includes('[Shot 3] At 00:03.000, 全身正面'));
  }
  assert.equal(mock.creates.length, 1);
  assert.match(String(mock.creates[0].body.prompt), /\[Shot 2\] At 00:01\.000,/);
  assert.match(String(mock.creates[0].body.prompt), /\[Shot 3\] At 00:03\.000,/);
  const moved = await submit(`${timelineSource} 实际改时`);
  assert.equal(moved.status, 'failed');
  assert.match(moved.error_message, /应为 00:03.000，实际 00:04.000/);
  assert.equal(mock.creates.length, 1, 'a real timestamp change must stop before video submission');
});

test('H3 imitation retries a reasoning-model budget cut instead of blaming content review', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-h3-truncation-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  await fs.mkdir(mediaDir, { recursive: true });
  const mock = await startMockGateway();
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
      XAI_API_KEY: 'autodl-raw-token',
      XAI_HEALTH_PATH: '/docs/comfyui_api/',
      XAI_CHAT_MODEL: 'mock-reasoning-chat',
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
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_lightx2v_no_pic' }),
  });
  assert.equal(bind.status, 200);

  const imageData0 = 'data:image/png;base64,aW1hZ2UtMA==';
  const imageData1 = 'data:image/jpeg;base64,aW1hZ2UtMQ==';
  let submission = 0;
  const submit = async (body: Record<string, unknown>) => {
    submission += 1;
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': `h3-truncation-${submission}` },
      body: JSON.stringify({
        optimize_prompt: true,
        optimize_mode: 'h3_style',
        aspect_ratio: '16:9',
        resolution: '768p',
        duration: 6,
        reference_image_urls: [imageData0, imageData1],
        ...body,
      }),
    });
    assert.equal(response.status, 202);
    const created = (await response.json()) as any;
    return waitForGeneration(baseUrl, created.id);
  };

  // 1) One truncated reply, then a successful retry: the paid generation must run.
  const recovered = await submit({ prompt: 'force h3 truncate once 妈妈和爸爸在宴会厅' });
  assert.equal(recovered.status, 'completed', recovered.error_message || '');
  const recoveredMeta = JSON.parse(recovered.meta_json) as Record<string, unknown>;
  assert.equal(recoveredMeta.optimize_provider, 'chat_h3_style');
  assert.match(String(recoveredMeta.optimized_prompt), /subject_definitions:/);
  assert.doesNotMatch(String(recoveredMeta.optimized_prompt), /SECRET-REASONING-TEXT/);
  assert.equal(recoveredMeta.optimize_error_code, null);
  assert.equal(mock.creates.length, 1);
  assert.match(String(mock.creates[0].body.prompt), /subject_definitions:/);
  assert.equal(mock.creates[0].authorization, 'autodl-raw-token');

  // The prompt text alone is not enough to identify the imitation call: the H3 shot
  // planner sends the same script through the same Chat binding, so counting by the
  // marker text used to also count the planner and read as an extra retry. Match the
  // writing contract instead — that is the call whose truncation is under test.
  const isH3Imitation = (hit: { body: Record<string, unknown> }) =>
    JSON.stringify(hit.body).includes('official MiniMax H3 prompt-writing contract');
  const onceHits = mock.chats.filter(
    (hit) => isH3Imitation(hit) && JSON.stringify(hit.body).includes('force h3 truncate once'),
  );
  assert.equal(onceHits.length, 2, 'the truncated H3 imitation must be retried exactly once');
  assert.equal(Number(onceHits[0].body.max_tokens), CHAT_MAX_TOKENS, '首稿预算必须一开口就是上限');
  assert.equal(
    Number(onceHits[1].body.max_tokens),
    CHAT_MAX_TOKENS,
    `重试不再抬高额度，只是同额度再发一次 (${onceHits[0].body.max_tokens} -> ${onceHits[1].body.max_tokens})`,
  );

  // 2) Both attempts truncated: fail with the real reason, before any AutoDL spend.
  const createsBefore = mock.creates.length;
  const exhausted = await submit({ prompt: 'force h3 double truncation 妈妈和爸爸在宴会厅' });
  assert.equal(exhausted.status, 'failed');
  assert.equal(exhausted.error_code, 'CHAT_H3_STYLE_OPTIMIZE_FAILED');
  assert.match(String(exhausted.error_message), /预算截断/);
  assert.doesNotMatch(String(exhausted.error_message), /内容审核/);
  assert.equal(exhausted.assets.at(-1).error_message, exhausted.error_message);
  assert.equal(mock.creates.length, createsBefore, 'a truncated optimization must not reach paid AutoDL');
  assert.equal(
    mock.chats.filter(
      (hit) => isH3Imitation(hit) && JSON.stringify(hit.body).includes('force h3 double truncation'),
    ).length,
    2,
    'the double-truncation case must stop after a single retry',
  );
});
