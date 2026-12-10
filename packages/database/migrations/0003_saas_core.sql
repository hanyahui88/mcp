-- DB-04：SaaS 核心连接、凭证、Provider、Tool 与 MCP OAuth 数据模型。
-- 所有表均不创建物理外键；逻辑引用由同一事务内的应用服务校验。
CREATE TABLE business_connections (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, name varchar(160) NOT NULL,
 system_type varchar(32) NOT NULL, environment varchar(24) NOT NULL, base_url text NOT NULL,
 auth_type varchar(32) NOT NULL, fallback_policy varchar(40) NOT NULL DEFAULT 'user_only',
 timeout_ms integer NOT NULL DEFAULT 15000, status varchar(24) NOT NULL DEFAULT 'active',
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT business_connections_system_type_check CHECK (system_type IN ('rest','openapi','adapter')),
 CONSTRAINT business_connections_environment_check CHECK (environment IN ('production','staging','development')),
 CONSTRAINT business_connections_fallback_check CHECK (fallback_policy IN ('user_only','user_then_tenant_shared')),
 CONSTRAINT business_connections_timeout_check CHECK (timeout_ms BETWEEN 100 AND 120000),
 CONSTRAINT business_connections_status_check CHECK (status IN ('active','disabled','unhealthy'))
);
--> statement-breakpoint
COMMENT ON TABLE business_connections IS '租户配置的外部业务系统连接；Base URL 必须由服务端执行 SSRF 校验。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.id IS '业务连接唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由可信 TenantContext 确定。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.name IS '连接显示名称；最多 160 个字符；同租户同环境唯一。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.system_type IS '业务系统接入类型；rest / openapi / adapter。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.environment IS '连接环境；production / staging / development。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.base_url IS '业务系统基础 URL；管理员配置；保存和执行时均须 SSRF 校验。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.auth_type IS '认证类型标识；由凭证解析器支持的类型决定。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.fallback_policy IS '凭证回退策略；user_only / user_then_tenant_shared；个人凭证无效时不得回退。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.timeout_ms IS '连接请求超时时间；毫秒；范围 100 至 120000。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.status IS '连接状态；active / disabled / unhealthy。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.created_by IS '创建用户标识；UUID 逻辑引用 users.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.created_at IS '创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN business_connections.updated_at IS '最后更新时间；带时区时间戳；UTC。';
--> statement-breakpoint
CREATE UNIQUE INDEX business_connections_tenant_name_env_uidx ON business_connections(tenant_id,name,environment);
--> statement-breakpoint
CREATE INDEX business_connections_tenant_status_idx ON business_connections(tenant_id,status);
--> statement-breakpoint
CREATE TABLE connection_credentials (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, connection_id uuid NOT NULL,
 owner_user_id uuid, credential_scope varchar(24) NOT NULL, secret_ciphertext bytea NOT NULL,
 secret_nonce bytea NOT NULL, secret_tag bytea NOT NULL, encrypted_dek bytea NOT NULL, kms_key_id text NOT NULL,
 key_version varchar(80) NOT NULL, algorithm_version varchar(40) NOT NULL,
 status varchar(32) NOT NULL DEFAULT 'pending_validation', expires_at timestamptz, last_validated_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
 CONSTRAINT connection_credentials_scope_owner_check CHECK ((credential_scope='personal' AND owner_user_id IS NOT NULL) OR (credential_scope='tenant_shared' AND owner_user_id IS NULL)),
 CONSTRAINT connection_credentials_scope_check CHECK (credential_scope IN ('personal','tenant_shared')),
 CONSTRAINT connection_credentials_status_check CHECK (status IN ('pending_validation','active','invalid','expired','revoked'))
);
--> statement-breakpoint
COMMENT ON TABLE connection_credentials IS '业务系统凭证密文及加密元数据；禁止保存或返回明文 Token。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.id IS '凭证记录唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由可信 TenantContext 确定。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.connection_id IS '业务连接标识；UUID 逻辑引用 business_connections.id；同租户校验。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.owner_user_id IS '个人凭证所有者；UUID 逻辑引用 users.id；personal 必填，tenant_shared 为空。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.credential_scope IS '凭证归属范围；personal / tenant_shared。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.secret_ciphertext IS '凭证 AEAD 加密密文；BYTEA；不得写入日志或返回给普通业务层。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.secret_nonce IS '凭证 AEAD Nonce；BYTEA；与密文和算法版本匹配。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.secret_tag IS '凭证 AEAD 认证标签；BYTEA；用于完整性校验。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.encrypted_dek IS '数据加密密钥的 KMS 包装密文；BYTEA。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.kms_key_id IS 'KMS 主密钥标识；TEXT；不包含密钥材料。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.key_version IS 'KMS 密钥版本；最多 80 个字符。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.algorithm_version IS '信封加密算法及格式版本；最多 40 个字符。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.status IS '凭证状态；pending_validation / active / invalid / expired / revoked。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.expires_at IS '凭证过期时间；带时区时间戳；无固定过期时间时为空。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.last_validated_at IS '最近一次凭证验证时间；带时区时间戳；未验证时为空。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.created_at IS '创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.updated_at IS '最后更新时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN connection_credentials.revoked_at IS '凭证撤销时间；带时区时间戳；未撤销时为空。';
--> statement-breakpoint
CREATE INDEX connection_credentials_tenant_connection_status_idx ON connection_credentials(tenant_id,connection_id,status);
--> statement-breakpoint
CREATE UNIQUE INDEX connection_credentials_active_personal_uidx ON connection_credentials(tenant_id,connection_id,owner_user_id) WHERE status='active' AND credential_scope='personal';
--> statement-breakpoint
CREATE UNIQUE INDEX connection_credentials_active_shared_uidx ON connection_credentials(tenant_id,connection_id) WHERE status='active' AND credential_scope='tenant_shared';
--> statement-breakpoint
CREATE TABLE user_credential_bindings (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, connection_id uuid NOT NULL,
 user_id uuid NOT NULL, credential_id uuid NOT NULL, status varchar(24) NOT NULL DEFAULT 'active',
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT user_credential_bindings_status_check CHECK (status IN ('active','revoked'))
);
--> statement-breakpoint
COMMENT ON TABLE user_credential_bindings IS '用户与业务连接个人凭证的当前绑定及撤销历史。';
--> statement-breakpoint
COMMENT ON COLUMN user_credential_bindings.id IS '绑定记录唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN user_credential_bindings.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由可信 TenantContext 确定。';
--> statement-breakpoint
COMMENT ON COLUMN user_credential_bindings.connection_id IS '业务连接标识；UUID 逻辑引用 business_connections.id；同租户校验。';
--> statement-breakpoint
COMMENT ON COLUMN user_credential_bindings.user_id IS '用户标识；UUID 逻辑引用 users.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN user_credential_bindings.credential_id IS '凭证标识；UUID 逻辑引用 connection_credentials.id；同租户及个人归属校验。';
--> statement-breakpoint
COMMENT ON COLUMN user_credential_bindings.status IS '绑定状态；active / revoked；每用户连接仅允许一条 active 绑定。';
--> statement-breakpoint
COMMENT ON COLUMN user_credential_bindings.created_at IS '创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN user_credential_bindings.updated_at IS '最后更新时间；带时区时间戳；UTC。';
--> statement-breakpoint
CREATE UNIQUE INDEX user_credential_bindings_active_uidx ON user_credential_bindings(tenant_id,connection_id,user_id) WHERE status='active';
--> statement-breakpoint
CREATE INDEX user_credential_bindings_tenant_user_idx ON user_credential_bindings(tenant_id,user_id);
--> statement-breakpoint
CREATE TABLE model_provider_configs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, provider varchar(40) NOT NULL,
 display_name varchar(120) NOT NULL, model varchar(160) NOT NULL, base_url text, enabled boolean NOT NULL DEFAULT true,
 is_default boolean NOT NULL DEFAULT false, personal_fallback_policy varchar(32) NOT NULL DEFAULT 'disabled',
 timeout_ms integer NOT NULL DEFAULT 60000, max_output_tokens integer, created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT model_provider_configs_fallback_check CHECK (personal_fallback_policy IN ('disabled','tenant_shared_if_personal_absent')),
 CONSTRAINT model_provider_configs_timeout_check CHECK (timeout_ms BETWEEN 1000 AND 300000),
 CONSTRAINT model_provider_configs_output_check CHECK (max_output_tokens IS NULL OR max_output_tokens > 0)
);
--> statement-breakpoint
COMMENT ON TABLE model_provider_configs IS '租户模型 Provider 配置；不保存 Provider API Key 明文。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.id IS 'Provider 配置唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由可信 TenantContext 确定。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.provider IS '模型 Provider 标识；例如 qwen / deepseek / claude / openai-compatible。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.display_name IS 'Provider 配置显示名称；最多 120 个字符；同租户 Provider 内唯一。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.model IS '模型标识；最多 160 个字符；由 Provider 支持。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.base_url IS '兼容 API 基础 URL；可为空；使用时必须执行 SSRF 校验。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.enabled IS '是否启用该模型配置；布尔值；默认启用。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.is_default IS '是否为租户默认模型配置；布尔值；同租户默认项由事务化服务维护。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.personal_fallback_policy IS '个人 Key 缺失时的共享 Key 策略；disabled / tenant_shared_if_personal_absent。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.timeout_ms IS '模型请求超时时间；毫秒；范围 1000 至 300000。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.max_output_tokens IS '最大输出 Token 数；正整数；为空表示采用 Provider 默认值。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.created_by IS '创建用户标识；UUID 逻辑引用 users.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.created_at IS '创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_configs.updated_at IS '最后更新时间；带时区时间戳；UTC。';
--> statement-breakpoint
CREATE UNIQUE INDEX model_provider_configs_tenant_provider_name_uidx ON model_provider_configs(tenant_id,provider,display_name);
--> statement-breakpoint
CREATE INDEX model_provider_configs_tenant_enabled_idx ON model_provider_configs(tenant_id,enabled);
--> statement-breakpoint
CREATE UNIQUE INDEX model_provider_configs_default_uidx ON model_provider_configs(tenant_id) WHERE is_default=true;
--> statement-breakpoint
CREATE TABLE model_provider_credentials (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, provider_config_id uuid NOT NULL,
 owner_user_id uuid, credential_scope varchar(24) NOT NULL, secret_ciphertext bytea NOT NULL, secret_nonce bytea NOT NULL,
 secret_tag bytea NOT NULL, encrypted_dek bytea NOT NULL, kms_key_id text NOT NULL, key_version varchar(80) NOT NULL,
 algorithm_version varchar(40) NOT NULL, status varchar(32) NOT NULL DEFAULT 'pending_validation',
 expires_at timestamptz, last_validated_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
 CONSTRAINT model_provider_credentials_scope_owner_check CHECK ((credential_scope='personal' AND owner_user_id IS NOT NULL) OR (credential_scope='tenant_shared' AND owner_user_id IS NULL)),
 CONSTRAINT model_provider_credentials_scope_check CHECK (credential_scope IN ('personal','tenant_shared')),
 CONSTRAINT model_provider_credentials_status_check CHECK (status IN ('pending_validation','active','invalid','expired','revoked'))
);
--> statement-breakpoint
COMMENT ON TABLE model_provider_credentials IS 'BYOK 模型凭证密文及加密元数据；个人凭证无效时禁止静默回退共享凭证。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.id IS '凭证记录唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由可信 TenantContext 确定。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.provider_config_id IS 'Provider 配置标识；UUID 逻辑引用 model_provider_configs.id；同租户校验。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.owner_user_id IS '个人 Key 所有者；UUID 逻辑引用 users.id；personal 必填，tenant_shared 为空。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.credential_scope IS '凭证归属范围；personal / tenant_shared。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.secret_ciphertext IS 'Provider Key AEAD 加密密文；BYTEA；不得写入日志或返回。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.secret_nonce IS 'Provider Key AEAD Nonce；BYTEA；与算法版本匹配。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.secret_tag IS 'Provider Key AEAD 认证标签；BYTEA；用于完整性校验。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.encrypted_dek IS '数据加密密钥的 KMS 包装密文；BYTEA。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.kms_key_id IS 'KMS 主密钥标识；TEXT；不包含密钥材料。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.key_version IS 'KMS 密钥版本；最多 80 个字符。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.algorithm_version IS '信封加密算法及格式版本；最多 40 个字符。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.status IS '凭证状态；pending_validation / active / invalid / expired / revoked。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.expires_at IS '凭证过期时间；带时区时间戳；无固定过期时间时为空。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.last_validated_at IS '最近一次凭证验证时间；带时区时间戳；未验证时为空。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.created_at IS '创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.updated_at IS '最后更新时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN model_provider_credentials.revoked_at IS '凭证撤销时间；带时区时间戳；未撤销时为空。';
--> statement-breakpoint
CREATE INDEX model_provider_credentials_lookup_idx ON model_provider_credentials(tenant_id,provider_config_id,credential_scope,status);
--> statement-breakpoint
CREATE UNIQUE INDEX model_provider_credentials_active_owner_uidx ON model_provider_credentials(tenant_id,provider_config_id,owner_user_id) WHERE status='active' AND credential_scope='personal';
--> statement-breakpoint
CREATE UNIQUE INDEX model_provider_credentials_active_shared_uidx ON model_provider_credentials(tenant_id,provider_config_id) WHERE status='active' AND credential_scope='tenant_shared';
--> statement-breakpoint
CREATE TABLE tools (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_scope varchar(16) NOT NULL, tenant_id uuid, connection_id uuid,
 namespace varchar(100) NOT NULL, internal_name varchar(160) NOT NULL, external_name varchar(160) NOT NULL,
 description text NOT NULL DEFAULT '', status varchar(24) NOT NULL DEFAULT 'draft', risk_level varchar(24) NOT NULL DEFAULT 'low',
 created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT tools_owner_scope_check CHECK ((owner_scope='platform' AND tenant_id IS NULL) OR (owner_scope='tenant' AND tenant_id IS NOT NULL)),
 CONSTRAINT tools_status_check CHECK (status IN ('draft','published','disabled','deprecated')),
 CONSTRAINT tools_risk_level_check CHECK (risk_level IN ('low','medium','high'))
);
--> statement-breakpoint
COMMENT ON TABLE tools IS '平台或租户范围的工具定义；owner_scope 明确区分全局工具与租户工具。';
--> statement-breakpoint
COMMENT ON COLUMN tools.id IS '工具唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN tools.owner_scope IS '工具所有者范围；platform / tenant；决定全局或租户隔离语义。';
--> statement-breakpoint
COMMENT ON COLUMN tools.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；platform 工具为空。';
--> statement-breakpoint
COMMENT ON COLUMN tools.connection_id IS '业务连接标识；UUID 逻辑引用 business_connections.id；平台工具可为空。';
--> statement-breakpoint
COMMENT ON COLUMN tools.namespace IS '工具命名空间；最多 100 个字符；平台命名空间不可被租户覆盖。';
--> statement-breakpoint
COMMENT ON COLUMN tools.internal_name IS '平台内部工具名称；最多 160 个字符。';
--> statement-breakpoint
COMMENT ON COLUMN tools.external_name IS '对 MCP 客户端暴露的工具名称；最多 160 个字符；命名空间内唯一。';
--> statement-breakpoint
COMMENT ON COLUMN tools.description IS '工具用途说明；TEXT；不得包含凭证或其他秘密。';
--> statement-breakpoint
COMMENT ON COLUMN tools.status IS '工具状态；draft / published / disabled / deprecated。';
--> statement-breakpoint
COMMENT ON COLUMN tools.risk_level IS '工具风险等级；low / medium / high。';
--> statement-breakpoint
COMMENT ON COLUMN tools.created_by IS '创建用户标识；UUID 逻辑引用 users.id；平台系统工具可为空。';
--> statement-breakpoint
COMMENT ON COLUMN tools.created_at IS '创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN tools.updated_at IS '最后更新时间；带时区时间戳；UTC。';
--> statement-breakpoint
CREATE UNIQUE INDEX tools_tenant_namespace_external_name_uidx ON tools(tenant_id,namespace,external_name) WHERE owner_scope='tenant';
--> statement-breakpoint
CREATE UNIQUE INDEX tools_platform_namespace_external_name_uidx ON tools(namespace,external_name) WHERE owner_scope='platform';
--> statement-breakpoint
CREATE INDEX tools_tenant_status_idx ON tools(tenant_id,status);
--> statement-breakpoint
CREATE TABLE tool_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tool_id uuid NOT NULL, version integer NOT NULL,
 input_schema jsonb NOT NULL, execution_config jsonb NOT NULL, response_mapping jsonb,
 confirmation_policy jsonb NOT NULL, idempotency_policy jsonb NOT NULL, created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), CONSTRAINT tool_versions_version_positive_check CHECK (version > 0)
);
--> statement-breakpoint
COMMENT ON TABLE tool_versions IS '工具不可变版本快照；执行配置不得包含明文凭证。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.id IS '工具版本记录唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.tool_id IS '所属工具标识；UUID 逻辑引用 tools.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.version IS '工具版本序号；正整数；同一工具内唯一。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.input_schema IS '工具输入 JSON Schema 快照；JSONB；必须经过版本化和安全校验。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.execution_config IS '工具执行配置快照；JSONB；禁止存储明文凭证或不可信动态 Base URL。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.response_mapping IS '响应映射配置；JSONB；可为空；必须限制映射表达式能力。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.confirmation_policy IS '高风险操作确认策略快照；JSONB；执行前必须由服务端强制执行。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.idempotency_policy IS '幂等策略快照；JSONB；定义写操作幂等键和冲突行为。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.created_by IS '创建用户标识；UUID 逻辑引用 users.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN tool_versions.created_at IS '创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
CREATE UNIQUE INDEX tool_versions_tool_version_uidx ON tool_versions(tool_id,version);
--> statement-breakpoint
CREATE TABLE tool_publications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tool_id uuid NOT NULL, tool_version_id uuid NOT NULL,
 published_by uuid NOT NULL, published_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz
);
--> statement-breakpoint
COMMENT ON TABLE tool_publications IS '工具版本发布历史；发布记录不可覆盖，撤销通过 revoked_at 表达。';
--> statement-breakpoint
COMMENT ON COLUMN tool_publications.id IS '工具发布记录唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN tool_publications.tool_id IS '所属工具标识；UUID 逻辑引用 tools.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN tool_publications.tool_version_id IS '发布的工具版本标识；UUID 逻辑引用 tool_versions.id；必须属于同一工具。';
--> statement-breakpoint
COMMENT ON COLUMN tool_publications.published_by IS '发布操作者用户标识；UUID 逻辑引用 users.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN tool_publications.published_at IS '发布时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN tool_publications.revoked_at IS '撤销发布时间；带时区时间戳；未撤销时为空。';
--> statement-breakpoint
CREATE UNIQUE INDEX tool_publications_tool_version_uidx ON tool_publications(tool_id,tool_version_id);
--> statement-breakpoint
CREATE INDEX tool_publications_tool_published_idx ON tool_publications(tool_id,published_at);
--> statement-breakpoint
CREATE TABLE mcp_clients (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_scope varchar(16) NOT NULL, tenant_id uuid,
 external_client_id text NOT NULL, client_name varchar(160) NOT NULL, registration_type varchar(24) NOT NULL,
 redirect_uris jsonb NOT NULL, status varchar(24) NOT NULL DEFAULT 'active',
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT mcp_clients_owner_scope_check CHECK ((owner_scope='platform' AND tenant_id IS NULL) OR (owner_scope='tenant' AND tenant_id IS NOT NULL)),
 CONSTRAINT mcp_clients_registration_type_check CHECK (registration_type IN ('pre_registered','dynamic')),
 CONSTRAINT mcp_clients_status_check CHECK (status IN ('active','disabled'))
);
--> statement-breakpoint
COMMENT ON TABLE mcp_clients IS 'MCP OAuth 客户端元数据；OAuth Token 由成熟身份平台管理。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.id IS '客户端记录唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.owner_scope IS '客户端所有者范围；platform / tenant。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；platform 客户端为空。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.external_client_id IS '身份平台分配的 OAuth Client ID；全局唯一；不是 Client Secret。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.client_name IS 'OAuth 客户端显示名称；最多 160 个字符。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.registration_type IS '客户端注册方式；pre_registered / dynamic。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.redirect_uris IS 'OAuth 回调 URI 白名单；JSONB 数组；必须逐项校验并禁止宽泛通配。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.status IS '客户端状态；active / disabled。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.created_at IS '创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN mcp_clients.updated_at IS '最后更新时间；带时区时间戳；UTC。';
--> statement-breakpoint
CREATE UNIQUE INDEX mcp_clients_external_client_id_uidx ON mcp_clients(external_client_id);
--> statement-breakpoint
CREATE TABLE oauth_authorizations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, user_id uuid NOT NULL, mcp_client_id uuid NOT NULL,
 authorization_server_issuer text NOT NULL, resource_audience text NOT NULL, scopes text[] NOT NULL,
 access_token_jti_hash bytea, refresh_token_family_id uuid, expires_at timestamptz NOT NULL,
 revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
COMMENT ON TABLE oauth_authorizations IS 'MCP OAuth 授权关联；仅存授权元数据和可撤销 Token 的 JTI 哈希，不保存完整 Token。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.id IS 'OAuth 授权记录唯一标识；UUID；数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由可信 TenantContext 确定。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.user_id IS '授权用户标识；UUID 逻辑引用 users.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.mcp_client_id IS 'MCP 客户端记录标识；UUID 逻辑引用 mcp_clients.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.authorization_server_issuer IS 'OAuth 授权服务器 Issuer；必须与身份平台元数据精确匹配。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.resource_audience IS '授权资源 Audience；用于校验 Access Token 目标资源。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.scopes IS '授权 Scope 集合；TEXT 数组；仅记录最小授权范围。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.access_token_jti_hash IS 'Access Token JTI 单向哈希；BYTEA；为空表示不采用本地 JTI 撤销索引。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.refresh_token_family_id IS 'Refresh Token 轮换族标识；UUID；由身份平台管理实际 Token。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.expires_at IS '授权过期时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.revoked_at IS '授权撤销时间；带时区时间戳；未撤销时为空。';
--> statement-breakpoint
COMMENT ON COLUMN oauth_authorizations.created_at IS '授权创建时间；带时区时间戳；UTC。';
--> statement-breakpoint
CREATE INDEX oauth_authorizations_tenant_user_revoked_idx ON oauth_authorizations(tenant_id,user_id,revoked_at);
--> statement-breakpoint
CREATE INDEX oauth_authorizations_client_expires_idx ON oauth_authorizations(mcp_client_id,expires_at);
--> statement-breakpoint
-- 对所有 tenant_id 业务表启用强制 RLS；tools / mcp_clients 同时允许平台全局记录。
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['business_connections','connection_credentials','user_credential_bindings','model_provider_configs','model_provider_credentials','oauth_authorizations'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)',t||'_tenant_isolation',t);
  EXECUTE format('COMMENT ON POLICY %I ON %I IS %L',t||'_tenant_isolation',t,'仅允许当前事务 TenantContext 指定的租户记录；缺少上下文时默认拒绝。');
 END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE tools ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tools FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tools_platform_read ON tools FOR SELECT USING (owner_scope='platform');
--> statement-breakpoint
CREATE POLICY tools_tenant_access ON tools FOR ALL
 USING (owner_scope='tenant' AND tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
 WITH CHECK (owner_scope='tenant' AND tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY tools_platform_read ON tools IS '允许租户上下文读取平台公共工具；平台工具写入必须使用受控维护角色。';
--> statement-breakpoint
COMMENT ON POLICY tools_tenant_access ON tools IS '租户工具仅允许当前事务 TenantContext 指定的租户读取和写入。';
--> statement-breakpoint
ALTER TABLE tool_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tool_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tool_versions_visible ON tool_versions FOR SELECT USING (
 EXISTS (SELECT 1 FROM tools t WHERE t.id=tool_versions.tool_id AND (t.owner_scope='platform' OR t.tenant_id=NULLIF(current_setting('app.current_tenant_id', true), '')::uuid))
);
--> statement-breakpoint
CREATE POLICY tool_versions_tenant_write ON tool_versions FOR ALL USING (
 EXISTS (SELECT 1 FROM tools t WHERE t.id=tool_versions.tool_id AND t.owner_scope='tenant' AND t.tenant_id=NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
) WITH CHECK (
 EXISTS (SELECT 1 FROM tools t WHERE t.id=tool_versions.tool_id AND t.owner_scope='tenant' AND t.tenant_id=NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
);
--> statement-breakpoint
COMMENT ON POLICY tool_versions_visible ON tool_versions IS '仅可见平台公共工具版本或当前租户工具版本。';
--> statement-breakpoint
COMMENT ON POLICY tool_versions_tenant_write ON tool_versions IS '仅允许当前租户创建和修改本租户工具版本；平台版本由受控维护角色管理。';
--> statement-breakpoint
ALTER TABLE tool_publications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tool_publications FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tool_publications_visible ON tool_publications FOR SELECT USING (
 EXISTS (SELECT 1 FROM tools t WHERE t.id=tool_publications.tool_id AND (t.owner_scope='platform' OR t.tenant_id=NULLIF(current_setting('app.current_tenant_id', true), '')::uuid))
);
--> statement-breakpoint
CREATE POLICY tool_publications_tenant_write ON tool_publications FOR ALL USING (
 EXISTS (SELECT 1 FROM tools t WHERE t.id=tool_publications.tool_id AND t.owner_scope='tenant' AND t.tenant_id=NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
) WITH CHECK (
 EXISTS (SELECT 1 FROM tools t WHERE t.id=tool_publications.tool_id AND t.owner_scope='tenant' AND t.tenant_id=NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
);
--> statement-breakpoint
COMMENT ON POLICY tool_publications_visible ON tool_publications IS '仅可见平台公共工具发布记录或当前租户工具发布记录。';
--> statement-breakpoint
COMMENT ON POLICY tool_publications_tenant_write ON tool_publications IS '仅允许当前租户创建和修改本租户工具发布记录；平台发布由受控维护角色管理。';
--> statement-breakpoint
ALTER TABLE mcp_clients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE mcp_clients FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY mcp_clients_platform_read ON mcp_clients FOR SELECT USING (owner_scope='platform');
--> statement-breakpoint
CREATE POLICY mcp_clients_tenant_access ON mcp_clients FOR ALL
 USING (owner_scope='tenant' AND tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
 WITH CHECK (owner_scope='tenant' AND tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY mcp_clients_platform_read ON mcp_clients IS '允许租户上下文读取平台公共客户端；平台客户端写入必须使用受控维护角色。';
--> statement-breakpoint
COMMENT ON POLICY mcp_clients_tenant_access ON mcp_clients IS '租户 OAuth 客户端仅允许当前事务 TenantContext 指定的租户读取和写入。';

--> statement-breakpoint
-- DB-04：所有普通租户业务表均强制 RLS；不能只依赖 Repository 条件。
ALTER TABLE business_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE business_connections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY business_connections_tenant_access ON business_connections FOR ALL
 USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
 WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY business_connections_tenant_access ON business_connections IS '业务连接仅允许当前事务 TenantContext 指定的租户读取和写入。';
--> statement-breakpoint
ALTER TABLE connection_credentials ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE connection_credentials FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY connection_credentials_tenant_access ON connection_credentials FOR ALL
 USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
 WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY connection_credentials_tenant_access ON connection_credentials IS '业务连接凭证密文仅允许当前事务 TenantContext 指定的租户访问。';
--> statement-breakpoint
ALTER TABLE user_credential_bindings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE user_credential_bindings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY user_credential_bindings_tenant_access ON user_credential_bindings FOR ALL
 USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
 WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY user_credential_bindings_tenant_access ON user_credential_bindings IS '用户凭证绑定仅允许当前事务 TenantContext 指定的租户访问。';
--> statement-breakpoint
ALTER TABLE model_provider_configs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE model_provider_configs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY model_provider_configs_tenant_access ON model_provider_configs FOR ALL
 USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
 WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY model_provider_configs_tenant_access ON model_provider_configs IS '模型 Provider 配置仅允许当前事务 TenantContext 指定的租户访问。';
--> statement-breakpoint
ALTER TABLE model_provider_credentials ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE model_provider_credentials FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY model_provider_credentials_tenant_access ON model_provider_credentials FOR ALL
 USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
 WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY model_provider_credentials_tenant_access ON model_provider_credentials IS '模型 Provider 凭证密文仅允许当前事务 TenantContext 指定的租户访问。';
--> statement-breakpoint
ALTER TABLE oauth_authorizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE oauth_authorizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY oauth_authorizations_tenant_access ON oauth_authorizations FOR ALL
 USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
 WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY oauth_authorizations_tenant_access ON oauth_authorizations IS 'MCP OAuth 授权关联仅允许当前事务 TenantContext 指定的租户访问。';
