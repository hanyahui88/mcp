import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import {
  createAuth0TokenVerifier,
  createProtectedResourceMetadata
} from "../apps/mcp-server/src/auth/auth0.js";
import { requiredScopesForMcpBody } from "../apps/mcp-server/src/auth/middleware.js";
import { ConfigurationError, parseMcpServerConfig } from "../packages/config/src/index.js";

const issuer = "https://example-test.us.auth0.com/";
const resource = "http://127.0.0.1:8081/mcp";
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

function makeToken(claimOverrides: Record<string, unknown> = {}, key = privateKey): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test-key" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({
    iss: issuer,
    sub: "test-user",
    aud: [resource],
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 300,
    scope: "tools:read tools:call",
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
  assert.deepEqual(requiredScopesForMcpBody({ method: "tools/call" }), ["tools:call"]);
  assert.deepEqual(requiredScopesForMcpBody({ method: "initialize" }), []);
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
    MCP_AUTH_RESOURCE_URL: resource
  });
  assert.equal(config.mcpOAuth?.issuerUrl, issuer);
  assert.equal(config.mcpOAuth?.resourceUrl, resource);
  assert.deepEqual(config.mcpOAuth?.requiredScopes, ["tools:read", "tools:call"]);
});
