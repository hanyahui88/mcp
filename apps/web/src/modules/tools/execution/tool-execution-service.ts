import { randomUUID } from "node:crypto";
import type {
  Connector, ConnectorAuthContext, TenantContext, ToolExecutionCommand, ToolExecutionResult,
  ToolExecutionService as ToolExecutionServicePort, ToolExecutionConfirmationPort
} from "@mcp/core";
import { ToolExecutionCommandSchema } from "@mcp/contracts";
import {
  AuditLogRepository, BusinessConnectionRepository, IdempotencyRepository,
  ToolRepository, type Database, TenantRepository, withTenantContext
} from "@mcp/database";
import { RestToolAdapter, RestToolAdapterError } from "../../../../../../adapters/rest/dist/rest-tool-adapter.js";
import { CredentialService, CredentialServiceError } from "../../credentials/credential-service";
import { buildCredentialAuthContext } from "../../credentials/connector-credential-validator";
import { ToolExecutionAuthorizer, ToolExecutionAuthorizationError } from "./tool-execution-authorizer";
import { hashToolArguments, validateToolArguments, ToolInputValidationError } from "./tool-input-validator";
import { ToolAdapterRegistry } from "./tool-adapter-registry";

interface PublishedTool {
  tool: {
    id: string; ownerScope: "platform" | "tenant"; tenantId: string | null;
    connectionId: string | null; namespace: string; externalName: string;
    status: string; riskLevel: string;
  };
  version: {
    id: string; version: number; inputSchema: Record<string, unknown>;
    executionConfig: Record<string, unknown>; responseMapping: Record<string, unknown> | null;
    confirmationPolicy: Record<string, unknown>; idempotencyPolicy: Record<string, unknown>;
  };
}

export class ToolExecutionServiceError extends Error {
  constructor(readonly code: string, readonly status = 400) {
    super(code);
    this.name = "ToolExecutionServiceError";
  }
}

function fail(code: string, status: number): never {
  throw new ToolExecutionServiceError(code, status);
}

function parseToolName(value: string): { namespace: string; externalName: string } {
  const separator = value.indexOf(".");
  if (separator < 1 || separator === value.length - 1) fail("TOOL_NAME_INVALID", 400);
  return { namespace: value.slice(0, separator), externalName: value.slice(separator + 1) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function redactToolOutput(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[TRUNCATED]";
  if (Array.isArray(value)) return value.slice(0, 500).map((item) => redactToolOutput(item, depth + 1));
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value).slice(0, 500)) {
      if (/(authorization|cookie|token|secret|password|api.?key|credential)/i.test(key)) {
        result[key] = "[REDACTED]";
      } else {
        result[key] = redactToolOutput(child, depth + 1);
      }
    }
    return result;
  }
  if (typeof value === "string") {
    return value.slice(0, 32_000).replace(/\bBearer\s+[^\s"'<>]+/gi, "Bearer [REDACTED]");
  }
  return value;
}

function parseResponse(body: Uint8Array): unknown {
  if (body.byteLength === 0) return null;
  const text = new TextDecoder("utf-8", { fatal: false }).decode(body);
  try { return redactToolOutput(JSON.parse(text)); }
  catch { return redactToolOutput(text); }
}

function connectorFailure(error: unknown): ToolExecutionServiceError {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code : "";
  if (code === "TIMEOUT") return new ToolExecutionServiceError("UPSTREAM_TIMEOUT", 504);
  if (code === "RATE_LIMITED" || code === "CONCURRENCY_LIMIT") return new ToolExecutionServiceError("TOOL_RATE_LIMITED", 429);
  if (code === "REQUEST_ABORTED") return new ToolExecutionServiceError("TOOL_EXECUTION_CANCELLED", 499);
  if (code === "RESPONSE_TOO_LARGE") return new ToolExecutionServiceError("UPSTREAM_RESPONSE_TOO_LARGE", 502);
  if (code === "DNS_RESOLUTION_FAILED" || code === "INVALID_URL" || code === "REDIRECT_BLOCKED" ||
      code === "HEADER_BLOCKED" || code === "REQUEST_TOO_LARGE") {
    return new ToolExecutionServiceError("CONNECTOR_SECURITY_BLOCKED", 400);
  }
  return code ? new ToolExecutionServiceError("CONNECTOR_REQUEST_FAILED", 502)
    : new ToolExecutionServiceError("TOOL_EXECUTION_INTERNAL_ERROR", 500);
}

/** MCP、Runtime、Worker 共用的执行应用服务；所有外部 HTTP 请求经 SEC-01 Connector。 */
export class ToolExecutionService implements ToolExecutionServicePort {
  private readonly authorizer: ToolExecutionAuthorizer;
  private readonly rest: RestToolAdapter;
  private readonly adapters: ToolAdapterRegistry;

  constructor(
    private readonly database: Database,
    tenants: TenantRepository,
    private readonly credentials: CredentialService,
    connector: Connector,
    private readonly confirmations?: ToolExecutionConfirmationPort
  ) {
    this.authorizer = new ToolExecutionAuthorizer(tenants);
    this.rest = new RestToolAdapter(connector);
    // 首个真实 Adapter：将已发布的受信 REST 配置通过 SEC-01 Connector 执行。
    this.adapters = new ToolAdapterRegistry().register("rest-http", this.rest);
  }

  async execute(context: TenantContext, rawCommand: ToolExecutionCommand, options: { signal?: AbortSignal } = {}): Promise<ToolExecutionResult> {
    const startedAt = Date.now();
    let selected: PublishedTool | null = null;
    let idempotencyId: string | null = null;
    let idempotencyScope = "";
    let requestHash = "";
    let argumentsValue: Record<string, unknown> = {};

    try {
      await this.authorizer.authorize(context);
      const command = ToolExecutionCommandSchema.parse(rawCommand);
      const name = parseToolName(command.toolName);
      selected = await this.repository(context, async (tools) => {
        const [row] = await tools.getPublishedExecutionDefinition(name.namespace, name.externalName);
        return row ? row as PublishedTool : null;
      });
      if (!selected) fail("TOOL_NOT_FOUND_OR_NOT_PUBLISHED", 404);
      if (selected.tool.status !== "published") fail("TOOL_NOT_PUBLISHED", 409);

      argumentsValue = validateToolArguments(selected.version.inputSchema, command.arguments);
      requestHash = hashToolArguments({ toolId: selected.tool.id, versionId: selected.version.id, arguments: argumentsValue });
      const confirmationRequired = selected.tool.riskLevel === "high" ||
        selected.version.confirmationPolicy.required === true;
      const policyEnabled = selected.version.idempotencyPolicy.enabled === true;

      if (policyEnabled) {
        if (!command.idempotencyKey) fail("IDEMPOTENCY_KEY_REQUIRED", 400);
        idempotencyScope = `tool:${selected.tool.id}:version:${selected.version.id}:user:${context.userId}`;
        const existing = await this.readIdempotency(context, idempotencyScope, command.idempotencyKey);
        if (existing) {
          if (existing.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_CONFLICT", 409);
          if (existing.status === "completed") {
            return existing.response as ToolExecutionResult;
          }
          fail("IDEMPOTENCY_IN_PROGRESS", 409);
        }
      }

      if (confirmationRequired) {
        if (!command.confirmationToken || !this.confirmations) fail("TOOL_CONFIRMATION_REQUIRED", 403);
        const confirmed = await this.confirmations.verifyAndConsume({
          context,
          confirmationToken: command.confirmationToken,
          toolId: selected.tool.id,
          toolVersionId: selected.version.id,
          argumentsHash: requestHash
        });
        if (!confirmed) fail("TOOL_CONFIRMATION_INVALID", 403);
      }

      if (policyEnabled && command.idempotencyKey) {
        idempotencyId = await this.reserveIdempotency(
          context, idempotencyScope, command.idempotencyKey, requestHash
        );
      }

      const connectionId = selected.tool.connectionId ??
        (typeof selected.version.executionConfig.connectionId === "string"
          ? selected.version.executionConfig.connectionId : null);
      if (!connectionId) fail("TOOL_CONNECTION_REQUIRED", 409);

      const [connection] = await this.repository(context, async (_tools, connections) =>
        connections.getById(connectionId));
      if (!connection || connection.status !== "active") fail("CONNECTION_DISABLED_OR_NOT_FOUND", 409);
      if (connection.systemType !== "rest" && connection.systemType !== "openapi" && connection.systemType !== "adapter") {
        fail("TOOL_CONNECTION_TYPE_UNSUPPORTED", 409);
      }

      await this.authorizer.authorize(context);
      const config = selected.version.executionConfig;
      if (typeof config.method !== "string" || typeof config.path !== "string") {
        fail("TOOL_EXECUTION_CONFIG_INVALID", 409);
      }

      const adapterKey = typeof config.adapterKey === "string" ? config.adapterKey : undefined;
      if (connection.systemType === "adapter" &&
          (!adapterKey || !this.adapters.has(adapterKey))) {
        fail("TOOL_ADAPTER_NOT_REGISTERED", 501);
      }
      const executionInput = {
        context,
        baseUrl: connection.baseUrl,
        config: config as { method: string; path: string; timeoutMs?: number; maxResponseBytes?: number; contentType?: string; adapterKey?: string },
        arguments: argumentsValue,
        connectionTimeoutMs: connection.timeoutMs,
        ...(options.signal ? { signal: options.signal } : {})
      };
      const invoke = (auth?: ConnectorAuthContext) => connection.systemType === "adapter"
        ? this.adapters.execute(adapterKey!, { ...executionInput, ...(auth ? { auth } : {}) })
        : this.rest.execute({ ...executionInput, ...(auth ? { auth } : {}) });
      const response = connection.authType === "none"
        ? await invoke()
        : await this.credentials.withResolvedCredentialForContext(context, connectionId, async (secret) => {
            let auth: ConnectorAuthContext;
            try { auth = buildCredentialAuthContext(connection.authType, secret); }
            catch { fail("CREDENTIAL_AUTH_INVALID", 409); }
            return invoke(auth);
          });

      const output: ToolExecutionResult = response.status >= 200 && response.status < 300
        ? { output: parseResponse(response.body) }
        : {
            isError: true,
            output: {
              code: response.status === 401 ? "UPSTREAM_UNAUTHORIZED"
                : response.status === 403 ? "UPSTREAM_FORBIDDEN"
                : response.status === 429 ? "UPSTREAM_RATE_LIMITED"
                : response.status >= 500 ? "UPSTREAM_UNAVAILABLE" : "UPSTREAM_REJECTED",
              status: response.status
            }
          };

      await this.writeAudit(context, selected, output.isError ? "failure" : "success", Date.now() - startedAt,
        response.status, output.isError ? "UPSTREAM_HTTP_ERROR" : null);
      if (idempotencyId) await this.completeIdempotency(context, idempotencyId, output);
      return output;
    } catch (error) {
      const mapped = error instanceof ToolExecutionServiceError ? error
        : error instanceof ToolExecutionAuthorizationError ? new ToolExecutionServiceError(error.code, error.status)
        : error instanceof ToolInputValidationError ? new ToolExecutionServiceError(error.code, 400)
        : error instanceof CredentialServiceError ? new ToolExecutionServiceError(error.code, error.status)
        : error && typeof error === "object" && "code" in error &&
          ["KEY_UNAVAILABLE", "DECRYPTION_FAILED", "INVALID_CIPHERTEXT"].includes(String(error.code))
          ? new ToolExecutionServiceError("CREDENTIAL_KEY_UNAVAILABLE", 503)
        : error instanceof Error && error.message === "Credential is empty"
          ? new ToolExecutionServiceError("CREDENTIAL_INVALID", 409)
        : error instanceof RestToolAdapterError ? new ToolExecutionServiceError(error.code, 400)
        : error instanceof Error && error.name === "ZodError" ? new ToolExecutionServiceError("TOOL_COMMAND_INVALID", 400)
        : connectorFailure(error);

      if (idempotencyId) {
        try { await this.failIdempotency(context, idempotencyId); } catch { /* 保持原始安全错误 */ }
      }
      if (selected) {
        try {
          await this.writeAudit(context, selected,
            mapped.status === 403 ? "denied" : "failure", Date.now() - startedAt, null, mapped.code);
        } catch { /* 审计写入异常不得泄漏底层数据库信息 */ }
      }
      throw mapped;
    }
  }

  private async repository<T>(
    context: TenantContext,
    callback: (tools: ToolRepository, connections: BusinessConnectionRepository) => Promise<T>
  ): Promise<T> {
    return withTenantContext(this.database, context.tenantId, (transaction) =>
      callback(new ToolRepository(transaction, context.tenantId),
        new BusinessConnectionRepository(transaction, context.tenantId)));
  }

  private async readIdempotency(context: TenantContext, scope: string, key: string) {
    return withTenantContext(this.database, context.tenantId, async (transaction) => {
      const [record] = await new IdempotencyRepository(transaction, context.tenantId).get(scope, key);
      return record ?? null;
    });
  }

  private async reserveIdempotency(
    context: TenantContext, scope: string, key: string, requestHash: string
  ): Promise<string> {
    return withTenantContext(this.database, context.tenantId, async (transaction) => {
      const repository = new IdempotencyRepository(transaction, context.tenantId);
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const [existing] = await repository.getAny(scope, key);
      if (existing) {
        if (existing.expiresAt.getTime() > Date.now()) {
          if (existing.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_CONFLICT", 409);
          fail("IDEMPOTENCY_IN_PROGRESS", 409);
        }
        const [reset] = await repository.resetExpired(scope, key, { requestHash, expiresAt });
        if (!reset) fail("IDEMPOTENCY_IN_PROGRESS", 409);
        return reset.id;
      }
      const [created] = await repository.create({
        id: randomUUID(), scope, idempotencyKey: key, requestHash,
        status: "processing", response: null, resourceType: "tool",
        resourceId: null, expiresAt
      });
      if (!created) fail("IDEMPOTENCY_RESERVATION_FAILED", 503);
      return created.id;
    }).catch(async (error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "23505") {
        fail("IDEMPOTENCY_IN_PROGRESS", 409);
      }
      throw error;
    });
  }

  private async completeIdempotency(context: TenantContext, id: string, response: ToolExecutionResult) {
    await withTenantContext(this.database, context.tenantId, async (transaction) => {
      const [updated] = await new IdempotencyRepository(transaction, context.tenantId).complete(id, response);
      if (!updated) fail("IDEMPOTENCY_COMPLETION_FAILED", 503);
    });
  }

  private async failIdempotency(context: TenantContext, id: string) {
    await withTenantContext(this.database, context.tenantId, async (transaction) => {
      await new IdempotencyRepository(transaction, context.tenantId).markFailed(id);
    });
  }

  private async writeAudit(
    context: TenantContext, selected: PublishedTool, outcome: "success" | "denied" | "failure",
    durationMs: number, upstreamStatus: number | null, errorCode: string | null
  ) {
    await withTenantContext(this.database, context.tenantId, async (transaction) => {
      await new AuditLogRepository(transaction, context.tenantId).append({
        actorType: "user", actorUserId: context.userId,
        action: "tool.execute", resourceType: "tool", resourceId: selected.tool.id,
        outcome, requestId: context.requestId,
        metadata: {
          versionId: selected.version.id,
          version: selected.version.version,
          durationMs,
          ...(upstreamStatus !== null ? { upstreamStatus } : {}),
          ...(errorCode ? { errorCode } : {})
        }
      });
    });
  }
}
