import { type NextRequest, NextResponse } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
export const runtime = "nodejs";

export async function POST(request: NextRequest, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const { tenantId } = await context.params;
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body as object).some((key) => !["email", "role"].includes(key)) ||
        typeof (body as Record<string, unknown>).email !== "string" ||
        !["admin", "member"].includes(String((body as Record<string, unknown>).role))) {
      return NextResponse.json({ error: "VALIDATION_FAILED" }, { status: 400 });
    }
    const value = body as { email: string; role: "admin" | "member" };
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const invitation = await new TenantService(tenants).invite(session, tenantId, value.email, value.role, getRequestId(request));
      return NextResponse.json({ invitation }, { status: 201, headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return tenantErrorResponse(error); }
}
