import { and, eq, gt, isNull } from "drizzle-orm";
import type { TenantTransaction } from "../tenant-context.js";
import { toolConfirmationChallenges } from "../schema/tool-confirmations.js";

/** 确认挑战仓储；调用方必须在 withTenantContext 事务中使用。 */
export class ToolConfirmationRepository {
  constructor(private readonly tx: TenantTransaction, private readonly tenantId: string) {}

  create(input: {
    id: string; userId: string; toolId: string; toolVersionId: string; toolName: string;
    argumentsHash: string; expiresAt: Date;
  }) {
    return this.tx.insert(toolConfirmationChallenges).values({
      ...input, tenantId: this.tenantId, status: "pending"
    }).returning();
  }

  /** 锁定待确认挑战；用户、租户和状态同时参与筛选，防止 IDOR。 */
  lockForApproval(id: string, userId: string) {
    return this.tx.select().from(toolConfirmationChallenges).where(and(
      eq(toolConfirmationChallenges.id, id),
      eq(toolConfirmationChallenges.tenantId, this.tenantId),
      eq(toolConfirmationChallenges.userId, userId),
      eq(toolConfirmationChallenges.status, "pending"),
      gt(toolConfirmationChallenges.expiresAt, new Date()),
      isNull(toolConfirmationChallenges.approvedAt)
    )).for("update").limit(1);
  }

  /** 只有 pending 且未过期的挑战能签发 Token。 */
  issue(id: string, userId: string, tokenHash: string, now = new Date()) {
    return this.tx.update(toolConfirmationChallenges).set({
      status: "issued", tokenHash, approvedAt: now
    }).where(and(
      eq(toolConfirmationChallenges.id, id),
      eq(toolConfirmationChallenges.tenantId, this.tenantId),
      eq(toolConfirmationChallenges.userId, userId),
      eq(toolConfirmationChallenges.status, "pending"),
      gt(toolConfirmationChallenges.expiresAt, now),
      isNull(toolConfirmationChallenges.approvedAt)
    )).returning();
  }

  /** 以行锁串行化同一 Token 的并发消费。 */
  lockIssuedToken(tokenHash: string, userId: string) {
    return this.tx.select().from(toolConfirmationChallenges).where(and(
      eq(toolConfirmationChallenges.tenantId, this.tenantId),
      eq(toolConfirmationChallenges.userId, userId),
      eq(toolConfirmationChallenges.tokenHash, tokenHash),
      eq(toolConfirmationChallenges.status, "issued"),
      gt(toolConfirmationChallenges.expiresAt, new Date())
    )).for("update").limit(1);
  }

  /** 条件更新是最后一道 CAS 防线；成功一次后所有后续消费均返回空。 */
  consume(input: {
    id: string; userId: string; tokenHash: string; toolId: string;
    toolVersionId: string; argumentsHash: string; now?: Date;
  }) {
    const now = input.now ?? new Date();
    return this.tx.update(toolConfirmationChallenges).set({
      status: "consumed", consumedAt: now
    }).where(and(
      eq(toolConfirmationChallenges.id, input.id),
      eq(toolConfirmationChallenges.tenantId, this.tenantId),
      eq(toolConfirmationChallenges.userId, input.userId),
      eq(toolConfirmationChallenges.tokenHash, input.tokenHash),
      eq(toolConfirmationChallenges.toolId, input.toolId),
      eq(toolConfirmationChallenges.toolVersionId, input.toolVersionId),
      eq(toolConfirmationChallenges.argumentsHash, input.argumentsHash),
      eq(toolConfirmationChallenges.status, "issued"),
      gt(toolConfirmationChallenges.expiresAt, now)
    )).returning();
  }
}
