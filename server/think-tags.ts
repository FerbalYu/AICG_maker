/**
 * 上游 chat 模型把思考写进正文时的摘除器。
 *
 * 背景（记录 #975，AutoDL H3 `minimax_h3_zm_nono`）：chat 模型（deepseek-flash）
 * 把 32,340 字的 `<think>` 思考连同 2,311 字的 H3 正文一起返回。GrokMaker 过去
 * 把整段当成提示词提交，34,666 字直接撞上 AutoDL 的 20,000 字上限
 * （`参数: prompt 的长度: 34666 大于最大长度 20000`），这一条视频就没了。
 *
 * 这里的约定：思考归思考、正文归正文。思考按「隐藏思考字数」记账（与上游
 * `reasoning_content` 同一条口径），正文里一个思考字符都不留。标签本身
 * （`<think>` / `</think>`）不算思考字数，只有标签里的内容算数。
 */

/** 识别到的思考标签。`<think>` 最常见，`thinking` / `reasoning` 是同类写法。 */
const THINK_TAG_NAMES = ['think', 'thinking', 'reasoning'] as const;

export interface ThinkSplit {
  /** 去掉思考之后的正文。 */
  text: string;
  /** 被摘掉的思考字数。 */
  reasoningChars: number;
}

/** 找出正文里第一个思考标签（开标签或闭标签）。 */
function findThinkTag(buffer: string, close: boolean): { index: number; length: number } | null {
  const lower = buffer.toLowerCase();
  let best: { index: number; length: number } | null = null;
  for (const name of THINK_TAG_NAMES) {
    const tag = close ? `</${name}>` : `<${name}>`;
    const at = lower.indexOf(tag);
    if (at < 0) continue;
    if (!best || at < best.index || (at === best.index && tag.length > best.length)) {
      best = { index: at, length: tag.length };
    }
  }
  return best;
}

/**
 * 缓冲区尾部有多长的一段「可能是被切断的标签」。
 *
 * 流式上游会把 `<think>` / `</think>` 拆到两片里，这时不能把半截标签当成正文
 * 吐出去，也不能把半截闭标签当成思考吞掉——都得先留着，等下一片再判断。
 */
function partialTagLength(buffer: string, close: boolean): number {
  const lower = buffer.toLowerCase();
  let best = 0;
  for (const name of THINK_TAG_NAMES) {
    const tag = close ? `</${name}>` : `<${name}>`;
    const max = Math.min(tag.length - 1, lower.length);
    for (let len = max; len > best; len -= 1) {
      if (lower.endsWith(tag.slice(0, len))) {
        best = len;
        break;
      }
    }
  }
  return best;
}

/**
 * 逐片喂入上游正文，把思考与正文分开。
 *
 * 规则：
 * - `<think>…</think>` 之间的内容算思考，不进正文。
 * - 结尾没有闭标签时，剩下的全部算思考（思考没写完也是思考，不能当正文提交）。
 * - 孤立的闭标签直接丢掉：它不是正文，也不是思考。
 */
export class ThinkTagFilter {
  private pending = '';
  /** 暂存的半截标签是不是闭标签。 */
  private pendingIsClose = false;
  private inThink = false;

  push(chunk: string): ThinkSplit {
    if (!chunk) return { text: '', reasoningChars: 0 };
    let buffer = this.pending + chunk;
    this.pending = '';
    this.pendingIsClose = false;
    let text = '';
    let reasoningChars = 0;

    for (;;) {
      if (this.inThink) {
        const close = findThinkTag(buffer, true);
        if (close) {
          reasoningChars += close.index;
          buffer = buffer.slice(close.index + close.length);
          this.inThink = false;
          continue;
        }
        const hold = partialTagLength(buffer, true);
        reasoningChars += buffer.length - hold;
        if (hold) {
          this.pending = buffer.slice(buffer.length - hold);
          this.pendingIsClose = true;
        }
        break;
      }

      const open = findThinkTag(buffer, false);
      const close = findThinkTag(buffer, true);
      if (close && (!open || close.index < open.index)) {
        // 孤立的闭标签：既不是正文也不是思考，直接丢掉。
        text += buffer.slice(0, close.index);
        buffer = buffer.slice(close.index + close.length);
        continue;
      }
      if (open) {
        text += buffer.slice(0, open.index);
        buffer = buffer.slice(open.index + open.length);
        this.inThink = true;
        continue;
      }
      // 可能被切断的标签先留着，别把半截 `<think>` 当成正文吐出去。
      const holdOpen = partialTagLength(buffer, false);
      const holdClose = partialTagLength(buffer, true);
      const hold = Math.max(holdOpen, holdClose);
      text += hold ? buffer.slice(0, buffer.length - hold) : buffer;
      if (hold) {
        this.pending = buffer.slice(buffer.length - hold);
        this.pendingIsClose = holdClose >= holdOpen;
      }
      break;
    }

    return { text, reasoningChars };
  }

  /** 流结束时把尾巴结算掉：没闭合的思考算思考，其余算正文。 */
  flush(): ThinkSplit {
    const pending = this.pending;
    this.pending = '';
    this.pendingIsClose = false;
    if (!pending) return { text: '', reasoningChars: 0 };
    if (this.inThink) return { text: '', reasoningChars: pending.length };
    if (this.pendingIsClose) return { text: '', reasoningChars: 0 };
    return { text: pending, reasoningChars: 0 };
  }
}

/**
 * 一次性剥掉整段正文里的思考。
 *
 * 用于整包（非流式）回复，以及任何「上游文本已经到手」的兜底路径。
 */
export function stripThinkBlocks(text: string): ThinkSplit {
  if (!text) return { text: '', reasoningChars: 0 };
  const filter = new ThinkTagFilter();
  const first = filter.push(text);
  const last = filter.flush();
  return {
    text: first.text + last.text,
    reasoningChars: first.reasoningChars + last.reasoningChars,
  };
}
