import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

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

/** Text-to-video H3 draft (three official sections) that passes the validator. */
const h3TextDraft = [
  'integrated_multimodal_description:',
  '写实电影质感，室内自然光，竖屏构图。',
  '[Shot 1] 女人站在窗边，回头看向镜头。',
  '[Shot 2] At 00:03.000, 她转身走向房门并离开画面。',
  '',
  'overall_soundscape:',
  '安静的室内底噪与轻微脚步声。',
  '',
  'non_diegetic_music:',
  'N/A',
].join('\n');

/** Same draft missing the last required section, so only the format repair can save it. */
const h3BrokenDraft = h3TextDraft.slice(0, h3TextDraft.indexOf('non_diegetic_music:')).trimEnd();

const shotPlan = [
  '00:00.000 【固定机位】 女人站在窗边回头。',
  '00:03.000 【跟拍】 她转身走向房门。',
].join('\n');

const refusal = '这一条我无法撰写。';

/**
 * One gateway that plays both roles: the Chat model that imitates / repairs the H3
 * format, and the AutoDL H3 workflow that receives the final prompt.
 */
async function startMockGateway() {
  const port = await getFreePort();
  const chats: Array<{ body: Record<string, unknown> }> = [];
  const creates: Array<{ body: Record<string, unknown> }> = [];
  const calls: Record<string, number> = {};
  let taskSeq = 0;

  const count = (marker: string) => {
    calls[marker] = (calls[marker] || 0) + 1;
    return calls[marker];
  };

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
      chats.push({ body });
      const serialized = JSON.stringify(body);
      const marker = serialized.includes('force h3 refusal twice')
        ? 'twice'
        : serialized.includes('force h3 refusal once')
          ? 'once'
          : serialized.includes('force h3 format repair')
            ? 'repair'
            : null;
      let content = '';
      if (serialized.includes('你是分镜师')) {
        content = shotPlan;
      } else if (serialized.includes('You are a strict MiniMax H3 prompt format repairer.')) {
        // 格式修复的请求里只有坏稿、没有源剧本，所以按调用次数判定：第一次拒答，第二次给出合法稿。
        content = count('repair') === 1 ? refusal : h3TextDraft;
      } else if (!marker) {
        content = 'unexpected chat call';
      } else if (serialized.includes('official MiniMax H3 prompt-writing contract')) {
        // 模仿：拒答一次后成功，或者连续两次拒答，或者交一份缺章节的坏稿。
        const seen = count(`writer:${marker}`);
        content = marker === 'repair'
          ? h3BrokenDraft
          : marker === 'once' && seen === 1
            ? refusal
            : marker === 'twice'
              ? refusal
              : h3TextDraft;
      } else {
        content = 'unexpected chat call';
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ model: 'mock-chat', choices: [{ finish_reason: 'stop', message: { content } }] }));
      return;
    }

    const createMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/(minimax_h3_.+)$/);
    if (request.method === 'POST' && createMatch) {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      creates.push({ body });
      taskSeq += 1;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: { task_id: `autodl-refusal-${taskSeq}`, status: 'QUEUED' },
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
  return { server, port, chats, creates, calls };
}

/**
 * Regression for "H3 格式修复 / H3 模仿 returned 这一条我无法撰写。": a refusal is not a
 * prompt. The same call is retried once; a refusal that survives the retry fails the
 * generation before any paid AutoDL submission instead of being sent as the video prompt.
 */
test('H3 imitation and format repair retry a refusal once, and never submit a refusal', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-h3-refusal-'));
  const mediaDir = path.join(tempDir, 'media');
  await fs.mkdir(mediaDir, { recursive: true });
  const mock = await startMockGateway();
  const baseUrl = `http://127.0.0.1:${await getFreePort()}`;

  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: new URL(baseUrl).port,
      DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      GENERATE_RATE_LIMIT: '100',
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'autodl-raw-token',
      XAI_HEALTH_PATH: '/docs/comfyui_api/',
      XAI_CHAT_MODEL: 'mock-chat',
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

  let submission = 0;
  const submit = async (source: string) => {
    submission += 1;
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': `h3-refusal-${submission}` },
      body: JSON.stringify({
        prompt: source,
        optimize_prompt: true,
        optimize_mode: 'h3_style',
        aspect_ratio: '16:9',
        resolution: '768p',
        duration: 6,
      }),
    });
    assert.equal(response.status, 202);
    const created = (await response.json()) as any;
    return waitForGeneration(baseUrl, created.id);
  };

  // 1) 模仿先拒答一次，重试拿到合法稿：照常完成，只花一次视频钱。
  const recovered = await submit('force h3 refusal once 女人在窗边回头');
  assert.equal(recovered.status, 'completed', recovered.error_message || '');
  const recoveredMeta = JSON.parse(recovered.meta_json) as Record<string, unknown>;
  assert.match(String(recoveredMeta.optimized_prompt), /integrated_multimodal_description:/);
  assert.doesNotMatch(String(recoveredMeta.optimized_prompt), /无法撰写/);
  assert.equal(mock.calls['writer:once'], 2, '拒答后必须原地重试一次');
  assert.equal(mock.creates.length, 1);
  assert.match(String(mock.creates[0].body.prompt), /integrated_multimodal_description:/);
  assert.doesNotMatch(String(mock.creates[0].body.prompt), /无法撰写/);

  // 2) 模仿连续两次拒答：在提交视频前失败，不把拒答当提示词送上游。
  const refused = await submit('force h3 refusal twice 女人在窗边回头');
  assert.equal(refused.status, 'failed');
  assert.equal(refused.error_code, 'CHAT_H3_STYLE_OPTIMIZE_FAILED');
  assert.match(String(refused.error_message), /拒写/);
  assert.match(String(refused.error_message), /这一条我无法撰写/);
  assert.equal(mock.calls['writer:twice'], 2, '连续拒答只重试一次');
  assert.equal(mock.creates.length, 1, '拒答落定时不得提交付费视频');

  // 3) 模仿交了缺章节的坏稿，格式修复第一次拒答、第二次修好：最终稿是修好的版本。
  const repaired = await submit('force h3 format repair 女人在窗边回头');
  assert.equal(repaired.status, 'completed', repaired.error_message || '');
  const repairedMeta = JSON.parse(repaired.meta_json) as Record<string, unknown>;
  assert.match(String(repairedMeta.optimized_prompt), /non_diegetic_music:/);
  assert.doesNotMatch(String(repairedMeta.optimized_prompt), /无法撰写/);
  assert.equal(mock.calls.repair, 2, '格式修复拒答后必须原地重试一次');
  assert.equal(mock.creates.length, 2);
  assert.match(String(mock.creates[1].body.prompt), /non_diegetic_music:/);
  assert.doesNotMatch(String(mock.creates[1].body.prompt), /无法撰写/);
});
