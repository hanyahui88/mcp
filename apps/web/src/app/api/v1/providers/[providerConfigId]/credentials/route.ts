import type { NextRequest } from "next/server";
import { ProviderCredentialCreateRequestSchema } from "@mcp/contracts";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withProviderRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 凭证状态列表；只返回脱敏状态。 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ providerConfigId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { providerConfigId } = await context.params;
    return withProviderRuntime(async ({ credentials }) =>
      apiOk({ items: await credentials.listCredentials(session, tenantId, providerConfigId, requestId) }, requestId));
  });
}

/** 添加/替换个人或租户共享 BYOK Key；共享 Key 仅 Owner/Admin。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ providerConfigId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const parsed = ProviderCredentialCreateRequestSchema.safeParse(body);
    if (!parsed.success) throw new ApiRequestError("VALIDATION_FAILED", 400, "凭证请求不合法");
    const { providerConfigId } = await context.params;
    return withProviderRuntime(async ({ credentials }) =>
      apiOk(await credentials.setCredential(session, tenantId, providerConfigId,
        parsed.data, requestId), requestId, 201));
  });
}
