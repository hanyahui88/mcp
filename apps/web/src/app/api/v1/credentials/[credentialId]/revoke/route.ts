import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withCredentialRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 撤销凭证；个人凭证本人可操作，共享凭证仅 Owner/Admin。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ credentialId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { credentialId } = await context.params;
    return withCredentialRuntime(async ({ credentials }) => {
      // 撤销接口路径不带 connectionId，先按凭证定位连接。
      const located = await credentials.locateCredential(session, tenantId, credentialId, requestId);
      return apiOk(await credentials.revokeCredential(
        session, tenantId, located.connectionId, credentialId, requestId
      ), requestId);
    });
  });
}