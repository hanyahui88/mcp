import type { NextRequest } from "next/server";
import { OpenApiImportSelectionSchema } from "@mcp/contracts";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withOpenApiImportJobRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 保存候选选择；后续 Draft 生成只处理被选中的操作。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ importId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const parsed = OpenApiImportSelectionSchema.safeParse(body);
    if (!parsed.success) throw new ApiRequestError("VALIDATION_FAILED", 400, "选择请求不合法");
    const { importId } = await context.params;
    return withOpenApiImportJobRuntime(async ({ imports }) =>
      apiOk(await imports.select(session, tenantId, importId, parsed.data), requestId));
  });
}