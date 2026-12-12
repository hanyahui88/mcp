import type { NextRequest } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { apiOk, ApiRequestError } from "@/server/api-response";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ tenantId: string }> }
) {
  const requestId = getRequestId(request);
  try {
    const { tenantId } = await context.params;
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const result = await new TenantService(tenants).get(session, tenantId, requestId);
      return apiOk(result, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ tenantId: string }> }
) {
  const requestId = getRequestId(request);
  try {
    const { tenantId } = await context.params;
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => !["name", "slug"].includes(key)) ||
        Object.keys(body).length === 0 ||
        (Object.prototype.hasOwnProperty.call(body, "name") && typeof (body as Record<string, unknown>).name !== "string") ||
        (Object.prototype.hasOwnProperty.call(body, "slug") && typeof (body as Record<string, unknown>).slug !== "string")) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "租户更新参数不合法");
    }
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const tenant = await new TenantService(tenants).update(session, tenantId, body as { name?: string; slug?: string }, requestId);
      return apiOk({ tenant }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
