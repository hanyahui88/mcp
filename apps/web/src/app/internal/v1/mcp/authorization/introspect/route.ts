import type { NextRequest } from "next/server";
import { z } from "zod";
import { ApiRequestError, apiError, apiOk, readRawBody, resolveRequestId } from "@/server/api-response";
import {
  assertInternalMcpAuthorization,
  findInternalMcpAuthorization,
  getInternalServiceAuthenticator
} from "@/server/identity";
import { authenticateInternal } from "@/server/internal-api";

export const runtime = "nodejs";

const IntrospectSchema = z.object({ authorizationId: z.string().min(1).max(256) }).strict();

/** 内部 MCP authorization/introspect：以数据库当前状态为准返回授权是否有效。 */
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    const raw = await readRawBody(request);
    const claims = await authenticateInternal(getInternalServiceAuthenticator(), request, raw);
    let value: unknown;
    try { value = JSON.parse(raw); } catch {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "请求体不是合法 JSON");
    }
    const parsed = IntrospectSchema.safeParse(value);
    if (!parsed.success) throw new ApiRequestError("VALIDATION_FAILED", 400, "introspect 请求不合法");
    if (parsed.data.authorizationId !== claims.authorizationId) {
      throw new ApiRequestError("AUTHORIZATION_DENIED", 403, "只能查询当前 Access Token 绑定的 MCP 授权");
    }
    await assertInternalMcpAuthorization(claims, "tools:read");
    const record = await findInternalMcpAuthorization(claims, parsed.data.authorizationId);
    return apiOk({
      authorizationId: parsed.data.authorizationId,
      active: Boolean(record),
      tenantId: claims.tenantId,
      scopes: record?.scopes ?? []
    }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}