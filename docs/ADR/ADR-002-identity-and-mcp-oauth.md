# ADR-002：OIDC 身份与 MCP OAuth 授权

- 状态：Accepted
- 日期：2026-12-09
- 关联：SPEC V2.7、TECHNICAL-DESIGN V2.7、API-DESIGN V2.7

## 背景

平台需要用户登录身份、租户成员授权和 MCP 客户端授权。OIDC 身份认证与 OAuth 资源访问授权是不同语义，不能将 ID Token 直接当作 MCP Access Token。

## 决策

1. 接入成熟身份平台，不自研完整 OIDC Provider。
2. 优先由同一成熟身份平台承担 OIDC 和 OAuth Authorization Server。
3. MCP Client 使用 Authorization Code + PKCE。
4. 按 MCP Authorization、RFC 8414 和 RFC 9728 实现元数据发现和资源服务器校验。
5. 身份唯一键为 issuer + subject，不使用 email 作为身份主键。
6. OAuth Token 校验 Issuer、Audience、Scope、有效期和撤销状态。
7. TenantContext 由服务端根据已验证身份、授权和租户成员关系构造。\n8. 本地 oauth_authorizations 记录是 MCP Access Token 的在线撤销门禁；撤销后每次 MCP 请求 introspection 都必须失败。Auth0 Refresh Token Family / Grant 的实际撤销仍由 Auth0 Management API 负责，不能仅凭本地记录声称刷新令牌已撤销。
8. 若同一身份平台缺少 MCP 所需的资源元数据、Audience、Scope、客户端注册或撤销能力，再评估独立 OAuth Authorization Server。

## 不选择

- 不自行实现完整 OAuth/OIDC Authorization Server。
- 不把 OIDC ID Token 当 MCP Access Token。
- 不信任请求体、Header 或模型参数中的 tenantId/userId。
- 不因 OIDC 登录成功就默认获得租户成员权限。

## 后果

身份平台选型必须验证 MCP 规范所需能力。平台本地只保存必要授权关联和审计元数据；若 Token 生命周期由外部身份平台管理，不重复保存完整 Token。
