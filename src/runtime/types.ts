/**
 * 模型无关 Runtime 的公共类型定义。
 *
 * 本文件只描述模型消息、工具调用和适配器契约，不依赖任何一家模型厂商，
 * 使 Qwen、DeepSeek、Claude 及兼容 API 可以通过独立 Provider Adapter 接入。
 */

/** 模型对话中可传递的文本消息。 */
export interface RuntimeMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
}

/** 模型可请求调用的工具定义。 */
export interface RuntimeTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** 模型返回的工具调用请求。 */
export interface RuntimeToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** 模型的一轮响应；工具调用和最终文本二者至少提供其一。 */
export interface ModelResponse {
  content?: string;
  toolCalls?: RuntimeToolCall[];
  finishReason: "stop" | "tool_calls";
}

/**
 * 模型供应商适配器契约。
 *
 * Adapter 负责把通用消息/工具转换成具体厂商 API 格式；
 * Runtime 不应包含 Qwen、DeepSeek 等供应商专有字段。
 */
export interface ModelProvider {
  readonly providerName: string;
  generate(input: {
    messages: RuntimeMessage[];
    tools: RuntimeTool[];
    signal?: AbortSignal;
  }): Promise<ModelResponse>;
}

/** MCP 工具执行器契约；实际实现应通过 MCP Client 调用服务端工具。 */
export interface ToolExecutor {
  execute(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string>;
}

/** Agent 单次运行的输入。 */
export interface AgentRunInput {
  systemPrompt: string;
  userMessage: string;
  tools: RuntimeTool[];
  maxToolRounds?: number;
  signal?: AbortSignal;
}

/** Agent 单次运行的输出。 */
export interface AgentRunResult {
  answer: string;
  messages: RuntimeMessage[];
  toolCalls: number;
}
