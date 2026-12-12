import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import { sql, createDatabase, runMigrations, type Database } from "../packages/database/src/index.js";
import type { TenantContext } from "../packages/core/src/tenant-context.js";
import {
  DatabaseToolExecutionAuditWriter,
  DatabaseToolExecutionAuthorizer,
  DatabaseToolExecutionCatalog
} from "../apps/web/src/modules/tools/execution/database-execution-adapters.js";
import { ToolExecutionService } from "../apps/web/src/modules/tools/execution/tool-execution-service.js";
import { DenyAllConfirmationVerifier } from "../apps/web/src/modules/tools/execution/confirmation-verifier.js";
import { ToolExecutionServiceError } from "../apps/web/src/modules/tools/execution/tool-execution-errors.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

const contextFor = (tenantId: string, userId: string): TenantContext => ({
  tenantId,
  userId,
  issuer: "https://issuer.example.test",
  platformSubject: "subject",
  scopes: [],
  requestId: "be07-request",
  expiresAt: Date.now() + 60_000
});

const isCode = (code: string) => (error: unknown) =>
  error instanceof ToolExecutionServiceError && error.code === code;

/** BE-07 数据库集成：真实校验已发布版本读取、成员复核、执行审计和平台优先级。 */
test("BE-07 executes a published Tool from PostgreSQL and writes sanitized audit", {
  skip: !databaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `be07_exec_${process.pid}`;
  const userId = randomUUID();
  const tenantId = randomUUID();
  const connectionId = randomUUID();
  const tenantToolId = randomUUID();
  const versionId = randomUUID();
  const platformToolId = randomUUID();
  const platformVersionId = randomUUID();

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await seedExecutionFixture(connection.db, {
      userId, tenantId, connectionId, tenantToolId, versionId, platformToolId, platformVersionId
    });

    const context = contextFor(tenantId, userId);
    const catalog = new DatabaseToolExecutionCatalog(connection.db);

    // 平台保留命名空间时，同名租户工具不可见，只能解析到平台工具。
    const preferred = await catalog.loadTarget(context, "crm", "lookup_customer");
    assert.equal(preferred?.toolId, platformToolId);
    assert.equal(preferred?.connection, null);

    // 删除平台保留记录和平台工具后，租户已发布工具成为执行目标。
    await connection.db.execute(sql`delete from platform_tool_namespaces where namespace = 'crm'`);
    await connection.db.execute(sql`delete from tools where id = ${platformToolId}`);
    const target = await catalog.loadTarget(context, "crm", "lookup_customer");
    assert.equal(target?.toolId, tenantToolId);
    assert.equal(target?.version?.versionId, versionId);
    assert.equal(target?.connection?.id, connectionId);
    assert.deepEqual(target?.version?.executionConfig, { method: "GET", path: "/customers/{customerId}" });

    const authorizer = new DatabaseToolExecutionAuthorizer(connection.db);
    await authorizer.assertExecutionAllowed(context);
    await connection.db.execute(sql`update tenant_members set status = 'suspended'
      where tenant_id = ${tenantId} and user_id = ${userId}`);
    await assert.rejects(authorizer.assertExecutionAllowed(context), isCode("TENANT_MEMBERSHIP_REQUIRED"));
    await connection.db.execute(sql`update tenant_members set status = 'active'
      where tenant_id = ${tenantId} and user_id = ${userId}`);

    await connection.db.execute(sql`delete from platform_tool_namespaces where namespace = 'crm'`);
    await connection.db.execute(sql`delete from tools where id = ${platformToolId}`);
    const service = new ToolExecutionService({
      authorizer,
      catalog,
      credentials: {
        withResolvedCredentialForContext: async () => {
          throw new Error("auth_type=none must not resolve credentials");
        }
      },
      engine: { execute: async () => ({ output: { ok: true }, isError: false }) },
      confirmation: new DenyAllConfirmationVerifier(),
      audit: new DatabaseToolExecutionAuditWriter(connection.db)
    });
    const result = await service.execute(context, {
      toolName: "crm.lookup_customer",
      arguments: { customerId: "c-1" }
    });
    assert.deepEqual(result.output, { ok: true });

    const audits = await connection.db.execute(sql`select action, resource_id, metadata from audit_logs`);
    assert.equal(audits.length, 1);
    assert.equal(String(audits[0]?.action), "tool.execution");
    assert.equal(String(audits[0]?.resource_id), tenantToolId);
    assert.equal(JSON.stringify(audits[0]?.metadata).includes("customerId"), false);

    await connection.db.execute(sql`update tools set status = 'disabled' where id = ${tenantToolId}`);
    await assert.rejects(service.execute(context, {
      toolName: "crm.lookup_customer",
      arguments: { customerId: "c-1" }
    }), isCode("TOOL_DISABLED"));
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});

/** 写入最小可信执行夹具：用户、租户成员、连接、已发布工具版本及平台同名工具。 */
async function seedExecutionFixture(database: Database, ids: {
  userId: string; tenantId: string; connectionId: string; tenantToolId: string;
  versionId: string; platformToolId: string; platformVersionId: string;
}): Promise<void> {
  const inputSchema = JSON.stringify({
    type: "object",
    properties: { customerId: { type: "string" } },
    required: ["customerId"],
    additionalProperties: false
  });
  const executionConfig = JSON.stringify({ method: "GET", path: "/customers/{customerId}" });
  await database.execute(sql`insert into users (id, display_name) values (${ids.userId}, 'BE-07 User')`);
  await database.execute(sql`insert into tenants (id, name, slug, created_by)
    values (${ids.tenantId}, 'BE-07 Tenant', ${`be07-${process.pid}`}, ${ids.userId})`);
  await database.execute(sql`insert into tenant_members (tenant_id, user_id, role, status, joined_at)
    values (${ids.tenantId}, ${ids.userId}, 'owner', 'active', now())`);
  await database.execute(sql`insert into business_connections
    (id, tenant_id, name, system_type, environment, base_url, auth_type, created_by)
    values (${ids.connectionId}, ${ids.tenantId}, 'CRM', 'rest', 'development',
      'https://crm.example.test/api', 'none', ${ids.userId})`);
  await database.execute(sql`insert into tools
    (id, owner_scope, tenant_id, connection_id, namespace, internal_name, external_name,
     description, status, risk_level, created_by)
    values (${ids.tenantToolId}, 'tenant', ${ids.tenantId}, ${ids.connectionId}, 'crm',
      'lookup_customer', 'lookup_customer', 'Find a customer', 'published', 'low', ${ids.userId})`);
  await database.execute(sql`insert into tool_versions
    (id, tool_id, version, input_schema, execution_config, response_mapping,
     confirmation_policy, idempotency_policy, created_by)
    values (${ids.versionId}, ${ids.tenantToolId}, 1, ${inputSchema}::jsonb, ${executionConfig}::jsonb,
      null, '{"required":false}'::jsonb, '{"enabled":false}'::jsonb, ${ids.userId})`);
  await database.execute(sql`insert into tool_publications (tool_id, tool_version_id, published_by)
    values (${ids.tenantToolId}, ${ids.versionId}, ${ids.userId})`);
  await database.execute(sql`insert into platform_tool_namespaces (namespace) values ('crm')`);
  await database.execute(sql`insert into tools
    (id, owner_scope, tenant_id, connection_id, namespace, internal_name, external_name,
     description, status, risk_level, created_by)
    values (${ids.platformToolId}, 'platform', null, null, 'crm', 'lookup_customer',
      'lookup_customer', 'Platform lookup', 'published', 'low', ${ids.userId})`);
  await database.execute(sql`insert into tool_versions
    (id, tool_id, version, input_schema, execution_config, response_mapping,
     confirmation_policy, idempotency_policy, created_by)
    values (${ids.platformVersionId}, ${ids.platformToolId}, 1, ${inputSchema}::jsonb,
      ${executionConfig}::jsonb, null, '{"required":false}'::jsonb, '{"enabled":false}'::jsonb, ${ids.userId})`);
  await database.execute(sql`insert into tool_publications (tool_id, tool_version_id, published_by)
    values (${ids.platformToolId}, ${ids.platformVersionId}, ${ids.userId})`);
}