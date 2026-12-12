import type { ConnectorResponse } from "@mcp/core";
import { ToolExecutionServiceError } from "./tool-execution-errors";
import type { ResponseMapping } from "./execution-types";

const SENSITIVE_KEY = /secret|token|password|authorization|cookie|credential|api.?key|private.?key|session/i;
const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_DEPTH = 12;
const MAX_NODES = 20_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 读取响应 Content-Type；缺失时返回空字符串并按文本处理。 */
function responseContentType(response: ConnectorResponse): string {
  const entry = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "content-type");
  return entry?.[1].toLowerCase() ?? "";
}

/** 二进制响应只返回受限元数据，不把原始字节塞入模型上下文。 */
function binaryOutput(response: ConnectorResponse, contentType: string): Record<string, unknown> {
  return {
    contentType,
    sizeBytes: response.body.byteLength,
    base64: Buffer.from(response.body).toString("base64")
  };
}

/** JSON 解析失败返回稳定错误码，不回显上游原文。 */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ToolExecutionServiceError("UPSTREAM_RESPONSE_INVALID", 502, "上游响应不是合法 JSON");
  }
}

/** 按 Tool 的响应映射解析响应正文；不返回上游 Header，避免 Cookie 等敏感信息泄漏。 */
export function parseUpstreamBody(response: ConnectorResponse, mapping: ResponseMapping): unknown {
  if (response.body.byteLength === 0) return null;
  const contentType = responseContentType(response);
  const text = Buffer.from(response.body).toString("utf8");
  if (mapping.bodyFormat === "json") return parseJson(text);
  if (mapping.bodyFormat === "text") return text;
  if (contentType.includes("json")) return parseJson(text);
  if (/^(image|audio|video)\/|application\/(octet-stream|pdf|zip)/.test(contentType)) {
    return binaryOutput(response, contentType);
  }
  return text;
}

export function selectMappingPath(value: unknown, path: readonly string[] | null): unknown {
  if (!path) return value;
  let current = value;
  for (const segment of path) {
    if (!isRecord(current) || !(segment in current)) {
      throw new ToolExecutionServiceError("UPSTREAM_RESPONSE_MAPPING_FAILED", 502,
        "上游响应缺少响应映射指定的字段");
    }
    current = current[segment];
  }
  return current;
}

/**
 * 递归脱敏响应对象。
 *
 * 默认按字段名屏蔽凭证类字段，并丢弃原型污染键；额外字段名来自已发布 Tool 的
 * 响应映射。达到深度或节点预算时截断/拒绝，避免恶意响应耗尽内存。
 */
export function sanitizeToolOutput(value: unknown, extraSensitiveFields: readonly string[] = []): unknown {
  const sensitive = new Set(extraSensitiveFields.map((field) => field.toLowerCase()));
  let nodes = 0;

  const walk = (current: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > MAX_NODES) {
      throw new ToolExecutionServiceError("RESPONSE_TOO_LARGE", 413, "上游响应结构超过允许的节点数量");
    }
    if (depth > MAX_DEPTH) return "[TRUNCATED]";
    if (Array.isArray(current)) return current.map((item) => walk(item, depth + 1));
    if (!isRecord(current)) return current;
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(current)) {
      if (UNSAFE_KEYS.has(key)) continue;
      result[key] = SENSITIVE_KEY.test(key) || sensitive.has(key.toLowerCase())
        ? "[REDACTED]"
        : walk(child, depth + 1);
    }
    return result;
  };

  return walk(value, 0);
}