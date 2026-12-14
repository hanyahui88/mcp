import type { ConnectorHttpMethod, ConnectorRequest } from "@mcp/core";
import { ToolExecutionServiceError, invalidArguments, invalidExecutionConfig } from "./tool-execution-errors";
import type {
  ExecutableConnection,
  ExecutableTool,
  ResponseMapping,
  RestExecutionPlan
} from "./execution-types";

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const EXECUTION_KEYS = new Set(["connectionId", "method", "path", "timeoutMs", "maxResponseBytes", "contentType", "adapter", "agencyId", "upstreamUserId", "agencyName", "fileField", "typeField"]);
const CONTENT_TYPES = new Set(["application/json", "application/x-www-form-urlencoded"]);
const BODY_FORMATS = new Set(["auto", "json", "text"]);
const PLACEHOLDER = /\{([A-Za-z0-9_.-]+)\}/g;

/** 拒绝 Header/Path/Query 中的控制字符，避免请求走私和日志注入。 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPrimitive(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** 拒绝未在版本快照契约中声明的配置字段，避免静默忽略配置。 */
function rejectUnknownKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, code: string): void {
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new ToolExecutionServiceError(code, 400, "Tool 执行配置包含不支持的字段");
  }
}

/** HTTP 方法来自可信版本快照，并归一化为大写白名单值。 */
function normalizeMethod(value: unknown): ConnectorHttpMethod {
  const method = typeof value === "string" ? value.toUpperCase() : "";
  if (!METHODS.has(method)) throw invalidExecutionConfig("Tool 执行配置的 HTTP Method 不合法");
  return method as ConnectorHttpMethod;
}

/** Path 必须是相对路径，不能覆盖 Base URL 或引入查询串/片段。 */
function normalizePath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") ||
      value.length > 1024 || value.includes("://") || value.includes("\\") ||
      value.includes("?") || value.includes("#") || hasControlCharacter(value)) {
    throw invalidExecutionConfig("Tool 执行配置的 Path 不合法");
  }
  return value;
}

/** 校验可选整数限制；未配置时返回 undefined 并使用部署默认值。 */
function optionalInteger(value: unknown, min: number, max: number, message: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max) {
    throw invalidExecutionConfig(message);
  }
  return Number(value);
}

/** 只允许结构化 JSON 和表单两种 Body 编码。 */
function normalizeContentType(value: unknown): RestExecutionPlan["contentType"] {
  if (value === undefined) return "application/json";
  if (typeof value !== "string" || !CONTENT_TYPES.has(value)) {
    throw invalidExecutionConfig("Tool 执行配置的 Content-Type 不合法");
  }
  return value as RestExecutionPlan["contentType"];
}

/** 解析确认策略；未知字段拒绝，避免配置了但未生效的确认要求。 */
function parseConfirmationPolicy(value: unknown): boolean {
  if (!isRecord(value)) {
    throw new ToolExecutionServiceError("TOOL_CONFIRMATION_POLICY_INVALID", 400, "确认策略不合法");
  }
  rejectUnknownKeys(value, new Set(["required"]), "TOOL_CONFIRMATION_POLICY_INVALID");
  if (value.required !== undefined && typeof value.required !== "boolean") {
    throw new ToolExecutionServiceError("TOOL_CONFIRMATION_POLICY_INVALID", 400, "确认策略 required 必须为布尔值");
  }
  return value.required === true;
}

/** 解析幂等策略；只有启用时才要求写操作提供幂等键。 */
function parseIdempotencyPolicy(value: unknown): boolean {
  if (!isRecord(value)) {
    throw new ToolExecutionServiceError("TOOL_IDEMPOTENCY_POLICY_INVALID", 400, "幂等策略不合法");
  }
  rejectUnknownKeys(value, new Set(["enabled"]), "TOOL_IDEMPOTENCY_POLICY_INVALID");
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") {
    throw new ToolExecutionServiceError("TOOL_IDEMPOTENCY_POLICY_INVALID", 400, "幂等策略 enabled 必须为布尔值");
  }
  return value.enabled === true;
}

/** 响应映射路径仅支持点分字段名，禁止任意表达式。 */
function parseMappingPath(value: unknown): readonly string[] | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    throw new ToolExecutionServiceError("TOOL_RESPONSE_MAPPING_INVALID", 400, "响应映射 path 不合法");
  }
  const segments = value.split(".");
  if (segments.length > 10 || segments.some((segment) => !/^[A-Za-z0-9_-]+$/.test(segment))) {
    throw new ToolExecutionServiceError("TOOL_RESPONSE_MAPPING_INVALID", 400, "响应映射 path 不合法");
  }
  return segments;
}

/** 额外敏感字段名统一小写，便于与默认脱敏规则匹配。 */
function parseSensitiveFields(value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100 ||
      value.some((item) => typeof item !== "string" || !item.trim() || item.length > 160 || hasControlCharacter(item))) {
    throw new ToolExecutionServiceError("TOOL_RESPONSE_MAPPING_INVALID", 400, "响应映射 sensitiveFields 不合法");
  }
  return value.map((item) => item.trim().toLowerCase());
}

/** 响应映射支持 bodyFormat/path/sensitiveFields 三个字段。 */
function parseResponseMapping(value: unknown): ResponseMapping {
  if (value === null || value === undefined) {
    return { bodyFormat: "auto", path: null, sensitiveFields: [] };
  }
  if (!isRecord(value)) {
    throw new ToolExecutionServiceError("TOOL_RESPONSE_MAPPING_INVALID", 400, "响应映射不合法");
  }
  rejectUnknownKeys(value, new Set(["bodyFormat", "path", "sensitiveFields"]), "TOOL_RESPONSE_MAPPING_INVALID");
  const bodyFormat = value.bodyFormat ?? "auto";
  if (typeof bodyFormat !== "string" || !BODY_FORMATS.has(bodyFormat)) {
    throw new ToolExecutionServiceError("TOOL_RESPONSE_MAPPING_INVALID", 400, "响应映射 bodyFormat 不合法");
  }
  return {
    bodyFormat: bodyFormat as ResponseMapping["bodyFormat"],
    path: parseMappingPath(value.path),
    sensitiveFields: parseSensitiveFields(value.sensitiveFields)
  };
}

/** 与工具发现保持同一确认策略判定；风险高或显式 required 均需要用户确认。 */
export function isConfirmationRequired(tool: { riskLevel: string; confirmationPolicy: unknown }): boolean {
  return parseConfirmationPolicy(tool.confirmationPolicy) || tool.riskLevel === "high";
}

/** 将不可变版本快照规范化为执行计划；所有限制均在调用 Connector 前 fail-fast。 */
export function createExecutionPlan(tool: ExecutableTool): RestExecutionPlan {
  const config = tool.executionConfig;
  if (!isRecord(config)) throw invalidExecutionConfig("Tool 执行配置不合法");
  rejectUnknownKeys(config, EXECUTION_KEYS, "TOOL_EXECUTION_CONFIG_INVALID");
  const adapter = config.adapter === undefined ? "rest" : config.adapter;
  if (adapter !== "rest" && adapter !== "trademark_import") {
    throw invalidExecutionConfig("Tool Adapter 类型不受支持");
  }
  let trademark: RestExecutionPlan["trademark"];
  if (adapter === "trademark_import") {
    if (typeof config.agencyId !== "string" || !config.agencyId.trim() || config.agencyId.length > 160 ||
        typeof config.upstreamUserId !== "string" || !config.upstreamUserId.trim() || config.upstreamUserId.length > 160 ||
        (config.agencyName !== undefined && (typeof config.agencyName !== "string" || config.agencyName.length > 160)) ||
        (config.fileField !== undefined && (typeof config.fileField !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(config.fileField))) ||
        (config.typeField !== undefined && (typeof config.typeField !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(config.typeField)))) {
      throw invalidExecutionConfig("商标 Adapter 的可信业务身份配置不完整");
    }
    trademark = {
      agencyId: config.agencyId,
      upstreamUserId: config.upstreamUserId,
      ...(typeof config.agencyName === "string" && config.agencyName ? { agencyName: config.agencyName } : {}),
      ...(typeof config.fileField === "string" ? { fileField: config.fileField } : {}),
      ...(typeof config.typeField === "string" ? { typeField: config.typeField } : {})
    };
    const fileField = String(config.fileField ?? "file").toLowerCase();
    const typeField = String(config.typeField ?? "type").toLowerCase();
    if (String(config.method).toUpperCase() !== "POST" ||
        fileField === typeField ||
        ["userid", "agencyid", "agencyname"].includes(fileField) ||
        ["userid", "agencyid", "agencyname"].includes(typeField) ||
        config.contentType !== undefined || config.maxResponseBytes !== undefined ||
        config.connectionId !== undefined ||
        (config.timeoutMs !== undefined && (Number(config.timeoutMs) < 250 || Number(config.timeoutMs) > 60_000))) {
      throw invalidExecutionConfig("商标导入 Adapter 执行配置不合法");
    }
  } else if (["agencyId", "upstreamUserId", "agencyName", "fileField", "typeField"].some((key) => key in config)) {
    throw invalidExecutionConfig("商标 Adapter 配置字段不能用于 REST 工具");
  }
  return {
    versionId: tool.versionId,
    adapter,
    ...(trademark ? { trademark } : {}),
    method: normalizeMethod(config.method),
    pathTemplate: normalizePath(config.path),
    contentType: normalizeContentType(config.contentType),
    confirmationRequired: isConfirmationRequired(tool),
    idempotencyEnabled: parseIdempotencyPolicy(tool.idempotencyPolicy),
    timeoutMs: optionalInteger(config.timeoutMs, 100, 120_000, "Tool 执行配置的 timeoutMs 不合法"),
    maxResponseBytes: optionalInteger(config.maxResponseBytes, 1024, 10_000_000,
      "Tool 执行配置的 maxResponseBytes 不合法"),
    responseMapping: parseResponseMapping(tool.responseMapping)
  };
}

/** 路径参数只接受标量，并拒绝斜杠/反斜杠/控制字符，防止路径逃逸。 */
function pathValue(value: unknown, name: string): string {
  if (!isPrimitive(value)) throw invalidArguments(`路径参数 ${name} 必须是字符串、数字或布尔值`);
  const text = String(value);
  if (!text || text.includes("/") || text.includes("\\") || hasControlCharacter(text) || text.length > 1024) {
    throw invalidArguments(`路径参数 ${name} 包含不允许的字符`);
  }
  return encodeURIComponent(text);
}

/** 替换 `{name}` 占位符并记录已被路径消费的参数名。 */
function substitutePath(template: string, argumentsValue: Readonly<Record<string, unknown>>): {
  path: string;
  consumed: Set<string>;
} {
  const consumed = new Set<string>();
  const path = template.replace(PLACEHOLDER, (_match, name: string) => {
    consumed.add(name);
    return pathValue(argumentsValue[name], name);
  });
  if (path.includes("{") || path.includes("}") || path.length > 2048) {
    throw invalidExecutionConfig("Tool 执行配置的 Path 模板不合法");
  }
  return { path, consumed };
}

/** Query 只接受标量或标量数组，嵌套对象必须通过 Body 传递。 */
function addQueryValue(
  query: Record<string, string | number | boolean | string[]>,
  name: string,
  value: unknown
): void {
  if (isPrimitive(value)) {
    query[name] = value;
    return;
  }
  if (Array.isArray(value) && value.length > 0 && value.every(isPrimitive)) {
    query[name] = value.map((item) => String(item));
    return;
  }
  throw invalidArguments(`参数 ${name} 无法转换为 Query 参数`);
}

/** 将剩余参数组装为 Query 对象；空集合返回 undefined。 */
function toQuery(entries: Array<[string, unknown]>): Record<string, string | number | boolean | string[]> | undefined {
  if (entries.length === 0) return undefined;
  const query: Record<string, string | number | boolean | string[]> = {};
  for (const [name, value] of entries) addQueryValue(query, name, value);
  return query;
}

/** 表单 Body 使用 URLSearchParams 正确编码，数组按重复字段发送。 */
function toFormBody(entries: Array<[string, unknown]>): string {
  const form = new URLSearchParams();
  for (const [name, value] of entries) {
    if (isPrimitive(value)) {
      form.append(name, String(value));
    } else if (Array.isArray(value) && value.every(isPrimitive)) {
      for (const item of value) form.append(name, String(item));
    } else {
      throw invalidArguments(`参数 ${name} 无法转换为表单字段`);
    }
  }
  return form.toString();
}

/** 只有写方法生成 Body；DELETE 使用 Query，避免无幂等保证的删除正文。 */
function buildBody(
  plan: RestExecutionPlan,
  entries: Array<[string, unknown]>
): { body?: string; headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  if (!BODY_METHODS.has(plan.method)) return { headers };
  headers["content-type"] = plan.contentType;
  const body = plan.contentType === "application/x-www-form-urlencoded"
    ? toFormBody(entries)
    : JSON.stringify(Object.fromEntries(entries));
  return { body, headers };
}

/** 幂等键只通过 Connector 白名单 Header 传递，且仅用于启用的写操作。 */
function addIdempotencyHeader(
  plan: RestExecutionPlan,
  headers: Record<string, string>,
  idempotencyKey: string | undefined
): void {
  if (!plan.idempotencyEnabled || !WRITE_METHODS.has(plan.method)) return;
  if (!idempotencyKey) {
    throw new ToolExecutionServiceError("IDEMPOTENCY_KEY_REQUIRED", 400, "该写操作要求提供幂等键");
  }
  if (idempotencyKey.length > 200 || hasControlCharacter(idempotencyKey)) {
    throw new ToolExecutionServiceError("IDEMPOTENCY_KEY_INVALID", 400, "幂等键格式不合法");
  }
  headers["idempotency-key"] = idempotencyKey;
}

/** Tool 超时只能收紧 Connection 超时，不能放大。 */
function effectiveTimeout(plan: RestExecutionPlan, connection: ExecutableConnection): number {
  if (plan.timeoutMs === undefined) return connection.timeoutMs;
  return Math.min(plan.timeoutMs, connection.timeoutMs);
}

/**
 * 将已校验参数映射为受控 Connector 请求。
 *
 * 约定：路径模板 `{name}` 消费同名参数；GET/HEAD/DELETE 的剩余参数进入 Query，
 * POST/PUT/PATCH 的剩余参数进入 JSON 或表单 Body。方法、Path、Base URL 和认证
 * Header 均来自可信配置，调用方参数无法覆盖。
 */
export function buildRestRequest(input: {
  plan: RestExecutionPlan;
  connection: ExecutableConnection;
  arguments: Readonly<Record<string, unknown>>;
  idempotencyKey?: string;
}): ConnectorRequest {
  const { path, consumed } = substitutePath(input.plan.pathTemplate, input.arguments);
  const entries = Object.entries(input.arguments).filter(([name]) => !consumed.has(name));
  const query = toQuery(entries);
  const { body, headers } = buildBody(input.plan, entries);
  addIdempotencyHeader(input.plan, headers, input.idempotencyKey);
  return {
    baseUrl: input.connection.baseUrl,
    path,
    method: input.plan.method,
    timeoutMs: effectiveTimeout(input.plan, input.connection),
    ...(query ? { query } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(input.plan.maxResponseBytes !== undefined ? { maxResponseBytes: input.plan.maxResponseBytes } : {})
  };
}