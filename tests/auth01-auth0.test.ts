import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import {
  AUTH0_MCP_CLAIMS,
  createAuth0TokenVerifier,
  createProtectedResourceMetadata
} from "../apps/mcp-server/src/auth/auth0.js";
import { createMcpOAuthMiddleware, requiredScopesForMcpBody } from "../apps/mcp-server/src/auth/middleware.js";
import { ConfigurationError, parseMcpServerConfig } from "../packages/config/src/index.js";

const issuer = "https://example-test.us.auth0.com/";
const resource = "https://mcp.duxijnglab.com/mcp";
const tenantId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const authorizationId = "00000000-0000-4000-8000-000000000003";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
const jwks = {
  keys: [{
    kty: "RSA",
    kid: "test-key",
    use: "sig",
    alg: "RS256",
    n: jwk.n,
    e: jwk.e
  }]
};

function makeToken(
  claimOverrides: Record<string, unknown> = {},
  key = privateKey,
  headerOverrides: Record<string, unknown> = {}
): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test-key", ...headerOverrides })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({
    iss: issuer,
    sub: "test-user",
    aud: [resource],
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 300,
    scope: "tools:read tools:call",
    azp: "mcp-test-client",
    [AUTH0_MCP_CLAIMS.tenantId]: tenantId,
    [AUTH0_MCP_CLAIMS.userId]: userId,
    [AUTH0_MCP_CLAIMS.authorizationId]: authorizationId,
    ...claimOverrides
  })).toString("base64url");
  const input = header + "." + claims;
  return input + "." + sign("RSA-SHA256", Buffer.from(input), key).toString("base64url");
}

function createVerifier() {
  const fetchMock: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/.well-known/openid-configuration")) {
      return Response.json({ issuer, jwks_uri: issuer + "test-keys" });
    }
    if (url === issuer + "test-keys") return Response.json(jwks);
    return new Response(null, { status: 404 });
  };
  return createAuth0TokenVerifier({
    issuerUrl: issuer,
    resourceUrl: resource,
    requiredScopes: ["tools:read", "tools:call"]
  }, fetchMock);
}

test("verifies RS256 signature, issuer, resource audience and expiration", async () => {
  const claims = await createVerifier()(makeToken());
  assert.equal(claims.issuer, issuer);
  assert.equal(claims.subject, "test-user");
  assert.equal(claims.clientId, "mcp-test-client");
  assert.equal(claims.resource, resource);
  assert.equal(claims.tenantId, tenantId);
  assert.equal(claims.userId, userId);
  assert.equal(claims.authorizationId, authorizationId);
  assert.equal(claims.audience.includes(resource), true);
  assert.equal(claims.scopes.has("tools:call"), true);
});

test("rejects a token with the wrong resource audience", async () => {
  await assert.rejects(
    createVerifier()(makeToken({ aud: ["https://other-resource.example"] }))
  );
});

test("rejects a token with the wrong issuer", async () => {
  await assert.rejects(createVerifier()(makeToken({ iss: "https://attacker.example/" })));
});

test("rejects an expired token", async () => {
  await assert.rejects(createVerifier()(makeToken({ exp: Math.floor(Date.now() / 1000) - 300 })));
});

test("rejects a token with an invalid signature", async () => {
  const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  await assert.rejects(createVerifier()(makeToken({}, otherKey)));
});

test("rejects tokens missing tenant, user, or authorization identity claims", async () => {
  for (const claim of [AUTH0_MCP_CLAIMS.tenantId, AUTH0_MCP_CLAIMS.userId, AUTH0_MCP_CLAIMS.authorizationId]) {
    await assert.rejects(createVerifier()(makeToken({ [claim]: undefined })));
  }
});

test("rejects malformed tenant, user, and authorization identifiers", async () => {
  await assert.rejects(createVerifier()(makeToken({ [AUTH0_MCP_CLAIMS.tenantId]: "tenant-a" })));
  await assert.rejects(createVerifier()(makeToken({ [AUTH0_MCP_CLAIMS.userId]: "user-a" })));
  await assert.rejects(createVerifier()(makeToken({ [AUTH0_MCP_CLAIMS.authorizationId]: "authorization-a" })));
});

test("publishes RFC 9728 metadata for the configured MCP resource", () => {
  assert.deepEqual(createProtectedResourceMetadata({
    issuerUrl: issuer,
    resourceUrl: resource,
    requiredScopes: ["tools:read", "tools:call"]
  }), {
    resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: ["tools:read", "tools:call"]
  });
});

test("maps MCP tool discovery and execution to separate scopes", () => {
  assert.deepEqual(requiredScopesForMcpBody({ method: "tools/list" }), ["tools:read"]);
  assert.deepEqual(requiredScopesForMcpBody({ method: "tools/call" }), ["tools:read", "tools:call"]);
  assert.deepEqual(requiredScopesForMcpBody({ method: "initialize" }), ["tools:read"]);
  assert.deepEqual(requiredScopesForMcpBody([
    { method: "tools/list" },
    { method: "tools/call" }
  ]), ["tools:read", "tools:call"]);
});

test("requires both OAuth issuer and resource when either is configured", () => {
  assert.throws(() => parseMcpServerConfig({
    NODE_ENV: "development",
    MCP_AUTH_ISSUER_URL: issuer
  }), ConfigurationError);
});

test("requires OAuth resource authentication in production", () => {
  assert.throws(() => parseMcpServerConfig({
    NODE_ENV: "production"
  }), ConfigurationError);
});

test("parses complete Auth0 resource configuration", () => {
  const config = parseMcpServerConfig({
    NODE_ENV: "production",
    MCP_AUTH_ISSUER_URL: issuer,
    MCP_AUTH_RESOURCE_URL: resource,
    MCP_WEB_INTERNAL_URL: "https://mcp.duxijnglab.com",
    INTERNAL_SERVICE_SECRET: "internal-service-secret-with-at-least-32-bytes"
  });
  assert.equal(config.mcpOAuth?.issuerUrl, issuer);
  assert.equal(config.mcpOAuth?.resourceUrl, resource);
  assert.deepEqual(config.mcpOAuth?.requiredScopes, ["tools:read", "tools:call"]);
});


test("rejects a token whose not-before time is in the future", async () => {
  await assert.rejects(
    createVerifier()(makeToken({ nbf: Math.floor(Date.now() / 1000) + 300 }))
  );
});

test("rejects an unsupported JWT signing algorithm", async () => {
  await assert.rejects(createVerifier()(makeToken({}, privateKey, { alg: "HS256" })));
});

test("rejects a malformed token without exposing parser details", async () => {
  await assert.rejects(createVerifier()("not-a-jwt"), {
    name: "OAuthTokenValidationError",
    message: "OAuth access token validation failed."
  });
});

test("rejects discovery metadata whose issuer does not exactly match configuration", async () => {
  const fetchMock: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/.well-known/openid-configuration")) {
      return Response.json({ issuer: "https://attacker.example/", jwks_uri: issuer + "test-keys" });
    }
    if (url === issuer + "test-keys") return Response.json(jwks);
    return new Response(null, { status: 404 });
  };
  const verifier = createAuth0TokenVerifier({
    issuerUrl: issuer,
    resourceUrl: resource,
    requiredScopes: ["tools:read", "tools:call"]
  }, fetchMock);
  await assert.rejects(verifier(makeToken()), {
    name: "OAuthTokenValidationError",
    message: "OAuth access token validation failed."
  });
});

test("rejects a token with no scopes at the MCP tool authorization boundary", async () => {
  const token = makeToken({ scope: "" });
  const verified = await createVerifier()(token);
  const handler = createMcpOAuthMiddleware({
    verifyAccessToken: async () => verified,
    resourceMetadataUrl: "http://127.0.0.1:8081/.well-known/oauth-protected-resource/mcp"
  });
  const responseState: { statusCode?: number; body?: unknown; headers: Record<string, string> } = { headers: {} };
  const response = {
    setHeader(name: string, value: string) { responseState.headers[name] = value; return this; },
    status(code: number) { responseState.statusCode = code; return this; },
    json(body: unknown) { responseState.body = body; return this; }
  };
  let nextCalled = false;
  await handler(
    { get: (name: string) => name.toLowerCase() === "authorization" ? "Bearer " + token : undefined, body: { method: "tools/list" } } as never,
    response as never,
    (() => { nextCalled = true; }) as never
  );
  assert.equal(responseState.statusCode, 403);
  assert.deepEqual(responseState.body, {
    error: "insufficient_scope",
    message: "当前 Access Token 缺少所需权限。"
  });
  assert.match(responseState.headers["WWW-Authenticate"] ?? "", /error="insufficient_scope"/);
  assert.match(responseState.headers["WWW-Authenticate"] ?? "", /scope="tools:read"/);
  assert.equal(JSON.stringify(responseState.body).includes(token), false);
  assert.equal(nextCalled, false);
});

test("rejects a token missing tools:call even when tools:read is present", async () => {
  const token = makeToken({ scope: "tools:read" });
  const verified = await createVerifier()(token);
  const handler = createMcpOAuthMiddleware({
    verifyAccessToken: async () => verified,
    resourceMetadataUrl: "http://127.0.0.1:8081/.well-known/oauth-protected-resource/mcp"
  });
  const state: { statusCode?: number; body?: unknown; challenge?: string } = {};
  const response = {
    setHeader(_name: string, value: string) { state.challenge = value; return this; },
    status(code: number) { state.statusCode = code; return this; },
    json(body: unknown) { state.body = body; return this; }
  };
  let nextCalled = false;
  await handler(
    { get: () => "Bearer " + token, body: { method: "tools/call" } } as never,
    response as never,
    (() => { nextCalled = true; }) as never
  );
  assert.equal(state.statusCode, 403);
  assert.deepEqual(state.body, {
    error: "insufficient_scope",
    message: "当前 Access Token 缺少所需权限。"
  });
  assert.match(state.challenge ?? "", /scope="tools:call"/);
  assert.equal(nextCalled, false);
});

test("attaches validated Auth0 tenant identity to MCP SDK authInfo", async () => {
  const token = makeToken();
  const verified = await createVerifier()(token);
  const handler = createMcpOAuthMiddleware({
    verifyAccessToken: async () => verified,
    resourceMetadataUrl: "https://mcp.duxijnglab.com/.well-known/oauth-protected-resource/mcp"
  });
  const req = {
    get: (name: string) => name.toLowerCase() === "authorization" ? "Bearer " + token : undefined,
    body: { method: "initialize" }
  } as { get(name: string): string | undefined; body: unknown; auth?: import("@modelcontextprotocol/server").AuthInfo };
  let nextCalled = false;
  const response = {
    setHeader() { return this; },
    status() { return this; },
    json() { return this; }
  };
  await handler(req as never, response as never, (() => { nextCalled = true; }) as never);
  assert.equal(nextCalled, true);
  assert.equal(req.auth?.clientId, "mcp-test-client");
  assert.equal(req.auth?.resource?.toString(), resource);
  assert.equal(req.auth?.extra?.tenantId, tenantId);
  assert.equal(req.auth?.extra?.userId, userId);
  assert.equal(req.auth?.extra?.authorizationId, authorizationId);
});

test("attaches validated Auth0 tenant identity to MCP SDK authInfo", async () => {
  const token = makeToken();
  const verified = await createVerifier()(token);
  const handler = createMcpOAuthMiddleware({
    verifyAccessToken: async () => verified,
    resourceMetadataUrl: "https://mcp.duxijnglab.com/.well-known/oauth-protected-resource/mcp"
  });
  const req = {
    get: (name: string) => name.toLowerCase() === "authorization" ? "Bearer " + token : undefined,
    body: { method: "initialize" }
  } as { get(name: string): string | undefined; body: unknown; auth?: import("@modelcontextprotocol/server").AuthInfo };
  let nextCalled = false;
  const response = {
    setHeader() { return this; },
    status() { return this; },
    json() { return this; }
  };
  await handler(req as never, response as never, (() => { nextCalled = true; }) as never);
  assert.equal(nextCalled, true);
  assert.equal(req.auth?.clientId, "mcp-test-client");
  assert.equal(req.auth?.resource?.toString(), resource);
  assert.equal(req.auth?.extra?.tenantId, tenantId);
  assert.equal(req.auth?.extra?.userId, userId);
  assert.equal(req.auth?.extra?.authorizationId, authorizationId);
});

test("rejects a missing bearer token with a metadata discovery challenge", async () => {
  const handler = createMcpOAuthMiddleware({
    verifyAccessToken: async () => { throw new Error("must not be called"); },
    resourceMetadataUrl: "http://127.0.0.1:8081/.well-known/oauth-protected-resource/mcp"
  });
  const state: { statusCode?: number; body?: unknown; challenge?: string } = {};
  const response = {
    setHeader(_name: string, value: string) { state.challenge = value; return this; },
    status(code: number) { state.statusCode = code; return this; },
    json(body: unknown) { state.body = body; return this; }
  };
  let nextCalled = false;
  await handler(
    { get: () => undefined, body: { method: "tools/list" } } as never,
    response as never,
    (() => { nextCalled = true; }) as never
  );
  assert.equal(state.statusCode, 401);
  assert.deepEqual(state.body, {
    error: "unauthorized",
    message: "需要有效的 OAuth Access Token。"
  });
  assert.match(state.challenge ?? "", /resource_metadata=/);
  assert.equal(nextCalled, false);
});

test("returns a generic invalid-token response when token verification fails", async () => {
  const secretLikeValue = "test-only-sensitive-value";
  const handler = createMcpOAuthMiddleware({
    verifyAccessToken: async () => { throw new Error(secretLikeValue); },
    resourceMetadataUrl: "http://127.0.0.1:8081/.well-known/oauth-protected-resource/mcp"
  });
  const state: { statusCode?: number; body?: unknown; challenge?: string } = {};
  const response = {
    setHeader(_name: string, value: string) { state.challenge = value; return this; },
    status(code: number) { state.statusCode = code; return this; },
    json(body: unknown) { state.body = body; return this; }
  };
  let nextCalled = false;
  await handler(
    { get: () => "Bearer deliberately-invalid-token", body: { method: "tools/list" } } as never,
    response as never,
    (() => { nextCalled = true; }) as never
  );
  assert.equal(state.statusCode, 401);
  assert.deepEqual(state.body, {
    error: "invalid_token",
    message: "OAuth Access Token 无效或已过期。"
  });
  assert.equal(JSON.stringify(state.body).includes(secretLikeValue), false);
  assert.equal(state.challenge?.includes("deliberately-invalid-token"), false);
  assert.equal(nextCalled, false);
});
