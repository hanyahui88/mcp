import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar, integer, boolean, customType } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** 租户业务连接；Base URL 仅允许管理员配置，执行前必须再次进行 SSRF 校验。 */
export const businessConnections = pgTable("business_connections", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  name: varchar("name", { length: 160 }).notNull(),
  systemType: varchar("system_type", { length: 32 }).notNull(),
  environment: varchar("environment", { length: 24 }).notNull(),
  baseUrl: text("base_url").notNull(),
  authType: varchar("auth_type", { length: 32 }).notNull(),
  fallbackPolicy: varchar("fallback_policy", { length: 40 }).notNull().default("user_only"),
  timeoutMs: integer("timeout_ms").notNull().default(15000),
  configVersion: integer("config_version").notNull().default(1),
  status: varchar("status", { length: 24 }).notNull().default("active"),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("business_connections_tenant_name_env_uidx").on(t.tenantId, t.name, t.environment),
  index("business_connections_tenant_status_idx").on(t.tenantId, t.status),
  check("business_connections_system_type_check", sql`${t.systemType} in ('rest','openapi','adapter')`),
  check("business_connections_environment_check", sql`${t.environment} in ('production','staging','development')`),
  check("business_connections_fallback_check", sql`${t.fallbackPolicy} in ('user_only','user_then_tenant_shared')`),
  check("business_connections_timeout_check", sql`${t.timeoutMs} between 100 and 120000`),
  check("business_connections_config_version_check", sql`${t.configVersion} > 0`),
  check("business_connections_status_check", sql`${t.status} in ('active','disabled','unhealthy')`)
]);

/** 业务连接凭证密文；禁止保存明文 Token 或将密文返回给普通业务层。 */
export const connectionCredentials = pgTable("connection_credentials", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  connectionId: uuid("connection_id").notNull(),
  ownerUserId: uuid("owner_user_id"),
  credentialScope: varchar("credential_scope", { length: 24 }).notNull(),
  secretCiphertext: bytea("secret_ciphertext").notNull(),
  secretNonce: bytea("secret_nonce").notNull(),
  secretTag: bytea("secret_tag").notNull(),
  encryptedDek: bytea("encrypted_dek").notNull(),
  kmsKeyId: text("kms_key_id").notNull(),
  keyVersion: varchar("key_version", { length: 80 }).notNull(),
  algorithmVersion: varchar("algorithm_version", { length: 40 }).notNull(),
  status: varchar("status", { length: 32 }).notNull().default("pending_validation"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  lastValidatedAt: timestamp("last_validated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true })
}, (t) => [
  index("connection_credentials_tenant_connection_status_idx").on(t.tenantId, t.connectionId, t.status),
  uniqueIndex("connection_credentials_active_personal_uidx").on(t.tenantId, t.connectionId, t.ownerUserId).where(sql`${t.status} = 'active' and ${t.credentialScope} = 'personal'`),
  uniqueIndex("connection_credentials_active_shared_uidx").on(t.tenantId, t.connectionId).where(sql`${t.status} = 'active' and ${t.credentialScope} = 'tenant_shared'`),
  check("connection_credentials_scope_owner_check", sql`(${t.credentialScope} = 'personal' and ${t.ownerUserId} is not null) or (${t.credentialScope} = 'tenant_shared' and ${t.ownerUserId} is null)`),
  check("connection_credentials_scope_check", sql`${t.credentialScope} in ('personal','tenant_shared')`),
  check("connection_credentials_status_check", sql`${t.status} in ('pending_validation','active','invalid','expired','revoked')`)
]);

/** 用户与连接个人凭证的当前绑定；撤销记录保留用于审计。 */
export const userCredentialBindings = pgTable("user_credential_bindings", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  connectionId: uuid("connection_id").notNull(),
  userId: uuid("user_id").notNull(),
  credentialId: uuid("credential_id").notNull(),
  status: varchar("status", { length: 24 }).notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("user_credential_bindings_active_uidx").on(t.tenantId, t.connectionId, t.userId).where(sql`${t.status} = 'active'`),
  index("user_credential_bindings_tenant_user_idx").on(t.tenantId, t.userId),
  check("user_credential_bindings_status_check", sql`${t.status} in ('active','revoked')`)
]);

/** 租户模型 Provider 配置；不包含 Provider API Key。 */
export const modelProviderConfigs = pgTable("model_provider_configs", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  provider: varchar("provider", { length: 40 }).notNull(),
  displayName: varchar("display_name", { length: 120 }).notNull(),
  model: varchar("model", { length: 160 }).notNull(),
  baseUrl: text("base_url"),
  enabled: boolean("enabled").notNull().default(true),
  isDefault: boolean("is_default").notNull().default(false),
  personalFallbackPolicy: varchar("personal_fallback_policy", { length: 32 }).notNull().default("disabled"),
  timeoutMs: integer("timeout_ms").notNull().default(60000),
  maxOutputTokens: integer("max_output_tokens"),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("model_provider_configs_tenant_provider_name_uidx").on(t.tenantId, t.provider, t.displayName),
  index("model_provider_configs_tenant_enabled_idx").on(t.tenantId, t.enabled),
  uniqueIndex("model_provider_configs_default_uidx").on(t.tenantId).where(sql`${t.isDefault} = true`),
  check("model_provider_configs_fallback_check", sql`${t.personalFallbackPolicy} in ('disabled','tenant_shared_if_personal_absent')`),
  check("model_provider_configs_timeout_check", sql`${t.timeoutMs} between 1000 and 300000`),
  check("model_provider_configs_output_check", sql`${t.maxOutputTokens} is null or ${t.maxOutputTokens} > 0`)
]);

/** BYOK Provider 凭证密文；个人凭证无效时绝不静默回退租户共享凭证。 */
export const modelProviderCredentials = pgTable("model_provider_credentials", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  providerConfigId: uuid("provider_config_id").notNull(),
  ownerUserId: uuid("owner_user_id"),
  credentialScope: varchar("credential_scope", { length: 24 }).notNull(),
  secretCiphertext: bytea("secret_ciphertext").notNull(),
  secretNonce: bytea("secret_nonce").notNull(),
  secretTag: bytea("secret_tag").notNull(),
  encryptedDek: bytea("encrypted_dek").notNull(),
  kmsKeyId: text("kms_key_id").notNull(),
  keyVersion: varchar("key_version", { length: 80 }).notNull(),
  algorithmVersion: varchar("algorithm_version", { length: 40 }).notNull(),
  status: varchar("status", { length: 32 }).notNull().default("pending_validation"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  lastValidatedAt: timestamp("last_validated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true })
}, (t) => [
  index("model_provider_credentials_lookup_idx").on(t.tenantId, t.providerConfigId, t.credentialScope, t.status),
  uniqueIndex("model_provider_credentials_active_owner_uidx").on(t.tenantId, t.providerConfigId, t.ownerUserId).where(sql`${t.status} = 'active' and ${t.credentialScope} = 'personal'`),
  uniqueIndex("model_provider_credentials_active_shared_uidx").on(t.tenantId, t.providerConfigId).where(sql`${t.status} = 'active' and ${t.credentialScope} = 'tenant_shared'`),
  check("model_provider_credentials_scope_owner_check", sql`(${t.credentialScope} = 'personal' and ${t.ownerUserId} is not null) or (${t.credentialScope} = 'tenant_shared' and ${t.ownerUserId} is null)`),
  check("model_provider_credentials_status_check", sql`${t.status} in ('pending_validation','active','invalid','expired','revoked')`)
]);

/** REST/Adapter 工具定义；平台工具与租户工具通过 owner_scope 明确隔离。 */
export const tools = pgTable("tools", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerScope: varchar("owner_scope", { length: 16 }).notNull(),
  tenantId: uuid("tenant_id"),
  connectionId: uuid("connection_id"),
  namespace: varchar("namespace", { length: 100 }).notNull(),
  internalName: varchar("internal_name", { length: 160 }).notNull(),
  externalName: varchar("external_name", { length: 160 }).notNull(),
  description: text("description").notNull().default(""),
  status: varchar("status", { length: 24 }).notNull().default("draft"),
  riskLevel: varchar("risk_level", { length: 24 }).notNull().default("low"),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("tools_tenant_namespace_external_name_uidx").on(t.tenantId, t.namespace, t.externalName).where(sql`${t.ownerScope} = 'tenant'`),
  uniqueIndex("tools_platform_namespace_external_name_uidx").on(t.namespace, t.externalName).where(sql`${t.ownerScope} = 'platform'`),
  index("tools_tenant_status_idx").on(t.tenantId, t.status),
  check("tools_owner_scope_check", sql`(${t.ownerScope} = 'platform' and ${t.tenantId} is null) or (${t.ownerScope} = 'tenant' and ${t.tenantId} is not null)`),
  check("tools_status_check", sql`${t.status} in ('draft','published','disabled','deprecated')`),
  check("tools_risk_level_check", sql`${t.riskLevel} in ('low','medium','high')`)
]);

/** 工具不可变版本快照；执行配置不得包含明文凭证。 */
export const toolVersions = pgTable("tool_versions", {
  id: uuid("id").defaultRandom().primaryKey(),
  toolId: uuid("tool_id").notNull(),
  version: integer("version").notNull(),
  inputSchema: jsonb("input_schema").notNull(),
  executionConfig: jsonb("execution_config").notNull(),
  responseMapping: jsonb("response_mapping"),
  confirmationPolicy: jsonb("confirmation_policy").notNull(),
  idempotencyPolicy: jsonb("idempotency_policy").notNull(),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("tool_versions_tool_version_uidx").on(t.toolId, t.version),
  check("tool_versions_version_positive_check", sql`${t.version} > 0`)
]);

/** 工具发布历史；发布记录不可覆盖，撤销通过 revoked_at 表达。 */
export const toolPublications = pgTable("tool_publications", {
  id: uuid("id").defaultRandom().primaryKey(),
  toolId: uuid("tool_id").notNull(),
  toolVersionId: uuid("tool_version_id").notNull(),
  publishedBy: uuid("published_by").notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true })
}, (t) => [
  uniqueIndex("tool_publications_one_active_per_tool_uidx").on(t.toolId).where(sql`${t.revokedAt} is null`),
  index("tool_publications_tool_published_idx").on(t.toolId, t.publishedAt)
]);

/** 平台保留的 Tool namespace；namespace 本身公开，但只能由 Platform Admin 写入。 */
export const platformToolNamespaces = pgTable("platform_tool_namespaces", {
  /** 平台保留命名空间；最多 100 个字符；登记后不自动释放。 */
  namespace: varchar("namespace", { length: 100 }).primaryKey(),
  /** 命名空间首次保留时间；带时区时间戳；统一使用 UTC。 */
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

/** MCP OAuth 客户端元数据；实际 OAuth Token 由身份平台管理。 */
export const mcpClients = pgTable("mcp_clients", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerScope: varchar("owner_scope", { length: 16 }).notNull(),
  tenantId: uuid("tenant_id"),
  externalClientId: text("external_client_id").notNull(),
  clientName: varchar("client_name", { length: 160 }).notNull(),
  registrationType: varchar("registration_type", { length: 24 }).notNull(),
  redirectUris: jsonb("redirect_uris").notNull(),
  status: varchar("status", { length: 24 }).notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("mcp_clients_external_client_id_uidx").on(t.externalClientId),
  check("mcp_clients_owner_scope_check", sql`(${t.ownerScope} = 'platform' and ${t.tenantId} is null) or (${t.ownerScope} = 'tenant' and ${t.tenantId} is not null)`),
  check("mcp_clients_registration_type_check", sql`${t.registrationType} in ('pre_registered','dynamic')`),
  check("mcp_clients_status_check", sql`${t.status} in ('active','disabled')`)
]);

/** MCP OAuth 授权关联；仅保存 Token 撤销所需的哈希和最小元数据。 */
export const oauthAuthorizations = pgTable("oauth_authorizations", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  userId: uuid("user_id").notNull(),
  mcpClientId: uuid("mcp_client_id").notNull(),
  authorizationServerIssuer: text("authorization_server_issuer").notNull(),
  resourceAudience: text("resource_audience").notNull(),
  scopes: text("scopes").array().notNull(),
  accessTokenJtiHash: bytea("access_token_jti_hash"),
  refreshTokenFamilyId: uuid("refresh_token_family_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  index("oauth_authorizations_tenant_user_revoked_idx").on(t.tenantId, t.userId, t.revokedAt),
  index("oauth_authorizations_client_expires_idx").on(t.mcpClientId, t.expiresAt)
]);

/** 高风险工具的一次性用户确认；只保存参数摘要，不保存原始业务参数。 */
export const toolExecutionConfirmations = pgTable("tool_execution_confirmations", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  userId: uuid("user_id").notNull(),
  toolId: uuid("tool_id").notNull(),
  toolVersionId: uuid("tool_version_id").notNull(),
  argumentsSha256: varchar("arguments_sha256", { length: 64 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  index("tool_execution_confirmations_tenant_user_expiry_idx").on(t.tenantId, t.userId, t.expiresAt),
  index("tool_execution_confirmations_tool_version_expiry_idx").on(t.toolId, t.toolVersionId, t.expiresAt),
  check("tool_execution_confirmations_hash_check", sql`${t.argumentsSha256} ~ '^[0-9a-f]{64}
export const skills = pgTable("skills", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerScope: varchar("owner_scope", { length: 16 }).notNull(),
  tenantId: uuid("tenant_id"),
  name: varchar("name", { length: 160 }).notNull(),
  description: text("description").notNull().default(""),
  status: varchar("status", { length: 24 }).notNull().default("draft"),
  currentVersion: integer("current_version"),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("skills_platform_name_uidx").on(t.name).where(sql`${t.ownerScope} = 'platform'`),
  uniqueIndex("skills_tenant_name_uidx").on(t.tenantId, t.name).where(sql`${t.ownerScope} = 'tenant'`),
  index("skills_tenant_status_idx").on(t.tenantId, t.status),
  check("skills_owner_scope_check", sql`(${t.ownerScope} = 'platform' and ${t.tenantId} is null) or (${t.ownerScope} = 'tenant' and ${t.tenantId} is not null)`),
  check("skills_status_check", sql`${t.status} in ('draft','published','disabled','deprecated')`),
  check("skills_current_version_check", sql`${t.currentVersion} is null or ${t.currentVersion} > 0`)
]);

/** Skill 不可变版本快照；发布只切换 current_version。 */
export const skillVersions = pgTable("skill_versions", {
  id: uuid("id").defaultRandom().primaryKey(),
  skillId: uuid("skill_id").notNull(),
  version: integer("version").notNull(),
  content: text("content").notNull(),
  contentDigest: varchar("content_digest", { length: 64 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("skill_versions_skill_version_uidx").on(t.skillId, t.version),
  index("skill_versions_skill_created_idx").on(t.skillId, t.createdAt),
  check("skill_versions_version_check", sql`${t.version} > 0`),
  check("skill_versions_content_check", sql`length(${t.content}) > 0`)
]);
`),
  check("tool_execution_confirmations_expiry_check", sql`${t.expiresAt} > ${t.createdAt}`)
]);

/** 平台或租户 Skill 元数据；正文只保存在不可变版本中。 */
export const skills = pgTable("skills", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerScope: varchar("owner_scope", { length: 16 }).notNull(),
  tenantId: uuid("tenant_id"),
  name: varchar("name", { length: 160 }).notNull(),
  description: text("description").notNull().default(""),
  status: varchar("status", { length: 24 }).notNull().default("draft"),
  currentVersion: integer("current_version"),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("skills_platform_name_uidx").on(t.name).where(sql`${t.ownerScope} = 'platform'`),
  uniqueIndex("skills_tenant_name_uidx").on(t.tenantId, t.name).where(sql`${t.ownerScope} = 'tenant'`),
  index("skills_tenant_status_idx").on(t.tenantId, t.status),
  check("skills_owner_scope_check", sql`(${t.ownerScope} = 'platform' and ${t.tenantId} is null) or (${t.ownerScope} = 'tenant' and ${t.tenantId} is not null)`),
  check("skills_status_check", sql`${t.status} in ('draft','published','disabled','deprecated')`),
  check("skills_current_version_check", sql`${t.currentVersion} is null or ${t.currentVersion} > 0`)
]);

/** Skill 不可变版本快照；发布只切换 current_version。 */
export const skillVersions = pgTable("skill_versions", {
  id: uuid("id").defaultRandom().primaryKey(),
  skillId: uuid("skill_id").notNull(),
  version: integer("version").notNull(),
  content: text("content").notNull(),
  contentDigest: varchar("content_digest", { length: 64 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("skill_versions_skill_version_uidx").on(t.skillId, t.version),
  index("skill_versions_skill_created_idx").on(t.skillId, t.createdAt),
  check("skill_versions_version_check", sql`${t.version} > 0`),
  check("skill_versions_content_check", sql`length(${t.content}) > 0`)
]);
