import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  BullMqQueueConsumer,
  BullMqQueuePublisher,
  type QueueRuntimeOptions
} from "../packages/queue/src/index.js";

const redisUrl = process.env.REDIS_URL;

test("TASK-02 integrates two BullMQ consumers with Redis and deduplicates stable Outbox job IDs", {
  skip: !redisUrl,
  timeout: 20_000
}, async () => {
  const queueName = `task02-integration-${randomUUID()}`;
  const workerErrors: unknown[] = [];
  const options: QueueRuntimeOptions = {
    redisUrl: redisUrl!,
    queueName,
    concurrency: 2,
    onError: (error) => workerErrors.push(error)
  };
  const publisher = new BullMqQueuePublisher(options);
  const consumers = [
    new BullMqQueueConsumer(options),
    new BullMqQueueConsumer(options)
  ];
  const taskIds = Array.from({ length: 4 }, () => randomUUID());
  const received: string[] = [];
  let resolveProcessed!: () => void;
  let rejectProcessed!: (error: Error) => void;
  const processed = new Promise<void>((resolve, reject) => {
    resolveProcessed = resolve;
    rejectProcessed = reject;
  });
  const timeout = setTimeout(() => rejectProcessed(new Error("BullMQ Redis integration timed out")), 15_000);

  try {
    await Promise.all(consumers.map((consumer) => consumer.start(async (job) => {
      assert.equal(job.name, "task.execute");
      const payload = job.payload as { taskId?: unknown };
      assert.equal(typeof payload.taskId, "string");
      received.push(payload.taskId as string);
      if (received.length === taskIds.length) resolveProcessed();
    })));

    const published = await Promise.all(taskIds.map((taskId) =>
      publisher.publish("task.execute", { taskId }, { jobId: taskId })));
    const duplicate = await publisher.publish(
      "task.execute", { taskId: taskIds[0] }, { jobId: taskIds[0] }
    );

    assert.deepEqual(published.map((item) => item.jobId), taskIds);
    assert.equal(duplicate.jobId, taskIds[0]);
    await processed;
    assert.deepEqual([...received].sort(), [...taskIds].sort());
    assert.equal(new Set(received).size, taskIds.length);
    assert.deepEqual(workerErrors, []);
  } finally {
    clearTimeout(timeout);
    await Promise.all(consumers.map((consumer) => consumer.close().catch(() => undefined)));
    await publisher.close().catch(() => undefined);
  }
});
