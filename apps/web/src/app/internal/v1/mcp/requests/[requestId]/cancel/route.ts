import type { NextRequest } from "next/server";
import { ApiRequestError, apiError, readRawBody, resolveRequestId } from "@/server/api-response";
import { getInternalServiceAuthenticator } from "@/server/identity";
import { authenticateInternal } from "@/server/internal-api";

export const runtime = "nodejs";

/**
 * 内部 MCP 取消入口。
 *
 * 当前 ToolExecutionService 没有可中断信号，不能伪造“已取消”；明确返回
 * REQUEST_NOT_CANCELLABLE，待执行服务支持 AbortSignal 和取消登记后实现。
 */
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    const raw = await readRawBody(request);
    await authenticateInternal(getInternalServiceAuthenticator(), request, raw);
    throw new ApiRequestError("REQUEST_NOT_CANCELLABLE", 409, "当前执行不支持取消");
  } catch (error) {
    return apiError(error, requestId);
  }
}