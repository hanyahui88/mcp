import type { NextRequest } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { apiOk, ApiRequestError } from "@/server/api-response";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

/** 当前用户资料、OIDC 身份和服务端确认的可用租户。 */
export async function GET(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const items = await new TenantService(tenants).list(session.userId);
      return apiOk({
        user: { id: session.userId, displayName: session.displayName, email: session.emailSnapshot },
        identity: { issuer: session.issuer, subject: session.subject },
        session: { expiresAt: session.expiresAt.toISOString() },
        tenants: items
      }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
