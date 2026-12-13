import {
  AuditLogRepository,
  McpAuthorizationRepository,
  TenantRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service";
import { tenantActionAllowed } from "./policy";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class McpAuthorizationServiceError extends Error {
  constructor(readonly code: string, readonly status: number, message = code) {
    super(message);
    this.name = "McpAuthorizationServiceError";
  }
}

/** 租户 MCP OAuth 授权管理；数据库当前状态是 Access Token 撤销的唯一事实来源。 */
export class McpAuthorizationService {
  private readonly tenants: TenantRepository;

  constructor(private readonly database: Database) {
    this.tenants = new TenantRepository(database);
  }

  async list(session: PlatformSession, tenantId: string, limit = 100) {
    const membership = await this.tenants.resolveMembership(session.userId, tenantId);
    if (!membership) {
      throw new McpAuthorizationServiceError("TENANT_MEMBERSHIP_REQUIRED", 403);
    }
    const rows = await withTenantContext(this.database, tenantId, (tx) =>
      new McpAuthorizationRepository(tx, tenantId).listAuthorizations(
        membership.role === "member" ? session.userId : undefined,
        limit
      ));
    const now = Date.now();
    return rows.map((row) => ({
      ...row,
      active: !row.revokedAt && row.expiresAt.getTime() > now && row.clientStatus === "active"
    }));
  }

  /** 当前租户可见的 MCP 客户端（平台公共 + 租户私有）；不包含任何 Secret。 */
  async listClients(session: PlatformSession, tenantId: string) {
    const membership = await this.tenants.resolveMembership(session.userId, tenantId);
    if (!membership) {
      throw new McpAuthorizationServiceError("TENANT_MEMBERSHIP_REQUIRED", 403);
    }
    return withTenantContext(this.database, tenantId, (tx) =>
      new McpAuthorizationRepository(tx, tenantId).listVisibleClients());
  }

  async revoke(
    session: PlatformSession,
    tenantId: string,
    authorizationId: string,
    requestId: string
  ) {
    if (!UUID.test(authorizationId)) {
      throw new McpAuthorizationServiceError("VALIDATION_FAILED", 400);
    }
    const membership = await this.tenants.resolveMembership(session.userId, tenantId);
    if (!membership) {
      throw new McpAuthorizationServiceError("TENANT_MEMBERSHIP_REQUIRED", 403);
    }

    return withTenantContext(this.database, tenantId, async (tx) => {
      const authorizations = new McpAuthorizationRepository(tx, tenantId);
      const [record] = await authorizations.getAuthorization(authorizationId);
      if (!record) throw new McpAuthorizationServiceError("OAUTH_AUTHORIZATION_NOT_FOUND", 404);

      const selfRevocation = record.userId === session.userId;
      if (!selfRevocation && !tenantActionAllowed(membership.role, "mcp_client.manage")) {
        throw new McpAuthorizationServiceError("AUTHORIZATION_DENIED", 403);
      }

      if (record.revokedAt) {
        return { authorizationId, active: false, revokedAt: record.revokedAt };
      }

      const [revoked] = await authorizations.revokeAuthorization(authorizationId);
      if (!revoked) {
        const [latest] = await authorizations.getAuthorization(authorizationId);
        if (!latest) throw new McpAuthorizationServiceError("OAUTH_AUTHORIZATION_NOT_FOUND", 404);
        return { authorizationId, active: false, revokedAt: latest.revokedAt };
      }

      await new AuditLogRepository(tx, tenantId).append({
        actorType: "user",
        actorUserId: session.userId,
        action: "oauth.authorization.revoke",
        resourceType: "oauth_authorization",
        resourceId: authorizationId,
        outcome: "success",
        requestId,
        metadata: {
          mcpClientId: record.mcpClientId,
          externalClientId: record.externalClientId,
          scopes: record.scopes,
          selfRevocation
        }
      });

      return { authorizationId, active: false, revokedAt: revoked.revokedAt };
    });
  }
}
