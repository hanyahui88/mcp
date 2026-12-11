import type {
  Connector, ConnectorAuthContext, ConnectorHttpMethod, ConnectorResponse, TenantContext
} from "../../../packages/core/dist/index.js";

export interface RestToolExecutionConfig {
  readonly method: string;
  readonly path: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly contentType?: string;
}

export class RestToolAdapterError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "RestToolAdapterError";
  }
}

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

function queryValue(value: unknown): string | number | boolean | readonly string[] {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value;
  throw new RestToolAdapterError("TOOL_QUERY_VALUE_INVALID");
}

/** REST/OpenAPI 工具只构造 ConnectorRequest；DNS、SSRF、Header、限流和网络 I/O 全由 Connector 执行。 */
export class RestToolAdapter {
  constructor(private readonly connector: Connector) {}

  async execute(input: {
    context: TenantContext;
    baseUrl: string;
    config: RestToolExecutionConfig;
    arguments: Readonly<Record<string, unknown>>;
    auth?: ConnectorAuthContext;
    connectionTimeoutMs: number;
    signal?: AbortSignal;
  }): Promise<ConnectorResponse> {
    const method = input.config.method.toUpperCase();
    const path = input.config.path;
    if (!METHODS.has(method) || !path.startsWith("/") || path.startsWith("//") ||
        path.includes("://") || path.includes("?") || path.includes("#") || /%(?:2e|2f|5c)/i.test(path) || path.includes("\\") ||
        path.split("/").some((segment) => segment === "." || segment === "..")) {
      throw new RestToolAdapterError("TOOL_EXECUTION_CONFIG_INVALID");
    }

    const consumed = new Set<string>();
    const resolvedPath = path.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (_match, key: string) => {
      if (!Object.hasOwn(input.arguments, key)) throw new RestToolAdapterError("TOOL_PATH_PARAMETER_MISSING");
      const value = input.arguments[key];
      if ((typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ||
          String(value) === "." || String(value) === ".." || String(value).includes("\\") || String(value).includes("%")) {
        throw new RestToolAdapterError("TOOL_PATH_PARAMETER_INVALID");
      }
      consumed.add(key);
      return encodeURIComponent(String(value));
    });
    if (/[{}]/.test(resolvedPath) || resolvedPath.includes("%2f") || resolvedPath.includes("%2F")) {
      throw new RestToolAdapterError("TOOL_EXECUTION_CONFIG_INVALID");
    }

    const remaining = Object.fromEntries(Object.entries(input.arguments).filter(([key]) => !consumed.has(key)));
    const query = method === "GET"
      ? Object.fromEntries(Object.entries(remaining).map(([key, value]) => [key, queryValue(value)]))
      : undefined;
    const body = method === "GET" ? undefined : JSON.stringify(input.arguments);
    const timeoutMs = Math.min(input.config.timeoutMs ?? input.connectionTimeoutMs, input.connectionTimeoutMs);
    const maxResponseBytes = input.config.maxResponseBytes ?? 1_048_576;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 ||
        !Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > 10_000_000) {
      throw new RestToolAdapterError("TOOL_EXECUTION_LIMIT_INVALID");
    }

    return this.connector.request(input.context, {
      baseUrl: input.baseUrl,
      path: resolvedPath,
      method: method as ConnectorHttpMethod,
      ...(query && Object.keys(query).length ? { query } : {}),
      headers: {
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {})
      },
      ...(body !== undefined ? { body } : {}),
      timeoutMs,
      maxResponseBytes,
      ...(input.signal ? { signal: input.signal } : {})
    }, input.auth);
  }
}
