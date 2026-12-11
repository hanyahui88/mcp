import { type NextRequest, NextResponse } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { withTenantRuntime } from "@/server/identity";
import { requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body as object).some((key) => key !== "token") ||
        typeof (body as Record<string, unknown>).token !== "string") {
      return NextResponse.json({ error: "VALIDATION_FAILED" }, { status: 400 });
    }
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const member = await new TenantService(tenants).acceptInvitation(session, (body as { token: string }).token);
      return NextResponse.json({ member }, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return tenantErrorResponse(error); }
}
