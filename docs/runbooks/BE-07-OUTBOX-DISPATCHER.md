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

## 4. Worker 崩溃与 stale task 回收

Worker 进程异常退出后，任务可能保持 `running`。由具备该租户 TenantContext 的调度器按租户调用 `reclaimStaleToolExecutionTasks`；建议周期为 1 分钟，默认只回收 `updated_at`（Worker 心跳）早于 5 分钟的任务。Worker 执行期间每 500ms 刷新心跳，避免长耗时上游请求被误判为崩溃。调用方应从受信任的租户调度上下文提供 tenantId，不得让客户端传入任意 tenantId，也不得给该回收器使用 BYPASSRLS 数据库账号。

回收规则：

- 当前 running attempt 的 `execution_started_at IS NULL`：证明尚未越过上游执行边界。将旧 attempt 标记为 `interrupted`，任务恢复为 `queued`，并在同一租户事务内写入新的 Outbox 事件。新事件携带递增的 `attemptNumber`，Relay 使用新的稳定 BullMQ jobId（例如 `task-<id>-attempt-2`）；同一代重复投递仍只对应一个逻辑 Job。
- `execution_started_at IS NOT NULL`：上游调用可能已产生副作用，任务和 attempt 均标记为 `interrupted`，错误码为 `TOOL_EXECUTION_OUTCOME_UNKNOWN`，不创建 Outbox 事件、不自动重放。必须先向上游核对业务结果，再由具备权限的人工流程决定后续动作。
- 找不到 running attempt 时按不确定状态处理，不自动重放。

并发回收通过任务行 `FOR UPDATE SKIP LOCKED` 与状态条件更新实现；任务状态变更、attempt 关闭和 Outbox 写入在同一 PostgreSQL 事务内提交。安全重排队与 Outbox 发布仍是至少一次投递，Worker 依靠 PostgreSQL 原子领取和 attemptNumber 保持执行代数可审计。

监控 `interrupted` 任务数量及最老任务年龄，并对持续未核对的 `TOOL_EXECUTION_OUTCOME_UNKNOWN` 告警。不要将 `interrupted` 任务直接批量改回 `queued`。
