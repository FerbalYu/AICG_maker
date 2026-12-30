import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LEXICON_DOMAIN_IDS,
  compileLexicon,
  isLexiconDomainId,
} from '../server/realism-lexicon.js';

test('domain ids stay unique and ordered by priority', () => {
  assert.equal(new Set(LEXICON_DOMAIN_IDS).size, LEXICON_DOMAIN_IDS.length);
  assert.equal(LEXICON_DOMAIN_IDS[0], 'anime_cg');
  assert.equal(LEXICON_DOMAIN_IDS[1], 'live_action_base');
  assert.ok(LEXICON_DOMAIN_IDS.every(isLexiconDomainId));
  assert.equal(isLexiconDomainId('not_a_domain'), false);
});

test('live-action base always applies for text-only input', () => {
  const result = compileLexicon({ prompt: '一个白衣剑客站在雨中的桥上' });
  assert.deepEqual(result.domains.map((domain) => domain.id), ['live_action_base']);
  assert.ok(result.positive.some((item) => item.includes('实拍')));
  assert.ok(result.negative.some((item) => item.includes('塑料感')));
});

test('image judged as person activates the realistic person domain', () => {
  const result = compileLexicon({ subjects: ['person'], prompt: '她转过身' });
  const ids = result.domains.map((domain) => domain.id);
  assert.deepEqual(ids, ['live_action_base', 'realistic_person']);
  assert.equal(result.domains[1].via, 'subject');
  assert.ok(result.positive.some((item) => item.includes('皮肤纹理')));
  assert.ok(result.motion.some((item) => item.includes('静止约束')));
});

test('positive prompt keyword alone activates the person domain', () => {
  const result = compileLexicon({ prompt: '请生成一段真人的自拍视频' });
  const person = result.domains.find((domain) => domain.id === 'realistic_person');
  assert.ok(person);
  assert.equal(person.via, 'keyword');
});

test('product-only image activates the ad domain and keeps the camera stable', () => {
  const result = compileLexicon({ subjects: ['product'], prompt: '一瓶饮料' });
  const ids = result.domains.map((domain) => domain.id);
  assert.ok(ids.includes('product_ad'));
  assert.ok(!ids.includes('realistic_person'));
  assert.ok(result.motion.some((item) => item.includes('不做手持抖动')));
});

test('ad keyword activates the ad domain even without image judgement', () => {
  const result = compileLexicon({ prompt: '一支电商产品广告' });
  assert.ok(result.domains.some((domain) => domain.id === 'product_ad'));
});

test('person plus product does not trigger product-only ad domain', () => {
  const result = compileLexicon({ subjects: ['person', 'product'] });
  const ids = result.domains.map((domain) => domain.id);
  assert.ok(ids.includes('realistic_person'));
  assert.ok(!ids.includes('product_ad'));
});

test('negative prompt keyword suppresses the matching domain', () => {
  const result = compileLexicon({
    prompt: '一个角色站在桥上',
    negativePrompt: '不要真人，不要实拍感',
  });
  const ids = result.domains.map((domain) => domain.id);
  assert.ok(!ids.includes('realistic_person'));
  assert.ok(result.suppressed.some((item) => item.id === 'realistic_person' && item.reason === 'negative_prompt'));
});

test('user negative prompt is preserved ahead of library negatives', () => {
  const result = compileLexicon({
    subjects: ['person'],
    negativePrompt: '水印，多余手指',
  });
  assert.equal(result.negative[0], '水印');
  assert.equal(result.negative[1], '多余手指');
  assert.ok(result.negative.includes('AI 脸与五官过度对称'));
});

test('anime domain displaces the live-action base', () => {
  const result = compileLexicon({ prompt: '一段二次元动漫风格的短片' });
  const ids = result.domains.map((domain) => domain.id);
  assert.deepEqual(ids, ['anime_cg']);
  assert.ok(result.suppressed.some((item) => item.id === 'live_action_base' && item.reason === 'conflict'));
  assert.ok(!result.positive.some((item) => item.includes('实拍')));
  assert.ok(result.negative.some((item) => item.includes('写实照片质感')));
});

test('density caps term counts and full keeps every term', () => {
  const signal = { subjects: ['person'] as const, prompt: '真人肖像' };
  const compact = compileLexicon({ subjects: [...signal.subjects], prompt: signal.prompt }, { density: 'compact' });
  const standard = compileLexicon({ subjects: [...signal.subjects], prompt: signal.prompt }, { density: 'standard' });
  const full = compileLexicon({ subjects: [...signal.subjects], prompt: signal.prompt }, { density: 'full' });
  assert.ok(compact.positive.length <= 4);
  assert.ok(compact.motion.length <= 2);
  assert.ok(standard.positive.length >= compact.positive.length);
  assert.ok(full.positive.length >= standard.positive.length);
  assert.ok(full.motion.length > compact.motion.length);
});

test('english output keeps the same domains and produces english prose', () => {
  const result = compileLexicon({ subjects: ['person'] }, { language: 'en' });
  assert.ok(result.positive.every((item) => !/[一-鿿]/.test(item)));
  assert.ok(result.fragment.startsWith('Look and medium:'));
  assert.ok(result.fragment.includes('Motion:'));
  assert.ok(result.fragment.includes('Avoid:'));
});

test('compilation is deterministic and deduplicated', () => {
  const signal = { subjects: ['person'] as const, prompt: '真人、自拍、肖像', negativePrompt: '水印' };
  const first = compileLexicon({ subjects: [...signal.subjects], prompt: signal.prompt, negativePrompt: signal.negativePrompt });
  const second = compileLexicon({ subjects: [...signal.subjects], prompt: signal.prompt, negativePrompt: signal.negativePrompt });
  assert.deepEqual(first, second);
  assert.equal(new Set(first.positive).size, first.positive.length);
  assert.equal(new Set(first.negative).size, first.negative.length);
});

test('empty signal still yields a usable base fragment', () => {
  const result = compileLexicon();
  assert.deepEqual(result.domains.map((domain) => domain.id), ['live_action_base']);
  assert.ok(result.fragment.includes('质感与媒介：'));
  assert.ok(result.fragment.includes('避免：'));
});
