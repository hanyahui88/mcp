import type { NextRequest } from "next/server";
import { ApiRequestError } from "@/server/api-response";

/** 用量查询参数；limit 上限 500，时间由服务层再次校验。 */
export function parseUsageQuery(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const limitValue = params.get("limit");
  const limit = limitValue === null ? undefined : Number(limitValue);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 500)) {
    throw new ApiRequestError("VALIDATION_FAILED", 400, "limit 必须在 1 到 500 之间");
  }
  return {
    limit,
    ...(params.get("from") ? { from: params.get("from")! } : {}),
    ...(params.get("to") ? { to: params.get("to")! } : {})
  };
}