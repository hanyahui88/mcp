import { loadBaseConfig } from "@mcp/config";
import {
  configureLogger,
  createRequestContextFromHeaders,
  getPropagationHeaders,
  logger,
  runWithRequestContext
} from "@mcp/observability";

export const runtime = "nodejs";

const config = loadBaseConfig("web");
configureLogger(config.logLevel);

/** 存活探针只表示 Web 进程能够响应请求。 */
export function GET(request: Request) {
  const context = createRequestContextFromHeaders(request.headers, config.serviceName, config.requestIdHeader, config.environment);
  return runWithRequestContext(context, () => {
    logger.debug("health liveness probe", { service: config.serviceName });
    return Response.json(
      { status: "ok", service: config.serviceName, requestId: context.requestId },
      { headers: getPropagationHeaders() }
    );
  });
}
