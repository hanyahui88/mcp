import { createTenantContext, type TenantContext } from "@mcp/core";
import {
  McpAuthorizationRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import type { PlatformSession } from "@/modules/identity/identity-service";
import {
  InternalServiceAuthError,
  type InternalServiceAuthenticator,
  type InternalServiceClaims
} from "@mcp/contracts";

/** 由内部服务令牌声明重建平台会话；Web 仍会重新检查成员与授权状态。 */
export function platformSessionFromClaims(claims: InternalServiceClaims): PlatformSession {
  return {
    sessionId: claims.jti,
    userId: claims.userId,
    issuer: claims.issuer,
    subject: claims.subject,
    displayName: "",
    emailSnapshot: null,
    expiresAt: new Date(claims.exp * 1000)
  };
}

/** 仅使用服务端验证后的声明构造租户上下文。 */
export function tenantContextFromClaims(claims: InternalServiceClaims): TenantContext {
  return createTenantContext({
    tenantId: claims.tenantId,
    userId: claims.userId,
    issuer: claims.issuer,
    platformSubject: claims.subject,
    ...(claims.clientId ? { clientId: claims.clientId } : {}),
    ...(claims.authorizationId ? { authorizationId: claims.authorizationId } : {}),
    scopes: claims.scopes,
    requestId: claims.requestId,
    expiresAt: claims.exp * 1000
  });
}

/**
 * 复核 MCP 授权与 Scope。
 *
 * 如果令牌携带 authorizationId，必须以数据库当前记录为准（未撤销、未过期、
 * 租户/用户匹配且包含所需 Scope）；不允许仅凭内部服务声明的 Scope 放行。
 */
export async function assertMcpAuthorization(
  database: Database,
  claims: InternalServiceClaims,
  requiredScope: "tools:read" | "tools:call"
): Promise<void> {
  if (!claims.scopes.includes(requiredScope)) {
    throw new InternalServiceAuthError("AUTHORIZATION_DENIED", 403, "缺少 MCP Scope");
  }
  if (!claims.authorizationId) return;
  const record = await withTenantContext(database, claims.tenantId, (tx) =>
    new McpAuthorizationRepository(tx, claims.tenantId)
      .findActiveAuthorization(claims.authorizationId as string, claims.userId));
  if (!record || !Array.isArray(record.scopes) || !record.scopes.includes(requiredScope)) {
    throw new InternalServiceAuthError("AUTHORIZATION_REVOKED", 403, "MCP 授权已撤销或 Scope 不足");
  }
}

/** 统一解析 Authorization 头并验证 method/path/body 绑定。 */
export async function authenticateInternal(
  authenticator: InternalServiceAuthenticator,
  request: Request,
  body: string
): Promise<InternalServiceClaims> {
  const path = new URL(request.url).pathname;
  return authenticator.authenticate({
    authorization: request.headers.get("authorization") ?? undefined,
    method: request.method,
    path,
    body
  });
}