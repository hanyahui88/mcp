import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withOpenApiImportJobRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 生成租户 Tool Draft；绝不自动发布，重复调用幂等。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ importId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { importId } = await context.params;
    return withOpenApiImportJobRuntime(async ({ imports }) =>
      apiOk(await imports.createDrafts(session, tenantId, importId, requestId), requestId));
  });
}