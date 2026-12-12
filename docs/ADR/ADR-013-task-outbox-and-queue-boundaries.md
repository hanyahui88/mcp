# ADR-013：任务状态、Outbox 与队列边界

> 决策编号：ADR-013  
> 创建日期：2026-12-11  
> 决策状态：已接受  
> 决策人：项目维护者（TASK-01/TASK-02 实现评审）

---

## 1. 背景与问题

异步任务需要同时保证业务状态、幂等和消息投递一致性。请求内直接写 BullMQ 会产生数据库提交与队列投递之间的静默丢失窗口；信任队列消息中的 tenantId 则可能执行跨租户任务。

## 2. 决策目标与约束

- PostgreSQL 是任务业务状态权威，BullMQ 只做调度投递。
- Worker 必须从数据库任务记录重建可信上下文。
- 失败可重试且最终有死信/终态；Worker 支持优雅关闭。
- Worker 业务查询使用启用 RLS 的普通数据库账号；跨租户 Outbox 扫描使用独立最小权限账号。

## 3. 决策结果

1. 创建任务时在同一 PostgreSQL 事务写 Task、幂等记录和 `task.queued` Outbox 事件。
2. `TaskService` 用规范化 JSON 的 SHA-256 作为请求摘要；相同键不同摘要返回 `IDEMPOTENCY_CONFLICT`。
3. `TaskRepository.claimForExecution` 使用行锁和条件更新原子认领，并创建 attempt。
4. Worker Outbox Dispatcher 周期扫描待投递事件，按租约原子认领；每次认领递增尝试计数，过期的 processing 事件可被其他实例重新认领，重复崩溃最终进入死信。
5. `task.queued` 转为 BullMQ `task.execute`，BullMQ Job ID 固定为 Outbox Event ID；发布成功后才确认 Outbox。
6. Worker 只把消息 `tenantId` 当作 RLS 查询提示，读取任务行后验证归属、状态和创建者，并以任务记录重建 `TenantContext`。
7. 默认 Tool Processor 只向 Web 内部接口提交 `taskId`。Web 重新读取 Task、Tool、发布版本和输入，再调用统一 `ToolExecutionService`；Worker 不复制凭证、授权和 Connector 执行逻辑。
8. 异步写操作以 Task ID 作为稳定 Idempotency-Key；未声明幂等策略的写工具拒绝进入异步执行，避免不确定结果自动重试造成重复副作用。
9. Outbox 达到最大投递次数时进入 dead；Worker 使用普通 RLS 数据库连接，将仍处于 queued 的对应 Task 标记为 failed，避免任务永久停留在 queued。
10. Worker 未注册特定 toolId 处理器时使用默认 SaaS Tool Processor；显式缺少默认处理器时明确失败，不静默丢弃。
11. Task Attempt 使用 `heartbeat_at` 维护执行租约；BullMQ stalled job 重新投递后，Worker 在 Task/Attempt 行锁下恢复过期 Attempt 并创建下一次尝试。成功/失败写回必须验证 Attempt 仍为 running，旧 Worker 的迟到结果不得覆盖新 Attempt。

## 4. 数据库权限边界

- Worker 的 `DATABASE_URL` 使用普通应用角色，继续受租户 RLS 约束。
- `OUTBOX_DATABASE_URL` 使用独立的 `mcp_outbox_dispatcher` 登录角色。
- 该角色具有 BYPASSRLS 属性，但只被授予 `outbox_events` 路由与租约字段的 SELECT/UPDATE 权限；不读取 `payload`/`published_at`，也不授予 tasks、users、credentials 或其他业务表权限。
- 数据库管理员必须在迁移完成后执行 `deploy/postgres/worker-outbox-role.sql`，再将独立连接串通过 Secret Manager 注入 Worker。仓库中不得保存真实密码。

## 5. 决策影响与已知边界

- 正面：Task/Outbox/Queue 之间的投递窗口可恢复；重复 jobId 可安全重投；任务执行经过统一授权、凭证、确认和审计边界。
- 负面：多一次 Outbox 分发；业务数据库与队列状态不在同一事务中。
- running 任务的协作取消尚未实现；已在执行的上游请求不保证即时中断。
- Task Attempt 依赖 BullMQ stalled-job 检测触发重新投递；若 Redis 长时间不可用或 Job 超过 BullMQ stalled 重投上限，仍需监控队列和长时间 running 任务。运行中任务的协作取消尚未实现。
- 真实 Redis ACL/TLS、多实例 Worker、Web 内部 HTTPS 路由和专用 Outbox 登录角色仍需目标环境验收。

## 6. 实施状态

| 编号 | 实施事项 | 状态 |
|---|---|---|
| I-001 | TaskService/幂等/Outbox/Dispatcher 基础 | 已完成 |
| I-002 | Queue Port、BullMQ/InMemory Adapter、Worker 生命周期 | 已完成 |
| I-003 | TaskConsumer 可信上下文、原子认领、重试与死信 | 已完成 |
| I-004 | Worker Outbox 周期扫描、租约恢复与 BullMQ 发布 | 代码及 CI Redis 7 集成验证完成；待生产 Redis ACL/TLS 与多机部署验收 |
| I-005 | Worker 默认 Tool Processor → Web ToolExecutionService | 代码已实现，待真实业务连接验收 |
| I-006 | 专用 Outbox DB 登录与列级权限 | 已提供 SQL，待目标数据库管理员执行 |

- [x] 幂等摘要/状态/退避单元测试。
- [x] 任务创建/重放/冲突/取消/分发/认领数据库集成测试。
- [x] 消费者成功/重试/伪造租户数据库集成测试。
- [x] Outbox 租约过期恢复、重复 jobId 与跨租户待投递发现测试。
- [x] Worker 内部服务身份和 ToolExecutionService 转发契约测试。
- [x] CI Redis 7 真实队列集成：两个 BullMQ Worker Consumer 实例、稳定 Job ID 去重、重复投递只执行一次及关闭。\n- [ ] 生产 Redis ACL/TLS 与多机多实例部署验证。
- [ ] 生产专用 Outbox 登录角色和真实 Redis/HTTPS 联调。
- [x] Task Attempt 心跳、过期租约恢复、重试上限及旧 Worker 迟到结果保护（PostgreSQL 集成测试）。

## 7. 相关文档

- TECHNICAL-DESIGN.md 7.6、7.7、8.5、14。
- DATABASE-DESIGN.md 3.7。
- ADR-004（Redis/BullMQ/Outbox）、ADR-006（Worker 最小权限）。
