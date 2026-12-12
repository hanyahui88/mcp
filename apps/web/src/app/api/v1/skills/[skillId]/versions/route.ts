import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withSkillRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ skillId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { skillId } = await context.params;
    return withSkillRuntime(async ({ service }) => {
      const detail = await service.getTenantSkill(session, tenantId, skillId, requestId);
      return apiOk({ items: detail.versions }, requestId);
    });
  });
}
