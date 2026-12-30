import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * #764 的端到端回归：创作栏选了「英文」，写手交出英文稿，`H3 语言修复` 却把整篇译回
 * 中文。根因是语言守卫的 target 没拿到 `prompt_language`，退回按源剧本（中文）判定。
 * 这里用本机 mock Chat 走完整链路，断言投给上游的视频提示词是英文。
 */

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
  for (let attempt = 0; attempt < 200; attempt += 1) {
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

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;

/** 写手只写 summary + 正文 + 两个声音段（清单模式下定义由装配器生成）。 */
const englishWriterDraft = [
  'summary:',
  '[reference generation] <Subject 1> waits on the rainy platform and then leaves.',
  '',
  'detailed_description:',
  'Live-action documentary texture, dim practical light, wet tiles and fine grain.',
  '[Shot 1] <Subject 1> stands at the platform edge while rain streaks the window behind.',
  '',
  'overall_soundscape:',
  'Rain hiss on the platform roof and footsteps fading toward the exit.',
  '',
  'non_diegetic_music:',
  'N/A',
].join('\n');

const chineseWriterDraft = [
  'summary:',
  '[reference generation] <Subject 1> 在雨夜站台等待，随后转身离开。',
  '',
  'detailed_description:',
  '实拍纪录片质感，低照度实用光源，湿透的瓷砖与细腻颗粒，无塑料磨皮、无美颜滤镜。',
  '[Shot 1] <Subject 1> 站在站台边缘，雨丝斜切过身后的车窗。',
  '',
  'overall_soundscape:',
  '雨点砸在站台雨棚上的密响，远处车流与脚步声逐渐远去。',
  '',
  'non_diegetic_music:',
  'N/A',
].join('\n');

/** 语言修复的回答：一份合法的英文 H3 全稿（六段式，单镜）。 */
const englishRepair = [
  'subject_definitions:',
  '<Subject 1>: a man in his forties with short grey hair; identity, face, hair, build and costume come only from <Picture 1>.',
  '',
  'summary:',
  '[reference generation] <Subject 1> waits on the rainy platform and then leaves.',
  '',
  'retention_analysis:',
  '<Subject 1> (appears in [Shot 1]): fully_preserved - his face, hair, build and costume stay consistent.',
  '',
  'detailed_description:',
  'Live-action documentary texture, dim practical light, wet tiles and fine grain.',
  '[Shot 1] <Subject 1> stands at the platform edge while rain streaks the window behind.',
  '',
  'overall_soundscape:',
  'Rain hiss on the platform roof and footsteps fading toward the exit.',
  '',
  'non_diegetic_music:',
  'N/A',
].join('\n');

/** H3 计划复用的夹具：两份同输入的生成必须命中同一份清单与分镜计划。 */
const CACHE_SHOT_PLAN = [
  '00:00.000 【低机位跟拍】<Subject 1> 沿湿滑街道向前走。',
  '00:04.000 【固定机位】<Subject 1> 停在门前。',
].join('\n');
const CACHE_WRITER_DRAFT = [
  'summary:',
  '[reference generation] <Subject 1> walks along a wet street and stops at a door.',
  '',
  'detailed_description:',
  'Live-action documentary texture, dim practical light, wet tiles and fine grain.',
  '[Shot 1] <Subject 1> walks along a wet street while streetlights reflect in puddles.',
  '[Shot 2] At 00:04.000, <Subject 1> stops in front of a door.',
  '',
  'overall_soundscape:',
  'Rain hiss and footsteps on wet pavement.',
  '',
  'non_diegetic_music:',
  'N/A',
].join('\n');

async function startMockGateway() {
  const port = await getFreePort();
  const chats: Array<{ body: Record<string, unknown> }> = [];
  const creates: Array<{ body: Record<string, unknown> }> = [];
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
      chats.push({ body });
      const serialized = JSON.stringify(body);
      const reply = (content: string) =>
        response.end(JSON.stringify({ model: 'mock-chat', choices: [{ finish_reason: 'stop', message: { content } }] }));
      response.setHeader('content-type', 'application/json');
      if (serialized.includes('CACHE-PROBE')) {
        if (serialized.includes('You are the subject binder for MiniMax H3 reference generation')) {
          reply(JSON.stringify({
            subjects: [{
              name: '林侦探',
              kind: 'character',
              pictures: [1],
              identity: '四十岁男性，短灰发，左眉有旧疤，深灰长风衣。',
              costume: '深灰长风衣',
              retention: 'fully_preserved',
            }],
          }));
          return;
        }
        if (serialized.includes('You translate the prose fields of a frozen MiniMax H3 subject manifest')) {
          reply(JSON.stringify({
            subjects: [{ id: 1, identity: 'a man in his forties with short grey hair', costume: 'a long dark-grey trench coat' }],
            anchors: [],
          }));
          return;
        }
        if (serialized.includes('你是分镜师')) {
          reply(CACHE_SHOT_PLAN);
          return;
        }
        reply(CACHE_WRITER_DRAFT);
        return;
      }
      if (serialized.includes('You are the subject binder for MiniMax H3 reference generation')) {
        reply(
          JSON.stringify({
            subjects: [
              {
                name: '林侦探',
                kind: 'character',
                pictures: [1],
                identity: '四十岁男性，短灰发，左眉有旧疤，深灰长风衣。',
                costume: '深灰长风衣',
                retention: 'fully_preserved',
              },
            ],
          }),
        );
        return;
      }
      if (serialized.includes('You translate the prose fields of a frozen MiniMax H3 subject manifest')) {
        reply(
          JSON.stringify({
            subjects: [
              {
                id: 1,
                identity: 'a man in his forties with short grey hair and an old scar over his left eyebrow',
                costume: 'a long dark-grey trench coat',
              },
            ],
            anchors: [],
          }),
        );
        return;
      }
      if (serialized.includes('You are a strict MiniMax H3 prompt language repairer')) {
        reply(englishRepair);
        return;
      }
      if (serialized.includes('official MiniMax H3 prompt-writing contract')) {
        reply(serialized.includes('CHINESE-WRITER') ? chineseWriterDraft : englishWriterDraft);
        return;
      }
      // 分镜计划：故意返回无法解析的内容，本次直接按剧本编译（与本次回归无关）。
      reply('no usable plan');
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
          data: { task_id: `autodl-language-${taskSeq}`, status: 'QUEUED' },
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

test('提示词语言选英文时，写手稿、语言修复与装配稿都不许回到中文', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-h3-language-'));
  const mediaDir = path.join(tempDir, 'media');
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
      DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      GENERATE_RATE_LIMIT: '100',
      CHAT_MONITOR_STREAM: '0',
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'test-token',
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
  const binding = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_lightx2v_no_pic' }),
  });
  assert.equal(binding.status, 200);

  const source = '雨夜车站，中年人靠在车窗旁等待，随后转身离开。';
  let submission = 0;
  const submit = async (prompt: string) => {
    submission += 1;
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': `h3-language-${submission}` },
      body: JSON.stringify({
        prompt,
        optimize_prompt: true,
        optimize_mode: 'h3_style',
        prompt_language: 'en',
        aspect_ratio: '16:9',
        resolution: '480p',
        duration: 6,
        reference_image_urls: ['data:image/png;base64,aW1hZ2UtMA=='],
      }),
    });
    assert.equal(response.status, 202);
    return waitForGeneration(baseUrl, ((await response.json()) as any).id);
  };

  // 1) 中文写手稿 + 显式英文：守卫必须把它译成英文，而不是按中文剧本"修复"成中文。
  const repaired = await submit(`${source} CHINESE-WRITER`);
  assert.equal(repaired.status, 'completed', repaired.error_message || '');
  const repairedMeta = JSON.parse(repaired.meta_json) as Record<string, unknown>;
  assert.equal(repairedMeta.prompt_language, 'en');

  const languageCalls = mock.chats.filter((hit) =>
    JSON.stringify(hit.body).includes('You are a strict MiniMax H3 prompt language repairer'),
  );
  assert.equal(languageCalls.length >= 1, true, '中文稿必须触发一次语言修复');
  for (const call of languageCalls) {
    const request = String((call.body.messages as Array<{ content: string }> | undefined)
      ?.map((message) => message.content)
      .join('\n') || JSON.stringify(call.body));
    assert.match(request, /Target prose language: English/);
    assert.doesNotMatch(request, /Target prose language: Chinese/);
  }

  const repairedPrompt = String(repairedMeta.optimized_prompt);
  const body = repairedPrompt.split('detailed_description:\n')[1].split('\n\noverall_soundscape:')[0];
  const definitions = repairedPrompt.split('subject_definitions:\n')[1].split('\n\nsummary:')[0];
  assert.doesNotMatch(body, CJK, '英文目标下正文不许残留中文');
  assert.doesNotMatch(definitions, CJK, '英文目标下 subject_definitions 不许残留中文档案原文');
  assert.match(definitions, /come only from <Picture 1>/);

  // 2) 英文写手稿：一次语言修复都不该发生。
  const clean = await submit(`${source} ENGLISH-WRITER`);
  assert.equal(clean.status, 'completed', clean.error_message || '');
  const cleanMeta = JSON.parse(clean.meta_json) as Record<string, unknown>;
  const callsBefore = languageCalls.length;
  const callsAfter = mock.chats.filter((hit) =>
    JSON.stringify(hit.body).includes('You are a strict MiniMax H3 prompt language repairer'),
  ).length;
  assert.equal(callsAfter, callsBefore, '英文稿在 en 目标下不该再被"修复"');
  assert.doesNotMatch(String(cleanMeta.optimized_prompt), CJK);

  // 两次生成真正投给 AutoDL 的提示词都是英文。
  assert.equal(mock.creates.length, 2);
  for (const create of mock.creates) {
    const prompt = String(create.body.prompt);
    assert.match(prompt, /^subject_definitions:/m);
    assert.doesNotMatch(prompt.split('overall_soundscape:\n')[1] || '', CJK);
  }
});

test('同输入的 H3 请求复用素材清单与分镜计划，不再重复调用对应的 Chat', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-h3-cache-'));
  const mediaDir = path.join(tempDir, 'media');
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
      DB_PATH: path.join(tempDir, 'test.db'),
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      GENERATE_RATE_LIMIT: '100',
      CHAT_MONITOR_STREAM: '0',
      XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`,
      XAI_API_KEY: 'test-token',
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
  const binding = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_lightx2v_no_pic' }),
  });
  assert.equal(binding.status, 200);

  const prompt = 'CACHE-PROBE 雨夜车站，中年人靠在车窗旁等待，随后转身离开。';
  let submission = 0;
  const submit = async () => {
    submission += 1;
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': `h3-cache-${submission}` },
      body: JSON.stringify({
        prompt,
        optimize_prompt: true,
        optimize_mode: 'h3_style',
        prompt_language: 'en',
        aspect_ratio: '16:9',
        resolution: '480p',
        duration: 10,
        reference_image_urls: ['data:image/png;base64,aW1hZ2UtMA=='],
      }),
    });
    assert.equal(response.status, 202);
    return waitForGeneration(baseUrl, ((await response.json()) as any).id);
  };

  const first = await submit();
  assert.equal(first.status, 'completed', first.error_message || '');
  const firstMeta = JSON.parse(first.meta_json) as any;
  assert.ok(firstMeta.optimize_metrics);
  const firstLookups = firstMeta.optimize_metrics.plan_cache as Array<{ name: string; hit: boolean }>;
  assert.deepEqual(
    firstLookups.filter((lookup) => lookup.name === 'subject_manifest' || lookup.name === 'shot_plan'),
    [{ name: 'subject_manifest', hit: false }, { name: 'shot_plan', hit: false }],
    'the first identical request fills both caches',
  );

  const second = await submit();
  assert.equal(second.status, 'completed', second.error_message || '');
  const secondMeta = JSON.parse(second.meta_json) as any;
  const secondLookups = secondMeta.optimize_metrics.plan_cache as Array<{ name: string; hit: boolean }>;
  assert.deepEqual(
    secondLookups.filter((lookup) => lookup.name === 'subject_manifest' || lookup.name === 'shot_plan'),
    [{ name: 'subject_manifest', hit: true }, { name: 'shot_plan', hit: true }],
    'the second identical request reuses both plans',
  );

  const withMarker = (system: string) => mock.chats.filter((hit) => {
    const serialized = JSON.stringify(hit.body);
    return serialized.includes(system) && serialized.includes('CACHE-PROBE');
  });
  assert.equal(withMarker('You are the subject binder for MiniMax H3 reference generation').length, 1,
    'the material manifest must be computed once for identical inputs');
  assert.equal(withMarker('你是分镜师').length, 1,
    'the shot plan must be computed once for identical inputs');
  assert.equal(mock.creates.length, 2, 'both generations still submit their own video request');
});
