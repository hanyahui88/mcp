import { type NextRequest, NextResponse } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
export const runtime = "nodejs";

/** 读取当前 UI 选择的租户；Cookie 只是选择器，必须重新通过 Session + membership 授权。 */
export async function GET(request: NextRequest) {
  try {
    const tenantId = request.cookies.get("mcp_tenant_id")?.value;
    if (!tenantId) return NextResponse.json({ error: "TENANT_NOT_SELECTED" }, { status: 404 });
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const { context, actor } = await new TenantService(tenants).authorize(session, tenantId, getRequestId(request));
      return NextResponse.json({
        tenantId: context.tenantId, role: actor.role,
        expiresAt: new Date(context.expiresAt).toISOString()
      }, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return tenantErrorResponse(error); }
}
