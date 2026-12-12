import type { NextRequest } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { ApiRequestError, apiOk } from "@/server/api-response";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

export async function PATCH(request: NextRequest, context: { params: Promise<{ tenantId: string; memberId: string }> }) {
  const requestId = getRequestId(request);
  try {
    const { tenantId, memberId } = await context.params;
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => key !== "role") ||
        !["owner", "admin", "member"].includes(String((body as Record<string, unknown>).role))) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "成员角色参数不合法");
    }
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const member = await new TenantService(tenants).changeRole(session, tenantId, memberId,
        (body as { role: "owner" | "admin" | "member" }).role, requestId);
      return apiOk({ member }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ tenantId: string; memberId: string }> }) {
  const requestId = getRequestId(request);
  try {
    const { tenantId, memberId } = await context.params;
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const member = await new TenantService(tenants).removeMember(session, tenantId, memberId, requestId);
      return apiOk({ member }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
