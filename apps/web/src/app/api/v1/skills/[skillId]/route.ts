import type { NextRequest } from "next/server";
import { apiOk, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withSkillRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** Skill 详情与版本历史。 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ skillId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { skillId } = await context.params;
    return withSkillRuntime(async ({ service }) =>
      apiOk(await service.getTenantSkill(session, tenantId, skillId, requestId), requestId));
  });
}

/** 修改 Draft 元数据并追加不可变版本；仅 Owner/Admin。 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ skillId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const { skillId } = await context.params;
    return withSkillRuntime(async ({ service }) =>
      apiOk(await service.updateTenantDraft(session, tenantId, skillId, body, requestId), requestId));
  });
}
