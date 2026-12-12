import type { NextRequest } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { ApiRequestError, apiOk } from "@/server/api-response";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

/** Cookie 仅用于选择租户；每次读取均重新验证 Session 和成员关系。 */
export async function GET(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    const tenantId = request.cookies.get("mcp_tenant_id")?.value;
    if (!tenantId) throw new ApiRequestError("TENANT_NOT_SELECTED", 404, "请先选择租户");
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const { context, actor } = await new TenantService(tenants).authorize(session, tenantId, requestId);
      return apiOk({
        tenantId: context.tenantId, role: actor.role,
        expiresAt: new Date(context.expiresAt).toISOString()
      }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
