import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InternalServiceAuthenticator
} from "../packages/contracts/src/internal-service-auth.js";
import {
  InternalApiError,
  WebInternalApiClient
} from "../apps/mcp-server/src/internal-api/client.js";

const secret = "mcp01-internal-service-secret-at-least-32-bytes";
const identity = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  issuer: "https://issuer.example.test",
  subject: "subject",
  authorizationId: "authorization-1",
  scopes: ["tools:read", "tools:call"],
  requestId: "req-1"
};

const client = (fetchImpl: typeof fetch) => new WebInternalApiClient({
  baseUrl: "https://web.example.test", secret,
  audience: "mcp-web-internal", serviceId: "mcp-server"
}, { fetchImpl });

test("MCP-01 internal client signs each request and verifies the response envelope", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const verifier = new InternalServiceAuthenticator({ secret, audience: "mcp-web-internal" });
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    verifier.authenticate({
      authorization: new Headers(init?.headers).get("authorization") ?? undefined,
      method: init?.method ?? "POST",
      path: new URL(String(url)).pathname,
      body: String(init?.body ?? "")
    });
    return new Response(JSON.stringify({
      code: 0, message: "success",
      data: { tools: [{ name: "crm.lookup", description: "Lookup", inputSchema: { type: "object" }, version: 1 }] }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const tools = await client(fakeFetch).listTools(identity);
  assert.equal(tools[0]?.name, "crm.lookup");
  assert.equal(calls[0]?.url, "https://web.example.test/internal/v1/mcp/tools/list");
  const payload = JSON.parse(String(calls[0]?.init.body));
  assert.equal(payload.requestId, identity.requestId);
  assert.equal(payload.authorizationId, identity.authorizationId);
});

test("MCP-01 internal client forwards tool calls and maps error envelopes", async () => {
  const successFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    assert.match(String(url), /\/internal\/v1\/mcp\/tools\/call$/);
    assert.equal(JSON.parse(body).toolName, "crm.lookup");
    return new Response(JSON.stringify({
      code: 0, message: "success",
      data: { requestId: "req-1", status: "succeeded", content: [{ type: "text", text: "ok" }] }
    }), { status: 200 });
  }) as typeof fetch;
  const result = await client(successFetch).callTool(identity, {
    toolName: "crm.lookup", arguments: { customerId: "c-1" }
  });
  assert.equal(result.content[0]?.text, "ok");

  const failingFetch = (async () => new Response(JSON.stringify({
    code: "AUTHORIZATION_REVOKED", message: "revoked", requestId: "req-1"
  }), { status: 403 })) as typeof fetch;
  await assert.rejects(client(failingFetch).callTool(identity, { toolName: "x", arguments: {} }),
    (error: unknown) => error instanceof InternalApiError &&
      error.code === "AUTHORIZATION_REVOKED" && error.status === 403);
});

test("MCP-01 internal client rejects plaintext non-loopback endpoints", () => {
  assert.throws(() => new WebInternalApiClient({
    baseUrl: "http://web.example.test", secret,
    audience: "mcp-web-internal", serviceId: "mcp-server"
  }), /HTTPS/);
  assert.doesNotThrow(() => new WebInternalApiClient({
    baseUrl: "http://localhost:3000", secret,
    audience: "mcp-web-internal", serviceId: "mcp-server"
  }));
});