import { loadBaseConfig } from "@mcp/config";
import { logger } from "@mcp/observability";

export const runtime = "nodejs";

const config = loadBaseConfig("web");

/** 当前 Web 基础工程无外部依赖；后续接入数据库等资源时在此检查依赖就绪状态。 */
export function GET() {
  logger.debug("health readiness probe", { service: config.serviceName });
  return Response.json({ status: "ready", service: config.serviceName });
}
