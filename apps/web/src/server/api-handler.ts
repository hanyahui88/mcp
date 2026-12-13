import type { NextRequest, NextResponse } from "next/server";
import { withIdentityRuntime } from "@/server/identity";
import { requirePlatformSession } from "@/server/tenant-http";
import type { PlatformSession } from "@/modules/identity/identity-service";
import {
  apiError,
  ApiRequestError,
  resolveRequestId,
  tenantIdFromRequest
} from "@/server/api-response";

export interface SessionApiContext {
  readonly session: PlatformSession;
  readonly requestId: string;
}

export interface TenantApiContext extends SessionApiContext {
  readonly tenantId: string;
}

/** 统一会话 API 包装：Route Handler 只做参数读取与服务调用。 */
export async function withSessionApi(
  request: NextRequest,
  handler: (context: SessionApiContext) => Promise<NextResponse>
): Promise<NextResponse> {
  const requestId = resolveRequestId(request);
  try {
    return await withIdentityRuntime(async ({ identity }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      return handler({ session, requestId });
    });
  } catch (error) {
    return apiError(error, requestId, { method: request.method, path: new URL(request.url).pathname });
  }
}

/** 统一租户 API 包装：租户 Cookie 只是选择提示，服务层会重新校验成员关系。 */
export async function withTenantApi(
  request: NextRequest,
  handler: (context: TenantApiContext) => Promise<NextResponse>
): Promise<NextResponse> {
  const requestId = resolveRequestId(request);
  try {
    const tenantId = tenantIdFromRequest(request);
    return await withIdentityRuntime(async ({ identity }) => {
      const session = await requirePlatformSession(request, identity);
      if (!session) throw new ApiRequestError("AUTHENTICATION_REQUIRED", 401, "身份无效或会话已过期");
      return handler({ session, tenantId, requestId });
    });
  } catch (error) {
    return apiError(error, requestId, { method: request.method, path: new URL(request.url).pathname });
  }
}