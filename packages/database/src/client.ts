import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { parseDatabaseConfig } from "./config.js";
import { schema } from "./schema/index.js";

export type Database = PostgresJsDatabase<typeof schema>;

export interface DatabaseConnection {
  /** Drizzle 数据访问实例。 */
  db: Database;
  /** 底层 PostgreSQL 客户端；仅供连接生命周期与高级基础设施使用。 */
  client: ReturnType<typeof postgres>;
  /** 关闭连接池并等待正在执行的查询完成。 */
  close: () => Promise<void>;
}

/**
 * 创建独立 PostgreSQL 连接池。
 * 不在模块导入时建立连接，避免 MCP Server 或构建阶段意外访问数据库。
 */
export function createDatabase(env: NodeJS.ProcessEnv = process.env): DatabaseConnection {
  const config = parseDatabaseConfig(env);
  const client = postgres(config.url, {
    max: config.poolMax,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    max_lifetime: config.maxLifetimeSeconds
  });
  const db = drizzle(client, { schema });

  return {
    db,
    client,
    close: async () => {
      await client.end({ timeout: 5 });
    }
  };
}
