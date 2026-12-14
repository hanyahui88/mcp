import type {
  ConnectorAuthContext,
  ConnectorHttpMethod,
  TenantContext,
  ToolExecutionResult
} from "@mcp/core";

/** 已发布 Tool Version 的可执行快照；全部字段来自数据库不可变版本记录。 */
export interface ExecutableTool {
  readonly toolId: string;
  readonly versionId: string;
  readonly version: number;
  readonly namespace: string;
  readonly externalName: string;
  readonly description: string;
  readonly riskLevel: "low" | "medium" | "high";
  readonly status: string;
  readonly connectionId: string | null;
  readonly inputSchema: Record<string, unknown>;
  readonly executionConfig: Record<string, unknown>;
  readonly responseMapping: Record<string, unknown> | null;
  readonly confirmationPolicy: Record<string, unknown>;
  readonly idempotencyPolicy: Record<string, unknown>;
}

/** 可信 Connection 快照；Base URL 和认证类型只能来自该记录。 */
export interface ExecutableConnection {
  readonly id: string;
  readonly baseUrl: string;
  readonly authType: string;
  readonly fallbackPolicy: string;
  readonly timeoutMs: number;
  readonly status: string;
}

export interface ToolVersionSnapshot {
  readonly versionId: string;
  readonly version: number;
  readonly inputSchema: Record<string, unknown>;
  readonly executionConfig: Record<string, unknown>;
  readonly responseMapping: Record<string, unknown> | null;
  readonly confirmationPolicy: Record<string, unknown>;
  readonly idempotencyPolicy: Record<string, unknown>;
}

/**
 * 数据库可见的 Tool 候选；version 为空表示当前没有有效发布。
 * 服务层据此区分不存在、已禁用和未发布，避免向调用方泄漏 Draft。
 */
export interface ToolExecutionCandidate {
  readonly toolId: string;
  readonly namespace: string;
  readonly externalName: string;
  readonly description: string;
  readonly riskLevel: "low" | "medium" | "high";
  readonly status: string;
  readonly connectionId: string | null;
  readonly version: ToolVersionSnapshot | null;
  readonly connection: ExecutableConnection | null;
}

/** 读取当前租户可见的 Tool 及其 Connection；实现必须使用可信 TenantContext。 */
export interface ToolExecutionCatalog {
  loadTarget(
    context: TenantContext,
    namespace: string,
    externalName: string
  ): Promise<ToolExecutionCandidate | null>;
}

/** 每次执行前重新校验成员和租户状态，不能复用构造 TenantContext 时的快照。 */
export interface ToolExecutionAuthorizer {
  assertExecutionAllowed(context: TenantContext): Promise<void>;
}

export interface CredentialResolutionMetadata {
  readonly credentialId: string;
  readonly scope: string;
}

/**
 * 凭证解析只在回调期间暴露可信认证 Header；明文不进入 Tool 参数或返回结果。
 * 个人凭证失效时实现必须 fail-closed，不得回退共享凭证。
 */
export interface ToolCredentialResolver {
  withResolvedCredentialForContext<T>(
    context: TenantContext,
    connectionId: string,
    authType: string,
    callback: (auth: ConnectorAuthContext, metadata: CredentialResolutionMetadata) => Promise<T>
  ): Promise<T>;
}

export interface ToolConfirmationRequest {
  readonly context: TenantContext;
  readonly toolId: string;
  readonly versionId: string;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly confirmationId?: string;
}

/** 默认实现必须拒绝无确认交互能力的入口；只有服务端确认记录可返回 true。 */
export interface ToolConfirmationVerifier {
  verify(request: ToolConfirmationRequest): Promise<boolean>;
}

/** 只有服务端在验证工具、参数和用户授权后才能签发一次性确认凭证。 */
export interface ToolConfirmationIssuer {
  issue(request: Omit<ToolConfirmationRequest, "confirmationId">): Promise<{
    confirmationId: string;
    expiresAt: Date;
  }>;
}

export type ToolExecutionOutcome = "success" | "denied" | "failure";
export type ConfirmationStatus = "not_required" | "satisfied" | "missing";

export interface ToolExecutionAuditEvent {
  readonly context: TenantContext;
  readonly toolId: string | null;
  readonly toolVersion: number | null;
  readonly toolName: string;
  readonly outcome: ToolExecutionOutcome;
  readonly errorCode?: string;
  readonly upstreamStatus?: number;
  readonly durationMs: number;
  readonly confirmationStatus: ConfirmationStatus;
}

export interface ToolExecutionAuditWriter {
  /** 只接收白名单元数据；实现不得写入业务参数、凭证或上游正文。 */
  write(event: ToolExecutionAuditEvent): Promise<void>;
}

export type ResponseBodyFormat = "auto" | "json" | "text";

export interface ResponseMapping {
  readonly bodyFormat: ResponseBodyFormat;
  /** 从解析后的响应中提取字段的字段路径；null 表示返回完整响应。 */
  readonly path: readonly string[] | null;
  /** 额外脱敏字段名；默认脱敏规则始终生效。 */
  readonly sensitiveFields: readonly string[];
}

export interface TrademarkExecutionConfig {
  readonly agencyId: string;
  readonly upstreamUserId: string;
  readonly agencyName?: string;
  readonly fileField?: string;
  readonly typeField?: string;
}

export interface RestExecutionPlan {
  readonly versionId?: string;
  readonly adapter: "rest" | "trademark_import";
  readonly trademark?: TrademarkExecutionConfig;
  readonly method: ConnectorHttpMethod;
  readonly pathTemplate: string;
  readonly contentType: "application/json" | "application/x-www-form-urlencoded";
  readonly confirmationRequired: boolean;
  readonly idempotencyEnabled: boolean;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly responseMapping: ResponseMapping;
}

export interface RestToolExecutionInput {
  readonly context: TenantContext;
  readonly plan: RestExecutionPlan;
  readonly connection: ExecutableConnection;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly idempotencyKey?: string;
  readonly auth?: ConnectorAuthContext;
  readonly credentialMetadata?: CredentialResolutionMetadata;
}

export interface ToolExecutionEngine {
  execute(input: RestToolExecutionInput): Promise<ToolExecutionResult>;
}