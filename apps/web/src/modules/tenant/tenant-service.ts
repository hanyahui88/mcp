import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createTenantContext, type TenantContext } from "@mcp/core";
import type { TenantRepository } from "@mcp/database";
import type { PlatformSession } from "../identity/identity-service.js";

export class TenantAccessError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
    this.name = "TenantAccessError";
  }
}

export interface TenantActor {
  userId: string;
  role: "owner" | "admin" | "member";
}

const slugPattern = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireUuid(value: string) {
  if (!uuidPattern.test(value)) throw new TenantAccessError("VALIDATION_FAILED", 400);
}

/** 将 OIDC Session 与数据库当前成员关系合并为可信 TenantContext。 */
export class TenantContextFactory {
  constructor(private readonly tenants: TenantRepository) {}

  async resolve(session: PlatformSession, tenantId: string, requestId: string) {
    requireUuid(tenantId);
    const membership = await this.tenants.resolveMembership(session.userId, tenantId);
    if (!membership) throw new TenantAccessError("TENANT_MEMBERSHIP_REQUIRED", 403);
    if (membership.tenantStatus !== "active" || membership.membershipStatus !== "active") {
      throw new TenantAccessError("TENANT_ACCESS_SUSPENDED", 403);
    }
    const context = createTenantContext({
      tenantId: membership.tenantId, userId: session.userId,
      issuer: session.issuer, platformSubject: session.subject,
      scopes: [], requestId, expiresAt: session.expiresAt.getTime()
    });
    return { context, membership };
  }

  async create(session: PlatformSession, tenantId: string, requestId: string): Promise<TenantContext> {
    return (await this.resolve(session, tenantId, requestId)).context;
  }
}

/** 平台租户服务；业务系统的角色和数据权限不在此处处理。 */
export class TenantService {
  constructor(private readonly tenants: TenantRepository) {}

  async create(input: { userId: string; name: string; slug: string }) {
    const name = input.name.trim();
    const slug = input.slug.trim().toLowerCase();
    if (!name || name.length > 160 || !slugPattern.test(slug)) {
      throw new TenantAccessError("VALIDATION_FAILED", 400);
    }
    try {
      return await this.tenants.createTenant({ id: randomUUID(), userId: input.userId, name, slug });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "23505") {
        throw new TenantAccessError("TENANT_SLUG_TAKEN", 409);
      }
      throw error;
    }
  }

  list(userId: string) { return this.tenants.listForUser(userId); }

  /** 为首次登录选择第一个仍有效的成员租户；返回前重新验证数据库成员关系。 */
  async resolveDefault(session: PlatformSession, requestId: string) {
    const memberships = await this.list(session.userId);
    for (const membership of memberships) {
      if (membership.tenantStatus !== "active" || membership.membershipStatus !== "active") continue;
      const { context, actor } = await this.authorize(session, membership.tenantId, requestId);
      return { tenantId: context.tenantId, role: actor.role };
    }
    return null;
  }

  async authorize(session: PlatformSession, tenantId: string, requestId: string) {
    const { context, membership } = await new TenantContextFactory(this.tenants).resolve(session, tenantId, requestId);
    return { context, actor: { userId: session.userId, role: membership.role } satisfies TenantActor };
  }

  async get(session: PlatformSession, tenantId: string, requestId: string) {
    const { actor } = await this.authorize(session, tenantId, requestId);
    const tenant = await this.tenants.getTenant(tenantId, session.userId);
    if (!tenant) throw new TenantAccessError("TENANT_NOT_FOUND", 404);
    return { tenant, role: actor.role };
  }

  async update(
    session: PlatformSession,
    tenantId: string,
    input: { name?: string; slug?: string },
    requestId: string
  ) {
    const { actor } = await this.authorize(session, tenantId, requestId);
    if (actor.role !== "owner" && actor.role !== "admin") {
      throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    }
    const patch: { name?: string; slug?: string } = {};
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name || name.length > 160) throw new TenantAccessError("VALIDATION_FAILED", 400);
      patch.name = name;
    }
    if (input.slug !== undefined) {
      const slug = input.slug.trim().toLowerCase();
      if (!slugPattern.test(slug)) throw new TenantAccessError("VALIDATION_FAILED", 400);
      patch.slug = slug;
    }
    if (Object.keys(patch).length === 0) throw new TenantAccessError("VALIDATION_FAILED", 400);
    try {
      const tenant = await this.tenants.updateTenant(tenantId, session.userId, patch);
      if (!tenant) throw new TenantAccessError("TENANT_NOT_FOUND", 404);
      return tenant;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "23505") {
        throw new TenantAccessError("TENANT_SLUG_TAKEN", 409);
      }
      throw error;
    }
  }

  async listMembers(session: PlatformSession, tenantId: string, requestId: string) {
    await this.authorize(session, tenantId, requestId);
    return this.tenants.listMembers(tenantId, session.userId);
  }

  async changeRole(session: PlatformSession, tenantId: string, memberId: string, role: "owner" | "admin" | "member", requestId: string) {
    requireUuid(memberId);
    const { actor } = await this.authorize(session, tenantId, requestId);
    if (actor.role !== "owner") throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    if (role === "owner") return this.tenants.transferOwnership(tenantId, memberId, session.userId);
    return this.tenants.updateMemberRole(tenantId, memberId, role, session.userId);
  }

  async removeMember(session: PlatformSession, tenantId: string, memberId: string, requestId: string) {
    requireUuid(memberId);
    const { actor } = await this.authorize(session, tenantId, requestId);
    if (actor.role !== "owner" && actor.role !== "admin") throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    return this.tenants.removeMember(tenantId, memberId, session.userId);
  }

  async invite(session: PlatformSession, tenantId: string, email: string, role: "admin" | "member", requestId: string) {
    const { actor } = await this.authorize(session, tenantId, requestId);
    if (actor.role === "member" || (actor.role === "admin" && role !== "member")) {
      throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 320) {
      throw new TenantAccessError("VALIDATION_FAILED", 400);
    }
    const token = randomBytes(32).toString("base64url");
    let invitation: Awaited<ReturnType<TenantRepository["createInvitation"]>>;
    try {
      invitation = await this.tenants.createInvitation({
        tenantId, email: normalizedEmail, role,
        tokenHash: createHash("sha256").update(token).digest(),
        invitedBy: session.userId, expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "23505") {
        throw new TenantAccessError("TENANT_INVITATION_PENDING", 409);
      }
      throw error;
    }
    // 明文邀请 Token 仅在创建响应中返回一次；数据库只保存 SHA-256 哈希。
    return { ...invitation, token };
  }

  /** 邀请列表仅 Owner/Admin 可见；Token 永不出现在响应中。 */
  async listInvitations(session: PlatformSession, tenantId: string, requestId: string) {
    const { actor } = await this.authorize(session, tenantId, requestId);
    if (actor.role !== "owner" && actor.role !== "admin") {
      throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    }
    return this.tenants.listInvitations(tenantId, session.userId);
  }

  async revokeInvitation(session: PlatformSession, tenantId: string, invitationId: string, requestId: string) {
    requireUuid(invitationId);
    const { actor } = await this.authorize(session, tenantId, requestId);
    if (actor.role !== "owner" && actor.role !== "admin") throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    return this.tenants.revokeInvitation(tenantId, invitationId, session.userId);
  }

  async acceptInvitation(session: PlatformSession, token: string) {
    // emailSnapshot 仅在 OIDC email_verified=true 时写入，未验证邮箱不能接受邮箱邀请。
    if (!session.emailSnapshot) throw new TenantAccessError("VERIFIED_EMAIL_REQUIRED", 403);
    if (typeof token !== "string" || token.length < 32 || token.length > 128) {
      throw new TenantAccessError("TENANT_INVITATION_INVALID", 400);
    }
    try {
      return await this.tenants.acceptInvitation({
        userId: session.userId, email: session.emailSnapshot.trim().toLowerCase(),
        tokenHash: createHash("sha256").update(token).digest()
      });
    } catch (error) {
      if (error instanceof Error && error.message === "TENANT_INVITATION_INVALID") {
        throw new TenantAccessError("TENANT_INVITATION_INVALID", 404);
      }
      throw error;
    }
  }
}
