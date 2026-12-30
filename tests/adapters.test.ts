import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGNES_IMAGE_MODEL,
  AUTODL_BLANK_IMAGE_URL,
  AGNES_VIDEO_MODEL,
  AUTODL_H3_FRAME_WORKFLOW,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_FAST,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_803,
  AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION,
  AUTODL_H3_ACTION_MAX_PROMPT_CHARS,
  AUTODL_H3_T2V_WORKFLOW,
  AUTODL_H3_TITI_WORKFLOW,
  AUTODL_H3_TITIM_WORKFLOW,
  AUTODL_H3_MAX_PROMPT_CHARS,
  MINIMAX_VIDEO_MODEL,
  MINIMAX_VIDEO_MODEL_MAX,
  APIAW_MAX_REFERENCE_AUDIOS,
  APIAW_MAX_REFERENCE_IMAGES,
  APIAW_VIDEO_MODEL,
  GOANYAI_VIDEO_MODEL,
  goanyaiVideoDuration,
  goanyaiVideoRatio,
  goanyaiVideoResolution,
  adaptImageBody,
  adaptImageEditSource,
  adaptVideoPollPath,
  adaptVideoRegeneration,
  adaptVideoStart,
  agnesNumFramesFromDuration,
  agnesVideoDimensions,
  apiawVideoDuration,
  apiawVideoMode,
  apiawVideoRatio,
  apiawVideoResolution,
  assertVideoEditSupported,
  buildOpenAiImageEditForm,
  detectProviderFamily,
  extractVideoStartId,
  mapAgnesImageSize,
  mapOpenRouterImageResolution,
  miniMaxBaseVideoSourceIsUsable,
  miniMaxBaseVideoUrlIsPublic,
  miniMaxTextRatio,
  miniMaxVideoDuration,
  miniMaxVideoResolution,
  normalizeVideoResult,
  openAiImageSize,
  requestImageItems,
} from '../server/adapters.js';
import { AppError } from '../server/errors.js';

test('detectProviderFamily routes agnes by base URL and model id', () => {
  assert.equal(detectProviderFamily('https://apihub.agnes-ai.com', 'anything'), 'agnes');
  assert.equal(detectProviderFamily('https://www.agnes-ai.com', 'anything'), 'agnes');
  assert.equal(detectProviderFamily('https://relay.example.com', AGNES_IMAGE_MODEL), 'agnes');
  assert.equal(detectProviderFamily('https://api.x.ai', 'grok-imagine-image'), 'grok');
  assert.equal(detectProviderFamily('http://127.0.0.1:3001', 'grok-imagine-video'), 'grok');
  assert.equal(detectProviderFamily('http://127.0.0.1:3001', 'custom-model'), 'generic');
  assert.equal(detectProviderFamily('https://autodl.art', AUTODL_H3_T2V_WORKFLOW), 'autodl');
  assert.equal(detectProviderFamily('https://relay.example.com', AUTODL_H3_MULTI_IMAGE_WORKFLOW), 'autodl');
  assert.equal(detectProviderFamily('local://z-image', 'z-image-local'), 'local-z-image');
  assert.equal(detectProviderFamily('https://openrouter.ai/api', 'openai/gpt-image-1'), 'openrouter');
  // Grok Build 订阅代理走 CLI 会话鉴权，不能按 grok-* 模型名落进普通 api.x.ai 通道。
  assert.equal(detectProviderFamily('https://cli-chat-proxy.grok.com/v1', 'grok-4.7'), 'grok-subscription');
  assert.equal(detectProviderFamily('https://api.x.ai', 'grok-4.7'), 'grok');
});

test('detectProviderFamily keeps the local z-image marker scoped to the local endpoint', () => {
  // 回归：线上供应源被填上残留的 `z-image-local` 模型时，不能把整条链路重新判回本机推理，
  // 否则设置页里“切回线上源”永远不会生效。
  assert.equal(detectProviderFamily('https://relay.example.com', 'z-image-local'), 'generic');
  assert.equal(detectProviderFamily('https://api.pptoken.test/v1', 'z-image-local'), 'generic');
  assert.equal(detectProviderFamily('https://api.x.ai', 'z-image-local'), 'grok');
  // 完全没有 baseUrl 时模型名仍是本机 z-image 的兜底判据。
  assert.equal(detectProviderFamily('', 'z-image-local'), 'local-z-image');
  assert.equal(detectProviderFamily(null, 'z-image-local'), 'local-z-image');
  assert.equal(detectProviderFamily('local://z-image', 'z-image-local'), 'local-z-image');
});

test('adaptImageBody: OpenRouter uses the dedicated Image API contract', () => {
  const body = adaptImageBody('openrouter', {
    prompt: 'a red panda astronaut',
    model: 'openai/gpt-image-1',
    count: 3,
    response_format: 'url',
    aspect_ratio: '16:9',
    resolution: '2k',
  });
  assert.deepEqual(body, {
    prompt: 'a red panda astronaut',
    model: 'openai/gpt-image-1',
    n: 3,
    aspect_ratio: '16:9',
    resolution: '2K',
  });
  assert.equal(body.response_format, undefined);
});

test('mapOpenRouterImageResolution normalizes case-sensitive tiers', () => {
  assert.equal(mapOpenRouterImageResolution('1k'), '1K');
  assert.equal(mapOpenRouterImageResolution('2K'), '2K');
  assert.equal(mapOpenRouterImageResolution('4k'), '4K');
  assert.equal(mapOpenRouterImageResolution('512'), '512');
  assert.equal(mapOpenRouterImageResolution(null), null);
});

test('adaptImageEditSource: OpenRouter uses input_references', () => {
  const body = adaptImageBody('openrouter', {
    prompt: 'watercolor',
    model: 'openai/gpt-image-1',
    count: 1,
  });
  adaptImageEditSource('openrouter', body, 'data:image/png;base64,abc');
  assert.deepEqual(body.input_references, [
    { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } },
  ]);
});

test('detectProviderFamily routes OpenAI image models to the OpenAI Images contract', () => {
  assert.equal(detectProviderFamily('https://api.pptoken.cc', 'gpt-image-2'), 'openai-image');
  assert.equal(detectProviderFamily('https://api.pptoken.cc', 'gpt-image-2.5-flare'), 'openai-image');
  assert.equal(detectProviderFamily('https://relay.example.com/v1', 'chatgpt-image-latest'), 'openai-image');
  // OpenRouter 的命名空间 id 仍然走它自己的 /v1/images。
  assert.equal(detectProviderFamily('https://openrouter.ai/api', 'openai/gpt-image-2'), 'openrouter');
  // 其它图片模型不受影响。
  assert.equal(detectProviderFamily('https://api.pptoken.cc', 'grok-imagine-image'), 'grok');
  assert.equal(detectProviderFamily('https://api.pptoken.cc', 'gpt-5.5'), 'generic');
});

test('openAiImageSize maps tiers onto the documented 4K contract', () => {
  assert.equal(openAiImageSize('16:9', '4k'), '3840x2160');
  assert.equal(openAiImageSize('9:16', '4k'), '2160x3840');
  assert.equal(openAiImageSize('1:1', '4k'), '2880x2880');
  assert.equal(openAiImageSize('16:9', '1k'), '1360x768');
  assert.equal(openAiImageSize('2:3', '1k'), '832x1248');
  // OpenAI 没有 auto 尺寸：auto / 缺失比例按正方形算，档位仍然生效。
  assert.equal(openAiImageSize('auto', '2k'), '2048x2048');
  assert.equal(openAiImageSize(null, '2k'), '2048x2048');
  // 缺档位按 1K 处理；显式 WxH 按同一套合同原样接受。
  assert.equal(openAiImageSize('16:9', null), '1360x768');
  assert.equal(openAiImageSize('auto', '1536x1024'), '1536x1024');
});

test('openAiImageSize keeps every composer ratio inside the 4K contract', () => {
  for (const ratio of ['2:3', '3:2', '1:1', '9:16', '16:9', 'auto']) {
    for (const tier of ['1k', '2k', '4k']) {
      const [width, height] = openAiImageSize(ratio, tier).split('x').map(Number);
      assert.equal(width % 16, 0, `${ratio} ${tier} width must be a multiple of 16`);
      assert.equal(height % 16, 0, `${ratio} ${tier} height must be a multiple of 16`);
      assert.ok(Math.max(width, height) <= 3840, `${ratio} ${tier} long edge`);
      assert.ok(width * height >= 655_360, `${ratio} ${tier} min pixels`);
      assert.ok(width * height <= 8_294_400, `${ratio} ${tier} max pixels`);
      assert.ok(Math.max(width / height, height / width) <= 3, `${ratio} ${tier} aspect`);
    }
  }
});

test('openAiImageSize rejects tiers and sizes the 4K contract forbids', () => {
  const isAppError = (code: string) => (error: unknown) =>
    error instanceof AppError && error.code === code;
  assert.throws(() => openAiImageSize('4:1', '1k'), isAppError('OPENAI_IMAGE_RATIO_UNSUPPORTED'));
  assert.throws(() => openAiImageSize('auto', '1500x1000'), isAppError('OPENAI_IMAGE_SIZE_INVALID'));
  assert.throws(() => openAiImageSize('auto', '384x384'), isAppError('OPENAI_IMAGE_SIZE_INVALID'));
  assert.throws(() => openAiImageSize('auto', '3840x2560'), isAppError('OPENAI_IMAGE_SIZE_INVALID'));
  // 视频档位混进图片请求时要点名说清楚，而不是把分辨率悄悄丢掉。
  assert.throws(() => openAiImageSize('16:9', '720p'), isAppError('OPENAI_IMAGE_RESOLUTION_UNSUPPORTED'));
});

test('adaptImageBody: gpt-image sends size and never asks for a url response', () => {
  const body = adaptImageBody('openai-image', {
    prompt: 'a red apple on a wooden table',
    model: 'gpt-image-2',
    count: 2,
    response_format: 'url',
    aspect_ratio: '16:9',
    resolution: '4k',
  });
  assert.deepEqual(body, {
    prompt: 'a red apple on a wooden table',
    model: 'gpt-image-2',
    n: 2,
    size: '3840x2160',
    quality: 'high',
    output_format: 'png',
  });
  // 中转站的 `url` 响应落在取不回来的 CDN 上（实测 401 / 404），只认内联 base64。
  assert.equal(body.response_format, undefined);
  assert.equal(body.aspect_ratio, undefined);
  assert.equal(body.resolution, undefined);
});

test('buildOpenAiImageEditForm sends the official multipart edit contract', async () => {
  const bytes = Buffer.from('fake-png-bytes');
  const form = buildOpenAiImageEditForm({
    prompt: 'make the square green',
    model: 'gpt-image-2',
    count: 1,
    aspectRatio: '9:16',
    resolution: '2k',
    image: { filename: 'input.png', mimeType: 'image/png', bytes },
  });
  assert.equal(form.get('model'), 'gpt-image-2');
  assert.equal(form.get('prompt'), 'make the square green');
  assert.equal(form.get('n'), '1');
  assert.equal(form.get('size'), '1536x2720');
  assert.equal(form.get('quality'), 'high');
  assert.equal(form.get('output_format'), 'png');
  const file = form.get('image') as File;
  assert.equal(file.name, 'input.png');
  assert.equal(file.type, 'image/png');
  assert.equal(Buffer.from(await file.arrayBuffer()).toString(), 'fake-png-bytes');
});

test('requestImageItems hands the gpt-image FormData to the sender unchanged', async () => {
  const form = new FormData();
  form.set('model', 'gpt-image-2');
  const sent: unknown[] = [];
  const result = await requestImageItems(
    'openai-image',
    async (payload) => {
      sent.push(payload);
      return { data: [{ b64_json: 'eA==' }] };
    },
    form,
    3,
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0], form);
  assert.equal(result.data?.[0].b64_json, 'eA==');
});

test('mapAgnesImageSize maps 1k/2k/3k/4k and defaults to 1K', () => {
  assert.equal(mapAgnesImageSize('1k'), '1K');
  assert.equal(mapAgnesImageSize('2k'), '2K');
  assert.equal(mapAgnesImageSize('4K'), '4K');
  assert.equal(mapAgnesImageSize('1080p'), '1K');
  assert.equal(mapAgnesImageSize(null), '1K');
});

test('adaptImageBody: agnes drops n and moves response_format into extra_body', () => {
  const body = adaptImageBody('agnes', {
    prompt: 'hello',
    model: AGNES_IMAGE_MODEL,
    count: 4,
    response_format: 'url',
    aspect_ratio: '16:9',
    resolution: '2k',
  });
  assert.equal(body.n, undefined);
  assert.equal(body.prompt, 'hello');
  assert.equal(body.model, AGNES_IMAGE_MODEL);
  assert.equal(body.size, '2K');
  assert.equal(body.ratio, '16:9');
  assert.deepEqual((body.extra_body as Record<string, unknown>).response_format, 'url');
});

test('adaptImageBody: agnes omits ratio for auto and keeps generic body for grok', () => {
  const agnesAuto = adaptImageBody('agnes', {
    prompt: 'p',
    model: AGNES_IMAGE_MODEL,
    count: 1,
    aspect_ratio: 'auto',
    resolution: '1k',
  });
  assert.equal(agnesAuto.ratio, undefined);

  const grok = adaptImageBody('grok', {
    prompt: 'p',
    model: 'grok-imagine-image',
    count: 2,
    aspect_ratio: '2:3',
    resolution: '1k',
  });
  assert.equal(grok.n, 2);
  assert.equal(grok.aspect_ratio, '2:3');
  assert.equal(grok.resolution, '1k');
  assert.equal(grok.response_format, 'url');
});

test('adaptImageEditSource: agnes uses extra_body.image array, others use image object', () => {
  const agnes = adaptImageBody('agnes', { prompt: 'p', model: AGNES_IMAGE_MODEL, count: 1 });
  adaptImageEditSource('agnes', agnes, 'data:image/png;base64,abc');
  assert.deepEqual((agnes.extra_body as Record<string, unknown>).image, ['data:image/png;base64,abc']);

  const grok = adaptImageBody('grok', { prompt: 'p', model: 'grok-imagine-image', count: 1 });
  adaptImageEditSource('grok', grok, 'https://cdn.example.com/a.png');
  assert.deepEqual(grok.image, { url: 'https://cdn.example.com/a.png', type: 'image_url' });
});

test('requestImageItems: agnes runs n sequential requests and merges data', async () => {
  let calls = 0;
  const data = await requestImageItems(
    'agnes',
    async (body) => {
      calls += 1;
      assert.equal(body.n, undefined);
      return { data: [{ url: `http://cdn/${calls}` }] };
    },
    adaptImageBody('agnes', { prompt: 'p', model: AGNES_IMAGE_MODEL, count: 2 }),
    2,
  );
  assert.equal(calls, 2);
  assert.deepEqual(data.data?.map((item) => item.url), ['http://cdn/1', 'http://cdn/2']);
});

test('requestImageItems: non-agnes sends a single call', async () => {
  let calls = 0;
  const data = await requestImageItems(
    'grok',
    async (body) => {
      calls += 1;
      assert.equal(body.n, 3);
      return { data: [{ url: 'http://cdn/1' }, { url: 'http://cdn/2' }, { url: 'http://cdn/3' }] };
    },
    adaptImageBody('grok', { prompt: 'p', model: 'grok-imagine-image', count: 3 }),
    3,
  );
  assert.equal(calls, 1);
  assert.equal(data.data?.length, 3);
});

test('agnesVideoDimensions maps ratios and resolution', () => {
  assert.deepEqual(agnesVideoDimensions('16:9', null), { width: 1152, height: 768 });
  assert.deepEqual(agnesVideoDimensions('1:1', null), { width: 768, height: 768 });
  assert.deepEqual(agnesVideoDimensions('9:16', '1080p'), { width: 608, height: 1080 });
  assert.deepEqual(agnesVideoDimensions('unknown-ratio', '720p'), { width: 1080, height: 720 });
  assert.deepEqual(agnesVideoDimensions('16:9', '480p'), { width: 720, height: 480 });
});

test('agnesNumFramesFromDuration snaps to the 8n+1 rule and caps at 441', () => {
  const frameCount = (value: number) => (value - 1) % 8 === 0;
  assert.ok(frameCount(agnesNumFramesFromDuration(6)));
  assert.ok(frameCount(agnesNumFramesFromDuration(10)));
  assert.ok(frameCount(agnesNumFramesFromDuration(30)));
  assert.ok(agnesNumFramesFromDuration(30) <= 441);
  assert.equal(agnesNumFramesFromDuration(0), 1);
});

test('adaptVideoStart: agnes builds /v1/videos with width/height/num_frames and string image', () => {
  const adapted = adaptVideoStart('agnes', {
    prompt: 'p',
    model: AGNES_VIDEO_MODEL,
    mode: 'generate',
    aspect_ratio: '16:9',
    resolution: '720p',
    duration: 6,
    imageUrl: 'data:image/png;base64,abc',
  });
  assert.equal(adapted.pathname, '/v1/videos');
  assert.equal(adapted.body.model, AGNES_VIDEO_MODEL);
  assert.equal(adapted.body.width, 1080);
  assert.equal(adapted.body.height, 720);
  assert.ok((adapted.body.num_frames as number) >= 1);
  assert.equal(adapted.body.image, 'data:image/png;base64,abc');
  assert.equal(adapted.body.duration, undefined);
});

test('adaptVideoStart: agnes video edit is rejected explicitly', () => {
  assert.throws(
    () =>
      adaptVideoStart('agnes', {
        prompt: 'p',
        model: AGNES_VIDEO_MODEL,
        mode: 'edit',
        videoUrl: 'https://cdn.example.com/a.mp4',
      }),
    (error: unknown) =>
      error instanceof AppError && error.code === 'PROVIDER_VIDEO_EDIT_UNSUPPORTED' && error.status === 400,
  );
});

test('adaptVideoStart: grok keeps the xAI contract', () => {
  const generate = adaptVideoStart('grok', {
    prompt: 'p',
    model: 'grok-imagine-video',
    mode: 'generate',
    duration: 6,
    imageUrl: 'data:image/png;base64,abc',
  });
  assert.equal(generate.pathname, '/v1/videos/generations');
  assert.deepEqual(generate.body.image, { url: 'data:image/png;base64,abc' });
  assert.equal(generate.body.duration, 6);

  const edit = adaptVideoStart('grok', {
    prompt: 'p',
    model: 'grok-imagine-video',
    mode: 'edit',
    videoUrl: 'https://cdn.example.com/a.mp4',
  });
  assert.equal(edit.pathname, '/v1/videos/edits');
  assert.deepEqual(edit.body.video, { url: 'https://cdn.example.com/a.mp4' });
});

test('extractVideoStartId prefers task_id for agnes and request_id otherwise', () => {
  assert.equal(
    extractVideoStartId('agnes', { task_id: 'task-1', id: 'id-1', video_id: 'vid-1' }),
    'task-1',
  );
  assert.equal(extractVideoStartId('agnes', { id: 'id-1', video_id: 'vid-1' }), 'id-1');
  assert.equal(extractVideoStartId('agnes', { video_id: 'vid-1' }), 'vid-1');
  assert.equal(extractVideoStartId('agnes', {}), null);
  assert.equal(extractVideoStartId('grok', { request_id: 'req-1' }), 'req-1');
});

test('normalizeVideoResult: agnes completed + metadata.url maps to done + video.url', () => {
  const normalized = normalizeVideoResult('agnes', {
    id: 'vid-1',
    video_id: 'vid-1',
    task_id: 'task-1',
    status: 'completed',
    progress: 100,
    seconds: 6,
    metadata: { url: 'https://platform-outputs.agnes-ai.space/videos/task-1.mp4' },
  });
  assert.equal(normalized.status, 'done');
  assert.equal(normalized.video?.url, 'https://platform-outputs.agnes-ai.space/videos/task-1.mp4');
  assert.equal(normalized.video?.duration, 6);
});

test('normalizeVideoResult: agnes queued/in_progress stay processing and errors normalize', () => {
  assert.equal(normalizeVideoResult('agnes', { status: 'queued' }).status, 'queued');
  assert.equal(normalizeVideoResult('agnes', { status: 'in_progress', progress: 40 }).progress, 40);

  const failed = normalizeVideoResult('agnes', {
    status: 'failed',
    error: { code: 'GEN_FAILED', message: 'boom' },
  });
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.error, { code: 'GEN_FAILED', message: 'boom' });

  const stringError = normalizeVideoResult('agnes', { status: 'failed', error: 'plain failure' });
  assert.deepEqual(stringError.error, { message: 'plain failure' });
});

test('normalizeVideoResult: grok payload passes through unchanged', () => {
  const payload = {
    status: 'done',
    progress: 100,
    video: { url: 'https://cdn.example.com/a.mp4', duration: 6 },
  };
  const normalized = normalizeVideoResult('grok', payload);
  assert.equal(normalized.status, 'done');
  assert.deepEqual(normalized.video, payload.video);
});

test('adaptVideoStart: AutoDL routes text, frame and multi-image/audio workflows independently', () => {
  const text = adaptVideoStart('autodl', {
    prompt: 'camera moves through a mine',
    model: AUTODL_H3_T2V_WORKFLOW,
    mode: 'generate',
    aspect_ratio: '16:9',
    resolution: '720p',
    duration: 6,
  });
  assert.equal(text.workflowId, AUTODL_H3_T2V_WORKFLOW);
  assert.equal(text.pathname, `/api/v1/comfyui/comfyui_workflow/${AUTODL_H3_T2V_WORKFLOW}`);
  assert.deepEqual(text.body, {
    prompt: 'camera moves through a mine',
    duration: 6,
    resolution: '768p横',
  });

  const frames = adaptVideoStart('autodl', {
    prompt: 'transition',
    model: AUTODL_H3_FRAME_WORKFLOW,
    mode: 'generate',
    aspect_ratio: '9:16',
    resolution: '480p',
    duration: 15,
    imageUrl: 'https://cdn.example.com/first.png',
    lastFrameUrl: 'https://cdn.example.com/last.png',
  });
  assert.equal(frames.workflowId, AUTODL_H3_FRAME_WORKFLOW);
  assert.equal(frames.body.first_frame, 'https://cdn.example.com/first.png');
  assert.equal(frames.body.last_frame, 'https://cdn.example.com/last.png');
  assert.equal(frames.body.resolution, '480p竖');

  const multi = adaptVideoStart('autodl', {
    prompt: 'characters speak in sequence',
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW,
    mode: 'generate',
    aspect_ratio: '2:3',
    resolution: '1080p',
    duration: 15,
    referenceImageUrls: ['https://cdn.example.com/0.png', 'https://cdn.example.com/1.png'],
    referenceAudioUrls: ['https://cdn.example.com/0.mp3'],
    seed: 42,
  });
  assert.equal(multi.workflowId, AUTODL_H3_MULTI_IMAGE_WORKFLOW);
  assert.equal(multi.body.ref_image_0, 'https://cdn.example.com/0.png');
  assert.equal(multi.body.ref_image_1, 'https://cdn.example.com/1.png');
  assert.equal(multi.body.ref_audio_0, 'https://cdn.example.com/0.mp3');
  assert.equal(multi.body.seed, 42);
  assert.equal(multi.body.resolution, '768p竖');
});

test('adaptVideoStart: AutoDL rejects prompts above the upstream 20,000-char limit before submitting', () => {
  const base = {
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_803,
    mode: 'generate' as const,
    aspect_ratio: '16:9',
    resolution: '768p',
    duration: 15,
  };
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, prompt: 'x'.repeat(AUTODL_H3_MAX_PROMPT_CHARS + 1) }),
    (error: unknown) =>
      error instanceof AppError &&
      error.code === 'AUTODL_PROMPT_TOO_LONG' &&
      error.status === 400 &&
      error.retryable === false &&
      /20000/.test(error.message) &&
      /20001/.test(error.message),
  );
  // 正好卡在上限的提示词照常提交。
  const atLimit = adaptVideoStart('autodl', { ...base, prompt: 'x'.repeat(AUTODL_H3_MAX_PROMPT_CHARS) });
  assert.equal((atLimit.body.prompt as string).length, AUTODL_H3_MAX_PROMPT_CHARS);
});

test('adaptVideoStart: AutoDL 动作优化版 INT8 走多图契约、支持 1:1 且提示词上限 15000', () => {
  const adapted = adaptVideoStart('autodl', {
    prompt: 'action scene',
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION,
    mode: 'generate',
    aspect_ratio: '1:1',
    resolution: '480p',
    duration: 7,
    referenceImageUrls: ['https://cdn.example.com/0.png', 'https://cdn.example.com/1.png'],
    referenceAudioUrls: ['https://cdn.example.com/0.mp3'],
    seed: 42,
  });
  assert.equal(adapted.workflowId, AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION);
  assert.equal(
    adapted.pathname,
    '/api/v1/comfyui/comfyui_workflow/minimax_h3_adl_int8_action',
  );
  assert.deepEqual(adapted.body, {
    prompt: 'action scene',
    duration: 7,
    resolution: '480p(1:1)',
    ref_image_0: 'https://cdn.example.com/0.png',
    ref_image_1: 'https://cdn.example.com/1.png',
    ref_audio_0: 'https://cdn.example.com/0.mp3',
    seed: 42,
  });

  // 无参考图仍走同一工作流，用官方 blank 图占住必填的 ref_image_0。
  const textOnly = adaptVideoStart('autodl', {
    prompt: 'a lone rider',
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION,
    mode: 'generate',
    aspect_ratio: '9:16',
  });
  assert.equal(textOnly.workflowId, AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION);
  assert.equal(textOnly.body.ref_image_0, AUTODL_BLANK_IMAGE_URL);
  assert.equal(textOnly.body.resolution, '768p竖');

  // 15000 是这一条自己的上限；其他工作流仍是 20000。
  const atLimit = adaptVideoStart('autodl', {
    prompt: 'x'.repeat(AUTODL_H3_ACTION_MAX_PROMPT_CHARS),
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION,
    mode: 'generate',
  });
  assert.equal((atLimit.body.prompt as string).length, AUTODL_H3_ACTION_MAX_PROMPT_CHARS);
  assert.throws(
    () =>
      adaptVideoStart('autodl', {
        prompt: 'x'.repeat(AUTODL_H3_ACTION_MAX_PROMPT_CHARS + 1),
        model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_ACTION,
        mode: 'generate',
      }),
    (error: unknown) =>
      error instanceof AppError &&
      error.code === 'AUTODL_PROMPT_TOO_LONG' &&
      error.status === 400 &&
      error.retryable === false &&
      /15000/.test(error.message) &&
      /15001/.test(error.message),
  );
  const otherAtOldLimit = adaptVideoStart('autodl', {
    prompt: 'x'.repeat(AUTODL_H3_MAX_PROMPT_CHARS),
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO,
    mode: 'generate',
  });
  assert.equal((otherAtOldLimit.body.prompt as string).length, AUTODL_H3_MAX_PROMPT_CHARS);
});

test('adaptVideoStart: AutoDL honours an explicitly bound multi-image workflow variant', () => {
  for (const workflow of [AUTODL_H3_MULTI_IMAGE_WORKFLOW_FAST, AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO]) {
    const adapted = adaptVideoStart('autodl', {
      prompt: 'characters speak in sequence',
      model: workflow,
      mode: 'generate',
      aspect_ratio: '16:9',
      resolution: '768p',
      duration: 15,
      referenceImageUrls: ['https://cdn.example.com/0.png'],
      seed: 42,
    });
    assert.equal(adapted.workflowId, workflow);
    assert.equal(
      adapted.pathname,
      `/api/v1/comfyui/comfyui_workflow/${workflow}`,
    );
    assert.equal(adapted.body.ref_image_0, 'https://cdn.example.com/0.png');
  }

  // Text-only prompts still run the bound variant, using AutoDL's blank default.
  const textOnly = adaptVideoStart('autodl', {
    prompt: 'a lone rider',
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO,
    mode: 'generate',
    duration: 5,
  });
  assert.equal(textOnly.workflowId, AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO);
  assert.equal(textOnly.body.ref_image_0, AUTODL_BLANK_IMAGE_URL);

  // First/last-frame pairs keep their own workflow even with a variant bound.
  const frames = adaptVideoStart('autodl', {
    prompt: 'a duel',
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO,
    mode: 'generate',
    imageUrl: 'https://cdn.example.com/first.png',
    lastFrameUrl: 'https://cdn.example.com/last.png',
  });
  assert.equal(frames.workflowId, AUTODL_H3_FRAME_WORKFLOW);
});

test('adaptVideoStart: minimax_h3_803 keeps the multi-image contract but uses its own resolution labels', () => {
  const portrait = adaptVideoStart('autodl', {
    prompt: 'four-view turnaround',
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_803,
    mode: 'generate',
    aspect_ratio: '9:16',
    resolution: '768p',
    duration: 15,
    referenceImageUrls: ['https://cdn.example.com/0.png'],
    seed: 42,
  });
  assert.equal(portrait.workflowId, AUTODL_H3_MULTI_IMAGE_WORKFLOW_803);
  assert.equal(
    portrait.pathname,
    `/api/v1/comfyui/comfyui_workflow/${AUTODL_H3_MULTI_IMAGE_WORKFLOW_803}`,
  );
  assert.equal(portrait.body.resolution, '768p竖(768*1376)');
  assert.equal(portrait.body.ref_image_0, 'https://cdn.example.com/0.png');
  // 高质模式是上游默认值，不显式发送，避免把默认档写死成另一种枚举编码。
  assert.equal('mode' in portrait.body, false);

  const landscape = adaptVideoStart('autodl', {
    prompt: 'four-view turnaround',
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_803,
    mode: 'generate',
    aspect_ratio: '16:9',
    resolution: '1440p',
  });
  assert.equal(landscape.body.resolution, '1440p横(2560*1440)');
  assert.equal(landscape.body.ref_image_0, AUTODL_BLANK_IMAGE_URL);

  // 1088p / 1440p 是 803 独有的档位，不能透传给 u24 这类只有 480p/768p 的工作流。
  const clamped = adaptVideoStart('autodl', {
    prompt: 'four-view turnaround',
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO,
    mode: 'generate',
    aspect_ratio: '16:9',
    resolution: '1440p',
  });
  assert.equal(clamped.body.resolution, '768p横');

  assert.throws(
    () =>
      adaptVideoStart('autodl', {
        prompt: 'square',
        model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_803,
        mode: 'generate',
        aspect_ratio: '1:1',
      }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_RATIO_UNSUPPORTED',
  );
});

test('adaptVideoStart: AutoDL square ratio follows the workflow, not the input mode', () => {
  const square = adaptVideoStart('autodl', {
    prompt: 'a portrait',
    model: AUTODL_H3_MULTI_IMAGE_WORKFLOW_PRO,
    mode: 'generate',
    aspect_ratio: '1:1',
    resolution: '480p',
    duration: 5,
  });
  assert.equal(square.body.resolution, '480p(1:1)');

  const squareText = adaptVideoStart('autodl', {
    prompt: 'a portrait',
    model: AUTODL_H3_T2V_WORKFLOW,
    mode: 'generate',
    aspect_ratio: '1:1',
  });
  assert.equal(squareText.body.resolution, '768p(1:1)');

  assert.throws(
    () =>
      adaptVideoStart('autodl', {
        prompt: 'a portrait',
        model: AUTODL_H3_MULTI_IMAGE_WORKFLOW,
        mode: 'generate',
        aspect_ratio: '1:1',
        referenceImageUrls: ['https://cdn.example.com/0.png'],
      }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_RATIO_UNSUPPORTED',
  );
});

test('adaptVideoStart: AutoDL rejects incomplete or conflicting reference inputs', () => {
  assert.throws(
    () =>
      adaptVideoStart('autodl', {
        prompt: 'p',
        model: AUTODL_H3_FRAME_WORKFLOW,
        mode: 'generate',
        imageUrl: 'https://cdn.example.com/first.png',
      }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_FRAME_PAIR_REQUIRED',
  );
  assert.throws(
    () =>
      adaptVideoStart('autodl', {
        prompt: 'p',
        model: AUTODL_H3_MULTI_IMAGE_WORKFLOW,
        mode: 'generate',
        imageUrl: 'https://cdn.example.com/first.png',
        lastFrameUrl: 'https://cdn.example.com/last.png',
        referenceImageUrls: ['https://cdn.example.com/ref.png'],
      }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_VIDEO_INPUT_CONFLICT',
  );
  assert.throws(
    () =>
      adaptVideoStart('autodl', {
        prompt: 'p',
        model: AUTODL_H3_MULTI_IMAGE_WORKFLOW,
        mode: 'generate',
        referenceImageUrls: ['https://cdn.example.com/ref.png'],
        seed: 0,
      }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_SEED_INVALID',
  );
});

test('adaptVideoStart: TiTi builds the character-replacement request on the camel-case path', () => {
  const adapted = adaptVideoStart('autodl', {
    prompt: '保留手里的话筒',
    model: AUTODL_H3_TITI_WORKFLOW,
    mode: 'edit',
    aspect_ratio: '9:16',
    resolution: '768p',
    duration: 12,
    imageUrl: 'data:image/png;base64,AAAA',
    videoUrl: 'https://cdn.example.com/guide.mp4',
  });
  assert.equal(adapted.pathname, '/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_TiTi');
  assert.equal(adapted.workflowId, AUTODL_H3_TITI_WORKFLOW);
  assert.deepEqual(adapted.body, {
    duration: 12,
    ref_image: 'data:image/png;base64,AAAA',
    ref_video: 'https://cdn.example.com/guide.mp4',
    resolution: '768p竖',
    prompt: '保留手里的话筒',
  });

  // Prompt is optional: the workflow ships its own replacement instruction.
  const withoutPrompt = adaptVideoStart('autodl', {
    prompt: '   ',
    model: AUTODL_H3_TITI_WORKFLOW,
    mode: 'edit',
    aspect_ratio: '16:9',
    imageUrl: 'https://cdn.example.com/character.png',
    videoUrl: 'https://cdn.example.com/guide.mp4',
  });
  assert.equal(withoutPrompt.body.prompt, undefined);
  assert.equal(withoutPrompt.body.resolution, '768p横');
  // Documented default when the caller omits duration.
  assert.equal(withoutPrompt.body.duration, 10);

  // Video editing stays closed for every other AutoDL workflow.
  assert.throws(
    () =>
      adaptVideoStart('autodl', {
        prompt: 'p',
        model: AUTODL_H3_MULTI_IMAGE_WORKFLOW,
        mode: 'edit',
        videoUrl: 'https://cdn.example.com/guide.mp4',
        imageUrl: 'https://cdn.example.com/character.png',
      }),
    (error: unknown) => error instanceof AppError && error.code === 'PROVIDER_VIDEO_EDIT_UNSUPPORTED',
  );
});

test('adaptVideoStart: TiTi rejects missing, conflicting or out-of-range inputs before billing', () => {
  const base = {
    prompt: 'p',
    model: AUTODL_H3_TITI_WORKFLOW,
    mode: 'edit' as const,
    aspect_ratio: '16:9',
    imageUrl: 'https://cdn.example.com/character.png',
    videoUrl: 'https://cdn.example.com/guide.mp4',
  };
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, videoUrl: null }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITI_VIDEO_REQUIRED',
  );
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, imageUrl: null }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITI_IMAGE_REQUIRED',
  );
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, aspect_ratio: '1:1' }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_RATIO_UNSUPPORTED',
  );
  for (const duration of [4, 26, 7.5]) {
    assert.throws(
      () => adaptVideoStart('autodl', { ...base, duration }),
      (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITI_DURATION_INVALID',
    );
  }
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, referenceImageUrls: ['https://cdn.example.com/x.png'] }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITI_INPUT_CONFLICT',
  );
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, prompt: 'x'.repeat(2049) }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITI_PROMPT_TOO_LONG',
  );
});

test('adaptVideoStart: TiTiM numbers the character images and forwards the detection subject', () => {
  const adapted = adaptVideoStart('autodl', {
    prompt: '',
    model: AUTODL_H3_TITIM_WORKFLOW,
    mode: 'edit',
    aspect_ratio: '9:16',
    resolution: '768p',
    duration: 8,
    imageUrl: 'data:image/png;base64,AAAA',
    referenceImageUrls: [
      'https://cdn.example.com/second.png',
      'https://cdn.example.com/third.png',
    ],
    videoUrl: 'https://cdn.example.com/guide.mp4',
    subjectReplace: '  dog,   cat ',
  });
  assert.equal(adapted.pathname, '/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_titim');
  assert.equal(adapted.workflowId, AUTODL_H3_TITIM_WORKFLOW);
  assert.deepEqual(adapted.body, {
    duration: 8,
    ref_video: 'https://cdn.example.com/guide.mp4',
    resolution: '768p竖',
    ref_image_0: 'data:image/png;base64,AAAA',
    ref_image_1: 'https://cdn.example.com/second.png',
    ref_image_2: 'https://cdn.example.com/third.png',
    video_subject_to_replace: 'dog, cat',
  });

  // Minimal submit: one image, documented defaults, no prompt, no subject.
  const minimal = adaptVideoStart('autodl', {
    prompt: '   ',
    model: AUTODL_H3_TITIM_WORKFLOW,
    mode: 'edit',
    aspect_ratio: '16:9',
    imageUrl: 'https://cdn.example.com/character.png',
    videoUrl: 'https://cdn.example.com/guide.mp4',
  });
  assert.deepEqual(minimal.body, {
    duration: 10,
    ref_video: 'https://cdn.example.com/guide.mp4',
    resolution: '768p横',
    ref_image_0: 'https://cdn.example.com/character.png',
  });
});

test('adaptVideoStart: TiTiM rejects more than nine images, a non-English subject and audio', () => {
  const base = {
    prompt: 'p',
    model: AUTODL_H3_TITIM_WORKFLOW,
    mode: 'edit' as const,
    aspect_ratio: '16:9',
    imageUrl: 'https://cdn.example.com/character.png',
    videoUrl: 'https://cdn.example.com/guide.mp4',
  };
  assert.throws(
    () =>
      adaptVideoStart('autodl', {
        ...base,
        referenceImageUrls: Array.from({ length: 9 }, (_, index) => `https://cdn.example.com/${index}.png`),
      }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITIM_IMAGE_LIMIT',
  );
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, imageUrl: null }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITIM_IMAGE_REQUIRED',
  );
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, subjectReplace: '小狗' }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITIM_SUBJECT_INVALID',
  );
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, subjectReplace: 'x'.repeat(301) }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITIM_SUBJECT_INVALID',
  );
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, referenceAudioUrls: ['https://cdn.example.com/a.mp3'] }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITIM_INPUT_CONFLICT',
  );
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, lastFrameUrl: 'https://cdn.example.com/last.png' }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_TITIM_INPUT_CONFLICT',
  );
  assert.throws(
    () => adaptVideoStart('autodl', { ...base, aspect_ratio: '1:1' }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTODL_RATIO_UNSUPPORTED',
  );
});

test('AutoDL task id, poll path and nested result normalize to the shared video contract', () => {
  assert.equal(
    extractVideoStartId('autodl', { data: { task_id: 'task-autodl-1', status: 'QUEUED' } }),
    'task-autodl-1',
  );
  assert.equal(
    adaptVideoPollPath('autodl', 'task/autodl'),
    '/api/v1/comfyui/comfyui_workflow/result/task%2Fautodl',
  );
  const running = normalizeVideoResult('autodl', { data: { status: 'RUNNING', results: [] } });
  assert.equal(running.status, 'running');
  const done = normalizeVideoResult('autodl', {
    code: 'Success',
    data: {
      status: 'SUCCESS',
      results: [{ type: 'video', url: 'https://cdn.example.com/output.mp4' }],
    },
  });
  assert.equal(done.status, 'done');
  assert.equal(done.video?.url, 'https://cdn.example.com/output.mp4');
});

/**
 * #750：AutoDL 取消任务时仍然返回 `code: 'Success'`，终态只在 `data.status: 'CANCEL'`。
 * 旧映射把它透传成 `'cancel'`，轮询既不算完成也不算失败，任务永远停在进行中。
 */
test('AutoDL cancellation and unrecognized statuses terminate the poll instead of hanging', () => {
  const cancelled = normalizeVideoResult('autodl', {
    code: 'Success',
    msg: '抱歉，任务已取消，结果未生成。请稍后重试。如仍失败，请联系客服。',
    data: { task_id: '53c4726a-5735-424f-a56e-6613fe5f5cd1', status: 'CANCEL', results: [] },
  });
  assert.equal(cancelled.status, 'failed');
  assert.equal(cancelled.error?.code, 'AUTODL_TASK_CANCELLED');
  assert.match(String(cancelled.error?.message), /任务已取消/);
  assert.equal(cancelled.video, undefined);

  for (const status of ['CANCELED', 'cancelled', 'STOPPED', 'ABORTED', 'TERMINATED']) {
    const normalized = normalizeVideoResult('autodl', { data: { status, results: [] } });
    assert.equal(normalized.status, 'failed', status);
    assert.equal(normalized.error?.code, 'AUTODL_TASK_CANCELLED', status);
  }

  // 没见过的非空状态也要收口，并把上游原值写进错误，避免静默轮询到超时。
  const unrecognized = normalizeVideoResult('autodl', { data: { status: 'WEIRD_STATE', results: [] } });
  assert.equal(unrecognized.status, 'failed');
  assert.equal(unrecognized.error?.code, 'AUTODL_TASK_STATUS_UNRECOGNIZED');
  assert.match(String(unrecognized.error?.message), /WEIRD_STATE/);

  // 没有状态字段时保持原行为：继续等待上游给出终态。
  assert.equal(normalizeVideoResult('autodl', { data: { results: [] } }).status, undefined);
  for (const status of ['QUEUED', 'RUNNING', 'PENDING', 'PROCESSING', 'IN_PROGRESS']) {
    assert.equal(normalizeVideoResult('autodl', { data: { status, results: [] } }).status, status === 'QUEUED' ? 'queued' : 'running');
  }
});

// ---------------------------------------------------------------------------
// MiniMax 官方 H3（视频生成 V2 / 视频再生成）
// ---------------------------------------------------------------------------

test('detectProviderFamily routes official MiniMax by host and by H3 model id', () => {
  assert.equal(detectProviderFamily('https://api.minimax.cn', MINIMAX_VIDEO_MODEL), 'minimax');
  assert.equal(detectProviderFamily('https://api.minimaxi.com', ''), 'minimax');
  assert.equal(detectProviderFamily('https://relay.example.com', MINIMAX_VIDEO_MODEL_MAX), 'minimax');
  // AutoDL 的工作流 id 用下划线，不能被官方家族抢走。
  assert.equal(detectProviderFamily('https://relay.example.com', AUTODL_H3_T2V_WORKFLOW), 'autodl');
});

test('MiniMax H3 resolution, duration and ratio follow the documented enums', () => {
  assert.equal(miniMaxVideoResolution(MINIMAX_VIDEO_MODEL, '768p'), '768P');
  assert.equal(miniMaxVideoResolution(MINIMAX_VIDEO_MODEL, '2k'), '2K');
  assert.equal(miniMaxVideoResolution(MINIMAX_VIDEO_MODEL, undefined), '768P');
  assert.equal(miniMaxVideoResolution(MINIMAX_VIDEO_MODEL_MAX, '480p'), '480P');
  assert.throws(
    () => miniMaxVideoResolution(MINIMAX_VIDEO_MODEL_MAX, '2k'),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_RESOLUTION_UNSUPPORTED',
  );
  assert.throws(
    () => miniMaxVideoResolution(MINIMAX_VIDEO_MODEL, '480p'),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_RESOLUTION_UNSUPPORTED',
  );

  assert.equal(miniMaxVideoDuration(MINIMAX_VIDEO_MODEL, 4), 4);
  assert.equal(miniMaxVideoDuration(MINIMAX_VIDEO_MODEL_MAX, 5), 5);
  assert.throws(
    () => miniMaxVideoDuration(MINIMAX_VIDEO_MODEL, 3),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_DURATION_INVALID',
  );
  assert.throws(
    () => miniMaxVideoDuration(MINIMAX_VIDEO_MODEL_MAX, 4),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_DURATION_INVALID',
  );

  // 文生视频必须给具体比例且不能是 adaptive；2:3 / 3:2 映射到邻近档位。
  assert.equal(miniMaxTextRatio('16:9'), '16:9');
  assert.equal(miniMaxTextRatio('2:3'), '3:4');
  assert.equal(miniMaxTextRatio('3:2'), '4:3');
  assert.equal(miniMaxTextRatio('adaptive'), '16:9');
  assert.equal(miniMaxTextRatio(null), '16:9');
});

test('adaptVideoStart: MiniMax builds the multimodal content array', () => {
  const text = adaptVideoStart('minimax', {
    prompt: 'a paper boat on a rainy window',
    model: MINIMAX_VIDEO_MODEL,
    mode: 'generate',
    aspect_ratio: '9:16',
    resolution: '768p',
    duration: 6,
  });
  assert.equal(text.pathname, '/v2/video_generation');
  assert.deepEqual(text.body, {
    model: MINIMAX_VIDEO_MODEL,
    content: [{ type: 'text', text: 'a paper boat on a rainy window' }],
    resolution: '768P',
    duration: 6,
    ratio: '9:16',
  });

  const frames = adaptVideoStart('minimax', {
    prompt: 'morph the closed door into an open one',
    model: MINIMAX_VIDEO_MODEL,
    mode: 'generate',
    aspect_ratio: '16:9',
    resolution: '2k',
    duration: 8,
    imageUrl: 'https://cdn.example.com/first.png',
    lastFrameUrl: 'https://cdn.example.com/last.png',
  });
  // 图生视频的比例由输入图片决定，恒为 adaptive。
  assert.equal(frames.body.ratio, 'adaptive');
  assert.equal(frames.body.resolution, '2K');
  assert.deepEqual(frames.body.content, [
    { type: 'text', text: 'morph the closed door into an open one' },
    { type: 'image_url', image_url: { url: 'https://cdn.example.com/first.png' }, role: 'first_frame' },
    { type: 'image_url', image_url: { url: 'https://cdn.example.com/last.png' }, role: 'last_frame' },
  ]);

  const references = adaptVideoStart('minimax', {
    prompt: 'the same woman speaks with the cloned voice',
    model: MINIMAX_VIDEO_MODEL,
    mode: 'generate',
    aspect_ratio: '16:9',
    duration: 10,
    referenceImageUrls: ['data:image/png;base64,aW1hZ2U='],
    referenceAudioUrls: ['data:audio/mpeg;base64,YXVkaW8='],
  });
  assert.equal(references.body.ratio, '16:9');
  assert.deepEqual(references.body.content, [
    { type: 'text', text: 'the same woman speaks with the cloned voice' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,aW1hZ2U=' }, role: 'reference_image' },
    { type: 'audio_url', audio_url: { url: 'data:audio/mpeg;base64,YXVkaW8=' }, role: 'reference_audio' },
  ]);

  // 未显式指定比例时，多模态参考走官方默认 adaptive。
  const adaptive = adaptVideoStart('minimax', {
    prompt: 'p',
    model: MINIMAX_VIDEO_MODEL,
    mode: 'generate',
    duration: 6,
    referenceImageUrls: ['https://cdn.example.com/ref.png'],
  });
  assert.equal(adaptive.body.ratio, 'adaptive');
});

test('adaptVideoStart: MiniMax rejects conflicting, incomplete or out-of-enum inputs', () => {
  const base = {
    prompt: 'p',
    model: MINIMAX_VIDEO_MODEL,
    mode: 'generate' as const,
  };
  assert.throws(
    () =>
      adaptVideoStart('minimax', {
        ...base,
        imageUrl: 'https://cdn.example.com/first.png',
        referenceImageUrls: ['https://cdn.example.com/ref.png'],
      }),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_VIDEO_INPUT_CONFLICT',
  );
  assert.throws(
    () => adaptVideoStart('minimax', { ...base, lastFrameUrl: 'https://cdn.example.com/last.png' }),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_FIRST_FRAME_REQUIRED',
  );
  assert.throws(
    () =>
      adaptVideoStart('minimax', {
        ...base,
        referenceImageUrls: Array.from({ length: 10 }, (_, index) => `https://cdn.example.com/${index}.png`),
      }),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_REFERENCE_IMAGE_LIMIT',
  );
  assert.throws(
    () =>
      adaptVideoStart('minimax', {
        ...base,
        referenceAudioUrls: Array.from({ length: 4 }, (_, index) => `https://cdn.example.com/${index}.mp3`),
      }),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_REFERENCE_AUDIO_LIMIT',
  );
  assert.throws(
    () => adaptVideoStart('minimax', { ...base, prompt: 'x'.repeat(7001) }),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_PROMPT_TOO_LONG',
  );
  assert.throws(
    () => assertVideoEditSupported('minimax', 'edit', 'https://cdn.example.com/source.mp4'),
    (error: unknown) => error instanceof AppError && error.code === 'PROVIDER_VIDEO_EDIT_UNSUPPORTED',
  );
});

test('MiniMax task id, poll path and task payload normalize to the shared video contract', () => {
  assert.equal(extractVideoStartId('minimax', { task_id: '424010985738629' }), '424010985738629');
  assert.equal(extractVideoStartId('minimax', { task_id: 424010985738629 }), '424010985738629');
  assert.equal(extractVideoStartId('minimax', { task_id: '' }), null);
  assert.equal(adaptVideoPollPath('minimax', '4240/1'), '/v2/query/video_generation/4240%2F1');

  const running = normalizeVideoResult('minimax', {
    task: { id: '1', status: 'running', model: MINIMAX_VIDEO_MODEL },
  });
  assert.equal(running.status, 'running');

  const done = normalizeVideoResult('minimax', {
    task: {
      id: '424010985738631',
      model: MINIMAX_VIDEO_MODEL,
      status: 'succeeded',
      content: { url: 'https://cdn.example.com/h3-regenerated-2k.mp4' },
      duration: 5,
      task_type: 'regeneration',
    },
  });
  assert.equal(done.status, 'done');
  assert.equal(done.video?.url, 'https://cdn.example.com/h3-regenerated-2k.mp4');
  assert.equal(done.video?.duration, 5);
  assert.equal(done.model, MINIMAX_VIDEO_MODEL);

  const failed = normalizeVideoResult('minimax', {
    task: {
      id: '2',
      status: 'failed',
      error: { code: '1026', message: 'video description contains sensitive content' },
    },
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error?.code, '1026');
  assert.match(String(failed.error?.message), /sensitive/);

  const cancelled = normalizeVideoResult('minimax', { task: { id: '3', status: 'cancelled' } });
  assert.equal(cancelled.status, 'failed');
  assert.equal(cancelled.error?.code, 'MINIMAX_TASK_CANCELLED');
});

test('miniMaxBaseVideoUrlIsPublic rejects everything MiniMax cannot fetch', () => {
  assert.equal(miniMaxBaseVideoUrlIsPublic('https://cdn.example.com/source.mp4'), true);
  assert.equal(miniMaxBaseVideoUrlIsPublic('http://8.8.8.8/source.mp4'), true);
  for (const url of [
    '',
    'http://localhost:3001/media/source.mp4',
    'http://127.0.0.1:3001/media/source.mp4',
    'http://10.0.0.5/media/source.mp4',
    'http://192.168.1.9/media/source.mp4',
    'http://172.20.4.4/media/source.mp4',
    'http://box.local/source.mp4',
    'data:video/mp4;base64,AAAA',
    'file:///E:/grokmaker/media/source.mp4',
    'not-a-url',
  ]) {
    assert.equal(miniMaxBaseVideoUrlIsPublic(url), false, url);
  }
});

test('miniMaxBaseVideoSourceIsUsable accepts inline base64 and public URLs only', () => {
  assert.equal(
    miniMaxBaseVideoSourceIsUsable('data:video/mp4;base64,AAAA//8='),
    true,
    'inline base64 随请求体上传，官方会直接 ffprobe 这些字节',
  );
  assert.equal(miniMaxBaseVideoSourceIsUsable('https://cdn.example.com/h3-768p.mp4'), true);
  for (const value of [
    '',
    'data:image/png;base64,AAAA',
    'data:video/mp4,notbase64',
    'http://localhost:3001/media/source.mp4',
    'http://192.168.1.9/source.mp4',
    'file:///E:/grokmaker/media/source.mp4',
    'E:/grokmaker/media/source.mp4',
  ]) {
    assert.equal(miniMaxBaseVideoSourceIsUsable(value), false, value);
  }
});

test('adaptVideoRegeneration rebuilds the 768P inputs around one base_video', () => {
  const byVideo = adaptVideoRegeneration('minimax', {
    model: MINIMAX_VIDEO_MODEL,
    baseVideo: 'data:video/mp4;base64,AAAA//8=',
    content: [
      { type: 'text', text: 'the final prompt actually sent' },
      { type: 'image_url', image_url: { url: 'https://cdn.example.com/first.png' }, role: 'first_frame' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' }, role: 'reference_image' },
      { type: 'audio_url', audio_url: { url: 'data:audio/mpeg;base64,AAAA' }, role: 'reference_audio' },
      // 调用方塞进来的旧 base_video 会被丢弃，保证 content 里只有一个源视频。
      { type: 'video_url', video_url: { url: 'https://stale.example.com/old.mp4' }, role: 'base_video' },
    ],
  });
  assert.equal(byVideo.pathname, '/v2/video_regeneration');
  assert.deepEqual(byVideo.body, {
    model: MINIMAX_VIDEO_MODEL,
    resolution: '2K',
    content: [
      { type: 'text', text: 'the final prompt actually sent' },
      { type: 'image_url', image_url: { url: 'https://cdn.example.com/first.png' }, role: 'first_frame' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' }, role: 'reference_image' },
      { type: 'audio_url', audio_url: { url: 'data:audio/mpeg;base64,AAAA' }, role: 'reference_audio' },
      {
        type: 'video_url',
        video_url: { url: 'data:video/mp4;base64,AAAA//8=' },
        role: 'base_video',
      },
    ],
  });

  const byUrl = adaptVideoRegeneration('minimax', {
    model: MINIMAX_VIDEO_MODEL,
    baseVideo: 'https://cdn.example.com/h3-768p.mp4',
    content: [{ type: 'text', text: 'prompt' }],
  });
  assert.deepEqual(byUrl.body.content, [
    { type: 'text', text: 'prompt' },
    { type: 'video_url', video_url: { url: 'https://cdn.example.com/h3-768p.mp4' }, role: 'base_video' },
  ]);

  assert.throws(
    () =>
      adaptVideoRegeneration('minimax', {
        model: MINIMAX_VIDEO_MODEL,
        baseVideo: 'http://localhost:3001/media/source.mp4',
        content: [{ type: 'text', text: 'prompt' }],
      }),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_BASE_VIDEO_NOT_PUBLIC',
  );
  assert.throws(
    () =>
      adaptVideoRegeneration('minimax', {
        model: MINIMAX_VIDEO_MODEL,
        baseVideo: 'https://cdn.example.com/h3-768p.mp4',
        resolution: '768P',
      }),
    (error: unknown) =>
      error instanceof AppError && error.code === 'MINIMAX_REGENERATION_RESOLUTION_UNSUPPORTED',
  );
  assert.throws(
    () =>
      adaptVideoRegeneration('minimax', {
        model: MINIMAX_VIDEO_MODEL_MAX,
        baseVideo: 'https://cdn.example.com/h3-768p.mp4',
      }),
    (error: unknown) =>
      error instanceof AppError && error.code === 'MINIMAX_REGENERATION_MODEL_UNSUPPORTED',
  );
  assert.throws(
    () =>
      adaptVideoRegeneration('grok', {
        model: MINIMAX_VIDEO_MODEL,
        baseVideo: 'https://cdn.example.com/h3-768p.mp4',
      }),
    (error: unknown) =>
      error instanceof AppError && error.code === 'PROVIDER_VIDEO_REGENERATION_UNSUPPORTED',
  );
});

test('adaptVideoRegeneration refuses bodies over the 64MB contract', () => {
  // 内联一个 64MB 的假视频：base64 后会明显超过官方请求体上限。
  const oversized = `data:video/mp4;base64,${'A'.repeat(64 * 1024 * 1024)}`;
  assert.throws(
    () =>
      adaptVideoRegeneration('minimax', {
        model: MINIMAX_VIDEO_MODEL,
        baseVideo: oversized,
        content: [{ type: 'text', text: 'prompt' }],
      }),
    (error: unknown) => error instanceof AppError && error.code === 'MINIMAX_BODY_TOO_LARGE',
  );
});

test('detectProviderFamily routes Wan3 (w3.0-video) by model id and by host', () => {
  assert.equal(detectProviderFamily('https://newapi.apiaw.com', APIAW_VIDEO_MODEL), 'apiaw');
  assert.equal(detectProviderFamily('https://web.apiaw.com', 'anything'), 'apiaw');
  // 同厂换过域名，模型名本身就足以判定走 Wan3 合同。
  assert.equal(detectProviderFamily('https://relay.example.com', 'w3.0-video'), 'apiaw');
  assert.equal(detectProviderFamily('https://relay.example.com', 'w3.0-video-turbo'), 'apiaw');
  // 不能把邻居抢走。
  assert.equal(detectProviderFamily('https://api.x.ai', 'grok-imagine-video'), 'grok');
  assert.equal(detectProviderFamily('https://relay.example.com', 'custom-model'), 'generic');
  assert.equal(detectProviderFamily('https://autodl.art', AUTODL_H3_T2V_WORKFLOW), 'autodl');
});

test('apiawVideoMode derives text/keyframe/reference and refuses to blend frames with references', () => {
  assert.equal(apiawVideoMode({}), 'text');
  assert.equal(apiawVideoMode({ imageUrl: 'data:image/png;base64,AA' }), 'keyframe');
  assert.equal(apiawVideoMode({ lastFrameUrl: 'data:image/png;base64,AA' }), 'keyframe');
  assert.equal(
    apiawVideoMode({ imageUrl: 'data:image/png;base64,AA', lastFrameUrl: 'data:image/png;base64,BB' }),
    'keyframe',
  );
  assert.equal(apiawVideoMode({ referenceImageUrls: ['data:image/png;base64,AA'] }), 'reference');
  assert.equal(apiawVideoMode({ referenceAudioUrls: ['data:audio/mpeg;base64,AA'] }), 'reference');
  // 空串是「没给」，不是「给了空素材」。
  assert.equal(apiawVideoMode({ imageUrl: '', referenceImageUrls: [''] }), 'text');

  assert.throws(
    () => apiawVideoMode({ imageUrl: 'data:image/png;base64,AA', referenceImageUrls: ['data:image/png;base64,BB'] }),
    (error: unknown) => error instanceof AppError && error.code === 'APIAW_VIDEO_INPUT_CONFLICT',
  );
  assert.throws(
    () => apiawVideoMode({ lastFrameUrl: 'data:image/png;base64,AA', referenceAudioUrls: ['data:audio/mpeg;base64,BB'] }),
    (error: unknown) => error instanceof AppError && error.code === 'APIAW_VIDEO_INPUT_CONFLICT',
  );
});

test('apiaw duration, ratio and resolution follow the documented enums', () => {
  assert.equal(apiawVideoDuration(undefined), 5);
  assert.equal(apiawVideoDuration(null), 5);
  assert.equal(apiawVideoDuration(2), 2);
  assert.equal(apiawVideoDuration(30), 30);
  assert.equal(apiawVideoDuration(10.4), 10);
  for (const bad of [0, 1, 31, 120, Number.NaN]) {
    assert.throws(
      () => apiawVideoDuration(bad),
      (error: unknown) => error instanceof AppError && error.code === 'APIAW_DURATION_INVALID',
      `duration ${bad} must be rejected`,
    );
  }

  assert.equal(apiawVideoRatio(undefined), '16:9');
  assert.equal(apiawVideoRatio(''), '16:9');
  for (const ratio of ['16:9', '4:3', '1:1', '3:4', '9:16']) {
    assert.equal(apiawVideoRatio(ratio), ratio);
  }
  for (const ratio of ['2:3', '3:2', '21:9', 'auto']) {
    assert.throws(
      () => apiawVideoRatio(ratio),
      (error: unknown) => error instanceof AppError && error.code === 'APIAW_RATIO_UNSUPPORTED',
      `ratio ${ratio} must be rejected`,
    );
  }

  assert.equal(apiawVideoResolution(undefined), '720p');
  assert.equal(apiawVideoResolution('1080P'), '1080p');
  for (const tier of ['480p', '720p', '1080p']) {
    assert.equal(apiawVideoResolution(tier), tier);
  }
  // AutoDL/MiniMax 的 768p 与 4K 都不在 Wan3 档位里：报错，不静默降级。
  for (const tier of ['768p', '2k', '4k']) {
    assert.throws(
      () => apiawVideoResolution(tier),
      (error: unknown) => error instanceof AppError && error.code === 'APIAW_RESOLUTION_UNSUPPORTED',
      `resolution ${tier} must be rejected`,
    );
  }
});

test('adaptVideoStart: Wan3 builds /v1/videos with seconds string plus duration int', () => {
  const text = adaptVideoStart('apiaw', {
    prompt: '一只猫在窗台上打哈欠',
    model: APIAW_VIDEO_MODEL,
    mode: 'generate',
    duration: 10,
    aspect_ratio: '16:9',
    resolution: '720p',
  });
  assert.equal(text.pathname, '/v1/videos');
  assert.equal(text.body.model, APIAW_VIDEO_MODEL);
  assert.equal(text.body.seconds, '10');
  assert.equal(text.body.duration, 10);
  assert.equal(text.body.aspect_ratio, '16:9');
  assert.equal(text.body.resolution, '720p');
  assert.deepEqual(text.body.images, []);
  assert.deepEqual(text.body.videos, []);
  assert.deepEqual(text.body.audios, []);
  assert.deepEqual(text.body.metadata, { mode: 'text' });
  // 文档默认 true，本机没有开关，所以不传，避免记录与事实不符。
  assert.equal('generate_audio' in text.body, false);

  const keyframe = adaptVideoStart('apiaw', {
    prompt: '把图片1里的人物送到图片2的场景里',
    model: APIAW_VIDEO_MODEL,
    mode: 'generate',
    duration: 5,
    imageUrl: 'data:image/png;base64,AA',
    lastFrameUrl: 'data:image/png;base64,BB',
  });
  assert.deepEqual(keyframe.body.images, ['data:image/png;base64,AA', 'data:image/png;base64,BB']);
  assert.deepEqual(keyframe.body.audios, []);
  assert.deepEqual(keyframe.body.metadata, { mode: 'keyframe' });
  // 未给的档位落到文档默认值，而不是留空让上游猜。
  assert.equal(keyframe.body.aspect_ratio, '16:9');
  assert.equal(keyframe.body.resolution, '720p');
  assert.equal(keyframe.body.duration, 5);

  const reference = adaptVideoStart('apiaw', {
    prompt: '图片1里的人物按音频1的音色唱一段',
    model: '',
    mode: 'generate',
    duration: 30,
    resolution: '1080p',
    aspect_ratio: '9:16',
    referenceImageUrls: ['data:image/png;base64,AA', 'data:image/webp;base64,BB'],
    referenceAudioUrls: ['data:audio/mpeg;base64,CC'],
  });
  // 模型名留空时用 Wan3 的规范 id。
  assert.equal(reference.body.model, APIAW_VIDEO_MODEL);
  assert.deepEqual(reference.body.images, ['data:image/png;base64,AA', 'data:image/webp;base64,BB']);
  assert.deepEqual(reference.body.audios, ['data:audio/mpeg;base64,CC']);
  assert.deepEqual(reference.body.metadata, { mode: 'reference' });
  assert.equal(reference.body.resolution, '1080p');
  assert.equal(reference.body.aspect_ratio, '9:16');
});

test('adaptVideoStart: Wan3 rejects empty prompts, over-limit references and bad enums before billing', () => {
  assert.throws(
    () => adaptVideoStart('apiaw', { prompt: '   ', model: APIAW_VIDEO_MODEL, mode: 'generate' }),
    (error: unknown) => error instanceof AppError && error.code === 'PROMPT_REQUIRED',
  );
  assert.throws(
    () =>
      adaptVideoStart('apiaw', {
        prompt: 'too many stills',
        model: APIAW_VIDEO_MODEL,
        mode: 'generate',
        referenceImageUrls: Array.from({ length: APIAW_MAX_REFERENCE_IMAGES + 1 }, () => 'data:image/png;base64,AA'),
      }),
    (error: unknown) => error instanceof AppError && error.code === 'APIAW_REFERENCE_IMAGE_LIMIT',
  );
  assert.throws(
    () =>
      adaptVideoStart('apiaw', {
        prompt: 'too many voices',
        model: APIAW_VIDEO_MODEL,
        mode: 'generate',
        referenceAudioUrls: Array.from({ length: APIAW_MAX_REFERENCE_AUDIOS + 1 }, () => 'data:audio/mpeg;base64,AA'),
      }),
    (error: unknown) => error instanceof AppError && error.code === 'APIAW_REFERENCE_AUDIO_LIMIT',
  );
  // 恰好到上限是允许的。
  const atCap = adaptVideoStart('apiaw', {
    prompt: 'ten stills and five voices',
    model: APIAW_VIDEO_MODEL,
    mode: 'generate',
    referenceImageUrls: Array.from({ length: APIAW_MAX_REFERENCE_IMAGES }, () => 'data:image/png;base64,AA'),
    referenceAudioUrls: Array.from({ length: APIAW_MAX_REFERENCE_AUDIOS }, () => 'data:audio/mpeg;base64,AA'),
  });
  assert.equal((atCap.body.images as string[]).length, APIAW_MAX_REFERENCE_IMAGES);
  assert.equal((atCap.body.audios as string[]).length, APIAW_MAX_REFERENCE_AUDIOS);
  assert.throws(
    () => adaptVideoStart('apiaw', { prompt: 'p', model: APIAW_VIDEO_MODEL, mode: 'generate', duration: 45 }),
    (error: unknown) => error instanceof AppError && error.code === 'APIAW_DURATION_INVALID',
  );
  assert.throws(
    () => adaptVideoStart('apiaw', { prompt: 'p', model: APIAW_VIDEO_MODEL, mode: 'generate', resolution: '768p' }),
    (error: unknown) => error instanceof AppError && error.code === 'APIAW_RESOLUTION_UNSUPPORTED',
  );
  assert.throws(
    () => adaptVideoStart('apiaw', { prompt: 'p', model: APIAW_VIDEO_MODEL, mode: 'generate', aspect_ratio: '2:3' }),
    (error: unknown) => error instanceof AppError && error.code === 'APIAW_RATIO_UNSUPPORTED',
  );
});

test('adaptVideoStart: Wan3 video editing is rejected explicitly', () => {
  for (const args of [['apiaw', 'edit'], ['apiaw', 'generate', 'https://cdn.example.com/source.mp4']] as const) {
    assert.throws(
      () => assertVideoEditSupported(args[0], args[1], args[2]),
      (error: unknown) => error instanceof AppError && error.code === 'PROVIDER_VIDEO_EDIT_UNSUPPORTED',
      `assertVideoEditSupported(${args.join(', ')}) must be rejected`,
    );
  }
  // 生成模式 + 没有源视频是唯一被放行的组合。
  assert.doesNotThrow(() => assertVideoEditSupported('apiaw', 'generate'));
});

test('Wan3 task id, poll path and poll payloads normalize to the shared video contract', () => {
  assert.equal(adaptVideoPollPath('apiaw', 'task_trfXVD8h8R0olPq2rmOynRYcBColfNvv'), '/v1/videos/task_trfXVD8h8R0olPq2rmOynRYcBColfNvv');
  assert.equal(extractVideoStartId('apiaw', { id: 'task-1', task_id: 'task-2' }), 'task-2');
  assert.equal(extractVideoStartId('apiaw', { id: 'task-1' }), 'task-1');
  assert.equal(extractVideoStartId('apiaw', {}), null);

  const queued = normalizeVideoResult('apiaw', { id: 'task-1', task_id: 'task-1', status: 'queued', progress: 0 });
  assert.equal(queued.status, 'queued');
  assert.equal(queued.progress, 0);
  assert.equal(queued.video, undefined);

  const running = normalizeVideoResult('apiaw', {
    id: 'task-1',
    status: 'in_progress',
    progress: 30,
    model: APIAW_VIDEO_MODEL,
  });
  assert.equal(running.status, 'in_progress');
  assert.equal(running.progress, 30);
  assert.equal(running.model, APIAW_VIDEO_MODEL);

  const done = normalizeVideoResult('apiaw', {
    id: 'task-1',
    task_id: 'task-1',
    status: 'completed',
    progress: 100,
    metadata: { url: 'https://cdn.example.com/wan3.mp4', duration: 5.038008 },
  });
  assert.equal(done.status, 'done');
  assert.equal(done.video?.url, 'https://cdn.example.com/wan3.mp4');
  assert.equal(done.video?.duration, 5.038008);

  // 完成的响应只给相对下载地址：拼出带鉴权的 content 路径交给 providerMediaFallback。
  const relative = normalizeVideoResult('apiaw', { id: 'task-9', status: 'succeeded' });
  assert.equal(relative.status, 'done');
  assert.equal(relative.video?.url, '/v1/videos/task-9/content');

  const failed = normalizeVideoResult('apiaw', { id: 'task-1', status: 'failed', error: { message: '内容审核未通过' } });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error?.code, 'APIAW_TASK_FAILED');
  assert.equal(failed.error?.message, '内容审核未通过');

  const failedString = normalizeVideoResult('apiaw', { id: 'task-1', status: 'error', error: 'upstream exploded' });
  assert.equal(failedString.status, 'failed');
  assert.equal(failedString.error?.message, 'upstream exploded');

  const failedGeneric = normalizeVideoResult('apiaw', { id: 'task-1', status: 'cancelled' });
  assert.equal(failedGeneric.status, 'failed');
  assert.equal(failedGeneric.error?.message, 'Wan3 视频任务失败');
});

test('Wan3 is excluded from the H3-flavoured structured inputs it does not share', () => {
  // MiniMax 的 2K 再生成只认 H3 源的视频，Wan3 必须被显式拒绝。
  assert.throws(
    () =>
      adaptVideoRegeneration('apiaw', {
        model: APIAW_VIDEO_MODEL,
        baseVideo: 'https://cdn.example.com/wan3.mp4',
      }),
    (error: unknown) => error instanceof AppError && error.code === 'PROVIDER_VIDEO_REGENERATION_UNSUPPORTED',
  );
});

test('detectProviderFamily routes goanyai by domain, ahead of the model-name prefixes', () => {
  assert.equal(detectProviderFamily('https://goanyai.com', 'MiniMax-H3'), 'goanyai');
  assert.equal(detectProviderFamily('https://goanyai.com/v1', 'MiniMax-H3'), 'goanyai');
  // goanyai 自家也卖 MiniMax-H3：域名必须赢过模型名前缀，否则会被送去官方 /v2 接口。
  assert.equal(detectProviderFamily('https://relay.example.com', 'MiniMax-H3'), 'minimax');
  assert.equal(detectProviderFamily('https://goanyai.com', 'grok-imagine-video'), 'goanyai');
  assert.equal(detectProviderFamily('https://goanyai.com', 'seedance-2.0-pro'), 'goanyai');
});

test('goanyai ratio, resolution and duration follow the documented enums', () => {
  assert.equal(goanyaiVideoRatio(undefined), '16:9');
  assert.equal(goanyaiVideoRatio(''), '16:9');
  assert.equal(goanyaiVideoRatio('auto'), '16:9');
  assert.equal(goanyaiVideoRatio('9:16'), '9:16');
  assert.equal(goanyaiVideoRatio('21:9'), '21:9');
  // 官方枚举没有 2:3 / 3:2，映射到邻近档位。
  assert.equal(goanyaiVideoRatio('2:3'), '3:4');
  assert.equal(goanyaiVideoRatio('3:2'), '4:3');
  assert.throws(
    () => goanyaiVideoRatio('5:4'),
    (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_RATIO_UNSUPPORTED',
  );

  assert.equal(goanyaiVideoResolution(undefined), '768p');
  assert.equal(goanyaiVideoResolution('480P'), '480p');
  assert.equal(goanyaiVideoResolution('768p'), '768p');
  assert.throws(
    () => goanyaiVideoResolution('1080p'),
    (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_RESOLUTION_UNSUPPORTED',
  );

  assert.equal(goanyaiVideoDuration(undefined), 6);
  assert.equal(goanyaiVideoDuration(4), 4);
  assert.equal(goanyaiVideoDuration(30), 30);
  assert.equal(goanyaiVideoDuration(10.4), 10);
  for (const bad of [3, 31, 0, -1]) {
    assert.throws(
      () => goanyaiVideoDuration(bad),
      (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_DURATION_INVALID',
    );
  }
});

test('goanyai video start sends the documented OpenAI-compatible body', () => {
  const text = adaptVideoStart('goanyai', {
    prompt: '一只柴犬在草地上奔跑',
    model: GOANYAI_VIDEO_MODEL,
    mode: 'generate',
  });
  assert.equal(text.pathname, '/v1/videos');
  assert.equal(text.body.model, GOANYAI_VIDEO_MODEL);
  assert.equal(text.body.prompt, '一只柴犬在草地上奔跑');
  assert.equal(text.body.ratio, '16:9');
  assert.equal(text.body.resolution, '768p');
  assert.equal(text.body.seconds, '6');
  // 没有素材就不该出现空的素材字段。
  assert.equal('image_url' in text.body, false);
  assert.equal('audio_url' in text.body, false);
  assert.equal('video_url' in text.body, false);

  const withMedia = adaptVideoStart('goanyai', {
    prompt: '参考图里的人物',
    model: GOANYAI_VIDEO_MODEL,
    mode: 'generate',
    aspect_ratio: '9:16',
    resolution: '480p',
    duration: 12,
    imageUrl: 'https://cdn.example.com/first.png',
    referenceImageUrls: ['https://cdn.example.com/ref2.png'],
    referenceAudioUrls: ['https://cdn.example.com/voice.mp3'],
  });
  assert.equal(withMedia.body.ratio, '9:16');
  assert.equal(withMedia.body.resolution, '480p');
  assert.equal(withMedia.body.seconds, '12');
  // 首帧与参考图是同一个入口，多张时升级成数组。
  assert.deepEqual(withMedia.body.image_url, [
    'https://cdn.example.com/first.png',
    'https://cdn.example.com/ref2.png',
  ]);
  assert.equal(withMedia.body.audio_url, 'https://cdn.example.com/voice.mp3');

  const single = adaptVideoStart('goanyai', {
    prompt: '图生视频',
    model: GOANYAI_VIDEO_MODEL,
    mode: 'generate',
    imageUrl: 'https://cdn.example.com/only.png',
  });
  assert.equal(single.body.image_url, 'https://cdn.example.com/only.png');

  const edit = adaptVideoStart('goanyai', {
    prompt: '改写这段视频',
    model: GOANYAI_VIDEO_MODEL,
    mode: 'edit',
    videoUrl: 'https://cdn.example.com/source.mp4',
  });
  assert.equal(edit.body.video_url, 'https://cdn.example.com/source.mp4');
});

test('goanyai rejects inputs the upstream cannot take, before anything is billed', () => {
  assert.throws(
    () =>
      adaptVideoStart('goanyai', {
        prompt: '   ',
        model: GOANYAI_VIDEO_MODEL,
        mode: 'generate',
      }),
    (error: unknown) => error instanceof AppError && error.code === 'PROMPT_REQUIRED',
  );
  assert.throws(
    () =>
      adaptVideoStart('goanyai', {
        prompt: '尾帧模式',
        model: GOANYAI_VIDEO_MODEL,
        mode: 'generate',
        lastFrameUrl: 'https://cdn.example.com/last.png',
      }),
    (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_LAST_FRAME_UNSUPPORTED',
  );
  assert.throws(
    () =>
      adaptVideoStart('goanyai', {
        prompt: '太多图',
        model: GOANYAI_VIDEO_MODEL,
        mode: 'generate',
        referenceImageUrls: Array.from({ length: 10 }, (_, index) => `https://cdn.example.com/${index}.png`),
      }),
    (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_REFERENCE_IMAGE_LIMIT',
  );
  assert.throws(
    () =>
      adaptVideoStart('goanyai', {
        prompt: '太多音',
        model: GOANYAI_VIDEO_MODEL,
        mode: 'generate',
        referenceAudioUrls: Array.from({ length: 4 }, (_, index) => `https://cdn.example.com/${index}.mp3`),
      }),
    (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_REFERENCE_AUDIO_LIMIT',
  );
  assert.throws(
    () =>
      adaptVideoStart('goanyai', {
        prompt: '三秒太短',
        model: GOANYAI_VIDEO_MODEL,
        mode: 'generate',
        duration: 3,
      }),
    (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_DURATION_INVALID',
  );
  // 上游只会自己拉公网地址，本机 localhost 地址必须在提交前被挡住。
  assert.throws(
    () =>
      adaptVideoStart('goanyai', {
        prompt: '本机地址',
        model: GOANYAI_VIDEO_MODEL,
        mode: 'edit',
        videoUrl: 'http://127.0.0.1:3001/media/local.mp4',
      }),
    (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_REFERENCE_NOT_PUBLIC',
  );
  // 该渠道实际拒绝内联素材，图片、音频和视频都必须使用公网地址。
  for (const reference of [
    { videoUrl: 'data:video/mp4;base64,AAAA' },
    { imageUrl: 'data:image/png;base64,AAAA' },
    { referenceAudioUrls: ['data:audio/mpeg;base64,AAAA'] },
  ]) {
    assert.throws(
      () => adaptVideoStart('goanyai', {
        prompt: '内联素材', model: GOANYAI_VIDEO_MODEL, mode: 'generate', ...reference,
      }),
      (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_REFERENCE_NOT_PUBLIC',
    );
  }
});

test('goanyai task id, poll path and poll payloads normalize to the shared video contract', () => {
  assert.equal(adaptVideoPollPath('goanyai', 'task-1'), '/v1/videos/task-1');
  assert.equal(extractVideoStartId('goanyai', { id: 'task-1', status: 'processing' }), 'task-1');
  assert.equal(extractVideoStartId('goanyai', { task_id: 'task-2' }), 'task-2');
  assert.equal(extractVideoStartId('goanyai', {}), null);

  const processing = normalizeVideoResult('goanyai', { id: 'task-1', status: 'processing' });
  assert.equal(processing.status, 'processing');
  assert.equal(processing.video, undefined);

  const done = normalizeVideoResult('goanyai', {
    id: 'task-1',
    status: 'succeeded',
    result: { video: 'https://cdn.example.com/goanyai.mp4' },
  });
  assert.equal(done.status, 'done');
  assert.equal(done.video?.url, 'https://cdn.example.com/goanyai.mp4');

  // 实测（2026-10-28）真实回包是顶层 `video_url`，不是文档里的 `result.video`。
  const real = normalizeVideoResult('goanyai', {
    id: 'task-4i1AEkAKAykNWhKhrGmiOOI53klh2VAQ',
    object: 'video.generation',
    created: 1793147625,
    status: 'succeeded',
    video_url: 'https://cdn.example.com/goanyai.mp4?X-Amz-Signature=abc',
  });
  assert.equal(real.status, 'done');
  assert.equal(real.video?.url, 'https://cdn.example.com/goanyai.mp4?X-Amz-Signature=abc');

  // 成功但没有下载地址：不是「已完成」，而是没有可下载的结果。
  const noUrl = normalizeVideoResult('goanyai', { id: 'task-1', status: 'succeeded' });
  assert.equal(noUrl.status, 'done');
  assert.equal(noUrl.video, undefined);

  const failed = normalizeVideoResult('goanyai', {
    id: 'task-1',
    status: 'failed',
    error: { message: '内容审核未通过' },
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error?.code, 'GOANYAI_TASK_FAILED');
  assert.equal(failed.error?.message, '内容审核未通过');
});
