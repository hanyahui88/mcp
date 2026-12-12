import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withToolRegistryRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ toolId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { toolId } = await context.params;
    return withToolRegistryRuntime(async ({ registry }) =>
      apiOk(await registry.setTenantStatus(session, tenantId, toolId, "deprecated", requestId), requestId));
  });
}
