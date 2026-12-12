import type { NextRequest } from "next/server";
import { apiOk, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withProviderRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 修改 Provider 配置（PATCH 语义）；仅 Owner/Admin。 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ providerConfigId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const { providerConfigId } = await context.params;
    return withProviderRuntime(async ({ configs }) =>
      apiOk(await configs.update(session, tenantId, providerConfigId, body, requestId), requestId));
  });
}
