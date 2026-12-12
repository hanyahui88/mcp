import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InMemoryQueue,
  parseQueueConfig
} from "../packages/queue/src/index.js";

test("TASK-02 validates Redis/queue configuration instead of using implicit defaults", () => {
  const parsed = parseQueueConfig({
    REDIS_URL: "rediss://redis.example.test:6380",
    QUEUE_NAME: "mcp-tasks",
    QUEUE_CONCURRENCY: "8"
  });
  assert.deepEqual(parsed, {
    redisUrl: "rediss://redis.example.test:6380", queueName: "mcp-tasks", concurrency: 8
  });
  assert.throws(() => parseQueueConfig({}), /REDIS_URL/);
  assert.throws(() => parseQueueConfig({ REDIS_URL: "http://redis.example.test" }), /redis/);
  assert.throws(() => parseQueueConfig({
    NODE_ENV: "production", REDIS_URL: "redis://default:secret@redis.example.test:6379"
  }), /rediss/);
  assert.throws(() => parseQueueConfig({
    NODE_ENV: "production", REDIS_URL: "rediss://redis.example.test:6379"
  }), /密码/);
  assert.deepEqual(parseQueueConfig({
    NODE_ENV: "production", REDIS_URL: "rediss://default:secret@redis.example.test:6379"
  }), {
    redisUrl: "rediss://default:secret@redis.example.test:6379",
    queueName: "mcp-tasks",
    concurrency: 5
  });
  assert.throws(() => parseQueueConfig({ REDIS_URL: "redis://localhost:6379", QUEUE_CONCURRENCY: "0" }),
    /QUEUE_CONCURRENCY/);
  assert.throws(() => parseQueueConfig({ REDIS_URL: "redis://localhost:6379", QUEUE_NAME: "bad name" }),
    /QUEUE_NAME/);
});

test("TASK-02 in-memory queue respects delayed jobs and isolates handler failures", async () => {
  let now = 1_000;
  const queue = new InMemoryQueue(() => now);
  await queue.publish("task.execute", { taskId: "a" });
  await queue.publish("task.execute", { taskId: "b" }, { delayMs: 5_000 });
  const seen: string[] = [];
  await queue.start(async (job) => {
    const payload = job.payload as { taskId: string };
    seen.push(payload.taskId);
    if (payload.taskId === "a") throw new Error("boom");
  });
  assert.equal(await queue.drain(), 1);
  assert.deepEqual(seen, ["a"]);
  assert.equal(queue.failures.length, 1);
  assert.equal(queue.pending().length, 1);
  now += 5_000;
  assert.equal(await queue.drain(), 1);
  assert.deepEqual(seen, ["a", "b"]);
  await queue.close();
  await assert.rejects(queue.drain(), /not started/);
});