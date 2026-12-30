import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveStylePresetSentence } from '../shared/style-presets.js';
import { collectH3ActionTimelineWarnings, collectH3ScreenTimeWarnings } from '../server/h3-combat-timeline.js';
import { H3_CONTENT_POLICY } from '../server/h3-content-policy.js';
import { CHAT_MAX_TOKENS } from '../server/chat-budget.js';

const combat427 = JSON.parse(await fs.readFile(new URL('./fixtures/h3-combat-427.json', import.meta.url), 'utf8'));
const combat427Repaired = [
  'integrated_multimodal_description:',
  resolveStylePresetSentence('hk_film_1980s', combat427.original),
  '[Shot 1] 竹林古庙前薄雾中，两名年轻女子始终保持人类外形。白衣女子练白鹤拳，蓝衣女子只借鉴轰龙的动作力量，不出现实体怪兽。白衣女子张臂提膝独立，指尖啄向蓝衣女子肩侧；蓝衣女子侧移避开，双方衣摆随转体飘动，镜头低位侧跟。',
  '[Shot 2] At 00:03.500, 蓝衣女子支撑脚蹬地前扑，以手掌砸地，落点震裂扬起尘土；白衣女子退开尘土边缘。蓝衣女子转动躯干带动左腿扫击，白衣女子提腿避开，镜头沿扫腿方向旋转跟随。',
  '[Shot 3] At 00:07.000, 蓝衣女子借落脚蹬地以肩冲撞，白衣女子侧让后以连环腿回应。蓝衣女子用右手指击迎向来腿，接触后红色冲击波与火花迸开，断竹碎片和衣料边缘碎屑短暂慢镜飘落，随后恢复高速，两名女子继续贴身攻防，镜头横移跟随余势。',
  'overall_soundscape:',
  '竹林风声中，步伐、手掌落地震裂声与拳脚接触声依次出现，断竹和衣料碎屑声随动作余势减弱。',
  'non_diegetic_music:',
  'N/A',
].join('\n');

const quietBudgetSource = 'jun挂回紫水晶、按上门框激活符文，在黑雾和钟声中离开古墓，只留下通向远方的脚印。';
const quietBudgetDraft = [
  'integrated_multimodal_description:',
  '[Shot 1] jun挂回紫水晶，水晶随即轻晃，随后灵魂面孔浮现，端详结束后收手。',
  '[Shot 2] At 00:01.250, jun按上门框，符文逐一亮起。',
  '[Shot 3] At 00:02.500, jun离开古墓，黑雾翻涌，钟声延续，镜头跟随脚印。',
  'overall_soundscape:', '钟声、风声与脚步声。', 'non_diegetic_music:', 'N/A',
].join('\n');
const quietBudgetRepaired = [
  'integrated_multimodal_description:',
  '[Shot 1] 镜头侧跟jun，她把紫水晶挂回腰间，扣件轻响。',
  '[Shot 2] At 00:03.000, 侧向推近，jun按上门框，符文逐一亮起。',
  '[Shot 3] At 00:06.000, jun抽手转身离开古墓，镜头跟随脚步，黑雾与钟声延续，只留下通向远方的脚印。',
  'overall_soundscape:', '钟声、风声与脚步声。', 'non_diegetic_music:', 'N/A',
].join('\n');

function assertGuardedPrompt(actual: unknown, original: string) {
  assert.equal(typeof actual, 'string');
  assert.equal(actual, original);
  assert.doesNotMatch(actual as string, /对白硬性规则|逐字台词校验清单|Dialogue: none/);
}

/**
 * 有参考图的出站稿现在是「装配稿」：subject_definitions 与 retention_analysis 由服务端
 * 按 Subject 清单生成，写手只贡献 summary/正文/声音段。断言结构来源，而不是写手原文。 */
function assertSubjectCompiledPrompt(actual: unknown, bodyMarker: string, subjectCount: number) {
  const text = String(actual || '');
  assert.match(text, /^subject_definitions:\n/);
  for (let index = 1; index <= subjectCount; index += 1) {
    assert.ok(text.includes(`<Subject ${index}>`), `missing <Subject ${index}>`);
    const definition = text.split(`<Subject ${index}>`)[1]?.split(/<Subject \d+>/)[0] || '';
    assert.match(definition, new RegExp(`<Picture ${index}>`), `<Subject ${index}> must cite <Picture ${index}>`);
    assert.match(text, new RegExp(`<Subject ${index}>[^\\n]*(fully_preserved|partially_preserved|attribute_transfer|weak_reference)`));
  }
  assert.match(text, /^summary:\n\[reference generation\]/m);
  assert.match(text, /^retention_analysis:/m);
  assert.match(text, /^detailed_description:/m);
  assert.ok(text.includes(bodyMarker), 'writer body must survive the assembly');
  assert.match(text, /^overall_soundscape:/m);
  assert.match(text, /^non_diegetic_music:/m);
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

type RecordedRequest = {
  path: string;
  authorization: string;
  body: Record<string, unknown>;
};

const officialH3Prompt = [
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
  '[Shot 2] At 00:03.000, cut to <Subject 2> from <Picture 2> on the station platform without transferring visual traits.',
  '',
  'overall_soundscape:',
  'A restrained environmental ambience synchronized with the movement.',
  '',
  'non_diegetic_music:',
  'A subtle cinematic score that supports the visual progression.',
].join('\n');

async function startMockAutoDl(audioFixture?: Buffer) {
  const port = await getFreePort();
  const creates: RecordedRequest[] = [];
  const polls: RecordedRequest[] = [];
  const chats: RecordedRequest[] = [];
  const images: RecordedRequest[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const authorization = String(request.headers.authorization || '');
    if (url.pathname === '/reference.mp4' && audioFixture) {
      response.setHeader('content-type', 'video/mp4'); response.end(audioFixture); return;
    }
    if (url.pathname === '/docs/comfyui_api/') {
      response.setHeader('content-type', 'text/html');
      response.end('<html>AutoDL ComfyUI API</html>');
      return;
    }

    if (request.method === 'POST' && (url.pathname === '/v1/images/generations' || url.pathname === '/v1/images/edits')) {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      images.push({ path: url.pathname, authorization, body });
      response.setHeader('content-type', 'application/json');
      if (String(body.prompt).includes('force background failure')) {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: { message: 'image generation rejected' } }));
        return;
      }
      if (url.pathname === '/v1/images/edits' && String(body.prompt).includes('force edit fallback')) {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: { message: '当前没有可读取的参考底图' } }));
        return;
      }
      response.end(JSON.stringify({ data: [{ b64_json: Buffer.from('styled-background').toString('base64') }] }));
      return;
    }

    if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      chats.push({ path: url.pathname, authorization, body });
      if (JSON.stringify(body).includes('force chat failure')) {
        response.statusCode = 400;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: 'LLM content review rejected' } }));
        return;
      }
      const serializedBody = JSON.stringify(body);
      const quietContent = serializedBody.includes(quietBudgetSource)
        ? (serializedBody.includes('Action-budget problems to repair:') ? quietBudgetRepaired : quietBudgetDraft)
        : null;
      const combatContent = serializedBody.includes(combat427.original)
        ? (serializedBody.includes('Action-budget problems to repair:') ? combat427Repaired : combat427.prompt)
        : null;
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
      const isH3Style = serializedBody.includes('official MiniMax H3 prompt-writing contract');
      const isH3LanguageRepair = serializedBody.includes('MiniMax H3 prompt language repairer');
      // 素材主表：写手之前先把参考图归类成 Subject JSON（新的 H3 主干）。
      const isH3SubjectManifest = serializedBody.includes('subject binder for MiniMax H3 reference generation');
      const manifestMessages = (body.messages as any[] | undefined)?.[1]?.content;
      const manifestPictureCount = Array.isArray(manifestMessages)
        ? manifestMessages.filter((part: any) => part?.type === 'image_url').length
        : 0;
      const subjectManifestContent = JSON.stringify({
        subjects: Array.from({ length: manifestPictureCount }, (_, index) => ({
          name: `主体 ${index + 1}`,
          kind: 'character',
          pictures: [index + 1],
          identity: `参考图 ${index + 1} 中的人物`,
          retention: 'fully_preserved',
        })),
      });
      // 锁定格式之前的分镜计划：命中分镜 system 时按请求时长返回一张可解析的分镜表。
      const isH3ShotPlan = serializedBody.includes('你是分镜师');
      const shotPlanDuration = Number((serializedBody.match(/目标时长:\s*([\d.]+)\s*秒/) || [])[1] || 0);
      const shotPlanCut = Math.max(0.5, Math.round(shotPlanDuration * 0.6 * 1000) / 1000);
      const shotPlanContent = [
        '00:00.000 【缓慢推近】 女子在窗边站定，室内自然光。',
        `00:${shotPlanCut.toFixed(3).padStart(6, '0')} 【横移跟拍】 女子转身走向门口，脚步与衣料声。`,
      ].join('\n');
      // 语言修复的目标稿：结构、标签、时间码与首稿逐字一致，只有散文变成中文。
      const h3LanguageRepairContent = [
        'subject_definitions:',
        '<Subject 1> 是 <Picture 1> 中窗边穿红外套的女性。',
        '<Subject 2> 是 <Picture 2> 中站台上穿蓝色夹克的男性。',
        '',
        'summary:',
        '[reference generation] 目标视频呈现两个不同主体，且不混淆两者身份。',
        '',
        'retention_analysis:',
        '<Subject 1>: 出现于 [Shot 1]，fully_preserved，保持 <Picture 1> 提供的女性与红外套。',
        '<Subject 2>: 出现于 [Shot 2]，fully_preserved，保持 <Picture 2> 提供的男性与蓝色夹克。',
        '',
        'detailed_description:',
        '目标视频为写实电影质感，自然克制光线，连续性与真实肤质保持不变。',
        '[Shot 1] 以 <Subject 1> 与 <Picture 1> 开场，她在窗边行动，镜头以极缓速度前推，幅度受控且带不规则轻微抖动。',
        '',
        '[Shot 2] At 00:03.000, 切到站台上的 <Subject 2> 与 <Picture 2>，不转移任何视觉特征。',
        '',
        'overall_soundscape:',
        '环境声随动作同步起伏并收束。',
        '',
        'non_diegetic_music:',
        '轻微的配乐衬托画面推进。',
      ].join('\n');
      // A drifted H3 draft: usable prose, missing sections and an unpaired marker.
      const driftedContent = serializedBody.includes('force h3 format drift')
        ? [
            'subject_definitions:',
            '<Subject 1> is the woman in a red coat in <Picture 1>.',
            '',
            'detailed_description:',
            '[Shot 1] (S1) <d>[English] "Wait—" </d> <scenetrans> She turns toward the window.',
            '',
            'overall_soundscape: A restrained room ambience.',
          ].join('\n')
        : null;
      // 语言修复有两种结局：修复成功（改写目标语言）与修复无效（原样退回英文）。
      // 首稿带这句独有措辞时视为可修复，否则退回原稿。
      const repairableDraft = h3StyleContent.replace(
        'Begin with <Subject 1> from <Picture 1> beside the window with controlled cinematic motion.',
        'Begin with <Subject 1> from <Picture 1> beside the window while wardrobe detail stays locked.',
      );
      const firstPassContent = serializedBody.includes('force h3 language repair')
        ? repairableDraft
        : h3StyleContent;
      const languageRepairContent = serializedBody.includes('while wardrobe detail stays locked')
        ? h3LanguageRepairContent
        : h3StyleContent;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          model: 'mock-chat-h3-style',
          choices: [
            {
              message: {
                content:
                  serializedBody.includes('MAIN KEY')
                  ? (serializedBody.includes('force invalid style analysis') ? '{}' : JSON.stringify(serializedBody.includes('2000s home VHS, a kitchen at night')
                    ? { style: '2000s home VHS video with analog softness.', scene: 'A kitchen at night.' }
                    : { style: '1970s film with natural grain.', scene: 'A railway station at dawn.' }))
                  : isH3SubjectManifest ? subjectManifestContent
                  : isH3ShotPlan ? shotPlanContent
                  : quietContent || combatContent || driftedContent
                  || (isH3LanguageRepair ? languageRepairContent : isH3Style ? firstPassContent : 'legacy optimized prompt'),
              },
            },
          ],
        }),
      );
      return;
    }

    const createMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/(minimax_h3_.+)$/);
    if (request.method === 'POST' && createMatch) {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      creates.push({ path: url.pathname, authorization, body });
      // Current official input_rules reject MP4 even though input_example lists it.
      if (Object.entries(body).some(([key, value]) => key.startsWith('ref_audio_') && /^data:(?:video|audio)\/mp4;/.test(String(value)))) {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ code: 'RequestParameterIsWrong', msg: '参数值非法' }));
        return;
      }
      if (String(body.prompt).startsWith('force AutoDL network failure')) {
        // Transport-level failure with no HTTP response, so the client must
        // report the underlying socket reason instead of a bare "unreachable".
        request.socket.destroy();
        return;
      }
      if (String(body.prompt).startsWith('force AutoDL business failure')) {
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({ code: 'ParamsError', data: null, msg: 'mock AutoDL parameter rejected' }),
        );
        return;
      }
      const workflow = createMatch[1];
      const taskId = workflow.endsWith('_no_pic')
        ? 'autodl-text'
        : workflow.endsWith('_15s')
          ? 'autodl-multi'
          : 'autodl-frames';
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: { task_id: taskId, status: 'QUEUED' },
          msg: '',
          request_id: `request-${taskId}`,
        }),
      );
      return;
    }

    const pollMatch = url.pathname.match(/^\/api\/v1\/comfyui\/comfyui_workflow\/result\/(autodl-.+)$/);
    if (request.method === 'GET' && pollMatch) {
      const taskId = pollMatch[1];
      polls.push({ path: url.pathname, authorization, body: {} });
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 'Success',
          data: {
            task_id: taskId,
            status: 'SUCCESS',
            results: [
              {
                url: `http://127.0.0.1:${port}/outputs/${taskId}.mp4`,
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
  return { server, port, creates, polls, chats, images };
}

async function startMockMiniMaxH3Context() {
  const port = await getFreePort();
  const creates: RecordedRequest[] = [];
  const polls: RecordedRequest[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const authorization = String(request.headers.authorization || '');
    response.setHeader('content-type', 'application/json');
    if (request.method === 'POST' && url.pathname === '/v2/h3_context_ir') {
      const body = JSON.parse((await readBody(request)) || '{}') as Record<string, unknown>;
      creates.push({ path: url.pathname, authorization, body });
      response.end(JSON.stringify({ task_id: `official-context-task-${creates.length}` }));
      return;
    }
    const taskMatch = url.pathname.match(
      /^\/v2\/query\/video_generation\/(official-context-task-(\d+))$/,
    );
    if (request.method === 'GET' && taskMatch) {
      polls.push({ path: url.pathname, authorization, body: {} });
      const taskNumber = Number(taskMatch[2]);
      if (JSON.stringify(creates[taskNumber - 1]?.body).includes('hold optimization for restart')) {
        response.end(
          JSON.stringify({
            task: {
              id: taskMatch[1],
              model: 'MiniMax-H3',
              status: 'processing',
            },
          }),
        );
        return;
      }
      if (taskNumber > 1) {
        response.end(
          JSON.stringify({
            task: {
              id: taskMatch[1],
              model: 'MiniMax-H3',
              status: 'failed',
              error: { code: 1026, message: 'input image sensitive' },
            },
          }),
        );
        return;
      }
      response.end(
        JSON.stringify({
          task: {
            id: taskMatch[1],
            model: 'MiniMax-H3',
            status: 'succeeded',
            content: { prompt: officialH3Prompt },
            usage: { total_tokens: 321, prompt_tokens: 123, completion_tokens: 198 },
          },
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: { message: 'not found' } }));
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { server, port, creates, polls };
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
      // wait for startup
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

test('AutoDL sends image and audio URL/base64 inputs directly to H3 workflows', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-autodl-'));
  const mediaDir = path.join(tempDir, 'media');
  const dbPath = path.join(tempDir, 'test.db');
  const localImage = Buffer.from('local-image');
  const localAudio = Buffer.from('local-audio');
  await fs.mkdir(mediaDir, { recursive: true });
  await fs.writeFile(path.join(mediaDir, 'local.png'), localImage);
  await fs.writeFile(path.join(mediaDir, 'local.mp3'), localAudio);
  const mock = await startMockAutoDl();
  const minimaxMock = await startMockMiniMaxH3Context();
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const upstreamBaseUrl = `http://127.0.0.1:${mock.port}`;
  // `scripts/extract-inline-media.mjs` moves inline reference frames to
  // media/refs/<sha256>.<ext> and rewrites the stored value to that absolute URL.
  // Replay must resolve such a reference back to the original bytes.
  const refImage = Buffer.from('migrated-ref-frame-bytes');
  const refHash = crypto.createHash('sha256').update(refImage).digest('hex');
  const refImageUrl = `${baseUrl}/media/refs/${refHash}.png`;
  await fs.mkdir(path.join(mediaDir, 'refs'), { recursive: true });
  await fs.writeFile(path.join(mediaDir, 'refs', `${refHash}.png`), refImage);
  const spawnApp = () =>
    spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
      cwd: process.cwd(),
      env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(appPort),
      DB_PATH: dbPath,
      MEDIA_DIR: mediaDir,
      PUBLIC_BASE_URL: baseUrl,
      GENERATE_RATE_LIMIT: '100',
      XAI_API_BASE_URL: upstreamBaseUrl,
      XAI_API_KEY: 'autodl-raw-token',
      XAI_HEALTH_PATH: '/docs/comfyui_api/',
      XAI_CHAT_MODEL: 'mock-chat',
      MINIMAX_H3_CONTEXT_API_KEY: 'official-minimax-token',
      MINIMAX_H3_CONTEXT_CREATE_URL: `http://127.0.0.1:${minimaxMock.port}/v2/h3_context_ir`,
      MINIMAX_H3_CONTEXT_QUERY_URL: `http://127.0.0.1:${minimaxMock.port}/v2/query/video_generation/{task_id}`,
      MINIMAX_H3_CONTEXT_POLL_INTERVAL_MS: '10',
      MINIMAX_H3_CONTEXT_POLL_TIMEOUT_MS: '2000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  let child = spawnApp();

  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode == null) await once(child, 'exit');
    await closeServer(mock.server);
    await closeServer(minimaxMock.server);
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  await waitForServer(baseUrl, child);
  const bind = await fetch(`${baseUrl}/api/settings/bindings/video`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_lightx2v_no_pic' }),
  });
  assert.equal(bind.status, 200);
  const bindingPayload = (await bind.json()) as any;
  assert.equal(bindingPayload.binding.family, 'autodl');

  const submit = async (key: string, body: Record<string, unknown>) => {
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ optimize_prompt: false, ...body }),
    });
    assert.equal(response.status, 202);
    const created = (await response.json()) as any;
    return waitForGeneration(baseUrl, created.id);
  };

  const post = async (key: string, body: Record<string, unknown>) => {
    const response = await fetch(`${baseUrl}/api/generate/video`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ optimize_prompt: false, ...body }),
    });
    return { status: response.status, payload: (await response.json()) as any };
  };

  // Real server route -> frozen profiles -> outgoing H3 picture/audio slots.
  const prototypes: Array<{ id: string; name: string }> = [];
  for (let index = 0; index < 3; index++) {
    const wav = Buffer.alloc(44 + 16000);
    wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
    for (let sample = 0; sample < 8000; sample++) wav.writeInt16LE(Math.round(Math.sin(sample * .2) * (index + 1) * 1000), 44 + sample * 2);
    const png = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/QAAAABJRU5ErkJggg==', 'base64'), Buffer.from(`profile-${index}`)]);
    const response = await fetch(`${baseUrl}/api/character-profiles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `角色${index + 1}`, description: `原型${index + 1}独立身份${index === 0 ? '，来自粤港澳地区' : '，来自四川'}`,  imageUrl: `data:image/png;base64,${png.toString('base64')}`, audioUrl: `data:audio/wav;base64,${wav.toString('base64')}` }) });
    assert.equal(response.status, 200);
    prototypes.push(await response.json() as { id: string; name: string });
  }
  const firstLine = '生命体征稳定，大气成分氮氧比例完美，重力0.98G。长官，我们找到了一个完美的伊甸园。';
  const secondLine = '全员保持警戒，别被美丽的风景冲昏了头脑。';
  // The deterministic character path (optimization off) still freezes every binding; the
  // optimized H3 path with prototypes is covered by autodl-h3-character-optimize.integration.test.ts.
  const characterBody = { prompt: `角色原型集成测试\n以<d>[Language] 原文</d> 表达：\n角色1 (S1)说：“${firstLine}”\n角色2 (S2)说：“${secondLine}”`, duration: 6, resolution: '768p', aspect_ratio: '16:9', character_ids: prototypes.map(profile => profile.id) };
  const withCharacters = await submit('autodl-characters-0001', characterBody);
  assert.equal(withCharacters.status, 'completed', withCharacters.error_message || '');
  const characterInput = JSON.parse(withCharacters.assets[0].input_json);
  assert.deepEqual(characterInput.character_bindings.map((binding: any) => [binding.imageNumber, binding.audioNumber]), [[1, 1], [2, 2], [3, 3]]);
  assert.equal(characterInput.character_profiles.length, 3);
  assert.equal(JSON.stringify(characterInput.character_profiles).includes('data:'), false);
  const characterRequest = mock.creates.find(request => String(request.body.prompt).includes('角色原型集成测试'));
  assert.ok(characterRequest);
  assert.match(String(characterRequest.body.prompt), /人物“角色\d+”[\s\S]*<Picture 3>.*<Audio 3>/);
  assert.match(String(characterRequest.body.ref_audio_2), /^data:audio\/wav;base64,/);
  assert.doesNotMatch(String(characterRequest.body.prompt), /\[Language\]|Dialogue: none/);
  assert.ok(String(characterRequest.body.prompt).includes(`角色1 (S1)说：<d>[Cantonese] ${firstLine}</d>`));
  assert.ok(String(characterRequest.body.prompt).includes(`角色2 (S2)说：<d>[Chinese] ${secondLine}</d>`));
  assert.equal(withCharacters.prompt, characterRequest.body.prompt);
  assert.equal(withCharacters.assets[0].prompt, characterRequest.body.prompt);
  // A short action script that already declares its own sound design must reach H3 as written:
  // no appended dialogue block, no language tags, no last-frame rule.
  const ownSoundScript = '角色原型集成测试·自有声音：近景，一位棕金脏辫女性转身走向窗边，镜头跟拍。无对话，无旁白，无音乐';
  const ownSound = await submit('autodl-own-sound-0001', { prompt: ownSoundScript, duration: 6, resolution: '768p', aspect_ratio: '16:9', character_ids: [prototypes[0].id] });
  const ownSoundRequest = mock.creates.find(request => String(request.body.prompt).includes('转身走向窗边'));
  assert.ok(ownSoundRequest);
  const ownPrompt = String(ownSoundRequest.body.prompt);
  assert.ok(ownPrompt.includes(ownSoundScript));
  assert.equal((ownPrompt.match(/无对话/g) || []).length, 1);
  assert.match(ownPrompt, /人物“角色\d+”[\s\S]*<Picture 1>/);
  assert.doesNotMatch(ownPrompt, /对白硬性规则|Dialogue: none|\[Chinese\]|\[English\]|\[Cantonese\]|方言|实际末帧|人物设计稿/);
  assert.equal(ownSound.prompt, ownPrompt);
  assert.equal(JSON.parse(withCharacters.meta_json).optimize_prompt, false);
  const beforeOverflow = mock.creates.length;
  const overflow = await post('autodl-characters-overflow', { ...characterBody, reference_audio_urls: ['data:audio/mpeg;base64,AAAA'] });
  assert.equal(overflow.status, 400);
  assert.equal(overflow.payload.error.code, 'CHARACTER_REFERENCE_LIMIT');
  assert.equal(mock.creates.length, beforeOverflow);
  await fetch(`${baseUrl}/api/character-profiles/${prototypes[0].id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '停用后的新名字', archived: true }) });
  const duplicateCharacters = await post('autodl-characters-0001', characterBody);
  assert.equal(duplicateCharacters.status, 202);
  assert.equal(duplicateCharacters.payload.id, withCharacters.id);
  const replayCharacters = await submit('autodl-characters-replay', { prompt: '按已冻结原型重新生成', duration: 6, resolution: '768p', aspect_ratio: '16:9', generation_id: withCharacters.id, regenerate_from_asset_id: withCharacters.assets[0].id, reference_image_urls: characterInput.reference_image_urls, reference_audio_urls: characterInput.reference_audio_urls });
  const latestCharacterAsset = replayCharacters.assets.find((asset: any) => asset.id !== withCharacters.assets[0].id);
  assert.ok(latestCharacterAsset);
  const replayCharacterInput = JSON.parse(latestCharacterAsset.input_json);
  assert.equal(replayCharacterInput.character_profiles[0].name, '角色1');
  assert.match(latestCharacterAsset.prompt, /人物“角色\d+”/);

  const completed = async (key: string, body: Record<string, unknown>) => {
    const generation = await submit(key, body);
    assert.equal(generation.status, 'completed');
    assert.equal(generation.assets[0].request_id.startsWith('autodl-'), true);
    assert.ok(await fs.stat(path.join(mediaDir, generation.assets[0].local_path)));
  };

  await completed('autodl-text-0001', {
    prompt: 'AutoDL text video',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 6,
  });
  await completed('autodl-remote-frames-0001', {
    prompt: 'AutoDL remote frame transition',
    aspect_ratio: '9:16',
    resolution: '480p',
    duration: 8,
    image_url: 'https://cdn.example.com/first.png',
    last_frame_url: 'https://cdn.example.com/last.png',
  });

  const imageData0 = 'data:image/png;base64,aW1hZ2UtMA==';
  const imageData1 = 'data:image/jpeg;base64,aW1hZ2UtMQ==';
  const audioData = 'data:audio/mpeg;base64,YXVkaW8tMA==';
  await completed('autodl-base64-multi-0001', {
    prompt: 'AutoDL base64 multi image and audio',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 15,
    reference_image_urls: [imageData0, imageData1],
    reference_audio_urls: [audioData],
    seed: 0,
  });
  await completed('autodl-local-media-0001', {
    prompt: 'AutoDL local media becomes base64',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 15,
    reference_image_urls: ['/media/local.png'],
    reference_audio_urls: ['/media/local.mp3'],
  });
  await completed('autodl-migrated-ref-0001', {
    prompt: 'AutoDL reference frame living under media/refs',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 15,
    // Absolute PUBLIC_BASE_URL form, exactly as the migration writes it.
    reference_image_urls: [refImageUrl],
    reference_audio_urls: ['/media/local.mp3'],
    optimize_prompt: false,
  });
  // 镜头质感预设：句子由服务端查表并确定性注入正文首句，客户端不传文本。
  const unoptimizedWithPreset = await post('autodl-style-preset-without-optimize-0001', {
    prompt: 'A chef plates a dessert in a modern kitchen',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 5,
    reference_image_urls: [imageData0],
    style_preset: 'hk_film_1980s',
    optimize_prompt: false,
  });
  assert.equal(unoptimizedWithPreset.status, 400);
  assert.match(String(unoptimizedWithPreset.payload.error.message), /镜头质感/);

  const unknownPreset = await post('autodl-style-preset-unknown-0001', {
    prompt: 'A chef plates a dessert in a modern kitchen',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 5,
    reference_image_urls: [imageData0],
    style_preset: 'not-a-preset',
  });
  assert.equal(unknownPreset.status, 400);
  assert.equal(unknownPreset.payload.error.code, 'STYLE_PRESET_UNKNOWN');

  const styled = await submit('autodl-style-preset-0001', {
    prompt: 'A chef plates a dessert in a modern kitchen',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 5,
    reference_image_urls: [imageData0, imageData1],
    style_background_reference_index: 0,
    style_preset: 'hk_film_1980s',
    optimize_prompt: true,
  });
  assert.equal(styled.status, 'completed');
  assert.equal(mock.images[0]?.path, '/v1/images/edits');
  assert.match(String(mock.images[0]?.body.prompt), /heavy film grain/);
  assert.match(styled.prompt, /heavy film grain/);
  assert.match(styled.prompt, /no wax-figure symmetry, natural imperfections preserved/);
  const styledMeta = JSON.parse(styled.meta_json) as Record<string, unknown>;
  assert.equal(styledMeta.style_preset, 'hk_film_1980s');
  const styledInput = JSON.parse(styled.assets[0].input_json) as Record<string, unknown>;
  assert.equal(styledInput.style_preset, 'hk_film_1980s');
  assert.match(String(styledInput.style_prompt), /heavy film grain/);
  // 注入点必须是正文首句，且替换掉写手自己写的风格句。
  const detailIndex = styled.prompt.indexOf('detailed_description:');
  assert.ok(detailIndex >= 0);
  const afterHeading = styled.prompt.slice(detailIndex + 'detailed_description:'.length).trimStart();
  assert.ok(afterHeading.startsWith('Live-action 1980s Hong Kong period drama'));
  assert.equal(
    styled.prompt.includes('The target video is live-action and cinematic with restrained natural lighting.'),
    false,
  );
  assert.equal(styled.assets[0].original_prompt, 'A chef plates a dessert in a modern kitchen');

  const optimized = await submit('autodl-official-h3-context-0001', {
    prompt: 'original multimodal prompt',
    aspect_ratio: '2:3',
    resolution: '768p',
    duration: 15,
    reference_image_urls: [imageData0, imageData1],
    reference_audio_urls: [audioData],
    optimize_prompt: true,
    optimize_mode: 'h3_context_ir',
    seed: 7,
  });
  assert.equal(optimized.status, 'completed');
  assert.equal(optimized.aspect_ratio, '2:3');
  assertGuardedPrompt(optimized.prompt, officialH3Prompt);
  const optimizedMeta = JSON.parse(optimized.meta_json) as Record<string, unknown>;
  assert.equal(optimizedMeta.original_prompt, 'original multimodal prompt');
  assert.equal(optimizedMeta.optimize_provider, 'minimax_h3_context_ir');
  assert.equal(optimizedMeta.optimize_task_id, 'official-context-task-1');
  assertGuardedPrompt(optimizedMeta.optimized_prompt, officialH3Prompt);

  const regenerated = await submit('autodl-h3-style-regenerate-0001', {
    prompt: '图一和 pic 2 是同一个主体，保持每张图中的服饰细节',
    generation_id: optimized.id,
    regenerate_from_asset_id: optimized.assets[0].id,
    aspect_ratio: '2:3',
    resolution: '768p',
    duration: 15,
    reference_image_urls: [imageData0, imageData1],
    reference_audio_urls: [audioData],
    optimize_prompt: true,
    optimize_mode: 'h3_style',
    seed: 10,
  });
  assert.equal(regenerated.status, 'completed');
  assert.equal(regenerated.id, optimized.id);
  assert.equal(regenerated.assets.length, 2);
  assert.equal(regenerated.assets[0].optimize_mode, 'h3_context_ir');
  assert.equal(regenerated.assets[0].optimize_provider, 'minimax_h3_context_ir');
  assert.equal(regenerated.assets[1].original_prompt, '图一和 pic 2 是同一个主体，保持每张图中的服饰细节');
  assertSubjectCompiledPrompt(regenerated.assets[1].prompt, 'Begin with <Subject 1> from <Picture 1> beside the window', 2);
  assert.equal(regenerated.assets[1].optimize_mode, 'h3_style');
  assert.equal(regenerated.assets[1].optimize_provider, 'chat_h3_style');
  const regeneratedInput = JSON.parse(regenerated.assets[1].input_json) as Record<string, unknown>;
  assert.equal(regeneratedInput.aspect_ratio, '2:3');
  assert.equal(regeneratedInput.seed, 10);
  // Inbound base64 is materialized to a content-addressed file: the stored value is the
  // ref URL, and the file holds exactly the bytes the client sent. (The upstream still
  // receives the original data URI (asserted above.)
  const storedRefs = regeneratedInput.reference_image_urls as string[];
  assert.equal(storedRefs.length, 2);
  for (const [index, dataUri] of [imageData0, imageData1].entries()) {
    const payload = Buffer.from(dataUri.split(',')[1], 'base64');
    const digest = crypto.createHash('sha256').update(payload).digest('hex');
    const ext = dataUri.includes('image/png') ? 'png' : 'jpg';
    assert.equal(storedRefs[index], `${baseUrl}/media/refs/${digest}.${ext}`);
    assert.deepEqual(await fs.readFile(path.join(mediaDir, 'refs', `${digest}.${ext}`)), payload);
  }
  const storedAudioRefs = regeneratedInput.reference_audio_urls as string[];
  assert.equal(storedAudioRefs.length, 1);
  const audioPayload = Buffer.from(audioData.split(',')[1], 'base64');
  const audioDigest = crypto.createHash('sha256').update(audioPayload).digest('hex');
  assert.equal(storedAudioRefs[0], `${baseUrl}/media/refs/${audioDigest}.mp3`);
  assert.deepEqual(await fs.readFile(path.join(mediaDir, 'refs', `${audioDigest}.mp3`)), audioPayload);
  // 中文源提示 + 英文首稿：语言守卫给一次重写机会；这次修复仍返回英文，于是带警告
  // 放行——语言与格式同级，只警告、不拦生成。
  const regeneratedMeta = JSON.parse(regenerated.meta_json) as Record<string, unknown>;
  assert.match(
    String(regeneratedMeta.optimize_warning),
    /正文语言与源提示不一致：detailed_description 几乎全是英文/,
  );
  assert.match(String(regeneratedInput.optimize_warning), /正文语言与源提示不一致/);

  const directed = await submit('autodl-h3-directing-method-0001', {
    prompt: 'A courier crosses a crowded market without changing the destination',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 8,
    reference_image_urls: [imageData0],
    optimize_prompt: true,
    optimize_mode: 'h3_style',
    directing_method_preset: 'king_hu',
    directing_method_strength: 'strong',
    directing_method_narrative_reconstruction: true,
  });
  assert.equal(directed.status, 'completed');
  const directedMeta = JSON.parse(directed.meta_json) as Record<string, any>;
  const directedInput = JSON.parse(directed.assets[0].input_json) as Record<string, any>;
  assert.equal(directedMeta.directing_method_preset, 'king_hu');
  assert.equal(directedMeta.directing_method_strength, 'strong');
  // Request-level default: shot reconstruction on, narrative reconstruction off unless requested.
  assert.equal(directedMeta.directing_method_shot_reconstruction, true);
  assert.equal(directedMeta.directing_method_narrative_reconstruction, true);
  assert.equal(directedInput.directing_method_preset, 'king_hu');
  assert.equal(directedInput.directing_method_strength, 'strong');
  assert.equal(directedInput.directing_method_shot_reconstruction, true);
  assert.equal(directedInput.directing_method_narrative_reconstruction, true);
  assert.match(String(directedInput.directing_method_directive), /still anticipation, brief decisive release/);
  assert.match(String(directedInput.directing_method_directive), /construct or re-plan the shot sequence/);
  assert.match(
    String(directedInput.directing_method_directive),
    /reordering, interleaving, delaying, or compressing only existing events/,
  );
  assert.equal(Array.isArray(directedInput.directing_method_ir.transitions), true);
  const directedChatBody = mock.chats.at(-1)?.body as any;
  const directedChatContent = JSON.stringify(directedChatBody.messages[1].content);
  assert.match(directedChatContent, /Optional directing-method layer/);
  assert.match(directedChatContent, /construct or re-plan the shot sequence/);
  assert.match(directedChatContent, /Compile compatible cues into the scenario body only/);
  assert.equal(/King Hu|胡金铨/i.test(directedChatContent), false);

  const legacy = await submit('autodl-legacy-optimize-0001', {
    prompt: 'original prompt for legacy optimize',
    aspect_ratio: '2:3',
    resolution: '768p',
    duration: 15,
    reference_image_urls: [imageData0, imageData1],
    optimize_prompt: true,
    optimize_mode: 'legacy',
    seed: 11,
  });
  assert.equal(legacy.status, 'completed');
  assertGuardedPrompt(legacy.prompt, 'legacy optimized prompt');
  assert.equal(legacy.assets[0].original_prompt, 'original prompt for legacy optimize');
  assert.equal(legacy.assets[0].optimize_mode, 'legacy');
  assert.equal(legacy.assets[0].optimize_provider, 'chat');

  const fallback = await submit('autodl-h3-chat-fallback-0001', {
    prompt: 'original prompt for H3-style fallback',
    aspect_ratio: '2:3',
    resolution: '768p',
    duration: 15,
    reference_image_urls: [imageData0, imageData1],
    optimize_prompt: true,
    optimize_mode: 'h3_context_ir',
    seed: 8,
  });
  assert.equal(fallback.status, 'completed');
  assertSubjectCompiledPrompt(fallback.prompt, 'Begin with <Subject 1> from <Picture 1> beside the window', 2);
  const fallbackMeta = JSON.parse(fallback.meta_json) as Record<string, unknown>;
  assert.equal(fallbackMeta.original_prompt, 'original prompt for H3-style fallback');
  assertSubjectCompiledPrompt(fallbackMeta.optimized_prompt, 'Begin with <Subject 1> from <Picture 1> beside the window', 2);
  assert.equal(fallbackMeta.optimize_provider, 'chat_h3_style_fallback');
  assert.equal(fallbackMeta.optimize_model, 'mock-chat-h3-style');
  assert.equal(fallbackMeta.optimize_error_code, null);
  assert.equal(fallbackMeta.primary_optimize_provider, 'minimax_h3_context_ir');
  assert.equal(fallbackMeta.primary_optimize_task_id, 'official-context-task-2');
  assert.equal(fallbackMeta.primary_optimize_error_code, 'MINIMAX_H3_TASK_FAILED');
  assert.equal(fallbackMeta.primary_optimize_upstream_error_code, '1026');
  assert.equal(fallbackMeta.primary_optimize_error_message, 'input image sensitive');

  // Formatting is advisory: a drifted draft still reaches AutoDL with a warning.
  // 有了 Subject 主表之后，缺章节漂移会被装配器直接补齐，剩下的告警是“素材没被正文绑定”。
  const createCountBeforeFormatDrift = mock.creates.length;
  const formatDrift = await submit('autodl-h3-format-drift-0001', {
    prompt: 'force h3 format drift',
    aspect_ratio: '2:3',
    resolution: '768p',
    duration: 15,
    reference_image_urls: [imageData0, imageData1],
    optimize_prompt: true,
    optimize_mode: 'h3_style',
    seed: 12,
  });
  assert.equal(formatDrift.status, 'completed');
  assert.equal(mock.creates.length, createCountBeforeFormatDrift + 1);
  const formatDriftMeta = JSON.parse(formatDrift.meta_json) as Record<string, unknown>;
  assert.equal(formatDriftMeta.optimize_provider, 'chat_h3_style');
  assert.match(String(formatDriftMeta.optimize_warning), /分镜未真正绑定这些素材|H3 提示词格式校验失败/);
  assert.match(String(formatDriftMeta.optimized_prompt), /\[Shot 1\]/);
  // 漂移稿缺的 subject_definitions / retention_analysis 由装配器补齐。
  assert.match(String(formatDriftMeta.optimized_prompt), /^subject_definitions:\n<Subject 1>/);
  assert.match(String(formatDriftMeta.optimized_prompt), /^retention_analysis:/m);

  const createCountBeforeDoubleFallback = mock.creates.length;
  const doubleFallback = await submit('autodl-h3-chat-double-fallback-0001', {
    prompt: 'force chat failure',
    aspect_ratio: '2:3',
    resolution: '768p',
    duration: 15,
    reference_image_urls: [imageData0, imageData1],
    optimize_prompt: true,
    optimize_mode: 'h3_context_ir',
    seed: 9,
  });
  assert.equal(doubleFallback.status, 'failed');
  assert.equal(doubleFallback.error_code, 'CHAT_H3_STYLE_FALLBACK_FAILED');
  assert.match(doubleFallback.error_message, /input image sensitive/);
  assert.match(doubleFallback.error_message, /LLM content review rejected/);
  assert.equal(doubleFallback.assets.at(-1).error_message, doubleFallback.error_message);
  assert.equal(mock.creates.length, createCountBeforeDoubleFallback);

  const createCountBeforeDirectReviewFailure = mock.creates.length;
  const directReviewFailure = await submit('autodl-h3-chat-review-failure-0001', {
    prompt: 'force chat failure direct H3 style',
    aspect_ratio: '2:3',
    resolution: '768p',
    duration: 15,
    reference_image_urls: [imageData0, imageData1],
    optimize_prompt: true,
  });
  assert.equal(directReviewFailure.status, 'failed');
  assert.equal(directReviewFailure.error_code, 'CHAT_H3_STYLE_OPTIMIZE_FAILED');
  assert.match(directReviewFailure.error_message, /LLM content review rejected/);
  assert.equal(directReviewFailure.assets.at(-1).error_message, directReviewFailure.error_message);
  assert.equal(mock.creates.length, createCountBeforeDirectReviewFailure);

  const characterFixtureRequests = mock.creates.filter(request => /角色原型集成测试|按已冻结原型重新生成/.test(String(request.body.prompt)));
  assert.equal(characterFixtureRequests.length, 3);
  assert.equal(mock.creates.length, 12 + characterFixtureRequests.length);
  assert.ok(mock.creates.every((request) => request.authorization === 'autodl-raw-token'));
  assert.ok(mock.polls.length >= 4);
  assert.ok(mock.polls.every((request) => request.authorization === 'autodl-raw-token'));

  const text = mock.creates.find((request) => request.path.endsWith('minimax_h3_lightx2v_no_pic'));
  assertGuardedPrompt(text?.body.prompt, 'AutoDL text video');
  assert.deepEqual({ ...text?.body, prompt: 'AutoDL text video' }, {
    prompt: 'AutoDL text video',
    duration: 6,
    resolution: '768p横',
  });

  const frames = mock.creates.find((request) => request.path.endsWith('minimax_h3_lightx2v'));
  assert.equal(frames?.body.first_frame, 'https://cdn.example.com/first.png');
  assert.equal(frames?.body.last_frame, 'https://cdn.example.com/last.png');

  const multiRequests = mock.creates.filter((request) =>
    request.path.endsWith('minimax_h3_image_audio_to_video_v2_15s') && !characterFixtureRequests.includes(request),
  );
  assert.equal(multiRequests.length, 10);
  for (const request of multiRequests) {
    assert.equal(Number.isInteger(request.body.seed), true);
    assert.ok(Number(request.body.seed) >= 1);
    assert.ok(Number(request.body.seed) <= 999_999_999_999_999);
  }
  assert.equal(new Set(multiRequests.map((request) => request.body.seed)).size, multiRequests.length);
  const [
    base64Multi,
    localMulti,
    migratedRefMulti,
    styledRequest,
    officialOptimized,
    regeneratedRequest,
    directedRequest,
    legacyRequest,
    chatFallbackOptimized,
  ] = multiRequests;
  assert.equal(base64Multi?.body.ref_image_0, imageData0);
  assert.equal(base64Multi?.body.ref_image_1, imageData1);
  assert.equal(base64Multi?.body.ref_audio_0, audioData);

  assert.equal(localMulti?.body.ref_image_0, `data:image/png;base64,${localImage.toString('base64')}`);
  assert.equal(localMulti?.body.ref_audio_0, `data:audio/mpeg;base64,${localAudio.toString('base64')}`);
  // A migrated reference (media/refs/<hash>.png, absolute URL) must reach the upstream
  // as exactly the bytes that were extracted, and must still be servable as an image so
  // the browser can render it in the detail view.
  assert.equal(migratedRefMulti?.body.ref_image_0, `data:image/png;base64,${refImage.toString('base64')}`);
  assert.equal(migratedRefMulti?.body.ref_audio_0, `data:audio/mpeg;base64,${localAudio.toString('base64')}`);
  const servedRef = await fetch(refImageUrl);
  assert.equal(servedRef.status, 200);
  assert.match(String(servedRef.headers.get('content-type')), /^image\/png/);
  assert.deepEqual(Buffer.from(await servedRef.arrayBuffer()), refImage);
  assert.equal(styledRequest?.body.ref_image_0, `data:image/png;base64,${Buffer.from('styled-background').toString('base64')}`);
  assert.equal(styledRequest?.body.ref_image_1, imageData1);
  assert.match(String(styledRequest?.body.prompt), /heavy film grain/);
  assert.match(String(styledRequest?.body.prompt), /no wax-figure symmetry, natural imperfections preserved/);

  assert.equal(minimaxMock.creates.length, 3);
  assert.equal(minimaxMock.polls.length, 3);
  assert.ok(minimaxMock.creates.every((request) => request.authorization === 'Bearer official-minimax-token'));
  assert.ok(minimaxMock.polls.every((request) => request.authorization === 'Bearer official-minimax-token'));
  const contextBody = minimaxMock.creates[0].body as any;
  assert.equal(contextBody.model, 'MiniMax-H3');
  assert.equal(contextBody.ratio, 'adaptive');
  assert.deepEqual(
    contextBody.content.map((item: any) => item.role || item.type),
    ['text', 'reference_image', 'reference_image'],
  );
  assert.equal(contextBody.content.some((item: any) => item.type === 'audio_url'), false);
  assert.equal(contextBody.content.some((item: any) => item.type === 'video_url'), false);
  // MiniMax cannot reach localhost, so local refs must be resolved back to base64
  // before the H3 context request — the stored form is a ref URL, the sent form is not.
  assert.deepEqual(
    contextBody.content
      .filter((item: any) => item.role === 'reference_image')
      .map((item: any) => item.image_url.url),
    [imageData0, imageData1],
  );
  assertGuardedPrompt(officialOptimized?.body.prompt, officialH3Prompt);
  assert.equal(officialOptimized?.body.resolution, '768p竖');
  assertSubjectCompiledPrompt(chatFallbackOptimized?.body.prompt, 'Begin with <Subject 1> from <Picture 1> beside the window', 2);
  assertSubjectCompiledPrompt(regeneratedRequest?.body.prompt, 'Begin with <Subject 1> from <Picture 1> beside the window', 2);
  assertSubjectCompiledPrompt(directedRequest?.body.prompt, 'Begin with <Subject 1> from <Picture 1> beside the window', 1);
  assertGuardedPrompt(legacyRequest?.body.prompt, 'legacy optimized prompt');
  assert.equal(regeneratedInput.seed, regeneratedRequest?.body.seed);

  // 镜头质感生成背景图后，剩余参考图仍需归类为 Subject。
  // 漂移稿不再触发格式修复：缺章节的写手稿会被 Subject 装配器直接补齐，只留下告警。
  // 中文源提示命中语言守卫时多一次语言修复。
  // 每次进入锁定格式编译前还要先跑一次分镜计划（同样带参考图），因此多 7 次调用。
  // 有参考图的 7 次生成现在还要先把素材归类成 Subject 清单，再多 7 次调用。
  assert.equal(mock.chats.length, 23);
  const h3ManifestChatBodies = mock.chats
    .map((request) => request.body as any)
    .filter((body) => JSON.stringify(body).includes('subject binder for MiniMax H3 reference generation'));
  assert.equal(h3ManifestChatBodies.length, 7);
  const h3ShotPlanChatBodies = mock.chats
    .map((request) => request.body as any)
    .filter((body) => JSON.stringify(body).includes('你是分镜师'));
  assert.equal(h3ShotPlanChatBodies.length, 7);
  // 分镜计划必须连同参考图一起提交，LLM 才能在排镜前看到人物与场景证据。
  // 每一次计划调用都要带图：内容块数量随本次参考图数量变化，因此只断言结构与图片本身。
  for (const planBody of h3ShotPlanChatBodies) {
    const content = planBody.messages[1].content as any[];
    assert.equal(Array.isArray(content), true);
    assert.ok(content.filter((part) => part.type === 'image_url').length >= 1);
    assert.match(content[0].text, /原始脚本：/);
    assert.match(planBody.messages[0].content, /电影技巧选择/);
    assert.match(planBody.messages[0].content, /推拉变焦 Dolly zoom/);
    assert.match(planBody.messages[0].content, /固定机位是完整有效的选择/);
  }
  const twoImagePlanContent = h3ShotPlanChatBodies.find(
    (body) => (body.messages[1].content as any[]).some((part) => part.type === 'image_url' && part.image_url.url === imageData0)
      && (body.messages[1].content as any[]).some((part) => part.type === 'image_url' && part.image_url.url === imageData1),
  )?.messages[1].content as any[];
  assert.deepEqual(twoImagePlanContent.map((part) => part.type), ['text', 'text', 'image_url', 'text', 'image_url']);
  assert.deepEqual(twoImagePlanContent[2], { type: 'image_url', image_url: { url: imageData0 } });
  assert.deepEqual(twoImagePlanContent[4], { type: 'image_url', image_url: { url: imageData1 } });
  assert.match(twoImagePlanContent[1].text, /<Picture 1>（reference image）：先读这张图的人物与场景证据，再排分镜。/);
  assert.match(twoImagePlanContent[0].text, /参考图: <Picture 1>: reference image; <Picture 2>: reference image/);
  assert.ok(mock.chats.every((request) => request.authorization === 'Bearer autodl-raw-token'));
  const h3StyleChatBodies = mock.chats
    .map((request) => request.body as any)
    // 预算已统一到上游上限，H3 改写不再与 max_tokens 与自己人区分：排掉分镜计划与
    // 旧版优化，剩下的就是 H3 写手 / 格式修复 / 语言修复 / 对白修复。
    .filter((body) => body.max_tokens === CHAT_MAX_TOKENS
      && !JSON.stringify(body).includes('你是分镜师')
      && !JSON.stringify(body).includes('Grok Imagine image/video generation'));
  // 8 次改写（7 次写手 + 1 次语言修复）之外，每次带参考图的编译还会先发一次素材清单调用。
  assert.equal(h3StyleChatBodies.length, 15);
  // 计划是写手的权威切点：每一次进入锁定格式编译的改写都必须同时收到计划原文。
  // “force chat failure” 用例会让计划调用同样失败，这类调用按设计没有计划。
  const h3PlanLessDraftBodies = h3StyleChatBodies.filter((body) =>
    String(body.messages?.[0]?.content).includes('official MiniMax H3 prompt-writing contract')
    && !JSON.stringify(body).includes('force chat failure'),
  );
  assert.equal(
    h3PlanLessDraftBodies.filter((body) => JSON.stringify(body).includes('Approved shot plan for this clip')).length,
    h3PlanLessDraftBodies.length,
    `未收到计划的改写调用: ${h3PlanLessDraftBodies
      .filter((body) => !JSON.stringify(body).includes('Approved shot plan for this clip'))
      .map((body) => `${(String((body.messages[1].content as any[])[0].text).match(/H3 scenario: (\S+)/) || [])[1]}/${(String((body.messages[1].content as any[])[0].text).match(/Target duration: ([\d.]+)/) || [])[1]}`)
      .join(', ')}`,
  );
  // Repair calls share the token budget but use the repairer system prompt.
  // 这套用例里的漂移稿已被装配器补齐，因此没有格式修复调用；一旦出现修复调用，
  // 它仍必须只拿格式修复权限，不能取得摄影重排权。
  const h3RepairChatBodies = h3StyleChatBodies.filter((body) =>
    JSON.stringify(body).includes('strict MiniMax H3 prompt format repairer'),
  );
  for (const repairBody of h3RepairChatBodies) {
    assert.doesNotMatch(repairBody.messages[0].content, /Camera simplification during budget repair/, '纯格式修复不得取得摄影重排权');
  }
  // 语言修复只在语言守卫命中时发起：这次修复稿仍是英文，属于修复无效的情形。
  const h3LanguageRepairChatBodies = h3StyleChatBodies.filter((body) =>
    JSON.stringify(body).includes('MiniMax H3 prompt language repairer'),
  );
  assert.equal(h3LanguageRepairChatBodies.length, 1);
  const h3DraftChatBodies = h3StyleChatBodies.filter((body) =>
    JSON.stringify(body).includes('official MiniMax H3 prompt-writing contract'),
  );
  // 7 次改写：写手与官方任务失败后的 Chat 兜底格式化共用同一份契约文本。
  assert.equal(h3DraftChatBodies.length, 7);
  // 在真实服务出站处验证：分镜、模仿、格式修复、语言修复都收到同一内容边界。
  for (const body of [...h3ShotPlanChatBodies, ...h3DraftChatBodies, ...h3RepairChatBodies, ...h3LanguageRepairChatBodies]) {
    assert.ok(String(body.messages[0].content).includes(H3_CONTENT_POLICY));
  }
  const standardH3StyleChatBodies = h3DraftChatBodies.filter(
    (body) =>
      !JSON.stringify(body).includes('Optional directing-method layer')
      && !JSON.stringify(body).includes('Visual-treatment sentence (fixed text)'),
  );
  assert.equal(standardH3StyleChatBodies.length, 5);
  // 带镜头质感预设的那次改写：句子原样给出，且不再要求写手自己声明介质。
  const presetChatBodies = h3DraftChatBodies.filter((body) =>
    JSON.stringify(body).includes('Visual-treatment sentence (fixed text)'),
  );
  assert.equal(presetChatBodies.length, 1);
  assert.match(presetChatBodies[0].messages[0].content, /MUST begin with exactly this sentence/);
  assert.match(presetChatBodies[0].messages[0].content, /heavy film grain/);
  assert.doesNotMatch(presetChatBodies[0].messages[0].content, /state the medium explicitly as live action/);
  for (const chatBody of standardH3StyleChatBodies) {
    const system = String(chatBody.messages[0].content);
    assert.equal(chatBody.model, 'mock-chat');
    assert.match(system, /subject_definitions:/);
    assert.match(system, /official MiniMax H3 prompt-writing contract/);
    if (system.includes('Subject-manifest rules')) {
      // 清单模式：写手不再自己定义 Subject，只负责正文与声音段。
      assert.match(system, /Never repeat its identity, face, hair, body, costume or voice description/);
      assert.match(system, /summary MUST begin with \[reference generation\]/);
    } else {
      assert.match(system, /They are not one-to-one/);
      assert.match(system, /Explicit user statements about same\/different identity override visual inference/);
      assert.match(system, /summary MUST begin with \[reference generation\]/);
    }
    assert.doesNotMatch(system, /identity_relationships|multimodal reference/);
    const content = chatBody.messages[1].content as any[];
    assert.equal(Array.isArray(content), true);
    assert.equal(content.length, 5);
    assert.match(content[0].text, /Target duration: 15 seconds/);
    assert.match(content[0].text, /<Picture 1>: reference image/);
    assert.match(content[0].text, /<Picture 2>: reference image/);
    assert.match(content[1].text, /<Picture 1> visual input/);
    assert.deepEqual(content[2], { type: 'image_url', image_url: { url: imageData0 } });
    assert.match(content[3].text, /<Picture 2> visual input/);
    assert.deepEqual(content[4], { type: 'image_url', image_url: { url: imageData1 } });
    assert.equal(JSON.stringify(content).includes(audioData), false);
  }
  // 用户“图一和 pic 2 是同一个主体”的明确说明必须送到素材归类器，而不是靠写手自己猜。
  assert.ok(
    h3ManifestChatBodies.some((chatBody) =>
      JSON.stringify(chatBody.messages[1].content).includes('图一和 pic 2 是同一个主体'),
    ),
  );
  const legacyChatBody = mock.chats.find((request) => JSON.stringify(request.body).includes('Grok Imagine image/video generation'))?.body as any;
  assert.equal(legacyChatBody.model, 'mock-chat');
  assert.match(legacyChatBody.messages[0].content, /Grok Imagine image\/video generation/);
  assert.equal(typeof legacyChatBody.messages[1].content, 'string');

  // 语言守卫端到端：中文源提示 + 英文首稿 → 一次“只改语言”的重写，结构与标签不动。
  // 这一例放在绝对调用计数之后，改用相对增量断言。
  const createsBeforeLanguageRepair = mock.creates.length;
  const chatsBeforeLanguageRepair = mock.chats.length;
  const languageRepaired = await submit('autodl-h3-language-repair-0001', {
    prompt: '图一和 pic 2 是同一个主体，保持每张图中的服饰细节 force h3 language repair',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 15,
    reference_image_urls: [imageData0, imageData1],
    optimize_prompt: true,
    optimize_mode: 'h3_style',
    seed: 13,
  });
  assert.equal(languageRepaired.status, 'completed');
  // 首稿一次 + 语言修复一次；锁定格式之前的分镜计划与素材清单各再加一次。
  assert.equal(mock.chats.length, chatsBeforeLanguageRepair + 4);
  assert.equal(mock.creates.length, createsBeforeLanguageRepair + 1);
  const languageRepairChatBody = mock.chats.at(-1)?.body as any;
  assert.match(JSON.stringify(languageRepairChatBody.messages[0]), /language repairer/);
  assert.match(languageRepaired.prompt, /目标视频为写实电影质感/);
  assert.match(languageRepaired.prompt, /\[Shot 2\] At 00:03\.000, 切到站台上的 <Subject 2>/);
  assert.equal(/Begin with <Subject 1>/.test(languageRepaired.prompt), false);
  const languageRepairedMeta = JSON.parse(languageRepaired.meta_json) as Record<string, unknown>;
  assert.equal(languageRepairedMeta.optimize_provider, 'chat_h3_style');
  assert.equal(languageRepairedMeta.optimize_warning, null);
  const languageRepairedAssetInput = JSON.parse(languageRepaired.assets[0].input_json) as Record<string, unknown>;
  assert.equal(languageRepairedAssetInput.optimize_warning, null);
  assert.equal(
    mock.creates.at(-1)?.body.prompt,
    languageRepaired.prompt,
  );

  // #427：首稿格式合法但动作过载，必须再编排一次，再将校正稿提交给视频上游。
  const chatsBeforeCombat = mock.chats.length;
  const createsBeforeCombat = mock.creates.length;
  const combat = await submit('autodl-h3-combat-427-regression', {
    prompt: combat427.original, aspect_ratio: '16:9', resolution: '768p', duration: 10,
    optimize_prompt: true, optimize_mode: 'h3_style',
  });
  assert.equal(combat.status, 'completed');
  assert.equal(mock.creates.length, createsBeforeCombat + 1);
  // 顺序固定为：素材清单 → 分镜计划 → 首稿 → 动作预算重编。
  const combatCalls = mock.chats.slice(chatsBeforeCombat).map(request => JSON.stringify(request.body));
  assert.equal(mock.chats.length, chatsBeforeCombat + 3);
  assert.match(combatCalls[0], /你是分镜师/);
  assert.match(combatCalls[0], /目标时长: 10 秒/);
  assert.match(combatCalls[1], /Imitation is not identity or anatomy/);
  assert.match(combatCalls[1], /Approved shot plan for this clip/);
  assert.match(combatCalls[2], /Original user script \(authoritative\)/);
  assert.match(combatCalls[2], /Action-budget problems to repair/);
  assert.match(combatCalls[2], /Re-plan the actions and cut times together/);
  assert.match(combatCalls[2], /\[Shot 2\]/);
  assert.equal(combat.prompt, combat427Repaired);
  assert.equal(mock.creates.at(-1)?.body.prompt, combat427Repaired);
  assert.equal(combat.assets[0].prompt, combat427Repaired);
  assert.doesNotMatch(combat.prompt, /1980s|重爪|甩尾/);
  assert.deepEqual(collectH3ActionTimelineWarnings(combat.prompt, 10), []);
  assert.match(JSON.parse(combat.meta_json).optimize_warning, /人体仿生动作未消歧/);

  // 非打斗首稿：每镜 1.25 秒，切点合法，但挂水晶与符文渐亮的正文演不完。
  const chatsBeforeQuiet = mock.chats.length;
  const createsBeforeQuiet = mock.creates.length;
  const quiet = await submit('autodl-h3-quiet-screen-time-regression', {
    prompt: quietBudgetSource, aspect_ratio: '16:9', resolution: '768p', duration: 10,
    optimize_prompt: true, optimize_mode: 'h3_style',
  });
  const quietCalls = mock.chats.slice(chatsBeforeQuiet).map(request => JSON.stringify(request.body));
  assert.equal(quietCalls.length, 3, 'plan → writer → one screen-time repair');
  assert.match(quietCalls[2], /先后阶段/);
  assert.match(quietCalls[2], /画面时间预算/);
  assert.match(quietCalls[2], /Camera simplification during budget repair/);
  assert.match(quietCalls[2], /Simplify or remove model-added camera travel/);
  assert.match(quietCalls[2], /explicitly required by the original user/);
  assert.match(quietCalls[2], /supplied keyframe alignment/);
  assert.equal(mock.creates.length, createsBeforeQuiet + 1);
  assert.equal(quiet.status, 'completed');
  assert.equal(quiet.prompt, quietBudgetRepaired);
  assert.equal(mock.creates.at(-1)?.body.prompt, quietBudgetRepaired);
  assert.equal(quiet.assets[0].prompt, quietBudgetRepaired);
  assert.deepEqual(collectH3ScreenTimeWarnings(quiet.prompt, 10), []);
  assert.match(JSON.parse(quiet.meta_json).optimize_warning, /动作预算超限/);

  for (const sample of [
    { key: 'autodl-auto-style-vhs', prompt: '2000s home VHS, a kitchen at night', style: '2000s home VHS', scene: 'A kitchen at night' },
    { key: 'autodl-auto-style-film', prompt: '1970s film, a railway station at dawn', style: '1970s film', scene: 'A railway station at dawn' },
  ]) {
    const automatic = await submit(sample.key, {
      prompt: sample.prompt, aspect_ratio: '16:9', resolution: '768p', duration: 5,
      style_preset: 'auto', optimize_prompt: true, optimize_mode: 'h3_style',
    });
    assert.equal(automatic.status, 'completed', automatic.error_message || '');
    assert.equal(automatic.type, 'video');
    assert.equal(automatic.assets.filter((asset: { kind: string }) => asset.kind === 'image' && asset.mode === 'style-background').length, 1);
    assert.match(String(mock.images.at(-1)?.body.prompt), new RegExp(sample.style));
    assert.match(String(mock.images.at(-1)?.body.prompt), new RegExp(sample.scene));
    assert.match(String(mock.creates.at(-1)?.body.prompt), new RegExp(sample.style));
  }

  const imagesBeforeInvalidAnalysis = mock.images.length;
  const createsBeforeInvalidAnalysis = mock.creates.length;
  const invalidAnalysis = await submit('autodl-invalid-style-analysis', {
    prompt: 'force invalid style analysis', aspect_ratio: '16:9', resolution: '768p', duration: 5,
    style_preset: 'auto', optimize_prompt: true, optimize_mode: 'h3_style',
  });
  assert.equal(invalidAnalysis.status, 'failed');
  assert.equal(mock.images.length, imagesBeforeInvalidAnalysis);
  assert.equal(mock.creates.length, createsBeforeInvalidAnalysis);

  const createsBeforeBackgroundFailure = mock.creates.length;
  const backgroundFailure = await submit('autodl-style-background-failure-0001', {
    prompt: 'force background failure', aspect_ratio: '16:9', resolution: '768p', duration: 5,
    style_preset: 'hk_film_1980s', optimize_prompt: true, optimize_mode: 'h3_style',
  });
  assert.equal(backgroundFailure.status, 'failed');
  assert.equal(mock.creates.length, createsBeforeBackgroundFailure, '背景生成失败时不得提交视频');

  // 中转站不保证开着编辑口：重绘被拒时退回按场景描述重新生成，视频继续。
  const imagesBeforeEditFallback = mock.images.length;
  const createsBeforeEditFallback = mock.creates.length;
  const editFallback = await submit('autodl-style-edit-fallback-0001', {
    prompt: 'force edit fallback',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 5,
    reference_image_urls: [imageData0],
    style_background_reference_index: 0,
    style_preset: 'hk_film_1980s',
    optimize_prompt: true,
  });
  assert.equal(editFallback.status, 'completed', editFallback.error_message || '');
  const fallbackImages = mock.images.slice(imagesBeforeEditFallback);
  assert.deepEqual(fallbackImages.map((image) => image.path), ['/v1/images/edits', '/v1/images/generations']);
  assert.equal(editFallback.assets.filter((asset: { kind: string }) => asset.mode === 'style-background').length, 1);
  assert.equal(JSON.parse(editFallback.meta_json).style_background_edit_fallback, true);
  assert.equal(mock.creates.length, createsBeforeEditFallback + 1);

  const invalidMode = await fetch(`${baseUrl}/api/generate/video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'autodl-invalid-opt-mode-0001' },
    body: JSON.stringify({
      prompt: 'invalid optimize mode',
      aspect_ratio: '16:9',
      resolution: '768p',
      duration: 6,
      optimize_prompt: true,
      optimize_mode: 'unknown',
    }),
  });
  assert.equal(invalidMode.status, 400);
  assert.equal(((await invalidMode.json()) as any).error.code, 'PROMPT_OPTIMIZE_MODE_INVALID');

  const invalidDirectingMethod = await fetch(`${baseUrl}/api/generate/video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'autodl-invalid-directing-0001' },
    body: JSON.stringify({
      prompt: 'invalid directing method',
      aspect_ratio: '16:9',
      resolution: '768p',
      duration: 6,
      optimize_prompt: true,
      optimize_mode: 'h3_style',
      directing_method_preset: 'unknown',
    }),
  });
  assert.equal(invalidDirectingMethod.status, 400);
  assert.equal(((await invalidDirectingMethod.json()) as any).error.code, 'DIRECTING_METHOD_INVALID');

  const invalidShotReconstruction = await fetch(`${baseUrl}/api/generate/video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'autodl-directing-shot-flag-0001' },
    body: JSON.stringify({
      prompt: 'invalid shot reconstruction flag',
      aspect_ratio: '16:9',
      resolution: '768p',
      duration: 6,
      optimize_prompt: true,
      optimize_mode: 'h3_style',
      directing_method_preset: 'king_hu',
      directing_method_shot_reconstruction: 'yes',
    }),
  });
  assert.equal(invalidShotReconstruction.status, 400);
  assert.equal(
    ((await invalidShotReconstruction.json()) as any).error.code,
    'DIRECTING_METHOD_SHOT_RECONSTRUCTION_INVALID',
  );

  const invalidNarrativeReconstruction = await fetch(`${baseUrl}/api/generate/video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'autodl-directing-narrative-flag-0001' },
    body: JSON.stringify({
      prompt: 'invalid narrative reconstruction flag',
      aspect_ratio: '16:9',
      resolution: '768p',
      duration: 6,
      optimize_prompt: true,
      optimize_mode: 'h3_style',
      directing_method_preset: 'king_hu',
      directing_method_narrative_reconstruction: 'on',
    }),
  });
  assert.equal(invalidNarrativeReconstruction.status, 400);
  assert.equal(
    ((await invalidNarrativeReconstruction.json()) as any).error.code,
    'DIRECTING_METHOD_NARRATIVE_RECONSTRUCTION_INVALID',
  );

  const directingMethodWithLegacy = await fetch(`${baseUrl}/api/generate/video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'autodl-directing-legacy-0001' },
    body: JSON.stringify({
      prompt: 'directing method with legacy optimizer',
      aspect_ratio: '16:9',
      resolution: '768p',
      duration: 6,
      optimize_prompt: true,
      optimize_mode: 'legacy',
      directing_method_preset: 'tsui_hark',
      directing_method_strength: 'medium',
    }),
  });
  assert.equal(directingMethodWithLegacy.status, 400);
  assert.equal(((await directingMethodWithLegacy.json()) as any).error.code, 'DIRECTING_METHOD_UNSUPPORTED');

  const businessFailure = await submit('autodl-business-failure-0001', {
    prompt: 'force AutoDL business failure',
    aspect_ratio: '2:3',
    resolution: '768p',
    duration: 10,
    reference_image_urls: [imageData0],
    optimize_prompt: false,
  });
  assert.equal(businessFailure.status, 'failed');
  assert.equal(businessFailure.error_code, 'AUTODL_TASK_SUBMIT_FAILED');
  assert.equal(businessFailure.error_message, 'mock AutoDL parameter rejected');
  assert.equal(Number.isInteger(JSON.parse(businessFailure.assets.at(-1).input_json).seed), true);
  // The preflight must record the resolved workflow id, not the whole adapted
  // request body (which would duplicate the base64 reference media).
  assert.equal(
    JSON.parse(businessFailure.assets.at(-1).input_json).workflow_id,
    'minimax_h3_image_audio_to_video_v2_15s',
  );

  // A refresh must not downgrade a recorded terminal failure code. The refresh
  // endpoint reconciles with an empty patch, which used to overwrite the real
  // cause with the generic ASSET_PROCESSING_FAILED.
  const refreshedFailure = (await (
    await fetch(`${baseUrl}/api/generations/${businessFailure.id}/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
  ).json()) as any;
  assert.equal(refreshedFailure.status, 'failed');
  assert.equal(refreshedFailure.error_code, 'AUTODL_TASK_SUBMIT_FAILED');
  assert.equal(refreshedFailure.error_message, 'mock AutoDL parameter rejected');

  const networkFailure = await submit('autodl-network-failure-0001', {
    prompt: 'force AutoDL network failure',
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 6,
    reference_image_urls: [imageData0],
    optimize_prompt: false,
  });
  assert.equal(networkFailure.status, 'failed');
  assert.equal(networkFailure.error_code, 'XAI_NETWORK_ERROR');
  // Must carry the transport-level reason, not just the friendly sentence.
  assert.match(networkFailure.error_message, /^无法连接上游服务，请检查网络或接口地址/);

  const createCount = mock.creates.length;
  const invalid = await submit('autodl-invalid-base64-0001', {
    prompt: 'invalid base64 input',
    aspect_ratio: '16:9',
    resolution: '480p',
    duration: 8,
    reference_image_urls: ['data:image/gif;base64,aW52YWxpZA=='],
  });
  assert.equal(invalid.status, 'failed');
  assert.equal(invalid.error_code, 'AUTODL_IMAGE_FORMAT_UNSUPPORTED');
  assert.equal(mock.creates.length, createCount);

  const createCountBeforeRestart = mock.creates.length;
  const interruptedResponse = await fetch(`${baseUrl}/api/generate/video`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'autodl-interrupted-optimize-0001' },
    body: JSON.stringify({
      prompt: 'hold optimization for restart',
      aspect_ratio: '2:3',
      resolution: '768p',
      duration: 15,
      reference_image_urls: [imageData0],
      optimize_prompt: true,
      optimize_mode: 'h3_context_ir',
    }),
  });
  assert.equal(interruptedResponse.status, 202);
  const interrupted = (await interruptedResponse.json()) as any;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (minimaxMock.creates.some((request) => JSON.stringify(request.body).includes('hold optimization for restart'))) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(
    minimaxMock.creates.some((request) => JSON.stringify(request.body).includes('hold optimization for restart')),
    true,
  );

  child.kill('SIGTERM');
  if (child.exitCode == null) await once(child, 'exit');
  child = spawnApp();
  await waitForServer(baseUrl, child);

  // 启动恢复是异步跑的：/health 一可用就读状态会读到恢复前的 processing，所以这里轮询
  // 而不是断一次，避免整条用例被这个竞态随机判失败。
  const readInterrupted = async () =>
    (await fetch(`${baseUrl}/api/generations/${interrupted.id}`).then((response) => response.json())) as any;
  let recovered = await readInterrupted();
  for (let attempt = 0; attempt < 100 && recovered.status !== 'failed'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    recovered = await readInterrupted();
  }
  assert.equal(recovered.status, 'failed');
  assert.equal(recovered.phase, 'failed');
  assert.equal(recovered.error_code, 'VIDEO_OPTIMIZE_INTERRUPTED');
  assert.match(recovered.error_message, /服务重启中断了提示词优化/);
  // 这种失败没有任务号可复查，但可以在任务页原地重提，所以恢复消息要指向重提而不是回画廊重填。
  assert.match(recovered.error_message, /可以直接重新提交这次任务/);
  assert.equal(recovered.assets.at(-1).status, 'failed');
  assert.equal(recovered.assets.at(-1).error_message, recovered.error_message);
  assert.equal(mock.creates.length, createCountBeforeRestart);
});

test('AutoDL extracts MP4 audio before submitting local, inline, remote and character references (#408)', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-autodl-mp4-'));
  const media = path.join(temporary, 'media');
  await fs.mkdir(media);
  const source = path.join(media, 'reference.mp4');
  await promisify(execFile)(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', source]);
  const bytes = await fs.readFile(source);
  const mock = await startMockAutoDl(bytes);
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_PATH: path.join(temporary, 'test.db'), MEDIA_DIR: media, PUBLIC_BASE_URL: base, XAI_API_BASE_URL: `http://127.0.0.1:${mock.port}`, XAI_API_KEY: 'mock-only', XAI_HEALTH_PATH: '/docs/comfyui_api/', GENERATE_RATE_LIMIT: '100' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => { child.kill(); if (child.exitCode == null) await once(child, 'exit'); await closeServer(mock.server); await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await waitForServer(base, child);
  await fetch(`${base}/api/settings/bindings/video`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId: null, modelId: 'minimax_h3_zm_u24' }) });
  const inline = `data:video/mp4;base64,${bytes.toString('base64')}`;
  const profileResponse = await fetch(`${base}/api/character-profiles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'MP4 声音人物', description: '成年男性，深色短发', audioUrl: inline }) });
  assert.equal(profileResponse.status, 200);
  const profile = await profileResponse.json() as any;
  const bodies = [
    { reference_audio_urls: ['/media/reference.mp4'] },
    { reference_audio_urls: [inline] },
    { reference_audio_urls: [`http://127.0.0.1:${mock.port}/reference.mp4`] },
    { character_ids: [profile.id] },
  ];
  for (const [index, refs] of bodies.entries()) {
    const response = await fetch(`${base}/api/generate/video`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': `mp4-reference-case-${index}` }, body: JSON.stringify({ prompt: 'MP4 audio regression', resolution: '768p', aspect_ratio: '9:16', duration: 10, seed: 99404767830838, optimize_prompt: false, ...refs }) });
    assert.equal(response.status, 202);
    const created = await response.json() as any;
    const finished = await waitForGeneration(base, created.id);
    assert.equal(finished.status, 'completed', finished.error_message);
    const sent = mock.creates.at(-1)!.body;
    assert.equal(sent.resolution, '768p竖');
    assert.equal(sent.seed, 99404767830838);
    assert.match(String(sent.ref_audio_0), /^data:audio\/wav;base64,/);
    const wav = Buffer.from(String(sent.ref_audio_0).split(',')[1], 'base64');
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    const input = JSON.parse(finished.assets[0].input_json);
    if (index === 3) assert.equal(input.character_profiles[0].audioUrl, profile.audioUrl, 'frozen snapshot preserves original MP4');
  }
  const count = mock.creates.length;
  const bad = await fetch(`${base}/api/generate/video`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'mp4-invalid-reference' }, body: JSON.stringify({ prompt: 'bad MP4 audio', optimize_prompt: false, reference_audio_urls: ['data:video/mp4;base64,YmFk'] }) });
  const createdBad = await bad.json() as any;
  const failed = await waitForGeneration(base, createdBad.id);
  assert.equal(failed.error_code, 'REFERENCE_AUDIO_CONVERSION_FAILED');
  assert.equal(mock.creates.length, count, 'invalid audio must fail before the upstream request');
  assert.deepEqual(await fs.readFile(source), bytes);
});
