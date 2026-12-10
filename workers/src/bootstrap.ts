import { loadBaseConfig } from "@mcp/config";
import { configureLogger, logger } from "@mcp/observability";

/** Worker 进程统一启动配置；具体消费者由后续任务接入。 */
export const workerConfig = loadBaseConfig("worker");
configureLogger(workerConfig.logLevel);

export function logWorkerStartup(): void {
  logger.info("worker bootstrap ready", {
    service: workerConfig.serviceName,
    environment: workerConfig.environment
  });
}
