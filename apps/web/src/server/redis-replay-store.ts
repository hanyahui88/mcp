import { Redis } from "ioredis";
import {
  InternalServiceAuthError,
  type InternalReplayProtectionStore
} from "@mcp/contracts";
import { logger } from "@mcp/observability";

const KEY_PREFIX = "mcp:internal-service:replay:";
let redisClient: Redis | undefined;
let replayStore: InternalReplayProtectionStore | undefined;

/**
 * 验证内部防重放 Redis 连接。生产环境必须使用 TLS 和密码认证；
 * 不允许把认证凭证或 jti 通过明文 TCP 暴露在服务网络中。
 */
export function validateInternalReplayRedisUrl(
  redisUrl: string,
  environment = process.env.NODE_ENV
): string {
  let parsed: URL;
  try {
    parsed = new URL(redisUrl);
  } catch {
    throw new InternalServiceAuthError("INTERNAL_REPLAY_REDIS_URL_INVALID", 503, "内部防重放 Redis URL 不合法");
  }
  if (!["redis:", "rediss:"].includes(parsed.protocol) || !parsed.hostname) {
    throw new InternalServiceAuthError("INTERNAL_REPLAY_REDIS_URL_INVALID", 503, "内部防重放 Redis URL 不合法");
  }
  if (environment === "production" && parsed.protocol !== "rediss:") {
    throw new InternalServiceAuthError("INTERNAL_REPLAY_REDIS_TLS_REQUIRED", 503, "生产环境内部防重放 Redis 必须启用 TLS");
  }
  if (environment === "production" && !parsed.password) {
    throw new InternalServiceAuthError("INTERNAL_REPLAY_REDIS_AUTH_REQUIRED", 503, "生产环境内部防重放 Redis 必须配置密码认证");
  }
  return redisUrl;
}

/** 使用 Redis SET NX EX 原子消费 jti；所有 Web 实例共享同一重放状态。 */
export class RedisInternalReplayStore implements InternalReplayProtectionStore {
  constructor(
    private readonly redis: Pick<Redis, "set">,
    private readonly keyPrefix = KEY_PREFIX
  ) {}

  async consume(jti: string, ttlSeconds: number): Promise<boolean> {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 600) {
      throw new InternalServiceAuthError("INTERNAL_REPLAY_TTL_INVALID", 503, "内部服务防重放 TTL 不合法");
    }
    const result = await this.redis.set(
      this.keyPrefix + jti,
      "1",
      "EX",
      ttlSeconds,
      "NX"
    );
    return result === "OK";
  }
}

/**
 * 生产环境强制使用共享 Redis；Redis 不可用时认证失败，不降级到进程内 Map。
 * 开发/单测未配置 REDIS_URL 时允许使用 authenticator 的内存 fallback。
 */
export function getInternalReplayProtectionStore(
  env: NodeJS.ProcessEnv = process.env
): InternalReplayProtectionStore | undefined {
  const configuredRedisUrl = env.REDIS_URL?.trim();
  if (!configuredRedisUrl) {
    if (env.NODE_ENV === "production") {
      throw new InternalServiceAuthError(
        "INTERNAL_REPLAY_STORE_UNAVAILABLE", 503, "生产环境必须配置 REDIS_URL"
      );
    }
    return undefined;
  }
  const redisUrl = validateInternalReplayRedisUrl(configuredRedisUrl, env.NODE_ENV);

  if (!redisClient) {
    redisClient = new Redis(redisUrl, {
      lazyConnect: true,
      enableReadyCheck: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 5_000,
      retryStrategy: (attempt) => Math.min(attempt * 250, 5_000)
    });
    redisClient.on("error", (error: unknown) => {
      logger.warn("internal replay Redis connection error", {
        errorName: error instanceof Error ? error.name : "unknown"
      });
    });
  }
  replayStore ??= new RedisInternalReplayStore(redisClient);
  return replayStore;
}
