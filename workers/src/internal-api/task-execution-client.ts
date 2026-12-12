import { InternalServiceAuthenticator } from "@mcp/contracts";

export interface WorkerTaskExecutionInput {
  readonly tenantId: string;
  readonly userId: string;
  readonly taskId: string;
  readonly workerId: string;
  readonly requestId: string;
}
export interface WorkerOpenApiImportInput {
  readonly tenantId: string;
  readonly importId: string;
  readonly workerId: string;
  readonly requestId: string;
}
export interface WorkerInternalApiConfig {
  readonly baseUrl: string;
  readonly secret: string;
  readonly audience: string;
  readonly serviceId: "worker";
  readonly issuer: string;
  readonly timeoutMs: number;
}
export class WorkerInternalApiError extends Error {
  readonly retryable: boolean;
  constructor(readonly code: string, retryable: boolean) {
    super(code);
    this.name = "WorkerInternalApiError";
    this.retryable = retryable;
  }
}
export function parseWorkerInternalApiConfig(env: NodeJS.ProcessEnv = process.env): WorkerInternalApiConfig {
  const baseUrl = env.WEB_INTERNAL_URL?.trim();
  const secret = env.INTERNAL_SERVICE_SECRET;
  const audience = env.INTERNAL_SERVICE_AUDIENCE?.trim() || "mcp-web-internal";
  const issuer = env.INTERNAL_SERVICE_ISSUER?.trim() || "mcp-server";
  const timeoutMs = Number(env.WORKER_INTERNAL_API_TIMEOUT_MS ?? "15000");
  if (!baseUrl) throw new Error("Missing WEB_INTERNAL_URL");
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("INTERNAL_SERVICE_SECRET must contain at least 32 bytes");
  }
  return { baseUrl, secret, audience, serviceId: "worker", issuer, timeoutMs };
}

/** Worker 只提交任务引用；Web 根据数据库中的 running Task 重建工具名和输入。 */
export class WorkerInternalApiClient {
  private readonly authenticator: InternalServiceAuthenticator;
  private readonly baseUrl: URL;
  constructor(
    private readonly config: WorkerInternalApiConfig,
    private readonly fetcher: typeof fetch = fetch
  ) {
    this.baseUrl = validateBaseUrl(config.baseUrl);
    if (Buffer.byteLength(config.secret, "utf8") < 32) throw new Error("INTERNAL_SERVICE_SECRET must contain at least 32 bytes");
    if (!config.audience.trim() || !config.issuer.trim()) throw new Error("Worker internal API identity is invalid");
    if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 1_000 || config.timeoutMs > 60_000) {
      throw new Error("WORKER_INTERNAL_API_TIMEOUT_MS must be between 1000 and 60000");
    }
    this.authenticator = new InternalServiceAuthenticator({
      secret: config.secret, audience: config.audience, issuer: config.issuer, ttlSeconds: 60
    });
  }
  async executeOpenApiImport(input: WorkerOpenApiImportInput): Promise<unknown> {
    const path = "/internal/v1/openapi/imports/execute";
    const url = new URL(path, this.baseUrl);
    const body = JSON.stringify({ importId: input.importId });
    const token = this.authenticator.createToken({
      serviceId: this.config.serviceId, tenantId: input.tenantId,
      userId: "00000000-0000-4000-8000-000000000008",
      issuer: "worker.internal", subject: `worker:${input.workerId}`,
      scopes: ["openapi:import"], requestId: input.requestId, method: "POST", path, body
    });
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-request-id": input.requestId
        },
        body,
        signal: AbortSignal.timeout(this.config.timeoutMs),
        redirect: "error"
      });
    } catch (error) {
      const code = error instanceof Error && error.name === "TimeoutError"
        ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNAVAILABLE";
      throw new WorkerInternalApiError(code, true);
    }
    let envelope: unknown;
    try { envelope = await response.json(); } catch {
      throw new WorkerInternalApiError("WORKER_INTERNAL_RESPONSE_INVALID", response.status >= 500);
    }
    if (!response.ok || !isRecord(envelope) || envelope.code !== 0 ||
        !isRecord(envelope.data) || typeof envelope.data.status !== "string") {
      const code = isRecord(envelope) && typeof envelope.code === "string"
        ? envelope.code : "WORKER_INTERNAL_IMPORT_FAILED";
      throw new WorkerInternalApiError(code, response.status === 429 || response.status >= 500);
    }
    return envelope.data;
  }

  async executeTask(input: WorkerTaskExecutionInput): Promise<unknown> {
    const path = "/internal/v1/tasks/execute";
    const url = new URL(path, this.baseUrl);
    const body = JSON.stringify({ taskId: input.taskId });
    const token = this.authenticator.createToken({
      serviceId: this.config.serviceId, tenantId: input.tenantId, userId: input.userId,
      issuer: "worker.internal", subject: `worker:${input.workerId}`,
      scopes: ["tasks:execute"], requestId: input.requestId, method: "POST", path, body
    });
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-request-id": input.requestId
        },
        body,
        signal: AbortSignal.timeout(this.config.timeoutMs),
        redirect: "error"
      });
    } catch (error) {
      const code = error instanceof Error && error.name === "TimeoutError"
        ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNAVAILABLE";
      throw new WorkerInternalApiError(code, true);
    }
    let envelope: unknown;
    try { envelope = await response.json(); } catch {
      throw new WorkerInternalApiError("WORKER_INTERNAL_RESPONSE_INVALID", response.status >= 500);
    }
    if (!response.ok || !isRecord(envelope) || envelope.code !== 0 ||
        !isRecord(envelope.data) || !("output" in envelope.data)) {
      const code = isRecord(envelope) && typeof envelope.code === "string"
        ? envelope.code : "WORKER_INTERNAL_EXECUTION_FAILED";
      throw new WorkerInternalApiError(code, response.status === 429 || response.status >= 500);
    }
    return envelope.data.output;
  }
}
function validateBaseUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("WEB_INTERNAL_URL is invalid"); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      (url.protocol === "https:" && url.port && url.port !== "443") ||
      url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
    throw new Error("WEB_INTERNAL_URL must use HTTPS without credentials, query, or fragment");
  }
  return new URL(url.toString().replace(/\/$/, ""));
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
