import assert from 'node:assert/strict';
import test from 'node:test';
import { AppError, normalizeError, safeStoredMessage } from '../server/errors.js';
import { createGrokClient, describeFetchFailure } from '../server/grok.js';
import { createServer } from 'node:http';

test('safeStoredMessage removes upstream HTML and limits long messages', () => {
  const html = 'xAI API 502: <!DOCTYPE html><html><body>private diagnostics</body></html>';
  assert.equal(safeStoredMessage(html), '上游服务暂时不可用（502），请稍后重试');
  assert.ok(safeStoredMessage('x'.repeat(500)).length <= 360);
});

test('normalizeError preserves structured retry information', () => {
  const result = normalizeError(
    new AppError({ code: 'TEMPORARY', message: '请稍后重试', retryable: true, status: 503 }),
    { code: 'FALLBACK', message: '失败' },
  );
  assert.deepEqual(result, {
    code: 'TEMPORARY',
    message: '请稍后重试',
    retryable: true,
    status: 503,
  });
});

test('describeFetchFailure surfaces the transport-level fetch cause', () => {
  const url = 'https://autodl.art/api/v1/comfyui/comfyui_workflow/minimax_h3_zm_u24';

  const dns = new TypeError('fetch failed');
  Object.assign(dns, {
    cause: Object.assign(new Error('getaddrinfo ENOTFOUND autodl.art'), {
      code: 'ENOTFOUND',
      syscall: 'getaddrinfo',
    }),
  });
  const dnsDetail = describeFetchFailure(dns, url);
  assert.match(dnsDetail, /ENOTFOUND/);
  assert.match(dnsDetail, /getaddrinfo/);

  const reset = new TypeError('fetch failed');
  Object.assign(reset, {
    cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
  });
  assert.match(describeFetchFailure(reset, url), /UND_ERR_SOCKET/);

  const aborted = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
  assert.match(describeFetchFailure(aborted, url), /超时或已取消/);

  // Never leak an unbounded cause message into the stored error.
  const verbose = new TypeError('fetch failed');
  Object.assign(verbose, { cause: new Error('x'.repeat(400)) });
  assert.ok(describeFetchFailure(verbose, url).length <= 120);

  // Unknown shapes still produce a usable clause rather than an empty suffix.
  assert.ok(describeFetchFailure(undefined, 'https://autodl.art').length > 0);
});

test('upstream body disconnect keeps its transport cause instead of bare terminated', async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.write('{"data":[');
    setTimeout(() => response.destroy(), 30);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = createGrokClient({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: 'test-key' });
  await assert.rejects(client.request('/v1/images/generations', {
    method: 'POST', body: JSON.stringify({ model: 'gpt-image-2', prompt: 'test' }),
  }), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'XAI_NETWORK_ERROR');
    assert.equal(error.retryable, true);
    assert.match(error.message, /上游响应读取中断/);
    assert.match(error.message, /UND_ERR_SOCKET/);
    assert.ok(!error.message.includes('test-key'));
    return true;
  });
});
