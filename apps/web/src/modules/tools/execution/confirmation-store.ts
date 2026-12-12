import { createHash } from "node:crypto";
import {
  AuditLogRepository,
  ToolExecutionConfirmationRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import type {
  ToolConfirmationIssuer,
  ToolConfirmationRequest,
  ToolConfirmationVerifier
} from "./execution-types.js";

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Tool arguments must contain finite JSON numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("Tool arguments must contain plain JSON objects");
    }
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalJson(record[key])}`
    ).join(",")}}`;
  }
  throw new TypeError("Tool arguments must contain JSON-compatible values");
}

/** 只对规范化后的 JSON 参数生成摘要；数据库永不保存原始业务参数。 */
export function digestToolArguments(argumentsValue: Readonly<Record<string, unknown>>): string {
  return createHash("sha256").update(canonicalJson(argumentsValue)).digest("hex");
}

/** PostgreSQL 持久化的一次性确认记录；issue 与 verify 都在租户 RLS 事务内执行。 */
export class DatabaseToolConfirmationStore implements ToolConfirmationIssuer, ToolConfirmationVerifier {
  constructor(
    private readonly database: Database,
    private readonly ttlSeconds = 300
  ) {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 30 || ttlSeconds > 600) {
      throw new Error("Tool confirmation TTL must be between 30 and 600 seconds");
    }
  }

  async issue(request: Omit<ToolConfirmationRequest, "confirmationId">) {
    const expiresAt = new Date(Date.now() + this.ttlSeconds * 1000);
    const argumentsSha256 = digestToolArguments(request.arguments);
    return withTenantContext(this.database, request.context.tenantId, async (transaction) => {
      const [record] = await new ToolExecutionConfirmationRepository(
        transaction, request.context.tenantId
      ).create({
        userId: request.context.userId,
        toolId: request.toolId,
        toolVersionId: request.versionId,
        argumentsSha256,
        expiresAt
      });
      if (!record) throw new Error("Tool confirmation record could not be created");
      await new AuditLogRepository(transaction, request.context.tenantId).append({
        actorType: "user",
        actorUserId: request.context.userId,
        action: "tool.confirmation.issue",
        resourceType: "tool",
        resourceId: request.toolId,
        outcome: "success",
        requestId: request.context.requestId,
        metadata: {
          toolName: request.toolName,
          toolVersionId: request.versionId,
          expiresAt: record.expiresAt.toISOString()
        }
      });
      return { confirmationId: record.id, expiresAt: record.expiresAt };
    });
  }

  async verify(request: ToolConfirmationRequest): Promise<boolean> {
    const confirmationId = request.confirmationId;
    if (!confirmationId) return false;
    const argumentsSha256 = digestToolArguments(request.arguments);
    return withTenantContext(this.database, request.context.tenantId, async (transaction) => {
      const [consumed] = await new ToolExecutionConfirmationRepository(
        transaction, request.context.tenantId
      ).consume({
        id: confirmationId,
        userId: request.context.userId,
        toolId: request.toolId,
        toolVersionId: request.versionId,
        argumentsSha256
      });
      if (!consumed) return false;
      await new AuditLogRepository(transaction, request.context.tenantId).append({
        actorType: "user",
        actorUserId: request.context.userId,
        action: "tool.confirmation.consume",
        resourceType: "tool",
        resourceId: request.toolId,
        outcome: "success",
        requestId: request.context.requestId,
        metadata: {
          toolName: request.toolName,
          toolVersionId: request.versionId
        }
      });
      return true;
    });
  }
}
