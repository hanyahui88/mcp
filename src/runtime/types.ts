/**
 * 模型无关 Runtime 的公共类型定义。
 *
 * 本文件只描述模型消息、工具调用和适配器契约，不依赖任何一家模型厂商，
 * 使 Qwen、DeepSeek 及其他兼容 API 可以通过独立 Provider Adapter 接入。
 */

/** 模型对话消息；toolCallId 与 toolCalls 用于维持标准工具调用配对关系。 */
export interface RuntimeMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolCalls?: RuntimeToolCall[];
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

/** Provider 适配器契约；供应商差异只能存在于具体 Adapter 内部。 */
export interface ModelProvider {
  readonly providerName: string;
  generate(input: {
    messages: RuntimeMessage[];
    tools: RuntimeTool[];
    signal?: AbortSignal;
  }): Promise<ModelResponse>;
}

/** MCP 工具执行器；必须通过 MCP Client 保留服务端认证、授权和确认边界。 */
export interface ToolExecutor {
  execute(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string>;
}

/** Agent 单次运行的输入。 */
export interface AgentRunInput {
  systemPrompt: string;
  userMessage: string;
  tools: RuntimeTool[];
  maxToolRounds?: number;
  signal?: AbortSignal;
}

/** Agent 单次运行的输出；消息轨迹不得包含凭证或文件正文。 */
export interface AgentRunResult {
  answer: string;
  messages: RuntimeMessage[];
  toolCalls: number;
}
