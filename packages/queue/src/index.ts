/**
 * 队列基础设施包。
 *
 * 领域层只使用 QueuePublisher/QueueConsumer Port；BullMQ 仅作为调度投递实现，
 * 任务业务状态和重试权威仍在 PostgreSQL。
 */
export { BullMqQueueConsumer, BullMqQueuePublisher } from "./bullmq-adapter.js";
export { InMemoryQueue } from "./in-memory-queue.js";
export { parseQueueConfig } from "./ports.js";
export type {
  QueueConsumer,
  QueueHandler,
  QueueJob,
  QueuePublisher,
  QueuePublishOptions,
  QueueRuntimeOptions
} from "./ports.js";