import { createHash } from "node:crypto";

export class ToolInputValidationError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ToolInputValidationError";
  }
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function fail(): never {
  throw new ToolInputValidationError("TOOL_ARGUMENTS_INVALID");
}

function validateValue(value: unknown, schema: JsonRecord, depth: number): void {
  if (depth > 8) fail();
  const type = schema.type;
  if (type === "object") {
    if (!isRecord(value)) fail();
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    if (required.some((key) => typeof key !== "string" || !(key in value))) fail();
    if (Object.keys(value).length > 100) fail();
    for (const [key, child] of Object.entries(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key) || !Object.hasOwn(properties, key)) fail();
      const childSchema = properties[key];
      if (!isRecord(childSchema)) fail();
      validateValue(child, childSchema, depth + 1);
    }
    return;
  }
  if (type === "array") {
    if (!Array.isArray(value) || value.length > 200 || !isRecord(schema.items)) fail();
    for (const item of value) validateValue(item, schema.items, depth + 1);
    if (typeof schema.minItems === "number" && value.length < schema.minItems) fail();
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) fail();
    return;
  }
  if (type === "string") {
    if (typeof value !== "string") fail();
    if (typeof schema.minLength === "number" && value.length < schema.minLength) fail();
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) fail();
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) fail();
  } else if (type === "integer") {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) fail();
  } else if (type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) fail();
  } else if (type === "boolean") {
    if (typeof value !== "boolean") fail();
  } else if (type === "null") {
    if (value !== null) fail();
  } else {
    fail();
  }
  if ((type === "integer" || type === "number") && typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) fail();
    if (typeof schema.maximum === "number" && value > schema.maximum) fail();
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => stableJson(entry) === stableJson(value))) fail();
}

export function stableJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value !== "object") {
    const encoded = JSON.stringify(value);
    if (typeof encoded !== "string") fail();
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (!isRecord(value)) fail();
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
}

export function validateToolArguments(schema: JsonRecord, value: unknown): JsonRecord {
  if (!isRecord(schema) || schema.type !== "object" || !isRecord(value)) fail();
  validateValue(value, schema, 0);
  const serialized = stableJson(value);
  if (Buffer.byteLength(serialized, "utf8") > 64 * 1024) {
    throw new ToolInputValidationError("TOOL_ARGUMENTS_TOO_LARGE");
  }
  return JSON.parse(serialized) as JsonRecord;
}

export function hashToolArguments(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}
