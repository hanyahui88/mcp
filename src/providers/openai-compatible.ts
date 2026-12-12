/**
 * 兼容旧导入路径的封装。
 *
 * 实际实现位于 adapters/model-providers，由 Web Runtime 和旧 Runtime 共用，
 * 避免两套 OpenAI Chat Completions 协议适配器产生行为差异。
 */
export { OpenAICompatibleProvider } from "../../adapters/model-providers/dist/index.js";
export type { OpenAICompatibleConfig } from "../../adapters/model-providers/dist/index.js";
