import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createTenantContext, type TenantContext } from "@mcp/core";
import type { TenantRepository, TenantMembership } from "@mcp/database";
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

/** 将 OIDC Session 与数据库当前成员关系合并为可信 TenantContext。 */
export class TenantContextFactory {
  constructor(private readonly tenants: TenantRepository) {}

  async create(session: PlatformSession, tenantId: string, requestId: string): Promise<TenantContext> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)) {\n      throw new TenantAccessError("VALIDATION_FAILED", 400);\n    }\n    const membership = await this.tenants.resolveMembership(session.userId, tenantId);
    if (!membership) throw new TenantAccessError("TENANT_MEMBERSHIP_REQUIRED", 403);
    if (membership.tenantStatus !== "active" || membership.membershipStatus !== "active") {
      throw new TenantAccessError("TENANT_ACCESS_SUSPENDED", 403);
    }
    return createTenantContext({
      tenantId: membership.tenantId, userId: session.userId,
      issuer: session.issuer, platformSubject: session.subject,
      scopes: [], requestId, expiresAt: session.expiresAt.getTime()
    });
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
    try {\n      return await this.tenants.createTenant({ id: randomUUID(), userId: input.userId, name, slug });\n    } catch (error) {\n      if (error && typeof error === "object" && "code" in error && error.code === "23505") {\n        throw new TenantAccessError("TENANT_SLUG_TAKEN", 409);\n      }\n      throw error;\n    }
  }

  list(userId: string) { return this.tenants.listForUser(userId); }

  async authorize(session: PlatformSession, tenantId: string, requestId: string) {
    const context = await new TenantContextFactory(this.tenants).create(session, tenantId, requestId);
    const memberships = await this.tenants.resolveMembership(session.userId, tenantId);
    if (!memberships) throw new TenantAccessError("TENANT_MEMBERSHIP_REQUIRED", 403);
    return { context, actor: { userId: session.userId, role: memberships.role } satisfies TenantActor };
  }

  async listMembers(session: PlatformSession, tenantId: string, requestId: string) {
    await this.authorize(session, tenantId, requestId);
    return this.tenants.listMembers(tenantId);
  }

  async changeRole(session: PlatformSession, tenantId: string, memberId: string, role: "owner" | "admin" | "member", requestId: string) {
    const { actor } = await this.authorize(session, tenantId, requestId);
    if (actor.role !== "owner") throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    if (role === "owner") return this.tenants.transferOwnership(tenantId, memberId, session.userId);
    return this.tenants.updateMemberRole(tenantId, memberId, role, session.userId);
  }

  async removeMember(session: PlatformSession, tenantId: string, memberId: string, requestId: string) {
    const { actor } = await this.authorize(session, tenantId, requestId);
    if (actor.role !== "owner" && actor.role !== "admin") throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    const members = await this.tenants.listMembers(tenantId);
    const target = members.find((member) => member.memberId === memberId);
    if (!target) throw new TenantAccessError("TENANT_MEMBER_NOT_FOUND", 404);
    if (actor.role === "admin" && (target.role !== "member" || target.userId === session.userId)) {
      throw new TenantAccessError("AUTHORIZATION_DENIED", 403);
    }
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
    const invitation = await this.tenants.createInvitation({
      tenantId, email: normalizedEmail, role,
      tokenHash: createHash("sha256").update(token).digest(),
      invitedBy: session.userId, expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    });
    // 明文邀请 Token 仅在创建响应中返回一次；数据库只保存 SHA-256 哈希。
    return { ...invitation, token };
  }

  async revokeInvitation(session: PlatformSession, tenantId: string, invitationId: string, requestId: string) {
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
