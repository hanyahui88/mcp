import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { test } from "node:test";
import {
  InternalServiceAuthenticator
} from "../packages/contracts/src/internal-service-auth.js";
import {
  InternalApiError,
  WebInternalApiClient
} from "../apps/mcp-server/src/internal-api/client.js";
import { createMcpServer } from "../apps/mcp-server/src/mcp-server.js";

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
      data: { tools: [{ name: "crm.lookup", description: "Lookup", inputSchema: { type: "object" }, version: 1, requiresConfirmation: false }] }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const tools = await client(fakeFetch).listTools(identity);
  assert.equal(tools[0]?.name, "crm.lookup");
  assert.equal(calls[0]?.url, "https://web.example.test/internal/v1/mcp/tools/list");
  const payload = JSON.parse(String(calls[0]?.init.body));
  assert.equal(payload.requestId, identity.requestId);
  assert.equal(payload.authorizationId, identity.authorizationId);
});

test("MCP-01 internal client requests a server-issued high-risk confirmation", async () => {
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(new URL(String(url)).pathname, "/internal/v1/mcp/tools/confirm");
    const payload = JSON.parse(String(init?.body ?? "{}"));
    assert.equal(payload.toolName, "crm.delete_customer");
    assert.deepEqual(payload.arguments, { customerId: "c-1" });
    return Response.json({
      code: 0, message: "success",
      data: { confirmationId: "confirm-once", expiresAt: "2026-12-12T10:00:00.000Z" }
    });
  }) as typeof fetch;
  const grant = await client(fakeFetch).confirmTool(identity, {
    toolName: "crm.delete_customer",
    arguments: { customerId: "c-1" }
  });
  assert.equal(grant.confirmationId, "confirm-once");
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
test("MCP-01 rejects a revoked authorization before loading tenant tools", async () => {
  const calls: string[] = [];
  const revokedClient = {
    async introspect(_identity: typeof identity, authorizationId: string) {
      calls.push("introspect");
      return { authorizationId, active: false, tenantId: identity.tenantId, scopes: [] };
    },
    async listTools() {
      calls.push("listTools");
      return [];
    }
  } as never;

  await assert.rejects(
    createMcpServer({ attach() {} } as never, {
      internalApiClient: revokedClient,
      identity
    }),
    /授权已撤销/
  );
  assert.deepEqual(calls, ["introspect"],
    "a revoked authorization must be rejected before the tenant Tool Registry is queried");
});

test("MCP-01 exposes tenant-scoped Web tools through the standard MCP protocol", async () => {
  const calls: string[] = [];
  const verifier = new InternalServiceAuthenticator({ secret, audience: "mcp-web-internal" });
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    verifier.authenticate({
      authorization: new Headers(init?.headers).get("authorization") ?? undefined,
      method: init?.method ?? "POST",
      path,
      body: String(init?.body ?? "")
    });
    if (path.endsWith("/authorization/introspect")) {
      return Response.json({ code: 0, message: "success", data: {
        authorizationId: identity.authorizationId,
        active: true,
        tenantId: identity.tenantId,
        scopes: ["tools:read", "tools:call"]
      } });
    }
    if (path.endsWith("/tools/list")) {
      return Response.json({ code: 0, message: "success", data: { tools: [{
        name: "crm.lookup",
        description: "按客户编号查询 CRM 客户",
        inputSchema: {
          type: "object",
          properties: { customerId: { type: "string", minLength: 1 } },
          required: ["customerId"],
          additionalProperties: false
        },
        version: 3,
        requiresConfirmation: false
      }] } });
    }
    if (path.endsWith("/tools/call")) {
      const payload = JSON.parse(String(init?.body ?? "{}"));
      assert.equal(payload.toolName, "crm.lookup");
      assert.deepEqual(payload.arguments, { customerId: "customer-1" });
      return Response.json({ code: 0, message: "success", data: {
        requestId: identity.requestId,
        status: "succeeded",
        content: [{ type: "text", text: "CRM 客户查询成功" }]
      } });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;

  const internalClient = client(fakeFetch);
  const skills = { attach() {} } as never;
  const handler = createMcpHandler(async () => createMcpServer(skills, {
    internalApiClient: internalClient,
    identity
  }));
  const app = express();
  app.use(express.json());
  const nodeHandler = toNodeHandler(handler);
  app.all("/mcp", (req, res) => void nodeHandler(req, res, req.body));
  const httpServer = app.listen(0, "127.0.0.1");
  await once(httpServer, "listening");
  const address = httpServer.address();
  assert.ok(address && typeof address === "object");
  const mcpClient = new Client({ name: "mcp-01-bridge-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`));

  try {
    await mcpClient.connect(transport);
    const listed = await mcpClient.listTools();
    const tool = listed.tools.find((item) => item.name === "crm.lookup");
    assert.ok(tool, "remote tool must be discoverable through MCP tools/list");
    assert.ok(listed.tools.some((item) => item.name === "ping"));
    assert.equal(listed.tools.some((item) => item.name === "import_trademark_excel"), false,
      "SaaS mode must not expose the legacy direct-to-warehouse tool");
    assert.deepEqual(tool.inputSchema.required, ["customerId"]);
    const result = await mcpClient.callTool({
      name: "crm.lookup",
      arguments: { customerId: "customer-1" }
    });
    assert.equal(result.isError, false);
    assert.equal(result.content[0]?.type, "text");
    assert.equal(result.content[0]?.text, "CRM 客户查询成功");
    assert.ok(calls.includes("/internal/v1/mcp/authorization/introspect"));
    assert.ok(calls.includes("/internal/v1/mcp/tools/list"));
    assert.ok(calls.includes("/internal/v1/mcp/tools/call"));
  } finally {
    await mcpClient.close().catch(() => undefined);
    httpServer.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => error ? reject(error) : resolve());
    });
  }
});
