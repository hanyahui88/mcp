import { type NextRequest, NextResponse } from "next/server";
import { ToolExecutionCommandSchema } from "@mcp/contracts";
import { TenantService } from "@/modules/tenant/tenant-service";
import { ToolExecutionServiceError } from "@/modules/tools/execution/tool-execution-service";
import { withToolExecutionRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

/** Web Runtime 与后台调用的统一执行入口；身份只来自 Session Cookie 和当前成员关系。 */
export async function POST(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    const tenantId = request.cookies.get("mcp_tenant_id")?.value;
    if (!tenantId) return NextResponse.json({ error: "TENANT_NOT_SELECTED" }, {
      status: 404, headers: { "cache-control": "no-store" }
    });
    const body: unknown = await request.json();
    const command = ToolExecutionCommandSchema.parse(body);
    return await withToolExecutionRuntime(async ({ identity, tenants, toolExecution }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, {
        status: 401, headers: { "cache-control": "no-store" }
      });
      const { context } = await new TenantService(tenants).authorize(session, tenantId, requestId);
      const result = await toolExecution.execute(context, command);
      return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) {
    if (error instanceof ToolExecutionServiceError) {
      return NextResponse.json({ error: error.code, requestId }, {
        status: error.status, headers: { "cache-control": "no-store" }
      });
    }
    if (error instanceof Error && error.name === "ZodError") {
      return NextResponse.json({ error: "TOOL_COMMAND_INVALID", requestId }, {
        status: 400, headers: { "cache-control": "no-store" }
      });
    }
    return tenantErrorResponse(error);
  }
}
