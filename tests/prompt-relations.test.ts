import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePictureAliases } from '../server/prompt-relations.js';

test('normalizes supported picture aliases to stable Picture labels', () => {
  assert.equal(
    normalizePictureAliases('图1和图二是同一主体，PIC 3 和 picture4 不是。'),
    '<Picture 1>和<Picture 2>是同一主体，<Picture 3> 和 <Picture 4> 不是。',
  );
});

test('does not rewrite unrelated numbers or unsupported picture indices', () => {
  assert.equal(normalizePictureAliases('第1幕持续10秒，图10不在本次范围'), '第1幕持续10秒，图10不在本次范围');
});
