import type {
  QueueConsumer,
  QueueHandler,
  QueueJob,
  QueuePublisher,
  QueuePublishOptions
} from "./ports.js";

interface InMemoryJob {
  readonly id: string;
  readonly name: string;
  readonly payload: unknown;
  readonly runAt: number;
}

/**
 * 内存队列适配器，仅用于单元测试和本地无 Redis 场景。
 * 不支持跨进程投递，生产必须使用 BullMQ 适配器。
 */
export class InMemoryQueue implements QueuePublisher, QueueConsumer {
  private readonly jobs: InMemoryJob[] = [];
  private handler: QueueHandler | undefined;
  private sequence = 0;
  readonly failures: Array<{ job: InMemoryJob; error: unknown }> = [];

  constructor(private readonly now: () => number = Date.now) {}

  async publish(name: string, payload: unknown, options: QueuePublishOptions = {}) {
    this.sequence += 1;
    const id = options.jobId ?? `memory-${this.sequence}`;
    this.jobs.push({
      id, name, payload, runAt: this.now() + (options.delayMs ?? 0)
    });
    return { jobId: id };
  }

  async start(handler: QueueHandler): Promise<void> {
    this.handler = handler;
  }

  async close(): Promise<void> {
    this.handler = undefined;
  }

  /** 手动推进到期的任务；返回本次处理数量，便于测试确定性重试。 */
  async drain(limit = 100): Promise<number> {
    if (!this.handler) throw new Error("Queue consumer not started");
    const now = this.now();
    const due = this.jobs.filter((job) => job.runAt <= now).slice(0, limit);
    for (const job of due) {
      const index = this.jobs.indexOf(job);
      if (index >= 0) this.jobs.splice(index, 1);
      const queueJob: QueueJob = {
        ...(job.id ? { id: job.id } : {}), name: job.name, payload: job.payload, attemptsMade: 0
      };
      try {
        await this.handler(queueJob);
      } catch (error) {
        this.failures.push({ job, error });
      }
    }
    return due.length;
  }

  pending(): readonly InMemoryJob[] {
    return [...this.jobs];
  }
}