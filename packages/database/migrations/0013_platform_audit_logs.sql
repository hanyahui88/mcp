-- BE-10：平台 Skill 写入审计独立于租户 audit_logs，禁止伪造 tenant_id。
CREATE TABLE platform_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type varchar(24) NOT NULL DEFAULT 'platform_admin',
  actor_user_id uuid NOT NULL,
  action varchar(120) NOT NULL,
  resource_type varchar(80) NOT NULL,
  resource_id uuid,
  outcome varchar(24) NOT NULL,
  request_id varchar(160),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_audit_logs_actor_type_check CHECK (actor_type = 'platform_admin'),
  CONSTRAINT platform_audit_logs_outcome_check CHECK (outcome IN ('success','denied','failure'))
);
--> statement-breakpoint
COMMENT ON TABLE platform_audit_logs IS '平台级管理审计；不关联租户；仅 active Platform Admin 可读取和追加；不可更新或删除。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.id IS '审计记录唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.actor_type IS '操作者类型；固定 platform_admin；平台管理员审计。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.actor_user_id IS '平台管理员用户标识；UUID；必须与当前事务平台管理员上下文一致。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.action IS '审计动作；例如 skill.created、skill.version_created、skill.published、skill.disabled。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.resource_type IS '资源类型；例如 skill。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.resource_id IS '资源唯一标识；UUID；无具体资源时为空。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.outcome IS '操作结果；success / denied / failure。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.request_id IS '请求追踪标识；用于关联同一次平台管理请求。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.metadata IS '白名单审计元数据；仅保存名称、版本和摘要，不得保存 Skill 正文或凭证。';
--> statement-breakpoint
COMMENT ON COLUMN platform_audit_logs.created_at IS '审计发生时间；带时区时间戳；UTC；追加后不可修改。';
--> statement-breakpoint
CREATE INDEX platform_audit_logs_created_idx ON platform_audit_logs(created_at DESC);
--> statement-breakpoint
CREATE INDEX platform_audit_logs_resource_idx ON platform_audit_logs(resource_type, resource_id, created_at DESC);
--> statement-breakpoint
ALTER TABLE platform_audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE platform_audit_logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY platform_audit_logs_admin_read ON platform_audit_logs FOR SELECT
USING (EXISTS (
  SELECT 1 FROM platform_admins pa
  WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
    AND pa.status = 'active'
));
--> statement-breakpoint
CREATE POLICY platform_audit_logs_admin_append ON platform_audit_logs FOR INSERT
WITH CHECK (
  actor_user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
  AND EXISTS (
    SELECT 1 FROM platform_admins pa
    WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
      AND pa.status = 'active'
  )
);
--> statement-breakpoint
COMMENT ON POLICY platform_audit_logs_admin_read ON platform_audit_logs IS '只有 active Platform Admin 可读取平台级审计。';
--> statement-breakpoint
COMMENT ON POLICY platform_audit_logs_admin_append ON platform_audit_logs IS '只有 active Platform Admin 可追加自己的平台审计记录；不创建 UPDATE/DELETE 策略。';
