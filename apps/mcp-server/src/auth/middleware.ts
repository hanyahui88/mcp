import type { AuthInfo } from "@modelcontextprotocol/server";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { VerifiedAccessToken } from "./auth0.js";

type TokenVerifier = (accessToken: string) => Promise<VerifiedAccessToken>;

export function requiredScopesForMcpBody(body: unknown): string[] {
  const messages = Array.isArray(body) ? body : [body];
  // SaaS MCP factories resolve the tenant-scoped registry for each request.
  const scopes = new Set<string>(["tools:read"]);
  for (const message of messages) {
    if (!message || typeof message !== "object" || Array.isArray(message)) continue;
    const method = (message as { method?: unknown }).method;
    if (method === "tools/list") scopes.add("tools:read");
    if (method === "tools/call") scopes.add("tools:call");
  }
  return [...scopes];
}

/**
 * MCP HTTP Resource Server 认证中间件。
 * 只读取 Authorization Bearer Header；绝不把 Token 放入请求日志或错误响应。
 */
export function createMcpOAuthMiddleware(options: {
  verifyAccessToken: TokenVerifier;
  resourceMetadataUrl: string;
}): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const authorization = req.get("authorization") ?? "";
    const match = /^Bearer ([^\s]+)$/i.exec(authorization);
    const accessToken = match?.[1];
    const challenge = (error?: "invalid_token" | "insufficient_scope", scope?: string): string => {
      const details = [
        'realm="mcp"',
        'resource_metadata="' + options.resourceMetadataUrl + '"',
        ...(error ? ['error="' + error + '"'] : [])
      ];
      if (scope) details.push('scope="' + scope + '"');
      return "Bearer " + details.join(", ");
    };

    if (!accessToken) {
      res.setHeader("WWW-Authenticate", challenge());
      res.status(401).json({ error: "unauthorized", message: "需要有效的 OAuth Access Token。" });
      return;
    }

    let verified: VerifiedAccessToken;
    try {
      verified = await options.verifyAccessToken(accessToken);
    } catch {
      // 不记录远端响应、Token 或其派生信息。
      res.setHeader("WWW-Authenticate", challenge("invalid_token"));
      res.status(401).json({ error: "invalid_token", message: "OAuth Access Token 无效或已过期。" });
      return;
    }

    for (const requiredScope of requiredScopesForMcpBody(req.body)) {
      if (verified.scopes.has(requiredScope)) continue;
      res.setHeader("WWW-Authenticate", challenge("insufficient_scope", requiredScope));
      res.status(403).json({ error: "insufficient_scope", message: "当前 Access Token 缺少所需权限。" });
      return;
    }

    const authInfo: AuthInfo = {
      token: accessToken,
      clientId: verified.clientId,
      scopes: [...verified.scopes],
      expiresAt: verified.expiresAt,
      resource: new URL(verified.audience.find((item) => item) as string),
      resourceMetadataUrl: options.resourceMetadataUrl,
      extra: {
        issuer: verified.issuer,
        subject: verified.subject,
        tenantId: verified.tenantId,
        userId: verified.userId,
        authorizationId: verified.authorizationId
      }
    };
    (req as Request & { auth?: AuthInfo }).auth = authInfo;
    next();
  };
}
