import type { NextRequest } from "next/server";
import { apiOk, ApiRequestError } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withAuditRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 租户审计查询；仅 Owner/Admin，支持动作、资源、结果和时间筛选。 */
export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const params = request.nextUrl.searchParams;
    const limitValue = params.get("limit");
    const limit = limitValue === null ? undefined : Number(limitValue);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 500)) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "limit 必须在 1 到 500 之间");
    }
    const outcome = params.get("outcome");
    if (outcome !== null && !["success", "denied", "failure"].includes(outcome)) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "outcome 不合法");
    }
    return withAuditRuntime(async ({ audit }) => apiOk(await audit.list(session, tenantId, {
      limit,
      ...(params.get("action") ? { action: params.get("action")! } : {}),
      ...(params.get("resourceType") ? { resourceType: params.get("resourceType")! } : {}),
      ...(outcome ? { outcome: outcome as "success" | "denied" | "failure" } : {}),
      ...(params.get("from") ? { from: params.get("from")! } : {}),
      ...(params.get("to") ? { to: params.get("to")! } : {})
    }, requestId), requestId));
  });
}