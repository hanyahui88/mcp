import { randomUUID } from "node:crypto";
import { and, asc, eq, lt } from "drizzle-orm";
import { createDatabase, outboxEvents, taskAttempts, tasks, withTenantContext, type DatabaseConnection } from "@mcp/database";
import { logger } from "@mcp/observability";

/**
 * 按租户回收超时 running 任务。
 * 必须由拥有该租户 TenantContext 的调度器调用；不使用 BYPASSRLS。
 * 仅 execution_started_at 为空的 attempt 可以安全重排队。
 */
export async function reclaimStaleToolExecutionTasks(options: {
  tenantId: string;
  staleBefore?: Date;
  limit?: number;
  databaseUrl?: string;
  /** 调度器可复用业务连接池；不得传入跨租户 BYPASSRLS 连接。 */
  database?: DatabaseConnection;
}) {
  const tenantId = options.tenantId;
  const staleBefore = options.staleBefore ?? new Date(Date.now() - 5 * 60_000);
  const limit = options.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new Error("STALE_TASK_RECLAIMER_LIMIT_INVALID");
  }

  const ownsDatabase = !options.database;
  const database = options.database ?? createDatabase({
    ...process.env,
    ...(options.databaseUrl ? { DATABASE_URL: options.databaseUrl } : {})
  });
  try {
    return await withTenantContext(database.db, tenantId, async (tx) => {
      const candidates = await tx.select().from(tasks).where(and(
        eq(tasks.tenantId, tenantId),
        eq(tasks.status, "running"),
        lt(tasks.updatedAt, staleBefore)
      )).orderBy(asc(tasks.startedAt)).limit(limit).for("update", { skipLocked: true });

      let requeued = 0;
      let interrupted = 0;
      for (const task of candidates) {
        const [attempt] = await tx.select().from(taskAttempts).where(and(
          eq(taskAttempts.tenantId, tenantId),
          eq(taskAttempts.taskId, task.id),
          eq(taskAttempts.status, "running")
        )).orderBy(asc(taskAttempts.startedAt)).limit(1).for("update");

        const now = new Date();
        if (attempt && attempt.executionStartedAt === null) {
          const [closedAttempt] = await tx.update(taskAttempts).set({
            status: "interrupted",
            finishedAt: now,
            errorCode: "WORKER_CRASH_BEFORE_EXECUTION",
            errorMessage: "Worker stopped before the upstream execution boundary"
          }).where(and(
            eq(taskAttempts.id, attempt.id),
            eq(taskAttempts.tenantId, tenantId),
            eq(taskAttempts.status, "running")
          )).returning();
          if (!closedAttempt) continue;

          const [updatedTask] = await tx.update(tasks).set({
            status: "queued",
            startedAt: null,
            completedAt: null,
            updatedAt: now,
            errorCode: null,
            errorMessage: null
          }).where(and(
            eq(tasks.id, task.id),
            eq(tasks.tenantId, tenantId),
            eq(tasks.status, "running")
          )).returning();
          if (!updatedTask) throw new Error("STALE_TASK_REQUEUE_TRANSITION_FAILED");

          await tx.insert(outboxEvents).values({
            id: randomUUID(),
            tenantId,
            aggregateType: "task",
            aggregateId: task.id,
            eventType: "tool.execute",
            payload: { taskId: task.id, attemptNumber: attempt.attemptNumber + 1 },
            status: "pending",
            attempts: 0,
            availableAt: now
          });
          requeued += 1;
        } else {
          // 有执行标记，或缺少可证明安全的 attempt：结果不确定，绝不自动重放。
          if (attempt) {
            const [closedAttempt] = await tx.update(taskAttempts).set({
              status: "interrupted",
              finishedAt: now,
              errorCode: "WORKER_CRASH_OUTCOME_UNKNOWN",
              errorMessage: "Worker stopped after the upstream execution boundary"
            }).where(and(
              eq(taskAttempts.id, attempt.id),
              eq(taskAttempts.tenantId, tenantId),
              eq(taskAttempts.status, "running")
            )).returning({ id: taskAttempts.id });
            if (!closedAttempt) throw new Error("STALE_TASK_ATTEMPT_INTERRUPT_FAILED");
          }
          const [updatedTask] = await tx.update(tasks).set({
            status: "interrupted",
            completedAt: now,
            updatedAt: now,
            errorCode: "TOOL_EXECUTION_OUTCOME_UNKNOWN",
            errorMessage: "Worker stopped after execution may have started; manual reconciliation is required"
          }).where(and(
            eq(tasks.id, task.id),
            eq(tasks.tenantId, tenantId),
            eq(tasks.status, "running")
          )).returning({ id: tasks.id });
          if (!updatedTask) throw new Error("STALE_TASK_INTERRUPT_TRANSITION_FAILED");
          interrupted += 1;
        }
      }

      if (requeued || interrupted) {
        logger.warn("stale tool execution tasks reclaimed", { tenantId, requeued, interrupted });
      }
      return { scanned: candidates.length, requeued, interrupted };
    });
  } finally {
    if (ownsDatabase) await database.close();
  }
}
