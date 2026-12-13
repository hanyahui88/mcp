import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  createDatabase,
  runMigrations,
  sql,
  withTenantContext,
  TaskRepository,
  type Database
} from "../packages/database/src/index.js";
import { TaskConsumer, type TaskProcessor } from "../workers/src/consumers/task-consumer.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

/** TASK-02 数据库集成：可信上下文重建、原子认领、成功/重试/终态失败。 */
test("TASK-02 consumes tasks idempotently and retries only retryable failures", {
  skip: !databaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `task02_${process.pid}`;
  const userId = randomUUID();
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const toolId = randomUUID();
  const toolVersionId = randomUUID();
  let nowMs = Date.now();

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await seed(connection.db, { userId, tenantId, otherTenantId, toolId, toolVersionId });

    const executed: string[] = [];
    const attemptCounts = new Map<string, number>();
    let retryTaskId = "";
    const processor: TaskProcessor = {
      execute: async ({ task }) => {
        executed.push(task.id);
        const attempt = (attemptCounts.get(task.id) ?? 0) + 1;
        attemptCounts.set(task.id, attempt);
        if (task.id === retryTaskId && attempt === 1) {
          // 模拟处理器在触达上游前失败；只有安全重试标记才允许回到 queued。
          throw Object.assign(new Error("temporary"), { code: "UPSTREAM_TIMEOUT", safeToRetry: true });
        }
        return { ok: true };
      }
    };
    const consumer = new TaskConsumer({
      database: connection.db,
      processors: new Map([[toolId, processor]]),
      workerId: "worker-test",
      maxAttempts: 3,
      now: () => new Date(nowMs),
      onError: () => undefined
    });

    const successTask = await insertTask(connection.db, { tenantId, userId, toolId, toolVersionId });
    await consumer.handle(job(tenantId, successTask));
    await consumer.handle(job(tenantId, successTask));
    assert.deepEqual(executed, [successTask]);
    assert.equal((await taskStatus(connection.db, tenantId, successTask)), "succeeded");

    // 未单独注册 toolId 时，Worker 的默认 SaaS Processor 仍可接管已认领任务。
    const fallbackExecuted: string[] = [];
    const fallbackConsumer = new TaskConsumer({
      database: connection.db,
      processors: new Map(),
      defaultProcessor: {
        execute: async ({ task }) => {
          fallbackExecuted.push(task.id);
          return { fallback: true };
        }
      },
      workerId: "worker-default",
      onError: () => undefined
    });
    const fallbackTask = await insertTask(connection.db, { tenantId, userId, toolId, toolVersionId });
    await fallbackConsumer.handle(job(tenantId, fallbackTask));
    assert.deepEqual(fallbackExecuted, [fallbackTask]);
    assert.equal((await taskStatus(connection.db, tenantId, fallbackTask)), "succeeded");

    const dispatchFailedTask = await insertTask(connection.db, { tenantId, userId, toolId, toolVersionId });
    await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).failQueued(dispatchFailedTask, {
        code: "TASK_QUEUE_DISPATCH_FAILED",
        message: "任务未能进入队列"
      }));
    assert.equal((await taskStatus(connection.db, tenantId, dispatchFailedTask)), "failed");

    // 可重试失败回到 queued，写 Outbox；延迟到期后第二次处理成功。
    retryTaskId = await insertTask(connection.db, { tenantId, userId, toolId, toolVersionId });
    await consumer.handle(job(tenantId, retryTaskId));
    assert.equal((await taskStatus(connection.db, tenantId, retryTaskId)), "queued");
    const attempts = await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).listAttempts(retryTaskId));
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0]?.status, "failed");
    const outbox = await withTenantContext(connection.db, tenantId, (tx) =>
      tx.execute(sql`select event_type from outbox_events where aggregate_id = ${retryTaskId}`));
    assert.equal(outbox.length, 1);
    nowMs += 20 * 60 * 1000;
    await consumer.handle(job(tenantId, retryTaskId));
    assert.equal((await taskStatus(connection.db, tenantId, retryTaskId)), "succeeded");

    // 模拟 Worker 崩溃：过期心跳在 stalled job 重投后恢复为下一次 attempt。
    const crashedTask = await insertTask(connection.db, { tenantId, userId, toolId, toolVersionId });
    await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).claimForExecution(
        crashedTask, "worker-crashed", new Date(nowMs), new Date(nowMs - 45_000), 3
      ));
    nowMs += 60_000;
    const recoveredConsumer = new TaskConsumer({
      database: connection.db,
      processors: new Map([[toolId, { execute: async () => ({ recovered: true }) }]]),
      workerId: "worker-recovery",
      maxAttempts: 3,
      leaseMs: 45_000,
      heartbeatIntervalMs: 10_000,
      now: () => new Date(nowMs),
      onError: () => undefined
    });
    await recoveredConsumer.handle(job(tenantId, crashedTask));
    const recoveredAttempts = await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).listAttempts(crashedTask));
    assert.equal(recoveredAttempts.length, 2);
    assert.equal(recoveredAttempts[1]?.status, "failed");
    assert.equal(recoveredAttempts[1]?.errorCode, "TASK_WORKER_LEASE_EXPIRED");
    assert.equal(recoveredAttempts[0]?.status, "succeeded");
    assert.equal((await taskStatus(connection.db, tenantId, crashedTask)), "succeeded");
    const recoveredOutbox = await withTenantContext(connection.db, tenantId, (tx) =>
      tx.execute(sql`select event_type from outbox_events where aggregate_id = ${crashedTask}`));
    assert.equal(recoveredOutbox.length, 1,
      "lease recovery must enqueue an Outbox event so a lost BullMQ job cannot strand the task");

    // 已触达上游的 Worker 崩溃后，租约过期只收尾，不自动重放副作用。
    const staleTask = await insertTask(connection.db, { tenantId, userId, toolId, toolVersionId });
    let releaseStale!: (value: unknown) => void;
    let markStaleStarted!: () => void;
    const staleStarted = new Promise<void>((resolve) => { markStaleStarted = resolve; });
    const staleResult = new Promise<unknown>((resolve) => { releaseStale = resolve; });
    const staleConsumer = new TaskConsumer({
      database: connection.db,
      processors: new Map([[toolId, { execute: async () => { markStaleStarted(); return staleResult; } }]]),
      workerId: "worker-stale",
      leaseMs: 45_000,
      heartbeatIntervalMs: 10_000,
      now: () => new Date(nowMs),
      onError: () => undefined
    });
    const staleRun = staleConsumer.handle(job(tenantId, staleTask));
    await staleStarted;
    await connection.db.execute(sql`update task_attempts
      set heartbeat_at = now() - interval '2 minutes'
      where task_id = ${staleTask} and status = 'running'`);
    const recoveryConsumer = new TaskConsumer({
      database: connection.db,
      processors: new Map([[toolId, {
        execute: async () => { assert.fail("interrupted task must not be replayed automatically"); }
      }]]),
      workerId: "worker-recovery-2",
      leaseMs: 45_000,
      heartbeatIntervalMs: 10_000,
      now: () => new Date(nowMs),
      onError: () => undefined
    });
    await recoveryConsumer.handle(job(tenantId, staleTask));
    releaseStale({ worker: "stale" });
    await staleRun;
    const [staleTaskRow] = await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).getById(staleTask));
    assert.equal(staleTaskRow?.status, "failed");
    assert.equal(staleTaskRow?.errorCode, "TASK_EXECUTION_INTERRUPTED");
    assert.equal(staleTaskRow?.output, null);
    const staleAttempts = await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).listAttempts(staleTask));
    assert.equal(staleAttempts.length, 1);
    assert.equal(staleAttempts[0]?.status, "failed");
    assert.equal(staleAttempts[0]?.errorCode, "TASK_EXECUTION_INTERRUPTED");

    // 尚未触达上游就崩溃的 attempt 仍可安全重试。
    const notStartedTask = await insertTask(connection.db, { tenantId, userId, toolId, toolVersionId });
    const notStartedClaim = await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).claimForExecution(
        notStartedTask, "worker-crashed-before-upstream", new Date(nowMs), new Date(nowMs - 45_000), 3
      ));
    assert.ok(notStartedClaim?.attempt);
    nowMs += 60_000;
    const replayConsumer = new TaskConsumer({
      database: connection.db,
      processors: new Map([[toolId, { execute: async () => ({ replayed: true }) }]]),
      workerId: "worker-replay",
      maxAttempts: 3,
      leaseMs: 45_000,
      heartbeatIntervalMs: 10_000,
      now: () => new Date(nowMs),
      onError: () => undefined
    });
    await replayConsumer.handle(job(tenantId, notStartedTask));
    assert.equal((await taskStatus(connection.db, tenantId, notStartedTask)), "succeeded");

    // 已触达上游后退回可重试错误也不能自动重放，避免重复业务写入。
    const executedOnceTask = await insertTask(connection.db, { tenantId, userId, toolId, toolVersionId });
    let processorCalls = 0;
    const errorConsumer = new TaskConsumer({
      database: connection.db,
      processors: new Map([[toolId, { execute: async () => {
        processorCalls += 1;
        throw Object.assign(new Error("upstream timeout"), {
          code: "UPSTREAM_TIMEOUT", retryable: true
        });
      } }]]),
      workerId: "worker-error",
      maxAttempts: 3,
      leaseMs: 45_000,
      heartbeatIntervalMs: 10_000,
      now: () => new Date(nowMs),
      onError: () => undefined
    });
    await errorConsumer.handle(job(tenantId, executedOnceTask));
    assert.equal(processorCalls, 1);
    assert.equal((await taskStatus(connection.db, tenantId, executedOnceTask)), "failed");
    const errorAttempts = await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).listAttempts(executedOnceTask));
    assert.equal(errorAttempts.length, 1);

    // 达到最大执行次数的崩溃任务进入 failed，不再无限重投。
    const exhaustedTask = await insertTask(connection.db, { tenantId, userId, toolId, toolVersionId });
    await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).claimForExecution(
        exhaustedTask, "worker-crashed-final", new Date(nowMs), new Date(nowMs - 45_000), 1
      ));
    nowMs += 60_000;
    const exhaustedConsumer = new TaskConsumer({
      database: connection.db,
      processors: new Map([[toolId, { execute: async () => { assert.fail("exhausted task must not execute"); } }]]),
      workerId: "worker-recovery-final",
      maxAttempts: 1,
      leaseMs: 45_000,
      heartbeatIntervalMs: 10_000,
      now: () => new Date(nowMs),
      onError: () => undefined
    });
    await exhaustedConsumer.handle(job(tenantId, exhaustedTask));
    assert.equal((await taskStatus(connection.db, tenantId, exhaustedTask)), "failed");
    const exhaustedAttempts = await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).listAttempts(exhaustedTask));
    assert.equal(exhaustedAttempts[0]?.errorCode, "TASK_WORKER_LEASE_EXPIRED");

    // 伪造租户提示不能读取/执行其他租户任务。
    const before = executed.length;
    await consumer.handle(job(otherTenantId, retryTaskId));
    assert.equal(executed.length, before);
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});

const job = (tenantId: string, taskId: string) => ({
  name: "task.execute", payload: { tenantId, taskId }
});

async function taskStatus(database: Database, tenantId: string, taskId: string): Promise<string> {
  const rows = await withTenantContext(database, tenantId, (tx) =>
    new TaskRepository(tx, tenantId).getById(taskId));
  return rows[0]?.status ?? "missing";
}

async function insertTask(database: Database, ids: {
  tenantId: string; userId: string; toolId: string; toolVersionId: string;
}): Promise<string> {
  const taskId = randomUUID();
  await database.execute(sql`insert into tasks
    (id, tenant_id, created_by, tool_id, tool_version_id, status, input, scheduled_at)
    values (${taskId}, ${ids.tenantId}, ${ids.userId}, ${ids.toolId}, ${ids.toolVersionId},
      'queued', '{}'::jsonb, now() - interval '1 minute')`);
  return taskId;
}

async function seed(database: Database, ids: {
  userId: string; tenantId: string; otherTenantId: string; toolId: string; toolVersionId: string;
}): Promise<void> {
  await database.execute(sql`insert into users (id, display_name) values (${ids.userId}, 'TASK-02 User')`);
  await database.execute(sql`insert into tenants (id, name, slug, created_by) values
    (${ids.tenantId}, 'TASK-02', ${`task02-${process.pid}`}, ${ids.userId}),
    (${ids.otherTenantId}, 'TASK-02 Other', ${`task02-other-${process.pid}`}, ${ids.userId})`);
  await database.execute(sql`insert into tenant_members (tenant_id, user_id, role, status, joined_at) values
    (${ids.tenantId}, ${ids.userId}, 'owner', 'active', now())`);
  await database.execute(sql`insert into tools
    (id, owner_scope, tenant_id, connection_id, namespace, internal_name, external_name,
     description, status, risk_level, created_by)
    values (${ids.toolId}, 'tenant', ${ids.tenantId}, null, 'crm', 'lookup', 'lookup',
      '', 'published', 'low', ${ids.userId})`);
  await database.execute(sql`insert into tool_versions
    (id, tool_id, version, input_schema, execution_config, response_mapping,
     confirmation_policy, idempotency_policy, created_by)
    values (${ids.toolVersionId}, ${ids.toolId}, 1, '{"type":"object"}'::jsonb,
      '{"method":"GET","path":"/x"}'::jsonb, null, '{"required":false}'::jsonb,
      '{"enabled":false}'::jsonb, ${ids.userId})`);
}