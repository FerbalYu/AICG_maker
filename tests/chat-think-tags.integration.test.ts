import assert from 'node:assert/strict';
import test from 'node:test';
import { createGrokClient } from '../server/grok.js';
import { parseAgentChatResponse } from '../server/agent-chat.js';

/**
 * 上游把思考写进正文时（`<think>…</think>`），提示词不能带上思考。
 *
 * 记录 #975 就是这样炸的：chat 模型返回 34,666 字（其中 32,340 字是思考），
 * AutoDL 拒收（`参数: prompt 的长度: 34666 大于最大长度 20000`）。
 * 这里覆盖两条真实链路：流式 SSE 与整包 JSON。
 */

function sseResponse(frames: string[]) {
  const body = frames.map((frame) => `data: ${frame}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

test('chatCompleteStream keeps inline thinking out of the reply and counts it as reasoning', async () => {
  const client = createGrokClient({
    baseUrl: 'https://chat.example.com',
    apiKey: 'test-key',
    family: 'grok',
    fetchImpl: async () =>
      sseResponse([
        JSON.stringify({ choices: [{ delta: { content: '<thi' } }] }),
        JSON.stringify({ choices: [{ delta: { content: 'nk>思考内容' } }] }),
        JSON.stringify({ choices: [{ delta: { content: '</think>H3 正文' } }] }),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      ]),
  });

  const deltas: string[] = [];
  let reasoningChars = 0;
  const result = await client.chatCompleteStream(
    { model: 'mock-chat', system: 's', user: 'u', maxTokens: 1024, temperature: 0.2 },
    (event) => {
      if (event.type === 'delta') deltas.push(event.text);
      else if (event.type === 'reasoning') reasoningChars += event.chars;
    },
  );

  assert.equal(result.text, 'H3 正文');
  assert.equal(deltas.join(''), 'H3 正文');
  assert.equal(reasoningChars, '思考内容'.length);
  assert.equal(result.reasoningChars, '思考内容'.length);
});

test('chatComplete keeps inline thinking out of a buffered reply', async () => {
  const client = createGrokClient({
    baseUrl: 'https://chat.example.com',
    apiKey: 'test-key',
    family: 'grok',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          model: 'mock-chat',
          choices: [{ message: { content: `<think>${'思考'.repeat(100)}</think>H3 正文` }, finish_reason: 'stop' }],
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
  });

  const result = await client.chatComplete({
    model: 'mock-chat',
    system: 's',
    user: 'u',
    maxTokens: 1024,
    temperature: 0.2,
  });
  assert.equal(result.text, 'H3 正文');
  assert.equal(result.reasoningChars, 200);
});

test('the agent chat reply never carries inline thinking either', () => {
  const turn = parseAgentChatResponse(
    'chat_completions',
    {
      model: 'mock-chat',
      choices: [{ message: { content: '<think>思考</think>回复正文' }, finish_reason: 'stop' }],
    },
    'mock-chat',
  );
  assert.equal(turn.text, '回复正文');
});
