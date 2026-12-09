/**
 * DeepSeek Provider。
 *
 * 使用 DeepSeek 官方 Chat Completions API。默认不启用思考模式专有字段，
 * 以确保通用工具调用循环仅依赖已文档化的 Chat Completions 子集。
 */
import { OpenAICompatibleProvider } from "./openai-compatible.js";

/** DeepSeek 官方 API 默认地址。 */
export class DeepSeekProvider extends OpenAICompatibleProvider {
  constructor(config: { apiKey: string; model: string; baseUrl?: string; timeoutMs?: number }) {
    super({
      apiKey: config.apiKey,
      model: config.model,
      baseUrl: config.baseUrl ?? "https://api.deepseek.com",
      timeoutMs: config.timeoutMs
    }, "deepseek");
  }
}
