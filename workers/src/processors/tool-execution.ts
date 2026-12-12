import type { TaskProcessor } from "../consumers/task-consumer.js";
import type { WorkerInternalApiClient } from "../internal-api/task-execution-client.js";

/** 所有 SaaS Tool Task 统一转发到 Web ToolExecutionService，不复制授权/凭证逻辑。 */
export function createToolExecutionTaskProcessor(client: WorkerInternalApiClient): TaskProcessor {
  return {
    async execute({ tenant, task, attemptNumber, workerId }) {
      return client.executeTask({
        tenantId: tenant.tenantId,
        userId: task.createdBy,
        taskId: task.id,
        workerId,
        requestId: tenant.requestId || `worker-${task.id}-${attemptNumber}`
      });
    }
  };
}
