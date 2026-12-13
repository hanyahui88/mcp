/**
 * DeepSeek Provider。
 *
 * 使用 DeepSeek 官方 Chat Completions API；思考模式可配置开关和 effort。
 * thinking 开启时保留 reasoning_content，并在每次带 tools 的后续请求中原样回传。
 */
import { OpenAICompatibleProvider } from "./openai-compatible.js";

export interface DeepSeekProviderConfig {
  apiKey: string | Buffer;
  model: string;
  baseUrl?: string;
  timeoutMs?: number;
  thinkingEnabled?: boolean;
  reasoningEffort?: "low" | "high" | "max";
  endpointPolicy?: (endpoint: string | URL) => Promise<void>;
}

/** DeepSeek 专用参数映射到官方 Chat Completions 扩展字段。 */
export class DeepSeekProvider extends OpenAICompatibleProvider {
  constructor(config: DeepSeekProviderConfig) {
    const enabled = config.thinkingEnabled ?? true;
    super({
      apiKey: config.apiKey,
      model: config.model,
      baseUrl: config.baseUrl ?? "https://api.deepseek.com",
      timeoutMs: config.timeoutMs,
      endpointPolicy: config.endpointPolicy,
      extraBody: {
        thinking: { type: enabled ? "enabled" : "disabled" },
        ...(enabled ? { reasoning_effort: config.reasoningEffort ?? "high" } : {})
      }
    }, "deepseek");
  }
}
