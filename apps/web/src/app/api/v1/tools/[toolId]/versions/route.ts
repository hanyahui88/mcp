import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withToolRegistryRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ toolId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { toolId } = await context.params;
    return withToolRegistryRuntime(async ({ registry }) =>
      apiOk({ items: await registry.tenantVersionHistory(session, tenantId, toolId, requestId) }, requestId));
  });
}
