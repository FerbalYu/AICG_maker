import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import qiniu from 'qiniu';
import { AppError } from './errors.js';

const TEMP_PREFIX = 'grokmaker-temp/';
const DOWNLOAD_TTL_SECONDS = 24 * 60 * 60;

function settings() {
  const accessKeyId = process.env.QINIU_ACCESS_KEY?.trim();
  const secretAccessKey = process.env.QINIU_SECRET_KEY?.trim();
  const bucket = process.env.QINIU_BUCKET?.trim();
  const region = process.env.QINIU_S3_REGION?.trim();
  const endpoint = process.env.QINIU_S3_ENDPOINT?.trim();
  if (!accessKeyId || !secretAccessKey || !bucket || !region || !endpoint) {
    throw new AppError({
      code: 'GOANYAI_QINIU_NOT_CONFIGURED',
      message: '本地参考视频需要配置服务端 QINIU_ACCESS_KEY、QINIU_SECRET_KEY、QINIU_BUCKET 和 QINIU_S3_REGION/ENDPOINT',
      status: 503,
    });
  }
  if (new URL(endpoint).protocol !== 'https:') throw new Error('七牛 S3 端点必须使用 HTTPS');
  const client = new S3Client({
    region, endpoint, credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
  return { client, bucket, accessKeyId, secretAccessKey };
}

/** 可托管的临时参考视频容器：GoAnyAI 用 MP4/MOV，AutoDL TiTi 还收 WebM。 */
const ALLOWED_EXTENSIONS: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};

export async function publishGoAnyAiVideo(localPath: string) {
  const extension = path.extname(localPath).toLowerCase();
  if (!ALLOWED_EXTENSIONS[extension]) throw new Error('参考视频只支持 MP4/MOV/WebM');
  const file = await stat(localPath);
  const { client, bucket, accessKeyId, secretAccessKey } = settings();
  const key = `${TEMP_PREFIX}${randomUUID()}${extension}`;
  const body = createReadStream(localPath);
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket, Key: key, Body: body, ContentLength: file.size,
      ContentType: ALLOWED_EXTENSIONS[extension],
    }));
    const config = new qiniu.conf.Config();
    config.useHttpsDomain = true;
    const manager = new qiniu.rs.BucketManager(new qiniu.auth.digest.Mac(accessKeyId, secretAccessKey), config);
    const expiration = await manager.deleteAfterDays(bucket, key, 1);
    if (expiration.resp.statusCode !== 200) {
      throw new AppError({ code: 'GOANYAI_QINIU_EXPIRATION_FAILED', message: '七牛临时视频设置一天过期失败', status: 502 });
    }
    const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
      expiresIn: DOWNLOAD_TTL_SECONDS,
    });
    return { remotePath: `qiniu:${key}`, url };
  } catch (error) {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => {});
    throw error;
  } finally {
    body.destroy();
    client.destroy();
  }
}

/** Only UUID-named objects published by this application may be deleted. */
export async function removeGoAnyAiVideo(remotePath: string) {
  if (!/^qiniu:grokmaker-temp\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|mov|webm)$/.test(remotePath)) {
    throw new Error('拒绝删除临时视频目录以外的文件');
  }
  const { client, bucket } = settings();
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: remotePath.slice('qiniu:'.length) }));
  } finally {
    client.destroy();
  }
}
