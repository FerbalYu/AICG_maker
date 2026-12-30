import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import qiniu from 'qiniu';
import { publishGoAnyAiVideo, removeGoAnyAiVideo } from '../server/goanyai-qiniu.js';

async function fixture(run: (localPath: string) => Promise<void>) {
  const names = ['QINIU_ACCESS_KEY', 'QINIU_SECRET_KEY', 'QINIU_BUCKET', 'QINIU_S3_REGION', 'QINIU_S3_ENDPOINT'];
  const previous = names.map(name => process.env[name]);
  Object.assign(process.env, {
    QINIU_ACCESS_KEY: 'test-access', QINIU_SECRET_KEY: 'test-secret', QINIU_BUCKET: 'test-bucket',
    QINIU_S3_REGION: 'cn-south-1', QINIU_S3_ENDPOINT: 'https://s3.cn-south-1.qiniucs.com',
  });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'grokmaker-qiniu-'));
  const localPath = path.join(directory, 'reference.mp4');
  try {
    await writeFile(localPath, 'reference-video-fixture');
    await run(localPath);
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
    await rm(directory, { recursive: true, force: true });
  }
}

test('Qiniu reference video gets one-day lifecycle and a 24-hour signed download URL', async t => {
  await fixture(async localPath => {
    let uploadedKey: string | undefined;
    const deletedKeys: string[] = [];
    t.mock.method(S3Client.prototype, 'send', async (command: PutObjectCommand | DeleteObjectCommand) => {
      if (command instanceof PutObjectCommand) {
        uploadedKey = command.input.Key;
        assert.equal(command.input.ContentType, 'video/mp4');
        assert.equal(command.input.ContentLength, Buffer.byteLength('reference-video-fixture'));
        const chunks = [];
        for await (const chunk of command.input.Body as AsyncIterable<Buffer>) chunks.push(chunk);
        assert.equal(Buffer.concat(chunks).toString(), 'reference-video-fixture');
      } else {
        assert.ok(command instanceof DeleteObjectCommand);
        deletedKeys.push(command.input.Key!);
      }
      return {};
    });
    t.mock.method(qiniu.rs.BucketManager.prototype, 'deleteAfterDays', async (bucket: string, key: string, days: number) => {
      assert.equal(bucket, 'test-bucket');
      assert.equal(key, uploadedKey);
      assert.equal(days, 1);
      return { resp: { statusCode: 200 } };
    });
    const published = await publishGoAnyAiVideo(localPath);
    assert.match(published.remotePath, /^qiniu:grokmaker-temp\/[0-9a-f-]+\.mp4$/);
    const url = new URL(published.url);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.pathname, `/${uploadedKey}`);
    assert.equal(url.searchParams.get('X-Amz-Expires'), '86400');
    assert.ok(url.searchParams.get('X-Amz-Signature'));
    assert.deepEqual(deletedKeys, []);
    await removeGoAnyAiVideo(published.remotePath);
    assert.deepEqual(deletedKeys, [uploadedKey]);
  });
});

test('Qiniu lifecycle failure removes the uploaded object and refuses to publish a URL', async t => {
  await fixture(async localPath => {
    let uploadedKey: string | undefined;
    let removedKey: string | undefined;
    t.mock.method(S3Client.prototype, 'send', async (command: PutObjectCommand | DeleteObjectCommand) => {
      if (command instanceof PutObjectCommand) uploadedKey = command.input.Key;
      else removedKey = command.input.Key;
      return {};
    });
    t.mock.method(qiniu.rs.BucketManager.prototype, 'deleteAfterDays', async () => ({ resp: { statusCode: 401 } }));
    await assert.rejects(publishGoAnyAiVideo(localPath), { code: 'GOANYAI_QINIU_EXPIRATION_FAILED' });
    assert.ok(uploadedKey);
    assert.equal(removedKey, uploadedKey);
  });
});

test('Qiniu cleanup rejects arbitrary objects and traversal before making a network request', async t => {
  const send = t.mock.method(S3Client.prototype, 'send', async () => { throw new Error('must not send'); });
  for (const remotePath of [
    'qiniu:index.html', 'qiniu:grokmaker-temp/../../index.html',
    'qiniu:grokmaker-temp/not-a-uuid.mp4', '/upload/down/map/existing.mp4',
  ]) {
    await assert.rejects(removeGoAnyAiVideo(remotePath), /拒绝删除/);
  }
  assert.equal(send.mock.callCount(), 0);
});

test('Qiniu missing credentials returns a configuration error before uploading', async () => {
  await fixture(async localPath => {
    delete process.env.QINIU_SECRET_KEY;
    await assert.rejects(publishGoAnyAiVideo(localPath), { code: 'GOANYAI_QINIU_NOT_CONFIGURED' });
  });
});
