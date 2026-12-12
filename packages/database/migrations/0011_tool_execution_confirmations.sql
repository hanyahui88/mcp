-- SEC：将用户确认绑定到不可变 Tool Version 和规范化参数摘要，并且只允许消费一次。
CREATE TABLE tool_execution_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  tool_id uuid NOT NULL,
  tool_version_id uuid NOT NULL,
  arguments_sha256 varchar(64) NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tool_execution_confirmations_hash_check CHECK (arguments_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT tool_execution_confirmations_expiry_check CHECK (expires_at > created_at)
);
--> statement-breakpoint
COMMENT ON TABLE tool_execution_confirmations IS '高风险 Tool 用户确认凭证；只保存参数 SHA-256 摘要，不保存原始参数；每条记录只可消费一次。';
--> statement-breakpoint
CREATE INDEX tool_execution_confirmations_tenant_user_expiry_idx
  ON tool_execution_confirmations(tenant_id, user_id, expires_at);
--> statement-breakpoint
CREATE INDEX tool_execution_confirmations_tool_version_expiry_idx
  ON tool_execution_confirmations(tool_id, tool_version_id, expires_at);
--> statement-breakpoint
ALTER TABLE tool_execution_confirmations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tool_execution_confirmations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tool_execution_confirmations_tenant_access ON tool_execution_confirmations FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY tool_execution_confirmations_tenant_access ON tool_execution_confirmations IS '高风险工具确认记录仅允许当前事务 TenantContext 指定的租户访问。';
--> statement-breakpoint
