import {
  InternalServiceAuthenticator,
  type InternalServiceClaims
} from "@mcp/contracts";

export interface InternalApiIdentity {
  readonly tenantId: string;
  readonly userId: string;
  readonly issuer: string;
  readonly subject: string;
  readonly clientId?: string;
  readonly authorizationId?: string;
  readonly scopes: readonly string[];
  readonly requestId: string;
}

export interface InternalApiConfig {
  readonly baseUrl: string;
  readonly secret: string;
  readonly audience: string;
  readonly serviceId: string;
}

export class InternalApiError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message);
    this.name = "InternalApiError";
  }
}

export interface RemoteTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly version: number;
  readonly requiresConfirmation: boolean;
}

export interface RemoteSkillSummary {
  readonly skillId: string;
  readonly name: string;
  readonly description: string;
  readonly version: number;
  readonly ownerScope: string;
  readonly contentDigest: string;
  readonly contentSize: number;
}

export interface RemoteSkill extends RemoteSkillSummary {
  readonly content: string;
}

export interface RemoteToolResult {
  readonly requestId: string;
  readonly status: "succeeded" | "failed";
  readonly content: ReadonlyArray<{ type: "text"; text: string }>;
}

/**
 * MCP Server 访问 Web 私有内部 API 的客户端。
 *
 * 每次调用签发绑定 method/path/body 的短时令牌；不访问数据库、Redis、KMS
 * 或业务凭证。失败时只暴露稳定错误码，不记录令牌或请求正文。
 */
export class WebInternalApiClient {
  private readonly authenticator: InternalServiceAuthenticator;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(
    private readonly config: InternalApiConfig,
    options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}
  ) {
    const url = new URL(config.baseUrl);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw new Error("MCP_WEB_INTERNAL_URL 必须使用 HTTPS（本机回环除外）");
    }
    this.baseUrl = config.baseUrl.replace(/\/$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.authenticator = new InternalServiceAuthenticator({
      secret: config.secret, audience: config.audience, issuer: "mcp-server"
    });
  }

  async listTools(identity: InternalApiIdentity): Promise<RemoteTool[]> {
    const data = await this.request<{ tools: RemoteTool[] }>(
      "/internal/v1/mcp/tools/list", "POST",
      { requestId: identity.requestId, ...(identity.authorizationId ? { authorizationId: identity.authorizationId } : {}) },
      identity
    );
    return data.tools;
  }

  async listSkills(identity: InternalApiIdentity): Promise<RemoteSkillSummary[]> {
    const data = await this.request<{ skills: RemoteSkillSummary[] }>(
      "/internal/v1/mcp/skills/list", "POST",
      { requestId: identity.requestId, ...(identity.authorizationId ? { authorizationId: identity.authorizationId } : {}) },
      identity
    );
    return data.skills;
  }

  async getSkill(identity: InternalApiIdentity, name: string): Promise<RemoteSkill> {
    const data = await this.request<{ skill: RemoteSkill }>(
      "/internal/v1/mcp/skills/read", "POST",
      { requestId: identity.requestId, ...(identity.authorizationId ? { authorizationId: identity.authorizationId } : {}), name },
      identity
    );
    return data.skill;
  }

  async confirmTool(identity: InternalApiIdentity, input: {
    toolName: string;
    arguments: Record<string, unknown>;
  }): Promise<{ confirmationId: string; expiresAt: string }> {
    return this.request("/internal/v1/mcp/tools/confirm", "POST", {
      requestId: identity.requestId,
      ...(identity.authorizationId ? { authorizationId: identity.authorizationId } : {}),
      toolName: input.toolName,
      arguments: input.arguments
    }, identity);
  }

  async callTool(identity: InternalApiIdentity, input: {
    toolName: string;
    arguments: Record<string, unknown>;
    confirmationId?: string;
  }): Promise<RemoteToolResult> {
    return this.request<RemoteToolResult>("/internal/v1/mcp/tools/call", "POST", {
      requestId: identity.requestId,
      ...(identity.authorizationId ? { authorizationId: identity.authorizationId } : {}),
      toolName: input.toolName,
      arguments: input.arguments,
      ...(input.confirmationId ? { confirmationId: input.confirmationId } : {})
    }, identity);
  }

  async introspect(identity: InternalApiIdentity, authorizationId: string): Promise<{
    authorizationId: string; active: boolean; tenantId: string; scopes: string[];
  }> {
    return this.request("/internal/v1/mcp/authorization/introspect", "POST", { authorizationId }, identity);
  }

  private async request<T>(
    path: string, method: string, body: Record<string, unknown>, identity: InternalApiIdentity
  ): Promise<T> {
    const raw = JSON.stringify(body);
    const token = this.authenticator.createToken({
      serviceId: this.config.serviceId,
      tenantId: identity.tenantId,
      userId: identity.userId,
      issuer: identity.issuer,
      subject: identity.subject,
      ...(identity.clientId ? { clientId: identity.clientId } : {}),
      ...(identity.authorizationId ? { authorizationId: identity.authorizationId } : {}),
      scopes: identity.scopes,
      requestId: identity.requestId,
      method,
      path,
      body: raw
    });
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(path, this.baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json"
        },
        body: raw,
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      throw new InternalApiError("INTERNAL_API_UNAVAILABLE", 503,
        error instanceof Error && error.name === "TimeoutError" ? "内部 API 请求超时" : "内部 API 不可用");
    }
    const payload = await parseEnvelope(response);
    if (!response.ok || payload.code !== 0) {
      throw new InternalApiError(
        typeof payload.code === "string" ? payload.code : "INTERNAL_API_ERROR",
        response.status, "内部 API 请求失败"
      );
    }
    return payload.data as T;
  }
}

interface Envelope {
  code: number | string;
  message?: string;
  data?: unknown;
}

async function parseEnvelope(response: Response): Promise<Envelope> {
  let value: unknown;
  try { value = await response.json(); } catch {
    throw new InternalApiError("INTERNAL_API_INVALID_RESPONSE", 502, "内部 API 返回无效响应");
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || !("code" in value)) {
    throw new InternalApiError("INTERNAL_API_INVALID_RESPONSE", 502, "内部 API 返回无效响应");
  }
  return value as Envelope;
}

/** 供调用方在日志/审计中记录内部身份，不包含令牌。 */
export function internalClaimsSummary(claims: InternalServiceClaims) {
  return {
    serviceId: claims.serviceId, requestId: claims.requestId,
    tenantId: claims.tenantId, userId: claims.userId
  };
}