import { createHash } from 'node:crypto';
import { AppError } from './errors.js';

/**
 * Keys that belong to the transport, not to the generation request. They must
 * not influence the request fingerprint: the same logical submission replayed
 * from another client / with another rate-limit bucket is still the same job.
 */
const TRANSPORT_KEYS = new Set(['idempotencyKey', 'rateLimitKey', 'idempotencyFingerprint']);

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => canonicalize(entry));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (TRANSPORT_KEYS.has(key)) continue;
      const entry = record[key];
      if (entry === undefined) continue;
      output[key] = canonicalize(entry);
    }
    return output;
  }
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  return value;
}

/**
 * Deterministic JSON for hashing: object keys are sorted, undefined members are
 * dropped. SHA-256 of this string is stored next to the idempotency key so a
 * key accidentally reused for a different request can be rejected instead of
 * silently returning the earlier generation.
 */
export function canonicalRequestJson(input: unknown): string {
  return JSON.stringify(canonicalize(input)) ?? 'null';
}

export function generationRequestFingerprint(input: unknown): string {
  return createHash('sha256').update(canonicalRequestJson(input)).digest('hex');
}

/** Validate the transport header; absent is not an error. */
export function readIdempotencyKey(req: { get(name: string): string | undefined }): string | null {
  const value = req.get('Idempotency-Key')?.trim();
  if (!value) return null;
  if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(value)) {
    throw new AppError({
      code: 'INVALID_IDEMPOTENCY_KEY',
      message: '请求标识格式无效',
      status: 400,
    });
  }
  return value;
}

export interface GenerationIdempotencyDeps<TGeneration extends { id: number }, TWithAssets> {
  get: <T>(sql: string, params?: unknown[]) => Promise<T | undefined>;
  run: (sql: string, params?: unknown[]) => Promise<unknown>;
  getGeneration: (id: number) => Promise<TGeneration | undefined>;
  withAssets: (row: TGeneration) => Promise<TWithAssets>;
}

/**
 * Durable idempotency-key lookup/save over generation_requests. A key that was
 * stored before request fingerprints existed has request_hash NULL and remains
 * replayable; new rows with a different fingerprint are rejected with 409.
 */
export function createGenerationIdempotencyStore<TGeneration extends { id: number }, TWithAssets>(
  deps: GenerationIdempotencyDeps<TGeneration, TWithAssets>,
) {
  async function findIdempotentGeneration(
    key: string | null,
    requestHash?: string | null,
  ): Promise<TWithAssets | null> {
    if (!key) return null;
    const request = await deps.get<{ generation_id: number; request_hash: string | null }>(
      'SELECT generation_id, request_hash FROM generation_requests WHERE idempotency_key = ?',
      [key],
    );
    if (!request) return null;
    if (request.request_hash && requestHash && request.request_hash !== requestHash) {
      throw new AppError({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: '这个请求标识已用于另一份不同的提交，请换一个请求标识后重试',
        status: 409,
      });
    }
    const row = await deps.getGeneration(request.generation_id);
    return row ? deps.withAssets(row) : null;
  }

  async function saveIdempotencyKey(
    key: string | null,
    generationId: number,
    requestHash?: string | null,
  ): Promise<void> {
    if (!key) return;
    await deps.run(
      `INSERT OR IGNORE INTO generation_requests (idempotency_key, generation_id, request_hash) VALUES (?, ?, ?)`,
      [key, generationId, requestHash ?? null],
    );
  }

  return { findIdempotentGeneration, saveIdempotencyKey };
}
