/**
 * Anthropic Claude Messages API Provider。
 *
 * Claude 使用原生 Messages 协议而非 OpenAI Chat Completions：
 * system 独立传递、工具定义使用 input_schema、工具结果作为 user 消息中的 tool_result block。
 */
import type { ModelProvider, ModelResponse, RuntimeMessage, RuntimeTool } from "../runtime/types.js";

export interface ClaudeProviderConfig {
  apiKey: string;
  model: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxTokens?: number;
}

/** 将 Runtime 消息映射为 Anthropic Messages API 所需的内容块序列。 */
function toAnthropicMessages(messages: RuntimeMessage[]) {
  const output: Array<{ role: "user" | "assistant"; content: unknown }> = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === "system") continue;
    if (message.role === "tool") {
      const blocks: Array<Record<string, unknown>> = [];
      // Anthropic 要求 tool_result 紧跟产生它们的 assistant tool_use，并归入 user 消息。
      while (index < messages.length && messages[index]?.role === "tool") {
        const toolMessage = messages[index]!;
        if (!toolMessage.toolCallId) throw new Error("Claude 工具结果缺少 toolCallId。");
        blocks.push({
          type: "tool_result",
          tool_use_id: toolMessage.toolCallId,
          content: toolMessage.content
        });
        index++;
      }
      index--;
      output.push({ role: "user", content: blocks });
      continue;
    }
    if (message.role === "assistant" && message.toolCalls?.length) {
      const blocks: Array<Record<string, unknown>> = [];
      if (message.content) blocks.push({ type: "text", text: message.content });
      for (const call of message.toolCalls) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments });
      }
      output.push({ role: "assistant", content: blocks });
      continue;
    }
    output.push({ role: message.role === "assistant" ? "assistant" : "user", content: message.content });
  }
  return output;
}

/** Claude 原生 Messages API 适配器；API Key 只经 x-api-key 请求头发送。 */
export class ClaudeProvider implements ModelProvider {
  readonly providerName = "claude";
  private readonly endpoint: URL;

  constructor(private readonly config: ClaudeProviderConfig) {
    if (!config.apiKey.trim()) throw new Error("Anthropic API Key 未配置。");
    if (!config.model.trim()) throw new Error("Claude 模型名称未配置。");
    const base = new URL(config.baseUrl ?? "https://api.anthropic.com");
    if (base.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(base.hostname)) {
      throw new Error("Claude API 地址必须使用 HTTPS（本机回环地址除外）。");
    }
    this.endpoint = new URL("v1/messages", base.href.endsWith("/") ? base : new URL(base.href + "/"));
  }

  /** 发起单轮 Messages 请求，并保留 Claude tool_use/tool_result 的协议语义。 */
  async generate(input: {
    messages: RuntimeMessage[];
    tools: RuntimeTool[];
    signal?: AbortSignal;
  }): Promise<ModelResponse> {
    input.signal?.throwIfAborted();
    const system = input.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
    const body: Record<string, unknown> = {
      model: this.config.model,
      max_tokens: this.config.maxTokens ?? 4096,
      messages: toAnthropicMessages(input.messages),
      ...(system ? { system } : {}),
      ...(input.tools.length ? {
        tools: input.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.inputSchema
        })),
        tool_choice: { type: "auto" }
      } : {})
    };
    const timeout = AbortSignal.timeout(this.config.timeoutMs ?? 90_000);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "x-api-key": this.config.apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        body: JSON.stringify(body),
        signal
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? new Error("Claude 请求已取消或超时。");
      throw new Error(`Claude 网络请求失败：${error instanceof Error ? error.message : "未知网络错误"}`);
    }
    if (!response.ok) {
      throw new Error(`Claude API 请求失败（HTTP ${response.status}）。请检查 API Key、模型名称和额度。`);
    }

    const payload = await response.json() as {
      stop_reason?: string;
      content?: Array<Record<string, unknown>>;
    };
    if (!Array.isArray(payload.content)) throw new Error("Claude API 响应缺少 content 数组。");
    const text = payload.content
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text as string)
      .join("\n");
    const toolCalls = payload.content
      .filter((block) => block.type === "tool_use")
      .map((block) => {
        if (typeof block.id !== "string" || typeof block.name !== "string" ||
            !block.input || typeof block.input !== "object" || Array.isArray(block.input)) {
          throw new Error("Claude 返回了格式无效的 tool_use。");
        }
        return {
          id: block.id,
          name: block.name,
          arguments: block.input as Record<string, unknown>
        };
      });
    if (toolCalls.length || payload.stop_reason === "tool_use") {
      return { content: text, toolCalls, finishReason: "tool_calls" };
    }
    if (payload.stop_reason !== "end_turn" && payload.stop_reason !== "max_tokens") {
      throw new Error(`Claude 未正常结束响应（stop_reason=${payload.stop_reason ?? "unknown"}）。`);
    }
    return { content: text, finishReason: "stop" };
  }
}
