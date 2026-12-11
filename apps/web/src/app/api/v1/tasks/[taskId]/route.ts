import { type NextRequest, NextResponse } from "next/server";
import { TaskRepository, withTenantContext } from "@mcp/database";
import { TenantService } from "@/modules/tenant/tenant-service";
import { withToolExecutionRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

/** 任务状态仅对当前租户内的创建者可见；不返回内部上下文快照或执行参数。 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ taskId: string }> }
) {
  const requestId = getRequestId(request);
  const { taskId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(taskId)) {
    return NextResponse.json({ error: "TASK_NOT_FOUND", requestId }, { status: 404 });
  }
  const tenantId = request.cookies.get("mcp_tenant_id")?.value;
  if (!tenantId) return NextResponse.json({ error: "TENANT_NOT_SELECTED", requestId }, { status: 404 });

  try {
    return await withToolExecutionRuntime(async ({ identity, tenants, database }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) return NextResponse.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 });
      await new TenantService(tenants).authorize(session, tenantId, requestId);
      return withTenantContext(database, tenantId, async (transaction) => {
        const [task] = await new TaskRepository(transaction, tenantId).getById(taskId);
        if (!task || task.createdBy !== session.userId) {
          return NextResponse.json({ error: "TASK_NOT_FOUND", requestId }, { status: 404 });
        }
        return NextResponse.json({
          taskId: task.id,
          status: task.status,
          output: task.output,
          error: task.errorCode ? { code: task.errorCode, message: task.errorMessage } : null,
          createdAt: task.createdAt,
          startedAt: task.startedAt,
          completedAt: task.completedAt
        }, { headers: { "cache-control": "no-store" } });
      });
    });
  } catch (error) {
    return tenantErrorResponse(error);
  }
}
