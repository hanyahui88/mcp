import type { NextRequest } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { ApiRequestError, apiOk } from "@/server/api-response";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

export async function POST(request: NextRequest, context: { params: Promise<{ tenantId: string; invitationId: string }> }) {
  const requestId = getRequestId(request);
  try {
    const { tenantId, invitationId } = await context.params;
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const invitation = await new TenantService(tenants).revokeInvitation(session, tenantId, invitationId, requestId);
      return apiOk({ invitation }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
