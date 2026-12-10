-- DB-02：核心身份、租户、成员与邀请数据模型。
-- 本迁移只建立逻辑引用，不创建任何物理外键。

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name varchar(160) NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_status_check CHECK (status IN ('active', 'suspended', 'deleted'))
);
--> statement-breakpoint

COMMENT ON TABLE users IS '平台用户主体；通过一个或多个 OIDC 外部身份登录，可加入多个租户。';
--> statement-breakpoint
COMMENT ON COLUMN users.id IS '用户唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN users.display_name IS '用户展示名称；最多 160 个字符；不得为空。';
--> statement-breakpoint
COMMENT ON COLUMN users.status IS '用户状态；active=正常，suspended=暂停，deleted=已删除；默认 active。';
--> statement-breakpoint
COMMENT ON COLUMN users.created_at IS '用户记录创建时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint
COMMENT ON COLUMN users.updated_at IS '用户记录最后更新时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint

CREATE TABLE external_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  issuer text NOT NULL,
  subject text NOT NULL,
  email_snapshot text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT external_identities_issuer_nonempty_check CHECK (length(trim(issuer)) > 0),
  CONSTRAINT external_identities_subject_nonempty_check CHECK (length(trim(subject)) > 0)
);
--> statement-breakpoint

CREATE UNIQUE INDEX external_identities_issuer_subject_uidx ON external_identities (issuer, subject);
--> statement-breakpoint
CREATE INDEX external_identities_user_id_idx ON external_identities (user_id);
--> statement-breakpoint

COMMENT ON TABLE external_identities IS 'OIDC 外部身份映射；使用 issuer 与 subject 识别身份；邮箱不参与身份匹配。';
--> statement-breakpoint
COMMENT ON COLUMN external_identities.id IS '外部身份映射唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN external_identities.user_id IS '所属平台用户标识；UUID 逻辑引用 users.id；由应用层校验，不创建物理外键。';
--> statement-breakpoint
COMMENT ON COLUMN external_identities.issuer IS 'OIDC 身份提供方发行者标识；必须与 OIDC issuer 精确匹配且不得为空。';
--> statement-breakpoint
COMMENT ON COLUMN external_identities.subject IS 'OIDC 主体标识；由身份提供方分配；仅在同一 issuer 内唯一且不得为空。';
--> statement-breakpoint
COMMENT ON COLUMN external_identities.email_snapshot IS '登录时取得的邮箱快照；仅用于展示或联系；可为空且不得作为身份主键。';
--> statement-breakpoint
COMMENT ON COLUMN external_identities.created_at IS '外部身份首次绑定时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(160) NOT NULL,
  slug varchar(80) NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'active',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT tenants_status_check CHECK (status IN ('active', 'suspended', 'deleted')),
  CONSTRAINT tenants_slug_normalized_check CHECK (slug = lower(slug) AND length(trim(slug)) > 0)
);
--> statement-breakpoint

CREATE UNIQUE INDEX tenants_slug_uidx ON tenants (slug);
--> statement-breakpoint

COMMENT ON TABLE tenants IS 'SaaS 租户；租户是成员、业务连接和租户资源的数据隔离边界。';
--> statement-breakpoint
COMMENT ON COLUMN tenants.id IS '租户唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN tenants.name IS '租户名称；最多 160 个字符；不得为空。';
--> statement-breakpoint
COMMENT ON COLUMN tenants.slug IS '租户 URL/路由标识；最多 80 个字符；全平台唯一且规范化为小写。';
--> statement-breakpoint
COMMENT ON COLUMN tenants.status IS '租户状态；active=正常，suspended=暂停，deleted=已删除；默认 active。';
--> statement-breakpoint
COMMENT ON COLUMN tenants.created_by IS '创建租户的用户标识；UUID 逻辑引用 users.id；由应用层校验，不创建物理外键。';
--> statement-breakpoint
COMMENT ON COLUMN tenants.created_at IS '租户记录创建时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint
COMMENT ON COLUMN tenants.updated_at IS '租户记录最后更新时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint
COMMENT ON COLUMN tenants.deleted_at IS '租户软删除时间；带时区时间戳；未删除时为空。';
--> statement-breakpoint

CREATE TABLE tenant_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role varchar(32) NOT NULL DEFAULT 'member',
  status varchar(24) NOT NULL DEFAULT 'active',
  joined_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_members_role_check CHECK (role IN ('owner', 'admin', 'member')),
  CONSTRAINT tenant_members_status_check CHECK (status IN ('active', 'invited', 'suspended', 'removed'))
);
--> statement-breakpoint

CREATE UNIQUE INDEX tenant_members_tenant_user_uidx ON tenant_members (tenant_id, user_id);
--> statement-breakpoint
CREATE INDEX tenant_members_user_status_idx ON tenant_members (user_id, status);
--> statement-breakpoint
CREATE INDEX tenant_members_tenant_status_idx ON tenant_members (tenant_id, status);
--> statement-breakpoint

COMMENT ON TABLE tenant_members IS '租户成员关系；保存用户在租户中的平台角色和成员状态；一个用户可加入多个租户。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_members.id IS '成员关系唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_members.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由应用层校验租户边界。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_members.user_id IS '成员用户标识；UUID 逻辑引用 users.id；由应用层校验用户存在。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_members.role IS '租户内平台角色；owner=所有者，admin=管理员，member=普通成员；默认 member。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_members.status IS '成员关系状态；active=有效，invited=待加入，suspended=暂停，removed=已移除；默认 active。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_members.joined_at IS '成员实际加入时间；带时区时间戳；尚未加入时为空。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_members.created_at IS '成员关系创建时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_members.updated_at IS '成员关系最后更新时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint

CREATE TABLE tenant_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  email_normalized text NOT NULL,
  role varchar(32) NOT NULL DEFAULT 'member',
  token_hash bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  invited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_invitations_email_normalized_check CHECK (email_normalized = lower(trim(email_normalized)) AND length(email_normalized) > 0),
  CONSTRAINT tenant_invitations_role_check CHECK (role IN ('admin', 'member')),
  CONSTRAINT tenant_invitations_token_hash_nonempty_check CHECK (octet_length(token_hash) > 0),
  CONSTRAINT tenant_invitations_expiry_check CHECK (expires_at > created_at)
);
--> statement-breakpoint

CREATE UNIQUE INDEX tenant_invitations_pending_email_uidx
  ON tenant_invitations (tenant_id, email_normalized)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
--> statement-breakpoint
CREATE INDEX tenant_invitations_tenant_expires_idx ON tenant_invitations (tenant_id, expires_at);
--> statement-breakpoint

COMMENT ON TABLE tenant_invitations IS '租户成员邀请；仅保存邀请 Token 哈希；同一租户同一邮箱最多存在一条未接受且未撤销邀请。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.id IS '邀请记录唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由应用层校验租户边界。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.email_normalized IS '规范化邀请邮箱；小写且去除首尾空格；仅用于邀请和展示，不作为平台身份键。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.role IS '被邀请人加入租户后的角色；admin=管理员，member=普通成员；禁止通过邀请授予 owner；默认 member。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.token_hash IS '邀请 Token 的单向哈希；BYTEA；不得保存原始 Token。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.expires_at IS '邀请过期时间；带时区时间戳；过期后不可接受。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.accepted_at IS '邀请接受时间；带时区时间戳；未接受时为空。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.revoked_at IS '邀请撤销时间；带时区时间戳；未撤销时为空。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.invited_by IS '发出邀请的用户标识；UUID 逻辑引用 users.id；由应用层校验，不创建物理外键。';
--> statement-breakpoint
COMMENT ON COLUMN tenant_invitations.created_at IS '邀请记录创建时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint
