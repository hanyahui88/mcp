# ADR-013：任务状态、Outbox 与队列边界

> 决策编号：ADR-013
>
> 创建日期：2026-12-11
>
> 决策状态：已接受
>
> 决策人：项目维护者（TASK-01/TASK-02 实现评审）

---

## 1. 背景与问题

异步任务需要同时保证业务状态、幂等和消息投递一致性。如果请求内直接写 BullMQ，数据库提交与队列投递之间会存在静默丢失窗口；如果信任队列消息中的 tenantId，可能执行跨租户任务。

## 2. 决策目标与约束

- PostgreSQL 是任务业务状态权威，BullMQ 只做调度投递。
- 幂等键绑定租户/操作/请求摘要。
- Worker 必须从数据库任务记录重建可信上下文。
- 失败可重试且最终有死信/终态；Worker 支持优雅关闭。

## 3. 候选方案

**方案 A：请求内直接投递队列。** 实现简单，但 DB 成功/队列失败会丢任务。
**方案 B：事务内 Task + Idempotency + Outbox，异步分发（最终选择）。** 多一次分发步骤，但可恢复、可重放。

## 4. 决策结果

<badge>已接受</badge>

1. 创建任务时在同一 PostgreSQL 事务写 Task、幂等记录和 `task.queued` Outbox 事件。
2. `TaskService` 用规范化 JSON 的 SHA-256 作为请求摘要；相同键不同摘要返回 `IDEMPOTENCY_CONFLICT`。
3. `TaskRepository.claimForExecution` 行锁 + 条件更新原子认领，并创建 attempt。
4. `OutboxDispatcher` 逐事件认领/投递/确认；失败指数退避并最终标记 dead。
5. Worker 只把消息 `tenantId` 当 RLS 查询提示，读取任务行后验证归属，并以任务记录重建 `TenantContext`。
6. 可重试失败写回 queued + Outbox；达到最大尝试次数进入 failed。异步写操作以 Task ID 作为稳定 Idempotency-Key；未声明幂等策略的写工具拒绝进入异步执行，避免不确定结果自动重试造成重复副作用。
7. Worker 未注册处理器时明确失败（`TASK_PROCESSOR_NOT_FOUND`），不静默丢弃。

## 5. 决策影响

- 正面：DB 与消息之间无静默丢失；重复请求与重复消费安全；重试可观测。
- 负面：多一次 Outbox 分发；任务状态与队列状态不是同一事务。
- 跨租户 Outbox 扫描使用独立 BYPASSRLS 登录角色，但该角色只获授 outbox_events 指定列权限；Worker 普通 DATABASE_URL 保留 RLS。\n- running 任务协作取消未实现；本阶段由 Task 状态和执行前检查保护，正在执行中的上游请求不保证即时中断。
- 后续影响：API-02 实现任务路由；TASK-02 处理器注册表接入 BE-09/文件等处理器。

## 6. 实施要求与验证

| 编号 | 实施事项 | 状态 |
|---|---|---|
| I-001 | TaskService/幂等/Outbox/Dispatcher | 已完成 |
| I-002 | 队列 Port、BullMQ/InMemory Adapter、Worker 生命周期 | 已完成 |
| I-003 | TaskConsumer 可信上下文、重试、死信 | 已完成 |
| I-004 | Worker Outbox 周期扫描、租约恢复与 BullMQ 发布 | 已实现，待真实 Redis 验证 |\n| I-005 | Worker 默认 Tool Processor → Web ToolExecutionService | 已实现，待真实业务连接验收 |\n| I-006 | 专用 Outbox DB 登录与列级权限 | 已提供 SQL，待目标数据库管理员执行 |

- [x] 幂等摘要/状态/退避单元测试。
- [x] 任务创建/重放/冲突/取消/分发/认领数据库集成测试（CI 执行）。
- [x] 消费者成功/重试/伪造租户数据库集成测试（CI 执行）。
- [ ] Redis 真实队列与多实例部署验证。\n- [x] Outbox 租约过期恢复、重复 jobId 与跨租户待投递发现测试。\n- [x] Worker 内部服务身份和 ToolExecutionService 转发契约测试。\n- [ ] 生产专用 Outbox 登录角色和真实 Redis/HTTPS 联调。

## 7. 相关文档

- TECHNICAL-DESIGN.md 7.6、7.7、8.5、14。
- DATABASE-DESIGN.md 3.7。
- ADR-004（Redis/BullMQ/Outbox）、ADR-006（Worker 最小权限）。