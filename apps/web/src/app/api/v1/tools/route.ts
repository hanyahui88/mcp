import type { NextRequest } from "next/server";
import { apiOk, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withToolRegistryRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) =>
    withToolRegistryRuntime(async ({ registry }) =>
      apiOk(await registry.listTenantTools(session, tenantId, requestId).then(({ tenantTools, discoverableTools }) => {
        const items = new Map<string, (typeof tenantTools)[number] | (typeof discoverableTools)[number]>();
        for (const tool of tenantTools) items.set(tool.id, tool);
        for (const tool of discoverableTools) if (!items.has(tool.id)) items.set(tool.id, tool);
        return { items: [...items.values()] };
      }), requestId)));
}

export async function POST(request: NextRequest) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    return withToolRegistryRuntime(async ({ registry }) =>
      apiOk(await registry.createTenantDraft(session, tenantId, body, requestId), requestId, 201));
  });
}
