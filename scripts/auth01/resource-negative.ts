#!/usr/bin/env node
import assert from "node:assert/strict";

type ResultStatus = "PASS" | "FAIL" | "SKIP" | "KNOWN_LIMITATION";
type Result = {
  provider: "auth0";
  case: string;
  status: ResultStatus;
  durationMs: number;
  detail?: string;
};

const results: Result[] = [];

function skip(name: string, reason: string): void {
  results.push({ provider: "auth0", case: name, status: "SKIP", durationMs: 0, detail: reason });
}

function jwtClaims(token: string): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) throw new Error("TOKEN_FORMAT_INVALID");
  const value: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("TOKEN_CLAIMS_INVALID");
  return value as Record<string, unknown>;
}

async function runCase(
  name: string,
  action: () => Promise<void>
): Promise<void> {
  const started = Date.now();
  try {
    await action();
    results.push({ provider: "auth0", case: name, status: "PASS", durationMs: Date.now() - started });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
    const status = /UNEXPECTED_HTTP_STATUS_\d{3}/.test(message) ? message.match(/\d{3}/)?.[0] : undefined;
    results.push({
      provider: "auth0",
      case: name,
      status: "FAIL",
      durationMs: Date.now() - started,
      detail: status ? `HTTP_${status}` : /timeout|abort/i.test(message) ? "TIMEOUT_OR_ABORT" : "ASSERTION_OR_REQUEST_FAILED"
    });
  }
}

async function fetchMcp(
  resourceUrl: string,
  token: string | undefined,
  method: "tools/list" | "tools/call"
): Promise<Response> {
  const body = method === "tools/list"
    ? { jsonrpc: "2.0", id: "ext02-auth-tools-list", method, params: {} }
    : {
        jsonrpc: "2.0",
        id: "ext02-auth-ping",
        method,
        params: { name: "ping", arguments: {} }
      };
  return fetch(resourceUrl, {
    method: "POST",
    redirect: "error",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
}

async function expectHttpStatus(
  resourceUrl: string,
  token: string | undefined,
  method: "tools/list" | "tools/call",
  expected: number
): Promise<void> {
  const response = await fetchMcp(resourceUrl, token, method);
  await response.body?.cancel();
  if (response.status !== expected) throw new Error(`UNEXPECTED_HTTP_STATUS_${response.status}`);
}

async function main(): Promise<void> {
  const rawIssuer = process.env.MCP_AUTH_ISSUER_URL?.trim();
  const rawResource = process.env.MCP_AUTH_RESOURCE_URL?.trim();
  if (!rawIssuer || !rawResource) {
    throw new Error("Set MCP_AUTH_ISSUER_URL and MCP_AUTH_RESOURCE_URL in .env.");
  }
  const issuer = new URL(rawIssuer).toString();
  const resource = new URL(rawResource).toString();

  await runCase("discovery-issuer-jwks", async () => {
    const discoveryUrl = new URL(".well-known/openid-configuration", issuer);
    const discoveryResponse = await fetch(discoveryUrl, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10000)
    });
    assert.equal(discoveryResponse.status, 200);
    const discovery = await discoveryResponse.json() as {
      issuer?: unknown;
      jwks_uri?: unknown;
      authorization_endpoint?: unknown;
      token_endpoint?: unknown;
    };
    assert.equal(discovery.issuer, issuer);
    assert.equal(typeof discovery.jwks_uri, "string");
    assert.ok(discovery.authorization_endpoint);
    assert.ok(discovery.token_endpoint);
    const jwksUrl = new URL(discovery.jwks_uri as string);
    assert.equal(jwksUrl.protocol, "https:");
    const jwksResponse = await fetch(jwksUrl, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10000)
    });
    assert.equal(jwksResponse.status, 200);
    const jwks = await jwksResponse.json() as { keys?: Array<{ kty?: string; alg?: string; use?: string; kid?: string }> };
    assert.ok(Array.isArray(jwks.keys));
    assert.ok(jwks.keys.some((key) =>
      key.kty === "RSA" && (key.alg === undefined || key.alg === "RS256") && (key.use === undefined || key.use === "sig") && Boolean(key.kid)
    ));
  });

  const validToken = process.env.MCP_AUTH_VALID_ACCESS_TOKEN?.trim();
  if (validToken) {
    await runCase("valid-access-token-tools-list", async () => {
      const response = await fetchMcp(resource, validToken, "tools/list");
      await response.body?.cancel();
      if (response.status !== 200) throw new Error(`UNEXPECTED_HTTP_STATUS_${response.status}`);
    });
  } else {
    skip("valid-access-token-tools-list", "MCP_AUTH_VALID_ACCESS_TOKEN_NOT_SET; positive flow is covered by auth01:sdk-client");
  }

  const wrongAudienceToken = process.env.MCP_AUTH_WRONG_AUDIENCE_TOKEN?.trim();
  if (wrongAudienceToken) {
    await runCase("wrong-audience-token-rejected", () =>
      expectHttpStatus(resource, wrongAudienceToken, "tools/list", 401)
    );
  } else {
    skip("wrong-audience-token-rejected", "MCP_AUTH_WRONG_AUDIENCE_TOKEN_NOT_SET");
  }

  const missingReadScopeToken = process.env.MCP_AUTH_MISSING_READ_SCOPE_TOKEN?.trim();
  if (missingReadScopeToken) {
    await runCase("missing-tools-read-scope-rejected", () =>
      expectHttpStatus(resource, missingReadScopeToken, "tools/list", 403)
    );
  } else {
    skip("missing-tools-read-scope-rejected", "MCP_AUTH_MISSING_READ_SCOPE_TOKEN_NOT_SET");
  }

  const missingCallScopeToken = process.env.MCP_AUTH_MISSING_CALL_SCOPE_TOKEN?.trim();
  if (missingCallScopeToken) {
    await runCase("missing-tools-call-scope-rejected", () =>
      expectHttpStatus(resource, missingCallScopeToken, "tools/call", 403)
    );
  } else {
    skip("missing-tools-call-scope-rejected", "MCP_AUTH_MISSING_CALL_SCOPE_TOKEN_NOT_SET");
  }

  const expiredToken = process.env.MCP_AUTH_EXPIRED_TOKEN?.trim();
  if (expiredToken) {
    await runCase("expired-access-token-rejected", async () => {
      const claims = jwtClaims(expiredToken);
      assert.equal(typeof claims.exp, "number");
      assert.ok((claims.exp as number) <= Math.floor(Date.now() / 1000) - 61,
        "Test token must be expired beyond the Resource Server clock-skew allowance");
      await expectHttpStatus(resource, expiredToken, "tools/list", 401);
    });
  } else {
    skip("expired-access-token-rejected", "MCP_AUTH_EXPIRED_TOKEN_NOT_SET");
  }

  const revokedToken = process.env.MCP_AUTH_REVOKED_ACCESS_TOKEN?.trim();
  if (revokedToken) {
    const started = Date.now();
    try {
      const claims = jwtClaims(revokedToken);
      assert.equal(typeof claims.exp, "number");
      assert.ok((claims.exp as number) > Math.floor(Date.now() / 1000) + 60,
        "Revocation test token must still be unexpired");
      const response = await fetchMcp(resource, revokedToken, "tools/list");
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        results.push({ provider: "auth0", case: "revoked-access-token-observation", status: "PASS", durationMs: Date.now() - started });
      } else if (response.status === 200) {
        results.push({
          provider: "auth0",
          case: "revoked-access-token-observation",
          status: "KNOWN_LIMITATION",
          durationMs: Date.now() - started,
          detail: "SELF_CONTAINED_JWT_REMAINS_VALID_UNTIL_EXPIRY"
        });
      } else {
        throw new Error(`UNEXPECTED_HTTP_STATUS_${response.status}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
      const status = /UNEXPECTED_HTTP_STATUS_\d{3}/.test(message) ? message.match(/\d{3}/)?.[0] : undefined;
      results.push({
        provider: "auth0",
        case: "revoked-access-token-observation",
        status: "FAIL",
        durationMs: Date.now() - started,
        detail: status ? `HTTP_${status}` : "ASSERTION_OR_REQUEST_FAILED"
      });
    }
  } else {
    skip("revoked-access-token-observation", "MCP_AUTH_REVOKED_ACCESS_TOKEN_NOT_SET");
  }

  const summary = {
    provider: "auth0",
    issuer,
    resource,
    results,
    totals: {
      pass: results.filter((item) => item.status === "PASS").length,
      fail: results.filter((item) => item.status === "FAIL").length,
      skip: results.filter((item) => item.status === "SKIP").length,
      knownLimitation: results.filter((item) => item.status === "KNOWN_LIMITATION").length
    }
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (summary.totals.fail > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const name = error instanceof Error ? error.name : "UnknownError";
  process.stderr.write(`AUTH-01 negative smoke failed (${name}). Do not print or share OAuth tokens.\n`);
  process.exitCode = 1;
});
