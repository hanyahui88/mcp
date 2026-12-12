import type { NextRequest } from "next/server";
import { z } from "zod";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withToolRegistryRuntime } from "@/server/identity";

export const runtime = "nodejs";
const RollbackSchema = z.object({ versionId: z.string().uuid() }).strict();

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ toolId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const parsed = RollbackSchema.safeParse(body);
    if (!parsed.success) throw new ApiRequestError("VALIDATION_FAILED", 400, "回滚请求不合法");
    const { toolId } = await context.params;
    return withToolRegistryRuntime(async ({ registry }) =>
      apiOk(await registry.rollbackTenant(session, tenantId, toolId, parsed.data.versionId, requestId), requestId));
  });
}
