import sqlite3 from 'sqlite3';
const db = new sqlite3.Database('E:/grokmaker/generations.db', sqlite3.OPEN_READWRITE);
try {
  const row = await new Promise<{ meta_json: string }>((resolve, reject) => {
    db.get('SELECT meta_json FROM mv_jobs WHERE id = 1', (error, value) => error ? reject(error) : resolve(value as never));
  });
  if (!row) throw new Error('MV job 1 not found');
  const meta = JSON.parse(row.meta_json || '{}');
  meta.auto_verify = false;
  await new Promise<void>((resolve, reject) => {
    db.run('UPDATE mv_jobs SET meta_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1', [JSON.stringify(meta)],
      (error) => error ? reject(error) : resolve());
  });
  console.log('MV job 1: auto_verify=false; automatic regeneration paused');
} finally { db.close(); }
