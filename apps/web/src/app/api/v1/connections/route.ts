import type { NextRequest } from "next/server";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withConnectionRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) =>
    withConnectionRuntime(async ({ connections }) =>
      apiOk({ items: await connections.list(session, tenantId, requestId) }, requestId)));
}

export async function POST(request: NextRequest) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    return withConnectionRuntime(async ({ connections }) =>
      apiOk({ connection: await connections.create(session, tenantId, body, requestId) }, requestId, 201));
  });
}