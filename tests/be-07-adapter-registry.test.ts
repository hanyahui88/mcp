import assert from "node:assert/strict";
import { test } from "node:test";
import type { Connector, ConnectorRequest, ConnectorResponse, TenantContext } from "../packages/core/src/index.js";
import { RestToolAdapter } from "../adapters/rest/src/rest-tool-adapter.js";
import { ToolAdapterRegistry } from "../apps/web/src/modules/tools/execution/tool-adapter-registry.js";

const context: TenantContext = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  issuer: "https://issuer.example.test",
  platformSubject: "subject",
  scopes: [],
  requestId: "adapter-registry-test",
  expiresAt: Date.now() + 60_000
};

const response: ConnectorResponse = {
  url: "https://api.example.test/v1/items/1",
  status: 200,
  statusText: "OK",
  headers: { "content-type": "application/json" },
  body: new TextEncoder().encode("{\"id\":1}")
};

test("BE-07 Adapter Registry rejects invalid, duplicate and unknown keys", async () => {
  const connector: Connector = { request: async () => response };
  const adapter = new RestToolAdapter(connector);
  const registry = new ToolAdapterRegistry();
  assert.throws(() => registry.register("Invalid_Key", adapter), /KEY_INVALID/);
  registry.register("rest-http", adapter);
  assert.throws(() => registry.register("rest-http", adapter), /ALREADY_REGISTERED/);
  assert.throws(() => registry.execute("missing", {
    context, baseUrl: "https://api.example.test",
    config: { method: "GET", path: "/v1/items/1" },
    arguments: {}, connectionTimeoutMs: 5000
  }), /TOOL_ADAPTER_NOT_REGISTERED/);
});

test("BE-07 registered rest-http Adapter forwards cancellation signal to SEC-01 Connector", async () => {
  let captured: ConnectorRequest | undefined;
  const connector: Connector = {
    async request(_context, request) {
      captured = request;
      return response;
    }
  };
  const registry = new ToolAdapterRegistry().register("rest-http", new RestToolAdapter(connector));
  const controller = new AbortController();
  const result = await registry.execute("rest-http", {
    context,
    baseUrl: "https://api.example.test",
    config: { method: "GET", path: "/v1/items/1", adapterKey: "rest-http" },
    arguments: {},
    connectionTimeoutMs: 5000,
    signal: controller.signal
  });
  assert.equal(result.status, 200);
  assert.equal(captured?.signal, controller.signal);
});
