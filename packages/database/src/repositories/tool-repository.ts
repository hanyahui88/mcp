import { and, eq } from "drizzle-orm";
import type { TenantTransaction } from "../tenant-context.js";
import { tools, toolVersions, toolPublications } from "../schema/saas.js";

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

  /** 创建租户工具；所有者范围和租户 ID 由可信仓储上下文决定。 */
  createTenantTool(input: Omit<typeof tools.$inferInsert, "tenantId" | "ownerScope">) {
    return this.transaction.insert(tools)
      .values({ ...input, ownerScope: "tenant", tenantId: this.tenantId })
      .returning();
  }

  /** 创建工具版本；调用方必须在同一事务中先校验工具归属。 */
  createVersion(input: typeof toolVersions.$inferInsert) {
    return this.transaction.insert(toolVersions).values(input).returning();
  }

  /** 追加发布记录；发布前应由应用服务校验版本归属和发布权限。 */
  publish(input: typeof toolPublications.$inferInsert) {
    return this.transaction.insert(toolPublications).values(input).returning();
  }
}
