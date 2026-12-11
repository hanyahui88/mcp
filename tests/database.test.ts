import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import { sql } from "../packages/database/src/index.js";
import { runMigrations } from "../packages/database/src/migrations.js";
import { DatabaseConfigurationError, parseDatabaseConfig } from "../packages/database/src/config.js";
import { createDatabase } from "../packages/database/src/client.js";
import { withTenantContext } from "../packages/database/src/tenant-context.js";
import { IdentityRepository, UserSessionRepository } from "../packages/database/src/repositories/identity-repository.js";

test("database config validates PostgreSQL URL and pool bounds without exposing secrets", () => {
  const parsed = parseDatabaseConfig({ DATABASE_URL: "postgres://user:secret@localhost:5432/app" });
  assert.equal(parsed.poolMax, 10);
  assert.equal(parsed.idleTimeoutSeconds, 20);
  assert.equal(parsed.connectTimeoutSeconds, 10);
  assert.equal(parsed.maxLifetimeSeconds, 1800);

  assert.throws(
    () => parseDatabaseConfig({ DATABASE_URL: "mysql://user:secret@localhost:3306/app" }),
    (error: unknown) => {
      assert.ok(error instanceof DatabaseConfigurationError);
      assert.equal(error.message.includes("secret"), false);
      return true;
    }
  );
  assert.throws(() => parseDatabaseConfig({}), DatabaseConfigurationError);
});

const testDatabaseUrl = process.env.DATABASE_URL_TEST;
const coreTables = ["users","external_identities","user_sessions","tenants","tenant_members","tenant_invitations","business_connections","connection_credentials","user_credential_bindings","model_provider_configs","model_provider_credentials","tools","tool_versions","tool_publications","mcp_clients","oauth_authorizations","tasks","task_attempts","stored_files","idempotency_records","outbox_events","audit_logs","usage_records","quota_policies"];
const tenantScopedTables = coreTables.filter((name) => name !== "users" && name !== "external_identities" && name !== "user_sessions");

test("PostgreSQL connection, transaction rollback and failed migration rollback", {
  skip: !testDatabaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: testDatabaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `db02_test_${process.pid}`;
  const failureSchemaName = `db02_failure_${process.pid}`;

  try {
    const result = await connection.db.execute(sql`select 1 as value`);
    assert.equal(Number(result[0]?.value), 1);

    await assert.rejects(
      connection.db.transaction(async (tx) => {
        await tx.execute(sql`create temporary table db02_rollback_probe (id integer)`);
        throw new Error("force transaction rollback");
      }),
      /force transaction rollback/
    );
    const rollbackProbe = await connection.db.execute(
      sql`select to_regclass('pg_temp.db02_rollback_probe') as relation`
    );
    assert.equal(rollbackProbe[0]?.relation, null);

    // 在独立 Schema 中执行完整迁移，既验证升级路径，也避免污染共享测试库。
    await connection.client.unsafe(`create schema "${schemaName}"`);
    await connection.client.unsafe(`set search_path to "${schemaName}"`);
    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });

    const migratedTables = await connection.db.execute(sql`
      select count(*)::integer as count
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = ${schemaName}
        and c.relkind = 'r'
        and c.relname in (${sql.join(coreTables.map((name) => sql`${name}`), sql`, `)})
    `);
    assert.equal(Number(migratedTables[0]?.count), coreTables.length);

    // 每张表和每个物理字段都必须有非空中文 COMMENT。
    const missingTableComments = await connection.db.execute(sql`
      select count(*)::integer as count
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = ${schemaName}
        and c.relkind = 'r'
        and c.relname in (${sql.join(coreTables.map((name) => sql`${name}`), sql`, `)})
        and obj_description(c.oid, 'pg_class') is null
    `);
    assert.equal(Number(missingTableComments[0]?.count), 0, "core tables must all have Chinese table comments");

    const missingColumnComments = await connection.db.execute(sql`
      select count(*)::integer as count
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid
      where n.nspname = ${schemaName}
        and c.relkind = 'r'
        and c.relname in (${sql.join(coreTables.map((name) => sql`${name}`), sql`, `)})
        and a.attnum > 0
        and not a.attisdropped
        and col_description(c.oid, a.attnum) is null
    `);
    assert.equal(Number(missingColumnComments[0]?.count), 0, "core columns must all have Chinese column comments");

    const foreignKeys = await connection.db.execute(sql`
      select count(*)::integer as count
      from pg_constraint constraint_row
      join pg_class table_row on table_row.oid = constraint_row.conrelid
      join pg_namespace namespace_row on namespace_row.oid = table_row.relnamespace
      where namespace_row.nspname = ${schemaName}
        and table_row.relname in (${sql.join(coreTables.map((name) => sql`${name}`), sql`, `)})
        and constraint_row.contype = 'f'
    `);
    assert.equal(Number(foreignKeys[0]?.count), 0, "core schema must not create physical foreign keys");

    // DB-04 所有租户业务表必须启用并强制 RLS；平台/租户混合表也必须启用 RLS。
    const rlsTables = await connection.db.execute(sql`
      select c.relname, c.relrowsecurity, c.relforcerowsecurity
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=${schemaName} and c.relname in (${sql.join(tenantScopedTables.map((name) => sql`${name}`), sql`, `)})
    `);
    assert.equal(rlsTables.length, tenantScopedTables.length);
    for (const table of rlsTables) {
      assert.equal(table.relrowsecurity, true, `${table.relname} must enable RLS`);
      assert.equal(table.relforcerowsecurity, true, `${table.relname} must force RLS`);
    }

    const userRows = await connection.client`
      insert into users (display_name) values ('DB-02 Integration User') returning id
    `;
    const userId = userRows[0]?.id;
    assert.ok(userId);

    const tenantRows = await connection.client`
      insert into tenants (name, slug, created_by)
      values ('DB-02 Integration Tenant', ${`db02-${process.pid}`}, ${userId})
      returning id
    `;
    const tenantId = tenantRows[0]?.id;
    assert.ok(tenantId);

    await connection.client`
      insert into external_identities (user_id, issuer, subject, email_snapshot)
      values (${userId}, 'https://issuer.example.test', 'subject-db02', 'same@example.test')
    `;

    // BE-02：身份映射按 issuer+subject 唯一；相同邮箱不得触发自动合并。
    const identityRepository = new IdentityRepository(connection.db);
    const firstIdentity = await identityRepository.resolveVerifiedIdentity({
      issuer: "https://be02-issuer.example.test/", subject: "be02-subject-1",
      email: "same@example.test", emailVerified: true, name: "BE-02 User"
    });
    const repeatedIdentity = await identityRepository.resolveVerifiedIdentity({
      issuer: "https://be02-issuer.example.test/", subject: "be02-subject-1",
      email: "changed@example.test", emailVerified: true, name: "Changed Name"
    });
    const separateIdentity = await identityRepository.resolveVerifiedIdentity({
      issuer: "https://another-be02-issuer.example.test/", subject: "be02-subject-1",
      email: "same@example.test", emailVerified: true
    });
    assert.equal(firstIdentity.userId, repeatedIdentity.userId);
    assert.equal(firstIdentity.displayName, repeatedIdentity.displayName);
    assert.notEqual(firstIdentity.userId, separateIdentity.userId);

    const sessionRepository = new UserSessionRepository(connection.db);
    const rawSessionToken = Buffer.from("a".repeat(32));
    const sessionTokenHash = createHash("sha256").update(rawSessionToken).digest();
    const sessionExpiry = new Date(Date.now() + 60_000);
    await sessionRepository.create({
      userId: firstIdentity.userId, tokenHash: sessionTokenHash,
      issuer: firstIdentity.issuer, subject: firstIdentity.subject, expiresAt: sessionExpiry
    });
    assert.ok(await sessionRepository.findActive(sessionTokenHash));
    await sessionRepository.revoke(sessionTokenHash);
    assert.equal(await sessionRepository.findActive(sessionTokenHash), null);
    await connection.client`delete from external_identities where user_id in (${firstIdentity.userId}, ${separateIdentity.userId})`;
    await connection.client`delete from users where id in (${firstIdentity.userId}, ${separateIdentity.userId})`;
    await assert.rejects(
      connection.client`
        insert into external_identities (user_id, issuer, subject, email_snapshot)
        values (${userId}, 'https://issuer.example.test', 'subject-db02', 'different@example.test')
      `,
      (error: unknown) => {
        const postgresError = error as { code?: string; cause?: { code?: string } };
        return postgresError.code === "23505" || postgresError.cause?.code === "23505";
      }
    );

    await withTenantContext(connection.db, tenantId, async (transaction) => {
      await transaction.execute(sql`
        insert into tenant_members (tenant_id, user_id, role, status, joined_at)
        values (${tenantId}, ${userId}, 'owner', 'active', now())
      `);
    });
    await assert.rejects(
      withTenantContext(connection.db, tenantId, async (transaction) => transaction.execute(sql`
        insert into tenant_members (tenant_id, user_id, role, status)
        values (${tenantId}, ${userId}, 'member', 'active')
      `)),
      (error: unknown) => {
        const postgresError = error as { code?: string; cause?: { code?: string } };
        return postgresError.code === "23505" || postgresError.cause?.code === "23505";
      }
    );

    await withTenantContext(connection.db, tenantId, async (transaction) => {
      await transaction.execute(sql`
        insert into tenant_invitations (tenant_id, email_normalized, role, token_hash, expires_at, invited_by)
        values (${tenantId}, 'invite@example.test', 'member', ${Buffer.from([1, 2, 3])}, now() + interval '1 day', ${userId})
      `);
    });
    await assert.rejects(
      withTenantContext(connection.db, tenantId, async (transaction) => transaction.execute(sql`
        insert into tenant_invitations (tenant_id, email_normalized, role, token_hash, expires_at, invited_by)
        values (${tenantId}, 'invite@example.test', 'admin', ${Buffer.from([4, 5, 6])}, now() + interval '1 day', ${userId})
      `)),
      (error: unknown) => {
        const postgresError = error as { code?: string; cause?: { code?: string } };
        return postgresError.code === "23505" || postgresError.cause?.code === "23505";
      }
    );

    // 唯一身份键不依赖邮箱：相同邮箱可对应不同 issuer/subject。
    await connection.client`
      insert into external_identities (user_id, issuer, subject, email_snapshot)
      values (${userId}, 'https://second-issuer.example.test', 'subject-db02-second', 'same@example.test')
    `;

    await assert.rejects(
      runMigrations(connection.db, {
        migrationsFolder: resolve(process.cwd(), "tests/fixtures/database-migrations-failure"),
        migrationsSchema: failureSchemaName
      })
    );
    const failedTable = await connection.db.execute(
      sql`select to_regclass(${schemaName + '.db01_failed_migration_probe'}) as relation`
    );
    assert.equal(failedTable[0]?.relation, null);

    await withTenantContext(connection.db, tenantId, async (transaction) => {
      await transaction.execute(sql`delete from tenant_invitations where tenant_id = ${tenantId}`);
      await transaction.execute(sql`delete from tenant_members where tenant_id = ${tenantId}`);
    });
    await connection.client`delete from external_identities where user_id = ${userId}`;
    await connection.client`delete from tenants where id = ${tenantId}`;
    await connection.client`delete from users where id = ${userId}`;
  } finally {
    await connection.client.unsafe(`drop schema if exists "${failureSchemaName}" cascade`);
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.close();
  }
});
