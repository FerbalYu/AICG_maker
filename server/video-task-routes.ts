import type { Express, Request, Response } from 'express';
import { AppError } from './errors.js';
import { listCharacterVideoTasks } from './character-video-tasks.js';
import { listVideoTasks } from './video-tasks.js';

export interface VideoTaskRouteDeps {
  all: <T>(sql: string, params?: unknown[]) => Promise<T[]>;
  isVideoJobActive: (id: number) => boolean;
  characterVideoTurnaround: { isActive: (id: number) => boolean };
  respondError: (
    res: Response,
    error: unknown,
    fallback: { code: string; message: string; status?: number; retryable?: boolean },
  ) => unknown;
}

/**
 * Read-only projections for the task-progress page:
 * - /api/character-video-tasks* (Video turnaround tasks)
 * - /api/video-tasks* (ordinary video tasks)
 *
 * The write-side retry endpoint stays in server/index.ts because it replays
 * submission inputs, rate limits and idempotency and must not be moved as part
 * of the read-only route extraction. Response shapes and error codes here are
 * unchanged from the previous in-index handlers.
 */
export function registerVideoTaskRoutes(app: Express, deps: VideoTaskRouteDeps): void {
  async function readCharacterVideoTasks(req: Request, res: Response) {
    try {
      const page = Number(req.query.page || 1);
      const id = req.params.id == null ? undefined : Number(req.params.id);
      if (!Number.isSafeInteger(page) || page < 1 || (id != null && (!Number.isSafeInteger(id) || id < 1))) {
        throw new AppError({ code: 'CHARACTER_TASK_QUERY_INVALID', message: '任务编号和页码必须为正整数', status: 400 });
      }
      const result = await listCharacterVideoTasks({ all: deps.all, isActive: deps.characterVideoTurnaround.isActive }, {
        page, id, status: typeof req.query.status === 'string' ? req.query.status : undefined,
        query: typeof req.query.q === 'string' ? req.query.q : undefined,
      });
      if (id != null && !result.items.length) throw new AppError({ code: 'CHARACTER_TASK_NOT_FOUND', message: '没有这个视频三视图任务', status: 404 });
      res.json(id == null ? result : result.items[0]);
    } catch (error) { deps.respondError(res, error, { code: 'CHARACTER_TASK_READ_FAILED', message: '读取三视图任务进度失败', status: 500 }); }
  }
  app.get('/api/character-video-tasks', readCharacterVideoTasks);
  app.get('/api/character-video-tasks/:id', readCharacterVideoTasks);

  /**
   * 普通视频任务：任务进度页「普通视频」那一栏共
   * 只读投影。动作有两个：复查复用既有的 `POST /api/generations/:id/refresh`（只问一次上，）的
   * 重提走下面的 `POST /api/video-tasks/:id/retry`（只对上游提交之前就失败的记录开放）的
   */
  async function readVideoTasks(req: Request, res: Response) {
    try {
      const page = Number(req.query.page || 1);
      const id = req.params.id == null ? undefined : Number(req.params.id);
      if (!Number.isSafeInteger(page) || page < 1 || (id != null && (!Number.isSafeInteger(id) || id < 1))) {
        throw new AppError({ code: 'VIDEO_TASK_QUERY_INVALID', message: '任务编号和页码必须为正整数', status: 400 });
      }
      const result = await listVideoTasks({ all: deps.all, isActive: deps.isVideoJobActive }, {
        page, id, status: typeof req.query.status === 'string' ? req.query.status : undefined,
        query: typeof req.query.q === 'string' ? req.query.q : undefined,
      });
      if (id != null && !result.items.length) throw new AppError({ code: 'VIDEO_TASK_NOT_FOUND', message: '没有这条视频任务', status: 404 });
      res.json(id == null ? result : result.items[0]);
    } catch (error) { deps.respondError(res, error, { code: 'VIDEO_TASK_READ_FAILED', message: '读取视频任务进度失败', status: 500 }); }
  }
  app.get('/api/video-tasks', readVideoTasks);
  app.get('/api/video-tasks/:id', readVideoTasks);
}
