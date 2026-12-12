import type { NextRequest } from "next/server";
import { ApiRequestError, apiError, apiOk, readRawBody, resolveRequestId } from "@/server/api-response";
import { getInternalServiceAuthenticator, loadWorkerTaskForExecution, withToolExecutionRuntime } from "@/server/identity";
import { authenticateInternal, tenantContextFromClaims } from "@/server/internal-api";

export const runtime = "nodejs";

function parseTaskId(raw: string): string {
  let value: unknown;
  try { value = JSON.parse(raw); } catch {
    throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体不是合法 JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof (value as Record<string, unknown>).taskId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test((value as { taskId: string }).taskId)) {
    throw new ApiRequestError("VALIDATION_FAILED", 400, "taskId 不合法");
  }
  return (value as { taskId: string }).taskId;
}

/** Worker 只提交 taskId；身份、执行尝试、工具定义和业务输入由服务端数据库记录重建。 */
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    const raw = await readRawBody(request);
    const claims = await authenticateInternal(getInternalServiceAuthenticator(), request, raw);
    if (claims.serviceId !== "worker" || claims.issuer !== "worker.internal" ||
        !claims.subject.startsWith("worker:") || !claims.scopes.includes("tasks:execute") ||
        claims.authorizationId !== undefined) {
      throw new ApiRequestError("AUTHORIZATION_DENIED", 403, "仅允许 Worker 服务执行任务");
    }
    const workerId = claims.subject.slice("worker:".length);
    if (!workerId || workerId.length > 160) {
      throw new ApiRequestError("AUTHORIZATION_DENIED", 403, "Worker 身份不合法");
    }
    if (claims.requestId !== requestId) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "requestId 与内部服务声明不一致");
    }
    const taskId = parseTaskId(raw);
    const task = await loadWorkerTaskForExecution(claims.tenantId, taskId, claims.userId, workerId);
    const result = await withToolExecutionRuntime(({ toolExecution }) =>
      toolExecution.execute(tenantContextFromClaims(claims), {
        toolName: task.toolName,
        arguments: task.input,
        idempotencyKey: task.taskId
      }));
    return apiOk({ taskId, output: result.output }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}
