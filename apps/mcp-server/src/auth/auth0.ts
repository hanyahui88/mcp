import { createPublicKey, verify as verifySignature } from "node:crypto";

export interface Auth0OAuthConfig {
  issuerUrl: string;
  resourceUrl: string;
  requiredScopes: readonly string[];
}

interface OidcDiscoveryDocument {
  issuer: string;
  jwks_uri: string;
}

interface JsonWebKeySet {
  keys: Array<{
    kty: string;
    kid?: string;
    use?: string;
    alg?: string;
    n?: string;
    e?: string;
  }>;
}

export const AUTH0_MCP_CLAIMS = {
  tenantId: "https://mcp.duxijnglab.com/claims/tenant_id",
  userId: "https://mcp.duxijnglab.com/claims/user_id",
  authorizationId: "https://mcp.duxijnglab.com/claims/authorization_id"
} as const;

export interface VerifiedAccessToken {
  issuer: string;
  subject: string;
  clientId: string;
  resource: string;
  tenantId: string;
  userId: string;
  authorizationId: string;
  audience: readonly string[];
  scopes: ReadonlySet<string>;
  expiresAt: number;
}

export class OAuthTokenValidationError extends Error {
  constructor() {
    super("OAuth access token validation failed.");
    this.name = "OAuthTokenValidationError";
  }
}

type FetchLike = typeof fetch;

const CACHE_TTL_MS = 5 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;
const FETCH_TIMEOUT_MS = 5000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requiredStringClaim(claims: Record<string, unknown>, name: string, maxLength = 256): string {
  const value = claims[name];
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new OAuthTokenValidationError();
  }
  return value;
}

function parseJsonObject(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OAuthTokenValidationError();
  }
  return parsed as Record<string, unknown>;
}

function audienceList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value as string[];
  }
  throw new OAuthTokenValidationError();
}

function parseScopes(value: unknown): Set<string> {
  if (typeof value === "string") {
    return new Set(value.split(/\s+/).filter(Boolean));
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return new Set(value as string[]);
  }
  return new Set();
}

async function fetchJson<T>(fetchImpl: FetchLike, url: string): Promise<T> {
  const response = await fetchImpl(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  if (!response.ok) throw new OAuthTokenValidationError();
  return await response.json() as T;
}

/**
 * Auth0 JWT Access Token 验证器。
 *
 * 仅接受 RS256 签名，并逐项校验 OIDC Issuer、MCP Resource Audience、
 * exp/nbf 和签名。ID Token 因 Audience 不匹配 MCP Resource 而被拒绝。
 * Token、原始 Claims 和 Authorization Header 均不会写入日志。
 */
export function createAuth0TokenVerifier(
  config: Auth0OAuthConfig,
  fetchImpl: FetchLike = fetch
): (accessToken: string) => Promise<VerifiedAccessToken> {
  const issuerUrl = new URL(config.issuerUrl).toString();
  let discoveryCache: { value: OidcDiscoveryDocument; expiresAt: number } | undefined;
  let jwksCache: { value: JsonWebKeySet; expiresAt: number } | undefined;

  const getDiscovery = async (): Promise<OidcDiscoveryDocument> => {
    if (discoveryCache && discoveryCache.expiresAt > Date.now()) return discoveryCache.value;
    const discoveryUrl = new URL(".well-known/openid-configuration", issuerUrl).toString();
    const document = await fetchJson<OidcDiscoveryDocument>(fetchImpl, discoveryUrl);
    if (document.issuer !== issuerUrl || typeof document.jwks_uri !== "string") {
      throw new OAuthTokenValidationError();
    }
    const jwksUrl = new URL(document.jwks_uri);
    if (jwksUrl.protocol !== "https:") throw new OAuthTokenValidationError();
    discoveryCache = { value: document, expiresAt: Date.now() + CACHE_TTL_MS };
    return document;
  };

  const getJwks = async (forceRefresh = false): Promise<JsonWebKeySet> => {
    if (!forceRefresh && jwksCache && jwksCache.expiresAt > Date.now()) return jwksCache.value;
    const discovery = await getDiscovery();
    const jwks = await fetchJson<JsonWebKeySet>(fetchImpl, discovery.jwks_uri);
    if (!Array.isArray(jwks.keys)) throw new OAuthTokenValidationError();
    jwksCache = { value: jwks, expiresAt: Date.now() + CACHE_TTL_MS };
    return jwks;
  };

  return async (accessToken: string): Promise<VerifiedAccessToken> => {
    try {
      if (accessToken.length > 16_384) throw new OAuthTokenValidationError();
      const parts = accessToken.split(".");
      const [encodedHeader, encodedClaims, encodedSignature] = parts;
      if (parts.length !== 3 || !encodedHeader || !encodedClaims || !encodedSignature) {
        throw new OAuthTokenValidationError();
      }

      const header = parseJsonObject(encodedHeader);
      const claims = parseJsonObject(encodedClaims);
      if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
        throw new OAuthTokenValidationError();
      }

      let jwks = await getJwks();
      let jwk = jwks.keys.find((key) =>
        key.kid === header.kid && key.kty === "RSA" &&
        (key.use === undefined || key.use === "sig") &&
        (key.alg === undefined || key.alg === "RS256")
      );
      if (!jwk) {
        jwks = await getJwks(true);
        jwk = jwks.keys.find((key) =>
          key.kid === header.kid && key.kty === "RSA" &&
          (key.use === undefined || key.use === "sig") &&
          (key.alg === undefined || key.alg === "RS256")
        );
      }
      if (!jwk || typeof jwk.n !== "string" || typeof jwk.e !== "string" || Buffer.from(jwk.n, "base64url").length < 256) {
        throw new OAuthTokenValidationError();
      }

      const publicKey = createPublicKey({
        key: { kty: "RSA", n: jwk.n, e: jwk.e },
        format: "jwk"
      });
      const validSignature = verifySignature(
        "RSA-SHA256",
        Buffer.from(encodedHeader + "." + encodedClaims),
        publicKey,
        Buffer.from(encodedSignature, "base64url")
      );
      if (!validSignature) throw new OAuthTokenValidationError();

      const now = Math.floor(Date.now() / 1000);
      const audiences = audienceList(claims.aud);
      const tenantId = requiredStringClaim(claims, AUTH0_MCP_CLAIMS.tenantId);
      const userId = requiredStringClaim(claims, AUTH0_MCP_CLAIMS.userId);
      const authorizationId = requiredStringClaim(claims, AUTH0_MCP_CLAIMS.authorizationId);
      const clientId = requiredStringClaim(claims, typeof claims.azp === "string" ? "azp" : "client_id");
      if (
        claims.iss !== issuerUrl ||
        !audiences.includes(config.resourceUrl) ||
        typeof claims.exp !== "number" ||
        claims.exp <= now - CLOCK_SKEW_SECONDS ||
        (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > now + CLOCK_SKEW_SECONDS)) ||
        typeof claims.sub !== "string" ||
        !claims.sub ||
        !UUID_PATTERN.test(tenantId) ||
        !UUID_PATTERN.test(userId) ||
        !UUID_PATTERN.test(authorizationId)
      ) {
        throw new OAuthTokenValidationError();
      }

      return {
        issuer: issuerUrl,
        subject: claims.sub,
        clientId,
        resource: config.resourceUrl,
        tenantId,
        userId,
        authorizationId,
        audience: audiences,
        scopes: parseScopes(claims.scope ?? claims.scp ?? claims.permissions),
        expiresAt: claims.exp
      };
    } catch {
      // 统一错误，避免把 Token 片段、Claims 或远端响应内容带入上层日志/响应。
      throw new OAuthTokenValidationError();
    }
  };
}

/** 生成 RFC 9728 MCP Protected Resource Metadata。 */
export function createProtectedResourceMetadata(config: Auth0OAuthConfig) {
  return {
    resource: config.resourceUrl,
    authorization_servers: [new URL(config.issuerUrl).toString()],
    bearer_methods_supported: ["header"],
    scopes_supported: [...config.requiredScopes]
  };
}
