import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withUsageRuntime } from "@/server/identity";
import { parseUsageQuery } from "@/server/usage-query";

export const runtime = "nodejs";

/** 租户用量汇总；默认最近 30 天。 */
export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) =>
    withUsageRuntime(async ({ usage }) =>
      apiOk(await usage.summary(session, tenantId, parseUsageQuery(request), requestId), requestId)));
}