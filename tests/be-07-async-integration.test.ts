import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
const workersRequire = createRequire(new URL("../workers/package.json", import.meta.url));
const { Queue, Worker } = workersRequire("bullmq");
import { startOutboxDispatcher } from "../workers/src/outbox-dispatcher.js";
import { TOOL_EXECUTION_QUEUE } from "../workers/src/tool-execution-consumer.js";
import { reclaimStaleToolExecutionTasks } from "../workers/src/stale-task-reclaimer.js";
import { runStaleTaskReclaimerSweep } from "../workers/src/stale-task-reclaimer-scheduler.js";
const { and, eq } = workersRequire("drizzle-orm");
import { createDatabase, idempotencyRecords, outboxEvents, tasks, taskAttempts, tenants, TaskRepository, withTenantContext } from "../packages/database/src/index.js";
import { createTenantContext } from "../packages/core/src/tenant-context.js";
import { SecureHttpConnector } from "../adapters/rest/dist/index.js";
import { redactToolOutput } from "../apps/web/src/modules/tools/execution/tool-execution-service.js";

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

test("BE-07 unit: tenant scheduler paginates with bounded concurrency and isolates tenant failures", async () => {
  const pages: Array<Array<{ id: string }>> = [
    [{ id: "tenant-a" }, { id: "tenant-b" }],
    [{ id: "tenant-c" }],
    []
  ];
  const tenantDirectoryDatabase = {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => pages.shift() ?? []
            })
          })
        })
      })
    }
  } as never;
  const businessDatabase = {} as never;
  let active = 0;
  let maxActive = 0;
  const seen: string[] = [];

  const result = await runStaleTaskReclaimerSweep({
    tenantDirectoryDatabase,
    businessDatabase,
    staleBefore: new Date(),
    tenantPageSize: 2,
    tenantConcurrency: 2,
    taskLimitPerTenant: 10,
    reclaimTenant: async ({ tenantId }) => {
      seen.push(tenantId);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (tenantId === "tenant-b") throw new Error("fixture tenant failure");
      return { scanned: 1, requeued: 1, interrupted: 0 };
    }
  });

  assert.deepEqual(seen.sort(), ["tenant-a", "tenant-b", "tenant-c"]);
  assert.equal(maxActive, 2, "scheduler should honor tenant concurrency");
  assert.deepEqual(result, {
    tenantsScanned: 3, tasksScanned: 2, requeued: 2, interrupted: 0, failedTenants: 1
  });
});

const databaseUrl = process.env.BE07_TEST_DATABASE_URL;
const tenantSchedulerDatabaseUrl = process.env.BE07_TENANT_SCHEDULER_DATABASE_URL;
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


const outboxDatabaseUrl = process.env.BE07_TEST_OUTBOX_DATABASE_URL;
test("BE-07 integration: Outbox Relay publishes tenant task references to BullMQ", {
  skip: !databaseUrl || !outboxDatabaseUrl || !redisUrl
}, async () => {
  const database = createDatabase({ ...process.env, DATABASE_URL: databaseUrl! });
  const tenantId = randomUUID();
  const taskId = randomUUID();
  const eventId = randomUUID();
  const connection = redisOptions(redisUrl!);
  const queue = new Queue(TOOL_EXECUTION_QUEUE, { connection });
  const worker = new Worker(TOOL_EXECUTION_QUEUE, async (job) => ({
    taskId: job.data.taskId,
    tenantId: job.data.tenantId
  }), { connection });
  let dispatcher: Awaited<ReturnType<typeof startOutboxDispatcher>> | undefined;
  try {
    await worker.waitUntilReady();
    const completed = new Promise<{ taskId: string; tenantId: string }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Outbox relay integration timed out")), 15_000);
      worker.on("completed", (job, result) => {
        if (job.data.taskId === taskId) {
          clearTimeout(timeout);
          resolve(result as { taskId: string; tenantId: string });
        }
      });
      worker.on("failed", (job, error) => {
        if (job?.data.taskId === taskId) {
          clearTimeout(timeout);
          reject(error);
        }
      });
    });
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.insert(outboxEvents).values({
        id: eventId, tenantId, aggregateType: "task", aggregateId: taskId,
        eventType: "tool.execute", payload: { taskId }, status: "pending",
        attempts: 0, availableAt: new Date()
      });
    });
    dispatcher = await startOutboxDispatcher({
      redisUrl: redisUrl!,
      outboxDatabaseUrl: outboxDatabaseUrl!,
      pollIntervalMs: 100
    });
    assert.deepEqual(await completed, { taskId, tenantId });

    const deadline = Date.now() + 5_000;
    let published = false;
    while (Date.now() < deadline && !published) {
      const [event] = await withTenantContext(database.db, tenantId, (tx) =>
        tx.select().from(outboxEvents).where(eq(outboxEvents.id, eventId)));
      published = event?.status === "published";
      if (!published) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(published, true);
  } finally {
    await dispatcher?.close();
    await worker.close();
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.delete(outboxEvents).where(and(eq(outboxEvents.id, eventId), eq(outboxEvents.tenantId, tenantId)));
    });
    await database.close();
  }
});


test("BE-07 integration: worker crash after upstream boundary is durably marked as ambiguous", {
  skip: !databaseUrl
}, async () => {
  const database = createDatabase({ ...process.env, DATABASE_URL: databaseUrl! });
  const tenantId = randomUUID();
  const taskId = randomUUID();
  const attemptId = randomUUID();
  try {
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.insert(tasks).values({
        id: taskId, tenantId, createdBy: randomUUID(), toolId: randomUUID(),
        toolVersionId: randomUUID(), status: "running", input: { fixture: true },
        startedAt: new Date(Date.now() - 60_000)
      });
      await tx.insert(taskAttempts).values({
        id: attemptId, tenantId, taskId, attemptNumber: 1,
        workerId: "be07-crash-fixture", status: "running",
        startedAt: new Date(Date.now() - 60_000)
      });
      const [marked] = await new TaskRepository(tx, tenantId).markAttemptExecutionStarted(attemptId);
      assert.ok(marked?.executionStartedAt, "execution boundary must be committed before upstream call");
    });

    // Simulated hard process death: PostgreSQL retains the execution marker and running state.
    // A recovery process must treat this attempt as outcome-unknown, never blindly replay it.
    const [task] = await withTenantContext(database.db, tenantId, (tx) =>
      tx.select().from(tasks).where(eq(tasks.id, taskId)));
    const [attempt] = await withTenantContext(database.db, tenantId, (tx) =>
      tx.select().from(taskAttempts).where(eq(taskAttempts.id, attemptId)));
    assert.equal(task?.status, "running");
    assert.ok(attempt?.executionStartedAt);
    assert.equal(attempt?.status, "running");
  } finally {
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.delete(taskAttempts).where(and(eq(taskAttempts.id, attemptId), eq(taskAttempts.tenantId, tenantId)));
      await tx.delete(tasks).where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId)));
    });
    await database.close();
  }
});

test("BE-07 integration: stale pre-execution task is safely requeued once under concurrent reclaimers", {
  skip: !databaseUrl
}, async () => {
  const database = createDatabase({ ...process.env, DATABASE_URL: databaseUrl! });
  const tenantId = randomUUID();
  const taskId = randomUUID();
  const attemptId = randomUUID();
  const staleStartedAt = new Date(Date.now() - 10 * 60_000);
  try {
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.insert(tasks).values({
        id: taskId, tenantId, createdBy: randomUUID(), toolId: randomUUID(),
        toolVersionId: randomUUID(), status: "running", input: { fixture: true },
        startedAt: staleStartedAt, updatedAt: staleStartedAt
      });
      await tx.insert(taskAttempts).values({
        id: attemptId, tenantId, taskId, attemptNumber: 1,
        workerId: "be07-stale-worker", status: "running",
        startedAt: staleStartedAt, executionStartedAt: null
      });
    });

    const results = await Promise.all([
      reclaimStaleToolExecutionTasks({ tenantId, databaseUrl: databaseUrl!, staleBefore: new Date() }),
      reclaimStaleToolExecutionTasks({ tenantId, databaseUrl: databaseUrl!, staleBefore: new Date() })
    ]);
    assert.equal(results.reduce((sum, result) => sum + result.requeued, 0), 1);
    assert.equal(results.reduce((sum, result) => sum + result.interrupted, 0), 0);

    const [task] = await withTenantContext(database.db, tenantId, (tx) =>
      tx.select().from(tasks).where(eq(tasks.id, taskId)));
    const [attempt] = await withTenantContext(database.db, tenantId, (tx) =>
      tx.select().from(taskAttempts).where(eq(taskAttempts.id, attemptId)));
    const events = await withTenantContext(database.db, tenantId, (tx) =>
      tx.select().from(outboxEvents).where(and(eq(outboxEvents.tenantId, tenantId), eq(outboxEvents.aggregateId, taskId))));
    assert.equal(task?.status, "queued");
    assert.equal(attempt?.status, "interrupted");
    assert.equal(attempt?.errorCode, "WORKER_CRASH_BEFORE_EXECUTION");
    assert.equal(events.length, 1, "reclaimers must create exactly one durable Outbox event");
    assert.deepEqual(events[0]?.payload, { taskId, attemptNumber: 2 });
  } finally {
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.delete(outboxEvents).where(and(eq(outboxEvents.tenantId, tenantId), eq(outboxEvents.aggregateId, taskId)));
      await tx.delete(taskAttempts).where(and(eq(taskAttempts.id, attemptId), eq(taskAttempts.tenantId, tenantId)));
      await tx.delete(tasks).where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId)));
    });
    await database.close();
  }
});

test("BE-07 integration: stale task after execution boundary is interrupted without replay", {
  skip: !databaseUrl
}, async () => {
  const database = createDatabase({ ...process.env, DATABASE_URL: databaseUrl! });
  const tenantId = randomUUID();
  const taskId = randomUUID();
  const attemptId = randomUUID();
  const staleStartedAt = new Date(Date.now() - 10 * 60_000);
  try {
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.insert(tasks).values({
        id: taskId, tenantId, createdBy: randomUUID(), toolId: randomUUID(),
        toolVersionId: randomUUID(), status: "running", input: { fixture: true },
        startedAt: staleStartedAt, updatedAt: staleStartedAt
      });
      await tx.insert(taskAttempts).values({
        id: attemptId, tenantId, taskId, attemptNumber: 1,
        workerId: "be07-ambiguous-worker", status: "running",
        startedAt: staleStartedAt, executionStartedAt: staleStartedAt
      });
    });

    const result = await reclaimStaleToolExecutionTasks({
      tenantId, databaseUrl: databaseUrl!, staleBefore: new Date()
    });
    assert.deepEqual(result, { scanned: 1, requeued: 0, interrupted: 1 });
    const [task] = await withTenantContext(database.db, tenantId, (tx) =>
      tx.select().from(tasks).where(eq(tasks.id, taskId)));
    const [attempt] = await withTenantContext(database.db, tenantId, (tx) =>
      tx.select().from(taskAttempts).where(eq(taskAttempts.id, attemptId)));
    const events = await withTenantContext(database.db, tenantId, (tx) =>
      tx.select().from(outboxEvents).where(and(eq(outboxEvents.tenantId, tenantId), eq(outboxEvents.aggregateId, taskId))));
    assert.equal(task?.status, "interrupted");
    assert.equal(task?.errorCode, "TOOL_EXECUTION_OUTCOME_UNKNOWN");
    assert.equal(attempt?.status, "interrupted");
    assert.equal(attempt?.errorCode, "WORKER_CRASH_OUTCOME_UNKNOWN");
    assert.equal(events.length, 0, "ambiguous upstream outcomes must never be auto-replayed");
  } finally {
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.delete(outboxEvents).where(and(eq(outboxEvents.tenantId, tenantId), eq(outboxEvents.aggregateId, taskId)));
      await tx.delete(taskAttempts).where(and(eq(taskAttempts.id, attemptId), eq(taskAttempts.tenantId, tenantId)));
      await tx.delete(tasks).where(and(eq(tasks.id, taskId), eq(tasks.tenantId, tenantId)));
    });
    await database.close();
  }
});

test("BE-07 integration: tenant scheduler discovers active tenants and reclaims through tenant RLS", {
  skip: !databaseUrl || !tenantSchedulerDatabaseUrl
}, async () => {
  const businessDatabase = createDatabase({ ...process.env, DATABASE_URL: databaseUrl! });
  const tenantDirectoryDatabase = createDatabase({
    ...process.env, DATABASE_URL: tenantSchedulerDatabaseUrl!, DB_POOL_MAX: "2"
  });
  const activeTenantId = randomUUID();
  const suspendedTenantId = randomUUID();
  const activeTaskId = randomUUID();
  const suspendedTaskId = randomUUID();
  const activeAttemptId = randomUUID();
  const suspendedAttemptId = randomUUID();
  const staleAt = new Date(Date.now() - 10 * 60_000);
  try {
    await withTenantContext(businessDatabase.db, activeTenantId, async (tx) => {
      await tx.insert(tenants).values({
        id: activeTenantId, name: "BE-07 scheduler active fixture",
        slug: `be07-scheduler-active-${activeTenantId.slice(0, 8)}`,
        createdBy: randomUUID(), status: "active"
      });
      await tx.insert(tasks).values({
        id: activeTaskId, tenantId: activeTenantId, createdBy: randomUUID(),
        toolId: randomUUID(), toolVersionId: randomUUID(), status: "running",
        input: { fixture: true }, startedAt: staleAt, updatedAt: staleAt
      });
      await tx.insert(taskAttempts).values({
        id: activeAttemptId, tenantId: activeTenantId, taskId: activeTaskId,
        attemptNumber: 1, workerId: "be07-scheduler-fixture",
        status: "running", startedAt: staleAt, executionStartedAt: null
      });
    });
    await withTenantContext(businessDatabase.db, suspendedTenantId, async (tx) => {
      await tx.insert(tenants).values({
        id: suspendedTenantId, name: "BE-07 scheduler suspended fixture",
        slug: `be07-scheduler-suspended-${suspendedTenantId.slice(0, 8)}`,
        createdBy: randomUUID(), status: "suspended"
      });
      await tx.insert(tasks).values({
        id: suspendedTaskId, tenantId: suspendedTenantId, createdBy: randomUUID(),
        toolId: randomUUID(), toolVersionId: randomUUID(), status: "running",
        input: { fixture: true }, startedAt: staleAt, updatedAt: staleAt
      });
      await tx.insert(taskAttempts).values({
        id: suspendedAttemptId, tenantId: suspendedTenantId, taskId: suspendedTaskId,
        attemptNumber: 1, workerId: "be07-scheduler-fixture",
        status: "running", startedAt: staleAt, executionStartedAt: null
      });
    });

    await assert.rejects(
      tenantDirectoryDatabase.db.select({ name: tenants.name }).from(tenants).limit(1),
      (error: unknown) => error instanceof Error,
      "tenant directory account must not read tenant names"
    );
    await assert.rejects(
      tenantDirectoryDatabase.db.select({ id: tasks.id }).from(tasks).limit(1),
      (error: unknown) => error instanceof Error,
      "tenant directory account must not read task rows"
    );

    const result = await runStaleTaskReclaimerSweep({
      tenantDirectoryDatabase,
      businessDatabase,
      staleBefore: new Date(),
      tenantPageSize: 1,
      tenantConcurrency: 2,
      taskLimitPerTenant: 10
    });
    assert.equal(result.failedTenants, 0);
    assert.equal(result.tasksScanned, 1);
    assert.equal(result.requeued, 1);
    const [activeTask] = await withTenantContext(businessDatabase.db, activeTenantId, (tx) =>
      tx.select().from(tasks).where(eq(tasks.id, activeTaskId)));
    const [suspendedTask] = await withTenantContext(businessDatabase.db, suspendedTenantId, (tx) =>
      tx.select().from(tasks).where(eq(tasks.id, suspendedTaskId)));
    assert.equal(activeTask?.status, "queued");
    assert.equal(suspendedTask?.status, "running", "suspended tenants must not be reclaimed");
  } finally {
    for (const tenantId of [activeTenantId, suspendedTenantId]) {
      await withTenantContext(businessDatabase.db, tenantId, async (tx) => {
        await tx.delete(outboxEvents).where(and(eq(outboxEvents.tenantId, tenantId)));
        await tx.delete(taskAttempts).where(eq(taskAttempts.tenantId, tenantId));
        await tx.delete(tasks).where(eq(tasks.tenantId, tenantId));
        await tx.delete(tenants).where(eq(tenants.id, tenantId));
      });
    }
    await tenantDirectoryDatabase.close();
    await businessDatabase.close();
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
  const redactionPath = process.env.BE07_UPSTREAM_REDACTION_PATH;
  if (redactionPath) {
    const redactionResponse = await connector.request(context, {
      baseUrl: upstreamBaseUrl!, path: redactionPath, method: "GET", timeoutMs: 10_000,
      maxResponseBytes: 256_000, headers: { accept: "application/json" }
    });
    assert.ok(redactionResponse.status >= 200 && redactionResponse.status < 300);
    const raw = JSON.parse(new TextDecoder().decode(redactionResponse.body));
    const redacted = redactToolOutput(raw);
    assert.doesNotMatch(JSON.stringify(redacted), /upstream-secret-value/i);
    assert.match(JSON.stringify(redacted), /\[REDACTED\]/);
  }
});

test("BE-07 integration: Outbox Relay recovers expired processing leases after relay crashes", {
  skip: !databaseUrl || !outboxDatabaseUrl || !redisUrl
}, async () => {
  const database = createDatabase({ ...process.env, DATABASE_URL: databaseUrl! });
  const tenantId = randomUUID();
  const taskId = randomUUID();
  const eventId = randomUUID();
  const connection = redisOptions(redisUrl!);
  const queue = new Queue(TOOL_EXECUTION_QUEUE, { connection });
  const worker = new Worker(TOOL_EXECUTION_QUEUE, async (job) => ({
    taskId: job.data.taskId,
    tenantId: job.data.tenantId
  }), { connection });
  let dispatcher: Awaited<ReturnType<typeof startOutboxDispatcher>> | undefined;
  try {
    await worker.waitUntilReady();
    const completed = new Promise<{ taskId: string; tenantId: string }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Outbox crash-recovery integration timed out")), 15_000);
      worker.on("completed", (job, result) => {
        if (job.data.taskId === taskId) {
          clearTimeout(timeout);
          resolve(result as { taskId: string; tenantId: string });
        }
      });
      worker.on("failed", (job, error) => {
        if (job?.data.taskId === taskId) {
          clearTimeout(timeout);
          reject(error);
        }
      });
    });

    // 模拟 Relay 在领取事件后崩溃、尚未向 Redis 发布：租约到期后必须重新领取。
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.insert(outboxEvents).values({
        id: eventId, tenantId, aggregateType: "task", aggregateId: taskId,
        eventType: "tool.execute", payload: { taskId }, status: "processing",
        attempts: 1, availableAt: new Date(Date.now() - 1_000)
      });
    });

    dispatcher = await startOutboxDispatcher({
      redisUrl: redisUrl!,
      outboxDatabaseUrl: outboxDatabaseUrl!,
      pollIntervalMs: 100
    });
    assert.deepEqual(await completed, { taskId, tenantId });

    const deadline = Date.now() + 5_000;
    let published = false;
    while (Date.now() < deadline && !published) {
      const [event] = await withTenantContext(database.db, tenantId, (tx) =>
        tx.select().from(outboxEvents).where(eq(outboxEvents.id, eventId)));
      published = event?.status === "published";
      if (!published) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(published, true);
    const job = await queue.getJob(`task-${taskId}`);
    assert.ok(job, "expired Outbox lease must be republished to BullMQ");
    assert.equal(job?.data.taskId, taskId);
    assert.equal(job?.data.tenantId, tenantId);
  } finally {
    await dispatcher?.close();
    await worker.close();
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.delete(outboxEvents).where(and(eq(outboxEvents.id, eventId), eq(outboxEvents.tenantId, tenantId)));
    });
    await database.close();
  }
});

test("BE-07 integration: concurrent Outbox duplicate deliveries create one logical BullMQ execution", {
  skip: !databaseUrl || !outboxDatabaseUrl || !redisUrl
}, async () => {
  const database = createDatabase({ ...process.env, DATABASE_URL: databaseUrl! });
  const tenantId = randomUUID();
  const taskId = randomUUID();
  const eventIds = [randomUUID(), randomUUID()];
  const connection = redisOptions(redisUrl!);
  const queue = new Queue(TOOL_EXECUTION_QUEUE, { connection });
  let executions = 0;
  const worker = new Worker(TOOL_EXECUTION_QUEUE, async (job) => {
    if (job.data.taskId === taskId) executions += 1;
    return { taskId: job.data.taskId, tenantId: job.data.tenantId };
  }, { connection, concurrency: 4 });
  let dispatcherA: Awaited<ReturnType<typeof startOutboxDispatcher>> | undefined;
  let dispatcherB: Awaited<ReturnType<typeof startOutboxDispatcher>> | undefined;
  try {
    await worker.waitUntilReady();
    const completed = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Duplicate Outbox delivery timed out")), 15_000);
      worker.on("completed", (job) => {
        if (job.data.taskId === taskId) {
          clearTimeout(timeout);
          resolve();
        }
      });
      worker.on("failed", (job, error) => {
        if (job?.data.taskId === taskId) {
          clearTimeout(timeout);
          reject(error);
        }
      });
    });

    // 两条 Outbox 事件指向同一 task，模拟事务重试/重复事件及多个 Relay 并发投递。
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.insert(outboxEvents).values(eventIds.map((id) => ({
        id, tenantId, aggregateType: "task", aggregateId: taskId,
        eventType: "tool.execute", payload: { taskId }, status: "pending" as const,
        attempts: 0, availableAt: new Date()
      })));
    });
    dispatcherA = await startOutboxDispatcher({
      redisUrl: redisUrl!, outboxDatabaseUrl: outboxDatabaseUrl!, pollIntervalMs: 100
    });
    dispatcherB = await startOutboxDispatcher({
      redisUrl: redisUrl!, outboxDatabaseUrl: outboxDatabaseUrl!, pollIntervalMs: 100
    });

    await completed;
    const deadline = Date.now() + 10_000;
    let publishedCount = 0;
    while (Date.now() < deadline && publishedCount !== eventIds.length) {
      const events = await withTenantContext(database.db, tenantId, (tx) =>
        tx.select().from(outboxEvents).where(and(
          eq(outboxEvents.tenantId, tenantId),
          eq(outboxEvents.aggregateId, taskId)
        )));
      publishedCount = events.filter((event) => event.status === "published").length;
      if (publishedCount !== eventIds.length) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(publishedCount, eventIds.length, "both duplicate Outbox events should be acknowledged");
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(executions, 1, "stable task jobId must prevent a second logical execution");
    const job = await queue.getJob(`task-${taskId}`);
    assert.ok(job);
    assert.equal(job?.data.taskId, taskId);
    assert.equal(job?.data.tenantId, tenantId);
    const counts = await queue.getJobCounts("waiting", "active", "completed", "failed");
    assert.equal(counts.completed, 1);
  } finally {
    await dispatcherA?.close();
    await dispatcherB?.close();
    await worker.close();
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    await withTenantContext(database.db, tenantId, async (tx) => {
      await tx.delete(outboxEvents).where(and(
        eq(outboxEvents.tenantId, tenantId), eq(outboxEvents.aggregateId, taskId)
      ));
    });
    await database.close();
  }
});
