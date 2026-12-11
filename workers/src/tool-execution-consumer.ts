import { randomUUID } from "node:crypto";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import { createTenantContext, type TenantContext, type ToolExecutionCommand, type ToolExecutionResult } from "@mcp/core";
import { ToolExecutionCommandSchema } from "@mcp/contracts";
import { TaskRepository, withTenantContext } from "@mcp/database";
import { logger } from "@mcp/observability";
import { createWorkerToolExecutionRuntime } from "./tool-execution-runtime.js";

export const TOOL_EXECUTION_QUEUE = "tool-execution";

export interface ToolExecutionJobData {
  /** 只包含 Outbox 投递的任务引用；业务参数和身份快照仅从 RLS 保护的 PostgreSQL 任务行读取。 */
  taskId: string;
  tenantId: string;
  /** 重试代数；首次投递为 1，安全回收后递增。 */
  attemptNumber?: number;
}

interface StoredTaskInput {
  command: ToolExecutionCommand;
  context: {
    tenantId: string;
    userId: string;
    issuer: string;
    platformSubject: string;
    clientId?: string;
    authorizationId?: string;
    scopes: string[];
    requestId: string;
    expiresAt: number;
  };
}

function redisConnection(redisUrl: string): ConnectionOptions {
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
    maxRetriesPerRequest: null,
    enableReadyCheck: true
  };
}

function isStoredTaskInput(value: unknown): value is StoredTaskInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  if (!input.context || typeof input.context !== "object" || Array.isArray(input.context)) return false;
  const context = input.context as Record<string, unknown>;
  return typeof context.tenantId === "string" &&
    typeof context.userId === "string" &&
    typeof context.issuer === "string" &&
    typeof context.platformSubject === "string" &&
    Array.isArray(context.scopes) && context.scopes.every((scope) => typeof scope === "string") &&
    typeof context.requestId === "string" &&
    typeof context.expiresAt === "number" &&
    input.command !== undefined;
}

function restoreTrustedContext(input: StoredTaskInput, tenantId: string): TenantContext {
  if (input.context.tenantId !== tenantId || !Number.isSafeInteger(input.context.expiresAt) ||
      input.context.expiresAt <= Date.now()) {
    throw new Error("TOOL_TASK_CONTEXT_INVALID_OR_EXPIRED");
  }
  if (input.context.authorizationId || input.context.clientId) {
    if (!input.context.authorizationId || !input.context.clientId ||
        !input.context.scopes.includes("tools:call")) {
      throw new Error("TOOL_TASK_OAUTH_BINDING_REQUIRED");
    }
  }
  return createTenantContext(input.context);
}

const delay = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function failQueuedTask(
  runtime: Awaited<ReturnType<typeof createWorkerToolExecutionRuntime>>,
  tenantId: string,
  taskId: string,
  code: string
) {
  await withTenantContext(runtime.database.db, tenantId, async (transaction) => {
    await new TaskRepository(transaction, tenantId).failQueued(taskId, code);
  });
}

async function processToolExecutionJob(
  runtime: Awaited<ReturnType<typeof createWorkerToolExecutionRuntime>>,
  job: Job<ToolExecutionJobData>
): Promise<ToolExecutionResult> {
  const { taskId, tenantId } = job.data ?? {};
  if (typeof taskId !== "string" || typeof tenantId !== "string") throw new Error("TOOL_TASK_REFERENCE_INVALID");

  const task = await withTenantContext(runtime.database.db, tenantId, async (transaction) => {
    const [row] = await new TaskRepository(transaction, tenantId).getById(taskId);
    return row ?? null;
  });
  if (!task || task.status !== "queued") {
    return { isError: true, output: { code: task?.status === "cancelled" ? "TASK_CANCELLED" : "TASK_NOT_QUEUED" } };
  }
  if (task.expiresAt && task.expiresAt.getTime() <= Date.now()) {
    await withTenantContext(runtime.database.db, tenantId, async (transaction) => {
      await new TaskRepository(transaction, tenantId).expireQueued(taskId);
    });
    return { isError: true, output: { code: "TASK_EXPIRED" } };
  }
  let parsed: ToolExecutionCommand;
  let context: TenantContext;
  try {
    if (!isStoredTaskInput(task.input)) throw new Error("TOOL_TASK_PAYLOAD_INVALID");
    const parsedCommand = ToolExecutionCommandSchema.safeParse(task.input.command);
    if (!parsedCommand.success) throw new Error("TOOL_TASK_COMMAND_INVALID");
    if (parsedCommand.data.confirmationToken) throw new Error("TOOL_TASK_CONFIRMATION_TOKEN_NOT_QUEUEABLE");

    context = restoreTrustedContext(task.input, tenantId);
    if (context.authorizationId && context.clientId) {
      const authorization = await runtime.mcpPrincipals.findActiveAuthorizationById({
        tenantId,
        userId: context.userId,
        authorizationId: context.authorizationId,
        clientId: context.clientId,
        issuer: context.issuer
      });
      if (!authorization || !authorization.scopes.includes("tools:call") ||
          authorization.expiresAt.getTime() <= Date.now()) {
        throw new Error("TOOL_TASK_OAUTH_AUTHORIZATION_REVOKED_OR_EXPIRED");
      }
    }
    parsed = parsedCommand.data;
  } catch (error) {
    const code = error instanceof Error ? error.message.slice(0, 80) : "TOOL_TASK_PREFLIGHT_FAILED";
    await failQueuedTask(runtime, tenantId, taskId, code);
    return { isError: true, output: { code } };
  }

  const attemptNumber = job.data.attemptNumber ?? 1;
  if (!Number.isSafeInteger(attemptNumber) || attemptNumber < 1) {
    await failQueuedTask(runtime, tenantId, taskId, "TOOL_TASK_ATTEMPT_NUMBER_INVALID");
    return { isError: true, output: { code: "TOOL_TASK_ATTEMPT_NUMBER_INVALID" } };
  }
  const claimedAttempt = await withTenantContext(runtime.database.db, tenantId, async (transaction) => {
    const repository = new TaskRepository(transaction, tenantId);
    const [claimed] = await repository.markRunning(taskId);
    if (!claimed) return null;
    const [attempt] = await repository.createAttempt({
      id: randomUUID(),
      taskId,
      attemptNumber,
      workerId: process.env.HOSTNAME ?? "tool-execution-worker",
      status: "running"
    });
    return attempt ?? null;
  });
  if (!claimedAttempt) return { isError: true, output: { code: "TASK_ALREADY_CLAIMED_OR_CANCELLED" } };
  const attempt = claimedAttempt;

  const controller = new AbortController();
  let monitorStopped = false;
  let lastHeartbeatAt = Date.now();
  const heartbeatIntervalMs = 15_000;
  const cancellationMonitor = (async () => {
    while (!monitorStopped && !controller.signal.aborted) {
      await delay(500);
      if (monitorStopped || controller.signal.aborted) break;
      try {
        const shouldHeartbeat = Date.now() - lastHeartbeatAt >= heartbeatIntervalMs;
        const state = await withTenantContext(runtime.database.db, tenantId, async (transaction) => {
          const repository = new TaskRepository(transaction, tenantId);
          const [heartbeat] = shouldHeartbeat ? await repository.touchRunning(taskId) : [undefined];
          const [current] = await repository.getById(taskId);
          return {
            alive: current?.status === "running" && (!shouldHeartbeat || Boolean(heartbeat)),
            status: current?.status ?? null
          };
        });
        if (!state.alive) {
          controller.abort(new Error(state.status === "cancelled" ? "TASK_CANCELLED" : "TASK_NO_LONGER_RUNNING"));
          break;
        }
        if (shouldHeartbeat) lastHeartbeatAt = Date.now();
      } catch {
        // 无法确认取消状态时中止外部请求，避免任务继续无监督运行。
        controller.abort(new Error("TASK_CANCELLATION_CHECK_FAILED"));
        break;
      }
    }
  })();

  logger.info("tool execution task started", {
    taskId, jobId: job.id, tenantId, userId: context.userId, toolName: parsed.toolName
  });

  try {
    // 持久化执行边界后才允许触达上游；崩溃恢复据此区分可安全重入与结果不确定。
    const [executionStarted] = await withTenantContext(runtime.database.db, tenantId, async (transaction) =>
      new TaskRepository(transaction, tenantId).markAttemptExecutionStarted(attempt.id));
    if (!executionStarted) throw new Error("TASK_ATTEMPT_START_MARKER_FAILED");
    const result = await runtime.toolExecution.execute(context, parsed, { signal: controller.signal });
    monitorStopped = true;
    await cancellationMonitor;
    const cancellationReason = controller.signal.reason;
    const cancelled = cancellationReason instanceof Error && cancellationReason.message === "TASK_CANCELLED";
    const status = cancelled ? "cancelled" : controller.signal.aborted || result.isError === true ? "failed" : "succeeded";
    await withTenantContext(runtime.database.db, tenantId, async (transaction) => {
      const repository = new TaskRepository(transaction, tenantId);
      await repository.finish(taskId, {
        status,
        output: result.output ?? null,
        ...(result.isError ? { error: { code: "TOOL_EXECUTION_FAILED", message: "Tool execution returned an error" } } : {})
      });
      if (attempt) await repository.finishAttempt(attempt.id, status === "succeeded" ? "succeeded" : status === "cancelled" ? "cancelled" : "failed");
    });
    logger.info("tool execution task finished", { taskId, tenantId, status });
    return result;
  } catch (error) {
    monitorStopped = true;
    await cancellationMonitor;
    const cancellationReason = controller.signal.reason;
    const cancellationCheckFailed = cancellationReason instanceof Error &&
      cancellationReason.message === "TASK_CANCELLATION_CHECK_FAILED";
    const cancelled = !cancellationCheckFailed && (
      (cancellationReason instanceof Error && cancellationReason.message === "TASK_CANCELLED") ||
      (error instanceof Error && error.message === "TOOL_EXECUTION_CANCELLED")
    );
    const code = cancellationCheckFailed ? "TASK_CANCELLATION_CHECK_FAILED"
      : cancelled ? "TASK_CANCELLED"
      : error instanceof Error ? error.message.slice(0, 80) : "TOOL_EXECUTION_FAILED";
    await withTenantContext(runtime.database.db, tenantId, async (transaction) => {
      const repository = new TaskRepository(transaction, tenantId);
      await repository.finish(taskId, {
        status: cancelled ? "cancelled" : "failed",
        error: { code, message: cancelled ? "Task was cancelled" : "Tool execution failed" }
      });
      if (attempt) await repository.finishAttempt(attempt.id, cancelled ? "cancelled" : "failed", {
        code, message: cancelled ? "Task was cancelled" : "Tool execution failed"
      });
    });
    throw error;
  }
}

/** BullMQ consumer；任务业务状态由 PostgreSQL tasks 表维护，Redis 只传 taskId/tenantId。 */
export async function startToolExecutionWorker(options: {
  redisUrl?: string;
  concurrency?: number;
} = {}) {
  const redisUrl = options.redisUrl ?? process.env.REDIS_URL;
  if (!redisUrl) throw new Error("REDIS_URL is required for the tool execution worker");
  const concurrency = options.concurrency ?? Number(process.env.TOOL_EXECUTION_WORKER_CONCURRENCY ?? "5");
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 100) {
    throw new Error("TOOL_EXECUTION_WORKER_CONCURRENCY must be between 1 and 100");
  }

  const runtime = await createWorkerToolExecutionRuntime();
  const worker = new Worker<ToolExecutionJobData, ToolExecutionResult>(
    TOOL_EXECUTION_QUEUE,
    (job) => processToolExecutionJob(runtime, job),
    { connection: redisConnection(redisUrl), concurrency }
  );

  worker.on("completed", (job) => logger.info("tool execution job acknowledged", { jobId: job.id }));
  worker.on("failed", (job, error) => logger.error("tool execution job failed", {
    jobId: job?.id, errorName: error.name
  }));
  worker.on("error", (error) => logger.error("tool execution worker error", { errorName: error.name }));

  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      await worker.close();
      await runtime.database.close();
    })();
    return closing;
  };
  return { worker, close };
}
