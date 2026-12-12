import { ToolExecutionServiceError } from "./tool-execution-errors";

const NAMESPACE = /^[a-z][a-z0-9_-]{0,99}$/;
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/;

export interface ToolReference {
  readonly namespace: string;
  readonly externalName: string;
}

/**
 * Tool 名称采用 `namespace.externalName` 形式（如 `trademark.search`）。
 *
 * namespace 不允许包含点；externalName 允许，因此只在第一个点处切分。
 * 任何模型或普通调用方传入的名称都必须先通过此函数，不能直接用于 SQL 查询。
 */
export function parseToolReference(value: unknown): ToolReference {
  if (typeof value !== "string" || value.length === 0 || value.length > 261) {
    throw new ToolExecutionServiceError("TOOL_NAME_INVALID", 400, "工具名称格式不合法");
  }
  const separator = value.indexOf(".");
  if (separator <= 0 || separator === value.length - 1) {
    throw new ToolExecutionServiceError("TOOL_NAME_INVALID", 400, "工具名称必须为 namespace.name 形式");
  }
  const namespace = value.slice(0, separator);
  const externalName = value.slice(separator + 1);
  if (!NAMESPACE.test(namespace) || !TOOL_NAME.test(externalName)) {
    throw new ToolExecutionServiceError("TOOL_NAME_INVALID", 400, "工具名称格式不合法");
  }
  return { namespace, externalName };
}