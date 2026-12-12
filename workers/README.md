# Worker Workspace

Worker 与 Web 共用代码和版本，独立进程运行任务消费，不在 HTTP 请求生命周期内执行长任务。

## 任务链路

1. Web 在同一 PostgreSQL 事务内写入 Task、幂等记录和 `task.queued` Outbox Event。
2. Worker Outbox Dispatcher 周期扫描可投递事件，使用租约原子认领。
3. `task.queued` 转为 BullMQ `task.execute`，BullMQ Job ID 固定为 Outbox Event ID。
4. TaskConsumer 仅把消息 tenantId 作为 RLS 查询提示；重新读取 Task 行、校验租户和成员、原子认领并重建 TenantContext。
5. 默认 Tool Processor 只把 taskId 发送到 Web 内部执行接口。Web 从 PostgreSQL 重新读取 Task、Tool 和发布版本，再调用统一 ToolExecutionService；写操作使用 taskId 作为稳定 Idempotency-Key，未启用幂等策略的写工具拒绝异步执行。
6. Worker 执行期间定期更新 Attempt 心跳；BullMQ 检测 stalled job 后重新投递时，TaskConsumer 在 PostgreSQL 行锁下检查租约，过期 Attempt 被关闭并创建下一次 Attempt。旧 Worker 的迟到结果因 Attempt 状态已变化而不能覆盖新结果。可重试业务失败在同一事务内重新排队并写入下一条 Outbox Event。

## 必需环境变量

- `DATABASE_URL`：普通 Worker 应用数据库账号，保留租户 RLS。
- `OUTBOX_DATABASE_URL`：专用 Outbox 扫描账号，不得与 DATABASE_URL 使用同一登录角色。
- `REDIS_URL`、`QUEUE_NAME`、`QUEUE_CONCURRENCY`：BullMQ 连接和消费并发。
- `WEB_INTERNAL_URL`、`INTERNAL_SERVICE_SECRET`、`INTERNAL_SERVICE_AUDIENCE`：调用 Web 内部任务执行 API。URL 必须 HTTPS（本机回环测试除外）。
- `OUTBOX_POLL_INTERVAL_MS`、`OUTBOX_BATCH_SIZE`、`OUTBOX_LEASE_MS`：Outbox 扫描、批次和崩溃恢复租约。
- `TASK_ATTEMPT_LEASE_MS`、`TASK_ATTEMPT_HEARTBEAT_MS`：Task Attempt 执行租约与心跳间隔；心跳必须小于租约的一半，默认分别为 45 秒和 10 秒。

## 专用 Outbox 数据库角色

先完成数据库迁移，再由数据库管理员执行：

```bash
psql "$DATABASE_ADMIN_URL" \
  -v outbox_password='生成的长随机密码' \
  -f deploy/postgres/worker-outbox-role.sql
```

脚本创建具有 BYPASSRLS 属性的专用登录角色，但只授予 `outbox_events` 路由与租约字段的 SELECT/UPDATE 权限；不授予 `payload`、`published_at` 或 tasks、users、credentials 等业务表读取权限。将其连接串单独注入 Worker 的 `OUTBOX_DATABASE_URL`。不要把密码或连接串提交到 Git。

Worker 的常规 `DATABASE_URL` 不具备 BYPASSRLS 权限，TaskConsumer 的所有业务数据读取仍通过 TenantContext 和 PostgreSQL RLS。

## 运行与关闭

```bash
bun run --cwd workers build
bun run --cwd workers start
```

SIGTERM/SIGINT 时先停止 Outbox 扫描并等待当前分发周期结束，再关闭 BullMQ Consumer/Publisher 和两个数据库连接池。

## 真实环境验收

单元测试和 PostgreSQL 集成测试覆盖事件路由、Outbox 租约恢复、Task Attempt 心跳/过期恢复、旧 Worker 迟到结果保护、重复投递、失败退避、任务状态和默认 Processor。BullMQ stalled-job 检测负责重新投递；Task Attempt 租约负责决定是否允许新 Worker 接管。真实 Redis ACL/TLS、Web 内部 HTTPS 路由和多实例部署仍须在目标环境验收；Mock 测试不替代真实环境验收。
