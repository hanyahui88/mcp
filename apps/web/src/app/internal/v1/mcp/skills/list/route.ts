import type { NextRequest } from "next/server";
import { apiError, apiOk, readRawBody, resolveRequestId } from "@/server/api-response";
import {
  assertInternalMcpAuthorization,
  getInternalServiceAuthenticator,
  withSkillRuntime
} from "@/server/identity";
import { authenticateInternal, tenantContextFromClaims } from "@/server/internal-api";

export const runtime = "nodejs";

/** 内部 MCP skills/list：复核服务身份、租户成员和当前 OAuth tools:read 授权。 */
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    const raw = await readRawBody(request);
    const claims = await authenticateInternal(getInternalServiceAuthenticator(), request, raw);
    await assertInternalMcpAuthorization(claims, "tools:read");
    const skills = await withSkillRuntime(({ catalog }) =>
      catalog.listPublished(tenantContextFromClaims(claims)));
    return apiOk({ skills }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}
