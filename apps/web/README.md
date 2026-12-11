# Web Workspace

Next.js App Router 应用，承载 SaaS 管理端、身份会话和平台 API。

## OIDC 本地配置

Web 登录使用通用 OIDC Provider Adapter，不绑定 Auth0 或其他具体厂商。配置以下环境变量：

- `OIDC_ISSUER_URL`：Provider issuer，必须与 Discovery 返回的 issuer 完全一致。
- `OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET`：OIDC Confidential Client 凭证。
- `OIDC_REDIRECT_URI`：必须在 Provider 注册为精确回调地址，路径为 `/api/auth/callback`。
- `OIDC_TRANSACTION_SECRET`：至少 32 字节随机密钥，用于签名短期 OIDC transaction cookie。
- `DATABASE_URL`：Web 服务的 PostgreSQL 连接。
- `WEB_SESSION_TTL_SECONDS`：Session 有效期，默认 8 小时，允许范围 5 分钟至 30 天。

本地 Mock Provider 可以使用 loopback HTTP；非本地环境仅允许 HTTPS。生产环境的密钥必须通过 Secret Manager 注入，不能写入仓库或镜像。

## 登录 API

- `GET /api/auth/login?returnTo=/`：生成 state、nonce、PKCE S256 challenge 并跳转到 OIDC Provider。
- `GET /api/auth/callback`：验证 transaction cookie 与 state，交换授权码，验证 ID Token，再按 `issuer + subject` 映射平台用户并创建 Session。
- `GET /api/auth/session`：验证当前不透明 Session Cookie；未登录或会话撤销/过期返回 401。
- `POST /api/auth/logout`：撤销当前 Session 并清除 Cookie。

Session Cookie 为 HttpOnly、SameSite=Lax；生产环境启用 Secure。数据库仅保存 Session Token 的 SHA-256 哈希，可服务端即时撤销。Email 仅保存已验证邮箱快照用于展示，不参与身份匹配，也不会因邮箱相同而自动合并账户。

当前实现提供通用 OIDC 协议适配器和可注入 fetch 的 Mock 测试方式。Auth0 等生产 Provider 选型、真实租户联调和生产配置仍需独立评审，不代表 AUTH-01 已完成。
