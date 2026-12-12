import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InternalServiceAuthError,
  InternalServiceAuthenticator
} from "../packages/contracts/src/internal-service-auth.js";
import { apiError, apiOk, ApiRequestError } from "../apps/web/src/server/api-response.js";
import {
  platformSessionFromClaims,
  tenantContextFromClaims
} from "../apps/web/src/server/internal-api.js";

const secret = "test-internal-service-secret-at-least-32-bytes";
const tenantId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";

const tokenInput = () => ({
  serviceId: "mcp-server", tenantId, userId,
  issuer: "https://issuer.example.test", subject: "subject",
  scopes: ["tools:read", "tools:call"], requestId: "req-1",
  method: "POST", path: "/internal/v1/mcp/tools/list", body: "{}"
});

const isCode = (code: string) => (error: unknown) =>
  error instanceof InternalServiceAuthError && error.code === code;

test("API-02 internal service tokens bind method, path, body and audience", async () => {
  const authenticator = new InternalServiceAuthenticator({ secret, audience: "mcp-web-internal" });
  const token = authenticator.createToken(tokenInput());
  const claims = await authenticator.authenticate({
    authorization: `Bearer ${token}`, method: "POST",
    path: "/internal/v1/mcp/tools/list", body: "{}"
  });
  assert.equal(claims.tenantId, tenantId);
  assert.equal(claims.userId, userId);
  assert.deepEqual(claims.scopes, ["tools:read", "tools:call"]);
  assert.equal(platformSessionFromClaims(claims).userId, userId);
  assert.equal(tenantContextFromClaims(claims).tenantId, tenantId);
});

test("API-02 rejects tampered, wrong-audience, mismatched and replayed tokens", async () => {
  const authenticator = new InternalServiceAuthenticator({ secret, audience: "mcp-web-internal" });
  const token = authenticator.createToken(tokenInput());
  await assert.rejects(authenticator.authenticate({
    authorization: `Bearer ${token}x`, method: "POST", path: "/internal/v1/mcp/tools/list", body: "{}"
  }), isCode("INTERNAL_TOKEN_INVALID"));
  await assert.rejects(authenticator.authenticate({
    authorization: `Bearer ${token}`, method: "POST", path: "/internal/v1/mcp/tools/call", body: "{}"
  }), isCode("INTERNAL_TOKEN_INVALID"));
  await assert.rejects(authenticator.authenticate({
    authorization: `Bearer ${token}`, method: "POST", path: "/internal/v1/mcp/tools/list", body: "{\"x\":1}"
  }), isCode("INTERNAL_TOKEN_INVALID"));
  await authenticator.authenticate({
    authorization: `Bearer ${token}`, method: "POST", path: "/internal/v1/mcp/tools/list", body: "{}"
  });
  await assert.rejects(authenticator.authenticate({
    authorization: `Bearer ${token}`, method: "POST", path: "/internal/v1/mcp/tools/list", body: "{}"
  }), isCode("INTERNAL_TOKEN_REPLAYED"));

  const otherAudience = new InternalServiceAuthenticator({ secret, audience: "other-service" });
  await assert.rejects(otherAudience.authenticate({
    authorization: `Bearer ${token}`, method: "POST", path: "/internal/v1/mcp/tools/list", body: "{}"
  }), isCode("INTERNAL_TOKEN_AUDIENCE_MISMATCH"));
});

test("API-02 rejects expired tokens and insufficient secrets", async () => {
  let now = 1_700_000_000_000;
  const authenticator = new InternalServiceAuthenticator({
    secret, audience: "mcp-web-internal", ttlSeconds: 30, now: () => now
  });
  const token = authenticator.createToken(tokenInput());
  now += 31_000;
  await assert.rejects(authenticator.authenticate({
    authorization: `Bearer ${token}`, method: "POST", path: "/internal/v1/mcp/tools/list", body: "{}"
  }), isCode("INTERNAL_TOKEN_EXPIRED"));
  assert.throws(() => new InternalServiceAuthenticator({ secret: "short", audience: "mcp-web-internal" }),
    /32/);
});

test("API-02 external API envelope is uniform and does not leak internal errors", async () => {
  const ok = apiOk({ items: [] }, "req-1");
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { code: 0, message: "success", data: { items: [] } });
  assert.equal(ok.headers.get("x-request-id"), "req-1");

  const known = apiError(Object.assign(new Error("conflict"), { code: "RESOURCE_CONFLICT", status: 409 }), "req-1");
  assert.equal(known.status, 409);
  assert.deepEqual(await known.json(), {
    code: "RESOURCE_CONFLICT", message: "conflict", requestId: "req-1"
  });

  const unknown = apiError(new Error("SQLSTATE 42P01 secret"), "req-1");
  assert.equal(unknown.status, 500);
  assert.equal(JSON.stringify(await unknown.json()).includes("SQLSTATE"), false);

  const invalidJson = apiError(new ApiRequestError("VALIDATION_FAILED", 400, "请求体不是合法 JSON"), "req-1");
  assert.equal(invalidJson.status, 400);
});
