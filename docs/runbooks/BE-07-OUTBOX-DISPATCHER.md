# BE-07 Outbox Relay 部署说明

Outbox Relay 需要跨租户扫描 `outbox_events`，但不应使用 Web/Worker 的业务数据库账号。部署时由 DBA 创建独立角色，并将权限限制在单张 Outbox 表。

## 1. 创建最小权限角色

以下 SQL 由数据库管理员执行。密码通过 Secret Manager 注入，不要提交到仓库：

```sql
CREATE ROLE mcp_outbox_dispatcher
  LOGIN
  BYPASSRLS
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOINHERIT
  NOREPLICATION;

GRANT CONNECT ON DATABASE mcp TO mcp_outbox_dispatcher;
GRANT USAGE ON SCHEMA public TO mcp_outbox_dispatcher;

GRANT SELECT (
  id, tenant_id, aggregate_type, aggregate_id, event_type,
  payload, status, attempts, available_at, published_at, last_error, created_at
) ON TABLE public.outbox_events TO mcp_outbox_dispatcher;

GRANT UPDATE (
  status, attempts, available_at, published_at, last_error
) ON TABLE public.outbox_events TO mcp_outbox_dispatcher;
```

将 `mcp` 替换为实际数据库名。该角色不能访问 tasks、tools、OAuth 授权、连接、凭证或审计表。由于角色具备 BYPASSRLS，必须持续审计其表级授权；不要向该角色授予 schema-wide 默认表权限。

## 2. Worker 环境变量

- `DATABASE_URL`：正常业务 Worker 数据库身份，受 Tenant RLS 约束。
- `OUTBOX_DATABASE_URL`：上述专用角色的连接串，只供 Outbox Relay 使用。
- `REDIS_URL`：BullMQ Redis 连接串，支持 redis:// 或 rediss://。
- `TOOL_EXECUTION_WORKER_CONCURRENCY`：Worker 并发数，默认 5，范围 1–100。

Outbox Relay 使用独立连接池（最大 2 个连接）。Redis Job payload 仅包含 taskId 和 tenantId；任务参数与身份快照仍保存在 Tenant RLS 保护的 PostgreSQL tasks.input。

## 3. 运维检查

- 检查 Outbox pending/processing/dead 数量和最老事件年龄。
- processing 事件通过 available_at 租约恢复；持续 dead 的事件需排查 Redis、数据库权限和事件格式。
- 不要手工修改 tasks 终态；PostgreSQL tasks 状态是用户查询的权威状态。
- 取消是 best-effort。上游已提交的写操作无法通过取消任务回滚。
- 定期轮换 OUTBOX_DATABASE_URL 凭证；轮换后确认旧角色会话被终止。


## 4. 独立租户级 stale task 调度器

部署一个独立进程，不要把租户目录权限加到业务 Worker 或 Web 服务：

```bash
bun run --cwd workers start:stale-task-reclaimer
```

该进程启动后立即执行一轮扫描，之后按固定间隔执行；收到 SIGTERM/SIGINT 时停止等待并关闭两个数据库连接池。它不连接 Redis、不执行工具、不解密业务凭证，也不需要 OpenBao 权限。

必需环境变量：

- `DATABASE_URL`：普通业务数据库账号，受 Tenant RLS 保护；只用于每个租户的任务回收事务。
- `TENANT_SCHEDULER_DATABASE_URL`：第 5 节的租户目录只读账号；只用于发现活跃租户。

可选环境变量（默认值）：

| 变量 | 默认值 | 允许范围 | 说明 |
|---|---:|---:|---|
| `STALE_TASK_RECLAIMER_POLL_INTERVAL_MS` | 60000 | 5000–300000 | 两轮扫描之间的间隔 |
| `STALE_TASK_RECLAIMER_STALE_AFTER_MS` | 300000 | 60000–3600000 | 心跳失联阈值 |
| `STALE_TASK_TENANT_PAGE_SIZE` | 250 | 1–1000 | 每页发现的租户数 |
| `STALE_TASK_TENANT_CONCURRENCY` | 5 | 1–50 | 并行回收租户数 |
| `STALE_TASK_LIMIT_PER_TENANT` | 100 | 1–500 | 每轮每租户最多处理的任务数 |

调度器按租户 UUID 游标分页，只发现 `tenants.status = active` 的租户；每个租户使用普通业务连接调用 `reclaimStaleToolExecutionTasks`，该函数在同一事务内设置 TenantContext。某个租户失败会记录错误并继续处理其他租户。可运行多个调度器副本；任务行锁与 `SKIP LOCKED` 防止重复回收。

## 5. 租户目录账号（最小权限）

由 DBA 执行以下 SQL。密码通过 Secret Manager 注入，不要提交到仓库。该角色必须与 Outbox Relay 角色分离：

```sql
CREATE ROLE mcp_tenant_scheduler
  LOGIN
  NOSUPERUSER
  NOBYPASSRLS
  NOCREATEDB
  NOCREATEROLE
  NOINHERIT
  NOREPLICATION;

GRANT CONNECT ON DATABASE mcp TO mcp_tenant_scheduler;
GRANT USAGE ON SCHEMA public TO mcp_tenant_scheduler;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM mcp_tenant_scheduler;
DROP POLICY IF EXISTS tenants_scheduler_directory_read ON public.tenants;
CREATE POLICY tenants_scheduler_directory_read ON public.tenants
  FOR SELECT TO mcp_tenant_scheduler USING (true);
GRANT SELECT (id, status) ON TABLE public.tenants TO mcp_tenant_scheduler;
```

将 `mcp` 替换为实际数据库名。租户表仍保持 FORCE ROW LEVEL SECURITY；专用策略只允许该角色读取租户目录行，列级授权进一步限制为 `tenants.id`、`tenants.status`。该角色不得拥有 BYPASSRLS、SUPERUSER，也不得加入任何高权限角色；不能读取租户名称、成员、任务、连接、凭证、OAuth 授权或 Outbox。不要授予 schema-wide 默认权限；新增表权限时必须重新审计该角色。

上线前用该账号验证：

```sql
SELECT id, status FROM public.tenants LIMIT 1; -- 应成功
SELECT name FROM public.tenants LIMIT 1;      -- 应因列权限失败
SELECT * FROM public.tasks LIMIT 1;           -- 应因表权限失败
```

还应确认普通 `DATABASE_URL` 账号不能在缺少 TenantContext 时读取其他租户任务；目录账号不得被传给任务回收函数。

## 6. Worker 崩溃与 stale task 回收规则

Worker 每 500ms 检查取消/运行状态，每 15 秒更新一次任务 `updated_at` 心跳，避免高并发下过度写入。默认每 60 秒扫描一次，将心跳早于 5 分钟的 `running` 任务视为候选：

- 当前 running attempt 的 `execution_started_at IS NULL`：证明尚未越过上游执行边界。将旧 attempt 标记为 `interrupted`，任务恢复为 `queued`，并在同一租户事务内写入新的 Outbox 事件。新事件携带递增的 `attemptNumber`，Relay 使用新的稳定 BullMQ jobId（例如 `task-<id>-attempt-2`）。
- `execution_started_at IS NOT NULL`：上游调用可能已产生副作用，任务和 attempt 均标记为 `interrupted`，错误码为 `TOOL_EXECUTION_OUTCOME_UNKNOWN`，不创建 Outbox 事件、不自动重放。必须先向上游核对业务结果，再由具备权限的人工流程决定后续动作。
- 找不到 running attempt 时按不确定状态处理，不自动重放。

任务行 `FOR UPDATE SKIP LOCKED`、状态条件更新以及同一事务中的 attempt 更新/Outbox 插入共同保证并发安全。安全重排队与 Outbox 发布仍是至少一次投递；不要把 `interrupted` 任务直接批量改回 `queued`。

## 7. 监控、告警与故障处理

- 监控调度器心跳日志（`stale task reclaimer sweep completed`）、每轮租户数、扫描任务数、`requeued`、`interrupted`、`failedTenants`；连续两轮无完成日志应告警。
- 对 `failedTenants > 0`、`interrupted` 数量持续增长、最老未核对任务年龄超 SLA 告警。日志包含租户 ID，错误只记录错误类型，不记录任务输入、凭证或上游响应正文。
- 每个租户的任务指标查询必须在已授权的 TenantContext 内执行。示例：

```sql
BEGIN;
SET LOCAL app.current_tenant_id = '替换为已授权租户 UUID';
SELECT status, count(*) AS task_count, min(updated_at) AS oldest_updated_at
FROM public.tasks
WHERE status IN ('running', 'interrupted')
GROUP BY status;
COMMIT;
```

- 对 `TOOL_EXECUTION_OUTCOME_UNKNOWN`，先核对上游业务状态与幂等记录；没有完成核对前禁止自动重放。
- 定期轮换 `TENANT_SCHEDULER_DATABASE_URL` 凭证；轮换后终止旧连接并重新执行第 5 节权限验证。
- 调度器停止时任务不会丢失；恢复进程后会从头扫描活跃租户。任务状态与 Outbox 事件仍以 PostgreSQL 为准。


## 8. Docker Compose 部署

如使用 Docker Compose，按 [BE-07 Docker Compose 部署与运维](./BE-07-DOCKER-COMPOSE.md) 准备独立 Worker 镜像、`.env.be07` 与 `compose.be07.yml`。调度器应作为独立服务运行，不要合并进 Outbox Relay 或工具执行 Worker。
