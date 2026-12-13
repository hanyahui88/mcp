import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "../client.js";
import { tenantInvitations, tenantMembers, tenants, users } from "../schema/identity.js";
import { withTenantContext, withUserContext } from "../tenant-context.js";
import type { TenantTransaction } from "../tenant-context.js";

/** 在租户写操作的同一事务中读取操作者角色，避免服务层检查后的 TOCTOU 越权。 */
async function actorRole(tx: TenantTransaction, tenantId: string, userId: string) {
  const [actor] = await tx.select({ role: tenantMembers.role }).from(tenantMembers)
    .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId), eq(tenantMembers.status, "active"))).limit(1);
  return actor?.role ?? null;
}

/** 已验证用户在一个租户内的当前成员快照。 */
export interface TenantMembership {
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  tenantStatus: string;
  userId: string;
  role: "owner" | "admin" | "member";
  membershipStatus: "active" | "invited" | "suspended" | "removed";
}

/**
 * 租户仓储。所有查询显式建立 DB-03 的事务级上下文；
 * 本类不接受调用方传入的角色作为授权依据，只返回数据库当前状态。
 */
export class TenantRepository {
  constructor(private readonly db: Database) {}

  /** 创建租户和首位 Owner 必须原子提交，不能出现无 Owner 的孤儿租户。 */
  async createTenant(input: { id: string; userId: string; name: string; slug: string }) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.current_user_id', ${input.userId}, true)`);
      await tx.execute(sql`select set_config('app.current_tenant_id', ${input.id}, true)`);
      const [tenant] = await tx.insert(tenants).values({
        id: input.id, name: input.name, slug: input.slug, createdBy: input.userId
      }).returning({ id: tenants.id, name: tenants.name, slug: tenants.slug, status: tenants.status });
      if (!tenant) throw new Error("TENANT_CREATE_FAILED");
      await tx.insert(tenantMembers).values({
        tenantId: input.id, userId: input.userId, role: "owner", status: "active", joinedAt: new Date()
      });
      return tenant;
    });
  }

  /** 未选租户前只用用户级 RLS 读取自己的成员关系。 */
  async listForUser(userId: string): Promise<TenantMembership[]> {
    return withUserContext(this.db, userId, async (tx) => {
      const rows = await tx.select({
        tenantId: tenantMembers.tenantId, tenantName: tenants.name, tenantSlug: tenants.slug,
        tenantStatus: tenants.status, userId: tenantMembers.userId, role: tenantMembers.role,
        membershipStatus: tenantMembers.status
      }).from(tenantMembers).innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
        .where(and(eq(tenantMembers.userId, userId), eq(tenantMembers.status, "active"), eq(tenants.status, "active")));
      return rows as TenantMembership[];
    });
  }

  /** 每次切换/请求都重新查库，避免使用过期的成员角色快照。 */
  async resolveMembership(userId: string, tenantId: string): Promise<TenantMembership | null> {
    return withUserContext(this.db, userId, async (tx) => {
      const [row] = await tx.select({
        tenantId: tenantMembers.tenantId, tenantName: tenants.name, tenantSlug: tenants.slug,
        tenantStatus: tenants.status, userId: tenantMembers.userId, role: tenantMembers.role,
        membershipStatus: tenantMembers.status
      }).from(tenantMembers).innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
        .where(and(eq(tenantMembers.userId, userId), eq(tenantMembers.tenantId, tenantId),
          eq(tenantMembers.status, "active"), eq(tenants.status, "active"))).limit(1);
      return (row as TenantMembership | undefined) ?? null;
    });
  }

  /** 租户详情必须通过当前租户上下文读取，并重新确认成员关系。 */
  async getTenant(tenantId: string, actorUserId: string) {
    return withTenantContext(this.db, tenantId, async (tx) => {
      if (!await actorRole(tx, tenantId, actorUserId)) throw new Error("TENANT_MEMBERSHIP_REQUIRED");
      const [tenant] = await tx.select({
        id: tenants.id, name: tenants.name, slug: tenants.slug, status: tenants.status,
        createdAt: tenants.createdAt, updatedAt: tenants.updatedAt
      }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      return tenant ?? null;
    });
  }

  /** 租户资料修改在事务内重新校验角色，并锁定租户行防止并发更新。 */
  async updateTenant(
    tenantId: string,
    actorUserId: string,
    patch: { name?: string; slug?: string }
  ) {
    return withTenantContext(this.db, tenantId, async (tx) => {
      await tx.execute(sql`select id from tenants where id = ${tenantId} for update`);
      const role = await actorRole(tx, tenantId, actorUserId);
      if (role !== "owner" && role !== "admin") throw new Error("AUTHORIZATION_DENIED");
      const [updated] = await tx.update(tenants)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(tenants.id, tenantId))
        .returning({
          id: tenants.id, name: tenants.name, slug: tenants.slug, status: tenants.status,
          createdAt: tenants.createdAt, updatedAt: tenants.updatedAt
        });
      return updated ?? null;
    });
  }

  async listMembers(tenantId: string, actorUserId: string) {
    return withTenantContext(this.db, tenantId, async (tx) => {
      if (!await actorRole(tx, tenantId, actorUserId)) throw new Error("TENANT_MEMBERSHIP_REQUIRED");
      return tx.select({
      memberId: tenantMembers.id, userId: tenantMembers.userId, displayName: users.displayName,
      role: tenantMembers.role, status: tenantMembers.status, joinedAt: tenantMembers.joinedAt,
      createdAt: tenantMembers.createdAt
    }).from(tenantMembers).innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.status, "active")));
    });
  }

  /** Tenant 行锁串行化 Owner 变更，防止并发请求移除最后一位 Owner。 */
  async updateMemberRole(tenantId: string, memberId: string, role: "admin" | "member", actorUserId: string) {
    return withTenantContext(this.db, tenantId, async (tx) => {
      await tx.execute(sql`select id from tenants where id = ${tenantId} for update`);
      if (await actorRole(tx, tenantId, actorUserId) !== "owner") throw new Error("AUTHORIZATION_DENIED");
      const [target] = await tx.select({ id: tenantMembers.id, role: tenantMembers.role })
        .from(tenantMembers).where(and(eq(tenantMembers.id, memberId), eq(tenantMembers.tenantId, tenantId),
          eq(tenantMembers.status, "active"))).limit(1);
      if (!target) throw new Error("TENANT_MEMBER_NOT_FOUND");
      if (target.role === "owner") throw new Error("OWNER_TRANSFER_REQUIRED");
      const [updated] = await tx.update(tenantMembers).set({ role, updatedAt: new Date() })
        .where(eq(tenantMembers.id, memberId)).returning({ id: tenantMembers.id, role: tenantMembers.role });
      return updated;
    });
  }

  /** Owner 转让必须在同一事务内完成，且由租户行锁串行化。 */
  async transferOwnership(tenantId: string, targetMemberId: string, actorUserId: string) {
    return withTenantContext(this.db, tenantId, async (tx) => {
      await tx.execute(sql`select id from tenants where id = ${tenantId} for update`);
      const [actor] = await tx.select({ id: tenantMembers.id, role: tenantMembers.role })
        .from(tenantMembers).where(and(eq(tenantMembers.tenantId, tenantId),
          eq(tenantMembers.userId, actorUserId), eq(tenantMembers.status, "active"))).limit(1);
      const [target] = await tx.select({ id: tenantMembers.id, role: tenantMembers.role })
        .from(tenantMembers).where(and(eq(tenantMembers.tenantId, tenantId),
          eq(tenantMembers.id, targetMemberId), eq(tenantMembers.status, "active"))).limit(1);
      if (!actor || actor.role !== "owner") throw new Error("OWNER_REQUIRED");
      if (!target) throw new Error("TENANT_MEMBER_NOT_FOUND");
      if (target.id === actor.id) throw new Error("OWNER_TRANSFER_TARGET_INVALID");
      if (target.role === "owner") throw new Error("ALREADY_OWNER");
      await tx.update(tenantMembers).set({ role: "admin", updatedAt: new Date() }).where(eq(tenantMembers.id, actor.id));
      const [updated] = await tx.update(tenantMembers).set({ role: "owner", updatedAt: new Date() })
        .where(eq(tenantMembers.id, target.id)).returning({ id: tenantMembers.id, userId: tenantMembers.userId, role: tenantMembers.role });
      if (!updated) throw new Error("OWNER_TRANSFER_FAILED");
      return updated;
    });
  }

  async removeMember(tenantId: string, memberId: string, actorUserId: string) {
    return withTenantContext(this.db, tenantId, async (tx) => {
      await tx.execute(sql`select id from tenants where id = ${tenantId} for update`);
      const role = await actorRole(tx, tenantId, actorUserId);
      if (role !== "owner" && role !== "admin") throw new Error("AUTHORIZATION_DENIED");
      const [target] = await tx.select({ id: tenantMembers.id, userId: tenantMembers.userId, role: tenantMembers.role })
        .from(tenantMembers).where(and(eq(tenantMembers.id, memberId), eq(tenantMembers.tenantId, tenantId),
          eq(tenantMembers.status, "active"))).limit(1);
      if (!target) throw new Error("TENANT_MEMBER_NOT_FOUND");
      if (role === "admin" && (target.role !== "member" || target.userId === actorUserId)) throw new Error("AUTHORIZATION_DENIED");
      if (target.role === "owner") {
        const [count] = await tx.select({ count: sql<number>`count(*)::int` }).from(tenantMembers)
          .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.role, "owner"), eq(tenantMembers.status, "active")));
        if (Number(count?.count ?? 0) <= 1) throw new Error("LAST_OWNER_PROTECTED");
      }
      const [updated] = await tx.update(tenantMembers)
        .set({ status: "removed", updatedAt: new Date() })
        .where(eq(tenantMembers.id, memberId)).returning({ id: tenantMembers.id, userId: tenantMembers.userId });
      return updated;
    });
  }

  async createInvitation(input: { tenantId: string; email: string; role: "admin" | "member"; tokenHash: Buffer; invitedBy: string; expiresAt: Date }) {
    return withTenantContext(this.db, input.tenantId, async (tx) => {
      await tx.execute(sql`select id from tenants where id = ${input.tenantId} for update`);
      const role = await actorRole(tx, input.tenantId, input.invitedBy);
      if (role !== "owner" && !(role === "admin" && input.role === "member")) throw new Error("AUTHORIZATION_DENIED");
      const now = new Date();
      // 过期且未接受的邀请不应永久占用同一邮箱的唯一待处理名额。
      await tx.update(tenantInvitations).set({ revokedAt: now })
        .where(and(eq(tenantInvitations.tenantId, input.tenantId),
          eq(tenantInvitations.emailNormalized, input.email), isNull(tenantInvitations.acceptedAt),
          isNull(tenantInvitations.revokedAt), lt(tenantInvitations.expiresAt, now)));
      const [row] = await tx.insert(tenantInvitations).values({
        tenantId: input.tenantId, emailNormalized: input.email, role: input.role,
        tokenHash: input.tokenHash, invitedBy: input.invitedBy, expiresAt: input.expiresAt
      }).returning({ id: tenantInvitations.id, expiresAt: tenantInvitations.expiresAt, role: tenantInvitations.role });
      if (!row) throw new Error("TENANT_INVITATION_CREATE_FAILED");
      return row;
    });
  }

  /** 邀请列表只返回状态元数据，不返回邀请 Token 或其哈希。 */
  async listInvitations(tenantId: string, actorUserId: string) {
    return withTenantContext(this.db, tenantId, async (tx) => {
      const role = await actorRole(tx, tenantId, actorUserId);
      if (role !== "owner" && role !== "admin") throw new Error("AUTHORIZATION_DENIED");
      return tx.select({
        id: tenantInvitations.id, email: tenantInvitations.emailNormalized,
        role: tenantInvitations.role, expiresAt: tenantInvitations.expiresAt,
        acceptedAt: tenantInvitations.acceptedAt, revokedAt: tenantInvitations.revokedAt,
        createdAt: tenantInvitations.createdAt
      }).from(tenantInvitations).where(eq(tenantInvitations.tenantId, tenantId))
        .orderBy(desc(tenantInvitations.createdAt)).limit(100);
    });
  }

  async revokeInvitation(tenantId: string, invitationId: string, actorUserId: string) {
    return withTenantContext(this.db, tenantId, async (tx) => {
      await tx.execute(sql`select id from tenants where id = ${tenantId} for update`);
      const role = await actorRole(tx, tenantId, actorUserId);
      if (role !== "owner" && role !== "admin") throw new Error("AUTHORIZATION_DENIED");
      const [row] = await tx.update(tenantInvitations).set({ revokedAt: new Date() })
        .where(and(eq(tenantInvitations.id, invitationId), eq(tenantInvitations.tenantId, tenantId),
          isNull(tenantInvitations.acceptedAt), isNull(tenantInvitations.revokedAt)))
        .returning({ id: tenantInvitations.id });
      if (!row) throw new Error("TENANT_INVITATION_NOT_FOUND");
      return row;
    });
  }

  /**
   * 先在 user-context 下按不可猜测 Token 哈希精确定位邀请，再在租户事务内重验并消费。
   * 明文 Token 不进入 SQL 日志或持久化，只使用 SHA-256 哈希。
   */
  async acceptInvitation(input: { userId: string; email: string; tokenHash: Buffer }) {
    const invitation = await withUserContext(this.db, input.userId, async (tx) => {
      await tx.execute(sql`select set_config('app.invitation_token_hash', ${input.tokenHash.toString("hex")}, true)`);
      const [row] = await tx.select({
        tenantId: tenantInvitations.tenantId, email: tenantInvitations.emailNormalized,
        role: tenantInvitations.role, expiresAt: tenantInvitations.expiresAt,
        acceptedAt: tenantInvitations.acceptedAt, revokedAt: tenantInvitations.revokedAt
      }).from(tenantInvitations).where(eq(tenantInvitations.tokenHash, input.tokenHash)).limit(1);
      return row ?? null;
    });
    if (!invitation || invitation.email !== input.email || invitation.acceptedAt || invitation.revokedAt ||
        invitation.expiresAt <= new Date()) throw new Error("TENANT_INVITATION_INVALID");

    return withTenantContext(this.db, invitation.tenantId, async (tx) => {
      await tx.execute(sql`select id from tenants where id = ${invitation.tenantId} for update`);
      const [consumed] = await tx.update(tenantInvitations).set({ acceptedAt: new Date() })
        .where(and(eq(tenantInvitations.tokenHash, input.tokenHash), isNull(tenantInvitations.acceptedAt),
          isNull(tenantInvitations.revokedAt), gt(tenantInvitations.expiresAt, new Date())))
        .returning({ tenantId: tenantInvitations.tenantId, role: tenantInvitations.role });
      if (!consumed) throw new Error("TENANT_INVITATION_INVALID");
      const [existingMember] = await tx.select({ id: tenantMembers.id, status: tenantMembers.status })
        .from(tenantMembers).where(and(eq(tenantMembers.tenantId, invitation.tenantId),
          eq(tenantMembers.userId, input.userId))).limit(1);
      if (existingMember && existingMember.status !== "removed") {
        throw new Error("ALREADY_TENANT_MEMBER");
      }
      const [member] = existingMember
        ? await tx.update(tenantMembers).set({
            role: invitation.role, status: "active", joinedAt: new Date(), updatedAt: new Date()
          }).where(eq(tenantMembers.id, existingMember.id))
          .returning({ id: tenantMembers.id, tenantId: tenantMembers.tenantId, role: tenantMembers.role })
        : await tx.insert(tenantMembers).values({
            tenantId: invitation.tenantId, userId: input.userId, role: invitation.role,
            status: "active", joinedAt: new Date()
          }).returning({ id: tenantMembers.id, tenantId: tenantMembers.tenantId, role: tenantMembers.role });
      if (!member) throw new Error("TENANT_MEMBERSHIP_CREATE_FAILED");
      return member;
    });
  }
}
