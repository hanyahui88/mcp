import { randomUUID } from "node:crypto";
import {
  AuditLogRepository,
  IdempotencyRepository,
  OutboxRepository,
  TaskRepository,
  withTenantContext,
  type Database,
  type TenantRepository
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import { TenantAccessError, TenantService } from "../tenant/tenant-service";
import {
  TaskModuleError,
  taskRequestHash,
  validateTaskCreateInput,
  type TaskCreateInput
} from "./task-contracts";

/** 同一租户事务内的任务相关仓储集合。 */
interface TaskRepositories {
  readonly tasks: TaskRepository;
  readonly idempotency: IdempotencyRepository;
  readonly outbox: OutboxRepository;
  readonly audit: AuditLogRepository;
}

export class TaskServiceError extends TenantAccessError {
  constructor(code: string, status: number) {
    super(code, status);
    this.name = "TaskServiceError";
  }
}

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

function fail(code: string, status: number): never {
  throw new TaskServiceError(code, status);
}

function mapTaskError(error: unknown): never {
  if (error instanceof TaskServiceError) throw error;
  if (error instanceof TenantAccessError) throw new TaskServiceError(error.code, error.status);
  if (error instanceof TaskModuleError) throw new TaskServiceError(error.code, error.status);
  if (error && typeof error === "object" && "code" in error && error.code === "23505") {
    fail("IDEMPOTENCY_CONFLICT", 409);
  }
  if (error instanceof Error && error.message.startsWith("Logical reference does not exist")) {
    fail("TASK_RESOURCE_NOT_FOUND", 404);
  }
  fail("TASK_OPERATION_FAILED", 500);
}

/** 幂等重放结果；相同键不同请求必须明确冲突，不能静默返回旧任务。 */
function replay<T extends { requestHash: string; status: string; resourceId: string | null }>(
  record: T,
  requestHash: string
): { taskId: string } {
  if (record.requestHash !== requestHash) fail("IDEMPOTENCY_CONFLICT", 409);
  if (record.status === "completed" && record.resourceId) return { taskId: record.resourceId };
  if (record.status === "processing") fail("IDEMPOTENCY_IN_PROGRESS", 409);
  fail("IDEMPOTENCY_FAILED", 409);
}

/**
 * 任务应用服务。
 *
 * PostgreSQL 是任务状态的唯一权威；创建任务、幂等记录和 Outbox 事件在同一
 * 事务内提交，队列投递由 Outbox Dispatcher 异步完成。重复请求返回同一任务，
 * 相同幂等键不同请求摘要返回 IDEMPOTENCY_CONFLICT。
 */
export class TaskService {
  private readonly tenantService: TenantService;

  constructor(private readonly database: Database, tenants: TenantRepository) {
    this.tenantService = new TenantService(tenants);
  }

  private async authorize(session: PlatformSession, tenantId: string, requestId: string) {
    return (await this.tenantService.authorize(session, tenantId, requestId)).actor;
  }

  private repository<T>(tenantId: string, callback: (repos: TaskRepositories) => Promise<T>) {
    return withTenantContext(this.database, tenantId, (tx) => callback({
      tasks: new TaskRepository(tx, tenantId),
      idempotency: new IdempotencyRepository(tx, tenantId),
      outbox: new OutboxRepository(tx, tenantId),
      audit: new AuditLogRepository(tx, tenantId)
    }));
  }

  /** 创建任务；任务、幂等记录和 Outbox 在同一事务内，队列失败不会丢任务。 */
  async create(session: PlatformSession, tenantId: string, value: unknown, requestId: string) {
    try {
      const actor = await this.authorize(session, tenantId, requestId);
      const input = validateTaskCreateInput(value);
      const hash = taskRequestHash(input);
      const scope = "task.create";
      try {
        return await this.repository(tenantId, (repos) =>
          this.createInTransaction(repos, actor.userId, input, hash, scope, requestId));
      } catch (error) {
        // 并发相同幂等键：唯一约束竞争失败后重新读取胜出记录。
        if (error && typeof error === "object" && "code" in error && error.code === "23505") {
          return await this.repository(tenantId, async (repos) => {
            const [existing] = await repos.idempotency.findAny(scope, input.idempotencyKey);
            if (!existing) fail("IDEMPOTENCY_CONFLICT", 409);
            const { taskId } = replay(existing, hash);
            const [task] = await repos.tasks.getById(taskId);
            if (!task) fail("TASK_RESOURCE_NOT_FOUND", 404);
            return { task, replayed: true };
          });
        }
        throw error;
      }
    } catch (error) { mapTaskError(error); }
  }

  private async createInTransaction(
    repos: TaskRepositories,
    userId: string,
    input: TaskCreateInput,
    hash: string,
    scope: string,
    requestId: string
  ) {
    const [existing] = await repos.idempotency.get(scope, input.idempotencyKey);
    if (existing) {
      const { taskId } = replay(existing, hash);
      const [task] = await repos.tasks.getById(taskId);
      if (!task) fail("TASK_RESOURCE_NOT_FOUND", 404);
      return { task, replayed: true };
    }
    const now = new Date();
    const [record] = await repos.idempotency.create({
      scope, idempotencyKey: input.idempotencyKey, requestHash: hash,
      status: "processing", expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS)
    });
    const [task] = await repos.tasks.create({
      id: randomUUID(), createdBy: userId,
      connectionId: input.connectionId, toolId: input.toolId, toolVersionId: input.toolVersionId,
      input: input.input, status: "queued",
      scheduledAt: input.scheduledAt ?? now, expiresAt: input.expiresAt
    });
    if (!task) fail("TASK_OPERATION_FAILED", 500);
    await repos.outbox.enqueue({
      aggregateType: "task", aggregateId: task.id, eventType: "task.queued",
      payload: { taskId: task.id }, availableAt: input.scheduledAt ?? now
    });
    if (record) await repos.idempotency.complete(record.id, { taskId: task.id }, { type: "task", id: task.id });
    await repos.audit.append({
      actorType: "user", actorUserId: userId, action: "task.created",
      resourceType: "task", resourceId: task.id, outcome: "success", requestId,
      metadata: { toolId: input.toolId, toolVersionId: input.toolVersionId }
    });
    return { task, replayed: false };
  }

  async list(session: PlatformSession, tenantId: string, requestId: string, limit = 50) {
    try {
      await this.authorize(session, tenantId, requestId);
      return await this.repository(tenantId, (repos) => repos.tasks.list(limit));
    } catch (error) { mapTaskError(error); }
  }

  async get(session: PlatformSession, tenantId: string, taskId: string, requestId: string) {
    try {
      await this.authorize(session, tenantId, requestId);
      return await this.repository(tenantId, async (repos) => {
        const [task] = await repos.tasks.getById(taskId);
        if (!task) fail("TASK_NOT_FOUND", 404);
        return { task, attempts: await repos.tasks.listAttempts(taskId) };
      });
    } catch (error) { mapTaskError(error); }
  }

  /** 只取消 queued 任务；running 任务由 Worker 协作检查，当前阶段明确拒绝。 */
  async cancel(session: PlatformSession, tenantId: string, taskId: string, requestId: string) {
    try {
      const actor = await this.authorize(session, tenantId, requestId);
      return await this.repository(tenantId, async (repos) => {
        const [task] = await repos.tasks.getById(taskId);
        if (!task) fail("TASK_NOT_FOUND", 404);
        if (task.status !== "queued") fail("TASK_NOT_CANCELLABLE", 409);
        const [cancelled] = await repos.tasks.cancel(taskId);
        if (!cancelled) fail("TASK_NOT_CANCELLABLE", 409);
        await repos.outbox.enqueue({
          aggregateType: "task", aggregateId: taskId, eventType: "task.cancelled",
          payload: { taskId }, availableAt: new Date()
        });
        await repos.audit.append({
          actorType: "user", actorUserId: actor.userId, action: "task.cancelled",
          resourceType: "task", resourceId: taskId, outcome: "success", requestId, metadata: {}
        });
        return cancelled;
      });
    } catch (error) { mapTaskError(error); }
  }

  /** 供 Worker 在可信租户上下文中重新读取任务；不信任队列消息中的业务字段。 */
  loadForExecution(tenantId: string, taskId: string) {
    return this.repository(tenantId, async (repos) => {
      const [task] = await repos.tasks.getById(taskId);
      return task ?? null;
    });
  }
}