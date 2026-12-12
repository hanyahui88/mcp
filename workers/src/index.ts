/**
 * Worker 进程入口：BullMQ 消费、PostgreSQL Outbox 分发和统一 Tool Processor。
 * Worker 常规数据库账号保留 RLS；全租户 Outbox 扫描只使用列权限受限的专用账号。
 */
import { pathToFileURL } from "node:url";
import { createDatabase, OutboxDispatchRepository, OpenApiImportRepository, TaskRepository, withTenantContext, type DatabaseConnection } from "@mcp/database";
import {
  BullMqQueueConsumer,
  BullMqQueuePublisher,
  parseQueueConfig,
  type QueueRuntimeOptions
} from "@mcp/queue";
import { logger, shutdownTelemetry } from "@mcp/observability";
import { TaskConsumer, type TaskProcessor } from "./consumers/task-consumer.js";
import { OutboxDispatcher } from "./consumers/outbox-dispatcher.js";
import {
  parseWorkerInternalApiConfig,
  WorkerInternalApiClient
} from "./internal-api/task-execution-client.js";
import { createToolExecutionTaskProcessor } from "./processors/tool-execution.js";
import { createOpenApiImportProcessor } from "./processors/openapi-import.js";
import { OpenApiImportConsumer } from "./consumers/openapi-import-consumer.js";
import { logWorkerStartup } from "./bootstrap.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface WorkerRuntime {
  readonly close: () => Promise<void>;
}

/** 可按 toolId 覆盖默认 SaaS Tool Processor；未知 toolId 仍走统一执行入口。 */
export type WorkerProcessors = ReadonlyMap<string, TaskProcessor>;

export async function startWorker(
  options: {
    processors?: WorkerProcessors;
    defaultProcessor?: TaskProcessor;
    internalApiClient?: WorkerInternalApiClient;
    workerId?: string;
  } = {}
): Promise<WorkerRuntime> {
  const queueConfig = parseQueueConfig();
  const workerId = options.workerId ?? `worker-${process.pid}`;
  const pollIntervalMs = positiveEnv("OUTBOX_POLL_INTERVAL_MS", 1_000, 100, 60_000);
  const batchSize = positiveEnv("OUTBOX_BATCH_SIZE", 100, 1, 500);
  const leaseMs = positiveEnv("OUTBOX_LEASE_MS", 60_000, 5_000, 600_000);
  const taskAttemptLeaseMs = positiveEnv("TASK_ATTEMPT_LEASE_MS", 45_000, 10_000, 300_000);
  const taskAttemptHeartbeatMs = positiveEnv("TASK_ATTEMPT_HEARTBEAT_MS", 10_000, 1_000, 100_000);
  if (taskAttemptHeartbeatMs >= taskAttemptLeaseMs / 2) {
    throw new Error("TASK_ATTEMPT_HEARTBEAT_MS must be less than half TASK_ATTEMPT_LEASE_MS");
  }
  const defaultProcessor = options.defaultProcessor ?? createToolExecutionTaskProcessor(
    options.internalApiClient ?? new WorkerInternalApiClient(parseWorkerInternalApiConfig())
  );
  const outboxUrl = requireOutboxDatabaseUrl();
  const database = createDatabase();
  const outboxDatabase = createDatabase({
    ...process.env, DATABASE_URL: outboxUrl, DB_POOL_MAX: "2"
  });
  const queueOptions = createQueueOptions(queueConfig);
  const publisher = new BullMqQueuePublisher(queueOptions);
  const consumer = new BullMqQueueConsumer(queueOptions);
  const openApiImportConsumer = new OpenApiImportConsumer({ database: database.db, processor: createOpenApiImportProcessor(options.internalApiClient ?? new WorkerInternalApiClient(parseWorkerInternalApiConfig())), workerId });
  const taskConsumer = new TaskConsumer({
    database: database.db,
    processors: options.processors ?? new Map(),
    defaultProcessor,
    workerId,
    leaseMs: taskAttemptLeaseMs,
    heartbeatIntervalMs: taskAttemptHeartbeatMs,
    onError: (error) => logger.error("task processing error", {
      errorName: error instanceof Error ? error.name : "unknown"
    })
  });
  const dispatcher = new OutboxDispatcher(
    new OutboxDispatchRepository(outboxDatabase.db),
    publisher,
    {
      pollIntervalMs, batchSize, leaseMs,
      onError: (error) => logger.error("outbox dispatcher error", {
        errorName: error instanceof Error ? error.name : "unknown"
      }),
      onDeadEvent: async (event) => {
        if (!UUID.test(event.aggregateId)) return;
        if (event.aggregateType === "task") {
          await withTenantContext(database.db, event.tenantId, (tx) =>
            new TaskRepository(tx, event.tenantId).failQueued(event.aggregateId, {
              code: "TASK_QUEUE_DISPATCH_FAILED", message: "任务未能进入队列"
            }));
        } else if (event.aggregateType === "openapi_import") {
          await withTenantContext(database.db, event.tenantId, (tx) =>
            new OpenApiImportRepository(tx, event.tenantId).fail(event.aggregateId, {
              code: "OPENAPI_QUEUE_DISPATCH_FAILED", message: "OpenAPI 导入未能进入队列"
            }));
        }
      }
    }
  );

  try {
    await consumer.start(async (job) => {
      if (job.name === "task.execute") return taskConsumer.handle(job);
      if (job.name === "openapi.import.execute") return openApiImportConsumer.handle(job);
    });
    dispatcher.start();
    logWorkerStartup();
    logger.info("worker started", {
      workerId, queue: queueConfig.queueName, outboxPolling: true, processors: "tool-execution,openapi-import"
    });
  } catch (error) {
    await dispatcher.stop().catch(() => undefined);
    await consumer.close().catch(() => undefined);
    await publisher.close().catch(() => undefined);
    await outboxDatabase.close().catch(() => undefined);
    await database.close().catch(() => undefined);
    throw error;
  }

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      await dispatcher.stop();
      await consumer.close();
      await publisher.close();
      await outboxDatabase.close();
      await database.close();
    })();
    return closing;
  };
  return { close };
}

function requireOutboxDatabaseUrl(): string {
  const value = process.env.OUTBOX_DATABASE_URL?.trim();
  if (!value) throw new Error("Missing OUTBOX_DATABASE_URL; use the dedicated outbox-only database role");
  let outbox: URL;
  let application: URL;
  try {
    outbox = new URL(value);
    application = new URL(process.env.DATABASE_URL ?? "");
  } catch {
    throw new Error("DATABASE_URL or OUTBOX_DATABASE_URL is invalid");
  }
  if (!["postgres:", "postgresql:"].includes(outbox.protocol) ||
      !outbox.username || outbox.username === application.username) {
    throw new Error("OUTBOX_DATABASE_URL must use a dedicated PostgreSQL login, different from DATABASE_URL");
  }
  return value;
}

function positiveEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function createQueueOptions(config: ReturnType<typeof parseQueueConfig>): QueueRuntimeOptions {
  return {
    redisUrl: config.redisUrl,
    queueName: config.queueName,
    concurrency: config.concurrency,
    onError: (error) => logger.error("queue consumer error", {
      errorName: error instanceof Error ? error.name : "unknown"
    })
  };
}

/** 仅直接执行入口时启动进程；导入模块用于测试/组合时不产生副作用。 */
const isMain = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (isMain) {
  let runtime: WorkerRuntime | undefined;
  const shutdown = async (signal: string) => {
    logger.info("worker shutting down", { signal });
    try {
      await runtime?.close();
    } finally {
      await shutdownTelemetry();
      process.exit(0);
    }
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
  startWorker().then((started) => { runtime = started; }).catch((error: unknown) => {
    logger.error("worker failed to start", {
      errorName: error instanceof Error ? error.name : "unknown"
    });
    process.exit(1);
  });
}

export type { DatabaseConnection };
