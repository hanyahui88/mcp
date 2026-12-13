import type { NextRequest } from "next/server";
import { ToolTestRequestSchema } from "@mcp/contracts";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import {
  resolveTenantContextForSession,
  withToolExecutionRuntime,
  withToolRegistryRuntime
} from "@/server/identity";

export const runtime = "nodejs";

/** 受控测试执行：只接受业务参数，走与正式调用相同的 ToolExecutionService。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ toolId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const parsed = ToolTestRequestSchema.safeParse(body);
    if (!parsed.success) throw new ApiRequestError("VALIDATION_FAILED", 400, "测试请求不合法");
    const { toolId } = await context.params;
    const { tool } = await withToolRegistryRuntime(({ registry }) =>
      registry.getTool(session, tenantId, toolId, requestId));
    if (tool.status !== "published") {
      throw new ApiRequestError("TOOL_NOT_PUBLISHED", 409, "只有已发布工具可以测试执行");
    }
    const tenantContext = await resolveTenantContextForSession(session, tenantId, requestId);
    return withToolExecutionRuntime(async ({ toolExecution }) => apiOk({
      result: await toolExecution.execute(tenantContext, {
        toolName: `${tool.namespace}.${tool.externalName}`,
        arguments: parsed.data.arguments
      })
    }, requestId));
  });
}