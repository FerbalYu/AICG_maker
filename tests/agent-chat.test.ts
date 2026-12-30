import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agentChatPathname,
  buildAgentRequestBody,
  isAgentFinishTruncated,
  parseAgentChatResponse,
  type AgentMessage,
} from '../server/agent-chat.js';

const TOOLS = [
  {
    name: 'generate_image',
    description: '生成图片',
    parameters: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    },
  },
];

const BASE_INPUT = {
  model: 'grok-4.3',
  system: '你是助手',
  messages: [] as AgentMessage[],
  tools: TOOLS,
  maxTokens: 4096,
  temperature: 0.3,
};

const HISTORY: AgentMessage[] = [
  { role: 'user', text: '画一只猫' },
  { role: 'assistant', text: '好的', toolCalls: [{ id: 'call_1', name: 'generate_image', arguments: '{"prompt":"cat"}' }] },
  { role: 'tool_result', toolCallId: 'call_1', name: 'generate_image', content: '{"id":12}' },
];

// ---------------------------------------------------------------------------
// 请求体组装
// ---------------------------------------------------------------------------

test('chat_completions: tools 下发 + 历史 tool_calls/tool 角色回传', () => {
  const body = buildAgentRequestBody('chat_completions', { ...BASE_INPUT, messages: HISTORY });
  assert.equal(body.model, 'grok-4.3');
  assert.equal(body.max_tokens, 4096);
  assert.deepEqual(body.messages[0], { role: 'system', content: '你是助手' });
  assert.equal(body.messages[1].role, 'user');
  assert.equal(body.messages[1].content, '画一只猫');
  const assistant = body.messages[2];
  assert.equal(assistant.role, 'assistant');
  assert.deepEqual(assistant.tool_calls, [
    { id: 'call_1', type: 'function', function: { name: 'generate_image', arguments: '{"prompt":"cat"}' } },
  ]);
  const toolMessage = body.messages[3];
  assert.equal(toolMessage.role, 'tool');
  assert.equal(toolMessage.tool_call_id, 'call_1');
  assert.equal(toolMessage.content, '{"id":12}');
  assert.deepEqual(body.tools, [
    { type: 'function', function: { name: 'generate_image', description: '生成图片', parameters: TOOLS[0].parameters } },
  ]);
});

test('anthropic_messages: input_schema + tool_use 块 + tool_result 作为 user 消息', () => {
  const body = buildAgentRequestBody('anthropic_messages', { ...BASE_INPUT, messages: HISTORY });
  assert.equal(body.system, '你是助手');
  assert.deepEqual(body.tools, [
    { name: 'generate_image', description: '生成图片', input_schema: TOOLS[0].parameters },
  ]);
  const assistant = body.messages[1];
  assert.equal(assistant.role, 'assistant');
  assert.deepEqual(assistant.content, [
    { type: 'text', text: '好的' },
    { type: 'tool_use', id: 'call_1', name: 'generate_image', input: { prompt: 'cat' } },
  ]);
  const toolResult = body.messages[2];
  assert.equal(toolResult.role, 'user');
  assert.deepEqual(toolResult.content, [
    { type: 'tool_result', tool_use_id: 'call_1', content: '{"id":12}' },
  ]);
});

test('anthropic_messages: 工具失败时 tool_result 带 is_error', () => {
  const history: AgentMessage[] = [
    { role: 'assistant', text: '', toolCalls: [{ id: 'call_9', name: 'generate_image', arguments: '{}' }] },
    { role: 'tool_result', toolCallId: 'call_9', name: 'generate_image', content: '失败', isError: true },
  ];
  const body = buildAgentRequestBody('anthropic_messages', { ...BASE_INPUT, messages: history });
  assert.equal(body.messages[1].content[0].is_error, true);
});

test('responses: input 数组 + function_call item + function_call_output', () => {
  const body = buildAgentRequestBody('responses', { ...BASE_INPUT, messages: HISTORY });
  assert.equal(body.max_output_tokens, 4096);
  assert.deepEqual(body.input[0], { role: 'system', content: '你是助手' });
  assert.deepEqual(body.input[1], { role: 'user', content: [{ type: 'input_text', text: '画一只猫' }] });
  assert.deepEqual(body.input[2], { role: 'assistant', content: [{ type: 'output_text', text: '好的' }] });
  assert.deepEqual(body.input[3], {
    type: 'function_call',
    call_id: 'call_1',
    name: 'generate_image',
    arguments: '{"prompt":"cat"}',
  });
  assert.deepEqual(body.input[4], { type: 'function_call_output', call_id: 'call_1', output: '{"id":12}' });
  assert.deepEqual(body.tools, [
    { type: 'function', name: 'generate_image', description: '生成图片', parameters: TOOLS[0].parameters },
  ]);
});

test('user 附图按线格式映射为 image parts', () => {
  const messages: AgentMessage[] = [{ role: 'user', text: '分析这张', images: ['/media/a.png'] }];
  const openai = buildAgentRequestBody('chat_completions', { ...BASE_INPUT, messages });
  assert.deepEqual(openai.messages[1].content, [
    { type: 'text', text: '分析这张' },
    { type: 'image_url', image_url: { url: '/media/a.png' } },
  ]);
  const anthropic = buildAgentRequestBody('anthropic_messages', { ...BASE_INPUT, messages });
  assert.equal(anthropic.messages[0].content[1].type, 'image');
  assert.deepEqual(anthropic.messages[0].content[1].source, { type: 'url', url: '/media/a.png' });
  const responses = buildAgentRequestBody('responses', { ...BASE_INPUT, messages });
  assert.deepEqual(responses.input[1].content[1], { type: 'input_image', image_url: '/media/a.png' });
});

test('空 system 时不下发 system 字段', () => {
  for (const endpoint of ['chat_completions', 'anthropic_messages', 'responses'] as const) {
    const body = buildAgentRequestBody(endpoint, { ...BASE_INPUT, system: '', messages: [] });
    if (endpoint === 'anthropic_messages') assert.equal('system' in body, false);
    else if (endpoint === 'responses') assert.notEqual(body.input[0]?.role, 'system');
    else assert.notEqual(body.messages[0]?.role, 'system');
  }
});

test('agentChatPathname 三协议路径', () => {
  assert.equal(agentChatPathname('chat_completions'), '/v1/chat/completions');
  assert.equal(agentChatPathname('anthropic_messages'), '/v1/messages');
  assert.equal(agentChatPathname('responses'), '/v1/responses');
});

// ---------------------------------------------------------------------------
// 响应解析
// ---------------------------------------------------------------------------

test('chat_completions: 提取文本、批 tool_calls、finish_reason、usage', () => {
  const payload = {
    model: 'grok-4.3',
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: '我来生成',
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'generate_image', arguments: '{"prompt":"a"}' } },
            { id: 'c2', type: 'function', function: { name: 'generate_image', arguments: '{"prompt":"b"}' } },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
  const turn = parseAgentChatResponse('chat_completions', payload, 'fallback');
  assert.equal(turn.text, '我来生成');
  assert.equal(turn.finishReason, 'tool_calls');
  assert.equal(turn.toolCalls.length, 2); // 并行工具调用：一批多个
  assert.deepEqual(turn.toolCalls[0], { id: 'c1', name: 'generate_image', arguments: '{"prompt":"a"}' });
  assert.equal(turn.usage?.promptTokens, 100);
  assert.equal(turn.usage?.completionTokens, 20);
  assert.equal(turn.model, 'grok-4.3');
});

test('anthropic_messages: tool_use 块提取 + stop_reason', () => {
  const payload = {
    stop_reason: 'tool_use',
    content: [
      { type: 'text', text: '先查历史' },
      { type: 'tool_use', id: 't1', name: 'list_generations', input: { page: 1 } },
    ],
    usage: { input_tokens: 50, output_tokens: 10 },
  };
  const turn = parseAgentChatResponse('anthropic_messages', payload, 'fallback');
  assert.equal(turn.text, '先查历史');
  assert.equal(turn.finishReason, 'tool_use');
  assert.deepEqual(turn.toolCalls, [{ id: 't1', name: 'list_generations', arguments: '{"page":1}' }]);
  assert.equal(turn.usage?.promptTokens, 50);
});

test('responses: function_call item 提取 + output_text', () => {
  const payload = {
    model: 'grok-4.3',
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: '生成中' }] },
      { type: 'function_call', call_id: 'f1', name: 'generate_image', arguments: '{"prompt":"x"}' },
    ],
    usage: { input_tokens: 10, output_tokens: 5, output_tokens_details: { reasoning_tokens: 3 } },
  };
  const turn = parseAgentChatResponse('responses', payload, 'fallback');
  assert.equal(turn.text, '生成中'); // reasoning 块被跳过
  assert.deepEqual(turn.toolCalls, [{ id: 'f1', name: 'generate_image', arguments: '{"prompt":"x"}' }]);
  assert.equal(turn.finishReason, null);
  assert.equal(turn.usage?.reasoningTokens, 3);
});

test('responses: incomplete_details.reason 映射为截断', () => {
  const payload = { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] };
  const turn = parseAgentChatResponse('responses', payload, 'fallback');
  assert.equal(turn.finishReason, 'max_output_tokens');
  assert.equal(isAgentFinishTruncated(turn.finishReason), true);
});

test('截断原因判定覆盖三协议取值', () => {
  for (const reason of ['length', 'max_tokens', 'max_output_tokens', 'incomplete']) {
    assert.equal(isAgentFinishTruncated(reason), true);
  }
  assert.equal(isAgentFinishTruncated('stop'), false);
  assert.equal(isAgentFinishTruncated(null), false);
});

test('上游业务错误（error 字段）统一抛出', () => {
  const payload = { error: { message: 'tools not supported by this gateway' } };
  assert.throws(
    () => parseAgentChatResponse('chat_completions', payload, 'm'),
    /tools not supported/,
  );
});

test('非法 tool_call 条目被丢弃而不是炸掉解析', () => {
  const payload = {
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [
            { id: '', type: 'function', function: { name: 'x', arguments: '{}' } }, // 无 id
            { id: 'ok', type: 'function', function: { name: 'generate_image', arguments: '{}' } },
            { type: 'function', function: { name: 'no-id' } }, // 结构缺字段
          ],
        },
      },
    ],
  };
  const turn = parseAgentChatResponse('chat_completions', payload, 'm');
  assert.equal(turn.toolCalls.length, 1);
  assert.equal(turn.toolCalls[0].id, 'ok');
});

test('回复缺 model 字段时回落到请求模型', () => {
  const payload = { choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }] };
  const turn = parseAgentChatResponse('chat_completions', payload, 'requested-model');
  assert.equal(turn.model, 'requested-model');
});
