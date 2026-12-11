import { createHash, createHmac, randomBytes } from "node:crypto";
import type { VerifiedAccessToken } from "./auth0.js";

const GATEWAY_PATH = "/api/internal/mcp/resolve-context";
const REQUEST_TIMEOUT_MS = 5000;

export interface McpTenantContext {
  tenantId: string;
  userId: string;
  issuer: string;
  platformSubject: string;
  scopes: string[];
  requestId: string;
  expiresAt: number;
  authorizationId: string;
  clientId: string;
}

/** 只发送已验证 JWT 的最小声明；绝不把原始 OAuth Bearer Token 转发给 Web。 */
export function createInternalTenantContextResolver(options: {
  webApiUrl: string;
  hmacSecret: string;
  fetchImpl?: typeof fetch;
}) {
  const secret = Buffer.from(options.hmacSecret, "utf8");
  if (secret.length < 32) throw new Error("MCP internal gateway HMAC secret must be at least 32 bytes");
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = new URL(GATEWAY_PATH, options.webApiUrl);

  return async (principal: VerifiedAccessToken, requiredScopes: readonly string[]): Promise<McpTenantContext> => {
    const body = JSON.stringify({
      issuer: principal.issuer,
      subject: principal.subject,
      clientId: principal.clientId,
      tokenId: principal.tokenId,
      audience: [...principal.audience],
      scopes: [...principal.scopes],
      expiresAt: principal.expiresAt,
      requiredScopes: [...requiredScopes]
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(24).toString("base64url");
    const bodyHash = createHash("sha256").update(body, "utf8").digest("hex");
    const canonical = [timestamp, nonce, "POST", GATEWAY_PATH, bodyHash].join("\n");
    const signature = createHmac("sha256", secret).update(canonical, "utf8").digest("hex");

    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-mcp-internal-timestamp": timestamp,
        "x-mcp-internal-nonce": nonce,
        "x-mcp-internal-signature": signature
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error("MCP_TENANT_CONTEXT_DENIED");
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("context" in result)) {
      throw new Error("MCP_TENANT_CONTEXT_INVALID");
    }
    const context = (result as { context?: unknown }).context;
    if (!context || typeof context !== "object") throw new Error("MCP_TENANT_CONTEXT_INVALID");
    const value = context as Record<string, unknown>;
    if (typeof value.tenantId !== "string" || typeof value.userId !== "string" ||
        typeof value.issuer !== "string" || typeof value.platformSubject !== "string" ||
        typeof value.requestId !== "string" || typeof value.expiresAt !== "number" ||
      typeof value.authorizationId !== "string" || typeof value.clientId !== "string" ||
        !Array.isArray(value.scopes) || !value.scopes.every((scope) => typeof scope === "string") ||
        value.expiresAt <= Date.now()) {
      throw new Error("MCP_TENANT_CONTEXT_INVALID");
    }
    // Web API is authoritative for membership and role; the context is short-lived and request-scoped.
    return value as unknown as McpTenantContext;
  };
}
