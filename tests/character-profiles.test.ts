import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sqlite3 from 'sqlite3';
import { createCharacterProfileService } from '../server/character-profiles.js';
import { CHARACTER_IMAGE_MAX_BYTES, shrinkImageForProfile } from '../server/character-profiles.js';
import { characterNameTaken, characterReferenceError, characterTurnaroundPrompt, characterUsesCantonese, characterImageDraftPrompt, characterVideoDraftPrompt, compileCharacterReferences, characterImageUrls, isGenericCharacterName, randomCharacterName, uniqueCharacterName, type CharacterSnapshot } from '../shared/character-profiles.js';
const execute = promisify(execFile);
const role = (index: number): CharacterSnapshot => ({ id: `role-${index}`, name: `人物${index}`, description: `固定人物${index}的面部与服装`, imageUrl: `image-${index}`, audioUrl: `audio-${index}`, updatedAt: '2026-10-02' });
test('character material numbering follows actual independent arrays after continuity frames', () => {
  const compiled = compileCharacterReferences([role(1), role(2), role(3)], ['actual-end', 'same-scene']);
  assert.deepEqual(compiled.imageUrls, ['actual-end', 'same-scene', 'image-1', 'image-2', 'image-3']);
  assert.deepEqual(compiled.audioUrls, ['audio-1', 'audio-2', 'audio-3']);
  assert.deepEqual(compiled.bindings.map(binding => [binding.name, binding.imageNumber, binding.audioNumber]), [['人物1', 3, 1], ['人物2', 4, 2], ['人物3', 5, 3]]);
  assert.match(compiled.directive, /人物“人物2”.*<Picture 4>.*<Audio 2>/);
  assert.match(compiled.directive, /不复制样本台词/);
  assert.match(compiled.directive, /稳定的 \(S1\)、\(S2\).*明确关联到此声音参考/);
  // Language, dialect and last-frame rules belong to the script and the H3 submission boundary, not to the character directive.
  assert.doesNotMatch(compiled.directive, /\[Chinese\]|\[English\]|\[Cantonese\]|方言|语言标签/);
  assert.doesNotMatch(compiled.directive, /\[Language\]/);
  assert.doesNotMatch(compiled.directive, /实际末帧/);
  assert.match(compiled.directive, /多个视角表示同一个人/);
});
test('a character with several reference images sends each photo as its own picture', () => {
  // 多图档案：每张照片按原分辨率各自成为一张 <Picture N>，不再拼成一张低分辨率网格。
  const multi: CharacterSnapshot = { ...role(1), imageUrl: 'photo-1', imageUrls: ['photo-1', 'photo-2', 'photo-3'] };
  const compiled = compileCharacterReferences([multi], ['manual']);
  assert.deepEqual(compiled.imageUrls, ['manual', 'photo-1', 'photo-2', 'photo-3']);
  assert.equal(compiled.bindings[0].imageNumber, 2, '主视角仍是第一张');
  assert.deepEqual(compiled.bindings[0].imageNumbers, [2, 3, 4]);
  assert.match(compiled.directive, /<Picture 2>、<Picture 3>、<Picture 4> 只提供人物身份/);
  assert.match(compiled.directive, /同一个人的多张照片也表示同一个人/);
  // 老档案只有 imageUrl 时仍按一张算。
  assert.deepEqual(characterImageUrls(role(1)), ['image-1']);
  assert.equal(compileCharacterReferences([role(1)]).bindings[0].imageNumbers, undefined);
  // 图片位预算按实际张数算：三张照片占满三个位置，超出即报错。
  assert.equal(characterReferenceError([multi], [], [], 3), '');
  assert.match(characterReferenceError([multi], [], [], 2), /合计最多 2 张/);
});
test('MV keeps the master slice as the sole audio and ignores all character voices', () => {  const characters = [role(1), role(2), role(3), role(4)];
  const compiled = compileCharacterReferences(characters, ['end-frame'], ['master-slice'], { includeAudio: false });
  assert.deepEqual(compiled.audioUrls, ['master-slice']);
  assert.equal(compiled.imageUrls.length, 5);
  assert.ok(compiled.bindings.every(binding => binding.audioNumber === undefined));
  assert.doesNotMatch(compiled.directive, /<Audio|没有声音样本|音色/);
  assert.equal(characters[0].audioUrl, 'audio-1');
});

test('Cantonese profiles are detected without pushing language rules into the character directive', () => {
  for (const description of ['粤港澳宇航员', '广东人', '廣東人', '香港探员', '澳門居民', '说粤语', 'Hong Kong officer']) {
    const character = { ...role(1), description };
    assert.equal(characterUsesCantonese(character), true);
    const compiled = compileCharacterReferences([character]);
    assert.doesNotMatch(compiled.directive, /\[Cantonese\]|粤语（Cantonese）|语言标签/);
    assert.match(compiled.directive, /<Audio 1>/);
  }
  const other = { ...role(2), description: '四川人，沉稳的宇航员' };
  assert.equal(characterUsesCantonese(other), false);
  assert.doesNotMatch(compileCharacterReferences([other]).directive, /\[Cantonese\]/);
});
test('a pictured character is bound by number only, while a character without a picture keeps its description', () => {
  const pictured = compileCharacterReferences([role(1)], [], [], { biography: false });
  assert.doesNotMatch(pictured.directive, /固定人物1的面部与服装/);
  assert.match(pictured.directive, /人物“人物1”：<Picture 1> 只提供人物身份/);
  // 没有参考图的人物仍然只能靠文字描述，不能把描述一起裁掉。
  const textOnly = compileCharacterReferences([{ ...role(2), imageUrl: undefined }], [], [], { biography: false });
  assert.match(textOnly.directive, /固定人物2的面部与服装/);
  // 默认行为不变：其它路径仍然带小传。
  assert.match(compileCharacterReferences([role(3)], [], []).directive, /固定人物3的面部与服装/);
});
test('automatic character names reject gender labels while accepting short and non-Chinese names', () => {
  for (const name of ['年轻女性', '黑发男子', '蓝衣女孩', '女主角', 'female', 'young woman', 'dark-haired man']) assert.equal(isGenericCharacterName(name), true, name);
  for (const name of ['岚', 'K', 'Mira', 'Sol', 'Naomi Clarke', '橘猫', '白色机器人']) assert.equal(isGenericCharacterName(name), false, name);
});
test('automatic character names avoid the names the library already uses', () => {
  const taken = ['小满', 'Mira', '小满 2'];
  assert.equal(characterNameTaken(' 小满 ', taken), true, '查重忽略首尾空白');
  assert.equal(characterNameTaken('mira', taken), true, '英文名忽略大小写');
  assert.equal(characterNameTaken('小满 3', taken), false);
  // 模型第二次又挑回同一个名字时不再花一次 Chat 调用，直接从姓名池换一个没用过的名字——
  // 不再顺延「小满 3」这类序号（库里 Sena 2…Sena 18、Vera 16 就是这么堆出来的）。
  const renamed = uniqueCharacterName('小满', taken);
  assert.equal(characterNameTaken(renamed, taken), false, '换名后必须仍然唯一');
  assert.doesNotMatch(renamed, /^\s*小满\s*\d+\s*$/, '不再用序号后缀');
  assert.equal(uniqueCharacterName('岚', taken), '岚');
  assert.ok(uniqueCharacterName('名'.repeat(80), ['名'.repeat(80)]).length <= 80, '换名不能突破 80 字上限');
});

test('random character names are surname + given name, non-generic and avoid every name the library already uses', () => {
  const taken = ['Sena', 'Sena 18', 'Vera', 'Sable', 'sora', '岚', 'Mira', '柳如烟', 'Iris Wren', '佐藤 结衣'];
  // 池子按「姓 × 名」组合，不是固定名单：几百次抽样要拿到上百个不同名字，库一大也够用。
  // 用确定性 LCG 模拟 Math.random 的 [0,1) 序列，保证测试可复现。
  let seed = 7;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  const picked = new Set<string>();
  for (let index = 0; index < 600; index += 1) {
    const name = randomCharacterName(taken, random);
    assert.equal(characterNameTaken(name, taken), false, `随机名撞上已有名字：${name}`);
    assert.equal(isGenericCharacterName(name), false, `随机名不能是标签：${name}`);
    assert.ok(name.length >= 2 && name.length <= 20, `随机名长度异常：${name}`);
    picked.add(name);
  }
  assert.ok(picked.size >= 150, `组合数太少（只抽到 ${picked.size} 个不同名字），库一大就又没名字可用`);
  // 中文：姓 + 1–3 字名，允许「周筠」「林晓薇」「柳如烟」这种库里已有的形态，也允许三字名。
  const chinese = [...picked].filter(name => /^[\u4e00-\u9fff·]+$/.test(name));
  assert.ok(chinese.length >= 20, `中文名太少：${chinese.length}`);
  assert.ok(chinese.every(name => name.length >= 2 && name.length <= 5), `中文名应为姓+名共 2–5 字：${chinese.slice(0, 8).join(',')}`);
  assert.ok(chinese.some(name => name.length >= 4), '必须允许三字名（姓+3字 或 复姓+2字）');
  // 西文 / 日系：姓与名之间有空格（与库里「Naomi Clarke」「山田玲奈」两种写法并存，这里统一用空格形态）。
  const western = [...picked].filter(name => /^[A-Za-z][A-Za-z -]*$/.test(name));
  assert.ok(western.length >= 20 && western.every(name => name.includes(' ')), `西文名应为 名 姓：${western.slice(0, 6).join(',')}`);
  // 风格可以指定；指定后全部是该风格。
  const onlyChinese = Array.from({ length: 40 }, () => randomCharacterName(taken, random, 'chinese'));
  assert.ok(onlyChinese.every(name => /^[\u4e00-\u9fff·]+$/.test(name)), `指定中文却出现非中文：${onlyChinese.filter(name => !/^[\u4e00-\u9fff·]+$/.test(name)).join(',')}`);
  // 把整个池子都塞进已用名后不能死循环，退回带序号的名字也必须唯一。
  const exhausted = [...picked];
  const fallback = uniqueCharacterName([...picked][0], exhausted);
  assert.equal(characterNameTaken(fallback, exhausted), false);
});

test('the analysis prompts no longer ask the model to name the character', () => {
  // 名字由本地姓名库生成：提示词里不能再有 name 字段、起名规则或排除清单，否则模型还是会挑回 Sena。
  for (const system of [characterImageDraftPrompt().system, characterImageDraftPrompt(['Sena'], 3).system, characterVideoDraftPrompt(4, ['Sena', 'Vera']).system]) {
    assert.doesNotMatch(system, /已有人物库名字|不得重复使用|创作角色名|必须起一个简短名字/);
    assert.doesNotMatch(system, /"name"\s*:/, 'JSON 示例里不能残留 name 字段');
    assert.match(system, /不要给角色起名字/);
    assert.match(system, /名字由系统另行生成/);
  }
  // 多图建档要明确「同一角色、以第 1 张为基准」，否则模型会把几张不同照片各写一半。
  const multiple = characterImageDraftPrompt([], 3);
  assert.match(multiple.system, /3 张同一角色/);
  assert.match(multiple.system, /以第 1 张图片的主体为基准/);
  assert.match(multiple.system, /不是同一角色/);
  assert.match(multiple.system, /服装、鞋、腰带与配饰只写第 1 张（主视角）那一套/);
  assert.match(multiple.system, /不要写进 description/);
  assert.match(multiple.user, /3 张参考图片/);
  assert.doesNotMatch(characterImageDraftPrompt().system, /以第 1 张图片的主体为基准/);
});
test('自定义描述优先于看图结果，画面没拍到的部位按同一套衣服补全', () => {
  const custom = '下身是同色系包臀短裙、黑色丝袜与尖头高跟';
  for (const system of [characterImageDraftPrompt([], 1, custom).system, characterVideoDraftPrompt(6, [], custom).system]) {
    assert.match(system, /用户另外给了自定义描述，它是最高优先级的事实来源/);
    assert.match(system, new RegExp(custom));
    assert.match(system, /冲突时以自定义为准/);
    assert.match(system, /不要输出两段并列的说法/);
    // 半身画面要补全，否则生成时下半身由模型随机决定。
    assert.match(system, /只看到胸罩/);
    assert.match(system, /按同一套服装的材质与颜色补出合理的内裤或下装/);
    assert.match(system, /从头到脚写齐/);
    assert.match(system, /注明“下半身\/鞋是推断”/);
  }
  // 没有自定义描述时不会凭空多出一段指令。
  assert.doesNotMatch(characterImageDraftPrompt().system, /自定义描述/);
  assert.doesNotMatch(characterVideoDraftPrompt(6).system, /自定义描述/);
});
test('the turnaround prompt pins the four-view layout and carries the profile description', () => {
  const prompt = characterTurnaroundPrompt('棕金脏辫女性，沙漏型身材');
  // 用户给的版式原文：到肩大头照 + 正面/侧面/背面无头三视图，等距排列，80 年代颗粒质感。
  assert.match(prompt, /图片1真人角色设计参考图/);
  assert.match(prompt, /到肩大头照/);
  assert.match(prompt, /正面、侧面、背面无头三视图，等距排列/);
  assert.match(prompt, /Grainy 1980s found-footage aesthetic/);
  assert.match(prompt, /干净纯白背景，角色设计参考图，比例一致，无文字，无水印/);
  assert.match(prompt, /人物：棕金脏辫女性，沙漏型身材/);
  // 实测踩过的坑要留在提示词里：无头视图必须写明头颈不入画，且身体要到脚。
  assert.match(prompt, /头部与颈部完全不入画/);
  assert.match(prompt, /完整入画到脚/);
  // 参考图是多图拼图时，服装只取第一格；#987 就是四格衣服不同被视频模型拼着穿了。
  assert.match(prompt, /服装、鞋、腰带与配饰只采用第一张（左上角第一格/);
  assert.match(prompt, /不得把其它格子的衬衫、外套、制服、鞋或配饰画进三视图/);
  assert.match(prompt, /不得改穿其它格子的下装/);
  // 版式模板不该顺手把语言、方言或对白规则塞进人物原型。
  assert.doesNotMatch(prompt, /\[Chinese\]|\[English\]|\[Cantonese\]|对白硬性规则|语言标签/);
  assert.equal(characterTurnaroundPrompt('  两端空白  '), characterTurnaroundPrompt('两端空白'));
});
test('an oversized image is shrunk below the reference limit instead of being rejected', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'grokmaker-shrink-'));
  try {
    const source = path.join(directory, 'noise.png');
    await execute(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', "nullsrc=s=3840x2160,geq=r='random(1)*255':g='random(2)*255':b='random(3)*255'",
      '-frames:v', '1', '-y', source,
    ]);
    const original = (await fs.stat(source)).size;
    assert.ok(original > CHARACTER_IMAGE_MAX_BYTES, `fixture must exceed the limit, got ${original}`);
    const shrunk = await shrinkImageForProfile(source);
    const bytes = Buffer.from(shrunk.dataUri.slice(shrunk.dataUri.indexOf(',') + 1), 'base64');
    assert.ok(bytes.length <= CHARACTER_IMAGE_MAX_BYTES, `shrunk to ${bytes.length}`);
    assert.ok(bytes.length < original);
    assert.equal(shrunk.bytes, bytes.length);
    // 先保 PNG 无损：纯白背景不该被 JPEG 色块污染。
    assert.equal(shrunk.edge, 2048);
    assert.equal(shrunk.format, 'png');
    assert.ok(shrunk.dataUri.startsWith('data:image/png;base64,'));
    assert.ok(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), '缩图后仍是浏览器能显示的 PNG');
    // 输出落在系统临时目录，不污染 media/（否则会被存储统计和孤立清理看到）。
    assert.deepEqual(await fs.readdir(directory), ['noise.png']);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
test('reference capacity includes manual materials and shared samples without silently truncating', () => {
  assert.throws(() => compileCharacterReferences([role(1), role(2), role(3)], [], ['manual-voice']), /最多 3/);
  assert.throws(() => compileCharacterReferences([role(1)], Array.from({ length: 9 }, (_, index) => `manual-${index}`)), /最多 9/);
  const second = { ...role(2), audioUrl: 'audio-1', imageUrl: undefined };
  const compiled = compileCharacterReferences([role(1), second], ['image-1']);
  assert.deepEqual(compiled.imageUrls, ['image-1']);
  assert.deepEqual(compiled.audioUrls, ['audio-1']);
  assert.equal(compiled.bindings[1].imageNumber, undefined);
  assert.equal(compiled.bindings[1].audioNumber, 1);
  const silent = { ...role(1), audioUrl: undefined };
  assert.equal(compileCharacterReferences([silent]).audioUrls.length, 0);
  assert.match(compileCharacterReferences([silent]).directive, /没有声音样本/);
  assert.match(characterReferenceError(Array.from({ length: 8 }, (_, index) => ({ ...role(index), audioUrl: undefined })), [], [], 7), /预留 2/);
});
test('deleting a profile drops only the record and keeps shared reference files on disk', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gm-character-delete-'));
  const db = new sqlite3.Database(':memory:');
  const deps = {
    mediaRoot: root,
    run: (sql: string, params: unknown[] = []) => new Promise((resolve, reject) => db.run(sql, params, function done(error) { if (error) reject(error); else resolve({ changes: this.changes }); })),
    get: <T>(sql: string, params: unknown[] = []) => new Promise<T | undefined>((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row as T | undefined))),
    all: <T>(sql: string, params: unknown[] = []) => new Promise<T[]>((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows as T[]))),
    respondError: () => {},
  };
  const service = createCharacterProfileService(deps);
  try {
    await service.init();
    const file = path.join(root, 'face.jpg');
    await execute('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=gray:s=32x32', '-frames:v', '1', file]);
    const bytes = await fs.readFile(file);
    const inline = `data:image/jpeg;base64,${bytes.toString('base64')}`;
    const first = await service.save({ name: '同图甲', description: '两人共用同一张参考图', imageUrl: inline });
    const second = await service.save({ name: '同图乙', description: '两人共用同一张参考图', imageUrl: inline });
    assert.equal(first.imageUrl, second.imageUrl, '相同素材按内容哈希落在同一个文件上');
    const stored = path.join(root, first.imageUrl!.slice('/media/'.length));
    const removed = await service.remove(first.id);
    assert.equal(removed.id, first.id);
    assert.equal(removed.name, '同图甲');
    assert.deepEqual(await fs.readFile(stored), bytes, '删除记录不得删掉可能被其他原型共用的参考图');
    await assert.rejects(service.snapshots([first.id]), /人物原型不存在/);
    await assert.rejects(service.remove(first.id), /人物原型不存在/, '重复删除返回 404，而不是静默成功');
    // 停用只是候选集合的开关，不阻止删除。
    await service.save({ archived: true }, second.id);
    assert.equal((await service.remove(second.id)).archived, true);
    assert.equal((await deps.all<{ id: string }>('SELECT id FROM character_profiles')).length, 0);
    assert.deepEqual(await fs.readFile(stored), bytes);
  } finally {
    await new Promise<void>((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
    assert.ok(path.isAbsolute(root) && path.basename(root).startsWith('gm-character-delete-'));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('profiles keep every reference photo and replace only the main view on update', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gm-character-multi-'));
  const db = new sqlite3.Database(':memory:');
  const deps = {
    mediaRoot: root,
    run: (sql: string, params: unknown[] = []) => new Promise((resolve, reject) => db.run(sql, params, function done(error) { if (error) reject(error); else resolve({ changes: this.changes }); })),
    get: <T>(sql: string, params: unknown[] = []) => new Promise<T | undefined>((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row as T | undefined))),
    all: <T>(sql: string, params: unknown[] = []) => new Promise<T[]>((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows as T[]))),
    respondError: () => {},
  };
  const service = createCharacterProfileService(deps);
  try {
    await service.init();
    const dataUri = async (color: string) => {
      const file = path.join(root, `${color}.jpg`);
      await execute('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=${color}:s=32x32`, '-frames:v', '1', file]);
      return `data:image/jpeg;base64,${(await fs.readFile(file)).toString('base64')}`;
    };
    const first = await dataUri('gray');
    const second = await dataUri('red');
    const third = await dataUri('blue');
    const created = await service.save({ name: '多图角色', description: '同一个人的三张照片', imageUrl: first, imageUrls: [first, second, third] });
    assert.equal(created.imageUrl, created.imageUrls![0], '主视角就是第一张');
    assert.equal(created.imageUrls!.length, 3);
    const snapshots = await service.snapshots([created.id]);
    assert.deepEqual(snapshots[0].imageUrls, created.imageUrls);
    // 编辑时只换主视角：旧主视角被替换，其它参考图保留。
    const replaced = await service.save({ imageUrl: second }, created.id);
    assert.equal(replaced.imageUrl, created.imageUrls![1]);
    assert.deepEqual(replaced.imageUrls, [created.imageUrls![1], created.imageUrls![2]]);
    // 清空参考图清掉整组。
    const cleared = await service.save({ imageUrl: '' }, created.id);
    assert.equal(cleared.imageUrl, undefined);
    assert.equal(cleared.imageUrls, undefined);
  } finally {
    await new Promise<void>((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('profiles store true image format, keep immutable snapshots, allow no audio and archive safely', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gm-character-'));
  const db = new sqlite3.Database(':memory:');
  const deps = {
    mediaRoot: root,
    run: (sql: string, params: unknown[] = []) => new Promise((resolve, reject) => db.run(sql, params, function done(error) { if (error) reject(error); else resolve({ changes: this.changes }); })),
    get: <T>(sql: string, params: unknown[] = []) => new Promise<T | undefined>((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row as T | undefined))),
    all: <T>(sql: string, params: unknown[] = []) => new Promise<T[]>((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows as T[]))),
    respondError: () => {},
  };
  const service = createCharacterProfileService(deps);
  try {
    await service.init();
    const file = path.join(root, 'fixture.jpg');
    await execute('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=gray:s=32x32', '-frames:v', '1', file]);
    const bytes = await fs.readFile(file);
    const concurrentBytes = Buffer.concat([bytes, Buffer.alloc(2 * 1024 * 1024, 1)]);
    const concurrentImage = `data:image/png;base64,${concurrentBytes.toString('base64')}`;
    await Promise.all(Array.from({ length: 4 }, async (_, index) => {
      const profile = await service.save({ name: `并发原型${index}`, description: '相同素材同时上传后必须可立即完整读取', imageUrl: concurrentImage });
      assert.deepEqual(await fs.readFile(path.join(root, profile.imageUrl!.slice('/media/'.length))), concurrentBytes);
    }));
    assert.equal((await fs.readdir(path.join(root, 'characters'))).some(name => name.endsWith('.tmp')), false);
    const saved = await service.save({ name: '陈屿', description: '方框眼镜与白灰宇航服', imageUrl: `data:image/png;base64,${bytes.toString('base64')}` });
    assert.match(saved.imageUrl!, /^\/media\/characters\/[a-f0-9]{64}\.jpg$/);
    assert.equal(saved.audioUrl, undefined);
    const frozen = await service.snapshots([saved.id]);
    await service.save({ name: '新名字', description: '已修改描述', imageUrl: '', archived: true }, saved.id);
    assert.equal(frozen[0].name, '陈屿');
    assert.equal(frozen[0].description, '方框眼镜与白灰宇航服');
    assert.deepEqual(await fs.readFile(path.join(root, frozen[0].imageUrl!.slice('/media/'.length))), bytes);
    await assert.rejects(service.snapshots([saved.id]), /已停用/);
    await assert.rejects(service.snapshots([saved.id, saved.id]), /不重复/);
    await assert.rejects(service.save({ name: '伪图', description: '测试', imageUrl: 'data:image/png;base64,AAAA' }), /有效的/);
    await assert.rejects(service.save({ name: '外部地址', description: '测试', imageUrl: 'https://example.com/face.jpg' }), /不接受外部/);
    await service.save({ archived: false } as Parameters<typeof service.save>[0], saved.id);
    assert.equal((await service.snapshots([saved.id]))[0].imageUrl, undefined);
    // 自动起名要避开已用名字：改名后旧名字释放，停用的原型名字仍算占用。
    const used = await service.names();
    for (const expected of ['并发原型0', '新名字']) assert.ok(used.includes(expected), expected);
    assert.equal(used.includes('陈屿'), false, '改名后旧名字不再占用');
  } finally {
    await new Promise<void>((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
    assert.ok(path.isAbsolute(root) && path.basename(root).startsWith('gm-character-'));
    await fs.rm(root, { recursive: true, force: true });
  }
});
