import { and, eq } from "drizzle-orm";
import type { TenantTransaction } from "../tenant-context.js";
import { businessConnections } from "../schema/saas.js";
import { assertTenantExists, assertUserExists } from "../integrity.js";

/** 业务连接仓储；所有读写均显式带 tenantId 条件，并要求调用方传入 TenantTransaction。 */
export class BusinessConnectionRepository {
  constructor(private readonly transaction: TenantTransaction, private readonly tenantId: string) {}

  /** 按租户列出连接；不提供跨租户查询方法。 */
  list() {
    return this.transaction.select().from(businessConnections)
      .where(eq(businessConnections.tenantId, this.tenantId));
  }

  /** 按租户和主键读取连接；跨租户 ID 返回空结果。 */
  getById(id: string) {
    return this.transaction.select().from(businessConnections)
      .where(and(eq(businessConnections.id, id), eq(businessConnections.tenantId, this.tenantId)))
      .limit(1);
  }

  /** 创建连接；tenantId 由仓储上下文覆盖，并在同一事务内校验租户和创建者引用。 */
  async create(input: Omit<typeof businessConnections.$inferInsert, "tenantId">) {
    await assertTenantExists(this.transaction, this.tenantId);
    await assertUserExists(this.transaction, input.createdBy);
    return this.transaction.insert(businessConnections)
      .values({ ...input, tenantId: this.tenantId })
      .returning();
  }

  /** 更新连接；更新条件同时绑定租户，禁止通过猜测 ID 修改其他租户记录。 */
  update(id: string, input: Partial<Omit<typeof businessConnections.$inferInsert, "id" | "tenantId" | "createdAt">>) {
    return this.transaction.update(businessConnections)
      .set({ ...input, updatedAt: new Date() })
      .where(and(eq(businessConnections.id, id), eq(businessConnections.tenantId, this.tenantId)))
      .returning();
  }
}
