import { randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { AppError } from './errors.js';
import type { SceneProfile, SceneProfileInput, SceneSnapshot } from '../shared/scene-profiles.js';

interface Dependencies {
  run(sql: string, params?: unknown[]): Promise<unknown>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  storeImage(value: unknown): Promise<string | undefined>;
  /** 删除前拦住在途的模型图生成，避免回填无处落地、白白花掉一次生图。 */
  hasInFlightModel?(id: string): Promise<boolean>;
  respondError(res: Response, error: unknown, fallback: { code: string; message: string; status: number }): void;
}
function field(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new AppError({ code: 'SCENE_INPUT_INVALID', message: `${label}须为非空文字，不超过 ${maximum} 字符`, status: 400 });
  return value.trim();
}
export function createSceneProfileService(deps: Dependencies) {
  const get = async (id: string): Promise<SceneProfile> => {
    const row = await deps.get<{ payload_json: string }>('SELECT payload_json FROM scene_profiles WHERE id=?', [id]);
    if (!row) throw new AppError({ code: 'SCENE_NOT_FOUND', message: '场景不存在，请刷新场景库', status: 404 });
    return JSON.parse(row.payload_json);
  };
  const list = async () => ({ items: (await deps.all<{ payload_json: string }>('SELECT payload_json FROM scene_profiles ORDER BY updated_at DESC')).map(row => JSON.parse(row.payload_json) as SceneProfile) });
  const save = async (input: Partial<SceneProfileInput>, id?: string): Promise<SceneProfile> => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError({ code: 'SCENE_INPUT_INVALID', message: '场景格式无效', status: 400 });
    const previous = id ? await get(id) : undefined;
    const name = field(input.name ?? previous?.name, '场景名称', 80);
    const description = field(input.description ?? previous?.description, '场景描述', 2000);
    const imageUrl = await deps.storeImage(input.imageUrl ?? previous?.imageUrl);
    // 模型图是生成产物，同样按内容哈希落盘；显式传空字符串表示清除。
    const modelImageUrl = input.modelImageUrl === ''
      ? undefined
      : await deps.storeImage(input.modelImageUrl ?? previous?.modelImageUrl);
    const now = new Date().toISOString();
    const profile: SceneProfile = {
      id: previous?.id || randomUUID(),
      name,
      description,
      imageUrl,
      ...(modelImageUrl ? { modelImageUrl } : {}),
      createdAt: previous?.createdAt || now,
      updatedAt: now,
    };
    await deps.run('INSERT INTO scene_profiles(id,payload_json,created_at,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at', [profile.id, JSON.stringify(profile), profile.createdAt, now]);
    return profile;
  };
  const snapshot = async (id: string): Promise<SceneSnapshot> => {
    const profile = await get(id);
    if (profile.imageUrl) await deps.storeImage(profile.imageUrl);
    return { id: profile.id, name: profile.name, description: profile.description, imageUrl: profile.imageUrl, updatedAt: profile.updatedAt };
  };
  const remove = async (id: string) => {
    const profile = await get(id);
    if (await deps.hasInFlightModel?.(id)) {
      throw new AppError({
        code: 'SCENE_MODEL_IN_FLIGHT',
        message: `场景“${profile.name}”的模型图正在生成，请等它完成后再删除`,
        status: 409,
      });
    }
    // Content-addressed reference files may still belong to frozen task snapshots.
    await deps.run('DELETE FROM scene_profiles WHERE id=?', [id]);
    return { id };
  };
  const route = (handler: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
    try { res.json(await handler(req)); } catch (error) { deps.respondError(res, error, { code: 'SCENE_OPERATION_FAILED', message: '场景库操作失败', status: 500 }); }
  };
  return {
    init: () => deps.run('CREATE TABLE IF NOT EXISTS scene_profiles(id TEXT PRIMARY KEY,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)'),
    get, list, save, snapshot, remove,
    register(app: Express) {
      app.get('/api/scene-profiles', route(() => list()));
      app.post('/api/scene-profiles', route(req => save(req.body)));
      app.patch('/api/scene-profiles/:id', route(req => save(req.body, String(req.params.id))));
      app.delete('/api/scene-profiles/:id', route(req => remove(String(req.params.id))));
    },
  };
}
