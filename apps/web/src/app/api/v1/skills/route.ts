import type { NextRequest } from "next/server";
import { apiOk, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withSkillRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 当前租户可发现 Skill（含本租户 Draft）；成员可读。 */
export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) =>
    withSkillRuntime(async ({ service }) =>
      apiOk({ items: await service.listVisible(session, tenantId, requestId) }, requestId)));
}

/** 创建租户 Skill Draft；仅 Owner/Admin。 */
export async function POST(request: NextRequest) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    return withSkillRuntime(async ({ service }) =>
      apiOk(await service.createTenantDraft(session, tenantId, body, requestId), requestId, 201));
  });
}
