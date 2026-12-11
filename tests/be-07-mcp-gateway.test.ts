import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { createAuth0TokenVerifier } from "../apps/mcp-server/src/auth/auth0.js";
import { createInternalTenantContextResolver } from "../apps/mcp-server/src/auth/internal-gateway.js";
import { createInternalToolActionClient } from "../apps/mcp-server/src/auth/internal-tool-gateway.js";

const issuer = "https://issuer.example.test/";
const audience = "https://mcp.example.test";
const clientId = "registered-mcp-client";

function signedToken(claimOverrides: Record<string, unknown> = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "test-key" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({
    iss: issuer, sub: "oidc-subject", aud: audience, exp: Math.floor(Date.now() / 1000) + 300,
    jti: "unique-access-token-id", azp: clientId, scope: "tools:read tools:call", ...claimOverrides
  })).toString("base64url");
  const unsigned = header + "." + claims;
  const signature = sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url");
  return {
    token: unsigned + "." + signature,
    jwk: { kty: "RSA", kid: "test-key", use: "sig", alg: "RS256", n: jwk.n, e: jwk.e }
  };
}

function mockOidcFetch(jwk: Record<string, unknown>) {
  return async (input: string | URL | Request) => {
    const url = String(input);
    if (url === new URL(".well-known/openid-configuration", issuer).toString()) {
      return new Response(JSON.stringify({ issuer, jwks_uri: "https://issuer.example.test/.well-known/jwks.json" }), { status: 200 });
    }
    if (url === "https://issuer.example.test/.well-known/jwks.json") {
      return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
}

test("BE-07 OAuth verifier returns signed jti and client binding for gateway authorization", async () => {
  const signed = signedToken();
  const verify = createAuth0TokenVerifier({
    issuerUrl: issuer, resourceUrl: audience, requiredScopes: ["tools:read", "tools:call"]
  }, mockOidcFetch(signed.jwk) as typeof fetch);
  const principal = await verify(signed.token);
  assert.equal(principal.subject, "oidc-subject");
  assert.equal(principal.tokenId, "unique-access-token-id");
  assert.equal(principal.clientId, clientId);
  assert.equal(principal.scopes.has("tools:call"), true);
});

test("BE-07 OAuth verifier rejects tokens without a JTI or a stable OAuth client id", async () => {
  for (const overrides of [{ jti: undefined }, { azp: undefined, client_id: undefined }]) {
    const signed = signedToken(overrides);
    const verify = createAuth0TokenVerifier({
      issuerUrl: issuer, resourceUrl: audience, requiredScopes: ["tools:call"]
    }, mockOidcFetch(signed.jwk) as typeof fetch);
    await assert.rejects(verify(signed.token), /validation failed/i);
  }
});

test("BE-07 internal gateway signs only verified claims and never forwards the bearer token", async () => {
  const secret = "test-only-secret-with-at-least-32-bytes";
  let captured: RequestInit | undefined;
  const resolver = createInternalTenantContextResolver({
    webApiUrl: "https://web.example.test",
    hmacSecret: secret,
    fetchImpl: async (_input, init) => {
      captured = init;
      return new Response(JSON.stringify({
        context: {
          tenantId: "00000000-0000-4000-8000-000000000001",
          userId: "00000000-0000-4000-8000-000000000002",
          issuer, platformSubject: "oidc-subject", scopes: ["tools:call"],
          requestId: "request-id", expiresAt: Date.now() + 60_000,
          authorizationId: "00000000-0000-4000-8000-000000000003", clientId
        }
      }), { status: 200 });
    }
  });
  const context = await resolver({
    issuer, subject: "oidc-subject", audience: [audience],
    scopes: new Set(["tools:call"]), expiresAt: Math.floor(Date.now() / 1000) + 300,
    tokenId: "unique-access-token-id", clientId
  }, ["tools:call"]);
  assert.equal(context.tenantId, "00000000-0000-4000-8000-000000000001");
  assert.ok(captured);
  const headers = new Headers(captured.headers);
  assert.equal(headers.has("authorization"), false);
  assert.equal(headers.has("x-mcp-internal-signature"), true);
  const body = String(captured.body);
  const timestamp = headers.get("x-mcp-internal-timestamp")!;
  const nonce = headers.get("x-mcp-internal-nonce")!;
  const bodyHash = createHash("sha256").update(body, "utf8").digest("hex");
  const canonical = [timestamp, nonce, "POST", "/api/internal/mcp/resolve-context", bodyHash].join("\n");
  const expectedSignature = createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
  assert.equal(headers.get("x-mcp-internal-signature"), expectedSignature);
  assert.equal(body.includes("unique-access-token-id"), true);
  assert.equal(body.includes("Bearer "), false);
  assert.equal(body.includes("accessToken"), false);
});

test("BE-07 internal gateway fails closed when Web denies tenant authorization", async () => {
  const resolver = createInternalTenantContextResolver({
    webApiUrl: "https://web.example.test",
    hmacSecret: "test-only-secret-with-at-least-32-bytes",
    fetchImpl: async () => new Response(JSON.stringify({ error: "TENANT_MEMBERSHIP_REQUIRED" }), { status: 403 })
  });
  await assert.rejects(resolver({
    issuer, subject: "oidc-subject", audience: [audience], scopes: new Set(["tools:call"]),
    expiresAt: Math.floor(Date.now() / 1000) + 300, tokenId: "jti", clientId
  }, ["tools:call"]), /denied/i);
});


test("BE-07 MCP tool action gateway signs the TenantContext and confirmation token without bearer forwarding", async () => {
  const secret = "test-only-secret-with-at-least-32-bytes";
  let captured: RequestInit | undefined;
  const call = createInternalToolActionClient({
    webApiUrl: "https://web.example.test",
    hmacSecret: secret,
    fetchImpl: async (_input, init) => {
      captured = init;
      return new Response(JSON.stringify({ output: { ok: true } }), { status: 200 });
    }
  });
  const context = {
    tenantId: "00000000-0000-4000-8000-000000000001",
    userId: "00000000-0000-4000-8000-000000000002",
    issuer, platformSubject: "oidc-subject", scopes: ["tools:call"],
    requestId: "request-id", expiresAt: Date.now() + 60_000,
    authorizationId: "00000000-0000-4000-8000-000000000003", clientId
  };
  const token = "opaque-confirmation-token-value-0123456789";
  await call(context, {
    action: "execute",
    command: { toolName: "demo.write", arguments: { value: "ok" }, confirmationToken: token }
  });
  assert.ok(captured);
  const headers = new Headers(captured.headers);
  assert.equal(headers.has("authorization"), false);
  const body = String(captured.body);
  assert.equal(body.includes(token), true);
  assert.equal(body.includes(context.authorizationId), true);
  const timestamp = headers.get("x-mcp-internal-timestamp")!;
  const nonce = headers.get("x-mcp-internal-nonce")!;
  const bodyHash = createHash("sha256").update(body, "utf8").digest("hex");
  const canonical = [timestamp, nonce, "POST", "/api/internal/mcp/tool-action", bodyHash].join("\\n");
  const expected = createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
  assert.equal(headers.get("x-mcp-internal-signature"), expected);
});
