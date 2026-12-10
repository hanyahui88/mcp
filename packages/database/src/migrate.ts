import { fileURLToPath } from "node:url";
import { createDatabase } from "./client.js";
import { runMigrations } from "./migrations.js";

async function main(): Promise<void> {
  const connection = createDatabase();
  try {
    await runMigrations(connection.db, {
      migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url))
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
