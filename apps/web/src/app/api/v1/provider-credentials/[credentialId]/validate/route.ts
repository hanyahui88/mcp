import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withProviderRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 重新验证 BYOK Key；失败只更新状态，不回退共享 Key。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ credentialId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { credentialId } = await context.params;
    return withProviderRuntime(async ({ credentials }) =>
      apiOk(await credentials.validateCredentialById(session, tenantId, credentialId, requestId), requestId));
  });
}