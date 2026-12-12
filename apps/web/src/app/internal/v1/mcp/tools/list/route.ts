import type { NextRequest } from "next/server";
import { apiError, apiOk, readRawBody, resolveRequestId } from "@/server/api-response";
import {
  assertInternalMcpAuthorization,
  getInternalServiceAuthenticator,
  withToolRegistryRuntime
} from "@/server/identity";
import { authenticateInternal, platformSessionFromClaims } from "@/server/internal-api";
import { isConfirmationRequired } from "@/modules/tools/execution";

export const runtime = "nodejs";

/** 内部 MCP tools/list：重新验证服务身份、租户成员、授权和 Scope 后返回可发现工具。 */
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    const raw = await readRawBody(request);
    const claims = await authenticateInternal(getInternalServiceAuthenticator(), request, raw);
    await assertInternalMcpAuthorization(claims, "tools:read");
    const tools = await withToolRegistryRuntime(({ registry }) =>
      registry.discover(platformSessionFromClaims(claims), claims.tenantId, claims.requestId));
    return apiOk({
      tools: tools.map((tool) => ({
        name: `${tool.namespace}.${tool.externalName}`,
        description: tool.description,
        inputSchema: tool.inputSchema,
        version: tool.version,
        requiresConfirmation: isConfirmationRequired({
          riskLevel: tool.riskLevel,
          confirmationPolicy: tool.confirmationPolicy
        })
      }))
    }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}