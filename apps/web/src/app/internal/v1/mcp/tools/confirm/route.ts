import type { NextRequest } from "next/server";
import { InternalToolConfirmationRequestSchema } from "@mcp/contracts";
import { ApiRequestError, apiError, apiOk, readRawBody, resolveRequestId } from "@/server/api-response";
import {
  assertInternalMcpAuthorization,
  getInternalServiceAuthenticator,
  withToolExecutionRuntime
} from "@/server/identity";
import { authenticateInternal, tenantContextFromClaims } from "@/server/internal-api";

export const runtime = "nodejs";

/** MCP Elicitation 用户明确接受后，签发绑定当前工具版本和参数的一次性凭证。 */
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    const raw = await readRawBody(request);
    const claims = await authenticateInternal(getInternalServiceAuthenticator(), request, raw);
    let value: unknown;
    try { value = JSON.parse(raw); } catch {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体不是合法 JSON");
    }
    const parsed = InternalToolConfirmationRequestSchema.safeParse(value);
    if (!parsed.success) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "工具确认申请不合法");
    }
    if (parsed.data.requestId !== claims.requestId) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "requestId 与内部服务声明不一致");
    }
    await assertInternalMcpAuthorization(claims, "tools:call");
    const confirmation = await withToolExecutionRuntime(({ toolExecution }) =>
      toolExecution.requestConfirmation(tenantContextFromClaims(claims), {
        toolName: parsed.data.toolName,
        arguments: parsed.data.arguments
      }));
    return apiOk(confirmation, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}
