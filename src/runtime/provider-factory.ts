/**
 * 根据环境变量创建模型 Provider。
 * Key 只从进程环境读取；模型配置不进入 MCP 工具参数或日志。
 */
import { DeepSeekProvider } from "../providers/deepseek.js";
import { ClaudeProvider } from "../providers/claude.js";
import { QwenProvider } from "../providers/qwen.js";
import { OpenAICompatibleProvider } from "../providers/openai-compatible.js";
import type { ModelProvider } from "./types.js";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少环境变量 ${name}。`);
  return value;
}

/** 解析开关环境变量，避免将字符串 "false" 当成 true。 */
function booleanEnv(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) return fallback;
  if (["true", "1", "yes", "on"].includes(value)) return true;
  if (["false", "0", "no", "off"].includes(value)) return false;
  throw new Error(`${name} 必须是 true/false。`);
}

export function createProviderFromEnv(): ModelProvider {
  const provider = (process.env.MODEL_PROVIDER ?? "qwen").toLowerCase();
  const timeoutMs = Number(process.env.MODEL_TIMEOUT_MS ?? "90000");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) {
    throw new Error("MODEL_TIMEOUT_MS 必须是 1000 到 600000 之间的整数。");
  }
  // 通用兼容模式：新增兼容 OpenAI Chat Completions 的服务商只需填 Base URL/Key/模型名。
  if (provider === "openai-compatible") return new OpenAICompatibleProvider({
    apiKey: required("OPENAI_COMPATIBLE_API_KEY"),
    model: required("OPENAI_COMPATIBLE_MODEL"),
    baseUrl: required("OPENAI_COMPATIBLE_BASE_URL"),
    timeoutMs
  });
  if (provider === "qwen") return new QwenProvider({
    apiKey: required("QWEN_API_KEY"), model: required("QWEN_MODEL"),
    baseUrl: required("QWEN_BASE_URL"), timeoutMs
  });
  if (provider === "claude") return new ClaudeProvider({
    apiKey: required("ANTHROPIC_API_KEY"), model: required("ANTHROPIC_MODEL"),
    baseUrl: process.env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com", timeoutMs
  });
  if (provider === "deepseek") {
    const effort = (process.env.DEEPSEEK_REASONING_EFFORT ?? "high") as "low" | "high" | "max";
    if (!["low", "high", "max"].includes(effort)) throw new Error("DEEPSEEK_REASONING_EFFORT 仅支持 low/high/max。");
    return new DeepSeekProvider({
      apiKey: required("DEEPSEEK_API_KEY"),
      model: process.env.DEEPSEEK_MODEL?.trim() || "deepseek-flash",
      baseUrl: process.env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com",
      timeoutMs,
      thinkingEnabled: booleanEnv("DEEPSEEK_THINKING_ENABLED", true),
      reasoningEffort: effort
    });
  }
  throw new Error("MODEL_PROVIDER 支持 openai-compatible、qwen、deepseek 或 claude。");
}
