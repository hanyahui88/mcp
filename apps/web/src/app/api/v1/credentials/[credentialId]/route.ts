import type { NextRequest } from "next/server";
import { apiNoContent } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withCredentialRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 删除凭证元数据与密文；撤销历史保留在审计日志。 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ credentialId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { credentialId } = await context.params;
    await withCredentialRuntime(async ({ credentials }) =>
      credentials.deleteCredential(session, tenantId, credentialId, requestId));
    return apiNoContent(requestId);
  });
}