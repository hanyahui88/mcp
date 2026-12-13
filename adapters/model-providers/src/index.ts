/**
 * 模型 Provider 适配器共享包。
 *
 * Web Runtime 与旧 Runtime 共用同一套 Qwen、DeepSeek、Claude 和
 * OpenAI-compatible 协议实现，避免两处适配器行为漂移。环境变量解析和
 * BYOK 凭证选择不属于本包，必须由调用方的可信服务端边界完成。
 */
export type {
  AgentRunInput,
  AgentRunResult,
  ModelProvider,
  ModelResponse,
  ModelStreamEvent,
  RuntimeMessage,
  RuntimeTool,
  RuntimeToolCall,
  ToolExecutor
} from "./types.js";
export { OpenAICompatibleProvider } from "./openai-compatible.js";
export type { OpenAICompatibleConfig } from "./openai-compatible.js";
export { ClaudeProvider } from "./claude.js";
export type { ClaudeProviderConfig } from "./claude.js";
export { DeepSeekProvider } from "./deepseek.js";
export type { DeepSeekProviderConfig } from "./deepseek.js";
export { QwenProvider } from "./qwen.js";
export type { QwenProviderConfig } from "./qwen.js";
export { assertPublicModelEndpoint, isPublicAddress } from "./endpoint-policy.js";
export type { ModelEndpointAddress, ModelEndpointResolver } from "./endpoint-policy.js";