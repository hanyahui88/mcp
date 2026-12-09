# ADR-001：模块化单体与服务执行边界

- 状态：Accepted
- 日期：2026-12-09
- 关联：SPEC V2.7、TECHNICAL-DESIGN V2.7

## 背景

平台需要管理端、SaaS API、MCP 协议入口、模型 Runtime 和后台任务。全面拆微服务会提前引入网络调用、部署、事务一致性和运维成本。MCP Server 又必须独立部署，避免管理平台和 MCP 协议生命周期耦合。

## 决策

1. 单仓库，统一领域核心和契约。
2. 一个 Next.js 模块化单体承载管理端、SaaS API、BFF、应用服务和 Runtime。
3. 一个独立 Express 5 + 官方 MCP SDK MCP Server。
4. Worker 是共享代码和版本的后台进程，不作为初期业务微服务。
5. MCP Server 通过私有内部 API 调用 Web 应用服务。
6. Runtime 在 Web 可信进程内直接调用统一 Application Service。
7. Worker 通过 Application Service 执行任务。
8. 领域核心不得依赖 Next.js、Express、BullMQ、Drizzle 或具体对象存储厂商 SDK。
9. 工程统一使用 Node.js 24 与 Bun；Bun 是唯一包管理/脚本工具，锁文件为 `bun.lock`。
10. 对象存储通过 ObjectStorage Port 接入，OSS、S3、R2 作为可替换 Infrastructure Adapter。

## 执行边界

- MCP Server 不直连数据库、Redis、KMS、S3，不解密业务凭证。
- Web 内部 API 验证 MCP Server 服务身份，重新检查授权和租户成员关系，构造可信 TenantContext。
- Runtime 不通过 MCP Server 绕行。
- Runtime 与 MCP Server 共用 ToolExecutionService 业务规则。
- Worker 不直接调用领域 Repository 绕过应用服务。

## 备选方案

### 所有模块部署在一个进程
部署简单，但 MCP 协议服务与 Web 生命周期、资源和故障域耦合，不符合 SPEC 独立 MCP Server 决策。

### 全面微服务
可独立扩缩容，但当前没有足够的性能、团队或故障隔离依据，增加分布式事务和运维复杂度。

### Runtime 通过 MCP Server 调用工具
可复用 MCP 协议，但同一应用内产生不必要网络跳转并增加 MCP Client 连接管理。统一应用服务可直接复用相同授权和执行逻辑。

## 后果

- 维护稳定的内部 MCP API 契约和服务身份。
- Web 是数据库和业务凭证的主要可信执行边界。
- 未来拆分服务时以 Application Service/Ports 为边界。
- 现有 Runtime MCP Client ToolExecutor 可保留为 MCP 兼容/独立运行能力；SaaS 内部 Runtime 默认走统一应用服务。
