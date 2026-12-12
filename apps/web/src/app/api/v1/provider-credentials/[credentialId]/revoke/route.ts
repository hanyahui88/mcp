import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withProviderRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 撤销 BYOK Key；配置归属从数据库读取，不信任 query/path 之外的客户端声明。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ credentialId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { credentialId } = await context.params;
    return withProviderRuntime(async ({ credentials }) =>
      apiOk(await credentials.revokeCredentialById(session, tenantId, credentialId, requestId), requestId));
  });
}
