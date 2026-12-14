import {
  assertTenantContextActive,
  type Connector,
  type ConnectorAuthContext,
  type ConnectorRequest,
  type ConnectorResponse,
  type TenantContext
} from "../../../packages/core/dist/index.js";
import { ConnectorError } from "./errors.js";
import { requestHttps, type TransportRequest, type TransportResponse } from "./http-transport.js";
import { Semaphore, TenantRateLimiter } from "./semaphore.js";
import {
  buildTargetUrl,
  defaultDnsResolver,
  resolvePinnedAddress,
  validateDestinationUrl,
  type DnsResolver
} from "./url-policy.js";

export interface ConnectorOptions {
  /** 默认只允许标准 HTTPS 端口；额外端口必须由运维显式配置。 */
  readonly allowedPorts?: readonly number[];
  readonly timeoutMs?: number;
  readonly maxRequestBytes?: number;
  readonly maxResponseBytes?: number;
  readonly maxRedirects?: number;
  readonly maxConcurrency?: number;
  readonly maxQueuedRequests?: number;
  readonly requestsPerMinute?: number;
  readonly allowedRequestHeaders?: readonly string[];
  readonly trustedHeaderNames?: readonly string[];
  /** 依赖注入仅用于测试；生产默认使用系统 DNS 和 Node HTTPS。 */
  readonly resolver?: DnsResolver;
  readonly transport?: (input: TransportRequest) => Promise<TransportResponse>;
  readonly now?: () => number;
}

const DEFAULT_REQUEST_HEADERS = [
  "accept", "content-type", "if-match", "if-none-match",
  "idempotency-key", "user-agent", "x-request-id", "traceparent"
];
const DEFAULT_TRUSTED_HEADERS = ["authorization", "cookie", "x-api-key", "token"];
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SAFE_REDIRECT_METHODS = new Set(["GET", "HEAD"]);
const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const ALWAYS_BLOCKED_HEADERS = new Set([
  "host", "authorization", "cookie", "proxy-authorization", "content-length",
  "transfer-encoding", "connection", "upgrade", "proxy-connection", "keep-alive", "te", "trailer"
]);
const NEVER_TRUSTED_HEADERS = new Set([
  "host", "proxy-authorization", "content-length", "transfer-encoding",
  "connection", "upgrade", "proxy-connection", "keep-alive", "te", "trailer"
]);

function hasHeaderControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if ((code < 0x20 && code !== 0x09) || code === 0x7f) return true;
  }
  return false;
}

function validateHeader(name: string, value: string): [string, string] {
  const normalized = name.toLowerCase();
  if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(normalized) ||
      typeof value !== "string" || value.length > 8192 ||
      hasHeaderControlCharacter(value)) {
    throw new ConnectorError("HEADER_BLOCKED", "Connector request contains an invalid header");
  }
  return [normalized, value];
}

function buildHeaders(
  requestHeaders: Readonly<Record<string, string>> | undefined,
  trustedHeaders: Readonly<Record<string, string>> | undefined,
  allowedRequestHeaders: ReadonlySet<string>,
  trustedHeaderNames: ReadonlySet<string>
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(requestHeaders ?? {})) {
    const [normalized, safeValue] = validateHeader(name, value);
    if (!allowedRequestHeaders.has(normalized) || ALWAYS_BLOCKED_HEADERS.has(normalized) ||
        Object.hasOwn(result, normalized)) {
      throw new ConnectorError("HEADER_BLOCKED", "Connector request contains a protected header");
    }
    result[normalized] = safeValue;
  }
  for (const [name, value] of Object.entries(trustedHeaders ?? {})) {
    const [normalized, safeValue] = validateHeader(name, value);
    if (!trustedHeaderNames.has(normalized) || NEVER_TRUSTED_HEADERS.has(normalized) ||
        Object.hasOwn(result, normalized)) {
      throw new ConnectorError("HEADER_BLOCKED", "Connector trusted header is not allowed");
    }
    result[normalized] = safeValue;
  }
  return result;
}

function redirectLocation(response: TransportResponse): string | undefined {
  const value = response.headers.location;
  return value && value.length <= 4096 ? value : undefined;
}

function publicResponseHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const result = { ...headers };
  delete result.location;
  return result;
}

/**
 * 唯一的外部 HTTP 出口。
 *
 * 安全策略：HTTPS only、显式端口白名单、DNS 全量解析校验并固定 socket IP、
 * 每次重定向重新校验、写请求不自动重定向/重试、受保护 Header 分层注入、
 * 租户限流、并发队列上限、超时和请求/响应字节数限制。
 */
export class SecureHttpConnector implements Connector {
  private readonly resolver: DnsResolver;
  private readonly transport: (input: TransportRequest) => Promise<TransportResponse>;
  private readonly allowedPorts: readonly number[];
  private readonly allowedRequestHeaders: ReadonlySet<string>;
  private readonly trustedHeaderNames: ReadonlySet<string>;
  private readonly timeoutMs: number;
  private readonly maxRequestBytes: number;
  private readonly maxResponseBytes: number;
  private readonly maxRedirects: number;
  private readonly semaphore: Semaphore;
  private readonly rateLimiter: TenantRateLimiter;

  constructor(options: ConnectorOptions = {}) {
    this.allowedPorts = Object.freeze([...(options.allowedPorts ?? [443])]);
    if (this.allowedPorts.length === 0 ||
        this.allowedPorts.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) {
      throw new Error("Invalid Connector allowed ports");
    }
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRequestBytes = options.maxRequestBytes ?? 1_048_576;
    this.maxResponseBytes = options.maxResponseBytes ?? 1_048_576;
    this.maxRedirects = options.maxRedirects ?? 3;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 250 || this.timeoutMs > 60_000 ||
        !Number.isInteger(this.maxRequestBytes) || this.maxRequestBytes < 1 ||
        this.maxRequestBytes > 10_485_760 ||
        !Number.isInteger(this.maxResponseBytes) || this.maxResponseBytes < 1 ||
        this.maxResponseBytes > 10_485_760 ||
        !Number.isInteger(this.maxRedirects) || this.maxRedirects < 0 || this.maxRedirects > 5) {
      throw new Error("Invalid Connector request limits");
    }
    this.resolver = options.resolver ?? defaultDnsResolver;
    this.transport = options.transport ?? requestHttps;
    this.allowedRequestHeaders = new Set((options.allowedRequestHeaders ?? DEFAULT_REQUEST_HEADERS).map((name) => name.toLowerCase()));
    this.trustedHeaderNames = new Set((options.trustedHeaderNames ?? DEFAULT_TRUSTED_HEADERS).map((name) => name.toLowerCase()));
    this.semaphore = new Semaphore(options.maxConcurrency ?? 20, options.maxQueuedRequests ?? 100);
    this.rateLimiter = new TenantRateLimiter(options.requestsPerMinute ?? 120, options.now);
  }

  async request(context: TenantContext, request: ConnectorRequest, auth?: ConnectorAuthContext): Promise<ConnectorResponse> {
    assertTenantContextActive(context);
    if (!ALLOWED_METHODS.has(request.method)) {
      throw new ConnectorError("INVALID_URL", "Connector HTTP method is invalid");
    }
    const headers = buildHeaders(
      request.headers,
      auth?.headers,
      this.allowedRequestHeaders,
      this.trustedHeaderNames
    );
    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    const maxResponseBytes = request.maxResponseBytes ?? this.maxResponseBytes;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > this.timeoutMs ||
        !Number.isInteger(maxResponseBytes) || maxResponseBytes < 1 ||
        maxResponseBytes > this.maxResponseBytes) {
      throw new ConnectorError("INVALID_URL", "Connector request limits exceed the configured policy");
    }
    const body = request.body === undefined
      ? undefined
      : typeof request.body === "string" ? Buffer.from(request.body) : Buffer.from(request.body);
    if (body && body.byteLength > this.maxRequestBytes) {
      throw new ConnectorError("REQUEST_TOO_LARGE", "Connector request exceeded the configured limit");
    }
    if ((request.method === "GET" || request.method === "HEAD") && body?.byteLength) {
      throw new ConnectorError("INVALID_URL", "GET and HEAD requests cannot include a body");
    }

    this.rateLimiter.consume(context.tenantId);
    const release = await this.semaphore.acquire();
    try {
      assertTenantContextActive(context);
      if (request.signal?.aborted) {
        throw new ConnectorError("REQUEST_ABORTED", "Connector request was aborted");
      }

      const deadline = Date.now() + timeoutMs;
      let currentUrl = buildTargetUrl(request.baseUrl, request.path, request.query, this.allowedPorts);
      let currentMethod = request.method;
      let currentBody = body;
      let currentHeaders = { ...headers };

      for (let redirectCount = 0; ; redirectCount += 1) {
        if (request.signal?.aborted) {
          throw new ConnectorError("REQUEST_ABORTED", "Connector request was aborted");
        }
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) throw new ConnectorError("TIMEOUT", "Connector request timed out");
        validateDestinationUrl(currentUrl, this.allowedPorts);
        const address = await resolvePinnedAddress(currentUrl, this.resolver, Math.min(5_000, remainingMs));
        const transportTimeoutMs = deadline - Date.now();
        if (transportTimeoutMs <= 0) throw new ConnectorError("TIMEOUT", "Connector request timed out");
        const response = await this.transport({
          url: currentUrl,
          address,
          method: currentMethod,
          headers: currentHeaders,
          ...(currentBody !== undefined ? { body: currentBody } : {}),
          timeoutMs: transportTimeoutMs,
          maxResponseBytes,
          ...(request.signal ? { signal: request.signal } : {})
        });

        if (response.body.byteLength > maxResponseBytes) {
          throw new ConnectorError("RESPONSE_TOO_LARGE", "Connector response exceeded the configured limit");
        }
        if (!REDIRECT_STATUSES.has(response.status)) {
          return Object.freeze({
            url: currentUrl.origin + currentUrl.pathname,
            status: response.status,
            statusText: response.statusText,
            headers: Object.freeze(publicResponseHeaders(response.headers)),
            body: response.body
          });
        }

        const location = redirectLocation(response);
        if (!location || redirectCount >= this.maxRedirects ||
            !SAFE_REDIRECT_METHODS.has(currentMethod)) {
          throw new ConnectorError("REDIRECT_BLOCKED", "Connector redirect is not allowed");
        }

        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
          validateDestinationUrl(nextUrl, this.allowedPorts);
        } catch (error) {
          if (error instanceof ConnectorError) throw error;
          throw new ConnectorError("REDIRECT_BLOCKED", "Connector redirect target is invalid");
        }
        if (nextUrl.origin !== currentUrl.origin) {
          // 凭证不得随跨 Origin 重定向发送到另一个服务。
          currentHeaders = Object.fromEntries(
            Object.entries(currentHeaders).filter(([name]) =>
              !this.trustedHeaderNames.has(name) && name !== "authorization" && name !== "cookie"
            )
          );
        }
        currentUrl = nextUrl;
        currentMethod = currentMethod === "HEAD" ? "HEAD" : "GET";
        currentBody = undefined;
        delete currentHeaders["content-type"];
      }
    } finally {
      release();
    }
  }
}
