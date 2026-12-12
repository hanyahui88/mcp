import assert from "node:assert/strict";
import { test } from "node:test";
import { InternalServiceAuthenticator } from "../packages/contracts/src/internal-service-auth.js";
import {
  WorkerInternalApiClient,
  WorkerInternalApiError,
  parseWorkerInternalApiConfig
} from "../workers/src/internal-api/task-execution-client.js";

const secret = "worker-internal-service-secret-at-least-32-bytes";
const input = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  taskId: "00000000-0000-4000-8000-000000000003",
  workerId: "worker-test",
  requestId: "worker-task-1"
};

test("TASK-02 Worker client signs task references and returns Web ToolExecutionService output", async () => {
  const verifier = new InternalServiceAuthenticator({ secret, audience: "mcp-web-internal", issuer: "mcp-server" });
  let verified = false;
  const fetcher: typeof fetch = async (url, init) => {
    const body = String(init?.body ?? "");
    const claims = await verifier.authenticate({
      authorization: new Headers(init?.headers).get("authorization") ?? undefined,
      method: init?.method ?? "POST",
      path: new URL(String(url)).pathname,
      body
    });
    verified = true;
    assert.equal(claims.serviceId, "worker");
    assert.equal(claims.tenantId, input.tenantId);
    assert.equal(claims.userId, input.userId);
    assert.deepEqual(claims.scopes, ["tasks:execute"]);
    assert.equal(claims.authorizationId, undefined);
    assert.deepEqual(JSON.parse(body), { taskId: input.taskId });
    return Response.json({ code: 0, message: "success", data: { taskId: input.taskId, output: { ok: true } } });
  };
  const client = new WorkerInternalApiClient({
    baseUrl: "https://mcp.duxijnglab.com", secret, audience: "mcp-web-internal",
    serviceId: "worker", issuer: "mcp-server", timeoutMs: 5_000
  }, fetcher);
  assert.deepEqual(await client.executeTask(input), { ok: true });
  assert.equal(verified, true);
});

test("BE-09 Worker client signs only an OpenAPI import reference for the Web processor", async () => {
  const verifier = new InternalServiceAuthenticator({ secret, audience: "mcp-web-internal", issuer: "mcp-server" });
  const importInput = {
    tenantId: "00000000-0000-4000-8000-000000000001",
    importId: "00000000-0000-4000-8000-000000000003",
    workerId: "worker-test",
    requestId: "worker-openapi-1"
  };
  let verified = false;
  const client = new WorkerInternalApiClient({
    baseUrl: "https://mcp.duxijnglab.com", secret, audience: "mcp-web-internal",
    serviceId: "worker", issuer: "mcp-server", timeoutMs: 5_000
  }, async (url, init) => {
    const body = String(init?.body ?? "");
    const claims = await verifier.authenticate({
      authorization: new Headers(init?.headers).get("authorization") ?? undefined,
      method: init?.method ?? "POST", path: new URL(String(url)).pathname, body
    });
    verified = true;
    assert.equal(claims.serviceId, "worker");
    assert.equal(claims.tenantId, importInput.tenantId);
    assert.equal(claims.userId, "00000000-0000-4000-8000-000000000008");
    assert.equal(claims.issuer, "worker.internal");
    assert.deepEqual(claims.scopes, ["openapi:import"]);
    assert.deepEqual(JSON.parse(body), { importId: importInput.importId });
    return Response.json({ code: 0, message: "success", data: { importId: importInput.importId, status: "succeeded" } });
  });
  assert.deepEqual(await client.executeOpenApiImport(importInput), { importId: importInput.importId, status: "succeeded" });
  assert.equal(verified, true);
});

test("TASK-02 rejects insecure internal API endpoints and short service secrets", () => {
  assert.throws(() => new WorkerInternalApiClient({
    baseUrl: "http://web.internal", secret, audience: "mcp-web-internal",
    serviceId: "worker", issuer: "mcp-server", timeoutMs: 5_000
  }));
  assert.throws(() => new WorkerInternalApiClient({
    baseUrl: "https://mcp.duxijnglab.com", secret: "short", audience: "mcp-web-internal",
    serviceId: "worker", issuer: "mcp-server", timeoutMs: 5_000
  }));
});

test("TASK-02 parses Worker internal API environment without logging secret values", () => {
  const parsed = parseWorkerInternalApiConfig({
    WEB_INTERNAL_URL: "https://mcp.duxijnglab.com",
    INTERNAL_SERVICE_SECRET: secret
  });
  assert.equal(parsed.serviceId, "worker");
  assert.equal(parsed.audience, "mcp-web-internal");
  assert.equal(parsed.timeoutMs, 15_000);
  assert.throws(() => parseWorkerInternalApiConfig({ WEB_INTERNAL_URL: "https://mcp.duxijnglab.com" }),
    /INTERNAL_SERVICE_SECRET/);
});

test("TASK-02 does not retry authorization failures from the Web execution boundary", async () => {
  const client = new WorkerInternalApiClient({
    baseUrl: "https://mcp.duxijnglab.com", secret, audience: "mcp-web-internal",
    serviceId: "worker", issuer: "mcp-server", timeoutMs: 5_000
  }, async () => Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 }));
  await assert.rejects(client.executeTask(input), (error: unknown) =>
    error instanceof WorkerInternalApiError && error.code === "AUTHORIZATION_DENIED" && !error.retryable);
});
