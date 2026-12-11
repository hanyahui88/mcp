import { randomUUID } from "node:crypto";
import {
  AuditLogRepository, ModelProviderRepository, type Database,
  TenantRepository, withTenantContext
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service.js";
import { TenantAccessError, TenantService } from "../tenant/tenant-service.js";
import {
  decryptCredential, encryptCredential, rewrapCredentialDataKey, type CredentialKeyContext, type KeyEncryptionPort
} from "./credential-crypto.js";
import { CredentialServiceError, type CredentialScope } from "./credential-service.js";
import { chooseCredential } from "./credential-resolver.js";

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
    if (shared && result.actor.role !== "owner" && result.actor.role !== "admin") {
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

  async revokeCredential(
    session: PlatformSession, tenantId: string, providerConfigId: string, credentialId: string, requestId: string
  ) {
    const actor = await this.authorize(session, tenantId, requestId);
    const result = await this.repository(tenantId, async (providers, audit) => {
      const target = (await providers.listCredentials(providerConfigId)).find((item) => item.id === credentialId);
      if (!target) return null;
      if ((target.credentialScope === "tenant_shared" || target.ownerUserId !== actor.userId) &&
          actor.role !== "owner" && actor.role !== "admin") {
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
    const selected = await this.repository(tenantId, async (providers) => {
      const [config] = (await providers.listConfigs()).filter((item) => item.id === providerConfigId);
      if (!config || !config.enabled) throw new CredentialServiceError("PROVIDER_CONFIG_NOT_FOUND", 404);
      const [personal] = await providers.findLatestPersonalCredential(providerConfigId, actor.userId);
      const [shared] = await providers.findActiveSharedCredential(providerConfigId);
      try {
        return chooseCredential(personal ? { ...personal, credentialScope: personal.credentialScope as CredentialScope } : null, shared ? { ...shared, credentialScope: shared.credentialScope as CredentialScope } : null, config.personalFallbackPolicy === "tenant_shared_if_personal_absent"
          ? "user_then_tenant_shared" : "user_only");
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
          throw new CredentialServiceError(error.code, 409);
        }
        throw error;
      }
    });
    const context: CredentialKeyContext = {
      tenantId, connectionId: providerConfigId, credentialId: selected.id,
      credentialScope: selected.credentialScope as CredentialScope, ownerUserId: selected.ownerUserId
    };
    const plaintext = await decryptCredential({
      secretCiphertext: selected.secretCiphertext, secretNonce: selected.secretNonce,
      secretTag: selected.secretTag, encryptedDek: selected.encryptedDek,
      kmsKeyId: selected.kmsKeyId, keyVersion: selected.keyVersion,
      algorithmVersion: selected.algorithmVersion
    }, context, this.keyEncryption);
    try {
      return await callback(plaintext, { credentialId: selected.id, scope: selected.credentialScope as CredentialScope });
    } finally {
      plaintext.fill(0);
    }
  }
}
