import type { NextRequest } from "next/server";
import { apiOk, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withConnectionRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ connectionId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { connectionId } = await context.params;
    return withConnectionRuntime(async ({ connections }) =>
      apiOk({ connection: await connections.get(session, tenantId, connectionId, requestId) }, requestId));
  });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ connectionId: string }> }
) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    const { connectionId } = await context.params;
    return withConnectionRuntime(async ({ connections }) =>
      apiOk({ connection: await connections.update(session, tenantId, connectionId, body, requestId) }, requestId));
  });
}