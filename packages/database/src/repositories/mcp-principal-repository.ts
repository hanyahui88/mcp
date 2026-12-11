import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../client.js";
import { withTenantContext } from "../tenant-context.js";
import { mcpClients, mcpInternalRequestNonces, oauthAuthorizations } from "../schema/saas.js";

/** MCP Gateway 的最小授权查询；授权记录必须在对应 tenant-context/RLS 下读取。 */
export class McpPrincipalRepository {
  constructor(private readonly database: Database) {}

  /** 原子消费随机数；唯一主键确保多实例/并发请求不能重放同一签名。 */
  async consumeInternalNonce(nonceHash: Buffer, expiresAt: Date, now = new Date()): Promise<boolean> {
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.internal_mcp_gateway', 'true', true)`);
      await tx.delete(mcpInternalRequestNonces).where(lt(mcpInternalRequestNonces.expiresAt, now));
      const [inserted] = await tx.insert(mcpInternalRequestNonces).values({
        nonceHash, expiresAt
      }).onConflictDoNothing().returning({ nonceHash: mcpInternalRequestNonces.nonceHash });
      return Boolean(inserted);
    });
  }


  /** 按已签发的授权 ID 实时复核撤销、过期和客户端状态；必须在 tenant RLS 下调用。 */
  async findActiveAuthorizationById(input: {
    tenantId: string;
    userId: string;
    authorizationId: string;
    clientId: string;
    issuer: string;
    now?: Date;
  }) {
    return withTenantContext(this.database, input.tenantId, async (tx) => {
      const [row] = await tx.select({
        id: oauthAuthorizations.id,
        tenantId: oauthAuthorizations.tenantId,
        userId: oauthAuthorizations.userId,
        scopes: oauthAuthorizations.scopes,
        expiresAt: oauthAuthorizations.expiresAt,
        clientId: mcpClients.externalClientId
      }).from(oauthAuthorizations)
        .innerJoin(mcpClients, eq(mcpClients.id, oauthAuthorizations.mcpClientId))
        .where(and(
          eq(oauthAuthorizations.id, input.authorizationId),
          eq(oauthAuthorizations.tenantId, input.tenantId),
          eq(oauthAuthorizations.userId, input.userId),
          eq(oauthAuthorizations.authorizationServerIssuer, input.issuer),
          eq(mcpClients.externalClientId, input.clientId),
          eq(mcpClients.status, "active"),
          or(
            eq(mcpClients.ownerScope, "platform"),
            and(eq(mcpClients.ownerScope, "tenant"), eq(mcpClients.tenantId, oauthAuthorizations.tenantId))
          ),
          isNull(oauthAuthorizations.revokedAt),
          gt(oauthAuthorizations.expiresAt, input.now ?? new Date())
        )).limit(1);
      return row ?? null;
    });
  }

  async findActiveAuthorization(input: {
    tenantId: string;
    userId: string;
    issuer: string;
    clientId: string;
    resourceAudience: string;
    jtiHash: Buffer;
    now?: Date;
  }) {
    return withTenantContext(this.database, input.tenantId, async (tx) => {
      const [row] = await tx.select({
        id: oauthAuthorizations.id,
        tenantId: oauthAuthorizations.tenantId,
        userId: oauthAuthorizations.userId,
        scopes: oauthAuthorizations.scopes,
        expiresAt: oauthAuthorizations.expiresAt,
        clientId: mcpClients.externalClientId
      }).from(oauthAuthorizations)
        .innerJoin(mcpClients, eq(mcpClients.id, oauthAuthorizations.mcpClientId))
        .where(and(
          eq(oauthAuthorizations.tenantId, input.tenantId),
          eq(oauthAuthorizations.userId, input.userId),
          eq(oauthAuthorizations.authorizationServerIssuer, input.issuer),
          eq(oauthAuthorizations.resourceAudience, input.resourceAudience),
          eq(oauthAuthorizations.accessTokenJtiHash, input.jtiHash),
          eq(mcpClients.externalClientId, input.clientId),
          eq(mcpClients.status, "active"),
          or(
            eq(mcpClients.ownerScope, "platform"),
            and(eq(mcpClients.ownerScope, "tenant"), eq(mcpClients.tenantId, oauthAuthorizations.tenantId))
          ),
          isNull(oauthAuthorizations.revokedAt),
          gt(oauthAuthorizations.expiresAt, input.now ?? new Date())
        )).limit(1);
      return row ?? null;
    });
  }
}
