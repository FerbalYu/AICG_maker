import { randomUUID } from 'node:crypto';
import path from 'node:path';
import SftpClient from 'ssh2-sftp-client';
import { AppError } from './errors.js';

function settings() {
  const host = process.env.GOANYAI_SFTP_HOST?.trim();
  const username = process.env.GOANYAI_SFTP_USER?.trim();
  const password = process.env.GOANYAI_SFTP_PASS;
  const root = process.env.GOANYAI_SFTP_ROOT?.trim().replace(/\/$/, '');
  const publicBase = process.env.GOANYAI_SFTP_PUBLIC_BASE?.trim().replace(/\/$/, '');
  if (!host || !username || !password || !root || !publicBase) {
    throw new AppError({
      code: 'GOANYAI_SFTP_NOT_CONFIGURED',
      message: '本地参考视频需要配置服务端 GOANYAI_SFTP_* 临时上传参数',
      status: 503,
    });
  }
  return { connection: { host, port: Number(process.env.GOANYAI_SFTP_PORT || 22), username, password }, root, publicBase };
}

export async function publishGoAnyAiVideo(localPath: string) {
  const { connection, root, publicBase } = settings();
  const extension = path.extname(localPath).toLowerCase();
  if (!['.mp4', '.mov'].includes(extension)) throw new Error('参考视频只支持 MP4/MOV');
  const filename = `${randomUUID()}${extension}`;
  const remotePath = `${root}/${filename}`;
  const client = new SftpClient();
  try {
    await client.connect(connection);
    await client.mkdir(root, true);
    try {
      await client.put(localPath, remotePath);
    } catch (error) {
      await client.delete(remotePath, true).catch(() => {});
      throw error;
    }
    return { remotePath, url: `${publicBase}/${filename}` };
  } finally {
    await client.end();
  }
}

/** Only this application's UUID-named temporary videos may be removed. */
export async function removeGoAnyAiVideo(remotePath: string) {
  const { connection, root } = settings();
  if (path.posix.dirname(remotePath) !== root ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|mov)$/.test(path.posix.basename(remotePath))) {
    throw new Error('拒绝删除临时视频目录以外的文件');
  }
  const client = new SftpClient();
  try {
    await client.connect(connection);
    await client.delete(remotePath, true);
  } finally {
    await client.end();
  }
}
