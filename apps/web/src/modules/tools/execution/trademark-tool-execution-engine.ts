import { createHash } from "node:crypto";
import { DomainError } from "@mcp/core";
import { getPropagationHeaders } from "@mcp/observability";
import { ToolExecutionServiceError } from "./tool-execution-errors";
import { sanitizeToolOutput } from "./result-sanitizer";
import type { RestToolExecutionInput, ToolExecutionEngine } from "./execution-types";
import { TrademarkAdapterError } from "../../../../../../adapters/trademark/dist/index.js";
import type { TrademarkImportAdapter } from "../../../../../../adapters/trademark/dist/index.js";
import type { FileService } from "../../files/file-service";
import { TenantAccessError } from "../../tenant/tenant-service";

const MAX_TRADEMARK_FILE_BYTES = 9_000_000;
const MAX_OUTPUT_CHARS = 16_000;

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  INVALID_INPUT: "商标导入参数或文件不合法",
  UPSTREAM_AUTHENTICATION_REQUIRED: "商标仓库凭证无效或已过期",
  UPSTREAM_AUTHORIZATION_DENIED: "商标仓库拒绝当前凭证访问",
  UPSTREAM_TIMEOUT: "商标仓库请求超时",
  UPSTREAM_REJECTED: "商标仓库拒绝了导入请求",
  UPSTREAM_UNAVAILABLE: "商标仓库暂时不可用或触发限流",
  CONNECTOR_FAILURE: "商标仓库连接失败"
};

function safeOutput(body: string, sensitiveFields: readonly string[]): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return truncateOutput(redactText(body));
  }
  return truncateOutput(redactText(JSON.stringify(sanitizeToolOutput(parsed, sensitiveFields))));
}

function redactText(value: string): string {
  return value.replace(
    /(["']?(?:access[_-]?token|refresh[_-]?token|token|password|secret|authorization|cookie)["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi,
    "$1[REDACTED]"
  );
}

function truncateOutput(value: string): string {
  return value.length > MAX_OUTPUT_CHARS
    ? `${value.slice(0, MAX_OUTPUT_CHARS)}\n[响应已截断]`
    : value;
}

/**
 * SaaS 商标工具执行引擎。
 * REST 工具仍走原执行引擎；仅已发布且显式声明 trademark_import 的工具
 * 才能读取租户文件并调用商标 Adapter。
 */
export class TrademarkToolExecutionEngine implements ToolExecutionEngine {
  constructor(
    private readonly rest: ToolExecutionEngine,
    private readonly adapter: TrademarkImportAdapter,
    private readonly resolveFiles: () => Promise<FileService>
  ) {}

  async execute(input: RestToolExecutionInput) {
    if (input.plan.adapter !== "trademark_import") {
      return this.rest.execute(input);
    }
    const config = input.plan.trademark;
    if (!config) {
      throw new ToolExecutionServiceError("TOOL_EXECUTION_CONFIG_INVALID", 400, "商标 Adapter 配置不完整");
    }
    if (input.connection.fallbackPolicy !== "user_then_tenant_shared") {
      throw new ToolExecutionServiceError(
        "TRADEMARK_CONNECTION_CREDENTIAL_POLICY_INVALID", 409,
        "商标导入 Connection 必须允许租户共享凭证回退"
      );
    }
    if (!input.auth) {
      throw new ToolExecutionServiceError("AUTHENTICATION_REQUIRED", 409, "商标仓库连接尚未配置有效凭证");
    }
    if (input.connection.authType !== "custom" || !input.auth.headers.token) {
      throw new ToolExecutionServiceError(
        "TRADEMARK_CONNECTION_AUTH_TYPE_INVALID", 409,
        "商标仓库 Connection 必须使用 custom 认证并配置 token Header"
      );
    }
    if (input.credentialMetadata?.scope !== "tenant_shared") {
      throw new ToolExecutionServiceError(
        "TRADEMARK_CREDENTIAL_SCOPE_UNSUPPORTED", 409,
        "商标导入当前要求租户共享业务凭证；逐用户凭证需先配置可信的上游用户映射"
      );
    }
    const fileId = input.arguments.fileId;
    const rawImportType = input.arguments.importType;
    if (typeof fileId !== "string" || typeof rawImportType !== "string") {
      throw new ToolExecutionServiceError("TOOL_ARGUMENTS_INVALID", 400, "商标导入文件或导入类型不合法");
    }
    const importType = rawImportType.trim();
    if (!importType || importType.length > 100) {
      throw new ToolExecutionServiceError("TOOL_ARGUMENTS_INVALID", 400, "商标导入文件或导入类型不合法");
    }

    let uploaded: Awaited<ReturnType<FileService["readForContext"]>>;
    try {
      uploaded = await (await this.resolveFiles()).readForContext(input.context, fileId, MAX_TRADEMARK_FILE_BYTES);
    } catch (error) {
      if (error instanceof DomainError) {
        throw new ToolExecutionServiceError("TENANT_CONTEXT_INVALID", 401, "可信租户上下文已失效");
      }
      if (error instanceof TenantAccessError) {
        const message = error.code === "FILE_TOO_LARGE"
          ? "商标导入文件超过 9 MB 限制"
          : "商标导入文件不可用或当前用户无权访问";
        throw new ToolExecutionServiceError(error.code, error.status, message);
      }
      throw new ToolExecutionServiceError("FILE_READ_FAILED", 502, "无法安全读取商标导入文件");
    }
    if (uploaded.file.sizeBytes > MAX_TRADEMARK_FILE_BYTES) {
      throw new ToolExecutionServiceError("FILE_TOO_LARGE", 413, "商标导入文件超过 Adapter 请求大小限制");
    }

    const idempotencyKey = createHash("sha256")
      .update([
        input.context.tenantId,
        input.connection.id,
        input.plan.versionId ?? input.plan.pathTemplate,
        input.plan.pathTemplate,
        fileId,
        importType
      ].join("\\0"))
      .digest("hex");

    try {
      const result = await this.adapter.importExcel({
        context: input.context,
        baseUrl: input.connection.baseUrl,
        path: input.plan.pathTemplate,
        fileName: uploaded.file.originalName,
        bytes: uploaded.bytes,
        importType,
        idempotencyKey,
        userId: config.upstreamUserId,
        agencyId: config.agencyId,
        ...(config.agencyName ? { agencyName: config.agencyName } : {}),
        ...(config.fileField ? { fileField: config.fileField } : {}),
        ...(config.typeField ? { typeField: config.typeField } : {}),
        timeoutMs: Math.min(input.plan.timeoutMs ?? input.connection.timeoutMs, input.connection.timeoutMs, 60_000),
        maxRequestBytes: 10_485_760,
        propagationHeaders: getPropagationHeaders(),
        auth: input.auth
      });
      return {
        output: `商标仓库导入请求成功（HTTP ${result.status}）。\n${safeOutput(result.body, input.plan.responseMapping.sensitiveFields)}`,
        isError: false
      };
    } catch (error) {
      if (error instanceof ToolExecutionServiceError) throw error;
      if (error instanceof TrademarkAdapterError) {
        const status = error.code === "INVALID_INPUT" ? 400
          : error.code === "UPSTREAM_AUTHENTICATION_REQUIRED" ? 401
          : error.code === "UPSTREAM_AUTHORIZATION_DENIED" ? 403
          : error.code === "UPSTREAM_TIMEOUT" ? 504
          : error.code === "UPSTREAM_REJECTED" ? 422 : 502;
        throw new ToolExecutionServiceError(
          error.code, status, ERROR_MESSAGES[error.code], error.upstreamStatus
        );
      }
      throw new ToolExecutionServiceError("UPSTREAM_ERROR", 502, "商标仓库调用失败");
    }
  }
}
