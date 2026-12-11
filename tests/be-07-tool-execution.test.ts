import assert from "node:assert/strict";
import { test } from "node:test";
import { ToolExecutionCommandSchema } from "../packages/contracts/src/tool-execution.js";
import type { Connector, ConnectorRequest, ConnectorResponse, TenantContext } from "../packages/core/src/index.js";
import { RestToolAdapter, RestToolAdapterError } from "../adapters/rest/src/rest-tool-adapter.js";
import { hashToolArguments, validateToolArguments, ToolInputValidationError } from "../apps/web/src/modules/tools/execution/tool-input-validator.js";
import { ToolExecutionAuthorizer } from "../apps/web/src/modules/tools/execution/tool-execution-authorizer.js";
import { redactToolOutput } from "../apps/web/src/modules/tools/execution/tool-execution-service.js";

const context: TenantContext = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  issuer: "https://issuer.example.test",
  platformSubject: "subject",
  scopes: [],
  requestId: "be07-test",
  expiresAt: Date.now() + 60_000
};

test("BE-07 strictly validates arguments against the published JSON Schema", () => {
  const schema = {
    type: "object",
    properties: {
      customerId: { type: "string", minLength: 1, maxLength: 64 },
      includeHistory: { type: "boolean" }
    },
    required: ["customerId"],
    additionalProperties: false
  };
  assert.deepEqual(validateToolArguments(schema, { customerId: "C-1", includeHistory: true }), {
    customerId: "C-1", includeHistory: true
  });
  assert.throws(() => validateToolArguments(schema, { includeHistory: true }), ToolInputValidationError);
  assert.throws(() => validateToolArguments(schema, { customerId: "C-1", tenantId: "other" }), ToolInputValidationError);
  assert.throws(() => validateToolArguments(schema, { customerId: 3 }), ToolInputValidationError);
});

test("BE-07 produces stable argument hashes independent of object key order", () => {
  assert.equal(hashToolArguments({ a: 1, b: { x: true, y: "v" } }),
    hashToolArguments({ b: { y: "v", x: true }, a: 1 }));
});

test("BE-07 rejects forged identity, connection and route fields at command boundary", () => {
  assert.equal(ToolExecutionCommandSchema.safeParse({
    toolName: "crm.lookup_customer", arguments: { customerId: "C-1" }
  }).success, true);
  assert.equal(ToolExecutionCommandSchema.safeParse({
    toolName: "crm.lookup_customer", arguments: { nested: { tenant_id: "other" } }
  }).success, false);
  assert.equal(ToolExecutionCommandSchema.safeParse({
    toolName: "crm.lookup_customer", arguments: { customerId: "C-1" }, baseUrl: "https://evil.test"
  }).success, false);
});

test("BE-07 REST adapter interpolates trusted path config and uses only Connector", async () => {
  let captured: { context: TenantContext; request: ConnectorRequest; auth?: unknown } | undefined;
  const response: ConnectorResponse = {
    url: "https://crm.example.test/customers/C-1",
    status: 200,
    statusText: "OK",
    headers: { "content-type": "application/json" },
    body: new TextEncoder().encode("{\"id\":\"C-1\"}")
  };
  const connector: Connector = {
    async request(receivedContext, request, auth) {
      captured = { context: receivedContext, request, auth };
      return response;
    }
  };
  const auth = { headers: { authorization: "Bearer private" } };
  const result = await new RestToolAdapter(connector).execute({
    context, baseUrl: "https://crm.example.test",
    config: { method: "GET", path: "/customers/{customerId}", timeoutMs: 5000 },
    arguments: { customerId: "C-1", expand: "contacts" },
    auth, connectionTimeoutMs: 10_000
  });
  assert.equal(result.status, 200);
  assert.ok(captured);
  assert.equal(captured.context, context);
  assert.equal(captured.request.baseUrl, "https://crm.example.test");
  assert.equal(captured.request.path, "/customers/C-1");
  assert.deepEqual(captured.request.query, { expand: "contacts" });
  assert.deepEqual(captured.auth, auth);
});

test("BE-07 REST adapter rejects traversal and unresolved path parameters before network I/O", async () => {
  let called = false;
  const connector: Connector = {
    async request() {
      called = true;
      throw new Error("must not be called");
    }
  };
  const adapter = new RestToolAdapter(connector);
  await assert.rejects(adapter.execute({
    context, baseUrl: "https://crm.example.test",
    config: { method: "GET", path: "/customers/../admin" },
    arguments: {}, connectionTimeoutMs: 5000
  }), RestToolAdapterError);
  await assert.rejects(adapter.execute({
    context, baseUrl: "https://crm.example.test",
    config: { method: "GET", path: "/customers/{customerId}" },
    arguments: {}, connectionTimeoutMs: 5000
  }), RestToolAdapterError);
  assert.equal(called, false);
});

test("BE-07 rechecks active tenant membership and context expiry before execution", async () => {
  const repository = {
    resolveMembership: async () => ({
      tenantId: context.tenantId,
      userId: context.userId,
      role: "member",
      tenantStatus: "active",
      membershipStatus: "active"
    })
  };
  await new ToolExecutionAuthorizer(repository as never).authorize(context);
  await assert.rejects(
    new ToolExecutionAuthorizer(repository as never).authorize({ ...context, expiresAt: 1 }),
    /expired|unauthorized/i
  );
});

 
test("BE-07 redacts secret-shaped fields and bearer values recursively", () => {
  const value = redactToolOutput({
    access_token: "access-secret",
    nested: { apiKey: "api-secret", password: "pw" },
    message: "Authorization: Bearer upstream-secret"
  });
  assert.deepEqual(value, {
    access_token: "[REDACTED]",
    nested: { apiKey: "[REDACTED]", password: "[REDACTED]" },
    message: "Authorization: Bearer [REDACTED]"
  });
});
