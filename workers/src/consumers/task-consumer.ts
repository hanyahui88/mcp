import {
  OutboxRepository,
  TaskRepository,
  TenantRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import {
  createTenantContext,
  nextRetryDelay,
  type TenantContext
} from "@mcp/core";
import { logger } from "@mcp/observability";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RETRYABLE_CODES = new Set([
  "TIMEOUT", "UPSTREAM_TIMEOUT", "UPSTREAM_ERROR", "UPSTREAM_UNAVAILABLE",
  "RATE_LIMITED", "CONCURRENCY_LIMIT", "DNS_RESOLUTION_FAILED", "INTERNAL_ERROR"
]);
const TERMINAL_STATUSES = new Set(["succeeded", "failed", "cancelled", "expired"]);

type TaskRow = Awaited<ReturnType<TaskRepository["getById"]>>[number];

/** 队列消息只允许携带任务引用；tenantId 仅作为 RLS 查询提示，不作为身份来源。 */
export interface TaskJobPayload {
  readonly tenantId: string;
  readonly taskId: string;
}

export interface TaskProcessorContext {
  readonly tenant: TenantContext;
  readonly task: TaskRow;
  readonly attemptNumber: number;
  readonly workerId: string;
}

export interface TaskProcessor {
  execute(context: TaskProcessorContext): Promise<unknown>;
}

export interface TaskConsumerDependencies {
  readonly database: Database;
  readonly processors: ReadonlyMap<string, TaskProcessor>;
  readonly defaultProcessor?: TaskProcessor;
  readonly workerId: string;
  readonly maxAttempts?: number;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

function parsePayload(payload: unknown): TaskJobPayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = payload as Record<string, unknown>;
  if (typeof value.tenantId !== "string" || !UUID.test(value.tenantId)) return null;
  if (typeof value.taskId !== "string" || !UUID.test(value.taskId)) return null;
  return { tenantId: value.tenantId, taskId: value.taskId };
}

function safeError(error: unknown): { code: string; message: string } {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code.slice(0, 80)
    : "TASK_EXECUTION_FAILED";
  return { code, message: "任务执行失败" };
}

function isRetryable(error: unknown): boolean {
  if (error && typeof error === "object" && "retryable" in error) return error.retryable === true;
  return Boolean(error && typeof error === "object" && "code" in error &&
    typeof error.code === "string" && RETRYABLE_CODES.has(error.code));
}

/**
 * 任务消费者。
 *
 * 队列消息只作为“去数据库取任务”的提示：Worker 在消息指定的租户上下文中
 * 重新读取任务行，验证状态后原子认领并重建可信 TenantContext。重复消息、
 * 已终态或跨租户任务会被安全忽略；可重试失败写回 queued + Outbox，由
 * Outbox Dispatcher 重新投递。
 */
export class TaskConsumer {
  private readonly maxAttempts: number;
  private readonly now: () => Date;
  private readonly onError: (error: unknown) => void;
  private readonly tenants: TenantRepository;

  constructor(private readonly deps: TaskConsumerDependencies) {
    this.tenants = new TenantRepository(deps.database);
    if (!deps.workerId || deps.workerId.length > 160) throw new Error("workerId is invalid");
    this.maxAttempts = deps.maxAttempts ?? 5;
    this.now = deps.now ?? (() => new Date());
    this.onError = deps.onError ?? ((error) => logger.error("task consumer error", {
      errorName: error instanceof Error ? error.name : "unknown"
    }));
  }

  async handle(job: { name: string; payload: unknown }): Promise<void> {
    if (job.name !== "task.execute") return;
    const payload = parsePayload(job.payload);
    if (!payload) return;
    const task = await this.loadTask(payload);
    if (!task || TERMINAL_STATUSES.has(task.status)) return;
    if (task.expiresAt && task.expiresAt.getTime() <= this.now().getTime()) {
      await this.expire(payload.tenantId, task.id);
      return;
    }
    // 延迟任务即使被提前投递也不能执行；由 Outbox 按 availableAt 重新调度。
    if (task.scheduledAt.getTime() > this.now().getTime()) return;
    if (task.status !== "queued") return;
    const claim = await withTenantContext(this.deps.database, payload.tenantId, (tx) =>
      new TaskRepository(tx, payload.tenantId).claimForExecution(task.id, this.deps.workerId));
    if (!claim?.claimed || !claim.attempt) return;
    try {
      await this.execute(payload.tenantId, claim.task, claim.attempt.id, claim.attempt.attemptNumber);
    } catch (error) {
      await this.failOrRetry(payload.tenantId, claim.task.id, claim.attempt.id,
        claim.attempt.attemptNumber, error);
    }
  }

  private async loadTask(payload: TaskJobPayload): Promise<TaskRow | null> {
    const rows = await withTenantContext(this.deps.database, payload.tenantId, (tx) =>
      new TaskRepository(tx, payload.tenantId).getById(payload.taskId));
    const task = rows[0];
    // 任务行必须属于消息提示的租户；否则视为伪造/过期消息。
    return task && task.tenantId === payload.tenantId ? task : null;
  }

  private async expire(tenantId: string, taskId: string): Promise<void> {
    await withTenantContext(this.deps.database, tenantId, async (tx) => {
      const tasks = new TaskRepository(tx, tenantId);
      await tasks.expire(taskId);
      await tasks.failRunningAttempts(taskId, { code: "TASK_EXPIRED", message: "任务已过期" });
    });
  }

  private async execute(tenantId: string, task: TaskRow, attemptId: string, attemptNumber: number): Promise<void> {
    // 执行前复核任务创建者仍是有效成员，防止成员撤销后继续执行旧任务。
    const membership = await this.tenants.resolveMembership(task.createdBy, tenantId);
    if (!membership) {
      throw Object.assign(new Error("membership revoked"), { code: "TASK_TENANT_MEMBERSHIP_REVOKED" });
    }
    const processor = this.deps.processors.get(task.toolId) ?? this.deps.defaultProcessor;
    if (!processor) throw Object.assign(new Error("processor not found"), { code: "TASK_PROCESSOR_NOT_FOUND" });
    const now = this.now();
    const tenant = createTenantContext({
      tenantId, userId: task.createdBy,
      issuer: "https://worker.internal", platformSubject: `worker:${this.deps.workerId}`,
      scopes: [], requestId: `worker-${task.id}-${attemptNumber}`,
      expiresAt: now.getTime() + 5 * 60 * 1000
    });
    const output = await processor.execute({ tenant, task, attemptNumber, workerId: this.deps.workerId });
    await withTenantContext(this.deps.database, tenantId, async (tx) => {
      const tasks = new TaskRepository(tx, tenantId);
      await tasks.complete(task.id, output);
      await tasks.finishAttempt(attemptId, "succeeded");
    });
  }

  private async failOrRetry(
    tenantId: string, taskId: string, attemptId: string, attemptNumber: number, error: unknown
  ): Promise<void> {
    this.onError(error);
    const errorInfo = safeError(error);
    if (!isRetryable(error) || attemptNumber >= this.maxAttempts) {
      await withTenantContext(this.deps.database, tenantId, async (tx) => {
        const tasks = new TaskRepository(tx, tenantId);
        await tasks.fail(taskId, errorInfo);
        await tasks.finishAttempt(attemptId, "failed", errorInfo);
      });
      return;
    }
    const retryAt = new Date(this.now().getTime() + nextRetryDelay(attemptNumber));
    await withTenantContext(this.deps.database, tenantId, async (tx) => {
      const tasks = new TaskRepository(tx, tenantId);
      await tasks.requeue(taskId, retryAt);
      await tasks.finishAttempt(attemptId, "failed", errorInfo);
      // 重试投递走 Outbox，避免数据库状态与队列投递不一致。
      await new OutboxRepository(tx, tenantId).enqueue({
        aggregateType: "task", aggregateId: taskId, eventType: "task.queued",
        payload: { taskId }, availableAt: retryAt
      });
    });
  }
}