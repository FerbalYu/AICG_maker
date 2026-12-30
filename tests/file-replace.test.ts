import assert from 'node:assert/strict';
import test from 'node:test';
import { isTransientReplaceError, processedVariantPath, replaceFileWithRetry } from '../server/file-replace.js';

/**
 * Windows 上覆盖一个正被打开的文件会抛 EPERM（杀毒扫描、索引器、并发写入）。
 * 一次成片后处理是几分钟 ffmpeg 换来的，这几项钉住「先重试、别直接放弃」。
 */

function flakyRename(failures: number, code = 'EPERM') {
  let calls = 0;
  return async (from: string, to: string) => {
    calls += 1;
    if (calls <= failures) {
      const error = new Error(`rename ${from} -> ${to}: ${code}`) as NodeJS.ErrnoException;
      error.code = code;
      throw error;
    }
  };
}

test('被临时占用的覆盖会重试，而不是把整次后处理丢掉', async () => {
  const rename = flakyRename(3);
  const result = await replaceFileWithRetry('a.mp4.post.mp4', 'a.mp4', { baseDelayMs: 1, rename });
  assert.equal(result.attempts, 4, '前三次 EPERM 之后第四次成功');
});

test('重试用尽后把最后一次错误抛出去，调用方才知道要换名字发布', async () => {
  const rename = flakyRename(99);
  await assert.rejects(
    () => replaceFileWithRetry('a.mp4.post.mp4', 'a.mp4', { attempts: 3, baseDelayMs: 1, rename }),
    (error: NodeJS.ErrnoException) => error.code === 'EPERM',
  );
});

test('不是「被占用」的错误不重试：文件不在、路径非法重试多少次都一样', async () => {
  let calls = 0;
  const rename = async () => {
    calls += 1;
    const error = new Error('ENOENT') as NodeJS.ErrnoException;
    error.code = 'ENOENT';
    throw error;
  };
  await assert.rejects(() => replaceFileWithRetry('missing', 'target', { baseDelayMs: 1, rename }));
  assert.equal(calls, 1);
});

test('只把占用类错误当成可重试', () => {
  for (const code of ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']) {
    assert.equal(isTransientReplaceError(Object.assign(new Error(code), { code })), true, code);
  }
  for (const code of ['ENOENT', 'EISDIR', 'EXDEV', undefined]) {
    assert.equal(isTransientReplaceError(Object.assign(new Error('x'), { code })), false, String(code));
  }
  assert.equal(isTransientReplaceError(null), false);
});

test('换名发布沿用媒体文件的既有形状，且不会覆盖原片', () => {
  const variant = processedVariantPath('video-784-19-1792964061296.mp4', 1792964999000);
  assert.equal(variant, 'video-784-19-1792964061296.pp-1792964999000.mp4');
  assert.notEqual(variant, 'video-784-19-1792964061296.mp4');
  assert.equal(processedVariantPath('clip', 42), 'clip.pp-42', '没有扩展名时也不能吞掉文件名');
});
