/**
 * Tool 执行应用服务错误。
 *
 * 错误同时携带稳定错误码和 HTTP 状态，便于 MCP/Runtime/HTTP 入口安全映射；
 * message 只描述参数位置与规则，不得包含业务参数值、凭证、上游正文或堆栈。
 */
export class ToolExecutionServiceError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly upstreamStatus?: number
  ) {
    super(message);
    this.name = "ToolExecutionServiceError";
  }
}

/** 构造参数错误；调用方只提供安全的位置说明，不拼接参数值。 */
export function invalidArguments(message: string): ToolExecutionServiceError {
  return new ToolExecutionServiceError("TOOL_ARGUMENTS_INVALID", 400, message);
}

/** 构造执行配置错误；配置问题在调用 Connector 前暴露。 */
export function invalidExecutionConfig(message: string): ToolExecutionServiceError {
  return new ToolExecutionServiceError("TOOL_EXECUTION_CONFIG_INVALID", 400, message);
}