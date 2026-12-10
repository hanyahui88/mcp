import { DomainError } from "./errors.js";

/**
 * 经身份认证、授权和成员关系检查后，由可信服务端边界构造的租户上下文。
 *
 * 该类型和工厂只负责领域格式与生命周期校验，不执行 OIDC/OAuth 验签，
 * 也不能把未经认证的请求数据变成可信身份。调用方必须先完成认证与授权。
 */
export interface TenantContext {
  readonly tenantId: string;
  readonly userId: string;
  /** OIDC Issuer；身份映射的第一部分。 */
  readonly issuer: string;
  /** OIDC Subject；与 issuer 共同构成外部身份唯一键。 */
  readonly platformSubject: string;
  /** MCP 客户端 ID；普通 Web 请求可不提供。 */
  readonly clientId?: string;
  /** MCP OAuth 授权 ID；非 MCP 请求可不提供。 */
  readonly authorizationId?: string;
  readonly scopes: readonly string[];
  readonly requestId: string;
  readonly expiresAt: Date;
}

export interface TenantContextInput {
  tenantId: string;
  userId: string;
  issuer: string;
  platformSubject: string;
  clientId?: string;
  authorizationId?: string;
  scopes: readonly string[];
  requestId: string;
  expiresAt: Date;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

function requireText(value: string, field: string, maxLength: number): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) {
    throw new DomainError("INVALID_TENANT_CONTEXT", `Tenant context ${field} is invalid`);
  }
  return normalized;
}

/**
 * 由已认证的服务端边界调用，创建不可变上下文。
 * issuer + platformSubject 对应 OIDC 的 issuer + subject 身份映射规则。
 */
export function createTenantContext(input: TenantContextInput): TenantContext {
  if (!UUID_PATTERN.test(input.tenantId) || !UUID_PATTERN.test(input.userId)) {
    throw new DomainError("INVALID_TENANT_CONTEXT", "Tenant context identifiers must be canonical UUIDs");
  }

  const issuer = requireText(input.issuer, "issuer", 2048);
  let issuerUrl: URL;
  try {
    issuerUrl = new URL(issuer);
  } catch {
    throw new DomainError("INVALID_TENANT_CONTEXT", "Tenant context issuer must be an absolute URL");
  }
  if (issuerUrl.protocol !== "https:" && !(issuerUrl.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(issuerUrl.hostname))) {
    throw new DomainError("INVALID_TENANT_CONTEXT", "Tenant context issuer must use HTTPS");
  }

  const platformSubject = requireText(input.platformSubject, "platformSubject", 512);
  const requestId = requireText(input.requestId, "requestId", 128);
  if (!REQUEST_ID_PATTERN.test(requestId)) {
    throw new DomainError("INVALID_TENANT_CONTEXT", "Tenant context requestId is invalid");
  }
  if (!(input.expiresAt instanceof Date) || !Number.isFinite(input.expiresAt.getTime())) {
    throw new DomainError("INVALID_TENANT_CONTEXT", "Tenant context expiry must be a valid Date");
  }
  if (!Array.isArray(input.scopes) || input.scopes.length > 100) {
    throw new DomainError("INVALID_TENANT_CONTEXT", "Tenant context scopes are invalid");
  }

  const scopes = input.scopes.map((scope) => requireText(scope, "scope", 256));
  if (new Set(scopes).size !== scopes.length) {
    throw new DomainError("INVALID_TENANT_CONTEXT", "Tenant context scopes must not contain duplicates");
  }

  const clientId = input.clientId === undefined ? undefined : requireText(input.clientId, "clientId", 256);
  const authorizationId = input.authorizationId === undefined
    ? undefined
    : requireText(input.authorizationId, "authorizationId", 256);

  return Object.freeze({
    tenantId: input.tenantId.toLowerCase(),
    userId: input.userId.toLowerCase(),
    issuer: issuerUrl.toString().replace(/\/$/, ""),
    platformSubject,
    ...(clientId ? { clientId } : {}),
    ...(authorizationId ? { authorizationId } : {}),
    scopes: Object.freeze(scopes),
    requestId,
    expiresAt: new Date(input.expiresAt.getTime())
  });
}

/** 每次应用服务执行前检查上下文生命周期；不能用创建时校验替代实时检查。 */
export function assertTenantContextActive(context: TenantContext, now: Date = new Date()): void {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new DomainError("INVALID_TENANT_CONTEXT", "Current time must be a valid Date");
  }
  if (context.expiresAt.getTime() <= now.getTime()) {
    throw new DomainError("TENANT_CONTEXT_EXPIRED", "Tenant context has expired");
  }
}
