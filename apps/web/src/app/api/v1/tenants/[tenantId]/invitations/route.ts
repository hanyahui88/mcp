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
      const items = await new TenantService(tenants).listInvitations(session, tenantId, requestId);
      return apiOk({ items }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}

export async function POST(request: NextRequest, context: { params: Promise<{ tenantId: string }> }) {
  const requestId = getRequestId(request);
  try {
    const { tenantId } = await context.params;
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => !["email", "role"].includes(key)) ||
        typeof (body as Record<string, unknown>).email !== "string" ||
        !["admin", "member"].includes(String((body as Record<string, unknown>).role))) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "邀请参数不合法");
    }
    const value = body as { email: string; role: "admin" | "member" };
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const invitation = await new TenantService(tenants).invite(session, tenantId, value.email, value.role, requestId);
      return apiOk({ invitation }, requestId, 201);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
