import { z } from "zod";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NAMESPACE = /^[a-z][a-z0-9_-]{0,99}$/;
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/;
const PROPERTY_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
const EXECUTION_KEYS = new Set(["connectionId", "method", "path", "timeoutMs", "maxResponseBytes", "contentType", "adapter", "agencyId", "upstreamUserId", "agencyName", "fileField", "typeField"]);
const SECRET_KEY = /secret|token|password|authorization|cookie|credential|api.?key|base.?url/i;

export interface ToolDefinitionInput {
  namespace: string;
  internalName: string;
  externalName: string;
  description: string;
  riskLevel: "low" | "medium" | "high";
  connectionId: string | null;
  inputSchema: Record<string, unknown>;
  executionConfig: Record<string, unknown>;
  responseMapping: Record<string, unknown> | null;
  confirmationPolicy: Record<string, unknown>;
  idempotencyPolicy: Record<string, unknown>;
}

export class ToolRegistryValidationError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ToolRegistryValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rejectUnsafeMetadata(value: unknown, depth = 0): void {
  if (depth > 16) throw new ToolRegistryValidationError("TOOL_CONFIG_TOO_DEEP");
  if (Array.isArray(value)) {
    if (value.length > 200) throw new ToolRegistryValidationError("TOOL_CONFIG_TOO_LARGE");
    for (const item of value) rejectUnsafeMetadata(item, depth + 1);
    return;
  }
  if (!isRecord(value)) {
    if (typeof value === "string" && value.length > 16_000) {
      throw new ToolRegistryValidationError("TOOL_CONFIG_VALUE_TOO_LARGE");
    }
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new ToolRegistryValidationError("TOOL_CONFIG_INVALID_NUMBER");
    }
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === "__proto__" || key === "prototype" || key === "constructor" ||
        key === "$ref" || SECRET_KEY.test(key)) {
      throw new ToolRegistryValidationError("TOOL_CONFIG_UNSAFE_FIELD");
    }
    rejectUnsafeMetadata(child, depth + 1);
  }
}

function validatePropertySchema(value: unknown, depth = 0): void {
  if (!isRecord(value) || depth > 8) throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_INVALID");
  const allowed = new Set([
    "type", "description", "enum", "items", "properties", "required", "additionalProperties",
    "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "pattern"
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_UNSUPPORTED_KEYWORD");
  }
  if (typeof value.type !== "string" || !PROPERTY_TYPES.has(value.type)) {
    throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_INVALID_TYPE");
  }
  if ("description" in value && (typeof value.description !== "string" || value.description.length > 1000)) {
    throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_INVALID");
  }
  if ("enum" in value && (!Array.isArray(value.enum) || value.enum.length === 0 || value.enum.length > 100)) {
    throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_INVALID_ENUM");
  }
  if ("pattern" in value) {
    if (typeof value.pattern !== "string" || value.pattern.length > 256) {
      throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_INVALID_PATTERN");
    }
    try { new RegExp(value.pattern); } catch { throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_INVALID_PATTERN"); }
  }
  if (value.type === "object") {
    if (value.properties !== undefined && !isRecord(value.properties)) {
      throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_INVALID_PROPERTIES");
    }
    const properties = isRecord(value.properties) ? value.properties : {};
    if (Object.keys(properties).length > 100) throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_TOO_MANY_PROPERTIES");
    for (const property of Object.values(properties)) validatePropertySchema(property, depth + 1);
    if (value.required !== undefined &&
        (!Array.isArray(value.required) || value.required.some((key) => typeof key !== "string" || !(key in properties)))) {
      throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_INVALID_REQUIRED");
    }
    if (value.additionalProperties !== undefined && value.additionalProperties !== false) {
      throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_ADDITIONAL_PROPERTIES_FORBIDDEN");
    }
  }
  if (value.type === "array") {
    if (!value.items) throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_ARRAY_ITEMS_REQUIRED");
    validatePropertySchema(value.items, depth + 1);
  }
}

function validateInputSchema(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || value.type !== "object") {
    throw new ToolRegistryValidationError("TOOL_INPUT_SCHEMA_MUST_BE_OBJECT");
  }
  validatePropertySchema(value);
  return value;
}

function validateExecutionConfig(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_INVALID");
  if (Object.keys(value).some((key) => !EXECUTION_KEYS.has(key))) {
    throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_UNSUPPORTED_FIELD");
  }
  if (value.connectionId !== undefined && value.connectionId !== null &&
      (typeof value.connectionId !== "string" || !UUID.test(value.connectionId))) {
    throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_INVALID_CONNECTION");
  }
  if (value.method !== undefined &&
      (typeof value.method !== "string" || !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(value.method.toUpperCase()))) {
    throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_INVALID_METHOD");
  }
  if (value.path !== undefined &&
      (typeof value.path !== "string" || !value.path.startsWith("/") || value.path.startsWith("//") ||
       value.path.length > 1024 || value.path.includes("://"))) {
    throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_INVALID_PATH");
  }
  if (value.timeoutMs !== undefined &&
      (!Number.isInteger(value.timeoutMs) || Number(value.timeoutMs) < 100 || Number(value.timeoutMs) > 120_000)) {
    throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_INVALID_TIMEOUT");
  }
  if (value.maxResponseBytes !== undefined &&
      (!Number.isInteger(value.maxResponseBytes) || Number(value.maxResponseBytes) < 1024 || Number(value.maxResponseBytes) > 10_000_000)) {
    throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_INVALID_RESPONSE_LIMIT");
  }
  if (value.adapter !== undefined && value.adapter !== "rest" && value.adapter !== "trademark_import") {
    throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_INVALID_ADAPTER");
  }
  if (value.adapter === "trademark_import") {
    if (typeof value.method !== "string" || value.method.toUpperCase() !== "POST" || typeof value.path !== "string" ||
        typeof value.agencyId !== "string" || !value.agencyId.trim() || value.agencyId.length > 160 ||
        typeof value.upstreamUserId !== "string" || !value.upstreamUserId.trim() || value.upstreamUserId.length > 160 ||
        (value.agencyName !== undefined && (typeof value.agencyName !== "string" || value.agencyName.length > 160)) ||
        (value.fileField !== undefined && (typeof value.fileField !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value.fileField))) ||
        (value.typeField !== undefined && (typeof value.typeField !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value.typeField))) ||
        String(value.fileField ?? "file").toLowerCase() === String(value.typeField ?? "type").toLowerCase() ||
        ["userid", "agencyid", "agencyname"].some((reserved) =>
          [value.fileField ?? "file", value.typeField ?? "type"].some((field) =>
            typeof field === "string" && field.toLowerCase() === reserved)) ||
        value.contentType !== undefined || value.maxResponseBytes !== undefined || value.connectionId !== undefined ||
        (value.timeoutMs !== undefined && (Number(value.timeoutMs) < 250 || Number(value.timeoutMs) > 60_000))) {
      throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_INVALID_TRADEMARK_ADAPTER");
    }
  } else if (["agencyId", "upstreamUserId", "agencyName", "fileField", "typeField"].some((key) => key in value)) {
    throw new ToolRegistryValidationError("TOOL_EXECUTION_CONFIG_TRADEMARK_FIELDS_REQUIRE_ADAPTER");
  }
  rejectUnsafeMetadata(value);
  return value;
}

export function validateToolDefinition(value: unknown): ToolDefinitionInput {
  if (!isRecord(value)) throw new ToolRegistryValidationError("VALIDATION_FAILED");
  const allowed = new Set([
    "namespace", "internalName", "externalName", "description", "riskLevel", "connectionId",
    "inputSchema", "executionConfig", "responseMapping", "confirmationPolicy", "idempotencyPolicy"
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new ToolRegistryValidationError("TOOL_INPUT_UNEXPECTED_FIELD");
  }
  if (typeof value.namespace !== "string" || !NAMESPACE.test(value.namespace)) {
    throw new ToolRegistryValidationError("TOOL_NAMESPACE_INVALID");
  }
  if (typeof value.internalName !== "string" || !TOOL_NAME.test(value.internalName) ||
      typeof value.externalName !== "string" || !TOOL_NAME.test(value.externalName)) {
    throw new ToolRegistryValidationError("TOOL_NAME_INVALID");
  }
  if (typeof value.description !== "string" || value.description.length > 2000) {
    throw new ToolRegistryValidationError("TOOL_DESCRIPTION_INVALID");
  }
  if (!["low", "medium", "high"].includes(String(value.riskLevel))) {
    throw new ToolRegistryValidationError("TOOL_RISK_LEVEL_INVALID");
  }
  if (value.connectionId !== null && value.connectionId !== undefined &&
      (typeof value.connectionId !== "string" || !UUID.test(value.connectionId))) {
    throw new ToolRegistryValidationError("TOOL_CONNECTION_INVALID");
  }
  const inputSchema = validateInputSchema(value.inputSchema);
  const executionConfig = validateExecutionConfig(value.executionConfig);
  const trademarkTool = value.namespace === "trademark" && value.externalName === "import_excel";
  if ((executionConfig.adapter === "trademark_import") !== trademarkTool) {
    throw new ToolRegistryValidationError("TOOL_TRADEMARK_ADAPTER_NAME_MISMATCH");
  }
  if (executionConfig.adapter === "trademark_import" &&
      (typeof value.connectionId !== "string" || !UUID.test(value.connectionId))) {
    throw new ToolRegistryValidationError("TOOL_TRADEMARK_CONNECTION_REQUIRED");
  }
  if (executionConfig.adapter === "trademark_import") {
    const properties = isRecord(inputSchema.properties) ? inputSchema.properties : {};
    const required = Array.isArray(inputSchema.required) ? inputSchema.required : [];
    const fileIdSchema = properties.fileId;
    const importTypeSchema = properties.importType;
    if (Object.keys(properties).length !== 2 ||
        !isRecord(fileIdSchema) || fileIdSchema.type !== "string" ||
        !isRecord(importTypeSchema) || importTypeSchema.type !== "string" ||
        !required.includes("fileId") || !required.includes("importType") ||
        inputSchema.additionalProperties !== false ||
        (importTypeSchema.minLength !== undefined && Number(importTypeSchema.minLength) < 1) ||
        (importTypeSchema.maxLength !== undefined && Number(importTypeSchema.maxLength) > 100)) {
      throw new ToolRegistryValidationError("TOOL_TRADEMARK_INPUT_SCHEMA_INVALID");
    }
  }
  const responseMapping = value.responseMapping === null || value.responseMapping === undefined
    ? null : value.responseMapping;
  const confirmationPolicy = value.confirmationPolicy;
  const idempotencyPolicy = value.idempotencyPolicy;
  if (responseMapping !== null && !isRecord(responseMapping)) {
    throw new ToolRegistryValidationError("TOOL_RESPONSE_MAPPING_INVALID");
  }
  if (executionConfig.adapter === "trademark_import" && responseMapping !== null &&
      ((responseMapping.bodyFormat !== undefined && responseMapping.bodyFormat !== "auto") ||
        (responseMapping.path !== undefined && responseMapping.path !== null))) {
    throw new ToolRegistryValidationError("TOOL_TRADEMARK_RESPONSE_MAPPING_INVALID");
  }
  if (!isRecord(confirmationPolicy) || !isRecord(idempotencyPolicy)) {
    throw new ToolRegistryValidationError("TOOL_POLICY_INVALID");
  }
  if (executionConfig.adapter === "trademark_import" &&
      (value.riskLevel !== "high" || confirmationPolicy.required !== true || idempotencyPolicy.enabled === true)) {
    throw new ToolRegistryValidationError("TOOL_TRADEMARK_POLICY_INVALID");
  }
  rejectUnsafeMetadata(responseMapping);
  rejectUnsafeMetadata(confirmationPolicy);
  rejectUnsafeMetadata(idempotencyPolicy);
  return {
    namespace: value.namespace,
    internalName: value.internalName,
    externalName: value.externalName,
    description: value.description,
    riskLevel: value.riskLevel as ToolDefinitionInput["riskLevel"],
    connectionId: (value.connectionId as string | null | undefined) ?? null,
    inputSchema,
    executionConfig,
    responseMapping,
    confirmationPolicy,
    idempotencyPolicy
  };
}

/** 纯函数二次过滤：DB RLS 与 SQL 已先缩小范围，此处确保发现端只暴露已发布工具。 */
export function filterDiscoverableTools<T extends { status?: string; ownerScope: string; tenantId: string | null }>(
  rows: T[], tenantId: string
): T[] {
  return rows.filter((row) => row.status === "published" &&
    (row.ownerScope === "platform" || (row.ownerScope === "tenant" && row.tenantId === tenantId)));
}

export const ToolNameSchema = z.string().regex(TOOL_NAME).max(160);
