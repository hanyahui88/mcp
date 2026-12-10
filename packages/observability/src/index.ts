import { randomBytes, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestContext {
  service: string;
  environment?: string;
  requestId: string;
  traceId: string;
  spanId: string;
  traceFlags: string;
}

const contextStorage = new AsyncLocalStorage<RequestContext>();
const requestIdPattern = /^[a-zA-Z0-9._:-]{8,128}$/;
const traceparentPattern = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

function validHex(value: string): boolean {
  return !/^0+$/.test(value);
}

function createTraceContext(): Pick<RequestContext, "traceId" | "spanId" | "traceFlags"> {
  return {
    traceId: randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
    traceFlags: "01"
  };
}

export function getRequestContext(): RequestContext | undefined {
  return contextStorage.getStore();
}

export function runWithRequestContext<T>(context: RequestContext, callback: () => T): T {
  return contextStorage.run(context, callback);
}

/** 从任意 HTTP Headers 读取并校验上下文，供 Web 与 MCP 共用。 */
export function createRequestContextFromHeaders(
  headers: { get(name: string): string | null | undefined },
  service: string,
  requestIdHeader = "x-request-id",
  environment?: string
): RequestContext {
  const suppliedId = headers.get(requestIdHeader.toLowerCase())?.trim() ?? "";
  const requestId = requestIdPattern.test(suppliedId) ? suppliedId : randomUUID();
  const incomingTrace = headers.get("traceparent") ?? "";
  const match = traceparentPattern.exec(incomingTrace);
  const trace = match && validHex(match[1]!) && validHex(match[2]!)
    ? { traceId: match[1]!, spanId: randomBytes(8).toString("hex"), traceFlags: match[3]! }
    : createTraceContext();
  return { service, ...(environment ? { environment } : {}), requestId, ...trace };
}

/** Express 中间件：校验外部 Request ID / traceparent，不可信值不直接透传。 */
export function createRequestContextMiddleware(options: {
  service: string;
  requestIdHeader?: string;
  environment?: string;
}) {
  const requestHeader = (options.requestIdHeader ?? "x-request-id").toLowerCase();
  return (req: { get(name: string): string | undefined }, res: { setHeader(name: string, value: string): unknown }, next: () => void): void => {
    const context = createRequestContextFromHeaders(
      { get: (name) => req.get(name) },
      options.service,
      requestHeader,
      options.environment
    );
    res.setHeader("x-request-id", context.requestId);
    res.setHeader("traceparent", `00-${context.traceId}-${context.spanId}-${context.traceFlags}`);
    runWithRequestContext(context, next);
  };
}

/** 下游 HTTP 调用使用此方法传递追踪上下文。 */
export function getPropagationHeaders(): Record<string, string> {
  const context = getRequestContext();
  if (!context) return {};
  return {
    "x-request-id": context.requestId,
    traceparent: `00-${context.traceId}-${context.spanId}-${context.traceFlags}`
  };
}

const sensitiveKey = /(authorization|cookie|token|secret|password|api.?key|credential|private.?key|cipher|request.?body|response.?body|set-cookie)/i;

export function sanitizeLogFields(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[TRUNCATED]";
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeLogFields(item, depth + 1));
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = sensitiveKey.test(key) ? "[REDACTED]" : sanitizeLogFields(item, depth + 1);
    }
    return output;
  }
  return String(value);
}

type LogFields = Record<string, unknown>;
type LogLevel = "debug" | "info" | "warn" | "error";
const levelWeight: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
let configuredLevel: LogLevel = "info";

export function configureLogger(level: "trace" | "debug" | "info" | "warn" | "error" | "fatal"): void {
  configuredLevel = level === "trace" ? "debug" : level === "fatal" ? "error" : level;
}

function writeLog(level: LogLevel, message: string, fields: LogFields = {}): void {
  if (levelWeight[level] < levelWeight[configuredLevel]) return;
  const context = getRequestContext();
  const record = sanitizeLogFields({
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(context ?? {}),
    ...fields
  });
  const line = JSON.stringify(record);
  if (level === "error" || level === "warn") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
}

/** JSON Lines 结构化日志接口；输出字段稳定，后续可无损替换为 Pino transport。 */
export const logger = {
  debug: (message: string, fields?: LogFields) => writeLog("debug", message, fields),
  info: (message: string, fields?: LogFields) => writeLog("info", message, fields),
  warn: (message: string, fields?: LogFields) => writeLog("warn", message, fields),
  error: (message: string, fields?: LogFields) => writeLog("error", message, fields)
};
