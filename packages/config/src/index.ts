import path from "node:path";
import { z } from "zod";

/** 配置错误只报告变量名和校验原因，不回显环境变量值。 */
export class ConfigurationError extends Error {
  readonly code = "CONFIG_INVALID";

  constructor(issues: Array<{ path: string; message: string }>) {
    super("服务配置无效：" + issues.map((issue) => issue.path + " " + issue.message).join("；"));
    this.name = "ConfigurationError";
  }
}

const baseSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  REQUEST_ID_HEADER: z.string().trim().regex(/^[a-zA-Z0-9-]{1,64}$/).default("x-request-id"),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.string().url().optional()
});

const positiveInteger = z.string().trim().regex(/^\d+$/).transform(Number)
  .pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER));

export interface BaseConfig {
  serviceName: string;
  environment: "development" | "test" | "production";
  logLevel: "trace" | "debug" | "info" | "warn" | "error" | "fatal";
  requestIdHeader: string;
}

export function parseBaseConfig(
  serviceName: string,
  env: NodeJS.ProcessEnv = process.env
): BaseConfig {
  const result = baseSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigurationError(result.error.issues.map((issue) => ({
      path: issue.path.join(".") || "environment",
      message: issue.message
    })));
  }
  return {
    serviceName,
    environment: result.data.NODE_ENV,
    logLevel: result.data.LOG_LEVEL,
    requestIdHeader: result.data.REQUEST_ID_HEADER.toLowerCase()
  };
}

const mcpSchema = baseSchema.extend({
  HOST: z.string().trim().min(1).default("127.0.0.1"),
  PORT: positiveInteger.default(8081),
  ALLOWED_HOSTS: z.string().default(""),
  WAREHOUSE_API_BASE_URL: z.string().url().default("http://127.0.0.1:30600"),
  WAREHOUSE_API_BATCH_IMPORT_PATH: z.string().startsWith("/").default("/warehouse/warehouse/batchImport"),
  WAREHOUSE_IMPORT_FILE_FIELD: z.string().trim().min(1).default("file"),
  WAREHOUSE_IMPORT_TYPE_FIELD: z.string().trim().min(1).default("type"),
  WAREHOUSE_API_TIMEOUT_MS: positiveInteger.default(600000),
  WAREHOUSE_IMPORT_USER_ID: z.string().default(""),
  WAREHOUSE_IMPORT_AGENCY_ID: z.string().default(""),
  WAREHOUSE_IMPORT_AGENCY_NAME: z.string().default(""),
  UPLOAD_STORAGE_DIRECTORY: z.string().trim().min(1).default("./data/uploads"),
  UPLOAD_MAX_FILE_SIZE_BYTES: positiveInteger.default(20971520),
  UPLOAD_FILE_TTL_MS: positiveInteger.default(7200000),
  UPLOAD_CLEANUP_INTERVAL_MS: positiveInteger.default(600000),
  MCP_AUTH_ISSUER_URL: z.string().url().refine((value) => new URL(value).protocol === "https:", "必须使用 HTTPS").optional(),
  MCP_AUTH_RESOURCE_URL: z.string().url().optional(),
  MCP_INTERNAL_WEB_API_URL: z.string().url().optional(),
  MCP_INTERNAL_API_HMAC_SECRET: z.string().min(32).optional()
}).superRefine((value, context) => {
  const hasIssuer = Boolean(value.MCP_AUTH_ISSUER_URL);
  const hasResource = Boolean(value.MCP_AUTH_RESOURCE_URL);
  if (hasIssuer !== hasResource) {
    context.addIssue({
      code: "custom",
      path: [hasIssuer ? "MCP_AUTH_RESOURCE_URL" : "MCP_AUTH_ISSUER_URL"],
      message: "启用 MCP OAuth 时必须同时配置 Issuer 和 Resource URL"
    });
  }
  if (value.NODE_ENV === "production" && !hasIssuer) {
    context.addIssue({
      code: "custom",
      path: ["MCP_AUTH_ISSUER_URL"],
      message: "生产环境必须启用 MCP OAuth Resource Server 认证"
    });
  }
  if (Boolean(value.MCP_INTERNAL_WEB_API_URL) !== Boolean(value.MCP_INTERNAL_API_HMAC_SECRET)) {
    context.addIssue({
      code: "custom",
      path: ["MCP_INTERNAL_API_HMAC_SECRET"],
      message: "MCP 内部网关 URL 与 HMAC Secret 必须同时配置"
    });
  }
  if (value.NODE_ENV === "production" && (!value.MCP_INTERNAL_WEB_API_URL || !value.MCP_INTERNAL_API_HMAC_SECRET)) {
    context.addIssue({
      code: "custom",
      path: ["MCP_INTERNAL_WEB_API_URL"],
      message: "生产环境必须配置 MCP → Web 内部授权网关及 HMAC Secret"
    });
  }
  if (value.NODE_ENV === "production" && value.MCP_INTERNAL_WEB_API_URL &&
      new URL(value.MCP_INTERNAL_WEB_API_URL).protocol !== "https:") {
    context.addIssue({
      code: "custom",
      path: ["MCP_INTERNAL_WEB_API_URL"],
      message: "生产环境内部网关必须使用 HTTPS"
    });
  }
});

/** MCP Server 完整配置；保留原有默认值和相对路径语义。 */
export function parseMcpServerConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) {
  const result = mcpSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigurationError(result.error.issues.map((issue) => ({
      path: issue.path.join(".") || "environment",
      message: issue.message
    })));
  }
  const value = result.data;
  return {
    ...parseBaseConfig("mcp-server", env),
    host: value.HOST,
    port: value.PORT,
    allowedHosts: value.ALLOWED_HOSTS.split(",").map((item) => item.trim()).filter(Boolean),
    warehouse: {
      baseUrl: value.WAREHOUSE_API_BASE_URL,
      batchImportPath: value.WAREHOUSE_API_BATCH_IMPORT_PATH,
      fileField: value.WAREHOUSE_IMPORT_FILE_FIELD,
      typeField: value.WAREHOUSE_IMPORT_TYPE_FIELD,
      timeoutMs: value.WAREHOUSE_API_TIMEOUT_MS,
      identity: {
        userId: value.WAREHOUSE_IMPORT_USER_ID.trim(),
        agencyId: value.WAREHOUSE_IMPORT_AGENCY_ID.trim(),
        agencyName: value.WAREHOUSE_IMPORT_AGENCY_NAME.trim()
      }
    },
    auth: { credentialsDirectory: path.resolve(cwd, "./data/credentials") },
    mcpOAuth: value.MCP_AUTH_ISSUER_URL && value.MCP_AUTH_RESOURCE_URL
      ? {
        issuerUrl: new URL(value.MCP_AUTH_ISSUER_URL).toString(),
        resourceUrl: new URL(value.MCP_AUTH_RESOURCE_URL).toString(),
        requiredScopes: ["tools:read", "tools:call"] as const
      }
      : null,
    internalGateway: value.MCP_INTERNAL_WEB_API_URL && value.MCP_INTERNAL_API_HMAC_SECRET
      ? {
        webApiUrl: new URL(value.MCP_INTERNAL_WEB_API_URL).toString().replace(/\\/$/, ""),
        hmacSecret: value.MCP_INTERNAL_API_HMAC_SECRET
      }
      : null,
    upload: {
      storageDirectory: path.resolve(cwd, value.UPLOAD_STORAGE_DIRECTORY),
      maxFileSizeBytes: value.UPLOAD_MAX_FILE_SIZE_BYTES,
      fileTtlMs: value.UPLOAD_FILE_TTL_MS,
      cleanupIntervalMs: value.UPLOAD_CLEANUP_INTERVAL_MS
    }
  } as const;
}

export function loadBaseConfig(serviceName: string): BaseConfig {
  return parseBaseConfig(serviceName);
}
