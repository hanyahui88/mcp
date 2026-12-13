import { and, desc, eq, gt, isNull, ne, or } from "drizzle-orm";
import type { TenantTransaction } from "../tenant-context.js";
import { assertTenantExists, assertTenantMemberExists, assertUserExists, LogicalReferenceNotFoundError } from "../integrity.js";
import {
  businessConnections, connectionCredentials, userCredentialBindings,
  modelProviderConfigs, modelProviderCredentials, mcpClients, oauthAuthorizations, toolExecutionConfirmations, tools, toolVersions, toolPublications
} from "../schema/saas.js";

/** 业务连接凭证仓储；仅供受信任的凭证服务使用，禁止把密文字段序列化到普通 API。 */
export class ConnectionCredentialRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  async create(input: Omit<typeof connectionCredentials.$inferInsert, "tenantId">) {
    await assertTenantExists(this.tx, this.tenantId);
    const connection = await this.tx.select({ id: businessConnections.id }).from(businessConnections)
      .where(and(eq(businessConnections.id, input.connectionId), eq(businessConnections.tenantId, this.tenantId))).limit(1);
    if (!connection.length) throw new LogicalReferenceNotFoundError("connection_credentials.connection_id");
    if (input.credentialScope === "personal" && input.ownerUserId) await assertUserExists(this.tx, input.ownerUserId);
    return this.tx.insert(connectionCredentials).values({ ...input, tenantId: this.tenantId }).returning();
  }
  listForConnection(connectionId: string) {
    return this.tx.select().from(connectionCredentials).where(and(
      eq(connectionCredentials.tenantId, this.tenantId), eq(connectionCredentials.connectionId, connectionId)
    ));
  }
  getById(id: string) {
    return this.tx.select().from(connectionCredentials).where(and(
      eq(connectionCredentials.id, id), eq(connectionCredentials.tenantId, this.tenantId)
    )).limit(1);
  }
  /** 删除凭证元数据与密文；调用方必须先完成授权与审计。 */
  deleteCredential(id: string) {
    return this.tx.delete(connectionCredentials).where(and(
      eq(connectionCredentials.id, id), eq(connectionCredentials.tenantId, this.tenantId)
    )).returning({ id: connectionCredentials.id, connectionId: connectionCredentials.connectionId });
  }
  /** 验证结果只允许更新未撤销凭证，防止验证请求复活已撤销 Token。 */
  markValidated(id: string, status: "active" | "invalid") {
    return this.tx.update(connectionCredentials).set({
      status, lastValidatedAt: status === "active" ? new Date() : undefined, updatedAt: new Date()
    }).where(and(
      eq(connectionCredentials.id, id), eq(connectionCredentials.tenantId, this.tenantId),
      ne(connectionCredentials.status, "revoked")
    )).returning();
  }
  /** 最近一次个人凭证（包含 invalid/expired/revoked），用于阻止不安全的共享凭证回退。 */
  findLatestPersonal(connectionId: string, userId: string) {
    return this.tx.select().from(connectionCredentials).where(and(
      eq(connectionCredentials.tenantId, this.tenantId),
      eq(connectionCredentials.connectionId, connectionId),
      eq(connectionCredentials.credentialScope, "personal"),
      eq(connectionCredentials.ownerUserId, userId)
    )).orderBy(desc(connectionCredentials.createdAt)).limit(1);
  }

  hasActivePersonalBinding(connectionId: string, userId: string, credentialId: string) {
    return this.tx.select({ id: userCredentialBindings.id }).from(userCredentialBindings).where(and(
      eq(userCredentialBindings.tenantId, this.tenantId),
      eq(userCredentialBindings.connectionId, connectionId),
      eq(userCredentialBindings.userId, userId),
      eq(userCredentialBindings.credentialId, credentialId),
      eq(userCredentialBindings.status, "active")
    )).limit(1);
  }

  findActiveShared(connectionId: string) {
    return this.tx.select().from(connectionCredentials).where(and(
      eq(connectionCredentials.tenantId, this.tenantId),
      eq(connectionCredentials.connectionId, connectionId),
      eq(connectionCredentials.credentialScope, "tenant_shared"),
      eq(connectionCredentials.status, "active")
    )).limit(1);
  }

  /** 在单一租户事务内撤销旧凭证、切换新凭证及个人绑定；失败时整体回滚。 */
  async replaceActive(input: Omit<typeof connectionCredentials.$inferInsert, "tenantId" | "status">) {
    await assertTenantExists(this.tx, this.tenantId);
    const connection = await this.tx.select({ id: businessConnections.id }).from(businessConnections)
      .where(and(eq(businessConnections.id, input.connectionId), eq(businessConnections.tenantId, this.tenantId))).limit(1);
    if (!connection.length) throw new LogicalReferenceNotFoundError("connection_credentials.connection_id");
    if (input.credentialScope === "personal") {
      if (!input.ownerUserId) throw new LogicalReferenceNotFoundError("connection_credentials.owner_user_id");
      await assertUserExists(this.tx, input.ownerUserId);
    }
    const ownerCondition = input.credentialScope === "personal"
      ? eq(connectionCredentials.ownerUserId, input.ownerUserId!)
      : eq(connectionCredentials.credentialScope, "tenant_shared");
    await this.tx.update(connectionCredentials).set({
      status: "revoked", revokedAt: new Date(), updatedAt: new Date()
    }).where(and(
      eq(connectionCredentials.tenantId, this.tenantId),
      eq(connectionCredentials.connectionId, input.connectionId),
      eq(connectionCredentials.credentialScope, input.credentialScope),
      ownerCondition,
      eq(connectionCredentials.status, "active")
    ));
    const [created] = await this.tx.insert(connectionCredentials).values({
      ...input, tenantId: this.tenantId, status: "active", lastValidatedAt: new Date()
    }).returning();
    if (input.credentialScope === "personal" && input.ownerUserId && created) {
      await this.tx.update(userCredentialBindings).set({ status: "revoked", updatedAt: new Date() })
        .where(and(
          eq(userCredentialBindings.tenantId, this.tenantId),
          eq(userCredentialBindings.connectionId, input.connectionId),
          eq(userCredentialBindings.userId, input.ownerUserId),
          eq(userCredentialBindings.status, "active")
        ));
      await this.tx.insert(userCredentialBindings).values({
        tenantId: this.tenantId, connectionId: input.connectionId,
        userId: input.ownerUserId, credentialId: created.id, status: "active"
      });
    }
    return created;
  }

  updateKeyEnvelope(id: string, input: { encryptedDek: Buffer; kmsKeyId: string; keyVersion: string }) {
    return this.tx.update(connectionCredentials).set({
      encryptedDek: input.encryptedDek, kmsKeyId: input.kmsKeyId,
      keyVersion: input.keyVersion, updatedAt: new Date()
    }).where(and(
      eq(connectionCredentials.id, id), eq(connectionCredentials.tenantId, this.tenantId),
      eq(connectionCredentials.status, "active")
    )).returning();
  }

  async revokeCredential(id: string) {
    const [credential] = await this.tx.select().from(connectionCredentials).where(and(
      eq(connectionCredentials.id, id), eq(connectionCredentials.tenantId, this.tenantId)
    )).limit(1);
    if (!credential) return null;
    const [revoked] = await this.tx.update(connectionCredentials).set({
      status: "revoked", revokedAt: new Date(), updatedAt: new Date()
    }).where(and(
      eq(connectionCredentials.id, id), eq(connectionCredentials.tenantId, this.tenantId),
      eq(connectionCredentials.status, "active")
    )).returning();
    await this.tx.update(userCredentialBindings).set({ status: "revoked", updatedAt: new Date() })
      .where(and(
        eq(userCredentialBindings.tenantId, this.tenantId),
        eq(userCredentialBindings.credentialId, id),
        eq(userCredentialBindings.status, "active")
      ));
    return revoked ?? credential;
  }

  async bindPersonalCredential(input: Omit<typeof userCredentialBindings.$inferInsert, "tenantId">) {
    await assertUserExists(this.tx, input.userId);
    const credential = await this.tx.select().from(connectionCredentials).where(and(
      eq(connectionCredentials.id, input.credentialId), eq(connectionCredentials.tenantId, this.tenantId),
      eq(connectionCredentials.connectionId, input.connectionId), eq(connectionCredentials.credentialScope, "personal"),
      eq(connectionCredentials.ownerUserId, input.userId), eq(connectionCredentials.status, "active")
    )).limit(1);
    if (!credential.length) throw new LogicalReferenceNotFoundError("user_credential_bindings.credential_id");
    return this.tx.insert(userCredentialBindings).values({ ...input, tenantId: this.tenantId }).returning();
  }
}

/** 模型 Provider 仓储；Base URL 由可信配置提供，凭证密文只对受信任凭证服务开放。 */
export class ModelProviderRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  async createConfig(input: Omit<typeof modelProviderConfigs.$inferInsert, "tenantId">) {
    await assertTenantExists(this.tx, this.tenantId);
    await assertUserExists(this.tx, input.createdBy);
    return this.tx.insert(modelProviderConfigs).values({ ...input, tenantId: this.tenantId }).returning();
  }
  listConfigs() {
    return this.tx.select().from(modelProviderConfigs).where(eq(modelProviderConfigs.tenantId, this.tenantId));
  }
  getConfig(id: string) {
    return this.tx.select().from(modelProviderConfigs).where(and(
      eq(modelProviderConfigs.id, id), eq(modelProviderConfigs.tenantId, this.tenantId)
    )).limit(1);
  }
  /** 行锁串行化同一 Provider 配置的并发更新，避免默认配置互相覆盖。 */
  async updateConfig(
    id: string,
    input: Partial<Omit<typeof modelProviderConfigs.$inferInsert, "id" | "tenantId" | "createdAt" | "createdBy">>
  ) {
    const [existing] = await this.tx.select({ id: modelProviderConfigs.id }).from(modelProviderConfigs)
      .where(and(eq(modelProviderConfigs.id, id), eq(modelProviderConfigs.tenantId, this.tenantId)))
      .for("update").limit(1);
    if (!existing) return [];
    return this.tx.update(modelProviderConfigs)
      .set({ ...input, updatedAt: new Date() })
      .where(and(eq(modelProviderConfigs.id, id), eq(modelProviderConfigs.tenantId, this.tenantId)))
      .returning();
  }
  /** 切换默认 Provider 前清除同一租户的旧默认值，满足唯一默认约束。 */
  clearDefaultConfig(exceptId?: string) {
    const conditions = [eq(modelProviderConfigs.tenantId, this.tenantId), eq(modelProviderConfigs.isDefault, true)];
    if (exceptId) conditions.push(ne(modelProviderConfigs.id, exceptId));
    return this.tx.update(modelProviderConfigs).set({ isDefault: false, updatedAt: new Date() })
      .where(and(...conditions));
  }
  async createCredential(input: Omit<typeof modelProviderCredentials.$inferInsert, "tenantId">) {
    const config = await this.tx.select({ id: modelProviderConfigs.id }).from(modelProviderConfigs).where(and(
      eq(modelProviderConfigs.id, input.providerConfigId), eq(modelProviderConfigs.tenantId, this.tenantId)
    )).limit(1);
    if (!config.length) throw new LogicalReferenceNotFoundError("model_provider_credentials.provider_config_id");
    if (input.credentialScope === "personal" && input.ownerUserId) await assertUserExists(this.tx, input.ownerUserId);
    return this.tx.insert(modelProviderCredentials).values({ ...input, tenantId: this.tenantId }).returning();
  }
  listCredentials(providerConfigId: string) {
    return this.tx.select().from(modelProviderCredentials).where(and(
      eq(modelProviderCredentials.tenantId, this.tenantId),
      eq(modelProviderCredentials.providerConfigId, providerConfigId)
    ));
  }
  /** 按凭证 ID 查找当前租户记录；用于撤销时避免信任请求体中的配置 ID。 */
  findCredentialById(id: string) {
    return this.tx.select().from(modelProviderCredentials).where(and(
      eq(modelProviderCredentials.tenantId, this.tenantId),
      eq(modelProviderCredentials.id, id)
    )).limit(1);
  }
  findLatestPersonalCredential(providerConfigId: string, userId: string) {
    return this.tx.select().from(modelProviderCredentials).where(and(
      eq(modelProviderCredentials.tenantId, this.tenantId),
      eq(modelProviderCredentials.providerConfigId, providerConfigId),
      eq(modelProviderCredentials.credentialScope, "personal"),
      eq(modelProviderCredentials.ownerUserId, userId)
    )).orderBy(desc(modelProviderCredentials.createdAt)).limit(1);
  }
  findActiveSharedCredential(providerConfigId: string) {
    return this.tx.select().from(modelProviderCredentials).where(and(
      eq(modelProviderCredentials.tenantId, this.tenantId),
      eq(modelProviderCredentials.providerConfigId, providerConfigId),
      eq(modelProviderCredentials.credentialScope, "tenant_shared"),
      eq(modelProviderCredentials.status, "active")
    )).limit(1);
  }
  async replaceActiveCredential(input: Omit<typeof modelProviderCredentials.$inferInsert, "tenantId" | "status">) {
    const config = await this.tx.select({ id: modelProviderConfigs.id }).from(modelProviderConfigs).where(and(
      eq(modelProviderConfigs.id, input.providerConfigId), eq(modelProviderConfigs.tenantId, this.tenantId)
    )).limit(1);
    if (!config.length) throw new LogicalReferenceNotFoundError("model_provider_credentials.provider_config_id");
    if (input.credentialScope === "personal") {
      if (!input.ownerUserId) throw new LogicalReferenceNotFoundError("model_provider_credentials.owner_user_id");
      await assertUserExists(this.tx, input.ownerUserId);
    }
    const ownerCondition = input.credentialScope === "personal"
      ? eq(modelProviderCredentials.ownerUserId, input.ownerUserId!)
      : eq(modelProviderCredentials.credentialScope, "tenant_shared");
    await this.tx.update(modelProviderCredentials).set({
      status: "revoked", revokedAt: new Date(), updatedAt: new Date()
    }).where(and(
      eq(modelProviderCredentials.tenantId, this.tenantId),
      eq(modelProviderCredentials.providerConfigId, input.providerConfigId),
      eq(modelProviderCredentials.credentialScope, input.credentialScope),
      ownerCondition,
      eq(modelProviderCredentials.status, "active")
    ));
    const [created] = await this.tx.insert(modelProviderCredentials).values({
      ...input, tenantId: this.tenantId, status: "active", lastValidatedAt: new Date()
    }).returning();
    return created;
  }
  updateProviderKeyEnvelope(id: string, input: { encryptedDek: Buffer; kmsKeyId: string; keyVersion: string }) {
    return this.tx.update(modelProviderCredentials).set({
      encryptedDek: input.encryptedDek, kmsKeyId: input.kmsKeyId,
      keyVersion: input.keyVersion, updatedAt: new Date()
    }).where(and(
      eq(modelProviderCredentials.id, id), eq(modelProviderCredentials.tenantId, this.tenantId),
      eq(modelProviderCredentials.status, "active")
    )).returning();
  }
  async revokeProviderCredential(id: string) {
    const [credential] = await this.tx.select().from(modelProviderCredentials).where(and(
      eq(modelProviderCredentials.id, id), eq(modelProviderCredentials.tenantId, this.tenantId)
    )).limit(1);
    if (!credential) return null;
    const [revoked] = await this.tx.update(modelProviderCredentials).set({
      status: "revoked", revokedAt: new Date(), updatedAt: new Date()
    }).where(and(
      eq(modelProviderCredentials.id, id), eq(modelProviderCredentials.tenantId, this.tenantId),
      eq(modelProviderCredentials.status, "active")
    )).returning();
    return revoked ?? credential;
  }
  setCredentialStatus(id: string, status: "pending_validation" | "active" | "invalid" | "expired" | "revoked") {
    return this.tx.update(modelProviderCredentials).set({
      status, revokedAt: status === "revoked" ? new Date() : null, updatedAt: new Date()
    }).where(and(eq(modelProviderCredentials.id, id), eq(modelProviderCredentials.tenantId, this.tenantId))).returning();
  }
  /** 验证结果不得把已撤销的 BYOK Key 重新置为 active。 */
  markValidated(id: string, status: "active" | "invalid") {
    return this.tx.update(modelProviderCredentials).set({ status, updatedAt: new Date() }).where(and(
      eq(modelProviderCredentials.id, id), eq(modelProviderCredentials.tenantId, this.tenantId),
      ne(modelProviderCredentials.status, "revoked")
    )).returning();
  }
}

/** MCP OAuth 元数据仓储；实际 OAuth 授权码、访问令牌和刷新令牌由成熟身份平台管理。 */
/** 高风险工具一次性确认仓储；确认凭证按租户、用户、工具版本和参数摘要原子消费。 */
export class ToolExecutionConfirmationRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}

  async create(input: {
    userId: string;
    toolId: string;
    toolVersionId: string;
    argumentsSha256: string;
    expiresAt: Date;
  }) {
    await assertTenantExists(this.tx, this.tenantId);
    await assertTenantMemberExists(this.tx, input.userId);
    const [publishedVersion] = await this.tx.select({ versionId: toolVersions.id })
      .from(tools)
      .innerJoin(toolPublications, and(
        eq(toolPublications.toolId, tools.id),
        isNull(toolPublications.revokedAt)
      ))
      .innerJoin(toolVersions, and(
        eq(toolVersions.id, toolPublications.toolVersionId),
        eq(toolVersions.toolId, tools.id)
      ))
      .where(and(
        eq(tools.id, input.toolId),
        eq(tools.status, "published"),
        eq(toolVersions.id, input.toolVersionId),
        or(
          eq(tools.ownerScope, "platform"),
          and(eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId))
        )
      )).limit(1);
    if (!publishedVersion) throw new LogicalReferenceNotFoundError("tool_execution_confirmations.tool_version_id");
    return this.tx.insert(toolExecutionConfirmations).values({
      ...input,
      tenantId: this.tenantId
    }).returning();
  }

  /** UPDATE ... RETURNING 保证同一确认凭证最多被一个执行请求成功消费。 */
  consume(input: {
    id: string;
    userId: string;
    toolId: string;
    toolVersionId: string;
    argumentsSha256: string;
  }) {
    const now = new Date();
    return this.tx.update(toolExecutionConfirmations).set({ consumedAt: now })
      .where(and(
        eq(toolExecutionConfirmations.id, input.id),
        eq(toolExecutionConfirmations.tenantId, this.tenantId),
        eq(toolExecutionConfirmations.userId, input.userId),
        eq(toolExecutionConfirmations.toolId, input.toolId),
        eq(toolExecutionConfirmations.toolVersionId, input.toolVersionId),
        eq(toolExecutionConfirmations.argumentsSha256, input.argumentsSha256),
        isNull(toolExecutionConfirmations.consumedAt),
        gt(toolExecutionConfirmations.expiresAt, now)
      )).returning({ id: toolExecutionConfirmations.id });
  }
}


export class McpAuthorizationRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}
  async createTenantClient(input: Omit<typeof mcpClients.$inferInsert, "tenantId" | "ownerScope">) {
    await assertTenantExists(this.tx, this.tenantId);
    return this.tx.insert(mcpClients).values({ ...input, ownerScope: "tenant", tenantId: this.tenantId }).returning();
  }
  listVisibleClients() {
    return this.tx.select().from(mcpClients).where(or(
      eq(mcpClients.ownerScope, "platform"),
      and(eq(mcpClients.ownerScope, "tenant"), eq(mcpClients.tenantId, this.tenantId))
    ));
  }
  async createAuthorization(input: Omit<typeof oauthAuthorizations.$inferInsert, "tenantId">) {
    await assertTenantExists(this.tx, this.tenantId);
    await assertUserExists(this.tx, input.userId);
    const client = await this.tx.select({ id: mcpClients.id }).from(mcpClients).where(and(
      eq(mcpClients.id, input.mcpClientId),
      or(eq(mcpClients.ownerScope, "platform"), and(eq(mcpClients.ownerScope, "tenant"), eq(mcpClients.tenantId, this.tenantId)))
    )).limit(1);
    if (!client.length) throw new LogicalReferenceNotFoundError("oauth_authorizations.mcp_client_id");
    return this.tx.insert(oauthAuthorizations).values({ ...input, tenantId: this.tenantId }).returning();
  }
  listAuthorizations(userId?: string, limit = 100) {
    return this.tx.select({
      id: oauthAuthorizations.id,
      userId: oauthAuthorizations.userId,
      mcpClientId: oauthAuthorizations.mcpClientId,
      clientName: mcpClients.clientName,
      externalClientId: mcpClients.externalClientId,
      clientStatus: mcpClients.status,
      authorizationServerIssuer: oauthAuthorizations.authorizationServerIssuer,
      resourceAudience: oauthAuthorizations.resourceAudience,
      scopes: oauthAuthorizations.scopes,
      expiresAt: oauthAuthorizations.expiresAt,
      revokedAt: oauthAuthorizations.revokedAt,
      createdAt: oauthAuthorizations.createdAt
    }).from(oauthAuthorizations).leftJoin(
      mcpClients, eq(mcpClients.id, oauthAuthorizations.mcpClientId)
    ).where(and(
      eq(oauthAuthorizations.tenantId, this.tenantId),
      ...(userId ? [eq(oauthAuthorizations.userId, userId)] : [])
    )).orderBy(desc(oauthAuthorizations.createdAt)).limit(Math.min(Math.max(limit, 1), 200));
  }

  getAuthorization(id: string) {
    return this.tx.select({
      id: oauthAuthorizations.id,
      userId: oauthAuthorizations.userId,
      mcpClientId: oauthAuthorizations.mcpClientId,
      clientName: mcpClients.clientName,
      externalClientId: mcpClients.externalClientId,
      clientStatus: mcpClients.status,
      scopes: oauthAuthorizations.scopes,
      expiresAt: oauthAuthorizations.expiresAt,
      revokedAt: oauthAuthorizations.revokedAt,
      createdAt: oauthAuthorizations.createdAt
    }).from(oauthAuthorizations).leftJoin(
      mcpClients, eq(mcpClients.id, oauthAuthorizations.mcpClientId)
    ).where(and(
      eq(oauthAuthorizations.id, id),
      eq(oauthAuthorizations.tenantId, this.tenantId)
    )).limit(1);
  }

  revokeAuthorization(id: string) {
    return this.tx.update(oauthAuthorizations).set({ revokedAt: new Date() })
      .where(and(
        eq(oauthAuthorizations.id, id),
        eq(oauthAuthorizations.tenantId, this.tenantId),
        isNull(oauthAuthorizations.revokedAt)
      )).returning();
  }

  /** 复核 MCP 授权是否仍有效；同时检查客户端状态，撤销/禁用立即生效。 */
  async findActiveAuthorization(id: string, userId: string) {
    const [record] = await this.tx.select({
      id: oauthAuthorizations.id,
      scopes: oauthAuthorizations.scopes,
      expiresAt: oauthAuthorizations.expiresAt,
      revokedAt: oauthAuthorizations.revokedAt
    }).from(oauthAuthorizations).innerJoin(
      mcpClients, eq(mcpClients.id, oauthAuthorizations.mcpClientId)
    ).where(and(
      eq(oauthAuthorizations.id, id),
      eq(oauthAuthorizations.tenantId, this.tenantId),
      eq(oauthAuthorizations.userId, userId),
      eq(mcpClients.status, "active"),
      isNull(oauthAuthorizations.revokedAt),
      gt(oauthAuthorizations.expiresAt, new Date())
    )).limit(1);
    return record ?? null;
  }
}
