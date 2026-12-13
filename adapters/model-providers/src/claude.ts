/**
 * Anthropic Claude Messages API Provider。
 *
 * Claude 使用原生 Messages 协议而非 OpenAI Chat Completions：
 * system 独立传递、工具定义使用 input_schema、工具结果作为 user 消息中的 tool_result block。
 */
import type { ModelProvider, ModelResponse, RuntimeMessage, RuntimeTool, ModelStreamEvent } from "./types.js";
import { assertPublicModelEndpoint } from "./endpoint-policy.js";

function hasApiKey(value: string | Buffer): boolean {
  return typeof value === "string"
    ? value.trim().length > 0
    : value.length > 0 && value.some((byte) => byte !== 0);
}

function apiKeyValue(value: string | Buffer): string {
  if (!hasApiKey(value)) throw new Error("Provider credential scope has ended.");
  return typeof value === "string" ? value : value.toString("utf8");
}

export interface ClaudeProviderConfig {
  /** Buffer is retained by reference and zeroized by the credential owner after the scoped call. */
  apiKey: string | Buffer;
  model: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxTokens?: number;
  /** 可由调用方注入端点检查；默认执行 SEC-01 公网地址守卫。 */
  endpointPolicy?: (endpoint: string | URL) => Promise<void>;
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
    if (!hasApiKey(config.apiKey)) throw new Error("Anthropic API Key 未配置。");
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
    await (this.config.endpointPolicy ?? assertPublicModelEndpoint)(this.endpoint);
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "x-api-key": apiKeyValue(this.config.apiKey),
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        body: JSON.stringify(body),
        signal,
        redirect: "error"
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

  /**
   * Anthropic Messages SSE 流式接口。
   * 只向 UI 输出 text_delta；thinking_delta 不会暴露，tool_use 的 partial_json
   * 必须在 content_block_stop 后完整拼接并校验，才交给 Agent 执行。
   */
  async stream(input: {
    messages: RuntimeMessage[];
    tools: RuntimeTool[];
    signal?: AbortSignal;
    onEvent: (event: ModelStreamEvent) => void;
  }): Promise<ModelResponse> {
    input.signal?.throwIfAborted();
    const system = input.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
    const body: Record<string, unknown> = {
      model: this.config.model,
      max_tokens: this.config.maxTokens ?? 4096,
      stream: true,
      messages: toAnthropicMessages(input.messages),
      ...(system ? { system } : {}),
      ...(input.tools.length ? {
        tools: input.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })),
        tool_choice: { type: "auto" }
      } : {})
    };
    const timeout = AbortSignal.timeout(this.config.timeoutMs ?? 90_000);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    await (this.config.endpointPolicy ?? assertPublicModelEndpoint)(this.endpoint);
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: {
        "x-api-key": apiKeyValue(this.config.apiKey),
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
        "accept": "text/event-stream"
      },
      body: JSON.stringify(body),
      signal,
      redirect: "error"
    });
    if (!response.ok) throw new Error(`Claude API 请求失败（HTTP ${response.status}）。请检查 API Key、模型名称和额度。`);
    if (!response.body) throw new Error("Claude API 未返回可读取的 SSE 流。");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let stopReason = "";
    const tools = new Map<number, { id: string; name: string; partialJson: string }>();
    const consume = (eventName: string, data: string) => {
      if (!data) return;
      let payload: any;
      try { payload = JSON.parse(data); } catch { throw new Error("Claude SSE 返回了无效 JSON 数据帧。"); }
      if (eventName === "content_block_start" && payload.content_block?.type === "tool_use") {
        tools.set(payload.index, {
          id: payload.content_block.id,
          name: payload.content_block.name,
          partialJson: ""
        });
      }
      if (eventName === "content_block_delta") {
        const delta = payload.delta ?? {};
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          content += delta.text;
          input.onEvent({ type: "text_delta", delta: delta.text });
        }
        if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const tool = tools.get(payload.index);
          if (tool) tool.partialJson += delta.partial_json;
        }
      }
      if (eventName === "message_delta" && typeof payload.delta?.stop_reason === "string") {
        stopReason = payload.delta.stop_reason;
      }
    };

    try {
      while (true) {
        signal.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          let eventName = "";
          let data = "";
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          consume(eventName, data);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const toolCalls = [...tools.values()].map((tool) => {
      let args: unknown;
      try { args = JSON.parse(tool.partialJson || "{}"); } catch { throw new Error(`Claude 流式工具参数不是有效 JSON：${tool.name}`); }
      if (!tool.id || !tool.name || !args || typeof args !== "object" || Array.isArray(args)) {
        throw new Error("Claude 流式工具调用缺少 ID、名称或对象参数。");
      }
      return { id: tool.id, name: tool.name, arguments: args as Record<string, unknown> };
    });
    if (toolCalls.length || stopReason === "tool_use") {
      return { content, toolCalls, finishReason: "tool_calls" };
    }
    if (stopReason !== "end_turn" && stopReason !== "max_tokens") {
      throw new Error(`Claude 流式响应未正常结束（stop_reason=${stopReason || "unknown"}）。`);
    }
    return { content, finishReason: "stop" };
  }

}
