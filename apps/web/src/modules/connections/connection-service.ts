import type { Connector } from "@mcp/core";
import {
  BusinessConnectionRepository,
  type Database,
  TenantRepository,
  withTenantContext
} from "@mcp/database";
import { ConnectorError, validateConnectorBaseUrl } from "../../../../../adapters/rest/dist/index.js";
import type { PlatformSession } from "../identity/identity-service.js";
import { TenantAccessError, TenantService } from "../tenant/tenant-service";
import { tenantActionAllowed } from "../authorization/policy";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SYSTEM_TYPES = new Set(["rest", "openapi", "adapter"]);
const ENVIRONMENTS = new Set(["production", "staging", "development"]);
const AUTH_TYPES = new Set(["none", "bearer", "api_key", "basic", "oauth2", "custom"]);
const FALLBACK_POLICIES = new Set(["user_only", "user_then_tenant_shared"]);

export interface ConnectionInput {
  name: string;
  systemType: "rest" | "openapi" | "adapter";
  environment: "production" | "staging" | "development";
  baseUrl: string;
  authType: string;
  fallbackPolicy?: "user_only" | "user_then_tenant_shared";
  timeoutMs?: number;
}

export class ConnectionServiceError extends TenantAccessError {
  constructor(code: string, status: number, message = code, cause?: unknown) {
    super(code, status);
    this.message = message;
    this.cause = cause;
    this.name = "ConnectionServiceError";
  }
}

function fail(code: string, status: number, message = code, cause?: unknown): never {
  throw new ConnectionServiceError(code, status, message, cause);
}

/** 连接输入采用严格字段白名单，拒绝 tenantId、userId、凭证和执行参数等越权字段。 */
export function validateConnectionInput(value: unknown, partial = false): Partial<ConnectionInput> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("VALIDATION_FAILED", 400);
  const input = value as Record<string, unknown>;
  const allowed = new Set(["name", "systemType", "environment", "baseUrl", "authType", "fallbackPolicy", "timeoutMs"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) fail("VALIDATION_FAILED", 400);
  if (!partial || "name" in input) {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 160) fail("VALIDATION_FAILED", 400);
  }
  if (!partial || "systemType" in input) {
    if (typeof input.systemType !== "string" || !SYSTEM_TYPES.has(input.systemType)) fail("VALIDATION_FAILED", 400);
  }
  if (!partial || "environment" in input) {
    if (typeof input.environment !== "string" || !ENVIRONMENTS.has(input.environment)) fail("VALIDATION_FAILED", 400);
  }
  if (!partial || "baseUrl" in input) {
    if (typeof input.baseUrl !== "string" || !input.baseUrl.trim() || input.baseUrl.length > 2048) fail("VALIDATION_FAILED", 400);
  }
  if (!partial || "authType" in input) {
    if (typeof input.authType !== "string" || !AUTH_TYPES.has(input.authType)) fail("VALIDATION_FAILED", 400);
  }
  if ("fallbackPolicy" in input &&
      (typeof input.fallbackPolicy !== "string" || !FALLBACK_POLICIES.has(input.fallbackPolicy))) fail("VALIDATION_FAILED", 400);
  if ("timeoutMs" in input &&
      (!Number.isInteger(input.timeoutMs) || Number(input.timeoutMs) < 250 || Number(input.timeoutMs) > 60_000)) {
    fail("VALIDATION_FAILED", 400);
  }
  if (partial && Object.keys(input).length === 0) fail("VALIDATION_FAILED", 400);
  return {
    ...(typeof input.name === "string" ? { name: input.name.trim() } : {}),
    ...(typeof input.systemType === "string" ? { systemType: input.systemType as ConnectionInput["systemType"] } : {}),
    ...(typeof input.environment === "string" ? { environment: input.environment as ConnectionInput["environment"] } : {}),
    ...(typeof input.baseUrl === "string" ? { baseUrl: input.baseUrl.trim() } : {}),
    ...(typeof input.authType === "string" ? { authType: input.authType } : {}),
    ...(typeof input.fallbackPolicy === "string" ? { fallbackPolicy: input.fallbackPolicy as ConnectionInput["fallbackPolicy"] } : {}),
    ...(typeof input.timeoutMs === "number" ? { timeoutMs: input.timeoutMs } : {})
  };
}

function mapConnectorError(error: unknown): never {
  if (error instanceof ConnectorError) {
    const status = error.code === "TIMEOUT" ? 504
      : error.code === "RATE_LIMITED" || error.code === "CONCURRENCY_LIMIT" ? 429
      : error.code === "UPSTREAM_ERROR" || error.code === "DNS_RESOLUTION_FAILED" ? 502
      : 400;
    // 外层 message 保持稳定错误码，原始诊断信息只放在服务端日志可遍历的 cause 中。
    fail(error.code, status, error.code, error);
  }
  throw error;
}

/** 业务连接应用服务；身份、成员角色和 TenantContext 均由服务端解析。 */
export class ConnectionService {
  private readonly tenantService: TenantService;

  constructor(
    private readonly database: Database,
    tenants: TenantRepository,
    private readonly connector: Connector
  ) {
    this.tenantService = new TenantService(tenants);
  }

  private async authorize(session: PlatformSession, tenantId: string, requestId: string, manage = false) {
    const result = await this.tenantService.authorize(session, tenantId, requestId);
    if (manage && !tenantActionAllowed(result.actor.role, "connection.manage")) {
      fail("AUTHORIZATION_DENIED", 403);
    }
    return result;
  }

  private async repository<T>(tenantId: string, callback: (repository: BusinessConnectionRepository) => Promise<T>): Promise<T> {
    return withTenantContext(this.database, tenantId, (transaction) =>
      callback(new BusinessConnectionRepository(transaction, tenantId)));
  }

  async list(session: PlatformSession, tenantId: string, requestId: string) {
    await this.authorize(session, tenantId, requestId);
    return this.repository(tenantId, (repository) => repository.list());
  }

  async get(session: PlatformSession, tenantId: string, connectionId: string, requestId: string) {
    this.requireId(connectionId);
    await this.authorize(session, tenantId, requestId);
    const [connection] = await this.repository(tenantId, (repository) => repository.getById(connectionId));
    if (!connection) fail("CONNECTION_NOT_FOUND", 404);
    return connection;
  }

  async create(session: PlatformSession, tenantId: string, value: unknown, requestId: string) {
    const { actor } = await this.authorize(session, tenantId, requestId, true);
    const input = validateConnectionInput(value) as ConnectionInput;
    const baseUrl = await this.validateBaseUrl(input.baseUrl);
    const [connection] = await this.repository(tenantId, (repository) => repository.create({
      name: input.name,
      systemType: input.systemType,
      environment: input.environment,
      baseUrl,
      authType: input.authType,
      fallbackPolicy: input.fallbackPolicy ?? "user_only",
      timeoutMs: input.timeoutMs ?? 10_000,
      status: "active",
      configVersion: 1,
      createdBy: actor.userId
    }));
    if (!connection) fail("CONNECTION_CREATE_FAILED", 500);
    return connection;
  }

  async update(session: PlatformSession, tenantId: string, connectionId: string, value: unknown, requestId: string) {
    this.requireId(connectionId);
    const { actor } = await this.authorize(session, tenantId, requestId, true);
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("VALIDATION_FAILED", 400);
    const record = value as Record<string, unknown>;
    const expectedVersion = record.configVersion;
    if (!Number.isSafeInteger(expectedVersion) || Number(expectedVersion) < 1) fail("VALIDATION_FAILED", 400);
    const { configVersion: _version, ...patch } = record;
    const input = validateConnectionInput(patch, true);
    const update = { ...input };
    if (input.baseUrl) update.baseUrl = await this.validateBaseUrl(input.baseUrl);
    // 操作者由 Session 决定；不接受请求体中的 createdBy/updatedBy。
    void actor;
    const [connection] = await this.repository(tenantId, (repository) =>
      repository.update(connectionId, Number(expectedVersion), update));
    if (connection) return connection;
    const [current] = await this.repository(tenantId, (repository) => repository.getById(connectionId));
    if (!current) fail("CONNECTION_NOT_FOUND", 404);
    fail("CONNECTION_VERSION_CONFLICT", 409);
  }

  async setStatus(session: PlatformSession, tenantId: string, connectionId: string, status: "active" | "disabled", requestId: string) {
    this.requireId(connectionId);
    await this.authorize(session, tenantId, requestId, true);
    const [current] = await this.repository(tenantId, (repository) => repository.getById(connectionId));
    if (!current) fail("CONNECTION_NOT_FOUND", 404);
    if (current.status === status) return current;
    const [updated] = await this.repository(tenantId, (repository) =>
      repository.update(connectionId, current.configVersion, { status }));
    if (!updated) fail("CONNECTION_VERSION_CONFLICT", 409);
    return updated;
  }

  async test(session: PlatformSession, tenantId: string, connectionId: string, requestId: string) {
    this.requireId(connectionId);
    const { context } = await this.authorize(session, tenantId, requestId, true);
    const [connection] = await this.repository(tenantId, (repository) => repository.getById(connectionId));
    if (!connection) fail("CONNECTION_NOT_FOUND", 404);
    if (connection.status === "disabled") fail("CONNECTION_DISABLED", 409);
    const startedAt = Date.now();
    try {
      // 仅使用服务端保存的 Base URL 发起无副作用 HEAD 探测；凭证验证属于 BE-05。
      const response = await this.connector.request(context, {
        baseUrl: connection.baseUrl,
        path: "/",
        method: "HEAD",
        timeoutMs: connection.timeoutMs,
        maxResponseBytes: 1024
      });
      const authenticationRequired = response.status === 401 || response.status === 403;
      return {
        connectionId: connection.id,
        reachable: true,
        authenticationTested: false,
        outcome: authenticationRequired ? "authentication_required"
          : response.status >= 200 && response.status < 400 ? "reachable" : "upstream_http_error",
        statusCode: response.status,
        durationMs: Date.now() - startedAt
      };
    } catch (error) {
      mapConnectorError(error);
    }
  }

  private async validateBaseUrl(value: string): Promise<string> {
    try {
      return await validateConnectorBaseUrl(value);
    } catch (error) {
      mapConnectorError(error);
    }
  }

  private requireId(value: string) {
    if (!UUID_PATTERN.test(value)) fail("VALIDATION_FAILED", 400);
  }
}
