import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  createDatabase,
  runMigrations,
  sql,
  withTenantContext,
  OutboxRepository,
  TaskRepository,
  TenantRepository,
  type Database
} from "../packages/database/src/index.js";
import type { PlatformSession } from "../apps/web/src/modules/identity/identity-service.js";
import { TaskService, TaskServiceError } from "../apps/web/src/modules/tasks/task-service.js";
import { OutboxDispatcher } from "../apps/web/src/modules/tasks/outbox-dispatcher.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

const isCode = (code: string) => (error: unknown) =>
  error instanceof TaskServiceError && error.code === code;

/** TASK-01 数据库集成：任务/幂等/Outbox 原子提交、重放、取消和分发确认。 */
test("TASK-01 creates tasks atomically with idempotency and outbox delivery", {
  skip: !databaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `task01_${process.pid}`;
  const userId = randomUUID();
  const tenantId = randomUUID();
  const toolId = randomUUID();
  const toolVersionId = randomUUID();

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await seed(connection.db, { userId, tenantId, toolId, toolVersionId });
    const session: PlatformSession = {
      sessionId: "session", userId, issuer: "https://issuer.example.test", subject: "subject",
      displayName: "Tester", emailSnapshot: null, expiresAt: new Date(Date.now() + 60_000)
    };
    const service = new TaskService(connection.db, new TenantRepository(connection.db));
    const command = {
      toolId, toolVersionId, input: { customerId: "c-1" }, idempotencyKey: "task-key-1"
    };

    const first = await service.create(session, tenantId, command, "req-1");
    const second = await service.create(session, tenantId, command, "req-2");
    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    assert.equal(second.task.id, first.task.id);

    await assert.rejects(
      service.create(session, tenantId, { ...command, input: { customerId: "c-2" } }, "req-3"),
      isCode("IDEMPOTENCY_CONFLICT")
    );

    const outbox = await withTenantContext(connection.db, tenantId, (tx) =>
      new OutboxRepository(tx, tenantId).listReady(new Date(Date.now() + 60_000)));
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0]?.eventType, "task.queued");

    const published: string[] = [];
    const dispatcher = new OutboxDispatcher(connection.db, {
      publish: async (event) => { published.push(event.eventId); }
    }, { onError: () => undefined });
    const dispatched = await dispatcher.dispatchTenant(tenantId);
    assert.deepEqual(dispatched, { published: 1, failed: 0, skipped: 0 });
    assert.deepEqual(published, [outbox[0]?.id]);
    assert.deepEqual(await dispatcher.dispatchTenant(tenantId), { published: 0, failed: 0, skipped: 0 });

    // 队列失败：事件回到 pending，attempts 递增且下一次可用时间被推迟。
    const failingCommand = { ...command, idempotencyKey: "task-key-2" };
    await service.create(session, tenantId, failingCommand, "req-4");
    const failing = new OutboxDispatcher(connection.db, {
      publish: async () => { throw new Error("queue down"); }
    }, { onError: () => undefined });
    assert.deepEqual(await failing.dispatchTenant(tenantId), { published: 0, failed: 1, skipped: 0 });
    const retryable = await withTenantContext(connection.db, tenantId, (tx) =>
      tx.execute(sql`select attempts, status, available_at from outbox_events where event_type = 'task.queued' and status = 'pending'`));
    assert.equal(Number(retryable[0]?.attempts), 1);
    assert.equal(String(retryable[0]?.status), "pending");

    // 取消只允许 queued；重复取消返回明确冲突。
    const cancelled = await service.cancel(session, tenantId, first.task.id, "req-5");
    assert.equal(cancelled.status, "cancelled");
    await assert.rejects(service.cancel(session, tenantId, first.task.id, "req-6"),
      isCode("TASK_NOT_CANCELLABLE"));

    // 原子认领：同一任务只有一次 running 尝试。
    const claimCommand = { ...command, idempotencyKey: "task-key-3" };
    const claimTarget = await service.create(session, tenantId, claimCommand, "req-7");
    const claim = await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).claimForExecution(claimTarget.task.id, "worker-1"));
    assert.equal(claim?.claimed, true);
    assert.equal(claim?.attempt?.attemptNumber, 1);
    const duplicate = await withTenantContext(connection.db, tenantId, (tx) =>
      new TaskRepository(tx, tenantId).claimForExecution(claimTarget.task.id, "worker-2"));
    assert.equal(duplicate?.claimed, false);
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});

/** 最小任务夹具：用户、租户成员、已发布工具版本。 */
async function seed(database: Database, ids: {
  userId: string; tenantId: string; toolId: string; toolVersionId: string;
}): Promise<void> {
  await database.execute(sql`insert into users (id, display_name) values (${ids.userId}, 'TASK-01 User')`);
  await database.execute(sql`insert into tenants (id, name, slug, created_by)
    values (${ids.tenantId}, 'TASK-01', ${`task01-${process.pid}`}, ${ids.userId})`);
  await database.execute(sql`insert into tenant_members (tenant_id, user_id, role, status, joined_at)
    values (${ids.tenantId}, ${ids.userId}, 'owner', 'active', now())`);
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