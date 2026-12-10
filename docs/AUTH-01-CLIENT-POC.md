# AUTH-01：Auth0 MCP 客户端兼容性 PoC 方案

- 状态：测试范围已确认；等待独立 Auth0 测试租户和客户端联调条件
- 身份平台候选：Auth0（托管 SaaS）
- MCP 协议基线：2026-07-28 Authorization / Client Registration
- 客户端范围：Claude Code、Claude Desktop、ChatGPT、标准 MCP SDK Client

## 1. PoC 边界

本 PoC 只验证协议互操作性和身份平台能力，不实现生产登录模块，不连接生产用户、业务凭证、业务系统或生产数据库。使用独立 Auth0 测试租户、虚构用户、无敏感信息的测试 MCP Resource 和最小 Scope。

所有测试证据必须区分供应商文档确认、本地 Mock / 自动化测试、Auth0 测试租户真实联调、各 MCP 客户端真实交互。不得把 Mock 结果表述为真实客户端兼容结论。不得将 Token、Authorization Header、Cookie、Secret 或完整认证回调参数写入日志、截图、Issue 或仓库。测试报告只记录脱敏后的状态、协议字段是否符合预期和关联测试编号。

## 2. 必测客户端与矩阵

| 客户端 | 必测场景 | 注册路径 | 结果状态 |
|---|---|---|---|
| Claude Code | OAuth 发现、授权码 + PKCE、MCP Tool List/Call、Audience 错误拒绝 | 优先 CIMD；不支持时记录预注册回退 | 待实测 |
| Claude Desktop | OAuth 发现、授权码 + PKCE、MCP Tool List/Call、重新授权/撤销 | 优先 CIMD；不支持时记录预注册回退 | 待实测 |
| ChatGPT | MCP Connector 授权、资源元数据发现、Audience 绑定、Tool 调用 | 按客户端实际支持路径验证 CIMD / 预注册 | 待实测 |
| 标准 MCP SDK Client | 协议基准：Protected Resource Metadata、AS Metadata、PKCE、resource 参数、Scope、错误响应 | 可控客户端，先按规范路径验证 CIMD，再覆盖预注册 | 待实测 |

客户端的 CIMD 能力不能预设。每次执行需记录客户端名称、准确版本/构建号、操作系统、MCP 传输方式、Auth0 租户区域、测试日期和注册路径。若客户端不支持 CIMD，必须记录是客户端未发送、AS 未声明、还是 Auth0 未开放该能力，不得归因为泛化的 OAuth 不兼容。

## 3. 统一测试流程

1. 从 MCP Server 获取 RFC 9728 Protected Resource Metadata，确认 Resource Identifier 和 Authorization Server。
2. 获取 Auth0 OAuth AS Metadata / OIDC Discovery，记录端点与声明的注册能力。
3. 启动客户端授权，检查 Authorization Request 是否包含正确的 resource、code_challenge、code_challenge_method=S256、state、nonce 和最小 scope。
4. 验证 Redirect URI 精确匹配；禁止通配符式放宽。
5. 交换 Authorization Code 时检查 Token Request 是否继续包含相同 resource，并验证 PKCE。
6. 在服务端仅检查脱敏后的 Token Claims：iss 精确匹配、aud 包含当前 MCP Resource、exp/nbf 有效、Scope 满足调用要求。禁止把 ID Token 当作 Access Token。
7. 正常调用一个无副作用的测试 Tool。
8. 执行负向测试：错误 Audience、错误 Issuer、过期 Token、Scope 不足、撤销授权后再次调用，均必须被拒绝。
9. 验证 Refresh Token Rotation / 重用检测（仅在客户端和 Auth0 配置实际支持时）；记录客户端是否能完成重新授权。
10. 对每个客户端重复执行，分别归档结果，不共享通过结论。

## 4. Auth0 专项检查

- CIMD Early Access 是否对测试租户开放；Auth0 AS Metadata 是否如实声明相关能力。
- CIMD 文档 URL、client_id 一致性、HTTPS、Redirect URI 校验与元数据缓存行为。
- RFC 8707 Resource Parameter Compatibility Profile 是否启用；resource 是否进入授权请求和 Token 请求。
- Access Token 的 Audience 是否绑定 MCP Resource，而非仅为 UserInfo / 默认 API Audience。
- Token 类型、签名算法、JWKS 轮换、Issuer、Scope、过期与撤销行为。
- Refresh Token Rotation、重用检测、Logout 和授权撤销传播。
- 区域、套餐、速率限制、MAU / API 配额和成本约束。

如 CIMD 不可用，不得自动打开不受限 DCR。备选方案必须采用管理员控制的预注册客户端，并明确每个客户端的 Client ID、Redirect URI 和凭证生命周期由何方维护。

## 5. 验收标准

- 四类客户端均有独立测试记录；标准 SDK Client 的规范基准测试全部通过。
- 每个声称支持的客户端至少通过正常授权、正常 Tool 调用和关键负向 Audience/Scope 测试。
- Authorization Request 与 Token Request 的 resource 一致，Access Token Audience 严格绑定 MCP Resource。
- 错误 Issuer、错误 Audience、过期 Token、Scope 不足、撤销授权后调用必须被拒绝。
- 不接受以 ID Token 替代 Access Token。
- CIMD Early Access / 预注册限制、客户端能力差异、未通过项和生产风险均明确记录。
- 未完成真实客户端联调前，AUTH-01 不得标记为整体完成；不得声称生产就绪。

## 6. 测试结果记录模板

| 字段 | 记录 |
|---|---|
| 客户端 / 版本 / OS | 待填写 |
| MCP 传输方式 | 待填写 |
| Auth0 区域 / 租户类型 | 只记录非敏感标识 |
| 注册方式 | CIMD / 预注册 / DCR（如经批准） |
| Resource 参数 | Authorization / Token 请求分别记录是否存在及是否一致 |
| Audience 校验 | 通过 / 失败 |
| PKCE S256 / State / Nonce | 通过 / 失败 |
| 正常 Tool Call | 通过 / 失败 |
| 错误 Audience / Scope / Issuer | 拒绝 / 未拒绝 |
| Token 撤销 / 过期 | 拒绝 / 未拒绝 |
| 证据位置 | 不含 Token 或 Secret 的测试报告链接 |
| 结论 / 未解决问题 | 待填写 |

## 7. 安全与数据处理

- 不在聊天、代码、日志、Issue、PR 或测试报告中提供 Token、Client Secret、Cookie 或授权码。
- 不采集或保存完整 Authorization Header、完整 Token、Token 前缀/长度/哈希等派生信息。
- 如需协作排障，只提供脱敏错误码、请求阶段、非敏感配置名称和是否满足字段断言。
- 测试账户与生产账户隔离；PoC 结束后撤销测试授权并按 Auth0 规则删除临时应用/测试数据。
