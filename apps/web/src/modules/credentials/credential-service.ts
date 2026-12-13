import { randomUUID } from "node:crypto";
import { assertTenantContextActive, type TenantContext } from "@mcp/core";
import {
  AuditLogRepository, BusinessConnectionRepository, ConnectionCredentialRepository,
  type Database, type TenantRepository, withTenantContext
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import { TenantAccessError, TenantService } from "../tenant/tenant-service";
import { tenantActionAllowed } from "../authorization/policy";
import { chooseCredential, CredentialResolutionError } from "./credential-resolver";
import { buildCredentialAuthContext } from "./connector-credential-validator";
import type { ConnectorAuthContext } from "@mcp/core";
import {
  decryptCredential, encryptCredential, rewrapCredentialDataKey, type CredentialKeyContext,
  type KeyEncryptionPort
} from "./credential-crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SECRET_BYTES = 64 * 1024;

export type CredentialScope = "personal" | "tenant_shared";

/** 解密所需的凭证字段子集；密文只在受信任服务端模块内流转。 */
interface SelectedCredential {
  readonly connection: { readonly fallbackPolicy: string };
  readonly credential: {
    readonly tenantId: string;
    readonly connectionId: string;
    readonly id: string;
    readonly credentialScope: string;
    readonly ownerUserId: string | null;
    readonly secretCiphertext: Buffer;
    readonly secretNonce: Buffer;
    readonly secretTag: Buffer;
    readonly encryptedDek: Buffer;
    readonly kmsKeyId: string;
    readonly keyVersion: string;
    readonly algorithmVersion: string;
  };
}

export interface CredentialValidationPort {
  /** 必须通过 SEC-01 Connector 执行无副作用认证探测；不得记录或回显 secret。 */
  validate(input: {
    context: TenantContext;
    baseUrl: string;
    authType: string;
    timeoutMs: number;
    secret: Buffer;
  }): Promise<{ valid: boolean; statusCode?: number }>;
}

export class CredentialServiceError extends TenantAccessError {
  constructor(code: string, status: number) {
    super(code, status);
    this.name = "CredentialServiceError";
  }
}

function fail(code: string, status: number): never {
  throw new CredentialServiceError(code, status);
}

function keyContext(input: {
  tenantId: string; connectionId: string; credentialId: string;
  credentialScope: CredentialScope; ownerUserId: string | null;
}): CredentialKeyContext {
  return input;
}

/** 凭证应用服务；密文只在受信任服务端 Repository/Resolver 内部流转。 */
export class CredentialService {
  private readonly tenantService: TenantService;

  constructor(
    private readonly database: Database,
    tenants: TenantRepository,
    private readonly keyEncryption: KeyEncryptionPort,
    private readonly validator: CredentialValidationPort
  ) {
    this.tenantService = new TenantService(tenants);
  }

  private async authorize(session: PlatformSession, tenantId: string, requestId: string, manageShared = false) {
    const result = await this.tenantService.authorize(session, tenantId, requestId);
    if (manageShared && !tenantActionAllowed(result.actor.role, "credential.manage_shared")) {
      fail("AUTHORIZATION_DENIED", 403);
    }
    return result;
  }

  private repository<T>(tenantId: string, callback: (
    credentials: ConnectionCredentialRepository,
    connections: BusinessConnectionRepository,
    audit: AuditLogRepository
  ) => Promise<T>): Promise<T> {
    return withTenantContext(this.database, tenantId, (tx) => callback(
      new ConnectionCredentialRepository(tx, tenantId),
      new BusinessConnectionRepository(tx, tenantId),
      new AuditLogRepository(tx, tenantId)
    ));
  }

  /**
   * 先验证新凭证，再在一个 PostgreSQL 事务中原子切换当前凭证与个人绑定。
   * 验证失败不会触碰旧凭证；明文只短暂存在于 Buffer 并在 finally 中清零。
   */
  async setCredential(
    session: PlatformSession,
    tenantId: string,
    connectionId: string,
    input: { scope: CredentialScope; secret: string; expiresAt?: string },
    requestId: string
  ) {
    if (!UUID.test(connectionId) || !input || !["personal", "tenant_shared"].includes(input.scope) ||
        typeof input.secret !== "string" || !input.secret.length ||
        Buffer.byteLength(input.secret, "utf8") > MAX_SECRET_BYTES) fail("VALIDATION_FAILED", 400);
    const { actor, context } = await this.authorize(session, tenantId, requestId, input.scope === "tenant_shared");
    const expiresAt = input.expiresAt === undefined ? null : new Date(input.expiresAt);
    if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now())) {
      fail("VALIDATION_FAILED", 400);
    }
    const [connection] = await this.repository(tenantId, async (_credentials, connections) => connections.getById(connectionId));
    if (!connection) fail("CONNECTION_NOT_FOUND", 404);
    if (connection.status !== "active") fail("CONNECTION_DISABLED", 409);

    const credentialId = randomUUID();
    const ownerUserId = input.scope === "personal" ? actor.userId : null;
    const credentialContext = keyContext({
      tenantId, connectionId, credentialId, credentialScope: input.scope, ownerUserId
    });
    const secret = Buffer.from(input.secret, "utf8");
    try {
      const validation = await this.validator.validate({
        context, baseUrl: connection.baseUrl, authType: connection.authType,
        timeoutMs: connection.timeoutMs, secret
      });
      if (!validation.valid) {
        await this.writeAudit(tenantId, actor.userId, requestId, "credential.validation_failed", connectionId, "failure",
          validation.statusCode ? { upstreamStatus: validation.statusCode } : {});
        fail("CREDENTIAL_VALIDATION_FAILED", 422);
      }
      const encrypted = await encryptCredential(secret, credentialContext, this.keyEncryption);
      const [created] = await this.repository(tenantId, async (credentials, _connections, audit) => {
        const record = await credentials.replaceActive({
          id: credentialId, connectionId, ownerUserId, credentialScope: input.scope,
          secretCiphertext: encrypted.secretCiphertext, secretNonce: encrypted.secretNonce,
          secretTag: encrypted.secretTag, encryptedDek: encrypted.encryptedDek,
          kmsKeyId: encrypted.kmsKeyId, keyVersion: encrypted.keyVersion,
          algorithmVersion: encrypted.algorithmVersion, expiresAt
        });
        await audit.append({
          actorType: "user", actorUserId: actor.userId, action: "credential.replaced",
          resourceType: "connection_credential", resourceId: record?.id ?? null,
          outcome: "success", requestId,
          metadata: { connectionId, scope: input.scope, keyVersion: encrypted.keyVersion }
        });
        return [record];
      });
      if (!created) fail("CREDENTIAL_SAVE_FAILED", 500);
      return { credentialId: created.id, scope: input.scope, status: "active" as const, expiresAt };
    } catch (error) {
      if (error instanceof CredentialServiceError) throw error;
      // 不将 KMS/数据库/上游异常内容透传给 API。
      fail("CREDENTIAL_OPERATION_FAILED", 503);
    } finally {
      secret.fill(0);
    }
  }

  async revokeCredential(
    session: PlatformSession, tenantId: string, connectionId: string, credentialId: string, requestId: string
  ) {
    if (!UUID.test(connectionId) || !UUID.test(credentialId)) fail("VALIDATION_FAILED", 400);
    const { actor } = await this.authorize(session, tenantId, requestId);
    const result = await this.repository(tenantId, async (credentials, _connections, audit) => {
      const target = (await credentials.listForConnection(connectionId)).find((item) => item.id === credentialId);
      if (!target) return null;
      if ((target.credentialScope === "tenant_shared" || target.ownerUserId !== actor.userId) &&
          !tenantActionAllowed(actor.role, "credential.manage_shared")) fail("AUTHORIZATION_DENIED", 403);
      const revoked = await credentials.revokeCredential(credentialId);
      await audit.append({
        actorType: "user", actorUserId: actor.userId, action: "credential.revoked",
        resourceType: "connection_credential", resourceId: credentialId,
        outcome: "success", requestId, metadata: { connectionId, scope: target.credentialScope }
      });
      return revoked;
    });
    if (!result) fail("CREDENTIAL_NOT_FOUND", 404);
    return { credentialId, status: "revoked" as const };
  }

  /** 脱敏凭证列表：绝不返回密文、明文或可逆指纹；Member 仅可见共享凭证与本人个人凭证。 */
  async listCredentials(session: PlatformSession, tenantId: string, connectionId: string, requestId: string) {
    if (!UUID.test(connectionId)) fail("VALIDATION_FAILED", 400);
    const { actor } = await this.authorize(session, tenantId, requestId);
    const result = await this.repository(tenantId, async (credentials, connections) => {
      const [connection] = await connections.getById(connectionId);
      if (!connection) fail("CONNECTION_NOT_FOUND", 404);
      const records = await credentials.listForConnection(connectionId);
      const isManager = tenantActionAllowed(actor.role, "credential.manage_shared");
      return records
        .filter((record) => isManager || record.credentialScope === "tenant_shared" ||
          record.ownerUserId === actor.userId)
        .map((record) => ({
          credentialId: record.id,
          scope: record.credentialScope,
          status: record.status,
          ownerUserId: isManager ? record.ownerUserId : null,
          expiresAt: record.expiresAt,
          lastValidatedAt: record.lastValidatedAt,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          revokedAt: record.revokedAt
        }));
    });
    return { items: result };
  }

  /** 按凭证定位所属连接，并复用列表相同的可见性规则。 */
  async locateCredential(session: PlatformSession, tenantId: string, credentialId: string, requestId: string) {
    if (!UUID.test(credentialId)) fail("VALIDATION_FAILED", 400);
    const { actor } = await this.authorize(session, tenantId, requestId);
    const record = await this.repository(tenantId, async (credentials) => {
      const [row] = await credentials.getById(credentialId);
      return row ?? null;
    });
    if (!record) fail("CREDENTIAL_NOT_FOUND", 404);
    if (record.credentialScope !== "tenant_shared" && record.ownerUserId !== actor.userId &&
        !tenantActionAllowed(actor.role, "credential.manage_shared")) {
      fail("CREDENTIAL_NOT_FOUND", 404);
    }
    return { connectionId: record.connectionId, scope: record.credentialScope };
  }

  /** 验证已有凭证；验证失败只更新状态，不删除密文，也不回退其他凭证。 */
  async validateCredential(
    session: PlatformSession, tenantId: string, credentialId: string, requestId: string
  ) {
    if (!UUID.test(credentialId)) fail("VALIDATION_FAILED", 400);
    const { actor, context } = await this.authorize(session, tenantId, requestId);
    const target = await this.repository(tenantId, async (credentials, connections) => {
      const [record] = await credentials.getById(credentialId);
      if (!record) fail("CREDENTIAL_NOT_FOUND", 404);
      const [connection] = await connections.getById(record.connectionId);
      if (!connection) fail("CONNECTION_NOT_FOUND", 404);
      return { record, connection };
    });
    if (target.record.credentialScope === "tenant_shared" ||
        target.record.ownerUserId !== actor.userId) {
      if (!tenantActionAllowed(actor.role, "credential.manage_shared")) fail("AUTHORIZATION_DENIED", 403);
    }
    if (target.record.status === "revoked") fail("CREDENTIAL_REVOKED", 409);
    if (target.connection.status !== "active") fail("CONNECTION_DISABLED", 409);
    let validation: { valid: boolean; statusCode?: number };
    try {
      validation = await this.decryptCredentialForCallback(
        { connection: target.connection, credential: target.record as SelectedCredential["credential"] },
        (secret) => this.validator.validate({
          context,
          baseUrl: target.connection.baseUrl, authType: target.connection.authType,
          timeoutMs: target.connection.timeoutMs, secret
        })
      );
    } catch (error) {
      if (error instanceof CredentialResolutionError) fail(error.code, 503);
      throw error;
    }
    await this.repository(tenantId, async (credentials, _connections, audit) => {
      await credentials.markValidated(credentialId, validation.valid ? "active" : "invalid");
      await audit.append({
        actorType: "user", actorUserId: actor.userId, action: "credential.validated",
        resourceType: "connection_credential", resourceId: credentialId,
        outcome: validation.valid ? "success" : "failure", requestId,
        metadata: { connectionId: target.connection.id,
          ...(validation.statusCode ? { upstreamStatus: validation.statusCode } : {}) }
      });
    });
    return {
      credentialId, status: validation.valid ? "active" as const : "invalid" as const,
      statusCode: validation.statusCode ?? null
    };
  }

  /** 替换凭证沿用 setCredential 的验证 + 原子切换；scope 不可通过替换变更。 */
  async replaceCredential(
    session: PlatformSession, tenantId: string, credentialId: string,
    input: unknown, requestId: string
  ) {
    if (!UUID.test(credentialId)) fail("VALIDATION_FAILED", 400);
    const { actor } = await this.authorize(session, tenantId, requestId);
    const record = await this.repository(tenantId, async (credentials) => {
      const [row] = await credentials.getById(credentialId);
      return row ?? null;
    });
    if (!record) fail("CREDENTIAL_NOT_FOUND", 404);
    if (record.credentialScope === "personal" && record.ownerUserId !== actor.userId) {
      fail("AUTHORIZATION_DENIED", 403);
    }
    if (record.credentialScope === "tenant_shared" || record.ownerUserId !== actor.userId) {
      if (!tenantActionAllowed(actor.role, "credential.manage_shared")) fail("AUTHORIZATION_DENIED", 403);
    }
    const value = input && typeof input === "object" && !Array.isArray(input)
      ? input as Record<string, unknown> : {};
    if (typeof value.secret !== "string" ||
        (value.expiresAt !== undefined && typeof value.expiresAt !== "string")) {
      fail("VALIDATION_FAILED", 400);
    }
    return this.setCredential(session, tenantId, record.connectionId, {
      scope: record.credentialScope as CredentialScope,
      secret: value.secret,
      ...(value.expiresAt === undefined ? {} : { expiresAt: value.expiresAt })
    }, requestId);
  }

  /** 删除凭证元数据与密文；撤销历史仍保留在审计日志。 */
  async deleteCredential(session: PlatformSession, tenantId: string, credentialId: string, requestId: string) {
    if (!UUID.test(credentialId)) fail("VALIDATION_FAILED", 400);
    const { actor } = await this.authorize(session, tenantId, requestId);
    const deleted = await this.repository(tenantId, async (credentials, _connections, audit) => {
      const [record] = await credentials.getById(credentialId);
      if (!record) return null;
      if (record.credentialScope === "tenant_shared" || record.ownerUserId !== actor.userId) {
        if (!tenantActionAllowed(actor.role, "credential.manage_shared")) fail("AUTHORIZATION_DENIED", 403);
      }
      await credentials.deleteCredential(credentialId);
      await audit.append({
        actorType: "user", actorUserId: actor.userId, action: "credential.deleted",
        resourceType: "connection_credential", resourceId: credentialId,
        outcome: "success", requestId,
        metadata: { connectionId: record.connectionId, scope: record.credentialScope }
      });
      return record;
    });
    if (!deleted) fail("CREDENTIAL_NOT_FOUND", 404);
    return { credentialId, deleted: true as const };
  }

  /** 只轮换 DEK 的 KMS 包装，不重写凭证密文正文；旧密钥仍需在 KMS 中保留到迁移完成。 */
  async rotateCredentialKey(
    session: PlatformSession, tenantId: string, connectionId: string, credentialId: string,
    nextKeyEncryption: KeyEncryptionPort, requestId: string
  ) {
    if (!UUID.test(connectionId) || !UUID.test(credentialId)) fail("VALIDATION_FAILED", 400);
    const { actor } = await this.authorize(session, tenantId, requestId, true);
    const target = await this.repository(tenantId, async (credentials) =>
      (await credentials.listForConnection(connectionId)).find((item) => item.id === credentialId && item.status === "active"));
    if (!target) fail("CREDENTIAL_NOT_FOUND", 404);
    const context = keyContext({
      tenantId, connectionId, credentialId, credentialScope: target.credentialScope as CredentialScope,
      ownerUserId: target.ownerUserId
    });
    const wrapped = await rewrapCredentialDataKey(
      target.encryptedDek, target.kmsKeyId, target.keyVersion, context,
      this.keyEncryption, nextKeyEncryption
    );
    const [updated] = await this.repository(tenantId, async (credentials, _connections, audit) => {
      const [record] = await credentials.updateKeyEnvelope(credentialId, wrapped);
      if (record) await audit.append({
        actorType: "user", actorUserId: actor.userId, action: "credential.key_rotated",
        resourceType: "connection_credential", resourceId: credentialId,
        outcome: "success", requestId,
        metadata: { connectionId, oldKeyVersion: target.keyVersion, newKeyVersion: wrapped.keyVersion }
      });
      return [record];
    });
    if (!updated) fail("CREDENTIAL_ROTATION_CONFLICT", 409);
    return { credentialId, keyVersion: updated.keyVersion, status: "active" as const };
  }

  /**
   * user_first：只在个人凭证记录完全不存在时才允许共享回退。
   * invalid/expired/revoked/pending/decryption/KMS 错误均 fail-closed，不回退。
   * 明文仅通过回调提供，并在回调结束后清零。
   */
  async withResolvedCredential<T>(
    session: PlatformSession, tenantId: string, connectionId: string,
    callback: (secret: Buffer, metadata: { credentialId: string; scope: CredentialScope }) => Promise<T>,
    requestId: string
  ): Promise<T> {
    const { actor } = await this.authorize(session, tenantId, requestId);
    const selected = await this.resolveCredentialRecord(tenantId, actor.userId, connectionId);
    return this.decryptCredentialForCallback(selected, callback);
  }

  /**
   * 统一工具执行使用的凭证解析入口。
   *
   * 调用方（ToolExecutionService）必须在调用前复核租户成员关系；本方法只依据
   * 可信 TenantContext 中的 tenantId/userId 选择凭证，并把认证 Header 限制在
   * 回调期间，避免明文进入 Tool 参数、模型上下文或审计日志。
   */
  async withResolvedCredentialForContext<T>(
    context: TenantContext,
    connectionId: string,
    authType: string,
    callback: (auth: ConnectorAuthContext, metadata: { credentialId: string; scope: CredentialScope }) => Promise<T>
  ): Promise<T> {
    if (!UUID.test(connectionId)) fail("VALIDATION_FAILED", 400);
    assertTenantContextActive(context);
    let selected: SelectedCredential;
    try {
      selected = await this.resolveCredentialRecord(context.tenantId, context.userId, connectionId);
    } catch (error) {
      if (error instanceof CredentialServiceError) throw new CredentialResolutionError(error.code);
      throw error;
    }
    return this.decryptCredentialForCallback(selected, async (secret, metadata) => {
      let auth: ConnectorAuthContext;
      try {
        auth = buildCredentialAuthContext(authType, secret);
      } catch {
        // 认证类型与凭证格式不匹配时 fail-closed，不泄漏凭证正文。
        throw new CredentialResolutionError("CREDENTIAL_INVALID");
      }
      return callback(auth, metadata);
    });
  }

  /** 按 user_first 策略选择当前用户可用的凭证记录；不在事务内解密或调用网络。 */
  private resolveCredentialRecord(tenantId: string, userId: string, connectionId: string) {
    return this.repository(tenantId, async (credentials, connections) => {
      const [connection] = await connections.getById(connectionId);
      if (!connection || connection.status !== "active") fail("CONNECTION_NOT_FOUND", 404);
      const [personal] = await credentials.findLatestPersonal(connectionId, userId);
      if (personal?.status === "active") {
        const binding = await credentials.hasActivePersonalBinding(connectionId, userId, personal.id);
        if (!binding.length) fail("PERSONAL_CREDENTIAL_UNAVAILABLE", 409);
      }
      const [shared] = await credentials.findActiveShared(connectionId);
      try {
        return {
          connection,
          credential: chooseCredential(
            personal ? { ...personal, credentialScope: personal.credentialScope as CredentialScope } : null,
            shared ? { ...shared, credentialScope: shared.credentialScope as CredentialScope } : null,
            connection.fallbackPolicy as "user_only" | "user_then_tenant_shared"
          )
        };
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
          fail(error.code, 409);
        }
        throw error;
      }
    });
  }

  /** 解密凭证并把明文限制在回调生命周期内；任何 KMS/解密错误均不回退。 */
  private async decryptCredentialForCallback<T>(
    selected: SelectedCredential,
    callback: (secret: Buffer, metadata: { credentialId: string; scope: CredentialScope }) => Promise<T>
  ): Promise<T> {
    const record = selected.credential;
    const context = keyContext({
      tenantId: record.tenantId, connectionId: record.connectionId, credentialId: record.id,
      credentialScope: record.credentialScope as CredentialScope,
      ownerUserId: record.ownerUserId
    });
    let plaintext: Buffer;
    try {
      plaintext = await decryptCredential({
        secretCiphertext: record.secretCiphertext, secretNonce: record.secretNonce,
        secretTag: record.secretTag, encryptedDek: record.encryptedDek,
        kmsKeyId: record.kmsKeyId, keyVersion: record.keyVersion,
        algorithmVersion: record.algorithmVersion
      }, context, this.keyEncryption);
    } catch {
      throw new CredentialResolutionError("CREDENTIAL_UNAVAILABLE");
    }
    try {
      return await callback(plaintext, {
        credentialId: record.id, scope: record.credentialScope as CredentialScope
      });
    } finally {
      plaintext.fill(0);
    }
  }

  private writeAudit(
    tenantId: string, userId: string, requestId: string, action: string,
    connectionId: string, outcome: "success" | "denied" | "failure", metadata: Record<string, unknown>
  ) {
    return this.repository(tenantId, async (_credentials, _connections, audit) => audit.append({
      actorType: "user", actorUserId: userId, action, resourceType: "business_connection",
      resourceId: connectionId, outcome, requestId, metadata
    })).then(() => undefined);
  }
}
