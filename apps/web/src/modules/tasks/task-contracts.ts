import { createHash } from "node:crypto";
import { nextRetryDelay } from "@mcp/core";

/** 任务模块错误；message 不得包含输入正文、凭证明文或堆栈。 */
export class TaskModuleError extends Error {
  constructor(readonly code: string, readonly status: number, message: string = code) {
    super(message);
    this.name = "TaskModuleError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_INPUT_BYTES = 256 * 1024;
/** 拒绝幂等键中的控制字符，避免 Header/日志注入。 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export interface TaskCreateInput {
  readonly toolId: string;
  readonly toolVersionId: string;
  readonly connectionId: string | null;
  readonly input: Record<string, unknown>;
  readonly idempotencyKey: string;
  readonly scheduledAt: Date | null;
  readonly expiresAt: Date | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(code: string, message: string): never {
  throw new TaskModuleError(code, 400, message);
}

/** 校验任务创建输入；字段严格白名单，模型/请求体不能指定租户或创建人。 */
export function validateTaskCreateInput(value: unknown, now = Date.now()): TaskCreateInput {
  if (!isRecord(value)) fail("VALIDATION_FAILED", "任务输入必须是对象");
  const allowed = new Set([
    "toolId", "toolVersionId", "connectionId", "input", "idempotencyKey", "scheduledAt", "expiresAt"
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) fail("VALIDATION_FAILED", "任务输入包含不支持的字段");
  if (typeof value.toolId !== "string" || !UUID.test(value.toolId)) fail("VALIDATION_FAILED", "toolId 不合法");
  if (typeof value.toolVersionId !== "string" || !UUID.test(value.toolVersionId)) {
    fail("VALIDATION_FAILED", "toolVersionId 不合法");
  }
  if (value.connectionId !== undefined && value.connectionId !== null &&
      (typeof value.connectionId !== "string" || !UUID.test(value.connectionId))) {
    fail("VALIDATION_FAILED", "connectionId 不合法");
  }
  if (!isRecord(value.input)) fail("VALIDATION_FAILED", "input 必须是 JSON 对象");
  if (Buffer.byteLength(canonicalJson(value.input), "utf8") > MAX_INPUT_BYTES) {
    fail("TASK_INPUT_TOO_LARGE", "任务输入超过允许的大小");
  }
  if (typeof value.idempotencyKey !== "string" || !value.idempotencyKey.trim() ||
      value.idempotencyKey.length > 200 || hasControlCharacter(value.idempotencyKey)) {
    fail("IDEMPOTENCY_KEY_REQUIRED", "任务创建必须提供有效幂等键");
  }
  const scheduledAt = parseDate(value.scheduledAt, "scheduledAt");
  const expiresAt = parseDate(value.expiresAt, "expiresAt");
  if (scheduledAt && scheduledAt.getTime() < now - 60_000) fail("VALIDATION_FAILED", "scheduledAt 不能早于当前时间");
  if (expiresAt && expiresAt.getTime() <= now) fail("VALIDATION_FAILED", "expiresAt 必须晚于当前时间");
  if (expiresAt && scheduledAt && expiresAt.getTime() <= scheduledAt.getTime()) {
    fail("VALIDATION_FAILED", "expiresAt 必须晚于 scheduledAt");
  }
  return {
    toolId: value.toolId,
    toolVersionId: value.toolVersionId,
    connectionId: typeof value.connectionId === "string" ? value.connectionId : null,
    input: value.input,
    idempotencyKey: value.idempotencyKey,
    scheduledAt,
    expiresAt
  };
}

function parseDate(value: unknown, field: string): Date | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" && !(value instanceof Date)) fail("VALIDATION_FAILED", `${field} 不合法`);
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) fail("VALIDATION_FAILED", `${field} 不合法`);
  return date;
}

/**
 * 稳定序列化：递归排序对象键，保证同一业务请求得到同一摘要。
 * 不支持 undefined、函数、NaN/Infinity 或循环引用。
 */
export function canonicalJson(value: unknown, seen = new Set<object>()): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TaskModuleError("VALIDATION_FAILED", 400, "任务输入包含非有限数字");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TaskModuleError("VALIDATION_FAILED", 400, "任务输入不能包含循环引用");
    seen.add(value);
    const serialized = `[${value.map((item) => canonicalJson(item, seen)).join(",")}]`;
    seen.delete(value);
    return serialized;
  }
  if (isRecord(value)) {
    if (seen.has(value)) throw new TaskModuleError("VALIDATION_FAILED", 400, "任务输入不能包含循环引用");
    seen.add(value);
    const entries = Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalJson(value[key], seen)}`);
    seen.delete(value);
    return `{${entries.join(",")}}`;
  }
  throw new TaskModuleError("VALIDATION_FAILED", 400, "任务输入包含不支持的类型");
}

/** 幂等摘要绑定租户内的操作范围与实际请求内容；不包含幂等键本身。 */
export function taskRequestHash(input: TaskCreateInput): string {
  return createHash("sha256").update(canonicalJson({
    toolId: input.toolId,
    toolVersionId: input.toolVersionId,
    connectionId: input.connectionId,
    input: input.input,
    scheduledAt: input.scheduledAt?.toISOString() ?? null,
    expiresAt: input.expiresAt?.toISOString() ?? null
  }), "utf8").digest("hex");
}

/** 任务终态；进入终态后不允许再次迁移。 */
export function isTerminalTaskStatus(status: string): boolean {
  return ["succeeded", "failed", "cancelled", "expired"].includes(status);
}

/** Outbox 重试退避：复用 Core 的指数退避 + 抖动实现。 */
export function nextOutboxRetryDelay(attempts: number, random: () => number = Math.random): number {
  return nextRetryDelay(attempts, { random });
}