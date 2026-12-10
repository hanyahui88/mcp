import test from "node:test";
import assert from "node:assert/strict";
import { parseBaseConfig, parseMcpServerConfig, ConfigurationError } from "../packages/config/src/index.ts";
import { ApplicationError, toErrorResponse } from "../packages/contracts/src/errors.ts";
import { getPropagationHeaders, getRequestContext, logger, runWithRequestContext } from "../packages/observability/src/index.ts";

test("base config applies safe defaults and validates log level", () => {
  const config = parseBaseConfig("worker", {});
  assert.equal(config.serviceName, "worker");
  assert.equal(config.environment, "development");
  assert.equal(config.logLevel, "info");
  assert.throws(() => parseBaseConfig("worker", { LOG_LEVEL: "verbose" }), ConfigurationError);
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
