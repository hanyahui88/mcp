/**
 * DeepSeek Provider。
 *
 * 使用 DeepSeek 官方 Chat Completions API。显式关闭思考模式，避免 API 要求
 * 后续轮次回传 reasoning_content，而通用 Runtime 不保存/处理思维链内容。
 */
import { OpenAICompatibleProvider } from "./openai-compatible.js";

/** DeepSeek 官方 API 默认地址与非思考工具调用配置。 */
export class DeepSeekProvider extends OpenAICompatibleProvider {
  constructor(config: { apiKey: string; model: string; baseUrl?: string; timeoutMs?: number }) {
    super({
      apiKey: config.apiKey,
      model: config.model,
      baseUrl: config.baseUrl ?? "https://api.deepseek.com",
      timeoutMs: config.timeoutMs,
      extraBody: { thinking: { type: "disabled" } }
    }, "deepseek");
  }
}
