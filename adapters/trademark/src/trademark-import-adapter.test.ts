import assert from "node:assert/strict";
import test from "node:test";
import type { Connector, ConnectorRequest, TenantContext } from "../../../packages/core/dist/index.js";
import { TrademarkAdapterError, TrademarkImportAdapter } from "./trademark-import-adapter.js";

const context = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  issuer: "https://issuer.example",
  platformSubject: "subject",
  scopes: ["tools:call"],
  requestId: "req-1",
  expiresAt: Date.now() + 60_000
} as TenantContext;

function connectorWith(handler: (request: ConnectorRequest) => Promise<{status:number;body:Uint8Array}>): Connector {
  return {
    request: async (_context, request) => {
      const response = await handler(request);
      return { url: "https://warehouse.example/import", status: response.status,
        statusText: "", headers: {}, body: response.body };
    }
  };
}

const input = {
  context, baseUrl: "https://warehouse.example", path: "/warehouse/warehouse/batchImport",
  fileName: "导入商标.xlsx", bytes: Buffer.from("excel-bytes"), importType: "中圆商标",
  userId: "server-user", agencyId: "server-agency", agencyName: "示例机构",
  timeoutMs: 5000, auth: { headers: { token: "credential-token" } }
};

test("builds multipart request and preserves file bytes and server-owned identity", async () => {
  let captured: ConnectorRequest | undefined;
  const adapter = new TrademarkImportAdapter(connectorWith(async (request) => {
    captured = request;
    return { status: 200, body: Buffer.from("imported") };
  }));
  const result = await adapter.importExcel({ ...input, idempotencyKey: "ext01-idempotency-key" });
  assert.equal(result.body, "imported");
  assert.equal(captured?.method, "POST");
  assert.equal(captured?.headers?.["idempotency-key"], "ext01-idempotency-key");
  assert.match(captured?.headers?.["content-type"] ?? "", /^multipart\/form-data; boundary=/);
  const body = Buffer.from(captured?.body as Uint8Array).toString("utf8");
  assert.match(body, /name="type"\r\n\r\n中圆商标/);
  assert.match(body, /name="userId"\r\n\r\nserver-user/);
  assert.match(body, /name="agencyId"\r\n\r\nserver-agency/);
  assert.ok(body.includes("excel-bytes"));
  assert.ok(!body.includes("credential-token"));
});

test("maps upstream authentication and authorization failures without exposing body", async () => {
  for (const [status, code] of [[401, "UPSTREAM_AUTHENTICATION_REQUIRED"], [403, "UPSTREAM_AUTHORIZATION_DENIED"]] as const) {
    const adapter = new TrademarkImportAdapter(connectorWith(async () => ({ status, body: Buffer.from("secret upstream detail") })));
    await assert.rejects(() => adapter.importExcel(input), (error: unknown) =>
      error instanceof TrademarkAdapterError && error.code === code && !error.message.includes("secret"));
  }
});

test("rejects invalid filename and oversized payload before connector call", async () => {
  let calls = 0;
  const adapter = new TrademarkImportAdapter(connectorWith(async () => {
    calls += 1;
    return { status: 200, body: Buffer.alloc(0) };
  }));
  await assert.rejects(() => adapter.importExcel({ ...input, fileName: "../../bad.xlsx" }),
    (error: unknown) => error instanceof TrademarkAdapterError && error.code === "INVALID_INPUT");
  assert.equal(calls, 0);
});

test("maps Connector timeout and rate limiting to stable adapter errors", async () => {
  const timeoutConnector: Connector = {
    request: async () => { throw Object.assign(new Error("timeout"), { code: "TIMEOUT" }); }
  };
  await assert.rejects(() => new TrademarkImportAdapter(timeoutConnector).importExcel(input),
    (error: unknown) => error instanceof TrademarkAdapterError && error.code === "UPSTREAM_TIMEOUT");

  const limitedConnector: Connector = {
    request: async () => { throw Object.assign(new Error("limited"), { code: "RATE_LIMITED" }); }
  };
  await assert.rejects(() => new TrademarkImportAdapter(limitedConnector).importExcel(input),
    (error: unknown) => error instanceof TrademarkAdapterError && error.code === "UPSTREAM_UNAVAILABLE");
});

test("rejects multipart field collisions with identity fields before sending", async () => {
  let calls = 0;
  const adapter = new TrademarkImportAdapter(connectorWith(async () => {
    calls += 1;
    return { status: 200, body: Buffer.alloc(0) };
  }));
  await assert.rejects(() => adapter.importExcel({ ...input, fileField: "type" }),
    (error: unknown) => error instanceof TrademarkAdapterError && error.code === "INVALID_INPUT");
  await assert.rejects(() => adapter.importExcel({ ...input, typeField: "agencyId" }),
    (error: unknown) => error instanceof TrademarkAdapterError && error.code === "INVALID_INPUT");
  assert.equal(calls, 0);
});

test("propagates only validated request ID and W3C trace context through the Connector", async () => {
  let captured: ConnectorRequest | undefined;
  const adapter = new TrademarkImportAdapter(connectorWith(async (request) => {
    captured = request;
    return { status: 200, body: Buffer.from("ok") };
  }));
  await adapter.importExcel({
    ...input,
    propagationHeaders: {
      "x-request-id": "ext01-request-123",
      traceparent: "00-11111111111111111111111111111111-2222222222222222-01"
    }
  });
  assert.equal(captured?.headers?.["x-request-id"], "ext01-request-123");
  assert.equal(captured?.headers?.traceparent,
    "00-11111111111111111111111111111111-2222222222222222-01");
  await assert.rejects(() => adapter.importExcel({
    ...input,
    propagationHeaders: { authorization: "Bearer attacker" }
  }), (error: unknown) => error instanceof TrademarkAdapterError && error.code === "INVALID_INPUT");
});
