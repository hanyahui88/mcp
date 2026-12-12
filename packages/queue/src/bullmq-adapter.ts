import { Queue, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import type {
  QueueConsumer,
  QueueHandler,
  QueueJob,
  QueuePublisher,
  QueuePublishOptions,
  QueueRuntimeOptions
} from "./ports.js";

/** BullMQ 使用独立 Redis 连接；maxRetriesPerRequest=null 是 Worker 阻塞命令要求。 */
function createConnection(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false
  });
}

/** BullMQ 发布器；只负责投递，业务状态仍以 PostgreSQL Outbox/Task 为准。 */
export class BullMqQueuePublisher implements QueuePublisher {
  private readonly connection: Redis;
  private readonly queue: Queue;

  constructor(private readonly options: QueueRuntimeOptions) {
    this.connection = createConnection(options.redisUrl);
    this.queue = new Queue(options.queueName, {
      connection: this.connection,
      defaultJobOptions: {
        // 重试由任务/Outbox 状态机决定；BullMQ 不作为业务重试权威。
        attempts: 1,
        removeOnComplete: { count: 1000, age: 24 * 3600 },
        removeOnFail: { count: 5000, age: 7 * 24 * 3600 }
      }
    });
  }

  async publish(name: string, payload: unknown, options: QueuePublishOptions = {}) {
    const job = await this.queue.add(name, payload, {
      ...(options.jobId ? { jobId: options.jobId } : {}),
      ...(options.delayMs ? { delay: options.delayMs } : {}),
      ...(options.attempts && options.attempts > 1 ? {
        attempts: options.attempts,
        backoff: { type: "exponential", delay: options.backoffMs ?? 1_000 }
      } : {})
    });
    return { jobId: job.id };
  }

  async close(): Promise<void> {
    await this.queue.close();
    await this.connection.quit();
  }
}

/** BullMQ 消费者；处理器负责业务幂等，Worker 只做生命周期和错误上报。 */
export class BullMqQueueConsumer implements QueueConsumer {
  private readonly connection: Redis;
  private worker: Worker | undefined;

  constructor(private readonly options: QueueRuntimeOptions) {
    this.connection = createConnection(options.redisUrl);
  }

  async start(handler: QueueHandler): Promise<void> {
    if (this.worker) throw new Error("Queue consumer already started");
    this.worker = new Worker(
      this.options.queueName,
      async (job: Job) => handler(toQueueJob(job)),
      {
        connection: this.connection,
        concurrency: this.options.concurrency,
        lockDuration: 30_000,
        stalledInterval: 30_000,
        maxStalledCount: 10
      }
    );
    this.worker.on("failed", (job, error) => {
      this.options.onError?.(new Error(`queue job failed: ${job?.name ?? "unknown"}`, { cause: error }));
    });
    this.worker.on("error", (error) => this.options.onError?.(error));
    await this.worker.waitUntilReady();
  }

  async close(): Promise<void> {
    await this.worker?.close();
    this.worker = undefined;
    await this.connection.quit();
  }
}

function toQueueJob(job: Job): QueueJob {
  return {
    ...(job.id ? { id: job.id } : {}),
    name: job.name,
    payload: job.data,
    attemptsMade: job.attemptsMade
  };
}