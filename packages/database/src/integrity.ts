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


/**
 * 巡检 DB-04 全部 SaaS 核心表的逻辑引用孤儿。
 *
 * 必须使用受控维护连接（SUPERUSER 或 BYPASSRLS）；row_security=off 可确保普通应用角色
 * 不会因 RLS 隐藏目标行而得到假阴性结果。该方法只读，不自动修复数据。
 */
export async function inspectSaasIntegrity(database: Database): Promise<OrphanReferenceCount[]> {
  return database.transaction(async (transaction) => {
    await transaction.execute(sql`select set_config('row_security', 'off', true)`);
    const rows = await transaction.execute(sql`
      select 'tenants.created_by -> users.id' as reference, count(*)::integer as orphan_count
      from tenants s where not exists (select 1 from users t where t.id=s.created_by)
      union all
      select 'tenant_members.tenant_id -> tenants.id', count(*)::integer
      from tenant_members s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'tenant_members.user_id -> users.id', count(*)::integer
      from tenant_members s where not exists (select 1 from users t where t.id=s.user_id)
      union all
      select 'tenant_invitations.tenant_id -> tenants.id', count(*)::integer
      from tenant_invitations s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'tenant_invitations.invited_by -> users.id', count(*)::integer
      from tenant_invitations s where not exists (select 1 from users t where t.id=s.invited_by)
      union all
      select 'business_connections.tenant_id -> tenants.id', count(*)::integer
      from business_connections s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'business_connections.created_by -> users.id', count(*)::integer
      from business_connections s where not exists (select 1 from users t where t.id=s.created_by)
      union all
      select 'connection_credentials.connection_id -> business_connections.id (same tenant)', count(*)::integer
      from connection_credentials s where not exists (select 1 from business_connections t where t.id=s.connection_id and t.tenant_id=s.tenant_id)
      union all
      select 'connection_credentials.owner_user_id -> users.id', count(*)::integer
      from connection_credentials s where s.owner_user_id is not null and not exists (select 1 from users t where t.id=s.owner_user_id)
      union all
      select 'user_credential_bindings.credential_id -> connection_credentials.id (same tenant/connection)', count(*)::integer
      from user_credential_bindings s where not exists (select 1 from connection_credentials t where t.id=s.credential_id and t.tenant_id=s.tenant_id and t.connection_id=s.connection_id and t.owner_user_id=s.user_id)
      union all
      select 'user_credential_bindings.user_id -> users.id', count(*)::integer
      from user_credential_bindings s where not exists (select 1 from users t where t.id=s.user_id)
      union all
      select 'model_provider_configs.tenant_id -> tenants.id', count(*)::integer
      from model_provider_configs s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'model_provider_configs.created_by -> users.id', count(*)::integer
      from model_provider_configs s where not exists (select 1 from users t where t.id=s.created_by)
      union all
      select 'model_provider_credentials.provider_config_id -> model_provider_configs.id (same tenant)', count(*)::integer
      from model_provider_credentials s where not exists (select 1 from model_provider_configs t where t.id=s.provider_config_id and t.tenant_id=s.tenant_id)
      union all
      select 'model_provider_credentials.owner_user_id -> users.id', count(*)::integer
      from model_provider_credentials s where s.owner_user_id is not null and not exists (select 1 from users t where t.id=s.owner_user_id)
      union all
      select 'tools.tenant_id -> tenants.id', count(*)::integer
      from tools s where s.owner_scope='tenant' and not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'tools.connection_id -> business_connections.id (same tenant)', count(*)::integer
      from tools s where s.connection_id is not null and not exists (select 1 from business_connections t where t.id=s.connection_id and t.tenant_id=s.tenant_id)
      union all
      select 'tools.created_by -> users.id', count(*)::integer
      from tools s where s.created_by is not null and not exists (select 1 from users t where t.id=s.created_by)
      union all
      select 'tool_versions.tool_id -> tools.id', count(*)::integer
      from tool_versions s where not exists (select 1 from tools t where t.id=s.tool_id)
      union all
      select 'tool_versions.created_by -> users.id', count(*)::integer
      from tool_versions s where not exists (select 1 from users t where t.id=s.created_by)
      union all
      select 'tool_publications.tool_id -> tools.id', count(*)::integer
      from tool_publications s where not exists (select 1 from tools t where t.id=s.tool_id)
      union all
      select 'tool_publications.tool_version_id -> tool_versions.id (same tool)', count(*)::integer
      from tool_publications s where not exists (select 1 from tool_versions t where t.id=s.tool_version_id and t.tool_id=s.tool_id)
      union all
      select 'tool_publications.published_by -> users.id', count(*)::integer
      from tool_publications s where not exists (select 1 from users t where t.id=s.published_by)
      union all
      select 'mcp_clients.tenant_id -> tenants.id', count(*)::integer
      from mcp_clients s where s.owner_scope='tenant' and not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'oauth_authorizations.user_id -> users.id', count(*)::integer
      from oauth_authorizations s where not exists (select 1 from users t where t.id=s.user_id)
      union all
      select 'oauth_authorizations.mcp_client_id -> mcp_clients.id (platform or same tenant)', count(*)::integer
      from oauth_authorizations s where not exists (select 1 from mcp_clients t where t.id=s.mcp_client_id and (t.owner_scope='platform' or (t.owner_scope='tenant' and t.tenant_id=s.tenant_id)))
      union all
      select 'tasks.created_by -> users.id', count(*)::integer
      from tasks s where not exists (select 1 from users t where t.id=s.created_by)
      union all
      select 'tasks.connection_id -> business_connections.id (same tenant)', count(*)::integer
      from tasks s where s.connection_id is not null and not exists (select 1 from business_connections t where t.id=s.connection_id and t.tenant_id=s.tenant_id)
      union all
      select 'tasks.tool_id -> tools.id (platform or same tenant)', count(*)::integer
      from tasks s where not exists (select 1 from tools t where t.id=s.tool_id and (t.owner_scope='platform' or (t.owner_scope='tenant' and t.tenant_id=s.tenant_id)))
      union all
      select 'tasks.tool_version_id -> tool_versions.id (same tool)', count(*)::integer
      from tasks s where not exists (select 1 from tool_versions t where t.id=s.tool_version_id and t.tool_id=s.tool_id)
      union all
      select 'task_attempts.task_id -> tasks.id (same tenant)', count(*)::integer
      from task_attempts s where not exists (select 1 from tasks t where t.id=s.task_id and t.tenant_id=s.tenant_id)
      union all
      select 'stored_files.owner_user_id -> users.id', count(*)::integer
      from stored_files s where not exists (select 1 from users t where t.id=s.owner_user_id)
      union all
      select 'stored_files.task_id -> tasks.id (same tenant)', count(*)::integer
      from stored_files s where s.task_id is not null and not exists (select 1 from tasks t where t.id=s.task_id and t.tenant_id=s.tenant_id)
      union all
      select 'audit_logs.actor_user_id -> users.id', count(*)::integer
      from audit_logs s where s.actor_user_id is not null and not exists (select 1 from users t where t.id=s.actor_user_id)
      union all
      select 'connection_credentials.tenant_id -> tenants.id', count(*)::integer
      from connection_credentials s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'user_credential_bindings.tenant_id -> tenants.id', count(*)::integer
      from user_credential_bindings s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'model_provider_credentials.tenant_id -> tenants.id', count(*)::integer
      from model_provider_credentials s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'oauth_authorizations.tenant_id -> tenants.id', count(*)::integer
      from oauth_authorizations s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'tasks.tenant_id -> tenants.id', count(*)::integer
      from tasks s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'task_attempts.tenant_id -> tenants.id', count(*)::integer
      from task_attempts s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'stored_files.tenant_id -> tenants.id', count(*)::integer
      from stored_files s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'idempotency_records.tenant_id -> tenants.id', count(*)::integer
      from idempotency_records s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'outbox_events.tenant_id -> tenants.id', count(*)::integer
      from outbox_events s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'audit_logs.tenant_id -> tenants.id', count(*)::integer
      from audit_logs s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'usage_records.tenant_id -> tenants.id', count(*)::integer
      from usage_records s where not exists (select 1 from tenants t where t.id=s.tenant_id)
      union all
      select 'quota_policies.tenant_id -> tenants.id', count(*)::integer
      from quota_policies s where not exists (select 1 from tenants t where t.id=s.tenant_id)
    `);
    return rows.map((row) => ({
      reference: String(row.reference),
      orphanCount: Number(row.orphan_count)
    }));
  });
}
