# ADR-006：Worker 基础设施访问与租户上下文

- 状态：Accepted
- 日期：2026-12-09
- 关联：SPEC V2.7、TECHNICAL-DESIGN V2.7、DATABASE-DESIGN V2.7

## 背景

系统采用 Next.js 模块化单体、独立 MCP Server 和按需运行的 Worker。Worker 必须从 PostgreSQL 读取任务、通过 BullMQ 消费任务，并可能按任务需要访问 ObjectStorage Provider 或 KMS。对象存储实现可配置为阿里云 OSS、AWS S3 或 Cloudflare R2。若把基础设施访问权限严格限定为 Next.js Web 进程，Worker 的职责将无法完成。

## 决策

1. Web 与 Worker 都是受信任的服务端执行进程，可按最小权限访问完成职责所需的基础设施。
2. MCP Server 不得直接访问 PostgreSQL、Redis、对象存储或 KMS。
3. Web 可访问业务所需数据库、Redis、当前 ObjectStorage Provider、KMS 和 Provider 凭证执行路径。
4. Worker 默认访问 PostgreSQL 与 BullMQ Redis；只有任务类型确实需要时才授予当前 ObjectStorage Provider 或 KMS 权限。
5. Worker 不持有全局业务凭证，不允许任意解密所有租户凭证。
6. Worker 从 PostgreSQL 任务记录校验 tenant_id、任务类型和状态后，重建可信任务上下文；不能信任队列 payload 的 tenantId/userId。
7. Worker 调用 Application Service 执行业务规则，不绕过授权、幂等、审计和凭证策略。
8. Worker 的服务身份、数据库角色、KMS 权限和对象存储权限独立配置并定期轮换。

## 备选方案

### 只允许 Next.js 进程访问数据库和 Redis
与异步 Worker 的执行职责冲突，任务只能重新经 Web API 代理，增加复杂度和故障点。

### 给 Worker 与 Web 完全相同的权限
实现简单，但扩大凭证泄露和横向移动风险，违反最小权限原则。

## 后果

需要按 Worker 任务类型设计基础设施权限。Worker 虽与 Web 共用代码和版本，但不是浏览器进程，也不是 MCP Server；它属于受控后端执行边界。
