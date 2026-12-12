import type { NextRequest } from "next/server";
import { InternalToolCallRequestSchema } from "@mcp/contracts";
import { ApiRequestError, apiError, apiOk, readRawBody, resolveRequestId } from "@/server/api-response";
import {
  assertInternalMcpAuthorization,
  getInternalServiceAuthenticator,
  withToolExecutionRuntime
} from "@/server/identity";
import { authenticateInternal, tenantContextFromClaims } from "@/server/internal-api";

export const runtime = "nodejs";

function parseCall(raw: string): ReturnType<typeof InternalToolCallRequestSchema.parse> {
  let value: unknown;
  try { value = JSON.parse(raw); } catch {
    throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体不是合法 JSON");
  }
  const parsed = InternalToolCallRequestSchema.safeParse(value);
  if (!parsed.success) {
    throw new ApiRequestError("VALIDATION_FAILED", 400, "工具调用请求不合法");
  }
  return parsed.data;
}

function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  try { return JSON.stringify(output) ?? ""; } catch { return "[unserializable output]"; }
}

/** 内部 MCP tools/call：只通过统一 ToolExecutionService 执行，不直连业务系统。 */
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    const raw = await readRawBody(request);
    const claims = await authenticateInternal(getInternalServiceAuthenticator(), request, raw);
    const call = parseCall(raw);
    if (call.requestId !== claims.requestId) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "requestId 与内部服务声明不一致");
    }
    if (call.deadline && new Date(call.deadline).getTime() <= Date.now()) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "工具调用已超过 deadline");
    }
    await assertInternalMcpAuthorization(claims, "tools:call");
    const result = await withToolExecutionRuntime(({ toolExecution }) =>
      toolExecution.execute(tenantContextFromClaims(claims), {
        toolName: call.toolName,
        arguments: call.arguments,
        ...(call.confirmationId ? { confirmationId: call.confirmationId } : {})
      }));
    return apiOk({
      requestId: call.requestId,
      status: "succeeded" as const,
      content: [{ type: "text" as const, text: outputText(result.output) }]
    }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}