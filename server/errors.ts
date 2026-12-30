export interface PublicError {
  code: string;
  message: string;
  retryable: boolean;
  status: number;
}

export class AppError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status: number;
  /** Machine-readable diagnosis the caller may persist (e.g. into generation meta). */
  readonly details?: Record<string, unknown>;

  constructor(input: {
    code: string;
    message: string;
    retryable?: boolean;
    status?: number;
    details?: Record<string, unknown>;
  }) {
    super(input.message);
    this.name = 'AppError';
    this.code = input.code;
    this.retryable = input.retryable ?? false;
    this.status = input.status ?? 500;
    this.details = input.details;
  }
}

const HTML_PATTERN = /<!doctype\s+html|<html[\s>]|<body[\s>]|<script[\s>]/i;

export function safeStoredMessage(message?: string | null, fallback = '任务失败，请稍后重试') {
  const text = (message || '').trim();
  if (!text) return fallback;
  if (HTML_PATTERN.test(text)) {
    const status = text.match(/(?:xAI API|status|error code)\s*(\d{3})/i)?.[1];
    return status ? `上游服务暂时不可用（${status}），请稍后重试` : fallback;
  }
  return text.length > 360 ? `${text.slice(0, 357)}...` : text;
}

export function normalizeError(
  error: unknown,
  fallback: { code: string; message: string; status?: number; retryable?: boolean },
): PublicError {
  if (error instanceof AppError) {
    return {
      code: error.code,
      message: safeStoredMessage(error.message, fallback.message),
      retryable: error.retryable,
      status: error.status,
    };
  }

  return {
    code: fallback.code,
    message: safeStoredMessage(error instanceof Error ? error.message : '', fallback.message),
    retryable: fallback.retryable ?? false,
    status: fallback.status ?? 500,
  };
}

export function errorPayload(error: PublicError) {
  return {
    error: {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    },
    error_code: error.code,
    error_message: error.message,
    retryable: error.retryable,
  };
}
