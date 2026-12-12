import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import { createDatabase, runMigrations, sql } from "../packages/database/src/index.js";
import { DatabaseToolConfirmationStore } from "../apps/web/src/modules/tools/execution/confirmation-store.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

test("SEC binds one-time confirmations to tenant, user, published tool version and canonical argument digest", {
  skip: !databaseUrl,
  timeout: 20_000
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `tool_confirm_${process.pid}`;
  const tenantId = randomUUID();
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const toolId = randomUUID();
  const versionId = randomUUID();
  const context = (id: string) => ({
    tenantId,
    userId: id,
    issuer: "https://auth.example.test/",
    platformSubject: `auth0|${id}`,
    scopes: ["tools:call"],
    requestId: "tool-confirmation-db-test",
    expiresAt: Date.now() + 60_000
  });

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await connection.db.execute(sql`insert into users (id, display_name) values
      (${userId}, 'Confirmation User'), (${otherUserId}, 'Other User')`);
    await connection.db.execute(sql`insert into tenants (id, name, slug, created_by) values
      (${tenantId}, 'Confirmation Tenant', ${`confirm-${process.pid}`}, ${userId})`);
    await connection.db.execute(sql`insert into tenant_members
      (tenant_id, user_id, role, status, joined_at) values
      (${tenantId}, ${userId}, 'owner', 'active', now()),
      (${tenantId}, ${otherUserId}, 'member', 'active', now())`);
    await connection.db.execute(sql`insert into tools
      (id, owner_scope, tenant_id, connection_id, namespace, internal_name, external_name,
       description, status, risk_level, created_by)
      values (${toolId}, 'tenant', ${tenantId}, null, 'crm', 'delete_customer',
        'delete_customer', 'Delete customer', 'published', 'high', ${userId})`);
    await connection.db.execute(sql`insert into tool_versions
      (id, tool_id, version, input_schema, execution_config, response_mapping,
       confirmation_policy, idempotency_policy, created_by)
      values (${versionId}, ${toolId}, 1,
        '{"type":"object","properties":{"customerId":{"type":"string"}},"required":["customerId"],"additionalProperties":false}'::jsonb,
        '{"method":"DELETE","path":"/customers/{customerId}"}'::jsonb,
        null, '{"required":false}'::jsonb, '{"enabled":false}'::jsonb, ${userId})`);
    await connection.db.execute(sql`insert into tool_publications (tool_id, tool_version_id, published_by)
      values (${toolId}, ${versionId}, ${userId})`);

    const store = new DatabaseToolConfirmationStore(connection.db);
    const request = {
      context: context(userId),
      toolId,
      versionId,
      toolName: "crm.delete_customer",
      arguments: { customerId: "c-1", filter: { active: true, tags: ["a", "b"] } }
    };
    const grant = await store.issue(request);
    assert.match(grant.confirmationId, /^[0-9a-f-]{36}$/);
    assert.ok(grant.expiresAt.getTime() > Date.now());

    assert.equal(await store.verify({
      ...request,
      confirmationId: grant.confirmationId,
      arguments: { customerId: "c-2", filter: { active: true, tags: ["a", "b"] } }
    }), false);
    assert.equal(await store.verify({
      ...request,
      context: context(otherUserId),
      confirmationId: grant.confirmationId
    }), false);
    assert.equal(await store.verify({
      ...request,
      versionId: randomUUID(),
      confirmationId: grant.confirmationId
    }), false);

    // JSON 对象属性顺序不影响摘要；匹配的确认凭证只能消费一次。
    const consumed = await store.verify({
      ...request,
      confirmationId: grant.confirmationId,
      arguments: { filter: { tags: ["a", "b"], active: true }, customerId: "c-1" }
    });
    assert.equal(consumed, true);
    assert.equal(await store.verify({ ...request, confirmationId: grant.confirmationId }), false);

    const expiredGrant = await store.issue(request);
    await connection.db.execute(sql`update tool_execution_confirmations
      set expires_at = created_at + interval '1 millisecond'
      where id = ${expiredGrant.confirmationId}`);
    assert.equal(await store.verify({ ...request, confirmationId: expiredGrant.confirmationId }), false);
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});
