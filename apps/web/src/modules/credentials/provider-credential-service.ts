import { randomUUID } from "node:crypto";
import { assertTenantContextActive, type TenantContext } from "@mcp/core";
import {
  AuditLogRepository, ModelProviderRepository, type Database,
  TenantRepository, withTenantContext
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import { TenantAccessError, TenantService } from "../tenant/tenant-service";
import { tenantActionAllowed } from "../authorization/policy";
import {
  ProviderModuleError, selectActiveProviderConfig,
  type ProviderRuntimeConfig
} from "../providers/provider-contracts";
import {
  decryptCredential, encryptCredential, rewrapCredentialDataKey, type CredentialKeyContext, type KeyEncryptionPort
} from "./credential-crypto";
import { CredentialServiceError, type CredentialScope } from "./credential-service";
import { chooseCredential } from "./credential-resolver";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** 解密 Provider Key 所需的字段子集；密文只在受信任服务端模块内流转。 */
interface SelectedProviderCredential {
  readonly config: {
    readonly id: string;
    readonly provider: string;
    readonly model: string;
    readonly baseUrl: string | null;
    readonly timeoutMs: number;
    readonly maxOutputTokens: number | null;
    readonly personalFallbackPolicy: string;
  };
  readonly credential: {
    readonly tenantId: string;
    readonly providerConfigId: string;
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

/** 只把 Runtime 创建适配器所需的非敏感字段带入回调。 */
function toRuntimeConfig(config: SelectedProviderCredential["config"]): ProviderRuntimeConfig {
  return {
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    timeoutMs: config.timeoutMs,
    maxOutputTokens: config.maxOutputTokens
  };
}

export interface ProviderCredentialValidationPort {
  validate(input: {
    provider: string;
    model: string;
    baseUrl: string | null;
    secret: Buffer;
    timeoutMs: number;
  }): Promise<{ valid: boolean }>;
}

/** 模型 Provider BYOK 凭证服务；与业务系统 Token 共用 KMS/信封加密和回退规则。 */
export class ProviderCredentialService {
  private readonly tenantService: TenantService;

  constructor(
    private readonly database: Database,
    tenants: TenantRepository,
    private readonly keyEncryption: KeyEncryptionPort,
    private readonly validator: ProviderCredentialValidationPort
  ) {
    this.tenantService = new TenantService(tenants);
  }

  private repository<T>(tenantId: string, callback: (
    providers: ModelProviderRepository, audit: AuditLogRepository
  ) => Promise<T>) {
    return withTenantContext(this.database, tenantId, (tx) => callback(
      new ModelProviderRepository(tx, tenantId), new AuditLogRepository(tx, tenantId)
    ));
  }

  private async authorize(session: PlatformSession, tenantId: string, requestId: string, shared = false) {
    const result = await this.tenantService.authorize(session, tenantId, requestId);
    if (shared && !tenantActionAllowed(result.actor.role, "credential.manage_shared")) {
      throw new CredentialServiceError("AUTHORIZATION_DENIED", 403);
    }
    return result.actor;
  }

  async setCredential(
    session: PlatformSession, tenantId: string, providerConfigId: string,
    input: { scope: CredentialScope; secret: string; expiresAt?: string }, requestId: string
  ) {
    if (!input || !["personal", "tenant_shared"].includes(input.scope)) throw new CredentialServiceError("VALIDATION_FAILED", 400);
    const actor = await this.authorize(session, tenantId, requestId, input.scope === "tenant_shared");
    if (!/^[0-9a-f-]{36}$/i.test(providerConfigId) ||
        typeof input.secret !== "string" || !input.secret.length || Buffer.byteLength(input.secret) > 65536) {
      throw new CredentialServiceError("VALIDATION_FAILED", 400);
    }
    const expiresAt = input.expiresAt === undefined ? null : new Date(input.expiresAt);
    if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now())) {
      throw new CredentialServiceError("VALIDATION_FAILED", 400);
    }
    const [config] = await this.repository(tenantId, async (providers) =>
      (await providers.listConfigs()).filter((item) => item.id === providerConfigId));
    if (!config || !config.enabled) throw new CredentialServiceError("PROVIDER_CONFIG_NOT_FOUND", 404);
    const credentialId = randomUUID();
    // credential crypto AAD uses connectionId as the resource identifier; here it is providerConfigId.
    const context: CredentialKeyContext = {
      tenantId, connectionId: providerConfigId, credentialId,
      credentialScope: input.scope, ownerUserId: input.scope === "personal" ? actor.userId : null
    };
    const secret = Buffer.from(input.secret, "utf8");
    try {
      const validation = await this.validator.validate({
        provider: config.provider, model: config.model, baseUrl: config.baseUrl,
        secret, timeoutMs: config.timeoutMs
      });
      if (!validation.valid) throw new CredentialServiceError("PROVIDER_CREDENTIAL_INVALID", 422);
      const encrypted = await encryptCredential(secret, context, this.keyEncryption);
      const created = await this.repository(tenantId, async (providers, audit) => {
        const record = await providers.replaceActiveCredential({
          id: credentialId, providerConfigId, ownerUserId: context.ownerUserId,
          credentialScope: input.scope, secretCiphertext: encrypted.secretCiphertext,
          secretNonce: encrypted.secretNonce, secretTag: encrypted.secretTag,
          encryptedDek: encrypted.encryptedDek, kmsKeyId: encrypted.kmsKeyId,
          keyVersion: encrypted.keyVersion, algorithmVersion: encrypted.algorithmVersion,
          expiresAt
        });
        await audit.append({
          actorType: "user", actorUserId: actor.userId, action: "provider_credential.replaced",
          resourceType: "model_provider_credential", resourceId: record?.id ?? null,
          outcome: "success", requestId,
          metadata: { providerConfigId, scope: input.scope, keyVersion: encrypted.keyVersion }
        });
        return record;
      });
      if (!created) throw new CredentialServiceError("CREDENTIAL_SAVE_FAILED", 500);
      return { credentialId: created.id, scope: input.scope, status: "active" as const, expiresAt };
    } catch (error) {
      if (error instanceof CredentialServiceError) throw error;
      throw new CredentialServiceError("CREDENTIAL_OPERATION_FAILED", 503);
    } finally {
      secret.fill(0);
    }
  }

  /** 只返回脱敏凭证状态；密文、明文和 KMS 包装密钥不进入响应。 */
  async listCredentials(
    session: PlatformSession, tenantId: string, providerConfigId: string, requestId: string
  ) {
    if (!UUID.test(providerConfigId)) throw new CredentialServiceError("VALIDATION_FAILED", 400);
    await this.authorize(session, tenantId, requestId);
    const records = await this.repository(tenantId, (providers) =>
      providers.listCredentials(providerConfigId));
    return records.map((record) => ({
      credentialId: record.id,
      scope: record.credentialScope,
      status: record.status,
      ownerUserId: record.ownerUserId,
      expiresAt: record.expiresAt,
      createdAt: record.createdAt
    }));
  }

  /** 使用当前用户可用凭证测试 Provider 配置；不返回 Key 或上游正文。 */
  async testProvider(session: PlatformSession, tenantId: string, providerConfigId: string, requestId: string) {
    if (!UUID.test(providerConfigId)) throw new CredentialServiceError("VALIDATION_FAILED", 400);
    const actor = await this.authorize(session, tenantId, requestId);
    const selected = await this.resolveProviderCredential(tenantId, actor.userId, providerConfigId);
    const valid = await this.decryptProviderSecretForCallback(selected, async (secret) =>
      (await this.validator.validate({
        provider: selected.config.provider, model: selected.config.model,
        baseUrl: selected.config.baseUrl, secret, timeoutMs: selected.config.timeoutMs
      })).valid);
    return { providerConfigId: selected.config.id, valid };
  }

  /** 按凭证 ID 重新验证 BYOK Key；失败只更新状态，不回退共享 Key。 */
  async validateCredentialById(
    session: PlatformSession, tenantId: string, credentialId: string, requestId: string
  ) {
    if (!UUID.test(credentialId)) throw new CredentialServiceError("VALIDATION_FAILED", 400);
    const actor = await this.authorize(session, tenantId, requestId);
    const target = await this.repository(tenantId, async (providers) => {
      const [credential] = await providers.findCredentialById(credentialId);
      if (!credential) return null;
      const config = (await providers.listConfigs()).find((item) => item.id === credential.providerConfigId);
      return config ? { credential, config } : null;
    });
    if (!target) throw new CredentialServiceError("CREDENTIAL_NOT_FOUND", 404);
    if ((target.credential.credentialScope === "tenant_shared" ||
          target.credential.ownerUserId !== actor.userId) &&
        !tenantActionAllowed(actor.role, "credential.manage_shared")) {
      throw new CredentialServiceError("AUTHORIZATION_DENIED", 403);
    }
    const record = target.credential;
    if (record.status === "revoked") throw new CredentialServiceError("CREDENTIAL_REVOKED", 409);
    const context: CredentialKeyContext = {
      tenantId, connectionId: record.providerConfigId, credentialId: record.id,
      credentialScope: record.credentialScope as CredentialScope, ownerUserId: record.ownerUserId
    };
    let secret: Buffer;
    try {
      secret = await decryptCredential({
        secretCiphertext: record.secretCiphertext, secretNonce: record.secretNonce,
        secretTag: record.secretTag, encryptedDek: record.encryptedDek,
        kmsKeyId: record.kmsKeyId, keyVersion: record.keyVersion,
        algorithmVersion: record.algorithmVersion
      }, context, this.keyEncryption);
    } catch {
      throw new CredentialServiceError("CREDENTIAL_UNAVAILABLE", 503);
    }
    let valid: boolean;
    try {
      valid = (await this.validator.validate({
        provider: target.config.provider, model: target.config.model,
        baseUrl: target.config.baseUrl, secret, timeoutMs: target.config.timeoutMs
      })).valid;
    } finally {
      secret.fill(0);
    }
    await this.repository(tenantId, async (providers, audit) => {
      await providers.markValidated(credentialId, valid ? "active" : "invalid");
      await audit.append({
        actorType: "user", actorUserId: actor.userId, action: "provider_credential.validated",
        resourceType: "model_provider_credential", resourceId: credentialId,
        outcome: valid ? "success" : "failure", requestId,
        metadata: { providerConfigId: target.config.id, scope: record.credentialScope }
      });
    });
    return { credentialId, status: valid ? "active" as const : "invalid" as const, statusCode: null };
  }

  /** 按凭证 ID 撤销，providerConfigId 从数据库记录读取而不是信任请求参数。 */
  async revokeCredentialById(
    session: PlatformSession, tenantId: string, credentialId: string, requestId: string
  ) {
    if (!UUID.test(credentialId)) throw new CredentialServiceError("VALIDATION_FAILED", 400);
    const actor = await this.authorize(session, tenantId, requestId);
    const result = await this.repository(tenantId, async (providers, audit) => {
      const [target] = await providers.findCredentialById(credentialId);
      if (!target) return null;
      if ((target.credentialScope === "tenant_shared" || target.ownerUserId !== actor.userId) &&
          !tenantActionAllowed(actor.role, "credential.manage_shared")) {
        throw new CredentialServiceError("AUTHORIZATION_DENIED", 403);
      }
      const [revoked] = await providers.setCredentialStatus(credentialId, "revoked");
      await audit.append({
        actorType: "user", actorUserId: actor.userId, action: "provider_credential.revoked",
        resourceType: "model_provider_credential", resourceId: credentialId,
        outcome: "success", requestId,
        metadata: { providerConfigId: target.providerConfigId, scope: target.credentialScope }
      });
      return revoked ?? target;
    });
    if (!result) throw new CredentialServiceError("CREDENTIAL_NOT_FOUND", 404);
    return { credentialId, status: "revoked" as const };
  }

  async revokeCredential(
    session: PlatformSession, tenantId: string, providerConfigId: string, credentialId: string, requestId: string
  ) {
    const actor = await this.authorize(session, tenantId, requestId);
    const result = await this.repository(tenantId, async (providers, audit) => {
      const target = (await providers.listCredentials(providerConfigId)).find((item) => item.id === credentialId);
      if (!target) return null;
      if ((target.credentialScope === "tenant_shared" || target.ownerUserId !== actor.userId) &&
          !tenantActionAllowed(actor.role, "credential.manage_shared")) {
        throw new CredentialServiceError("AUTHORIZATION_DENIED", 403);
      }
      const [revoked] = await providers.setCredentialStatus(credentialId, "revoked");
      await audit.append({
        actorType: "user", actorUserId: actor.userId, action: "provider_credential.revoked",
        resourceType: "model_provider_credential", resourceId: credentialId,
        outcome: "success", requestId, metadata: { providerConfigId, scope: target.credentialScope }
      });
      return revoked ?? target;
    });
    if (!result) throw new CredentialServiceError("CREDENTIAL_NOT_FOUND", 404);
    return { credentialId, status: "revoked" as const };
  }

  /** 仅重新包装 Provider DEK；不解密/重写 BYOK Key 密文正文。 */
  async rotateCredentialKey(
    session: PlatformSession, tenantId: string, providerConfigId: string, credentialId: string,
    nextKeyEncryption: KeyEncryptionPort, requestId: string
  ) {
    const actor = await this.authorize(session, tenantId, requestId, true);
    const target = await this.repository(tenantId, async (providers) =>
      (await providers.listCredentials(providerConfigId)).find((item) => item.id === credentialId && item.status === "active"));
    if (!target) throw new CredentialServiceError("CREDENTIAL_NOT_FOUND", 404);
    const context: CredentialKeyContext = {
      tenantId, connectionId: providerConfigId, credentialId,
      credentialScope: target.credentialScope as CredentialScope, ownerUserId: target.ownerUserId
    };
    const wrapped = await rewrapCredentialDataKey(
      target.encryptedDek, target.kmsKeyId, target.keyVersion, context,
      this.keyEncryption, nextKeyEncryption
    );
    const updated = await this.repository(tenantId, async (providers, audit) => {
      const [record] = await providers.updateProviderKeyEnvelope(credentialId, wrapped);
      if (record) await audit.append({
        actorType: "user", actorUserId: actor.userId, action: "provider_credential.key_rotated",
        resourceType: "model_provider_credential", resourceId: credentialId,
        outcome: "success", requestId,
        metadata: { providerConfigId, oldKeyVersion: target.keyVersion, newKeyVersion: wrapped.keyVersion }
      });
      return record;
    });
    if (!updated) throw new CredentialServiceError("CREDENTIAL_ROTATION_CONFLICT", 409);
    return { credentialId, keyVersion: updated.keyVersion, status: "active" as const };
  }

  async withResolvedCredential<T>(
    session: PlatformSession, tenantId: string, providerConfigId: string,
    callback: (secret: Buffer, metadata: { credentialId: string; scope: CredentialScope }) => Promise<T>,
    requestId: string
  ): Promise<T> {
    const actor = await this.authorize(session, tenantId, requestId);
    const selected = await this.resolveProviderCredential(tenantId, actor.userId, providerConfigId);
    return this.decryptProviderSecretForCallback(selected, callback);
  }

  /**
   * Runtime 统一使用的 BYOK 凭证入口。
   *
   * 调用方必须先复核租户成员关系并传入可信 TenantContext；providerConfigId
   * 为空时使用租户默认 Provider。个人 Key 失效时 fail-closed，不回退共享 Key。
   */
  async withResolvedProviderCredentialForContext<T>(
    context: TenantContext,
    providerConfigId: string | null,
    callback: (secret: Buffer, metadata: {
      credentialId: string; scope: CredentialScope; config: ProviderRuntimeConfig;
    }) => Promise<T>
  ): Promise<T> {
    assertTenantContextActive(context);
    let selected: SelectedProviderCredential;
    try {
      selected = await this.resolveProviderCredential(context.tenantId, context.userId, providerConfigId);
    } catch (error) {
      if (error instanceof CredentialServiceError) {
        throw new ProviderModuleError(error.code, error.status, "Provider 配置或凭证不可用");
      }
      throw error;
    }
    return this.decryptProviderSecretForCallback(selected, (secret, metadata) => callback(secret, {
      ...metadata,
      config: toRuntimeConfig(selected.config)
    }));
  }

  /** 按 Provider 配置和 user_first 规则选择凭证；不在事务内解密或调用模型。 */
  private resolveProviderCredential(tenantId: string, userId: string, providerConfigId: string | null) {
    return this.repository(tenantId, async (providers) => {
      const configs = await providers.listConfigs();
      const config = selectActiveProviderConfig(configs, providerConfigId);
      const [personal] = await providers.findLatestPersonalCredential(config.id, userId);
      const [shared] = await providers.findActiveSharedCredential(config.id);
      try {
        return {
          config,
          credential: chooseCredential(
            personal ? { ...personal, credentialScope: personal.credentialScope as CredentialScope } : null,
            shared ? { ...shared, credentialScope: shared.credentialScope as CredentialScope } : null,
            config.personalFallbackPolicy === "tenant_shared_if_personal_absent"
              ? "user_then_tenant_shared" : "user_only"
          )
        };
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
          throw new CredentialServiceError(error.code, 409);
        }
        throw error;
      }
    });
  }

  /** 解密 Provider Key；明文只在回调期间存在，任何 KMS/解密失败都不回退。 */
  private async decryptProviderSecretForCallback<T>(
    selected: SelectedProviderCredential,
    callback: (secret: Buffer, metadata: { credentialId: string; scope: CredentialScope }) => Promise<T>
  ): Promise<T> {
    const record = selected.credential;
    const context: CredentialKeyContext = {
      tenantId: record.tenantId, connectionId: record.providerConfigId, credentialId: record.id,
      credentialScope: record.credentialScope as CredentialScope, ownerUserId: record.ownerUserId
    };
    let plaintext: Buffer;
    try {
      plaintext = await decryptCredential({
        secretCiphertext: record.secretCiphertext, secretNonce: record.secretNonce,
        secretTag: record.secretTag, encryptedDek: record.encryptedDek,
        kmsKeyId: record.kmsKeyId, keyVersion: record.keyVersion,
        algorithmVersion: record.algorithmVersion
      }, context, this.keyEncryption);
    } catch {
      throw new ProviderModuleError("PROVIDER_CREDENTIAL_UNAVAILABLE", 409, "Provider 凭证不可用");
    }
    try {
      return await callback(plaintext, {
        credentialId: record.id, scope: record.credentialScope as CredentialScope
      });
    } finally {
      plaintext.fill(0);
    }
  }
}
