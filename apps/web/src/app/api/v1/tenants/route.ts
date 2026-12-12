import type { NextRequest } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { apiOk, ApiRequestError } from "@/server/api-response";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const items = await new TenantService(tenants).list(session.userId);
      return apiOk({ items }, requestId);
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}

export async function POST(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => !["name", "slug"].includes(key)) ||
        typeof (body as Record<string, unknown>).name !== "string" ||
        typeof (body as Record<string, unknown>).slug !== "string") {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "租户创建参数不合法");
    }
    const value = body as { name: string; slug: string };
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      const tenant = await new TenantService(tenants).create({
        userId: session.userId, name: value.name, slug: value.slug
      });
      const response = apiOk({ tenant }, requestId, 201);
      response.cookies.set("mcp_tenant_id", tenant.id, {
        httpOnly: true, secure: process.env.NODE_ENV === "production",
        sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30
      });
      return response;
    });
  } catch (error) { return tenantErrorResponse(error, requestId); }
}
