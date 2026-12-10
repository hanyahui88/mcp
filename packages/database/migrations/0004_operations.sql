-- DB-04 第二批：任务、文件、幂等、Outbox、审计、用量与配额。
-- 所有租户数据均不创建物理外键；逻辑引用由应用层在同一事务中校验。

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  created_by uuid NOT NULL,
  connection_id uuid,
  tool_id uuid NOT NULL,
  tool_version_id uuid NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'queued',
  priority integer NOT NULL DEFAULT 0,
  input jsonb NOT NULL,
  output jsonb,
  error_code varchar(80),
  error_message text,
  scheduled_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tasks_status_check CHECK (status IN ('queued','running','succeeded','failed','cancelled','expired')),
  CONSTRAINT tasks_priority_check CHECK (priority BETWEEN -100 AND 100),
  CONSTRAINT tasks_completion_check CHECK (status NOT IN ('succeeded','failed','cancelled','expired') OR completed_at IS NOT NULL)
);
--> statement-breakpoint
COMMENT ON TABLE tasks IS '异步任务主表；租户隔离；输入输出不得包含凭证明文。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.id IS '任务唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id；由 TenantContext 提供。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.created_by IS '任务创建用户标识；UUID 逻辑引用 users.id；应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.connection_id IS '业务连接标识；UUID 逻辑引用 business_connections.id；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.tool_id IS '工具标识；UUID 逻辑引用 tools.id。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.tool_version_id IS '工具版本标识；UUID 逻辑引用 tool_versions.id。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.status IS '任务状态；queued/running/succeeded/failed/cancelled/expired。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.priority IS '任务优先级；范围 -100 至 100；数值越大优先级越高。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.input IS '任务输入 JSON；禁止存储 Token、API Key 等凭证明文。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.output IS '任务输出 JSON；必须经过敏感信息脱敏；未完成时为空。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.error_code IS '任务错误代码；稳定的机器可读错误标识；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.error_message IS '任务错误摘要；不得包含密钥、Token 或其他敏感信息。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.scheduled_at IS '任务计划执行时间；带时区时间戳。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.started_at IS '任务首次开始执行时间；带时区时间戳；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.completed_at IS '任务终态完成时间；带时区时间戳；未完成时为空。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.expires_at IS '任务过期时间；带时区时间戳；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.created_at IS '任务创建时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint
COMMENT ON COLUMN tasks.updated_at IS '任务最后更新时间；带时区时间戳；统一使用 UTC。';
--> statement-breakpoint
CREATE INDEX tasks_tenant_status_schedule_idx ON tasks(tenant_id,status,scheduled_at);
--> statement-breakpoint
CREATE INDEX tasks_tenant_created_idx ON tasks(tenant_id,created_at);
--> statement-breakpoint

CREATE TABLE task_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  task_id uuid NOT NULL,
  attempt_number integer NOT NULL,
  worker_id varchar(160),
  status varchar(24) NOT NULL DEFAULT 'running',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_code varchar(80),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_attempts_number_check CHECK (attempt_number > 0),
  CONSTRAINT task_attempts_status_check CHECK (status IN ('running','succeeded','failed','cancelled')),
  CONSTRAINT task_attempts_finish_check CHECK (status = 'running' OR finished_at IS NOT NULL)
);
--> statement-breakpoint
COMMENT ON TABLE task_attempts IS '任务执行尝试记录；每次重试单独留档，不覆盖历史尝试。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.id IS '任务尝试唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.task_id IS '所属任务标识；UUID 逻辑引用 tasks.id。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.attempt_number IS '同一任务内的尝试序号；从 1 开始递增。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.worker_id IS '执行该次尝试的 Worker 标识；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.status IS '尝试状态；running/succeeded/failed/cancelled。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.started_at IS '尝试开始时间；带时区时间戳。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.finished_at IS '尝试结束时间；带时区时间戳；运行中为空。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.error_code IS '尝试错误代码；稳定的机器可读标识；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.error_message IS '尝试错误摘要；不得包含凭证明文。';
--> statement-breakpoint
COMMENT ON COLUMN task_attempts.created_at IS '尝试记录创建时间；带时区时间戳。';
--> statement-breakpoint
CREATE UNIQUE INDEX task_attempts_tenant_task_number_uidx ON task_attempts(tenant_id,task_id,attempt_number);
--> statement-breakpoint
CREATE INDEX task_attempts_tenant_task_started_idx ON task_attempts(tenant_id,task_id,started_at);
--> statement-breakpoint

CREATE TABLE stored_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  owner_user_id uuid NOT NULL,
  task_id uuid,
  storage_provider varchar(24) NOT NULL,
  bucket varchar(255) NOT NULL,
  object_key text NOT NULL,
  original_filename varchar(512) NOT NULL,
  content_type varchar(160) NOT NULL,
  size_bytes integer NOT NULL,
  checksum_sha256 varchar(64) NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'available',
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT stored_files_provider_check CHECK (storage_provider IN ('oss','s3','r2')),
  CONSTRAINT stored_files_size_check CHECK (size_bytes >= 0),
  CONSTRAINT stored_files_checksum_check CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT stored_files_status_check CHECK (status IN ('pending','available','quarantined','deleted'))
);
--> statement-breakpoint
COMMENT ON TABLE stored_files IS '对象存储文件元数据；不保存文件二进制和可公开访问 URL。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.id IS '文件元数据唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.owner_user_id IS '文件所有者用户标识；UUID 逻辑引用 users.id。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.task_id IS '关联任务标识；UUID 逻辑引用 tasks.id；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.storage_provider IS '对象存储供应商；oss/s3/r2。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.bucket IS '对象存储 Bucket 名称。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.object_key IS '对象存储内部 Key；不得作为公开下载 URL。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.original_filename IS '用户上传时的原始文件名；仅用于展示。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.content_type IS '文件 MIME 类型；服务端检测后写入。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.size_bytes IS '文件大小；单位字节；不得为负数。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.checksum_sha256 IS '文件内容 SHA-256 十六进制校验和。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.status IS '文件状态；pending/available/quarantined/deleted。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.created_at IS '文件元数据创建时间；带时区时间戳。';
--> statement-breakpoint
COMMENT ON COLUMN stored_files.deleted_at IS '文件软删除时间；带时区时间戳；未删除时为空。';
--> statement-breakpoint
CREATE UNIQUE INDEX stored_files_provider_bucket_key_uidx ON stored_files(storage_provider,bucket,object_key);
--> statement-breakpoint
CREATE INDEX stored_files_tenant_created_idx ON stored_files(tenant_id,created_at);
--> statement-breakpoint
CREATE INDEX stored_files_tenant_owner_idx ON stored_files(tenant_id,owner_user_id);
--> statement-breakpoint

CREATE TABLE idempotency_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  scope varchar(120) NOT NULL,
  idempotency_key varchar(200) NOT NULL,
  request_hash varchar(64) NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'processing',
  response jsonb,
  resource_type varchar(80),
  resource_id uuid,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT idempotency_records_hash_check CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT idempotency_records_status_check CHECK (status IN ('processing','completed','failed'))
);
--> statement-breakpoint
COMMENT ON TABLE idempotency_records IS '请求幂等记录；按租户、业务范围和幂等键唯一，防止重复写操作。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.id IS '幂等记录唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.scope IS '幂等业务范围；例如工具执行或文件上传。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.idempotency_key IS '客户端提供的幂等键；租户和业务范围内唯一。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.request_hash IS '规范化请求体 SHA-256；用于检测同键不同请求。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.status IS '幂等状态；processing/completed/failed。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.response IS '完成后的脱敏响应快照；处理中为空。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.resource_type IS '关联资源类型；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.resource_id IS '关联资源 UUID；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.expires_at IS '幂等记录过期时间；带时区时间戳。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.created_at IS '幂等记录创建时间；带时区时间戳。';
--> statement-breakpoint
COMMENT ON COLUMN idempotency_records.updated_at IS '幂等记录最后更新时间；带时区时间戳。';
--> statement-breakpoint
CREATE UNIQUE INDEX idempotency_records_tenant_scope_key_uidx ON idempotency_records(tenant_id,scope,idempotency_key);
--> statement-breakpoint
CREATE INDEX idempotency_records_expiry_idx ON idempotency_records(expires_at);
--> statement-breakpoint

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  aggregate_type varchar(80) NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type varchar(120) NOT NULL,
  payload jsonb NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outbox_events_status_check CHECK (status IN ('pending','processing','published','dead')),
  CONSTRAINT outbox_events_attempts_check CHECK (attempts >= 0),
  CONSTRAINT outbox_events_published_check CHECK (status <> 'published' OR published_at IS NOT NULL)
);
--> statement-breakpoint
COMMENT ON TABLE outbox_events IS '事务 Outbox 事件；Worker 至少一次投递，消费者必须实现幂等。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.id IS 'Outbox 事件唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.aggregate_type IS '聚合根类型；用于事件路由。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.aggregate_id IS '聚合根记录 UUID；逻辑引用由应用层校验。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.event_type IS '事件类型；稳定且版本化的事件名称。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.payload IS '事件载荷 JSON；必须脱敏且不得包含凭证明文。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.status IS '投递状态；pending/processing/published/dead。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.attempts IS '已投递尝试次数；不得为负数。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.available_at IS '下一次允许投递时间；带时区时间戳。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.published_at IS '成功发布的时间；带时区时间戳；未发布时为空。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.last_error IS '最近一次投递错误摘要；不得包含敏感信息。';
--> statement-breakpoint
COMMENT ON COLUMN outbox_events.created_at IS '事件创建时间；带时区时间戳。';
--> statement-breakpoint
CREATE INDEX outbox_events_dispatch_idx ON outbox_events(status,available_at);
--> statement-breakpoint
CREATE INDEX outbox_events_tenant_created_idx ON outbox_events(tenant_id,created_at);
--> statement-breakpoint

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  actor_type varchar(24) NOT NULL,
  actor_user_id uuid,
  action varchar(120) NOT NULL,
  resource_type varchar(80) NOT NULL,
  resource_id uuid,
  outcome varchar(24) NOT NULL,
  request_id varchar(160),
  ip_hash varchar(64),
  user_agent_hash varchar(64),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_logs_actor_type_check CHECK (actor_type IN ('user','system','worker','platform_admin')),
  CONSTRAINT audit_logs_outcome_check CHECK (outcome IN ('success','denied','failure'))
);
--> statement-breakpoint
COMMENT ON TABLE audit_logs IS '不可变审计日志；敏感标识仅存哈希，metadata 必须脱敏。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.id IS '审计记录唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.actor_type IS '操作者类型；user/system/worker/platform_admin。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.actor_user_id IS '操作者用户标识；UUID 逻辑引用 users.id；系统操作可为空。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.action IS '审计动作；稳定的机器可读动作名称。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.resource_type IS '被操作资源类型。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.resource_id IS '被操作资源 UUID；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.outcome IS '操作结果；success/denied/failure。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.request_id IS '请求追踪标识；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.ip_hash IS '客户端 IP 的不可逆哈希；不保存原始 IP。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.user_agent_hash IS 'User-Agent 的不可逆哈希；不保存原始值。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.metadata IS '脱敏审计扩展 JSON；禁止存储密钥、Token 和个人敏感信息。';
--> statement-breakpoint
COMMENT ON COLUMN audit_logs.created_at IS '审计记录创建时间；带时区时间戳。';
--> statement-breakpoint
CREATE INDEX audit_logs_tenant_created_idx ON audit_logs(tenant_id,created_at);
--> statement-breakpoint
CREATE INDEX audit_logs_tenant_resource_idx ON audit_logs(tenant_id,resource_type,resource_id);
--> statement-breakpoint

CREATE TABLE usage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  subject_type varchar(32) NOT NULL,
  subject_id uuid,
  metric varchar(80) NOT NULL,
  quantity integer NOT NULL,
  unit varchar(24) NOT NULL,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  source_type varchar(80) NOT NULL,
  source_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT usage_records_subject_type_check CHECK (subject_type IN ('tenant','user','connection','tool')),
  CONSTRAINT usage_records_quantity_check CHECK (quantity >= 0),
  CONSTRAINT usage_records_period_check CHECK (period_end > period_start)
);
--> statement-breakpoint
COMMENT ON TABLE usage_records IS '用量事实流水；按租户、计量主体和计量周期追加记录，不覆盖历史。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.id IS '用量记录唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.subject_type IS '计量主体类型；tenant/user/connection/tool。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.subject_id IS '计量主体 UUID；租户级指标可为空。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.metric IS '计量指标名称；例如 tool_calls、tokens、storage_bytes。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.quantity IS '本条记录计量数量；非负整数。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.unit IS '计量单位；例如 call/token/byte。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.period_start IS '计量周期开始时间；带时区时间戳。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.period_end IS '计量周期结束时间；必须晚于开始时间。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.source_type IS '用量来源类型；用于追踪产生用量的业务模块。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.source_id IS '用量来源记录 UUID；可为空。';
--> statement-breakpoint
COMMENT ON COLUMN usage_records.created_at IS '用量记录创建时间；带时区时间戳。';
--> statement-breakpoint
CREATE INDEX usage_records_tenant_metric_period_idx ON usage_records(tenant_id,metric,period_start);
--> statement-breakpoint
CREATE INDEX usage_records_tenant_subject_period_idx ON usage_records(tenant_id,subject_type,subject_id,period_start);
--> statement-breakpoint

CREATE TABLE quota_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  metric varchar(80) NOT NULL,
  period varchar(24) NOT NULL,
  limit_value integer NOT NULL,
  hard_limit boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quota_policies_period_check CHECK (period IN ('hour','day','month')),
  CONSTRAINT quota_policies_limit_check CHECK (limit_value >= 0)
);
--> statement-breakpoint
COMMENT ON TABLE quota_policies IS '租户用量配额策略；定义指标、周期、额度及是否硬性阻断。';
--> statement-breakpoint
COMMENT ON COLUMN quota_policies.id IS '配额策略唯一标识；UUID；由数据库生成。';
--> statement-breakpoint
COMMENT ON COLUMN quota_policies.tenant_id IS '所属租户标识；UUID 逻辑引用 tenants.id。';
--> statement-breakpoint
COMMENT ON COLUMN quota_policies.metric IS '计量指标名称；与 usage_records.metric 保持一致。';
--> statement-breakpoint
COMMENT ON COLUMN quota_policies.period IS '配额周期；hour/day/month。';
--> statement-breakpoint
COMMENT ON COLUMN quota_policies.limit_value IS '周期额度上限；非负整数。';
--> statement-breakpoint
COMMENT ON COLUMN quota_policies.hard_limit IS '是否硬限制；true 超额阻断，false 仅告警。';
--> statement-breakpoint
COMMENT ON COLUMN quota_policies.enabled IS '配额策略是否启用。';
--> statement-breakpoint
COMMENT ON COLUMN quota_policies.created_at IS '配额策略创建时间；带时区时间戳。';
--> statement-breakpoint
COMMENT ON COLUMN quota_policies.updated_at IS '配额策略最后更新时间；带时区时间戳。';
--> statement-breakpoint
CREATE UNIQUE INDEX quota_policies_tenant_metric_period_uidx ON quota_policies(tenant_id,metric,period);
--> statement-breakpoint
CREATE INDEX quota_policies_tenant_enabled_idx ON quota_policies(tenant_id,enabled);
--> statement-breakpoint

-- 所有新增业务表启用并强制 RLS。
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tasks_tenant_access ON tasks FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY tasks_tenant_access ON tasks IS '任务记录仅允许当前事务 TenantContext 指定的租户读取和写入。';
--> statement-breakpoint
ALTER TABLE task_attempts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE task_attempts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY task_attempts_tenant_access ON task_attempts FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY task_attempts_tenant_access ON task_attempts IS '任务尝试仅允许当前事务 TenantContext 指定的租户读取和写入。';
--> statement-breakpoint
ALTER TABLE stored_files ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE stored_files FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY stored_files_tenant_access ON stored_files FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY stored_files_tenant_access ON stored_files IS '文件元数据仅允许当前事务 TenantContext 指定的租户读取和写入。';
--> statement-breakpoint
ALTER TABLE idempotency_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE idempotency_records FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY idempotency_records_tenant_access ON idempotency_records FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY idempotency_records_tenant_access ON idempotency_records IS '幂等记录仅允许当前事务 TenantContext 指定的租户读取和写入。';
--> statement-breakpoint
ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY outbox_events_tenant_access ON outbox_events FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY outbox_events_tenant_access ON outbox_events IS 'Outbox 事件仅允许当前事务 TenantContext 指定的租户读取和写入。';
--> statement-breakpoint
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_logs_tenant_read ON audit_logs FOR SELECT USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY audit_logs_tenant_append ON audit_logs FOR INSERT WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY audit_logs_tenant_read ON audit_logs IS '审计记录仅允许当前事务租户上下文读取。';
--> statement-breakpoint
COMMENT ON POLICY audit_logs_tenant_append ON audit_logs IS '审计记录仅允许当前事务租户上下文追加；禁止普通角色更新和删除。';
--> statement-breakpoint
ALTER TABLE usage_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE usage_records FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY usage_records_tenant_access ON usage_records FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY usage_records_tenant_access ON usage_records IS '用量记录仅允许当前事务 TenantContext 指定的租户读取和写入。';
--> statement-breakpoint
ALTER TABLE quota_policies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE quota_policies FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY quota_policies_tenant_access ON quota_policies FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY quota_policies_tenant_access ON quota_policies IS '配额策略仅允许当前事务 TenantContext 指定的租户读取和写入。';
