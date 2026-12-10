import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { Database } from "./client.js";

export interface MigrationOptions {
  migrationsFolder: string;
  migrationsSchema?: string;
  migrationsTable?: string;
}

/** 执行尚未应用的版本化迁移；每个迁移由 Drizzle 在事务中提交。 */
export async function runMigrations(database: Database, options: MigrationOptions): Promise<void> {
  await migrate(database, options);
}
