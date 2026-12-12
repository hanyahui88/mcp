import { OpenApiImportRepository, withTenantContext, type Database } from "@mcp/database";
import type { WorkerInternalApiError } from "../internal-api/task-execution-client.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
interface Processor {
  execute(input: { tenantId: string; importId: string; workerId: string; requestId: string }): Promise<unknown>;
}

/** OpenAPI 队列消费者；传输错误由 BullMQ 有界重试，永久失败写回租户导入记录。 */
export class OpenApiImportConsumer {
  constructor(private readonly options: { database: Database; processor: Processor; workerId: string }) {}

  async handle(job: { name: string; payload: unknown; attemptsMade: number }): Promise<void> {
    if (job.name !== "openapi.import.execute" || !job.payload ||
        typeof job.payload !== "object" || Array.isArray(job.payload)) return;
    const payload = job.payload as Record<string, unknown>;
    if (typeof payload.tenantId !== "string" || !UUID.test(payload.tenantId) ||
        typeof payload.importId !== "string" || !UUID.test(payload.importId)) return;
    const input = {
      tenantId: payload.tenantId, importId: payload.importId,
      workerId: this.options.workerId,
      requestId: `worker-openapi-${payload.importId}-${job.attemptsMade + 1}`
    };
    try {
      await this.options.processor.execute(input);
    } catch (error) {
      const retryable = Boolean(error && typeof error === "object" && "retryable" in error &&
        (error as WorkerInternalApiError).retryable);
      if (retryable && job.attemptsMade < 4) throw error;
      const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code : "OPENAPI_WORKER_FAILED";
      await withTenantContext(this.options.database, payload.tenantId, (tx) =>
        new OpenApiImportRepository(tx, payload.tenantId as string).fail(
          payload.importId as string, { code, message: "OpenAPI 导入 Worker 执行失败" }
        ));
    }
  }
}
