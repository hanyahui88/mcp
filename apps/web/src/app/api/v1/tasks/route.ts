import type { NextRequest } from "next/server";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withTaskRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const limit = Number(request.nextUrl.searchParams.get("limit") ?? "50");
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "limit 不合法");
    }
    return withTaskRuntime(async ({ tasks }) =>
      apiOk({ items: await tasks.list(session, tenantId, requestId, limit) }, requestId));
  });
}

export async function POST(request: NextRequest) {
  const body = await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "任务请求必须是对象");
    }
    const value = { ...(body as Record<string, unknown>) };
    const headerKey = request.headers.get("idempotency-key");
    if (headerKey) {
      if (value.idempotencyKey !== undefined && value.idempotencyKey !== headerKey) {
        throw new ApiRequestError("VALIDATION_FAILED", 400, "幂等键不一致");
      }
      value.idempotencyKey = headerKey;
    }
    return withTaskRuntime(async ({ tasks }) =>
      apiOk(await tasks.create(session, tenantId, value, requestId), requestId, 202));
  });
}
