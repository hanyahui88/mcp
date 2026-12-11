import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Queue, Worker } from "bullmq";
import { and, eq } from "drizzle-orm";
import { createDatabase, idempotencyRecords, outboxEvents, withTenantContext } from "../packages/database/src/index.js";
import { createTenantContext } from "../packages/core/src/tenant-context.js";
import { SecureHttpConnector } from "../adapters/rest/dist/index.js";

function redisOptions(value: string) {
  const url = new URL(value);
  if (url.protocol !== "redis:" && url.protocol !== "rediss:") throw new Error("Test Redis URL must use redis(s)");
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: null as null
  };
}

const databaseUrl = process.env.BE07_TEST_DATABASE_URL;
test("BE-07 PostgreSQL integration: Outbox rows obey tenant RLS", { skip: !databaseUrl }, async () => {
  const database = createDatabase({ ...process.env, DATABASE_URL: databaseUrl! });
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const eventId = randomUUID();
  const idempotencyId = randomUUID();
  const idempotencyScope = `be07-test:${randomUUID()}`;
  const idempotencyKey = `key-${randomUUID()}`;
  try {
    await withTenantContext(database.db, tenantA, async (tx) => {
      await tx.insert(outboxEvents).values({
        id: eventId,
        tenantId: tenantA,
        aggregateType: "integration-test",
        aggregateId: randomUUID(),
        eventType: "integration.test",
        payload: { marker: eventId },
        status: "pending",
        attempts: 0,
        availableAt: new Date()
      });
    });
    const visibleToOwner = await withTenantContext(database.db, tenantA, (tx) =>
      tx.select().from(outboxEvents).where(eq(outboxEvents.id, eventId)));
    const visibleToOtherTenant = await withTenantContext(database.db, tenantB, (tx) =>
      tx.select().from(outboxEvents).where(eq(outboxEvents.id, eventId)));
    assert.equal(visibleToOwner.length, 1);
    assert.equal(visibleToOtherTenant.length, 0);

    await withTenantContext(database.db, tenantA, async (tx) => {
      await tx.insert(idempotencyRecords).values({
        id: idempotencyId, tenantId: tenantA, scope: idempotencyScope,
        idempotencyKey, requestHash: "a".repeat(64), status: "completed",
        response: { taskId: randomUUID() }, expiresAt: new Date(Date.now() + 60_000)
      });
    });
    const rolledBackOutboxId = randomUUID();
    await assert.rejects(withTenantContext(database.db, tenantA, async (tx) => {
      await tx.insert(outboxEvents).values({
        id: rolledBackOutboxId, tenantId: tenantA, aggregateType: "integration-test",
        aggregateId: randomUUID(), eventType: "tool.execute", payload: { taskId: randomUUID() },
        status: "pending", attempts: 0, availableAt: new Date()
      });
      // Unique (tenant, scope, idempotencyKey) constraint must roll back the Outbox insert too.
      await tx.insert(idempotencyRecords).values({
        id: randomUUID(), tenantId: tenantA, scope: idempotencyScope,
        idempotencyKey, requestHash: "b".repeat(64), status: "completed",
        response: {}, expiresAt: new Date(Date.now() + 60_000)
      });
    }));
    const rolledBackRows = await withTenantContext(database.db, tenantA, (tx) =>
      tx.select().from(outboxEvents).where(eq(outboxEvents.id, rolledBackOutboxId)));
    assert.equal(rolledBackRows.length, 0);
  } finally {
    await withTenantContext(database.db, tenantA, async (tx) => {
      await tx.delete(outboxEvents).where(and(eq(outboxEvents.id, eventId), eq(outboxEvents.tenantId, tenantA)));
      await tx.delete(idempotencyRecords).where(and(eq(idempotencyRecords.id, idempotencyId), eq(idempotencyRecords.tenantId, tenantA)));
    });
    await database.close();
  }
});

const redisUrl = process.env.BE07_TEST_REDIS_URL;
test("BE-07 Redis integration: BullMQ delivers a job exactly once per stable jobId", { skip: !redisUrl }, async () => {
  const queueName = `be07-integration-${randomUUID()}`;
  const jobId = `job-${randomUUID()}`;
  const connection = redisOptions(redisUrl!);
  const queue = new Queue(queueName, { connection });
  const worker = new Worker(queueName, async (job) => job.data.taskId, { connection });
  try {
    await worker.waitUntilReady();
    const completed = new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("BullMQ integration job timed out")), 15_000);
      worker.on("completed", (job, result) => {
        if (job.id === jobId) {
          clearTimeout(timeout);
          resolve(String(result));
        }
      });
      worker.on("failed", (job, error) => {
        if (job?.id === jobId) {
          clearTimeout(timeout);
          reject(error);
        }
      });
    });
    await queue.add("execute", { taskId: "task-fixture" }, {
      jobId, attempts: 1, removeOnComplete: false
    });
    assert.equal(await completed, "task-fixture");
    const duplicate = await queue.add("execute", { taskId: "task-fixture" }, { jobId });
    assert.equal(duplicate.id, jobId);
  } finally {
    await worker.close();
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
  }
});

const upstreamBaseUrl = process.env.BE07_UPSTREAM_BASE_URL;
const upstreamSuccessPath = process.env.BE07_UPSTREAM_SUCCESS_PATH;
test("BE-07 real upstream integration: SecureHttpConnector reaches configured test endpoint", {
  skip: !upstreamBaseUrl || !upstreamSuccessPath
}, async () => {
  const context = createTenantContext({
    tenantId: "00000000-0000-4000-8000-000000000001",
    userId: "00000000-0000-4000-8000-000000000002",
    issuer: "https://issuer.example.test",
    platformSubject: "be07-real-upstream-test",
    scopes: [],
    requestId: `upstream-${randomUUID()}`,
    expiresAt: Date.now() + 60_000
  });
  const connector = new SecureHttpConnector();
  const response = await connector.request(context, {
    baseUrl: upstreamBaseUrl!,
    path: upstreamSuccessPath!,
    method: "GET",
    timeoutMs: 10_000,
    maxResponseBytes: 256_000,
    headers: { accept: "application/json" }
  });
  assert.ok(response.status >= 200 && response.status < 300);
  const authFailPath = process.env.BE07_UPSTREAM_AUTH_FAIL_PATH;
  if (authFailPath) {
    const authFailure = await connector.request(context, {
      baseUrl: upstreamBaseUrl!, path: authFailPath, method: "GET", timeoutMs: 10_000
    });
    assert.ok(authFailure.status === 401 || authFailure.status === 403);
  }
  const rateLimitPath = process.env.BE07_UPSTREAM_RATE_LIMIT_PATH;
  if (rateLimitPath) {
    const limited = await connector.request(context, {
      baseUrl: upstreamBaseUrl!, path: rateLimitPath, method: "GET", timeoutMs: 10_000
    });
    assert.equal(limited.status, 429);
  }
  const timeoutPath = process.env.BE07_UPSTREAM_TIMEOUT_PATH;
  if (timeoutPath) {
    await assert.rejects(connector.request(context, {
      baseUrl: upstreamBaseUrl!, path: timeoutPath, method: "GET", timeoutMs: 250
    }), (error: unknown) => error instanceof Error && error.name === "ConnectorError" &&
      "code" in error && error.code === "TIMEOUT");
  }
});
