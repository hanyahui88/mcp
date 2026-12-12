import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  createDatabase,
  runMigrations,
  sql,
  PlatformAdminRepository,
  PlatformAuditLogRepository,
  TenantRepository,
  withPlatformAdminContext,
  withTenantContext
} from "../packages/database/src/index.js";
import { SkillService } from "../apps/web/src/modules/skills/skill-service.js";

const databaseUrl = process.env.DATABASE_URL_TEST;

test("BE-10 writes platform Skill lifecycle audit to a separate RLS-protected append-only log", {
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
  const schemaName = `be10_platform_audit_${process.pid}`;
  const roleName = `be10_app_${process.pid}`;
  const userId = randomUUID();
  const tenantId = randomUUID();
  const session = {
    sessionId: randomUUID(),
    userId,
    issuer: "https://issuer.example.test",
    subject: "auth0|platform-audit-test",
    displayName: "Platform Admin",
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
    await connection.db.execute(sql`insert into users (id, display_name) values (${userId}, 'Platform Admin')`);
    await connection.db.execute(sql`insert into tenants (id, name, slug, created_by)
      values (${tenantId}, 'Audit Tenant', ${`audit-${process.pid}`}, ${userId})`);
    await connection.db.execute(sql`insert into tenant_members
      (tenant_id, user_id, role, status, joined_at)
      values (${tenantId}, ${userId}, 'owner', 'active', now())`);
    await connection.db.execute(sql`insert into platform_admins (user_id, granted_by, status)
      values (${userId}, ${userId}, 'active')`);

    await connection.client.unsafe(`create role "${roleName}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await connection.client.unsafe(`grant usage on schema "${schemaName}" to "${roleName}"`);
    await connection.client.unsafe(`grant select, insert, update, delete on all tables in schema "${schemaName}" to "${roleName}"`);
    await connection.client.unsafe(`set role "${roleName}"`);

    const service = new SkillService(
      connection.db,
      new TenantRepository(connection.db),
      new PlatformAdminRepository(connection.db)
    );
    const draft = await service.createPlatformDraft(session, {
      name: "platform-audit-sample",
      description: "Audited platform Skill",
      content: "# Platform-only body that must never enter audit metadata"
    }, "be10-platform-create");
    await service.updatePlatformDraft(session, draft.skill.id, {
      name: "platform-audit-sample",
      description: "Updated platform Skill",
      content: "# Updated body that must never enter audit metadata"
    }, "be10-platform-update");
    await service.publishPlatform(session, draft.skill.id, 2, "be10-platform-publish");
    await service.disablePlatform(session, draft.skill.id, "be10-platform-disable");

    const audit = await withPlatformAdminContext(connection.db, userId, (tx) =>
      new PlatformAuditLogRepository(tx).list(50));
    const actions = audit.map((record) => record.action);
    assert.ok(actions.includes("skill.created"));
    assert.equal(actions.filter((action) => action === "skill.version_created").length, 2);
    assert.ok(actions.includes("skill.published"));
    assert.ok(actions.includes("skill.disabled"));
    assert.equal(audit.every((record) => record.actorUserId === userId &&
      record.actorType === "platform_admin" && record.resourceId === draft.skill.id), true);
    assert.equal(JSON.stringify(audit).includes("Platform-only body"), false);
    assert.equal(JSON.stringify(audit).includes("Updated body"), false);

    const tenantVisible = await withTenantContext(connection.db, tenantId, (tx) =>
      new PlatformAuditLogRepository(tx).list(50));
    assert.equal(tenantVisible.length, 0,
      "tenant context must not expose platform-level audit records");
  } finally {
    try { await connection.client.unsafe("reset role"); } catch { /* best-effort role reset */ }
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.client.unsafe(`drop role if exists "${roleName}"`);
    await connection.close();
  }
});
