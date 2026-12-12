import {
  AuditLogRepository,
  BusinessConnectionRepository,
  TenantRepository,
  ToolRepository,
  withTenantContext,
  type Database
} from "@mcp/database";
import type { TenantContext } from "@mcp/core";
import type {
  ExecutableConnection,
  ToolExecutionAuditEvent,
  ToolExecutionAuditWriter,
  ToolExecutionAuthorizer,
  ToolExecutionCandidate,
  ToolExecutionCatalog,
  ToolVersionSnapshot
} from "./execution-types";
import { ToolExecutionServiceError } from "./tool-execution-errors";

type CandidateRow = Awaited<ReturnType<ToolRepository["findVisibleByName"]>>[number];

/** 校验 JSONB 版本字段是对象；数据库异常数据按配置错误 fail-closed。 */
function recordField(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ToolExecutionServiceError("TOOL_SCHEMA_INVALID", 500, `Tool 版本字段 ${field} 不合法`);
  }
  return value as Record<string, unknown>;
}

/** 无有效发布记录时 version 为空，服务层据此返回 NOT_FOUND。 */
function versionSnapshot(row: CandidateRow): ToolVersionSnapshot | null {
  if (!row.versionId || row.version === null) return null;
  return {
    versionId: row.versionId,
    version: row.version,
    inputSchema: recordField(row.inputSchema, "inputSchema"),
    executionConfig: recordField(row.executionConfig, "executionConfig"),
    responseMapping: row.responseMapping === null ? null : recordField(row.responseMapping, "responseMapping"),
    confirmationPolicy: recordField(row.confirmationPolicy, "confirmationPolicy"),
    idempotencyPolicy: recordField(row.idempotencyPolicy, "idempotencyPolicy")
  };
}

/** 只把执行所需的连接字段带入内存，凭证仍由 CredentialService 单独解析。 */
function toConnection(row: {
  id: string; baseUrl: string; authType: string; fallbackPolicy: string; timeoutMs: number; status: string;
}): ExecutableConnection {
  return {
    id: row.id,
    baseUrl: row.baseUrl,
    authType: row.authType,
    fallbackPolicy: row.fallbackPolicy,
    timeoutMs: row.timeoutMs,
    status: row.status
  };
}

/**
 * 数据库 Tool 执行目录。
 *
 * Tool、发布版本和 Connection 在同一条可信租户事务内读取，避免执行时使用
 * 另一个快照；RLS 继续负责跨租户隔离，SQL 条件负责已发布与平台优先级。
 */
export class DatabaseToolExecutionCatalog implements ToolExecutionCatalog {
  constructor(private readonly database: Database) {}

  async loadTarget(
    context: TenantContext,
    namespace: string,
    externalName: string
  ): Promise<ToolExecutionCandidate | null> {
    return withTenantContext(this.database, context.tenantId, async (transaction) => {
      const [row] = await new ToolRepository(transaction, context.tenantId)
        .findVisibleByName(namespace, externalName);
      if (!row) return null;
      const [connectionRow] = row.connectionId
        ? await new BusinessConnectionRepository(transaction, context.tenantId).getById(row.connectionId)
        : [];
      return {
        toolId: row.id,
        namespace: row.namespace,
        externalName: row.externalName,
        description: row.description,
        riskLevel: row.riskLevel as ToolExecutionCandidate["riskLevel"],
        status: row.status,
        connectionId: row.connectionId,
        version: versionSnapshot(row),
        connection: connectionRow ? toConnection(connectionRow) : null
      };
    });
  }
}

/** 每次执行前重新查询成员关系；不使用 TenantContext 构造时缓存的角色。 */
export class DatabaseToolExecutionAuthorizer implements ToolExecutionAuthorizer {
  private readonly tenants: TenantRepository;

  constructor(database: Database) {
    this.tenants = new TenantRepository(database);
  }

  async assertExecutionAllowed(context: TenantContext): Promise<void> {
    const membership = await this.tenants.resolveMembership(context.userId, context.tenantId);
    if (!membership) {
      throw new ToolExecutionServiceError("TENANT_MEMBERSHIP_REQUIRED", 403, "当前用户不是该租户的有效成员");
    }
  }
}

/** 执行审计只记录标识符和结果摘要，不记录业务参数、凭证或上游正文。 */
export class DatabaseToolExecutionAuditWriter implements ToolExecutionAuditWriter {
  constructor(private readonly database: Database) {}

  async write(event: ToolExecutionAuditEvent): Promise<void> {
    await withTenantContext(this.database, event.context.tenantId, async (transaction) => {
      await new AuditLogRepository(transaction, event.context.tenantId).append({
        actorType: "user",
        actorUserId: event.context.userId,
        action: "tool.execution",
        resourceType: "tool",
        resourceId: event.toolId,
        outcome: event.outcome,
        requestId: event.context.requestId,
        metadata: {
          toolName: event.toolName,
          toolVersion: event.toolVersion,
          confirmationStatus: event.confirmationStatus,
          durationMs: event.durationMs,
          ...(event.errorCode !== undefined ? { errorCode: event.errorCode } : {}),
          ...(event.upstreamStatus !== undefined ? { upstreamStatus: event.upstreamStatus } : {})
        }
      });
    });
  }
}