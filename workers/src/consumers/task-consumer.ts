import {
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
  readonly leaseMs?: number;
  readonly heartbeatIntervalMs?: number;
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
  private readonly leaseMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly onError: (error: unknown) => void;
  private readonly tenants: TenantRepository;

  constructor(private readonly deps: TaskConsumerDependencies) {
    this.tenants = new TenantRepository(deps.database);
    if (!deps.workerId || deps.workerId.length > 160) throw new Error("workerId is invalid");
    this.maxAttempts = deps.maxAttempts ?? 5;
    this.leaseMs = deps.leaseMs ?? 45_000;
    this.heartbeatIntervalMs = deps.heartbeatIntervalMs ?? 10_000;
    if (!Number.isInteger(this.leaseMs) || this.leaseMs < 10_000 ||
        !Number.isInteger(this.heartbeatIntervalMs) || this.heartbeatIntervalMs < 1_000 ||
        this.heartbeatIntervalMs >= this.leaseMs / 2) {
      throw new Error("Task attempt lease/heartbeat configuration is invalid");
    }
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
    if (task.status === "queued" && task.scheduledAt.getTime() > this.now().getTime()) return;
    const now = this.now();
    const claim = await withTenantContext(this.deps.database, payload.tenantId, (tx) =>
      new TaskRepository(tx, payload.tenantId).claimForExecution(
        task.id, this.deps.workerId, now, new Date(now.getTime() - this.leaseMs), this.maxAttempts
      ));
    if (!claim?.claimed || !claim.attempt) return;
    let upstreamStarted = false;
    try {
      await this.execute(payload.tenantId, claim.task, claim.attempt.id, claim.attempt.attemptNumber,
        () => { upstreamStarted = true; });
    } catch (error) {
      await this.failOrRetry(payload.tenantId, claim.task.id, claim.attempt.id,
        claim.attempt.attemptNumber, error, upstreamStarted);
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

  private async execute(
    tenantId: string, task: TaskRow, attemptId: string, attemptNumber: number,
    onUpstreamStart: () => void
  ): Promise<void> {
    const stopHeartbeat = this.startHeartbeat(tenantId, attemptId);
    try {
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
      const started = await withTenantContext(this.deps.database, tenantId, (tx) =>
        new TaskRepository(tx, tenantId).markExecutionStarted(attemptId, this.now()));
      if (!started.length) {
        throw Object.assign(new Error("task attempt lease is no longer active"), {
          code: "TASK_ATTEMPT_LEASE_LOST"
        });
      }
      onUpstreamStart();
      const output = await processor.execute({ tenant, task, attemptNumber, workerId: this.deps.workerId });
      await withTenantContext(this.deps.database, tenantId, (tx) =>
        new TaskRepository(tx, tenantId).completeAttempt(task.id, attemptId, output));
    } finally {
      await stopHeartbeat();
    }
  }

  /** 周期续租；Attempt 进入终态后，后续心跳自然成为 no-op。 */
  private startHeartbeat(tenantId: string, attemptId: string): () => Promise<void> {
    let inFlight: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = withTenantContext(this.deps.database, tenantId, (tx) =>
        new TaskRepository(tx, tenantId).heartbeatAttempt(attemptId, this.now()))
        .then((rows) => {
          if (!rows.length) this.onError(Object.assign(new Error("task attempt lease is no longer active"), {
            code: "TASK_ATTEMPT_LEASE_LOST"
          }));
        })
        .catch((error: unknown) => this.onError(error))
        .finally(() => { inFlight = undefined; });
    }, this.heartbeatIntervalMs);
    return async () => {
      clearInterval(timer);
      await inFlight;
    };
  }

  private async failOrRetry(
    tenantId: string, taskId: string, attemptId: string, attemptNumber: number,
    error: unknown, upstreamStarted: boolean
  ): Promise<void> {
    this.onError(error);
    const errorInfo = safeError(error);
    // 已开始执行后只有显式声明“未触达上游”的错误才允许重试，避免重复副作用。
    const retryable = upstreamStarted
      ? Boolean(error && typeof error === "object" && "safeToRetry" in error && error.safeToRetry === true)
      : isRetryable(error);
    const retryAt = retryable && attemptNumber < this.maxAttempts
      ? new Date(this.now().getTime() + nextRetryDelay(attemptNumber))
      : undefined;
    await withTenantContext(this.deps.database, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).failAttempt(taskId, attemptId, errorInfo, retryAt));
  }
}