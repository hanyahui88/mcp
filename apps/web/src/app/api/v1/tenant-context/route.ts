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

/**
 * Dashboard 首次进入时的幂等租户初始化。
 * 只在 Cookie 缺失时选择用户当前有效的第一个成员租户；Cookie 中的租户始终重新授权。
 */
export async function POST(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");

      const service = new TenantService(tenants);
      const currentTenantId = request.cookies.get("mcp_tenant_id")?.value;
      if (currentTenantId) {
        const { actor } = await service.authorize(session, currentTenantId, requestId);
        return apiOk({ selected: true, tenantId: currentTenantId, role: actor.role, initialized: false }, requestId);
      }

      const selected = await service.resolveDefault(session, requestId);
      if (!selected) return apiOk({ selected: false }, requestId);

      const response = apiOk({
        selected: true,
        tenantId: selected.tenantId,
        role: selected.role,
        initialized: true
      }, requestId);
      response.cookies.set("mcp_tenant_id", selected.tenantId, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 60 * 60 * 24 * 30
      });
      return response;
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
