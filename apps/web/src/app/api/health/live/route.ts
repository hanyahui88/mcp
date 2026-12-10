import { loadBaseConfig } from "@mcp/config";
import { logger } from "@mcp/observability";

export const runtime = "nodejs";

const config = loadBaseConfig("web");

/** 存活探针只表示 Web 进程能够响应请求。 */
export function GET() {
  logger.debug("health liveness probe", { service: config.serviceName });
  return Response.json({ status: "ok", service: config.serviceName });
}
