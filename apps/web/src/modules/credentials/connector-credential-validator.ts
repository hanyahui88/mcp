import type { Connector, ConnectorAuthContext, TenantContext } from "@mcp/core";
import type { CredentialValidationPort } from "./credential-service";

/** 将不同认证类型转换为 Connector 的可信认证 Header；不进入普通请求 Header。 */
export function buildCredentialAuthContext(authType: string, secret: Buffer): ConnectorAuthContext {
  const value = secret.toString("utf8");
  if (!value) throw new Error("Credential is empty");
  if (authType === "bearer" || authType === "oauth2") {
    return { headers: { authorization: `Bearer ${value}` } };
  }
  if (authType === "api_key") {
    return { headers: { "x-api-key": value } };
  }
  if (authType === "basic") {
    if (!value.includes(":")) throw new Error("Basic credential format is invalid");
    return { headers: { authorization: `Basic ${Buffer.from(value).toString("base64")}` } };
  }
  if (authType === "custom") {
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { throw new Error("Custom credential format is invalid"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Custom credential format is invalid");
    }
    const headers: Record<string, string> = {};
    for (const [name, headerValue] of Object.entries(parsed)) {
      const normalized = name.toLowerCase();
      if (!["authorization", "cookie", "x-api-key", "token"].includes(normalized) ||
          typeof headerValue !== "string" || !headerValue) {
        throw new Error("Custom credential header is not allowed");
      }
      headers[normalized] = headerValue;
    }
    if (!Object.keys(headers).length) throw new Error("Custom credential has no headers");
    return { headers };
  }
  throw new Error("Connection does not accept credentials");
}

/** 通过 SEC-01 Connector 执行无副作用 HEAD 探测；禁止绕过 SSRF/出站策略。 */
export class ConnectorCredentialValidator implements CredentialValidationPort {
  constructor(private readonly connector: Connector) {}

  async validate(input: {
    context: TenantContext;
    baseUrl: string;
    authType: string;
    timeoutMs: number;
    secret: Buffer;
  }): Promise<{ valid: boolean; statusCode?: number }> {
    const auth = buildCredentialAuthContext(input.authType, input.secret);
    const response = await this.connector.request(input.context, {
      baseUrl: input.baseUrl,
      path: "/",
      method: "HEAD",
      timeoutMs: input.timeoutMs,
      maxResponseBytes: 1024
    }, auth);
    if (response.status === 401 || response.status === 403) {
      return { valid: false, statusCode: response.status };
    }
    if (response.status >= 500) {
      throw new Error("Credential validation upstream unavailable");
    }
    return { valid: true, statusCode: response.status };
  }
}
