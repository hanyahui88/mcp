import type { NextRequest } from "next/server";
import { ConnectionCredentialReplaceRequestSchema } from "@mcp/contracts";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withCredentialRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 验证并原子替换凭证；scope 与归属保持不变。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ credentialId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const parsed = ConnectionCredentialReplaceRequestSchema.safeParse(body);
    if (!parsed.success) throw new ApiRequestError("VALIDATION_FAILED", 400, "凭证请求不合法");
    const { credentialId } = await context.params;
    return withCredentialRuntime(async ({ credentials }) =>
      apiOk(await credentials.replaceCredential(session, tenantId, credentialId, parsed.data, requestId), requestId));
  });
}