import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { DomainError } from "@mcp/core";
import { logger, serializeErrorForLog } from "@mcp/observability";

/** API 统一成功信封；data 只包含调用方有权读取的字段。 */
export interface ApiSuccessEnvelope<T> {
  readonly code: 0;
  readonly message: "success";
  readonly data: T;
}

/** API 统一错误信封；不包含 SQL、堆栈、凭证、上游正文或内部路径。 */
export interface ApiErrorEnvelope {
  readonly code: string;
  readonly message: string;
  readonly requestId: string;
}

export class ApiRequestError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message);
    this.name = "ApiRequestError";
  }
}

const REQUEST_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

/** 复用入口 requestId 或生成新的稳定 ID；写入响应头便于排障。 */
export function resolveRequestId(request: Request): string {
  const provided = request.headers.get("x-request-id");
  return provided && REQUEST_ID.test(provided) ? provided : randomUUID();
}

export function apiOk<T>(data: T, requestId: string, status = 200): NextResponse {
  const body: ApiSuccessEnvelope<T> = { code: 0, message: "success", data };
  return NextResponse.json(body, {
    status,
    headers: { "cache-control": "no-store", "x-request-id": requestId }
  });
}

export function apiNoContent(requestId: string): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: { "cache-control": "no-store", "x-request-id": requestId }
  });
}

/** 将已知错误映射为稳定错误码；未知错误统一 500，绝不透传内部消息。 */
export function apiError(
  error: unknown,
  requestId: string,
  request?: { method?: string; path?: string }
): NextResponse {
  let code = "INTERNAL_ERROR";
  let status = 500;
  let message = "服务内部错误";

  if (error instanceof ApiRequestError) {
    ({ code, status, message } = error);
  } else if (error instanceof DomainError) {
    code = "TENANT_CONTEXT_INVALID";
    status = 401;
    message = "可信租户上下文无效或已过期";
  } else if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    code = error.code;
    status = "status" in error && typeof error.status === "number" ? error.status : 400;
    message = error instanceof Error && error.message && error.message !== error.code
      ? error.message : "请求处理失败";
  }

  const level = status >= 500 ? "error" : "warn";
  logger[level]("API request failed", {
    requestId,
    ...(request?.method ? { method: request.method } : {}),
    ...(request?.path ? { path: request.path } : {}),
    status,
    errorCode: code,
    error: serializeErrorForLog(error)
  });
  return failure(code, message, status, requestId);
}

function failure(code: string, message: string, status: number, requestId: string): NextResponse {
  const body: ApiErrorEnvelope = { code, message, requestId };
  return NextResponse.json(body, {
    status,
    headers: { "cache-control": "no-store", "x-request-id": requestId }
  });
}

/** 读取 JSON 请求体；空体或非法 JSON 统一返回 VALIDATION_FAILED。 */
export async function readJsonBody(request: Request): Promise<unknown> {
  let text: string;
  try { text = await request.text(); } catch { throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体读取失败"); }
  if (!text.trim()) throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体不能为空");
  try { return JSON.parse(text); } catch { throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体不是合法 JSON"); }
}

/** 读取当前租户 Cookie；值必须再由应用服务按服务端身份重新校验。 */
export function tenantIdFromRequest(request: {
  cookies: { get(name: string): { value?: string } | undefined };
}): string {
  const tenantId = request.cookies.get("mcp_tenant_id")?.value;
  if (!tenantId) throw new ApiRequestError("TENANT_NOT_SELECTED", 404, "请先选择租户");
  return tenantId;
}

/** 读取原始请求体，供内部服务令牌绑定 body 摘要。 */
export async function readRawBody(request: Request): Promise<string> {
  try { return await request.text(); } catch { throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体读取失败"); }
}