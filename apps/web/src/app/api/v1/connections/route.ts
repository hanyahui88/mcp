import { type NextRequest, NextResponse } from "next/server";
import { withConnectionRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const tenantId = request.cookies.get("mcp_tenant_id")?.value;
    if (!tenantId) return NextResponse.json({ error: "TENANT_NOT_SELECTED" }, { status: 404 });
    return await withConnectionRuntime(async ({ identity, connections }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const items = await connections.list(session, tenantId, getRequestId(request));
      return NextResponse.json({ items }, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return tenantErrorResponse(error); }
}

export async function POST(request: NextRequest) {
  try {
    const tenantId = request.cookies.get("mcp_tenant_id")?.value;
    if (!tenantId) return NextResponse.json({ error: "TENANT_NOT_SELECTED" }, { status: 404 });
    const body: unknown = await request.json();
    return await withConnectionRuntime(async ({ identity, connections }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const connection = await connections.create(session, tenantId, body, getRequestId(request));
      return NextResponse.json({ connection }, { status: 201, headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return tenantErrorResponse(error); }
}
