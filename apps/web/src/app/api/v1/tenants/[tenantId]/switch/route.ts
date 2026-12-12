import type { NextRequest } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { ApiRequestError, apiOk } from "@/server/api-response";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

export async function POST(request: NextRequest, context: { params: Promise<{ tenantId: string }> }) {
  const requestId = getRequestId(request);
  try {
    const { tenantId } = await context.params;
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const { actor } = await new TenantService(tenants).authorize(session, tenantId, requestId);
      const response = apiOk({ tenantId, role: actor.role }, requestId);
      response.cookies.set("mcp_tenant_id", tenantId, {
        httpOnly: true, secure: process.env.NODE_ENV === "production",
        sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30
      });
      return response;
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
