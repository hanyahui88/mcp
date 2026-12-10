import postgres from "postgres";

const action = process.argv[2];
const databaseName = process.env.DATABASE_NAME_TEST;
const adminUrl = process.env.DATABASE_ADMIN_URL;

function validateTestDatabaseName(name: string | undefined): asserts name is string {
  if (!name || !/^[a-z][a-z0-9_]*_test$/.test(name)) {
    throw new Error("DATABASE_NAME_TEST 必须是以 _test 结尾的安全数据库标识符。");
  }
}

async function main(): Promise<void> {
  validateTestDatabaseName(databaseName);
  if (!adminUrl) {
    throw new Error("缺少 DATABASE_ADMIN_URL；请配置仅用于测试环境的 PostgreSQL 管理连接。");
  }

  let adminDatabase: string;
  try {
    const parsed = new URL(adminUrl);
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new Error("invalid protocol");
    }
    adminDatabase = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    throw new Error("DATABASE_ADMIN_URL 必须是有效的 PostgreSQL 连接 URL。");
  }

  if (!adminDatabase || adminDatabase === databaseName) {
    throw new Error("DATABASE_ADMIN_URL 必须连接到 postgres 等管理库，不能连接待创建或删除的测试库。");
  }
  if (action !== "create" && action !== "drop") {
    throw new Error("用法：test-database.ts <create|drop>");
  }

  const admin = postgres(adminUrl, { max: 1, connect_timeout: 5 });
  try {
    if (action === "create") {
      const existing = await admin`select 1 from pg_database where datname = ${databaseName}`;
      if (existing.length === 0) {
        await admin.unsafe(`CREATE DATABASE "${databaseName}"`);
        process.stdout.write(`Created disposable PostgreSQL test database: ${databaseName}\n`);
      } else {
        process.stdout.write(`Disposable PostgreSQL test database already exists: ${databaseName}\n`);
      }
    } else {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      process.stdout.write(`Dropped disposable PostgreSQL test database: ${databaseName}\n`);
    }
  } finally {
    await admin.end({ timeout: 5 });
  }
}

await main();
