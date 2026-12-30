import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sqlite3 from 'sqlite3';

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

/**
 * A full-reference H3 draft that binds both prototype pictures in subject_definitions and both
 * voice samples in the shot text, mirroring the shape the H3 validator accepts.
 */
const boundH3Draft = [
  'subject_definitions:',
  '<Subject 1> is the woman in the red coat beside the window in <Picture 1>.',
  '<Subject 2> is the man in the blue jacket on the station platform in <Picture 2>.',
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
  '[Shot 1] Begin with <Subject 1> from <Picture 1> beside the window; she speaks (S1) with the timbre of <Audio 1>, her words taken only from the script, while parked cars drift past the glass and handheld instability shapes the frame.',
  '',
  '[Shot 2] At 00:03.000, cut to <Subject 2> from <Picture 2> on the station platform without transferring visual traits; he answers (S2) with the timbre of <Audio 2> and the same handheld instability continues.',
  '',
  'overall_soundscape:',
  'A restrained environmental ambience synchronized with the movement.',
  '',
  'non_diegetic_music:',
  'A subtle cinematic score that supports the visual progression.',
].join('\n');

/** The same draft with the second prototype's picture and voice sample dropped. */
const missingSecondCharacterDraft = boundH3Draft
  .split('\n')
  .filter((line) => !/<Picture 2>|<Audio 2>/.test(line))
  .join('\n');

const BEHAVIOR = {
  bound: 'bound',
  repairSucceeds: 'repair-succeeds',
  repairFails: 'repair-fails',
} as const;

/**
 * Mock Chat + AutoDL in one gateway. The Chat side plays the H3-format imitation and the
 * reference-binding repair pass; the AutoDL side records the prompt that would be billed.
 */
async function startMockGateway() {
  const port = await getFreePort();
  const chats: Array<{ body: Record<string, unknown> }> = [];
  const creates: Array<{ body: Record<string, unknown> }> = [];
  let taskSeq = 0;
  let replayDraft: string | null = null;
  let replayRepairDraft: string | null = null;
  let replayPlan: string | null = null;
  // The script only travels with the imitation call; the repair pass carries the draft alone,
  // so remember which writer behaviour this submission is exercising.
  let behavior: string = BEHAVIOR.bound;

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
      const isRepairPass = serialized.includes('reference-binding repairer');
      const isPlanner = serialized.includes('你是分镜师');
      const reply = isPlanner && replayPlan ? replayPlan : isRepairPass && replayRepairDraft ? replayRepairDraft : replayDraft;
      if (serialized.includes('writer drops a label for good')) behavior = BEHAVIOR.repairFails;
      else if (serialized.includes('writer drops a label')) behavior = BEHAVIOR.repairSucceeds;
      else if (serialized.includes('prototypes meet on the platform')) behavior = BEHAVIOR.bound;
      const dropBindings = behavior === BEHAVIOR.repairFails
        || (behavior === BEHAVIOR.repairSucceeds && !isRepairPass);
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          model: 'mock-h3-chat',
          choices: [{ finish_reason: 'stop', message: { content: reply ?? (dropBindings ? missingSecondCharacterDraft : boundH3Draft) } }],
        }),
      );
      return;
    }

    const createMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/(minimax_h3_.+)$/);
    if (request.method === 'POST' && createMatch) {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      creates.push({ body });
      taskSeq += 1;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ code: 'Success', data: { task_id: `autodl-character-${taskSeq}`, status: 'QUEUED' }, msg: '' }));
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
            results: [{ url: `http://127.0.0.1:${port}/outputs/${pollMatch[1]}.mp4`, type: 'video', file_type: 'mp4', output_type: 'output' }],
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
  return {
    server, port, chats, creates,
    setReplayDraft: (draft: string, repairDraft: string | null = null, plan: string | null = null) => {
      replayDraft = draft; replayRepairDraft = repairDraft; replayPlan = plan;
    },
  };
}

/**
 * 人物原型必须在开启优化时走 H3 结构改写：绑定编号由数组位置固定，旧版优化会把它当
 * 普通散文改写掉，而旧行为干脆把优化整个跳过，于是送上去的是没有 H3 结构的中文剧本。
 * 这里用零成本的 mock Chat + mock AutoDL 证明三条链路：
 * 1) 优化开启时写手拿到结构化人物简报，交给 AutoDL 的是带 <Picture N>/<Audio N> 的 H3 结构；
 * 2) 写手漏标签时先补写，补不回来就回退到确定性的原剧本，绝不发出丢绑定的提示词；
 * 3) 人物原型 + 旧版优化在花钱之前就以 400 拒绝。
 */
test('character profiles are optimized into H3 structure instead of being skipped', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-h3-character-'));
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
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_lightx2v_no_pic' }),
  });
  assert.equal(bind.status, 200);

  // Two prototypes, each with its own still and its own voice sample.
  const prototypes: Array<{ id: string; name: string }> = [];
  for (let index = 0; index < 2; index += 1) {
    const wav = Buffer.alloc(44 + 16000);
    wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
    for (let sample = 0; sample < 8000; sample += 1) {
      wav.writeInt16LE(Math.round(Math.sin(sample * 0.2) * (index + 1) * 1000), 44 + sample * 2);
    }
    const png = Buffer.concat([
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/QAAAABJRU5ErkJggg==', 'base64'),
      Buffer.from(`character-${index}`),
    ]);
    const created = await fetch(`${baseUrl}/api/character-profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: `角色${index + 1}`,
        description: `原型${index + 1}的固定身份描述`,
        imageUrl: `data:image/png;base64,${png.toString('base64')}`,
        audioUrl: `data:audio/wav;base64,${wav.toString('base64')}`,
      }),
    });
    assert.equal(created.status, 200);
    prototypes.push((await created.json()) as { id: string; name: string });
  }

  let submission = 0;
  const submit = async (prompt: string) => {
    submission += 1;
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': `h3-character-${submission}` },
      body: JSON.stringify({
        prompt,
        duration: 6,
        resolution: '768p',
        aspect_ratio: '16:9',
        optimize_prompt: true,
        optimize_mode: 'h3_style',
        character_ids: prototypes.map((profile) => profile.id),
      }),
    });
    assert.equal(response.status, 202);
    const created = (await response.json()) as any;
    return waitForGeneration(baseUrl, created.id);
  };

  // 1) Optimization runs and the billed prompt is H3 structure with both bindings intact.
  const optimized = await submit('Two prototypes meet on the platform; the woman walks to the window first.');
  assert.equal(optimized.status, 'completed', optimized.error_message || '');
  const optimizedMeta = JSON.parse(optimized.meta_json) as Record<string, unknown>;
  assert.equal(optimizedMeta.optimize_provider, 'chat_h3_style');
  assert.equal(optimizedMeta.optimize_mode, 'h3_style');
  assert.equal(optimizedMeta.optimize_prompt, true);
  assert.doesNotMatch(String(optimizedMeta.optimize_warning ?? ''), /身份绑定未通过/);

  assert.equal(mock.creates.length, 1);
  const billedPrompt = String(mock.creates[0].body.prompt);
  assert.match(billedPrompt, /^subject_definitions:/m);
  assert.match(billedPrompt, /retention_analysis:/);
  for (const label of ['<Picture 1>', '<Picture 2>', '<Audio 1>', '<Audio 2>']) {
    assert.ok(billedPrompt.includes(label), `the billed H3 prompt must keep ${label}`);
  }
  assert.equal(optimized.prompt, billedPrompt);
  assert.doesNotMatch(billedPrompt, /人物原型与本次素材对应关系/);

  // The writer received the frozen subject manifest, not a "define it yourself" brief.
  const styleCall = mock.chats.find((hit) => JSON.stringify(hit.body).includes('official MiniMax H3 prompt-writing contract'));
  assert.ok(styleCall, 'the H3-format imitation must be the call that produced the prompt');
  const styleCallText = JSON.stringify(styleCall.body);
  assert.match(styleCallText, /Subject-manifest rules/);
  assert.match(styleCallText, /Approved subject manifest/);
  assert.ok(styleCallText.includes('原型1的固定身份描述'));
  assert.ok(styleCallText.includes('原型2的固定身份描述'));
  assert.match(styleCallText, /<Subject 1>[：:]\s*原型1的固定身份描述[^"]{0,200}<Picture 1>/);
  assert.match(styleCallText, /<Subject 2>[：:]\s*原型2的固定身份描述[^"]{0,200}<Picture 2>/);

  // 2) A writer that drops bindings cannot lose them: the assembler re-renders
  //    subject_definitions/retention_analysis from the frozen manifest, so the billed
  //    prompt still binds both prototypes without spending a repair call.
  const repaired = await submit('writer drops a label: two prototypes cross paths on the platform.');
  assert.equal(repaired.status, 'completed', repaired.error_message || '');
  const repairedMeta = JSON.parse(repaired.meta_json) as Record<string, unknown>;
  assert.equal(repairedMeta.optimize_mode, 'h3_style');
  assert.doesNotMatch(String(repairedMeta.optimize_warning ?? ''), /身份绑定未通过/);
  const repairedPrompt = String(mock.creates[1].body.prompt);
  assert.ok(repairedPrompt.includes('<Picture 2>'), 'the assembler must restore the dropped picture label');
  assert.ok(repairedPrompt.includes('<Audio 2>'), 'the assembler must restore the dropped audio label');
  assert.match(repairedPrompt, /^subject_definitions:/m);
  assert.match(repairedPrompt, /<Subject 1>[：:][^\n]*<Picture 1>/);
  assert.match(repairedPrompt, /<Subject 2>[：:][^\n]*<Picture 2>/);
  assert.match(repairedPrompt, /<Subject 2>[^\n]*fully_preserved/);
  assert.equal(
    mock.chats.filter((hit) => JSON.stringify(hit.body).includes('reference-binding repairer')).length,
    0,
    '主表已存在的绑定不需要再花一次补写调用',
  );

  // 3) Even a writer that keeps dropping bindings still ships a fully bound prompt:
  //    identity binding is guaranteed by construction, not by a repair round.
  const unrepaired = await submit('writer drops a label for good: the two prototypes keep walking.');
  assert.equal(unrepaired.status, 'completed', unrepaired.error_message || '');
  const unrepairedMeta = JSON.parse(unrepaired.meta_json) as Record<string, unknown>;
  assert.equal(unrepairedMeta.optimize_mode, 'h3_style');
  assert.match(String(unrepairedMeta.optimize_warning), /分镜未真正绑定这些素材/);
  const fallbackPrompt = String(mock.creates[2].body.prompt);
  assert.ok(fallbackPrompt.includes('<Picture 2>') && fallbackPrompt.includes('<Audio 2>'));
  assert.match(fallbackPrompt, /<Subject 2>[：:][^\n]*<Picture 2>/);
  assert.equal(unrepaired.prompt, fallbackPrompt);

  // 4) Legacy optimization with prototypes is rejected before any paid submission.
  const createsBefore = mock.creates.length;
  const chatsBefore = mock.chats.length;
  const legacy = await fetch(`${baseUrl}/api/generate/video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'h3-character-legacy' },
    body: JSON.stringify({
      prompt: 'Two prototypes meet on the platform.',
      duration: 6,
      resolution: '768p',
      aspect_ratio: '16:9',
      optimize_prompt: true,
      optimize_mode: 'legacy',
      character_ids: prototypes.map((profile) => profile.id),
    }),
  });
  assert.equal(legacy.status, 400);
  const legacyPayload = (await legacy.json()) as any;
  assert.equal(legacyPayload.error.code, 'CHARACTER_OPTIMIZE_MODE_UNSUPPORTED');
  assert.equal(mock.creates.length, createsBefore, 'a rejected mode must not reach paid AutoDL');
  assert.equal(mock.chats.length, chatsBefore, 'a rejected mode must not spend a chat call');

  await t.test('task 408 optimizer dialogue errors are repaired automatically and the corrected video is submitted', async () => {
    const fixture = JSON.parse(await fs.readFile(new URL('./fixtures/h3-dialogue-408.json', import.meta.url), 'utf8'));
    const line = '我而家系广州，我需要三百人仔買飞返香港，salute';
    const draft = fixture.rendered.split('\n\n对白硬性规则：')[0];
    const profiles = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items;
    const referenceImageUrls = prototypes.map(profile => profiles.find((entry: any) => entry.id === profile.id).imageUrl);
    const referenceAudioUrls = [profiles.find((entry: any) => entry.id === prototypes[0].id).audioUrl];
    const replay = async (key: string) => {
      const response = await fetch(`${baseUrl}/api/generate/video`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify({ prompt: fixture.source, duration: 15, resolution: '768p', aspect_ratio: '9:16', optimize_prompt: true, optimize_mode: 'h3_style', reference_image_urls: referenceImageUrls, reference_audio_urls: referenceAudioUrls }) });
      assert.equal(response.status, 202);
      return waitForGeneration(baseUrl, (await response.json() as any).id);
    };
    mock.setReplayDraft(draft);
    const item = await replay('h3-dialogue-408-valid');
    assert.equal(item.status, 'completed', item.error_message || '');
    const request = mock.creates.at(-1)!;
    const prompt = String(request.body.prompt);
    assert.equal(prompt.split(line).length - 1, 1);
    assert.ok(prompt.includes(`<d>[Cantonese] ${line}</d>`));
    assert.ok(prompt.includes('(S1)') && prompt.includes('<Audio 1>'));
    assert.doesNotMatch(prompt, /对白硬性规则|逐字台词校验清单|<d \[/);
    assert.ok(prompt.trimEnd().endsWith('non_diegetic_music:\nN/A'));
    assert.equal(item.prompt, prompt);
    assert.equal(item.assets[0].prompt, prompt);
    assert.equal(JSON.parse(item.meta_json).optimize_provider, 'chat_h3_style');
    assert.ok(request.body.ref_audio_0);
    const beforeRepair = mock.creates.length;
    mock.setReplayDraft(draft.replace('</d> 最后', `</d> (S1)说 <d>[Cantonese] ${line}</d> 最后`));
    const duplicate = await replay('h3-dialogue-408-duplicate');
    assert.equal(duplicate.status, 'completed', duplicate.error_message || '');
    assert.equal(duplicate.error_code, null);
    assert.equal(mock.creates.length, beforeRepair + 1, 'repair submits exactly one new video');
    const duplicatePrompt = String(mock.creates.at(-1)!.body.prompt);
    assert.equal(duplicatePrompt.split(line).length - 1, 1);
    assert.match(duplicatePrompt, /subject_definitions:/);
    assert.equal(JSON.parse(duplicate.assets[0].input_json).dialogue_repair.method, 'inline');

    mock.setReplayDraft(draft.replace(line, '我想去北京。'));
    const rewritten = await replay('h3-dialogue-408-rewritten');
    assert.equal(rewritten.status, 'completed', rewritten.error_message || '');
    const rewrittenPrompt = String(mock.creates.at(-1)!.body.prompt);
    assert.equal(rewrittenPrompt.split(line).length - 1, 1);
    assert.doesNotMatch(rewrittenPrompt, /我想去北京/);
    assert.match(rewrittenPrompt, /subject_definitions:/);

    // The repair provider deliberately returns the same faulty draft: the original script
    // is submitted canonically, with references intact, instead of asking the user to retry.
    mock.setReplayDraft(draft.replace(/<d \[Cantonese\]>[\s\S]*?<\/d>/, ''));
    const chatsBeforeMissing = mock.chats.length;
    const missing = await replay('h3-dialogue-408-missing');
    assert.equal(missing.status, 'completed', missing.error_message || '');
    assert.equal(missing.error_code, null);
    assert.equal(mock.creates.length, beforeRepair + 3);
    const missingPrompt = String(mock.creates.at(-1)!.body.prompt);
    assert.equal(missingPrompt.split(line).length - 1, 1);
    assert.match(missingPrompt, /<d>\[Cantonese\]/);
    assert.ok(mock.creates.at(-1)!.body.ref_audio_0);
    assert.equal(JSON.parse(missing.meta_json).dialogue_repair.method, 'source');
    assert.equal(JSON.parse(missing.assets[0].input_json).dialogue_repair.method, 'source');
    assert.ok(mock.chats.slice(chatsBeforeMissing).some(hit => JSON.stringify(hit.body).includes('修复视频镜头正文')));
  });

  await t.test('#543 profiles stay outside planning prose and a name-only H3 draft is repaired before submission', async () => {
    const fixture = JSON.parse(await fs.readFile(new URL('./fixtures/h3-character-543.json', import.meta.url), 'utf8'));
    const existing = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items;
    const pictures = prototypes.map(profile => existing.find((entry: any) => entry.id === profile.id).imageUrl);
    const ids: string[] = [];
    for (const [index, character] of fixture.characters.entries()) {
      const response = await fetch(`${baseUrl}/api/character-profiles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: character.name, description: character.description, imageUrl: pictures[index] }) });
      assert.equal(response.status, 200);
      ids.push((await response.json() as any).id);
    }
    const plan = '00:00.000 【固定中景】 [@Emma] 与 [@Ama] 双手角力。\n00:05.000 【横移跟拍】 [@Emma] 绕到 [@Ama] 身后抱腰，然后完成德式背摔。';
    const repaired = fixture.rendered.replaceAll('<Subject Emma>', '<Subject 1>').replaceAll('<Subject Ama>', '<Subject 2>')
      .replace(/detailed_description:[\s\S]*?(?=overall_soundscape:)/, 'detailed_description:\n实拍训练馆，顶光照亮摔跤垫。\n[Shot 1] [@Emma] 与 [@Ama] 双手角力，汗水在发力时飞溅。\n[Shot 2] At 00:05.000, [@Emma] 绕到 [@Ama] 身后抱腰，随后德式背摔，[@Ama] 肩背落垫。\n\n');
    // 图片标签都在，故意保留数字 Subject 定义但让写手只用名字；人物检查必须发现它。
    const nameOnly = fixture.rendered.replaceAll('<Subject Emma>', '<Subject 1>').replaceAll('<Subject Ama>', '<Subject 2>');
    mock.setReplayDraft(nameOnly, repaired, plan);
    const chatsBefore = mock.chats.length;
    const createsBefore = mock.creates.length;
    const actionPicture = `data:image/png;base64,${Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/QAAAABJRU5ErkJggg==', 'base64'), Buffer.from('action')]).toString('base64')}`;
    const response = await fetch(`${baseUrl}/api/generate/video`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'character-543-regression' }, body: JSON.stringify({ prompt: fixture.source, duration: 15, resolution: '768p', aspect_ratio: '9:16', optimize_prompt: true, optimize_mode: 'h3_style', character_ids: ids, reference_image_urls: [actionPicture] }) });
    assert.equal(response.status, 202);
    const item = await waitForGeneration(baseUrl, (await response.json() as any).id);
    assert.equal(item.status, 'completed', item.error_message || '');
    assert.equal(mock.creates.length, createsBefore + 1);
    const submitted = String(mock.creates.at(-1)!.body.prompt);
    assert.ok(!submitted.includes('[@'));
    assert.ok(submitted.includes('[Shot 1] <Subject 1> 与 <Subject 2>'));
    assert.ok(submitted.includes('<Subject 1> <Picture 2>'));
    assert.ok(submitted.includes('<Subject 2> <Picture 3>'));
    for (const character of fixture.characters) assert.equal(submitted.split(character.description).length - 1, 1);
    const calls = mock.chats.slice(chatsBefore);
    const planner = calls.find(hit => JSON.stringify(hit.body).includes('你是分镜师'))!;
    const writer = calls.find(hit => JSON.stringify(hit.body).includes('official MiniMax H3 prompt-writing contract'))!;
    for (const character of fixture.characters) {
      assert.ok(!JSON.stringify(planner.body).includes(character.description));
      const user = (writer.body.messages as any[]).find(message => message.role === 'user');
      assert.ok(!JSON.stringify(user).includes(character.description));
    }
    assert.ok(calls.some(hit => JSON.stringify(hit.body).includes('reference-binding repairer')));
    const saved = JSON.parse(item.assets[0].input_json);
    assert.equal(saved.shot_plan, plan);
    assert.equal(saved.character_bindings[0].imageNumber, 2);
    assert.equal(saved.character_bindings[1].imageNumber, 3);
    assert.equal(item.prompt, submitted);
    assert.equal(item.assets[0].prompt, submitted);
  });

  await t.test('MV English production brief reaches the video gateway unchanged without generic H3 rewriting', async () => {
    const existing = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items;
    const voice = existing.find((entry: any) => entry.id === prototypes[0].id).audioUrl;
    const audioPath = voice.replace(/^\/media\//, '');
    const sceneName = 'mv-scene.png';
    await fs.writeFile(path.join(mediaDir, sceneName), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/QAAAABJRU5ErkJggg==', 'base64'));
    const concept = { title: 'MV', logline: '相遇', visual_world: '清晨码头', style_lead: '35mm电影感', characters: [{ name: '他', description: '男主' }, { name: '她', description: '女主' }], notes: [] };
    const beat = { segment_id: 'S01', section_label: 'Verse', visual: '两人在码头相遇', action: '他唱，她不唱', camera: '中景', lyric_focus: '', continuity: '开场' };
    const lines = [{ text: 'Babe, you came out of nowhere', start: 11.24, end: 12.96 }];
    const meta = { concept, auto_verify: false, manual_boundaries: [0, 14], lyrics_raw: lines[0].text,
      lead_singer_ids: [prototypes[0].id], character_ids: prototypes.map(person => person.id), character_bindings: prototypes.map(person => person.id),
      scenes: [{ id: 'pier', name: '码头', description: '清晨码头', imageUrl: `/media/${sceneName}` }],
      asr: { duration: 14, lines, words: [], clips: { S01: { audio_path: audioPath, lines, words: [] } } } };
    const db = new sqlite3.Database(dbPath);
    try {
      await new Promise<void>((resolve, reject) => db.run('INSERT INTO mv_jobs(id,title,status,production_timeline_seconds,aspect_ratio,resolution,meta_json) VALUES(1,?, ?,14,?, ?,?)', ['MV brief', 'segmented', '16:9', '768p', JSON.stringify(meta)], error => error ? reject(error) : resolve()));
      await new Promise<void>((resolve, reject) => db.run('INSERT INTO mv_segments(job_id,segment_id,position,start_seconds,end_seconds,duration_seconds,audio_path,plan_json) VALUES(1,?,0,0,14,14,?,?)', ['S01', audioPath, JSON.stringify(beat)], error => error ? reject(error) : resolve()));
    } finally { await new Promise<void>((resolve, reject) => db.close(error => error ? reject(error) : resolve())); }
    const prose = { scene: 'A golden morning pier.', geography: 'Character1 faces Character2.', acting: 'Character1 follows the existing vocals in Audio1; Character2 never sings.', light: 'Warm 35mm grain.', camera: 'Restrained medium shot.', shots: [{ start: 0, end: 14, description: 'Track Character1 walking, then turning toward Character2; end with their eyelines meeting.' }] };
    const createsBefore = mock.creates.length;
    mock.setReplayDraft(JSON.stringify({ ...prose, scene: '清晨码头' }));
    const invalid = await fetch(`${baseUrl}/api/mv/jobs/1/segments/S01/submit`, { method: 'POST' });
    assert.equal(invalid.status, 502);
    assert.match(JSON.stringify(await invalid.json()), /MV_PRODUCTION_BRIEF_INVALID/);
    assert.equal(mock.creates.length, createsBefore, 'invalid translated prose must not create a video');
    mock.setReplayDraft(JSON.stringify(prose));
    const chatsBefore = mock.chats.length;
    const response = await fetch(`${baseUrl}/api/mv/jobs/1/segments/S01/submit`, { method: 'POST' });
    const view = await response.json() as any;
    assert.equal(response.status, 200, JSON.stringify(view));
    const item = await waitForGeneration(baseUrl, view.segments[0].generation_id);
    assert.equal(item.status, 'completed', item.error_message || '');
    assert.equal(mock.chats.length, chatsBefore + 1, 'only the English prose writer runs, with no H3 or dialogue repair');
    assert.equal(mock.creates.length, createsBefore + 1);
    const request = mock.creates.at(-1)!.body;
    const prompt = String(request.prompt);
    assert.match(prompt, /^\[REFERENCE USE\]/);
    assert.match(prompt, /Image1 defines the environment/);
    assert.match(prompt, /Image2 defines Character1/);
    assert.match(prompt, /Image3 defines Character2/);
    assert.match(prompt, /Selected singers: Character1/);
    assert.match(prompt, /During instrumental passages, no singing mouth movements/);
    assert.doesNotMatch(prompt, /VOCAL TIMING|estimated|11\.24|12\.96|Babe, you came out of nowhere/);
    const writer = mock.chats[chatsBefore].body;
    assert.doesNotMatch(JSON.stringify(writer), /vocalWindows|instrumentalWindows|11\.24|12\.96/);
    assert.match(prompt, /\[PRODUCTION SOUND\]\nAudio1 remains the music and vocal source/);
    assert.doesNotMatch(prompt, /\p{Script=Han}|<Subject|<Picture|<Audio|<d>|subject_definitions|Character3/u);
    assert.ok(request.ref_audio_0);
    assert.equal(request.ref_audio_1, undefined, 'character voice samples must not join the master slice');
    assert.equal(item.prompt, prompt);
    assert.equal(view.segments[0].submitted_prompt, prompt);
    const saved = JSON.parse(item.assets[0].input_json);
    assert.equal(saved.mv_prompt_format, 'promptsama-mv-v1');
    assert.equal(saved.content_prompt, prompt);
    assert.equal(saved.requested_optimize_prompt, false);
    assert.equal(saved.prompt_language, 'en');
  });

  // #702：没有人物原型、只有参考音频时，「谁用第几条声音」的 <Audio 1> 全在原稿文字里。
  // 写手漏掉它，旧链路直接判优化失败、整次生成失败；现在先定向补写，补不回来就退回原稿提交。
  await t.test('no prototype binding: a writer that keeps dropping <Audio 1> still ships the original prompt instead of failing the task', async () => {
    const original = [
      'subject_definitions:',
      '<Subject 1>: the woman in the red coat beside the window; her voice is bound to <Audio 1> and no sample words are reused.',
      '',
      'summary:',
      '[reference generation] The woman turns to the window and speaks softly.',
      '',
      'retention_analysis:',
      '<Subject 1> (appears in [Shot 1]): fully_preserved - keep the woman, her coat and her voice reference.',
      '',
      'detailed_description:',
      '[Shot 1] The woman from <Subject 1> turns to the window and speaks (S1) with the timbre of <Audio 1>; her words come only from the script.',
      '',
      'overall_soundscape:',
      'Quiet room ambience behind her voice.',
      '',
      'non_diegetic_music:',
      'N/A',
    ].join('\n');
    const dropped = original.split('\n').filter((line) => !line.includes('<Audio 1>')).join('\n');
    assert.ok(!dropped.includes('<Audio 1>'));
    mock.setReplayDraft(dropped, dropped);
    const profiles = (await (await fetch(`${baseUrl}/api/character-profiles`)).json() as any).items;
    const voice = profiles.find((entry: any) => entry.id === prototypes[0].id).audioUrl;
    const chatsBefore = mock.chats.length;
    const createsBefore = mock.creates.length;
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'reference-label-702' },
      body: JSON.stringify({
        prompt: original,
        duration: 6,
        resolution: '768p',
        aspect_ratio: '16:9',
        optimize_prompt: true,
        optimize_mode: 'h3_style',
        reference_audio_urls: [voice],
      }),
    });
    assert.equal(response.status, 202);
    const item = await waitForGeneration(baseUrl, (await response.json() as any).id);
    assert.equal(item.status, 'completed', item.error_message || '');
    assert.equal(mock.creates.length, createsBefore + 1, 'the task must still reach upstream exactly once');
    const submitted = String(mock.creates.at(-1)!.body.prompt);
    assert.ok(submitted.includes('<Audio 1>'), 'the billed prompt must keep the voice binding');
    assert.equal(item.prompt, submitted);
    const meta = JSON.parse(item.meta_json);
    assert.match(String(meta.optimize_warning), /已退回原稿提交/);
    assert.equal(meta.optimize_mode, null, '退回原稿时不能把这次提交记成已优化');
    assert.ok(
      mock.chats.slice(chatsBefore).some((hit) => JSON.stringify(hit.body).includes('reference-binding repairer')),
      'the writer gets one targeted repair pass before the fallback',
    );
  });
});
