import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withCredentialRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 通过安全 Connector 重新验证已有凭证；失败只更新状态，不回退其他凭证。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ credentialId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { credentialId } = await context.params;
    return withCredentialRuntime(async ({ credentials }) =>
      apiOk(await credentials.validateCredential(session, tenantId, credentialId, requestId), requestId));
  });
}