import type { NextRequest } from "next/server";
import { apiOk, ApiRequestError } from "@/server/api-response";
import { withTenantApi } from "@/server/api-handler";
import { withFileRuntime } from "@/server/identity";
import { MAX_FILE_BYTES } from "@/modules/files/file-service";

export const runtime = "nodejs";

/** 上传文件（multipart/form-data：file + 可选 taskId）；元数据与对象分离保存。 */
export async function POST(request: NextRequest) {
  return withTenantApi(request, async ({ session, tenantId, requestId }) => {
    // 认证后先按声明的长度拒绝超大请求，避免 formData 把整个请求体读入内存。
    const declaredLength = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_FILE_BYTES + 1024 * 1024) {
      throw new ApiRequestError("FILE_TOO_LARGE", 413, "文件超过允许的大小");
    }
    let form: FormData;
    try { form = await request.formData(); } catch {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "请求必须是 multipart/form-data");
    }
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "缺少 file 字段");
    }
    const taskId = form.get("taskId");
    if (taskId !== null && typeof taskId !== "string") {
      throw new ApiRequestError("VALIDATION_FAILED", 400, "taskId 不合法");
    }
    const body = new Uint8Array(await file.arrayBuffer());
    return withFileRuntime(async ({ files }) => apiOk({
      file: await files.upload(session, tenantId, {
        body, filename: file.name, contentType: file.type || "application/octet-stream",
        ...(typeof taskId === "string" && taskId ? { taskId } : {})
      }, requestId)
    }, requestId, 201));
  });
}