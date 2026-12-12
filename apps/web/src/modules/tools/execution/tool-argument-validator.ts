import { ToolExecutionServiceError, invalidArguments } from "./tool-execution-errors";

const PROPERTY_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_DEPTH = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Schema 本身不合法属于服务端配置错误，不能被当作普通参数错误。 */
function invalidSchema(detail: string): never {
  throw new ToolExecutionServiceError("TOOL_SCHEMA_INVALID", 500, detail);
}

/** 生成不带参数值的错误位置标签。 */
function label(path: string): string {
  return path || "(root)";
}

/** 枚举值只做结构比较，不执行用户提供的表达式或函数。 */
function jsonEquals(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

/** 校验 enum 约束；Registry 已限制 enum 为安全 JSON 数组。 */
function validateEnum(schema: Record<string, unknown>, value: unknown, path: string): void {
  if (schema.enum === undefined) return;
  if (!Array.isArray(schema.enum)) invalidSchema(`Tool Schema ${label(path)} 的 enum 定义不合法`);
  if (!schema.enum.some((candidate) => jsonEquals(candidate, value))) {
    throw invalidArguments(`参数 ${label(path)} 不在允许的枚举范围内`);
  }
}

/** 校验长度、数值边界、正则和数组元素数量。 */
function validateBounds(schema: Record<string, unknown>, value: unknown, path: string): void {
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      throw invalidArguments(`参数 ${label(path)} 长度小于允许的最小值`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      throw invalidArguments(`参数 ${label(path)} 长度超过允许的最大值`);
    }
    if (schema.pattern !== undefined) {
      if (typeof schema.pattern !== "string" || schema.pattern.length > 256) {
        invalidSchema(`Tool Schema ${label(path)} 的 pattern 定义不合法`);
      }
      if (!new RegExp(schema.pattern).test(value)) {
        throw invalidArguments(`参数 ${label(path)} 不匹配允许的格式`);
      }
    }
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      throw invalidArguments(`参数 ${label(path)} 小于允许的最小值`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      throw invalidArguments(`参数 ${label(path)} 超过允许的最大值`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      throw invalidArguments(`参数 ${label(path)} 元素数量少于允许的最小值`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      throw invalidArguments(`参数 ${label(path)} 元素数量超过允许的最大值`);
    }
  }
}

/** 对象参数默认拒绝未知字段，并递归校验必填项与嵌套属性。 */
function validateObject(schema: Record<string, unknown>, value: Record<string, unknown>, path: string, depth: number): void {
  if (depth > MAX_DEPTH) throw invalidArguments(`参数 ${label(path)} 嵌套层级超过限制`);
  if (schema.properties !== undefined && !isRecord(schema.properties)) {
    invalidSchema(`Tool Schema ${label(path)} 的 properties 定义不合法`);
  }
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = schema.required === undefined ? [] : schema.required;
  if (!Array.isArray(required) || required.some((key) => typeof key !== "string")) {
    invalidSchema(`Tool Schema ${label(path)} 的 required 定义不合法`);
  }
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) throw invalidArguments(`参数 ${label(path)} 包含不允许的字段名`);
    if (!(key in properties)) {
      throw invalidArguments(`参数 ${path ? `${path}.${key}` : key} 不在 Tool Schema 允许范围内`);
    }
    validateValue(properties[key], value[key], path ? `${path}.${key}` : key, depth + 1);
  }
  for (const key of required) {
    if (!(key in value) || value[key as string] === undefined) {
      throw invalidArguments(`缺少必填参数 ${path ? `${path}.${key}` : key}`);
    }
  }
}

/** 按受限 JSON Schema 类型递归校验单个参数值。 */
function validateValue(schema: unknown, value: unknown, path: string, depth: number): void {
  if (!isRecord(schema) || typeof schema.type !== "string" || !PROPERTY_TYPES.has(schema.type)) {
    invalidSchema(`Tool Schema ${label(path)} 的类型定义不合法`);
  }
  if (depth > MAX_DEPTH) throw invalidArguments(`参数 ${label(path)} 嵌套层级超过限制`);
  if (value === undefined) throw invalidArguments(`参数 ${label(path)} 不能为 undefined`);
  validateEnum(schema, value, path);
  switch (schema.type) {
    case "string":
      if (typeof value !== "string") throw invalidArguments(`参数 ${label(path)} 类型不合法：期望 string`);
      break;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw invalidArguments(`参数 ${label(path)} 类型不合法：期望 number`);
      }
      break;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        throw invalidArguments(`参数 ${label(path)} 类型不合法：期望 integer`);
      }
      break;
    case "boolean":
      if (typeof value !== "boolean") throw invalidArguments(`参数 ${label(path)} 类型不合法：期望 boolean`);
      break;
    case "null":
      if (value !== null) throw invalidArguments(`参数 ${label(path)} 类型不合法：期望 null`);
      break;
    case "object":
      if (!isRecord(value)) throw invalidArguments(`参数 ${label(path)} 类型不合法：期望 object`);
      validateObject(schema, value, path, depth);
      break;
    case "array":
      if (!Array.isArray(value)) throw invalidArguments(`参数 ${label(path)} 类型不合法：期望 array`);
      if (!isRecord(schema.items)) invalidSchema(`Tool Schema ${label(path)} 的 items 定义不合法`);
      for (const [index, item] of value.entries()) {
        validateValue(schema.items, item, `${label(path)}[${index}]`, depth + 1);
      }
      break;
  }
  validateBounds(schema, value, path);
}

/**
 * 使用已发布版本快照校验业务参数。
 *
 * 只支持 Registry 允许的受限 JSON Schema 关键字；未知字段默认拒绝，
 * 避免模型通过额外字段夹带身份、连接或凭证信息。
 */
export function validateToolArguments(schema: unknown, argumentsValue: unknown): void {
  if (!isRecord(schema) || schema.type !== "object") {
    invalidSchema("Tool 输入 Schema 必须是 object");
  }
  if (!isRecord(argumentsValue)) {
    throw invalidArguments("工具参数必须是 JSON 对象");
  }
  validateObject(schema, argumentsValue, "", 1);
}