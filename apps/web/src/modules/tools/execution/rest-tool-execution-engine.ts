import { DomainError, type Connector, type TenantContext, type ToolExecutionResult } from "@mcp/core";
import { ConnectorError } from "../../../../../../adapters/rest/dist/index.js";
import type { RestToolExecutionInput, ToolExecutionEngine } from "./execution-types";
import { buildRestRequest } from "./rest-request-builder";
import { parseUpstreamBody, sanitizeToolOutput, selectMappingPath } from "./result-sanitizer";
import { ToolExecutionServiceError } from "./tool-execution-errors";

const CONNECTOR_ERRORS: Readonly<Record<string, readonly [string, number]>> = {
  INVALID_URL: ["INVALID_URL", 400],
  UNSAFE_PROTOCOL: ["UNSAFE_PROTOCOL", 400],
  UNSAFE_PORT: ["UNSAFE_PORT", 400],
  SSRF_BLOCKED: ["SSRF_BLOCKED", 400],
  HEADER_BLOCKED: ["HEADER_BLOCKED", 400],
  REDIRECT_BLOCKED: ["REDIRECT_BLOCKED", 400],
  DNS_RESOLUTION_FAILED: ["DNS_RESOLUTION_FAILED", 502],
  RATE_LIMITED: ["RATE_LIMITED", 429],
  CONCURRENCY_LIMIT: ["CONCURRENCY_LIMIT", 429],
  TIMEOUT: ["UPSTREAM_TIMEOUT", 504],
  REQUEST_TOO_LARGE: ["REQUEST_TOO_LARGE", 413],
  RESPONSE_TOO_LARGE: ["RESPONSE_TOO_LARGE", 413],
  REQUEST_ABORTED: ["REQUEST_ABORTED", 408],
  UPSTREAM_ERROR: ["UPSTREAM_ERROR", 502]
};

/** 统一抛出带状态码的执行错误。 */
function fail(code: string, status: number, message: string, upstreamStatus?: number): never {
  throw new ToolExecutionServiceError(code, status, message, upstreamStatus);
}

/** 保留上游 401/403/429/5xx 的稳定语义，但不回传上游正文。 */
function upstreamError(status: number): never {
  if (status === 401) fail("UPSTREAM_AUTHENTICATION_REQUIRED", 401, "业务系统要求重新认证", status);
  if (status === 403) fail("UPSTREAM_AUTHORIZATION_DENIED", 403, "业务系统拒绝了当前凭证的访问", status);
  if (status === 408) fail("UPSTREAM_TIMEOUT", 504, "业务系统请求超时", status);
  if (status === 429) fail("UPSTREAM_RATE_LIMITED", 429, "业务系统限流", status);
  if (status >= 500) fail("UPSTREAM_ERROR", 502, "业务系统暂时不可用", status);
  fail("UPSTREAM_REQUEST_REJECTED", 422, "业务系统拒绝了请求参数", status);
}

/** 把 Connector 安全错误映射为稳定 API 错误码。 */
function mapConnectorError(error: unknown): never {
  if (error instanceof DomainError) {
    fail("TENANT_CONTEXT_INVALID", 401, "可信租户上下文已失效");
  }
  if (error instanceof ConnectorError) {
    const mapped = CONNECTOR_ERRORS[error.code] ?? ["UPSTREAM_ERROR", 502];
    fail(mapped[0], mapped[1], `外部请求被拒绝：${mapped[0]}`);
  }
  fail("INTERNAL_ERROR", 500, "工具执行发生内部错误");
}

/**
 * 可配置 REST Tool 执行引擎。
 *
 * 只通过 SEC-01 Connector 发起请求；模型参数无法改变 Method、Path、Base URL、
 * 认证 Header 或请求上限。认证 Header 以 Connector 专用参数传入，避免与普通
 * Header 混用。上游错误只暴露稳定错误码，不回传上游正文。
 */
export interface RestToolExecutionEngineOptions {
  /** 部署层 Connector 的单请求超时上限；Tool/Connection 只能收紧，不能放宽。 */
  readonly maxTimeoutMs?: number;
  /** 部署层 Connector 的单响应字节上限。 */
  readonly maxResponseBytes?: number;
}

/**
 * 可配置 REST Tool 执行引擎。
 *
 * 只通过 SEC-01 Connector 发起请求；模型参数无法改变 Method、Path、Base URL、
 * 认证 Header 或请求上限。认证 Header 以 Connector 专用参数传入，避免与普通
 * Header 混用。上游错误只暴露稳定错误码，不回传上游正文。
 */
export class RestToolExecutionEngine implements ToolExecutionEngine {
  private readonly maxTimeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(
    private readonly connector: Connector,
    options: RestToolExecutionEngineOptions = {}
  ) {
    this.maxTimeoutMs = options.maxTimeoutMs ?? 10_000;
    this.maxResponseBytes = options.maxResponseBytes ?? 1_048_576;
    if (!Number.isInteger(this.maxTimeoutMs) || this.maxTimeoutMs < 250 ||
        !Number.isInteger(this.maxResponseBytes) || this.maxResponseBytes < 1) {
      throw new Error("Invalid RestToolExecutionEngine limits");
    }
  }

  async execute(input: RestToolExecutionInput): Promise<ToolExecutionResult> {
    this.assertWithinDeploymentLimits(input);
    const request = buildRestRequest({
      plan: input.plan,
      connection: input.connection,
      arguments: input.arguments,
      ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {})
    });
    const response = await this.send(input.context, request, input.auth);
    if (response.status < 200 || response.status >= 300) upstreamError(response.status);
    const parsed = parseUpstreamBody(response, input.plan.responseMapping);
    const selected = selectMappingPath(parsed, input.plan.responseMapping.path);
    return {
      output: sanitizeToolOutput(selected, input.plan.responseMapping.sensitiveFields),
      isError: false
    };
  }

  /** Tool 可以收紧请求限制，但不得超过部署层 Connector 的上限。 */
  private assertWithinDeploymentLimits(input: RestToolExecutionInput): void {
    const timeoutMs = input.plan.timeoutMs === undefined
      ? input.connection.timeoutMs
      : Math.min(input.plan.timeoutMs, input.connection.timeoutMs);
    if (timeoutMs > this.maxTimeoutMs) {
      fail("TOOL_EXECUTION_CONFIG_INVALID", 400, "Tool 超时配置超过部署允许的上限");
    }
    if (input.plan.maxResponseBytes !== undefined && input.plan.maxResponseBytes > this.maxResponseBytes) {
      fail("TOOL_EXECUTION_CONFIG_INVALID", 400, "Tool 响应大小限制超过部署允许的上限");
    }
  }

  private async send(
    context: TenantContext,
    request: Parameters<Connector["request"]>[1],
    auth: RestToolExecutionInput["auth"]
  ) {
    try {
      return await this.connector.request(context, request, auth);
    } catch (error) {
      mapConnectorError(error);
    }
  }
}