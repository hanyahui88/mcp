/**
 * OpenAI Chat Completions 兼容协议适配器。
 *
 * 用于 Qwen、DeepSeek 及其他兼容服务商。统一支持非流式/流式工具调用；
 * reasoning_content 作为 DeepSeek 思考模式的协议字段保存并在后续轮次回传。
 */
import type { ModelProvider, ModelResponse, RuntimeMessage, RuntimeTool, ModelStreamEvent } from "./types.js";
import { assertPublicModelEndpoint } from "./endpoint-policy.js";

export interface OpenAICompatibleConfig {
  /** Buffer is retained by reference so the credential owner can zeroize it after the scoped callback. */
  apiKey: string | Buffer;
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  /** 可由调用方注入端点检查；默认执行 SEC-01 公网地址守卫。 */
  endpointPolicy?: (endpoint: string | URL) => Promise<void>;
  extraBody?: Record<string, unknown>;
}

type RequestInput = { messages: RuntimeMessage[]; tools: RuntimeTool[]; signal?: AbortSignal };

/** Convert a Buffer only at the HTTP boundary; never retain an immutable key string in the adapter. */
function hasApiKey(value: string | Buffer): boolean {
  return typeof value === "string"
    ? value.trim().length > 0
    : value.length > 0 && value.some((byte) => byte !== 0);
}

function apiKeyValue(value: string | Buffer): string {
  if (!hasApiKey(value)) throw new Error("Provider credential scope has ended.");
  return typeof value === "string" ? value : value.toString("utf8");
}

/** 将 Runtime 消息转换成 Chat Completions 历史，保留 DeepSeek 思考续接字段。 */
function serializeMessages(messages: RuntimeMessage[]) {
  return messages.map((message) => {
    if (message.role === "assistant" && message.toolCalls?.length) {
      return {
        role: "assistant",
        content: message.content || null,
        ...(message.reasoningContent ? { reasoning_content: message.reasoningContent } : {}),
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id, type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.arguments) }
        }))
      };
    }
    if (message.role === "assistant" && message.reasoningContent) {
      return { role: "assistant", content: message.content || null, reasoning_content: message.reasoningContent };
    }
    if (message.role === "tool") {
      if (!message.toolCallId) throw new Error("工具结果消息缺少 toolCallId。");
      return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
    }
    return { role: message.role, content: message.content };
  });
}

/** Chat Completions API 的通用 Provider，负责协议转换和 SSE 增量解析。 */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly providerName: string;
  private readonly endpoint: URL;

  constructor(private readonly config: OpenAICompatibleConfig, providerName = "openai-compatible") {
    if (!hasApiKey(config.apiKey)) throw new Error("模型 API Key 未配置。");
    if (!config.model.trim()) throw new Error("模型名称未配置。");
    const base = new URL(config.baseUrl);
    if (base.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(base.hostname)) {
      throw new Error("模型 API 地址必须使用 HTTPS（本机回环地址除外）。");
    }
    this.endpoint = new URL("chat/completions", config.baseUrl.endsWith("/") ? config.baseUrl : config.baseUrl + "/");
    this.providerName = providerName;
  }

  private createBody(input: RequestInput, stream: boolean): Record<string, unknown> {
    return {
      model: this.config.model,
      messages: serializeMessages(input.messages),
      ...(input.tools.length ? {
        tools: input.tools.map((tool) => ({
          type: "function",
          function: { name: tool.name, description: tool.description, parameters: tool.inputSchema }
        })),
        tool_choice: "auto"
      } : {}),
      ...this.config.extraBody,
      ...(stream ? { stream: true } : {})
    };
  }

  private requestSignal(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(this.config.timeoutMs ?? 90_000);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  private async post(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
    const endpoint = this.endpoint;
    await (this.config.endpointPolicy ?? assertPublicModelEndpoint)(endpoint);
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKeyValue(this.config.apiKey)}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
        redirect: "error"
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? new Error("模型请求已取消或超时。");
      throw new Error(`模型网络请求失败：${error instanceof Error ? error.message : "未知网络错误"}`);
    }
    if (!response.ok) throw new Error(`模型 API 请求失败（HTTP ${response.status}）。请检查地址、权限、额度和模型名称。`);
    return response;
  }

  /** 非流式请求；保留 thinking 内容供 DeepSeek 多轮工具调用时回传。 */
  async generate(input: RequestInput): Promise<ModelResponse> {
    input.signal?.throwIfAborted();
    const response = await this.post(this.createBody(input, false), this.requestSignal(input.signal));
    return this.parseCompletion(await response.json());
  }

  /** 解析完整 Chat Completion 响应，严格校验工具参数为 JSON 对象。 */
  private parseCompletion(payload: unknown): ModelResponse {
    if (!payload || typeof payload !== "object") throw new Error("模型 API 返回了无效 JSON。");
    const choices = (payload as { choices?: unknown }).choices;
    if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") {
      throw new Error("模型 API 响应缺少 choices[0]。");
    }
    const choice = choices[0] as {
      finish_reason?: string;
      message?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
    };
    const message = choice.message;
    if (!message) throw new Error("模型 API 响应缺少 message。");
    const content = typeof message.content === "string" ? message.content : "";
    const reasoningContent = typeof message.reasoning_content === "string" ? message.reasoning_content : undefined;
    const toolCalls = this.parseToolCalls(message.tool_calls);
    if (toolCalls.length) return { content, reasoningContent, toolCalls, finishReason: "tool_calls" };
    if (choice.finish_reason && !["stop", "length"].includes(choice.finish_reason)) {
      throw new Error(`模型未正常完成响应（finish_reason=${choice.finish_reason}）。`);
    }
    return { content, reasoningContent, finishReason: "stop" };
  }

  /** 将厂商工具调用 JSON 转换为通用结构，拒绝格式错误或非对象参数。 */
  private parseToolCalls(rawCalls: unknown): NonNullable<ModelResponse["toolCalls"]> {
    if (!Array.isArray(rawCalls)) return [];
    return rawCalls.map((raw, index) => {
      if (!raw || typeof raw !== "object") throw new Error("模型返回了无效工具调用。");
      const call = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
      const id = typeof call.id === "string" ? call.id : `call-${index}`;
      const name = call.function?.name;
      const rawArgs = call.function?.arguments;
      if (typeof name !== "string" || typeof rawArgs !== "string") throw new Error("模型工具调用缺少函数名或 JSON 参数。");
      let args: unknown;
      try { args = JSON.parse(rawArgs); } catch { throw new Error(`模型返回的工具参数不是有效 JSON：${name}`); }
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error(`模型工具参数必须是 JSON 对象：${name}`);
      return { id, name, arguments: args as Record<string, unknown> };
    });
  }

  /**
   * 解析标准 SSE data 帧；支持 content、reasoning_content 和分片 tool_calls。
   * 工具参数只在收到完整响应后解析执行，避免把半截 JSON 传给 MCP Server。
   */
  async stream(input: RequestInput & { onEvent: (event: ModelStreamEvent) => void }): Promise<ModelResponse> {
    input.signal?.throwIfAborted();
    const response = await this.post(this.createBody(input, true), this.requestSignal(input.signal));
    if (!response.body) throw new Error("模型服务未返回可读取的流式响应。");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let reasoningContent = "";
    let finishReason: string | undefined;
    const toolFragments = new Map<number, { id: string; name: string; arguments: string }>();

    const consume = (data: string) => {
      if (!data || data === "[DONE]") return;
      let chunk: any;
      try { chunk = JSON.parse(data); } catch { throw new Error("模型 SSE 返回了无效 JSON 数据帧。"); }
      const choice = chunk.choices?.[0];
      if (!choice) return;
      const delta = choice.delta ?? {};
      if (typeof delta.reasoning_content === "string") reasoningContent += delta.reasoning_content;
      if (typeof delta.content === "string" && delta.content) {
        content += delta.content;
        input.onEvent({ type: "text_delta", delta: delta.content });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const fragment of delta.tool_calls) {
          const index = Number(fragment.index ?? 0);
          const current = toolFragments.get(index) ?? { id: "", name: "", arguments: "" };
          if (typeof fragment.id === "string") current.id += fragment.id;
          if (typeof fragment.function?.name === "string") current.name += fragment.function.name;
          if (typeof fragment.function?.arguments === "string") current.arguments += fragment.function.arguments;
          toolFragments.set(index, current);
        }
      }
      if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
    };

    try {
      while (true) {
        input.signal?.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith("data:")) consume(line.slice(5).trim());
          }
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) if (line.startsWith("data:")) consume(line.slice(5).trim());
      }
    } finally {
      reader.releaseLock();
    }

    const toolCalls = [...toolFragments.entries()].sort(([a], [b]) => a - b).map(([, call]) => {
      let args: unknown;
      try { args = JSON.parse(call.arguments || "{}"); } catch { throw new Error(`模型流式工具参数不是有效 JSON：${call.name}`); }
      if (!call.id || !call.name || !args || typeof args !== "object" || Array.isArray(args)) {
        throw new Error("模型流式工具调用缺少 ID、函数名或对象参数。");
      }
      return { id: call.id, name: call.name, arguments: args as Record<string, unknown> };
    });
    if (toolCalls.length) return { content, reasoningContent: reasoningContent || undefined, toolCalls, finishReason: "tool_calls" };
    if (finishReason && !["stop", "length"].includes(finishReason)) throw new Error(`模型流式响应未正常结束（finish_reason=${finishReason}）。`);
    return { content, reasoningContent: reasoningContent || undefined, finishReason: "stop" };
  }
}
