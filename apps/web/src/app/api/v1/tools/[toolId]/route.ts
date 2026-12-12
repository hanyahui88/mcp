import type { NextRequest } from "next/server";
import { apiOk, readJsonBody } from "@/server/api-response";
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
      apiOk(await registry.getTool(session, tenantId, toolId, requestId), requestId));
  });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ toolId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const { toolId } = await context.params;
    return withToolRegistryRuntime(async ({ registry }) =>
      apiOk(await registry.updateTenantDraft(session, tenantId, toolId, body, requestId), requestId));
  });
}
