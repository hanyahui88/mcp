import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { withTenantRuntime } from "@/server/identity";
import { TenantService, TenantAccessError } from "@/modules/tenant/tenant-service";

export const runtime = "nodejs";

const PATH = "/api/internal/mcp/resolve-context";
const MAX_CLOCK_SKEW_SECONDS = 60;

function unauthorized() {
  return NextResponse.json({ error: "INTERNAL_AUTHENTICATION_FAILED" }, {
    status: 401, headers: { "cache-control": "no-store" }
  });
}

/** MCP → Web 内部请求使用 HMAC；请求体原文参与签名，不能只签可被替换的身份字段。 */
function verifyInternalRequest(request: NextRequest, rawBody: string): boolean {
  const secret = process.env.MCP_INTERNAL_API_HMAC_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) return false;
  const timestamp = request.headers.get("x-mcp-internal-timestamp") ?? "";
  const nonce = request.headers.get("x-mcp-internal-nonce") ?? "";
  const signature = request.headers.get("x-mcp-internal-signature") ?? "";
  if (!/^\d{10}$/.test(timestamp) || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const issuedAt = Number(timestamp);
  if (!Number.isSafeInteger(issuedAt) || Math.abs(Math.floor(Date.now() / 1000) - issuedAt) > MAX_CLOCK_SKEW_SECONDS) return false;
  const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");
  const canonical = [timestamp, nonce, "POST", PATH, bodyHash].join("\n");
  const expected = createHmac("sha256", secret).update(canonical, "utf8").digest();
  const supplied = Buffer.from(signature, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

interface PrincipalAssertion {
  issuer: string;
  subject: string;
  clientId: string;
  tokenId: string;
  audience: string[];
  scopes: string[];
  expiresAt: number;
  requiredScopes: string[];
}

function parseAssertion(value: unknown): PrincipalAssertion | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.issuer !== "string" || typeof v.subject !== "string" ||
      typeof v.clientId !== "string" || typeof v.tokenId !== "string" ||
      !Array.isArray(v.audience) || !v.audience.every((x) => typeof x === "string") ||
      !Array.isArray(v.scopes) || !v.scopes.every((x) => typeof x === "string") ||
      !Array.isArray(v.requiredScopes) || !v.requiredScopes.every((x) => typeof x === "string") ||
      typeof v.expiresAt !== "number" || !Number.isSafeInteger(v.expiresAt)) return null;
  if (v.issuer.length > 2048 || v.subject.length > 1024 || v.clientId.length > 512 ||
      v.tokenId.length > 256 || v.requiredScopes.length === 0 || v.requiredScopes.length > 16 ||
      v.audience.length > 16 || v.scopes.length > 128) return null;
  return v as unknown as PrincipalAssertion;
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  if (rawBody.length > 16_384 || !verifyInternalRequest(request, rawBody)) return unauthorized();

  let assertion: PrincipalAssertion | null;
  try { assertion = parseAssertion(JSON.parse(rawBody)); }
  catch { assertion = null; }
  if (!assertion || assertion.expiresAt <= Math.floor(Date.now() / 1000)) {
    return NextResponse.json({ error: "OAUTH_PRINCIPAL_INVALID" }, { status: 401, headers: { "cache-control": "no-store" } });
  }

  const resourceAudienceValue = process.env.MCP_AUTH_RESOURCE_URL;
  const trustedIssuer = process.env.MCP_AUTH_ISSUER_URL;
  const resourceAudience = resourceAudienceValue ? new URL(resourceAudienceValue).toString() : null;
  if (!resourceAudience || !trustedIssuer || assertion.issuer !== new URL(trustedIssuer).toString() || !assertion.audience.includes(resourceAudience)) {
    return NextResponse.json({ error: "OAUTH_AUDIENCE_INVALID" }, { status: 401, headers: { "cache-control": "no-store" } });
  }

  try {
    return await withTenantRuntime(async ({ identity, tenants, mcpPrincipals }) => {
      const nonce = request.headers.get("x-mcp-internal-nonce")!;
      const issuedAt = Number(request.headers.get("x-mcp-internal-timestamp"));
      const nonceAccepted = await mcpPrincipals.consumeInternalNonce(
        createHash("sha256").update(nonce, "utf8").digest(),
        new Date((issuedAt + MAX_CLOCK_SKEW_SECONDS) * 1000)
      );
      if (!nonceAccepted) return unauthorized();

      // 只接受此前通过 OIDC 登录建立的 issuer+subject 映射，不自动开户或按邮箱合并。
      const user = await identity.findExistingPlatformIdentity(assertion.issuer, assertion.subject);
      if (!user) return NextResponse.json({ error: "PLATFORM_IDENTITY_NOT_LINKED" }, {
        status: 403, headers: { "cache-control": "no-store" }
      });

      // 先由 user-context 读取用户当前有效租户，再逐租户在 tenant RLS 下查授权记录；
      // 不为跨租户授权查询增加绕过 RLS 的查询路径。
      const memberships = await tenants.listForUser(user.userId);
      let authorization: Awaited<ReturnType<typeof mcpPrincipals.findActiveAuthorization>> = null;
      for (const membership of memberships) {
        authorization = await mcpPrincipals.findActiveAuthorization({
          tenantId: membership.tenantId,
          userId: user.userId,
          issuer: assertion.issuer,
          clientId: assertion.clientId,
          resourceAudience,
          jtiHash: createHash("sha256").update(assertion.tokenId, "utf8").digest()
        });
        if (authorization) break;
      }
      if (!authorization) return NextResponse.json({ error: "MCP_AUTHORIZATION_REVOKED_OR_UNKNOWN" }, {
        status: 403, headers: { "cache-control": "no-store" }
      });

      const grantedScopes = new Set(authorization.scopes);
      if (!assertion.requiredScopes.every((scope) => assertion.scopes.includes(scope) && grantedScopes.has(scope))) {
        return NextResponse.json({ error: "MCP_AUTHORIZATION_SCOPE_INSUFFICIENT" }, {
          status: 403, headers: { "cache-control": "no-store" }
        });
      }

      const expiresAt = new Date(Math.min(assertion.expiresAt * 1000, authorization.expiresAt.getTime()));
      if (expiresAt.getTime() <= Date.now()) return NextResponse.json({ error: "MCP_AUTHORIZATION_EXPIRED" }, {
        status: 401, headers: { "cache-control": "no-store" }
      });

      const session = {
        sessionId: authorization.id,
        userId: user.userId,
        issuer: assertion.issuer,
        subject: assertion.subject,
        displayName: user.displayName,
        emailSnapshot: user.emailSnapshot,
        expiresAt,
        scopes: assertion.requiredScopes
      };
      const requestId = randomUUID();
      const { context, actor } = await new TenantService(tenants).authorize(session, authorization.tenantId, requestId);
      return NextResponse.json({
        context: {
          tenantId: context.tenantId,
          userId: context.userId,
          issuer: context.issuer,
          platformSubject: context.platformSubject,
          scopes: context.scopes,
          requestId: context.requestId,
          expiresAt: context.expiresAt,
          authorizationId: authorization.id,
          clientId: authorization.clientId
        },
        membership: { role: actor.role },
        expiresAt: expiresAt.toISOString()
      }, { headers: { "cache-control": "no-store" } });
    });
  } catch (error) {
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.code }, { status: error.status, headers: { "cache-control": "no-store" } });
    }
    return NextResponse.json({ error: "MCP_TENANT_CONTEXT_RESOLUTION_FAILED" }, {
      status: 403, headers: { "cache-control": "no-store" }
    });
  }
}
