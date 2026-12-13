import { isIP } from "node:net";
import { isPublicAddress } from "../../../../../adapters/rest/dist/index.js";

/** Provider 配置与能力声明的严格校验；不接受请求体中的租户、密钥或未知字段。 */
export class ProviderModuleError extends Error {
  constructor(readonly code: string, readonly status: number, message: string = code) {
    super(message);
    this.name = "ProviderModuleError";
  }
}

export const PROVIDER_IDS = ["qwen", "deepseek", "claude", "openai-compatible"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** 能力必须逐项声明；不同 Provider 的行为不能假设完全一致。 */
export interface ProviderCapabilities {
  readonly streaming: boolean;
  readonly toolCalling: boolean;
  readonly jsonSchemaTools: boolean;
  readonly cancellation: boolean;
  readonly tokenUsage: boolean;
}

export const PROVIDER_CAPABILITIES: Readonly<Record<ProviderId, ProviderCapabilities>> = {
  qwen: { streaming: true, toolCalling: true, jsonSchemaTools: true, cancellation: true, tokenUsage: false },
  deepseek: { streaming: true, toolCalling: true, jsonSchemaTools: true, cancellation: true, tokenUsage: false },
  claude: { streaming: true, toolCalling: true, jsonSchemaTools: true, cancellation: true, tokenUsage: false },
  "openai-compatible": { streaming: true, toolCalling: true, jsonSchemaTools: true, cancellation: true, tokenUsage: false }
};

export type PersonalFallbackPolicy = "disabled" | "tenant_shared_if_personal_absent";

/** 已校验的 Provider 配置输入；tenantId/密钥/凭证不在其中。 */
export interface ProviderConfigInput {
  readonly provider: ProviderId;
  readonly displayName: string;
  readonly model: string;
  readonly baseUrl: string | null;
  readonly enabled: boolean;
  readonly isDefault: boolean;
  readonly personalFallbackPolicy: PersonalFallbackPolicy;
  readonly timeoutMs: number;
  readonly maxOutputTokens: number | null;
}

/** Runtime 创建适配器所需的最小配置快照；不含任何凭证。 */
export interface ProviderRuntimeConfig {
  readonly provider: string;
  readonly model: string;
  readonly baseUrl: string | null;
  readonly timeoutMs: number;
  readonly maxOutputTokens: number | null;
  /** 测试可注入端点检查；生产默认使用 SEC-01 公网地址守卫。 */
  readonly endpointPolicy?: (endpoint: string | URL) => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 拒绝 localhost 和私网/保留 IP 字面量，降低租户 Base URL 的 SSRF 风险。 */
function dangerousHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  return isIP(host) !== 0 && !isPublicAddress(host);
}

/** Provider Base URL 只允许 HTTPS，并拒绝 localhost/私网 IP 字面量。 */
function validBaseUrl(value: string): boolean {
  if (value.length > 2048 || value.trim() !== value) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.username || url.password || url.search || url.hash || dangerousHost(url.hostname)) return false;
  return url.protocol === "https:";
}

function fail(message: string): never {
  throw new ProviderModuleError("VALIDATION_FAILED", 400, message);
}

/** 校验 Provider 配置输入；字段严格白名单，未知字段直接拒绝。 */
export function validateProviderConfigInput(value: unknown): ProviderConfigInput {
  if (!isRecord(value)) fail("Provider 配置必须是对象");
  const allowed = new Set([
    "provider", "displayName", "model", "baseUrl", "enabled", "isDefault",
    "personalFallbackPolicy", "timeoutMs", "maxOutputTokens"
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) fail("Provider 配置包含不支持的字段");
  if (typeof value.provider !== "string" || !(PROVIDER_IDS as readonly string[]).includes(value.provider)) {
    fail("Provider 类型不受支持");
  }
  if (typeof value.displayName !== "string" || !value.displayName.trim() || value.displayName.length > 120) {
    fail("Provider 显示名称不合法");
  }
  if (typeof value.model !== "string" || !value.model.trim() || value.model.length > 160) {
    fail("模型名称不合法");
  }
  if (value.baseUrl !== undefined && value.baseUrl !== null &&
      (typeof value.baseUrl !== "string" || !validBaseUrl(value.baseUrl))) {
    fail("Provider Base URL 不合法");
  }
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") fail("enabled 必须是布尔值");
  if (value.isDefault !== undefined && typeof value.isDefault !== "boolean") fail("isDefault 必须是布尔值");
  if (value.personalFallbackPolicy !== undefined &&
      !["disabled", "tenant_shared_if_personal_absent"].includes(String(value.personalFallbackPolicy))) {
    fail("个人凭证回退策略不合法");
  }
  if (value.timeoutMs !== undefined &&
      (!Number.isInteger(value.timeoutMs) || Number(value.timeoutMs) < 1000 || Number(value.timeoutMs) > 300_000)) {
    fail("Provider 超时必须在 1000 到 300000 毫秒之间");
  }
  if (value.maxOutputTokens !== undefined && value.maxOutputTokens !== null &&
      (!Number.isInteger(value.maxOutputTokens) || Number(value.maxOutputTokens) <= 0)) {
    fail("maxOutputTokens 必须是正整数");
  }
  return {
    provider: value.provider as ProviderId,
    displayName: value.displayName.trim(),
    model: value.model.trim(),
    baseUrl: typeof value.baseUrl === "string" ? value.baseUrl : null,
    enabled: value.enabled !== false,
    isDefault: value.isDefault === true,
    personalFallbackPolicy: (value.personalFallbackPolicy ?? "disabled") as PersonalFallbackPolicy,
    timeoutMs: value.timeoutMs === undefined ? 60_000 : Number(value.timeoutMs),
    maxOutputTokens: value.maxOutputTokens === undefined || value.maxOutputTokens === null
      ? null : Number(value.maxOutputTokens)
  };
}

/**
 * 从当前租户配置中选择一个可用 Provider。
 *
 * 显式 ID 必须存在且启用；未指定时使用租户默认配置。调用方不能通过传入
 * 其他租户的配置 ID 越权，因为 Repository 已按 RLS 和 tenant_id 过滤。
 */
export function selectActiveProviderConfig<T extends { id: string; enabled: boolean; isDefault: boolean }>(
  configs: readonly T[],
  requestedId?: string | null
): T {
  if (requestedId) {
    const selected = configs.find((config) => config.id === requestedId);
    if (!selected) throw new ProviderModuleError("PROVIDER_CONFIG_NOT_FOUND", 404, "Provider 配置不存在");
    if (!selected.enabled) throw new ProviderModuleError("PROVIDER_CONFIG_DISABLED", 409, "Provider 配置已停用");
    return selected;
  }
  const fallback = configs.find((config) => config.enabled && config.isDefault) ??
    configs.find((config) => config.enabled);
  if (!fallback) throw new ProviderModuleError("PROVIDER_CONFIG_NOT_CONFIGURED", 409, "租户尚未配置可用 Provider");
  return fallback;
}