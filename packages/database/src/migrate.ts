import { resolve } from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDatabase } from "./client.js";

async function main(): Promise<void> {
  const connection = createDatabase();
  try {
    await migrate(connection.db, {
      migrationsFolder: resolve(process.cwd(), "packages/database/migrations")
    });
    process.stdout.write("PostgreSQL migrations completed successfully.\n");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown migration error";
    process.stderr.write(`PostgreSQL migration failed: ${message}\n`);
    process.exitCode = 1;
  } finally {
    await connection.close();
  }
}

await main();
