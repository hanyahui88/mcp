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
