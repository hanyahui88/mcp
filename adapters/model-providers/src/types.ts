/**
 * 模型无关 Runtime 的公共类型定义。
 *
 * 统一承载多厂商消息、工具调用、流式增量和取消信号；
 * DeepSeek reasoning_content 仅作为协议续接字段保存，不向用户界面默认展示。
 */

/** 模型对话消息；工具调用与厂商推理续接字段用于保持多轮协议完整。 */
export interface RuntimeMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolCalls?: RuntimeToolCall[];
  /** DeepSeek 思考模式要求在带 tools 的后续轮次原样回传。 */
  reasoningContent?: string;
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

/** 模型流式输出的公开事件；不包含隐藏推理文本。 */
export interface ModelStreamEvent {
  type: "text_delta";
  delta: string;
}

/** 模型的一轮响应。 */
export interface ModelResponse {
  content?: string;
  reasoningContent?: string;
  toolCalls?: RuntimeToolCall[];
  finishReason: "stop" | "tool_calls";
}

/** Provider 适配器契约；stream 为可选能力，旧适配器仍可使用 generate。 */
export interface ModelProvider {
  readonly providerName: string;
  generate(input: {
    messages: RuntimeMessage[];
    tools: RuntimeTool[];
    signal?: AbortSignal;
  }): Promise<ModelResponse>;
  /** 支持流式的 Provider 实现此方法；事件仅向调用方输出最终文本增量。 */
  stream?(input: {
    messages: RuntimeMessage[];
    tools: RuntimeTool[];
    signal?: AbortSignal;
    onEvent: (event: ModelStreamEvent) => void;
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
  /** 文本增量回调；工具调用结果仍由 Agent 完整执行后继续输出。 */
  onStream?: (event: ModelStreamEvent) => void;
}

/** Agent 单次运行的输出；消息轨迹不得包含凭证或文件正文。 */
export interface AgentRunResult {
  answer: string;
  messages: RuntimeMessage[];
  toolCalls: number;
}
