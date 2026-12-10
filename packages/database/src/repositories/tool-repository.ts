import { and, eq } from "drizzle-orm";
import type { TenantTransaction } from "../tenant-context.js";
import { tools, toolVersions, toolPublications, businessConnections } from "../schema/saas.js";
import { assertTenantExists, assertUserExists, LogicalReferenceNotFoundError } from "../integrity.js";

/** 租户工具仓储；不允许租户仓储创建或修改 platform 范围工具。 */
export class ToolRepository {
  constructor(private readonly transaction: TenantTransaction, private readonly tenantId: string) {}

  /** 仅列出当前租户工具；平台工具由平台专用服务处理。 */
  listTenantTools() {
    return this.transaction.select().from(tools)
      .where(and(eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId)));
  }

  /** 读取租户工具；跨租户工具不可见。 */
  getTenantTool(id: string) {
    return this.transaction.select().from(tools)
      .where(and(eq(tools.id, id), eq(tools.ownerScope, "tenant"), eq(tools.tenantId, this.tenantId)))
      .limit(1);
  }

  /** 创建租户工具；校验租户、创建者及可选连接的逻辑引用。 */
  async createTenantTool(input: Omit<typeof tools.$inferInsert, "tenantId" | "ownerScope">) {
    await assertTenantExists(this.transaction, this.tenantId);
    if (input.createdBy) await assertUserExists(this.transaction, input.createdBy);
    if (input.connectionId) {
      const connection = await this.transaction.select({ id: businessConnections.id })
        .from(businessConnections)
        .where(and(eq(businessConnections.id, input.connectionId), eq(businessConnections.tenantId, this.tenantId)))
        .limit(1);
      if (connection.length === 0) throw new LogicalReferenceNotFoundError("tools.connection_id");
    }
    return this.transaction.insert(tools)
      .values({ ...input, ownerScope: "tenant", tenantId: this.tenantId })
      .returning();
  }

  /** 创建工具版本；在同一事务内确认工具属于当前租户并确认创建者存在。 */
  async createVersion(input: typeof toolVersions.$inferInsert) {
    const tool = await this.getTenantTool(input.toolId);
    if (tool.length === 0) throw new LogicalReferenceNotFoundError("tool_versions.tool_id");
    await assertUserExists(this.transaction, input.createdBy);
    return this.transaction.insert(toolVersions).values(input).returning();
  }

  /** 追加发布记录；验证工具、版本归属及发布操作者，避免跨工具版本引用。 */
  async publish(input: typeof toolPublications.$inferInsert) {
    const tool = await this.getTenantTool(input.toolId);
    if (tool.length === 0) throw new LogicalReferenceNotFoundError("tool_publications.tool_id");
    const version = await this.transaction.select({ id: toolVersions.id })
      .from(toolVersions)
      .where(and(eq(toolVersions.id, input.toolVersionId), eq(toolVersions.toolId, input.toolId)))
      .limit(1);
    if (version.length === 0) throw new LogicalReferenceNotFoundError("tool_publications.tool_version_id");
    await assertUserExists(this.transaction, input.publishedBy);
    return this.transaction.insert(toolPublications).values(input).returning();
  }
}
