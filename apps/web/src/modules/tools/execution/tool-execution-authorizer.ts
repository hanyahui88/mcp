import { assertTenantContextActive, type TenantContext } from "@mcp/core";
import type { TenantRepository } from "@mcp/database";
import type { PlatformSession } from "../../identity/identity-service.js";
import { TenantAccessError, TenantService } from "../../tenant/tenant-service.js";

export class ToolExecutionAuthorizationError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
    this.name = "ToolExecutionAuthorizationError";
  }
}

/** 每次工具调用重新验证 Session 生命周期、租户状态和成员状态，不信任发现阶段的授权结果。 */
export class ToolExecutionAuthorizer {
  private readonly tenants: TenantService;

  constructor(repository: TenantRepository) {
    this.tenants = new TenantService(repository);
  }

  async authorize(context: TenantContext): Promise<void> {
    try {
      assertTenantContextActive(context);
      const session: PlatformSession = {
        sessionId: context.requestId,
        userId: context.userId,
        issuer: context.issuer,
        subject: context.platformSubject,
        displayName: "",
        emailSnapshot: null,
        expiresAt: new Date(context.expiresAt)
      };
      const result = await this.tenants.authorize(session, context.tenantId, context.requestId);
      if (result.actor.userId !== context.userId ||
          result.context.tenantId !== context.tenantId ||
          result.context.issuer !== context.issuer ||
          result.context.platformSubject !== context.platformSubject) {
        throw new ToolExecutionAuthorizationError("TENANT_CONTEXT_MISMATCH", 403);
      }
      assertTenantContextActive(context);
    } catch (error) {
      if (error instanceof ToolExecutionAuthorizationError) throw error;
      if (error instanceof TenantAccessError) {
        throw new ToolExecutionAuthorizationError(error.code, error.status);
      }
      throw new ToolExecutionAuthorizationError("TOOL_EXECUTION_UNAUTHORIZED", 403);
    }
  }
}
