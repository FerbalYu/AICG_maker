import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  classifyCleanableOrphans,
  isCleanableOrphanName,
  normalizeMediaLocalPath,
  scanMediaTree,
} from '../server/storage-scan.js';

test('scanMediaTree counts files recursively and classifyCleanableOrphans protects unknown files', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-storage-scan-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'refs'));
  await fs.mkdir(path.join(root, 'long-video', 'job-1'), { recursive: true });
  await fs.writeFile(path.join(root, 'image-1-0-1000.png'), 'abc');
  await fs.writeFile(path.join(root, 'video-2-0-2000.mp4'), '12345');
  await fs.writeFile(path.join(root, 'video-2-0-2000.mp4.post.mp4'), '1234567');
  await fs.writeFile(path.join(root, 'notes.png'), 'note');
  await fs.writeFile(path.join(root, 'turnaround-1-sheet.png'), 'sh');
  await fs.writeFile(path.join(root, 'refs', 'a.txt'), 'ab');
  await fs.writeFile(path.join(root, 'long-video', 'job-1', 'out.mp4'), '0123456789x');
  await fs.writeFile(path.join(root, 'empty.bin'), '');

  const scan = await scanMediaTree(root);
  assert.equal(scan.fileCount, 8);
  assert.equal(scan.bytes, 3 + 5 + 7 + 4 + 2 + 2 + 11 + 0);
  assert.equal(scan.files.filter((file) => file.topLevel).length, 6);
  assert.ok(scan.files.some((file) => file.relativePath === 'long-video/job-1/out.mp4'));

  const orphans = classifyCleanableOrphans(scan, [
    'image-1-0-1000.png',
    './media/video-2-0-2000.mp4.post.mp4',
    'long-video/job-1/out.mp4',
  ]);
  // Only the generated-looking, unreferenced root file is cleanable. Manual
  // exports and nested files are never part of the candidate list.
  assert.deepEqual(orphans, ['video-2-0-2000.mp4']);
});

test('isCleanableOrphanName matches app-generated root files only', () => {
  assert.equal(isCleanableOrphanName('image-519-0-1791989617657.png'), true);
  assert.equal(isCleanableOrphanName('image-1-1784012034805.jpeg'), true);
  assert.equal(isCleanableOrphanName('video-734-22-1795395633475.mp4.post.mp4'), true);
  assert.equal(isCleanableOrphanName('audio-12-0-1795395633475.m4a'), true);
  assert.equal(isCleanableOrphanName('contact-sheet.jpg'), false);
  assert.equal(isCleanableOrphanName('b903c4dc-99c9-4648-a07c-33aac2fea7a4.png'), false);
  assert.equal(isCleanableOrphanName('sub/image-1-0-1.png'), false);
  assert.equal(isCleanableOrphanName('../image-1-0-1.png'), false);
});

test('normalizeMediaLocalPath accepts stored relative forms and scanMediaTree tolerates a missing root', async () => {
  assert.equal(normalizeMediaLocalPath('video-1-0-1.mp4'), 'video-1-0-1.mp4');
  assert.equal(normalizeMediaLocalPath('./media/refs/a.png'), 'refs/a.png');
  assert.equal(normalizeMediaLocalPath('media\\long-video\\out.mp4'), 'long-video/out.mp4');
  const missing = await scanMediaTree(path.join(os.tmpdir(), 'grok-storage-scan-does-not-exist-xyz'));
  assert.deepEqual(missing, { files: [], bytes: 0, fileCount: 0 });
});
