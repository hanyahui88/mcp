import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { sql } from "../packages/database/src/index.js";
import { runMigrations } from "../packages/database/src/migrations.js";
import { DatabaseConfigurationError, parseDatabaseConfig } from "../packages/database/src/config.js";
import { createDatabase } from "../packages/database/src/client.js";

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

test("PostgreSQL connection, transaction rollback and Drizzle migrations", {
  skip: !testDatabaseUrl
}, async () => {
  const connection = createDatabase({
    DATABASE_URL: testDatabaseUrl,
    DB_POOL_MAX: "1",
    DB_IDLE_TIMEOUT_SECONDS: "5",
    DB_CONNECT_TIMEOUT_SECONDS: "5",
    DB_MAX_LIFETIME_SECONDS: "60"
  });
  const schemaName = `db01_test_${process.pid}`;
  const failureSchemaName = `${schemaName}_failure`;

  try {
    const result = await connection.db.execute(sql`select 1 as value`);
    assert.equal(Number(result[0]?.value), 1);

    await assert.rejects(
      connection.db.transaction(async (tx) => {
        await tx.execute(sql`create temporary table db01_rollback_probe (id integer)`);
        throw new Error("force transaction rollback");
      }),
      /force transaction rollback/
    );
    const rollbackProbe = await connection.db.execute(
      sql`select to_regclass('pg_temp.db01_rollback_probe') as relation`
    );
    assert.equal(rollbackProbe[0]?.relation, null);

    await runMigrations(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations"),
      migrationsSchema: schemaName
    });
    const migrationTable = await connection.db.execute(
      sql`select to_regclass(${schemaName + ".__drizzle_migrations"}) as relation`
    );
    assert.ok(migrationTable[0]?.relation);

    await assert.rejects(
      runMigrations(connection.db, {
        migrationsFolder: resolve(process.cwd(), "tests/fixtures/database-migrations-failure"),
        migrationsSchema: failureSchemaName
      })
    );
    const failedTable = await connection.db.execute(
      sql`select to_regclass('public.db01_failed_migration_probe') as relation`
    );
    assert.equal(failedTable[0]?.relation, null);
  } finally {
    await connection.client.unsafe(`drop schema if exists "${schemaName}" cascade`);
    await connection.client.unsafe(`drop schema if exists "${failureSchemaName}" cascade`);
    await connection.client.unsafe("drop table if exists public.db01_failed_migration_probe");
    await connection.close();
  }
});
