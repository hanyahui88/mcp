/**
 * Qwen 百炼 Provider。
 *
 * 使用阿里云官方 OpenAI 兼容 Chat Completions 接口；
 * baseUrl 按用户工作空间和地域配置，不猜测或硬编码 Workspace ID。
 */
import { OpenAICompatibleProvider, type OpenAICompatibleConfig } from "./openai-compatible.js";

export interface QwenProviderConfig extends Omit<OpenAICompatibleConfig, "baseUrl"> {
  baseUrl: string;
}

/** Qwen 适配器复用标准 Chat Completions 转换逻辑。 */
export class QwenProvider extends OpenAICompatibleProvider {
  constructor(config: QwenProviderConfig) {
    super(config, "qwen");
  }
}
