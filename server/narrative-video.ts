import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { AppError } from './errors.js';
import { narrativeSrt, type NarrativeProject, type NarrativeShot } from '../shared/narrative-video.js';
const exec = promisify(execFile);
interface Dependencies {
  mediaRoot: string;
  run(sql: string, params?: unknown[]): Promise<unknown>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  respondError(res: Response, error: unknown, fallback: { code: string; message: string; status: number }): void;
}
function invalid(message: string): never { throw new AppError({ code: 'NARRATIVE_INVALID', message, status: 400 }); }
export function createNarrativeService(deps: Dependencies) {
  const busy = new Set<string>();
  const root = path.resolve(deps.mediaRoot);
  const local = (url: string) => {
    let pathname: string;
    try { pathname = decodeURIComponent(new URL(url, 'http://localhost').pathname); } catch { return invalid('素材地址无效'); }
    if (!pathname.startsWith('/media/')) return invalid('请使用本地素材或上传文件');
    const resolved = path.resolve(root, pathname.slice(7));
    if (!resolved.startsWith(root + path.sep)) return invalid('素材路径无效');
    return resolved;
  };
  const url = (file: string) => '/media/' + path.relative(root, file).split(path.sep).join('/');
  const get = async (id: string): Promise<NarrativeProject> => {
    const row = await deps.get<{ payload_json: string }>('SELECT payload_json FROM narrative_projects WHERE id=?', [id]);
    if (!row) throw new AppError({ code: 'NARRATIVE_NOT_FOUND', message: '讲古项目不存在', status: 404 });
    return JSON.parse(row.payload_json);
  };
  const save = async (body: Partial<NarrativeProject>, id?: string) => {
    if (!body || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 120) invalid('请输入 1–120 字的项目名称');
    if (!Array.isArray(body.shots) || body.shots.length > 300) invalid('每个项目最多 300 个镜头');
    if (id) await get(id);
    const ids = new Set<string>();
    const shots: NarrativeShot[] = [];
    for (const raw of body.shots) {
      if (!raw || typeof raw.id !== 'string' || ids.has(raw.id)) invalid('镜头编号无效或重复');
      ids.add(raw.id);
      for (const key of ['narration', 'prompt', 'scene', 'characters'] as const) if (typeof raw[key] !== 'string' || raw[key].length > 12000) invalid('镜头文字格式无效');
      if (!['image', 'video'].includes(raw.visualType)) invalid('画面类型无效');
      if (raw.characterIds != null && (!Array.isArray(raw.characterIds) || raw.characterIds.length > 9 || raw.characterIds.some(id => typeof id !== 'string' || !id || id.length > 64))) invalid('镜头人物原型格式无效');
      if (raw.visualUrl) { await fs.access(local(raw.visualUrl)); }
      let duration: number | undefined;
      if (raw.audioUrl) {
        const probe = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', local(raw.audioUrl)], { timeout: 30000 });
        const info = JSON.parse(probe.stdout);
        duration = Number(info.format?.duration);
        if (!info.streams?.some((s: { codec_type: string }) => s.codec_type === 'audio') || !Number.isFinite(duration) || duration! <= 0) invalid('配音必须包含有效音轨');
      }
      shots.push({ id: raw.id, narration: raw.narration, prompt: raw.prompt, scene: raw.scene, characters: raw.characters, characterIds: raw.characterIds ? [...new Set(raw.characterIds)] : undefined, visualType: raw.visualType, audioUrl: raw.audioUrl, duration, visualUrl: raw.visualUrl, generationId: raw.generationId });
    }
    const project: NarrativeProject = { id: id || randomUUID(), title: body.title.trim(), shots, updatedAt: new Date().toISOString() };
    await deps.run('INSERT INTO narrative_projects(id,payload_json,updated_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at', [project.id, JSON.stringify(project), project.updatedAt]);
    return project;
  };
  const upload = async (body: { data?: string; kind?: string }) => {
    const match = typeof body.data === 'string' && body.data.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) invalid('请选择音频、图片或视频文件');
    const extensions: Record<string, string> = { 'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mp4': '.m4a', 'audio/flac': '.flac', 'audio/ogg': '.ogg', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm' };
    const ext = extensions[match[1]];
    if (!ext || (body.kind === 'audio' && !match[1].startsWith('audio/'))) invalid('不支持的文件格式');
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length > 40 * 1024 * 1024) invalid('文件不能超过 40 MB');
    const dir = path.join(root, 'narrative', 'uploads');
    await fs.mkdir(dir, { recursive: true });
    const target = path.join(dir, randomUUID() + ext);
    await fs.writeFile(target, bytes);
    let duration: number | undefined;
    if (body.kind === 'audio') {
      const probe = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', target], { timeout: 30000 });
      const info = JSON.parse(probe.stdout);
      duration = Number(info.format?.duration);
      if (!info.streams?.some((s: { codec_type: string }) => s.codec_type === 'audio') || !Number.isFinite(duration) || duration! <= 0) invalid('配音必须包含有效音轨');
    }
    return { url: url(target), type: match[1].startsWith('video/') ? 'video' : 'image', duration };
  };
  const assemble = async (id: string) => {
    if (busy.has(id)) throw new AppError({ code: 'NARRATIVE_BUSY', message: '该项目正在合成', status: 409 });
    busy.add(id);
    try {
      const project = await get(id);
      if (!project.shots.length || project.shots.some(s => !s.audioUrl || !s.duration || !s.visualUrl)) invalid('请先为每个镜头添加配音和画面，再保存项目');
      const dir = path.join(root, 'narrative', id, randomUUID());
      await fs.mkdir(dir, { recursive: true });
      for (const [i, shot] of project.shots.entries()) {
        const input = shot.visualType === 'image' ? ['-loop', '1'] : ['-stream_loop', '-1'];
        await exec('ffmpeg', ['-y', ...input, '-i', local(shot.visualUrl!), '-i', local(shot.audioUrl!), '-map', '0:v:0', '-map', '1:a:0', '-t', String(shot.duration), '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1', '-r', '25', '-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', path.join(dir, `${i}.mp4`)], { timeout: 600000, maxBuffer: 2 * 1024 * 1024 });
      }
      await fs.writeFile(path.join(dir, 'concat.txt'), project.shots.map((_, i) => `file '${i}.mp4'`).join('\n'));
      const output = path.join(dir, 'final.mp4');
      await exec('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'concat.txt'), '-c', 'copy', '-movflags', '+faststart', output], { timeout: 600000 });
      const subtitles = path.join(dir, 'subtitles.srt');
      await fs.writeFile(subtitles, narrativeSrt(project.shots));
      return { videoUrl: url(output), subtitlesUrl: url(subtitles) };
    } finally { busy.delete(id); }
  };
  const route = (handler: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
    try { res.json(await handler(req)); } catch (error) { deps.respondError(res, error, { code: 'NARRATIVE_FAILED', message: '讲古漫剧操作失败', status: 500 }); }
  };
  return {
    init: () => deps.run('CREATE TABLE IF NOT EXISTS narrative_projects(id TEXT PRIMARY KEY,payload_json TEXT NOT NULL,updated_at TEXT NOT NULL)'),
    register(app: Express) {
      app.get('/api/narrative-projects', route(async () => ({ items: (await deps.all<{ payload_json: string }>('SELECT payload_json FROM narrative_projects ORDER BY updated_at DESC')).map(r => JSON.parse(r.payload_json)) })));
      app.post('/api/narrative-projects', route(req => save(req.body)));
      app.put('/api/narrative-projects/:id', route(req => save(req.body, String(req.params.id))));
      app.post('/api/narrative-uploads', route(req => upload(req.body)));
      app.post('/api/narrative-projects/:id/assemble', route(req => assemble(String(req.params.id))));
    },
  };
}
