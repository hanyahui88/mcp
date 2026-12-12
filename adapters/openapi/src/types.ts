/** OpenAPI 导入适配器的中性契约；不依赖 Web、数据库或 Tool Registry。 */
export type OpenApiHttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface OpenApiImportOptions {
  /** 租户 Tool 命名空间；必须符合 Registry 的 namespace 规则。 */
  readonly namespace: string;
  /** 可选连接绑定；导入器不自动创建或发布 Tool。 */
  readonly connectionId?: string | null;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  /** 只导入指定 operationId 或 "METHOD /path"。 */
  readonly includeOperations?: readonly string[];
  /** 排除带指定 tag 的操作。 */
  readonly excludeTags?: readonly string[];
}

export interface OpenApiCandidate {
  readonly operationId: string;
  readonly method: OpenApiHttpMethod;
  readonly path: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly riskLevel: "low" | "medium" | "high";
  readonly supported: boolean;
  readonly unsupportedReason?: string;
}

/** 生成结果与 BE-06 ToolDefinitionInput 字段对齐；由 Web 层再做一次 Registry 校验。 */
export interface OpenApiToolDraft {
  readonly namespace: string;
  readonly internalName: string;
  readonly externalName: string;
  readonly description: string;
  readonly riskLevel: "low" | "medium" | "high";
  readonly connectionId: string | null;
  readonly inputSchema: Record<string, unknown>;
  readonly executionConfig: Record<string, unknown>;
  readonly responseMapping: null;
  readonly confirmationPolicy: { required: boolean };
  readonly idempotencyPolicy: { enabled: boolean };
}

export interface OpenApiIssue {
  readonly pointer: string;
  readonly code: string;
  readonly message: string;
}

export interface OpenApiImportResult {
  readonly title: string;
  readonly version: string;
  readonly candidates: readonly OpenApiCandidate[];
  readonly drafts: readonly OpenApiToolDraft[];
  readonly errors: readonly OpenApiIssue[];
}

/** 适配器错误带稳定错误码和 JSON Pointer，便于定位和重试。 */
export class OpenApiAdapterError extends Error {
  constructor(readonly code: string, message: string, readonly pointer = "") {
    super(message);
    this.name = "OpenApiAdapterError";
  }
}