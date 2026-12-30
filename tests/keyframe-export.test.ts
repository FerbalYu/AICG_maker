import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildStoreZip,
  crc32,
  formatKeyframeTimecode,
  keyframeFileName,
  keyframeZipName,
} from '../shared/keyframe-export.js';

test('keyframe timecode and file names are stable and sortable', () => {
  assert.equal(formatKeyframeTimecode(0), '00:00.000');
  assert.equal(formatKeyframeTimecode(3.417), '00:03.417');
  assert.equal(formatKeyframeTimecode(65.05), '01:05.050');
  assert.equal(formatKeyframeTimecode(-2), '00:00.000');
  assert.equal(formatKeyframeTimecode(6, false), '00:06');
  assert.equal(keyframeFileName(1, 3.417), '01_00-03.417.png');
  assert.equal(keyframeFileName(12, 65.05), '12_01-05.050.png');
  assert.equal(keyframeZipName('clip.final.mp4'), 'clip.final-keyframes.zip');
  assert.equal(keyframeZipName('  a/b:c?.mov'), 'a-b-c--keyframes.zip');
  assert.equal(keyframeZipName('   '), 'keyframes.zip');
});

test('crc32 matches the standard check vector', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('store ZIP writes local headers, UTF-8 names, CRC, central directory and EOCD', () => {
  const first = new TextEncoder().encode('hello');
  const second = new TextEncoder().encode('关键帧');
  const zip = buildStoreZip(
    [
      { name: 'first.txt', data: first },
      { name: '第二帧.txt', data: second },
    ],
    new Date(2026, 11, 17, 13, 34, 52),
  );
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(6, true), 0x0800);
  assert.equal(view.getUint16(8, true), 0);
  assert.equal(view.getUint32(14, true), crc32(first));
  assert.equal(view.getUint32(18, true), first.length);
  assert.deepEqual(zip.subarray(30 + 'first.txt'.length, 30 + 'first.txt'.length + first.length), first);

  const endOffset = zip.length - 22;
  assert.equal(view.getUint32(endOffset, true), 0x06054b50);
  assert.equal(view.getUint16(endOffset + 8, true), 2);
  assert.equal(view.getUint16(endOffset + 10, true), 2);
  const centralOffset = view.getUint32(endOffset + 16, true);
  const centralSize = view.getUint32(endOffset + 12, true);
  assert.equal(centralSize, endOffset - centralOffset);
  assert.equal(view.getUint32(centralOffset, true), 0x02014b50);
  const firstNameLength = view.getUint16(centralOffset + 28, true);
  assert.equal(new TextDecoder().decode(zip.subarray(centralOffset + 46, centralOffset + 46 + firstNameLength)), 'first.txt');
  const firstLocalOffset = view.getUint32(centralOffset + 42, true);
  assert.equal(firstLocalOffset, 0);
});
