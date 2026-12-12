import type { NextRequest } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { ApiRequestError, apiOk } from "@/server/api-response";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ tenantId: string }> }) {
  const requestId = getRequestId(request);
  try {
    const { tenantId } = await context.params;
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const items = await new TenantService(tenants).listMembers(session, tenantId, requestId);
      return apiOk({ items }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
