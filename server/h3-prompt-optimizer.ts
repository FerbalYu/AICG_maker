import { AppError, normalizeError } from './errors.js';
import { recordOptimizeChatCall, recordOptimizePlanCache, withOptimizeMetrics, withOptimizeStage } from './optimize-metrics.js';
import { stripThinkBlocks } from './think-tags.js';
import { lostReferenceLabels, recoverLostReferenceLabels } from './reference-labels.js';
import {
  isChatFinishTruncated,
  normalizeChatEndpoint,
  type ChatCompleteInput,
  type ChatCompleteStreamResult,
  type ChatEndpoint,
  type ChatStreamEvent,
} from './grok.js';
import { chatStreamEnabled, type ChatMonitor } from './chat-monitor.js';
import { CHAT_MAX_TOKENS } from './chat-budget.js';
import {
  MiniMaxH3ContextTaskError,
  type MiniMaxH3ContextInput,
  type MiniMaxH3ContextResult,
} from './minimax-h3-context.js';
import {
  buildH3CharacterRepairMessages,
  buildH3LanguageRepairMessages,
  buildH3StyleMessages,
  h3StyleMaxTokens,
  h3CharacterScript,
  h3CharacterBindingProblems,
  isH3RefusalOutput,
  resolveH3CharacterAliases,
  characterRuleLines,
  H3_CHARACTER_BODY_RULE,
  type H3CharacterReference,
} from './h3-style-prompt.js';
import {
  applyH3SubjectManifest,
  applyH3SubjectTranslation,
  buildH3SubjectExtractionMessages,
  buildH3SubjectSeed,
  buildH3SubjectTranslationMessages,
  h3SubjectExtractionNeeded,
  needsH3SubjectTranslation,
  parseH3SubjectExtraction,
  type H3SubjectManifest,
} from './h3-subject-manifest.js';
import { buildH3ShotPlanMessages, collectH3ShotPlanLossWarnings, formatH3ShotPlan, parseH3ShotPlan } from './h3-shot-plan.js';
import { assertPromptPreservesShotTimeline, normalizeH3SourceShotTimeline } from './h3-shot-timeline.js';
import { H3_CINEMATIC_BUDGET_REPAIR_RULE } from './h3-cinematic-techniques.js';
import { composePromptWithSceneMotionPolicy } from './scene-motion-policy.js';
import {
  collectH3ActionTimelineWarnings,
  collectH3CombatWarnings,
  collectH3HumanImitationWarnings,
  collectH3ScreenTimeWarnings,
} from './h3-combat-timeline.js';
import { H3_SCREEN_TIME_POLICY } from './h3-screen-time.js';
import { H3_CONTENT_POLICY } from './h3-content-policy.js';
import { H3_EXPRESSION_REPAIR_NOTE_EN } from './h3-expression.js';
import { ACTION_COST_TABLE_TEXT } from './combat-craft.js';
import { withH3DialoguePolicy, appendMissingScriptDialogue } from './h3-dialogue-policy.js';
import { ensureStyleLead } from '../shared/style-presets.js';
import { clipChatPreview } from '../shared/chat-monitor.js';
import {
  checkH3ProseLanguage,
  collectH3PromptWarnings,
  detectH3ProseLanguage,
  getH3PromptScenario,
  getH3SectionOrder,
  H3_MIN_LAST_SHOT_SECONDS,
  H3_MIN_SHOT_SECONDS,
  normalizeH3Duration,
  retimeH3CutTimes,
  validateH3Prompt,
  type H3ProseLanguage,
} from './h3-prompt-validator.js';
import { h3PromptLanguageTarget, type H3PromptLanguage } from '../shared/h3-prompt-language.js';
import {
  composePromptWithDirectingMethod,
  type CompiledDirectingMethod,
} from './directing-method.js';

export type PromptOptimizeProvider =
  | 'chat'
  | 'chat_h3_style'
  | 'minimax_h3_context_ir'
  | 'chat_h3_style_fallback';

export type PromptOptimizeMode = 'h3_context_ir' | 'h3_style' | 'legacy';

export const PROMPT_OPTIMIZE_MODES = new Set<PromptOptimizeMode>([
  'h3_context_ir',
  'h3_style',
  'legacy',
]);

export type ChatUserContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;

/**
 * Runtime dependencies owned by server/index.ts. Prompt builders, validators,
 * cache helpers and metrics are imported directly; only the live provider
 * binding, capability clients, chat monitor, bound-model lookup and MiniMax
 * context client are injected.
 */
export interface H3PromptOptimizerDeps {
  capabilityRuntime: {
    chat: {
      providerId: number | null;
      providerName: string;
      baseUrl: string;
      modelId: string;
      chatEndpoint: ChatEndpoint;
    };
  };
  capabilityClients: {
    chat: {
      chatComplete(input: ChatCompleteInput): Promise<ChatCompleteStreamResult>;
      chatCompleteStream(
        input: ChatCompleteInput,
        onEvent?: (event: ChatStreamEvent) => void,
      ): Promise<ChatCompleteStreamResult>;
    };
  };
  chatMonitor: ChatMonitor;
  getBoundModel: (capability: 'chat') => string;
  getCachedH3Plan: typeof import('./h3-plan-cache.js').getCachedH3Plan;
  h3PlanCacheKey: typeof import('./h3-plan-cache.js').h3PlanCacheKey;
  storeH3Plan: typeof import('./h3-plan-cache.js').storeH3Plan;
  minimaxH3ContextClient: {
    isConfigured(): boolean;
    optimize(input: MiniMaxH3ContextInput): Promise<MiniMaxH3ContextResult>;
  };
}

/**
 * H3 prompt optimization pipeline extracted from server/index.ts: requestChat
 * (streaming + buffered fallback + refusal retry), cached shot-plan/subject
 * manifest reuse, reference-label recovery, language/character repair,
 * format repair, optimize stage metrics and the top-level optimizePromptForMedia.
 */
export function createH3PromptOptimizer(deps: H3PromptOptimizerDeps) {
  const {
    capabilityRuntime,
    capabilityClients,
    chatMonitor,
    getBoundModel,
    getCachedH3Plan,
    h3PlanCacheKey,
    storeH3Plan,
    minimaxH3ContextClient,
  } = deps;

  type GenerationType = 'image' | 'video';
  type GenerationMode = 'generate' | 'edit' | 'regenerate';

function cleanOptimizedPrompt(raw: string, fallback: string) {
  // 兜底：上游把思考写在正文里时（`<think>…</think>`），思考不是提示词的一部分。
  // chat 客户端已经摘过一次，这里再摘一次，保证任何来源的优化稿都不带思考。
  let text = stripThinkBlocks(raw || '').text.trim();
  if (!text) return fallback;
  // Strip common model wrappers.
  text = text.replace(/^```(?:\w+)?\s*/i, '').replace(/\s*```$/i, '').trim();
  text = text.replace(/^["'`]+|["'`]+$/g, '').trim();
  // Drop leading labels like "Prompt:" / "Optimized:".
  text = text.replace(/^(optimized\s*prompt|final\s*prompt|prompt)\s*[:：]\s*/i, '').trim();
  return text || fallback;
}

/**
 * `deferLabels` 是交给写手补写的标签（人物绑定）：它们由 ensureH3CharacterBindings 单独
 * 兜底——先给一次补写机会，补不回来就回退到确定性剧本，所以不能在这里先当硬错误抛掉。
 */
function assertPromptPreservesReferenceLabels(
  original: string,
  optimized: string,
  deferLabels: ReadonlySet<string> = new Set(),
) {
  const labels = [...original.matchAll(/<(Picture|Video|Audio|Subject)\s+\d+>/g)].map((match) => match[0]);
  const missing = [...new Set(labels)].filter((label) => !optimized.includes(label) && !deferLabels.has(label));
  if (missing.length) {
    throw new AppError({
      code: 'H3_PROMPT_REFERENCE_LABEL_LOST',
      message: `优化结果丢失参考标签：${missing.join('、')}`,
      status: 502,
      retryable: true,
    });
  }
  return optimized;
}

function assertNoDirectingGuidanceLeak(optimized: string) {
  const leakedMarkers = [
    'Directing-method guidance for the prompt compiler',
    'Reconstruction and method boundary:',
    'Camera-movement discipline:',
  ];
  const leaked = leakedMarkers.filter((marker) => optimized.includes(marker));
  if (leaked.length) {
    throw new AppError({
      code: 'H3_PROMPT_DIRECTING_GUIDANCE_LEAK',
      message: '优化结果包含内部导演编译指令，未形成正式 H3 提示词',
      status: 502,
      retryable: true,
    });
  }
  return optimized;
}

function validateOptimizedPrompt(
  original: string,
  optimized: string,
  deferLabels?: ReadonlySet<string>,
  duration?: number | null,
) {
  return assertNoDirectingGuidanceLeak(
    assertPromptPreservesShotTimeline(
      original,
      assertPromptPreservesReferenceLabels(original, optimized, deferLabels),
      duration,
    ),
  );
}

/**
 * 参考标签补写与兜底。`<Picture N>`/`<Audio N>`/`<Video N>` 决定上游到底用不用那张图、那条声音，
 * 所以丢了不能静默放行；但也不该让一次漏标签废掉整条已经通过其它校验的提示词。
 * 原型靃6示0里出现过的媒体标签一律先定向补写一次；补不回来就退回原稿提交（原型靃6示0一定带着这些标签），
 * 并把这件事写进告警，而不是让整次生成失败。人物原型的绑定仍由 ensureH3CharacterBindings 负责。
 */
async function recoverReferenceLabels(input: {
  original: string;
  candidate: string;
  deferred: ReadonlySet<string>;
  kind: GenerationType;
  mode: GenerationMode;
  context?: MiniMaxH3ContextInput | null;
  characters: H3CharacterReference[];
  styleSentence?: string | null;
}): Promise<{ prompt: string; warning: string | null; reverted: boolean }> {
  const validate = (prompt: string) => validateOptimizedPrompt(input.original, prompt, input.deferred, input.context?.duration);
  try {
    return { prompt: validate(input.candidate), warning: null, reverted: false };
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'H3_PROMPT_REFERENCE_LABEL_LOST') throw error;
    const missing = lostReferenceLabels(input.original, input.candidate);
    return recoverLostReferenceLabels({
      original: input.original,
      missing,
      validate,
      // 旧版优化没有 H3 上下文，补写要用 H3 的修复合同，所以只在有上下文时才发起。
      repair: async (labels) => {
        if (!input.context) return null;
        try {
          const repaired = await requestChatOptimizedPrompt({
            ...buildH3CharacterRepairMessages({
              prompt: input.candidate,
              kind: input.kind,
              mode: input.mode,
              context: input.context,
              characters: input.characters,
              missingLabels: labels,
              styleSentence: input.styleSentence || null,
            }),
            temperature: 0.1,
            maxTokens: h3StyleMaxTokens(input.candidate),
            label: 'H3 参考标签补写',
          });
          return cleanOptimizedPrompt(repaired.prompt, input.original);
        } catch (retryError) {
          console.warn('H3 reference-label repair failed; submitting the original prompt instead', retryError);
          return null;
        }
      },
    });
  }
}





interface ChatOptimizeResult {
  prompt: string;
  model: string;
}

function chatMessageText(content: string | Array<{ type?: string; text?: string }> | undefined) {
  return typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => part.text || '').join('').trim()
      : '';
}

/**
 * 推理模型（deepseek-flash, deepseek-v4*, ...）把思考计进与正文同一份预算，所以
 * 「额度花在思考上、正文一个字都没出来」是这条链路最常见的失败形态。预算现在一律
 * 只`CHAT_MAX_TOKENS`（上游上限），没有更高的额度可提，但思考长度逐次抖动——同一
 * 额度再发一次仍有机会拿到正文，这是剩下的唯一补救手段，且只补一次。
 */

/** 观察窗要的是「这次请求有多大」，所以字符数、图片数和头尾预览在这里一次算好。*/
function chatCallRequestShape(input: { system: string; user: ChatUserContent }) {
  const userText =
    typeof input.user === 'string'
      ? input.user
      : input.user.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
  return {
    systemChars: input.system.length,
    userChars: userText.length,
    userImages: typeof input.user === 'string' ? 0 : input.user.filter((part) => part.type === 'image_url').length,
    systemPreview: clipChatPreview(input.system),
    userPreview: clipChatPreview(userText),
  };
}

/**
 * 是否值得把这次调用改用非流式再发一遍。
 *
 * 只有「流式这条路本身走不通」才重发：HTTP 层已经被上游拒绝的请求（例如
 * `request (9913 tokens) exceeds the available context size`）重发一次只有
 * 白花一次配额、并让错误晚一倍才冒出来。网关明确说 stream 不支持时才认输。
 */
function isChatStreamFallback(error: unknown) {
  if (!(error instanceof AppError)) return false;
  if (error.code === 'CHAT_STREAM_UNSUPPORTED') return true;
  return (
    (error.code === 'XAI_REQUEST_FAILED' || error.code === 'XAI_UNAVAILABLE') &&
    /stream|sse|not support|unsupported/i.test(error.message)
  );
}

async function requestChatOptimizedPrompt(input: {
  system: string;
  user: ChatUserContent;
  /** 缺省限`CHAT_MAX_TOKENS`；调用方不再为单次请求挑额度。*/
  maxTokens?: number;
  temperature: number;
  /** 观察窗里的用途标签，例如「H3 模仿」；缺省时统一显示词Chat 优化。*/
  label?: string;
  /**
   * 模型拒答（例如只回「这一条我无法撰写。」）时同额度重发一次。拒答不是提示词，
   * 既不交给下游修复，也不提交给视频模型；两次都拒答就报错，不让它冒充成稿。
   */
  retryOnRefusal?: boolean;
}): Promise<ChatOptimizeResult> {
  const chatModel = getBoundModel('chat');
  const budget = input.maxTokens ?? CHAT_MAX_TOKENS;
  const ask = async (maxTokens: number): Promise<ChatCompleteStreamResult> => {
    const callLabel = input.label || 'Chat 优化';
    const startedAt = Date.now();
    const runtime = capabilityRuntime.chat;
    const call = chatMonitor.begin({
      label: callLabel,
      providerName: runtime.providerName,
      baseUrl: runtime.baseUrl,
      model: chatModel,
      endpoint: normalizeChatEndpoint(runtime.chatEndpoint),
      maxTokens,
      temperature: input.temperature,
      ...chatCallRequestShape(input),
    });
    const params = {
      model: chatModel,
      system: input.system,
      user: input.user,
      maxTokens,
      temperature: input.temperature,
    };
    const onEvent = (event: ChatStreamEvent) => {
      if (event.type === 'delta') call.pushDelta(event.text);
      else if (event.type === 'reasoning') call.pushReasoning(event.chars);
      else if (event.type === 'stream-start') call.markStreamed();
      else call.pushUsage(event.usage);
    };
    /**
     * 非流式（或流式被网关拒绝后改走非流式）的整包回复要主动喂给观察窗：
     * 流式路径的增量由 onEvent 直接推，这条路径没有回调，漏了就会显示0 字。
     */
    const absorbBuffered = (done: ChatCompleteStreamResult) => {
      if (done.text) call.pushDelta(done.text);
      if (done.reasoningChars) call.pushReasoning(done.reasoningChars);
    };
    try {
      let result: ChatCompleteStreamResult;
      if (chatStreamEnabled()) {
        try {
          result = await capabilityClients.chat.chatCompleteStream(params, onEvent);
        } catch (error) {
          if (!isChatStreamFallback(error)) throw error;
          console.warn(
            `Chat streaming is unusable upstream, retrying the same turn buffered: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          result = await capabilityClients.chat.chatComplete(params);
          absorbBuffered(result);
        }
      } else {
        result = await capabilityClients.chat.chatComplete(params);
        absorbBuffered(result);
      }
      call.finish({ finishReason: result.finishReason, usage: result.usage, streamed: result.streamed });
      recordOptimizeChatCall(callLabel, Date.now() - startedAt, true);
      return result;
    } catch (error) {
      call.fail(error);
      recordOptimizeChatCall(callLabel, Date.now() - startedAt, false);
      throw error;
    }
  };

  const first = await ask(budget);
  const prompt = chatMessageText(first.text);
  if (prompt && input.retryOnRefusal && isH3RefusalOutput(prompt)) {
    console.warn(`${input.label || 'Chat 优化'} returned a refusal instead of a prompt; retrying once`);
    const retry = await ask(budget);
    const retryPrompt = chatMessageText(retry.text);
    if (retryPrompt && !isH3RefusalOutput(retryPrompt)) {
      return {
        prompt: retryPrompt,
        model: retry.model || chatModel,
      };
    }
    throw new AppError({
      code: 'CHAT_H3_REFUSAL',
      message: retryPrompt
        ? `模型连续两次拒写这条提示词（「${retryPrompt.trim().slice(0, 80)}」），已停止，不把拒答当成提示词提交`
        : '模型第一次拒写这条提示词，重试一次没有产出正文，已停止，不把拒答当成提示词提交',
      status: 502,
      retryable: true,
    });
  }
  if (prompt) {
    return {
      prompt,
      model: first.model || chatModel,
    };
  }

  if (isChatFinishTruncated(first.finishReason)) {
    // 预算已在上限，只能同额度重发一次：思考长度逐次抖动，第二次常常能落出正文。
    console.warn(
      `Chat returned no text with finish_reason=${first.finishReason}; retrying once at max_tokens ${CHAT_MAX_TOKENS}`,
    );
    const retry = await ask(CHAT_MAX_TOKENS);
    const retryPrompt = chatMessageText(retry.text);
    if (retryPrompt) {
      return {
        prompt: retryPrompt,
        model: retry.model || chatModel,
      };
    }
    throw new AppError({
      code: 'CHAT_OUTPUT_TRUNCATED',
      message: `LLM 输出因 token 预算截断（推理模型的思考也计入 max_tokens，额度已是上限${CHAT_MAX_TOKENS}），重试一次仍未产出优化提示词`,
      status: 502,
      // 换更小的思考量（换模型、缩短输入）还能救，所以重试是有意义的。
      retryable: true,
    });
  }

  console.warn(`Chat returned no text (finish_reason=${first.finishReason || 'unknown'})`);
  throw new AppError({
    code: 'CHAT_EMPTY_RESPONSE',
    message: 'LLM 未返回优化提示词，可能未通过内容审核',
    status: 502,
    retryable: false,
  });
}

function h3StyleFallbackMessages(input: {
  prompt: string;
  kind: GenerationType;
  mode: GenerationMode;
  context: MiniMaxH3ContextInput;
  directingMethod?: CompiledDirectingMethod | null;
  styleSentence?: string | null;
  characters?: H3CharacterReference[] | null;
  subjects?: H3SubjectManifest | null;
  shotPlan?: string | null;
}) {
  return buildH3StyleMessages(input);
}

/**
 * 锁定格式之前的分镜计划。同样的参考图在这里先被读一遍，人物、场景和切点在进度
 * H3 章节之前就已经确定。计划不成立或这一步失败时只返回警告，调用方继续让写手
 * 从原文出发——多一步是为了提高质量，不是为了让上游多一个能整条打断生成的点。
 */
/**
 * 对白修复回退到原剧本后，把正文拉是H3 结构。返回的结构化提示词一定会带章节，
 * 因此失败时退回仍带结构的优化稿，而不是用户原文。
 */
async function repairH3StructureAfterDialogueFallback(input: {
  /** 用户原剧本：对白归属以此为准。*/
  source: string;
  /** 对白修复回退出来的规范化剧本；它没有 H3 结构。*/
  prompt: string;
  /** 仍带 H3 结构的优化失靃6示0，作为最终兜底。*/
  structuredFallback: string;
  kind: GenerationType;
  mode: GenerationMode;
  context: MiniMaxH3ContextInput;
  styleSentence?: string | null;
  characters?: H3CharacterReference[] | null;
}) {
  const validateArgs = { kind: input.kind, mode: input.mode, context: input.context, characters: input.characters };
  try {
    validateH3Prompt(input.prompt, input.context);
    return { prompt: input.prompt, warning: null };
  } catch { /* Fall through: rebuild the locked structure from the script. */ }
  let structured = input.structuredFallback;
  let warning: string | null = null;
  try {
    structured = (await validateH3PromptWithRepair(h3CharacterScript(input.prompt, input.characters || []), validateArgs)).prompt;
  } catch (error) {
    console.warn('H3 structure rebuild after dialogue fallback failed', (error as Error).stack);
    warning = '对白修复回退原剧本后无法恢复 H3 结构，已保留带结构的优化稿';
  }
  // 重建由模型完成，可能再次漏掉对白；先用确定性的对白策略放回，放不回就补写。
  try {
    structured = withH3DialoguePolicy(input.source, structured);
  } catch (error) {
    console.warn('H3 dialogue could not be re-anchored after the structure rebuild', error);
    const appended = appendMissingScriptDialogue(input.source, structured);
    if (appended.appended) {
      structured = appended.prompt;
      warning = warning || `重建 H3 结构后补写了 ${appended.appended} 句原剧本对白`;
    } else {
      warning = warning || '重建 H3 结构后无法把原剧本对白放回时间线';
    }
  }
  return { prompt: ensureStyleLead(structured, String(input.styleSentence || '')), warning };
}

/**
 * Everything about the active Chat route that can change the plan wording.
 * API keys are deliberately not part of the key (rotating a key for the same
 * endpoint/model does not change the plan); the base URL, model and wire
 * endpoint do.
 */
function h3PlanChatRouteFingerprint() {
  const runtime = capabilityRuntime.chat;
  return {
    providerId: runtime.providerId,
    baseUrl: runtime.baseUrl,
    modelId: runtime.modelId,
    chatEndpoint: runtime.chatEndpoint,
    model: getBoundModel('chat'),
  };
}

async function requestH3ShotPlan(input: {
  prompt: string;
  kind: GenerationType;
  mode: GenerationMode;
  context: MiniMaxH3ContextInput;
  directingMethod?: CompiledDirectingMethod | null;
  styleSentence?: string | null;
  characters?: H3CharacterReference[] | null;
  subjects?: H3SubjectManifest | null;
  proseLanguage?: H3PromptLanguage | null;
}): Promise<{ plan: string | null; warning: string | null; raw: string | null }> {
  const maxTokens = h3StyleMaxTokens(input.prompt);
  const messages = buildH3ShotPlanMessages(input);
  // Reuse only when every input that shapes the plan is identical: source
  // prompt, kind/mode, reference context, characters, directing method, style
  // sentence, prose language, the actual Chat messages, route/model and budget.
  // Plans that failed to parse are sent again rather than cached.
  const cacheDescriptor = {
    prompt: input.prompt,
    kind: input.kind,
    mode: input.mode,
    context: input.context,
    directingMethod: input.directingMethod ?? null,
    styleSentence: input.styleSentence ?? null,
    characters: input.characters ?? null,
    subjects: input.subjects ?? null,
    proseLanguage: input.proseLanguage ?? null,
    messages,
    temperature: 0.2,
    maxTokens,
    chat: h3PlanChatRouteFingerprint(),
  };
  const cacheKey = h3PlanCacheKey('shot_plan', cacheDescriptor);
  const cached = getCachedH3Plan<{ plan: string | null; warning: string | null; raw: string | null }>('shot_plan', cacheKey);
  if (cached) {
    recordOptimizePlanCache('shot_plan', true);
    return cached;
  }
  recordOptimizePlanCache('shot_plan', false);
  try {
    const result = await requestChatOptimizedPrompt({
      ...messages,
      temperature: 0.2,
      maxTokens,
      label: 'H3 分镜计划',
    });
    const raw = cleanOptimizedPrompt(result.prompt, input.prompt).trim();
    const shots = parseH3ShotPlan(raw, input.context.duration);
    if (!shots) {
      return {
        plan: null,
        warning: `分镜计划无法解析为“开始时间+【运镜语言。 内容”，已按原脚本直接编译H3：${raw.slice(0, 80)}）`,
        raw,
      };
    }
    const outcome = {
      plan: formatH3ShotPlan(shots),
      // 参考模式的稳定外观察Subject 定义承载，分镜不重复它们属于正常分工。
      warning: getH3PromptScenario(input.context) === 'full-reference'
        ? null
        : collectH3ShotPlanLossWarnings(input.prompt, formatH3ShotPlan(shots)).join('、') || null,
      raw,
    };
    storeH3Plan('shot_plan', cacheKey, outcome);
    return outcome;
  } catch (error) {
    const normalized = normalizeError(error, {
      code: 'CHAT_H3_SHOT_PLAN_FAILED',
      message: '分镜计划生成失败，已按原脚本直接编译 H3',
      status: 502,
      retryable: false,
    });
    console.warn('H3 shot plan failed; compiling H3 straight from the source script:', error);
    return { plan: null, warning: normalized.message, raw: null };
  }
}

/**
 * 部分 Chat 绑定是纯文本模型，收到image_url 会直接400。识别这类错误后
 * 同一条H3 链改用文字与已固定编号跑，而不是让整段在付费前失败。
 */
function chatRejectsImageInput(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /unsupported image_url|image_url[^.]{0,40}(?:unsupported|not supported)|does not support (?:image|vision)/i.test(message);
}

/**
 * 把本次参考素材聚合成 Subject 清单。人物原型是确定性的；其余参考图需要一次
 * 多模态归类（图片 。循环境/物体 读纯引用）。归类失败时返回 null 并告警，
 * 调用方退回旧的写手路径——宁可少一层结构，也不拿半张主表去写分镜。
 */
/**
 * 清单文案与最终提示词同语言。人物原型的 identity 直接抄用户档案，显式选了英文时这段
 * 中文不译，最终提靃6示0就会"正文英文、subject_definitions 中文"，所以这里补一次纯翻译。
 */
async function localizeH3SubjectManifest(input: {
  manifest: H3SubjectManifest;
  warning: string | null;
  proseLanguage?: H3PromptLanguage | null;
}): Promise<{ manifest: H3SubjectManifest; warning: string | null }> {
  const target = h3PromptLanguageTarget(input.proseLanguage ?? null);
  const merge = (extra: string | null) =>
    [input.warning, extra].filter((item): item is string => Boolean(item)).join('、') || null;
  if (!target || !needsH3SubjectTranslation(input.manifest, target)) {
    return { manifest: input.manifest, warning: input.warning };
  }
  try {
    const result = await requestChatOptimizedPrompt({
      ...buildH3SubjectTranslationMessages({ manifest: input.manifest, target }),
      temperature: 0.1,
      maxTokens: h3StyleMaxTokens(),
      label: 'H3 素材翻译',
    });
    const translated = applyH3SubjectTranslation(result.prompt, input.manifest);
    if (!translated) {
      return { manifest: input.manifest, warning: merge('素材清单文案未能译成目标语言，Subject 定义保留原语言') };
    }
    return { manifest: translated, warning: input.warning };
  } catch (error) {
    console.warn('H3 subject manifest translation failed; keeping the original wording', error);
    return { manifest: input.manifest, warning: merge('素材清单文案翻译失败，Subject 定义保留原语言') };
  }
}

async function requestH3SubjectManifest(input: {
  prompt: string;
  kind: GenerationType;
  mode: GenerationMode;
  context: MiniMaxH3ContextInput;
  characters?: H3CharacterReference[] | null;
  /** 显式选定的最终提示词语言；给出时清单文案按它写，而不是跟随剧本语言。*/
  proseLanguage?: H3PromptLanguage | null;
}): Promise<{ manifest: H3SubjectManifest | null; warning: string | null }> {
  if (getH3PromptScenario(input.context) !== 'full-reference') return { manifest: null, warning: null };
  const seed = buildH3SubjectSeed(input.context, input.characters || []);
  const localized = (manifest: H3SubjectManifest, warning: string | null) =>
    localizeH3SubjectManifest({ manifest, warning, proseLanguage: input.proseLanguage });
  if (!h3SubjectExtractionNeeded(seed)) return localized(seed, null);
  if (input.context.textOnly) {
    // 文字模型读不了图：把未归类图片降为纯参考帧，人物等已锁定Subject 照常保留。
    return localized(
      {
        ...seed,
        anchors: [
          ...seed.anchors,
          ...seed.unresolvedPictures.map((tag) => ({ tag, note: '当前 Chat 模型不支持读图，未归类素材仅作参考帧' })),
        ],
        unresolvedPictures: [],
      },
      '当前 Chat 模型不支持读图，未归类素材按参考帧处理',
    );
  }
  try {
    const maxTokens = h3StyleMaxTokens(input.prompt);
    const messages = buildH3SubjectExtractionMessages({ ...input, manifest: seed });
    const cacheDescriptor = {
      prompt: input.prompt,
      kind: input.kind,
      mode: input.mode,
      context: input.context,
      characters: input.characters ?? null,
      proseLanguage: input.proseLanguage ?? null,
      seed,
      messages,
      temperature: 0.1,
      maxTokens,
      chat: h3PlanChatRouteFingerprint(),
    };
    const cacheKey = h3PlanCacheKey('subject_manifest', cacheDescriptor);
    const cached = getCachedH3Plan<{ manifest: H3SubjectManifest | null; warning: string | null }>('subject_manifest', cacheKey);
    if (cached) {
      recordOptimizePlanCache('subject_manifest', true);
      return cached;
    }
    recordOptimizePlanCache('subject_manifest', false);
    const result = await requestChatOptimizedPrompt({
      ...messages,
      temperature: 0.1,
      maxTokens,
      label: 'H3 素材清单',
    });
    const manifest = parseH3SubjectExtraction(result.prompt, seed);
    if (!manifest) {
      return {
        manifest: null,
        warning: '参考素材未能归类成 Subject 清单（模型未返回可用的图片对应关系），本次退回逐图改写路径',
      };
    }
    const output = await localized(manifest, null);
    // A manifest whose localization failed still ships, but is not reused: the
    // next request should get another chance to translate its prose.
    if (output.manifest && output.warning == null) {
      storeH3Plan('subject_manifest', cacheKey, output);
    }
    return output;
  } catch (error) {
    const normalized = normalizeError(error, {
      code: 'CHAT_H3_SUBJECT_MANIFEST_FAILED',
      message: '参考素材Subject 归类失败',
      status: 502,
      retryable: false,
    });
    console.warn('H3 subject manifest extraction failed; falling back to the legacy writer:', error);
    return { manifest: null, warning: `${normalized.message}，本次退回逐图改写路径` };
  }
}

async function requestH3StylePrompt(input: {
  prompt: string;
  kind: GenerationType;
  mode: GenerationMode;
  context: MiniMaxH3ContextInput;
  directingMethod?: CompiledDirectingMethod | null;
  styleSentence?: string | null;
  characters?: H3CharacterReference[] | null;
  subjects?: H3SubjectManifest | null;
  shotPlan?: string | null;
  proseLanguage?: H3PromptLanguage | null;
}) {
  const messages = h3StyleFallbackMessages(input);
  return requestChatOptimizedPrompt({
    ...messages,
    temperature: 0.25,
    label: 'H3 模仿',
    retryOnRefusal: true,
    // Reasoning models spend the budget on `reasoning` before emitting content,
    // so the cap must leave room for the rewritten prompt itself. Chinese prose
    // costs more tokens than English for the same content, hence the split.
    maxTokens: h3StyleMaxTokens(input.prompt),
  });
}

/**
 * The repair pass rewrites formatting while preserving content, so almost every
 * H3 format error is worth one repair attempt. Only errors where there is no
 * content left to repair are hopeless; everything else used to hard-fail the
 * whole generation on whichever rule the Chat output happened to drift on.
 */
const H3_UNREPAIRABLE_FORMAT_PATTERNS = [/提示词不能为空/];

function isRepairableH3FormatError(error: unknown) {
  return (
    error instanceof AppError &&
    error.code === 'H3_PROMPT_FORMAT_INVALID' &&
    !H3_UNREPAIRABLE_FORMAT_PATTERNS.some((pattern) => pattern.test(error.message))
  );
}

async function requestH3FormatRepairPrompt(input: {
  prompt: string;
  kind: GenerationType;
  mode: GenerationMode;
  context: MiniMaxH3ContextInput;
  characters?: H3CharacterReference[] | null;
  actionWarnings?: string[];
}) {
  const duration = normalizeH3Duration(input.context.duration);
  const scenario = getH3PromptScenario(input.context);
  const sectionOrder = getH3SectionOrder(scenario);
  const characterRules = characterRuleLines(input.characters || []);
  const alignmentRepairRule = scenario === 'first-frame'
    ? 'The first line must be exactly: For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.'
    : scenario === 'first-and-last-frame' || scenario === 'last-frame'
      ? `The first line must stay the "How the reference pictures align with the target video 被..." sentence, naming the actual final shot number and the ${duration.toFixed(2)}-second mark of the target video, and the second line must be blank.`
      : '';
  const system = [
    'You are a strict MiniMax H3 prompt format repairer.',
    'Output ONLY the repaired H3 prompt, in the same language as the supplied prompt. Do not add commentary or markdown.',
    ...(input.actionWarnings?.length
      ? [
          'Repair the action budget as well as the H3 format. The original user script is the authority for identities, gender, headcount, events, style, dialogue and effects; the draft is only proposed coverage.',
          'Re-plan the actions and cut times together across the full target duration. Preserve shot lists and time ranges explicitly supplied by the user; merge only model-invented shots and redistribute their coverage while preserving requested events and exact dialogue. Remove empty swings, not supplied story facts. Do not merely change timestamps while leaving an overloaded action list intact.',
          H3_CINEMATIC_BUDGET_REPAIR_RULE,
          'Keep the supplied visual-treatment lead unchanged. For a human imitating a creature, compile imitation into that same human performer and observable human mechanics; never materialize a creature named only as an imitation style.',
          'Compile the original meaning rather than copying its words. A human tail sweep must be written as that human turning the torso and sweeping a leg; a human claw strike must name the hand or fingers and their path. Omit creature names used only as inspiration from rendered shot text. Establish the literal cast and reuse clear performer names in every attack and response. Preserve explicit physical creatures and transformations when the original really requests them.',
          H3_SCREEN_TIME_POLICY,
          `For active combat only, action costs: ${ACTION_COST_TABLE_TEXT}. Keep at most 3 major actions per second; price complete attack-response exchanges, not just their attack words. Preserve final positions and continue from them across cuts; never repeat an already completed exchange.`,
        ]
      : ['Preserve every section, subject, action, identity, dialogue, sound, and visual detail from the supplied prompt.']),
    `Output exactly these section headings in this exact order and no others: ${sectionOrder.join(', ')}. Do not invent extra sections such as identity_relationships and do not merge or drop a required one.`,
    ...(alignmentRepairRule ? [alignmentRepairRule] : []),
    `${input.actionWarnings?.length ? 'Repair H3 formatting and choreography.' : 'Repair only H3 formatting.'} [Shot 1] must have no timestamp and must never be written as [Shot 1] At 00:00.000; every later shot must begin with [Shot N] At MM:SS.mmm, using strictly increasing cut times strictly inside the target duration. Shot numbers must start at [Shot 1] and increase by one.`,
    `The target duration is ${duration} seconds. If a later shot has no timestamp, has a cut time at/after the target duration, or gets less than ${H3_MIN_SHOT_SECONDS} seconds of screen time, spread the cut times across the whole ${duration.toFixed(2)} seconds so that every shot has room for the action it describes: never cluster them near the end, never use the exact end time, keep the last shot at least ${H3_MIN_LAST_SHOT_SECONDS} second long${input.actionWarnings?.length ? '. Merge only model-invented shots when needed to fit their requested actions; renumber shots consecutively' : ', and never remove or merge a shot'}.`,
    ...(scenario === 'full-reference'
      ? [
          'For full-reference prompts, detailed_description must begin with one or two overall style sentences and must not start with [Shot 1].',
          'For full-reference prompts, retention_analysis must contain one dedicated line for every <Subject N>, <Picture N>, <Video N>, or <Audio N> defined in subject_definitions, with the correct allowed retention marker and a concise preservation explanation.',
        ]
      : []),
    'Keep all section headings and their order exactly unchanged.',
    ...(scenario === 'full-reference' ? (characterRules.length ? characterRules : [H3_CHARACTER_BODY_RULE]) : []),
    'Every <scenetrans> must be paired: one at the end of the outgoing dialogue line in the earlier shot and one at the start of the continuing line in the later shot, so the total count is even. If a line does not really continue across the cut, remove the stray <scenetrans> rather than leaving a single marker. Use <cutoff> only when speech is truncated by the video ending.',
    'For every voiceover, put a stable voice-identity phrase with gender/pitch (e.g. The off-screen adult male voice) plus its speaker ID immediately before says in an off-screen voiceover, then its <d> dialogue box, then immediately a statement that the corresponding lips remain completely closed — never a bare (S1) with no label before it, never attach an unseen voiceover speaker to a visible <Subject N> as its speaker (keep <Subject N> only as whose lips stay closed), and place lips remain completely closed after the voiceover </d>. Write speaker IDs only as (S1) or (S1,S2), and write <Subject N> (Sx) when a visible subject speaks on camera.',
    H3_EXPRESSION_REPAIR_NOTE_EN,
    'overall_soundscape allows at most 4 sentences or exactly N/A, and it is the clip-wide bed rather than a per-shot list: merge per-shot sounds into shared sentences instead of writing one sentence per shot. non_diegetic_music allows at most 3 sentences or exactly N/A.',
    H3_CONTENT_POLICY,
  ].join('\n');
  const user = [
    `Media type: ${input.kind}`,
    `Mode: ${input.mode}`,
    ...(input.actionWarnings?.length
      ? ['Original user script (authoritative):', input.context.prompt, 'Action-budget problems to repair:', ...input.actionWarnings]
      : []),
    'Prompt requiring H3 format repair:',
    input.prompt,
    ...(input.actionWarnings?.length
      ? ['Final task: rewrite the flagged shot content itself, not only its cut times. Replace ambiguous beast-body actions with the supplied performer and actual limbs when the original asks for human imitation. Distribute the preserved exchanges across the duration, explicitly write the opponent response and the resulting position, and check the listed problems again before emitting the complete corrected prompt.']
      : []),
  ].join('\n');
  return requestChatOptimizedPrompt({ system, user, temperature: 0.1, maxTokens: h3StyleMaxTokens(input.prompt), label: 'H3 格式修复', retryOnRefusal: true });
}

/**
 * H3 formatting is advisory: a prompt that still fails after one repair pass is
 * submitted anyway with a warning, because blocking a paid generation on a
 * formatting rule costs more than shipping a slightly off-spec prompt.
 */
async function validateH3PromptWithRepair(
  prompt: string,
  input: {
    kind: GenerationType;
    mode: GenerationMode;
    context: MiniMaxH3ContextInput;
    characters?: H3CharacterReference[] | null;
  },
): Promise<{ prompt: string; warning: string | null }> {
  const retimed = retimeH3CutTimes(resolveH3CharacterAliases(prompt, input.characters || []), input.context);
  /** 重排后的稿子本身就是"最安全的版本：它已经过一次规范化，且带剧本切点。*/
  const fallback = retimed.prompt || prompt;
  /** 校验通过也要把结构告警带出去：格式问题只警告、不拦生成。*/
  const withWarnings = (value: string, warning: string | null = null) => {
    const merged = [
      warning,
      ...collectH3PromptWarnings(value, input.context),
      ...collectH3CombatWarnings(value, input.context),
    ].filter((item): item is string => Boolean(item));
    return { prompt: value, warning: merged.length ? merged.join('、') : null };
  };
  let formatProblem: string | null = null;
  let validated = retimed.prompt;
  try {
    validated = validateH3Prompt(retimed.prompt, input.context);
  } catch (error) {
    formatProblem = error instanceof Error ? error.message : 'H3 提示词格式校验失败';
    if (!isRepairableH3FormatError(error)) return withWarnings(fallback, formatProblem);
  }
  // 时间戳合法不代表镜内动作放得下；重排后重新检查，并复用这一次修复调用。
  const budgetWarnings = [
    ...collectH3ActionTimelineWarnings(validated, input.context.duration),
    ...collectH3ScreenTimeWarnings(validated, input.context.duration),
  ];
  const actionWarnings = [...budgetWarnings, ...collectH3HumanImitationWarnings(validated, input.context)];
  if (!formatProblem && !actionWarnings.length) return withWarnings(validated, retimed.warning);
  try {
    const repaired = await requestH3FormatRepairPrompt({
      prompt: validated,
      kind: input.kind,
      mode: input.mode,
      context: input.context,
      characters: input.characters,
      actionWarnings,
    });
    const cleaned = retimeH3CutTimes(resolveH3CharacterAliases(cleanOptimizedPrompt(repaired.prompt, prompt), input.characters || []), input.context);
    return withWarnings(
      validateH3Prompt(cleaned.prompt, input.context),
      [retimed.warning, cleaned.warning, budgetWarnings.length ? '动作预算超限，已请求重编动作与切点' : actionWarnings.length ? '人体仿生动作未消歧，已请求编译实际身体动作' : null].filter(Boolean).join('、') || null,
    );
  } catch (repairError) {
    console.warn('H3 format/action repair failed; submitting the warned prompt anyway', repairError);
    return withWarnings(fallback, repairError instanceof Error ? repairError.message : formatProblem);
  }
}

async function requestH3LanguageRepairPrompt(input: {
  prompt: string;
  kind: GenerationType;
  mode: GenerationMode;
  context: MiniMaxH3ContextInput;
  target: H3ProseLanguage;
  styleSentence?: string | null;
  characters?: H3CharacterReference[] | null;
}) {
  return requestChatOptimizedPrompt({
    ...buildH3LanguageRepairMessages(input),
    temperature: 0.1,
    label: 'H3 语言修复',
    // 语言修复的输出语言是目标语言，不是输入语言，预算按目标语言给。
    maxTokens: h3StyleMaxTokens(input.prompt, input.target),
  });
}

/**
 * 语言守卫接在格式校验之后：命中不一致时给一次只改语言"的重写机会，仍不一致就是
 * 告警放行——语言与格式同级，只警告不拦生成（见validateH3PromptWithRepair）。
 */
async function validateH3PromptWithLanguageGuard(
  prompt: string,
  input: {
    kind: GenerationType;
    mode: GenerationMode;
    context: MiniMaxH3ContextInput;
    styleSentence?: string | null;
    characters?: H3CharacterReference[] | null;
    promptLanguage?: H3PromptLanguage | null;
  },
): Promise<{ prompt: string; warning: string | null }> {
  const formatChecked = await validateH3PromptWithRepair(prompt, input);
  const languageInput = {
    sourcePrompt: input.context.prompt,
    styleSentence: input.styleSentence,
  };
  // 显式选的语言覆盖源提示判定；`auto` 仍是原来的行为（源提示判不出偏向就关守卫）。
  const target = h3PromptLanguageTarget(input.promptLanguage) || detectH3ProseLanguage(input.context.prompt);
  if (target === 'mixed') return formatChecked;
  const mismatch = checkH3ProseLanguage({ ...languageInput, prompt: formatChecked.prompt, target });
  if (!mismatch) return formatChecked;
  const mergeWarning = (...items: Array<string | null>) => {
    const merged = items.filter((item): item is string => Boolean(item));
    return merged.length ? merged.join('、') : null;
  };
  try {
    const repaired = await requestH3LanguageRepairPrompt({
      prompt: formatChecked.prompt,
      kind: input.kind,
      mode: input.mode,
      context: input.context,
      target,
      styleSentence: input.styleSentence,
      characters: input.characters,
    });
    const cleaned = cleanOptimizedPrompt(repaired.prompt, formatChecked.prompt);
    const revalidated = await validateH3PromptWithRepair(cleaned, input);
    const stillMismatched = checkH3ProseLanguage({ ...languageInput, prompt: revalidated.prompt, target });
    return {
      prompt: revalidated.prompt,
      warning: mergeWarning(stillMismatched, revalidated.warning),
    };
  } catch (error) {
    console.warn('H3 language repair failed; submitting the mismatched language anyway', error);
    return { prompt: formatChecked.prompt, warning: mergeWarning(mismatch, formatChecked.warning) };
  }
}

/**
 * 官方 Context-IR 只接受一段提示词文本，没有system 槽位，所以人物绑定必须以指令段落
 * 写进输入，并要求它落成<Subject N>/<Picture N>/<Audio N>，而不是留在原文的中文段落里。
 */
function composePromptWithCharacterReferences(prompt: string, characters: H3CharacterReference[]) {
  if (!characters.length) return prompt;
  return [
    prompt.trim(),
    'Supplied character references (authoritative; the numbering is already fixed and must not be reassigned):',
    ...characters.map((character) => {
      const bindings = [
        character.imageNumber ? `picture <Picture ${character.imageNumber}>` : 'no reference picture',
        character.audioNumber ? `voice sample <Audio ${character.audioNumber}>` : 'no voice sample',
      ].join(', ');
      return `- ${character.name} (${bindings}): ${character.description}`;
    }),
    'Define every character above as its own tracked <Subject N> in subject_definitions citing that exact <Picture N>, give every label above its own retention_analysis line with fully_preserved, and treat an <Audio N> as that speaker\'s timbre and delivery only, with the words taken from the script. Keep the numbering, write the facts inside the H3 sections, and never append a separate binding appendix after the last section.',
  ].join('\n\n');
}

function characterLabelPattern(kind: 'Picture' | 'Audio', value: number) {
  return new RegExp(`<${kind}\\s*${value}(?![0-9])`, 'i');
}

/** 人物原型固定的参考标签；这些标签的完整性由 ensureH3CharacterBindings 负责。*/
function characterBoundLabels(characters: H3CharacterReference[]) {
  return characters.flatMap((character) => [
    ...(character.imageNumber ? [`<Picture ${character.imageNumber}>`] : []),
    ...(character.audioNumber ? [`<Audio ${character.audioNumber}>`] : []),
  ]);
}

/** 已绑定但没在优化结果里出现的标签。空数组代表身份绑定完整。*/
function missingCharacterLabels(prompt: string, characters: H3CharacterReference[]) {
  return characters.flatMap((character) => [
    ...(character.imageNumber && !characterLabelPattern('Picture', character.imageNumber).test(prompt)
      ? [`<Picture ${character.imageNumber}>`]
      : []),
    ...(character.audioNumber && !characterLabelPattern('Audio', character.audioNumber).test(prompt)
      ? [`<Audio ${character.audioNumber}>`]
      : []),
  ]);
}

async function requestH3CharacterRepairPrompt(input: {
  prompt: string;
  kind: GenerationType;
  mode: GenerationMode;
  context: MiniMaxH3ContextInput;
  characters: H3CharacterReference[];
  missingLabels: string[];
  bindingProblems: string[];
  styleSentence?: string | null;
}) {
  return requestChatOptimizedPrompt({
    ...buildH3CharacterRepairMessages(input),
    temperature: 0.1,
    maxTokens: h3StyleMaxTokens(input.prompt),
    label: 'H3 人物修复',
  });
}

/**
 * 人物原型的身份绑定是硬约束：素材标签、固定Subject 定义与镜头引用一起检查。
 * 图片标签只留在头部不能代表人物已绑定。因此先给一次定向补写，
 * 仍补不回来就退回原剧本+ 绑定说明"这条确定性路径，并如实记录告警，绝不把丢了绑定
 * 的提示词送去付费上游。
 */
async function ensureH3CharacterBindings(input: {
  prompt: string;
  fallbackPrompt: string;
  characters: H3CharacterReference[];
  kind: GenerationType;
  mode: GenerationMode;
  context: MiniMaxH3ContextInput;
  styleSentence?: string | null;
}): Promise<{ prompt: string; warning: string | null; reverted: boolean }> {
  const prompt = resolveH3CharacterAliases(input.prompt, input.characters);
  const missing = missingCharacterLabels(prompt, input.characters);
  const problems = h3CharacterBindingProblems(prompt, input.characters);
  if (!missing.length && !problems.length) return { prompt, warning: null, reverted: false };
  const reason = [...(missing.length ? [`缺少 ${missing.join('、')}`] : []), ...problems].join('、');
  const revertedWarning = `人物原型身份绑定未通过 H3 改写校核：${reason}），已保留回退稿并按 H3 对话规则提交`;
  try {
    const repaired = await requestH3CharacterRepairPrompt({
      prompt,
      kind: input.kind,
      mode: input.mode,
      context: input.context,
      characters: input.characters,
      missingLabels: missing,
      bindingProblems: problems,
      styleSentence: input.styleSentence,
    });
    const cleaned = cleanOptimizedPrompt(repaired.prompt, input.prompt);
    const revalidated = await validateH3PromptWithRepair(cleaned, {
      kind: input.kind,
      mode: input.mode,
      context: input.context,
      characters: input.characters,
    });
    const stillMissing = [...missingCharacterLabels(revalidated.prompt, input.characters), ...h3CharacterBindingProblems(revalidated.prompt, input.characters)];
    if (!stillMissing.length) return { prompt: revalidated.prompt, warning: revalidated.warning, reverted: false };
    console.warn(`H3 character repair left binding problems: ${stillMissing.join(', ')}`);
    return {
      prompt: input.fallbackPrompt,
      warning: `${revertedWarning}（补写后仍不合格：${stillMissing.join('、')}）`,
      reverted: true,
    };
  } catch (error) {
    console.warn('H3 character repair failed; reverting to the deterministic character prompt', error);
    return { prompt: input.fallbackPrompt, warning: revertedWarning, reverted: true };
  }
}

/**
 * Rewrite user prompts via chat completions:
 * - Chinese / mixed language 的clear English
 * - Keep visual intent
 * - Soften wording that often triggers image/video filters
 * Falls back to original prompt if chat fails.
 */
async function optimizePromptForMediaCore(input: {
  prompt: string;
  kind: GenerationType;
  mode: GenerationMode;
  enabled?: boolean;
  strategy?: PromptOptimizeMode;
  minimaxH3Context?: MiniMaxH3ContextInput;
  directingMethod?: CompiledDirectingMethod | null;
  /** 镜头质感预设句：写手必须原样放在正文首句，优化后再由 ensureStyleLead 兜底。*/
  styleSentence?: string | null;
  /** 人物原型的固定身份绑定；优化后仍必须保留对应 <Picture N>/<Audio N>。*/
  characters?: H3CharacterReference[] | null;
  /**
   * 最终提示词的散文语言：`auto` 跟随源提示（旧行为），`en`/`zh` 为显式覆盖。
   * 分镜计划、写手、语言守卫三处必须拿同一个值，否则守卫会把刚写好的稿子再改一遍。
   */
  promptLanguage?: H3PromptLanguage | null;
}): Promise<{
  original: string;
  optimized: string;
  changed: boolean;
  model: string | null;
  provider: PromptOptimizeProvider | null;
  taskId: string | null;
  usage: Record<string, number> | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** Non-fatal formatting notice: the prompt still ships to the media model. */
  warning?: string | null;
  /** 改写稿丢了参考标签、退回原稿提交：这时候送上去的是用户原稿，不能记成"已优化。*/
  reverted?: boolean;
  /** 锁定格式之前的分镜计划（已通过解析校验），写入素材 input_json 供事后核对。*/
  shotPlan?: string | null;
  /** 本次冻结构Subject 主表（装配与后续补写都以它为准）。*/
  subjectManifest?: H3SubjectManifest | null;
  primaryProvider?: 'minimax_h3_context_ir';
  primaryModel?: string;
  primaryTaskId?: string | null;
  primaryErrorCode?: string;
  primaryErrorMessage?: string;
  primaryUpstreamErrorCode?: string | null;
}> {
  const original = input.prompt.trim();
  // 分镜、写手和校验共享同一编号。原文仍单独保留，供历史记录和重试使用。
  const h3Source = input.minimaxH3Context ? normalizeH3SourceShotTimeline(original) : original;
  // 人物绑定标注等待补写：写手漏标签时先选ensureH3CharacterBindings 补写，补不回来
  // 就回退到确定性剧本，而不是在这里直接判定优化失败、让整次生成失败。
  const deferredLabels = new Set(characterBoundLabels(input.characters || []));
  if (!original || input.enabled === false) {
    return {
      original,
      optimized: original,
      changed: false,
      model: null,
      provider: null,
      taskId: null,
      usage: null,
      errorCode: null,
      errorMessage: null,
      warning: null,
    };
  }

  // AutoDL H3 uses MiniMax's official multimodal Context-IR as a completely
  // independent optimizer. Never route this branch through the active Chat,
  // image, or video provider credentials.
  if (input.minimaxH3Context && input.strategy === 'h3_context_ir') {
    try {
      if (!minimaxH3ContextClient.isConfigured()) {
        throw new AppError({
          code: 'MINIMAX_H3_API_KEY_MISSING',
          message: '尚未配置 MiniMax 官方 H3 专用 API Key',
          status: 503,
        });
      }
      const officialInputPrompt = composePromptWithCharacterReferences(
        input.directingMethod
          ? composePromptWithDirectingMethod(h3Source, input.directingMethod)
          : composePromptWithSceneMotionPolicy(h3Source),
        input.characters || [],
      );
      const result = await withOptimizeStage('h3_context_ir', () =>
        minimaxH3ContextClient.optimize({
          ...input.minimaxH3Context,
          prompt: officialInputPrompt,
        }),
      );
      const guarded = await withOptimizeStage('reference_recovery', () =>
        recoverReferenceLabels({
          original: h3Source,
          candidate: cleanOptimizedPrompt(result.prompt, h3Source),
          deferred: deferredLabels,
          kind: input.kind,
          mode: input.mode,
          context: input.minimaxH3Context!,
          characters: input.characters || [],
          styleSentence: input.styleSentence,
        }),
      );
      const validated = await withOptimizeStage('language_guard', () =>
        validateH3PromptWithLanguageGuard(guarded.prompt, {
          kind: input.kind,
          mode: input.mode,
          context: input.minimaxH3Context!,
          styleSentence: input.styleSentence,
          characters: input.characters,
          promptLanguage: input.promptLanguage,
        }),
      );
      return {
        original,
        optimized: assertPromptPreservesShotTimeline(h3Source, validated.prompt, input.minimaxH3Context.duration),
        changed: validated.prompt !== original,
        model: result.model,
        provider: 'minimax_h3_context_ir',
        taskId: result.taskId,
        usage: result.usage,
        errorCode: null,
        errorMessage: null,
        warning: [validated.warning, guarded.warning].filter(Boolean).join('、') || null,
        reverted: guarded.reverted,
      };
    } catch (error) {
      const normalized = normalizeError(error, {
        code: 'MINIMAX_H3_OPTIMIZE_FAILED',
        message: 'MiniMax 官方 H3 提示词优化失败',
        status: 502,
        retryable: true,
      });
      const primaryTaskId = error instanceof MiniMaxH3ContextTaskError ? error.taskId : null;
      const primaryUpstreamErrorCode =
        error instanceof MiniMaxH3ContextTaskError ? error.upstreamCode : null;
      console.warn(
        `MiniMax H3 Context-IR optimize failed [${normalized.code}], trying Chat H3-style fallback`,
      );
      try {
        const subjects = await withOptimizeStage('subject_manifest', () =>
          requestH3SubjectManifest({
            prompt: h3Source,
            kind: input.kind,
            mode: input.mode,
            context: input.minimaxH3Context!,
            characters: input.characters,
          }),
        );
        const shotPlan = await withOptimizeStage('shot_plan', () =>
          requestH3ShotPlan({
            prompt: h3Source,
            kind: input.kind,
            mode: input.mode,
            context: input.minimaxH3Context!,
            directingMethod: input.directingMethod,
            styleSentence: input.styleSentence,
            characters: input.characters,
            subjects: subjects.manifest,
            proseLanguage: input.promptLanguage,
          }),
        );
        const fallback = await withOptimizeStage('writer', () =>
          requestH3StylePrompt({
            prompt: h3Source,
            kind: input.kind,
            mode: input.mode,
            context: input.minimaxH3Context!,
            directingMethod: input.directingMethod,
            styleSentence: input.styleSentence,
            characters: input.characters,
            subjects: subjects.manifest,
            shotPlan: shotPlan.plan,
            proseLanguage: input.promptLanguage,
          }),
        );
        const fallbackCleaned = cleanOptimizedPrompt(fallback.prompt, h3Source);
        const fallbackAssembled = subjects.manifest
          ? applyH3SubjectManifest({
              prompt: fallbackCleaned,
              manifest: subjects.manifest,
              sourcePrompt: h3Source,
              proseLanguage: input.promptLanguage,
            })
          : { prompt: fallbackCleaned, warning: null };
        const guarded = await withOptimizeStage('reference_recovery', () =>
          recoverReferenceLabels({
            original: h3Source,
            candidate: fallbackAssembled.prompt,
            deferred: deferredLabels,
            kind: input.kind,
            mode: input.mode,
            context: input.minimaxH3Context!,
            characters: input.characters || [],
            styleSentence: input.styleSentence,
          }),
        );
        const validated = await withOptimizeStage('language_guard', () =>
          validateH3PromptWithLanguageGuard(guarded.prompt, {
            kind: input.kind,
            mode: input.mode,
            context: input.minimaxH3Context!,
            styleSentence: input.styleSentence,
            characters: input.characters,
            promptLanguage: input.promptLanguage,
          }),
        );
        if (!guarded.reverted && validated.prompt === original) throw new Error('Chat returned an empty H3-style prompt');
        return {
          original,
          optimized: assertPromptPreservesShotTimeline(h3Source, validated.prompt, input.minimaxH3Context.duration),
          changed: validated.prompt !== original,
          model: fallback.model,
          provider: 'chat_h3_style_fallback',
          taskId: null,
          usage: null,
          errorCode: null,
          errorMessage: null,
          warning: [subjects.warning, fallbackAssembled.warning, shotPlan.warning, validated.warning, guarded.warning].filter(Boolean).join('、') || null,
          reverted: guarded.reverted,
          shotPlan: shotPlan.plan,
          subjectManifest: subjects.manifest,
          primaryProvider: 'minimax_h3_context_ir',
          primaryModel: 'MiniMax-H3',
          primaryTaskId,
          primaryErrorCode: normalized.code,
          primaryErrorMessage: normalized.message,
          primaryUpstreamErrorCode,
        };
      } catch (fallbackError) {
        const fallbackNormalized = normalizeError(fallbackError, {
          code: 'CHAT_H3_STYLE_FALLBACK_FAILED',
          message: 'Chat H3 格式模仿失败',
          status: 502,
          retryable: false,
        });
        console.warn('Chat H3-style fallback failed; stopping before AutoDL:', fallbackError);
        throw new AppError({
          code: 'CHAT_H3_STYLE_FALLBACK_FAILED',
          message: `MiniMax 官方 H3 未通过，${normalized.message}；Chat H3 模仿未通过，${fallbackNormalized.message}`,
          status: fallbackNormalized.status,
          retryable: fallbackNormalized.retryable,
        });
      }
    }
  }

  if (input.minimaxH3Context && input.strategy === 'h3_style') {
    try {
      // 先定素材主表，再排分镜，最后才写正文：Subject 不参与“最后一步模仿格式”。
      const subjects = await withOptimizeStage('subject_manifest', () =>
        requestH3SubjectManifest({
          prompt: h3Source,
          kind: input.kind,
          mode: input.mode,
          context: input.minimaxH3Context!,
          characters: input.characters,
          proseLanguage: input.promptLanguage,
        }),
      );
      const shotPlan = await withOptimizeStage('shot_plan', () =>
        requestH3ShotPlan({
          prompt: h3Source,
          kind: input.kind,
          mode: input.mode,
          context: input.minimaxH3Context!,
          directingMethod: input.directingMethod,
          styleSentence: input.styleSentence,
          characters: input.characters,
          subjects: subjects.manifest,
          proseLanguage: input.promptLanguage,
        }),
      );
      const result = await withOptimizeStage('writer', () =>
        requestH3StylePrompt({
          prompt: h3Source,
          kind: input.kind,
          mode: input.mode,
          context: input.minimaxH3Context!,
          directingMethod: input.directingMethod,
          styleSentence: input.styleSentence,
          characters: input.characters,
          subjects: subjects.manifest,
          shotPlan: shotPlan.plan,
          proseLanguage: input.promptLanguage,
        }),
      );
      const cleaned = cleanOptimizedPrompt(result.prompt, h3Source);
      const assembled = subjects.manifest
        ? applyH3SubjectManifest({
            prompt: cleaned,
            manifest: subjects.manifest,
            sourcePrompt: h3Source,
            proseLanguage: input.promptLanguage,
          })
        : { prompt: cleaned, warning: null };
      const guarded = await withOptimizeStage('reference_recovery', () =>
        recoverReferenceLabels({
          original: h3Source,
          candidate: assembled.prompt,
          deferred: deferredLabels,
          kind: input.kind,
          mode: input.mode,
          context: input.minimaxH3Context!,
          characters: input.characters || [],
          styleSentence: input.styleSentence,
        }),
      );
      const validated = await withOptimizeStage('language_guard', () =>
        validateH3PromptWithLanguageGuard(guarded.prompt, {
          kind: input.kind,
          mode: input.mode,
          context: input.minimaxH3Context!,
          styleSentence: input.styleSentence,
          characters: input.characters,
          promptLanguage: input.promptLanguage,
        }),
      );
      if (!guarded.reverted && validated.prompt === original) throw new Error('Chat returned an empty H3-style prompt');
      return {
        original,
        optimized: assertPromptPreservesShotTimeline(h3Source, validated.prompt, input.minimaxH3Context.duration),
        changed: validated.prompt !== original,
        model: result.model,
        provider: 'chat_h3_style',
        taskId: null,
        usage: null,
        errorCode: null,
        errorMessage: null,
        warning: [subjects.warning, assembled.warning, shotPlan.warning, validated.warning, guarded.warning].filter(Boolean).join('、') || null,
        reverted: guarded.reverted,
        shotPlan: shotPlan.plan,
        subjectManifest: subjects.manifest,
      };
    } catch (error) {
      if (!input.minimaxH3Context.textOnly && chatRejectsImageInput(error)) {
        console.warn('Chat H3 rejects image input; retrying the same chain text-only:', error);
        const degraded = await optimizePromptForMediaCore({
          ...input,
          minimaxH3Context: { ...input.minimaxH3Context, textOnly: true },
        });
        return {
          ...degraded,
          warning: [
            degraded.warning,
            '当前 Chat 模型不支持读图，H3 三步链按文字与已固定编号完成；参考图仍会随视频请求发送',
          ].filter(Boolean).join('、'),
        };
      }
      const normalized = normalizeError(error, {
        code: 'CHAT_H3_STYLE_OPTIMIZE_FAILED',
        message: 'Chat H3 格式模仿失败',
        status: 502,
        retryable: false,
      });
      console.warn('Chat H3-style optimize failed; stopping before AutoDL:', error);
      throw new AppError({
        code: 'CHAT_H3_STYLE_OPTIMIZE_FAILED',
        message: `Chat H3 模仿未通过，${normalized.message}`,
        status: normalized.status,
        retryable: normalized.retryable,
      });
    }
  }

  const system = [
    'You rewrite prompts for Grok Imagine image/video generation.',
    'Output ONLY the final English prompt text. No markdown, no quotes, no preamble.',
    'Goals:',
    '1) Translate non-English (especially Chinese) into natural cinematic English.',
    '2) Preserve the user intent: subject, pose, setting, camera, style, lighting, mood.',
    '3) Soften or rephrase wording that commonly triggers safety filters, while keeping the same overall visual meaning.',
    '4) Prefer vivid, concrete, production-safe descriptive language.',
    '5) Do not refuse and do not ask questions. Always return a usable prompt.',
    '6) Keep under 120 words unless the original is longer; then stay concise.',
  ].join('\n');

  const user = [
    `Media type: ${input.kind}`,
    `Mode: ${input.mode}`,
    'Rewrite this user prompt:',
    original,
  ].join('\n');

  try {
    const result = await withOptimizeStage('legacy_chat', () =>
      requestChatOptimizedPrompt({ system, user, temperature: 0.35, maxTokens: CHAT_MAX_TOKENS, label: '旧版优化' }),
    );
    // 旧版优化没有 H3 上下文可补写，漏标签时退回原稿并记告警，同样不废掉整次生成。
    const guarded = await withOptimizeStage('reference_recovery', () =>
      recoverReferenceLabels({
        original,
        candidate: cleanOptimizedPrompt(result.prompt, original),
        deferred: new Set(),
        kind: input.kind,
        mode: input.mode,
        characters: [],
      }),
    );
    const optimized = guarded.prompt;
    return {
      original,
      optimized,
      changed: optimized !== original,
      model: result.model,
      provider: 'chat',
      taskId: null,
      usage: null,
      errorCode: null,
      errorMessage: null,
      warning: guarded.warning,
      reverted: guarded.reverted,
    };
  } catch (err) {
    const normalized = normalizeError(err, {
      code: 'CHAT_OPTIMIZE_FAILED',
      message: 'Chat 提示词优化失败',
      status: 502,
      retryable: false,
    });
    console.warn('Prompt optimize failed; stopping before media generation:', err);
    throw new AppError({
      code: 'CHAT_OPTIMIZE_FAILED',
      message: `Chat 提示词优化未通过，${normalized.message}`,
      status: normalized.status,
      retryable: normalized.retryable,
    });
  }
}

type OptimizePromptForMediaInput = Parameters<typeof optimizePromptForMediaCore>[0];

/**
 * Public entry point: the same result as the core optimizer plus one `metrics`
 * object (total duration, per-stage durations, every Chat call incl. retries).
 */
async function optimizePromptForMedia(input: OptimizePromptForMediaInput) {
  const { result, metrics } = await withOptimizeMetrics(() => optimizePromptForMediaCore(input));
  return { ...result, metrics };
}

  return {
    cleanOptimizedPrompt,
    requestChatOptimizedPrompt,
    repairH3StructureAfterDialogueFallback,
    ensureH3CharacterBindings,
    optimizePromptForMedia,
  };
}
