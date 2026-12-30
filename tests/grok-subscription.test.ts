import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grokSubscriptionHeaders, isGrokSubscriptionBaseUrl } from '../server/grok-subscription.js';
import { AppError } from '../server/errors.js';

const AUTH_KEY = 'https://auth.x.ai::client-1';

async function tempDir() {
  return mkdtemp(join(tmpdir(), 'grokmaker-grok-sub-'));
}

test('isGrokSubscriptionBaseUrl only matches the Grok Build CLI proxy', () => {
  assert.equal(isGrokSubscriptionBaseUrl('https://cli-chat-proxy.grok.com/v1'), true);
  assert.equal(isGrokSubscriptionBaseUrl('https://CLI-CHAT-PROXY.GROK.COM/'), true);
  assert.equal(isGrokSubscriptionBaseUrl('https://api.x.ai/v1'), false);
  assert.equal(isGrokSubscriptionBaseUrl('not a url'), false);
  assert.equal(isGrokSubscriptionBaseUrl(''), false);
});

test('grokSubscriptionHeaders uses the CLI session token, identity headers and CLI version', async () => {
  const dir = await tempDir();
  try {
    const authFile = join(dir, 'auth.json');
    await writeFile(
      authFile,
      JSON.stringify({
        [AUTH_KEY]: {
          auth_mode: 'oidc',
          key: 'current-token',
          refresh_token: 'old-refresh',
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          oidc_client_id: 'client-1',
        },
      }),
    );
    await writeFile(join(dir, 'version.json'), JSON.stringify({ version: '2.3.4' }));
    const headers = await grokSubscriptionHeaders({ authFile });
    assert.equal(headers.authorization, 'Bearer current-token');
    assert.equal(headers['x-xai-token-auth'], 'xai-grok-cli');
    assert.equal(headers['x-grok-client-version'], '2.3.4');
    assert.equal(headers['x-grok-client-identifier'], 'grok-shell');
    assert.equal(headers['x-grok-model-override'], 'grok-build');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('grokSubscriptionHeaders refreshes an expiring token, persists the rotated session and reuses it', async () => {
  const dir = await tempDir();
  try {
    const authFile = join(dir, 'auth.json');
    const now = Date.parse('2026-12-15T03:00:00.000Z');
    await writeFile(
      authFile,
      JSON.stringify({
        [AUTH_KEY]: {
          auth_mode: 'oidc',
          key: 'stale-token',
          refresh_token: 'old-refresh',
          expires_at: '2026-12-15T03:02:00.000Z',
          oidc_client_id: 'client-1',
          oidc_issuer: 'https://auth.x.ai',
        },
      }),
    );
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(
        JSON.stringify({ access_token: 'fresh-token', refresh_token: 'fresh-refresh', expires_in: 3600 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const first = await grokSubscriptionHeaders({ authFile, fetchImpl, now: () => now });
    assert.equal(first.authorization, 'Bearer fresh-token');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://auth.x.ai/oauth2/token');
    const body = String(calls[0].init?.body);
    assert.match(body, /grant_type=refresh_token/);
    assert.match(body, /refresh_token=old-refresh/);
    assert.match(body, /client_id=client-1/);

    const saved = JSON.parse(await readFile(authFile, 'utf8')) as Record<string, Record<string, unknown>>;
    assert.equal(saved[AUTH_KEY].key, 'fresh-token');
    assert.equal(saved[AUTH_KEY].refresh_token, 'fresh-refresh');
    assert.equal(saved[AUTH_KEY].expires_at, '2026-12-15T04:00:00.000Z');

    // 写回后的 token 在有效期内直接复用，不重复消费 refresh_token。
    const second = await grokSubscriptionHeaders({ authFile, fetchImpl, now: () => now + 60_000 });
    assert.equal(second.authorization, 'Bearer fresh-token');
    assert.equal(calls.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('grokSubscriptionHeaders reports a missing CLI login with its own error code', async () => {
  const dir = await tempDir();
  try {
    await assert.rejects(
      () => grokSubscriptionHeaders({ authFile: join(dir, 'missing-auth.json') }),
      (error: unknown) => error instanceof AppError && error.code === 'GROK_AUTH_MISSING',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
