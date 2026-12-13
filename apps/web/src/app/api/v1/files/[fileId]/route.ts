import type { NextRequest } from "next/server";
import { apiNoContent, apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withFileRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 文件元信息；不返回对象存储凭证或永久 URL。 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ fileId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { fileId } = await context.params;
    return withFileRuntime(async ({ files }) =>
      apiOk(await files.get(session, tenantId, fileId, requestId), requestId));
  });
}

/** 删除对象与元数据；对象删除失败时不改变数据库状态。 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ fileId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { fileId } = await context.params;
    await withFileRuntime(async ({ files }) => files.delete(session, tenantId, fileId, requestId));
    return apiNoContent(requestId);
  });
}