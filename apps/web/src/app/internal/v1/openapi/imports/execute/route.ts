import type { NextRequest } from "next/server";
import { ApiRequestError, apiError, apiOk, readRawBody, resolveRequestId } from "@/server/api-response";
import { getInternalServiceAuthenticator, withOpenApiImportJobRuntime } from "@/server/identity";
import { authenticateInternal } from "@/server/internal-api";

export const runtime = "nodejs";
const WORKER_SERVICE_USER_ID = "00000000-0000-4000-8000-000000000008";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** 仅供 Worker 调用；租户、创建者、源文档和导入状态均从数据库重建。 */
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    const raw = await readRawBody(request);
    const claims = await authenticateInternal(getInternalServiceAuthenticator(), request, raw);
    if (claims.serviceId !== "worker" || claims.issuer !== "worker.internal" ||
        !claims.subject.startsWith("worker:") || !claims.scopes.includes("openapi:import") ||
        claims.userId !== WORKER_SERVICE_USER_ID || claims.authorizationId !== undefined) {
      throw new ApiRequestError("AUTHORIZATION_DENIED", 403, "仅允许 Worker 服务执行 OpenAPI 导入");
    }
    if (claims.requestId !== requestId) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "requestId 与内部服务声明不一致");
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体不是合法 JSON");
    }
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        typeof (value as Record<string, unknown>).importId !== "string" ||
        !UUID.test((value as { importId: string }).importId)) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "importId 不合法");
    }
    const workerId = claims.subject.slice("worker:".length);
    if (!workerId || workerId.length > 160) {
      throw new ApiRequestError("AUTHORIZATION_DENIED", 403, "Worker 身份不合法");
    }
    return withOpenApiImportJobRuntime(({ imports }) =>
      imports.process(claims.tenantId, (value as { importId: string }).importId, workerId, requestId)
        .then((result) => apiOk(result, requestId)));
  } catch (error) {
    return apiError(error, requestId);
  }
}
