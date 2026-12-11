import { Worker, type ConnectionOptions, type Job } from "bullmq";
import { createTenantContext, type ToolExecutionCommand, type ToolExecutionResult } from "@mcp/core";
import { ToolExecutionCommandSchema } from "@mcp/contracts";
import { logger } from "@mcp/observability";
import { createWorkerToolExecutionRuntime } from "./tool-execution-runtime.js";

export const TOOL_EXECUTION_QUEUE = "tool-execution";

export interface ToolExecutionJobData {
  /** 只接受由 Web 服务端签发的租户上下文快照，不接受客户端提交的 tenant/user 字段。 */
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
  command: ToolExecutionCommand;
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

function restoreTrustedContext(data: ToolExecutionJobData) {
  const context = data.context;
  if (!context || !Array.isArray(context.scopes) || !context.scopes.includes("tools:call") ||
      !Number.isSafeInteger(context.expiresAt) || context.expiresAt <= Date.now()) {
    throw new Error("TOOL_TASK_CONTEXT_INVALID_OR_EXPIRED");
  }
  if (!context.authorizationId || !context.clientId) throw new Error("TOOL_TASK_OAUTH_BINDING_REQUIRED");
  return createTenantContext(context);
}

async function processToolExecutionJob(
  runtime: Awaited<ReturnType<typeof createWorkerToolExecutionRuntime>>,
  job: Job<ToolExecutionJobData>
): Promise<ToolExecutionResult> {
  const parsed = ToolExecutionCommandSchema.safeParse(job.data?.command);
  if (!parsed.success) throw new Error("TOOL_TASK_COMMAND_INVALID");

  // 一次性高风险确认 Token 不允许进入 Redis 持久化队列；高风险执行必须走在线确认链路。
  if (parsed.data.confirmationToken) throw new Error("TOOL_TASK_CONFIRMATION_TOKEN_NOT_QUEUEABLE");

  const context = restoreTrustedContext(job.data);
  const authorization = await runtime.mcpPrincipals.findActiveAuthorizationById({
    tenantId: context.tenantId,
    userId: context.userId,
    authorizationId: context.authorizationId!,
    clientId: context.clientId!,
    issuer: context.issuer
  });
  if (!authorization || !authorization.scopes.includes("tools:call") ||
      authorization.expiresAt.getTime() <= Date.now()) {
    throw new Error("TOOL_TASK_OAUTH_AUTHORIZATION_REVOKED_OR_EXPIRED");
  }

  logger.info("tool execution task started", {
    jobId: job.id,
    tenantId: context.tenantId,
    userId: context.userId,
    toolName: parsed.data.toolName
  });

  const result = await runtime.toolExecution.execute(context, parsed.data);
  logger.info("tool execution task completed", {
    jobId: job.id,
    tenantId: context.tenantId,
    toolName: parsed.data.toolName,
    isError: result.isError === true
  });
  return result;
}

/** 创建 BullMQ consumer；Worker 与 Web 使用相同 ToolExecutionService/OpenBao/Connector 组合。 */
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
    jobId: job?.id,
    errorName: error.name,
    errorMessage: error.message
  }));
  worker.on("error", (error) => logger.error("tool execution worker error", { errorName: error.name }));

  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      // 先停止领取新任务并等待 active job 完成，再关闭 PostgreSQL 连接池。
      await worker.close();
      await runtime.database.close();
    })();
    return closing;
  };
  return { worker, close };
}
