import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withMcpAuthorizationRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ authorizationId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { authorizationId } = await context.params;
    return withMcpAuthorizationRuntime(async ({ authorizations }) =>
      apiOk(await authorizations.revoke(session, tenantId, authorizationId, requestId), requestId));
  });
}
