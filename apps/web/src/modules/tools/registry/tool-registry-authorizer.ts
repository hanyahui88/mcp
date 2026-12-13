import type { PlatformAdminRepository } from "@mcp/database";
import type { PlatformSession } from "../../identity/identity-service";
import { tenantActionAllowed, type TenantRole } from "../../authorization/policy";

export class ToolRegistryAuthorizationError extends Error {
  constructor(readonly code: string, readonly status = 403) {
    super(code);
    this.name = "ToolRegistryAuthorizationError";
  }
}

/** 只根据服务端 Session 对应的数据库授权记录判定平台管理员，不接受客户端角色字段。 */
export class PlatformAdminAuthorizer {
  constructor(private readonly admins: PlatformAdminRepository) {}

  async authorize(session: PlatformSession): Promise<{ userId: string }> {
    if (!session.userId || session.expiresAt.getTime() <= Date.now()) {
      throw new ToolRegistryAuthorizationError("AUTHENTICATION_REQUIRED", 401);
    }
    if (!(await this.admins.isActive(session.userId))) {
      throw new ToolRegistryAuthorizationError("PLATFORM_ADMIN_REQUIRED", 403);
    }
    return { userId: session.userId };
  }
}

export function requireTenantToolManager(role: string): void {
  if (!tenantActionAllowed(role as TenantRole, "tool.manage")) {
    throw new ToolRegistryAuthorizationError("AUTHORIZATION_DENIED", 403);
  }
}
