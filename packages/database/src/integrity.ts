import { sql } from "drizzle-orm";
import type { Database } from "./client.js";
import type { TenantTransaction } from "./tenant-context.js";

/** 无物理外键模式下的逻辑引用异常；reference 只包含固定字段名，不包含敏感数据。 */
export class LogicalReferenceNotFoundError extends Error {
  constructor(reference: string) {
    super(`Logical reference does not exist: ${reference}`);
    this.name = "LogicalReferenceNotFoundError";
  }
}

/** 确认平台用户存在；调用方应在写入关联记录的同一事务内执行。 */
export async function assertUserExists(
  transaction: TenantTransaction,
  userId: string
): Promise<void> {
  const rows = await transaction.execute(sql`select 1 from users where id = ${userId} limit 1`);
  if (rows.length === 0) throw new LogicalReferenceNotFoundError("users.id");
}

/** 确认租户存在且在当前 RLS 上下文中可见。 */
export async function assertTenantExists(
  transaction: TenantTransaction,
  tenantId: string
): Promise<void> {
  const rows = await transaction.execute(sql`select 1 from tenants where id = ${tenantId} limit 1`);
  if (rows.length === 0) throw new LogicalReferenceNotFoundError("tenants.id");
}

/** 确认用户是当前 TenantContext 中的成员；成员状态授权规则由上层服务继续判断。 */
export async function assertTenantMemberExists(
  transaction: TenantTransaction,
  userId: string
): Promise<void> {
  const rows = await transaction.execute(
    sql`select 1 from tenant_members where user_id = ${userId} limit 1`
  );
  if (rows.length === 0) throw new LogicalReferenceNotFoundError("tenant_members.user_id");
}

export interface OrphanReferenceCount {
  /** 逻辑引用字段路径。 */
  reference: string;
  /** 找不到目标记录的引用数量。 */
  orphanCount: number;
}

/**
 * 巡检当前已落地身份/租户表中的逻辑引用孤儿记录。
 *
 * 必须通过受控维护连接执行（superuser 或具备 BYPASSRLS 的维护角色）。
 * row_security=off 会让普通应用角色在 RLS 会过滤数据时直接报错，避免返回不完整的假阴性结果。
 */
export async function inspectIdentityTenantIntegrity(
  database: Database
): Promise<OrphanReferenceCount[]> {
  return database.transaction(async (transaction) => {
    await transaction.execute(sql`select set_config('row_security', 'off', true)`);
    const rows = await transaction.execute(sql`
      select 'external_identities.user_id -> users.id' as reference, count(*)::integer as orphan_count
      from external_identities source
      where not exists (select 1 from users target where target.id = source.user_id)
      union all
      select 'tenants.created_by -> users.id', count(*)::integer
      from tenants source
      where not exists (select 1 from users target where target.id = source.created_by)
      union all
      select 'tenant_members.tenant_id -> tenants.id', count(*)::integer
      from tenant_members source
      where not exists (select 1 from tenants target where target.id = source.tenant_id)
      union all
      select 'tenant_members.user_id -> users.id', count(*)::integer
      from tenant_members source
      where not exists (select 1 from users target where target.id = source.user_id)
      union all
      select 'tenant_invitations.tenant_id -> tenants.id', count(*)::integer
      from tenant_invitations source
      where not exists (select 1 from tenants target where target.id = source.tenant_id)
      union all
      select 'tenant_invitations.invited_by -> users.id', count(*)::integer
      from tenant_invitations source
      where not exists (select 1 from users target where target.id = source.invited_by)
    `);

    return rows.map((row) => ({
      reference: String(row.reference),
      orphanCount: Number(row.orphan_count)
    }));
  });
}
