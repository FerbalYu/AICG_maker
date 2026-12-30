/**
 * Chat 输出预算（`max_tokens` / `max_output_tokens`）。
 *
 * 推理模型（deepseek-v4*、deepseek-flash 等）把隐藏思考计进同一个额度：一次
 * 「人物原型·视频」调用实测 4,000 的预算里 3,899 tok 花在思考上，正文只写出 165 字
 * 就被 `finish_reason=length` 掐断，前端只能报「模型没有返回可解析的 JSON」。
 * 预算是硬失败源，而思考长度不可控，所以所有 Chat 调用统一放到上游上限，不再按
 * 语言、场景或单次请求的体量去猜额度——预算不再是失败原因。
 */
export const CHAT_MAX_TOKENS = 65535;
