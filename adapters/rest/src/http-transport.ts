import https, { type RequestOptions } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";
import { ConnectorError } from "./errors.js";
import type { PinnedAddress } from "./url-policy.js";

export interface TransportRequest {
  readonly url: URL;
  readonly address: PinnedAddress;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly signal?: AbortSignal;
}
export interface TransportResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

const RESPONSE_HEADER_ALLOWLIST = new Set([
  "content-type", "content-length", "etag", "last-modified", "retry-after", "www-authenticate", "location"
]);
function safeResponseHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const normalized = name.toLowerCase();
    if (!RESPONSE_HEADER_ALLOWLIST.has(normalized) || value === undefined) continue;
    result[normalized] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  return result;
}

/** 使用已校验并固定的 DNS 地址发起 HTTPS 请求，不调用自动代理或自动重定向。 */
export function requestHttps(input: TransportRequest): Promise<TransportResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let absoluteTimeout: ReturnType<typeof setTimeout> | undefined;
    const finishError = (error: Error) => {
      if (settled) return;
      settled = true;
      if (absoluteTimeout) clearTimeout(absoluteTimeout);
      reject(error);
    };
    const hostname = input.url.hostname.replace(/^\[|\]$/g, "");
    const requestOptions: RequestOptions = {
      protocol: "https:",
      hostname,
      port: input.url.port ? Number(input.url.port) : 443,
      method: input.method,
      path: input.url.pathname + input.url.search,
      headers: input.headers,
      agent: false,
      family: input.address.family,
      lookup: (_host, _options, callback) => callback(null, input.address.address, input.address.family),
      servername: isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      maxHeaderSize: 16 * 1024,
      signal: input.signal
    };
    const request = https.request(requestOptions, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.byteLength;
        if (size > input.maxResponseBytes) {
          request.destroy();
          finishError(new ConnectorError("RESPONSE_TOO_LARGE", "Connector response exceeded the configured limit"));
          return;
        }
        chunks.push(buffer);
      });
      response.on("end", () => {
        if (settled) return;
        settled = true;
        if (absoluteTimeout) clearTimeout(absoluteTimeout);
        resolve({
          status: response.statusCode ?? 0,
          statusText: response.statusMessage ?? "",
          headers: safeResponseHeaders(response.headers),
          body: Buffer.concat(chunks, size)
        });
      });
      response.on("aborted", () => finishError(new ConnectorError("UPSTREAM_ERROR", "Connector response was interrupted")));
      response.on("error", (error) => finishError(new ConnectorError("UPSTREAM_ERROR", "Connector response was interrupted")));
    });
    absoluteTimeout = setTimeout(() => {
      request.destroy();
      finishError(new ConnectorError("TIMEOUT", "Connector request timed out"));
    }, input.timeoutMs);
    request.setTimeout(input.timeoutMs, () => {
      request.destroy();
      finishError(new ConnectorError("TIMEOUT", "Connector request timed out"));
    });
    request.on("error", (error) => {
      if (input.signal?.aborted) finishError(new ConnectorError("REQUEST_ABORTED", "Connector request was aborted"));
      else finishError(new ConnectorError("UPSTREAM_ERROR", "Connector upstream request failed"));
    });
    if (input.body) request.write(input.body);
    request.end();
  });
}
