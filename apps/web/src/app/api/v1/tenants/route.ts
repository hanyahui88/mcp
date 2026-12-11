import { type NextRequest, NextResponse } from "next/server";
import { TenantService } from "@/modules/tenant/tenant-service";
import { withTenantRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const items = await new TenantService(tenants).list(session.userId);
      return NextResponse.json({ items }, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return tenantErrorResponse(error); }
}

export async function POST(request: NextRequest) {
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "VALIDATION_FAILED" }, { status: 400 });
    }
    const value = body as Record<string, unknown>;
    if (Object.keys(value).some((key) => !["name", "slug"].includes(key)) ||
        typeof value.name !== "string" || typeof value.slug !== "string") {
      return NextResponse.json({ error: "VALIDATION_FAILED" }, { status: 400 });
    }
    return await withTenantRuntime(async ({ identity, tenants }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const tenant = await new TenantService(tenants).create({ userId: session.userId, name: value.name as string, slug: value.slug as string });
      const response = NextResponse.json({ tenant }, { status: 201, headers: { "cache-control": "no-store" } });
      response.cookies.set("mcp_tenant_id", tenant.id, {
        httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30
      });
      return response;
    });
  } catch (error) { return tenantErrorResponse(error); }
}
