import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveVideoJobTarget } from '../server/video-job-target.js';

test('调用方给的任务号优先级最高', () => {
  const target = resolveVideoJobTarget({
    explicitRequestId: 'explicit',
    rowRequestId: 'row',
    targetedAssetRequestId: 'asset',
    videoAssets: [{ id: 1, request_id: 'newest' }],
    generationStatus: 'processing',
  });
  assert.deepEqual(target, { kind: 'poll', requestId: 'explicit' });
});

test('指定素材时只认这条素材的任务号', () => {
  assert.deepEqual(
    resolveVideoJobTarget({
      targetedAssetId: 7,
      targetedAssetRequestId: 'asset',
      rowRequestId: 'row',
      videoAssets: [{ id: 9, request_id: 'newest' }],
      generationStatus: 'processing',
    }),
    { kind: 'poll', requestId: 'asset' },
  );
  // 素材还没有任务号：提交还在路上，不能当成坏数据。
  assert.deepEqual(
    resolveVideoJobTarget({
      targetedAssetId: 7,
      targetedAssetRequestId: null,
      generationStatus: 'processing',
    }),
    { kind: 'wait' },
  );
});

test('行上没有任务号时用最新一条视频素材的任务号', () => {
  assert.deepEqual(
    resolveVideoJobTarget({
      rowRequestId: null,
      videoAssets: [
        { id: 1, request_id: 'old', sort_order: 0 },
        { id: 2, request_id: 'newest', sort_order: 1 },
      ],
      generationStatus: 'processing',
    }),
    { kind: 'poll', requestId: 'newest' },
  );
});

test('最新一次提交还没有任务号时等待，而不是报错', () => {
  assert.deepEqual(
    resolveVideoJobTarget({
      rowRequestId: null,
      videoAssets: [
        { id: 1, request_id: 'old', sort_order: 0 },
        { id: 2, request_id: null, sort_order: 1 },
      ],
      generationStatus: 'processing',
    }),
    { kind: 'wait' },
  );
});

test('没有视频素材时回落到行上的任务号', () => {
  assert.deepEqual(
    resolveVideoJobTarget({ rowRequestId: 'row', videoAssets: [], generationStatus: 'processing' }),
    { kind: 'poll', requestId: 'row' },
  );
});

test('任务已经结束却没有任务号时报缺失', () => {
  assert.deepEqual(
    resolveVideoJobTarget({ rowRequestId: null, videoAssets: [], generationStatus: 'failed' }),
    { kind: 'missing' },
  );
  assert.deepEqual(
    resolveVideoJobTarget({
      rowRequestId: null,
      videoAssets: [{ id: 2, request_id: null, sort_order: 1 }],
      generationStatus: 'completed',
    }),
    { kind: 'missing' },
  );
});
