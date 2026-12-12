import type { NextRequest } from "next/server";
import { z } from "zod";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withSkillRuntime } from "@/server/identity";

export const runtime = "nodejs";
const PublishSchema = z.object({ version: z.number().int().min(1) }).strict();

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ skillId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const parsed = PublishSchema.safeParse(body);
    if (!parsed.success) throw new ApiRequestError("VALIDATION_FAILED", 400, "发布请求不合法");
    const { skillId } = await context.params;
    return withSkillRuntime(async ({ service }) =>
      apiOk(await service.publishTenant(session, tenantId, skillId, parsed.data.version, requestId), requestId));
  });
}
