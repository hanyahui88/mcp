import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InternalServiceAuthError,
  InternalServiceAuthenticator,
  type InternalReplayProtectionStore
} from "../packages/contracts/src/internal-service-auth.js";
import { RedisInternalReplayStore, validateInternalReplayRedisUrl } from "../apps/web/src/server/redis-replay-store.js";

const secret = "redis-replay-test-secret-at-least-32-bytes";
const tenantId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";

function input() {
  return {
    serviceId: "mcp-server", tenantId, userId,
    issuer: "https://issuer.example.test", subject: "subject",
    scopes: ["tools:read"], requestId: "redis-replay-req",
    method: "POST", path: "/internal/v1/mcp/tools/list", body: "{}"
  };
}

class SharedRedisFake {
  readonly values = new Map<string, string>();
  readonly calls: Array<{ key: string; ttl: number }> = [];

  async set(
    key: string,
    value: string,
    expiry: "EX",
    ttl: number,
    condition: "NX"
  ): Promise<"OK" | null> {
    assert.equal(expiry, "EX");
    assert.equal(condition, "NX");
    this.calls.push({ key, ttl });
    if (this.values.has(key)) return null;
    this.values.set(key, value);
    return "OK";
  }
}

test("SEC production replay Redis requires TLS and password authentication", () => {
  assert.equal(
    validateInternalReplayRedisUrl("rediss://default:secret@redis.example.test:6379", "production"),
    "rediss://default:secret@redis.example.test:6379"
  );
  assert.throws(
    () => validateInternalReplayRedisUrl("redis://default:secret@redis.example.test:6379", "production"),
    (error: unknown) => error instanceof InternalServiceAuthError &&
      error.code === "INTERNAL_REPLAY_REDIS_TLS_REQUIRED"
  );
  assert.throws(
    () => validateInternalReplayRedisUrl("rediss://redis.example.test:6379", "production"),
    (error: unknown) => error instanceof InternalServiceAuthError &&
      error.code === "INTERNAL_REPLAY_REDIS_AUTH_REQUIRED"
  );
  assert.equal(
    validateInternalReplayRedisUrl("redis://127.0.0.1:6379", "development"),
    "redis://127.0.0.1:6379"
  );
});

test("SEC replay protection shares one-time jti consumption across Web instances", async () => {
  const redis = new SharedRedisFake();
  const storeA = new RedisInternalReplayStore(redis as never);
  const storeB = new RedisInternalReplayStore(redis as never);
  const instanceA = new InternalServiceAuthenticator({
    secret, audience: "mcp-web-internal", replayStore: storeA
  });
  const instanceB = new InternalServiceAuthenticator({
    secret, audience: "mcp-web-internal", replayStore: storeB
  });
  const token = instanceA.createToken(input());
  const request = {
    authorization: `Bearer ${token}`,
    method: "POST",
    path: "/internal/v1/mcp/tools/list",
    body: "{}"
  };

  const accepted = await instanceA.authenticate(request);
  assert.equal(accepted.serviceId, "mcp-server");
  await assert.rejects(instanceB.authenticate(request), (error: unknown) =>
    error instanceof InternalServiceAuthError && error.code === "INTERNAL_TOKEN_REPLAYED"
  );
  assert.equal(redis.calls.length, 2);
  assert.equal(redis.calls[0]?.key.startsWith("mcp:internal-service:replay:"), true);
  assert.ok((redis.calls[0]?.ttl ?? 0) >= 89 && (redis.calls[0]?.ttl ?? 0) <= 90);
});

test("SEC replay protection fails closed when Redis is unavailable", async () => {
  const store: InternalReplayProtectionStore = {
    async consume() { throw new Error("redis connection unavailable"); }
  };
  const authenticator = new InternalServiceAuthenticator({
    secret, audience: "mcp-web-internal", replayStore: store
  });
  const token = authenticator.createToken(input());

  await assert.rejects(authenticator.authenticate({
    authorization: `Bearer ${token}`,
    method: "POST",
    path: "/internal/v1/mcp/tools/list",
    body: "{}"
  }), (error: unknown) =>
    error instanceof InternalServiceAuthError &&
    error.code === "INTERNAL_REPLAY_STORE_UNAVAILABLE" &&
    error.status === 503
  );
});
