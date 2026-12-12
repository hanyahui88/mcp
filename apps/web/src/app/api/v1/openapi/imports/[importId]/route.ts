import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withOpenApiImportJobRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ importId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { importId } = await context.params;
    return withOpenApiImportJobRuntime(({ imports }) =>
      imports.get(session, tenantId, importId)
        .then((result) => apiOk(result, requestId)));
  });
}
