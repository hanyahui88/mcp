import type { OutboxDispatchRepository } from "@mcp/database";
import type { QueuePublisher } from "@mcp/queue";
import { logger } from "@mcp/observability";

type OutboxRepositoryPort = Pick<OutboxDispatchRepository,
  "listReadyTenantIds" | "listReadyForTenant" | "claim" | "markPublished" | "markFailed" | "markDead">;
export type OutboxDispatchEvent =
  Awaited<ReturnType<OutboxDispatchRepository["listReadyForTenant"]>>[number];

export interface OutboxDispatchStats {
  readonly published: number;
  readonly failed: number;
  readonly dead: number;
  readonly skipped: number;
}
export interface OutboxDispatcherOptions {
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly maxAttempts?: number;
  readonly leaseMs?: number;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
  /** 将 queued 任务的 Outbox 死信同步终结，避免任务永久停留在 queued。 */
  readonly onDeadEvent?: (event: OutboxDispatchEvent) => Promise<void>;
}

/**
 * PostgreSQL Outbox 是投递事实来源；BullMQ 只做调度。事件以 eventId 作为 jobId，
 * 进程在发布后、确认前崩溃时可安全重投。processing 租约过期后允许其他实例认领。
 */
export class OutboxDispatcher {
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly leaseMs: number;
  private readonly now: () => Date;
  private readonly onError: (error: unknown) => void;
  private readonly onDeadEvent?: (event: OutboxDispatchEvent) => Promise<void>;
  private stopped = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | undefined;

  constructor(
    private readonly repository: OutboxRepositoryPort,
    private readonly publisher: QueuePublisher,
    options: OutboxDispatcherOptions = {}
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.batchSize = options.batchSize ?? 100;
    this.maxAttempts = options.maxAttempts ?? 10;
    this.leaseMs = options.leaseMs ?? 60_000;
    this.now = options.now ?? (() => new Date());
    this.onError = options.onError ?? ((error) => logger.error("outbox dispatch failed", {
      errorName: error instanceof Error ? error.name : "unknown"
    }));
    this.onDeadEvent = options.onDeadEvent;
    if (!Number.isInteger(this.pollIntervalMs) || this.pollIntervalMs < 100 ||
        !Number.isInteger(this.batchSize) || this.batchSize < 1 || this.batchSize > 500 ||
        !Number.isInteger(this.maxAttempts) || this.maxAttempts < 1 ||
        !Number.isInteger(this.leaseMs) || this.leaseMs < 5_000) {
      throw new Error("Outbox dispatcher options are invalid");
    }
  }

  start(): void {
    if (!this.stopped) throw new Error("Outbox dispatcher already started");
    this.stopped = false;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  async dispatchOnce(): Promise<OutboxDispatchStats> {
    const now = this.now();
    const staleBefore = new Date(now.getTime() - this.leaseMs);
    const tenants = await this.repository.listReadyTenantIds(now, staleBefore, this.batchSize);
    const stats = { published: 0, failed: 0, dead: 0, skipped: 0 };
    let remaining = this.batchSize;
    for (const { tenantId } of tenants) {
      if (remaining <= 0) break;
      const events = await this.repository.listReadyForTenant(tenantId, now, staleBefore, remaining);
      for (const event of events) {
        if (remaining <= 0) break;
        remaining -= 1;
        const [claim] = await this.repository.claim(event.id, tenantId, now, staleBefore);
        if (!claim) {
          stats.skipped += 1;
          continue;
        }
        // 租约过期后再次认领也计入尝试次数；反复崩溃不能绕过死信上限。
        if (event.attempts >= this.maxAttempts) {
          await this.markDeadOrRetry(event, "outbox dispatch retry limit reached", stats);
          continue;
        }
        if (event.eventType === "task.cancelled") {
          await this.repository.markPublished(event.id, tenantId, now);
          stats.published += 1;
          continue;
        }
        const queueMessage = event.eventType === "task.queued" && event.aggregateType === "task"
          ? {
            name: "task.execute",
            payload: { tenantId, taskId: event.aggregateId },
            options: { jobId: event.id }
          }
          : event.eventType === "openapi.import.queued" && event.aggregateType === "openapi_import"
            ? {
              name: "openapi.import.execute",
              payload: { tenantId, importId: event.aggregateId },
              options: { jobId: event.id, attempts: 5, backoffMs: 5_000 }
            }
            : null;
        if (!queueMessage) {
          await this.markDeadOrRetry(event, "unsupported or invalid outbox event", stats);
          continue;
        }
        try {
          await this.publisher.publish(queueMessage.name, queueMessage.payload, queueMessage.options);
          await this.repository.markPublished(event.id, tenantId, this.now());
          stats.published += 1;
        } catch (error) {
          stats.failed += 1;
          this.onError(error);
          const attempts = event.attempts + 1;
          const retryAt = new Date(this.now().getTime() + retryDelay(attempts));
          if (attempts >= this.maxAttempts && this.onDeadEvent) {
            try {
              await this.onDeadEvent(event);
            } catch (deadLetterError) {
              this.onError(deadLetterError);
              await this.repository.markFailed(
                event.id, tenantId, "dead-letter task update failed", retryAt, attempts, this.maxAttempts + 1
              );
              continue;
            }
          }
          await this.repository.markFailed(
            event.id, tenantId, "queue publish failed", retryAt, attempts, this.maxAttempts
          );
          if (attempts >= this.maxAttempts) stats.dead += 1;
        }
      }
    }
    return stats;
  }

  private async markDeadOrRetry(
    event: OutboxDispatchEvent, message: string, stats: { published: number; failed: number; dead: number; skipped: number }
  ): Promise<void> {
    try {
      await this.onDeadEvent?.(event);
      await this.repository.markDead(event.id, event.tenantId, message);
      stats.dead += 1;
    } catch (error) {
      this.onError(error);
      const attempts = event.attempts + 1;
      const retryAt = new Date(this.now().getTime() + retryDelay(attempts));
      await this.repository.markFailed(
        event.id, event.tenantId, "dead-letter task update failed", retryAt, attempts, this.maxAttempts + 1
      );
      stats.failed += 1;
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.dispatchOnce().then((stats) => {
        if (stats.published || stats.failed || stats.dead) {
          logger.info("outbox dispatch cycle completed", {
            published: stats.published, failed: stats.failed, dead: stats.dead, skipped: stats.skipped
          });
        }
      }).catch((error: unknown) => {
        this.onError(error);
      }).finally(() => {
        this.inFlight = undefined;
        this.schedule(this.pollIntervalMs);
      });
    }, delayMs);
  }
}

function retryDelay(attempt: number): number {
  return Math.min(1_000 * 2 ** Math.max(0, attempt - 1), 15 * 60 * 1_000);
}
