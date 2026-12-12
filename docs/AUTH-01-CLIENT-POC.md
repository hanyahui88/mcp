# AUTH-01：Auth0 MCP 客户端兼容性 PoC 方案

- 状态：标准 MCP SDK Client 正向真实 OAuth 联调已通过；MCP 每请求在线查询本地授权记录，撤销后后续请求 fail-closed；真实 Auth0 撤销 E2E、供应商 Grant/Refresh Token Family 撤销和其他客户端兼容性仍待验证
- 身份平台候选：Auth0（托管 SaaS）
- MCP 协议基线：2026-07-28 Authorization / Client Registration
- 标准 SDK 基线：`@modelcontextprotocol/client@2.4.0`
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
| 标准 MCP SDK Client | 协议基准：Protected Resource Metadata、AS Metadata、PKCE、resource 参数、Scope、错误响应 | CIMD | 正向流程通过；负向测试待执行 |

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
10. 对每个客户端重复执行，分别归档结果。

## 4. Auth0 专项检查

- CIMD 是否对测试租户开放；Auth0 AS Metadata 是否如实声明相关能力。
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
- CIMD / 预注册限制、客户端能力差异、未通过项和生产风险均明确记录。
- 未完成真实客户端联调前，AUTH-01 不得标记为整体完成；不得声称生产就绪。

## 6. 测试结果记录模板

| 字段 | 记录 |
|---|---|
| 客户端 / 版本 / OS | 待填写 |
| MCP 传输方式 | Streamable HTTP |
| Auth0 区域 / 租户类型 | 只记录非敏感标识 |
| 注册方式 | CIMD / 预注册 |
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
- 标准 SDK 测试脚本只在进程内存保存临时 OAuth 状态和 Access Token；不写入文件、不输出 Token，不将完整回调 URL 写入日志。

## 8. 当前代码接入与本地启动

在独立测试环境的 MCP Server 配置以下变量（不要提交真实配置文件）：

```dotenv
MCP_AUTH_ISSUER_URL=https://YOUR_AUTH0_DOMAIN/
MCP_AUTH_RESOURCE_URL=http://127.0.0.1:8081/mcp
```

Issuer 必须与 Auth0 OIDC Discovery 文档中的 `issuer` 完全一致；Resource URL 必须与 Auth0 API Identifier 完全一致。两项必须同时配置；两项都留空时，服务保持未启用 OAuth 的既有本地开发行为。启用后，`/mcp` 强制要求 Bearer Access Token，且公开 RFC 9728 Metadata：

```text
GET http://127.0.0.1:8081/.well-known/oauth-protected-resource/mcp
```

元数据中的 `resource` 应等于 Auth0 MCP API Identifier，`authorization_servers` 应等于 Auth0 Issuer。工具发现和调用分别要求 `tools:read`、`tools:call`。服务端只记录请求路径、状态码和耗时，不记录 Authorization Header、Token、Claims 或 Token 派生信息。

本地验证只输出是否通过及错误类别，不复制 Token 或任何 Token 派生信息。禁止将 Token 粘贴到聊天、Issue、PR 或终端共享记录。当前自动化测试使用本地生成的 RSA 测试密钥，不代表 Auth0 真实联调。

## 9. 当前实现限制

- 当前资源服务器验证支持 Auth0 RS256 JWT Access Token；不接受 ID Token，因为其 Audience 不匹配 MCP Resource。
- JWKS 缓存有过期时间，遇到未知 `kid` 会刷新一次，以支持密钥轮换。
- MCP Server 在每个 HTTP 请求的请求级 Server Factory 中调用 Web 内部 `authorization/introspect`；Web 根据 `oauth_authorizations` 当前数据库状态复核 tenant/user/client/Scope/过期/撤销状态。撤销本地授权后，后续 MCP 请求立即被拒绝，即使 Auth0 签发的 JWT 在密码学层面尚未过期。
- 当前 Scope 校验覆盖 MCP `tools/list` 与 `tools/call`；后续 AUTH-02 / MCP-01 需进一步统一资源、提示词和其他协议方法的授权矩阵。
- 真实客户端的 CIMD 支持不能由 Auth0 Dashboard 开关推断，必须检查 AS Metadata 声明并逐个客户端执行。

## 10. 标准 MCP SDK Client 第一轮联调

### 10.1 测试客户端

仓库已锁定 `@modelcontextprotocol/client@2.4.0`。第一轮使用 SDK 自带的 `StreamableHTTPClientTransport`、`OAuthClientProvider` 和 `Client`，不使用手工拼接 HTTP 请求来代替 MCP 客户端。

PoC 默认使用 CIMD。仓库提供 `docs/auth01/sdk-client-metadata.json` 作为模板。请把它托管在你自己控制的 HTTPS 域名下，确保直接返回 HTTP 200、`Content-Type: application/json`，且不发生 HTTP 重定向；将模板中的 `client_id` 改为该文件的完整 URL。URL 必须与 `client_id` 完全一致，不能包含查询参数或片段，且长度不超过 120 字节。把最终 URL 写入项目根目录 `.env` 的 `MCP_SDK_CLIENT_METADATA_URL`。该文件是公开客户端元数据，不包含 Secret。测试回调固定为：

```text
http://localhost:8090/callback
```

### 10.2 Auth0 测试租户配置

使用独立的 Auth0 测试租户和虚构测试用户。确认：
1. Auth0 Tenant 的 OIDC Discovery 中 `client_id_metadata_document_supported` 为 `true`。
2. Resource Parameter Compatibility Profile 已启用。
3. CIMD 已启用，Dynamic Client Registration 保持关闭。
4. API Identifier 为 `http://127.0.0.1:8081/mcp`，并允许 `tools:read`、`tools:call`。
5. 测试用户有权访问该 API。
6. 本轮使用 Auth0 的手工 CIMD 注册，不创建传统 Native Application，也不使用 Client Secret。进入 `Applications → Applications → Create Application → Import from URL`，粘贴 `MCP_SDK_CLIENT_METADATA_URL`，预览并创建。
7. 由于 CIMD 客户端会作为第三方应用处理，进入 `Applications → APIs → MCP Server PoC → Application Access`，为导入的 CIMD 客户端授权 `tools:read` 和 `tools:call`；同时确认用于测试用户登录的 Connection 已提升为 Domain Level。
8. 不要开启 Dynamic Client Registration，也不需要开启 Dynamic CIMD Registration；本轮使用管理员手工导入 CIMD 的路径。

测试脚本会通过本机浏览器打开 Auth0 授权页。CIMD 元数据文档中的回调地址固定为：

```text
http://localhost:8090/callback
```

### 10.3 启动与执行

先确保 MCP Server 已在本机运行，并且项目根目录 `.env` 中的 `MCP_AUTH_ISSUER_URL`、`MCP_AUTH_RESOURCE_URL` 指向上述独立测试租户和 MCP Resource。并在项目根目录 `.env` 中设置 `MCP_SDK_CLIENT_METADATA_URL` 为你托管的 CIMD 文档完整 URL，然后执行：

```bash
bun run auth01:sdk-client
```

脚本流程：
1. 启动仅绑定本机回环接口的 IPv4 `127.0.0.1:8090` 与 IPv6 `[::1]:8090` 一次性 OAuth 回调监听；浏览器使用 `http://localhost:8090/callback`。
2. 先独立预检 Auth0 OIDC Discovery 和公开 CIMD 文档，要求 Issuer 精确匹配、`client_id_metadata_document_supported=true`、`client_id` 与文档 URL 一致、HTTP 200、正确 JSON Content-Type 且无重定向；不满足时在 SDK 启动前终止。
3. 使用 SDK 发现 MCP Resource Metadata 和 Auth0 AS Metadata；只有确认 CIMD 能力后才继续，以公开 CIMD URL 作为 client_id。Auth0 端必须先完成手工 CIMD 导入，不触发 DCR。
4. 使用授权码 + PKCE 发起授权，浏览器中由测试人员登录虚构测试用户。
5. 校验回调 state，并由 SDK 的 `finishAuth(URLSearchParams)` 校验授权服务器 `iss`、交换授权码。
6. 使用新建的 Streamable HTTP transport 重新连接，执行 `tools/list` 和只读 `ping`。
7. 只输出成功/失败断言和工具名称；不输出 Access Token、授权码、Authorization Header 或任何 Token 派生信息。

本脚本只在当前进程内存保存 OAuth 临时状态和 Token，进程退出后即丢失。若 CIMD 未被 Auth0 声明或被拒绝，脚本应失败并记录错误类别；不得自动启用 DCR，也不得将失败静默切换为未经确认的注册路径。

### 10.4 第一轮通过标准

- SDK 成功读取 Protected Resource Metadata 和 Auth0 OIDC Discovery。
- SDK 使用 CIMD，不触发 DCR。
- Authorization Request 和 Token Request 均携带与 MCP Resource 一致的 `resource`。
- 使用 PKCE S256 完成授权码交换；回调 state 与 issuer 校验通过。
- MCP Server 接受 Auth0 签发、Audience 绑定当前 MCP Resource 的 Access Token。
- `tools/list` 成功，且只读 `ping` Tool Call 成功。

脚本成功只代表标准 SDK Client 的正向 OAuth 基准通过；错误 Audience、Scope 不足、过期/撤销 Token 等负向测试，以及 Claude Code、Claude Desktop、ChatGPT 的兼容性仍需单独执行。


## 11. 标准 MCP SDK Client 正向联调结果

- 测试日期：2026-12-11
- 客户端：仓库 PoC 脚本，使用 `@modelcontextprotocol/client@2.4.0`
- 操作系统：macOS（具体版本未记录）
- MCP 传输：Streamable HTTP
- Auth0 区域：US（由测试租户域名标识）
- 注册方式：管理员手工导入 CIMD
- OAuth 授权：通过
- Resource Audience：资源服务器接受
- `tools/list`：通过
- 只读 `ping` Tool Call：通过
- 发现工具：`ping`、`import_trademark_excel`
- 回调：浏览器成功返回 `http://localhost:8090/callback`；本地监听支持 IPv4/IPv6 loopback。
- Token 处理：脚本报告 Access Token 仅保存在当前进程内存，不输出、不写盘。
- 证据来源：用户本机运行 `bun run auth01:sdk-client` 的成功结果；未收集或保存 Token、授权码或完整回调 URL。

**结论边界：** 标准 SDK Client 正向授权、Audience 接受、工具发现和只读调用已通过真实 Auth0 测试租户联调。该结果不代表负向 Audience/Issuer/Scope/过期/撤销测试已通过，也不代表 Claude Code、Claude Desktop 或 ChatGPT 兼容性已验证；AUTH-01 整体不得标记为完成或生产就绪。


## 12. 资源服务器负向自动化测试结果（PR #29）

- 合并 PR：[#29](https://github.com/hanyahui88/mcp/pull/29)，Required CI Gate Run #316 全部通过。
- 测试类型：本地自动化测试；使用本地生成 RSA 密钥和虚构 JWT，不访问 Auth0 网络，不使用真实用户、凭证或生产数据。
- Token 验证拒绝用例：错误 Resource Audience、错误 Issuer、过期 Token、未来生效的 `nbf`、错误签名、非 RS256 算法、格式错误 Token、OIDC Discovery 返回的 Issuer 与配置不完全一致。
- MCP Middleware 拒绝用例：缺少 Bearer Token（401）、无效 Token（401）、缺少 `tools:read`（403）、缺少 `tools:call`（403）。
- 响应断言：错误响应不回显 Token、Token 验证异常内部细节或敏感测试值；Scope Challenge 返回对应缺失 Scope。
- CI：Lint、全 Workspace 类型检查、PostgreSQL migration、完整回归测试、依赖安全审计、Web/MCP Server/Worker 构建、Docker 镜像构建和 Required CI Gate 全部通过。

### 12.1 尚未完成的撤销测试与设计限制

当前资源服务器先验证 Auth0 JWT 签名、Issuer、Audience、时间和 Scope，再由 MCP Server 请求 Web 在线 introspection 查询本地 `oauth_authorizations`。本地记录撤销后，后续 MCP 请求必须被拒绝；该门禁由 `tests/mcp-01-internal-client.test.ts` 和 `tests/oauth-authorization-service.test.ts` 覆盖。该机制撤销的是平台 MCP 授权，不等于 Auth0 供应商侧 Refresh Token Family / Grant 已撤销：目前 `oauth_authorizations` 尚未持久化 Auth0 external grant ID，也未调用 Auth0 Management API `DELETE /api/v2/grants/{id}`。因此，Auth0 仍可能签发新的 JWT，但只要其 `authorization_id` 仍绑定已撤销的本地记录，MCP 资源服务器就会拒绝后续访问。

本地在线撤销门禁已实现并通过自动化测试；剩余工作是使用独立 Auth0 测试租户执行真实撤销 E2E，确认 Auth0 Action 在 Refresh Token 续期后仍将同一 authorization_id 绑定到已撤销记录。若要同时终止 Auth0 Refresh Token Family / Grant，需先在授权记录中可靠保存外部 grant ID，再通过受限 Management API 凭证调用供应商撤销接口；在该映射和凭证尚未配置前，不得宣称供应商侧授权已撤销。不得将本地 Mock 测试冒充真实 Auth0 撤销验证。

### 12.2 AUTH-01 当前结论

资源服务器本地负向验证逻辑、Web 在线授权撤销门禁和自动化测试已实现；仍待独立 Auth0 测试租户撤销 E2E、Auth0 Management API Grant/Refresh Token Family 撤销（如需彻底终止供应商授权）、Claude Code、Claude Desktop、ChatGPT 真实客户端联调，以及 Auth0 CIMD 当前 Early Access / GA 状态复核。因此 AUTH-01 保持进行中，不是整体完成，也不具备生产就绪结论。
