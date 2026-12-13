export type ConnectorErrorCode =
  | "INVALID_URL"
  | "UNSAFE_PROTOCOL"
  | "UNSAFE_PORT"
  | "SSRF_BLOCKED"
  | "DNS_RESOLUTION_FAILED"
  | "HEADER_BLOCKED"
  | "RATE_LIMITED"
  | "CONCURRENCY_LIMIT"
  | "TIMEOUT"
  | "REQUEST_TOO_LARGE"
  | "RESPONSE_TOO_LARGE"
  | "REDIRECT_BLOCKED"
  | "REQUEST_ABORTED"
  | "UPSTREAM_ERROR";

/** 可安全映射到 API 错误码的 Connector 异常；不携带 URL、Header 或请求正文。 */
export class ConnectorError extends Error {
  constructor(
    readonly code: ConnectorErrorCode,
    message: string,
    readonly retryAfterMs?: number,
    readonly details?: Readonly<Record<string, string | number | boolean>>,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ConnectorError";
  }
}
