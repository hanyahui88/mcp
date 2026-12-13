import {
  ClaudeProvider,
  DeepSeekProvider,
  OpenAICompatibleProvider,
  QwenProvider,
  type ModelProvider
} from "../../../../../adapters/model-providers/dist/index.js";
import { ProviderModuleError, type ProviderRuntimeConfig } from "./provider-contracts";

/**
 * 根据数据库配置和已解析的短时 Key 创建模型适配器。
 *
 * Key 只作为构造参数传入，不写入错误、日志或返回对象。适配器构造失败统一
 * 映射为稳定错误码，避免把底层 URL/协议细节暴露给普通调用方。
 */
export function createRuntimeProvider(config: ProviderRuntimeConfig, apiKey: string | Buffer): ModelProvider {
  const hasApiKey = typeof apiKey === "string"
    ? apiKey.trim().length > 0
    : apiKey.length > 0 && apiKey.some((byte) => byte !== 0);
  if (!hasApiKey) throw new ProviderModuleError("PROVIDER_CREDENTIAL_UNAVAILABLE", 409, "Provider 凭证不可用");
  if (!config.model) throw new ProviderModuleError("PROVIDER_CONFIG_INVALID", 400, "模型名称未配置");
  try {
    return buildProvider(config, apiKey);
  } catch (error) {
    if (error instanceof ProviderModuleError) throw error;
    throw new ProviderModuleError("PROVIDER_CONFIG_INVALID", 400, "Provider 配置不合法");
  }
}

/** 按 Provider 类型选择适配器；Base URL 缺失时 fail-closed。 */
function buildProvider(config: ProviderRuntimeConfig, apiKey: string | Buffer): ModelProvider {
  const timeoutMs = config.timeoutMs;
  const maxTokens = config.maxOutputTokens ?? undefined;
  if (config.provider === "openai-compatible" || config.provider === "qwen") {
    if (!config.baseUrl) throw new ProviderModuleError("PROVIDER_BASE_URL_REQUIRED", 400, "Provider 必须配置 Base URL");
    const shared = {
      apiKey, model: config.model, baseUrl: config.baseUrl, timeoutMs,
      endpointPolicy: config.endpointPolicy,
      ...(maxTokens ? { extraBody: { max_tokens: maxTokens } } : {})
    };
    return config.provider === "qwen"
      ? new QwenProvider(shared)
      : new OpenAICompatibleProvider(shared);
  }
  if (config.provider === "deepseek") {
    // DeepSeek 适配器固定使用官方扩展字段，当前不注入 max_tokens。
    return new DeepSeekProvider({
      apiKey, model: config.model, timeoutMs,
      endpointPolicy: config.endpointPolicy,
      ...(config.baseUrl ? { baseUrl: config.baseUrl } : {})
    });
  }
  if (config.provider === "claude") {
    return new ClaudeProvider({
      apiKey, model: config.model, timeoutMs,
      endpointPolicy: config.endpointPolicy,
      ...(maxTokens ? { maxTokens } : {}),
      ...(config.baseUrl ? { baseUrl: config.baseUrl } : {})
    });
  }
  throw new ProviderModuleError("PROVIDER_UNSUPPORTED", 400, "Provider 类型不受支持");
}