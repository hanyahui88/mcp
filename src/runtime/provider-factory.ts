/**
 * 根据环境变量创建模型 Provider。
 *
 * API Key 只从进程环境读取，严禁放入请求体、日志或 MCP Tool 参数。
 * Qwen Base URL 由部署者按百炼 Workspace/地域填写。
 */
import { DeepSeekProvider } from "../providers/deepseek.js";
import { ClaudeProvider } from "../providers/claude.js";
import { QwenProvider } from "../providers/qwen.js";
import type { ModelProvider } from "./types.js";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少环境变量 ${name}。`);
  return value;
}

export function createProviderFromEnv(): ModelProvider {
  const provider = (process.env.MODEL_PROVIDER ?? "qwen").toLowerCase();
  const timeoutMs = Number(process.env.MODEL_TIMEOUT_MS ?? "90000");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) {
    throw new Error("MODEL_TIMEOUT_MS 必须是 1000 到 600000 之间的整数。");
  }

  if (provider === "qwen") {
    return new QwenProvider({
      apiKey: required("QWEN_API_KEY"),
      model: required("QWEN_MODEL"),
      baseUrl: required("QWEN_BASE_URL"),
      timeoutMs
    });
  }
  if (provider === "claude") {
    return new ClaudeProvider({
      apiKey: required("ANTHROPIC_API_KEY"),
      model: required("ANTHROPIC_MODEL"),
      baseUrl: process.env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com",
      timeoutMs
    });
  }
  if (provider === "deepseek") {
    return new DeepSeekProvider({
      apiKey: required("DEEPSEEK_API_KEY"),
      model: process.env.DEEPSEEK_MODEL?.trim() || "deepseek-chat",
      baseUrl: process.env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com",
      timeoutMs
    });
  }
  throw new Error("MODEL_PROVIDER 仅支持 qwen、deepseek 或 claude。");
}
