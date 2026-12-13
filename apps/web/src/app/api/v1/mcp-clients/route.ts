import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withMcpAuthorizationRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 当前租户可见的 MCP 客户端；不包含 Secret。 */
export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) =>
    withMcpAuthorizationRuntime(async ({ authorizations }) =>
      apiOk({ items: await authorizations.listClients(session, tenantId) }, requestId)));
}