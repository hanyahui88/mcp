import assert from "node:assert/strict";
import test from "node:test";
import { createTenantContext } from "../packages/core/dist/index.js";
import { SecureHttpConnector } from "../adapters/rest/src/connector.js";
import { ConnectorError } from "../adapters/rest/src/errors.js";
import { isPublicAddress } from "../adapters/rest/src/ip-policy.js";
import { buildTargetUrl, resolvePinnedAddress } from "../adapters/rest/src/url-policy.js";
import type { TransportRequest, TransportResponse } from "../adapters/rest/src/http-transport.js";

const context = createTenantContext({
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  issuer: "https://identity.example.net",
  platformSubject: "sec-01-test-user",
  scopes: [],
  requestId: "sec-01-test",
  expiresAt: Date.now() + 60_000
});

const publicResolver = async () => [{ address: "93.184.216.34", family: 4 as const }];
const ok = (body = "{}"): TransportResponse => ({
  status: 200,
  statusText: "OK",
  headers: { "content-type": "application/json" },
  body: Buffer.from(body)
});
const request = (overrides: Partial<{
  baseUrl: string;
  path: string;
  method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";
  headers: Readonly<Record<string, string>>;
  body: string;
}> = {}) => ({
  baseUrl: "https://api.example.net/root",
  path: "/v1/items",
  method: "GET" as const,
  ...overrides
});

function expectConnectorError(code: ConnectorError["code"]) {
  return (error: unknown) => error instanceof ConnectorError && error.code === code;
}

test("IP policy rejects private, loopback, link-local, reserved and metadata ranges", () => {
  for (const address of [
    "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254",
    "172.16.0.1", "192.0.2.1", "192.168.1.1", "198.18.0.1",
    "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1",
    "::", "::1", "fc00::1", "fe80::1", "ff02::1", "2001:db8::1",
    "::ffff:127.0.0.1", "2002::1"
  ]) assert.equal(isPublicAddress(address), false, address);

  assert.equal(isPublicAddress("8.8.8.8"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
});

test("Base URL and tool path are constrained to HTTPS and the configured path prefix", () => {
  const target = buildTargetUrl("https://api.example.net/root", "/v1/items", { q: "a b", page: 2 }, [443]);
  assert.equal(target.toString(), "https://api.example.net/root/v1/items?q=a+b&page=2");

  for (const baseUrl of [
    "http://api.example.net",
    "https://user:pass@api.example.net",
    "https://api.example.net:8443"
  ]) {
    assert.throws(() => buildTargetUrl(baseUrl, "/v1", undefined, [443]));
  }
  for (const path of ["/../admin", "/%2e%2e/admin", "//evil.example", "/a%2fb", "/a\\b", "/x?override=1"]) {
    assert.throws(() => buildTargetUrl("https://api.example.net/root", path, undefined, [443]));
  }
});

test("DNS answers are all checked and mixed public/private answers are rejected", async () => {
  const connector = new SecureHttpConnector({
    resolver: async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.8", family: 4 }
    ],
    transport: async () => ok()
  });
  await assert.rejects(connector.request(context, request()), expectConnectorError("SSRF_BLOCKED"));
});

test("DNS resolution is bounded by the request deadline", async () => {
  const connector = new SecureHttpConnector({
    timeoutMs: 250,
    resolver: async () => new Promise<never>(() => {}),
    transport: async () => ok()
  });
  await assert.rejects(
    connector.request(context, request()),
    expectConnectorError("TIMEOUT")
  );
});

test("local hostnames and IP-literal private destinations are rejected before transport", async () => {
  let calls = 0;
  const connector = new SecureHttpConnector({
    resolver: publicResolver,
    transport: async () => { calls += 1; return ok(); }
  });
  await assert.rejects(
    connector.request(context, request({ baseUrl: "https://service.internal" })),
    expectConnectorError("SSRF_BLOCKED")
  );
  await assert.rejects(
    connector.request(context, request({ baseUrl: "https://169.254.169.254" })),
    expectConnectorError("SSRF_BLOCKED")
  );
  assert.equal(calls, 0);
});

test("model-controlled protected headers and CRLF injection are rejected", async () => {
  const connector = new SecureHttpConnector({ resolver: publicResolver, transport: async () => ok() });
  for (const headers of [
    { Host: "attacker.example" },
    { Authorization: "Bearer attacker" },
    { Cookie: "session=attacker" },
    { Token: "attacker-token" },
    { "Proxy-Authorization": "Basic attacker" },
    { "X-Request-Id": "safe\r\nHost: attacker.example" }
  ]) {
    await assert.rejects(
      connector.request(context, request({ headers })),
      expectConnectorError("HEADER_BLOCKED")
    );
  }
});

test("trusted credentials are injected by server boundary and are stripped on cross-origin redirects", async () => {
  const calls: TransportRequest[] = [];
  const connector = new SecureHttpConnector({
    resolver: publicResolver,
    transport: async (input) => {
      calls.push(input);
      if (calls.length === 1) {
        return { status: 302, statusText: "Found", headers: { location: "https://other.example.net/v2" }, body: Buffer.alloc(0) };
      }
      return ok();
    }
  });
  const result = await connector.request(context, request(), {
    headers: { Authorization: "Bearer server-secret", Cookie: "session=server-secret", token: "warehouse-secret" }
  });
  assert.equal(result.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.headers.authorization, "Bearer server-secret");
  assert.equal(calls[0]?.headers.cookie, "session=server-secret");
  assert.equal(calls[0]?.headers.token, "warehouse-secret");
  assert.equal(calls[1]?.headers.authorization, undefined);
  assert.equal(calls[1]?.headers.cookie, undefined);
  assert.equal(calls[1]?.headers.token, undefined);
  assert.equal(result.headers.location, undefined);
});

test("DNS is resolved and revalidated again after redirect to prevent rebinding", async () => {
  let lookups = 0;
  let calls = 0;
  const connector = new SecureHttpConnector({
    resolver: async () => {
      lookups += 1;
      return lookups === 1
        ? [{ address: "93.184.216.34", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    },
    transport: async () => {
      calls += 1;
      return { status: 302, statusText: "Found", headers: { location: "/next" }, body: Buffer.alloc(0) };
    }
  });
  await assert.rejects(connector.request(context, request()), expectConnectorError("SSRF_BLOCKED"));
  assert.equal(lookups, 2);
  assert.equal(calls, 1);
});

test("write requests are never automatically redirected or retried", async () => {
  let calls = 0;
  const connector = new SecureHttpConnector({
    resolver: publicResolver,
    transport: async () => {
      calls += 1;
      return { status: 307, statusText: "Temporary Redirect", headers: { location: "/retry" }, body: Buffer.alloc(0) };
    }
  });
  await assert.rejects(
    connector.request(context, request({ method: "POST", body: "{\"write\":true}" })),
    expectConnectorError("REDIRECT_BLOCKED")
  );
  assert.equal(calls, 1);
});

test("request and response byte limits are enforced", async () => {
  const connector = new SecureHttpConnector({
    resolver: publicResolver,
    maxRequestBytes: 2,
    maxResponseBytes: 2,
    transport: async () => ok("abc")
  });
  await assert.rejects(
    connector.request(context, request({ method: "POST", body: "abc" })),
    expectConnectorError("REQUEST_TOO_LARGE")
  );
  const responseConnector = new SecureHttpConnector({
    resolver: publicResolver,
    maxResponseBytes: 2,
    transport: async () => ok("abc")
  });
  await assert.rejects(
    responseConnector.request(context, request()),
    expectConnectorError("RESPONSE_TOO_LARGE")
  );
});

test("tenant rate limits and concurrency queue are enforced", async () => {
  let now = 1_000;
  const rateLimited = new SecureHttpConnector({
    resolver: publicResolver,
    requestsPerMinute: 1,
    now: () => now,
    transport: async () => ok()
  });
  await rateLimited.request(context, request());
  await assert.rejects(
    rateLimited.request(context, request()),
    expectConnectorError("RATE_LIMITED")
  );
  now += 60_000;
  await rateLimited.request(context, request());

  let finish: ((response: TransportResponse) => void) | undefined;
  const concurrent = new SecureHttpConnector({
    resolver: publicResolver,
    maxConcurrency: 1,
    maxQueuedRequests: 0,
    transport: async () => new Promise<TransportResponse>((resolve) => { finish = resolve; })
  });
  const first = concurrent.request(context, request());
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(
    concurrent.request(context, request()),
    expectConnectorError("CONCURRENCY_LIMIT")
  );
  finish?.(ok());
  await first;
});


test("SSRF rejections include safe machine-readable diagnostic reasons without exposing IPs", async () => {
  await assert.rejects(
    resolvePinnedAddress(
      new URL("https://service.internal"),
      async () => [{ address: "93.184.216.34", family: 4 }]
    ),
    (error: unknown) => {
      assert.ok(error instanceof ConnectorError);
      assert.equal(error.code, "SSRF_BLOCKED");
      assert.equal(error.details?.reason, "LOCAL_HOSTNAME");
      return true;
    }
  );

  await assert.rejects(
    resolvePinnedAddress(
      new URL("https://erp.example.com"),
      async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.12", family: 4 }
      ]
    ),
    (error: unknown) => {
      assert.ok(error instanceof ConnectorError);
      assert.equal(error.code, "SSRF_BLOCKED");
      assert.equal(error.details?.reason, "DNS_CONTAINS_NON_PUBLIC_ADDRESS");
      assert.equal(error.details?.addressCount, 2);
      assert.equal(error.details?.rejectedAddressCount, 1);
      assert.equal(JSON.stringify(error.details).includes("10.0.0.12"), false);
      return true;
    }
  );

  await assert.rejects(
    resolvePinnedAddress(new URL("https://empty.example.com"), async () => []),
    (error: unknown) => {
      assert.ok(error instanceof ConnectorError);
      assert.equal(error.details?.reason, "DNS_NO_RECORDS");
      return true;
    }
  );
});
