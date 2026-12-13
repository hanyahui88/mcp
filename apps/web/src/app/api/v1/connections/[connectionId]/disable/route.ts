import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withConnectionRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ connectionId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { connectionId } = await context.params;
    return withConnectionRuntime(async ({ connections }) =>
      apiOk({ connection: await connections.setStatus(
        session, tenantId, connectionId, "disabled", requestId
      ) }, requestId));
  });
}