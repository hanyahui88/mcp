import type { NextRequest } from "next/server";
import { apiOk, ApiRequestError, readJsonBody } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withOpenApiImportJobRuntime } from "@/server/identity";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  const body = declaredLength > 1_114_112
    ? new ApiRequestError("REQUEST_TOO_LARGE", 413, "OpenAPI 导入请求超过允许的大小")
    : await readJsonBody(request).catch((error: unknown) => error);
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    if (body instanceof Error) throw body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "OpenAPI 导入请求必须是对象");
    }
    return withOpenApiImportJobRuntime(({ imports }) =>
      imports.create(session, tenantId, body as never, requestId)
        .then((result) => apiOk(result, requestId, 202)));
  });
}
