/** 通用重试退避；调用方必须保证操作幂等，并同时设置最大尝试次数。 */
export interface RetryDelayOptions {
  readonly baseMs?: number;
  readonly maxMs?: number;
  /** 测试注入；默认 Math.random，用于 ±20% 抖动。 */
  readonly random?: () => number;
}

/**
 * 指数退避 + 抖动：base * 2^(attempt-1)，上限 maxMs，抖动范围 ±20%。
 * 最早 250ms，避免瞬时重试风暴。
 */
export function nextRetryDelay(attempts: number, options: RetryDelayOptions = {}): number {
  const baseMs = options.baseMs ?? 1000;
  const maxMs = options.maxMs ?? 300_000;
  const random = options.random ?? Math.random;
  const safeAttempts = Math.max(1, Math.floor(attempts));
  const base = Math.min(maxMs, baseMs * 2 ** Math.min(safeAttempts - 1, 20));
  const jitter = 0.8 + random() * 0.4;
  return Math.max(250, Math.round(base * jitter));
}