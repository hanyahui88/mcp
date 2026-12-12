import { parse as parseYaml } from "yaml";
import { OpenApiAdapterError } from "./types.js";

/** 与 SEC-01 Connector 默认响应上限保持一致；URL 和文件导入共同使用。 */
export const MAX_DOCUMENT_BYTES = 1024 * 1024;
export const MAX_PATHS = 500;
export const MAX_OPERATIONS = 1000;

export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 转义 JSON Pointer 片段（RFC 6901）。 */
export function escapePointer(value: string): string {
  return value.replace(/~/g, "~0").replace(/\//g, "~1");
}

/**
 * 解析 JSON 或 YAML 文档。
 *
 * 以首个非空白字符推断格式；显式格式错误不会被静默回退，避免把 HTML
 * 错误页当成合法 JSON。文档大小在上层按字节限制。
 */
export function parseOpenApiText(text: string, format?: "json" | "yaml"): unknown {
  const trimmed = text.trim();
  if (!trimmed) throw new OpenApiAdapterError("OPENAPI_EMPTY_DOCUMENT", "OpenAPI 文档为空");
  const selected = format ?? (trimmed.startsWith("{") || trimmed.startsWith("[") ? "json" : "yaml");
  try {
    return selected === "json" ? JSON.parse(trimmed) : parseYaml(trimmed);
  } catch {
    throw new OpenApiAdapterError("OPENAPI_INVALID_DOCUMENT", "OpenAPI 文档不是合法的 JSON/YAML");
  }
}

/** 深度扫描远程 $ref；默认禁止任何非本地引用，防止 SSRF 和不可控解析。 */
export function rejectRemoteRefs(value: unknown, pointer = ""): void {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) rejectRemoteRefs(item, `${pointer}/${index}`);
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value.$ref === "string" && !value.$ref.startsWith("#/")) {
    throw new OpenApiAdapterError("OPENAPI_REMOTE_REF_FORBIDDEN", "OpenAPI 文档包含未授权的远程 $ref", pointer);
  }
  for (const [key, child] of Object.entries(value)) {
    rejectRemoteRefs(child, `${pointer}/${escapePointer(key)}`);
  }
}

/**
 * 校验 OpenAPI 3.x 根结构并返回文档对象。
 * 只支持 3.x；2.0/Swagger 或缺失 paths 的文档直接失败。
 */
export function readOpenApiDocument(text: string, format?: "json" | "yaml"): JsonRecord {
  const parsed = parseOpenApiText(text, format);
  if (!isRecord(parsed)) {
    throw new OpenApiAdapterError("OPENAPI_INVALID_DOCUMENT", "OpenAPI 根节点必须是对象");
  }
  if (typeof parsed.openapi !== "string" || !/^3\.\d+(\.\d+)?$/.test(parsed.openapi)) {
    throw new OpenApiAdapterError("OPENAPI_VERSION_UNSUPPORTED", "只支持 OpenAPI 3.x 文档");
  }
  if (!isRecord(parsed.info) || typeof parsed.info.title !== "string") {
    throw new OpenApiAdapterError("OPENAPI_INVALID_DOCUMENT", "OpenAPI 文档缺少 info.title");
  }
  if (!isRecord(parsed.paths)) {
    throw new OpenApiAdapterError("OPENAPI_INVALID_DOCUMENT", "OpenAPI 文档缺少 paths");
  }
  if (Object.keys(parsed.paths).length > MAX_PATHS) {
    throw new OpenApiAdapterError("OPENAPI_DOCUMENT_TOO_LARGE", "OpenAPI paths 数量超过限制");
  }
  rejectRemoteRefs(parsed);
  return parsed;
}

/**
 * 解析本地 `#/` 引用，并检测循环引用。
 * 引用链用 ref 字符串作为访问栈，避免递归 schema 无限展开。
 */
export function resolveLocalRef(document: JsonRecord, ref: unknown, stack: readonly string[] = []): unknown {
  if (typeof ref !== "string" || !ref.startsWith("#/")) {
    throw new OpenApiAdapterError("OPENAPI_REF_INVALID", "OpenAPI 引用不合法");
  }
  if (stack.includes(ref)) {
    throw new OpenApiAdapterError("OPENAPI_CIRCULAR_REF", "OpenAPI 文档存在循环引用");
  }
  let current: unknown = document;
  for (const rawSegment of ref.slice(2).split("/")) {
    const segment = decodeURIComponent(rawSegment).replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isRecord(current) || !(segment in current)) {
      throw new OpenApiAdapterError("OPENAPI_REF_NOT_FOUND", `OpenAPI 引用不存在：${ref}`);
    }
    current = current[segment];
  }
  if (isRecord(current) && typeof current.$ref === "string") {
    return resolveLocalRef(document, current.$ref, [...stack, ref]);
  }
  return current;
}

/** 允许 OpenAPI 的 $ref 对象；其他对象原样返回。 */
export function dereference(document: JsonRecord, value: unknown, stack: readonly string[] = []): unknown {
  if (!isRecord(value) || typeof value.$ref !== "string") return value;
  return resolveLocalRef(document, value.$ref, stack);
}