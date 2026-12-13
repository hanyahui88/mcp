import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withOpenApiImportJobRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 成功导入的候选 API；文档正文不返回。 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ importId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { importId } = await context.params;
    return withOpenApiImportJobRuntime(async ({ imports }) =>
      apiOk(await imports.candidates(session, tenantId, importId), requestId));
  });
}