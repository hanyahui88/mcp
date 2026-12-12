# MCP SaaS 数据库设计

- 设计版本：V2.7
- 基线规格：docs/SPEC.md V2.7
- 数据库：PostgreSQL
- ORM/迁移：Drizzle ORM（DB-01 连接层、DB-02 身份租户 Schema、DB-03 RLS 与事务上下文已实现）
- 对象存储：ObjectStorage Provider 抽象；支持阿里云 OSS、AWS S3、Cloudflare R2（部署配置选择）
- 状态：DB-02 身份租户表、DB-03 RLS、DB-04 SaaS 核心 Schema / Migration / RLS / Repository 均已实现并通过 Required CI Gate；DB-04 已随 PR #13 合并

## 1. 设计原则

1. PostgreSQL 是业务主数据源；Redis 不是业务事实来源。
2. 所有租户业务记录带 tenant_id，并执行 Repository 条件和 RLS 双重隔离。
3. 平台全局数据与租户数据明确区分，不能用空 tenant_id 作为模糊权限边界。
4. 业务 Token 和模型 Provider Key 只保存密文及必要元数据。
5. **禁止创建任何物理外键约束**；表间关系通过普通 UUID 引用字段、复合唯一约束、检查约束（适用时）、事务化应用服务和一致性巡检维护。
6. 所有时间使用 timestamptz，应用层统一 UTC。
7. 数据迁移版本化；已提交迁移不修改。
8. 用量、审计、任务历史考虑按时间分区增长；初期不提前分区，达到容量阈值再评估。
9. JSONB 用于版本化 Schema、配置快照和扩展属性，不替代可查询关系字段。

## 2. ER 关系

本图仅表示逻辑关联，不表示数据库物理外键。所有连线均由应用层引用关系维护。

~~~text
users ──< external_identities
  ├──< user_sessions
  │
  └──< tenant_members >── tenants ──< tenant_invitations
                              │
                              ├──< business_connections
                              │      ├──< connection_credentials
                              │      ├──< user_credential_bindings
                              │      └──< tools ──< tool_versions
                              │                         └──< tool_publications
                              ├──< model_provider_configs
                              │      └──< model_provider_credentials
                              ├──< mcp_clients ──< oauth_authorizations
                              ├──< openapi_imports
                              ├──< skills ──< skill_versions
                              ├──< tasks ──< task_attempts
                              ├──< files
                              ├──< idempotency_records
                              ├──< outbox_events
                              ├──< audit_logs
                              ├──< tool_call_usage
                              ├──< model_token_usage
                              ├──< storage_usage
                              └──< quota_policies

平台全局：platform_tools / platform_tool_versions / platform_publications
平台全局：platform_settings
~~~

平台公共工具独立于租户工具，不使用 NULL tenant_id 伪装为普通租户数据。实际可共用表，但必须使用明确 owner_scope 和对应约束/RLS 策略。

## 3. 核心表结构

> **字段中文注释强制要求：** 本文列出的字段是逻辑模型。实际 Drizzle Schema 和每一份 SQL Migration 必须为每张表添加中文表注释，并为每一个物理列添加非空、准确的中文字段注释（PostgreSQL `COMMENT ON TABLE` / `COMMENT ON COLUMN`）。不得只给表写注释而遗漏字段；不得使用“其他”“预留字段”等无意义注释。新增、改名、删除字段时，必须在同一迁移中同步维护注释。枚举/状态字段的注释必须列出允许值及其业务含义。CI 应检查表/列注释覆盖率，缺失即失败。

字段注释建议格式：`字段用途；取值/单位/格式；为空条件或特殊规则`。例如：`租户唯一标识；UUID；由服务端可信 TenantContext 确定`。

以下是逻辑字段建议，具体 SQL 类型和命名以 Drizzle Schema 为准。主键默认 UUID；创建/更新时间使用 timestamptz。

### 3.1 用户和租户

#### users
- id UUID PK
- display_name VARCHAR(160)
- status VARCHAR(24)：active / suspended / deleted
- created_at, updated_at

#### external_identities
- id UUID PK
- user_id UUID
- issuer TEXT
- subject TEXT
- email_snapshot TEXT NULL（仅展示/联系快照，不作为身份键）
- created_at
- UNIQUE(issuer, subject)
- INDEX(user_id)

#### user_sessions（平台全局 Web 登录会话；不启用租户 RLS）
- id UUID PK
- user_id UUID（逻辑引用 users.id；无物理外键）
- token_hash BYTEA（随机不透明 Session Token 的 SHA-256 哈希；32 字节；不保存 Cookie 原文）
- issuer TEXT、subject TEXT（绑定本次登录的外部身份）
- expires_at timestamptz
- revoked_at timestamptz NULL
- last_seen_at timestamptz NULL
- created_at timestamptz
- UNIQUE(token_hash)
- INDEX(user_id, expires_at)
- CHECK(octet_length(token_hash) = 32)，CHECK(expires_at > created_at)

#### tenants
- id UUID PK
- name VARCHAR(160)
- slug VARCHAR(80) UNIQUE
- status VARCHAR(24)：active / suspended / deleted
- created_by UUID
- created_at, updated_at, deleted_at NULL

#### tenant_members
- id UUID PK
- tenant_id UUID
- user_id UUID
- role VARCHAR(32)：owner / admin / member
- status VARCHAR(24)：active / invited / suspended / removed
- joined_at NULL
- created_at, updated_at
- UNIQUE(tenant_id, user_id)
- INDEX(user_id, status)
- INDEX(tenant_id, status)

Owner 数量、最后一个 Owner 不可移除等规则由事务化应用服务保证；需要数据库强保证时，锁定租户行并配合约束策略，不能只靠前端。

#### tenant_invitations
- id UUID PK
- tenant_id UUID
- email_normalized TEXT
- role VARCHAR(32)
- token_hash BYTEA（只存邀请 Token 哈希）
- expires_at timestamptz
- accepted_at NULL
- revoked_at NULL
- invited_by UUID
- created_at
- INDEX(tenant_id, expires_at)
- 唯一约束按租户、邮箱和未完成邀请策略设计，不用简单唯一键阻止历史邀请。
- DB-02 采用部分唯一索引 (tenant_id, email_normalized)，条件为 accepted_at IS NULL AND revoked_at IS NULL。过期但未接受/撤销的邀请仍占用唯一位置；重新邀请前，应用服务必须在同一事务内撤销旧邀请。

### 3.2 业务连接和业务凭证

#### business_connections
- id UUID PK
- tenant_id UUID
- name VARCHAR(160)
- system_type VARCHAR(32)：rest / openapi / adapter
- environment VARCHAR(24)：production / staging / development
- base_url TEXT
- auth_type VARCHAR(32)
- fallback_policy VARCHAR(40)：user_only / user_then_tenant_shared
- timeout_ms INTEGER
- status VARCHAR(24)：active / disabled / unhealthy
- created_by UUID
- created_at, updated_at
- UNIQUE(tenant_id, name, environment)
- INDEX(tenant_id, status)

Base URL 由管理员配置，保存和请求执行时都必须执行 SSRF 校验。不能由模型提交。

#### connection_credentials
- id UUID PK
- tenant_id UUID
- connection_id UUID
- owner_user_id UUID NULL
- credential_scope VARCHAR(24)：personal / tenant_shared
- secret_ciphertext BYTEA
- secret_nonce BYTEA
- secret_tag BYTEA
- encrypted_dek BYTEA
- kms_key_id TEXT
- key_version VARCHAR(80)
- algorithm_version VARCHAR(40)
- status VARCHAR(32)：pending_validation / active / invalid / expired / revoked
- expires_at NULL
- last_validated_at NULL
- created_at, updated_at, revoked_at NULL
- INDEX(tenant_id, connection_id, status)
- CHECK：personal 必须 owner_user_id 非空；tenant_shared 必须 owner_user_id 为空。

#### user_credential_bindings
- id UUID PK
- tenant_id UUID
- connection_id UUID
- user_id UUID
- credential_id UUID
- status VARCHAR(24)：active / revoked
- created_at, updated_at
- 部分唯一索引：仅对 status = active 的记录，按 (tenant_id, connection_id, user_id) 唯一；撤销历史记录可保留。替换时在同一事务中切换 active 绑定。
- INDEX(tenant_id, user_id)

凭证选择规则：个人凭证存在且 active 时使用个人凭证；只有个人凭证不存在且连接策略允许时才回退共享凭证。个人凭证 expired/invalid/revoked 时不得回退。

### 3.3 模型 Provider 与 BYOK 凭证

#### model_provider_configs
- id UUID PK
- tenant_id UUID
- provider VARCHAR(40)：qwen / deepseek / claude / openai-compatible
- display_name VARCHAR(120)
- model VARCHAR(160)
- base_url TEXT NULL
- enabled BOOLEAN
- is_default BOOLEAN
- personal_fallback_policy VARCHAR(32)：disabled / tenant_shared_if_personal_absent
- timeout_ms INTEGER
- max_output_tokens INTEGER NULL
- created_by UUID
- created_at, updated_at
- UNIQUE(tenant_id, provider, display_name)
- INDEX(tenant_id, enabled)

#### model_provider_credentials
- id UUID PK
- tenant_id UUID
- provider_config_id UUID
- owner_user_id UUID NULL
- credential_scope VARCHAR(24)：personal / tenant_shared
- secret_ciphertext BYTEA
- secret_nonce BYTEA
- secret_tag BYTEA
- encrypted_dek BYTEA
- kms_key_id TEXT
- key_version VARCHAR(80)
- algorithm_version VARCHAR(40)
- status VARCHAR(32)：pending_validation / active / invalid / expired / revoked
- expires_at NULL
- last_validated_at NULL
- created_at, updated_at, revoked_at NULL
- CHECK：personal 必须 owner_user_id 非空；tenant_shared 必须 owner_user_id 为空。
- INDEX(tenant_id, provider_config_id, credential_scope, status)
- 部分唯一索引：每个 Provider Config、用户和 Scope 仅一个有效个人凭证；租户共享凭证每个配置最多一个有效绑定。

Provider 凭证策略（已确认）：
1. 当前用户个人 Key active 时使用个人 Key。
2. 个人 Key 不存在，且租户明确允许共享回退时，使用租户共享 Key。
3. 个人 Key 已过期、撤销、invalid 或验证失败时，不允许静默回退。
4. 记录实际使用的 credential scope（personal / tenant_shared）用于审计和用量归属，不记录密钥内容。
5. Runtime 通过 ProviderCredentialResolver 获取短时执行句柄，不能查询密文或返回明文 Key 给普通业务层。

### 3.4 MCP 客户端和授权

#### mcp_clients
- id UUID PK
- owner_scope VARCHAR(16)：platform / tenant
- tenant_id UUID NULL（tenant scope 必填）
- external_client_id TEXT
- client_name VARCHAR(160)
- registration_type VARCHAR(24)：pre_registered / dynamic
- redirect_uris JSONB
- status VARCHAR(24)：active / disabled
- created_at, updated_at
- UNIQUE(external_client_id)
- 若采用租户私有客户端，唯一约束按授权服务器实际 Client ID 规则设计。

#### oauth_authorizations
- id UUID PK
- tenant_id UUID
- user_id UUID
- mcp_client_id UUID
- authorization_server_issuer TEXT
- resource_audience TEXT
- scopes TEXT[]
- access_token_jti_hash BYTEA NULL（若使用可撤销 JWT，存 JTI 哈希而非 Token）
- refresh_token_family_id UUID NULL
- expires_at timestamptz
- revoked_at timestamptz NULL
- created_at
- INDEX(tenant_id, user_id, revoked_at)
- INDEX(mcp_client_id, expires_at)

OAuth Token 本身由身份平台管理时，本地只存授权关联和审计所需的最小元数据，不重复保存完整 Access Token 或 Refresh Token。

### 3.5 工具、版本和发布

#### tools
- id UUID PK
- owner_scope VARCHAR(16)：platform / tenant
- tenant_id UUID NULL（tenant scope 必填）
- connection_id UUID NULL
- namespace VARCHAR(100)
- internal_name VARCHAR(160)
- external_name VARCHAR(160)
- description TEXT
- status VARCHAR(24)：draft / published / disabled / deprecated
- risk_level VARCHAR(24)：low / medium / high
- created_by UUID NULL
- created_at, updated_at
- 平台命名空间禁止租户覆盖；唯一约束按 owner_scope、tenant_id、namespace、external_name 定义。
- INDEX(tenant_id, status)

#### tool_versions
- id UUID PK
- tool_id UUID
- version INTEGER
- input_schema JSONB
- execution_config JSONB
- response_mapping JSONB NULL
- confirmation_policy JSONB
- idempotency_policy JSONB
- created_by UUID
- created_at
- UNIQUE(tool_id, version)

#### tool_publications
- id UUID PK
- tool_id UUID
- tool_version_id UUID
- published_by UUID
- published_at timestamptz
- revoked_at timestamptz NULL
- UNIQUE(tool_id) WHERE revoked_at IS NULL（每个工具仅允许一个有效发布）
- INDEX(tool_id, published_at)
- 发布历史不可删除；除 revoked_at 外其余字段不可更新。

#### platform_admins
- user_id UUID PK
- granted_by UUID NULL
- status VARCHAR(24)：active / revoked
- granted_at, revoked_at
- RLS 强制启用；应用角色仅能在用户上下文中读取本人授权，授予/撤销仅通过受控运维通道。

#### platform_tool_namespaces
- namespace VARCHAR(100) PK
- created_at timestamptz
- namespace 标识公开；仅 Platform Admin 可写入；平台 namespace 登记后不自动释放，租户不得占用。

Tool Version 是不可变 JSONB 快照：数据库触发器拒绝 UPDATE/DELETE；修改 Draft 必须追加版本。发布通过追加 tool_publications 记录完成；回滚通过重新发布历史版本追加新记录，不覆盖旧发布记录。

执行配置不得存明文凭证或不可信 Base URL。JSONB Schema 必须限制可用关键字、参数深度、Path 模板和超时范围。

### 3.6 OpenAPI、Skills

#### openapi_imports
- id UUID PK
- tenant_id UUID
- connection_id UUID
- source_type VARCHAR(16)：url / upload
- source_reference TEXT NULL（URL 需脱敏，上传用 file_id 引用）
- document_checksum TEXT
- status VARCHAR(24)：pending / parsing / draft_ready / failed / cancelled
- result_summary JSONB
- error_code VARCHAR(80) NULL
- created_by UUID
- created_at, completed_at NULL
- INDEX(tenant_id, status, created_at)

原始文档若需保留，应通过 ObjectStorage Port 存入当前配置的 OSS/S3/R2 Provider，并按租户授权和生命周期管理，不将大文档长期放 JSONB。

#### skills
- id UUID PK
- owner_scope VARCHAR(16)：platform / tenant
- tenant_id UUID NULL（tenant scope 必填）
- name VARCHAR(160)
- description TEXT
- status VARCHAR(24)：draft / published / disabled / deprecated
- current_version INTEGER
- created_by UUID NULL
- created_at, updated_at
- 唯一约束按平台/租户命名空间隔离。

#### skill_versions
- id UUID PK
- skill_id UUID
- version INTEGER
- content TEXT
- content_digest TEXT
- created_at
- UNIQUE(skill_id, version)

### 3.7 任务、文件、幂等与 Outbox

#### tasks
- id UUID PK
- tenant_id UUID
- task_type VARCHAR(80)
- status VARCHAR(24)：pending / queued / running / retrying / succeeded / failed / cancelled / unknown
- idempotency_key TEXT
- payload_reference JSONB（仅安全引用，不保存凭证明文或大文件正文）
- result_reference JSONB NULL
- attempt_count INTEGER
- max_attempts INTEGER
- scheduled_at timestamptz NULL
- started_at, completed_at timestamptz NULL
- created_by UUID
- created_at, updated_at
- UNIQUE(tenant_id, task_type, idempotency_key)
- INDEX(tenant_id, status, created_at)

#### task_attempts
- id UUID PK
- tenant_id UUID
- task_id UUID
- attempt_number INTEGER
- worker_id TEXT NULL
- status VARCHAR(24)
- started_at, completed_at timestamptz NULL
- error_code VARCHAR(80) NULL
- safe_error_summary TEXT NULL
- UNIQUE(task_id, attempt_number)
- INDEX(tenant_id, task_id)

#### files
- id UUID PK
- tenant_id UUID
- storage_provider VARCHAR(24)：aliyun_oss / s3 / cloudflare_r2 / local（local 仅开发/测试）
- bucket TEXT（或逻辑容器标识）
- object_key TEXT
- region TEXT NULL（适用时）
- etag TEXT NULL
- original_name TEXT
- UNIQUE(storage_provider, bucket, object_key)
- content_type VARCHAR(160)
- size_bytes BIGINT
- checksum_sha256 TEXT
- status VARCHAR(24)：pending / available / failed / expired / deleted
- created_by UUID
- expires_at timestamptz NULL
- created_at, updated_at
- INDEX(tenant_id, status, expires_at)

#### idempotency_records
- id UUID PK
- tenant_id UUID
- actor_id UUID
- operation VARCHAR(100)
- idempotency_key TEXT
- request_hash TEXT
- status VARCHAR(24)：in_progress / succeeded / failed / unknown
- resource_type VARCHAR(80) NULL
- resource_id UUID NULL
- response_reference JSONB NULL（不保存敏感响应正文）
- expires_at timestamptz
- created_at, updated_at
- UNIQUE(tenant_id, actor_id, operation, idempotency_key)

#### outbox_events
- id UUID PK
- tenant_id UUID NULL
- aggregate_type VARCHAR(80)
- aggregate_id UUID
- event_type VARCHAR(120)
- payload JSONB（只包含安全业务引用）
- status VARCHAR(24)：pending / published / failed
- available_at timestamptz
- published_at timestamptz NULL
- attempts INTEGER
- created_at
- INDEX(status, available_at)
- INDEX(tenant_id, created_at)

Outbox 可包含平台级事件，tenant_id 可空；平台级访问必须走专用权限路径。

### 3.8 审计、用量和配额

#### audit_logs
- id UUID PK
- tenant_id UUID NOT NULL（仅租户审计；平台级事件使用独立 `platform_audit_logs`）
- actor_user_id UUID NULL
- client_id TEXT NULL
- connection_id UUID NULL
- tool_id UUID NULL
- tool_version INTEGER NULL
- request_id TEXT
- action VARCHAR(120)
- resource_type VARCHAR(80)
- resource_id TEXT NULL
- status VARCHAR(24)
- http_status INTEGER NULL
- duration_ms BIGINT NULL
- confirmation_status VARCHAR(24) NULL
- metadata JSONB（字段白名单，禁止敏感正文）
- created_at timestamptz
- INDEX(tenant_id, created_at DESC)
- INDEX(request_id)
- INDEX(actor_user_id, created_at DESC)

#### platform_audit_logs（平台级审计；不属于租户 RLS 数据）
- id UUID PK
- actor_type VARCHAR(24)：固定 platform_admin
- actor_user_id UUID NOT NULL
- action VARCHAR(120)
- resource_type VARCHAR(80)
- resource_id UUID NULL
- outcome VARCHAR(24)：success / denied / failure
- request_id VARCHAR(160) NULL
- metadata JSONB（仅白名单元数据；禁止 Skill 正文和凭证）
- created_at timestamptz
- INDEX(created_at DESC)
- INDEX(resource_type, resource_id, created_at DESC)
- RLS：仅 active Platform Admin 可读取和追加；追加时 actor_user_id 必须等于当前平台管理员；不提供 UPDATE/DELETE 策略

#### tool_call_usage
- id UUID PK
- tenant_id UUID
- user_id UUID NULL
- tool_id UUID
- tool_version INTEGER
- connection_id UUID NULL
- request_id TEXT
- status VARCHAR(24)
- duration_ms BIGINT
- created_at timestamptz
- INDEX(tenant_id, created_at DESC)
- UNIQUE(tenant_id, request_id)

#### model_token_usage
- id UUID PK
- tenant_id UUID
- user_id UUID
- provider_config_id UUID
- credential_scope VARCHAR(24)
- model VARCHAR(160)
- input_tokens BIGINT
- output_tokens BIGINT
- request_id TEXT
- status VARCHAR(24)
- created_at timestamptz
- INDEX(tenant_id, created_at DESC)
- INDEX(tenant_id, provider_config_id, created_at DESC)

#### storage_usage
- id UUID PK
- tenant_id UUID
- file_id UUID
- size_bytes BIGINT
- operation VARCHAR(24)
- created_at timestamptz
- INDEX(tenant_id, created_at DESC)

#### quota_policies
- id UUID PK
- tenant_id UUID
- metric VARCHAR(80)
- limit_value BIGINT
- period VARCHAR(24)
- enabled BOOLEAN
- created_at, updated_at
- UNIQUE(tenant_id, metric, period)

计费暂缓。billing_plan_id 仅作为未来关联扩展，不建立支付或订阅表，除非后续 SPEC 启动计费。

## 4. 关系与约束

1. 所有租户子表使用 tenant_id。
2. 跨租户关联**不得使用物理外键**；必须在应用服务中校验关联记录存在、tenant_id 一致、资源状态可用，并在同一数据库事务内完成相关写入。可使用复合唯一索引防止错误组合，并通过定期一致性巡检发现孤儿引用。
3. 平台级和租户级资源使用 owner_scope 明确区分。
4. personal 凭证 owner_user_id 必须存在；tenant_shared 凭证 owner_user_id 必须为空。
5. 个人绑定唯一性与共享凭证唯一性由部分唯一索引和事务共同保证。
6. 删除租户采用软删除/受控删除；不能级联删除审计和合规记录。
7. 凭证密文使用 AES-256-GCM 等认证加密算法，AAD 绑定 tenant_id、credential_id、scope、purpose 和 key_version。
8. 主密钥只由 KMS/受控密钥服务管理；数据库保存密文、nonce/tag、加密 DEK、KMS Key ID 和版本。
9. 数据库不保存完整 OAuth Token；只保存身份平台授权关联所需元数据。
10. JSONB 执行配置必须校验，不能包含 secret、任意 URL 覆盖或危险 Header。

## 5. RLS 与连接池隔离

### 5.1 事务包装器

~~~text
withTenantContext(tenantId, callback):
  BEGIN
  SET LOCAL app.current_tenant_id = validated tenantId
  callback(tx)
  COMMIT / ROLLBACK
~~~

DB-03 已实现 `withTenantContext(database, tenantId, callback)`，通过参数化 `set_config('app.current_tenant_id', tenantId, true)` 在 Drizzle transaction 内设置事务级上下文；提交、回滚和异常结束后 PostgreSQL 自动恢复原值。租户 UUID 在写入前校验格式。回调只能通过传入的事务句柄执行租户查询，不得在事务外继续使用租户上下文。

### 5.2 策略要求

- 应用数据库角色不得有 BYPASSRLS。
- 已落地租户表必须同时启用 `ENABLE ROW LEVEL SECURITY` 和 `FORCE ROW LEVEL SECURITY`；DB-03 对 `tenants`、`tenant_members`、`tenant_invitations` 生效。`users` 与 `external_identities` 是平台级身份数据，不按租户行隔离。
- RLS Policy 对无上下文访问默认拒绝；成员表另有 `FOR SELECT` 自身成员策略，`withUserContext` 只能读取 `user_id` 等于当前用户上下文的成员关系，供租户选择前验证成员资格。
- 运行时应用角色必须是独立的非 SUPERUSER、非 BYPASSRLS 角色，不得作为业务表所有者；迁移角色与运行时角色分离。`tenant_id` 只能来自服务端完成身份认证和成员授权后的可信上下文，不得接受请求体或模型参数直接指定。
- PostgreSQL 自定义 GUC 本身不是身份认证机制：拥有 SQL 执行能力的同一数据库角色在技术上仍可调用 `set_config`。因此 `withTenantContext` 只允许受信任服务端代码调用；必须继续防范 SQL 注入，并将 RLS 视为 Repository 条件之外的纵深防御，而不是抵御已获得任意 SQL 执行能力的攻击者。
- 平台级查询走独立平台权限路径，不伪造 tenant_id。
- 连接池复用、事务提交/回滚、缺失上下文、跨租户读写和并发租户访问已由 PostgreSQL 集成测试覆盖。
- Worker 消费任务后先从数据库权威任务记录验证任务归属，再重建可信 TenantContext，不能相信队列 payload 自带 tenantId。

### 5.3 DB-03 当前落地范围

`packages/database/migrations/0002_tenant_rls.sql` 为 `tenants`、`tenant_members`、`tenant_invitations` 创建 `FOR ALL` 策略，`USING` 与 `WITH CHECK` 均绑定当前事务 `app.current_tenant_id`；缺失上下文时比较结果为 NULL，默认拒绝读写。`FORCE ROW LEVEL SECURITY` 使普通表所有者也受策略约束，但 PostgreSQL superuser / BYPASSRLS 角色仍可绕过，因此运行时角色必须最小权限。

数据库包导出 `withUserContext` 与 `withTenantContext`：租户切换前先通过用户上下文仅读取当前用户自己的 `tenant_members` 行，完成成员资格校验后，再进入租户上下文；`assertUserExists`、`assertTenantExists`、`assertTenantMemberExists` 用于事务内逻辑引用检查。关联检查应与后续写入在同一事务中执行。`inspectIdentityTenantIntegrity` 使用 `row_security=off` 强制要求维护权限，扫描当前已实现表中的逻辑引用孤儿；普通应用角色不能获得被 RLS 截断的巡检结果。

## 6. 索引与数据增长

优先索引：

- 所有租户业务表按 tenant_id + 常用过滤字段建索引。
- 身份映射 (issuer, subject) 唯一。
- OAuth 授权 (tenant_id, user_id, expires_at, revoked_at)。
- 连接/凭证 (tenant_id, connection_id, status)。
- Tool 发布 (tool_id, published_at)。
- Task (tenant_id, status, created_at)。
- Audit/Usage (tenant_id, created_at DESC)。
- Outbox (status, available_at)。

审计和用量预计增长较快。初期使用时间索引和保留策略；达到容量、查询延迟或清理成本阈值后再评估按月分区、归档或冷存储，不在第一版引入不必要的分区运维复杂度。

## 7. 事务与并发

必须事务化：

- 凭证验证成功后的绑定切换。
- Tool Version 创建与发布指针更新。
- 成员 Owner/Admin 变更。
- OAuth 授权撤销的本地状态更新。
- Task + Idempotency Record + Outbox Event 创建。
- 文件元数据状态变更和清理任务创建。

不在数据库事务内等待外部 HTTP、Provider API 或长时间文件上传。采用先提交意图、执行外部副作用、再提交结果。无法确认的外部写操作记录 unknown 状态。

## 8. 迁移与备份

- Drizzle migrations 是唯一 Schema 迁移来源。
- 对象存储 Provider 的配置由受控部署配置管理；数据库文件元数据记录实际 Provider 与对象定位信息，切换 Provider 时必须通过显式迁移任务更新，不能只改全局配置导致旧对象不可读。
- 迁移文件不可修改已部署历史；新增向前迁移。
- 大表变更采用 expand → migrate/backfill → contract。
- 破坏性变更先部署兼容代码，完成回填后再移除旧列。
- 迁移前备份并验证恢复。
- 生产执行迁移使用单独身份和最小权限；应用运行角色不应拥有 DDL 权限。
- PostgreSQL 备份、PITR（如基础设施支持）、恢复演练必须有运维流程。

## 9. 实施阶段验证

- PostgreSQL 版本与 RLS 功能。
- Drizzle Driver、连接池和事务上下文兼容性。
- RLS 对平台表、租户表和 Worker 的策略。
- 部分唯一索引的迁移表达。
- KMS Envelope Encryption/AAD 实际接口。
- 审计/用量数据保留期和分区阈值。


## 10. 无物理外键与关联完整性（强制规范）

本项目数据库**不创建任何 FOREIGN KEY / REFERENCES 物理外键约束**，包括普通外键和复合外键。Drizzle Schema 中不得声明 references()/foreignKey()；SQL Migration 中不得出现 REFERENCES 或 ADD CONSTRAINT ... FOREIGN KEY。

### 10.1 关联字段规范

- 关联字段仍使用明确的 UUID 字段，例如 user_id、tenant_id、connection_id、credential_id、tool_id、task_id。
- 字段命名必须表达被引用实体，不使用模糊的 ref_id、target_id（确有多态模型时除外，并必须同时记录 resource_type）。
- 逻辑关联关系必须在本设计文档中说明关联目标、租户边界和删除策略。
- 对租户数据，关联双方必须校验 tenant_id 一致；仅校验 UUID 存在不够。
- 不允许依赖前端校验关联关系。

### 10.2 应用层完整性保障

所有创建、修改、绑定、发布、删除等操作必须在 Application Service 层执行关联校验：

1. 校验被引用记录存在且未被删除/禁用。
2. 校验关联记录与当前 TenantContext 的 tenant_id 一致。
3. 校验操作者具备目标资源的操作权限。
4. 对多表写入使用同一 PostgreSQL 事务。
5. 对并发修改使用行锁、条件更新、唯一索引或乐观锁，避免 TOCTOU 竞态。
6. 对软删除、硬删除和状态变更定义明确策略，不依赖级联删除。
7. 对不可恢复的引用关系，删除前检查引用并拒绝、归档或显式清理。

### 10.3 索引和唯一性

禁止外键不等于禁止数据库约束。仍应使用：
- PRIMARY KEY。
- UNIQUE / 部分唯一索引。
- NOT NULL。
- CHECK（适合在单行内表达的规则）。
- 普通索引、复合索引。
- RLS Policy。

不得使用跨表 CHECK 模拟外键。跨表完整性由应用事务和一致性巡检负责。

### 10.4 孤儿引用与一致性巡检

- 为关键引用关系提供巡检 SQL/任务，例如 credential.connection_id、tool_version.tool_id、task_attempt.task_id。
- 巡检任务输出异常记录数量、涉及租户、引用字段和处理状态；日志不得输出凭证或敏感正文。
- 自动修复必须有明确规则、审计记录和幂等保护；无法安全判断时只告警，不自动删除。
- 对凭证、OAuth 授权、任务、文件和审计等记录，定义保留/清理策略，避免简单级联删除。

## 11. PostgreSQL 中文注释交付检查

每个数据库 PR 必须同时满足：
- 新增/修改表均有中文表注释。
- 新增/修改字段均有中文字段注释。
- 枚举/状态字段的注释列出合法值及含义。
- Drizzle Schema 与 SQL Migration 的注释内容一致。
- 删除字段时同步删除/更新注释。
- 自动化检查覆盖所有业务 Schema；注释缺失不得合并。
- 数据库设计评审同时检查注释准确性、字段命名、类型、默认值、NULL 语义、索引和租户隔离。


## DB-04 实施记录（第一批）

迁移 `0003_saas_core.sql` 新增以下核心表：`business_connections`、`connection_credentials`、`user_credential_bindings`、`model_provider_configs`、`model_provider_credentials`、`tools`、`tool_versions`、`tool_publications`、`mcp_clients`、`oauth_authorizations`。迁移 `0008_be06_tool_registry.sql` 新增 `platform_admins` 与 `platform_tool_namespaces`，并强化平台工具写入 RLS、namespace 保留、Tool Version 不可变及发布历史约束。迁移 `0009_skills.sql` 新增 `skills` 与 `skill_versions`，实现平台/租户 Skill 作用域、不可变版本与发布 RLS。

- 所有表均不创建物理外键；UUID 逻辑引用由应用服务在同一事务内校验。
- 所有表和字段均在迁移中添加中文 COMMENT；状态、范围和策略字段使用 CHECK 约束限制合法值。
- 租户表启用并强制 RLS；普通租户仅可读取已发布的平台工具及其当前有效版本/发布记录；平台 Draft 和平台工具历史版本仅 Platform Admin 可见。平台工具和 namespace 写入必须通过数据库 `platform_admins` active 记录授权。
- 凭证表只保存 AEAD 密文、Nonce、认证标签、包装 DEK 和 KMS/算法版本元数据；不保存明文密钥。
- `BusinessConnectionRepository` 与 `ToolRepository` 要求使用 `TenantTransaction`，并在每次查询中显式附加 tenant 条件。
- 第一批先交付连接、凭证、Provider、Tool 和 MCP OAuth 基础模型；任务、文件、幂等、Outbox、审计、用量和配额模型在第二批迁移 `0004_operations.sql` 中补齐。


## DB-04 实施记录（第二批：任务与运营数据）

迁移 `0004_operations.sql` 新增八张租户业务表：

- `tasks`、`task_attempts`：异步任务与不可覆盖的执行尝试历史。
- `stored_files`：对象存储元数据；仅保存 Provider、Bucket、Object Key、大小和 SHA-256，不保存文件二进制或公开 URL。
- `idempotency_records`：按 tenant + scope + key 唯一，记录请求哈希、状态和脱敏响应。
- `outbox_events`：业务事务 Outbox；Worker 至少一次投递，消费者必须幂等。
- `audit_logs`：不可变审计记录；RLS 只授予 SELECT/INSERT，不授予普通应用角色 UPDATE/DELETE。
- `usage_records`、`quota_policies`：用量事实流水和租户配额策略。

第二批同样遵循无物理外键原则；所有表和字段均有中文 COMMENT；所有新增租户表均启用并 FORCE RLS。所有时间字段使用带时区时间戳，业务时间统一 UTC。文件只存对象元数据，真实文件读写由 OSS/S3/R2 Storage Adapter 负责。

新增 Repository：`TaskRepository`、`FileRepository`、`IdempotencyRepository`、`OutboxRepository`、`AuditLogRepository`、`UsageRepository`、`QuotaRepository`。所有 Repository 必须由 `withTenantContext` 创建的事务句柄构造；租户 ID 由可信上下文提供，不接受调用方覆盖。

注意：Outbox Repository 的 claim/markPublished/markFailed 是状态持久化原语，不替代 Worker 的并发领取、租约恢复、退避策略和消费者幂等实现；Quota Repository 只维护策略，不负责原子化额度预占/扣减。后续业务服务需要在同一事务内实现这些并发语义。


### 全量逻辑引用巡检

`inspectSaasIntegrity(database)` 覆盖 DB-02 至 DB-04 核心模型中的租户、用户、连接、凭证、Provider、Tool/Version/Publication、MCP Client/OAuth、Task/Attempt、File、Audit 等逻辑引用。该方法使用 `row_security=off`，必须通过受控维护连接（SUPERUSER 或 BYPASSRLS）执行；普通应用角色应明确失败，不能返回 RLS 隐藏后的假阴性结果。巡检只读并返回引用路径与孤儿数量，不自动修复数据。


## BE-02 实施记录：Web OIDC Session

迁移 `0005_user_sessions.sql` 新增平台全局表 `user_sessions`。该表不属于租户业务数据，不启用 tenant RLS，也不创建物理外键；`user_id` 通过应用层校验逻辑引用 `users.id`。每个字段均有中文 PostgreSQL COMMENT。

- 外部身份只使用 `(issuer, subject)` 唯一映射；Email 仅作为已验证邮箱快照展示，不参与匹配、自动关联或账户合并。
- 浏览器持有 256-bit 随机不透明 Session Token；数据库仅保存 SHA-256 哈希。
- Session 支持 expires_at、revoked_at 和 last_seen_at；注销通过哈希定位并即时撤销。
- 会话 Token 不写入日志，不在普通 API 响应中返回。
- OIDC Discovery / JWKS 仅用于服务端；ID Token 限定 RS256 并校验 issuer、audience、azp、nonce、exp、iat、nbf。


## BE-03 租户创建与邀请 RLS 扩展

迁移 `0006_tenant_bootstrap_invites.sql` 只增加三条最小权限策略，不创建物理外键：

- `tenants_bootstrap_insert`：创建租户时，要求 `created_by = app.current_user_id`；同时原有租户隔离策略要求新记录 id 与同事务 `app.current_tenant_id` 一致。
- `tenants_member_self_read`：在尚未选择租户时，只允许用户级上下文读取自己仍为 active 成员的租户，以支持租户列表和切换前授权校验。
- `tenant_invitations_token_lookup`：邀请接受流程在用户级事务中设置服务端计算的 SHA-256 十六进制哈希，仅能精确查询匹配的邀请；不能枚举邀请或跨租户读取列表。

租户创建必须在同一个事务内设置事务级 `app.current_user_id` 与 `app.current_tenant_id`，写入 Tenant 和首位 Owner。邀请接受分两步：用户上下文按 Token 哈希定位；租户上下文重新校验邀请并原子写入 accepted_at 与成员关系。邀请 Token 原文只在创建响应中出现一次，持久层只保存哈希。

Owner 转让、移除成员均在事务内锁定 Tenant 行，串行化并发 Owner 变更；转让同时更新原 Owner 与新 Owner，避免中间态。移除最后一个 active Owner 返回冲突，Owner 角色不得通过普通邀请授予。所有业务关联仍由应用层校验和 RLS 双重保护，无物理外键。
