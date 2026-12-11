import { check, index, pgTable, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** 高风险工具用户确认挑战；仅保存一次性 Token 的 SHA-256 摘要，不保存 Token 明文。 */
export const toolConfirmationChallenges = pgTable("tool_confirmation_challenges", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  userId: uuid("user_id").notNull(),
  toolId: uuid("tool_id").notNull(),
  toolVersionId: uuid("tool_version_id").notNull(),
  toolName: varchar("tool_name", { length: 260 }).notNull(),
  argumentsHash: varchar("arguments_hash", { length: 64 }).notNull(),
  tokenHash: varchar("token_hash", { length: 64 }),
  status: varchar("status", { length: 16 }).notNull().default("pending"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  index("tool_confirmation_challenges_tenant_user_status_idx").on(t.tenantId, t.userId, t.status),
  index("tool_confirmation_challenges_expiry_idx").on(t.expiresAt),
  uniqueIndex("tool_confirmation_challenges_token_hash_uidx").on(t.tokenHash).where(sql`${t.tokenHash} is not null`),
  check("tool_confirmation_challenges_hash_check", sql`${t.argumentsHash} ~ '^[0-9a-f]{64}$' and (${t.tokenHash} is null or ${t.tokenHash} ~ '^[0-9a-f]{64}$')`),
  check("tool_confirmation_challenges_status_check", sql`${t.status} in ('pending','issued','consumed')`),
  check("tool_confirmation_challenges_approval_check", sql`(${t.status} = 'pending' and ${t.approvedAt} is null and ${t.tokenHash} is null) or (${t.status} in ('issued','consumed') and ${t.approvedAt} is not null)`),
  check("tool_confirmation_challenges_consumed_check", sql`${t.status} <> 'consumed' or ${t.consumedAt} is not null`)
]);
