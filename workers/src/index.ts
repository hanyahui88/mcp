/**
 * Worker 进程入口。
 *
 * 只消费队列任务并在可信租户上下文中调用应用服务；不注册任何业务处理器时，
 * 任务会以 TASK_PROCESSOR_NOT_FOUND 失败，避免“启动成功但静默丢弃”的假象。
 */
import { pathToFileURL } from "node:url";
import { createDatabase, type DatabaseConnection } from "@mcp/database";
import {
  BullMqQueueConsumer,
  parseQueueConfig,
  type QueueRuntimeOptions
} from "@mcp/queue";
import { logger, shutdownTelemetry } from "@mcp/observability";
import { TaskConsumer, type TaskProcessor } from "./consumers/task-consumer.js";

export interface WorkerRuntime {
  readonly close: () => Promise<void>;
}

/** 处理器按 task.toolId 注册；未知处理器明确失败而不是跳过任务。 */
export type WorkerProcessors = ReadonlyMap<string, TaskProcessor>;

export async function startWorker(
  options: { processors?: WorkerProcessors; workerId?: string } = {}
): Promise<WorkerRuntime> {
  const queueConfig = parseQueueConfig();
  const database = createDatabase();
  const workerId = options.workerId ?? `worker-${process.pid}`;
  const consumer = new BullMqQueueConsumer(queueOptions(queueConfig));
  const taskConsumer = new TaskConsumer({
    database: database.db,
    processors: options.processors ?? new Map(),
    workerId,
    onError: (error) => logger.error("task processing error", {
      errorName: error instanceof Error ? error.name : "unknown"
    })
  });
  await consumer.start((job) => taskConsumer.handle(job));
  logger.info("worker started", { workerId, queue: queueConfig.queueName });

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      await consumer.close();
      await database.close();
    })();
    return closing;
  };
  return { close };
}

function queueOptions(config: ReturnType<typeof parseQueueConfig>): QueueRuntimeOptions {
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