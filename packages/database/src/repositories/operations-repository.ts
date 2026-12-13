import { and, asc, desc, eq, gt, gte, isNull, lte, min, ne, or, sql, sum } from "drizzle-orm";
import type { Database } from "../client.js";
import type { TenantTransaction } from "../tenant-context.js";
import {
  tasks, taskAttempts, storedFiles, idempotencyRecords, outboxEvents, openapiImports,
  auditLogs, platformAuditLogs, usageRecords, quotaPolicies
} from "../schema/operations.js";
import { assertUserExists, LogicalReferenceNotFoundError } from "../integrity.js";
import { businessConnections, tools, toolVersions } from "../schema/saas.js";

/** 异步任务仓储；租户标识始终来自服务端 TenantContext。 */
export class TaskRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  list(limit = 50) {
    return this.tx.select().from(tasks).where(eq(tasks.tenantId, this.tenantId))
      .orderBy(desc(tasks.createdAt)).limit(Math.min(Math.max(limit, 1), 200));
  }
  getById(id: string) {
    return this.tx.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId))).limit(1);
  }
  async create(input: Omit<typeof tasks.$inferInsert, "tenantId">) {
    await assertUserExists(this.tx, input.createdBy);
    if (input.connectionId) {
      const connection = await this.tx.select({ id: businessConnections.id }).from(businessConnections)
        .where(and(eq(businessConnections.id, input.connectionId), eq(businessConnections.tenantId, this.tenantId))).limit(1);
      if (!connection.length) throw new LogicalReferenceNotFoundError("tasks.connection_id");
    }
    const tool = await this.tx.select({ id: tools.id }).from(tools).where(and(
      eq(tools.id, input.toolId),
      or(eq(tools.ownerScope, "platform"), and(eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId)))
    )).limit(1);
    if (!tool.length) throw new LogicalReferenceNotFoundError("tasks.tool_id");
    const version = await this.tx.select({ id: toolVersions.id }).from(toolVersions).where(and(
      eq(toolVersions.id, input.toolVersionId), eq(toolVersions.toolId, input.toolId)
    )).limit(1);
    if (!version.length) throw new LogicalReferenceNotFoundError("tasks.tool_version_id");
    return this.tx.insert(tasks).values({ ...input, tenantId: this.tenantId }).returning();
  }
  async createAttempt(input: Omit<typeof taskAttempts.$inferInsert, "tenantId">) {
    const task = await this.getById(input.taskId);
    if (!task.length) throw new LogicalReferenceNotFoundError("task_attempts.task_id");
    return this.tx.insert(taskAttempts).values({ ...input, tenantId: this.tenantId }).returning();
  }

  /**
   * 原子认领任务：行锁 + 条件更新保证同一任务同一时刻只有一个 Worker 执行。
   * 认领和尝试记录在同一事务内完成，重复消费不会产生两个 running 尝试。
   */
  /**
   * Atomic claim with stale-attempt recovery.
   */
  async claimForExecution(
    id: string,
    workerId: string,
    now = new Date(),
    staleBefore = new Date(now.getTime() - 45_000),
    maxAttempts = 5
  ) {
    let [task] = await this.tx.select().from(tasks).where(and(
      eq(tasks.id, id), eq(tasks.tenantId, this.tenantId)
    )).for("update").limit(1);
    if (!task) return null;
    if (task.status === "running") {
      const [activeAttempt] = await this.tx.select().from(taskAttempts).where(and(
        eq(taskAttempts.taskId, id), eq(taskAttempts.tenantId, this.tenantId),
        eq(taskAttempts.status, "running")
      )).orderBy(desc(taskAttempts.attemptNumber)).for("update").limit(1);
      if (!activeAttempt) return { task, attempt: null, claimed: false } as const;
      const lastHeartbeat = activeAttempt.heartbeatAt ?? activeAttempt.startedAt;
      if (lastHeartbeat > staleBefore) return { task, attempt: null, claimed: false } as const;
      // 已触达上游的 attempt 结果不确定：只收尾，不自动重放，避免重复外部副作用。
      if (activeAttempt.executionStartedAt) {
        await this.tx.update(taskAttempts).set({
          status: "failed", finishedAt: now, heartbeatAt: now,
          errorCode: "TASK_EXECUTION_INTERRUPTED",
          errorMessage: "Worker 中断，上游执行结果不确定"
        }).where(and(eq(taskAttempts.id, activeAttempt.id), eq(taskAttempts.tenantId, this.tenantId),
          eq(taskAttempts.status, "running")));
        const [interrupted] = await this.tx.update(tasks).set({
          status: "failed", errorCode: "TASK_EXECUTION_INTERRUPTED",
          errorMessage: "任务执行中断且结果不确定，已停止自动重放，需人工确认",
          completedAt: now, updatedAt: now
        }).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId),
          eq(tasks.status, "running"))).returning();
        return { task: interrupted ?? task, attempt: null, claimed: false } as const;
      }
      await this.tx.update(taskAttempts).set({
        status: "failed", finishedAt: now, heartbeatAt: now,
        errorCode: "TASK_WORKER_LEASE_EXPIRED", errorMessage: "Worker execution lease expired"
      }).where(and(eq(taskAttempts.id, activeAttempt.id), eq(taskAttempts.tenantId, this.tenantId),
        eq(taskAttempts.status, "running")));
      if (activeAttempt.attemptNumber >= maxAttempts) {
        const [failed] = await this.tx.update(tasks).set({
          status: "failed", errorCode: "TASK_ATTEMPTS_EXHAUSTED",
          errorMessage: "任务执行次数已达上限", completedAt: now, updatedAt: now
        }).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId),
          eq(tasks.status, "running"))).returning();
        return { task: failed ?? task, attempt: null, claimed: false } as const;
      }
      const [queued] = await this.tx.update(tasks).set({
        status: "queued", scheduledAt: now, startedAt: null, updatedAt: now
      }).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId),
        eq(tasks.status, "running"))).returning();
      if (!queued) return { task, attempt: null, claimed: false } as const;
      // 崩溃恢复不能只依赖 BullMQ 重投；写入 Outbox 保证任务仍会被重新投递。
      await new OutboxRepository(this.tx, this.tenantId).enqueue({
        aggregateType: "task", aggregateId: id, eventType: "task.queued",
        payload: { taskId: id }
      });
      task = queued;
    }
    if (task.status !== "queued") return { task, attempt: null, claimed: false } as const;
    const [latest] = await this.tx.select({ attemptNumber: taskAttempts.attemptNumber }).from(taskAttempts)
      .where(and(eq(taskAttempts.taskId, id), eq(taskAttempts.tenantId, this.tenantId)))
      .orderBy(desc(taskAttempts.attemptNumber)).limit(1);
    const [updated] = await this.tx.update(tasks).set({
      status: "running", startedAt: now, updatedAt: now
    }).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId), eq(tasks.status, "queued"))).returning();
    if (!updated) return { task, attempt: null, claimed: false } as const;
    const [attempt] = await this.tx.insert(taskAttempts).values({
      tenantId: this.tenantId, taskId: id, attemptNumber: (latest?.attemptNumber ?? 0) + 1,
      workerId, status: "running", startedAt: now, heartbeatAt: now
    }).returning();
    return { task: updated, attempt: attempt ?? null, claimed: true } as const;
  }

  heartbeatAttempt(id: string, now = new Date()) {
    return this.tx.update(taskAttempts).set({ heartbeatAt: now })
      .where(and(eq(taskAttempts.id, id), eq(taskAttempts.tenantId, this.tenantId),
        eq(taskAttempts.status, "running"))).returning({ id: taskAttempts.id });
  }

  /**
   * 在调用上游前标记执行已开始。
   * 必须独立提交，确保 Worker 崩溃后租约恢复能识别“副作用结果不确定”。
   */
  markExecutionStarted(id: string, now = new Date()) {
    return this.tx.update(taskAttempts).set({ executionStartedAt: now })
      .where(and(eq(taskAttempts.id, id), eq(taskAttempts.tenantId, this.tenantId),
        eq(taskAttempts.status, "running"), isNull(taskAttempts.executionStartedAt)))
      .returning({ id: taskAttempts.id });
  }

  async completeAttempt(taskId: string, attemptId: string, output: unknown) {
    const [task] = await this.tx.select().from(tasks).where(and(
      eq(tasks.id, taskId), eq(tasks.tenantId, this.tenantId), eq(tasks.status, "running")
    )).for("update").limit(1);
    if (!task) return [];
    const [attempt] = await this.tx.select({ id: taskAttempts.id }).from(taskAttempts).where(and(
      eq(taskAttempts.id, attemptId), eq(taskAttempts.taskId, taskId),
      eq(taskAttempts.tenantId, this.tenantId), eq(taskAttempts.status, "running")
    )).for("update").limit(1);
    if (!attempt) return [];
    const now = new Date();
    const [completed] = await this.tx.update(tasks).set({
      status: "succeeded", output, completedAt: now, updatedAt: now, errorCode: null, errorMessage: null
    }).where(and(eq(tasks.id, taskId), eq(tasks.tenantId, this.tenantId),
      eq(tasks.status, "running"))).returning();
    if (!completed) return [];
    await this.tx.update(taskAttempts).set({
      status: "succeeded", finishedAt: now, heartbeatAt: now, errorCode: null, errorMessage: null
    }).where(and(eq(taskAttempts.id, attemptId), eq(taskAttempts.tenantId, this.tenantId),
      eq(taskAttempts.status, "running")));
    return [completed];
  }

  async failAttempt(
    taskId: string,
    attemptId: string,
    error: { code: string; message: string },
    retryAt?: Date
  ): Promise<boolean> {
    const [task] = await this.tx.select().from(tasks).where(and(
      eq(tasks.id, taskId), eq(tasks.tenantId, this.tenantId), eq(tasks.status, "running")
    )).for("update").limit(1);
    if (!task) return false;
    const [attempt] = await this.tx.select({ id: taskAttempts.id }).from(taskAttempts).where(and(
      eq(taskAttempts.id, attemptId), eq(taskAttempts.taskId, taskId),
      eq(taskAttempts.tenantId, this.tenantId), eq(taskAttempts.status, "running")
    )).for("update").limit(1);
    if (!attempt) return false;
    const now = new Date();
    await this.tx.update(taskAttempts).set({
      status: "failed", finishedAt: now, heartbeatAt: now,
      errorCode: error.code, errorMessage: error.message
    }).where(and(eq(taskAttempts.id, attemptId), eq(taskAttempts.tenantId, this.tenantId),
      eq(taskAttempts.status, "running")));
    if (retryAt) {
      await this.tx.update(tasks).set({
        status: "queued", scheduledAt: retryAt, startedAt: null, updatedAt: now
      }).where(and(eq(tasks.id, taskId), eq(tasks.tenantId, this.tenantId),
        eq(tasks.status, "running")));
      await new OutboxRepository(this.tx, this.tenantId).enqueue({
        aggregateType: "task", aggregateId: taskId, eventType: "task.queued",
        payload: { taskId }, availableAt: retryAt
      });
    } else {
      await this.tx.update(tasks).set({
        status: "failed", errorCode: error.code, errorMessage: error.message,
        completedAt: now, updatedAt: now
      }).where(and(eq(tasks.id, taskId), eq(tasks.tenantId, this.tenantId),
        eq(tasks.status, "running")));
    }
    return true;
  }

  /** Outbox 投递进入死信时，终结尚未被 Worker 认领的 queued 任务。 */
  failQueued(id: string, error: { code: string; message: string }) {
    const now = new Date();
    return this.tx.update(tasks).set({
      status: "failed", errorCode: error.code, errorMessage: error.message,
      completedAt: now, updatedAt: now
    }).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId), eq(tasks.status, "queued"))).returning();
  }

  /** 永久失败；错误信息必须已脱敏，不保存堆栈或上游正文。 */
  fail(id: string, error: { code: string; message: string }) {
    const now = new Date();
    return this.tx.update(tasks).set({
      status: "failed", errorCode: error.code, errorMessage: error.message,
      completedAt: now, updatedAt: now
    }).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId), eq(tasks.status, "running"))).returning();
  }

  /** 可重试失败：回到 queued 并推迟到 availableAt，由 Outbox/Worker 重新调度。 */
  requeue(id: string, availableAt: Date) {
    return this.tx.update(tasks).set({
      status: "queued", scheduledAt: availableAt, startedAt: null, updatedAt: new Date()
    }).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId), eq(tasks.status, "running"))).returning();
  }

  /** 只有 queued 任务可以取消；running 任务由 Worker 检查取消标记。 */
  cancel(id: string) {
    const now = new Date();
    return this.tx.update(tasks).set({
      status: "cancelled", completedAt: now, updatedAt: now
    }).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId), eq(tasks.status, "queued"))).returning();
  }

  /** 过期任务不再执行；queued/running 均可进入 expired 终态。 */
  expire(id: string) {
    const now = new Date();
    return this.tx.update(tasks).set({
      status: "expired", completedAt: now, updatedAt: now
    }).where(and(eq(tasks.id, id), eq(tasks.tenantId, this.tenantId),
      or(eq(tasks.status, "queued"), eq(tasks.status, "running")))).returning();
  }

  /** 任务过期/取消时收尾遗留的 running 尝试，保证任务与尝试状态一致。 */
  failRunningAttempts(taskId: string, error: { code: string; message: string }) {
    return this.tx.update(taskAttempts).set({
      status: "failed", finishedAt: new Date(), errorCode: error.code, errorMessage: error.message
    }).where(and(eq(taskAttempts.taskId, taskId), eq(taskAttempts.tenantId, this.tenantId),
      eq(taskAttempts.status, "running"))).returning();
  }

  listAttempts(taskId: string) {
    return this.tx.select().from(taskAttempts).where(and(
      eq(taskAttempts.taskId, taskId), eq(taskAttempts.tenantId, this.tenantId)
    )).orderBy(desc(taskAttempts.attemptNumber));
  }
  async finishAttempt(id: string, status: "succeeded" | "failed" | "cancelled", error?: { code: string; message: string }) {
    return this.tx.update(taskAttempts).set({
      status, finishedAt: new Date(), errorCode: error?.code ?? null, errorMessage: error?.message ?? null
    }).where(and(eq(taskAttempts.id, id), eq(taskAttempts.tenantId, this.tenantId), eq(taskAttempts.status, "running"))).returning();
  }
}

/**
 * Outbox 全局分发仓储。
 *
 * 必须只通过专用 outbox dispatcher 数据库账号使用；该账号仅有 outbox_events
 * 表的列级 SELECT/UPDATE 权限并绕过该表 RLS，不得授予其他业务表权限。
 * Worker 的常规 DATABASE_URL 仍使用带 RLS 的应用账号。
 */
export class OutboxDispatchRepository {
  constructor(private readonly db: Database) {}

  listReadyTenantIds(now = new Date(), staleBefore = new Date(now.getTime() - 60_000), limit = 100) {
    const oldestAvailable = min(outboxEvents.availableAt);
    return this.db.select({ tenantId: outboxEvents.tenantId, oldestAvailable })
      .from(outboxEvents).where(or(
        and(eq(outboxEvents.status, "pending"), lte(outboxEvents.availableAt, now)),
        and(eq(outboxEvents.status, "processing"),
          or(isNull(outboxEvents.lockedAt), lte(outboxEvents.lockedAt, staleBefore)))
      )).groupBy(outboxEvents.tenantId).orderBy(asc(oldestAvailable))
      .limit(Math.min(Math.max(limit, 1), 1000));
  }

  listReadyForTenant(tenantId: string, now = new Date(),
    staleBefore = new Date(now.getTime() - 60_000), limit = 100) {
    return this.db.select({
      id: outboxEvents.id, tenantId: outboxEvents.tenantId,
      aggregateType: outboxEvents.aggregateType, aggregateId: outboxEvents.aggregateId,
      eventType: outboxEvents.eventType,
      attempts: outboxEvents.attempts, availableAt: outboxEvents.availableAt
    }).from(outboxEvents).where(and(eq(outboxEvents.tenantId, tenantId), or(
      and(eq(outboxEvents.status, "pending"), lte(outboxEvents.availableAt, now)),
      and(eq(outboxEvents.status, "processing"),
        or(isNull(outboxEvents.lockedAt), lte(outboxEvents.lockedAt, staleBefore)))
    ))).orderBy(asc(outboxEvents.availableAt)).limit(Math.min(Math.max(limit, 1), 500));
  }

  claim(id: string, tenantId: string, now = new Date(),
    staleBefore = new Date(now.getTime() - 60_000)) {
    return this.db.update(outboxEvents).set({
      status: "processing", lockedAt: now, attempts: sql`${outboxEvents.attempts} + 1`
    })
      .where(and(eq(outboxEvents.id, id), eq(outboxEvents.tenantId, tenantId), lte(outboxEvents.availableAt, now),
        or(eq(outboxEvents.status, "pending"),
          and(eq(outboxEvents.status, "processing"),
            or(isNull(outboxEvents.lockedAt), lte(outboxEvents.lockedAt, staleBefore))))))
      .returning({ id: outboxEvents.id });
  }

  markPublished(id: string, tenantId: string, now = new Date()) {
    return this.db.update(outboxEvents).set({
      status: "published", publishedAt: now, lockedAt: null
    }).where(and(eq(outboxEvents.id, id), eq(outboxEvents.tenantId, tenantId),
      eq(outboxEvents.status, "processing"))).returning({ id: outboxEvents.id });
  }

  markFailed(id: string, tenantId: string, message: string, retryAt: Date,
    attempts: number, maxAttempts = 10) {
    return this.db.update(outboxEvents).set({
      status: attempts >= maxAttempts ? "dead" : "pending",
      attempts, lastError: message.slice(0, 240), availableAt: retryAt, lockedAt: null
    }).where(and(eq(outboxEvents.id, id), eq(outboxEvents.tenantId, tenantId),
      eq(outboxEvents.status, "processing"))).returning({ id: outboxEvents.id });
  }

  markDead(id: string, tenantId: string, message: string) {
    return this.db.update(outboxEvents).set({
      status: "dead", lastError: message.slice(0, 240), lockedAt: null
    }).where(and(eq(outboxEvents.id, id), eq(outboxEvents.tenantId, tenantId),
      eq(outboxEvents.status, "processing"))).returning({ id: outboxEvents.id });
  }
}


/** OpenAPI 导入仓储；所有读写均在已设置 TenantContext 的事务中执行。 */
export class OpenApiImportRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  create(input: Omit<typeof openapiImports.$inferInsert, "tenantId">) {
    return this.tx.insert(openapiImports).values({ ...input, tenantId: this.tenantId }).returning();
  }
  getById(id: string) {
    return this.tx.select().from(openapiImports).where(and(
      eq(openapiImports.id, id), eq(openapiImports.tenantId, this.tenantId)
    )).limit(1);
  }
  list(limit = 50) {
    return this.tx.select({
      id: openapiImports.id, connectionId: openapiImports.connectionId,
      sourceType: openapiImports.sourceType, status: openapiImports.status,
      attempts: openapiImports.attempts, result: openapiImports.result,
      errorCode: openapiImports.errorCode, errorMessage: openapiImports.errorMessage,
      createdAt: openapiImports.createdAt, updatedAt: openapiImports.updatedAt,
      completedAt: openapiImports.completedAt
    }).from(openapiImports).where(eq(openapiImports.tenantId, this.tenantId))
      .orderBy(desc(openapiImports.createdAt)).limit(Math.min(Math.max(limit, 1), 200));
  }
  claim(id: string, now = new Date(), leaseMs = 5 * 60_000) {
    const staleBefore = new Date(now.getTime() - leaseMs);
    return this.tx.update(openapiImports).set({
      status: "processing", lockedAt: now, startedAt: now,
      attempts: sql`${openapiImports.attempts} + 1`, updatedAt: now,
      errorCode: null, errorMessage: null
    }).where(and(eq(openapiImports.id, id), eq(openapiImports.tenantId, this.tenantId), or(
      eq(openapiImports.status, "queued"),
      and(eq(openapiImports.status, "processing"),
        or(isNull(openapiImports.lockedAt), lte(openapiImports.lockedAt, staleBefore)))
    ))).returning();
  }
  retry(id: string, now = new Date()) {
    return this.tx.update(openapiImports).set({
      status: "queued", lockedAt: null, startedAt: null, updatedAt: now,
      errorCode: null, errorMessage: null
    }).where(and(eq(openapiImports.id, id), eq(openapiImports.tenantId, this.tenantId),
      eq(openapiImports.status, "processing"))).returning();
  }
  complete(id: string, result: unknown, now = new Date()) {
    return this.tx.update(openapiImports).set({
      status: "succeeded", result, lockedAt: null, completedAt: now, updatedAt: now,
      errorCode: null, errorMessage: null
    }).where(and(eq(openapiImports.id, id), eq(openapiImports.tenantId, this.tenantId),
      eq(openapiImports.status, "processing"))).returning();
  }
  /** 选择结果只允许在成功导入后更新；repository 不解释 options 结构。 */
  updateOptions(id: string, options: unknown, now = new Date()) {
    return this.tx.update(openapiImports).set({ options, updatedAt: now }).where(and(
      eq(openapiImports.id, id), eq(openapiImports.tenantId, this.tenantId),
      eq(openapiImports.status, "succeeded")
    )).returning();
  }
  /** 记录已生成的 Tool Draft，避免重复调用产生重复 Draft。 */
  updateResult(id: string, result: unknown, now = new Date()) {
    return this.tx.update(openapiImports).set({ result, updatedAt: now }).where(and(
      eq(openapiImports.id, id), eq(openapiImports.tenantId, this.tenantId),
      eq(openapiImports.status, "succeeded")
    )).returning();
  }
  cancel(id: string, now = new Date()) {
    return this.tx.update(openapiImports).set({
      status: "cancelled", lockedAt: null, completedAt: now, updatedAt: now
    }).where(and(eq(openapiImports.id, id), eq(openapiImports.tenantId, this.tenantId),
      or(eq(openapiImports.status, "queued"), eq(openapiImports.status, "processing")))).returning();
  }
  fail(id: string, error: { code: string; message: string }, now = new Date()) {
    return this.tx.update(openapiImports).set({
      status: "failed", errorCode: error.code.slice(0, 80),
      errorMessage: error.message.slice(0, 500), lockedAt: null,
      completedAt: now, updatedAt: now
    }).where(and(eq(openapiImports.id, id), eq(openapiImports.tenantId, this.tenantId),
      or(eq(openapiImports.status, "queued"), eq(openapiImports.status, "processing")))).returning();
  }
}

/** 文件元数据仓储；对象存储上传/删除由 Storage Adapter 执行，不在数据库事务内进行网络 I/O。 */
export class FileRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  list(limit = 50) {
    return this.tx.select().from(storedFiles).where(and(eq(storedFiles.tenantId, this.tenantId), eq(storedFiles.status, "available")))
      .orderBy(desc(storedFiles.createdAt)).limit(Math.min(Math.max(limit, 1), 200));
  }
  getById(id: string) {
    return this.tx.select().from(storedFiles).where(and(eq(storedFiles.id, id), eq(storedFiles.tenantId, this.tenantId))).limit(1);
  }
  async create(input: Omit<typeof storedFiles.$inferInsert, "tenantId">) {
    await assertUserExists(this.tx, input.ownerUserId);
    if (input.taskId) {
      const task = await this.tx.select({ id: tasks.id }).from(tasks).where(and(
        eq(tasks.id, input.taskId), eq(tasks.tenantId, this.tenantId)
      )).limit(1);
      if (!task.length) throw new LogicalReferenceNotFoundError("stored_files.task_id");
    }
    return this.tx.insert(storedFiles).values({ ...input, tenantId: this.tenantId }).returning();
  }
  markDeleted(id: string) {
    return this.tx.update(storedFiles).set({ status: "deleted", deletedAt: new Date() })
      .where(and(eq(storedFiles.id, id), eq(storedFiles.tenantId, this.tenantId), eq(storedFiles.status, "available"))).returning();
  }
  /** 当前租户未删除文件的总字节数，用于上传配额检查。 */
  totalBytes() {
    return this.tx.select({ total: sum(storedFiles.sizeBytes) }).from(storedFiles)
      .where(and(eq(storedFiles.tenantId, this.tenantId), ne(storedFiles.status, "deleted")));
  }
}

/** 幂等仓储；同一租户、scope、key 只能创建一条记录。 */
export class IdempotencyRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  get(scope: string, key: string) {
    return this.tx.select().from(idempotencyRecords).where(and(
      eq(idempotencyRecords.tenantId, this.tenantId), eq(idempotencyRecords.scope, scope),
      eq(idempotencyRecords.idempotencyKey, key), gt(idempotencyRecords.expiresAt, new Date())
    )).limit(1);
  }
  /** 读取包括已过期记录，用于幂等冲突诊断和过期清理。 */
  findAny(scope: string, key: string) {
    return this.tx.select().from(idempotencyRecords).where(and(
      eq(idempotencyRecords.tenantId, this.tenantId), eq(idempotencyRecords.scope, scope),
      eq(idempotencyRecords.idempotencyKey, key)
    )).limit(1);
  }
  create(input: Omit<typeof idempotencyRecords.$inferInsert, "tenantId">) {
    return this.tx.insert(idempotencyRecords).values({ ...input, tenantId: this.tenantId }).returning();
  }
  complete(id: string, response: unknown, resource?: { type: string; id: string }) {
    return this.tx.update(idempotencyRecords).set({
      status: "completed", response, resourceType: resource?.type ?? null,
      resourceId: resource?.id ?? null, updatedAt: new Date()
    }).where(and(eq(idempotencyRecords.id, id), eq(idempotencyRecords.tenantId, this.tenantId), eq(idempotencyRecords.status, "processing"))).returning();
  }
  /** 业务失败也写入幂等记录，允许调用方用同一键安全重试或查询失败结果。 */
  fail(id: string, response?: unknown) {
    return this.tx.update(idempotencyRecords).set({
      status: "failed", response: response ?? null, updatedAt: new Date()
    }).where(and(eq(idempotencyRecords.id, id), eq(idempotencyRecords.tenantId, this.tenantId), eq(idempotencyRecords.status, "processing"))).returning();
  }
}

/** Outbox 仓储；这里只负责事务内写入和状态持久化，实际分发由 Worker 负责。 */
export class OutboxRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  enqueue(input: Omit<typeof outboxEvents.$inferInsert, "tenantId">) {
    return this.tx.insert(outboxEvents).values({ ...input, tenantId: this.tenantId }).returning();
  }
  listReady(now = new Date(), limit = 100) {
    return this.tx.select().from(outboxEvents).where(and(
      eq(outboxEvents.tenantId, this.tenantId), eq(outboxEvents.status, "pending"), lte(outboxEvents.availableAt, now)
    )).orderBy(asc(outboxEvents.availableAt)).limit(Math.min(Math.max(limit, 1), 500));
  }
  claim(id: string, now = new Date()) {
    return this.tx.update(outboxEvents).set({ status: "processing", lockedAt: now })
      .where(and(eq(outboxEvents.id, id), eq(outboxEvents.tenantId, this.tenantId),
        eq(outboxEvents.status, "pending"), lte(outboxEvents.availableAt, now))).returning();
  }
  markPublished(id: string) {
    return this.tx.update(outboxEvents).set({ status: "published", publishedAt: new Date(), lockedAt: null })
      .where(and(eq(outboxEvents.id, id), eq(outboxEvents.tenantId, this.tenantId), eq(outboxEvents.status, "processing"))).returning();
  }
  markFailed(id: string, message: string, retryAt: Date, attempts: number, maxAttempts = 10) {
    return this.tx.update(outboxEvents).set({
      status: attempts >= maxAttempts ? "dead" : "pending", attempts, lastError: message, availableAt: retryAt, lockedAt: null
    }).where(and(eq(outboxEvents.id, id), eq(outboxEvents.tenantId, this.tenantId), eq(outboxEvents.status, "processing"))).returning();
  }
}

/** 审计仓储；数据库策略仅授予 SELECT/INSERT，禁止普通应用角色更新或删除。 */
export class AuditLogRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  async append(input: Omit<typeof auditLogs.$inferInsert, "tenantId">) {
    if (input.actorUserId) await assertUserExists(this.tx, input.actorUserId);
    return this.tx.insert(auditLogs).values({ ...input, tenantId: this.tenantId }).returning();
  }
  list(limit = 100) {
    return this.tx.select().from(auditLogs).where(eq(auditLogs.tenantId, this.tenantId))
      .orderBy(desc(auditLogs.createdAt)).limit(Math.min(Math.max(limit, 1), 500));
  }
  /** 审计筛选；所有条件均限定在当前租户内。 */
  listFiltered(filter: {
    limit?: number;
    action?: string;
    resourceType?: string;
    outcome?: "success" | "denied" | "failure";
    from?: Date;
    to?: Date;
  }) {
    const conditions = [eq(auditLogs.tenantId, this.tenantId)];
    if (filter.action) conditions.push(eq(auditLogs.action, filter.action));
    if (filter.resourceType) conditions.push(eq(auditLogs.resourceType, filter.resourceType));
    if (filter.outcome) conditions.push(eq(auditLogs.outcome, filter.outcome));
    if (filter.from) conditions.push(gte(auditLogs.createdAt, filter.from));
    if (filter.to) conditions.push(lte(auditLogs.createdAt, filter.to));
    return this.tx.select().from(auditLogs).where(and(...conditions))
      .orderBy(desc(auditLogs.createdAt)).limit(Math.min(Math.max(filter.limit ?? 100, 1), 500));
  }
}

/** 平台审计仓储；只能在 withPlatformAdminContext 事务中追加或读取。 */
export class PlatformAuditLogRepository {
  constructor(private readonly tx: TenantTransaction) {}

  async append(input: {
    actorUserId: string;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    outcome: "success" | "denied" | "failure";
    requestId?: string | null;
    metadata?: Record<string, unknown>;
  }) {
    await assertUserExists(this.tx, input.actorUserId);
    return this.tx.insert(platformAuditLogs).values({
      actorType: "platform_admin",
      actorUserId: input.actorUserId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      outcome: input.outcome,
      requestId: input.requestId ?? null,
      metadata: input.metadata ?? {}
    }).returning();
  }

  list(limit = 100) {
    return this.tx.select().from(platformAuditLogs)
      .orderBy(desc(platformAuditLogs.createdAt))
      .limit(Math.min(Math.max(limit, 1), 500));
  }
}

/** 用量仓储；用量是追加事实，不提供覆盖/删除方法。 */
export class UsageRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  record(input: Omit<typeof usageRecords.$inferInsert, "tenantId">) {
    return this.tx.insert(usageRecords).values({ ...input, tenantId: this.tenantId }).returning();
  }
  listMetric(metric: string, from: Date, to: Date) {
    return this.tx.select().from(usageRecords).where(and(
      eq(usageRecords.tenantId, this.tenantId), eq(usageRecords.metric, metric),
      gt(usageRecords.periodEnd, from), lte(usageRecords.periodStart, to)
    )).orderBy(asc(usageRecords.periodStart));
  }
  /** 读取时间窗口内全部计量项，供租户用量汇总；调用方负责分页上限。 */
  list(from: Date, to: Date, metric?: string, limit = 500) {
    return this.tx.select().from(usageRecords).where(and(
      eq(usageRecords.tenantId, this.tenantId),
      gt(usageRecords.periodEnd, from), lte(usageRecords.periodStart, to),
      ...(metric ? [eq(usageRecords.metric, metric)] : [])
    )).orderBy(desc(usageRecords.periodStart)).limit(Math.min(Math.max(limit, 1), 500));
  }
}

/** 配额策略仓储；唯一键为 tenant + metric + period。 */
export class QuotaRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  list() {
    return this.tx.select().from(quotaPolicies).where(eq(quotaPolicies.tenantId, this.tenantId))
      .orderBy(asc(quotaPolicies.metric), asc(quotaPolicies.period));
  }
  get(metric: string, period: "hour" | "day" | "month") {
    return this.tx.select().from(quotaPolicies).where(and(
      eq(quotaPolicies.tenantId, this.tenantId), eq(quotaPolicies.metric, metric), eq(quotaPolicies.period, period)
    )).limit(1);
  }
  upsert(input: Omit<typeof quotaPolicies.$inferInsert, "tenantId" | "id" | "createdAt">) {
    return this.tx.insert(quotaPolicies).values({ ...input, tenantId: this.tenantId })
      .onConflictDoUpdate({
        target: [quotaPolicies.tenantId, quotaPolicies.metric, quotaPolicies.period],
        set: { limitValue: input.limitValue, hardLimit: input.hardLimit, enabled: input.enabled, updatedAt: new Date() }
      }).returning();
  }
}
