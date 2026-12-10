# ADR-005：PostgreSQL、Drizzle 与租户 RLS

- 状态：Accepted
- 日期：2026-12-09
- 关联：SPEC V2.7、DATABASE-DESIGN V2.7

## 状态说明

PostgreSQL + Drizzle 是已确认的目标工程基础设施，但当前仓库尚未完成数据库依赖、Schema、迁移和 RLS 实现；这些工作由独立工程 PR 落地。

## 背景

公共 SaaS 采用共享应用和共享 PostgreSQL，需要在 Repository 条件之外提供数据库层租户隔离，并保证连接池复用不会串租户。

## 决策

1. PostgreSQL 为业务主数据库。
2. Drizzle ORM 作为目标 ORM 和唯一 Schema 迁移工具；具体 Driver/连接池需先验证事务能力。PostgreSQL + Drizzle 属于目标工程基础设施，当前尚未落地。
3. 所有表间关系禁止使用物理外键（包括普通外键和复合外键）；使用 UUID 引用字段、复合唯一索引、应用层事务校验和一致性巡检保障引用完整性。所有表和字段必须有中文 PostgreSQL COMMENT 注释。
4. 使用 RLS，事务内 SET LOCAL app.current_tenant_id。
5. 所有租户访问通过 withTenantContext(tenantId, tx) 执行。
6. 应用角色不得 BYPASSRLS；处理表所有者绕过风险，必要时 FORCE ROW LEVEL SECURITY。
7. 平台级资源使用独立 owner_scope 和受控平台权限路径，不以空 tenant_id 代表所有租户。
8. Redis Key、S3 Object Key、审计和凭证都必须带租户归属。

## 备选方案

### 仅 Repository tenant filter
易实现，但漏写条件会导致跨租户数据泄漏，不足以作为唯一隔离机制。

### 每租户独立数据库
隔离强，但运维和连接管理复杂，不适合当前共享 SaaS 初期规模。

## 后果

所有事务、连接池和 Worker 访问模式都必须经过 RLS 集成测试。所有跨表引用必须经过应用层租户一致性校验和孤儿引用巡检；数据库 Migration 必须维护完整中文表/字段注释。Drizzle 版本和 Driver 的事务设置能力是实施前置验证项。
