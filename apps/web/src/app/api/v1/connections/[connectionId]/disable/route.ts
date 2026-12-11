import { type NextRequest, NextResponse } from "next/server";
import { withConnectionRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
export const runtime = "nodejs";

export async function POST(request: NextRequest, context: { params: Promise<{ connectionId: string }> }) {
  try {
    const tenantId = request.cookies.get("mcp_tenant_id")?.value;
    if (!tenantId) return NextResponse.json({ error: "TENANT_NOT_SELECTED" }, { status: 404 });
    const { connectionId } = await context.params;
    return await withConnectionRuntime(async ({ identity, connections }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const connection = await connections.setStatus(session, tenantId, connectionId, "disabled", getRequestId(request));
      return NextResponse.json({ connection }, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) { return tenantErrorResponse(error); }
}
