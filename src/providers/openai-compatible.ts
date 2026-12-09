/**
 * OpenAI Chat Completions 兼容协议适配器。
 *
 * Qwen 百炼 OpenAI 兼容 Chat API 与 DeepSeek Chat Completions API 都可使用此子集；
 * 不在通用 Runtime 中引入厂商 SDK，便于测试、部署和替换 API 服务。
 */
import type { ModelProvider, ModelResponse, RuntimeMessage, RuntimeTool } from "../runtime/types.js";

export interface OpenAICompatibleConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  /** 仅用于 API 文档明确支持该字段的服务商；默认不发送厂商专有参数。 */
  extraBody?: Record<string, unknown>;
}

/** Chat Completions API 的工具参数和消息转换器。 */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly providerName: string;
  private readonly endpoint: URL;

  constructor(private readonly config: OpenAICompatibleConfig, providerName = "openai-compatible") {
    if (!config.apiKey.trim()) throw new Error("模型 API Key 未配置。");
    if (!config.model.trim()) throw new Error("模型名称未配置。");
    const base = new URL(config.baseUrl);
    if (base.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(base.hostname)) {
      throw new Error("模型 API 地址必须使用 HTTPS（本机回环地址除外）。");
    }
    this.endpoint = new URL("chat/completions", config.baseUrl.endsWith("/") ? config.baseUrl : config.baseUrl + "/");
    this.providerName = providerName;
  }

  /**
   * 将通用消息/工具映射为 Chat Completions 格式并解析模型响应。
   * API Key 只放在 Authorization 请求头，错误信息不回显响应正文或凭证。
   */
  async generate(input: {
    messages: RuntimeMessage[];
    tools: RuntimeTool[];
    signal?: AbortSignal;
  }): Promise<ModelResponse> {
    input.signal?.throwIfAborted();
    const messages = input.messages.map((message) => {
      if (message.role === "assistant" && message.toolCalls?.length) {
        return {
          role: "assistant",
          content: message.content || null,
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.arguments) }
          }))
        };
      }
      if (message.role === "tool") {
        if (!message.toolCallId) throw new Error("工具结果消息缺少 toolCallId。");
        return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
      }
      return { role: message.role, content: message.content };
    });

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      ...(input.tools.length ? {
        tools: input.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema
          }
        })),
        tool_choice: "auto"
      } : {}),
      ...this.config.extraBody
    };

    const timeout = AbortSignal.timeout(this.config.timeoutMs ?? 90_000);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.config.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? new Error("模型请求已取消或超时。");
      throw new Error(`模型网络请求失败：${error instanceof Error ? error.message : "未知网络错误"}`);
    }

    if (!response.ok) {
      // 不回显服务端错误正文，防止第三方错误页意外包含请求头、上下文或敏感参数。
      throw new Error(`模型 API 请求失败（HTTP ${response.status}）。请检查模型地址、权限、额度和模型名称。`);
    }

    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object") throw new Error("模型 API 返回了无效 JSON。");
    const choices = (payload as { choices?: unknown }).choices;
    if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") {
      throw new Error("模型 API 响应缺少 choices[0]。");
    }
    const choice = choices[0] as {
      finish_reason?: string;
      message?: { content?: unknown; tool_calls?: unknown };
    };
    const message = choice.message;
    if (!message || typeof message !== "object") throw new Error("模型 API 响应缺少 message。");

    const content = typeof message.content === "string" ? message.content : "";
    const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const toolCalls = rawCalls.map((raw, index) => {
      if (!raw || typeof raw !== "object") throw new Error("模型返回了无效工具调用。");
      const call = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
      const id = typeof call.id === "string" ? call.id : `call-${index}`;
      const name = call.function?.name;
      const rawArgs = call.function?.arguments;
      if (typeof name !== "string" || typeof rawArgs !== "string") {
        throw new Error("模型工具调用缺少函数名或 JSON 参数。");
      }
      let args: unknown;
      try { args = JSON.parse(rawArgs); } catch { throw new Error(`模型返回的工具参数不是有效 JSON：${name}`); }
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        throw new Error(`模型返回的工具参数必须是 JSON 对象：${name}`);
      }
      return { id, name, arguments: args as Record<string, unknown> };
    });

    if (toolCalls.length) return { content, toolCalls, finishReason: "tool_calls" };
    if (choice.finish_reason && !["stop", "length"].includes(choice.finish_reason)) {
      throw new Error(`模型未正常完成响应（finish_reason=${choice.finish_reason}）。`);
    }
    return { content, finishReason: "stop" };
  }
}
