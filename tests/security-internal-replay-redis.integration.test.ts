import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import {
  InternalServiceAuthError,
  InternalServiceAuthenticator
} from "../packages/contracts/src/internal-service-auth.js";
import { RedisInternalReplayStore } from "../apps/web/src/server/redis-replay-store.js";

const requireFromWeb = createRequire(new URL("../apps/web/package.json", import.meta.url));
type RedisClient = {
  set(key: string, value: string, ...args: Array<string | number>): Promise<string | null>;
  quit(): Promise<string>;
};
type RedisConstructor = new (
  url: string,
  options: { maxRetriesPerRequest: number; connectTimeout: number }
) => RedisClient;
const Redis = requireFromWeb("ioredis") as RedisConstructor;
const redisConfigured = Boolean(process.env.REDIS_URL);
const secret = "redis-real-replay-integration-secret-at-least-32-bytes";

test("SEC verifies internal service jti replay protection across independent Redis-backed Web instances", {
  skip: !redisConfigured,
  timeout: 15_000
}, async () => {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error("REDIS_URL is required for the Redis replay integration test");
  const prefix = `mcp:integration:${randomUUID()}:`;
  const redisA = new Redis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 5_000 });
  const redisB = new Redis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 5_000 });
  const instanceA = new InternalServiceAuthenticator({
    secret,
    audience: "mcp-web-internal",
    replayStore: new RedisInternalReplayStore(redisA, prefix)
  });
  const instanceB = new InternalServiceAuthenticator({
    secret,
    audience: "mcp-web-internal",
    replayStore: new RedisInternalReplayStore(redisB, prefix)
  });
  const input = {
    serviceId: "mcp-server",
    tenantId: "00000000-0000-4000-8000-000000000001",
    userId: "00000000-0000-4000-8000-000000000002",
    issuer: "https://auth.example.test/",
    subject: "auth0|test-user",
    scopes: ["tools:read"],
    requestId: "redis-replay-integration",
    method: "POST",
    path: "/internal/v1/mcp/tools/list",
    body: "{}"
  };
  const request = {
    authorization: `Bearer ${instanceA.createToken(input)}`,
    method: "POST",
    path: "/internal/v1/mcp/tools/list",
    body: "{}"
  };

  try {
    const accepted = await instanceA.authenticate(request);
    assert.equal(accepted.serviceId, "mcp-server");
    await assert.rejects(instanceB.authenticate(request), (error: unknown) =>
      error instanceof InternalServiceAuthError &&
      error.code === "INTERNAL_TOKEN_REPLAYED"
    );
  } finally {
    await Promise.all([redisA.quit(), redisB.quit()]);
  }
});
