# ADR-016：内部 MCP API 服务身份与重放防护

> 决策编号：ADR-016
>
> 创建日期：2026-12-12
>
> 决策状态：已接受
>
> 决策人：项目维护者（API-02 实现评审）

---

## 1. 背景与问题

MCP Server 不直连数据库/KMS/业务凭证，只能通过 Web 内部 API 执行工具发现与调用。内部 API 如果只依赖网络隔离或普通租户会话，会被浏览器、伪造服务或重放请求攻击；同时必须防止修改 method/path/body 的令牌复用。

## 2. 决策目标与约束

- 内部 API 只接受服务身份，不向浏览器或普通租户 Token 开放。
- 令牌短时、绑定请求、可拒绝重放，并验证 Audience/Issuer。
- Web 必须重新校验租户成员、MCP 授权状态和 Scope。
- 生产优先 mTLS；签名令牌是可部署的回退方案。

## 3. 候选方案

**方案 A：共享静态密钥 Header。** 简单，但无法防重放或绑定请求。
**方案 B：短期 HMAC 服务令牌（最终选择）。** 无外部依赖，可测试；后续可叠加 mTLS。

## 4. 决策结果

<badge>已接受</badge>

1. 令牌格式为 HS256 JWT 风格结构，密钥 `INTERNAL_SERVICE_SECRET` 至少 32 字节。
2. Claims 包含 iss/aud/serviceId/tenantId/userId/issuer/subject/clientId/authorizationId/scopes/requestId，以及 method/path/bodySha256/iat/exp/jti。
3. 验证签名、Audience/Issuer、有效期与时钟偏差，并核对 method/path/body 摘要。
4. `jti` 在 TTL 内只能使用一次；Web 生产实例通过 Redis `SET NX EX` 共享消费状态，Redis 不可用时 fail-closed；未配置 Redis 的开发/单测环境才允许进程内 fallback。生产 `REDIS_URL` 必须使用 `rediss://` 并配置密码/ACL；Web 防重放存储和 Worker BullMQ 队列均在启动时拒绝明文或未认证的生产 Redis URL。
5. Web 从令牌声明重建 PlatformSession/TenantContext 后，仍执行租户成员复核、MCP 授权数据库复核和 Scope 校验。
6. 内部工具调用只走统一 `ToolExecutionService`；MCP Server 不访问数据库、Redis、KMS 或业务凭证。
7. 内部取消入口当前明确返回 `REQUEST_NOT_CANCELLABLE`，不伪造取消成功。

## 5. 决策影响

- 正面：内部 API 有可测试的认证/重放边界；请求绑定防止令牌换用。
- 负面：需要安全分发共享密钥或后续接入 mTLS；生产 Redis 必须启用 TLS/ACL 并监控可用性。
- 技术债务：mTLS 与密钥轮换、目标 Redis 服务端 TLS/ACL 与网络白名单验收、执行取消未完成。应用启动配置已强制要求 TLS 和密码认证；这不替代 Redis 服务端 ACL 最小权限与防火墙验收。Redis 跨实例重放缓存和 MCP Server 侧签名客户端已实现。
- 后续影响：MCP-01 需要接入内部 API 客户端并完成真实客户端联调；生产部署必须配置密钥轮换。

## 6. 实施要求与验证

| 编号 | 实施事项 | 状态 |
|---|---|---|
| I-001 | 令牌签发/验证/请求绑定/防重放 | 已完成 |
| I-002 | 统一 API 信封与错误映射 | 已完成 |
| I-003 | 内部 list/call/introspect 路由 | 已完成 |
| I-004 | Redis 跨实例重放缓存 | 已实现并通过自动化集成测试；生产 URL 强制 TLS/密码，服务端 ACL/网络白名单待部署验收 |
| I-005 | mTLS 与密钥轮换 | 待后续任务 |

- [x] 令牌伪造/过期/Audience/方法-路径-Body 不匹配/重放测试。
- [x] 统一信封与未知错误脱敏测试。
- [x] MCP Server → Web 内部 API 签名调用与在线授权 Introspection 自动化联调（MCP-01）。
- [x] Redis `SET NX EX` 共享重放缓存、跨实例重复令牌拒绝和 Redis 故障 fail-closed 测试。
- [ ] 生产 Redis TLS/ACL、连接故障切换与 mTLS 验收。

## 7. 相关文档

- API-DESIGN.md 6.1、6.2。
- TECHNICAL-DESIGN.md 7.1、7.10。
- ADR-015（API 契约）。