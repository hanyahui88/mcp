# SEC-01：Connector 网络安全与 SSRF 防护

## 1. 目标与边界

Connector 是所有业务系统出站 HTTP 请求的唯一可信出口，负责目标 URL 安全校验、DNS/IP 防护、Header 控制、连接超时、请求/响应大小、重定向、并发和限流。

- Domain Core 只定义 Connector Port。
- 网络实现位于 adapters/rest。
- Tool/Connection 配置和服务端 Credential Resolver 构造 ConnectorRequest。
- 模型只能提交经过 Tool Schema 校验的业务参数，不能提交 Base URL、Path 模板、HTTP Method、Host、Authorization、Cookie、credentialId 或 tenantId。
- MCP Server 不直接访问业务数据库、KMS 或业务 Token；Connector 只能由受信任的应用服务/执行服务调用。

## 2. 当前默认策略

| 控制项 | 默认值 | 约束 |
|---|---:|---|
| 协议 | HTTPS | 拒绝 HTTP、file、ftp 等协议 |
| 端口 | 443 | 其他端口需部署显式配置 |
| 超时 | 10 秒 | 单请求 250ms–60s，DNS 与连接共享请求总 Deadline |
| 请求体 | 1 MiB | 最大可配置 10 MiB |
| 响应体 | 1 MiB | 流式读取，超过限制立即终止 |
| 重定向 | 最多 3 次 | 仅 GET/HEAD 跟随；写请求不跟随 |
| 并发 | 20 | 等待队列最多 100 |
| 租户限流 | 120 次/分钟 | 当前为单进程 Token Bucket |

## 3. SSRF 防护

1. 使用 WHATWG URL 解析并拒绝空白控制字符、userinfo、fragment 和不允许的协议/端口。
2. Base URL 不允许 Query/Fragment；Tool Path 必须是相对路径形式（以单个 / 开始），不得包含绝对 URL、反斜杠、编码斜杠、编码反斜杠或 . / .. 路径段。
3. 拒绝 localhost、.localhost、.local、.internal、.home.arpa、.test、.invalid 和 .example 等本地域名。
4. DNS 解析所有 A/AAAA 记录；无记录、解析失败或任意记录为非公网地址时拒绝整个目标。
5. 对 DNS 结果执行 socket pinning：实际 HTTPS 请求的 lookup 回调只能返回已经验证的 IP，不再进行第二次系统 DNS 解析。
6. 每次重定向都重新执行协议、端口、域名、DNS 和 IP 检查；禁止跨协议重定向。
7. 默认不读取 HTTP_PROXY/HTTPS_PROXY 环境变量，不使用自动代理或自动重定向。

IPv4 拦截未指定、私有、共享地址、环回、链路本地、文档、基准测试、多播和保留网段。IPv6 仅允许全球单播地址，并拒绝 ULA、链路本地、多播、文档、隧道、NAT64 和 IPv4-mapped 地址。

## 4. Header 与凭证边界

- headers 只允许配置的非敏感 Header 白名单。
- trustedHeaders 仅由服务端凭证解析模块构造，默认仅接受 Authorization、Cookie、X-API-Key。
- 普通 Header 不允许覆盖 Host、Authorization、Cookie、Proxy-Authorization、Content-Length、Transfer-Encoding、Connection、Upgrade 等字段。
- Host 由 Node HTTPS 栈根据已校验 URL 生成。
- Header 名称、值长度和 CR/LF/NUL 控制字符均校验。
- 跨 Origin 重定向时丢弃全部 trustedHeaders，避免凭证泄露到另一个主机。
- 响应仅保留 Content-Type、Content-Length、ETag、Last-Modified、Retry-After、WWW-Authenticate 等白名单 Header；Set-Cookie 不返回。

## 5. 重定向、重试与幂等

- 只处理 301/302/303/307/308。
- 仅 GET/HEAD 自动跟随；POST/PUT/PATCH/DELETE/OPTIONS 遇到重定向直接返回安全错误，不重放写操作。
- 每次重定向重新解析 DNS 并 pin 新 IP。
- 跨 Origin 删除服务端认证 Header。
- Connector 不执行自动重试；写操作的幂等键由上层 ToolExecutionService 和业务系统契约管理。

## 6. 限流与并发

当前实现提供进程内全局并发 Semaphore、有限等待队列和按 tenantId 维度的 Token Bucket。它能保护单个进程，但不等价于多实例全局配额。部署多个 Web/Worker 实例时，必须在 TASK-02/Redis 基础设施阶段注入共享限流 Adapter，并对租户限额进行跨实例一致性测试。

## 7. 错误码

| 错误码 | 含义 |
|---|---|
| INVALID_URL | URL 或 Path 格式不合法 |
| UNSAFE_PROTOCOL | 目标协议不允许 |
| UNSAFE_PORT | 目标端口不允许 |
| SSRF_BLOCKED | 域名/IP 解析结果不安全 |
| DNS_RESOLUTION_FAILED | DNS 解析失败 |
| HEADER_BLOCKED | Header 不在允许范围或试图覆盖受保护字段 |
| RATE_LIMITED | 租户请求速率超限，提供 retryAfterMs |
| CONCURRENCY_LIMIT | 并发或等待队列已满 |
| TIMEOUT | 上游请求超时 |
| REQUEST_TOO_LARGE | 请求体超过限制 |
| RESPONSE_TOO_LARGE | 响应体超过限制 |
| REDIRECT_BLOCKED | 重定向不安全或写请求试图重定向 |
| REQUEST_ABORTED | 调用方取消请求 |
| UPSTREAM_ERROR | TLS、网络或上游响应中断 |

错误消息不包含完整 URL、请求 Header、凭证或正文。上层 API 应映射为稳定错误码和 requestId。

## 8. 自动化测试

tests/sec-01-connector.test.ts 覆盖公网/私网 IP 分类、IPv4/IPv6 特殊网段、Base URL 与 Path 校验、DNS 混合结果、localhost/元数据 IP、Header 覆盖和 CRLF 注入、跨 Origin 凭证剥离、重定向 DNS rebinding、写请求重定向拒绝、请求/响应大小、租户限流和并发队列。

当前测试使用注入的 DNS Resolver 与 Transport，不访问真实外网。Required CI Gate Run #381 已通过，83 项回归测试全部通过；Node HTTPS 传输实现由 CI 类型检查和构建验证。上线前还应补充受控测试证书的真实 TLS/超时/中断集成测试。

## 9. 未完成的集成验收

- BE-04 连接 CRUD/连接测试必须调用 Connector Port。
- BE-07 REST Tool 执行与 OpenAPI/Adapter 外部请求必须调用同一 Connector，不得绕过。
- TASK-02 接入 Redis 后，替换或补充跨实例共享限流。
- 生产部署需评估 egress 防火墙/DNS 策略作为额外纵深防御。

## 10. BE-07 工具执行接入状态

BE-07 的 `RestToolAdapter` 只构造 `ConnectorRequest` 并调用 Connector Port，不持有 HTTP Transport，不使用 fetch/axios。Base URL 从当前租户 active BusinessConnection 读取；Path 来自当前发布版本，并拒绝绝对 URL、查询/Fragment、反斜杠、dot-segment 和编码路径分隔符。模型参数只用于 Schema 校验后的路径占位符/查询/JSON Body。

凭证 Header 通过 Connector 的独立可信 `ConnectorAuthContext` 传入，不与普通请求 Header 合并；Connector 继续执行 DNS/IP 检查、socket pinning、重定向复检、Header 白名单、租户限流、并发、超时和响应大小限制。当前 Adapter 类型尚无业务 handler 注册机制，未注册时拒绝执行；禁止业务 Adapter 自行使用网络 SDK 绕过 Connector。