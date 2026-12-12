import type { WorkerInternalApiClient } from "../internal-api/task-execution-client.js";

/** Worker 只提交导入记录引用；文档读取、Connector 和解析仍由 Web 安全边界执行。 */
export function createOpenApiImportProcessor(client: WorkerInternalApiClient) {
  return {
    execute(input: { tenantId: string; importId: string; workerId: string; requestId: string }) {
      return client.executeOpenApiImport(input);
    }
  };
}
