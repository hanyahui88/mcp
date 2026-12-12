import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { test } from "node:test";
import {
  createDatabase,
  runMigrations,
  sql,
  TenantRepository,
  withTenantContext
} from "../packages/database/src/index.js";
import { outboxEvents, tools } from "../packages/database/src/schema/index.js";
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
  const userId = randomUUID();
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

  try {
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    await connection.db.execute(sql`insert into users (id, display_name) values (${userId}, 'BE-09 Test')`);
    await connection.db.execute(sql`insert into tenants (id, name, slug, created_by)
      values (${tenantId}, 'BE-09 Tenant', ${`be09-${process.pid}`}, ${userId})`);
    await connection.db.execute(sql`insert into tenant_members
      (tenant_id, user_id, role, status, joined_at)
      values (${tenantId}, ${userId}, 'owner', 'active', now())`);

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
      tx.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, created.importId)));
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0]?.eventType, "openapi.import.queued");

    const initial = await service.get(session, tenantId, created.importId) as Record<string, unknown>;
    assert.equal(initial.status, "queued");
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
      tx.select().from(tools).where(eq(tools.tenantId, tenantId)));
    assert.equal(tenantTools.length, 0,
      "OpenAPI import persists reviewable Draft output only; it must not create or publish Registry tools");
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});
