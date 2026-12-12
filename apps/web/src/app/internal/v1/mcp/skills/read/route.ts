import type { NextRequest } from "next/server";
import { ApiRequestError, apiError, apiOk, readRawBody, resolveRequestId } from "@/server/api-response";
import {
  assertInternalMcpAuthorization,
  getInternalServiceAuthenticator,
  withSkillRuntime
} from "@/server/identity";
import { authenticateInternal, tenantContextFromClaims } from "@/server/internal-api";

export const runtime = "nodejs";
const NAME = /^[a-z][a-z0-9-]{0,159}$/;

/** 内部 MCP Skill 正文读取：每次读取都重新检查成员、授权、发布状态和内容摘要。 */
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    const raw = await readRawBody(request);
    const claims = await authenticateInternal(getInternalServiceAuthenticator(), request, raw);
    await assertInternalMcpAuthorization(claims, "tools:read");
    let value: unknown;
    try { value = JSON.parse(raw); } catch {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体不是合法 JSON");
    }
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        typeof (value as Record<string, unknown>).name !== "string" ||
        !NAME.test((value as { name: string }).name)) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "Skill 名称不合法");
    }
    const skill = await withSkillRuntime(({ catalog }) =>
      catalog.loadPublished(tenantContextFromClaims(claims), (value as { name: string }).name));
    if (!skill) throw new ApiRequestError("SKILL_NOT_FOUND", 404, "Skill 不存在或未发布");
    return apiOk({ skill }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}
