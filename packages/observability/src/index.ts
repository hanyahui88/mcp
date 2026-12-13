import { randomBytes, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import {
  context as otelContext,
  propagation,
  SpanStatusCode,
  trace,
  type Attributes
} from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import type { Logger as PinoLogger, LoggerOptions } from "pino";

const pinoFactory = createRequire(import.meta.url)("pino") as (options: LoggerOptions) => PinoLogger;

export interface RequestContext {
  service: string;
  environment?: string;
  requestId: string;
  traceId: string;
  spanId: string;
  traceFlags: string;
}

type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";
type LogFields = Record<string, unknown>;
type HeaderReader = { get(name: string): string | null | undefined };

const contextStorage = new AsyncLocalStorage<RequestContext>();
const requestIdPattern = /^[a-zA-Z0-9._:-]{8,128}$/;
const traceparentPattern = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const tracer = trace.getTracer("@mcp/observability");
let telemetrySdk: NodeSDK | undefined;
let pinoLogger: PinoLogger = createPinoLogger("info");

function createPinoLogger(level: LogLevel): PinoLogger {
  return pinoFactory({
    level,
    base: null,
    messageKey: "message",
    timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
    formatters: {
      level: (label: string) => ({ level: label })
    },
    mixin: () => {
      const request = getRequestContext();
      const spanContext = trace.getSpan(otelContext.active())?.spanContext();
      return {
        ...(request ?? {}),
        ...(spanContext ? {
          traceId: spanContext.traceId,
          spanId: spanContext.spanId,
          traceFlags: spanContext.traceFlags.toString(16).padStart(2, "0")
        } : {})
      };
    },
    redact: {
      paths: [
        "authorization", "cookie", "token", "secret", "password",
        "apiKey", "api_key", "credential", "privateKey", "cipher", "requestBody", "responseBody",
        "*.authorization", "*.cookie", "*.token", "*.secret", "*.password",
        "*.apiKey", "*.api_key", "*.credential", "*.privateKey", "*.cipher",
        "*.requestBody", "*.responseBody"
      ],
      censor: "[REDACTED]"
    }
  });
}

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

function createCarrier(headers: HeaderReader): Record<string, string> {
  const carrier: Record<string, string> = {};
  for (const name of ["traceparent", "tracestate", "baggage"]) {
    const value = headers.get(name);
    if (value) carrier[name] = value;
  }
  return carrier;
}

const textMapGetter = {
  get: (carrier: Record<string, string>, key: string) => carrier[key],
  keys: (carrier: Record<string, string>) => Object.keys(carrier)
};

function extractParentContext(headers: HeaderReader) {
  return propagation.extract(otelContext.active(), createCarrier(headers), textMapGetter);
}

/** 初始化 OpenTelemetry SDK；未配置 OTLP 地址时仍创建本地 Trace Context，不强制依赖 Collector。 */
export function startTelemetry(service: string, environment: string): void {
  if (telemetrySdk) return;

  const specificEndpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  const genericEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  let endpoint = specificEndpoint;
  if (!endpoint && genericEndpoint) {
    endpoint = new URL("v1/traces", genericEndpoint.endsWith("/") ? genericEndpoint : genericEndpoint + "/").toString();
  }

  const headerText = process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS
    ?? process.env.OTEL_EXPORTER_OTLP_HEADERS
    ?? "";
  const headers = Object.fromEntries(headerText.split(",").filter(Boolean).map((part) => {
    const separator = part.indexOf("=");
    if (separator < 1) throw new Error("OTEL_EXPORTER_OTLP_HEADERS 格式无效");
    return [decodeURIComponent(part.slice(0, separator).trim()), decodeURIComponent(part.slice(separator + 1).trim())];
  }));

  telemetrySdk = new NodeSDK({
    resource: resourceFromAttributes({
      "service.name": service,
      "deployment.environment.name": environment
    }),
    traceExporter: endpoint ? new OTLPTraceExporter({ url: endpoint, headers }) : undefined,
    instrumentations: []
  });
  telemetrySdk.start();
}

/** 关闭 Trace Exporter，供进程优雅退出钩子调用。 */
export async function shutdownTelemetry(): Promise<void> {
  if (!telemetrySdk) return;
  const sdk = telemetrySdk;
  telemetrySdk = undefined;
  await sdk.shutdown();
}

export function getRequestContext(): RequestContext | undefined {
  return contextStorage.getStore();
}

export function runWithRequestContext<T>(request: RequestContext, callback: () => T): T {
  return contextStorage.run(request, callback);
}

/** 从外部 HTTP Headers 读取并校验上下文；不合法的 Request ID 不会被透传。 */
export function createRequestContextFromHeaders(
  headers: HeaderReader,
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

/** 为 Web Route Handler 创建真实 OTel Server Span。 */
export function runWithRequestSpan<T>(
  request: RequestContext,
  spanName: string,
  headers: HeaderReader,
  attributes: Attributes,
  callback: () => T
): T {
  const parent = extractParentContext(headers);
  return runWithRequestContext(request, () => otelContext.with(parent, () =>
    tracer.startActiveSpan(spanName, {
      attributes: {
        "service.name": request.service,
        ...(request.environment ? { "deployment.environment.name": request.environment } : {}),
        ...attributes
      }
    }, (span) => {
      const spanContext = span.spanContext();
      request.traceId = spanContext.traceId;
      request.spanId = spanContext.spanId;
      request.traceFlags = spanContext.traceFlags.toString(16).padStart(2, "0");
      const recordFailure = (error: unknown) => {
        span.recordException(error instanceof Error ? error : new Error("Unknown request error"));
        span.setStatus({ code: SpanStatusCode.ERROR });
        span.end();
      };
      try {
        const result = callback();
        if (result && typeof (result as { then?: unknown }).then === "function") {
          return Promise.resolve(result).then(
            (value) => {
              span.end();
              return value;
            },
            (error: unknown) => {
              recordFailure(error);
              throw error;
            }
          ) as T;
        }
        span.end();
        return result;
      } catch (error) {
        recordFailure(error);
        throw error;
      }
    })
  ));
}

/** Express 中间件：建立 Server Span，并在响应结束时关闭 Span。 */
export function createRequestContextMiddleware(options: {
  service: string;
  requestIdHeader?: string;
  environment?: string;
}) {
  const requestHeader = (options.requestIdHeader ?? "x-request-id").toLowerCase();
  return (
    req: { get(name: string): string | undefined; method: string; path: string },
    res: {
      setHeader(name: string, value: string): unknown;
      once(event: "finish" | "close", listener: () => void): unknown;
      statusCode: number;
    },
    next: () => void
  ): void => {
    const request = createRequestContextFromHeaders(
      { get: (name) => req.get(name) },
      options.service,
      requestHeader,
      options.environment
    );
    const parent = extractParentContext({ get: (name) => req.get(name) });
    runWithRequestContext(request, () => otelContext.with(parent, () => {
      tracer.startActiveSpan(`${req.method} ${req.path}`, {
        attributes: {
          "service.name": options.service,
          ...(options.environment ? { "deployment.environment.name": options.environment } : {}),
          "http.request.method": req.method,
          "url.path": req.path
        }
      }, (span) => {
        const spanContext = span.spanContext();
        request.traceId = spanContext.traceId;
        request.spanId = spanContext.spanId;
        request.traceFlags = spanContext.traceFlags.toString(16).padStart(2, "0");
        res.setHeader("x-request-id", request.requestId);
        res.setHeader("traceparent", `00-${spanContext.traceId}-${spanContext.spanId}-${request.traceFlags}`);

        let ended = false;
        const finish = () => {
          if (ended) return;
          ended = true;
          span.setAttribute("http.response.status_code", res.statusCode);
          if (res.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
          span.end();
        };
        res.once("finish", finish);
        res.once("close", finish);
        try {
          next();
        } catch (error) {
          span.recordException(error instanceof Error ? error : new Error("Unknown request error"));
          span.setStatus({ code: SpanStatusCode.ERROR });
          finish();
          throw error;
        }
      });
    }));
  };
}

/** 下游 HTTP 调用应传播当前活动 Span 的 traceparent 和 Request ID。 */
export function getPropagationHeaders(): Record<string, string> {
  const request = getRequestContext();
  const spanContext = trace.getSpan(otelContext.active())?.spanContext();
  if (!request && !spanContext) return {};
  const traceId = spanContext?.traceId ?? request?.traceId;
  const spanId = spanContext?.spanId ?? request?.spanId;
  const traceFlags = spanContext
    ? spanContext.traceFlags.toString(16).padStart(2, "0")
    : request?.traceFlags;
  return {
    ...(request ? { "x-request-id": request.requestId } : {}),
    ...(traceId && spanId && traceFlags ? { traceparent: `00-${traceId}-${spanId}-${traceFlags}` } : {})
  };
}

const sensitiveKey = /(authorization|cookie|token|secret|password|api.?key|credential|private.?key|cipher|request.?body|response.?body|set-cookie)/i;

/** 递归脱敏字段，Pino redact 作为第二道保护。 */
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

const SENSITIVE_TEXT_PATTERNS: readonly RegExp[] = [
  /\\b(Bearer|Basic)\\s+[A-Za-z0-9._~+\\/-]+=*/gi,
  /([?&](?:access_token|refresh_token|token|api[_-]?key|secret|password)=)[^&#\\s]*/gi,
  /((?:authorization|cookie|token|secret|password|api[_-]?key|credential)\\s*[:=]\\s*)[^,;\\s]+/gi,
  /(https?:\\/\\/)[^\\s/@:]+:[^\\s/@]+@/gi
];

/** 对异常消息与堆栈中的内嵌凭证进行文本级脱敏。 */
export function sanitizeLogText(value: string, maxLength = 4_000): string {
  let sanitized = value;
  for (const pattern of SENSITIVE_TEXT_PATTERNS) {
    sanitized = sanitized.replace(pattern, (_match, prefix: string | undefined) =>
      prefix ? `${prefix}[REDACTED]` : "[REDACTED]"
    );
  }
  return sanitized.length > maxLength ? `${sanitized.slice(0, maxLength)}[TRUNCATED]` : sanitized;
}

export interface SerializedError {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
  readonly details?: unknown;
  readonly cause?: SerializedError;
}

/** 序列化异常及有限层级的 cause；字段脱敏由统一日志管线再次执行。 */
export function serializeErrorForLog(error: unknown, depth = 0): SerializedError {
  if (depth >= 4) return { name: "Error", message: "[CAUSE_DEPTH_LIMIT]" };
  if (!(error instanceof Error)) {
    return { name: "NonErrorThrown", message: sanitizeLogText(String(error)) };
  }
  const candidate = error as Error & { details?: unknown; cause?: unknown };
  const details = candidate.details === undefined ? undefined : sanitizeLogFields(candidate.details);
  const cause = candidate.cause === undefined ? undefined : serializeErrorForLog(candidate.cause, depth + 1);
  return {
    name: sanitizeLogText(error.name || "Error", 200),
    message: sanitizeLogText(error.message || "Unknown error"),
    ...(error.stack ? { stack: sanitizeLogText(error.stack, 8_000) } : {}),
    ...(details === undefined ? {} : { details }),
    ...(cause ? { cause } : {})
  };
}

function writeLog(level: LogLevel, message: string, fields: LogFields = {}): void {
  pinoLogger[level](sanitizeLogFields(fields) as LogFields, message);
}

/** Pino 结构化日志接口；所有日志自动关联 Request ID / Trace ID 并执行敏感字段脱敏。 */
export const logger = {
  trace: (message: string, fields?: LogFields) => writeLog("trace", message, fields),
  debug: (message: string, fields?: LogFields) => writeLog("debug", message, fields),
  info: (message: string, fields?: LogFields) => writeLog("info", message, fields),
  warn: (message: string, fields?: LogFields) => writeLog("warn", message, fields),
  error: (message: string, fields?: LogFields) => writeLog("error", message, fields),
  fatal: (message: string, fields?: LogFields) => writeLog("fatal", message, fields)
};

export function configureLogger(level: LogLevel): void {
  pinoLogger.level = level;
}
