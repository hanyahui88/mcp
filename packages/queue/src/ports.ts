/** 队列 Port；领域与 Worker 只依赖该接口，不直接依赖 BullMQ。 */
export interface QueuePublishOptions {
  readonly jobId?: string;
  readonly delayMs?: number;
  /** 可选的队列级传输重试；业务状态仍由 PostgreSQL 管理。 */
  readonly attempts?: number;
  readonly backoffMs?: number;
}

export interface QueuePublisher {
  publish(name: string, payload: unknown, options?: QueuePublishOptions): Promise<{ jobId?: string }>;
  close?(): Promise<void>;
}

export interface QueueJob {
  readonly id?: string;
  readonly name: string;
  readonly payload: unknown;
  readonly attemptsMade: number;
}

export type QueueHandler = (job: QueueJob) => Promise<void>;

export interface QueueConsumer {
  start(handler: QueueHandler): Promise<void>;
  close(): Promise<void>;
}

export interface QueueRuntimeOptions {
  readonly redisUrl: string;
  readonly queueName: string;
  readonly concurrency: number;
  readonly onError?: (error: unknown) => void;
}

/** 解析队列配置；生产必须显式提供 Redis URL，避免误连本机默认实例。 */
export function parseQueueConfig(env: NodeJS.ProcessEnv = process.env): {
  redisUrl: string; queueName: string; concurrency: number;
} {
  const redisUrl = env.REDIS_URL?.trim();
  if (!redisUrl) throw new Error("缺少 REDIS_URL");
  let parsed: URL;
  try { parsed = new URL(redisUrl); } catch { throw new Error("REDIS_URL 不合法"); }
  if (!["redis:", "rediss:"].includes(parsed.protocol)) throw new Error("REDIS_URL 必须使用 redis:// 或 rediss://");
  if (env.NODE_ENV === "production" && parsed.protocol !== "rediss:") {
    throw new Error("生产环境 REDIS_URL 必须使用 rediss://（TLS）");
  }
  if (env.NODE_ENV === "production" && !parsed.password) {
    throw new Error("生产环境 REDIS_URL 必须配置 Redis ACL 密码");
  }
  const queueName = env.QUEUE_NAME?.trim() || "mcp-tasks";
  if (!/^[a-zA-Z0-9:_-]{1,80}$/.test(queueName)) throw new Error("QUEUE_NAME 不合法");
  const concurrency = Number(env.QUEUE_CONCURRENCY ?? "5");
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100) {
    throw new Error("QUEUE_CONCURRENCY 必须是 1 到 100 之间的整数");
  }
  return { redisUrl, queueName, concurrency };
}