import { randomUUID } from "node:crypto";
import {
  AuditLogRepository,
  ModelProviderRepository,
  type Database,
  type TenantRepository,
  withTenantContext
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import { TenantAccessError, TenantService } from "../tenant/tenant-service";
import { tenantActionAllowed } from "../authorization/policy";
import {
  PROVIDER_CAPABILITIES,
  ProviderModuleError,
  validateProviderConfigInput,
  type ProviderConfigInput
} from "./provider-contracts";

export class ProviderConfigServiceError extends TenantAccessError {
  constructor(code: string, status: number) {
    super(code, status);
    this.name = "ProviderConfigServiceError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(code: string, status: number): never {
  throw new ProviderConfigServiceError(code, status);
}

function mapError(error: unknown): never {
  if (error instanceof ProviderConfigServiceError) throw error;
  if (error instanceof ProviderModuleError) throw new ProviderConfigServiceError(error.code, error.status);
  if (error instanceof TenantAccessError) throw new ProviderConfigServiceError(error.code, error.status);
  if (error && typeof error === "object" && "code" in error && error.code === "23505") {
    fail("PROVIDER_CONFIG_CONFLICT", 409);
  }
  throw new ProviderConfigServiceError("PROVIDER_CONFIG_OPERATION_FAILED", 500);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 将数据库配置行转换为可公开的管理视图，不包含任何密钥或密文。 */
function publicConfig(row: {
  id: string; provider: string; displayName: string; model: string; baseUrl: string | null;
  enabled: boolean; isDefault: boolean; personalFallbackPolicy: string; timeoutMs: number;
  maxOutputTokens: number | null; createdAt: Date; updatedAt: Date;
}) {
  return {
    id: row.id,
    provider: row.provider,
    displayName: row.displayName,
    model: row.model,
    baseUrl: row.baseUrl,
    enabled: row.enabled,
    isDefault: row.isDefault,
    personalFallbackPolicy: row.personalFallbackPolicy,
    timeoutMs: row.timeoutMs,
    maxOutputTokens: row.maxOutputTokens,
    capabilities: PROVIDER_CAPABILITIES[row.provider as keyof typeof PROVIDER_CAPABILITIES] ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

/** 租户 Provider 配置管理；身份和角色只来自服务端 Session，不接受请求体声明。 */
export class ProviderConfigService {
  private readonly tenantService: TenantService;

  constructor(private readonly database: Database, tenants: TenantRepository) {
    this.tenantService = new TenantService(tenants);
  }

  private async authorize(session: PlatformSession, tenantId: string, requestId: string, manage = false) {
    const result = await this.tenantService.authorize(session, tenantId, requestId);
    if (manage && !tenantActionAllowed(result.actor.role, "provider.manage")) {
      fail("AUTHORIZATION_DENIED", 403);
    }
    return result.actor;
  }

  private repository<T>(tenantId: string, callback: (
    providers: ModelProviderRepository, audit: AuditLogRepository
  ) => Promise<T>) {
    return withTenantContext(this.database, tenantId, (tx) => callback(
      new ModelProviderRepository(tx, tenantId), new AuditLogRepository(tx, tenantId)
    ));
  }

  /** 成员可读取配置和显式能力声明；响应不含凭证密文。 */
  async list(session: PlatformSession, tenantId: string, requestId: string) {
    try {
      await this.authorize(session, tenantId, requestId);
      const rows = await this.repository(tenantId, (providers) => providers.listConfigs());
      return rows.map(publicConfig);
    } catch (error) { mapError(error); }
  }

  async create(session: PlatformSession, tenantId: string, input: unknown, requestId: string) {
    try {
      const actor = await this.authorize(session, tenantId, requestId, true);
      const config = validateProviderConfigInput(input);
      const id = randomUUID();
      return await this.repository(tenantId, async (providers, audit) => {
        if (config.isDefault) await providers.clearDefaultConfig();
        const [created] = await providers.createConfig({
          id, ...toInsert(config), createdBy: actor.userId
        });
        if (!created) fail("PROVIDER_CONFIG_OPERATION_FAILED", 500);
        await audit.append({
          actorType: "user", actorUserId: actor.userId, action: "provider_config.created",
          resourceType: "model_provider_config", resourceId: id, outcome: "success", requestId,
          metadata: { provider: config.provider, model: config.model, isDefault: config.isDefault }
        });
        return publicConfig(created);
      });
    } catch (error) { mapError(error); }
  }

  /**
   * PATCH 语义：把请求字段合并到现有配置后整体校验。
   * Provider 类型不可原地修改，避免已绑定 Key 的验证语义与配置不一致。
   */
  async update(
    session: PlatformSession, tenantId: string, providerConfigId: string, input: unknown, requestId: string
  ) {
    try {
      const actor = await this.authorize(session, tenantId, requestId, true);
      if (!UUID.test(providerConfigId) || !isRecord(input) || Object.keys(input).length === 0) {
        fail("VALIDATION_FAILED", 400);
      }
      return await this.repository(tenantId, async (providers, audit) => {
        const [existing] = await providers.getConfig(providerConfigId);
        if (!existing) fail("PROVIDER_CONFIG_NOT_FOUND", 404);
        if ("provider" in input && input.provider !== existing.provider) fail("PROVIDER_TYPE_IMMUTABLE", 409);
        const merged = validateProviderConfigInput({
          provider: existing.provider,
          displayName: input.displayName ?? existing.displayName,
          model: input.model ?? existing.model,
          baseUrl: input.baseUrl !== undefined ? input.baseUrl : existing.baseUrl,
          enabled: input.enabled ?? existing.enabled,
          isDefault: input.isDefault ?? existing.isDefault,
          personalFallbackPolicy: input.personalFallbackPolicy ?? existing.personalFallbackPolicy,
          timeoutMs: input.timeoutMs ?? existing.timeoutMs,
          maxOutputTokens: input.maxOutputTokens !== undefined ? input.maxOutputTokens : existing.maxOutputTokens
        });
        if (merged.isDefault) await providers.clearDefaultConfig(providerConfigId);
        const [updated] = await providers.updateConfig(providerConfigId, toInsert(merged));
        if (!updated) fail("PROVIDER_CONFIG_NOT_FOUND", 404);
        await audit.append({
          actorType: "user", actorUserId: actor.userId, action: "provider_config.updated",
          resourceType: "model_provider_config", resourceId: providerConfigId, outcome: "success", requestId,
          metadata: {
            provider: merged.provider, model: merged.model,
            enabled: merged.enabled, isDefault: merged.isDefault
          }
        });
        return publicConfig(updated);
      });
    } catch (error) { mapError(error); }
  }

  /** 停用配置保留数据和凭证，便于重新启用；删除能力暂不提供。 */
  async disable(session: PlatformSession, tenantId: string, providerConfigId: string, requestId: string) {
    return this.update(session, tenantId, providerConfigId, { enabled: false, isDefault: false }, requestId);
  }
}

/** 只挑出可写入数据库的配置字段；tenantId/createdBy 由服务端补充。 */
function toInsert(config: ProviderConfigInput) {
  return {
    provider: config.provider,
    displayName: config.displayName,
    model: config.model,
    baseUrl: config.baseUrl,
    enabled: config.enabled,
    isDefault: config.isDefault,
    personalFallbackPolicy: config.personalFallbackPolicy,
    timeoutMs: config.timeoutMs,
    maxOutputTokens: config.maxOutputTokens
  };
}