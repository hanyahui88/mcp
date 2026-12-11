import { sql } from "drizzle-orm";
import {
  customType,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea"
});

/** 用户表；用户是平台级身份主体，可加入多个租户。 */
export const users = pgTable(
  "users",
  {
    /** 用户唯一标识；UUID；由数据库生成。 */
    id: uuid("id").defaultRandom().primaryKey(),
    /** 用户展示名称；最多 160 个字符；不得为空。 */
    displayName: varchar("display_name", { length: 160 }).notNull(),
    /** 用户状态；active / suspended / deleted；默认 active。 */
    status: varchar("status", { length: 24 }).notNull().default("active"),
    /** 用户记录创建时间；带时区时间戳；统一使用 UTC。 */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 用户记录最后更新时间；带时区时间戳；统一使用 UTC。 */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("users_status_check", sql`${table.status} in ('active', 'suspended', 'deleted')`)
  ]
);

/** OIDC 外部身份映射；身份唯一键严格使用 issuer + subject，不使用邮箱。 */
export const externalIdentities = pgTable(
  "external_identities",
  {
    /** 外部身份映射唯一标识；UUID；由数据库生成。 */
    id: uuid("id").defaultRandom().primaryKey(),
    /** 所属平台用户标识；UUID 逻辑引用 users.id；应用层校验，不创建物理外键。 */
    userId: uuid("user_id").notNull(),
    /** OIDC 身份提供方发行者标识；必须与 OIDC issuer 精确匹配。 */
    issuer: text("issuer").notNull(),
    /** OIDC 主体标识；由身份提供方分配；只在同一 issuer 内唯一。 */
    subject: text("subject").notNull(),
    /** 登录时取得的邮箱快照；仅用于展示/联系；不参与身份匹配，可为空。 */
    emailSnapshot: text("email_snapshot"),
    /** 外部身份首次绑定时间；带时区时间戳；统一使用 UTC。 */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("external_identities_issuer_subject_uidx").on(table.issuer, table.subject),
    index("external_identities_user_id_idx").on(table.userId),
    check("external_identities_issuer_nonempty_check", sql`length(trim(${table.issuer})) > 0`),
    check("external_identities_subject_nonempty_check", sql`length(trim(${table.subject})) > 0`)
  ]
);

/** 租户表；租户是成员、业务连接和租户资源的隔离边界。 */
export const tenants = pgTable(
  "tenants",
  {
    /** 租户唯一标识；UUID；由数据库生成。 */
    id: uuid("id").defaultRandom().primaryKey(),
    /** 租户名称；最多 160 个字符；不得为空。 */
    name: varchar("name", { length: 160 }).notNull(),
    /** 租户 URL/路由标识；最多 80 个字符；全平台唯一且规范化为小写。 */
    slug: varchar("slug", { length: 80 }).notNull(),
    /** 租户状态；active / suspended / deleted；默认 active。 */
    status: varchar("status", { length: 24 }).notNull().default("active"),
    /** 创建租户的用户标识；UUID 逻辑引用 users.id；应用层校验，不创建物理外键。 */
    createdBy: uuid("created_by").notNull(),
    /** 租户记录创建时间；带时区时间戳；统一使用 UTC。 */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 租户记录最后更新时间；带时区时间戳；统一使用 UTC。 */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** 租户软删除时间；带时区时间戳；未删除时为空。 */
    deletedAt: timestamp("deleted_at", { withTimezone: true })
  },
  (table) => [
    uniqueIndex("tenants_slug_uidx").on(table.slug),
    check("tenants_status_check", sql`${table.status} in ('active', 'suspended', 'deleted')`),
    check("tenants_slug_normalized_check", sql`${table.slug} = lower(${table.slug}) and length(trim(${table.slug})) > 0`)
  ]
);

/** 租户成员关系表；同一用户在同一租户只能有一条成员关系记录。 */
export const tenantMembers = pgTable(
  "tenant_members",
  {
    /** 成员关系唯一标识；UUID；由数据库生成。 */
    id: uuid("id").defaultRandom().primaryKey(),
    /** 所属租户标识；UUID 逻辑引用 tenants.id；应用层校验租户边界。 */
    tenantId: uuid("tenant_id").notNull(),
    /** 成员用户标识；UUID 逻辑引用 users.id；应用层校验用户存在。 */
    userId: uuid("user_id").notNull(),
    /** 租户内平台角色；owner / admin / member；默认 member。 */
    role: varchar("role", { length: 32 }).notNull().default("member"),
    /** 成员关系状态；active / invited / suspended / removed；默认 active。 */
    status: varchar("status", { length: 24 }).notNull().default("active"),
    /** 成员实际加入时间；带时区时间戳；未加入时为空。 */
    joinedAt: timestamp("joined_at", { withTimezone: true }),
    /** 成员关系创建时间；带时区时间戳；统一使用 UTC。 */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 成员关系最后更新时间；带时区时间戳；统一使用 UTC。 */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("tenant_members_tenant_user_uidx").on(table.tenantId, table.userId),
    index("tenant_members_user_status_idx").on(table.userId, table.status),
    index("tenant_members_tenant_status_idx").on(table.tenantId, table.status),
    check("tenant_members_role_check", sql`${table.role} in ('owner', 'admin', 'member')`),
    check("tenant_members_status_check", sql`${table.status} in ('active', 'invited', 'suspended', 'removed')`)
  ]
);

/** 租户邀请表；只保存邀请 Token 哈希，不保存可直接使用的邀请 Token。 */
export const tenantInvitations = pgTable(
  "tenant_invitations",
  {
    /** 邀请记录唯一标识；UUID；由数据库生成。 */
    id: uuid("id").defaultRandom().primaryKey(),
    /** 所属租户标识；UUID 逻辑引用 tenants.id；应用层校验租户边界。 */
    tenantId: uuid("tenant_id").notNull(),
    /** 规范化邀请邮箱；小写且去除首尾空格；仅用于邀请和展示，不作为平台身份键。 */
    emailNormalized: text("email_normalized").notNull(),
    /** 被邀请人加入租户后的角色；admin / member；禁止通过邀请授予 owner。 */
    role: varchar("role", { length: 32 }).notNull().default("member"),
    /** 邀请 Token 的单向哈希；BYTEA；不得保存原始 Token。 */
    tokenHash: bytea("token_hash").notNull(),
    /** 邀请过期时间；带时区时间戳；过期后不可接受。 */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** 邀请接受时间；带时区时间戳；未接受时为空。 */
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    /** 邀请撤销时间；带时区时间戳；未撤销时为空。 */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** 发出邀请的用户标识；UUID 逻辑引用 users.id；应用层校验，不创建物理外键。 */
    invitedBy: uuid("invited_by").notNull(),
    /** 邀请记录创建时间；带时区时间戳；统一使用 UTC。 */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("tenant_invitations_pending_email_uidx")
      .on(table.tenantId, table.emailNormalized)
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
    index("tenant_invitations_tenant_expires_idx").on(table.tenantId, table.expiresAt),
    check("tenant_invitations_email_normalized_check", sql`${table.emailNormalized} = lower(trim(${table.emailNormalized})) and length(${table.emailNormalized}) > 0`),
    check("tenant_invitations_role_check", sql`${table.role} in ('admin', 'member')`),
    check("tenant_invitations_token_hash_nonempty_check", sql`octet_length(${table.tokenHash}) > 0`),
    check("tenant_invitations_expiry_check", sql`${table.expiresAt} > ${table.createdAt}`)
  ]
);


/** 平台管理员授权记录；仅由受控运维通道授予或撤销，应用角色只允许本人读取。 */
export const platformAdmins = pgTable("platform_admins", {
  /** 平台管理员用户标识；UUID 主键；仅由受控运维流程写入。 */
  userId: uuid("user_id").primaryKey(),
  /** 授予管理员权限的操作者用户标识；UUID；系统初始化授权时可为空。 */
  grantedBy: uuid("granted_by"),
  /** 管理员授权状态；active / revoked；默认 active。 */
  status: varchar("status", { length: 24 }).notNull().default("active"),
  /** 管理员权限授予时间；带时区时间戳；统一使用 UTC。 */
  grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  /** 管理员权限撤销时间；带时区时间戳；active 状态时为空。 */
  revokedAt: timestamp("revoked_at", { withTimezone: true })
}, (table) => [
  check("platform_admins_status_check", sql`${table.status} in ('active', 'revoked')`),
  check("platform_admins_revocation_check", sql`(${table.status} = 'active' and ${table.revokedAt} is null) or (${table.status} = 'revoked' and ${table.revokedAt} is not null)`)
]);


export const userSessions = pgTable("user_sessions", {
  /** 会话记录唯一标识；UUID；由数据库生成。 */
  id: uuid("id").defaultRandom().primaryKey(),
  /** 所属平台用户标识；UUID 逻辑引用 users.id；应用层校验，不创建物理外键。 */
  userId: uuid("user_id").notNull(),
  /** 随机 Session Token 的 SHA-256 哈希；BYTEA；不得保存原始 Cookie Token。 */
  tokenHash: bytea("token_hash").notNull(),
  /** OIDC 身份发行者；用于会话身份一致性检查。 */
  issuer: text("issuer").notNull(),
  /** OIDC 主体标识；与 issuer 共同标识外部身份。 */
  subject: text("subject").notNull(),
  /** 会话过期时间；带时区时间戳；过期后不可继续使用。 */
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  /** 会话撤销时间；带时区时间戳；未撤销时为空。 */
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  /** 最近一次成功使用时间；带时区时间戳；可为空。 */
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  /** 会话创建时间；带时区时间戳；统一使用 UTC。 */
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  uniqueIndex("user_sessions_token_hash_uidx").on(table.tokenHash),
  index("user_sessions_user_expires_idx").on(table.userId, table.expiresAt),
  check("user_sessions_token_hash_length_check", sql`octet_length(${table.tokenHash}) = 32`),
  check("user_sessions_subject_nonempty_check", sql`length(trim(${table.subject})) > 0`),
  check("user_sessions_issuer_nonempty_check", sql`length(trim(${table.issuer})) > 0`),
  check("user_sessions_expiry_check", sql`${table.expiresAt} > ${table.createdAt}`)
]);
