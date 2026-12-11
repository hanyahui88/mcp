import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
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

export function tenantErrorResponse(error: unknown) {
  if (error instanceof TenantAccessError) {
    return NextResponse.json({ error: error.code }, { status: error.status, headers: { "cache-control": "no-store" } });
  }
  if (error instanceof Error) {
    const known: Record<string, { status: number; code: string }> = {
      TENANT_MEMBER_NOT_FOUND: { status: 404, code: "TENANT_MEMBER_NOT_FOUND" },
      TENANT_INVITATION_NOT_FOUND: { status: 404, code: "TENANT_INVITATION_NOT_FOUND" },
      LAST_OWNER_PROTECTED: { status: 409, code: "LAST_OWNER_PROTECTED" },
      OWNER_TRANSFER_REQUIRED: { status: 409, code: "OWNER_TRANSFER_REQUIRED" },\n      OWNER_REQUIRED: { status: 403, code: "AUTHORIZATION_DENIED" },\n      OWNER_TRANSFER_TARGET_INVALID: { status: 400, code: "OWNER_TRANSFER_TARGET_INVALID" },\n      ALREADY_OWNER: { status: 409, code: "ALREADY_OWNER" },\n      TENANT_SLUG_TAKEN: { status: 409, code: "TENANT_SLUG_TAKEN" },
      TENANT_INVITATION_INVALID: { status: 404, code: "TENANT_INVITATION_INVALID" }
    };
    const mapped = known[error.message];
    if (mapped) return NextResponse.json({ error: mapped.code }, { status: mapped.status, headers: { "cache-control": "no-store" } });
  }
  return NextResponse.json({ error: "INTERNAL_ERROR" }, { status: 500, headers: { "cache-control": "no-store" } });
}
