# ADR-004：Redis + BullMQ 后台任务与 Outbox

- 状态：Accepted
- 日期：2026-12-09
- 关联：SPEC V2.7、DATABASE-DESIGN V2.7

## 状态说明

Redis + BullMQ 是已确认的目标架构决策，但当前仓库尚未完成依赖、Redis 部署、Worker 和 Outbox 实现；这些工作由独立工程 PR 落地。

## 背景

平台包含 OpenAPI 导入、文件处理、批量任务、定时任务和商标导入等耗时操作，不能依赖 Next.js HTTP 请求生命周期执行。需要任务重试、取消、状态查询和故障恢复。

## 决策

1. 采用 Redis + BullMQ；这是目标工程基础设施，落地时由独立实施 PR 引入依赖、部署配置和 Worker。
2. PostgreSQL 保存任务业务记录、尝试历史、幂等记录和 Outbox Event，是任务业务状态权威来源。
3. Redis/BullMQ 负责调度、投递、延迟、并发和消费。
4. 通过 Outbox Dispatcher 将数据库事务提交的事件可靠投递到 BullMQ。
5. Worker 以条件更新/租约方式认领任务，并通过 Application Service 执行。
6. 任务按 tenant_id 隔离；Worker 不信任队列消息中的 tenantId，必须从数据库任务记录校验并重建上下文。
7. 任务处理器必须幂等；写操作只有在上游支持幂等或可核对状态时才允许自动重试。
8. 任务重试有限次并采用退避；超过次数进入失败/死信处理并告警。

## 备选方案

### PostgreSQL + pg-boss
可减少 Redis 队列组件，但与已确认的 Redis + BullMQ 决策不同，本阶段不选。

### 仅使用 Redis 队列，无 PostgreSQL 任务记录
实现简单，但无法可靠保留业务状态、审计和结果引用，因此拒绝。

## 后果

需要为 Redis 配置持久化/高可用和监控；Outbox Dispatcher 处理重复投递，Worker 处理业务幂等。BullMQ 不等于业务副作用 exactly-once。
