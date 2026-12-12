import assert from "node:assert/strict";
import { test } from "node:test";
import { stringify as toYaml } from "yaml";
import type { Connector, ConnectorResponse, TenantContext } from "@mcp/core";
import { ConnectorError } from "../adapters/rest/dist/index.js";
import {
  MAX_DOCUMENT_BYTES,
  OpenApiAdapterError,
  importOpenApi
} from "../adapters/openapi/src/index.js";
import { validateToolDefinition } from "../apps/web/src/modules/tools/registry/tool-registry-contracts.js";
import { OpenApiImportService, OpenApiImportServiceError } from "../apps/web/src/modules/openapi/openapi-import-service.js";
import type { OpenApiImportAuthorizer } from "../apps/web/src/modules/openapi/openapi-import-contracts.js";

const context = (): TenantContext => ({
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  issuer: "https://issuer.example.test",
  platformSubject: "subject",
  scopes: [],
  requestId: "be09-request",
  expiresAt: Date.now() + 60_000
});

const spec = () => ({
  openapi: "3.0.3",
  info: { title: "CRM API", version: "1.2.0" },
  paths: {
    "/customers/{customerId}": {
      parameters: [{ name: "customerId", in: "path", required: true, schema: { type: "string", minLength: 1 } }],
      get: {
        operationId: "getCustomer",
        summary: "Get a customer",
        tags: ["crm"],
        parameters: [{
          name: "include", in: "query",
          schema: { type: "string", enum: ["orders", "tickets"] }
        }],
        responses: {}
      },
      delete: {
        operationId: "deleteCustomer",
        summary: "Delete a customer",
        responses: {}
      }
    },
    "/customers": {
      post: {
        operationId: "createCustomer",
        summary: "Create a customer",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name"],
                properties: {
                  name: { type: "string", minLength: 1 },
                  tags: { type: "array", maxItems: 5, items: { type: "string" } }
                },
                additionalProperties: false
              }
            }
          }
        },
        responses: {}
      }
    }
  }
});

const options = (overrides: Record<string, unknown> = {}) => ({
  namespace: "crm",
  connectionId: "00000000-0000-4000-8000-000000000010",
  ...overrides
});

const isAdapterCode = (code: string) => (error: unknown) =>
  error instanceof OpenApiAdapterError && error.code === code;

const isServiceCode = (code: string) => (error: unknown) =>
  error instanceof OpenApiImportServiceError && error.code === code;

const authorizer = (): OpenApiImportAuthorizer => ({
  assertImportAllowed: async () => undefined,
  verifyConnection: async () => undefined
});

const response = (body: string, status = 200): ConnectorResponse => ({
  url: "https://docs.example.test/openapi.json",
  status, statusText: status === 200 ? "OK" : "Error",
  headers: { "content-type": "application/json" },
  body: Buffer.from(body)
});

test("BE-09 imports JSON OpenAPI operations into publishable Tool Drafts", () => {
  const result = importOpenApi(JSON.stringify(spec()), options());
  assert.equal(result.title, "CRM API");
  assert.equal(result.version, "1.2.0");
  assert.equal(result.drafts.length, 3);
  assert.equal(result.errors.length, 0);

  const get = result.drafts.find((draft) => draft.externalName === "getCustomer");
  assert.ok(get);
  assert.deepEqual(get.executionConfig, { method: "GET", path: "/customers/{customerId}" });
  assert.equal(get.riskLevel, "low");
  assert.equal(get.confirmationPolicy.required, false);
  assert.equal(get.idempotencyPolicy.enabled, false);
  assert.deepEqual(Object.keys(get.inputSchema.properties as Record<string, unknown>), ["customerId", "include"]);
  assert.deepEqual(get.inputSchema.required, ["customerId"]);

  const post = result.drafts.find((draft) => draft.externalName === "createCustomer");
  assert.ok(post);
  assert.equal(post.riskLevel, "medium");
  assert.equal(post.idempotencyPolicy.enabled, true);
  assert.equal(post.executionConfig.contentType, "application/json");
  assert.deepEqual(post.inputSchema.required, ["name"]);

  const del = result.drafts.find((draft) => draft.externalName === "deleteCustomer");
  assert.ok(del);
  assert.equal(del.riskLevel, "high");
  assert.equal(del.confirmationPolicy.required, true);

  for (const draft of result.drafts) {
    assert.doesNotThrow(() => validateToolDefinition(draft), draft.externalName);
  }
});

test("BE-09 accepts YAML documents and filters candidates by operationId", () => {
  const result = importOpenApi(toYaml(spec()), options({ includeOperations: ["getCustomer"] }), "yaml");
  assert.equal(result.drafts.length, 1);
  assert.equal(result.drafts[0]?.externalName, "getCustomer");
});

test("BE-09 rejects remote $ref, unsupported versions and malformed documents", () => {
  const remote = { ...spec(), components: { schemas: { X: { $ref: "https://evil.test/schema.json" } } } };
  assert.throws(() => importOpenApi(JSON.stringify(remote), options()),
    isAdapterCode("OPENAPI_REMOTE_REF_FORBIDDEN"));
  assert.throws(() => importOpenApi(JSON.stringify({ ...spec(), openapi: "2.0" }), options()),
    isAdapterCode("OPENAPI_VERSION_UNSUPPORTED"));
  assert.throws(() => importOpenApi("{not-json", options(), "json"),
    isAdapterCode("OPENAPI_INVALID_DOCUMENT"));
});

test("BE-09 reports circular references and unsupported operations per operation", () => {
  const circular = {
    openapi: "3.0.3",
    info: { title: "Circular", version: "1" },
    components: {
      schemas: {
        A: { type: "object", properties: { b: { $ref: "#/components/schemas/B" } } },
        B: { type: "object", properties: { a: { $ref: "#/components/schemas/A" } } }
      }
    },
    paths: {
      "/a": { post: { operationId: "circular", requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/A" } } } }, responses: {} } },
      "/b": { post: { operationId: "header", parameters: [{ name: "x-trace", in: "header", schema: { type: "string" } }], responses: {} } }
    }
  };
  const result = importOpenApi(JSON.stringify(circular), options());
  assert.equal(result.drafts.length, 0);
  assert.ok(result.errors.some((issue) => issue.code === "OPENAPI_CIRCULAR_REF"));
  const unsupported = result.candidates.find((item) => item.operationId === "header");
  assert.equal(unsupported?.supported, false);
  assert.match(unsupported?.unsupportedReason ?? "", /header/);
});

test("BE-09 makes duplicate operationIds unique instead of overwriting", () => {
  const duplicate = {
    openapi: "3.0.3", info: { title: "D", version: "1" },
    paths: {
      "/a": { get: { operationId: "same", responses: {} } },
      "/b": { get: { operationId: "same", responses: {} } }
    }
  };
  const names = importOpenApi(JSON.stringify(duplicate), options()).drafts.map((draft) => draft.externalName);
  assert.deepEqual(names, ["same", "same_2"]);
});

test("BE-09 fetches URL imports only through the Connector", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const connector: Connector = {
    request: async (_ctx, request, auth) => {
      calls.push({ request, auth });
      return response(JSON.stringify(spec()));
    }
  };
  const service = new OpenApiImportService(connector, authorizer());
  const result = await service.importFromUrl(
    context(), "https://docs.example.test/openapi.json?version=3", options()
  );
  assert.equal(result.drafts.length, 3);
  const request = calls[0]?.request as { baseUrl: string; path: string; method: string; query?: unknown };
  assert.equal(request.baseUrl, "https://docs.example.test");
  assert.equal(request.path, "/openapi.json");
  assert.equal(request.method, "GET");
  assert.deepEqual(request.query, { version: "3" });
});

test("BE-09 maps SSRF and fetch failures without exposing upstream details", async () => {
  const blocked: Connector = {
    request: async () => { throw new ConnectorError("SSRF_BLOCKED", "blocked"); }
  };
  await assert.rejects(
    new OpenApiImportService(blocked, authorizer()).importFromUrl(
      context(), "https://docs.example.test/openapi.json", options()
    ),
    isServiceCode("SSRF_BLOCKED")
  );
  const failing: Connector = { request: async () => response("denied", 403) };
  await assert.rejects(
    new OpenApiImportService(failing, authorizer()).importFromUrl(
      context(), "https://docs.example.test/openapi.json", options()
    ),
    isServiceCode("OPENAPI_FETCH_FAILED")
  );
  await assert.rejects(
    new OpenApiImportService(failing, authorizer()).importFromUrl(
      context(), "http://localhost/openapi.json", options()
    ),
    isServiceCode("INVALID_OPENAPI_URL")
  );
});

test("BE-09 rejects oversized documents before parsing", async () => {
  const service = new OpenApiImportService({ request: async () => response("") }, authorizer());
  await assert.rejects(
    service.importFromText(context(), "x".repeat(MAX_DOCUMENT_BYTES + 1), options()),
    isServiceCode("OPENAPI_DOCUMENT_TOO_LARGE")
  );
});