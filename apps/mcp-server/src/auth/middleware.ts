import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { VerifiedAccessToken } from "./auth0.js";
import { OAuthTokenValidationError } from "./auth0.js";

type TokenVerifier = (accessToken: string) => Promise<VerifiedAccessToken>;

export function requiredScopeForMcpMethod(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const method = (body as { method?: unknown }).method;
  if (method === "tools/list") return "tools:read";
  if (method === "tools/call") return "tools:call";
  return undefined;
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
    const challenge = (error: "invalid_token" | "insufficient_scope", scope?: string): string => {
      const details = [
        'realm="mcp"',
        'resource_metadata="' + options.resourceMetadataUrl + '"',
        'error="' + error + '"'
      ];
      if (scope) details.push('scope="' + scope + '"');
      return "Bearer " + details.join(", ");
    };

    if (!match) {
      res.setHeader("WWW-Authenticate", challenge("invalid_token"));
      res.status(401).json({ error: "unauthorized", message: "需要有效的 OAuth Access Token。" });
      return;
    }

    let verified: VerifiedAccessToken;
    try {
      verified = await options.verifyAccessToken(match[1]);
    } catch (error) {
      if (!(error instanceof OAuthTokenValidationError)) {
        // 不记录远端响应、Token 或其派生信息。
      }
      res.setHeader("WWW-Authenticate", challenge("invalid_token"));
      res.status(401).json({ error: "invalid_token", message: "OAuth Access Token 无效或已过期。" });
      return;
    }

    const requiredScope = requiredScopeForMcpMethod(req.body);
    if (requiredScope && !verified.scopes.has(requiredScope)) {
      res.setHeader("WWW-Authenticate", challenge("insufficient_scope", requiredScope));
      res.status(403).json({ error: "insufficient_scope", message: "当前 Access Token 缺少所需权限。" });
      return;
    }

    next();
  };
}
