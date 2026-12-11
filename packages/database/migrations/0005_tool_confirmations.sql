-- BE-07：高风险工具确认挑战。Token 仅保存 SHA-256 摘要，所有记录强制租户 RLS。
CREATE TABLE tool_confirmation_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  tool_id uuid NOT NULL,
  tool_version_id uuid NOT NULL,
  tool_name varchar(260) NOT NULL,
  arguments_hash varchar(64) NOT NULL,
  token_hash varchar(64),
  status varchar(16) NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL,
  approved_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tool_confirmation_challenges_hash_check CHECK (arguments_hash ~ '^[0-9a-f]{64}$' AND (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$')),
  CONSTRAINT tool_confirmation_challenges_status_check CHECK (status IN ('pending','issued','consumed')),
  CONSTRAINT tool_confirmation_challenges_approval_check CHECK ((status='pending' AND approved_at IS NULL AND token_hash IS NULL) OR (status IN ('issued','consumed') AND approved_at IS NOT NULL)),
  CONSTRAINT tool_confirmation_challenges_consumed_check CHECK (status <> 'consumed' OR consumed_at IS NOT NULL)
);
--> statement-breakpoint
COMMENT ON TABLE tool_confirmation_challenges IS '高风险工具用户确认挑战；Token 仅保存 SHA-256 摘要，记录按租户隔离并一次性消费。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.id IS '确认挑战唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由可信 TenantContext 提供。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.user_id IS '确认用户标识；UUID 逻辑引用 users.id；由可信 TenantContext 提供。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.tool_id IS '工具标识；UUID 逻辑引用 tools.id；签发和消费时重新核对。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.tool_version_id IS '不可变工具版本标识；UUID 逻辑引用 tool_versions.id；防止发布版本变更后沿用旧确认。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.tool_name IS '工具完整名称；用于确认界面展示，不作为授权身份来源。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.arguments_hash IS '规范化工具参数 SHA-256；确认和执行必须完全一致。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.token_hash IS '一次性确认 Token 的 SHA-256 摘要；绝不保存 Token 明文。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.status IS '挑战状态；pending / issued / consumed；过期由 expires_at 判定，状态只允许单向迁移。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.expires_at IS '确认挑战过期时间；带时区时间戳；默认五分钟有效。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.approved_at IS '用户明确批准时间；带时区时间戳；未批准时为空。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.consumed_at IS 'Token 成功一次性消费时间；带时区时间戳；未消费时为空。';
--> statement-breakpoint
COMMENT ON COLUMN tool_confirmation_challenges.created_at IS '挑战创建时间；带时区时间戳。';
--> statement-breakpoint
CREATE INDEX tool_confirmation_challenges_tenant_user_status_idx ON tool_confirmation_challenges(tenant_id,user_id,status);
--> statement-breakpoint
CREATE INDEX tool_confirmation_challenges_expiry_idx ON tool_confirmation_challenges(expires_at);
--> statement-breakpoint
CREATE UNIQUE INDEX tool_confirmation_challenges_token_hash_uidx ON tool_confirmation_challenges(token_hash) WHERE token_hash IS NOT NULL;
--> statement-breakpoint
ALTER TABLE tool_confirmation_challenges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tool_confirmation_challenges FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tool_confirmation_challenges_tenant_access ON tool_confirmation_challenges FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY tool_confirmation_challenges_tenant_access ON tool_confirmation_challenges IS '确认挑战仅允许当前事务 TenantContext 指定的租户读取和写入。';
