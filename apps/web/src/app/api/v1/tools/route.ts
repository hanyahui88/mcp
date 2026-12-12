import type { NextRequest } from "next/server";
import { apiOk, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withToolRegistryRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) =>
    withToolRegistryRuntime(async ({ registry }) =>
      apiOk({ items: await registry.discover(session, tenantId, requestId) }, requestId)));
}

export async function POST(request: NextRequest) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    return withToolRegistryRuntime(async ({ registry }) =>
      apiOk(await registry.createTenantDraft(session, tenantId, body, requestId), requestId, 201));
  });
}
