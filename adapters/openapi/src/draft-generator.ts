import {
  MAX_OPERATIONS,
  dereference,
  escapePointer,
  isRecord,
  readOpenApiDocument,
  type JsonRecord
} from "./document.js";
import {
  OpenApiAdapterError,
  type OpenApiCandidate,
  type OpenApiHttpMethod,
  type OpenApiImportOptions,
  type OpenApiImportResult,
  type OpenApiIssue,
  type OpenApiToolDraft
} from "./types.js";

const SUPPORTED_METHODS: Readonly<Record<string, OpenApiHttpMethod>> = {
  get: "GET", head: "HEAD", post: "POST", put: "PUT", patch: "PATCH", delete: "DELETE"
};
const UNSUPPORTED_METHODS = new Set(["options", "trace"]);
const WRITE_METHODS = new Set<OpenApiHttpMethod>(["POST", "PUT", "PATCH", "DELETE"]);
const BODY_METHODS = new Set<OpenApiHttpMethod>(["POST", "PUT", "PATCH"]);
const NAMESPACE = /^[a-z][a-z0-9_-]{0,99}$/;
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/;
const PLACEHOLDER = /\{([^{}]+)\}/g;
const RESERVED_PROPERTY = new Set([
  "tenantid", "userid", "clientid", "authorizationid", "credentialid",
  "providercredentialid", "connectionid", "baseurl", "authorization", "cookie"
]);
const SUPPORTED_SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array"]);
const UNSUPPORTED_SCHEMA_KEYWORDS = ["oneOf", "anyOf", "allOf", "not", "if", "then", "else"];
const MAX_SCHEMA_DEPTH = 8;
const MAX_PROPERTIES = 100;

class UnsupportedOperationError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "UnsupportedOperationError";
  }
}

interface OperationEntry {
  readonly path: string;
  readonly method: OpenApiHttpMethod;
  readonly operation: JsonRecord;
  readonly pathItem: JsonRecord;
  readonly pointer: string;
}

interface ParameterEntry {
  readonly name: string;
  readonly location: string;
  readonly required: boolean;
  readonly schema: unknown;
  readonly pointer: string;
}

interface InputAccumulator {
  readonly properties: Record<string, unknown>;
  readonly required: Set<string>;
}

function riskFor(method: OpenApiHttpMethod): "low" | "medium" | "high" {
  if (method === "GET" || method === "HEAD") return "low";
  return method === "DELETE" ? "high" : "medium";
}

function sanitizeName(value: string): string {
  const normalized = value.replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^[^A-Za-z0-9]+/, "").slice(0, 160);
  return normalized || "operation";
}

/** 派生的 Tool 名称在同一导入批次内去重，避免覆盖已生成的 Draft。 */
function allocateName(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let index = 2;
  while (used.has(`${base}_${index}`)) index += 1;
  const name = `${base}_${index}`.slice(0, 160);
  used.add(name);
  return name;
}

function operationSelected(entry: OperationEntry, options: OpenApiImportOptions): boolean {
  if (options.includeOperations?.length) {
    const operationId = typeof entry.operation.operationId === "string" ? entry.operation.operationId : "";
    const key = `${entry.method} ${entry.path}`;
    if (!options.includeOperations.some((item) => item === operationId || item.toUpperCase() === key.toUpperCase())) {
      return false;
    }
  }
  const tags = Array.isArray(entry.operation.tags) ? entry.operation.tags : [];
  if (options.excludeTags?.length && tags.some((tag) => options.excludeTags?.includes(String(tag)))) return false;
  return true;
}

/** 展平 paths 下的操作；不支持的 OPTIONS/TRACE 记录为定位错误。 */
function collectOperations(document: JsonRecord, errors: OpenApiIssue[]): OperationEntry[] {
  const entries: OperationEntry[] = [];
  const paths = document.paths as JsonRecord;
  for (const [path, rawPathItem] of Object.entries(paths)) {
    const pathPointer = `/paths/${escapePointer(path)}`;
    let pathItem: unknown;
    try {
      pathItem = dereference(document, rawPathItem);
    } catch (error) {
      errors.push(toIssue(pathPointer, error));
      continue;
    }
    if (!isRecord(pathItem)) {
      errors.push({ pointer: pathPointer, code: "OPENAPI_PATH_INVALID", message: "Path Item 必须是对象" });
      continue;
    }
    for (const [methodKey, operation] of Object.entries(pathItem)) {
      if (UNSUPPORTED_METHODS.has(methodKey)) {
        errors.push({
          pointer: `${pathPointer}/${methodKey}`, code: "OPENAPI_METHOD_UNSUPPORTED",
          message: `暂不支持 ${methodKey.toUpperCase()} 操作`
        });
        continue;
      }
      const method = SUPPORTED_METHODS[methodKey];
      if (!method) continue;
      if (!isRecord(operation)) {
        errors.push({
          pointer: `${pathPointer}/${methodKey}`, code: "OPENAPI_OPERATION_INVALID",
          message: "Operation 必须是对象"
        });
        continue;
      }
      entries.push({ path, method, operation, pathItem, pointer: `${pathPointer}/${methodKey}` });
      if (entries.length > MAX_OPERATIONS) {
        throw new OpenApiAdapterError("OPENAPI_DOCUMENT_TOO_LARGE", "OpenAPI 操作数量超过限制");
      }
    }
  }
  return entries;
}

function toIssue(pointer: string, error: unknown): OpenApiIssue {
  if (error instanceof OpenApiAdapterError) return { pointer, code: error.code, message: error.message };
  if (error instanceof UnsupportedOperationError) {
    return { pointer, code: "OPENAPI_OPERATION_UNSUPPORTED", message: error.reason };
  }
  return { pointer, code: "OPENAPI_OPERATION_UNSUPPORTED", message: "Operation 解析失败" };
}

function requireReference<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new OpenApiAdapterError("OPENAPI_REF_INVALID", message);
  return value;
}

/** 合并 Path Item 与 Operation 参数，并拒绝重复定义与远程/循环引用。 */
function collectParameters(document: JsonRecord, entry: OperationEntry): ParameterEntry[] {
  const merged: Array<{ name: string; location: string; required: boolean; schema: unknown }> = [];
  const seen = new Set<string>();
  const rawGroups = [entry.pathItem.parameters, entry.operation.parameters];
  for (const rawGroup of rawGroups) {
    if (rawGroup === undefined) continue;
    if (!Array.isArray(rawGroup)) throw new UnsupportedOperationError("parameters 必须是数组");
    for (const [index, raw] of rawGroup.entries()) {
      const parameter = dereference(document, raw);
      if (!isRecord(parameter) || typeof parameter.name !== "string" || typeof parameter.in !== "string") {
        throw new OpenApiAdapterError("OPENAPI_PARAMETER_INVALID", "参数定义不合法",
          `${entry.pointer}/parameters/${index}`);
      }
      const key = `${parameter.in}:${parameter.name}`;
      if (seen.has(key)) throw new UnsupportedOperationError(`参数重复定义：${key}`);
      seen.add(key);
      merged.push({
        name: parameter.name,
        location: parameter.in,
        required: parameter.required === true,
        schema: requireReference(parameter.schema, `参数 ${parameter.name} 缺少 schema`)
      });
    }
  }
  return merged.map((item) => ({
    name: item.name, location: item.location, required: item.required,
    schema: item.schema, pointer: `${entry.pointer}/parameters`
  }));
}

function assertPathMatches(path: string, parameters: ParameterEntry[]): void {
  if (!path.startsWith("/") || path.startsWith("//") || path.length > 1024 || /[\\?#]/.test(path)) {
    throw new UnsupportedOperationError("Path 不合法或包含查询串");
  }
  const placeholders = new Set([...path.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ""));
  const pathParameters = parameters.filter((item) => item.location === "path");
  for (const name of placeholders) {
    if (!pathParameters.some((item) => item.name === name)) {
      throw new UnsupportedOperationError(`路径参数 ${name} 缺少定义`);
    }
  }
  for (const parameter of pathParameters) {
    if (!parameter.required || !placeholders.has(parameter.name)) {
      throw new UnsupportedOperationError(`路径参数 ${parameter.name} 未在 Path 中使用或未标记 required`);
    }
  }
}

/** 将 OpenAPI Schema 收敛为 Registry/BE-07 支持的受限 JSON Schema。 */
function toConstrainedSchema(
  document: JsonRecord, value: unknown, pointer: string, stack: readonly string[] = [], depth = 0
): Record<string, unknown> {
  if (depth > MAX_SCHEMA_DEPTH) throw new OpenApiAdapterError("OPENAPI_SCHEMA_TOO_DEEP", "Schema 嵌套超过限制", pointer);
  const ref = isRecord(value) && typeof value.$ref === "string" ? value.$ref : null;
  const resolved = ref ? resolveSchemaRef(document, ref, stack, pointer) : value;
  const nextStack = ref ? [...stack, ref] : stack;
  if (!isRecord(resolved)) throw new OpenApiAdapterError("OPENAPI_SCHEMA_INVALID", "Schema 必须是对象", pointer);
  if (UNSUPPORTED_SCHEMA_KEYWORDS.some((keyword) => keyword in resolved)) {
    throw new UnsupportedOperationError("Schema 使用不支持的组合关键字（oneOf/anyOf/allOf/not）");
  }
  const type = normalizeSchemaType(resolved, pointer);
  const output: Record<string, unknown> = { type };
  if (typeof resolved.description === "string") output.description = resolved.description.slice(0, 1000);
  copyNumericKeywords(resolved, output);
  if (resolved.enum !== undefined) output.enum = normalizeEnum(resolved.enum, pointer);
  if (resolved.pattern !== undefined) {
    if (typeof resolved.pattern !== "string" || resolved.pattern.length > 256) {
      throw new OpenApiAdapterError("OPENAPI_SCHEMA_INVALID", "pattern 不合法", pointer);
    }
    try { new RegExp(resolved.pattern); } catch { throw new OpenApiAdapterError("OPENAPI_SCHEMA_INVALID", "pattern 不合法", pointer); }
    output.pattern = resolved.pattern;
  }
  if (type === "object") {
    output.properties = toProperties(document, resolved, pointer, nextStack, depth);
    const required = requiredProperties(resolved.required, output.properties as Record<string, unknown>, pointer);
    if (required.length) output.required = required;
    output.additionalProperties = false;
  }
  if (type === "array") {
    if (resolved.items === undefined) throw new OpenApiAdapterError("OPENAPI_SCHEMA_INVALID", "数组缺少 items", pointer);
    output.items = toConstrainedSchema(document, resolved.items, `${pointer}/items`, nextStack, depth + 1);
  }
  return output;
}

function resolveSchemaRef(document: JsonRecord, ref: string, stack: readonly string[], pointer: string): unknown {
  try {
    return dereference(document, { $ref: ref }, stack);
  } catch (error) {
    if (error instanceof OpenApiAdapterError) throw error;
    throw new OpenApiAdapterError("OPENAPI_REF_INVALID", "Schema 引用不合法", pointer);
  }
}

function normalizeSchemaType(schema: JsonRecord, pointer: string): string {
  if (Array.isArray(schema.type)) {
    const types = schema.type.filter((item) => item !== "null");
    if (types.length !== 1) throw new UnsupportedOperationError("Schema type 联合类型暂不支持");
    schema = { ...schema, type: types[0] };
  }
  const type = schema.type ?? (schema.properties ? "object" : schema.items ? "array" : "string");
  if (typeof type !== "string" || !SUPPORTED_SCHEMA_TYPES.has(type)) {
    throw new OpenApiAdapterError("OPENAPI_SCHEMA_INVALID", "Schema type 不受支持", pointer);
  }
  return type;
}

function copyNumericKeywords(input: JsonRecord, output: Record<string, unknown>): void {
  for (const key of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"] as const) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== "number" || !Number.isFinite(input[key])) {
        throw new OpenApiAdapterError("OPENAPI_SCHEMA_INVALID", `${key} 必须是数字`);
      }
      output[key] = input[key];
    }
  }
}

function normalizeEnum(value: unknown, pointer: string): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    throw new OpenApiAdapterError("OPENAPI_SCHEMA_INVALID", "enum 必须是非空数组且不超过 100 项", pointer);
  }
  return value;
}

function toProperties(
  document: JsonRecord, schema: JsonRecord, pointer: string, stack: readonly string[], depth: number
): Record<string, unknown> {
  if (schema.properties === undefined) return {};
  if (!isRecord(schema.properties)) throw new OpenApiAdapterError("OPENAPI_SCHEMA_INVALID", "properties 不合法", pointer);
  const entries = Object.entries(schema.properties);
  if (entries.length > MAX_PROPERTIES) throw new OpenApiAdapterError("OPENAPI_SCHEMA_TOO_LARGE", "属性数量超过限制", pointer);
  const properties: Record<string, unknown> = {};
  for (const [name, property] of entries) {
    if (RESERVED_PROPERTY.has(name.toLowerCase())) {
      throw new UnsupportedOperationError(`参数名 ${name} 由平台管理，不能导入为业务参数`);
    }
    properties[name] = toConstrainedSchema(
      document, property, `${pointer}/properties/${escapePointer(name)}`, stack, depth + 1
    );
  }
  return properties;
}

function requiredProperties(value: unknown, properties: Record<string, unknown>, pointer: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new OpenApiAdapterError("OPENAPI_SCHEMA_INVALID", "required 不合法", pointer);
  }
  return value.filter((item): item is string => typeof item === "string" && item in properties);
}

function mergeParameter(
  document: JsonRecord, parameter: ParameterEntry, input: InputAccumulator
): void {
  if (parameter.location === "header" || parameter.location === "cookie") {
    throw new UnsupportedOperationError(`暂不支持 ${parameter.location} 参数：${parameter.name}`);
  }
  if (parameter.location !== "path" && parameter.location !== "query") {
    throw new UnsupportedOperationError(`未知参数位置：${parameter.location}`);
  }
  if (parameter.name in input.properties) throw new UnsupportedOperationError(`参数名冲突：${parameter.name}`);
  if (RESERVED_PROPERTY.has(parameter.name.toLowerCase())) {
    throw new UnsupportedOperationError(`参数名 ${parameter.name} 由平台管理`);
  }
  const schema = toConstrainedSchema(document, parameter.schema, parameter.pointer);
  if (parameter.location === "path" && !["string", "number", "integer", "boolean"].includes(String(schema.type))) {
    throw new UnsupportedOperationError(`路径参数 ${parameter.name} 必须是标量`);
  }
  input.properties[parameter.name] = schema;
  if (parameter.required) input.required.add(parameter.name);
}

function applyRequestBody(
  document: JsonRecord, entry: OperationEntry, input: InputAccumulator
): "application/json" | "application/x-www-form-urlencoded" {
  if (entry.operation.requestBody === undefined) return "application/json";
  if (!BODY_METHODS.has(entry.method)) throw new UnsupportedOperationError("该 HTTP 方法不支持请求体");
  const rawBody = dereference(document, entry.operation.requestBody);
  if (!isRecord(rawBody) || !isRecord(rawBody.content)) {
    throw new OpenApiAdapterError("OPENAPI_REQUEST_BODY_INVALID", "requestBody 不合法", `${entry.pointer}/requestBody`);
  }
  const content = rawBody.content as JsonRecord;
  const chosen = pickBodyContentType(content);
  const media = content[chosen.key];
  if (!isRecord(media)) throw new OpenApiAdapterError("OPENAPI_REQUEST_BODY_INVALID", "requestBody content 不合法");
  const schema = toConstrainedSchema(document, media.schema, `${entry.pointer}/requestBody/content`);
  if (schema.type !== "object") throw new UnsupportedOperationError("请求体 Schema 必须是对象");
  const properties = isRecord(schema.properties) ? schema.properties : {};
  for (const [name, property] of Object.entries(properties)) {
    if (name in input.properties) throw new UnsupportedOperationError(`请求体参数名冲突：${name}`);
    input.properties[name] = property;
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const name of required) if (typeof name === "string") input.required.add(name);
  return chosen.contentType;
}

function pickBodyContentType(content: JsonRecord): {
  key: string;
  contentType: "application/json" | "application/x-www-form-urlencoded";
} {
  if ("application/json" in content) return { key: "application/json", contentType: "application/json" };
  const jsonKey = Object.keys(content).find((item) => item.endsWith("+json"));
  if (jsonKey) return { key: jsonKey, contentType: "application/json" };
  if ("application/x-www-form-urlencoded" in content) {
    return { key: "application/x-www-form-urlencoded", contentType: "application/x-www-form-urlencoded" };
  }
  throw new UnsupportedOperationError("请求体 Content-Type 暂不支持");
}

function buildDraft(
  document: JsonRecord, entry: OperationEntry, options: OpenApiImportOptions, used: Set<string>
): OpenApiToolDraft {
  const parameters = collectParameters(document, entry);
  assertPathMatches(entry.path, parameters);
  const input: InputAccumulator = { properties: {}, required: new Set() };
  for (const parameter of parameters) mergeParameter(document, parameter, input);
  if (BODY_METHODS.has(entry.method) && parameters.some((item) => item.location === "query")) {
    throw new UnsupportedOperationError("写操作的 Query 参数暂不支持");
  }
  const contentType = applyRequestBody(document, entry, input);
  const riskLevel = riskFor(entry.method);
  const base = typeof entry.operation.operationId === "string" && entry.operation.operationId.trim()
    ? entry.operation.operationId
    : `${entry.method}_${entry.path}`;
  const name = allocateName(sanitizeName(base), used);
  if (!TOOL_NAME.test(name)) throw new UnsupportedOperationError("无法生成合法 Tool 名称");
  return {
    namespace: options.namespace,
    internalName: name,
    externalName: name,
    description: operationDescription(entry.operation),
    riskLevel,
    connectionId: options.connectionId ?? null,
    inputSchema: {
      type: "object",
      properties: input.properties,
      ...(input.required.size ? { required: [...input.required] } : {}),
      additionalProperties: false
    },
    executionConfig: {
      method: entry.method,
      path: entry.path,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.maxResponseBytes !== undefined ? { maxResponseBytes: options.maxResponseBytes } : {}),
      ...(BODY_METHODS.has(entry.method) ? { contentType } : {})
    },
    responseMapping: null,
    confirmationPolicy: { required: riskLevel === "high" },
    idempotencyPolicy: { enabled: WRITE_METHODS.has(entry.method) }
  };
}

function operationDescription(operation: JsonRecord): string {
  const description = typeof operation.description === "string" ? operation.description.trim() : "";
  const summary = typeof operation.summary === "string" ? operation.summary.trim() : "";
  return (description || summary || "Imported OpenAPI operation").slice(0, 2000);
}

/**
 * 解析 OpenAPI 文档并生成待审核 Tool Draft。
 *
 * 单个操作不支持或解析失败不会中断整份文档；错误带 JSON Pointer，调用方可
 * 定位并修正后重试。生成的 Draft 只包含受支持的执行配置，绝不自动发布。
 */
export function buildOpenApiDrafts(
  document: JsonRecord, options: OpenApiImportOptions
): OpenApiImportResult {
  if (!NAMESPACE.test(options.namespace)) {
    throw new OpenApiAdapterError("OPENAPI_NAMESPACE_INVALID", "Tool namespace 不合法");
  }
  const errors: OpenApiIssue[] = [];
  const candidates: OpenApiCandidate[] = [];
  const drafts: OpenApiToolDraft[] = [];
  const used = new Set<string>();
  const info = isRecord(document.info) ? document.info : {};
  const title = typeof info.title === "string" ? info.title : "OpenAPI Import";
  const version = typeof info.version === "string" ? info.version : "";
  for (const entry of collectOperations(document, errors)) {
    if (!operationSelected(entry, options)) continue;
    const operationId = typeof entry.operation.operationId === "string" ? entry.operation.operationId : "";
    try {
      const draft = buildDraft(document, entry, options, used);
      drafts.push(draft);
      candidates.push({
        operationId: operationId || draft.externalName,
        method: entry.method, path: entry.path,
        summary: typeof entry.operation.summary === "string" ? entry.operation.summary : "",
        tags: Array.isArray(entry.operation.tags) ? entry.operation.tags.map(String) : [],
        riskLevel: draft.riskLevel, supported: true
      });
    } catch (error) {
      const issue = toIssue(entry.pointer, error);
      errors.push(issue);
      candidates.push({
        operationId: operationId || `${entry.method}_${entry.path}`,
        method: entry.method, path: entry.path,
        summary: typeof entry.operation.summary === "string" ? entry.operation.summary : "",
        tags: Array.isArray(entry.operation.tags) ? entry.operation.tags.map(String) : [],
        riskLevel: riskFor(entry.method), supported: false, unsupportedReason: issue.message
      });
    }
  }
  if (candidates.length === 0 && errors.length === 0) {
    errors.push({ pointer: "/paths", code: "OPENAPI_NO_OPERATIONS", message: "文档未包含可导入的操作" });
  }
  return { title, version, candidates, drafts, errors };
}

/** 一步完成“解析 + 生成”；URL/文件来源由 Web 层负责读取。 */
export function importOpenApi(
  text: string, options: OpenApiImportOptions, format?: "json" | "yaml"
): OpenApiImportResult {
  return buildOpenApiDrafts(readOpenApiDocument(text, format), options);
}