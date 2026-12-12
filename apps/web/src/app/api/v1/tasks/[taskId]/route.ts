import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withTaskRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ taskId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { taskId } = await context.params;
    return withTaskRuntime(async ({ tasks }) =>
      apiOk(await tasks.get(session, tenantId, taskId, requestId), requestId));
  });
}
