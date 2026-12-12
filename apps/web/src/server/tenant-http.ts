import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { apiError, ApiRequestError } from "@/server/api-response";
import type { IdentityService, PlatformSession } from "@/modules/identity/identity-service";
import { TenantAccessError } from "@/modules/tenant/tenant-service";

/** 所有租户 API 从 HttpOnly Session Cookie 解析当前用户，不接受 userId 请求参数。 */
export async function requirePlatformSession(request: NextRequest, identity: IdentityService): Promise<PlatformSession | null> {
  return identity.getSession(request.cookies.get("mcp_session")?.value);
}

/** 请求 ID 由服务端生成；仅接受受限字符集的调用方关联 ID。 */
export function getRequestId(request: NextRequest): string {
  const supplied = request.headers.get("x-request-id");
  return supplied && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(supplied) ? supplied : randomUUID();
}

export function tenantErrorResponse(error: unknown, requestId = randomUUID()) {
  let mapped: unknown = error;
  if (error instanceof SyntaxError) {
    mapped = new ApiRequestError("VALIDATION_FAILED", 400, "请求体不是合法 JSON");
  } else if (error instanceof Error && "code" in error &&
      (error as Error & { code?: string }).code === "23505") {
    mapped = new ApiRequestError("RESOURCE_CONFLICT", 409, "资源已存在");
  } else if (error instanceof Error) {
    const known: Record<string, { status: number; code: string }> = {
      TENANT_MEMBER_NOT_FOUND: { status: 404, code: "TENANT_MEMBER_NOT_FOUND" },
      TENANT_INVITATION_NOT_FOUND: { status: 404, code: "TENANT_INVITATION_NOT_FOUND" },
      LAST_OWNER_PROTECTED: { status: 409, code: "LAST_OWNER_PROTECTED" },
      OWNER_TRANSFER_REQUIRED: { status: 409, code: "OWNER_TRANSFER_REQUIRED" },
      OWNER_REQUIRED: { status: 403, code: "AUTHORIZATION_DENIED" },
      OWNER_TRANSFER_TARGET_INVALID: { status: 400, code: "OWNER_TRANSFER_TARGET_INVALID" },
      ALREADY_OWNER: { status: 409, code: "ALREADY_OWNER" },
      TENANT_SLUG_TAKEN: { status: 409, code: "TENANT_SLUG_TAKEN" },
      TENANT_INVITATION_INVALID: { status: 404, code: "TENANT_INVITATION_INVALID" },
      TENANT_MEMBERSHIP_REQUIRED: { status: 403, code: "TENANT_MEMBERSHIP_REQUIRED" },
      AUTHORIZATION_DENIED: { status: 403, code: "AUTHORIZATION_DENIED" },
      TENANT_INVITATION_PENDING: { status: 409, code: "TENANT_INVITATION_PENDING" },
      ALREADY_TENANT_MEMBER: { status: 409, code: "ALREADY_TENANT_MEMBER" },
      TENANT_NOT_SELECTED: { status: 404, code: "TENANT_NOT_SELECTED" },
      TENANT_NOT_FOUND: { status: 404, code: "TENANT_NOT_FOUND" }
    };
    const value = known[error.message];
    if (value) mapped = new ApiRequestError(value.code, value.status, value.code);
  }
  return apiError(mapped, requestId);
}
