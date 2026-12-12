import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  createDatabase,
  OutboxDispatchRepository,
  runMigrations,
  sql
} from "../packages/database/src/index.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

/** 使用 CI 管理连接验证跨租户扫描仓储；生产 Worker 必须改用列权限受限的专用登录。 */
test("TASK-02 discovers tenant Outbox rows and recovers expired dispatch leases", {
  skip: !databaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `task02_outbox_${process.pid}`;
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const eventA = randomUUID();
  const eventB = randomUUID();
  const now = new Date("2026-12-12T04:00:00.000Z");

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    const taskA = randomUUID();
    const taskB = randomUUID();
    await connection.db.execute(sql`insert into outbox_events
      (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, status, attempts, available_at)
      values
      (${eventA}, ${tenantA}, 'task', ${taskA}, 'task.queued',
        ${JSON.stringify({ taskId: taskA })}::jsonb, 'pending', 0, ${now.toISOString()}::timestamptz),
      (${eventB}, ${tenantB}, 'task', ${taskB}, 'task.queued',
        ${JSON.stringify({ taskId: taskB })}::jsonb, 'pending', 0, ${now.toISOString()}::timestamptz)`);

    const repository = new OutboxDispatchRepository(connection.db);
    const tenants = await repository.listReadyTenantIds(now, new Date(now.getTime() - 60_000), 10);
    assert.deepEqual(new Set(tenants.map((item) => item.tenantId)), new Set([tenantA, tenantB]));

    const ready = await repository.listReadyForTenant(tenantA, now, new Date(now.getTime() - 60_000), 10);
    assert.equal(ready.length, 1);
    assert.equal(ready[0]?.id, eventA);
    assert.equal((await repository.claim(eventA, tenantA, now, new Date(now.getTime() - 60_000))).length, 1);
    assert.equal((await repository.claim(eventA, tenantA, now, new Date(now.getTime() - 60_000))).length, 0);
    const [firstAttempt] = await connection.db.execute(sql`select attempts from outbox_events where id = ${eventA}`);
    assert.equal(Number(firstAttempt?.attempts), 1);

    // 认领租约过期后，另一个 Worker 可再次认领同一事件，且崩溃尝试计数递增。
    const later = new Date(now.getTime() + 120_000);
    const reclaimed = await repository.claim(eventA, tenantA, later, new Date(now.getTime() + 60_000));
    assert.equal(reclaimed.length, 1);
    const [secondAttempt] = await connection.db.execute(sql`select attempts from outbox_events where id = ${eventA}`);
    assert.equal(Number(secondAttempt?.attempts), 2);
    assert.equal((await repository.markPublished(eventA, tenantA, later)).length, 1);

    const eventC = randomUUID();
    await connection.db.execute(sql`insert into outbox_events
      (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, status, attempts, available_at)
      values (${eventC}, ${tenantA}, 'task', ${randomUUID()}, 'task.queued',
        '{}'::jsonb, 'pending', 0, ${later.toISOString()}::timestamptz)`);
    await repository.claim(eventC, tenantA, later, new Date(later.getTime() - 60_000));
    await repository.markFailed(eventC, tenantA, "queue publish failed",
      new Date(later.getTime() + 1_000), 1, 1);
    const [dead] = await connection.db.execute(sql`select status from outbox_events where id = ${eventC}`);
    assert.equal(dead?.status, "dead");
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});
