import { type NextRequest, NextResponse } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
export const runtime = "nodejs";

export async function POST(request: NextRequest, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const { tenantId } = await context.params;
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      await new TenantService(tenants).authorize(session, tenantId, getRequestId(request));
      const response = NextResponse.json({ success: true, tenantId }, { headers: { "cache-control": "no-store" } });
      response.cookies.set("mcp_tenant_id", tenantId, {
        httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30
      });
      return response;
    });
  } catch (error) { return tenantErrorResponse(error); }
}
