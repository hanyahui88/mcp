import {
  OutboxRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import { logger } from "@mcp/observability";
import { nextOutboxRetryDelay } from "./task-contracts";

/** 队列发布端口；实现负责把 Outbox 事件投递到 BullMQ，不承载业务判断。 */
export interface TaskQueuePublisher {
  publish(event: {
    readonly eventId: string;
    readonly tenantId: string;
    readonly eventType: string;
    readonly aggregateId: string;
    readonly payload: unknown;
  }): Promise<void>;
}

export interface DispatchResult {
  readonly published: number;
  readonly failed: number;
  readonly skipped: number;
}

export interface OutboxDispatcherOptions {
  readonly maxAttempts?: number;
  readonly onError?: (error: unknown) => void;
}

/**
 * Outbox 分发器。
 *
 * 每个事件独立事务：先条件认领，再投递，最后标记 published/failed。
 * 队列失败时事件回到 pending 并按指数退避重试；达到上限进入 dead，
 * 保证数据库提交与消息投递之间没有静默丢失。
 */
export class OutboxDispatcher {
  private readonly maxAttempts: number;
  private readonly onError: (error: unknown) => void;

  constructor(
    private readonly database: Database,
    private readonly publisher: TaskQueuePublisher,
    options: OutboxDispatcherOptions = {}
  ) {
    this.maxAttempts = options.maxAttempts ?? 10;
    this.onError = options.onError ?? ((error) => logger.error("outbox publish failed", {
      errorName: error instanceof Error ? error.name : "unknown"
    }));
  }

  /** tenantId 必须来自受信任的租户注册表或已验证任务记录，不能来自请求体。 */
  async dispatchTenant(tenantId: string, limit = 100): Promise<DispatchResult> {
    const events = await withTenantContext(this.database, tenantId, (tx) =>
      new OutboxRepository(tx, tenantId).listReady(new Date(), limit));
    let published = 0;
    let failed = 0;
    let skipped = 0;
    for (const event of events) {
      const claimed = await withTenantContext(this.database, tenantId, (tx) =>
        new OutboxRepository(tx, tenantId).claim(event.id));
      if (!claimed.length) {
        skipped += 1;
        continue;
      }
      try {
        await this.publisher.publish({
          eventId: event.id, tenantId, eventType: event.eventType,
          aggregateId: event.aggregateId, payload: event.payload
        });
        await withTenantContext(this.database, tenantId, (tx) =>
          new OutboxRepository(tx, tenantId).markPublished(event.id));
        published += 1;
      } catch (error) {
        failed += 1;
        this.onError(error);
        const attempts = event.attempts + 1;
        await withTenantContext(this.database, tenantId, (tx) =>
          new OutboxRepository(tx, tenantId).markFailed(
            event.id, "queue publish failed", new Date(Date.now() + nextOutboxRetryDelay(attempts)),
            attempts, this.maxAttempts
          ));
      }
    }
    return { published, failed, skipped };
  }
}