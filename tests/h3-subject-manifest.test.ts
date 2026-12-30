import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyH3SubjectManifest,
  applyH3SubjectTranslation,
  buildH3SubjectExtractionMessages,
  buildH3SubjectSeed,
  buildH3SubjectTranslationMessages,
  h3AudioInventory,
  h3ManifestLanguage,
  h3PictureInventory,
  h3SubjectExtractionNeeded,
  needsH3SubjectTranslation,
  parseH3SubjectExtraction,
  renderH3RetentionAnalysis,
  renderH3SubjectDefinitions,
  serializeH3SubjectManifest,
  type H3SubjectManifest,
} from '../server/h3-subject-manifest.js';
import { validateH3Prompt } from '../server/h3-prompt-validator.js';
import { H3_CONTENT_POLICY } from '../server/h3-content-policy.js';
import { CHARACTER_BODY_OBSERVATION_RULES, characterVideoDraftPrompt } from '../shared/character-profiles.js';
import type { H3CharacterReference } from '../server/h3-style-prompt.js';

const first = 'data:image/png;base64,Zmlyc3Q=';
const second = 'data:image/png;base64,c2Vjb25k';
const voice = 'data:audio/wav;base64,dm9pY2U=';

function seedFor(prompt: string, characters: H3CharacterReference[] = []): H3SubjectManifest {
  return buildH3SubjectSeed(
    {
      prompt,
      duration: 10,
      ratio: '16:9',
      referenceImageUrls: [first, second],
      referenceAudioUrls: [voice],
    },
    characters,
  );
}

test('素材清单按人物档案把角色固定成 <Subject N>，并把未归属的图列为待归类', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇', [
    { name: '林侦探', description: '四十岁男性，短灰发，左眉有旧疤，穿深灰长风衣。', imageNumber: 1, audioNumber: 1 },
    { name: '周侦探', description: '三十岁女性，黑色齐耳短发，米色风衣。', imageNumber: 2 },
  ]);
  assert.deepEqual(manifest.media.pictures.map((picture) => picture.tag), ['<Picture 1>', '<Picture 2>']);
  assert.deepEqual(manifest.media.audio.map((item) => item.tag), ['<Audio 1>']);
  assert.deepEqual(manifest.subjects.map((subject) => [subject.id, subject.name, subject.pictures]), [
    [1, '林侦探', ['<Picture 1>']],
    [2, '周侦探', ['<Picture 2>']],
  ]);
  assert.equal(manifest.subjects[0].audio, '<Audio 1>');
  assert.equal(manifest.subjects[1].audio, undefined);
  assert.deepEqual(manifest.unresolvedPictures, []);
  assert.equal(h3SubjectExtractionNeeded(manifest), false);
  assert.equal(manifest.source, 'character-profiles');
});

test('没有档案的参考图全部进入待归类列表，视觉得到空结果时退回旧路径', () => {
  const manifest = seedFor('两个人在站台告别');
  assert.equal(manifest.subjects.length, 0);
  assert.deepEqual(manifest.unresolvedPictures, ['<Picture 1>', '<Picture 2>']);
  assert.equal(h3SubjectExtractionNeeded(manifest), true);

  const empty = parseH3SubjectExtraction(JSON.stringify({ subjects: [] }), manifest);
  assert.equal(empty, null);
  const broken = parseH3SubjectExtraction('not json at all', manifest);
  assert.equal(broken, null);
});

test('素材归类只发素材与剧本，不要求写提示词或分镜', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇');
  const messages = buildH3SubjectExtractionMessages({
    prompt: '两位侦探在雨夜的车站相遇',
    kind: 'video',
    mode: 'generate',
    context: { prompt: '两位侦探在雨夜的车站相遇', duration: 10, ratio: '16:9', referenceImageUrls: [first, second] },
    manifest,
  });
  assert.match(messages.system, /subject binder for MiniMax H3 reference generation/);
  assert.match(messages.system, /You do NOT write the H3 prompt/);
  assert.match(messages.system, /Every unresolved picture must be classified exactly once/);
  const content = messages.user as Array<{ type: string; text?: string; image_url?: { url: string } }>;
  assert.equal(Array.isArray(content), true);
  assert.equal(content.filter((part) => part.type === 'image_url').length, 2);
  assert.match(content[0].text || '', /Unresolved pictures to classify exactly once: <Picture 1>, <Picture 2>/);
  assert.match(content[0].text || '', /Locked subjects \(final\):\n\(none\)/);
  assert.doesNotMatch(messages.system, /\[Shot 1\]/);
});

test('素材清单识别沿用人物原型的身体观察口径，以及同一条内容边界', () => {
  const prompt = '雨夜车站，成年女性靠在车门旁';
  const manifest = seedFor(prompt);
  const messages = buildH3SubjectExtractionMessages({
    prompt,
    kind: 'video',
    mode: 'generate',
    context: { prompt, duration: 10, ratio: '16:9', referenceImageUrls: [first, second] },
    manifest,
  });
  // 与人物建档共用同一份规则，避免“有没有档案”得到两种详略
  assert.ok(messages.system.includes(CHARACTER_BODY_OBSERVATION_RULES));
  assert.match(messages.system, /成年人物的乳房形态在画面有依据时具体描述/);
  assert.match(messages.system, /未成年或年龄无法确认的角色只描述一般体态与服装/);
  assert.ok(messages.system.includes(H3_CONTENT_POLICY));
  // 成人内容照实识别，不允许拒答或交回被清洗过的身份
  assert.match(messages.system, /not return an empty or sanitized identity/);
  const profilePrompt = characterVideoDraftPrompt(4);
  assert.ok(profilePrompt.system.includes(CHARACTER_BODY_OBSERVATION_RULES));
});

test('解析视觉归类时合并 attach、补锚点、去掉越界编号，并保持编号稳定', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇');
  const parsed = parseH3SubjectExtraction(
    JSON.stringify({
      subjects: [
        {
          name: '林侦探',
          kind: 'character',
          pictures: [1],
          identity: '四十岁男性，短灰发，左眉有旧疤，深灰长风衣。',
          costume: '深灰长风衣，右手黑伞',
          retention: 'fully_preserved',
        },
        {
          name: '站台',
          kind: 'environment',
          pictures: [2],
          identity: '雨夜的旧车站站台，铁棚与黄色防滑线。',
          retention: 'partially_preserved',
        },
      ],
      anchors: [],
    }),
    manifest,
  );
  assert.ok(parsed);
  assert.deepEqual(parsed!.subjects.map((subject) => subject.id), [1, 2]);
  assert.equal(parsed!.subjects[0].costume, '深灰长风衣，右手黑伞');
  assert.equal(parsed!.subjects[1].kind, 'environment');
  assert.equal(parsed!.subjects[1].retention, 'partially_preserved');
  assert.deepEqual(parsed!.unresolvedPictures, []);
  assert.equal(parsed!.source, 'vision-extraction');
});

test('解析时把只作引用的图变成锚点，重复归属只保留第一次', () => {
  const manifest = seedFor('两个人站在同一条街道上');
  const parsed = parseH3SubjectExtraction(
    JSON.stringify({
      subjects: [
        { name: '行人', kind: 'character', pictures: [1, 2], identity: '穿米色风衣的行人。' },
      ],
      anchors: [{ picture: 2, note: '只提供雨夜街道构图' }],
    }),
    manifest,
  );
  assert.ok(parsed);
  // 第 2 张图先被 Subject 覆盖，锚点不得重复占用。
  assert.deepEqual(parsed!.subjects[0].pictures, ['<Picture 1>', '<Picture 2>']);
  assert.deepEqual(parsed!.anchors, []);
  assert.deepEqual(parsed!.unresolvedPictures, []);
});

test('解析时丢弃越界与缺身份的条目，并把漏分类的图补成锚点', () => {
  const manifest = seedFor('两个人站在同一条街道上');
  const parsed = parseH3SubjectExtraction(
    JSON.stringify({
      subjects: [
        { name: '行人', kind: 'character', pictures: [1, 9], identity: '穿米色风衣的行人。' },
        { name: '空身份', kind: 'character', pictures: [2], identity: '' },
      ],
    }),
    manifest,
  );
  assert.ok(parsed);
  assert.deepEqual(parsed!.subjects[0].pictures, ['<Picture 1>']);
  assert.deepEqual(parsed!.anchors.map((anchor) => anchor.tag), ['<Picture 2>']);
  assert.deepEqual(parsed!.unresolvedPictures, []);
});

test('subject_definitions 与 retention_analysis 由清单确定性渲染，并且通过官方格式校验', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇', [
    { name: '林侦探', description: '四十岁男性，短灰发，左眉有旧疤。', imageNumber: 1, audioNumber: 1 },
  ]);
  const definitions = renderH3SubjectDefinitions(manifest, 'cjk');
  assert.match(definitions, /^<Subject 1>：四十岁男性，短灰发，左眉有旧疤/);
  assert.match(definitions, /<Picture 1>/);
  assert.match(definitions, /只来自 <Picture 1>/);
  // 声音标签只写在保留分析里：定义行带上它，写手就会在每一镜后面补一句
  // “（<Audio 1>，S1；仅提供音色与发声方式…）”。
  assert.doesNotMatch(definitions, /<Audio 1>/);

  const body = '[Shot 1] <Subject 1> 在站台边停下，看向雨里。\n[Shot 2] 他转身离开。';
  const retention = renderH3RetentionAnalysis(manifest, body, 'cjk');
  assert.match(retention, /^<Subject 1>：出现于 \[Shot 1\]，fully_preserved/);
  assert.match(retention, /声音只来自 <Audio 1> 的音色与发声方式，实际发声内容只来自本剧本/);

  const prompt = [
    'subject_definitions:',
    definitions,
    '',
    'summary:',
    '[reference generation] 林侦探在雨夜车站停留后转身离开。',
    '',
    'retention_analysis:',
    retention,
    '',
    'detailed_description:',
    '雨夜的写实电影质感，冷色路灯与湿润反光。',
    body,
    '',
    'overall_soundscape:',
    '雨声、远处列车进站与脚步回声。',
    '',
    'non_diegetic_music:',
    '低沉的弦乐持续推进。',
  ].join('\n');
  assert.doesNotThrow(() =>
    validateH3Prompt(prompt, {
      prompt: '两位侦探在雨夜的车站相遇',
      duration: 10,
      ratio: '16:9',
      referenceImageUrls: [first, second],
      referenceAudioUrls: [voice],
    }),
  );
});

test('英文剧本渲染英文标签行，且 retained 行仍以数字标签开头', () => {
  const manifest = seedFor('Two detectives meet on a rainy platform');
  const definitions = renderH3SubjectDefinitions(
    {
      ...manifest,
      subjects: [
        {
          id: 1,
          name: 'the detective',
          kind: 'character',
          identity: 'a man in his forties with short grey hair',
          pictures: ['<Picture 1>'],
          retention: 'fully_preserved',
        },
      ],
    },
    'latin',
  );
  assert.match(definitions, /^<Subject 1>: a man in his forties/);
  assert.match(definitions, /come only from <Picture 1>/);
  const retention = renderH3RetentionAnalysis(
    { ...manifest, subjects: [{ id: 1, name: 'the detective', kind: 'character', identity: 'x', pictures: ['<Picture 1>'], retention: 'fully_preserved' }] },
    '[Shot 1] <Subject 1> waits in the rain.',
    'latin',
  );
  assert.match(retention, /^<Subject 1> \(appears in \[Shot 1\]\): fully_preserved/);
  assert.equal(h3ManifestLanguage('Two detectives meet on a rainy platform and walk away through the station doors without speaking.'), 'latin');
  assert.equal(h3ManifestLanguage('两位侦探在雨夜的车站相遇'), 'cjk');
});

test('装配器用清单重写定义与保留分析，摘掉清单外的标签，并保证幂等', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇', [
    { name: '林侦探', description: '四十岁男性，短灰发，左眉有旧疤。', imageNumber: 1 },
  ]);
  const writerDraft = [
    'summary:',
    '林侦探在站台边停下又离开。',
    '',
    'detailed_description:',
    '雨夜的写实电影质感。',
    '[Shot 1] <Subject 1> 在站台边停下，看向 <Picture 2> 的方向。',
    '[Shot 2] <Subject 7> 转身离开。',
    '',
    'overall_soundscape:',
    '雨声与脚步回声。',
  ].join('\n');
  const applied = applyH3SubjectManifest({ prompt: writerDraft, manifest, sourcePrompt: '两位侦探在雨夜的车站相遇' });
  assert.match(applied.prompt, /^subject_definitions:\n<Subject 1>：/);
  assert.match(applied.prompt, /^summary:\n\[reference generation\] 林侦探在站台边停下又离开。$/m);
  assert.match(applied.prompt, /^retention_analysis:\n<Subject 1>：出现于 \[Shot 1\]/m);
  // 清单里没有 <Subject 7>，正文里必须摘掉，不能留一个悬空标签。
  assert.doesNotMatch(applied.prompt, /<Subject 7>/);
  assert.match(String(applied.warning), /<Subject 7>/);
  assert.match(String(applied.warning), /non_diegetic_music/);

  const reapplied = applyH3SubjectManifest({ prompt: applied.prompt, manifest, sourcePrompt: '两位侦探在雨夜的车站相遇' });
  assert.equal(reapplied.prompt, applied.prompt);
  assert.doesNotMatch(String(reapplied.warning), /<Subject 7>/);
});

test('summary 只做整体简述：台词与引号被摘除，<Subject N> 保留', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇', [
    { name: '林侦探', description: '四十岁男性，短灰发，左眉有旧疤。', imageNumber: 1 },
  ]);
  const draft = [
    'summary:',
    '[reference generation] <Subject 1> 说“你来了”后转身，<Picture 1> 里的另一位侦探留在雨里。',
    '',
    'detailed_description:',
    '雨夜的写实电影质感。',
    '[Shot 1] <Subject 1> 说：<d>[Chinese] 你来了</d>',
    '',
    'overall_soundscape:',
    '雨声与脚步回声。',
    '',
    'non_diegetic_music:',
    '低沉的弦乐。',
  ].join('\n');
  const applied = applyH3SubjectManifest({ prompt: draft, manifest, sourcePrompt: '两位侦探在雨夜的车站相遇' });
  const summary = applied.prompt.split('summary:\n')[1].split('\n\n')[0];
  assert.match(summary, /^\[reference generation\]/);
  assert.ok(summary.includes('<Subject 1>'), '整体简述仍要用数字 Subject 指代主体');
  assert.ok(!summary.includes('<d>'), 'summary 不得携带台词盒');
  assert.ok(!summary.includes('“') && !summary.includes('你来了'), 'summary 不得复制台词原文');
  assert.match(String(applied.warning), /summary 里的台词或引号已摘除/);
  // 台词只在镜头时间线里出现一次。
  assert.equal(applied.prompt.split('你来了').length - 1, 1);
});

test('summary 只有一句台词时退回正文首句，且不会把台词带进摘要', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇', [
    { name: '林侦探', description: '四十岁男性。', imageNumber: 1 },
  ]);
  const draft = [
    'summary:',
    '<d>[Chinese] 你来了</d>',
    '',
    'detailed_description:',
    '雨夜的站台上，<Subject 1> 停下脚步。',
    '[Shot 1] <Subject 1> 抬头：<d>[Chinese] 你来了</d>',
  ].join('\n');
  const applied = applyH3SubjectManifest({ prompt: draft, manifest, sourcePrompt: '两位侦探在雨夜的车站相遇' });
  const summary = applied.prompt.split('summary:\n')[1].split('\n\n')[0];
  assert.equal(summary, '[reference generation] 雨夜的站台上，<Subject 1> 停下脚步。');
  assert.equal(applied.prompt.split('你来了').length - 1, 1);
});

test('装配器在写手稿没有正文时保留原稿并给出告警，不伪造结构', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇', [
    { name: '林侦探', description: '四十岁男性。', imageNumber: 1 },
  ]);
  const applied = applyH3SubjectManifest({ prompt: '   ', manifest, sourcePrompt: '两位侦探在雨夜的车站相遇' });
  assert.match(String(applied.warning), /没有可用的正文/);
  assert.equal(applied.prompt, '   ');
});

test('落库序列化去掉 data URI，只保留结构与编号', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇', [
    { name: '林侦探', description: '四十岁男性。', imageNumber: 1, audioNumber: 1 },
  ]);
  const stored = serializeH3SubjectManifest(manifest);
  assert.equal(JSON.stringify(stored).includes('data:'), false);
  assert.deepEqual(stored.media.pictures.map((picture) => picture.tag), ['<Picture 1>', '<Picture 2>']);
  assert.deepEqual(stored.media.audio.map((item) => item.tag), ['<Audio 1>']);
  assert.equal(stored.subjects[0].name, '林侦探');
  assert.equal(stored.schema, 'h3.subject-manifest/v1');
});

test('显式选了英文时，定义与保留分析按目标语言渲染，清单文案也一并翻译', () => {
  const script = '两位侦探在雨夜的车站相遇';
  const manifest = seedFor(script, [
    { name: '林侦探', description: '四十岁男性，短灰发，左眉有旧疤，深灰长风衣。', imageNumber: 1, audioNumber: 1 },
  ]);
  const draft = [
    'summary:',
    '[reference generation] <Subject 1> waits on the rainy platform and then leaves.',
    '',
    'detailed_description:',
    'Live-action documentary texture, wet tiles, cold practical light.',
    '[Shot 1] <Subject 1> waits by the platform edge, rain streaking the window behind.',
    '',
    'overall_soundscape:',
    'Rain hiss on the platform roof and distant footsteps.',
  ].join('\n');

  // 默认（auto）仍然跟随剧本语言；显式 en / zh 覆盖它。
  assert.equal(h3ManifestLanguage(script), 'cjk');
  assert.equal(h3ManifestLanguage(script, 'en'), 'latin');
  assert.equal(h3ManifestLanguage(script, 'zh'), 'cjk');
  assert.match(applyH3SubjectManifest({ prompt: draft, manifest, sourcePrompt: script }).prompt, /^subject_definitions:\n<Subject 1>：/m);

  // 显式 en：标签行外围的散文换成英文，标签本身不变。
  const english = applyH3SubjectManifest({
    prompt: draft,
    manifest,
    sourcePrompt: script,
    proseLanguage: 'en',
  }).prompt;
  assert.match(english, /^subject_definitions:\n<Subject 1>: /m);
  assert.match(english, /come only from <Picture 1>/);
  assert.match(english, /\(appears in \[Shot 1\]\): fully_preserved/);
  // <Subject N> 标签与编号不随语言变化。
  assert.match(english, /<Subject 1>/);

  // 身份文案直接抄中文档案：不译的话就是“正文英文、定义中文”。
  assert.equal(needsH3SubjectTranslation(manifest, 'latin'), true);
  assert.equal(needsH3SubjectTranslation(manifest, 'cjk'), false);
  const messages = buildH3SubjectTranslationMessages({ manifest, target: 'latin' });
  assert.match(messages.system, /Rewrite every supplied identity, costume and anchor note in English/);
  assert.match(messages.system, /do not romanize, transliterate or rename anything/);
  assert.match(String(messages.user), /id 1 \| name 林侦探/);
  assert.equal(applyH3SubjectTranslation('not json', manifest), null);

  const translated = applyH3SubjectTranslation(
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
    manifest,
  );
  assert.ok(translated);
  assert.equal(needsH3SubjectTranslation(translated, 'latin'), false);
  const localized = applyH3SubjectManifest({
    prompt: draft,
    manifest: translated,
    sourcePrompt: script,
    proseLanguage: 'en',
  }).prompt;
  const definitions = localized.split('subject_definitions:\n')[1].split('\n\nsummary:')[0];
  assert.doesNotMatch(definitions, /[\u4e00-\u9fff]/, '英文提示词里的 subject_definitions 不应残留中文');
  assert.match(definitions, /come only from <Picture 1>/);
});

test('素材归类在显式选了英文时按目标语言写身份，而不是跟随剧本', () => {
  const prompt = '两位侦探在雨夜的车站相遇';
  const manifest = seedFor(prompt);
  const base = {
    prompt,
    kind: 'video',
    mode: 'generate',
    context: { prompt: prompt, duration: 10, ratio: '16:9', referenceImageUrls: [first, second] },
    manifest,
  };
  assert.match(
    buildH3SubjectExtractionMessages(base).system,
    /Write identity and costume in Chinese, the same language as the script/,
  );
  const english = buildH3SubjectExtractionMessages({ ...base, proseLanguage: 'en' });
  assert.match(english.system, /Write identity and costume in English, the requested prompt language/);
  assert.match(english.system, /translate the script's appearance facts into it/);
});

test('picture / audio 编号与写手共用首帧、尾帧、多图参考的顺序', () => {
  const pictures = h3PictureInventory({
    prompt: 'x',
    duration: 5,
    ratio: '16:9',
    imageUrl: 'data:image/png;base64,Zmlyc3Q=',
    lastFrameUrl: 'data:image/png;base64,bGFzdA==',
    referenceImageUrls: [second],
  });
  assert.deepEqual(pictures.map((picture) => [picture.tag, picture.role]), [
    ['<Picture 1>', 'first frame'],
    ['<Picture 2>', 'last frame'],
    ['<Picture 3>', 'reference image'],
  ]);
  const audio = h3AudioInventory({ prompt: 'x', duration: 5, ratio: '16:9', referenceAudioUrls: [voice, voice] });
  assert.deepEqual(audio.map((item) => [item.tag, item.role]), [
    ['<Audio 1>', 'reference audio'],
    ['<Audio 2>', 'reference audio'],
  ]);
});

test('正文里的声音参考说明由装配器摘掉，声音标签只留在 retention_analysis', () => {
  const manifest = seedFor('两位侦探在雨夜的车站相遇', [
    { name: '林侦探', description: '四十岁男性，短灰发，左眉有旧疤。', imageNumber: 1, audioNumber: 1 },
  ]);
  const writerDraft = [
    'summary:',
    '林侦探在站台边停下又离开。',
    '',
    'detailed_description:',
    '雨夜的写实电影质感。',
    '[Shot 1] <Subject 1> 在站台边停下，喉咙里短促呵一声（<Audio 1>，S1；仅提供发声音色与发声方式，实际发声内容只来自本剧本），说 <d>[Chinese] 车还没到。</d>',
    '',
    'overall_soundscape:',
    '雨声与脚步回声。',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const applied = applyH3SubjectManifest({ prompt: writerDraft, manifest, sourcePrompt: '两位侦探在雨夜的车站相遇' });
  const body = applied.prompt.split('detailed_description:\n')[1].split('\n\noverall_soundscape:')[0];
  assert.doesNotMatch(body, /<Audio 1>/, '镜头正文不许再出现声音标签');
  assert.doesNotMatch(body, /仅提供发声音色/, '声音参考说明整句摘掉，不留半句');
  assert.match(body, /<d>\[Chinese\] 车还没到。<\/d>/, '摘除不能碰到台词');
  assert.match(body, /喉咙里短促呵一声/);
  const retention = applied.prompt.split('retention_analysis:\n')[1].split('\n\ndetailed_description:')[0];
  assert.equal((applied.prompt.match(/<Audio 1>/g) || []).length, 1, '<Audio 1> 全稿只出现一次');
  assert.match(retention, /<Audio 1>/);

  // 每镜各写一句的形态（本次实测最高频）同样被清掉，且装配幂等。
  const perShot = [
    'summary:',
    '[reference generation] 两人在空地交手。',
    '',
    'detailed_description:',
    '手持写实。',
    '[Shot 1] <Subject 1> 右拳直出，鼻子短促呵一声（<Audio 1>仅提供<Subject 1>的发声音色与发声方式，实际发声内容只来自本剧本；固定说话人ID：S1）。',
    '[Shot 2] At 00:04.000，<Subject 1> 左小臂横桥下压（<Audio 1>，S1；仅提供发声音色与发声方式，实际发声内容只来自本剧本）。',
    '',
    'overall_soundscape:',
    '风声。',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const twice = applyH3SubjectManifest({ prompt: perShot, manifest, sourcePrompt: '两位侦探在雨夜的车站相遇' });
  const twiceBody = twice.prompt.split('detailed_description:\n')[1];
  assert.doesNotMatch(twiceBody, /<Audio/);
  // 时间码里的点号不是句末：摘除不能把 `At 00:04.000，…` 后半镜一起吞掉。
  assert.match(twiceBody, /\[Shot 2\] At 00:04\.000，<Subject 1> 左小臂横桥下压。/);
  assert.equal((twice.prompt.match(/<Audio /g) || []).length, 1);
  const reapplied = applyH3SubjectManifest({
    prompt: twice.prompt,
    manifest,
    sourcePrompt: '两位侦探在雨夜的车站相遇',
  });
  assert.equal(reapplied.prompt, twice.prompt, '二次装配逐字相同');
  assert.doesNotMatch(String(reapplied.warning), /声音参考说明已摘除/);
});

test('#891 主演兼主唱与别名不能重复创建已锁定人物 Subject', () => {
  const seed = buildH3SubjectSeed({
    prompt: '主演兼主唱 Matt Wertz，与艾拉在海岸相遇', duration: 15, ratio: '16:9',
    referenceImageUrls: ['data:image/png;base64,c2NlbmU=', first, second],
    referenceAudioUrls: [voice],
  }, [
    { name: 'Matt Wertz', description: '男主演兼主唱', imageNumber: 2 },
    { name: '艾拉', description: '女主演，不演唱', imageNumber: 3 },
  ]);
  const manifest = parseH3SubjectExtraction(JSON.stringify({ subjects: [
    { name: 'Soren', kind: 'character', pictures: [2], identity: '同一男演员的别名' },
    { name: '艾拉', kind: 'character', pictures: [3], identity: '同一女演员' },
    { name: '海岸', kind: 'environment', pictures: [1], identity: '沙滩与海岸线' },
  ] }), seed);
  assert.ok(manifest);
  assert.deepEqual(manifest.subjects.map(subject => subject.name), ['Matt Wertz', '艾拉', '海岸']);
  assert.deepEqual(manifest.subjects.map(subject => subject.pictures), [['<Picture 2>'], ['<Picture 3>'], ['<Picture 1>']]);
  const result = applyH3SubjectManifest({ manifest, sourcePrompt: '海岸 MV', masterSong: true,
    prompt: 'detailed_description:\n[Shot 1] <Subject 1> 演唱，<Subject 2> 沿 <Subject 3> 行走。',
  });
  assert.doesNotMatch(result.prompt, /<Subject [45]>|只提供该说话人的音色|实际发声内容只来自本剧本/);
  assert.match(result.prompt, /保留原演唱、歌词、时序/);
  const bound = structuredClone(manifest);
  bound.subjects[0].audio = '<Audio 1>';
  assert.match(renderH3RetentionAnalysis(bound, '[Shot 1] <Subject 1>', 'cjk', true), /仅已选主唱跟随该音轨对口型/);
});

test('#893 母带装配保留实际音源、audio reuse 与 fully_copy，且重装配幂等', () => {
  const manifest = seedFor('码头相遇', []);
  const sourcePrompt = 'Audio1 is the exact master-song slice for this segment.';
  const prompt = [
    'summary:', '[reference generation] Two people meet as <Audio 1> plays.',
    'detailed_description:', 'Warm morning light. [Shot 1] <Audio 1> plays continuously as the man walks. [Shot 2] At 00:05.000, the woman arrives.',
    'overall_soundscape:', 'Additional coastal ambience.',
    'non_diegetic_music:', 'N/A',
  ].join('\n');
  const result = applyH3SubjectManifest({ manifest, sourcePrompt, prompt, proseLanguage: 'en' });
  assert.match(result.prompt, /\[reference generation \+ audio reuse\] Two people meet as <Audio 1> plays/);
  assert.match(result.prompt, /<Audio 1>: fully_copy/);
  assert.match(result.prompt, /<Audio 1> is the complete master-song soundtrack/);
  assert.match(result.prompt, /\[Shot 1\] <Audio 1> plays continuously/);
  assert.match(result.prompt, /overall_soundscape:\nN\/A/);
  assert.doesNotMatch(result.prompt, /Additional coastal ambience|voice reference/);
  assert.match(result.prompt, /non_diegetic_music:\n<Audio 1> is reused/);
  assert.doesNotThrow(() => validateH3Prompt(result.prompt, { prompt: sourcePrompt, duration: 14, ratio: '16:9', referenceImageUrls: [first, second], referenceAudioUrls: [voice] }));
  assert.equal(applyH3SubjectManifest({ manifest, sourcePrompt, prompt: result.prompt, proseLanguage: 'en' }).prompt, result.prompt);
});

test('没有人物原型认领的声音样本仍在 retention_analysis 留下编号', () => {
  const manifest = seedFor('庙宇前的雨夜空地', []);
  const retention = renderH3RetentionAnalysis(manifest, '[Shot 1] 雨落在石阶上。', 'cjk');
  assert.match(retention, /^<Audio 1>（作为声音参考）：fully_preserved/m);
  assert.match(retention, /实际发声内容只来自本剧本/);
});
