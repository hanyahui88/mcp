CREATE TABLE skills (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_scope varchar(16) NOT NULL,
 tenant_id uuid,
 name varchar(160) NOT NULL,
 description text NOT NULL DEFAULT '',
 status varchar(24) NOT NULL DEFAULT 'draft',
 current_version integer,
 created_by uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT skills_owner_scope_check CHECK ((owner_scope='platform' AND tenant_id IS NULL) OR (owner_scope='tenant' AND tenant_id IS NOT NULL)),
 CONSTRAINT skills_status_check CHECK (status IN ('draft','published','disabled','deprecated')),
 CONSTRAINT skills_current_version_check CHECK (current_version IS NULL OR current_version > 0)
);
--> statement-breakpoint
COMMENT ON TABLE skills IS '平台或租户范围的 Skill 元数据；只提供业务说明，不得保存凭证或密钥。';
--> statement-breakpoint
COMMENT ON COLUMN skills.id IS 'Skill 唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN skills.owner_scope IS 'Skill 所有者范围；platform / tenant；决定全局或租户隔离语义。';
--> statement-breakpoint
COMMENT ON COLUMN skills.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；平台 Skill 为空。';
--> statement-breakpoint
COMMENT ON COLUMN skills.name IS 'Skill 名称；最多 160 个字符；平台与租户命名空间分别唯一。';
--> statement-breakpoint
COMMENT ON COLUMN skills.description IS 'Skill 用途说明；不得包含 Token、API Key 或平台内部密钥。';
--> statement-breakpoint
COMMENT ON COLUMN skills.status IS 'Skill 生命周期状态；draft / published / disabled / deprecated。';
--> statement-breakpoint
COMMENT ON COLUMN skills.current_version IS '当前发布版本号；未发布时为空；版本内容不可变。';
--> statement-breakpoint
COMMENT ON COLUMN skills.created_by IS '创建用户标识；UUID 逻辑引用 users.id；平台系统 Skill 可为空。';
--> statement-breakpoint
COMMENT ON COLUMN skills.created_at IS '创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN skills.updated_at IS '最后更新时间；带时区时间戳；UTC。';
--> statement-breakpoint
CREATE UNIQUE INDEX skills_platform_name_uidx ON skills(name) WHERE owner_scope='platform';
--> statement-breakpoint
CREATE UNIQUE INDEX skills_tenant_name_uidx ON skills(tenant_id,name) WHERE owner_scope='tenant';
--> statement-breakpoint
CREATE INDEX skills_tenant_status_idx ON skills(tenant_id,status);
--> statement-breakpoint
CREATE TABLE skill_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 skill_id uuid NOT NULL,
 version integer NOT NULL,
 content text NOT NULL,
 content_digest varchar(64) NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT skill_versions_version_check CHECK (version > 0),
 CONSTRAINT skill_versions_content_check CHECK (length(content) > 0)
);
--> statement-breakpoint
COMMENT ON TABLE skill_versions IS 'Skill 不可变版本快照；发布只更新 skills.current_version，不覆盖历史版本。';
--> statement-breakpoint
COMMENT ON COLUMN skill_versions.id IS 'Skill 版本唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN skill_versions.skill_id IS '所属 Skill 标识；UUID 逻辑引用 skills.id；应用层校验归属。';
--> statement-breakpoint
COMMENT ON COLUMN skill_versions.version IS 'Skill 版本号；从 1 递增；同一 Skill 内唯一。';
--> statement-breakpoint
COMMENT ON COLUMN skill_versions.content IS 'SKILL.md 正文；TEXT；禁止包含业务 Token、模型 Key 或平台密钥。';
--> statement-breakpoint
COMMENT ON COLUMN skill_versions.content_digest IS '内容 SHA-256 摘要；十六进制字符串；用于校验和变更记录。';
--> statement-breakpoint
COMMENT ON COLUMN skill_versions.created_at IS '版本创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
CREATE UNIQUE INDEX skill_versions_skill_version_uidx ON skill_versions(skill_id,version);
--> statement-breakpoint
CREATE INDEX skill_versions_skill_created_idx ON skill_versions(skill_id,created_at);
--> statement-breakpoint
ALTER TABLE skills ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE skills FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY skills_platform_admin_access ON skills FOR ALL
 USING (
   owner_scope='platform' AND EXISTS (
     SELECT 1 FROM platform_admins pa
     WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
       AND pa.status='active'
   )
 )
 WITH CHECK (
   owner_scope='platform' AND EXISTS (
     SELECT 1 FROM platform_admins pa
     WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
       AND pa.status='active'
   )
 );
--> statement-breakpoint
COMMENT ON POLICY skills_platform_admin_access ON skills IS '平台 Skill 只有 active Platform Admin 可读写。';
--> statement-breakpoint
CREATE POLICY skills_platform_read ON skills FOR SELECT USING (owner_scope='platform' AND status='published');
--> statement-breakpoint
COMMENT ON POLICY skills_platform_read ON skills IS '普通租户仅可发现已发布的平台公共 Skill；Draft 不暴露。';
--> statement-breakpoint
CREATE POLICY skills_tenant_access ON skills FOR ALL
 USING (owner_scope='tenant' AND tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
 WITH CHECK (owner_scope='tenant' AND tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY skills_tenant_access ON skills IS '租户 Skill 仅允许当前事务 TenantContext 指定的租户读写。';
--> statement-breakpoint
ALTER TABLE skill_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE skill_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY skill_versions_platform_admin_access ON skill_versions FOR ALL
 USING (EXISTS (
   SELECT 1 FROM skills s
   WHERE s.id=skill_versions.skill_id AND s.owner_scope='platform' AND EXISTS (
     SELECT 1 FROM platform_admins pa
     WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
       AND pa.status='active'
   )
 ))
 WITH CHECK (EXISTS (
   SELECT 1 FROM skills s
   WHERE s.id=skill_versions.skill_id AND s.owner_scope='platform' AND EXISTS (
     SELECT 1 FROM platform_admins pa
     WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
       AND pa.status='active'
   )
 ));
--> statement-breakpoint
COMMENT ON POLICY skill_versions_platform_admin_access ON skill_versions IS '平台 Skill 版本只有 active Platform Admin 可读写。';
--> statement-breakpoint
CREATE POLICY skill_versions_visible ON skill_versions FOR SELECT USING (EXISTS (
  SELECT 1 FROM skills s
  WHERE s.id=skill_versions.skill_id AND (
    (s.owner_scope='tenant' AND s.tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    OR (s.owner_scope='platform' AND s.status='published')
  )
));
--> statement-breakpoint
COMMENT ON POLICY skill_versions_visible ON skill_versions IS '租户可读取自有版本及已发布平台版本；Draft 平台版本不可见。';
--> statement-breakpoint
CREATE POLICY skill_versions_tenant_write ON skill_versions FOR ALL
 USING (EXISTS (
   SELECT 1 FROM skills s
   WHERE s.id=skill_versions.skill_id AND s.owner_scope='tenant'
     AND s.tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
 ))
 WITH CHECK (EXISTS (
   SELECT 1 FROM skills s
   WHERE s.id=skill_versions.skill_id AND s.owner_scope='tenant'
     AND s.tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
 ));
--> statement-breakpoint
COMMENT ON POLICY skill_versions_tenant_write ON skill_versions IS '租户 Skill 版本只允许当前租户读写。';
