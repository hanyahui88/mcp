import type { NextRequest } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { ApiRequestError, apiOk } from "@/server/api-response";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => key !== "token") ||
        typeof (body as Record<string, unknown>).token !== "string") {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "邀请接受参数不合法");
    }
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const member = await new TenantService(tenants).acceptInvitation(session, (body as { token: string }).token);
      return apiOk({ member }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
