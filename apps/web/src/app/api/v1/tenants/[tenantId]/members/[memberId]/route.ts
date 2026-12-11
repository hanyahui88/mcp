import { type NextRequest, NextResponse } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
export const runtime = "nodejs";

export async function PATCH(request: NextRequest, context: { params: Promise<{ tenantId: string; memberId: string }> }) {
  try {
    const { tenantId, memberId } = await context.params;
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body as object).some((key) => key !== "role") ||
        !["owner", "admin", "member"].includes(String((body as Record<string, unknown>).role))) {
      return NextResponse.json({ error: "VALIDATION_FAILED" }, { status: 400 });
    }
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const member = await new TenantService(tenants).changeRole(session, tenantId, memberId,
        (body as { role: "owner" | "admin" | "member" }).role, getRequestId(request));
      return NextResponse.json({ member }, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return tenantErrorResponse(error); }
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ tenantId: string; memberId: string }> }) {
  try {
    const { tenantId, memberId } = await context.params;
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const member = await new TenantService(tenants).removeMember(session, tenantId, memberId, getRequestId(request));
      return NextResponse.json({ member }, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return tenantErrorResponse(error); }
}
