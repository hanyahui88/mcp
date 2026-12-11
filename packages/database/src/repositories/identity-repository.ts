import { and, eq, gt, isNull } from "drizzle-orm";
import type { Database } from "../client.js";
import { externalIdentities, users, userSessions } from "../schema/identity.js";

export interface VerifiedOidcIdentity {
  issuer: string;
  subject: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
}
export interface ResolvedPlatformUser {
  userId: string;
  issuer: string;
  subject: string;
  displayName: string;
  emailSnapshot: string | null;
  created: boolean;
}

/** 只接受已经完成 OIDC 验证的身份声明；不按 Email 自动合并或绑定用户。 */
export class IdentityRepository {
  constructor(private readonly db: Database) {}

  /** OAuth MCP 只允许绑定已存在的 issuer+subject；不在工具调用时自动创建用户。 */
  async findActiveUserByExternalIdentity(issuer: string, subject: string) {
    const [row] = await this.db.select({
      userId: externalIdentities.userId,
      displayName: users.displayName,
      emailSnapshot: externalIdentities.emailSnapshot
    }).from(externalIdentities)
      .innerJoin(users, eq(users.id, externalIdentities.userId))
      .where(and(eq(externalIdentities.issuer, issuer), eq(externalIdentities.subject, subject), eq(users.status, "active")))
      .limit(1);
    return row ?? null;
  }

  async resolveVerifiedIdentity(identity: VerifiedOidcIdentity): Promise<ResolvedPlatformUser> {
    const existing = await this.db.select({
      userId: externalIdentities.userId,
      displayName: users.displayName,
      status: users.status,
      emailSnapshot: externalIdentities.emailSnapshot
    }).from(externalIdentities)
      .innerJoin(users, eq(users.id, externalIdentities.userId))
      .where(and(eq(externalIdentities.issuer, identity.issuer), eq(externalIdentities.subject, identity.subject)))
      .limit(1);
    if (existing[0]) {
      if (existing[0].status !== "active") throw new Error("PLATFORM_USER_INACTIVE");
      return { userId: existing[0].userId, issuer: identity.issuer, subject: identity.subject,
        displayName: existing[0].displayName, emailSnapshot: existing[0].emailSnapshot, created: false };
    }

    const emailSnapshot = identity.emailVerified === true && identity.email
      ? identity.email.trim().slice(0, 320) : null;
    const displayName = identity.name?.trim().slice(0, 160) || emailSnapshot ||
      `User ${identity.subject.slice(0, 12)}`;
    try {
      return await this.db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({ displayName, status: "active" })
          .returning({ id: users.id, displayName: users.displayName });
        if (!user) throw new Error("PLATFORM_USER_CREATE_FAILED");
        await tx.insert(externalIdentities).values({
          userId: user.id, issuer: identity.issuer, subject: identity.subject, emailSnapshot
        });
        return { userId: user.id, issuer: identity.issuer, subject: identity.subject,
          displayName: user.displayName, emailSnapshot, created: true };
      });
    } catch (error) {
      // 并发首次登录只允许回读完全相同的 issuer+subject 唯一映射。
      const raced = await this.db.select({
        userId: externalIdentities.userId, displayName: users.displayName,
        status: users.status, emailSnapshot: externalIdentities.emailSnapshot
      }).from(externalIdentities).innerJoin(users, eq(users.id, externalIdentities.userId))
        .where(and(eq(externalIdentities.issuer, identity.issuer), eq(externalIdentities.subject, identity.subject)))
        .limit(1);
      if (!raced[0]) throw error;
      if (raced[0].status !== "active") throw new Error("PLATFORM_USER_INACTIVE");
      return { userId: raced[0].userId, issuer: identity.issuer, subject: identity.subject,
        displayName: raced[0].displayName, emailSnapshot: raced[0].emailSnapshot, created: false };
    }
  }
}

/** 会话仓储：数据库中永远不出现浏览器持有的原始 Session Token。 */
export class UserSessionRepository {
  constructor(private readonly db: Database) {}

  async create(input: { userId: string; tokenHash: Buffer; issuer: string; subject: string; expiresAt: Date }) {
    const [session] = await this.db.insert(userSessions).values(input)
      .returning({ id: userSessions.id, expiresAt: userSessions.expiresAt });
    if (!session) throw new Error("SESSION_CREATE_FAILED");
    return session;
  }

  async findActive(tokenHash: Buffer, now = new Date()) {
    const [session] = await this.db.select({
      id: userSessions.id, userId: userSessions.userId, issuer: userSessions.issuer,
      subject: userSessions.subject, expiresAt: userSessions.expiresAt,
      displayName: users.displayName, emailSnapshot: externalIdentities.emailSnapshot
    }).from(userSessions).innerJoin(users, eq(users.id, userSessions.userId))
      .leftJoin(externalIdentities, and(eq(externalIdentities.userId, userSessions.userId),
        eq(externalIdentities.issuer, userSessions.issuer), eq(externalIdentities.subject, userSessions.subject)))
      .where(and(eq(userSessions.tokenHash, tokenHash), isNull(userSessions.revokedAt),
        gt(userSessions.expiresAt, now), eq(users.status, "active"))).limit(1);
    if (session) await this.db.update(userSessions).set({ lastSeenAt: now })
      .where(and(eq(userSessions.id, session.id), isNull(userSessions.revokedAt)));
    return session ?? null;
  }

  async revoke(tokenHash: Buffer, now = new Date()) {
    await this.db.update(userSessions).set({ revokedAt: now })
      .where(and(eq(userSessions.tokenHash, tokenHash), isNull(userSessions.revokedAt)));
  }
}
