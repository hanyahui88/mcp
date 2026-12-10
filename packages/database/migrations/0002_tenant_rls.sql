-- DB-03：为当前已落地的租户数据表启用默认拒绝的 RLS 隔离。
-- TenantContext 必须由服务端完成身份与成员关系校验后，在同一事务中设置。
-- 本迁移不创建物理外键；全局身份表 users / external_identities 不属于租户行级隔离范围。

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenants_tenant_isolation ON tenants
  FOR ALL
  USING (id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY tenants_tenant_isolation ON tenants IS '仅允许访问当前事务 TenantContext 指定的租户记录；缺少上下文时默认拒绝。';
--> statement-breakpoint

ALTER TABLE tenant_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenant_members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_members_tenant_isolation ON tenant_members
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY tenant_members_tenant_isolation ON tenant_members IS '成员关系只能在当前事务租户上下文中读取和写入；缺少上下文时默认拒绝。';
--> statement-breakpoint
CREATE POLICY tenant_members_self_membership_read ON tenant_members
  FOR SELECT
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY tenant_members_self_membership_read ON tenant_members IS '允许可信用户上下文仅读取当前用户自己的成员关系，用于切换租户前的成员资格验证。';
--> statement-breakpoint

ALTER TABLE tenant_invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenant_invitations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_invitations_tenant_isolation ON tenant_invitations
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY tenant_invitations_tenant_isolation ON tenant_invitations IS '邀请记录只能在当前事务租户上下文中读取和写入；缺少上下文时默认拒绝。';
--> statement-breakpoint
