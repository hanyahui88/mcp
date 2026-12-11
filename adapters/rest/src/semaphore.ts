import { ConnectorError } from "./errors.js";

/** 进程内并发闸门；等待队列有上限，避免高峰期无限堆积请求。 */
export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly limit: number,
    private readonly maxQueue: number
  ) {
    if (!Number.isInteger(limit) || limit < 1 ||
        !Number.isInteger(maxQueue) || maxQueue < 0) {
      throw new Error("Invalid Connector concurrency configuration");
    }
  }

  async acquire(): Promise<() => void> {
    if (this.active >= this.limit) {
      if (this.waiters.length >= this.maxQueue) {
        throw new ConnectorError("CONCURRENCY_LIMIT", "Connector concurrency limit reached");
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    } else {
      this.active += 1;
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next();
      else this.active -= 1;
    };
  }
}

/** 基于 TenantContext.tenantId 的进程内令牌桶；多实例全局限流由后续 Redis Adapter 接管。 */
export class TenantRateLimiter {
  private readonly buckets = new Map<string, { tokens: number; updatedAt: number }>();

  constructor(
    private readonly requestsPerMinute: number,
    private readonly now: () => number = Date.now
  ) {
    if (!Number.isInteger(requestsPerMinute) || requestsPerMinute < 1) {
      throw new Error("Invalid Connector rate limit configuration");
    }
  }

  consume(tenantId: string): void {
    const current = this.now();
    const capacity = this.requestsPerMinute;
    const refillPerMs = capacity / 60_000;
    const bucket = this.buckets.get(tenantId) ?? { tokens: capacity, updatedAt: current };
    bucket.tokens = Math.min(capacity, bucket.tokens + Math.max(0, current - bucket.updatedAt) * refillPerMs);
    bucket.updatedAt = current;

    if (bucket.tokens < 1) {
      this.buckets.set(tenantId, bucket);
      const retryAfterMs = Math.ceil((1 - bucket.tokens) / refillPerMs);
      throw new ConnectorError("RATE_LIMITED", "Connector tenant rate limit reached", retryAfterMs);
    }
    bucket.tokens -= 1;
    this.buckets.set(tenantId, bucket);

    // 限制长期运行实例中的租户桶内存增长。
    if (this.buckets.size > 10_000) {
      for (const [key, value] of this.buckets) {
        if (current - value.updatedAt > 3_600_000) this.buckets.delete(key);
      }
    }
  }
}
