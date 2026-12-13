import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  createDatabase,
  runMigrations,
  sql,
  TenantRepository,
  withTenantContext
} from "../packages/database/src/index.js";
import { OpenApiImportJobService } from "../apps/web/src/modules/openapi/openapi-import-job-service.js";
import { OpenApiImportService } from "../apps/web/src/modules/openapi/openapi-import-service.js";

const databaseUrl = process.env.DATABASE_URL_TEST;
const document = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "CRM API", version: "1.0.0" },
  paths: {
    "/customers/{customerId}": {
      get: {
        operationId: "getCustomer",
        summary: "Get a customer",
        parameters: [{
          name: "customerId", in: "path", required: true,
          schema: { type: "string", minLength: 1 }
        }],
        responses: {}
      }
    }
  }
});

test("BE-09 persists an async OpenAPI import, processes it through the Worker boundary, and never auto-publishes", {
  skip: !databaseUrl,
  timeout: 25_000
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `be09_openapi_job_${process.pid}`;
  const roleName = `be09_app_${process.pid}`;
  const userId = randomUUID();
  const memberId = randomUUID();
  const tenantId = randomUUID();
  const session = {
    sessionId: randomUUID(),
    userId,
    issuer: "https://issuer.example.test",
    subject: "auth0|be09-worker-test",
    displayName: "BE-09 Test",
    emailSnapshot: null,
    expiresAt: new Date(Date.now() + 60_000)
  };
  const memberSession = { ...session, userId: memberId, subject: "auth0|be09-member" };

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await connection.db.execute(sql`insert into users (id, display_name) values
      (${userId}, 'BE-09 Test'), (${memberId}, 'BE-09 Member')`);
    await connection.db.execute(sql`insert into tenants (id, name, slug, created_by)
      values (${tenantId}, 'BE-09 Tenant', ${`be09-${process.pid}`}, ${userId})`);
    await connection.db.execute(sql`insert into tenant_members
      (tenant_id, user_id, role, status, joined_at)
      values (${tenantId}, ${userId}, 'owner', 'active', now()),
             (${tenantId}, ${memberId}, 'member', 'active', now())`);

    await connection.client.unsafe(`create role "${roleName}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await connection.client.unsafe(`grant usage on schema "${schemaName}" to "${roleName}"`);
    await connection.client.unsafe(`grant select, insert, update, delete on all tables in schema "${schemaName}" to "${roleName}"`);
    await connection.client.unsafe(`set role "${roleName}"`);

    const importer = new OpenApiImportService(
      { request: async () => { throw new Error("URL connector should not be used for text imports"); } } as never,
      { assertImportAllowed: async () => undefined, verifyConnection: async () => undefined }
    );
    const service = new OpenApiImportJobService(
      connection.db,
      new TenantRepository(connection.db),
      importer
    );

    const created = await service.create(session, tenantId, {
      document,
      options: { namespace: "crm" }
    }, "be09-create");
    assert.equal(created.status, "queued");

    const outbox = await withTenantContext(connection.db, tenantId, (tx) =>
      tx.execute(sql`select event_type from outbox_events where aggregate_id = ${created.importId}`));
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0]?.event_type, "openapi.import.queued");

    const initial = await service.get(session, tenantId, created.importId) as Record<string, unknown>;
    assert.equal(initial.status, "queued");
    assert.equal(initial.importId, created.importId);
    assert.equal("sourceDocument" in initial, false);
    assert.equal("sourceUrl" in initial, false);

    const processed = await service.process(tenantId, created.importId, "worker-be09", "be09-process");
    assert.equal(processed.status, "succeeded");
    if (processed.status !== "succeeded") assert.fail("OpenAPI import should succeed");

    const finalRecord = await service.get(session, tenantId, created.importId) as Record<string, unknown>;
    assert.equal(finalRecord.status, "succeeded");
    const result = finalRecord.result as { drafts?: Array<{ externalName: string }> };
    assert.equal(result.drafts?.length, 1);
    assert.equal(result.drafts?.[0]?.externalName, "getCustomer");

    const tenantTools = await withTenantContext(connection.db, tenantId, (tx) =>
      tx.execute(sql`select id from tools where tenant_id = ${tenantId}`));
    assert.equal(tenantTools.length, 0,
      "OpenAPI import persists reviewable Draft output only; it must not create or publish Registry tools");

    // 候选选择与 Draft 生成：重复调用幂等，且只创建 Draft，不自动发布。
    const candidates = await service.candidates(session, tenantId, created.importId);
    assert.equal(candidates.candidates.length, 1);
    assert.equal(candidates.candidates[0]?.operationId, "getCustomer");
    const selected = await service.select(session, tenantId, created.importId,
      { operationIds: ["getCustomer"] });
    assert.deepEqual(selected.selectedOperations, ["getCustomer"]);
    const drafts = await service.createDrafts(session, tenantId, created.importId, "be09-drafts");
    assert.equal(drafts.drafts.length, 1);
    const repeated = await service.createDrafts(session, tenantId, created.importId, "be09-drafts-2");
    assert.deepEqual(repeated.drafts, drafts.drafts);
    const draftTools = await withTenantContext(connection.db, tenantId, (tx) =>
      tx.execute(sql`select id, status from tools where tenant_id = ${tenantId}`));
    assert.equal(draftTools.length, 1);
    assert.equal(draftTools[0]?.status, "draft");

    // 同名 Draft 已存在时复用已有工具，而不是因唯一约束失败。
    const duplicate = await service.create(session, tenantId, {
      document, options: { namespace: "crm" }
    }, "be09-duplicate-create");
    await service.process(tenantId, duplicate.importId, "worker-be09", "be09-duplicate-process");
    const duplicateDrafts = await service.createDrafts(session, tenantId, duplicate.importId, "be09-duplicate-drafts");
    assert.equal(duplicateDrafts.drafts[0]?.toolId, drafts.drafts[0]?.toolId);
    const afterDuplicate = await withTenantContext(connection.db, tenantId, (tx) =>
      tx.execute(sql`select id from tools where tenant_id = ${tenantId}`));
    assert.equal(afterDuplicate.length, 1);

    // 取消只影响未完成导入；已成功导入不可取消。
    const cancellable = await service.create(session, tenantId, {
      document, options: { namespace: "crm-cancel" }
    }, "be09-cancel-create");
    await assert.rejects(
      service.create(memberSession, tenantId, { document, options: { namespace: "crm-member" } },
        "be09-member-create"),
      (error: unknown) => error instanceof Error && "code" in error &&
        error.code === "AUTHORIZATION_DENIED"
    );
    await assert.rejects(
      service.cancel(memberSession, tenantId, cancellable.importId),
      (error: unknown) => error instanceof Error && "code" in error &&
        error.code === "AUTHORIZATION_DENIED"
    );
    const cancelled = await service.cancel(session, tenantId, cancellable.importId);
    assert.equal(cancelled.status, "cancelled");
    await assert.rejects(
      service.cancel(session, tenantId, created.importId),
      (error: unknown) => error instanceof Error && "code" in error &&
        error.code === "OPENAPI_IMPORT_NOT_CANCELLABLE"
    );
  } finally {
    try { await connection.client.unsafe("reset role"); } catch { /* best-effort role reset */ }
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.client.unsafe(`drop role if exists "${roleName}"`);
    await connection.close();
  }
});
