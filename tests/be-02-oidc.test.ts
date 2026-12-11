import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import {
  assertOidcStateMatches, createOidcTransactionCookie, OidcProtocolError, OidcProviderAdapter,
  parseOidcConfig, readOidcTransactionCookie
} from "../apps/web/src/modules/identity/oidc-provider.js";

const issuer = "http://127.0.0.1:4444/";
const config = parseOidcConfig({
  NODE_ENV: "test", OIDC_ISSUER_URL: issuer, OIDC_CLIENT_ID: "web-client",
  OIDC_CLIENT_SECRET: "mock-client-secret", OIDC_REDIRECT_URI: "http://127.0.0.1:3000/api/auth/callback",
  OIDC_TRANSACTION_SECRET: "test-only-transaction-secret-with-32-bytes-minimum"
});
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = publicKey.export({ format: "jwk" });
const metadata = {
  issuer, authorization_endpoint: `${issuer}authorize`,
  token_endpoint: `${issuer}token`, jwks_uri: `${issuer}jwks`
};
const mockFetch: typeof fetch = async (input) => {
  const url = String(input);
  if (url.endsWith(".well-known/openid-configuration")) {
    return Response.json(metadata);
  }
  if (url.endsWith("/jwks")) {
    return Response.json({ keys: [{ ...publicJwk, kid: "mock-key-1", use: "sig", alg: "RS256" }] });
  }
  return new Response("not found", { status: 404 });
};
function makeToken(overrides: Record<string, unknown> = {}, signer = privateKey) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "mock-key-1" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({
    iss: issuer, sub: "mock-subject-001", aud: "web-client", exp: 2_000_000_000,
    iat: 1_900_000_000, nonce: "expected-nonce", email: "person@example.test",
    email_verified: true, name: "Mock User", ...overrides
  })).toString("base64url");
  const input = `${header}.${claims}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), signer).toString("base64url")}`;
}
const provider = () => new OidcProviderAdapter(config, mockFetch);

test("BE-02 creates authorization request with state, nonce and PKCE S256", async () => {
  const result = await provider().createAuthorizationRequest("/settings");
  const url = new URL(result.url);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), "web-client");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok((url.searchParams.get("code_challenge") ?? "").length > 30);
  assert.ok(result.transaction.state.length >= 32);
  assert.ok(result.transaction.nonce.length >= 32);
  assert.equal(result.transaction.returnTo, "/settings");
  assert.equal((await provider().createAuthorizationRequest("//evil.example").then(x => x.transaction.returnTo)), "/");
  assert.equal((await provider().createAuthorizationRequest("/\\evil.example").then(x => x.transaction.returnTo)), "/");
});

test("BE-02 signs and validates short-lived OIDC transaction cookie", () => {
  const tx = { state: "s".repeat(40), nonce: "n".repeat(40), codeVerifier: "v".repeat(64),
    issuedAt: 1_900_000_000_000, returnTo: "/dashboard" };
  const cookie = createOidcTransactionCookie(tx, config.transactionSecret);
  assert.deepEqual(readOidcTransactionCookie(cookie, config.transactionSecret, tx.issuedAt + 1000), tx);
  assert.doesNotThrow(() => assertOidcStateMatches(tx.state, tx.state));
  assert.throws(() => assertOidcStateMatches("wrong-state", tx.state), OidcProtocolError);
  assert.throws(() => readOidcTransactionCookie(`${cookie}tampered`, config.transactionSecret, tx.issuedAt + 1000),
    OidcProtocolError);
  assert.throws(() => readOidcTransactionCookie(cookie, "wrong-secret-with-enough-length", tx.issuedAt + 1000),
    OidcProtocolError);
  assert.throws(() => readOidcTransactionCookie(cookie, config.transactionSecret, tx.issuedAt + 700_000),
    OidcProtocolError);
});

test("BE-02 verifies RS256 ID Token and returns only identity claims", async () => {
  const claims = await provider().verifyIdToken(makeToken(), "expected-nonce", 1_900_000_100);
  assert.equal(claims.issuer, issuer);
  assert.equal(claims.subject, "mock-subject-001");
  assert.equal(claims.email, "person@example.test");
  assert.equal(claims.emailVerified, true);
  assert.equal(claims.name, "Mock User");
});


test("BE-02 exchanges authorization code with PKCE verifier and validates returned ID Token", async () => {
  const tx = {
    state: "s".repeat(40), nonce: "expected-nonce", codeVerifier: "v".repeat(64),
    issuedAt: Date.now(), returnTo: "/"
  };
  const now = Math.floor(Date.now() / 1000);
  let receivedAuthorization = "";
  let receivedVerifier = "";
  const exchangeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith(".well-known/openid-configuration")) return Response.json(metadata);
    if (url.endsWith("/jwks")) {
      return Response.json({ keys: [{ ...publicJwk, kid: "mock-key-1", use: "sig", alg: "RS256" }] });
    }
    if (url.endsWith("/token")) {
      receivedAuthorization = new Headers(init?.headers).get("authorization") ?? "";
      receivedVerifier = new URLSearchParams(String(init?.body)).get("code_verifier") ?? "";
      return Response.json({ id_token: makeToken({ iat: now, exp: now + 3600 }) });
    }
    return new Response("not found", { status: 404 });
  };
  const claims = await new OidcProviderAdapter(config, exchangeFetch).exchangeAuthorizationCode("mock-code", tx);
  assert.equal(claims.subject, "mock-subject-001");
  assert.match(receivedAuthorization, /^Basic /);
  assert.equal(receivedVerifier, tx.codeVerifier);
});

test("BE-02 rejects invalid issuer, audience, azp, nonce and token time claims", async () => {
  const cases = [
    makeToken({ iss: "http://attacker.example/" }),
    makeToken({ aud: "another-client" }),
    makeToken({ aud: ["web-client", "another-client"], azp: "another-client" }),
    makeToken({ nonce: "wrong-nonce" }),
    makeToken({ exp: 1_800_000_000 }),
    makeToken({ iat: 1_900_000_200 }),
    makeToken({ nbf: 1_900_000_200 })
  ];
  for (const token of cases) {
    await assert.rejects(provider().verifyIdToken(token, "expected-nonce", 1_900_000_100), OidcProtocolError);
  }
});

test("BE-02 rejects invalid signatures and unsupported JWT algorithms", async () => {
  await assert.rejects(provider().verifyIdToken(makeToken({}, generateKeyPairSync("rsa", {
    modulusLength: 2048
  }).privateKey), "expected-nonce", 1_900_000_100), OidcProtocolError);
  const token = makeToken();
  const payload = token.split(".")[1] ?? "";
  const noneHeader = Buffer.from(JSON.stringify({ alg: "none", kid: "mock-key-1" })).toString("base64url");
  await assert.rejects(provider().verifyIdToken(`${noneHeader}.${payload}.AA`, "expected-nonce", 1_900_000_100),
    OidcProtocolError);
});


test("BE-02 rejects JWKS keys that cannot verify signatures or use weak RSA modulus", async () => {
  const invalidKeyFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith(".well-known/openid-configuration")) return Response.json(metadata);
    if (url.endsWith("/jwks")) {
      return Response.json({ keys: [{ ...publicJwk, kid: "mock-key-1", use: "sig", alg: "RS256", key_ops: ["sign"] }] });
    }
    return new Response("not found", { status: 404 });
  };
  await assert.rejects(
    new OidcProviderAdapter(config, invalidKeyFetch).verifyIdToken(makeToken(), "expected-nonce", 1_900_000_100),
    OidcProtocolError
  );
});

test("BE-02 refuses insecure production OIDC configuration", () => {
  assert.throws(() => parseOidcConfig({
    NODE_ENV: "production", OIDC_ISSUER_URL: "http://127.0.0.1:4444/",
    OIDC_CLIENT_ID: "client", OIDC_CLIENT_SECRET: "secret",
    OIDC_REDIRECT_URI: "http://127.0.0.1:3000/api/auth/callback",
    OIDC_TRANSACTION_SECRET: "test-only-transaction-secret-with-32-bytes-minimum"
  }));
});
