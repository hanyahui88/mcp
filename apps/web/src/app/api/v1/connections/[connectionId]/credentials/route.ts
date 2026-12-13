import type { NextRequest } from "next/server";
import { ConnectionCredentialCreateRequestSchema } from "@mcp/contracts";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withCredentialRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 脱敏凭证列表；Member 仅可见共享凭证与本人个人凭证。 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ connectionId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { connectionId } = await context.params;
    return withCredentialRuntime(async ({ credentials }) =>
      apiOk(await credentials.listCredentials(session, tenantId, connectionId, requestId), requestId));
  });
}

/** 添加/替换个人或租户共享业务凭证；共享凭证仅 Owner/Admin。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ connectionId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const parsed = ConnectionCredentialCreateRequestSchema.safeParse(body);
    if (!parsed.success) throw new ApiRequestError("VALIDATION_FAILED", 400, "凭证请求不合法");
    const { connectionId } = await context.params;
    return withCredentialRuntime(async ({ credentials }) =>
      apiOk(await credentials.setCredential(session, tenantId, connectionId, parsed.data, requestId), requestId, 201));
  });
}