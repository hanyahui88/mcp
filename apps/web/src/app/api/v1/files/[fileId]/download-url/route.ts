import type { NextRequest } from "next/server";
import { apiOk } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withFileRuntime } from "@/server/identity";

export const runtime = "nodejs";

/** 生成 5 分钟有效的下载 URL；每次请求重新校验文件归属。 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ fileId: string }> }
) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    const { fileId } = await context.params;
    return withFileRuntime(async ({ files }) =>
      apiOk(await files.downloadUrl(session, tenantId, fileId, requestId), requestId));
  });
}