import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Express, Request, Response } from 'express';
import { AppError } from './errors.js';
import { probeAudio } from './mv-audio.js';
import type { CharacterProfile, CharacterProfileInput, CharacterSnapshot } from '../shared/character-profiles.js';
import { characterImageUrls } from '../shared/character-profiles.js';
const execFileAsync = promisify(execFile);
const ffmpegBinary = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
/** 人物图片素材上限；media() 的校验与缩图都读它，避免两处数字各自漂移。 */
export const CHARACTER_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const CHARACTER_AUDIO_MAX_BYTES = 20 * 1024 * 1024;
interface Dependencies {
  mediaRoot: string;
  run(sql: string, params?: unknown[]): Promise<unknown>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  respondError(res: Response, error: unknown, fallback: { code: string; message: string; status: number }): void;
}
function fail(message: string, status = 400, code = 'CHARACTER_INPUT_INVALID'): never { throw new AppError({ code, message, status }); }

/**
 * 生成图超过参考图上限时按档位缩小，返回可直接上传的 data URI。
 *
 * 4K 三视图 PNG 实测在 4.7–10.2 MB 之间浮动，正好压在 10 MB 上限上，
 * 不缩图就会「生成了但回填不了」。先保持 PNG 无损（纯白背景不会出现 JPEG 色块），
 * 只有 PNG 缩到最后一档仍超限才降到 JPEG。
 */
const PROFILE_IMAGE_LADDER = [
  { edge: 2048, format: 'png' as const },
  { edge: 1280, format: 'png' as const },
  { edge: 1280, format: 'jpg' as const },
];
export async function shrinkImageForProfile(inputPath: string, maxBytes = CHARACTER_IMAGE_MAX_BYTES) {
  const directory = path.join(os.tmpdir(), 'grokmaker-character-shrink');
  await fs.mkdir(directory, { recursive: true });
  for (const step of PROFILE_IMAGE_LADDER) {
    const output = path.join(directory, `${randomUUID()}.${step.format}`);
    try {
      await execFileAsync(
        ffmpegBinary(),
        [
          '-nostdin', '-hide_banner', '-loglevel', 'error',
          '-i', inputPath,
          // min() 防止把小图放大；decrease 让 w/h 只当包围盒用。
          '-vf', `scale=min(${step.edge}\\,iw):min(${step.edge}\\,ih):force_original_aspect_ratio=decrease`,
          ...(step.format === 'png' ? ['-c:v', 'png', '-compression_level', '9'] : ['-q:v', '3']),
          '-y', output,
        ],
        { timeout: 120_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      );
      const bytes = await fs.readFile(output);
      if (bytes.length <= maxBytes) {
        const mime = step.format === 'png' ? 'image/png' : 'image/jpeg';
        return { dataUri: `data:${mime};base64,${bytes.toString('base64')}`, bytes: bytes.length, edge: step.edge, format: step.format };
      }
    } catch (error) {
      const failure = error as NodeJS.ErrnoException;
      if (failure.code === 'ENOENT') fail(`未找到 ${ffmpegBinary()}，无法把生成图缩到参考图上限以内`, 500, 'CHARACTER_SHRINK_FFMPEG_MISSING');
      throw error;
    } finally {
      await fs.unlink(output).catch(() => undefined);
    }
  }
  fail(`生成图缩到 ${PROFILE_IMAGE_LADDER.at(-1)!.edge} 像素仍超过参考图上限`, 500, 'CHARACTER_SHRINK_FAILED');
}
/** 列表分页：默认一页 120 个，单次最多 500 个；总数由 COUNT 单独给出。 */
const LIST_LIMIT_DEFAULT = 120;
const LIST_LIMIT_MAX = 500;
function listInteger(value: unknown, fallback: number, minimum: number, maximum: number) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(Math.max(parsed, minimum), maximum);
}
/** 搜索走 payload_json 全字段 LIKE；% _ \ 先转义，否则用户输入的通配符会自己扩大匹配范围。 */
function likeTerm(term: string) { return `%${term.replace(/[\\%_]/g, match => `\\${match}`)}%`; }
function field(value: unknown, label: string, maximum: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) fail(`${label}须为非空文字，不超过 ${maximum} 字符`);
  return value.trim();
}
/** 按文件签名判断人物图片格式；扩展名与上传标签都不可信。 */
function characterImageExtension(bytes: Buffer): 'jpg' | 'png' | 'webp' | undefined {
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'jpg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.length >= 24) return 'png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return undefined;
}
export function createCharacterProfileService(deps: Dependencies) {
  const get = async (id: string) => {
    const row = await deps.get<{ payload_json: string }>('SELECT payload_json FROM character_profiles WHERE id=?', [id]);
    if (!row) fail('人物原型不存在，请刷新人物库', 404, 'CHARACTER_NOT_FOUND');
    return JSON.parse(row.payload_json) as CharacterProfile;
  };
  /**
   * 只校验并读出图片字节或本地路径，不落盘。
   *
   * 单图建档沿用 `storeImage` 先存后分析；多图建档要先把每张图缩放进参考图单元格再拼图，
   * 不能每张都写进 media/characters（拼完只会用到那张合成图）。两条路共用同一套大小与签名校验。
   */
  const readImage = async (value: unknown): Promise<{ bytes?: Buffer; ext: 'jpg' | 'png' | 'webp'; file?: string }> => {
    if (value == null || value === '') fail('人物素材必须为上传文件');
    if (typeof value !== 'string') fail('人物素材必须为上传文件');
    if (/^\/media\/characters\/[a-f0-9]{64}\.(jpg|png|webp)$/.test(value)) {
      const file = path.join(deps.mediaRoot, value.slice('/media/'.length));
      await fs.access(file).catch(() => fail('原型素材已丢失，请重新上传', 404, 'CHARACTER_MEDIA_MISSING'));
      return { file, ext: path.extname(file).slice(1) as 'jpg' | 'png' | 'webp' };
    }
    const matched = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!matched) fail('请上传图片或声音文件，不接受外部地址');
    if (matched[2].length > Math.ceil(CHARACTER_IMAGE_MAX_BYTES / 3) * 4) fail('人物图片过大，最多 10 MB');
    const bytes = Buffer.from(matched[2], 'base64');
    if (!bytes.length || bytes.length > CHARACTER_IMAGE_MAX_BYTES) fail('人物素材为空或超过大小限制');
    const ext = characterImageExtension(bytes);
    if (!ext) fail('参考图只支持有效的 JPEG、PNG 或 WebP');
    return { bytes, ext };
  };
  const media = async (value: unknown, kind: 'image' | 'audio'): Promise<string | undefined> => {
    if (value == null || value === '') return undefined;
    if (typeof value !== 'string') fail('人物素材必须为上传文件');
    if (/^\/media\/characters\/[a-f0-9]{64}\.(jpg|png|webp|wav|mp3|mp4|flac)$/.test(value)) {
      const file = path.join(deps.mediaRoot, value.slice('/media/'.length));
      await fs.access(file).catch(() => fail('原型素材已丢失，请重新上传', 404, 'CHARACTER_MEDIA_MISSING'));
      const ext = path.extname(file);
      if (!(kind === 'image' ? ['.jpg', '.png', '.webp'] : ['.wav', '.mp3', '.mp4', '.flac']).includes(ext)) fail('图片与音频素材不能混用');
      return value;
    }
    const matched = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!matched) fail('请上传图片或声音文件，不接受外部地址');
    const limit = kind === 'image' ? CHARACTER_IMAGE_MAX_BYTES : CHARACTER_AUDIO_MAX_BYTES;
    if (matched[2].length > Math.ceil(limit / 3) * 4) fail(`人物${kind === 'image' ? '图片' : '音频'}过大，最多 ${kind === 'image' ? 10 : 20} MB`);
    const bytes = Buffer.from(matched[2], 'base64');
    if (!bytes.length || bytes.length > limit) fail('人物素材为空或超过大小限制');
    let ext: string;
    if (kind === 'image') {
      // 上传标签与文件名都可能与真实字节不一致：落盘扩展名只看文件签名。
      ext = characterImageExtension(bytes) || '';
      if (!ext) return fail('参考图只支持有效的 JPEG、PNG 或 WebP');
    } else {
      const audioTypes: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/mp4': 'mp4', 'video/mp4': 'mp4' };
      ext = audioTypes[matched[1].toLowerCase()];
      if (!ext) return fail('声音参考支持 MP3、WAV、MP4 或 FLAC');
    }
    const filename = `${createHash('sha256').update(bytes).digest('hex')}.${ext}`;
    const root = path.resolve(deps.mediaRoot, 'characters');
    const file = path.join(root, filename);
    await fs.mkdir(root, { recursive: true });
    // Publish only fully written bytes; concurrent identical uploads never expose a partial file.
    const temporary = path.join(root, `${filename}.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, bytes, { flag: 'wx' });
      if (kind === 'audio') {
        try { await probeAudio(temporary); } catch { return fail('声音文件没有有效音轨，请重新上传清晰的声音样本'); }
      }
      await fs.link(temporary, file).catch(error => { if (error.code !== 'EEXIST') throw error; });
    } finally {
      if (path.dirname(temporary) !== root || !path.basename(temporary).startsWith(`${filename}.`)) fail('临时素材路径无效');
      await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    return `/media/characters/${filename}`;
  };
  /**
   * 建档与局部更新共用一条路径：带 id 时未提供的字段沿用原值，
   * 所以入参是偏的——「新建必须给名称与描述」由 field() 在运行时兜住。
   */
  const save = async (input: Partial<CharacterProfileInput>, id?: string, expectedUpdatedAt?: string) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('人物原型格式无效');
    const previous = id ? await get(id) : undefined;
    const name = field(input.name ?? previous?.name, '人物名称', 80);
    const description = field(input.description ?? previous?.description, '人物描述', 2000);
    /**
     * 自定义描述只认“人写的”，并按建档/更新分开判断：
     * - 建档：显式传入就按传入（空串表示没有）；没有显式值时就用手填的那段描述。
     * - 更新：描述这次确实改了（编辑框手改，或重新识别后确认保存）就记成新的自定义描述；
     *   只改名/换图时描述没动，沿用原值——界面 PATCH 会把整份 draft 回传，
     *   回传里那个旧的 customDescription 不能当成“用户这次又写了一遍”。
     * 分析模型写的描述不会被误记成自定义：from-image / from-video 建档时显式传 customDescription。
     */
    const explicitCustom = Object.prototype.hasOwnProperty.call(input, 'customDescription')
      ? typeof input.customDescription === 'string' ? input.customDescription.trim().slice(0, 2000) : ''
      : undefined;
    const descriptionEdited = !!previous && input.description != null && String(input.description).trim() !== previous.description;
    const customSource = !previous
      ? explicitCustom ?? description
      : descriptionEdited
        ? description
        : explicitCustom ?? previous.customDescription;
    const customDescription = typeof customSource === 'string' ? customSource.trim().slice(0, 2000) : '';
    if (input.archived != null && typeof input.archived !== 'boolean') fail('停用状态须为布尔值');
    const now = new Date().toISOString();
    /**
     * 参考图集合：
     * - 传 imageUrls：整组替换（建档多图走这条）。
     * - 只传 imageUrl：换掉主视角、保留其它张；传空串则清空整组参考图。
     * - 都没传：沿用原值。
     */
    const previousImages = previous ? characterImageUrls(previous) : [];
    let imageList: string[];
    if (input.imageUrls !== undefined) {
      imageList = [...new Set((input.imageUrls || []).filter(Boolean))];
    } else if (input.imageUrl !== undefined) {
      const next = await media(input.imageUrl, 'image');
      if (!next) {
        imageList = [];
      } else if (previous && next === previous.imageUrl) {
        imageList = previousImages;
      } else {
        // 换主视角：旧主视角被替换掉，其余参考图留着。
        const previousOthers = previousImages.filter(url => url !== previous?.imageUrl);
        imageList = [next, ...previousOthers.filter(url => url !== next)];
      }
    } else {
      imageList = previousImages;
    }
    const storedImages = (await Promise.all(imageList.map(url => media(url, 'image')))).filter(Boolean) as string[];
    const result: CharacterProfile = { id: previous?.id || randomUUID(), name, description, ...(customDescription ? { customDescription } : {}), ...(storedImages.length ? { imageUrl: storedImages[0] } : {}), ...(storedImages.length ? { imageUrls: storedImages } : {}), turnaroundImageUrl: await media(input.turnaroundImageUrl ?? previous?.turnaroundImageUrl, 'image'), audioUrl: await media(input.audioUrl ?? previous?.audioUrl, 'audio'), archived: input.archived ?? previous?.archived ?? false, createdAt: previous?.createdAt || now, updatedAt: now };
    if (expectedUpdatedAt != null) {
      const updated = await deps.get<{ id: string }>('UPDATE character_profiles SET payload_json=?,archived=?,updated_at=? WHERE id=? AND updated_at=? AND archived=0 RETURNING id', [JSON.stringify(result), Number(result.archived), now, result.id, expectedUpdatedAt]);
      if (!updated) fail('人物已修改或停用，生成素材保留但未覆盖当前资料', 409, 'CHARACTER_CHANGED');
    } else {
      await deps.run('INSERT INTO character_profiles(id,payload_json,archived,created_at,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,archived=excluded.archived,updated_at=excluded.updated_at', [result.id, JSON.stringify(result), Number(result.archived), result.createdAt, now]);
    }
    return result;
  };
  const snapshots = async (ids: unknown): Promise<CharacterSnapshot[]> => {
    if (ids == null) return [];
    if (!Array.isArray(ids) || ids.length > 9 || ids.some(id => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) || new Set(ids).size !== ids.length) fail('人物选择须为最多 9 个不重复的原型 ID');
    return Promise.all(ids.map(async id => {
      const profile = await get(id);
      if (profile.archived) fail(`人物“${profile.name}”已停用，请重新选择`, 409, 'CHARACTER_ARCHIVED');
      for (const url of characterImageUrls(profile)) await media(url, 'image');
      if (profile.audioUrl) await media(profile.audioUrl, 'audio');
      return { id: profile.id, name: profile.name, description: profile.description, imageUrl: profile.imageUrl, imageUrls: profile.imageUrls, audioUrl: profile.audioUrl, updatedAt: profile.updatedAt };
    }));
  };
  const route = (handler: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
    try { res.json(await handler(req)); } catch (error) { deps.respondError(res, error, { code: 'CHARACTER_OPERATION_FAILED', message: '人物原型操作失败', status: 500 }); }
  };
  /**
   * 删除原型：只删记录。参考图/声音是按内容哈希存在 media/characters 下的，
   * 可能被别的原型共用，也被历史任务与 generation 快照引用，所以文件一律保留。
   */
  /**
   * 已用过的名字（含停用的原型）：自动起名要避开它们。
   * 停用不等于没出现过——历史任务与提示词里都还写着这个名字，重名一样会分不清谁是谁。
   */
  const names = async () => {
    const rows = await deps.all<{ payload_json: string }>('SELECT payload_json FROM character_profiles');
    const result: string[] = [];
    for (const row of rows) {
      try {
        const name = (JSON.parse(row.payload_json) as CharacterProfile | null)?.name;
        if (typeof name === 'string' && name.trim()) result.push(name.trim());
      } catch {
        // 坏行不该挡住新建档：读不出的记录当作没有名字。
      }
    }
    return result;
  };
  const remove = async (id: string) => {
    const profile = await get(id);
    await deps.run('DELETE FROM character_profiles WHERE id=?', [id]);
    return profile;
  };
  return {
    init: () => deps.run('CREATE TABLE IF NOT EXISTS character_profiles(id TEXT PRIMARY KEY,payload_json TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)'), get, save, snapshots, names, remove,
    storeImage: (value: unknown) => media(value, 'image'),
    /** 多图建档：只校验与解码图片，供拼参考图前使用，不写入 media/characters。 */
    materializeImage: readImage,
    register(app: Express) {
      /** 全量已用名字（含停用）：前端「随机姓名」按钮的排除集，与自动建档的 uniqueCharacterName 用同一份数据。 */
      app.get('/api/character-profiles/names', route(async () => ({ names: await names() })));
      /**
       * 早先这里是硬编码 LIMIT 100：第 101 个原型在界面上彻底消失，搜索也只搜得到那一页。
       * 现在按 total + limit/offset 分页，前端据 total 显示「共 N 个」并逐页加载。
       * `q` 在服务端过滤 name/description（payload_json 全文 LIKE），搜索不再受已加载条数限制。
       */
      app.get('/api/character-profiles', route(async req => {
        const includeArchived = req.query.archived === 'true';
        /**
         * `ids` 只按 id 取（「已勾选但不在本页」用），不参与分页、也不按 archived 过滤：
         * 界面要靠 archived 字段提示「已停用」，翻页后已选人物不能像凭空消失。
         */
        const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',').map(value => value.trim()).filter(Boolean).slice(0, 20) : [];
        if (ids.length) {
          const rows = await deps.all<{ payload_json: string }>(`SELECT payload_json FROM character_profiles WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY updated_at DESC,id`, ids);
          return { items: rows.map(row => JSON.parse(row.payload_json)), total: rows.length, limit: rows.length, offset: 0 };
        }
        const term = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
        const limit = listInteger(req.query.limit, LIST_LIMIT_DEFAULT, 1, LIST_LIMIT_MAX);
        const offset = listInteger(req.query.offset, 0, 0, 1_000_000);
        const conditions = [...(includeArchived ? [] : ['archived=0']), ...(term ? ["payload_json LIKE ? ESCAPE '\\'"] : [])];
        const params: unknown[] = term ? [likeTerm(term)] : [];
        const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
        const counted = await deps.get<{ total: number }>(`SELECT COUNT(*) AS total FROM character_profiles${where}`, params);
        // id 作次键：同一 updated_at 的记录（批量建档常见）不会在两页之间来回漂。
        const rows = await deps.all<{ payload_json: string }>(`SELECT payload_json FROM character_profiles${where} ORDER BY updated_at DESC,id LIMIT ? OFFSET ?`, [...params, limit, offset]);
        return { items: rows.map(row => JSON.parse(row.payload_json)), total: counted?.total ?? 0, limit, offset };
      }));
      app.post('/api/character-profiles', route(req => save(req.body)));
      app.patch('/api/character-profiles/:id', route(req => save(req.body, String(req.params.id))));
    },
  };
}
