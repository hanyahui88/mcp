import type { TenantContext } from "../tenant-context.js";

/** 模型/调用方可提交的工具业务参数；身份、连接和凭证信息不属于该结构。 */
export interface ToolExecutionCommand {
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly idempotencyKey?: string;
  /** 由可信确认流程签发；普通 boolean 确认不构成授权。 */
  readonly confirmationToken?: string;
}

/** 统一工具执行结果；具体 MCP/HTTP 表达由入口适配器转换。 */
export interface ToolExecutionResult {
  readonly output: unknown;
  readonly isError?: boolean;
}

/** 确认 Token 必须绑定用户、租户、工具版本和参数摘要，并由实现保证一次性消费。 */
export interface ToolExecutionConfirmationPort {
  verifyAndConsume(input: {
    context: TenantContext;
    confirmationToken: string;
    toolId: string;
    toolVersionId: string;
    argumentsHash: string;
  }): Promise<boolean>;
}

/**
 * 统一工具执行应用服务契约。
 * MCP Server、Web Runtime 和 Worker 只能通过可信服务端构造的 TenantContext 调用。
 */
export interface ToolExecutionService {
  execute(context: TenantContext, command: ToolExecutionCommand, options?: { signal?: AbortSignal }): Promise<ToolExecutionResult>;
}
