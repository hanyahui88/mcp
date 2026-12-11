import { type NextRequest, NextResponse } from "next/server";
import { TaskRepository, withTenantContext } from "@mcp/database";
import { TenantService } from "@/modules/tenant/tenant-service";
import { withToolExecutionRuntime } from "@/server/identity";
import { getRequestId, requirePlatformSession, tenantErrorResponse } from "@/server/tenant-http";

export const runtime = "nodejs";

/** 仅任务创建者可取消；取消状态写 PostgreSQL，Worker 通过 AbortSignal 轮询传播。 */
export async function POST(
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
        const repository = new TaskRepository(transaction, tenantId);
        const [task] = await repository.getById(taskId);
        if (!task || task.createdBy !== session.userId) {
          return NextResponse.json({ error: "TASK_NOT_FOUND", requestId }, { status: 404 });
        }
        if (task.status === "succeeded" || task.status === "failed" ||
            task.status === "cancelled" || task.status === "expired") {
          return NextResponse.json({ taskId, status: task.status }, {
            status: 200, headers: { "cache-control": "no-store" }
          });
        }
        const [cancelled] = await repository.cancel(taskId);
        return NextResponse.json({
          taskId,
          status: cancelled?.status ?? task.status,
          cancellationRequested: Boolean(cancelled)
        }, { status: 202, headers: { "cache-control": "no-store" } });
      });
    });
  } catch (error) {
    return tenantErrorResponse(error);
  }
}
