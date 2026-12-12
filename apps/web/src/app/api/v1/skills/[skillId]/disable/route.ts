import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withSkillRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ skillId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { skillId } = await context.params;
    return withSkillRuntime(async ({ service }) =>
      apiOk(await service.disableTenant(session, tenantId, skillId, requestId), requestId));
  });
}
