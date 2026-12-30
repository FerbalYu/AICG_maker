import assert from 'node:assert/strict';
import test from 'node:test';
import { ThinkTagFilter, stripThinkBlocks } from '../server/think-tags.js';

test('stripThinkBlocks removes a complete think block and keeps the answer', () => {
  const split = stripThinkBlocks('<think>reasoning here</think>subject_definitions:\n- <Subject 1>');
  assert.equal(split.text, 'subject_definitions:\n- <Subject 1>');
  assert.equal(split.reasoningChars, 'reasoning here'.length);
});

test('stripThinkBlocks treats an unclosed think block as reasoning, not prompt', () => {
  // 记录 #975 的形态：思考没写完就停了，剩下的一个字都不能进提示词。
  const split = stripThinkBlocks('<think>32,340 字思考，没有闭标签');
  assert.equal(split.text, '');
  assert.equal(split.reasoningChars, '32,340 字思考，没有闭标签'.length);
});

test('stripThinkBlocks drops a think block in the middle of the answer', () => {
  const split = stripThinkBlocks('前置<think>思考</think>后置');
  assert.equal(split.text, '前置后置');
  assert.equal(split.reasoningChars, '思考'.length);
});

test('stripThinkBlocks drops a stray closing tag', () => {
  const split = stripThinkBlocks('正文</think>更多正文');
  assert.equal(split.text, '正文更多正文');
  assert.equal(split.reasoningChars, 0);
});

test('stripThinkBlocks recognises the thinking / reasoning tag spellings and case', () => {
  assert.equal(stripThinkBlocks('<THINK>a</THINK>b').text, 'b');
  assert.equal(stripThinkBlocks('<thinking>a</thinking>b').text, 'b');
  assert.equal(stripThinkBlocks('<reasoning>a</reasoning>b').text, 'b');
});

test('stripThinkBlocks leaves a prompt without think tags untouched', () => {
  const prompt = 'subject_definitions:\n- <Subject 1> 女子';
  const split = stripThinkBlocks(prompt);
  assert.equal(split.text, prompt);
  assert.equal(split.reasoningChars, 0);
});

test('ThinkTagFilter splits a think block that arrives in pieces', () => {
  const filter = new ThinkTagFilter();
  const parts = ['<thi', 'nk>思考内容', '</think>', '正文'];
  let text = '';
  let reasoningChars = 0;
  for (const part of parts) {
    const split = filter.push(part);
    text += split.text;
    reasoningChars += split.reasoningChars;
  }
  const tail = filter.flush();
  text += tail.text;
  reasoningChars += tail.reasoningChars;
  assert.equal(text, '正文');
  assert.equal(reasoningChars, '思考内容'.length);
});

test('ThinkTagFilter survives a closing tag split across chunks', () => {
  const filter = new ThinkTagFilter();
  const parts = ['<think>思考', '</thi', 'nk>正文'];
  let text = '';
  let reasoningChars = 0;
  for (const part of parts) {
    const split = filter.push(part);
    text += split.text;
    reasoningChars += split.reasoningChars;
  }
  const tail = filter.flush();
  text += tail.text;
  reasoningChars += tail.reasoningChars;
  assert.equal(text, '正文');
  // 标签本身不算思考正文，只有标签里的内容算数。
  assert.equal(reasoningChars, '思考'.length);
});

test('ThinkTagFilter keeps the answer when the think block never closes', () => {
  const filter = new ThinkTagFilter();
  let reasoningChars = 0;
  for (const part of ['<think>思考一直写', '更多思考']) {
    reasoningChars += filter.push(part).reasoningChars;
  }
  const tail = filter.flush();
  reasoningChars += tail.reasoningChars;
  assert.equal(tail.text, '');
  assert.equal(reasoningChars, '思考一直写'.length + '更多思考'.length);
});

test('ThinkTagFilter does not leak a half-open tag into the answer', () => {
  const filter = new ThinkTagFilter();
  const first = filter.push('正文<thi');
  assert.equal(first.text, '正文');
  const second = filter.push('nk>思考</think>后续正文');
  assert.equal(second.text, '后续正文');
  assert.equal(second.reasoningChars, '思考'.length);
  const tail = filter.flush();
  assert.equal(tail.text, '');
  assert.equal(tail.reasoningChars, 0);
});

test('a 30k think block does not reach the prompt (记录 #975 的形态)', () => {
  const prompt = 'subject_definitions:\n- <Subject 1> 女子';
  const split = stripThinkBlocks(`<think>${'x'.repeat(30000)}</think>${prompt}`);
  assert.equal(split.text, prompt);
  assert.equal(split.reasoningChars, 30000);
});
