import { z } from "zod";

const positiveInteger = (fallback: string, maximum: number) =>
  z.string().trim().regex(/^\d+$/).transform(Number)
    .pipe(z.number().int().positive().max(maximum)).default(Number(fallback));

const databaseConfigSchema = z.object({
  DATABASE_URL: z.string().trim().url().refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === "postgres:" || protocol === "postgresql:";
  }, "必须使用 postgres:// 或 postgresql:// 协议"),
  DB_POOL_MAX: positiveInteger("10", 100),
  DB_IDLE_TIMEOUT_SECONDS: positiveInteger("20", 600),
  DB_CONNECT_TIMEOUT_SECONDS: positiveInteger("10", 120),
  DB_MAX_LIFETIME_SECONDS: positiveInteger("1800", 86400)
});

export interface DatabaseConfig {
  url: string;
  poolMax: number;
  idleTimeoutSeconds: number;
  connectTimeoutSeconds: number;
  maxLifetimeSeconds: number;
}

/** 数据库配置错误只报告变量名和校验原因，绝不回显连接串。 */
export class DatabaseConfigurationError extends Error {
  readonly code = "DATABASE_CONFIG_INVALID";

  constructor(issues: Array<{ path: string; message: string }>) {
    super("PostgreSQL 配置无效：" + issues.map((issue) => issue.path + " " + issue.message).join("；"));
    this.name = "DatabaseConfigurationError";
  }
}

export function parseDatabaseConfig(env: NodeJS.ProcessEnv = process.env): DatabaseConfig {
  const result = databaseConfigSchema.safeParse(env);
  if (!result.success) {
    throw new DatabaseConfigurationError(result.error.issues.map((issue) => ({
      path: issue.path.join(".") || "DATABASE_URL",
      message: issue.message
    })));
  }
  return {
    url: result.data.DATABASE_URL,
    poolMax: result.data.DB_POOL_MAX,
    idleTimeoutSeconds: result.data.DB_IDLE_TIMEOUT_SECONDS,
    connectTimeoutSeconds: result.data.DB_CONNECT_TIMEOUT_SECONDS,
    maxLifetimeSeconds: result.data.DB_MAX_LIFETIME_SECONDS
  };
}
