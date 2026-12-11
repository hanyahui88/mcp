import { type NextRequest, NextResponse } from "next/server";
import { ToolConfirmationRequestSchema } from "@mcp/contracts";
import { ToolConfirmationError } from "@/modules/tools/execution/tool-execution-confirmation-service";
import { withToolExecutionRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";
import { TenantService } from "@/modules/tenant/tenant-service";

export const runtime = "nodejs";

/** 创建待确认挑战；只返回将要执行的工具和参数，不会在此处签发授权 Token。 */
export async function POST(request: NextRequest) {
  const requestId = getRequestId(request);
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return NextResponse.json({ error: "ORIGIN_NOT_ALLOWED", requestId }, {
      status: 403, headers: { "cache-control": "no-store" }
    });
  }
  try {
    const command = ToolConfirmationRequestSchema.parse(await request.json());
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
      const challenge = await confirmations.requestConfirmation(context, command);
      return NextResponse.json(challenge, {
        status: 201, headers: { "cache-control": "no-store" }
      });
    });
  } catch (error) {
    if (error instanceof ToolConfirmationError) {
      return NextResponse.json({ error: error.code, requestId }, {
        status: error.status, headers: { "cache-control": "no-store" }
      });
    }
    if (error instanceof Error && error.name === "ZodError") {
      return NextResponse.json({ error: "TOOL_CONFIRMATION_REQUEST_INVALID", requestId }, {
        status: 400, headers: { "cache-control": "no-store" }
      });
    }
    return tenantErrorResponse(error);
  }
}
