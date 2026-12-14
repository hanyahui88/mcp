import {
  DomainError,
  assertTenantContextActive,
  type TenantContext,
  type ToolExecutionCommand as ToolExecutionCommandPort,
  type ToolExecutionResult,
  type ToolExecutionService as ToolExecutionServicePort
} from "@mcp/core";
import { ToolExecutionCommandSchema } from "@mcp/contracts";
import { CredentialResolutionError } from "../../credentials/credential-resolver";
import type {
  ConfirmationStatus,
  ExecutableConnection,
  ExecutableTool,
  ToolExecutionAuditEvent,
  ToolExecutionAuditWriter,
  ToolExecutionAuthorizer,
  ToolExecutionCandidate,
  ToolExecutionCatalog,
  ToolExecutionEngine,
  ToolExecutionOutcome,
  ToolConfirmationIssuer,
  ToolConfirmationVerifier,
  ToolCredentialResolver
} from "./execution-types";
import { ToolExecutionServiceError } from "./tool-execution-errors";
import { createExecutionPlan } from "./rest-request-builder";
import { parseToolReference } from "./tool-naming";
import { validateToolArguments } from "./tool-argument-validator";

export interface ToolExecutionServiceOptions {
  readonly authorizer: ToolExecutionAuthorizer;
  readonly catalog: ToolExecutionCatalog;
  readonly credentials: ToolCredentialResolver;
  readonly engine: ToolExecutionEngine;
  readonly confirmation: ToolConfirmationVerifier;
  readonly confirmationIssuer?: ToolConfirmationIssuer;
  readonly audit: ToolExecutionAuditWriter;
  /** 审计写入失败时的告警回调；默认写结构化错误日志，不回显业务参数。 */
  readonly onAuditError?: (error: unknown) => void;
}

/** 执行过程中的可审计状态；仅保存标识符，不保存业务参数值。 */
interface AuditState {
  toolId: string | null;
  toolVersion: number | null;
  toolName: string;
  confirmationStatus: ConfirmationStatus;
}

/** 审计写入失败时的默认告警；只记录错误类型，避免泄漏业务内容。 */
function defaultOnAuditError(error: unknown): void {
  console.error("[tool-execution] 审计写入失败", {
    errorName: error instanceof Error ? error.name : "unknown"
  });
}

/** 在应用边界校验命令结构，并拒绝模型夹带身份/连接/凭证字段。 */
function parseCommand(command: unknown): ToolExecutionCommandPort {
  const parsed = ToolExecutionCommandSchema.safeParse(command);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const location = issue?.path.length ? issue.path.join(".") : "command";
    throw new ToolExecutionServiceError("VALIDATION_FAILED", 400,
      `工具执行请求不合法（${location}：${issue?.message ?? "格式错误"}）`);
  }
  return parsed.data;
}

/** 断言候选存在，供后续函数获得非空类型收窄。 */
function ensureCandidate(candidate: ToolExecutionCandidate | null): asserts candidate is ToolExecutionCandidate {
  if (!candidate) {
    throw new ToolExecutionServiceError("TOOL_NOT_FOUND", 404, "工具不存在或当前租户不可见");
  }
}

/** 不存在、Draft 和未发布统一返回 NOT_FOUND，避免向调用方泄漏 Draft。 */
function requireExecutable(candidate: ToolExecutionCandidate): ExecutableTool {
  if (candidate.status === "disabled" || candidate.status === "deprecated") {
    throw new ToolExecutionServiceError("TOOL_DISABLED", 409, "工具已禁用或弃用");
  }
  if (candidate.status !== "published" || !candidate.version) {
    // Draft 和未发布版本不向调用方暴露存在性。
    throw new ToolExecutionServiceError("TOOL_NOT_FOUND", 404, "工具不存在或当前租户不可见");
  }
  return {
    toolId: candidate.toolId,
    namespace: candidate.namespace,
    externalName: candidate.externalName,
    description: candidate.description,
    riskLevel: candidate.riskLevel,
    status: candidate.status,
    connectionId: candidate.connectionId,
    ...candidate.version
  };
}

/** 执行前再次确认连接存在且启用，防止配置被并发停用后继续出网。 */
function requireConnection(candidate: ToolExecutionCandidate): ExecutableConnection {
  if (!candidate.connectionId) {
    throw new ToolExecutionServiceError("TOOL_NOT_EXECUTABLE", 409, "工具未绑定可执行连接");
  }
  if (!candidate.connection) {
    throw new ToolExecutionServiceError("CONNECTION_NOT_FOUND", 404, "工具绑定的连接不存在");
  }
  if (candidate.connection.status !== "active") {
    throw new ToolExecutionServiceError("CONNECTION_DISABLED", 409, "工具绑定的连接已停用");
  }
  return candidate.connection;
}

/** 统一映射凭证、租户上下文和未知异常；未知异常不向上游泄漏内部细节。 */
function mapExecutionError(error: unknown): ToolExecutionServiceError {
  if (error instanceof ToolExecutionServiceError) return error;
  if (error instanceof CredentialResolutionError) {
    return new ToolExecutionServiceError(error.code, 409, `凭证不可用（${error.code}）`);
  }
  if (error instanceof DomainError) {
    return new ToolExecutionServiceError("TENANT_CONTEXT_INVALID", 401, "可信租户上下文已失效");
  }
  return new ToolExecutionServiceError("INTERNAL_ERROR", 500, "工具执行发生内部错误");
}

/** 授权/确认类失败记为 denied，其余执行失败记为 failure。 */
function outcomeFor(error: ToolExecutionServiceError): ToolExecutionOutcome {
  return ["TENANT_MEMBERSHIP_REQUIRED", "TENANT_CONTEXT_INVALID", "AUTHORIZATION_DENIED",
    "CONFIRMATION_REQUIRED", "AUTHENTICATION_REQUIRED", "UPSTREAM_AUTHENTICATION_REQUIRED",
    "UPSTREAM_AUTHORIZATION_DENIED", "TRADEMARK_CREDENTIAL_SCOPE_UNSUPPORTED"].includes(error.code)
    ? "denied"
    : "failure";
}

/** 组装白名单审计事件；不包含业务参数、凭证或上游正文。 */
function buildAuditEvent(
  context: TenantContext,
  state: AuditState,
  outcome: ToolExecutionOutcome,
  startedAt: number,
  error?: ToolExecutionServiceError
): ToolExecutionAuditEvent {
  return {
    context,
    toolId: state.toolId,
    toolVersion: state.toolVersion,
    toolName: state.toolName,
    outcome,
    durationMs: Date.now() - startedAt,
    confirmationStatus: state.confirmationStatus,
    ...(error ? { errorCode: error.code } : {}),
    ...(error?.upstreamStatus !== undefined ? { upstreamStatus: error.upstreamStatus } : {})
  };
}

/**
 * 统一工具执行应用服务。
 *
 * MCP Server、Web Runtime 和 Worker 都必须通过该服务执行工具。执行顺序：
 * 上下文有效期 → 成员/租户复核 → 已发布版本与可见范围 → 参数 Schema →
 * 确认策略 → 连接状态 → 凭证解析 → Connector 调用 → 脱敏结果 → 审计。
 * 模型仅能提交工具名和业务参数，不能指定身份、连接、Base URL 或认证 Header。
 */
export class ToolExecutionService implements ToolExecutionServicePort {
  private readonly onAuditError: (error: unknown) => void;

  constructor(private readonly options: ToolExecutionServiceOptions) {
    this.onAuditError = options.onAuditError ?? defaultOnAuditError;
  }

  async execute(context: TenantContext, input: ToolExecutionCommandPort): Promise<ToolExecutionResult> {
    const startedAt = Date.now();
    const state: AuditState = { toolId: null, toolVersion: null, toolName: "", confirmationStatus: "not_required" };
    try {
      assertTenantContextActive(context);
      const command = parseCommand(input);
      state.toolName = command.toolName;
      await this.options.authorizer.assertExecutionAllowed(context);
      const reference = parseToolReference(command.toolName);
      const candidate = await this.options.catalog.loadTarget(context, reference.namespace, reference.externalName);
      ensureCandidate(candidate);
      const tool = requireExecutable(candidate);
      state.toolId = tool.toolId;
      state.toolVersion = tool.version;
      validateToolArguments(tool.inputSchema, command.arguments);
      const plan = createExecutionPlan(tool);
      if (plan.confirmationRequired) {
        state.confirmationStatus = "missing";
        await this.checkConfirmation(context, tool, command);
        state.confirmationStatus = "satisfied";
      }
      const connection = requireConnection(candidate);
      const result = await this.executeTool(context, connection, plan, command);
      await this.writeAudit(buildAuditEvent(context, state, "success", startedAt));
      return result;
    } catch (error) {
      const mapped = mapExecutionError(error);
      await this.writeAudit(buildAuditEvent(context, state, outcomeFor(mapped), startedAt, mapped));
      throw mapped;
    }
  }

  /** 验证当前成员、已发布工具版本和参数后签发短时一次性确认凭证。 */
  async requestConfirmation(
    context: TenantContext,
    input: { toolName: string; arguments: Record<string, unknown> }
  ): Promise<{ confirmationId: string; expiresAt: Date }> {
    assertTenantContextActive(context);
    const command = parseCommand(input);
    await this.options.authorizer.assertExecutionAllowed(context);
    const reference = parseToolReference(command.toolName);
    const candidate = await this.options.catalog.loadTarget(context, reference.namespace, reference.externalName);
    ensureCandidate(candidate);
    const tool = requireExecutable(candidate);
    validateToolArguments(tool.inputSchema, command.arguments);
    const plan = createExecutionPlan(tool);
    if (!plan.confirmationRequired) {
      throw new ToolExecutionServiceError("CONFIRMATION_NOT_REQUIRED", 409, "该工具不需要高风险确认");
    }
    requireConnection(candidate);
    if (!this.options.confirmationIssuer) {
      throw new ToolExecutionServiceError("CONFIRMATION_UNAVAILABLE", 503, "服务端确认能力当前不可用");
    }
    return this.options.confirmationIssuer.issue({
      context,
      toolId: tool.toolId,
      versionId: tool.versionId,
      toolName: `${tool.namespace}.${tool.externalName}`,
      arguments: command.arguments
    });
  }

  /** 验证服务端确认记录；缺失或无效时抛出 CONFIRMATION_REQUIRED。 */
  private async checkConfirmation(
    context: TenantContext,
    tool: ExecutableTool,
    command: ToolExecutionCommandPort
  ): Promise<void> {
    const verified = await this.options.confirmation.verify({
      context,
      toolId: tool.toolId,
      versionId: tool.versionId,
      toolName: `${tool.namespace}.${tool.externalName}`,
      arguments: command.arguments,
      ...(command.confirmationId !== undefined ? { confirmationId: command.confirmationId } : {})
    });
    if (!verified) {
      throw new ToolExecutionServiceError("CONFIRMATION_REQUIRED", 409,
        "该工具风险等级较高，缺少有效的用户确认记录");
    }
  }

  private executeTool(
    context: TenantContext,
    connection: ExecutableConnection,
    plan: ReturnType<typeof createExecutionPlan>,
    command: ToolExecutionCommandPort
  ): Promise<ToolExecutionResult> {
    const execution = {
      context,
      plan,
      connection,
      arguments: command.arguments,
      ...(plan.idempotencyEnabled
        ? { idempotencyKey: command.idempotencyKey ?? context.requestId }
        : command.idempotencyKey !== undefined ? { idempotencyKey: command.idempotencyKey } : {})
    };
    if (connection.authType === "none") return this.options.engine.execute(execution);
    return this.options.credentials.withResolvedCredentialForContext(
      context, connection.id, connection.authType,
      (auth, metadata) => this.options.engine.execute({ ...execution, auth, credentialMetadata: metadata })
    );
  }

  /**
   * 审计写入失败不回滚已经发生的上游副作用，也不把成功执行误报为失败；
   * 错误通过告警回调暴露，保证可观测而不是静默吞掉。
   */
  private async writeAudit(event: ToolExecutionAuditEvent): Promise<void> {
    try {
      await this.options.audit.write(event);
    } catch (error) {
      this.onAuditError(error);
    }
  }
}