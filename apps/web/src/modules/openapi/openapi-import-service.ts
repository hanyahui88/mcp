import {
  assertTenantContextActive,
  type Connector,
  type ConnectorResponse,
  type TenantContext
} from "@mcp/core";
import { ConnectorError } from "../../../../../adapters/rest/dist/index.js";
import {
  MAX_DOCUMENT_BYTES,
  OpenApiAdapterError,
  importOpenApi,
  type OpenApiImportOptions,
  type OpenApiImportResult,
  type OpenApiIssue,
  type OpenApiToolDraft
} from "../../../../../adapters/openapi/dist/index.js";
import { validateToolDefinition } from "../tools/registry/tool-registry-contracts";
import {
  OpenApiImportServiceError,
  type OpenApiImportAuthorizer
} from "./openapi-import-contracts";

export { OpenApiImportServiceError } from "./openapi-import-contracts";

const CONNECTOR_ERROR_STATUS: Readonly<Record<string, readonly [string, number]>> = {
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
  UPSTREAM_ERROR: ["OPENAPI_FETCH_FAILED", 502]
};

function fail(code: string, status: number, message: string): never {
  throw new OpenApiImportServiceError(code, status, message);
}

function mapConnectorError(error: unknown): never {
  if (error instanceof ConnectorError) {
    const mapped = CONNECTOR_ERROR_STATUS[error.code] ?? ["OPENAPI_FETCH_FAILED", 502];
    fail(mapped[0], mapped[1], `OpenAPI 文档拉取失败：${mapped[0]}`);
  }
  fail("OPENAPI_FETCH_FAILED", 502, "OpenAPI 文档拉取失败");
}

function mapAdapterError(error: unknown): never {
  if (error instanceof OpenApiAdapterError) {
    const status = error.code === "OPENAPI_DOCUMENT_TOO_LARGE" ? 413 : 400;
    throw new OpenApiImportServiceError(error.code, status, error.message);
  }
  throw new OpenApiImportServiceError("OPENAPI_IMPORT_FAILED", 500, "OpenAPI 导入失败");
}

/** 把解析后的文本分成 origin/path/query，交给 Connector 统一执行 SSRF 校验。 */
function splitDocumentUrl(url: string): {
  baseUrl: string; path: string; query?: Record<string, string | string[]>;
} {
  let parsed: URL;
  try { parsed = new URL(url); } catch { fail("INVALID_OPENAPI_URL", 400, "OpenAPI URL 不合法"); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) {
    fail("INVALID_OPENAPI_URL", 400, "OpenAPI URL 必须是不含凭证和片段的 HTTPS 地址");
  }
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(parsed.searchParams.keys())) {
    const values = parsed.searchParams.getAll(key);
    query[key] = values.length > 1 ? values : (values[0] ?? "");
  }
  return {
    baseUrl: parsed.origin,
    path: parsed.pathname,
    ...(Object.keys(query).length ? { query } : {})
  };
}

/**
 * OpenAPI 3.x 导入应用服务。
 *
 * 只生成 Draft，绝不自动发布；URL 来源必须经 SEC-01 Connector 拉取，
 * 远程 $ref 与超限文档在解析阶段失败。生成的 Draft 再经过 BE-06 的
 * 注册表校验，确保可以直接进入审核流程。
 */
export class OpenApiImportService {
  constructor(
    private readonly connector: Connector,
    private readonly authorizer: OpenApiImportAuthorizer
  ) {}

  /** 在创建异步任务前和 Worker 执行时复核租户连接归属与状态。 */
  async verifyConnection(context: TenantContext, connectionId: string): Promise<void> {
    assertTenantContextActive(context);
    await this.authorizer.assertImportAllowed(context);
    await this.authorizer.verifyConnection(context, connectionId);
  }

  /** 从上传的 JSON/YAML 文本导入。 */
  async importFromText(
    context: TenantContext,
    text: string,
    options: OpenApiImportOptions
  ): Promise<OpenApiImportResult> {
    assertTenantContextActive(context);
    if (Buffer.byteLength(text, "utf8") > MAX_DOCUMENT_BYTES) {
      fail("OPENAPI_DOCUMENT_TOO_LARGE", 413, "OpenAPI 文档超过允许的大小");
    }
    await this.authorizer.assertImportAllowed(context);
    if (options.connectionId) await this.authorizer.verifyConnection(context, options.connectionId);
    let result: OpenApiImportResult;
    try {
      result = importOpenApi(text, options);
    } catch (error) {
      mapAdapterError(error);
    }
    return this.validateDrafts(result);
  }

  /** 从 URL 导入；网络访问只能通过 Connector，禁止直接 fetch。 */
  async importFromUrl(
    context: TenantContext,
    url: string,
    options: OpenApiImportOptions
  ): Promise<OpenApiImportResult> {
    assertTenantContextActive(context);
    await this.authorizer.assertImportAllowed(context);
    const target = splitDocumentUrl(url);
    let response: ConnectorResponse;
    try {
      response = await this.connector.request(context, {
        baseUrl: target.baseUrl,
        path: target.path,
        method: "GET",
        ...(target.query ? { query: target.query } : {}),
        headers: { accept: "application/json, application/yaml, text/yaml, */*" },
        timeoutMs: 15_000,
        maxResponseBytes: MAX_DOCUMENT_BYTES
      });
    } catch (error) {
      mapConnectorError(error);
    }
    if (response.status < 200 || response.status >= 300) {
      fail("OPENAPI_FETCH_FAILED", 502, `OpenAPI 文档拉取返回 HTTP ${response.status}`);
    }
    return this.importFromText(context, Buffer.from(response.body).toString("utf8"), options);
  }

  /** 每个 Draft 必须通过 Registry 校验；失败项转为可定位错误而非静默丢弃。 */
  private validateDrafts(result: OpenApiImportResult): OpenApiImportResult {
    const drafts: OpenApiToolDraft[] = [];
    const errors: OpenApiIssue[] = [...result.errors];
    result.drafts.forEach((draft, index) => {
      try {
        validateToolDefinition(draft);
        drafts.push(draft);
      } catch (error) {
        errors.push({
          pointer: `/drafts/${index}`,
          code: "TOOL_DRAFT_INVALID",
          message: error instanceof Error ? error.message : "生成的 Tool Draft 未通过注册表校验"
        });
      }
    });
    return { ...result, drafts, errors };
  }
}