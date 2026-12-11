import { type NextRequest, NextResponse } from "next/server";
import { ToolConfirmationError } from "@/modules/tools/execution/tool-execution-confirmation-service";
import { withToolExecutionRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
import { TenantService } from "@/modules/tenant/tenant-service";

export const runtime = "nodejs";

/** 明确的用户批准动作；成功后 Token 只返回一次，后续必须由执行请求消费。 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ challengeId: string }> }
) {
  const requestId = getRequestId(request);
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return NextResponse.json({ error: "ORIGIN_NOT_ALLOWED", requestId }, {
      status: 403, headers: { "cache-control": "no-store" }
    });
  }
  try {
    const { challengeId } = await params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challengeId)) {
      return NextResponse.json({ error: "TOOL_CONFIRMATION_INVALID_OR_EXPIRED", requestId }, {
        status: 403, headers: { "cache-control": "no-store" }
      });
    }
    const tenantId = request.cookies.get("mcp_tenant_id")?.value;
    if (!tenantId) return NextResponse.json({ error: "TENANT_NOT_SELECTED", requestId }, {
      status: 404, headers: { "cache-control": "no-store" }
    });
    return await withToolExecutionRuntime(async ({ identity, tenants, confirmations }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED", requestId }, {
        status: 401, headers: { "cache-control": "no-store" }
      });
      const { context } = await new TenantService(tenants).authorize(session, tenantId, requestId);
      const issued = await confirmations.approveConfirmation(context, challengeId);
      return NextResponse.json(issued, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) {
    if (error instanceof ToolConfirmationError) {
      return NextResponse.json({ error: error.code, requestId }, {
        status: error.status, headers: { "cache-control": "no-store" }
      });
    }
    return tenantErrorResponse(error);
  }
}
