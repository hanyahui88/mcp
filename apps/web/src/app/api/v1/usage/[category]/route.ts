import type { NextRequest } from "next/server";
import { apiOk, ApiRequestError } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withUsageRuntime } from "@/server/identity";
import { parseUsageQuery } from "@/server/usage-query";
import type { UsageCategory } from "@/modules/usage/usage-service";

export const runtime = "nodejs";

const CATEGORIES = new Set<UsageCategory>(["tools", "models", "storage"]);

/** 按工具调用、模型 Token、存储用量读取租户统计。 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ category: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { category } = await context.params;
    if (!CATEGORIES.has(category as UsageCategory)) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "未知的用量分类");
    }
    const query = parseUsageQuery(request);
    return withUsageRuntime(async ({ usage }) =>
      apiOk(await usage.category(session, tenantId, category as UsageCategory, query, requestId), requestId));
  });
}