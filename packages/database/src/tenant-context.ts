import { sql } from "drizzle-orm";
import type { Database } from "./client.js";

/** Drizzle PostgreSQL 事务类型；TenantContext 相关查询必须使用此事务句柄。 */
export type TenantTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** 租户上下文格式错误；拒绝把任意字符串写入 PostgreSQL 会话变量。 */
export class InvalidTenantContextError extends Error {
  constructor() {
    super("Tenant context must be a canonical UUID");
    this.name = "InvalidTenantContextError";
  }
}

/** 校验租户 UUID 格式；调用方仍必须先完成身份认证和成员授权。 */
export function validateTenantId(tenantId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new InvalidTenantContextError();
  }
  return tenantId.toLowerCase();
}

/**
 * 在单个数据库事务中设置可信租户上下文并执行回调。
 *
 * 使用参数化 set_config(..., true) 实现事务级（等价 SET LOCAL）设置：
 * 提交、回滚或事务结束后 PostgreSQL 自动恢复原值，连接池复用不会串租户。
 * tenantId 必须来自服务端已验证的 TenantContext，不能直接采用请求体或模型参数。
 */
export async function withTenantContext<T>(
  database: Database,
  tenantId: string,
  callback: (transaction: TenantTransaction) => Promise<T>
): Promise<T> {
  const validatedTenantId = validateTenantId(tenantId);

  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select set_config('app.current_tenant_id', ${validatedTenantId}, true)`
    );
    return callback(transaction);
  });
}

/**
 * 在已由 PlatformAdminAuthorizer 校验的管理员事务中设置平台管理上下文。
 * 此函数本身不授予权限；调用方必须先通过数据库中的 active platform_admins 记录校验。
 */
export async function withPlatformAdminContext<T>(
  database: Database,
  userId: string,
  callback: (transaction: TenantTransaction) => Promise<T>
): Promise<T> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    throw new InvalidUserContextError();
  }
  return database.transaction(async (transaction) => {
    await transaction.execute(sql`select set_config('app.current_user_id', ${userId.toLowerCase()}, true)`);
    await transaction.execute(sql`select set_config('app.current_platform_admin_id', ${userId.toLowerCase()}, true)`);
    await transaction.execute(sql`select set_config('app.current_tenant_id', '', true)`);
    return callback(transaction);
  });
}


export class InvalidUserContextError extends Error {
  constructor() {
    super("User context must be a canonical UUID");
    this.name = "InvalidUserContextError";
  }
}

/**
 * 在尚未选定租户时，建立只用于读取当前用户成员关系的事务上下文。
 * RLS 仅允许通过此上下文读取 tenant_members 中 user_id 匹配的行；
 * 其他租户数据仍必须使用 withTenantContext。
 */
export async function withUserContext<T>(
  database: Database,
  userId: string,
  callback: (transaction: TenantTransaction) => Promise<T>
): Promise<T> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    throw new InvalidUserContextError();
  }

  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select set_config('app.current_user_id', ${userId.toLowerCase()}, true)`
    );
    return callback(transaction);
  });
}
