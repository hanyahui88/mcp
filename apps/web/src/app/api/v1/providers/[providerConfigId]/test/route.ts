import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withProviderRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 使用当前用户可用 Key 测试 Provider；Key 与上游正文不返回。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ providerConfigId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { providerConfigId } = await context.params;
    return withProviderRuntime(async ({ credentials }) =>
      apiOk(await credentials.testProvider(session, tenantId, providerConfigId, requestId), requestId));
  });
}