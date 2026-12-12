import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;

/** 内部服务认证错误；不包含 Token 内容或签名细节。 */
export class InternalServiceAuthError extends Error {
  constructor(readonly code: string, readonly status: number, message: string = code) {
    super(message);
    this.name = "InternalServiceAuthError";
  }
}

export interface InternalServiceClaims {
  readonly iss: string;
  readonly aud: string;
  readonly serviceId: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly issuer: string;
  readonly subject: string;
  readonly clientId?: string;
  readonly authorizationId?: string;
  readonly scopes: readonly string[];
  readonly requestId: string;
  readonly method: string;
  readonly path: string;
  readonly bodySha256: string;
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
}

export interface InternalServiceTokenInput {
  readonly serviceId: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly issuer: string;
  readonly subject: string;
  readonly clientId?: string;
  readonly authorizationId?: string;
  readonly scopes: readonly string[];
  readonly requestId: string;
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

export interface InternalReplayProtectionStore {
  /** 原子消费 jti；返回 false 表示该令牌已被其他实例消费。 */
  consume(jti: string, ttlSeconds: number): Promise<boolean>;
}

export interface AuthenticatorOptions {
  readonly secret: string | Buffer;
  readonly audience: string;
  readonly issuer?: string;
  readonly ttlSeconds?: number;
  readonly clockSkewSeconds?: number;
  readonly now?: () => number;
  readonly replayStore?: InternalReplayProtectionStore;
}

function fail(code: string, message: string): never {
  throw new InternalServiceAuthError(code, 401, message);
}

function bodyHash(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

function signature(secret: Buffer, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 内部服务短时令牌。
 *
 * 令牌绑定 method/path/body 摘要，并带 jti 防重放；Web 必须重新验证服务身份、
 * 租户成员和 MCP 授权状态。生产优先 mTLS；该签名令牌是回退方案。
 */
export class InternalServiceAuthenticator {
  private readonly secret: Buffer;
  private readonly issuer: string;
  private readonly ttlSeconds: number;
  private readonly clockSkewSeconds: number;
  private readonly now: () => number;
  private readonly seen = new Map<string, number>();

  constructor(private readonly options: AuthenticatorOptions) {
    this.secret = typeof options.secret === "string" ? Buffer.from(options.secret, "utf8") : options.secret;
    if (this.secret.byteLength < 32) throw new Error("INTERNAL_SERVICE_SECRET 至少需要 32 字节");
    if (!/^[a-zA-Z0-9:_-]{1,120}$/.test(options.audience)) throw new Error("Internal service audience 不合法");
    this.issuer = options.issuer ?? "mcp-server";
    this.ttlSeconds = options.ttlSeconds ?? 60;
    this.clockSkewSeconds = options.clockSkewSeconds ?? 30;
    this.now = options.now ?? Date.now;
    if (this.ttlSeconds < 5 || this.ttlSeconds > 300) throw new Error("Internal token TTL 必须在 5–300 秒之间");
  }

  createToken(input: InternalServiceTokenInput): string {
    const iat = Math.floor(this.now() / 1000);
    const claims: InternalServiceClaims = {
      iss: this.issuer,
      aud: this.options.audience,
      serviceId: input.serviceId,
      tenantId: input.tenantId,
      userId: input.userId,
      issuer: input.issuer,
      subject: input.subject,
      ...(input.clientId ? { clientId: input.clientId } : {}),
      ...(input.authorizationId ? { authorizationId: input.authorizationId } : {}),
      scopes: [...input.scopes],
      requestId: input.requestId,
      method: input.method.toUpperCase(),
      path: input.path,
      bodySha256: bodyHash(input.body),
      iat,
      exp: iat + this.ttlSeconds,
      jti: randomUUID()
    };
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signingInput = `${HEADER}.${payload}`;
    return `${signingInput}.${signature(this.secret, signingInput).toString("base64url")}`;
  }

  async authenticate(input: {
    authorization: string | undefined;
    method: string;
    path: string;
    body: string;
  }): Promise<InternalServiceClaims> {
    const token = input.authorization?.startsWith("Bearer ") ? input.authorization.slice(7) : undefined;
    if (!token) fail("AUTHENTICATION_REQUIRED", "缺少内部服务令牌");
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => !part)) fail("INTERNAL_TOKEN_INVALID", "内部服务令牌格式错误");
    const [header, payload, provided] = parts;
    if (header !== HEADER) {
      fail("INTERNAL_TOKEN_INVALID", "内部服务令牌算法不受支持");
    }
    const expected = signature(this.secret, `${header}.${payload}`);
    const providedBuffer = Buffer.from(provided ?? "", "base64url");
    if (providedBuffer.byteLength !== expected.byteLength ||
        !timingSafeEqual(providedBuffer, expected)) {
      fail("INTERNAL_TOKEN_INVALID", "内部服务令牌签名无效");
    }
    const claims = parseClaims(payload);
    this.validateRequest(claims, input);
    const now = Math.floor(this.now() / 1000);
    const ttlSeconds = Math.max(1, claims.exp - now + this.clockSkewSeconds);
    if (this.options.replayStore) {
      let consumed: boolean;
      try {
        consumed = await this.options.replayStore.consume(claims.jti, ttlSeconds);
      } catch {
        throw new InternalServiceAuthError(
          "INTERNAL_REPLAY_STORE_UNAVAILABLE", 503, "内部服务防重放存储不可用"
        );
      }
      if (!consumed) fail("INTERNAL_TOKEN_REPLAYED", "内部服务令牌已被使用");
    } else {
      this.consumeInMemory(claims.jti, claims.exp, now);
    }
    return claims;
  }

  private validateRequest(claims: InternalServiceClaims, input: {
    method: string; path: string; body: string;
  }): void {
    const now = Math.floor(this.now() / 1000);
    if (claims.iss !== this.issuer || claims.aud !== this.options.audience) {
      fail("INTERNAL_TOKEN_AUDIENCE_MISMATCH", "内部服务令牌 Audience/Issuer 不匹配");
    }
    if (claims.exp <= now || claims.iat > now + this.clockSkewSeconds ||
        claims.exp - claims.iat > 300 || claims.iat < now - 300) {
      fail("INTERNAL_TOKEN_EXPIRED", "内部服务令牌已过期或时间无效");
    }
    if (claims.method !== input.method.toUpperCase() || claims.path !== input.path ||
        claims.bodySha256 !== bodyHash(input.body)) {
      fail("INTERNAL_TOKEN_INVALID", "内部服务令牌与请求不匹配");
    }
  }

  /** 仅用于无 Redis 的本地测试/开发；生产 Web 必须注入共享 Replay Store。 */
  private consumeInMemory(jti: string, expiresAt: number, now: number): void {
    if (this.seen.has(jti)) fail("INTERNAL_TOKEN_REPLAYED", "内部服务令牌已被使用");
    this.seen.set(jti, expiresAt);
    for (const [key, exp] of this.seen) if (exp < now) this.seen.delete(key);
  }
}

function parseClaims(payload: string | undefined): InternalServiceClaims {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8"));
  } catch {
    fail("INTERNAL_TOKEN_INVALID", "内部服务令牌负载不是有效 JSON");
  }
  if (!isRecord(parsed)) fail("INTERNAL_TOKEN_INVALID", "内部服务令牌负载不合法");
  const value = parsed;
  const strings = ["iss", "aud", "serviceId", "tenantId", "userId", "issuer", "subject",
    "requestId", "method", "path", "bodySha256", "jti"] as const;
  for (const field of strings) {
    if (typeof value[field] !== "string" || !value[field]) {
      fail("INTERNAL_TOKEN_INVALID", `内部服务令牌字段 ${field} 不合法`);
    }
  }
  if (!UUID.test(String(value.tenantId)) || !UUID.test(String(value.userId))) {
    fail("INTERNAL_TOKEN_INVALID", "内部服务令牌租户/用户标识不合法");
  }
  if (!HASH.test(String(value.bodySha256)) || !Array.isArray(value.scopes) ||
      value.scopes.some((scope) => typeof scope !== "string" || scope.length > 120) ||
      !Number.isInteger(value.iat) || !Number.isInteger(value.exp)) {
    fail("INTERNAL_TOKEN_INVALID", "内部服务令牌负载不合法");
  }
  if (value.clientId !== undefined && typeof value.clientId !== "string") {
    fail("INTERNAL_TOKEN_INVALID", "内部服务令牌 clientId 不合法");
  }
  if (value.authorizationId !== undefined && typeof value.authorizationId !== "string") {
    fail("INTERNAL_TOKEN_INVALID", "内部服务令牌 authorizationId 不合法");
  }
  return value as unknown as InternalServiceClaims;
}