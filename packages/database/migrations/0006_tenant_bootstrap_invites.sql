-- BE-03：为首次租户创建和邀请接受提供最小权限的 RLS 通道。
-- 所有策略均与现有 tenant-context 策略采用 PostgreSQL permissive OR 语义组合；
-- 服务端必须在单个事务中设置 GUC，应用角色不得拥有 BYPASSRLS。

-- 创建租户时，只有当前已认证用户可以创建 created_by 指向自己的租户。
CREATE POLICY tenants_bootstrap_insert ON tenants
  FOR INSERT
  WITH CHECK (created_by = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY tenants_bootstrap_insert ON tenants IS '仅允许可信用户上下文为当前用户创建租户；首位 Owner 必须在同一事务写入。';
--> statement-breakpoint

-- 租户列表/切换前，当前用户仅能读取自己仍 active 的成员所属租户。
CREATE POLICY tenants_member_self_read ON tenants
  FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM tenant_members tm
    WHERE tm.tenant_id = tenants.id
      AND tm.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
      AND tm.status = 'active'
  ));
--> statement-breakpoint
COMMENT ON POLICY tenants_member_self_read ON tenants IS '租户切换前仅允许读取当前用户仍有效成员关系对应的租户。';
--> statement-breakpoint

-- 接受邀请前尚不知道 tenant_id；仅允许按服务端设置的随机 Token 哈希精确读取一条邀请。
CREATE POLICY tenant_invitations_token_lookup ON tenant_invitations
  FOR SELECT
  USING (
    token_hash = decode(NULLIF(current_setting('app.invitation_token_hash', true), ''), 'hex')
  );
--> statement-breakpoint
COMMENT ON POLICY tenant_invitations_token_lookup ON tenant_invitations IS '仅允许服务端按当前事务设置的邀请 Token SHA-256 哈希精确查找邀请，不开放跨租户列表。';
--> statement-breakpoint
