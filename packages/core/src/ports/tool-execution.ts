import type { TenantContext } from "../tenant-context.js";

/** 模型/调用方可提交的工具业务参数；身份、连接和凭证信息不属于该结构。 */
export interface ToolExecutionCommand {
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly idempotencyKey?: string;
  /**
   * 服务端签发的确认记录引用，用于满足高风险工具的确认策略。
   * 模型参数不能自行批准；执行服务必须通过 ConfirmationVerifier 校验该引用。
   */
  readonly confirmationId?: string;
}

/** 统一工具执行结果；具体 MCP/HTTP 表达由入口适配器转换。 */
export interface ToolExecutionResult {
  readonly output: unknown;
  readonly isError?: boolean;
}

/**
 * 统一工具执行应用服务契约。
 *
 * MCP Server、Web Runtime 和 Worker 只能通过可信服务端构造的 TenantContext
 * 调用此接口。实现必须自行执行授权、已发布版本校验、参数校验、凭证解析、
 * 确认策略、Connector 调用、审计和用量记录。Core 只定义端口；应用实现位于
 * apps/web/src/modules/tools/execution，任何入口不得自行实现另一套执行逻辑。
 */
export interface ToolExecutionService {
  execute(
    context: TenantContext,
    command: ToolExecutionCommand
  ): Promise<ToolExecutionResult>;
}
