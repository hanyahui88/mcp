import { randomUUID } from "node:crypto";
import {
  ToolRepository,
  withPlatformAdminContext,
  withTenantContext
} from "@mcp/database";
import type { Database, PlatformAdminRepository, TenantRepository } from "@mcp/database";
import type { PlatformSession } from "../../identity/identity-service.js";
import { TenantAccessError, TenantService } from "../../tenant/tenant-service.js";
import { PlatformAdminAuthorizer, ToolRegistryAuthorizationError, requireTenantToolManager } from "./tool-registry-authorizer.js";
import { ToolRegistryValidationError, validateToolDefinition, type ToolDefinitionInput } from "./tool-registry-contracts.js";

export class ToolRegistryServiceError extends Error {
  constructor(readonly code: string, readonly status = 400) {
    super(code);
    this.name = "ToolRegistryServiceError";
  }
}

function mapRegistryError(error: unknown): never {
  if (error instanceof ToolRegistryServiceError) throw error;
  if (error instanceof TenantAccessError) throw new ToolRegistryServiceError(error.code, error.status);
  if (error instanceof ToolRegistryAuthorizationError) throw new ToolRegistryServiceError(error.code, error.status);
  if (error instanceof ToolRegistryValidationError) throw new ToolRegistryServiceError(error.code, 400);
  if (error && typeof error === "object" && "code" in error && error.code === "23505") {
    throw new ToolRegistryServiceError("TOOL_NAME_CONFLICT", 409);
  }
  if (error instanceof Error) {
    const code = error.message === "TOOL_NAMESPACE_RESERVED" ? "TOOL_NAMESPACE_RESERVED"
      : error.message === "TOOL_DRAFT_REQUIRED" ? "TOOL_DRAFT_REQUIRED"
      : error.message === "TOOL_DEPRECATED" ? "TOOL_DEPRECATED"
      : error.message === "AUTHORIZATION_DENIED" ? "AUTHORIZATION_DENIED"
      : error.message.startsWith("Logical reference does not exist") ? "TOOL_RESOURCE_NOT_FOUND"
      : error.message === "PLATFORM_TOOL_CONNECTION_FORBIDDEN" ? "PLATFORM_TOOL_CONNECTION_FORBIDDEN"
      : "TOOL_REGISTRY_INTERNAL_ERROR";
    const status = code === "TOOL_NAMESPACE_RESERVED" || code === "TOOL_DRAFT_REQUIRED" ||
      code === "TOOL_DEPRECATED" ? 409
      : code === "AUTHORIZATION_DENIED" ? 403
      : code === "TOOL_RESOURCE_NOT_FOUND" ? 404
      : code === "TOOL_REGISTRY_INTERNAL_ERROR" ? 500 : 400;
    throw new ToolRegistryServiceError(code, status);
  }
  throw new ToolRegistryServiceError("TOOL_REGISTRY_INTERNAL_ERROR", 500);
}

function snapshot(input: ToolDefinitionInput) {
  return {
    inputSchema: input.inputSchema,
    executionConfig: input.executionConfig,
    responseMapping: input.responseMapping,
    confirmationPolicy: input.confirmationPolicy,
    idempotencyPolicy: input.idempotencyPolicy
  };
}

function connectionId(input: ToolDefinitionInput): string | null {
  const configured = input.executionConfig.connectionId;
  if (configured !== undefined && configured !== null && input.connectionId && configured !== input.connectionId) {
    throw new ToolRegistryServiceError("TOOL_CONNECTION_MISMATCH", 400);
  }
  return input.connectionId ?? (typeof configured === "string" ? configured : null);
}

/** Tool Registry 应用服务；不执行工具，不替代 BE-07 的运行时授权。 */
export class ToolRegistryService {
  private readonly tenantService: TenantService;
  private readonly platformAdminAuthorizer: PlatformAdminAuthorizer;

  constructor(
    private readonly database: Database,
    tenants: TenantRepository,
    platformAdmins: PlatformAdminRepository
  ) {
    this.tenantService = new TenantService(tenants);
    this.platformAdminAuthorizer = new PlatformAdminAuthorizer(platformAdmins);
  }

  private async tenantRepository<T>(
    tenantId: string,
    callback: (repository: ToolRepository) => Promise<T>
  ): Promise<T> {
    return withTenantContext(this.database, tenantId, (transaction) =>
      callback(new ToolRepository(transaction, tenantId)));
  }

  private async platformRepository<T>(
    session: PlatformSession,
    callback: (repository: ToolRepository) => Promise<T>
  ): Promise<T> {
    const actor = await this.platformAdminAuthorizer.authorize(session);
    return withPlatformAdminContext(this.database, actor.userId, (transaction) =>
      callback(new ToolRepository(transaction, "")));
  }

  private async authorizeTenantManager(session: PlatformSession, tenantId: string, requestId: string) {
    const result = await this.tenantService.authorize(session, tenantId, requestId);
    requireTenantToolManager(result.actor.role);
    return result;
  }

  /** 当前租户可发现集合；Repository SQL 和 PostgreSQL RLS 双重约束可见范围。 */
  async discover(session: PlatformSession, tenantId: string, requestId: string) {
    try {
      await this.tenantService.authorize(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, (repository) => repository.listDiscoverable());
    } catch (error) { mapRegistryError(error); }
  }

  /** 租户管理视图：租户自有工具含 Draft；公共工具仅返回可发现的已发布版本。 */
  async listTenantTools(session: PlatformSession, tenantId: string, requestId: string) {
    try {
      await this.tenantService.authorize(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, async (repository) => ({
        tenantTools: await repository.listTenantTools(),
        discoverableTools: await repository.listDiscoverable()
      }));
    } catch (error) { mapRegistryError(error); }
  }

  /** 按租户上下文读取工具；平台 Draft 不会通过租户 RLS 暴露。 */
  async getTool(session: PlatformSession, tenantId: string, toolId: string, requestId: string) {
    try {
      await this.tenantService.authorize(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, async (repository) => {
        const [tenantTool] = await repository.getTenantTool(toolId);
        if (tenantTool) {
          return { tool: tenantTool, versions: await repository.listVersions(toolId, "tenant") };
        }
        const [platformTool] = await repository.getPlatformTool(toolId);
        if (platformTool) {
          return { tool: platformTool, versions: await repository.listVersions(toolId, "platform") };
        }
        throw new ToolRegistryServiceError("TOOL_NOT_FOUND", 404);
      });
    } catch (error) { mapRegistryError(error); }
  }

  async listPlatformTools(session: PlatformSession) {
    try {
      return await this.platformRepository(session, (repository) => repository.listPlatformTools());
    } catch (error) { mapRegistryError(error); }
  }

  async getPlatformTool(session: PlatformSession, toolId: string) {
    try {
      return await this.platformRepository(session, async (repository) => {
        const [tool] = await repository.getPlatformTool(toolId);
        if (!tool) throw new ToolRegistryServiceError("TOOL_NOT_FOUND", 404);
        return { tool, versions: await repository.listVersions(toolId, "platform") };
      });
    } catch (error) { mapRegistryError(error); }
  }

  async createTenantDraft(session: PlatformSession, tenantId: string, value: unknown, requestId: string) {
    try {
      await this.authorizeTenantManager(session, tenantId, requestId);
      const input = validateToolDefinition(value);
      const id = randomUUID();
      return await this.tenantRepository(tenantId, async (repository) => {
        const [tool] = await repository.createTenantTool({
          id, namespace: input.namespace, internalName: input.internalName, externalName: input.externalName,
          description: input.description, riskLevel: input.riskLevel,
          connectionId: connectionId(input), createdBy: session.userId
        });
        if (!tool) throw new ToolRegistryServiceError("TOOL_CREATE_FAILED", 500);
        const version = await repository.createVersion(id, "tenant", session.userId, snapshot(input));
        return { tool, version };
      });
    } catch (error) { mapRegistryError(error); }
  }

  async createPlatformDraft(session: PlatformSession, value: unknown) {
    try {
      const input = validateToolDefinition(value);
      if (connectionId(input) !== null) throw new ToolRegistryServiceError("PLATFORM_TOOL_CONNECTION_FORBIDDEN", 400);
      const id = randomUUID();
      return await this.platformRepository(session, async (repository) => {
        const [tool] = await repository.createPlatformTool({
          id, namespace: input.namespace, internalName: input.internalName, externalName: input.externalName,
          description: input.description, riskLevel: input.riskLevel, createdBy: session.userId
        });
        if (!tool) throw new ToolRegistryServiceError("TOOL_CREATE_FAILED", 500);
        const version = await repository.createVersion(id, "platform", session.userId, snapshot(input));
        return { tool, version };
      });
    } catch (error) { mapRegistryError(error); }
  }

  async updateTenantDraft(session: PlatformSession, tenantId: string, toolId: string, value: unknown, requestId: string) {
    try {
      await this.authorizeTenantManager(session, tenantId, requestId);
      const input = validateToolDefinition(value);
      return await this.tenantRepository(tenantId, async (repository) => {
        const updated = await repository.updateDraft(toolId, "tenant", {
          namespace: input.namespace, internalName: input.internalName, externalName: input.externalName,
          description: input.description, riskLevel: input.riskLevel, connectionId: connectionId(input)
        });
        if (!updated) throw new ToolRegistryServiceError("TOOL_DRAFT_REQUIRED", 409);
        const version = await repository.createVersion(toolId, "tenant", session.userId, snapshot(input));
        return { tool: updated, version };
      });
    } catch (error) { mapRegistryError(error); }
  }

  async updatePlatformDraft(session: PlatformSession, toolId: string, value: unknown) {
    try {
      const input = validateToolDefinition(value);
      if (connectionId(input) !== null) throw new ToolRegistryServiceError("PLATFORM_TOOL_CONNECTION_FORBIDDEN", 400);
      return await this.platformRepository(session, async (repository) => {
        const updated = await repository.updateDraft(toolId, "platform", {
          namespace: input.namespace, internalName: input.internalName, externalName: input.externalName,
          description: input.description, riskLevel: input.riskLevel, connectionId: null
        });
        if (!updated) throw new ToolRegistryServiceError("TOOL_DRAFT_REQUIRED", 409);
        const version = await repository.createVersion(toolId, "platform", session.userId, snapshot(input));
        return { tool: updated, version };
      });
    } catch (error) { mapRegistryError(error); }
  }

  async publishTenant(session: PlatformSession, tenantId: string, toolId: string, versionId: string, requestId: string) {
    try {
      await this.authorizeTenantManager(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, (repository) =>
        repository.publish(toolId, versionId, "tenant", session.userId));
    } catch (error) { mapRegistryError(error); }
  }

  async publishPlatform(session: PlatformSession, toolId: string, versionId: string) {
    try {
      return await this.platformRepository(session, (repository) =>
        repository.publish(toolId, versionId, "platform", session.userId));
    } catch (error) { mapRegistryError(error); }
  }

  async revokeTenantPublication(session: PlatformSession, tenantId: string, toolId: string, requestId: string) {
    try {
      await this.authorizeTenantManager(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, (repository) => repository.revokePublication(toolId, "tenant"));
    } catch (error) { mapRegistryError(error); }
  }

  async revokePlatformPublication(session: PlatformSession, toolId: string) {
    try {
      return await this.platformRepository(session, (repository) => repository.revokePublication(toolId, "platform"));
    } catch (error) { mapRegistryError(error); }
  }

  async setTenantStatus(session: PlatformSession, tenantId: string, toolId: string,
    status: "disabled" | "deprecated", requestId: string) {
    try {
      await this.authorizeTenantManager(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, (repository) => repository.changeStatus(toolId, "tenant", status));
    } catch (error) { mapRegistryError(error); }
  }

  async setPlatformStatus(session: PlatformSession, toolId: string, status: "disabled" | "deprecated") {
    try {
      return await this.platformRepository(session, (repository) => repository.changeStatus(toolId, "platform", status));
    } catch (error) { mapRegistryError(error); }
  }

  /** 回滚不是改写旧版本，而是把既有快照作为新发布记录重新发布。 */
  async rollbackTenant(session: PlatformSession, tenantId: string, toolId: string, versionId: string, requestId: string) {
    return this.publishTenant(session, tenantId, toolId, versionId, requestId);
  }

  async rollbackPlatform(session: PlatformSession, toolId: string, versionId: string) {
    return this.publishPlatform(session, toolId, versionId);
  }

  async tenantVersionHistory(session: PlatformSession, tenantId: string, toolId: string, requestId: string) {
    try {
      await this.tenantService.authorize(session, tenantId, requestId);
      return await this.tenantRepository(tenantId, (repository) => repository.listVersions(toolId, "tenant"));
    } catch (error) { mapRegistryError(error); }
  }

  async platformVersionHistory(session: PlatformSession, toolId: string) {
    try {
      return await this.platformRepository(session, (repository) => repository.listVersions(toolId, "platform"));
    } catch (error) { mapRegistryError(error); }
  }
}
