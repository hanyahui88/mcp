import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import type { TenantTransaction } from "../tenant-context.js";
import { businessConnections, platformToolNamespaces, tools, toolVersions, toolPublications } from "../schema/saas.js";
import { assertTenantExists, assertUserExists, LogicalReferenceNotFoundError } from "../integrity.js";

export type ToolOwnerScope = "platform" | "tenant";
export type ToolLifecycleStatus = "draft" | "published" | "disabled" | "deprecated";

export interface ToolVersionSnapshotInput {
  inputSchema: Record<string, unknown>;
  executionConfig: Record<string, unknown>;
  responseMapping: Record<string, unknown> | null;
  confirmationPolicy: Record<string, unknown>;
  idempotencyPolicy: Record<string, unknown>;
}

/** Tool Registry 仓储；调用方必须使用已建立可信租户或平台管理员上下文的事务。 */
export class ToolRepository {
  constructor(private readonly transaction: TenantTransaction, private readonly tenantId: string) {}

  listTenantTools() {
    return this.transaction.select().from(tools)
      .where(and(eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId)))
      .orderBy(tools.createdAt);
  }

  getTenantTool(id: string) {
    return this.transaction.select().from(tools)
      .where(and(eq(tools.id, id), eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId)))
      .limit(1);
  }

  getTenantToolByName(namespace: string, externalName: string) {
    return this.transaction.select().from(tools)
      .where(and(eq(tools.namespace, namespace), eq(tools.externalName, externalName),
        eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId)))
      .limit(1);
  }

  getPlatformTool(id: string) {
    return this.transaction.select().from(tools)
      .where(and(eq(tools.id, id), eq(tools.ownerScope, "platform")))
      .limit(1);
  }

  listPlatformTools() {
    return this.transaction.select().from(tools)
      .where(eq(tools.ownerScope, "platform"))
      .orderBy(tools.createdAt);
  }

  /** MCP tools/list 使用：只返回当前租户及平台范围内有有效发布记录的工具。 */
  listDiscoverable() {
    return this.transaction.select({
      id: tools.id,
      namespace: tools.namespace,
      externalName: tools.externalName,
      description: tools.description,
      riskLevel: tools.riskLevel,
      versionId: toolVersions.id,
      version: toolVersions.version,
      inputSchema: toolVersions.inputSchema,
      confirmationPolicy: toolVersions.confirmationPolicy
    }).from(tools)
      .innerJoin(toolPublications, and(eq(toolPublications.toolId, tools.id), isNull(toolPublications.revokedAt)))
      .innerJoin(toolVersions, and(eq(toolVersions.id, toolPublications.toolVersionId), eq(toolVersions.toolId, tools.id)))
      .where(and(
        eq(tools.status, "published"),
        or(eq(tools.ownerScope, "platform"),
          and(eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId),
            sql`NOT EXISTS (SELECT 1 FROM platform_tool_namespaces reserved WHERE reserved.namespace = ${tools.namespace})`))
      ))
      .orderBy(tools.namespace, tools.externalName);
  }

  /**
   * 工具执行入口使用：按 namespace + externalName 读取当前租户可见的候选工具。
   *
   * 同名的平台工具优先于租户工具，租户不能覆盖平台 namespace。Draft 不通过
   * 普通租户 RLS 暴露；已发布但没有有效发布记录时 version 为空。
   */
  findVisibleByName(namespace: string, externalName: string) {
    return this.transaction.select({
      id: tools.id,
      namespace: tools.namespace,
      externalName: tools.externalName,
      description: tools.description,
      riskLevel: tools.riskLevel,
      status: tools.status,
      connectionId: tools.connectionId,
      versionId: toolVersions.id,
      version: toolVersions.version,
      inputSchema: toolVersions.inputSchema,
      executionConfig: toolVersions.executionConfig,
      responseMapping: toolVersions.responseMapping,
      confirmationPolicy: toolVersions.confirmationPolicy,
      idempotencyPolicy: toolVersions.idempotencyPolicy
    }).from(tools)
      .leftJoin(toolPublications, and(eq(toolPublications.toolId, tools.id), isNull(toolPublications.revokedAt)))
      .leftJoin(toolVersions, and(eq(toolVersions.id, toolPublications.toolVersionId), eq(toolVersions.toolId, tools.id)))
      .where(and(
        eq(tools.namespace, namespace),
        eq(tools.externalName, externalName),
        or(eq(tools.ownerScope, "platform"),
          and(eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId),
            sql`NOT EXISTS (SELECT 1 FROM platform_tool_namespaces reserved WHERE reserved.namespace = ${tools.namespace})`))
      ))
      .orderBy(sql`case when ${tools.ownerScope} = 'platform' then 0 else 1 end`)
      .limit(1);
  }

  async createTenantTool(input: {
    id: string; namespace: string; internalName: string; externalName: string;
    description: string; riskLevel: "low" | "medium" | "high"; connectionId: string | null; createdBy: string;
  }) {
    await assertTenantExists(this.transaction, this.tenantId);
    await assertUserExists(this.transaction, input.createdBy);
    if (input.connectionId) {
      const [connection] = await this.transaction.select({ id: businessConnections.id }).from(businessConnections)
        .where(and(eq(businessConnections.id, input.connectionId), eq(businessConnections.tenantId, this.tenantId)))
        .limit(1);
      if (!connection) throw new LogicalReferenceNotFoundError("tools.connection_id");
    }
    await this.assertTenantNamespaceNotReserved(input.namespace);
    return this.transaction.insert(tools).values({
      id: input.id, ownerScope: "tenant", tenantId: this.tenantId, connectionId: input.connectionId,
      namespace: input.namespace, internalName: input.internalName, externalName: input.externalName,
      description: input.description, riskLevel: input.riskLevel, status: "draft", createdBy: input.createdBy
    }).returning();
  }

  async createPlatformTool(input: {
    id: string; namespace: string; internalName: string; externalName: string;
    description: string; riskLevel: "low" | "medium" | "high"; createdBy: string;
  }) {
    await assertUserExists(this.transaction, input.createdBy);
    return this.transaction.insert(tools).values({
      id: input.id, ownerScope: "platform", tenantId: null, connectionId: null,
      namespace: input.namespace, internalName: input.internalName, externalName: input.externalName,
      description: input.description, riskLevel: input.riskLevel, status: "draft", createdBy: input.createdBy
    }).returning();
  }

  async updateDraft(id: string, ownerScope: ToolOwnerScope, input: {
    namespace: string; internalName: string; externalName: string; description: string;
    riskLevel: "low" | "medium" | "high"; connectionId?: string | null;
  }) {
    await this.lockTool(id, ownerScope);
    if (ownerScope === "tenant") {
      await this.assertTenantNamespaceNotReserved(input.namespace);
      if (input.connectionId) {
        const [connection] = await this.transaction.select({ id: businessConnections.id }).from(businessConnections)
          .where(and(eq(businessConnections.id, input.connectionId), eq(businessConnections.tenantId, this.tenantId)))
          .limit(1);
        if (!connection) throw new LogicalReferenceNotFoundError("tools.connection_id");
      }
    } else if (input.connectionId !== null) {
      throw new Error("PLATFORM_TOOL_CONNECTION_FORBIDDEN");
    }
    const conditions = ownerScope === "tenant"
      ? and(eq(tools.id, id), eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId), eq(tools.status, "draft"))
      : and(eq(tools.id, id), eq(tools.ownerScope, "platform"), eq(tools.status, "draft"));
    const [updated] = await this.transaction.update(tools).set({
      namespace: input.namespace, internalName: input.internalName, externalName: input.externalName,
      description: input.description, riskLevel: input.riskLevel,
      ...(input.connectionId !== undefined ? { connectionId: input.connectionId } : {}),
      updatedAt: new Date()
    }).where(conditions).returning();
    return updated ?? null;
  }

  /** 同一工具行锁串行化版本号分配；每次修订追加不可变快照。 */
  async createVersion(toolId: string, ownerScope: ToolOwnerScope, createdBy: string, snapshot: ToolVersionSnapshotInput) {
    await this.lockTool(toolId, ownerScope);
    const [tool] = ownerScope === "tenant" ? await this.getTenantTool(toolId) : await this.getPlatformTool(toolId);
    if (!tool) throw new LogicalReferenceNotFoundError("tool_versions.tool_id");
    if (tool.status !== "draft") throw new Error("TOOL_DRAFT_REQUIRED");
    await assertUserExists(this.transaction, createdBy);
    const [latest] = await this.transaction.select({ version: toolVersions.version }).from(toolVersions)
      .where(eq(toolVersions.toolId, toolId)).orderBy(desc(toolVersions.version)).limit(1);
    const [created] = await this.transaction.insert(toolVersions).values({
      toolId, version: (latest?.version ?? 0) + 1, ...snapshot, createdBy
    }).returning();
    if (!created) throw new Error("TOOL_VERSION_CREATE_FAILED");
    return created;
  }

  /** 发布前检查版本归属；原子撤销旧发布并追加新发布历史。 */
  async publish(toolId: string, toolVersionId: string, ownerScope: ToolOwnerScope, publishedBy: string) {
    await this.lockTool(toolId, ownerScope);
    const [tool] = ownerScope === "tenant" ? await this.getTenantTool(toolId) : await this.getPlatformTool(toolId);
    if (!tool) throw new LogicalReferenceNotFoundError("tools.id");
    if (tool.status === "deprecated") throw new Error("TOOL_DEPRECATED");
    const [version] = await this.transaction.select({ id: toolVersions.id }).from(toolVersions)
      .where(and(eq(toolVersions.id, toolVersionId), eq(toolVersions.toolId, toolId))).limit(1);
    if (!version) throw new LogicalReferenceNotFoundError("tool_publications.tool_version_id");
    await assertUserExists(this.transaction, publishedBy);
    const now = new Date();
    await this.transaction.update(toolPublications).set({ revokedAt: now })
      .where(and(eq(toolPublications.toolId, toolId), isNull(toolPublications.revokedAt)));
    const [publication] = await this.transaction.insert(toolPublications).values({
      toolId, toolVersionId, publishedBy, publishedAt: now
    }).returning();
    await this.transaction.update(tools).set({ status: "published", updatedAt: now }).where(eq(tools.id, toolId));
    if (!publication) throw new Error("TOOL_PUBLISH_FAILED");
    return publication;
  }

  async revokePublication(toolId: string, ownerScope: ToolOwnerScope) {
    await this.lockTool(toolId, ownerScope);
    const [tool] = ownerScope === "tenant" ? await this.getTenantTool(toolId) : await this.getPlatformTool(toolId);
    if (!tool) throw new LogicalReferenceNotFoundError("tools.id");
    if (tool.status === "deprecated") throw new Error("TOOL_DEPRECATED");
    const now = new Date();
    await this.transaction.update(toolPublications).set({ revokedAt: now })
      .where(and(eq(toolPublications.toolId, toolId), isNull(toolPublications.revokedAt)));
    const [updated] = await this.transaction.update(tools).set({ status: "draft", updatedAt: now })
      .where(eq(tools.id, toolId)).returning();
    return updated;
  }

  async changeStatus(toolId: string, ownerScope: ToolOwnerScope, status: "disabled" | "deprecated") {
    await this.lockTool(toolId, ownerScope);
    const [tool] = ownerScope === "tenant" ? await this.getTenantTool(toolId) : await this.getPlatformTool(toolId);
    if (!tool) throw new LogicalReferenceNotFoundError("tools.id");
    if (tool.status === "deprecated" && status !== "deprecated") throw new Error("TOOL_DEPRECATED");
    const now = new Date();
    await this.transaction.update(toolPublications).set({ revokedAt: now })
      .where(and(eq(toolPublications.toolId, toolId), isNull(toolPublications.revokedAt)));
    const [updated] = await this.transaction.update(tools).set({ status, updatedAt: now })
      .where(eq(tools.id, toolId)).returning();
    return updated;
  }

  async listVersions(toolId: string, ownerScope: ToolOwnerScope) {
    const [tool] = ownerScope === "tenant" ? await this.getTenantTool(toolId) : await this.getPlatformTool(toolId);
    if (!tool) throw new LogicalReferenceNotFoundError("tools.id");
    return this.transaction.select().from(toolVersions).where(eq(toolVersions.toolId, toolId))
      .orderBy(desc(toolVersions.version));
  }

  private async lockTool(id: string, ownerScope: ToolOwnerScope) {
    const conditions = ownerScope === "tenant"
      ? and(eq(tools.id, id), eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId))
      : and(eq(tools.id, id), eq(tools.ownerScope, "platform"));
    const [row] = await this.transaction.select({ id: tools.id }).from(tools).where(conditions).for("update").limit(1);
    if (!row) throw new LogicalReferenceNotFoundError("tools.id");
  }

  private async assertTenantNamespaceNotReserved(namespace: string) {
    const [reserved] = await this.transaction.select({ namespace: platformToolNamespaces.namespace })
      .from(platformToolNamespaces).where(eq(platformToolNamespaces.namespace, namespace)).limit(1);
    if (reserved) throw new Error("TOOL_NAMESPACE_RESERVED");
  }
}
