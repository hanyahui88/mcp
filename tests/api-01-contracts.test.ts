import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readOpenApiDocument } from "../adapters/openapi/src/index.js";
import {
  ApiErrorResponseSchema,
  ConnectionCreateRequestSchema,
  InternalToolCallRequestSchema,
  ProviderConfigCreateRequestSchema,
  SkillCreateRequestSchema,
  TaskCreateRequestSchema
} from "../packages/contracts/src/saas-api.js";

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const specUrl = new URL("../packages/contracts/openapi/saas-v1.json", import.meta.url);

async function loadSpec() {
  return JSON.parse(await readFile(specUrl, "utf8")) as Record<string, unknown>;
}

function operations(spec: any): Array<{ path: string; method: string; operation: any }> {
  const result: Array<{ path: string; method: string; operation: any }> = [];
  for (const [path, item] of Object.entries(spec.paths as Record<string, any>)) {
    for (const method of METHODS) {
      if (item[method]) result.push({ path, method, operation: item[method] });
    }
  }
  return result;
}

function refs(value: unknown, result: string[] = []): string[] {
  if (Array.isArray(value)) { for (const item of value) refs(item, result); return result; }
  if (!value || typeof value !== "object") return result;
  for (const [key, child] of Object.entries(value)) {
    if (key === "$ref" && typeof child === "string") result.push(child);
    else refs(child, result);
  }
  return result;
}

test("API-01 spec is valid OpenAPI 3.x with unique operationIds and resolvable refs", async () => {
  const spec = await loadSpec();
  assert.doesNotThrow(() => readOpenApiDocument(JSON.stringify(spec)));
  const ops = operations(spec);
  assert.ok(ops.length >= 50);
  const ids = ops.map((item) => item.operation.operationId);
  assert.equal(new Set(ids).size, ids.length, "operationId must be unique");

  const schemas = (spec.components as any).schemas as Record<string, unknown>;
  for (const reference of refs(spec.components)) {
    const name = reference.replace("#/components/schemas/", "");
    assert.ok(schemas[name], `unresolved schema ref: ${reference}`);
  }
  for (const { operation } of ops) {
    assert.ok(Array.isArray(operation.tags) && operation.tags.length, `${operation.operationId} tags`);
    const statuses = Object.keys(operation.responses).map(Number);
    assert.ok(statuses.some((status) => status >= 200 && status < 400), `${operation.operationId} success`);
    if (operation.operationId !== "healthLive") {
      assert.ok(statuses.some((status) => status >= 400), `${operation.operationId} error response`);
    }
  }
});

test("API-01 every path parameter is declared and every idempotent operation accepts Idempotency-Key", async () => {
  const spec = await loadSpec();
  for (const { path, method, operation } of operations(spec)) {
    const placeholders = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
    const params = (operation.parameters ?? []) as Array<{ name: string; in: string; required?: boolean }>;
    for (const name of placeholders) {
      const param = params.find((item) => item.name === name && item.in === "path");
      assert.ok(param?.required, `${method.toUpperCase()} ${path} missing path parameter ${name}`);
    }
    if (operation["x-idempotent"]) {
      assert.ok(params.some((item) => item.name === "Idempotency-Key" && item.in === "header"),
        `${operation.operationId} must declare Idempotency-Key`);
    }
    if (operation.requestBody) {
      assert.ok(["post", "put", "patch"].includes(method), `${method} ${path} must not have a body`);
      const media = Object.values(operation.requestBody.content as Record<string, { schema?: unknown }>)[0];
      assert.ok(media?.schema, `${operation.operationId} body schema`);
    }
  }
});

test("API-01 internal MCP operations require service identity, public endpoints do not require a session", async () => {
  const spec = await loadSpec();
  const ops = operations(spec);
  for (const { path, operation } of ops) {
    if (path.startsWith("/internal/")) {
      assert.deepEqual(operation.security, [{ serviceBearer: [] }], `${operation.operationId} service identity`);
    }
    if (["healthLive", "healthReady", "authLogin", "authCallback"].includes(operation.operationId)) {
      assert.deepEqual(operation.security, [], `${operation.operationId} public`);
    }
  }
  assert.deepEqual(spec.security, [{ session: [] }]);
});

test("API-01 Zod contracts match documented request shapes and reject unknown fields", () => {
  assert.doesNotThrow(() => TaskCreateRequestSchema.parse({
    toolId: "00000000-0000-4000-8000-000000000010",
    toolVersionId: "00000000-0000-4000-8000-000000000011",
    input: { customerId: "c-1" }, idempotencyKey: "idem-1"
  }));
  assert.throws(() => TaskCreateRequestSchema.parse({
    toolId: "00000000-0000-4000-8000-000000000010",
    toolVersionId: "00000000-0000-4000-8000-000000000011",
    input: {}, idempotencyKey: "idem-1", tenantId: "forged"
  }));

  assert.doesNotThrow(() => ProviderConfigCreateRequestSchema.parse({
    provider: "openai-compatible", displayName: "Team", model: "gpt", baseUrl: "https://api.example.test"
  }));
  assert.throws(() => ProviderConfigCreateRequestSchema.parse({
    provider: "openai-compatible", displayName: "Team", model: "gpt", apiKey: "secret"
  }));

  assert.doesNotThrow(() => SkillCreateRequestSchema.parse({
    name: "order-help", description: "help", content: "# Help"
  }));
  assert.throws(() => SkillCreateRequestSchema.parse({
    name: "Bad Name", description: "help", content: "# Help"
  }));

  assert.doesNotThrow(() => ConnectionCreateRequestSchema.parse({
    name: "CRM", systemType: "rest", environment: "development",
    baseUrl: "https://crm.example.test", authType: "bearer"
  }));

  assert.doesNotThrow(() => InternalToolCallRequestSchema.parse({
    requestId: "req-1", toolName: "crm.lookup", arguments: { id: "1" }
  }));
  assert.throws(() => InternalToolCallRequestSchema.parse({
    requestId: "req-1", toolName: "crm.lookup", arguments: {},
    baseUrl: "https://evil.test"
  }));

  assert.doesNotThrow(() => ApiErrorResponseSchema.parse({
    code: "IDEMPOTENCY_CONFLICT", message: "conflict", requestId: "req-1"
  }));
  assert.throws(() => ApiErrorResponseSchema.parse({ code: "X", message: "m" }));
});

test("API-01 tool test contract accepts arbitrary business arguments", async () => {
  const spec = await loadSpec() as {
    components: { schemas: Record<string, { properties: Record<string, Record<string, unknown>> }> };
  };
  const argumentsSchema = spec.components.schemas.ToolTest?.properties.arguments;
  assert.equal(argumentsSchema?.additionalProperties, true);
});