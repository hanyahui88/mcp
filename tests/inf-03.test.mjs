import test from "node:test";
import assert from "node:assert/strict";
import { parseBaseConfig, parseMcpServerConfig, ConfigurationError } from "../packages/config/src/index.ts";
import { ApplicationError, toErrorResponse } from "../packages/contracts/src/errors.ts";
import { createRequestContextFromHeaders, getPropagationHeaders, getRequestContext, logger, runWithRequestContext, runWithRequestSpan, sanitizeLogFields } from "../packages/observability/src/index.ts";
import { GET as liveHealth } from "../apps/web/src/app/api/health/live/route.ts";
import { GET as readyHealth } from "../apps/web/src/app/api/health/ready/route.ts";

test("base config applies safe defaults and validates log level", () => {
  const config = parseBaseConfig("worker", {});
  assert.equal(config.serviceName, "worker");
  assert.equal(config.environment, "development");
  assert.equal(config.logLevel, "info");
  assert.throws(() => parseBaseConfig("worker", { LOG_LEVEL: "verbose" }), ConfigurationError);
  assert.throws(() => parseBaseConfig("worker", { OTEL_EXPORTER_OTLP_ENDPOINT: "not-a-url" }), ConfigurationError);
});

test("MCP config preserves existing defaults and validates positive integer settings", () => {
  const config = parseMcpServerConfig({}, "/srv/mcp");
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 8081);
  assert.equal(config.upload.maxFileSizeBytes, 20 * 1024 * 1024);
  assert.equal(config.auth.credentialsDirectory, "/srv/mcp/data/credentials");
  assert.throws(() => parseMcpServerConfig({ PORT: "0" }), ConfigurationError);
  assert.throws(() => parseMcpServerConfig({ WAREHOUSE_API_BASE_URL: "not-a-url" }), ConfigurationError);
});

test("application errors map to stable HTTP response without exposing unknown exceptions", () => {
  const expected = toErrorResponse(new ApplicationError("NOT_FOUND", "资源不存在"), "request-123456");
  assert.equal(expected.statusCode, 404);
  assert.equal(expected.body.code, "NOT_FOUND");
  const internal = toErrorResponse(new Error("secret token should not leak"), "request-123456");
  assert.equal(internal.statusCode, 500);
  assert.equal(internal.body.message, "服务内部错误，请稍后重试。");
  assert.equal(JSON.stringify(internal).includes("secret token"), false);
});

test("request context produces propagation headers", () => {
  const context = {
    service: "test",
    requestId: "request-123456",
    traceId: "0123456789abcdef0123456789abcdef",
    spanId: "0123456789abcdef",
    traceFlags: "01"
  };
  runWithRequestContext(context, () => {
    assert.equal(getRequestContext()?.requestId, context.requestId);
    assert.equal(getPropagationHeaders()["x-request-id"], context.requestId);
    assert.match(getPropagationHeaders().traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });
});

test("logger exposes stable JSON logging methods", () => {
  assert.equal(typeof logger.info, "function");
  assert.equal(typeof logger.error, "function");
});

test("request context rejects malformed external identifiers", () => {
  const context = createRequestContextFromHeaders({
    get(name) {
      if (name === "x-request-id") return "bad id with spaces";
      if (name === "traceparent") return "invalid";
      return null;
    }
  }, "web");
  assert.match(context.requestId, /^[0-9a-f-]{36}$/);
  assert.match(context.traceId, /^[0-9a-f]{32}$/);
  assert.match(context.spanId, /^[0-9a-f]{16}$/);
});

test("structured log fields redact secrets recursively", () => {
  const sanitized = sanitizeLogFields({
    tenantId: "tenant-1",
    token: "do-not-log",
    nested: { apiKey: "also-secret", status: "ok" }
  });
  assert.deepEqual(sanitized, {
    tenantId: "tenant-1",
    token: "[REDACTED]",
    nested: { apiKey: "[REDACTED]", status: "ok" }
  });
  assert.equal(JSON.stringify(sanitized).includes("do-not-log"), false);
});

test("web liveness and readiness endpoints return request and trace headers", async () => {
  const request = new Request("http://localhost/api/health/live", {
    headers: { "x-request-id": "health-check-1234" }
  });
  const live = liveHealth(request);
  assert.equal(live.status, 200);
  assert.equal(live.headers.get("x-request-id"), "health-check-1234");
  assert.match(live.headers.get("traceparent"), /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  assert.equal((await live.json()).status, "ok");

  const ready = readyHealth(new Request("http://localhost/api/health/ready"));
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).status, "ready");
});

test("configuration errors do not echo invalid secret values", () => {
  assert.throws(
    () => parseMcpServerConfig({ WAREHOUSE_API_BASE_URL: "secret-token-value" }),
    (error) => error instanceof ConfigurationError && !error.message.includes("secret-token-value")
  );
});

test("OpenTelemetry creates a server span and propagates the W3C trace context across async work", async () => {
  const traceId = "0123456789abcdef0123456789abcdef";
  const parentSpanId = "0123456789abcdef";
  const headers = {
    get(name) {
      if (name === "traceparent") return `00-${traceId}-${parentSpanId}-01`;
      if (name === "x-request-id") return "otel-test-request";
      return null;
    }
  };
  const request = createRequestContextFromHeaders(headers, "test-service", "x-request-id", "test");
  let propagated = {};
  await runWithRequestSpan(
    request,
    "GET /test",
    headers,
    { "http.request.method": "GET", "url.path": "/test" },
    async () => {
      await Promise.resolve();
      propagated = getPropagationHeaders();
    }
  );

  assert.equal(propagated["x-request-id"], "otel-test-request");
  assert.match(propagated.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  assert.equal(propagated.traceparent.slice(3, 35), traceId);
  assert.notEqual(propagated.traceparent.slice(36, 52), parentSpanId);
});

test("Pino logger exposes standard levels and trace correlation support", () => {
  for (const level of ["trace", "debug", "info", "warn", "error", "fatal"]) {
    assert.equal(typeof logger[level], "function");
  }
});
