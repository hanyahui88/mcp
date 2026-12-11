import { type NextRequest, NextResponse } from "next/server";
import { ToolExecutionCommandSchema } from "@mcp/contracts";
import { TenantService } from "@/modules/tenant/tenant-service";
import { ToolExecutionTaskError, ToolExecutionTaskService } from "@/modules/tools/execution/tool-execution-task-service";
import { withToolExecutionRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

/** 异步执行入口；Task + Idempotency + Outbox 在同一 PostgreSQL 租户事务提交。 */
export async function POST(request: NextRequest) {
  const requestId = getRequestId(request);
  try {
    const tenantId = request.cookies.get("mcp_tenant_id")?.value;
    if (!tenantId) return NextResponse.json({ error: "TENANT_NOT_SELECTED", requestId }, { status: 404 });
    const command = ToolExecutionCommandSchema.parse(await request.json());

    return await withToolExecutionRuntime(async ({ identity, tenants, database }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      const { context } = await new TenantService(tenants).authorize(session, tenantId, requestId);
      const result = await new ToolExecutionTaskService(database).enqueue(context, command);
      return NextResponse.json(result, {
        status: result.reused ? 200 : 202,
        headers: { "cache-control": "no-store" }
      });
    });
  } catch (error) {
    if (error instanceof ToolExecutionTaskError) {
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
