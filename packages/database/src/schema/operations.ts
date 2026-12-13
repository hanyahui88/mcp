import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

/** 异步任务；租户隔离，输入输出仅保存业务数据，不得写入凭证明文。 */
export const tasks = pgTable("tasks", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  createdBy: uuid("created_by").notNull(),
  connectionId: uuid("connection_id"),
  toolId: uuid("tool_id").notNull(),
  toolVersionId: uuid("tool_version_id").notNull(),
  status: varchar("status", { length: 24 }).notNull().default("queued"),
  priority: integer("priority").notNull().default(0),
  input: jsonb("input").notNull(),
  output: jsonb("output"),
  errorCode: varchar("error_code", { length: 80 }),
  errorMessage: text("error_message"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  index("tasks_tenant_status_schedule_idx").on(t.tenantId, t.status, t.scheduledAt),
  index("tasks_tenant_created_idx").on(t.tenantId, t.createdAt),
  check("tasks_status_check", sql`${t.status} in ('queued','running','succeeded','failed','cancelled','expired')`),
  check("tasks_priority_check", sql`${t.priority} between -100 and 100`),
  check("tasks_completion_check", sql`${t.status} not in ('succeeded','failed','cancelled','expired') or ${t.completedAt} is not null`)
]);

/** 任务执行尝试；每次重试创建独立记录，保留执行诊断而不覆盖历史。 */
export const taskAttempts = pgTable("task_attempts", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  taskId: uuid("task_id").notNull(),
  attemptNumber: integer("attempt_number").notNull(),
  workerId: varchar("worker_id", { length: 160 }),
  status: varchar("status", { length: 24 }).notNull().default("running"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
  /** 开始调用上游前写入；非空表示可能已产生外部副作用，租约过期后禁止自动重放。 */
  executionStartedAt: timestamp("execution_started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  errorCode: varchar("error_code", { length: 80 }),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("task_attempts_tenant_task_number_uidx").on(t.tenantId, t.taskId, t.attemptNumber),
  index("task_attempts_tenant_task_started_idx").on(t.tenantId, t.taskId, t.startedAt),
  index("task_attempts_running_lease_idx").on(t.status, t.heartbeatAt).where(sql`${t.status} = 'running'`),
  check("task_attempts_number_check", sql`${t.attemptNumber} > 0`),
  check("task_attempts_status_check", sql`${t.status} in ('running','succeeded','failed','cancelled')`),
  check("task_attempts_finish_check", sql`${t.status} = 'running' or ${t.finishedAt} is not null`)
]);

/** 对象存储文件元数据；数据库不保存文件二进制和可公开访问 URL。 */
export const storedFiles = pgTable("stored_files", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  ownerUserId: uuid("owner_user_id").notNull(),
  taskId: uuid("task_id"),
  storageProvider: varchar("storage_provider", { length: 24 }).notNull(),
  bucket: varchar("bucket", { length: 255 }).notNull(),
  objectKey: text("object_key").notNull(),
  originalFilename: varchar("original_filename", { length: 512 }).notNull(),
  contentType: varchar("content_type", { length: 160 }).notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  checksumSha256: varchar("checksum_sha256", { length: 64 }).notNull(),
  status: varchar("status", { length: 24 }).notNull().default("available"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true })
}, (t) => [
  uniqueIndex("stored_files_provider_bucket_key_uidx").on(t.storageProvider, t.bucket, t.objectKey),
  index("stored_files_tenant_created_idx").on(t.tenantId, t.createdAt),
  index("stored_files_tenant_owner_idx").on(t.tenantId, t.ownerUserId),
  check("stored_files_provider_check", sql`${t.storageProvider} in ('oss','s3','r2')`),
  check("stored_files_size_check", sql`${t.sizeBytes} >= 0`),
  check("stored_files_checksum_check", sql`${t.checksumSha256} ~ '^[0-9a-f]{64}$'`),
  check("stored_files_status_check", sql`${t.status} in ('pending','available','quarantined','deleted')`)
]);


/** OpenAPI 异步导入记录；原始文档仅供导入处理，永不自动发布 Tool。 */
export const openapiImports = pgTable("openapi_imports", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  createdBy: uuid("created_by").notNull(),
  connectionId: uuid("connection_id"),
  sourceType: varchar("source_type", { length: 16 }).notNull(),
  sourceUrl: text("source_url"),
  sourceDocument: text("source_document"),
  options: jsonb("options").notNull(),
  status: varchar("status", { length: 24 }).notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  result: jsonb("result"),
  errorCode: varchar("error_code", { length: 80 }),
  errorMessage: text("error_message"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  index("openapi_imports_tenant_created_idx").on(t.tenantId, t.createdAt),
  index("openapi_imports_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
  check("openapi_imports_source_check", sql`(${t.sourceType} = 'url' and ${t.sourceUrl} is not null and ${t.sourceDocument} is null) or (${t.sourceType} = 'text' and ${t.sourceDocument} is not null and ${t.sourceUrl} is null)`),
  check("openapi_imports_status_check", sql`${t.status} in ('queued','processing','succeeded','failed','cancelled')`),
  check("openapi_imports_attempts_check", sql`${t.attempts} >= 0`)
]);

/** 幂等记录；按租户、业务范围和幂等键唯一，避免重复执行写操作。 */
export const idempotencyRecords = pgTable("idempotency_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  scope: varchar("scope", { length: 120 }).notNull(),
  idempotencyKey: varchar("idempotency_key", { length: 200 }).notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  status: varchar("status", { length: 24 }).notNull().default("processing"),
  response: jsonb("response"),
  resourceType: varchar("resource_type", { length: 80 }),
  resourceId: uuid("resource_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("idempotency_records_tenant_scope_key_uidx").on(t.tenantId, t.scope, t.idempotencyKey),
  index("idempotency_records_expiry_idx").on(t.expiresAt),
  check("idempotency_records_hash_check", sql`${t.requestHash} ~ '^[0-9a-f]{64}$'`),
  check("idempotency_records_status_check", sql`${t.status} in ('processing','completed','failed')`)
]);

/** Outbox 事件；业务事务内写入，后台 Worker 至少一次投递并依赖消费者幂等。 */
export const outboxEvents = pgTable("outbox_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  aggregateType: varchar("aggregate_type", { length: 80 }).notNull(),
  aggregateId: uuid("aggregate_id").notNull(),
  eventType: varchar("event_type", { length: 120 }).notNull(),
  payload: jsonb("payload").notNull(),
  status: varchar("status", { length: 24 }).notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  index("outbox_events_dispatch_idx").on(t.status, t.availableAt, t.lockedAt),
  index("outbox_events_tenant_created_idx").on(t.tenantId, t.createdAt),
  check("outbox_events_status_check", sql`${t.status} in ('pending','processing','published','dead')`),
  check("outbox_events_attempts_check", sql`${t.attempts} >= 0`),
  check("outbox_events_published_check", sql`${t.status} <> 'published' or ${t.publishedAt} is not null`)
]);

/** 不可变审计日志；敏感标识仅存哈希，metadata 必须经过脱敏。 */
export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  actorType: varchar("actor_type", { length: 24 }).notNull(),
  actorUserId: uuid("actor_user_id"),
  action: varchar("action", { length: 120 }).notNull(),
  resourceType: varchar("resource_type", { length: 80 }).notNull(),
  resourceId: uuid("resource_id"),
  outcome: varchar("outcome", { length: 24 }).notNull(),
  requestId: varchar("request_id", { length: 160 }),
  ipHash: varchar("ip_hash", { length: 64 }),
  userAgentHash: varchar("user_agent_hash", { length: 64 }),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  index("audit_logs_tenant_created_idx").on(t.tenantId, t.createdAt),
  index("audit_logs_tenant_resource_idx").on(t.tenantId, t.resourceType, t.resourceId),
  check("audit_logs_actor_type_check", sql`${t.actorType} in ('user','system','worker','platform_admin')`),
  check("audit_logs_outcome_check", sql`${t.outcome} in ('success','denied','failure')`)
]);

/** 平台级审计；与租户 audit_logs 分离，不使用虚构 tenant_id。 */
export const platformAuditLogs = pgTable("platform_audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  actorType: varchar("actor_type", { length: 24 }).notNull().default("platform_admin"),
  actorUserId: uuid("actor_user_id").notNull(),
  action: varchar("action", { length: 120 }).notNull(),
  resourceType: varchar("resource_type", { length: 80 }).notNull(),
  resourceId: uuid("resource_id"),
  outcome: varchar("outcome", { length: 24 }).notNull(),
  requestId: varchar("request_id", { length: 160 }),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  index("platform_audit_logs_created_idx").on(t.createdAt),
  index("platform_audit_logs_resource_idx").on(t.resourceType, t.resourceId),
  check("platform_audit_logs_actor_type_check", sql`${t.actorType} = 'platform_admin'`),
  check("platform_audit_logs_outcome_check", sql`${t.outcome} in ('success','denied','failure')`)
]);

/** 用量流水；按租户、计量主体和计量周期记录不可覆盖的用量事实。 */
export const usageRecords = pgTable("usage_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  subjectType: varchar("subject_type", { length: 32 }).notNull(),
  subjectId: uuid("subject_id"),
  metric: varchar("metric", { length: 80 }).notNull(),
  quantity: integer("quantity").notNull(),
  unit: varchar("unit", { length: 24 }).notNull(),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  sourceType: varchar("source_type", { length: 80 }).notNull(),
  sourceId: uuid("source_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  index("usage_records_tenant_metric_period_idx").on(t.tenantId, t.metric, t.periodStart),
  index("usage_records_tenant_subject_period_idx").on(t.tenantId, t.subjectType, t.subjectId, t.periodStart),
  check("usage_records_subject_type_check", sql`${t.subjectType} in ('tenant','user','connection','tool')`),
  check("usage_records_quantity_check", sql`${t.quantity} >= 0`),
  check("usage_records_period_check", sql`${t.periodEnd} > ${t.periodStart}`)
]);

/** 租户配额策略；每个租户每个计量指标和周期仅有一条生效配置。 */
export const quotaPolicies = pgTable("quota_policies", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  metric: varchar("metric", { length: 80 }).notNull(),
  period: varchar("period", { length: 24 }).notNull(),
  limitValue: integer("limit_value").notNull(),
  hardLimit: boolean("hard_limit").notNull().default(true),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => [
  uniqueIndex("quota_policies_tenant_metric_period_uidx").on(t.tenantId, t.metric, t.period),
  index("quota_policies_tenant_enabled_idx").on(t.tenantId, t.enabled),
  check("quota_policies_period_check", sql`${t.period} in ('hour','day','month')`),
  check("quota_policies_limit_check", sql`${t.limitValue} >= 0`)
]);
