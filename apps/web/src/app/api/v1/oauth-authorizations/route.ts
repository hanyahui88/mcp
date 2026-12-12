import type { NextRequest } from "next/server";
import { apiOk, ApiRequestError } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withMcpAuthorizationRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const limit = Number(request.nextUrl.searchParams.get("limit") ?? "100");
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "limit 不合法");
    }
    return withMcpAuthorizationRuntime(async ({ authorizations }) =>
      apiOk({ items: await authorizations.list(session, tenantId, limit) }, requestId));
  });
}
