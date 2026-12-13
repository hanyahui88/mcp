

## SaaS Web OIDC 登录回调故障诊断

- Web 登录使用 OIDC Authorization Code + PKCE；回调必须通过事务 Cookie 签名、State、Nonce、ID Token 签名、Issuer、Audience 和有效期校验。排障时不得关闭这些校验。
- 回调失败时，服务端会输出 `[auth/callback] authentication failed` 结构化诊断字段：`stage`、安全格式化后的 `errorName`，以及可选的安全错误码。阶段可区分授权响应、回调参数、事务校验、Token 交换与 ID Token 验证、身份和 Session 持久化。
- 日志刻意不记录异常消息、授权码、State、Nonce、PKCE verifier、Cookie、Token、Client Secret 或用户资料。浏览器仍只收到通用 `/login?error=authentication_failed`，避免向客户端暴露内部错误。
- 根据日志中的 `stage` 定位服务端问题：事务校验阶段检查回调参数及事务 Cookie；Token 阶段检查 OIDC Discovery、Token Endpoint、JWKS 与 Auth0 应用配置；身份/Session 阶段检查 PostgreSQL 连接、迁移和身份/会话表写入权限。不要将敏感配置或完整请求/响应内容粘贴到日志或工单。
- 本地 Auth0 应用的 Allowed Callback URLs 必须包含实际配置的 `OIDC_REDIRECT_URI`，并与协议、主机、端口和路径完全一致。
