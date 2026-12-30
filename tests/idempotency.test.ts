import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalRequestJson,
  createGenerationIdempotencyStore,
  generationRequestFingerprint,
  readIdempotencyKey,
} from '../server/idempotency.js';

test('generationRequestFingerprint is stable across key order and ignores transport keys', () => {
  const a = generationRequestFingerprint({
    prompt: '同一条视频',
    duration: 6,
    idempotencyKey: 'key-one-0001',
    rateLimitKey: '127.0.0.1',
    nested: { b: 2, a: 1 },
  });
  const b = generationRequestFingerprint({
    nested: { a: 1, b: 2 },
    duration: 6,
    prompt: '同一条视频',
    idempotencyKey: 'another-key-0002',
    rateLimitKey: '10.0.0.8',
    idempotencyFingerprint: 'ignored',
  });
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('generationRequestFingerprint changes when the request content changes', () => {
  const base = generationRequestFingerprint({ prompt: 'a cat', duration: 6, refs: ['a', 'b'] });
  assert.notEqual(base, generationRequestFingerprint({ prompt: 'a dog', duration: 6, refs: ['a', 'b'] }));
  assert.notEqual(base, generationRequestFingerprint({ prompt: 'a cat', duration: 10, refs: ['a', 'b'] }));
  // Array order is meaningful for reference lists.
  assert.notEqual(base, generationRequestFingerprint({ prompt: 'a cat', duration: 6, refs: ['b', 'a'] }));
});

test('canonicalRequestJson drops undefined members, preserves null, and handles bigint', () => {
  assert.equal(canonicalRequestJson({ a: 1, b: undefined, c: null }), '{"a":1,"c":null}');
  assert.equal(canonicalRequestJson([undefined, { z: 1, a: 2 }]), '[null,{"a":2,"z":1}]');
  assert.equal(canonicalRequestJson({ seed: 42n }), '{"seed":"42"}');
});

test('readIdempotencyKey accepts valid headers and rejects malformed ones with the API error code', () => {
  assert.equal(readIdempotencyKey({ get: () => undefined }), null);
  assert.equal(readIdempotencyKey({ get: () => '  ' }), null);
  assert.equal(readIdempotencyKey({ get: () => ' key-0001 ' }), 'key-0001');
  for (const bad of ['short', 'bad key with spaces', 'x'.repeat(129)]) {
    assert.throws(
      () => readIdempotencyKey({ get: () => bad }),
      (error: { code?: string }) => error.code === 'INVALID_IDEMPOTENCY_KEY',
    );
  }
});

test('generation idempotency store replays same-hash rows, rejects different request hashes, and keeps legacy rows', async () => {
  const requests = new Map<string, { generation_id: number; request_hash: string | null }>();
  const generations = new Map([[7, { id: 7, meta_json: '{"ok":true}' }], [8, { id: 8, meta_json: '{}' }]]);
  const store = createGenerationIdempotencyStore({
    get: async <T>(sql: string, params: unknown[] = []) => {
      assert.match(sql, /^SELECT generation_id, request_hash FROM generation_requests/);
      return requests.get(String(params[0])) as T | undefined;
    },
    run: async (sql: string, params: unknown[] = []) => {
      assert.match(sql, /^INSERT OR IGNORE INTO generation_requests/);
      const key = String(params[0]);
      if (!requests.has(key)) {
        requests.set(key, { generation_id: Number(params[1]), request_hash: (params[2] as string | null) ?? null });
      }
      return { lastID: 0 };
    },
    getGeneration: async (id: number) => generations.get(id),
    withAssets: async (row: { id: number; meta_json: string }) => ({ ...row, assets: ['asset-1'] }),
  });

  await store.saveIdempotencyKey('same-key-0001', 7, 'hash-a');
  const replay = await store.findIdempotentGeneration('same-key-0001', 'hash-a');
  assert.deepEqual(replay, { id: 7, meta_json: '{"ok":true}', assets: ['asset-1'] });

  await assert.rejects(
    () => store.findIdempotentGeneration('same-key-0001', 'hash-b') as Promise<unknown>,
    (error: { code?: string }) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );

  // INSERT OR IGNORE semantics: saving the same key again must not move it.
  await store.saveIdempotencyKey('same-key-0001', 8, 'hash-b');
  assert.equal(requests.get('same-key-0001')?.generation_id, 7);

  // Rows written before request hashes existed stay replayable regardless of the new hash.
  requests.set('legacy-key-0001', { generation_id: 8, request_hash: null });
  assert.deepEqual(await store.findIdempotentGeneration('legacy-key-0001', 'any-hash'), {
    id: 8,
    meta_json: '{}',
    assets: ['asset-1'],
  });
  assert.equal(await store.findIdempotentGeneration(null, 'hash-a'), null);
  assert.equal(await store.findIdempotentGeneration('missing-key-1', 'hash-a'), null);
});
