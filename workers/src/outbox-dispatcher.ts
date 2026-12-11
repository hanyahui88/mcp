import { Queue } from "bullmq";
import { and, asc, eq, lte, or, sql } from "drizzle-orm";
import { createDatabase, outboxEvents } from "@mcp/database";
import { logger } from "@mcp/observability";
import { TOOL_EXECUTION_QUEUE } from "./tool-execution-consumer.js";

function connection(redisUrl: string) {
  const url = new URL(redisUrl);
  if (url.protocol !== "redis:" && url.protocol !== "rediss:") {
    throw new Error("REDIS_URL must use redis:// or rediss://");
  }
  const database = url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0;
  if (!Number.isSafeInteger(database) || database < 0) throw new Error("REDIS_URL database is invalid");
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    db: database,
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: null as null,
    enableReadyCheck: true
  };
}

function taskReferenceFromPayload(payload: unknown): { taskId: string; attemptNumber: number } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = payload as Record<string, unknown>;
  const taskId = value.taskId;
  const attemptNumber = value.attemptNumber ?? 1;
  return typeof taskId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(taskId) &&
    Number.isSafeInteger(attemptNumber) && Number(attemptNumber) > 0
    ? { taskId, attemptNumber: Number(attemptNumber) } : null;
}

/**
 * Outbox Relay 使用独立的最小权限数据库身份。
 * OUTBOX_DATABASE_URL 对应的数据库角色仅授予 outbox_events 的 SELECT/UPDATE，
 * 并为跨租户扫描配置 BYPASSRLS；不得复用 Web/Worker 业务数据库账号。
 * 该角色不能读取 tasks、credentials、tools 或任何其他租户业务表。
 */
export async function startOutboxDispatcher(options: {
  redisUrl?: string;
  outboxDatabaseUrl?: string;
  pollIntervalMs?: number;
} = {}) {
  const redisUrl = options.redisUrl ?? process.env.REDIS_URL;
  const outboxDatabaseUrl = options.outboxDatabaseUrl ?? process.env.OUTBOX_DATABASE_URL;
  if (!redisUrl) throw new Error("REDIS_URL is required for Outbox dispatcher");
  if (!outboxDatabaseUrl) throw new Error("OUTBOX_DATABASE_URL is required for Outbox dispatcher");
  const outboxDatabase = createDatabase({
    ...process.env,
    DATABASE_URL: outboxDatabaseUrl,
    DB_POOL_MAX: "2"
  });
  const queue = new Queue(TOOL_EXECUTION_QUEUE, { connection: connection(redisUrl) });
  const pollIntervalMs = options.pollIntervalMs ?? 750;
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 100 || pollIntervalMs > 30_000) {
    throw new Error("OUTBOX_POLL_INTERVAL_MS must be between 100 and 30000");
  }

  let stopped = false;
  let loop: Promise<void> | undefined;

  async function dispatchOne(): Promise<boolean> {
    const now = new Date();
    // SKIP LOCKED 允许多实例并发扫描；processing 事件通过 available_at 租约恢复崩溃。
    const event = await outboxDatabase.db.transaction(async (tx) => {
      const [candidate] = await tx.select().from(outboxEvents).where(and(
        or(
          and(eq(outboxEvents.status, "pending"), lte(outboxEvents.availableAt, now)),
          and(eq(outboxEvents.status, "processing"), lte(outboxEvents.availableAt, now))
        )
      )).orderBy(asc(outboxEvents.availableAt)).limit(1).for("update", { skipLocked: true });
      if (!candidate) return null;
      const [claimed] = await tx.update(outboxEvents).set({
        status: "processing",
        attempts: sql`${outboxEvents.attempts} + 1`,
        availableAt: new Date(Date.now() + 60_000)
      }).where(eq(outboxEvents.id, candidate.id)).returning();
      return claimed ?? null;
    });
    if (!event) return false;

    const taskReference = event.eventType === "tool.execute" ? taskReferenceFromPayload(event.payload) : null;
    if (!taskReference) {
      await outboxDatabase.db.update(outboxEvents).set({
        status: "dead", lastError: "OUTBOX_EVENT_UNSUPPORTED_OR_INVALID"
      }).where(eq(outboxEvents.id, event.id));
      return true;
    }

    try {
      // 每次任务尝试有稳定 jobId；同一 Outbox 重复投递不会重复执行，安全恢复可创建下一代 job。
      const { taskId, attemptNumber } = taskReference;
      await queue.add("execute", {
        taskId,
        tenantId: event.tenantId,
        attemptNumber
      }, {
        jobId: attemptNumber === 1 ? `task-${taskId}` : `task-${taskId}-attempt-${attemptNumber}`,
        attempts: 1,
        removeOnComplete: false,
        removeOnFail: false
      });
      await outboxDatabase.db.update(outboxEvents).set({
        status: "published",
        publishedAt: new Date(),
        lastError: null
      }).where(and(eq(outboxEvents.id, event.id), eq(outboxEvents.status, "processing")));
      logger.info("outbox event published", { outboxId: event.id, taskId, tenantId: event.tenantId });
    } catch (error) {
      const attempts = event.attempts;
      const dead = attempts >= 12;
      const delayMs = Math.min(60_000, 500 * 2 ** Math.min(attempts, 7));
      await outboxDatabase.db.update(outboxEvents).set({
        status: dead ? "dead" : "pending",
        availableAt: new Date(Date.now() + delayMs),
        lastError: error instanceof Error ? error.name.slice(0, 80) : "OUTBOX_PUBLISH_FAILED"
      }).where(and(eq(outboxEvents.id, event.id), eq(outboxEvents.status, "processing")));
      logger.error("outbox event publish failed", {
        outboxId: event.id,
        attempts,
        dead,
        errorName: error instanceof Error ? error.name : "UnknownError"
      });
    }
    return true;
  }

  async function run() {
    while (!stopped) {
      try {
        const dispatched = await dispatchOne();
        if (!dispatched) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      } catch (error) {
        logger.error("outbox dispatcher loop failed", {
          errorName: error instanceof Error ? error.name : "UnknownError"
        });
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      }
    }
  }

  loop = run();
  return {
    close: async () => {
      stopped = true;
      await loop;
      await queue.close();
      await outboxDatabase.close();
    }
  };
}
