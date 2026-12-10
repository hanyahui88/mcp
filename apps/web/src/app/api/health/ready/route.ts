import { loadBaseConfig } from "@mcp/config";
import {
  configureLogger,
  createRequestContextFromHeaders,
  getPropagationHeaders,
  logger,
  runWithRequestSpan,
  startTelemetry
} from "@mcp/observability";

export const runtime = "nodejs";

const config = loadBaseConfig("web");
configureLogger(config.logLevel);
startTelemetry(config.serviceName, config.environment);

/** 当前 Web 基础工程无外部依赖；接入数据库等资源后在此检查依赖就绪状态。 */
export function GET(request: Request) {
  const context = createRequestContextFromHeaders(request.headers, config.serviceName, config.requestIdHeader, config.environment);
  return runWithRequestSpan(context, "GET /api/health/ready", request.headers, { "http.request.method": "GET", "url.path": "/api/health/ready" }, () => {
    logger.debug("health readiness probe", { service: config.serviceName });
    return Response.json(
      { status: "ready", service: config.serviceName, requestId: context.requestId },
      { headers: getPropagationHeaders() }
    );
  });
}
