import { randomUUID } from "node:crypto";
import type { Connector, ConnectorAuthContext, ConnectorResponse, TenantContext } from "../../../packages/core/dist/index.js";

export interface TrademarkImportInput {
  readonly context: TenantContext;
  readonly baseUrl: string;
  readonly path: string;
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly importType: string;
  readonly idempotencyKey?: string;
  readonly userId: string;
  readonly agencyId: string;
  readonly agencyName?: string;
  readonly fileField?: string;
  readonly typeField?: string;
  readonly timeoutMs: number;
  readonly maxRequestBytes?: number;
  readonly signal?: AbortSignal;
  readonly propagationHeaders?: Readonly<Record<string, string>>;
  readonly auth: ConnectorAuthContext;
}

export interface TrademarkImportResult {
  readonly status: number;
  readonly body: string;
}

export class TrademarkAdapterError extends Error {
  constructor(
    readonly code: "INVALID_INPUT" | "UPSTREAM_AUTHENTICATION_REQUIRED" |
      "UPSTREAM_AUTHORIZATION_DENIED" | "UPSTREAM_TIMEOUT" | "UPSTREAM_REJECTED" |
      "UPSTREAM_UNAVAILABLE" | "CONNECTOR_FAILURE",
    readonly upstreamStatus?: number
  ) {
    super(code);
    this.name = "TrademarkAdapterError";
  }
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function safeFileName(value: string): string {
  if (!value || value.length > 255 || value.includes("/") || value.includes("\\") ||
      hasControlCharacter(value) || value.includes('"') || value === "." || value === "..") {
    throw new TrademarkAdapterError("INVALID_INPUT");
  }
  return value;
}
function mimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (lower.endsWith(".xls")) return "application/vnd.ms-excel";
  return "application/octet-stream";
}

function field(boundary: string, name: string, value: string): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(name) || hasControlCharacters(value) || value.length > 1024) {
    throw new TrademarkAdapterError("INVALID_INPUT");
  }
  return `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
}

function multipart(input: TrademarkImportInput, boundary: string, fileName: string): Uint8Array {
  const fileField = input.fileField ?? "file";
  const typeField = input.typeField ?? "type";
  const reservedFields = new Set(["userid", "agencyid", "agencyname"]);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(fileField) ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(typeField) ||
      fileField.toLowerCase() === typeField.toLowerCase() ||
      reservedFields.has(fileField.toLowerCase()) ||
      reservedFields.has(typeField.toLowerCase())) {
    throw new TrademarkAdapterError("INVALID_INPUT");
  }
  const prefix = [
    field(boundary, typeField, input.importType),
    field(boundary, "userId", input.userId),
    field(boundary, "agencyId", input.agencyId),
    ...(input.agencyName ? [field(boundary, "agencyName", input.agencyName)] : [])
  ].join("");
  const fileHeader = `--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${fileName}"\r\nContent-Type: ${mimeType(fileName)}\r\n\r\n`;
  const suffix = `\r\n--${boundary}--\r\n`;
  return Buffer.concat([
    Buffer.from(prefix + fileHeader, "utf8"),
    Buffer.from(input.bytes),
    Buffer.from(suffix, "utf8")
  ]);
}

/**
 * 商标仓库批量导入 Adapter。
 * 业务 Token 只能通过 CredentialResolver 生成的 ConnectorAuthContext 注入；
 * Base URL、路径和身份字段均来自服务端连接/部署配置，不接受模型提供。
 */
export class TrademarkImportAdapter {
  constructor(private readonly connector: Connector) {}

  async importExcel(input: TrademarkImportInput): Promise<TrademarkImportResult> {
    let fileName: string;
    try {
      fileName = safeFileName(input.fileName);
      if (!input.bytes.byteLength || input.bytes.byteLength > (input.maxRequestBytes ?? 10_485_760) ||
          !input.importType.trim() || input.importType.length > 100 ||
          !input.userId.trim() || !input.agencyId.trim() ||
          !Number.isInteger(input.timeoutMs) || input.timeoutMs < 250 || input.timeoutMs > 60_000 ||
          !input.path.startsWith("/") || input.path.startsWith("//")) {
        throw new TrademarkAdapterError("INVALID_INPUT");
      }
    } catch (error) {
      if (error instanceof TrademarkAdapterError) throw error;
      throw new TrademarkAdapterError("INVALID_INPUT");
    }

    const propagationHeaders: Record<string, string> = {};
    if (input.idempotencyKey !== undefined) {
      if (!/^[A-Za-z0-9._:-]{1,200}$/.test(input.idempotencyKey)) {
        throw new TrademarkAdapterError("INVALID_INPUT");
      }
      propagationHeaders["idempotency-key"] = input.idempotencyKey;
    }
    for (const [name, value] of Object.entries(input.propagationHeaders ?? {})) {
      const normalized = name.toLowerCase();
      if (!value || hasControlCharacters(value) ||
          (normalized === "x-request-id" && !/^[a-zA-Z0-9._:-]{8,128}$/.test(value)) ||
          (normalized === "traceparent" && !/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/i.test(value)) ||
          !["x-request-id", "traceparent"].includes(normalized)) {
        throw new TrademarkAdapterError("INVALID_INPUT");
      }
      propagationHeaders[normalized] = value;
    }
    const boundary = `----mcp-trademark-${randomUUID().replaceAll("-", "")}`;
    const body = multipart(input, boundary, fileName);
    if (body.byteLength > (input.maxRequestBytes ?? 10_485_760)) {
      throw new TrademarkAdapterError("INVALID_INPUT");
    }

    let response: ConnectorResponse;
    try {
      response = await this.connector.request(input.context, {
        baseUrl: input.baseUrl,
        path: input.path,
        method: "POST",
        headers: { ...propagationHeaders, "content-type": `multipart/form-data; boundary=${boundary}` },
        body,
        timeoutMs: input.timeoutMs,
        maxResponseBytes: 1_048_576,
        ...(input.signal ? { signal: input.signal } : {})
      }, input.auth);
    } catch (error) {
      const connectorCode = error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
      if (input.signal?.aborted || connectorCode === "TIMEOUT" || connectorCode === "REQUEST_ABORTED") {
        throw new TrademarkAdapterError("UPSTREAM_TIMEOUT");
      }
      if (connectorCode === "RATE_LIMITED" || connectorCode === "CONCURRENCY_LIMIT") {
        throw new TrademarkAdapterError("UPSTREAM_UNAVAILABLE");
      }
      if (connectorCode === "REQUEST_TOO_LARGE") {
        throw new TrademarkAdapterError("INVALID_INPUT");
      }
      throw new TrademarkAdapterError("CONNECTOR_FAILURE");
    }

    if (response.status === 401) throw new TrademarkAdapterError("UPSTREAM_AUTHENTICATION_REQUIRED", 401);
    if (response.status === 403) throw new TrademarkAdapterError("UPSTREAM_AUTHORIZATION_DENIED", 403);
    if (response.status === 408) throw new TrademarkAdapterError("UPSTREAM_TIMEOUT", 408);
    if (response.status === 429 || response.status >= 500) {
      throw new TrademarkAdapterError("UPSTREAM_UNAVAILABLE", response.status);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new TrademarkAdapterError("UPSTREAM_REJECTED", response.status);
    }
    return { status: response.status, body: Buffer.from(response.body).toString("utf8") };
  }
}
