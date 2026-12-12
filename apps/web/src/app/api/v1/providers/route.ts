import type { NextRequest } from "next/server";
import { apiOk, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withProviderRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 当前租户 Provider 配置列表；成员可读，不返回任何密钥。 */
export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) =>
    withProviderRuntime(async ({ configs }) =>
      apiOk({ items: await configs.list(session, tenantId, requestId) }, requestId)));
}

/** 创建 Provider 配置；仅 Owner/Admin。 */
export async function POST(request: NextRequest) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    return withProviderRuntime(async ({ configs }) =>
      apiOk(await configs.create(session, tenantId, body, requestId), requestId, 201));
  });
}
